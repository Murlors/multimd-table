use pyo3::{exceptions::PyOverflowError, ffi, prelude::*, types::PyBytes};

/// 直接读取 CPython PEP 393 字符缓冲并保留孤立代理项，避免编解码器查找与中间 bytes 拷贝。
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

/// CPython 直接从 UTF-16 构建 str，避免逐单元格产生 UTF-8 中间字符串。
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
    // units 在解码期间有效；CPython 复制结果，返回对象不借用 Rust 内存。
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
