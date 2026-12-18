#![cfg_attr(target_arch = "wasm32", no_std)]

use core::cell::UnsafeCell;
use core::mem::size_of;
use core::ptr;
use core::slice;

const FNV1A_OFFSET_BASIS: u32 = 2_166_136_261;
const FNV1A_PRIME: u32 = 16_777_619;

const ALIGN: usize = 8;
const WASM_PAGE_SIZE: usize = 65_536;

#[repr(C)]
struct FreeNode {
    size: usize,
    next: *mut FreeNode,
}

struct AllocState {
    free_list: *mut FreeNode,
    heap_pos: usize,
    heap_end: usize,
}

struct SyncAllocState(UnsafeCell<AllocState>);
unsafe impl Sync for SyncAllocState {}

static ALLOC_STATE: SyncAllocState = SyncAllocState(UnsafeCell::new(AllocState {
    free_list: ptr::null_mut(),
    heap_pos: 0,
    heap_end: 0,
}));

#[inline]
fn align_up(value: usize, align: usize) -> usize {
    (value.saturating_add(align - 1)) & !(align - 1)
}

#[inline]
fn normalized_alloc_size(size: usize) -> usize {
    align_up(size.max(size_of::<FreeNode>()), ALIGN)
}

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

/// Allocates `size` bytes in WASM linear memory (8-byte aligned) using a
/// free-list + on-demand `memory.grow` bump allocator.
#[no_mangle]
pub extern "C" fn op_wasm_alloc(size: usize) -> *mut u8 {
    if size == 0 {
        return ptr::null_mut();
    }

    let alloc_size = normalized_alloc_size(size);

    unsafe {
        let state = &mut *ALLOC_STATE.0.get();

        // 1. First-fit search in free list.
        let mut prev: *mut *mut FreeNode = &mut state.free_list;
        let mut curr = state.free_list;
        while !curr.is_null() {
            let block_size = (*curr).size;
            if block_size >= alloc_size {
                let next = (*curr).next;
                let remainder = block_size - alloc_size;
                if remainder >= size_of::<FreeNode>() + ALIGN {
                    let split_ptr = (curr as *mut u8).add(alloc_size) as *mut FreeNode;
                    (*split_ptr).size = remainder;
                    (*split_ptr).next = next;
                    *prev = split_ptr;
                } else {
                    *prev = next;
                }
                return curr as *mut u8;
            }
            prev = &mut (*curr).next;
            curr = (*curr).next;
        }

        // 2. Bump-allocate from current grown arena, growing linear memory if needed.
        let aligned_pos = align_up(state.heap_pos, ALIGN);
        if aligned_pos.saturating_add(alloc_size) <= state.heap_end {
            state.heap_pos = aligned_pos + alloc_size;
            return aligned_pos as *mut u8;
        }

        #[cfg(target_arch = "wasm32")]
        {
            let pages_needed = (alloc_size + WASM_PAGE_SIZE - 1) / WASM_PAGE_SIZE;
            let prev_pages = core::arch::wasm32::memory_grow(0, pages_needed);
            if prev_pages == usize::MAX {
                return ptr::null_mut();
            }
            let base = prev_pages * WASM_PAGE_SIZE;
            state.heap_pos = base + alloc_size;
            state.heap_end = base + pages_needed * WASM_PAGE_SIZE;
            base as *mut u8
        }

        #[cfg(not(target_arch = "wasm32"))]
        {
            let _ = WASM_PAGE_SIZE;
            ptr::null_mut()
        }
    }
}

/// Returns a previously allocated buffer to the internal free list.
#[no_mangle]
pub extern "C" fn op_wasm_dealloc(ptr: *mut u8, size: usize) {
    if ptr.is_null() || size == 0 {
        return;
    }

    let alloc_size = normalized_alloc_size(size);
    unsafe {
        let state = &mut *ALLOC_STATE.0.get();
        let node = ptr as *mut FreeNode;
        (*node).size = alloc_size;
        (*node).next = state.free_list;
        state.free_list = node;
    }
}

const SPRING_MAX_SUBSTEP_SEC: f64 = 1.0 / 120.0;
const SPRING_MAX_FRAME_DT_SEC: f64 = 0.25;

#[inline]
fn compute_spring(
    value: f64,
    velocity: f64,
    target: f64,
    dt: f64,
    stiffness: f64,
    damping: f64,
    mass: f64,
) -> (f64, f64) {
    if !(dt > 0.0) {
        return (value, velocity);
    }
    let safe_mass = if mass.is_finite() && mass > 0.0 {
        mass
    } else {
        1.0
    };

    // Same substepping as fallbackStepSpring (ffi.ts) and op_step_spring (C++).
    let total_dt = dt.min(SPRING_MAX_FRAME_DT_SEC);
    // no_std has no f64::ceil; x is bounded to (-1, 30] here, so integer ceil is exact.
    let x = total_dt / SPRING_MAX_SUBSTEP_SEC - 1e-3;
    let truncated = x as u32;
    let ceiled = if (truncated as f64) < x { truncated + 1 } else { truncated };
    let substeps = if ceiled < 1 { 1 } else { ceiled };
    let h = total_dt / substeps as f64;

    let mut next_value = value;
    let mut next_velocity = velocity;
    for _ in 0..substeps {
        let displacement = next_value - target;
        let spring_force = -stiffness * displacement;
        let damping_force = -damping * next_velocity;
        let acceleration = (spring_force + damping_force) / safe_mass;
        next_velocity = next_velocity + acceleration * h;
        next_value = next_value + next_velocity * h;
    }
    (next_value, next_velocity)
}

