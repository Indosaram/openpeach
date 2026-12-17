#include "openpeach_engine.hpp"

#include <algorithm>
#include <cmath>
#include <cstdlib>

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
    const uint8_t* a,
    const uint8_t* b,
    size_t pixel_count,
    uint8_t threshold,
    uint8_t* out_heatmap) {
  if (a == nullptr || b == nullptr || pixel_count == 0) {
    return 0;
  }

  uint64_t diff_count = 0;
  const int thresh = static_cast<int>(threshold);

  for (size_t i = 0; i < pixel_count; ++i) {
    const size_t idx = i * 4;
    const int dr = std::abs(static_cast<int>(a[idx + 0]) - static_cast<int>(b[idx + 0]));
    const int dg = std::abs(static_cast<int>(a[idx + 1]) - static_cast<int>(b[idx + 1]));
    const int db = std::abs(static_cast<int>(a[idx + 2]) - static_cast<int>(b[idx + 2]));
    const int da = std::abs(static_cast<int>(a[idx + 3]) - static_cast<int>(b[idx + 3]));

    const int max_diff = std::max({dr, dg, db, da});
    if (max_diff > thresh) {
      ++diff_count;
      if (out_heatmap != nullptr) {
        out_heatmap[idx + 0] = 255;
        out_heatmap[idx + 1] = 45;
        out_heatmap[idx + 2] = 85;
        out_heatmap[idx + 3] = 255;
      }
    } else if (out_heatmap != nullptr) {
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
