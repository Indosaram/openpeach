#pragma once

#include <stddef.h>
#include <stdint.h>

#if defined(_WIN32)
  #if defined(OPENPEACH_COMPOSITOR_EXPORTS)
    #define OP_COMP_API __declspec(dllexport)
  #else
    #define OP_COMP_API __declspec(dllimport)
  #endif
#else
  #define OP_COMP_API __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif

typedef struct op_compositor* op_comp_handle_t;

/* Status codes */
enum op_comp_status_t {
  OP_COMP_OK = 0,
  OP_COMP_ERR_INVALID_ARG = -1,
  OP_COMP_ERR_INVALID_VIEWPORT = -2,
  OP_COMP_ERR_INVALID_COMMIT = -3,
  OP_COMP_ERR_BUFFER_TOO_SMALL = -4,
  OP_COMP_ERR_BACKEND_UNAVAILABLE = -5,
  OP_COMP_ERR_RENDER_FAILED = -6,
  OP_COMP_ERR_ENCODE_FAILED = -7,
};

/* Backend identifiers */
enum op_comp_backend_t {
  OP_COMP_BACKEND_AUTO = 0,
  OP_COMP_BACKEND_METAL = 1,
  OP_COMP_BACKEND_VULKAN = 2,
  OP_COMP_BACKEND_EGL = 3,
  OP_COMP_BACKEND_CPU = 4,
};

/* Render flags */
enum op_comp_render_flags_t {
  OP_COMP_FLAG_NONE = 0,
  OP_COMP_FLAG_FORCE_FULL_REPAINT = 1u << 0,
  OP_COMP_FLAG_ENCODE_PNG = 1u << 1,
};

/* Default LRU cache ceiling: 128 MB */
#define OP_COMP_DEFAULT_CACHE_BUDGET_BYTES (134217728ULL)

/**
 * Fixed-layout C struct written directly into caller-owned typed array memory
 * (zero per-frame JSON serialization across bun:ffi).
 * Total size: 136 bytes, naturally 8-byte aligned with zero padding holes.
 */
typedef struct op_comp_stats_t {
  uint32_t struct_size;          /* offset 0:   sizeof(op_comp_stats_t) */
  uint32_t backend_kind;         /* offset 4:   op_comp_backend_t */
  uint32_t viewport_width;       /* offset 8:   physical pixel width */
  uint32_t viewport_height;      /* offset 12:  physical pixel height */
  uint32_t surface_alloc_count;  /* offset 16:  total SkSurface allocations */
  uint32_t frame_count;          /* offset 20:  total rendered frames */
  uint32_t layer_count;          /* offset 24:  active layers in scene tree */
  uint32_t active_anim_count;    /* offset 28:  active compositor-side animations */
  uint32_t dirty_rect_count;     /* offset 32:  dirty rects clipped on last frame */
  uint32_t full_repaint_count;   /* offset 36:  frames that did full-viewport repaint */
  uint64_t dirty_pixel_area;     /* offset 40:  pixels repainted on last frame */
  uint64_t viewport_pixel_area;  /* offset 48:  viewport_width * viewport_height */
  uint64_t cache_bytes;          /* offset 56:  resident LRU image + glyph cache bytes */
  uint64_t cache_budget_bytes;   /* offset 64:  hard LRU cap (default 128 MB) */
  uint64_t picture_cache_hits;   /* offset 72:  local-space SkPicture cache hits */
  uint64_t picture_cache_misses; /* offset 80:  local-space SkPicture cache misses */
  double   last_frame_ms;        /* offset 88:  last render duration (ms) */
  double   last_frame_time_sec;  /* offset 96:  last monotonic frameTimeSec */
  uint64_t commit_count;         /* offset 104: total OPCM commits applied */
  uint64_t last_commit_seq;      /* offset 112: last OPCM header sequence */
  uint64_t cache_evictions;      /* offset 120: total LRU cache evictions */
  double   dirty_area_ratio;     /* offset 128: dirty_pixel_area / viewport_pixel_area */
} op_comp_stats_t;

/**
 * Creates a native Skia compositor session with a persistent SkSurface of
 * `width x height` physical pixels and logical `scale`.
 * Returns nullptr and sets `*out_status` on error (e.g., 0x0 viewport).
 */
OP_COMP_API op_comp_handle_t op_comp_create(
    uint32_t width,
    uint32_t height,
    float scale,
    uint32_t backend_hint,
    int32_t* out_status);

/**
 * Destroys the compositor session and releases GPU/CPU Skia resources. Null-safe.
 */
OP_COMP_API void op_comp_destroy(op_comp_handle_t handle);

/**
 * Resizes the persistent SkSurface. No-op (does not reallocate SkSurface) if
 * width, height, and scale are unchanged. Rejects zero/invalid dimensions cleanly.
 */
