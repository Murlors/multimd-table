use super::syntax::{
    ascii_case_eq, autolink_end, closing_fence, container_start, html_tag, opening_fence,
    raw_html_end,
};
use super::{WriteCell, append, invalid};
use crate::core::*;
use std::borrow::Cow;

pub(super) struct Content<'a> {
    first: Cow<'a, [u16]>,
    following: Vec<Text>,
}
impl Content<'_> {
    pub(super) fn len(&self) -> usize {
        1 + self.following.len()
    }
    pub(super) fn first(&self) -> &[u16] {
        &self.first
    }
    pub(super) fn get(&self, index: usize) -> Option<&[u16]> {
        if index == 0 {
            Some(&self.first)
        } else {
            self.following.get(index - 1).map(Vec::as_slice)
        }
    }
}

/// Return the serialized cell content and whether it took the zero-copy borrowed fast path (no boundary-breaking special characters).
pub(super) fn content<'a>(cell: &'a WriteCell<'_>) -> Result<(Content<'a>, bool), String> {
    if !cell.block && !cell.value.iter().any(|c| matches!(c, 10 | 13)) {
        let value = inline(&cell.value)?;
        let clean = matches!(value, Cow::Borrowed(_));
        return Ok((
            Content {
                first: value,
                following: Vec::new(),
            },
            clean,
        ));
    }
    let mut lines = content_lines(cell)?.into_iter();
    Ok((
        Content {
            first: Cow::Owned(lines.next().unwrap_or_default()),
            following: lines.collect(),
        },
        false,
    ))
}

fn inline(value: &[u16]) -> Result<Cow<'_, [u16]>, String> {
    // No inline rewrite or rejection rule applies outside these characters, so plain text can be borrowed directly.
    if !value.iter().any(|c| matches!(c, 10 | 60 | 92 | 96 | 124)) {
        return Ok(Cow::Borrowed(value));
    }
    let mut runs = Vec::new();
    let mut cursor = 0;
    while cursor < value.len() {
        if value[cursor] != 96 {
            cursor += 1;
            continue;
        }
        let start = cursor;
        while value.get(cursor) == Some(&96) {
            cursor += 1;
        }
        runs.push((start, cursor - start));
    }
    let mut next = vec![None; runs.len()];
    if runs.len() == 2 {
        if runs[0].1 == runs[1].1 {
            next[0] = Some(runs[1].0);
        }
    } else if runs.len() > 2 {
        let mut last = RunMap::default();
        for (index, &(start, length)) in runs.iter().enumerate().rev() {
            next[index] = last.insert(length, start);
        }
    }
    let mut run_index = 0;
    let mut out = Vec::with_capacity(value.len());
    let mut i = 0;
    while i < value.len() {
        if value[i] == 60 {
            if let Some((length, name)) = html_tag(&value[i..]) {
                for &c in &value[i..i + length] {
                    if c == 124 {
                        append(&mut out, "&#124;");
                    } else {
                        out.push(c);
                    }
                }
                let raw = [b"code".as_slice(), b"pre", b"script", b"style", b"textarea"]
                    .iter()
                    .any(|expected| ascii_case_eq(name, expected));
                let opening =
                    value.get(i + 1) != Some(&47) && !value[i..i + length].ends_with(&[47, 62]);
                let escape_raw = [b"code".as_slice(), b"pre", b"textarea"]
                    .iter()
                    .any(|expected| ascii_case_eq(name, expected));
                i += length;
                if raw && opening {
                    let end = i + raw_html_end(&value[i..], name);
                    // Same as fenced/indented code: trailing ECMAScript whitespace on any physical line (including unclosed ends) is trimmed on re-parse.
                    if value[i..end]
                        .split(|&c| c == 10)
                        .any(|line| line.last().is_some_and(|&c| whitespace(c)))
                    {
                        return Err(invalid(
                            "trailing whitespace in raw HTML content is not preserved by MultiMarkdown tables",
                        ));
                    }
                    for &c in &value[i..end] {
                        if escape_raw && matches!(c, 124 | 96) {
                            append(&mut out, if c == 124 { "&#124;" } else { "&#96;" });
                        } else {
                            out.push(c);
                        }
                    }
                    i = end;
                }
                continue;
            }
            if let Some(length) = autolink_end(&value[i..]) {
                let end = i + length;
                if value[i..end].contains(&124) {
                    return Err(invalid(
                        "autolink containing pipes must be serialized as an explicit Markdown link by the host",
                    ));
                }
                out.extend_from_slice(&value[i..end]);
                i = end;
                continue;
            }
        }
        if value[i] == 32 {
            let mut end = i + 1;
            while value.get(end) == Some(&32) {
                end += 1;
            }
            if end - i >= 2 && value.get(end) == Some(&10) {
                out.push(92);
            } else {
                out.extend_from_slice(&value[i..end]);
            }
            i = end;
            continue;
        }
        if value[i] == 92 {
            let mut end = i + 1;
            while value.get(end) == Some(&92) {
                end += 1;
            }
            let count = end - i;
            if matches!(value.get(end), Some(124 | 96)) {
                for _ in 0..count / 2 {
                    append(&mut out, "&#92;");
                }
                if count % 2 != 0 {
                    out.extend_from_slice(&[92, value[end]]);
                    i = end + 1;
                    continue;
                }
            } else {
                out.extend_from_slice(&value[i..end]);
            }
            i = end;
            continue;
        }
        if value[i] == 96 {
            let mut end = i + 1;
            while value.get(end) == Some(&96) {
                end += 1;
            }
            while runs.get(run_index).is_some_and(|&(start, _)| start < i) {
                run_index += 1;
            }
            let closing = runs
                .get(run_index)
                .filter(|&&(start, _)| start == i)
                .and_then(|_| next[run_index]);
            let Some(closing) = closing else {
                for _ in i..end {
                    out.extend_from_slice(&[92, 96]);
                }
                i = end;
                continue;
            };
            let content: Text = value[end..closing]
                .iter()
                .map(|&c| if c == 10 { 32 } else { c })
                .collect();
            let mut size = end - i;
            if content.contains(&124) && size > 1 {
                if content.contains(&96) {
                    return Err(invalid(
                        "code span containing pipes and backticks cannot be represented by the table delimiter syntax",
                    ));
                }
                size = 1;
            }
            out.extend(std::iter::repeat_n(96, size));
            out.extend(content);
            out.extend(std::iter::repeat_n(96, size));
            i = closing + end - i;
            continue;
        }
        if value[i] == 124 {
            out.push(92);
        }
        out.push(value[i]);
        i += 1;
    }
    Ok(Cow::Owned(out))
}

