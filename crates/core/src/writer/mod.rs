use crate::core::*;
use crate::wire::Input;
use std::borrow::Cow;

mod inline;
mod syntax;

use inline::{Content, content};
use syntax::{promotion_escape, promotion_rejected};

pub(super) fn invalid(message: &str) -> String {
    ["Cannot stringify MultiMarkdown table: ", message].concat()
}

pub(super) fn append(out: &mut Text, s: &str) {
    out.extend(s.encode_utf16());
}

pub struct WriteCell<'a> {
    pub column: usize,
    pub colspan: usize,
    pub rowspan: usize,
    pub block: bool,
    pub value: Cow<'a, [u16]>,
}
pub struct WriteSection<'a> {
    pub head: bool,
    pub rows: Vec<Vec<WriteCell<'a>>>,
}
pub struct WriteCaption<'a> {
    pub value: Cow<'a, [u16]>,
    pub id: Option<Option<Cow<'a, [u16]>>>,
    pub bottom: bool,
}
pub struct WriteTable<'a> {
    pub columns: Vec<Column>,
    pub sections: Vec<WriteSection<'a>>,
    pub caption: Option<WriteCaption<'a>>,
}

fn caption(c: &WriteCaption<'_>) -> Result<Text, String> {
    if trim(&c.value).is_empty()
        || c.value
            .iter()
            .any(|c| matches!(c, 10 | 13 | 0x2028 | 0x2029))
    {
        return Err(invalid(
            "caption must contain nonempty single-line Markdown",
        ));
    }
    let automatic = label(&c.value);
    let explicit =
        c.id.as_ref()
            .and_then(Option::as_ref)
            .filter(|id| id.as_ref() != automatic.as_slice());
    if explicit.is_some_and(|s| !s.iter().all(|&c| matches!(c, 97..=122 | 48..=57 | 95))) {
        return Err(invalid("caption ID must be normalized"));
    }
    let mut source = Vec::with_capacity(c.value.len() + explicit.map_or(2, |id| id.len() + 5));
    source.push(91);
    source.extend_from_slice(&c.value);
    source.push(93);
    if let Some(id) = explicit {
        source.push(91);
        if id.is_empty() {
            source.push(33);
        } else {
            source.extend_from_slice(id);
        }
        source.push(93);
    }
    // Reuse the core caption parser to verify round-trip validity, rejecting mismatched brackets, trailing backslashes, and space-separated pseudo-labels.
    let parsed = caption_at(&source, 0, true)
        .ok_or_else(|| invalid("caption Markdown is ambiguous with an explicit label"))?;
    let expected_id = explicit.map_or(automatic.as_slice(), Cow::as_ref);
    if parsed.value.as_slice() != c.value.as_ref() || parsed.id.as_deref() != Some(expected_id) {
        return Err(invalid(
            "caption Markdown is ambiguous with an explicit label",
        ));
    }
    Ok(source)
}

fn blank_physical_row(
    slots: &[Option<(usize, usize)>],
    row_offset: usize,
    width: usize,
    section: &WriteSection<'_>,
) -> Text {
    let mut blank = Vec::with_capacity(width * 2 + 1);
    blank.push(124);
    for col in 0..width {
        let (origin_row, index) = slots[row_offset + col].unwrap();
        if col == section.rows[origin_row][index].column {
            blank.push(32);
        }
        blank.push(124);
    }
    blank
}

fn push_line(result: &mut Text, line: &[u16]) {
    if !result.is_empty() {
        result.push(10);
    }
    result.extend_from_slice(line);
}