OP_COMP_API int32_t op_comp_resize(
    op_comp_handle_t handle,
    uint32_t width,
    uint32_t height,
    float scale);

/**
 * Zero-copy OPCM commit + render entry point. Consumes the binary OPCM buffer
 * directly from caller memory without JSON serialization and renders at
 * monotonic `frame_time_sec` into the persistent SkSurface.
 */
OP_COMP_API int32_t op_comp_commit_and_render(
    op_comp_handle_t handle,
    const uint8_t* commit_ptr,
    size_t commit_len,
    double frame_time_sec,
    uint32_t flags);

/**
 * Zero-commit animation tick + render entry point for 120Hz steady animation
 * frames (Task 5) without re-entering SwiftWasm or JS.
 */
OP_COMP_API int32_t op_comp_tick_and_render(
    op_comp_handle_t handle,
    double frame_time_sec,
    uint32_t flags);

/**
 * Reads tightly-packed RGBA_8888 premultiplied pixels (`width * height * 4` bytes)
 * from the persistent SkSurface into caller-owned reusable `out_ptr`.
 */
OP_COMP_API int32_t op_comp_read_pixels(
    op_comp_handle_t handle,
    uint8_t* out_ptr,
    size_t out_cap);

/**
 * Encodes the current persistent SkSurface to PNG (opt-in for snapshot/QA).
 * Caller MUST release `*out_png_ptr` with `op_comp_free_buf`.
 */
OP_COMP_API int32_t op_comp_encode_png(
    op_comp_handle_t handle,
    uint8_t** out_png_ptr,
    size_t* out_png_len);

/**
 * Frees buffers allocated by `op_comp_encode_png`. Null-safe.
 */
OP_COMP_API void op_comp_free_buf(void* ptr);

/**
 * Copies the fixed-layout compositor telemetry struct into `stats_out`.
 */
OP_COMP_API int32_t op_comp_get_stats(
    op_comp_handle_t handle,
    op_comp_stats_t* stats_out);

/**
 * Returns a static null-terminated backend name ("metal", "vulkan", "egl", "cpu").
 */
OP_COMP_API const char* op_comp_backend_name(uint32_t backend_kind);

/**
 * Registers encoded image bytes (PNG/JPEG/WebP) into the combined <=128 MB LRU
 * decoded SkImage + glyph/CoreText bitmap cache under `image_id`.
 */
OP_COMP_API int32_t op_comp_register_image(
    op_comp_handle_t handle,
    uint32_t image_id,
    const uint8_t* data_ptr,
    size_t data_len);

/**
 * Registers raw RGBA_8888 pixel data into the combined <=128 MB LRU SkImage cache
 * under `image_id`.
 */
OP_COMP_API int32_t op_comp_register_image_rgba(
    op_comp_handle_t handle,
    uint32_t image_id,
    uint32_t width,
    uint32_t height,
    const uint8_t* rgba_ptr,
    size_t rgba_len);

/**
 * Registers an in-memory custom TTF/OTF font under `family_name`.
 * - On macOS: registers via `CGFontCreateWithDataProvider` + `CTFontCreateWithGraphicsFont`
 *   and wraps it as a CoreText `SkTypeface` via `SkMakeTypefaceFromCTFont`.
 * - On Linux: decodes via FreeType `SkFontMgr` and shapes with calibrated FreeType
 *   hinting (`kSlight`/`kNormal`), `kSubpixelAntiAlias`, and linear metrics.
 * Returns `OP_COMP_ERR_INVALID_ARG` cleanly for malformed or truncated payloads.
 */
OP_COMP_API int32_t op_comp_register_font(
    op_comp_handle_t handle,
    const char* family_name,
    const uint8_t* data_ptr,
    size_t data_len);

/**
 * Clears all custom fonts registered on `handle` and resets cached paragraphs.
 */
OP_COMP_API int32_t op_comp_clear_fonts(op_comp_handle_t handle);

/**
 * Configures Liquid Glass / backdropFilter blur on `layer_id` (sigma <= 0 disables).
 */
OP_COMP_API int32_t op_comp_set_layer_backdrop_blur(
    op_comp_handle_t handle,
    uint32_t layer_id,
    double sigma,
    double tint_r,
    double tint_g,
    double tint_b,
    double tint_a);

/**
 * Configures a linear gradient background on `layer_id` (count < 2 clears gradient).
 */
OP_COMP_API int32_t op_comp_set_layer_gradient(
    op_comp_handle_t handle,
    uint32_t layer_id,
    double x0,
    double y0,
    double x1,
    double y1,
    const uint32_t* argb_colors,
    const float* positions,
    uint32_t count);

/**
 * Updates the hard LRU cache ceiling in bytes (default 128 MB = 134,217,728 bytes)
 * and immediately evicts least-recently-used entries if over budget.
 */
