use crate::text;
use multimd_table_core::{
    core::Column,
    writer::{WriteCaption, WriteCell, WriteSection, WriteTable},
};
use pyo3::{
    exceptions::{PyTypeError, PyValueError},
    intern,
    prelude::*,
    types::{PyBool, PyDict, PyInt, PyList, PyString},
};
use std::borrow::Cow;

fn required<'py>(
    dict: &Bound<'py, PyDict>,
    key: &Bound<'py, PyString>,
) -> PyResult<Bound<'py, PyAny>> {
    dict.get_item(key)?
        .ok_or_else(|| PyValueError::new_err(format!("Missing field '{key}'")))
}
fn number(value: &Bound<'_, PyAny>) -> PyResult<usize> {
    if value.is_instance_of::<PyBool>() || !value.is_instance_of::<PyInt>() {
        return Err(PyTypeError::new_err(
            "Writer indices and spans must be integers",
        ));
    }
    value.extract::<u32>().map(|n| n as usize).map_err(|_| {
        PyValueError::new_err("Writer indices and spans must be between 0 and 2**32 - 1")
    })
}
fn optional_number<'py>(
    dict: &Bound<'py, PyDict>,
    key: &Bound<'py, PyString>,
    default: usize,
) -> PyResult<usize> {
    dict.get_item(key)?
        .map_or(Ok(default), |value| number(&value))
}
fn boolean<'py>(dict: &Bound<'py, PyDict>, key: &Bound<'py, PyString>) -> PyResult<bool> {
    dict.get_item(key)?
        .map_or(Ok(false), |value| value.extract())
}
fn string(value: &Bound<'_, PyAny>) -> PyResult<Cow<'static, [u16]>> {
    Ok(Cow::Owned(text::from_python(value.cast::<PyString>()?)?))
}

/// Convert the host model only; grid coverage, span boundaries, and content representability are still validated by the core.
pub fn model(table: &Bound<'_, PyDict>) -> PyResult<WriteTable<'static>> {
    let py = table.py();
    let k_columns = intern!(py, "columns");
    let k_align = intern!(py, "align");
    let k_wrap = intern!(py, "wrap");
    let k_sections = intern!(py, "sections");
    let k_kind = intern!(py, "kind");
    let k_rows = intern!(py, "rows");
    let k_cells = intern!(py, "cells");
    let k_column = intern!(py, "column");
    let k_colspan = intern!(py, "colspan");
    let k_rowspan = intern!(py, "rowspan");
    let k_block = intern!(py, "block");
    let k_value = intern!(py, "value");
    let k_caption = intern!(py, "caption");
    let k_id = intern!(py, "id");
    let k_side = intern!(py, "side");

    let column_list = required(table, k_columns)?.cast_into::<PyList>()?;
    let mut columns = Vec::with_capacity(column_list.len());
    for column in column_list {
        let column = column.cast::<PyDict>()?;
        let value = required(column, k_align)?;
        let align = if value.is_none() {
            0
        } else {
            match value.cast::<PyString>()?.to_str()? {
                "left" => 1,
                "center" => 2,
                "right" => 3,
                _ => return Err(PyValueError::new_err("Invalid column alignment")),
            }
        };
        columns.push(Column {
            align,
            wrap: boolean(column, k_wrap)?,
        });
    }
    let section_list = required(table, k_sections)?.cast_into::<PyList>()?;
    let mut sections = Vec::with_capacity(section_list.len());
    for section in section_list {
        let section = section.cast::<PyDict>()?;
        let head = match required(section, k_kind)?.cast::<PyString>()?.to_str()? {
            "head" => true,
            "body" => false,
            _ => {
                return Err(PyValueError::new_err(
                    "Section kind must be 'head' or 'body'",
                ));
            }
        };
        let row_list = required(section, k_rows)?.cast_into::<PyList>()?;
        let mut rows = Vec::with_capacity(row_list.len());
        for row in row_list {
            let row = row.cast::<PyDict>()?;
            let cell_list = required(row, k_cells)?.cast_into::<PyList>()?;
            let mut cells = Vec::with_capacity(cell_list.len());
            for cell in cell_list {
                let cell = cell.cast::<PyDict>()?;
                cells.push(WriteCell {
                    column: number(&required(cell, k_column)?)?,
                    colspan: optional_number(cell, k_colspan, 1)?,
                    rowspan: optional_number(cell, k_rowspan, 1)?,
                    block: boolean(cell, k_block)?,
                    value: string(&required(cell, k_value)?)?,
                });
            }
            rows.push(cells);
        }
        sections.push(WriteSection { head, rows });
    }
    let caption = match table.get_item(k_caption)? {
        Some(value) if !value.is_none() => {
            let caption = value.cast::<PyDict>()?;
            let id = caption
                .get_item(k_id)?
                .map(|value| {
                    if value.is_none() {
                        Ok(None)
                    } else {
                        string(&value).map(Some)
                    }
                })
                .transpose()?;
            let bottom = match required(caption, k_side)?.cast::<PyString>()?.to_str()? {
                "top" => false,
                "bottom" => true,
                _ => {
                    return Err(PyValueError::new_err(
                        "Caption side must be 'top' or 'bottom'",
                    ));
                }
            };
            Some(WriteCaption {
                value: string(&required(caption, k_value)?)?,
                id,
                bottom,
            })
        }
        _ => None,
    };
    Ok(WriteTable {
        columns,
        sections,
        caption,
    })
}
