#include "op_commit.h"

#include <stddef.h>

_Static_assert(sizeof(op_screen_metrics_t) == OP_SCREEN_METRICS_SIZE, "op_screen_metrics_t size");
_Static_assert(offsetof(op_screen_metrics_t, width) == OP_SCREEN_METRICS_OFFSET_WIDTH, "width");
_Static_assert(offsetof(op_screen_metrics_t, height) == OP_SCREEN_METRICS_OFFSET_HEIGHT, "height");
_Static_assert(offsetof(op_screen_metrics_t, scale) == OP_SCREEN_METRICS_OFFSET_SCALE, "scale");
_Static_assert(offsetof(op_screen_metrics_t, native_scale) == OP_SCREEN_METRICS_OFFSET_NATIVE_SCALE, "native_scale");
_Static_assert(offsetof(op_screen_metrics_t, display_corner_radius) == OP_SCREEN_METRICS_OFFSET_DISPLAY_CORNER_RADIUS, "display_corner_radius");
_Static_assert(offsetof(op_screen_metrics_t, safe_area_top) == OP_SCREEN_METRICS_OFFSET_SAFE_AREA_TOP, "safe_area_top");
_Static_assert(offsetof(op_screen_metrics_t, safe_area_left) == OP_SCREEN_METRICS_OFFSET_SAFE_AREA_LEFT, "safe_area_left");
_Static_assert(offsetof(op_screen_metrics_t, safe_area_bottom) == OP_SCREEN_METRICS_OFFSET_SAFE_AREA_BOTTOM, "safe_area_bottom");
_Static_assert(offsetof(op_screen_metrics_t, safe_area_right) == OP_SCREEN_METRICS_OFFSET_SAFE_AREA_RIGHT, "safe_area_right");
_Static_assert(offsetof(op_screen_metrics_t, status_bar_height) == OP_SCREEN_METRICS_OFFSET_STATUS_BAR_HEIGHT, "status_bar_height");
_Static_assert(offsetof(op_screen_metrics_t, maximum_frames_per_second) == OP_SCREEN_METRICS_OFFSET_MAXIMUM_FRAMES_PER_SECOND, "maximum_frames_per_second");
_Static_assert(offsetof(op_screen_metrics_t, idiom) == OP_SCREEN_METRICS_OFFSET_IDIOM, "idiom");
_Static_assert(offsetof(op_screen_metrics_t, user_interface_style) == OP_SCREEN_METRICS_OFFSET_USER_INTERFACE_STYLE, "user_interface_style");
_Static_assert(offsetof(op_screen_metrics_t, orientation) == OP_SCREEN_METRICS_OFFSET_ORIENTATION, "orientation");

_Static_assert(sizeof(op_text_metrics_t) == OP_TEXT_METRICS_SIZE, "op_text_metrics_t size");
_Static_assert(offsetof(op_text_metrics_t, width) == OP_TEXT_METRICS_OFFSET_WIDTH, "width");
_Static_assert(offsetof(op_text_metrics_t, height) == OP_TEXT_METRICS_OFFSET_HEIGHT, "height");
_Static_assert(offsetof(op_text_metrics_t, first_baseline) == OP_TEXT_METRICS_OFFSET_FIRST_BASELINE, "first_baseline");
_Static_assert(offsetof(op_text_metrics_t, last_baseline) == OP_TEXT_METRICS_OFFSET_LAST_BASELINE, "last_baseline");
_Static_assert(offsetof(op_text_metrics_t, line_count) == OP_TEXT_METRICS_OFFSET_LINE_COUNT, "line_count");
_Static_assert(offsetof(op_text_metrics_t, truncated) == OP_TEXT_METRICS_OFFSET_TRUNCATED, "truncated");

_Static_assert(sizeof(op_image_info_t) == OP_IMAGE_INFO_SIZE, "op_image_info_t size");
_Static_assert(offsetof(op_image_info_t, width) == OP_IMAGE_INFO_OFFSET_WIDTH, "width");
_Static_assert(offsetof(op_image_info_t, height) == OP_IMAGE_INFO_OFFSET_HEIGHT, "height");
_Static_assert(offsetof(op_image_info_t, scale) == OP_IMAGE_INFO_OFFSET_SCALE, "scale");

_Static_assert(sizeof(op_frame_clock_t) == OP_FRAME_CLOCK_SIZE, "op_frame_clock_t size");
_Static_assert(offsetof(op_frame_clock_t, timestamp) == OP_FRAME_CLOCK_OFFSET_TIMESTAMP, "timestamp");
_Static_assert(offsetof(op_frame_clock_t, target_timestamp) == OP_FRAME_CLOCK_OFFSET_TARGET_TIMESTAMP, "target_timestamp");
_Static_assert(offsetof(op_frame_clock_t, duration) == OP_FRAME_CLOCK_OFFSET_DURATION, "duration");
_Static_assert(offsetof(op_frame_clock_t, frame_index) == OP_FRAME_CLOCK_OFFSET_FRAME_INDEX, "frame_index");

#if !defined(__wasm__)

static const op_host_imports_t *installed_imports = NULL;

void op_host_set_imports(const op_host_imports_t *imports) { installed_imports = imports; }

int32_t op_commit(const uint8_t *bytes, uint32_t length) {
  if (installed_imports == NULL || installed_imports->commit == NULL) return OP_STATUS_UNAVAILABLE;
  return installed_imports->commit(bytes, length);
}

int32_t op_screen_metrics(op_screen_metrics_t *out) {
  if (installed_imports == NULL || installed_imports->screen_metrics == NULL) return OP_STATUS_UNAVAILABLE;
  return installed_imports->screen_metrics(out);
}

int32_t op_text_measure(const uint8_t *text, uint32_t length, double max_width, op_text_metrics_t *out) {
  if (installed_imports == NULL || installed_imports->text_measure == NULL) return OP_STATUS_UNAVAILABLE;
  return installed_imports->text_measure(text, length, max_width, out);
}

int32_t op_image_info(const uint8_t *name, uint32_t name_length, op_image_info_t *out) {
  if (installed_imports == NULL || installed_imports->image_info == NULL) return OP_STATUS_UNAVAILABLE;
  return installed_imports->image_info(name, name_length, out);
}

int32_t op_font_register(const uint8_t *data, uint32_t length, uint8_t *family_out, uint32_t family_capacity) {
  if (installed_imports == NULL || installed_imports->font_register == NULL) return OP_STATUS_UNAVAILABLE;
  return installed_imports->font_register(data, length, family_out, family_capacity);
}

double op_clock_now(void) {
  if (installed_imports == NULL || installed_imports->clock_now == NULL) return 0;
  return installed_imports->clock_now();
}

int32_t op_frame_clock(op_frame_clock_t *out) {
  if (installed_imports == NULL || installed_imports->frame_clock == NULL) return OP_STATUS_UNAVAILABLE;
  return installed_imports->frame_clock(out);
}

int32_t op_presentation_value(uint32_t layer_id, uint32_t field_id, uint8_t *out, uint32_t capacity) {
  if (installed_imports == NULL || installed_imports->presentation_value == NULL) return OP_STATUS_UNAVAILABLE;
  return installed_imports->presentation_value(layer_id, field_id, out, capacity);
}

#endif