OP_COMP_API int32_t op_comp_set_cache_budget(
    op_comp_handle_t handle,
    uint64_t budget_bytes);

/* SharedArrayBuffer lock-free shared-value table header constants ('OPSV') */
#define OP_COMP_SV_MAGIC        (0x5653504FU)
#define OP_COMP_SV_VERSION      (1U)
#define OP_COMP_SV_HEADER_BYTES (32U)

/* Shared-value binding operations */
enum op_comp_sv_op_t {
  OP_COMP_SV_OP_IDENTITY = 0,
  OP_COMP_SV_OP_AFFINE = 1,
  OP_COMP_SV_OP_INTERPOLATE = 2,
};

/* Extrapolation modes for OP_COMP_SV_OP_INTERPOLATE */
enum op_comp_extrapolate_t {
  OP_COMP_EXTRAPOLATE_EXTEND = 0,
  OP_COMP_EXTRAPOLATE_CLAMP = 1,
  OP_COMP_EXTRAPOLATE_IDENTITY = 2,
};

/**
 * Fixed-layout presentation snapshot of a layer at `frame_time_sec`.
 * Total size: 192 bytes, naturally 8-byte aligned.
 */
typedef struct op_comp_presentation_t {
  uint32_t layer_id;          /* offset 0 */
  uint32_t active_anim_count; /* offset 4 */
  double opacity;             /* offset 8 */
  double pos_x;               /* offset 16 */
  double pos_y;               /* offset 24 */
  double bounds_x;            /* offset 32 */
  double bounds_y;            /* offset 40 */
  double bounds_w;            /* offset 48 */
  double bounds_h;            /* offset 56 */
  double transform[16];       /* offset 64..191 (column-major 4x4) */
} op_comp_presentation_t;

/**
 * Attaches a caller-owned SharedArrayBuffer containing a lock-free OPSV header
 * + Float64Array shared-value slots polled by the compositor at 120Hz.
 * Caller must keep the buffer alive until `op_comp_detach_shared_values` or
 * `op_comp_destroy`.
 */
OP_COMP_API int32_t op_comp_attach_shared_values(
    op_comp_handle_t handle,
    const uint8_t* sab_ptr,
    size_t sab_byte_len);

/**
 * Detaches any previously attached shared-value SharedArrayBuffer.
 */
OP_COMP_API int32_t op_comp_detach_shared_values(op_comp_handle_t handle);

/**
 * Binds a shared-value slot in the attached SharedArrayBuffer to a layer field
 * (and optional transform/rect/vec2 component) with identity, affine, or
 * piecewise-linear interpolate mapping evaluated on the compositor thread.
 */
OP_COMP_API int32_t op_comp_bind_shared_value(
    op_comp_handle_t handle,
    uint32_t layer_id,
    uint32_t field_id,
    uint32_t component,
    uint32_t slot_index,
    uint32_t op_kind,
    double scale,
    double bias,
    const double* input_range,
    const double* output_range,
    uint32_t range_count,
    uint32_t extrapolate_left,
    uint32_t extrapolate_right);

/**
 * Removes all shared-value bindings for `layer_id`.
 */
OP_COMP_API int32_t op_comp_unbind_layer_shared_values(
    op_comp_handle_t handle,
    uint32_t layer_id);

/**
 * Evaluates and returns the presentation values of `layer_id` at `frame_time_sec`
 * (including active OPCM animations and lock-free SharedArrayBuffer bindings).
 */
OP_COMP_API int32_t op_comp_get_presentation_layer(
    op_comp_handle_t handle,
    uint32_t layer_id,
    double frame_time_sec,
    op_comp_presentation_t* out_pres);

/**
 * Cancels an animation (`key`, or all animations when `key` is NULL/empty) on
 * `layer_id`, freezing its model state to the exact current `presentation()`
 * value at `frame_time_sec` and optionally returning the frozen snapshot.
 */
OP_COMP_API int32_t op_comp_cancel_animation(
    op_comp_handle_t handle,
    uint32_t layer_id,
    const char* key,
    double frame_time_sec,
    op_comp_presentation_t* out_pres);

typedef struct op_comp_layer_semantics_s {
  uint32_t struct_size;
  uint32_t present;
  uint32_t role;
  uint32_t flags;
  uint32_t bool_value;
  double number_value;
  const char* text_value;
  const char* title;
  const char* image_name;
  const char* system_image;
  const char* action_target;
} op_comp_layer_semantics_t;

/**
 * Inspects decoded OP_FIELD_SEMANTICS for `layer_id`. String pointers remain
 * valid until the next commit or compositor destroy.
 */
OP_COMP_API int32_t op_comp_get_layer_semantics(
    op_comp_handle_t handle,
    uint32_t layer_id,
    op_comp_layer_semantics_t* out_sem);

#ifdef __cplusplus
}
#endif
