use super::{Caption, Column, Range, Text};

/// ECMAScript WhiteSpace/LineTerminator; cannot be replaced with Rust's default Unicode trim set.
#[inline]
pub fn whitespace(c: u16) -> bool {
    matches!(
        c,
        0x9..=0xd
            | 0x20
            | 0xa0
            | 0x1680
            | 0x2000..=0x200a
            | 0x2028
            | 0x2029
            | 0x202f
            | 0x205f
            | 0x3000
            | 0xfeff
    )
}

pub fn trim_start(s: &[u16]) -> usize {
    s.iter().position(|&c| !whitespace(c)).unwrap_or(s.len())
}

pub fn trim_end(s: &[u16]) -> usize {
    s.iter().rposition(|&c| !whitespace(c)).map_or(0, |i| i + 1)
}

pub fn trim(s: &[u16]) -> &[u16] {
    let start = trim_start(s);
    if start == s.len() {
        return &[];
    }
    &s[start..start + trim_end(&s[start..])]
}

pub fn text(s: &str) -> Text {
    s.encode_utf16().collect()
}

pub fn ascii_eq(s: &[u16], expected: &str) -> bool {
    s.iter().copied().eq(expected.bytes().map(u16::from))
}

/// Count leading indentation width using CommonMark 4-column tab stops.
pub fn indent_columns(s: &[u16]) -> usize {
    let mut indent = 0;
    for &c in s {
        match c {
            32 => indent += 1,
            9 => indent += 4 - indent % 4,
            _ => break,
        }
    }
    indent
}

/// Track the last index of each backtick run length: lengths 1..=4 are stored inline without heap allocation, and longer runs fall back to a sorted table to avoid hashbrown/SipHash.
pub(crate) struct RunMap {
    inline: [usize; 4],
    extra: Vec<(usize, usize)>,
}
impl Default for RunMap {
    fn default() -> Self {
        Self {
            inline: [usize::MAX; 4],
            extra: Vec::new(),
        }
    }
}
impl RunMap {
    pub(crate) fn get(&self, size: usize) -> Option<usize> {
        if (1..=4).contains(&size) {
            let value = self.inline[size - 1];
            (value != usize::MAX).then_some(value)
        } else {
            self.extra
                .binary_search_by_key(&size, |&(k, _)| k)
                .ok()
                .map(|i| self.extra[i].1)
        }
    }
    pub(crate) fn insert(&mut self, size: usize, position: usize) -> Option<usize> {
        if (1..=4).contains(&size) {
            let prev = std::mem::replace(&mut self.inline[size - 1], position);
            (prev != usize::MAX).then_some(prev)
        } else {
            match self.extra.binary_search_by_key(&size, |&(k, _)| k) {
                Ok(i) => Some(std::mem::replace(&mut self.extra[i].1, position)),
                Err(i) => {
                    self.extra.insert(i, (size, position));
                    None
                }
            }
        }
    }
}

struct CodeSpans<'a> {
    source: &'a [u16],
    complete: bool,
    last: Option<RunMap>,
}
impl<'a> CodeSpans<'a> {
    fn new(source: &'a [u16]) -> Self {
        Self {
            source,
            complete: false,
            last: None,
        }
    }
    fn end(&mut self, start: usize) -> usize {
        let mut end = start + 1;
        while self.source.get(end) == Some(&96) {
            end += 1;
        }
        let size = end - start;
        if self.complete
            && self
                .last
                .as_ref()
                .and_then(|last| last.get(size))
                .is_none_or(|last| last <= start)
        {
            return end;
        }
        let mut cursor = end;
        while cursor < self.source.len() {
            if self.source[cursor] != 96 {
                cursor += 1;
                continue;
            }
            let mut next = cursor + 1;
            while self.source.get(next) == Some(&96) {
                next += 1;
            }
            if next - cursor == size {
                return next;
            }
            if !self.complete {
                // Common lines and directly closed code spans do not need an index map.
                self.last
                    .get_or_insert_with(RunMap::default)
                    .insert(next - cursor, cursor);
            }
            cursor = next;
        }
        self.complete = true;
        end
    }
}

/// Scan UTF-16 code units directly into the output buffer to avoid per-line temporary allocations and wide-table overflow copies.
pub(crate) fn scan_bounds_into(s: &[u16], out: &mut Vec<isize>) {
    let start = out.len();
    let mut spans = CodeSpans::new(s);
    let mut i = 0;
    while i < s.len() {
        match s[i] {
            92 => {
                i += 2;
                continue;
            }
            96 => {
                i = spans.end(i);
                continue;
            }
            124 => {
                if out.len() == start && i != 0 {
                    out.push(-1);
                }
                out.push(i as isize);
            }
            _ => (),
        }
        i += 1;
    }
    if out.len() == start {
        return;
    }
    let end = trim_end(s) as isize;
    if out.last().copied() != Some(end - 1) {
        out.push(end);
    }
}

