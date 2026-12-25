pub mod core;
#[cfg(not(target_arch = "wasm32"))]
mod json;
mod profile;
pub mod wire;
pub mod writer;

// 保留已有 Rust 路径和 C ABI 符号，诊断实现独立维护。
pub use profile::*;

use core::{Options, Scanner};
use wire::Output;

pub struct Buffer(Vec<u8>);
fn result(output: Output) -> *mut Buffer {
    Box::into_raw(Box::new(Buffer(output.0)))
}
fn text_result(value: Result<Vec<u16>, String>) -> *mut Buffer {
    let mut out = Output::new();
    match value {
        Ok(value) => {
            out.0.reserve(8 + value.len() * 2);
            out.number(0);
            out.text(&value);
        }
        Err(error) => {
            let units = core::text(&error);
            out.0.reserve(8 + units.len() * 2);
            out.number(1);
            out.text(&units);
        }
    }
    result(out)
}

/// 长度为空时容忍 NULL 指针，避免 C ABI 传入 `(NULL, 0)` 触发 Rust UB。
pub(crate) unsafe fn raw_slice<'a, T>(pointer: *const T, length: usize) -> &'a [T] {
    if length == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(pointer, length) }
    }
}

// 此 ABI 只供受控绑定调用。分配与释放必须配对，指针/长度由绑定负责保存。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub extern "C" fn mm_alloc(length: usize) -> *mut u16 {
    Box::into_raw(vec![0_u16; length].into_boxed_slice()) as *mut u16
}
/// 释放由 [`mm_alloc`] 分配的 UTF-16 缓冲区。
///
/// # Safety
/// `pointer` 须为空指针，或为 [`mm_alloc`] 返回且尚未释放的同一 `(pointer, length)` 对。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_free(pointer: *mut u16, length: usize) {
    if pointer.is_null() {
        return;
    }
    unsafe {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(
            pointer, length,
        )));
    }
}
/// 返回结果缓冲区的只读字节指针。
///
/// # Safety
/// `buffer` 须为本模块返回且尚未通过 [`mm_result_free`] 释放的有效非空指针。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_result_ptr(buffer: *const Buffer) -> *const u8 {
    unsafe { (*buffer).0.as_ptr() }
}
/// 返回结果缓冲区的字节长度。
///
/// # Safety
/// `buffer` 须为本模块返回且尚未通过 [`mm_result_free`] 释放的有效非空指针。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_result_len(buffer: *const Buffer) -> usize {
    unsafe { (*buffer).0.len() }
}
/// 释放本模块返回的结果缓冲区。
///
/// # Safety
/// `buffer` 须为空指针，或为本模块返回且尚未释放的唯一所有权指针。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_result_free(buffer: *mut Buffer) {
    if !buffer.is_null() {
        unsafe {
            drop(Box::from_raw(buffer));
        }
    }
}

/// 解析 UTF-16 表格并返回 JSON 结果缓冲区。
///
/// # Safety
/// 当 `length > 0` 时，`pointer` 须指向至少 `length` 个可读且对齐的 `u16`。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
#[cfg(not(target_arch = "wasm32"))]
pub unsafe extern "C" fn mm_parse_json(
    pointer: *const u16,
    length: usize,
    flags: u32,
) -> *mut Buffer {
    let source = unsafe { raw_slice(pointer, length) };
    Box::into_raw(Box::new(Buffer(json::encode(
        &core::parse_table(source, Options(flags)),
        source,
    ))))
}
/// 解析 UTF-16 表格并返回紧凑二进制结果缓冲区。
///
/// # Safety
/// 当 `length > 0` 时，`pointer` 须指向至少 `length` 个可读且对齐的 `u16`。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_parse_compact(
    pointer: *const u16,
    length: usize,
    flags: u32,
) -> *mut Buffer {
    let source = unsafe { raw_slice(pointer, length) };
    let mut output = Output::new();
    output.compact_table(&core::parse_table(source, Options(flags)));
    result(output)
}
/// 扫描单行管道边界并返回二进制结果缓冲区。
///
/// # Safety
/// 当 `length > 0` 时，`pointer` 须指向至少 `length` 个可读且对齐的 `u16`。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_bounds(pointer: *const u16, length: usize) -> *mut Buffer {
    let source = unsafe { raw_slice(pointer, length) };
    let bounds = core::cell_bounds(source);
    let mut out = Output::new();
    out.0.reserve(4 + bounds.len() * 4);
    out.number(bounds.len());
    for bound in bounds {
        out.number(bound as usize);
    }
    result(out)
}
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub extern "C" fn mm_scanner_new(flags: u32) -> *mut Scanner<'static> {
    Box::into_raw(Box::new(Scanner::new(Options(flags))))
}
/// 与 JS 扫描器的可变 options 保持一致，不改写已经接受的物理行。
///
/// # Safety
/// `scanner` 须为 [`mm_scanner_new`] 返回且尚未释放的有效可变指针，且无并发别名访问。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_scanner_options(scanner: *mut Scanner<'static>, flags: u32) {
    unsafe {
        (*scanner).options = Options(flags);
    }
}
/// 释放增量扫描器实例。
///
/// # Safety
/// `scanner` 须为空指针，或为 [`mm_scanner_new`] / 诊断接口返回且尚未释放的唯一所有权指针。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_scanner_free(scanner: *mut Scanner<'static>) {
    if !scanner.is_null() {
        unsafe {
            drop(Box::from_raw(scanner));
        }
    }
}
/// 向增量扫描器追加一行 UTF-16 文本。
///
/// # Safety
/// `scanner` 须为有效且独占的扫描器指针；当 `length > 0` 时 `pointer` 须指向 `length` 个可读且对齐的 `u16`。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_scanner_push(
    scanner: *mut Scanner<'static>,
    pointer: *const u16,
    length: usize,
    offset: usize,
) -> u32 {
    let scanner = unsafe { &mut *scanner };
    let accepted = scanner.push(unsafe { raw_slice(pointer, length) }, offset);
    (scanner.flags() << 1) | u32::from(accepted)
}
/// 生成当前扫描器快照的紧凑二进制编码。
///
/// # Safety
/// `scanner` 须为尚未释放的有效扫描器指针。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_scanner_finish_compact(
    scanner: *const Scanner<'static>,
) -> *mut Buffer {
    let mut output = Output::new();
    output.compact_table(&unsafe { &*scanner }.finish());
    result(output)
}
/// 解码写出请求并生成规范 Markdown 表格。
///
/// # Safety
/// 当 `length > 0` 时，`pointer` 须指向至少 `length * 2` 个可读字节。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_write(pointer: *const u16, length: usize) -> *mut Buffer {
    // Writer 请求是字节协议，length 仍按分配时的 UTF-16 单元数传入。
    let Some(byte_len) = length.checked_mul(2) else {
        return text_result(Err("invalid request length".into()));
    };
    let bytes = unsafe { raw_slice(pointer.cast::<u8>(), byte_len) };
    text_result(writer::decode_and_write(bytes))
}
