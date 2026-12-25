use super::{
    Caption, Cell, Column, Options, Range, Row, Section, Segments, Table, ascii_eq, caption_at,
    delimiter, scan_bounds_into, trim_end, trim_start,
};
use std::borrow::Cow;

#[derive(Clone)]
struct Physical<'a> {
    text: Cow<'a, [u16]>,
    offset: usize,
    continued: bool,
    bounds: std::ops::Range<usize>,
}
struct Logical<'a> {
    first: Physical<'a>,
    following: Vec<Physical<'a>>,
}
struct Group<'a> {
    head: bool,
    rows: Vec<Logical<'a>>,
}

/// Table scanner state machine enforcing legal MultiMarkdown table phases,
/// replacing scattered boolean flags for blank-line, delimiter, caption, and body transitions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Start,
    Header,
    HeaderlessDelimiter,
    HeadDelimiter,
    Body,
    BodyGap,
    Closed,
}

pub struct Scanner<'a> {
    pub options: Options,
    phase: Phase,
    columns: Option<Vec<Column>>,
    groups: Vec<Group<'a>>,
    // Rows store index ranges only; contiguous storage avoids per-row allocations and inline array copies on move.
    bounds: Vec<isize>,
    continuation: bool,
    caption: Option<Caption>,
    first_offset: Option<usize>,
    end_offset: usize,
}
impl<'a> Scanner<'a> {
    pub fn new(options: Options) -> Self {
        Self {
            options,
            phase: Phase::Start,
            columns: None,
            groups: Vec::new(),
            bounds: Vec::new(),
            continuation: false,
            caption: None,
            first_offset: None,
            end_offset: 0,
        }
    }
    pub fn reset(&mut self) {
        self.phase = Phase::Start;
        self.columns = None;
        self.groups.clear();
        self.bounds.clear();
        self.continuation = false;
        self.caption = None;
        self.first_offset = None;
        self.end_offset = 0;
    }
    pub fn committed(&self) -> bool {
        matches!(
            self.phase,
            Phase::HeaderlessDelimiter
                | Phase::HeadDelimiter
                | Phase::Body
                | Phase::BodyGap
                | Phase::Closed
        )
    }
    pub fn accepted(&self) -> bool {
        matches!(
            self.phase,
            Phase::HeadDelimiter | Phase::Body | Phase::BodyGap | Phase::Closed
        )
    }
    pub fn flags(&self) -> u32 {
        u32::from(self.accepted())
            | (u32::from(self.committed()) << 1)
            | (u32::from(self.phase == Phase::Closed) << 2)
    }
    fn extent(&mut self, offset: usize, length: usize) {
        self.first_offset.get_or_insert(offset);
        self.end_offset = offset + length;
    }
    pub fn push(&mut self, s: &[u16], offset: usize) -> bool {
        self.push_with(s, offset, || Cow::Owned(s.to_vec()))
    }
    // Whole-document parsing borrows the input slice for the call; incremental scanning owns each accepted line.
    fn push_borrowed(&mut self, s: &'a [u16], offset: usize) -> bool {
        self.push_with(s, offset, || Cow::Borrowed(s))
    }
    fn push_with(
        &mut self,
        s: &[u16],
        offset: usize,
        retain: impl FnOnce() -> Cow<'a, [u16]>,
    ) -> bool {
        if self.phase == Phase::Closed {
            return false;
        }
        let start = trim_start(s);
        if start == s.len() {
            if self.phase != Phase::Body || !self.options.multibody() || self.continuation {
                return false;
            }
            self.phase = Phase::BodyGap;
            return true;
        }
        let bounds_start = self.bounds.len();
        let mut scanned = false;
        if matches!(self.phase, Phase::Start | Phase::Header) {
            scan_bounds_into(s, &mut self.bounds);
            scanned = true;
            if let Some(columns) = delimiter(s, &self.bounds[bounds_start..]) {
                self.bounds.truncate(bounds_start);
                if self.phase == Phase::Start {
                    if !self.options.headerless() {
                        return false;
                    }
                    self.phase = Phase::HeaderlessDelimiter;
                } else {
                    self.phase = Phase::HeadDelimiter;
                }
                self.continuation = false;
                self.columns = Some(columns);
                self.extent(offset, s.len());
                return true;
            }
        }
        if !self.continuation && s[start] == 91 {
            if let Some(mut caption) = caption_at(s, offset, self.options.autolabel()) {
                self.bounds.truncate(bounds_start);
                if self.caption.is_some() {
                    return false;
                }
                match self.phase {
                    Phase::Start => {}
                    Phase::HeadDelimiter | Phase::Body => {
                        caption.bottom = true;
                        self.phase = Phase::Closed;
                    }
                    Phase::Header | Phase::HeaderlessDelimiter | Phase::BodyGap | Phase::Closed => {
                        return false;
                    }
                }
                self.caption = Some(caption);
                self.extent(offset, s.len());
                return true;
            }
        }
        if !scanned {
            scan_bounds_into(s, &mut self.bounds);
        }
        if self.bounds.len() - bounds_start < 2 {
            self.bounds.truncate(bounds_start);
            return false;
        }
        let continued = self.options.multiline() && s.last() == Some(&92);
        if continued {
            // A trailing backslash cannot affect preceding pipes or code spans, so shrink the virtual end bound after one scan.
            self.bounds.pop();
            let end = trim_end(&s[..s.len() - 1]) as isize;
            if self.bounds.last().copied() != Some(end - 1) {
                self.bounds.push(end);
            }
        }
        let physical = Physical {
            text: retain(),
            offset,
            continued,
            bounds: bounds_start..self.bounds.len(),
        };
        if self.continuation {
            self.groups
                .last_mut()
                .unwrap()
                .rows
                .last_mut()
                .unwrap()
                .following
                .push(physical);
            self.continuation = continued;
        } else {
            match self.phase {
                Phase::Start => {
                    self.groups.push(Group {
                        head: true,
                        rows: Vec::new(),
                    });
                    self.phase = Phase::Header;
                }
                Phase::Header | Phase::Body | Phase::Closed => {}
                Phase::HeaderlessDelimiter | Phase::HeadDelimiter | Phase::BodyGap => {
                    self.groups.push(Group {
                        head: false,
                        rows: Vec::new(),
                    });
                    self.phase = Phase::Body;
                }
            }
            self.groups.last_mut().unwrap().rows.push(Logical {
                first: physical,
                following: Vec::new(),
            });
            self.continuation = continued;
        }
        self.extent(offset, s.len());
        true
    }
    pub fn finish(&self) -> Option<Table> {
        if !self.accepted() {
            return None;
        }
        let columns = self.columns.as_ref().unwrap();
        let mut sections = Vec::with_capacity(self.groups.len());
        let capacity = self
            .groups
            .iter()
            .flat_map(|group| &group.rows)
            .map(|row| {
                if row.following.last().unwrap_or(&row.first).continued {
                    std::iter::once(&row.first)
                        .chain(&row.following)
                        .map(|line| line.bounds.len().saturating_sub(1))
                        .sum()
                } else {
                    row.first.bounds.len().saturating_sub(1)
                }
            })
            .sum();
        let mut cells = Vec::with_capacity(capacity);
        let mut previous = Vec::<Option<usize>>::new();
        let mut extended = Vec::<usize>::new();
        for group in &self.groups {
            let mut rows = Vec::with_capacity(group.rows.len());
            previous.clear();
            extended.clear();
            for logical in &group.rows {
                let last = logical.following.last().unwrap_or(&logical.first);
                if last.continued {
                    for first in std::iter::once(&logical.first).chain(&logical.following) {
                        let row = materialize(
                            first,
                            &[],
                            columns,
                            &self.bounds,
                            self.options.rowspan(),
                            rows.len(),
                            &mut cells,
                            &mut previous,
                            &mut extended,
                        );
                        rows.push(row);
                    }
                } else {
                    let row = materialize(
                        &logical.first,
                        &logical.following,
                        columns,
                        &self.bounds,
                        self.options.rowspan(),
                        rows.len(),
                        &mut cells,
                        &mut previous,
                        &mut extended,
                    );
                    rows.push(row);
                }
            }
            let range = Range {
                start: rows.first().unwrap().range.start,
                end: rows.last().unwrap().range.end,
            };
            sections.push(Section {
                head: group.head,
                rows,
                range,
            });
        }
        Some(Table {
            cells,
            columns: columns.clone(),
            caption: self.caption.clone(),
            sections,
            range: Range {
                start: self.first_offset.unwrap(),
                end: self.end_offset,
            },
        })
    }
}

