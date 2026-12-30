#include "openpeach_engine.hpp"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#if defined(__ARM_NEON) || defined(__aarch64__)
#include <arm_neon.h>
#endif

// Keep `a + b * c` as two rounded operations so results match the TS fallback bit-for-bit.
#pragma STDC FP_CONTRACT OFF

namespace {

constexpr uint32_t kFnv1aOffsetBasis = 2166136261u;
constexpr uint32_t kFnv1aPrime = 16777619u;
constexpr const char* kEngineVersion = "openpeach-engine/0.2.0 (C++20)";
// Mirrors SPRING_MAX_SUBSTEP_SEC / SPRING_MAX_FRAME_DT_SEC in packages/core/src/ffi.ts.
constexpr double kSpringMaxSubstepSec = 1.0 / 120.0;
constexpr double kSpringMaxFrameDtSec = 0.25;

}  // namespace

extern "C" {

OPENPEACH_API int op_step_spring(
    double value,
    double velocity,
    double target,
    double dt,
    double stiffness,
    double damping,
    double mass,
    double precision,
    double* out_value,
    double* out_velocity) {
  const double safe_mass = (std::isfinite(mass) && mass > 0.0) ? mass : 1.0;
  const double safe_precision =
      (std::isfinite(precision) && precision >= 0.0) ? precision : 0.01;

  if (!(dt > 0.0)) {
    const bool at_rest = (std::fabs(value - target) <= safe_precision) &&
                         (std::fabs(velocity) <= safe_precision);
    if (out_value != nullptr) {
      *out_value = value;
    }
    if (out_velocity != nullptr) {
      *out_velocity = velocity;
    }
    return at_rest ? 1 : 0;
  }

  const double total_dt = std::min(dt, kSpringMaxFrameDtSec);
  const int substeps = static_cast<int>(
      std::max(1.0, std::ceil(total_dt / kSpringMaxSubstepSec - 1e-3)));
  const double h = total_dt / static_cast<double>(substeps);

  double next_value = value;
  double next_velocity = velocity;
  for (int i = 0; i < substeps; ++i) {
    const double displacement = next_value - target;
    const double spring_force = -stiffness * displacement;
    const double damping_force = -damping * next_velocity;
    const double acceleration = (spring_force + damping_force) / safe_mass;
    next_velocity = next_velocity + acceleration * h;
    next_value = next_value + next_velocity * h;
  }

  const bool settled =
      (std::fabs(next_value - target) <= safe_precision) &&
      (std::fabs(next_velocity) <= safe_precision);

  if (out_value != nullptr) {
    *out_value = settled ? target : next_value;
  }
  if (out_velocity != nullptr) {
    *out_velocity = settled ? 0.0 : next_velocity;
  }

  return settled ? 1 : 0;
}

OPENPEACH_API uint32_t op_fnv1a_hash(const uint8_t* data, size_t len) {
  uint32_t hash = kFnv1aOffsetBasis;
  if (data == nullptr || len == 0) {
    return hash;
  }

  for (size_t i = 0; i < len; ++i) {
    hash ^= static_cast<uint32_t>(data[i]);
    hash *= kFnv1aPrime;
  }
  return hash;
}

OPENPEACH_API uint64_t op_rgba_diff_count(
    const uint8_t* __restrict a,
    const uint8_t* __restrict b,
    size_t pixel_count,
    uint8_t threshold,
    uint8_t* __restrict out_heatmap) {
  if (a == nullptr || b == nullptr || pixel_count == 0) {
    return 0;
  }

  uint64_t diff_count = 0;
  const int thresh = static_cast<int>(threshold);

  if (out_heatmap == nullptr) {
    size_t i = 0;
#if defined(__ARM_NEON) || defined(__aarch64__)
    if (threshold == 0) {
      const uint32x4_t all_ff = vdupq_n_u32(0xFFFFFFFFu);
      while (i + 16 <= pixel_count) {
        const size_t chunk_end = std::min(pixel_count & ~static_cast<size_t>(15), i + 65536u);
        uint32x4_t acc0 = vdupq_n_u32(0);
        uint32x4_t acc1 = vdupq_n_u32(0);
        for (; i < chunk_end; i += 16) {
          const size_t off = i * 4;
          const uint8x16_t a0 = vld1q_u8(a + off);
          const uint8x16_t b0 = vld1q_u8(b + off);
          const uint8x16_t a1 = vld1q_u8(a + off + 16);
          const uint8x16_t b1 = vld1q_u8(b + off + 16);
          const uint8x16_t a2 = vld1q_u8(a + off + 32);
          const uint8x16_t b2 = vld1q_u8(b + off + 32);
          const uint8x16_t a3 = vld1q_u8(a + off + 48);
          const uint8x16_t b3 = vld1q_u8(b + off + 48);
          const uint32x4_t d0 = vmvnq_u32(vceqq_u32(vreinterpretq_u32_u8(vceqq_u8(a0, b0)), all_ff));
          const uint32x4_t d1 = vmvnq_u32(vceqq_u32(vreinterpretq_u32_u8(vceqq_u8(a1, b1)), all_ff));
          const uint32x4_t d2 = vmvnq_u32(vceqq_u32(vreinterpretq_u32_u8(vceqq_u8(a2, b2)), all_ff));
          const uint32x4_t d3 = vmvnq_u32(vceqq_u32(vreinterpretq_u32_u8(vceqq_u8(a3, b3)), all_ff));
          acc0 = vsubq_u32(acc0, vaddq_u32(d0, d1));
          acc1 = vsubq_u32(acc1, vaddq_u32(d2, d3));
        }
        diff_count += static_cast<uint64_t>(vaddvq_u32(vaddq_u32(acc0, acc1)));
      }
    } else {
      const uint8x16_t vthresh = vdupq_n_u8(threshold);
      const uint32x4_t zero32 = vdupq_n_u32(0);
      while (i + 16 <= pixel_count) {
        const size_t chunk_end = std::min(pixel_count & ~static_cast<size_t>(15), i + 65536u);
        uint32x4_t acc0 = vdupq_n_u32(0);
        uint32x4_t acc1 = vdupq_n_u32(0);
        for (; i < chunk_end; i += 16) {
          const size_t off = i * 4;
          const uint8x16_t g0 = vcgtq_u8(vabdq_u8(vld1q_u8(a + off), vld1q_u8(b + off)), vthresh);
          const uint8x16_t g1 = vcgtq_u8(vabdq_u8(vld1q_u8(a + off + 16), vld1q_u8(b + off + 16)), vthresh);
          const uint8x16_t g2 = vcgtq_u8(vabdq_u8(vld1q_u8(a + off + 32), vld1q_u8(b + off + 32)), vthresh);
          const uint8x16_t g3 = vcgtq_u8(vabdq_u8(vld1q_u8(a + off + 48), vld1q_u8(b + off + 48)), vthresh);
          const uint32x4_t d0 = vmvnq_u32(vceqq_u32(vreinterpretq_u32_u8(g0), zero32));
          const uint32x4_t d1 = vmvnq_u32(vceqq_u32(vreinterpretq_u32_u8(g1), zero32));
          const uint32x4_t d2 = vmvnq_u32(vceqq_u32(vreinterpretq_u32_u8(g2), zero32));
          const uint32x4_t d3 = vmvnq_u32(vceqq_u32(vreinterpretq_u32_u8(g3), zero32));
          acc0 = vsubq_u32(acc0, vaddq_u32(d0, d1));
          acc1 = vsubq_u32(acc1, vaddq_u32(d2, d3));
        }
        diff_count += static_cast<uint64_t>(vaddvq_u32(vaddq_u32(acc0, acc1)));
      }
    }
#endif
    for (; i < pixel_count; ++i) {
      const size_t idx = i * 4;
      const int dr = std::abs(static_cast<int>(a[idx + 0]) - static_cast<int>(b[idx + 0]));
      const int dg = std::abs(static_cast<int>(a[idx + 1]) - static_cast<int>(b[idx + 1]));
      const int db = std::abs(static_cast<int>(a[idx + 2]) - static_cast<int>(b[idx + 2]));
      const int da = std::abs(static_cast<int>(a[idx + 3]) - static_cast<int>(b[idx + 3]));
      if (std::max({dr, dg, db, da}) > thresh) {
        ++diff_count;
      }
    }
    return diff_count;
  }

  size_t i = 0;
#if defined(__ARM_NEON) || defined(__aarch64__)
  {
    const uint8x16_t vthresh = vdupq_n_u8(threshold);
    const uint8x8_t c77 = vdup_n_u8(77);
    const uint8x8_t c150 = vdup_n_u8(150);
    const uint8x8_t c29 = vdup_n_u8(29);
    const uint8x8_t c171 = vdup_n_u8(171);
    const uint8x16_t v255 = vdupq_n_u8(255);
    const uint8x16_t v45 = vdupq_n_u8(45);
    const uint8x16_t v85 = vdupq_n_u8(85);
    const uint8x16_t v1 = vdupq_n_u8(1);
    for (; i + 16 <= pixel_count; i += 16) {
      const size_t off = i * 4;
      const uint8x16x4_t pa = vld4q_u8(a + off);
      const uint8x16x4_t pb = vld4q_u8(b + off);
      const uint8x16_t dr = vabdq_u8(pa.val[0], pb.val[0]);
      const uint8x16_t dg = vabdq_u8(pa.val[1], pb.val[1]);
      const uint8x16_t db = vabdq_u8(pa.val[2], pb.val[2]);
      const uint8x16_t da = vabdq_u8(pa.val[3], pb.val[3]);
      const uint8x16_t max_d = vmaxq_u8(vmaxq_u8(dr, dg), vmaxq_u8(db, da));
      const uint8x16_t mask = vcgtq_u8(max_d, vthresh);

      diff_count += static_cast<uint64_t>(vaddvq_u8(vandq_u8(mask, v1)));

      // Exact luma = (77*r + 150*g + 29*b) >> 8, dimmed = (luma * 171) >> 9 == luma / 3 for all 0..255
      uint16x8_t lo = vmull_u8(vget_low_u8(pa.val[0]), c77);
      lo = vmlal_u8(lo, vget_low_u8(pa.val[1]), c150);
      lo = vmlal_u8(lo, vget_low_u8(pa.val[2]), c29);
      const uint8x8_t luma_lo = vshrn_n_u16(lo, 8);
      const uint8x8_t dim_lo = vshrn_n_u16(vshrq_n_u16(vmull_u8(luma_lo, c171), 1), 8);

      uint16x8_t hi = vmull_u8(vget_high_u8(pa.val[0]), c77);
      hi = vmlal_u8(hi, vget_high_u8(pa.val[1]), c150);
      hi = vmlal_u8(hi, vget_high_u8(pa.val[2]), c29);
      const uint8x8_t luma_hi = vshrn_n_u16(hi, 8);
      const uint8x8_t dim_hi = vshrn_n_u16(vshrq_n_u16(vmull_u8(luma_hi, c171), 1), 8);

      const uint8x16_t dimmed = vcombine_u8(dim_lo, dim_hi);
      uint8x16x4_t out;
      out.val[0] = vbslq_u8(mask, v255, dimmed);
      out.val[1] = vbslq_u8(mask, v45, dimmed);
      out.val[2] = vbslq_u8(mask, v85, dimmed);
      out.val[3] = v255;
      vst4q_u8(out_heatmap + off, out);
    }
  }
#endif

  for (; i < pixel_count; ++i) {
    const size_t idx = i * 4;
    const int dr = std::abs(static_cast<int>(a[idx + 0]) - static_cast<int>(b[idx + 0]));
    const int dg = std::abs(static_cast<int>(a[idx + 1]) - static_cast<int>(b[idx + 1]));
    const int db = std::abs(static_cast<int>(a[idx + 2]) - static_cast<int>(b[idx + 2]));
    const int da = std::abs(static_cast<int>(a[idx + 3]) - static_cast<int>(b[idx + 3]));

    const int max_diff = std::max({dr, dg, db, da});
    if (max_diff > thresh) {
      ++diff_count;
      out_heatmap[idx + 0] = 255;
      out_heatmap[idx + 1] = 45;
      out_heatmap[idx + 2] = 85;
      out_heatmap[idx + 3] = 255;
    } else {
      const uint8_t luma = static_cast<uint8_t>(
          (77 * static_cast<int>(a[idx + 0]) +
           150 * static_cast<int>(a[idx + 1]) +
           29 * static_cast<int>(a[idx + 2])) >>
          8);
      const uint8_t dimmed = static_cast<uint8_t>(luma / 3);
      out_heatmap[idx + 0] = dimmed;
      out_heatmap[idx + 1] = dimmed;
      out_heatmap[idx + 2] = dimmed;
      out_heatmap[idx + 3] = 255;
    }
  }

  return diff_count;
}

OPENPEACH_API const char* op_engine_version(void) {
  return kEngineVersion;
}

}  // extern "C"