/// Advances a Core Animation-style damped harmonic spring by `dt` seconds
/// and returns the next position value.
#[no_mangle]
pub extern "C" fn op_wasm_spring_step(
    value: f64,
    velocity: f64,
    target: f64,
    dt: f64,
    stiffness: f64,
    damping: f64,
    mass: f64,
) -> f64 {
    compute_spring(value, velocity, target, dt, stiffness, damping, mass).0
}

/// Advances a Core Animation-style damped harmonic spring by `dt` seconds
/// and returns the next velocity.
#[no_mangle]
pub extern "C" fn op_wasm_spring_velocity(
    value: f64,
    velocity: f64,
    target: f64,
    dt: f64,
    stiffness: f64,
    damping: f64,
    mass: f64,
) -> f64 {
    compute_spring(value, velocity, target, dt, stiffness, damping, mass).1
}

/// Advances `count` packed springs in place in a single JS↔Wasm call.
/// Each spring occupies 6 contiguous `f64` slots:
/// `[value, velocity, target, stiffness, damping, mass]`.
/// Updates `value` (slot 0) and `velocity` (slot 1) in place, bit-identical to
/// `op_wasm_spring_step` / `op_wasm_spring_velocity`.
#[no_mangle]
pub extern "C" fn op_wasm_spring_batch(states_ptr: *mut f64, count: usize, dt: f64) {
    if states_ptr.is_null() || count == 0 || !(dt > 0.0) {
        return;
    }
    let total_f64s = match count.checked_mul(6) {
        Some(n) => n,
        None => return,
    };

    // Hoist substep calculation once per batch (bit-identical to compute_spring).
    let total_dt = dt.min(SPRING_MAX_FRAME_DT_SEC);
    let x = total_dt / SPRING_MAX_SUBSTEP_SEC - 1e-3;
    let truncated = x as u32;
    let ceiled = if (truncated as f64) < x { truncated + 1 } else { truncated };
    let substeps = if ceiled < 1 { 1 } else { ceiled };
    let h = total_dt / substeps as f64;

    unsafe {
        let mut i = 0;
        while i < total_f64s {
            let p = states_ptr.add(i);
            let mut next_value = *p;
            let mut next_velocity = *p.add(1);
            let target = *p.add(2);
            let stiffness = *p.add(3);
            let damping = *p.add(4);
            let mass = *p.add(5);
            let safe_mass = if mass.is_finite() && mass > 0.0 {
                mass
            } else {
                1.0
            };

            let mut s = 0;
            while s < substeps {
                let displacement = next_value - target;
                let spring_force = -stiffness * displacement;
                let damping_force = -damping * next_velocity;
                let acceleration = (spring_force + damping_force) / safe_mass;
                next_velocity = next_velocity + acceleration * h;
                next_value = next_value + next_velocity * h;
                s += 1;
            }

            *p = next_value;
            *p.add(1) = next_velocity;
            i += 6;
        }
    }
}

/// Computes a deterministic 32-bit FNV-1a hash over `len` bytes at `ptr`.
#[no_mangle]
pub extern "C" fn op_wasm_fnv1a(ptr: *const u8, len: usize) -> u32 {
    let mut hash = FNV1A_OFFSET_BASIS;
    if ptr.is_null() || len == 0 {
        return hash;
    }

    let bytes = unsafe { slice::from_raw_parts(ptr, len) };
    let mut i = 0;
    while i < bytes.len() {
        hash ^= bytes[i] as u32;
        hash = hash.wrapping_mul(FNV1A_PRIME);
        i += 1;
    }
    hash
}

#[inline(always)]
fn pixel_exceeds_threshold(pa: u32, pb: u32, threshold: u8) -> bool {
    let dr = (pa as u8).abs_diff(pb as u8);
    let dg = ((pa >> 8) as u8).abs_diff((pb >> 8) as u8);
    let db = ((pa >> 16) as u8).abs_diff((pb >> 16) as u8);
    let da = ((pa >> 24) as u8).abs_diff((pb >> 24) as u8);
    dr.max(dg).max(db).max(da) > threshold
}

#[inline(never)]
fn diff_u64_pair(va: u64, vb: u64, threshold: u8) -> u32 {
    let mut c: u32 = 0;
    let pa0 = va as u32;
    let pb0 = vb as u32;
    if pa0 != pb0 && pixel_exceeds_threshold(pa0, pb0, threshold) {
        c += 1;
    }
    let pa1 = (va >> 32) as u32;
    let pb1 = (vb >> 32) as u32;
    if pa1 != pb1 && pixel_exceeds_threshold(pa1, pb1, threshold) {
        c += 1;
    }
    c
}

