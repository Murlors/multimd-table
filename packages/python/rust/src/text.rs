use pyo3::{exceptions::PyOverflowError, ffi, prelude::*, types::PyBytes};

/// Read CPython's PEP 393 character buffer directly while preserving lone surrogates, avoiding codec lookup and intermediate bytes copies.
pub fn from_python(value: &Bound<'_, pyo3::types::PyString>) -> PyResult<Vec<u16>> {
    let ptr = value.as_ptr();
    unsafe {
        let len = ffi::PyUnicode_GET_LENGTH(ptr) as usize;
        let data = ffi::PyUnicode_DATA(ptr);
        match ffi::PyUnicode_KIND(ptr) {
            ffi::PyUnicode_1BYTE_KIND => {
                let bytes = std::slice::from_raw_parts(data.cast::<u8>(), len);
                let mut out = Vec::with_capacity(len);
                for &b in bytes {
                    out.push(u16::from(b));
                }
                Ok(out)
            }
            ffi::PyUnicode_2BYTE_KIND => {
                Ok(std::slice::from_raw_parts(data.cast::<u16>(), len).to_vec())
            }
            ffi::PyUnicode_4BYTE_KIND => {
                let chars = std::slice::from_raw_parts(data.cast::<u32>(), len);
                let mut out = Vec::with_capacity(len);
                for &code in chars {
                    if code <= 0xffff {
                        out.push(code as u16);
                    } else {
                        let v = code - 0x10000;
                        out.push(0xd800 + (v >> 10) as u16);
                        out.push(0xdc00 + (v & 0x3ff) as u16);
                    }
                }
                Ok(out)
            }
            _ => {
                let encoded = Bound::from_owned_ptr_or_err(
                    value.py(),
                    ffi::PyUnicode_AsEncodedString(
                        ptr,
                        c"utf-16-le".as_ptr(),
                        c"surrogatepass".as_ptr(),
                    ),
                )?;
                let bytes = encoded.cast::<PyBytes>()?.as_bytes();
                Ok(bytes
                    .chunks_exact(2)
                    .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                    .collect())
            }
        }
    }
}

/// Build a Python str directly from UTF-16 to avoid intermediate UTF-8 strings per cell.
pub fn to_python<'py>(py: Python<'py>, units: &[u16]) -> PyResult<Bound<'py, PyAny>> {
    let length = units
        .len()
        .checked_mul(2)
        .and_then(|n| isize::try_from(n).ok())
        .ok_or_else(|| PyOverflowError::new_err("Text exceeds the Python string size limit"))?;
    let mut order = if cfg!(target_endian = "little") {
        -1
    } else {
        1
    };
    // units stays valid during decoding; CPython copies the result so the returned str does not borrow Rust memory.
    unsafe {
        Bound::from_owned_ptr_or_err(
            py,
            ffi::PyUnicode_DecodeUTF16(
                units.as_ptr().cast(),
                length,
                c"surrogatepass".as_ptr(),
                &mut order,
            ),
        )
    }
}