fn content_lines(cell: &WriteCell<'_>) -> Result<Vec<Text>, String> {
    let normalized: Cow<'_, [u16]> = if cell.value.contains(&13) {
        let mut value = Vec::with_capacity(cell.value.len());
        let mut i = 0;
        while i < cell.value.len() {
            if cell.value[i] == 13 {
                value.push(10);
                if cell.value.get(i + 1) == Some(&10) {
                    i += 1;
                }
            } else {
                value.push(cell.value[i]);
            }
            i += 1;
        }
        Cow::Owned(value)
    } else {
        Cow::Borrowed(&cell.value)
    };
    if !cell.block {
        return Ok(inline(&normalized)?
            .split(|&c| c == 10)
            .map(<[u16]>::to_vec)
            .collect());
    }
    let mut output = Vec::new();
    let mut prose = Vec::new();
    let mut fence: Option<(u16, usize)> = None;
    let mut wrapped = Vec::new();
    let mut bounds = Vec::new();
    fn flush(prose: &mut Text, pending: &mut bool, output: &mut Vec<Text>) -> Result<(), String> {
        if *pending {
            output.extend(inline(prose)?.split(|&c| c == 10).map(<[u16]>::to_vec));
            prose.clear();
            *pending = false;
        }
        Ok(())
    }
    let mut pending = false;
    for line in normalized.split(|&c| c == 10) {
        let candidate = &line[container_start(line)..];
        let opening = opening_fence(candidate);
        let code = fence.is_some() || opening.is_some() || indent_columns(line) >= 4;
        if code {
            flush(&mut prose, &mut pending, &mut output)?;
            wrapped.clear();
            wrapped.push(124);
            wrapped.extend_from_slice(line);
            wrapped.extend_from_slice(&[32, 124]);
            bounds.clear();
            scan_bounds_into(&wrapped, &mut bounds);
            if bounds.len() != 2 {
                return Err(invalid(
                    "pipe or backtick in block code cannot be represented without changing its content",
                ));
            }
            if line.last().is_some_and(|&c| whitespace(c)) {
                return Err(invalid(
                    "trailing whitespace in block code is not preserved by MultiMarkdown tables",
                ));
            }
            output.push(line.to_vec());
            if let Some((marker, length)) = fence {
                if closing_fence(candidate, marker, length) {
                    fence = None;
                }
            } else if let Some(opening) = opening {
                fence = Some(opening);
            }
        } else {
            if pending {
                prose.push(10);
            }
            prose.extend_from_slice(line);
            pending = true;
        }
    }
    flush(&mut prose, &mut pending, &mut output)?;
    Ok(output)
}
