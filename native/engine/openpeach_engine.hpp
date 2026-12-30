#pragma once

#include <cstddef>
#include <cstdint>

#if defined(_WIN32)
  #if defined(OPENPEACH_ENGINE_EXPORTS)
    #define OPENPEACH_API __declspec(dllexport)
  #else
    #define OPENPEACH_API __declspec(dllimport)
  #endif
#else
  #define OPENPEACH_API __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif

/**
 * Steps a damped harmonic oscillator (Core Animation style spring).
 * `dt` is integrated in equal semi-implicit Euler substeps of at most 1/120s and
 * capped at 0.25s; `dt <= 0` (or NaN) leaves value/velocity unchanged.
 * Returns 1 if the spring has settled within `precision`, otherwise 0.
 */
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
    double* out_velocity);

/**
 * Computes a deterministic 32-bit FNV-1a hash over `len` bytes.
 */
OPENPEACH_API uint32_t op_fnv1a_hash(const uint8_t* data, size_t len);

/**
 * Compares two tightly-packed RGBA8 buffers (`pixel_count * 4` bytes).
 * Counts pixels where max(|dR|, |dG|, |dB|, |dA|) > threshold.
 * If `out_heatmap` is non-null, writes a visual diff heatmap (RGBA8).
 */
OPENPEACH_API uint64_t op_rgba_diff_count(
    const uint8_t* a,
    const uint8_t* b,
    size_t pixel_count,
    uint8_t threshold,
    uint8_t* out_heatmap);

/**
 * Returns the static null-terminated OpenPeach native engine version string.
 */
OPENPEACH_API const char* op_engine_version(void);

#ifdef __cplusplus
}
#endif
