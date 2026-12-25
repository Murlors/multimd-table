mod scanner;
mod syntax;

pub use scanner::{Scanner, parse_table, scan_table};
pub(crate) use syntax::{RunMap, delimiter, scan_bounds_into};
pub use syntax::{
    ascii_eq, caption_at, cell_bounds, delimiter_value, indent_columns, label, text, trim,
    trim_end, trim_start, whitespace,
};

pub type Text = Vec<u16>;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Range {
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Column {
    pub align: u32,
    pub wrap: bool,
}

/// Single-line cells store their sole slice inline; only multiline continuations allocate on the heap.
#[derive(Clone, Debug, PartialEq)]
pub struct Segments {
    first: Range,
    following: Vec<Range>,
}
impl Segments {
    pub(crate) fn new(first: Range) -> Self {
        Self {
            first,
            following: Vec::new(),
        }
    }
    pub fn len(&self) -> usize {
        1 + self.following.len()
    }
    pub fn is_empty(&self) -> bool {
        false
    }
    pub fn iter(&self) -> impl Iterator<Item = &Range> {
        std::iter::once(&self.first).chain(&self.following)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Cell {
    pub column: usize,
    pub colspan: usize,
    pub rowspan: usize,
    pub align: u32,
    pub wrap: bool,
    pub block: bool,
    pub segments: Segments,
    pub range: Range,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub cells: std::ops::Range<usize>,
    pub range: Range,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Section {
    pub head: bool,
    pub rows: Vec<Row>,
    pub range: Range,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Caption {
    pub value: Text,
    pub id: Option<Text>,
    pub bottom: bool,
    pub range: Range,
    pub content_range: Range,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Table {
    /// All rows share one contiguous cell buffer; rows store index bounds instead of per-row allocations or copies.
    pub cells: Vec<Cell>,
    pub columns: Vec<Column>,
    pub caption: Option<Caption>,
    pub sections: Vec<Section>,
    pub range: Range,
}

/// Fixed bit positions matching the five explicit JS options; bindings encode the defaults as 24.
#[derive(Clone, Copy, Debug)]
pub struct Options(pub u32);
impl Options {
    pub fn multiline(self) -> bool {
        self.0 & 1 != 0
    }
    pub fn rowspan(self) -> bool {
        self.0 & 2 != 0
    }
    pub fn headerless(self) -> bool {
        self.0 & 4 != 0
    }
    pub fn multibody(self) -> bool {
        self.0 & 8 != 0
    }
    pub fn autolabel(self) -> bool {
        self.0 & 16 != 0
    }
}