#[allow(clippy::too_many_arguments)]
fn write_block_row(
    section: &WriteSection<'_>,
    r: usize,
    row_offset: usize,
    width: usize,
    count: usize,
    slots: &[Option<(usize, usize)>],
    values: &[(Content<'_>, bool)],
    scratch_bounds: &mut Vec<isize>,
    result: &mut Text,
) -> Result<(), String> {
    let mut physical = Vec::with_capacity(count + 1);
    for line in 0..count {
        let mut source = Vec::with_capacity(width * 8 + 1);
        source.push(124);
        let mut needs_check = false;
        for col in 0..width {
            let (origin_row, index) = slots[row_offset + col].unwrap();
            let origin = &section.rows[origin_row][index];
            if col != origin.column {
                source.push(124);
                continue;
            }
            if origin_row != r {
                append(&mut source, if line == 0 { " ^^ |" } else { " |" });
                continue;
            }
            let (ref item, clean) = values[index];
            if !clean {
                needs_check = true;
            }
            let mut value = Cow::Borrowed(item.get(line).unwrap_or(&[]));
            if ascii_eq(trim(&value), "^^")
                && (line == 0
                    || (0..item.len())
                        .all(|index| index == line || trim(item.get(index).unwrap()).is_empty()))
            {
                let pos = value.iter().position(|&c| c == 94).unwrap();
                value.to_mut().insert(pos, 92);
            }
            if !origin.block && item.len() == 1 {
                if matches!(value.first(), Some(32 | 9)) && !trim(&value).is_empty() {
                    let mut replacement = text(if value[0] == 9 { "&#9;" } else { "&#32;" });
                    replacement.extend_from_slice(&value[1..]);
                    value = Cow::Owned(replacement);
                }
                if let Some(position) = promotion_escape(&value) {
                    value.to_mut().insert(position, 92);
                }
                if promotion_rejected(&value) {
                    return Err(invalid(
                        "inline HTML block or reference definition cannot be promoted to a multiline block row without changing semantics",
                    ));
                }
            }
            source.extend_from_slice(&value);
            source.extend_from_slice(&[32, 124]);
        }
        if needs_check {
            scratch_bounds.clear();
            scan_bounds_into(&source, scratch_bounds);
            if scratch_bounds.len() != width + 1 {
                return Err(invalid("cell Markdown hides a table delimiter"));
            }
        }
        physical.push(source);
    }
    if physical[0][1..physical[0].len() - 1]
        .split(|&c| c == 124)
        .all(|s| delimiter_value(trim(s)))
    {
        physical.insert(0, blank_physical_row(slots, row_offset, width, section));
    }
    if section.head {
        let last_line = physical.last().unwrap();
        scratch_bounds.clear();
        scan_bounds_into(last_line, scratch_bounds);
        if delimiter(last_line, scratch_bounds).is_some() {
            // The final header continuation line lacks a trailing backslash and would commit early if it looks like a delimiter row; append an empty continuation line to protect it.
            physical.push(blank_physical_row(slots, row_offset, width, section));
        }
    }
    let last = physical.len() - 1;
    for (index, line) in physical.iter().enumerate() {
        push_line(result, line);
        if index != last {
            result.push(92);
        }
    }
    Ok(())
}

pub fn stringify(table: &WriteTable<'_>) -> Result<Text, String> {
    let width = table.columns.len();
    if width == 0 || table.sections.is_empty() {
        return Err(invalid(
            "at least one column and nonempty section are required",
        ));
    }
    let mut delimiter_line = Vec::with_capacity(width * 6 + 1);
    delimiter_line.push(124);
    for column in &table.columns {
        if column.align > 3 {
            return Err(invalid("invalid column alignment"));
        }
        if matches!(column.align, 1 | 2) {
            delimiter_line.push(58);
        }
        append(&mut delimiter_line, "---");
        if matches!(column.align, 2 | 3) {
            delimiter_line.push(58);
        }
        if column.wrap {
            delimiter_line.push(43);
        }
        delimiter_line.push(124);
    }

    let estimated_cells: usize = table
        .sections
        .iter()
        .flat_map(|s| &s.rows)
        .flat_map(|r| r.iter())
        .map(|c| c.value.len() + 3)
        .sum();
    let total_rows: usize = table.sections.iter().map(|s| s.rows.len()).sum();
    let mut result = Vec::with_capacity(
        estimated_cells + (total_rows + 2) * (width * 2 + 2) + delimiter_line.len(),
    );

    if let Some(c) = &table.caption {
        if !c.bottom {
            result.extend_from_slice(&caption(c)?);
        }
    }

    let mut separated = false;
    let mut scratch_bounds = Vec::new();
    let mut slots: Vec<Option<(usize, usize)>> = Vec::new();

    for (section_index, section) in table.sections.iter().enumerate() {
        if section.head && section_index != 0 {
            return Err(invalid("a single head section must precede all bodies"));
        }
        if section.rows.is_empty() {
            return Err(invalid("section has no rows"));
        }
        if !section.head {
            if !separated {
                push_line(&mut result, &delimiter_line);
                separated = true;
            } else {
                result.push(10);
            }
        }
        let row_count = section.rows.len();
        let grid_size = row_count
            .checked_mul(width)
            .ok_or_else(|| invalid("span overflow"))?;
        slots.clear();
        slots.resize(grid_size, None);
        for (r, row) in section.rows.iter().enumerate() {
            for (index, c) in row.iter().enumerate() {
                let end_c = c
                    .column
                    .checked_add(c.colspan)
                    .ok_or_else(|| invalid("span overflow"))?;
                let end_r = r
                    .checked_add(c.rowspan)
                    .ok_or_else(|| invalid("span overflow"))?;
                if c.colspan == 0 || c.rowspan == 0 || end_c > width || end_r > row_count {
                    return Err(invalid("span exceeds its section or columns"));
                }
                for row_i in r..end_r {
                    let row_start = row_i * width;
                    for slot in &mut slots[row_start + c.column..row_start + end_c] {
                        if slot.is_some() {
                            return Err(invalid("overlapping spans"));
                        }
                        *slot = Some((r, index));
                    }
                }
            }
        }
        if slots.iter().any(Option::is_none) {
            return Err(invalid("uncovered position; use an explicit empty cell"));
        }

        for (r, row) in section.rows.iter().enumerate() {
            let row_offset = r * width;
            let mut values = Vec::with_capacity(row.len());
            let mut block = false;
            let mut max_lines = 1usize;
            for c in row {
                let (item, clean) = content(c)?;
                let len = item.len();
                if c.block || len > 1 {
                    block = true;
                }
                if len > max_lines {
                    max_lines = len;
                }
                values.push((item, clean));
            }

            if !block {
                if !result.is_empty() {
                    result.push(10);
                }
                let line_start = result.len();
                result.push(124);
                let mut needs_check = false;
                for col in 0..width {
                    let (origin_row, index) = slots[row_offset + col].unwrap();
                    let origin = &section.rows[origin_row][index];
                    if col != origin.column {
                        result.push(124);
                        continue;
                    }
                    if origin_row != r {
                        append(&mut result, " ^^ |");
                        continue;
                    }
                    let (ref item, clean) = values[index];
                    if !clean {
                        needs_check = true;
                    }
                    let raw = item.first();
                    result.push(32);
                    let trimmed = trim(raw);
                    if ascii_eq(trimmed, "^^") {
                        let pos = raw.iter().position(|&c| c == 94).unwrap();
                        result.extend_from_slice(&raw[..pos]);
                        result.push(92);
                        result.extend_from_slice(&raw[pos..]);
                    } else if delimiter_value(trimmed) {
                        if let Some(pos) = raw.iter().position(|c| matches!(c, 45 | 61 | 58)) {
                            result.extend_from_slice(&raw[..pos]);
                            result.push(92);
                            result.extend_from_slice(&raw[pos..]);
                        } else {
                            result.extend_from_slice(raw);
                        }
                    } else {
                        result.extend_from_slice(raw);
                    }
                    result.extend_from_slice(&[32, 124]);
                }
                if needs_check {
                    scratch_bounds.clear();
                    scan_bounds_into(&result[line_start..], &mut scratch_bounds);
                    if scratch_bounds.len() != width + 1 {
                        return Err(invalid("cell Markdown hides a table delimiter"));
                    }
                }
                continue;
            }

            write_block_row(
                section,
                r,
                row_offset,
                width,
                max_lines.max(2),
                &slots,
                &values,
                &mut scratch_bounds,
                &mut result,
            )?;
        }
    }
    if !separated {
        push_line(&mut result, &delimiter_line);
    }
    if let Some(c) = &table.caption {
        if c.bottom {
            push_line(&mut result, &caption(c)?);
        }
    }
    Ok(result)
}

pub fn decode(bytes: &[u8]) -> Result<WriteTable<'_>, String> {
    let mut input = Input::new(bytes);
    let col_count = input.count()?;
    let mut columns = Vec::with_capacity(input.capacity(col_count, 8));
    for _ in 0..col_count {
        columns.push(Column {
            align: input.number()? as u32,
            wrap: input.number()? != 0,
        });
    }
    let section_count = input.count()?;
    let mut sections = Vec::with_capacity(input.capacity(section_count, 8));
    for _ in 0..section_count {
        let kind = input.number()?;
        if kind > 1 {
            return Err(invalid("invalid section kind"));
        }
        let row_count = input.count()?;
        let mut rows = Vec::with_capacity(input.capacity(row_count, 4));
        for _ in 0..row_count {
            let cell_count = input.count()?;
            let mut cells = Vec::with_capacity(input.capacity(cell_count, 20));
            for _ in 0..cell_count {
                cells.push(WriteCell {
                    column: input.number()?,
                    colspan: input.number()?,
                    rowspan: input.number()?,
                    block: input.number()? != 0,
                    value: input.borrowed_text()?,
                });
            }
            rows.push(cells);
        }
        sections.push(WriteSection {
            head: kind == 0,
            rows,
        });
    }
    let caption = if input.number()? == 0 {
        None
    } else {
        let value = input.borrowed_text()?;
        let mode = input.number()?;
        let id = match mode {
            0 => None,
            1 => Some(None),
            2 => Some(Some(input.borrowed_text()?)),
            _ => return Err(invalid("invalid caption ID")),
        };
        let side = input.number()?;
        if side > 1 {
            return Err(invalid("invalid caption side"));
        }
        Some(WriteCaption {
            value,
            id,
            bottom: side == 1,
        })
    };
    input.finish()?;
    Ok(WriteTable {
        columns,
        sections,
        caption,
    })
}

pub fn decode_and_write(bytes: &[u8]) -> Result<Text, String> {
    stringify(&decode(bytes)?)
}
