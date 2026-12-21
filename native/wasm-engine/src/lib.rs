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
fn checked_align_up(value: usize, align: usize) -> Option<usize> {
    if !align.is_power_of_two() {
        return None;
    }
    let mask = align - 1;
    value.checked_add(mask).map(|v| v & !mask)
}

#[inline]
fn normalized_alloc_size(size: usize) -> Option<usize> {
    checked_align_up(size.max(size_of::<FreeNode>()), ALIGN)
}

#[inline]
fn pages_needed_for_alloc(alloc_size: usize) -> Option<usize> {
    alloc_size
        .checked_add(WASM_PAGE_SIZE - 1)
        .map(|n| n / WASM_PAGE_SIZE)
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

    let alloc_size = match normalized_alloc_size(size) {
        Some(n) => n,
        None => return ptr::null_mut(),
    };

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
        if let Some(aligned_pos) = checked_align_up(state.heap_pos, ALIGN) {
            if aligned_pos
                .checked_add(alloc_size)
                .is_some_and(|end| end <= state.heap_end)
            {
                state.heap_pos = aligned_pos + alloc_size;
                return aligned_pos as *mut u8;
            }
        }

        #[cfg(target_arch = "wasm32")]
        {
            let pages_needed = match pages_needed_for_alloc(alloc_size) {
                Some(p) => p,
                None => return ptr::null_mut(),
            };
            let prev_pages = core::arch::wasm32::memory_grow(0, pages_needed);
            if prev_pages == usize::MAX {
                return ptr::null_mut();
            }
            let base = match prev_pages.checked_mul(WASM_PAGE_SIZE) {
                Some(b) => b,
                None => return ptr::null_mut(),
            };
            let grown_bytes = match pages_needed.checked_mul(WASM_PAGE_SIZE) {
                Some(b) => b,
                None => return ptr::null_mut(),
            };
            let new_pos = match base.checked_add(alloc_size) {
                Some(p) => p,
                None => return ptr::null_mut(),
            };
            let new_end = match base.checked_add(grown_bytes) {
                Some(e) => e,
                None => return ptr::null_mut(),
            };
            state.heap_pos = new_pos;
            state.heap_end = new_end;
            base as *mut u8
        }

        #[cfg(not(target_arch = "wasm32"))]
        {
            let _ = (WASM_PAGE_SIZE, pages_needed_for_alloc(alloc_size));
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

    let alloc_size = match normalized_alloc_size(size) {
        Some(n) => n,
        None => return,
    };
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
///
/// # Safety
/// If `states_ptr` is non-null and `count > 0`, it must be valid for reads and
/// writes of `count * 6` contiguous `f64` elements and properly aligned.
#[no_mangle]
pub unsafe extern "C" fn op_wasm_spring_batch(states_ptr: *mut f64, count: usize, dt: f64) {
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
///
/// # Safety
/// If `ptr` is non-null and `len > 0`, it must be valid for reads of `len`
/// contiguous bytes.
#[no_mangle]
pub unsafe extern "C" fn op_wasm_fnv1a(ptr: *const u8, len: usize) -> u32 {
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
///
/// # Safety
/// If `a_ptr` and `b_ptr` are non-null and `pixel_count > 0`, each must be
/// valid for reads of `pixel_count * 4` contiguous bytes.
#[no_mangle]
pub unsafe extern "C" fn op_wasm_rgba_diff(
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


#[cfg(test)]
mod proptests {
    use super::*;
    use proptest::prelude::*;

    proptest! {
        #[test]
        fn prop_checked_align_up_invariants(value in any::<usize>(), shift in 0u32..usize::BITS) {
            let align = 1usize << shift;
            match checked_align_up(value, align) {
                Some(aligned) => {
                    prop_assert!(aligned >= value);
                    prop_assert_eq!(aligned % align, 0);
                    prop_assert!(aligned - value < align);
                    if value % align == 0 {
                        prop_assert_eq!(aligned, value);
                    }
                }
                None => {
                    prop_assert!(value > usize::MAX - (align - 1));
                }
            }
        }

        #[test]
        fn prop_checked_align_up_rejects_non_power_of_two(value in any::<usize>(), align in any::<usize>()) {
            prop_assume!(!align.is_power_of_two());
            prop_assert_eq!(checked_align_up(value, align), None);
        }

        #[test]
        fn prop_pages_needed_invariants(alloc_size in any::<usize>()) {
            match pages_needed_for_alloc(alloc_size) {
                Some(pages) => {
                    let bytes = pages.checked_mul(WASM_PAGE_SIZE).unwrap();
                    prop_assert!(bytes >= alloc_size);
                    prop_assert!(bytes - alloc_size < WASM_PAGE_SIZE);
                }
                None => {
                    prop_assert!(alloc_size > usize::MAX - (WASM_PAGE_SIZE - 1));
                }
            }
        }

        #[test]
        fn prop_compute_spring_and_batch_bit_identical(
            specs in prop::collection::vec(
                (
                    -1000.0f64..1000.0f64,
                    -1000.0f64..1000.0f64,
                    -1000.0f64..1000.0f64,
                    0.0f64..500.0f64,
                    0.0f64..100.0f64,
                    -10.0f64..10.0f64,
                ),
                1..=8,
            ),
            dt in -0.5f64..1.0f64,
        ) {
            let mut packed = Vec::with_capacity(specs.len() * 6);
            let mut expected = Vec::with_capacity(specs.len());
            for &(v, vel, target, stiffness, damping, mass) in &specs {
                packed.extend_from_slice(&[v, vel, target, stiffness, damping, mass]);
                let step_v = op_wasm_spring_step(v, vel, target, dt, stiffness, damping, mass);
                let step_vel = op_wasm_spring_velocity(v, vel, target, dt, stiffness, damping, mass);
                let (cv, cvel) = compute_spring(v, vel, target, dt, stiffness, damping, mass);
                prop_assert_eq!(step_v.to_bits(), cv.to_bits());
                prop_assert_eq!(step_vel.to_bits(), cvel.to_bits());
                expected.push((step_v, step_vel));
            }

            unsafe {
                op_wasm_spring_batch(packed.as_mut_ptr(), specs.len(), dt);
            }

            for (i, (ev, evel)) in expected.into_iter().enumerate() {
                prop_assert_eq!(packed[i * 6].to_bits(), ev.to_bits());
                prop_assert_eq!(packed[i * 6 + 1].to_bits(), evel.to_bits());
            }
        }

        #[test]
        fn prop_fnv1a_deterministic(bytes in prop::collection::vec(any::<u8>(), 0..=256)) {
            let h1 = unsafe { op_wasm_fnv1a(bytes.as_ptr(), bytes.len()) };
            let h2 = unsafe { op_wasm_fnv1a(bytes.as_ptr(), bytes.len()) };
            prop_assert_eq!(h1, h2);

            let mut expected = FNV1A_OFFSET_BASIS;
            for &b in &bytes {
                expected ^= b as u32;
                expected = expected.wrapping_mul(FNV1A_PRIME);
            }
            prop_assert_eq!(h1, expected);
        }

        #[test]
        fn prop_rgba_diff_symmetry_identity_bounds(
            pixel_count in 0usize..=48,
            threshold in any::<u8>(),
            a in prop::collection::vec(any::<u8>(), 48 * 4),
            b in prop::collection::vec(any::<u8>(), 48 * 4),
        ) {
            let byte_len = pixel_count * 4;
            let sa = &a[..byte_len];
            let sb = &b[..byte_len];

            prop_assert_eq!(unsafe { op_wasm_rgba_diff(sa.as_ptr(), sa.as_ptr(), pixel_count, threshold) }, 0);
            let ab = unsafe { op_wasm_rgba_diff(sa.as_ptr(), sb.as_ptr(), pixel_count, threshold) };
            let ba = unsafe { op_wasm_rgba_diff(sb.as_ptr(), sa.as_ptr(), pixel_count, threshold) };
            prop_assert_eq!(ab, ba);
            prop_assert!(ab <= pixel_count as u32);

            let mut ref_diff = 0u32;
            for i in 0..pixel_count {
                let off = i * 4;
                let dr = sa[off].abs_diff(sb[off]);
                let dg = sa[off + 1].abs_diff(sb[off + 1]);
                let db = sa[off + 2].abs_diff(sb[off + 2]);
                let da = sa[off + 3].abs_diff(sb[off + 3]);
                if dr.max(dg).max(db).max(da) > threshold {
                    ref_diff += 1;
                }
            }
            prop_assert_eq!(ab, ref_diff);
        }

        #[test]
        fn prop_int64_shl_semantics(val in any::<i64>(), shift in any::<i64>()) {
            let out = op_wasm_int64_shl(val, shift);
            if !(0..64).contains(&shift) {
                prop_assert_eq!(out, 0);
            } else {
                prop_assert_eq!(out, val.wrapping_shl(shift as u32));
            }
        }

        #[test]
        fn prop_narrow_ptr64_to_32_bounds(ptr64 in any::<u64>()) {
            let out = op_wasm_narrow_ptr64_to_32(ptr64);
            if ptr64 > u32::MAX as u64 {
                prop_assert_eq!(out, 0);
            } else {
                prop_assert_eq!(out as u64, ptr64);
            }
        }
    }

    #[test]
    fn alloc_and_dealloc_overflow_guard() {
        assert!(op_wasm_alloc(0).is_null());
        assert!(op_wasm_alloc(usize::MAX).is_null());
        assert!(op_wasm_alloc(usize::MAX - (ALIGN - 2)).is_null());
        assert_eq!(normalized_alloc_size(usize::MAX), None);

        // Guarded dealloc must return early without corrupting the buffer or free list.
        let mut sentinel = [0xAAu8; 32];
        op_wasm_dealloc(sentinel.as_mut_ptr(), usize::MAX);
        assert_eq!(sentinel, [0xAAu8; 32]);
    }
}

#[cfg(kani)]
mod kani_proofs {
    use super::*;

    #[kani::proof]
    fn proof_checked_align_up() {
        let value: usize = kani::any();
        let shift: u32 = kani::any();
        kani::assume(shift < usize::BITS);
        let align = 1usize << shift;

        match checked_align_up(value, align) {
            Some(aligned) => {
                assert!(aligned >= value);
                assert!(aligned % align == 0);
                assert!(aligned - value < align);
            }
            None => {
                assert!(value > usize::MAX - (align - 1));
            }
        }
    }

    #[kani::proof]
    fn proof_checked_align_up_non_power_of_two() {
        let value: usize = kani::any();
        assert!(checked_align_up(value, 0).is_none());
        assert!(checked_align_up(value, 3).is_none());
        assert!(checked_align_up(value, 6).is_none());
    }

    #[kani::proof]
    fn proof_pages_needed_for_alloc() {
        let alloc_size: usize = kani::any();
        match pages_needed_for_alloc(alloc_size) {
            Some(pages) => {
                let bytes = pages.checked_mul(WASM_PAGE_SIZE).unwrap();
                assert!(bytes >= alloc_size);
                assert!(bytes - alloc_size < WASM_PAGE_SIZE);
            }
            None => {
                assert!(alloc_size > usize::MAX - (WASM_PAGE_SIZE - 1));
            }
        }
    }

    #[kani::proof]
    fn proof_op_wasm_int64_shl() {
        let val: i64 = kani::any();
        let shift: i64 = kani::any();
        let out = op_wasm_int64_shl(val, shift);
        if shift < 0 || shift >= 64 {
            assert_eq!(out, 0);
        } else {
            assert_eq!(out, val.wrapping_shl(shift as u32));
        }
    }

    #[kani::proof]
    fn proof_op_wasm_narrow_ptr64_to_32() {
        let ptr64: u64 = kani::any();
        let out = op_wasm_narrow_ptr64_to_32(ptr64);
        if ptr64 > u32::MAX as u64 {
            assert_eq!(out, 0);
        } else {
            assert_eq!(out as u64, ptr64);
        }
    }

    #[kani::proof]
    fn proof_pixel_exceeds_threshold_and_diff_u64_pair() {
        let va: u64 = kani::any();
        let vb: u64 = kani::any();
        let threshold: u8 = kani::any();

        assert_eq!(diff_u64_pair(va, va, threshold), 0);
        let ab = diff_u64_pair(va, vb, threshold);
        let ba = diff_u64_pair(vb, va, threshold);
        assert_eq!(ab, ba);
        assert!(ab <= 2);

        let pa = va as u32;
        let pb = vb as u32;
        assert!(!pixel_exceeds_threshold(pa, pa, threshold));
        assert_eq!(
            pixel_exceeds_threshold(pa, pb, threshold),
            pixel_exceeds_threshold(pb, pa, threshold)
        );
    }

    #[kani::proof]
    #[kani::unwind(5)]
    fn proof_op_wasm_rgba_diff_identity_bounded() {
        let a: [u8; 36] = kani::any();
        let pixel_count: usize = kani::any();
        let threshold: u8 = kani::any();
        kani::assume((1..=9).contains(&pixel_count));

        assert_eq!(
            unsafe { op_wasm_rgba_diff(a.as_ptr(), a.as_ptr(), pixel_count, threshold) },
            0
        );
    }

    #[kani::proof]
    #[kani::unwind(5)]
    fn proof_op_wasm_rgba_diff_bounded() {
        let a: [u8; 36] = kani::any();
        let b: [u8; 36] = kani::any();
        let pixel_count: usize = kani::any();
        let threshold: u8 = kani::any();
        kani::assume((1..=9).contains(&pixel_count));

        // Proves memory safety (no OOB/overflow/UB across 32-byte, 8-byte, and tail paths)
        // and result bound <= pixel_count. Full symmetry is proved exhaustively for every
        // u64 pair in proof_pixel_exceeds_threshold_and_diff_u64_pair.
        let ab = unsafe { op_wasm_rgba_diff(a.as_ptr(), b.as_ptr(), pixel_count, threshold) };
        assert!(ab <= pixel_count as u32);
    }
}