#[allow(clippy::too_many_arguments)]
fn materialize(
    first: &Physical<'_>,
    following: &[Physical<'_>],
    columns: &[Column],
    bounds: &[isize],
    rowspan: bool,
    row_index: usize,
    cells: &mut Vec<Cell>,
    previous: &mut Vec<Option<usize>>,
    extended: &mut Vec<usize>,
) -> Row {
    let last = following.last().unwrap_or(first);
    let block = !following.is_empty();
    let width = first.bounds.len().saturating_sub(1);
    let first_bounds = &bounds[first.bounds.clone()];
    let last_bounds = &bounds[last.bounds.clone()];
    if rowspan {
        previous.resize(width.max(previous.len()), None);
    }
    let cell_start = cells.len();
    let mut column = 0;
    while column < width {
        let begin = (first_bounds[column] + 1) as usize;
        let end = first_bounds[column + 1] as usize;
        let raw = &first.text[begin..end];
        if raw.is_empty() {
            if rowspan {
                previous[column] = None;
            }
            column += 1;
            continue;
        }
        let mut next = column + 1;
        while next < width && first_bounds[next] + 1 == first_bounds[next + 1] {
            next += 1;
        }
        let trimmed_end = trim_end(raw);
        let leading = if block {
            0
        } else if trimmed_end == 0 {
            raw.len()
        } else {
            trim_start(&raw[..trimmed_end])
        };
        let seg_end = trimmed_end.max(leading);
        let start = first.offset + begin + leading;
        let mut segments = Segments::new(Range {
            start,
            end: start + (seg_end - leading),
        });
        let mut marker = false;
        if rowspan {
            let trimmed = if block {
                let first_start = trim_start(&raw[..trimmed_end]);
                &raw[first_start..trimmed_end]
            } else {
                &raw[leading..seg_end]
            };
            marker = ascii_eq(trimmed, "^^");
        }
        if block {
            // trim(join(parts, "\n")) equals ^^ iff the sole non-empty slice is ^^.
            let mut nonempty = usize::from(rowspan && trimmed_end > 0);
            for line in following {
                let line_bounds = &bounds[line.bounds.clone()];
                if let Some(&end) = line_bounds.get(column + 1) {
                    let begin = (line_bounds[column] + 1) as usize;
                    let source = &line.text[begin..end as usize];
                    let tend = trim_end(source);
                    if rowspan && tend > 0 {
                        let tstart = trim_start(&source[..tend]);
                        nonempty += 1;
                        marker = ascii_eq(&source[tstart..tend], "^^");
                    }
                    segments.following.push(Range {
                        start: line.offset + begin,
                        end: line.offset + begin + tend,
                    });
                }
            }
            marker &= nonempty == 1;
        }
        let inherited = if marker { previous[column] } else { None };
        let origin = if let Some(origin) = inherited {
            if origin >= extended.len() {
                extended.resize(cells.len(), usize::MAX);
            }
            if extended[origin] != row_index {
                extended[origin] = row_index;
                cells[origin].rowspan += 1;
            }
            origin
        } else {
            let origin = cells.len();
            cells.push(Cell {
                column,
                colspan: next - column,
                rowspan: 1,
                align: columns.get(column).map_or(0, |c| c.align),
                wrap: columns.get(column).is_some_and(|c| c.wrap),
                block,
                segments,
                range: Range {
                    start: first.offset + begin,
                    end: last.offset
                        + last_bounds
                            .get(column + 1)
                            .map_or(last.text.len(), |&n| n as usize),
                },
            });
            origin
        };
        if rowspan {
            previous[column..next].fill(Some(origin));
        }
        column = next;
    }
    if rowspan {
        previous.truncate(width);
    }
    Row {
        cells: cell_start..cells.len(),
        range: Range {
            start: first.offset,
            end: last.offset + last.text.len(),
        },
    }
}

pub fn parse_table(source: &[u16], options: Options) -> Option<Table> {
    scan_table(source, options).finish()
}

/// Shared scan phase used by full parsing and measured independently by diagnostic probes.
pub fn scan_table(source: &[u16], options: Options) -> Scanner<'_> {
    let mut scanner = Scanner::new(options);
    let mut offset = 0;
    while offset < source.len() {
        let end = source[offset..]
            .iter()
            .position(|c| matches!(c, 10 | 13))
            .map_or(source.len(), |n| offset + n);
        if !scanner.push_borrowed(&source[offset..end], offset) || scanner.phase == Phase::Closed {
            break;
        }
        offset = end
            + if source.get(end) == Some(&13) && source.get(end + 1) == Some(&10) {
                2
            } else {
                1
            };
    }
    scanner
}
