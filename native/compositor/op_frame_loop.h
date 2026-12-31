#pragma once

#include <stddef.h>
#include <stdint.h>

#include "op_compositor.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct op_frame_loop* op_frame_loop_handle_t;

enum op_touch_phase_t {
  OP_TOUCH_BEGAN = 0,
  OP_TOUCH_MOVED = 1,
  OP_TOUCH_ENDED = 2,
  OP_TOUCH_CANCELLED = 3,
};

enum op_gesture_state_t {
  OP_GESTURE_IDLE = 0,
  OP_GESTURE_TAP = 1,
  OP_GESTURE_PAN_SCROLL = 2,
  OP_GESTURE_EDGE_BACK = 3,
  OP_GESTURE_MOMENTUM = 4,
};

enum op_flex_node_flags_t {
  OP_FLEX_FLAG_NONE = 0,
  OP_FLEX_FLAG_ROW = 1u << 0,
  OP_FLEX_FLAG_SCROLLABLE = 1u << 1,
  OP_FLEX_FLAG_SHEET = 1u << 2,
  OP_FLEX_FLAG_HIT_TESTABLE = 1u << 3,
};

typedef struct op_flex_node_input_t {
  uint32_t node_id;
  uint32_t parent_id;
  uint32_t flags;
  uint32_t reserved;
  float width;
  float height;
  float flex_grow;
  float padding;
  float gap;
  float corner_radius;
} op_flex_node_input_t;

typedef struct op_layout_rect_out_t {
  uint32_t node_id;
  uint32_t reserved;
  float x;
  float y;
  float width;
  float height;
} op_layout_rect_out_t;

/**
 * Fixed-layout telemetry written by `op_frame_loop_step` (96 bytes, zero padding).
 * `ts_boundary_calls` is strictly 0 across all active scroll/drag/spring/keyboard frames.
 */
typedef struct op_frame_telemetry_t {
  uint32_t struct_size;
  uint32_t ts_boundary_calls;
  uint64_t frame_number;
  double display_timestamp_ms;
  double frame_duration_us;
  double scroll_offset_y;
  double scroll_velocity_y;
  double sheet_detent_y;
  double keyboard_height;
  uint32_t active_springs;
  uint32_t gesture_state;
  uint32_t caret_visible;
  uint32_t caret_pos;
  uint32_t hit_node_id;
  uint32_t layout_node_count;
  uint32_t presented;
  uint32_t edge_back_triggered;
} op_frame_telemetry_t;

/**
 * Fixed-layout batch summary written by `op_frame_loop_run_batch` (64 bytes, zero padding).
 */
typedef struct op_frame_batch_summary_t {
  uint32_t struct_size;
  uint32_t frames_executed;
  uint32_t frames_under_budget;
  uint32_t ts_boundary_calls_total;
  double avg_frame_us;
  double max_frame_us;
  double p99_frame_us;
  double final_scroll_offset_y;
  double final_sheet_detent_y;
  double final_keyboard_height;
} op_frame_batch_summary_t;

OP_COMP_API op_frame_loop_handle_t op_frame_loop_create(
    op_comp_handle_t compositor,
    float viewport_width,
    float viewport_height);

OP_COMP_API void op_frame_loop_destroy(op_frame_loop_handle_t handle);

/**
 * Detaches any associated compositor pointer under lock so the compositor may be destroyed
 * safely before the frame loop is destroyed.
 */
OP_COMP_API int32_t op_frame_loop_detach_compositor(op_frame_loop_handle_t handle);

OP_COMP_API int32_t op_frame_loop_set_layout_nodes(
    op_frame_loop_handle_t handle,
    const op_flex_node_input_t* nodes,
    uint32_t count);

OP_COMP_API int32_t op_frame_loop_set_scroll_bounds(
    op_frame_loop_handle_t handle,
    double content_height,
    double viewport_height);

/**
 * Multi-scroll-view API: configure independent scroll bounds keyed by `layer_id`.
 */
OP_COMP_API int32_t op_frame_loop_set_layer_scroll_bounds(
    op_frame_loop_handle_t handle,
    uint32_t layer_id,
    double content_height,
    double viewport_height);

