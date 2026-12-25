pub mod core;
#[cfg(not(target_arch = "wasm32"))]
mod json;
mod profile;
pub mod wire;
pub mod writer;

// Keep existing Rust paths and C ABI symbols; diagnostic helpers live in a separate module.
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

/// Tolerate a NULL pointer when length is zero so C ABI `(NULL, 0)` calls do not trigger Rust UB.
pub(crate) unsafe fn raw_slice<'a, T>(pointer: *const T, length: usize) -> &'a [T] {
    if length == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(pointer, length) }
    }
}

// This ABI is only for controlled bindings. Allocations and frees must be paired; bindings own pointer/length bookkeeping.
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub extern "C" fn mm_alloc(length: usize) -> *mut u16 {
    Box::into_raw(vec![0_u16; length].into_boxed_slice()) as *mut u16
}
/// Free a UTF-16 buffer allocated by [`mm_alloc`].
///
/// # Safety
/// `pointer` must be null or the exact `(pointer, length)` pair returned by [`mm_alloc`] and not yet freed.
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
/// Return the read-only byte pointer of a result buffer.
///
/// # Safety
/// `buffer` must be a valid non-null pointer returned by this module and not yet freed via [`mm_result_free`].
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_result_ptr(buffer: *const Buffer) -> *const u8 {
    unsafe { (*buffer).0.as_ptr() }
}
/// Return the byte length of a result buffer.
///
/// # Safety
/// `buffer` must be a valid non-null pointer returned by this module and not yet freed via [`mm_result_free`].
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_result_len(buffer: *const Buffer) -> usize {
    unsafe { (*buffer).0.len() }
}
/// Free a result buffer returned by this module.
///
/// # Safety
/// `buffer` must be null or a uniquely owned pointer returned by this module and not yet freed.
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_result_free(buffer: *mut Buffer) {
    if !buffer.is_null() {
        unsafe {
            drop(Box::from_raw(buffer));
        }
    }
}

/// Parse a UTF-16 table and return a JSON result buffer.
///
/// # Safety
/// When `length > 0`, `pointer` must point to at least `length` readable, aligned `u16` values.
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
/// Parse a UTF-16 table and return a compact binary result buffer.
///
/// # Safety
/// When `length > 0`, `pointer` must point to at least `length` readable, aligned `u16` values.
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
/// Scan pipe boundaries for a single line and return a binary result buffer.
///
/// # Safety
/// When `length > 0`, `pointer` must point to at least `length` readable, aligned `u16` values.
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
/// Matches the mutable `options` on the JS scanner without rewriting previously accepted physical lines.
///
/// # Safety
/// `scanner` must be a valid, unfreed mutable pointer returned by [`mm_scanner_new`] with no concurrent aliasing.
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_scanner_options(scanner: *mut Scanner<'static>, flags: u32) {
    unsafe {
        (*scanner).options = Options(flags);
    }
}
/// Reset scanner state while preserving allocated internal buffers for reuse.
///
/// # Safety
/// `scanner` must be a valid, unfreed mutable pointer returned by [`mm_scanner_new`] with no concurrent aliasing.
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_scanner_reset(scanner: *mut Scanner<'static>) {
    unsafe {
        (*scanner).reset();
    }
}
/// Free an incremental scanner instance.
///
/// # Safety
/// `scanner` must be null or a uniquely owned pointer returned by [`mm_scanner_new`] or a diagnostic entry point and not yet freed.
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_scanner_free(scanner: *mut Scanner<'static>) {
    if !scanner.is_null() {
        unsafe {
            drop(Box::from_raw(scanner));
        }
    }
}
/// Push one UTF-16 line into the incremental scanner.
///
/// # Safety
/// `scanner` must be a valid, uniquely owned scanner pointer; when `length > 0`, `pointer` must point to `length` readable, aligned `u16` values.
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
/// Encode the current scanner snapshot into the compact binary format.
///
/// # Safety
/// `scanner` must be a valid, unfreed scanner pointer.
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_scanner_finish_compact(
    scanner: *const Scanner<'static>,
) -> *mut Buffer {
    let mut output = Output::new();
    output.compact_table(&unsafe { &*scanner }.finish());
    result(output)
}
/// Decode a write request and serialize a canonical Markdown table.
///
/// # Safety
/// When `length > 0`, `pointer` must point to at least `length * 2` readable bytes.
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_write(pointer: *const u16, length: usize) -> *mut Buffer {
    // Writer requests use a byte protocol, while `length` is still passed in allocated UTF-16 code units.
    let Some(byte_len) = length.checked_mul(2) else {
        return text_result(Err("invalid request length".into()));
    };
    let bytes = unsafe { raw_slice(pointer.cast::<u8>(), byte_len) };
    text_result(writer::decode_and_write(bytes))
}