/// Scan UTF-16 code units directly, preserving JS indices and lone surrogates without UTF-8 round-trips.
pub fn cell_bounds(s: &[u16]) -> Vec<isize> {
    let mut out = Vec::new();
    scan_bounds_into(s, &mut out);
    out
}

pub fn delimiter_value(s: &[u16]) -> bool {
    let mut end = s.len();
    if end > 0 && s[end - 1] == 43 {
        end -= 1;
    }
    if end > 0 && s[end - 1] == 58 {
        end -= 1;
    }
    let start = usize::from(s.first() == Some(&58));
    start < end && matches!(s[start], 45 | 61) && s[start..end].iter().all(|&c| c == s[start])
}

pub(crate) fn delimiter(s: &[u16], bounds: &[isize]) -> Option<Vec<Column>> {
    if indent_columns(s) >= 4 || bounds.is_empty() {
        return None;
    }
    let mut columns = Vec::with_capacity(bounds.len().saturating_sub(1));
    for pair in bounds.windows(2) {
        let value = trim(&s[(pair[0] + 1) as usize..pair[1] as usize]);
        if !delimiter_value(value) {
            return None;
        }
        let wrap = value.last() == Some(&43);
        let marker = if wrap {
            &value[..value.len() - 1]
        } else {
            value
        };
        let align = match (marker.first() == Some(&58), marker.last() == Some(&58)) {
            (true, true) => 2,
            (true, false) => 1,
            (false, true) => 3,
            _ => 0,
        };
        columns.push(Column { align, wrap });
    }
    Some(columns)
}

/// Equivalent to Unicode lowercasing filtered to ASCII `[a-z0-9_]`; scans UTF-16 directly to avoid pulling in full case-folding tables.
pub fn label(s: &[u16]) -> Text {
    s.iter()
        .filter_map(|&c| match c {
            65..=90 => Some(c + 32),
            48..=57 | 97..=122 | 95 => Some(c),
            0x0130 => Some(105),
            0x212a => Some(107),
            _ => None,
        })
        .collect()
}

pub fn caption_at(s: &[u16], offset: usize, autolabel: bool) -> Option<Caption> {
    let start = trim_start(s);
    if s.get(start) != Some(&91) {
        return None;
    }
    let mut depth = 1;
    let mut end = start + 1;
    let mut spans = CodeSpans::new(s);
    while end < s.len() {
        match s[end] {
            92 => {
                end += 2;
                continue;
            }
            96 => {
                end = spans.end(end);
                continue;
            }
            91 => depth += 1,
            93 => {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            _ => (),
        }
        end += 1;
    }
    if depth != 0 {
        return None;
    }
    let suffix = trim(&s[end + 1..]);
    if !suffix.is_empty()
        && (suffix.len() < 3
            || suffix[0] != 91
            || *suffix.last()? != 93
            || suffix[1..suffix.len() - 1]
                .iter()
                .any(|c| matches!(c, 91 | 93 | 10 | 13)))
    {
        return None;
    }
    let content = &s[start + 1..end];
    if trim(content).is_empty() {
        return None;
    }
    let id = if !suffix.is_empty() {
        Some(label(&suffix[1..suffix.len() - 1]))
    } else if autolabel {
        Some(label(content))
    } else {
        None
    };
    Some(Caption {
        value: content.to_vec(),
        id,
        bottom: false,
        range: Range {
            start: offset,
            end: offset + s.len(),
        },
        content_range: Range {
            start: offset + start + 1,
            end: offset + end,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reference_label(s: &[u16]) -> Text {
        char::decode_utf16(s.iter().copied())
            .filter_map(Result::ok)
            .flat_map(char::to_lowercase)
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
            .map(|c| c as u16)
            .collect()
    }

    #[test]
    fn label_matches_unicode_lowercase_across_all_scalars_and_surrogate_pairs() {
        for value in 0..=0x10ffff {
            if let Some(ch) = char::from_u32(value) {
                let mut units = [0_u16; 2];
                let slice = ch.encode_utf16(&mut units);
                assert_eq!(label(slice), reference_label(slice), "U+{value:04X}");
            }
        }
        for a in 0_u16..=u16::MAX {
            for b in [0, 65, 105, 0x0130, 0x212a, 0xd800, 0xdc00, 0xffff] {
                assert_eq!(label(&[a, b]), reference_label(&[a, b]));
            }
        }
    }

    #[test]
    fn run_map_handles_direct_and_overflow_backtick_lengths() {
        let mut map = RunMap::default();
        assert_eq!(map.get(1), None);
        assert_eq!(map.insert(1, 0), None);
        assert_eq!(map.get(1), Some(0));
        assert_eq!(map.insert(1, 10), Some(0));
        assert_eq!(map.insert(256, 20), None);
        assert_eq!(map.get(256), Some(20));
        assert_eq!(map.insert(500, 30), None);
        assert_eq!(map.insert(300, 40), None);
        assert_eq!(map.get(500), Some(30));
        assert_eq!(map.get(300), Some(40));
        assert_eq!(map.insert(500, 50), Some(30));
        assert_eq!(map.get(500), Some(50));
    }
}