OP_COMP_API int32_t op_frame_loop_set_layer_scroll_offset(
    op_frame_loop_handle_t handle,
    uint32_t layer_id,
    double offset_y,
    double velocity_y);

OP_COMP_API int32_t op_frame_loop_get_layer_scroll_offset(
    op_frame_loop_handle_t handle,
    uint32_t layer_id,
    double* out_offset_y,
    double* out_velocity_y);

OP_COMP_API int32_t op_frame_loop_set_sheet_detent(
    op_frame_loop_handle_t handle,
    double target_y);

OP_COMP_API int32_t op_frame_loop_set_keyboard_visible(
    op_frame_loop_handle_t handle,
    uint32_t visible,
    double target_height);

OP_COMP_API int32_t op_frame_loop_push_touch(
    op_frame_loop_handle_t handle,
    uint32_t phase,
    float x,
    float y,
    double timestamp_ms);

/**
 * Enqueues a Unicode scalar codepoint (full UTF-8 range U+0000..U+10FFFF) or backspace.
 */
OP_COMP_API int32_t op_frame_loop_push_key(
    op_frame_loop_handle_t handle,
    uint32_t codepoint,
    uint32_t is_backspace);

/**
 * Enqueues a UTF-8 text slice directly (CJK, emoji, multi-scalar IME/paste input).
 */
OP_COMP_API int32_t op_frame_loop_push_utf8(
    op_frame_loop_handle_t handle,
    const char* utf8,
    size_t len);

/**
 * IME composition API: update or clear active preedit/marked text.
 */
OP_COMP_API int32_t op_frame_loop_set_ime_marked_text(
    op_frame_loop_handle_t handle,
    const char* utf8,
    size_t len,
    uint32_t cursor_offset);

/**
 * IME composition API: commit final UTF-8 text into buffer and clear marked text.
 */
OP_COMP_API int32_t op_frame_loop_commit_ime_text(
    op_frame_loop_handle_t handle,
    const char* utf8,
    size_t len);

OP_COMP_API int32_t op_frame_loop_get_ime_marked_text(
    op_frame_loop_handle_t handle,
    char* out_buf,
    size_t out_cap,
    size_t* out_len);

/**
 * Synchronizes live native frame-loop scroll view offsets and sheet transforms
 * directly into the attached `op_compositor` via zero-copy OPCM layer updates.
 */
OP_COMP_API int32_t op_frame_loop_sync_compositor_layers(
    op_frame_loop_handle_t handle,
    double frame_time_sec);

/**
 * Single C++20 frame step:
 *   input drain -> gesture recognizer -> software keyboard/IME/caret ->
 *   multi-scroll-view & spring physics -> C++ flexbox layout ->
 *   compositor layer sync -> presentation-layer hit-test -> paint & present.
 * Performs ZERO JS/TS callbacks during active frames.
 */
OP_COMP_API int32_t op_frame_loop_step(
    op_frame_loop_handle_t handle,
    uint64_t frame_number,
    double display_timestamp_ms,
    op_frame_telemetry_t* out_telemetry);

/**
 * Runs `frame_count` consecutive C++ frames at `frame_interval_ms` (e.g. 8.3333 ms for 120Hz)
 * completely inside native C++20 and populates `out_summary`.
 */
OP_COMP_API int32_t op_frame_loop_run_batch(
    op_frame_loop_handle_t handle,
    uint32_t frame_count,
    double start_timestamp_ms,
    double frame_interval_ms,
    op_frame_batch_summary_t* out_summary);

OP_COMP_API uint32_t op_frame_loop_hit_test(
    op_frame_loop_handle_t handle,
    float x,
    float y);

OP_COMP_API int32_t op_frame_loop_get_layout_rects(
    op_frame_loop_handle_t handle,
    op_layout_rect_out_t* out_rects,
    uint32_t max_count,
    uint32_t* out_actual_count);

OP_COMP_API int32_t op_frame_loop_get_text(
    op_frame_loop_handle_t handle,
    char* out_buf,
    size_t out_cap,
    size_t* out_len);

#ifdef __cplusplus
}
#endif
