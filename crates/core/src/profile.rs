//! 分阶段诊断使用的借用句柄；不参与普通解析、扫描和写回调用。

use crate::core::{self, Options, Scanner};
use crate::wire::Output;
use crate::{Buffer, raw_slice, result, writer};

// 模型借用请求缓冲区；释放模型后才能释放或改写请求。
pub struct WriteModel(Result<writer::WriteTable<'static>, String>);

/// 解码分阶段诊断用的借用写出模型。
///
/// # Safety
/// 当 `length > 0` 时，`pointer` 须在 [`mm_profile_write_free`] 之前持续指向至少 `length * 2` 个不可变可读字节。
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

/// 释放诊断写出模型。
///
/// # Safety
/// `model` 须为 [`mm_profile_write_new`] 返回且尚未释放的非空唯一所有权指针。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_profile_write_free(model: *mut WriteModel) {
    unsafe { drop(Box::from_raw(model)) };
}

/// 仅执行核心写出阶段并返回输出长度。
///
/// # Safety
/// `model` 须为尚未释放的有效模型指针，且其借用的底层请求缓冲区仍有效。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_profile_write_core(model: *const WriteModel) -> usize {
    match &unsafe { &*model }.0 {
        Ok(table) => std::hint::black_box(writer::stringify(table)).map_or(0, |text| text.len()),
        Err(_) => 0,
    }
}

/// 仅执行借用扫描阶段供分阶段性能探针使用。
///
/// # Safety
/// 当 `length > 0` 时，`pointer` 须在释放返回扫描器前持续指向 `length` 个不可变且对齐的 `u16`。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_profile_scan(
    pointer: *const u16,
    length: usize,
    flags: u32,
) -> *mut Scanner<'static> {
    let source = unsafe { raw_slice(pointer, length) };
    Box::into_raw(Box::new(core::scan_table(source, Options(flags))))
}

/// 仅执行模型物化阶段并返回堆分配模型句柄。
///
/// # Safety
/// `scanner` 须为尚未释放的有效扫描器指针，且其借用的源缓冲区仍有效。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_profile_finish(
    scanner: *const Scanner<'static>,
) -> *mut Option<core::Table> {
    Box::into_raw(Box::new(unsafe { &*scanner }.finish()))
}

/// 释放 [`mm_profile_finish`] 返回的模型句柄。
///
/// # Safety
/// `table` 须为 [`mm_profile_finish`] 返回且尚未释放的非空唯一所有权指针。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_profile_model_free(table: *mut Option<core::Table>) {
    unsafe { drop(Box::from_raw(table)) };
}

/// 仅执行紧凑二进制编码阶段。
///
/// # Safety
/// `table` 须为 [`mm_profile_finish`] 返回且尚未释放的有效指针。
#[cfg_attr(feature = "c-abi", unsafe(no_mangle))]
pub unsafe extern "C" fn mm_profile_encode(table: *const Option<core::Table>) -> *mut Buffer {
    let mut output = Output::new();
    output.compact_table(unsafe { &*table });
    result(output)
}
