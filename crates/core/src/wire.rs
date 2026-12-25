use crate::core::*;
use std::borrow::Cow;

const TABLE_FORMAT: usize = 1;

/// Validated wire protocol: little-endian integers and length-prefixed UTF-16 text, with all bounds checked on decode.
#[derive(Default)]
pub struct Output(pub Vec<u8>);
impl Output {
    pub fn new() -> Self {
        Self(Vec::new())
    }
    pub fn number(&mut self, n: usize) {
        self.0.extend_from_slice(&(n as u32).to_le_bytes());
    }
    /// Single capacity check per fixed record; u32 slices have no padding and can be copied as contiguous little-endian bytes.
    #[inline]
    fn record<const N: usize>(&mut self, values: [u32; N]) {
        let values = values.map(u32::to_le);
        let bytes = unsafe {
            std::slice::from_raw_parts(values.as_ptr().cast::<u8>(), std::mem::size_of_val(&values))
        };
        self.0.extend_from_slice(bytes);
    }
    pub fn text(&mut self, s: &[u16]) {
        self.number(s.len());
        #[cfg(target_endian = "little")]
        {
            // The u16 slice is initialized and little-endian layout matches the protocol, so copy in bulk without per-unit growth.
            let bytes = unsafe {
                std::slice::from_raw_parts(s.as_ptr().cast::<u8>(), std::mem::size_of_val(s))
            };
            self.0.extend_from_slice(bytes);
        }
        #[cfg(not(target_endian = "little"))]
        for c in s {
            self.0.extend_from_slice(&c.to_le_bytes());
        }
    }
    fn range(&mut self, range: Range) {
        self.record([range.start as u32, range.end as u32]);
    }
    /// JS already owns the source text: send only structure and slice spans to avoid copying cell text twice.
    pub fn compact_table(&mut self, table: &Option<Table>) {
        self.number(if table.is_some() { TABLE_FORMAT } else { 0 });
        let Some(table) = table else {
            return;
        };
        let rows: usize = table.sections.iter().map(|s| s.rows.len()).sum();
        let caption_bytes = table
            .caption
            .as_ref()
            .and_then(|c| c.id.as_ref())
            .map_or(0, |s| s.len() * 2);
        self.0.reserve(
            table.cells.len() * 36
                + rows * 12
                + table.columns.len() * 8
                + table.sections.len() * 16
                + caption_bytes
                + 64,
        );
        self.number(table.columns.len());
        for c in &table.columns {
            self.record([c.align, c.wrap as u32]);
        }
        self.number(usize::from(table.caption.is_some()));
        if let Some(caption) = &table.caption {
            self.number(usize::from(caption.id.is_some()));
            if let Some(id) = &caption.id {
                self.text(id);
            }
            self.number(caption.bottom as usize);
            self.range(caption.range);
            self.range(caption.content_range);
        }
        self.number(table.sections.len());
        for section in &table.sections {
            self.record([
                u32::from(!section.head),
                section.range.start as u32,
                section.range.end as u32,
                section.rows.len() as u32,
            ]);
            for row in &section.rows {
                self.record([
                    row.range.start as u32,
                    row.range.end as u32,
                    row.cells.len() as u32,
                ]);
                for cell in &table.cells[row.cells.clone()] {
                    // Segments guarantees at least a first slice; all cells share one encoding path.
                    let mut segments = cell.segments.iter();
                    let first = segments.next().unwrap();
                    self.record([
                        cell.column as u32,
                        cell.colspan as u32,
                        cell.rowspan as u32,
                        cell.block as u32,
                        cell.range.start as u32,
                        cell.range.end as u32,
                        cell.segments.len() as u32,
                        first.start as u32,
                        first.end as u32,
                    ]);
                    for &segment in segments {
                        self.range(segment);
                    }
                }
            }
        }
        self.range(table.range);
    }
}

pub struct Input<'a> {
    pub bytes: &'a [u8],
    offset: usize,
}
impl<'a> Input<'a> {
    pub fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, offset: 0 }
    }
    pub fn number(&mut self) -> Result<usize, String> {
        let end = self.offset.checked_add(4).ok_or("invalid request length")?;
        let value = self
            .bytes
            .get(self.offset..end)
            .ok_or("truncated request")?;
        self.offset = end;
        Ok(u32::from_le_bytes(value.try_into().unwrap()) as usize)
    }
    pub fn count(&mut self) -> Result<usize, String> {
        let n = self.number()?;
        if n > self.bytes.len() - self.offset {
            return Err("request count exceeds buffer".into());
        }
        Ok(n)
    }
    pub fn capacity(&self, count: usize, min_entry_bytes: usize) -> usize {
        count.min((self.bytes.len() - self.offset) / min_entry_bytes)
    }
    pub fn text(&mut self) -> Result<Text, String> {
        Ok(self.borrowed_text()?.into_owned())
    }
    /// Borrow aligned little-endian UTF-16 for the lifetime of the input; fall back to per-unit copy if unaligned or big-endian.
    pub fn borrowed_text(&mut self) -> Result<Cow<'a, [u16]>, String> {
        let length = self.count()?;
        let end = self
            .offset
            .checked_add(length.checked_mul(2).ok_or("invalid text length")?)
            .ok_or("invalid text length")?;
        let bytes = self.bytes.get(self.offset..end).ok_or("truncated text")?;
        self.offset = end;
        #[cfg(target_endian = "little")]
        {
            // Bytes are initialized and bounds-checked; every u16 bit pattern is valid and align_to verifies alignment.
            let (prefix, units, suffix) = unsafe { bytes.align_to::<u16>() };
            if prefix.is_empty() && suffix.is_empty() {
                return Ok(Cow::Borrowed(units));
            }
        }
        Ok(Cow::Owned(
            bytes
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect(),
        ))
    }
    pub fn finish(&self) -> Result<(), String> {
        if self.offset == self.bytes.len() {
            Ok(())
        } else {
            Err("trailing request bytes".into())
        }
    }
}
