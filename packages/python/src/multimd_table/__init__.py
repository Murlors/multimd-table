"""Core MultiMarkdown table API; source offsets in models are measured in UTF-16 code units."""

from collections.abc import Mapping
from types import MappingProxyType

from ._native import TableScanner, cell_bounds, parse_table, stringify_table
from .types import (
    Alignment, Caption, Cell, Column, ExpandedCell, Options, Range, Row, Section,
    Table, WriteCaption, WriteCell, WriteColumn, WriteRow, WriteSection, WriteTable,
)

__all__ = [
    "TableScanner", "cell_bounds", "parse_table", "stringify_table", "expand_section",
    "defaults", "Alignment", "Caption", "Cell", "Column", "ExpandedCell", "Options",
    "Range", "Row", "Section", "Table", "WriteCaption", "WriteCell", "WriteColumn",
    "WriteRow", "WriteSection", "WriteTable",
]

defaults: Mapping[str, bool] = MappingProxyType({
    "multiline": False, "rowspan": False, "headerless": False,
    "multibody": True, "autolabel": True,
})


def expand_section(section: Section) -> list[list[ExpandedCell | None]]:
    """Expand merged cells for a single section; origin preserves input cell identity and uncovered holes are None."""
    rows = section["rows"]
    width = 0
    for row in rows:
        for cell in row["cells"]:
            if cell["column"] < 0:
                raise ValueError("Column index must be nonnegative")
            end = cell["column"] + cell["colspan"]
            if end > width:
                width = end
    grid: list[list[ExpandedCell | None]] = [[None] * width for _ in rows]
    for row_index, row in enumerate(rows):
        for cell in row["cells"]:
            for down in range(min(cell["rowspan"], len(rows) - row_index)):
                for right in range(cell["colspan"]):
                    grid[row_index + down][cell["column"] + right] = {
                        "value": cell["value"], "origin": cell,
                        "inherited": down > 0 or right > 0,
                    }
    return grid
