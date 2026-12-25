//! Borrowed handles for phased diagnostics; unused by normal parsing, scanning, and writing calls.

use crate::core::{self, Options, Scanner};
use crate::wire::Output;
use crate::{Buffer, raw_slice, result, writer};

// The model borrows the request buffer; free the model before freeing or mutating the request.
pub struct WriteModel(Result<writer::WriteTable<'static>, String>);

/// Decode a borrowed writer model for phased diagnostics.
///
/// # Safety
/// When `length > 0`, `pointer` must remain valid for at least `length * 2` immutable readable bytes until [`mm_profile_write_free`].
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_profile_write_new(
    pointer: *const u16,
    length: usize,
) -> *mut WriteModel {
    let model = match length.checked_mul(2) {
        Some(byte_len) => writer::decode(unsafe { raw_slice(pointer.cast::<u8>(), byte_len) }),
        None => Err("invalid request length".into()),
    };
    Box::into_raw(Box::new(WriteModel(model)))
}

/// Free a diagnostic writer model.
///
/// # Safety
/// `model` must be a non-null, uniquely owned pointer returned by [`mm_profile_write_new`] and not yet freed.
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_profile_write_free(model: *mut WriteModel) {
    unsafe { drop(Box::from_raw(model)) };
}

/// Run only the core write phase and return the output length.
///
/// # Safety
/// `model` must be a valid, unfreed model pointer whose borrowed request buffer is still alive.
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_profile_write_core(model: *const WriteModel) -> usize {
    match &unsafe { &*model }.0 {
        Ok(table) => std::hint::black_box(writer::stringify(table)).map_or(0, |text| text.len()),
        Err(_) => 0,
    }
}

/// Run only the borrowed scan phase for phased performance probes.
///
/// # Safety
/// When `length > 0`, `pointer` must remain valid for `length` immutable, aligned `u16` values until the returned scanner is freed.
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_profile_scan(
    pointer: *const u16,
    length: usize,
    flags: u32,
) -> *mut Scanner<'static> {
    let source = unsafe { raw_slice(pointer, length) };
    Box::into_raw(Box::new(core::scan_table(source, Options(flags))))
}

/// Run only the model materialization phase and return a heap-allocated model handle.
///
/// # Safety
/// `scanner` must be a valid, unfreed scanner pointer whose borrowed source buffer is still alive.
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_profile_finish(
    scanner: *const Scanner<'static>,
) -> *mut Option<core::Table> {
    Box::into_raw(Box::new(unsafe { &*scanner }.finish()))
}

/// Free a model handle returned by [`mm_profile_finish`].
///
/// # Safety
/// `table` must be a non-null, uniquely owned pointer returned by [`mm_profile_finish`] and not yet freed.
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_profile_model_free(table: *mut Option<core::Table>) {
    unsafe { drop(Box::from_raw(table)) };
}

/// Run only the compact binary encoding phase.
///
/// # Safety
/// `table` must be a valid, unfreed pointer returned by [`mm_profile_finish`].
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_profile_encode(table: *const Option<core::Table>) -> *mut Buffer {
    let mut output = Output::new();
    output.compact_table(unsafe { &*table });
    result(output)
}