/// Compares two tightly-packed RGBA8 buffers (`pixel_count * 4` bytes).
/// Counts pixels where max(|dR|, |dG|, |dB|, |dA|) > threshold.
/// Uses a fast 4x `u64` (8-pixel / 32-byte) equality skip before per-channel diffing.
#[no_mangle]
pub extern "C" fn op_wasm_rgba_diff(
    a_ptr: *const u8,
    b_ptr: *const u8,
    pixel_count: usize,
    threshold: u8,
) -> u32 {
    if a_ptr.is_null() || b_ptr.is_null() || pixel_count == 0 || a_ptr == b_ptr {
        return 0;
    }

    let byte_len = match pixel_count.checked_mul(4) {
        Some(n) => n,
        None => return 0,
    };

    let mut diff_count: u32 = 0;
    let mut off: usize = 0;
    let chunk32_end = byte_len & !31;
    let chunk8_end = byte_len & !7;

    unsafe {
        // Fast path: 8 pixels (32 bytes = 4x u64) per iteration with single branch on equal chunks.
        while off < chunk32_end {
            let a0 = ptr::read_unaligned(a_ptr.add(off) as *const u64);
            let b0 = ptr::read_unaligned(b_ptr.add(off) as *const u64);
            let a1 = ptr::read_unaligned(a_ptr.add(off + 8) as *const u64);
            let b1 = ptr::read_unaligned(b_ptr.add(off + 8) as *const u64);
            let a2 = ptr::read_unaligned(a_ptr.add(off + 16) as *const u64);
            let b2 = ptr::read_unaligned(b_ptr.add(off + 16) as *const u64);
            let a3 = ptr::read_unaligned(a_ptr.add(off + 24) as *const u64);
            let b3 = ptr::read_unaligned(b_ptr.add(off + 24) as *const u64);
            if ((a0 ^ b0) | (a1 ^ b1) | (a2 ^ b2) | (a3 ^ b3)) != 0 {
                if a0 != b0 {
                    diff_count = diff_count.wrapping_add(diff_u64_pair(a0, b0, threshold));
                }
                if a1 != b1 {
                    diff_count = diff_count.wrapping_add(diff_u64_pair(a1, b1, threshold));
                }
                if a2 != b2 {
                    diff_count = diff_count.wrapping_add(diff_u64_pair(a2, b2, threshold));
                }
                if a3 != b3 {
                    diff_count = diff_count.wrapping_add(diff_u64_pair(a3, b3, threshold));
                }
            }
            off += 32;
        }

        while off < chunk8_end {
            let va = ptr::read_unaligned(a_ptr.add(off) as *const u64);
            let vb = ptr::read_unaligned(b_ptr.add(off) as *const u64);
            if va != vb {
                diff_count = diff_count.wrapping_add(diff_u64_pair(va, vb, threshold));
            }
            off += 8;
        }

        if off < byte_len {
            let pa = ptr::read_unaligned(a_ptr.add(off) as *const u32);
            let pb = ptr::read_unaligned(b_ptr.add(off) as *const u32);
            if pa != pb && pixel_exceeds_threshold(pa, pb, threshold) {
                diff_count = diff_count.wrapping_add(1);
            }
        }
    }

    diff_count
}

/// 64-bit integer left shift preserving iOS 64-bit `Int` semantics in Wasm
/// (e.g. `1i64 << 40 == 1_099_511_627_776`, avoiding 32-bit overflow to `0`).
#[no_mangle]
pub extern "C" fn op_wasm_int64_shl(val: i64, shift: i64) -> i64 {
    if shift < 0 || shift >= 64 {
        return 0;
    }
    val.wrapping_shl(shift as u32)
}

/// Converts an IEEE-754 `f64` to a signed 64-bit integer without 32-bit
/// truncation traps (e.g. `Int(1.79e12) == 1_790_000_000_000`).
#[no_mangle]
pub extern "C" fn op_wasm_int64_from_f64(val: f64) -> i64 {
    if !val.is_finite() {
        return 0;
    }
    val as i64
}

/// Returns `8`, matching 64-bit iOS `MemoryLayout<Int>.size == 8` / `sizeof(size_t)`.
#[no_mangle]
pub extern "C" fn op_wasm_size_t_bytes() -> u32 {
    8
}

/// Narrows a 64-bit iOS linear address to a 32-bit browser Wasm linear memory
/// address at the browser boundary. Returns `0` (error sentinel) if `ptr64`
/// exceeds the 4 GiB (`u32::MAX`) browser linear memory cap.
#[no_mangle]
pub extern "C" fn op_wasm_narrow_ptr64_to_32(ptr64: u64) -> u32 {
    if ptr64 > (u32::MAX as u64) {
        0
    } else {
        ptr64 as u32
    }
}

