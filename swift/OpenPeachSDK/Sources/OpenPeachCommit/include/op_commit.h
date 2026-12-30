/*
 * op_commit.h - the OpenPeach commit contract between the Swift SDK (L2) and the engine (L1).
 *
 * Single source of truth for the binary change list written by CATransaction.commit(), the
 * synchronous host imports the SDK calls, and the wasm exports the engine calls. The TypeScript
 * mirror is packages/core/src/scene-commit-format.ts; packages/core/test/scene-commit-format.test.ts
 * parses this file and fails on any drift. Every value below is a plain literal so that test can
 * read it and Swift can import it.
 *
 * ---------------------------------------------------------------------------------------------
 * Buffer layout (version 1.0)
 * ---------------------------------------------------------------------------------------------
 * Byte order: little-endian for every multi-byte value (wasm linear memory order).
 * Alignment: every record, field and string is padded with zero bytes to a multiple of 4.
 * Scalars: u8/u16/u32 unsigned; f64 IEEE-754 binary64. Ids are u32 (wasm32 Int-width clean, D4).
 *
 * Commit header (OP_COMMIT_HEADER_SIZE bytes):
 *   +0  u32 magic            OP_COMMIT_MAGIC (bytes 'O' 'P' 'C' 'M')
 *   +4  u16 version_major    OP_COMMIT_VERSION_MAJOR; a reader rejects any other major
 *   +6  u16 version_minor    OP_COMMIT_VERSION_MINOR; a reader accepts a higher minor and skips
 *                            unknown opcodes (by record length) and unknown fields (by value type)
 *   +8  u32 header_size      OP_COMMIT_HEADER_SIZE; records start at this offset
 *   +12 u32 byte_length      total length including the header
 *   +16 u32 op_count         number of records
 *   +20 u32 sequence         commit number, +1 per CATransaction flush, starting at 1
 *
 * Record (repeated op_count times, applied in order):
 *   +0  u16 opcode           OP_CODE_*
 *   +2  u16 flags            0 in version 1.0
 *   +4  u32 record_length    including this 8-byte record header and padding
 *   +8  payload
 *
 * Shared encodings:
 *   string       u32 utf8_length, utf8 bytes, zero padding to 4
 *   typed value  u32 value_type (OP_VT_*), then the value
 *   value        OP_VT_U32 u32 | OP_VT_F64 f64 | OP_VT_VEC2 2 x f64 (x, y | width, height)
 *                OP_VT_RECT 4 x f64 (x, y, width, height) | OP_VT_COLOR 4 x f64 (r, g, b, a,
 *                extended sRGB, dynamic colors already resolved) | OP_VT_TRANSFORM3D 16 x f64
 *                (CATransform3D m11 m12 m13 m14 m21 ... m44) | OP_VT_BYTES u32 length, bytes, padding
 *   path         u32 element_count, then per element u32 verb (OP_PATH_*, CGPathElementType values)
 *                followed by its points as 2 x f64 each (move 1, line 1, quad 2, cubic 3, close 0)
 *   shape        path, COLOR fill, COLOR stroke, f64 line_width, u32 fill_rule, u32 line_cap,
 *                u32 line_join, f64 miter_limit, f64 stroke_start, f64 stroke_end, f64 dash_phase,
 *                u32 dash_count, dash_count x f64
 *   text         u32 alignment (NSTextAlignment), u32 line_break_mode (NSLineBreakMode),
 *                u32 number_of_lines (0 = unlimited), u32 run_count, f64 line_spacing,
 *                f64 minimum_line_height, f64 maximum_line_height, f64 line_height_multiple,
 *                then per run: string text, string font_family (empty = system font),
 *                f64 font_size, f64 font_weight (UIFont.Weight raw value), u32 font_traits
 *                (OP_FONT_TRAIT_*), COLOR foreground, f64 kern, u32 underline_style,
 *                u32 strikethrough_style, f64 baseline_offset
 *
 * Payloads:
 *   OP_CODE_CREATE            u32 layer_id, u32 kind (OP_KIND_*)
 *   OP_CODE_DESTROY           u32 layer_id (the id may be reused by a later CREATE)
 *   OP_CODE_INSERT            u32 parent_id, u32 layer_id, u32 index (detaches from any old parent)
 *   OP_CODE_REMOVE            u32 layer_id (removeFromSuperlayer; the layer stays alive)
 *   OP_CODE_SET_LAYER         u32 layer_id, u32 field_count, then per field u16 field_id (OP_FIELD_*),
 *                             u8 value_type (must equal the field's OP_FIELD_*_TYPE), u8 0, value.
 *                             Version 1.2 adds Liquid Glass backdrop fields (BACKDROP_BLUR_SIGMA,
 *                             BACKDROP_TINT, GLASS_SPECULAR_OPACITY) and SF Symbol fields
 *                             (SYMBOL_RENDERING_MODE, FOREGROUND_PALETTE encoded as u32 color_count
 *                             followed by color_count x COLOR).
 *                             Version 1.3 adds OP_FIELD_SEMANTICS (OP_VT_BYTES): u32 version
 *                             (OP_SEMANTICS_VERSION), u32 role (OP_ROLE_*), u32 flags (OP_SEM_FLAG_*),
 *                             followed in flag bit order by optional: u32 bool_value (0|1),
 *                             f64 number_value, string text_value, string title, string image_name,
 *                             string system_image, string action_target. A version mismatch or
 *                             unknown flag bit must fail loudly.
 *   OP_CODE_SET_CONTENT       u32 layer_id, u32 content_kind (OP_CONTENT_*), then:
 *                               NONE   nothing
 *                               TEXT   text
 *                               IMAGE  u32 image_id (from op_image_info), u32 rendering_mode
 *                                      (OP_IMAGE_RENDERING_*), COLOR tint
 *                               PATH   shape
 *                               VECTOR u32 shape_count, shape_count x shape (recorded draw(_:))
 *                               CANVAS u32 cmd_count, cmd_count x vcmd (SwiftUI Canvas / GraphicsContext,
 *                                      added in version 1.1). Each vcmd starts with u32 op (OP_VCMD_*):
 *                                        SAVE          (no payload)
 *                                        RESTORE       (no payload)
 *                                        TRANSFORM     6 x f64 (a, b, c, d, tx, ty)
 *                                        CLIP_PATH     u32 fill_rule, u32 clip_flags (OP_CLIP_FLAG_*), path
 *                                        SET_OPACITY   f64 opacity
 *                                        SET_BLEND_MODE u32 blend_mode (GraphicsContext.BlendMode rawValue)
 *                                        FILL_PATH     COLOR fill, u32 fill_rule, path
 *                                        STROKE_PATH   COLOR stroke, f64 line_width, u32 line_cap,
 *                                                      u32 line_join, f64 miter_limit, f64 dash_phase,
 *                                                      u32 dash_count, dash_count x f64, path
 *                                        DRAW_TEXT     RECT rect (x, y, w, h), text
 *                                        DRAW_IMAGE    u32 image_id, u32 rendering_mode, COLOR tint,
 *                                                      RECT rect (x, y, w, h)
 *                                        SAVE_LAYER    f64 opacity, u32 blend_mode
 *                                        FILL_GRADIENT u32 gradient_kind (OP_GRADIENT_*), 4 x f64 geometry
 *                                                      (LINEAR: x0, y0, x1, y1; RADIAL: cx, cy,
 *                                                      start_radius, end_radius), u32 fill_rule,
 *                                                      u32 stop_count, stop_count x (f64 location,
 *                                                      COLOR), path. Added in version 2.1.
 *   OP_CODE_ADD_ANIMATION     u32 layer_id, string key, u16 field_id, u8 component (OP_COMPONENT_*),
 *                             u8 kind (OP_ANIM_*), u32 flags (OP_ANIM_FLAG_*), u32 fill_mode,
 *                             u32 calculation_mode, f64 begin_time (absolute op_clock_now seconds;
 *                             CA's beginTime 0 is resolved to the commit time by the SDK),
 *                             f64 duration, f64 speed, f64 time_offset, f64 repeat_count,
 *                             f64 repeat_duration, 4 x f64 timing (cubic c1x c1y c2x c2y),
 *                             4 x f64 spring (mass stiffness damping initial_velocity; zero unless
 *                             OP_ANIM_SPRING), then:
 *                               BASIC/SPRING  typed from, to, by, each present only when its
 *                                             OP_ANIM_FLAG_HAS_* bit is set, in that order
 *                               KEYFRAME      u32 count, count x typed value, count x f64 key_times
 *                                             (only with OP_ANIM_FLAG_HAS_KEY_TIMES), u32
 *                                             timing_count, timing_count x 4 x f64
 *                             A typed value has the field's value type, or OP_VT_F64 when component
 *                             is not OP_COMPONENT_ALL.
 *   OP_CODE_REMOVE_ANIMATION  u32 layer_id, string key (empty = remove all animations)
 */
#ifndef OP_COMMIT_H
#define OP_COMMIT_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Buffer header */
#define OP_COMMIT_MAGIC 0x4D43504Fu
#define OP_COMMIT_VERSION_MAJOR 2
#define OP_COMMIT_VERSION_MINOR 1
#define OP_COMMIT_LITTLE_ENDIAN 1
#define OP_COMMIT_ALIGNMENT 4
#define OP_COMMIT_HEADER_SIZE 24
#define OP_COMMIT_HEADER_OFFSET_MAGIC 0
#define OP_COMMIT_HEADER_OFFSET_VERSION_MAJOR 4
#define OP_COMMIT_HEADER_OFFSET_VERSION_MINOR 6
#define OP_COMMIT_HEADER_OFFSET_HEADER_SIZE 8
#define OP_COMMIT_HEADER_OFFSET_BYTE_LENGTH 12
#define OP_COMMIT_HEADER_OFFSET_OP_COUNT 16
#define OP_COMMIT_HEADER_OFFSET_SEQUENCE 20
#define OP_COMMIT_RECORD_HEADER_SIZE 8
#define OP_COMMIT_RECORD_OFFSET_OPCODE 0
#define OP_COMMIT_RECORD_OFFSET_FLAGS 2
#define OP_COMMIT_RECORD_OFFSET_LENGTH 4
#define OP_COMMIT_FIELD_HEADER_SIZE 4

/* Opcodes */
#define OP_CODE_CREATE 1
#define OP_CODE_DESTROY 2
#define OP_CODE_INSERT 3
#define OP_CODE_REMOVE 4
#define OP_CODE_SET_LAYER 5
#define OP_CODE_SET_CONTENT 6
#define OP_CODE_ADD_ANIMATION 7
#define OP_CODE_REMOVE_ANIMATION 8

/* Value types and their encoded sizes in bytes (OP_VT_BYTES: 4 + length + padding) */
#define OP_VT_U32 1
#define OP_VT_F64 2
#define OP_VT_VEC2 3
#define OP_VT_RECT 4
#define OP_VT_COLOR 5
#define OP_VT_TRANSFORM3D 6
#define OP_VT_BYTES 7
#define OP_VT_U32_SIZE 4
#define OP_VT_F64_SIZE 8
#define OP_VT_VEC2_SIZE 16
#define OP_VT_RECT_SIZE 32
#define OP_VT_COLOR_SIZE 32
#define OP_VT_TRANSFORM3D_SIZE 128

/* Layer kinds (CREATE) */
#define OP_KIND_LAYER 1
#define OP_KIND_TEXT 2
#define OP_KIND_IMAGE 3
#define OP_KIND_SHAPE 4
#define OP_KIND_ROOT 5

/* Layer fields (SET_LAYER) and the value type each one carries */
#define OP_FIELD_BOUNDS 1
#define OP_FIELD_BOUNDS_TYPE 4
#define OP_FIELD_POSITION 2
#define OP_FIELD_POSITION_TYPE 3
#define OP_FIELD_ANCHOR_POINT 3
#define OP_FIELD_ANCHOR_POINT_TYPE 3
#define OP_FIELD_Z_POSITION 4
#define OP_FIELD_Z_POSITION_TYPE 2
#define OP_FIELD_TRANSFORM 5
#define OP_FIELD_TRANSFORM_TYPE 6
#define OP_FIELD_SUBLAYER_TRANSFORM 6
#define OP_FIELD_SUBLAYER_TRANSFORM_TYPE 6
#define OP_FIELD_OPACITY 7
#define OP_FIELD_OPACITY_TYPE 2
#define OP_FIELD_HIDDEN 8
#define OP_FIELD_HIDDEN_TYPE 1
#define OP_FIELD_BACKGROUND_COLOR 9
#define OP_FIELD_BACKGROUND_COLOR_TYPE 5
#define OP_FIELD_CORNER_RADIUS 10
#define OP_FIELD_CORNER_RADIUS_TYPE 2
#define OP_FIELD_CORNER_CURVE 11
#define OP_FIELD_CORNER_CURVE_TYPE 1
#define OP_FIELD_MASKED_CORNERS 12
#define OP_FIELD_MASKED_CORNERS_TYPE 1
#define OP_FIELD_BORDER_WIDTH 13
#define OP_FIELD_BORDER_WIDTH_TYPE 2
#define OP_FIELD_BORDER_COLOR 14
#define OP_FIELD_BORDER_COLOR_TYPE 5
#define OP_FIELD_MASKS_TO_BOUNDS 15
#define OP_FIELD_MASKS_TO_BOUNDS_TYPE 1
#define OP_FIELD_SHADOW_COLOR 16
#define OP_FIELD_SHADOW_COLOR_TYPE 5
#define OP_FIELD_SHADOW_OPACITY 17
#define OP_FIELD_SHADOW_OPACITY_TYPE 2
#define OP_FIELD_SHADOW_RADIUS 18
#define OP_FIELD_SHADOW_RADIUS_TYPE 2
#define OP_FIELD_SHADOW_OFFSET 19
#define OP_FIELD_SHADOW_OFFSET_TYPE 3
#define OP_FIELD_SHADOW_PATH 20
#define OP_FIELD_SHADOW_PATH_TYPE 7
#define OP_FIELD_MASK_LAYER 21
#define OP_FIELD_MASK_LAYER_TYPE 1
#define OP_FIELD_CONTENTS_RECT 22
#define OP_FIELD_CONTENTS_RECT_TYPE 4
#define OP_FIELD_CONTENTS_GRAVITY 23
#define OP_FIELD_CONTENTS_GRAVITY_TYPE 1
#define OP_FIELD_CONTENTS_SCALE 24
#define OP_FIELD_CONTENTS_SCALE_TYPE 2
#define OP_FIELD_IS_DOUBLE_SIDED 25
#define OP_FIELD_IS_DOUBLE_SIDED_TYPE 1
/* Liquid Glass backdrop & SF Symbol styling fields (version 1.2) */
#define OP_FIELD_BACKDROP_BLUR_SIGMA 26
#define OP_FIELD_BACKDROP_BLUR_SIGMA_TYPE 2
#define OP_FIELD_BACKDROP_TINT 27
#define OP_FIELD_BACKDROP_TINT_TYPE 5
#define OP_FIELD_GLASS_SPECULAR_OPACITY 28
#define OP_FIELD_GLASS_SPECULAR_OPACITY_TYPE 2
#define OP_FIELD_SYMBOL_RENDERING_MODE 29
#define OP_FIELD_SYMBOL_RENDERING_MODE_TYPE 1
#define OP_FIELD_FOREGROUND_PALETTE 30
#define OP_FIELD_FOREGROUND_PALETTE_TYPE 7
#define OP_FIELD_LINEAR_GRADIENT 31
#define OP_FIELD_LINEAR_GRADIENT_TYPE 7
/* SwiftUI / UIKit semantic identity & state (version 1.3) */
#define OP_FIELD_SEMANTICS 32
#define OP_FIELD_SEMANTICS_TYPE 7

/* Semantics payload contract (version 1.3) */
#define OP_SEMANTICS_VERSION 1
#define OP_ROLE_NONE 0
#define OP_ROLE_NAVIGATION_SPLIT_VIEW 1
#define OP_ROLE_NAVIGATION_STACK 2
#define OP_ROLE_NAVIGATION_VIEW 3
#define OP_ROLE_NAVIGATION_BAR 4
#define OP_ROLE_BACK_BUTTON 5
#define OP_ROLE_LIST 6
#define OP_ROLE_LIST_ROW 7
#define OP_ROLE_NAVIGATION_LINK 8
#define OP_ROLE_TOGGLE 9
#define OP_ROLE_SWITCH 10
#define OP_ROLE_BUTTON 11
#define OP_ROLE_HSTACK 12
#define OP_ROLE_VSTACK 13
#define OP_ROLE_ZSTACK 14
#define OP_ROLE_SCROLL_VIEW 15
#define OP_ROLE_TEXT 16
#define OP_ROLE_IMAGE 17
#define OP_ROLE_TEXT_FIELD 18
#define OP_ROLE_SLIDER 19
#define OP_ROLE_STEPPER 20
#define OP_ROLE_PICKER 21
#define OP_ROLE_TAB_VIEW 22
#define OP_ROLE_SECTION 23
#define OP_ROLE_FORM 24
#define OP_ROLE_MAX 24
#define OP_SEM_FLAG_HAS_BOOL_VALUE 1
#define OP_SEM_FLAG_HAS_NUMBER_VALUE 2
#define OP_SEM_FLAG_HAS_TEXT_VALUE 4
#define OP_SEM_FLAG_HAS_TITLE 8
#define OP_SEM_FLAG_HAS_IMAGE_NAME 16
#define OP_SEM_FLAG_HAS_SYSTEM_IMAGE 32
#define OP_SEM_FLAG_HAS_ACTION_TARGET 64
#define OP_SEM_FLAG_DISABLED 128
#define OP_SEM_FLAG_ALL 255

/* Corner curve (CALayerCornerCurve) */
#define OP_CORNER_CURVE_CIRCULAR 0
#define OP_CORNER_CURVE_CONTINUOUS 1

/* Masked corners (CACornerMask bits) */
#define OP_CORNER_MIN_X_MIN_Y 1
#define OP_CORNER_MAX_X_MIN_Y 2
#define OP_CORNER_MIN_X_MAX_Y 4
#define OP_CORNER_MAX_X_MAX_Y 8

/* Contents gravity (CALayerContentsGravity) */
#define OP_GRAVITY_CENTER 0
#define OP_GRAVITY_TOP 1
#define OP_GRAVITY_BOTTOM 2
#define OP_GRAVITY_LEFT 3
#define OP_GRAVITY_RIGHT 4
#define OP_GRAVITY_TOP_LEFT 5
#define OP_GRAVITY_TOP_RIGHT 6
#define OP_GRAVITY_BOTTOM_LEFT 7
#define OP_GRAVITY_BOTTOM_RIGHT 8
#define OP_GRAVITY_RESIZE 9
#define OP_GRAVITY_RESIZE_ASPECT 10
#define OP_GRAVITY_RESIZE_ASPECT_FILL 11

/* Content kinds (SET_CONTENT) */
#define OP_CONTENT_NONE 0
#define OP_CONTENT_TEXT 1
#define OP_CONTENT_IMAGE 2
#define OP_CONTENT_PATH 3
#define OP_CONTENT_VECTOR 4
#define OP_CONTENT_CANVAS 5

/* Canvas vector command opcodes (OP_CONTENT_CANVAS, version 1.1) */
#define OP_VCMD_SAVE 1
#define OP_VCMD_RESTORE 2
#define OP_VCMD_TRANSFORM 3
#define OP_VCMD_CLIP_PATH 4
#define OP_VCMD_SET_OPACITY 5
#define OP_VCMD_SET_BLEND_MODE 6
#define OP_VCMD_FILL_PATH 7
#define OP_VCMD_STROKE_PATH 8
#define OP_VCMD_DRAW_TEXT 9
#define OP_VCMD_DRAW_IMAGE 10
#define OP_VCMD_SAVE_LAYER 11
#define OP_VCMD_FILL_GRADIENT 12

/* Gradient kinds for OP_VCMD_FILL_GRADIENT (version 2.1) */
#define OP_GRADIENT_LINEAR 0
#define OP_GRADIENT_RADIAL 1

/* Clip flags for OP_VCMD_CLIP_PATH */
#define OP_CLIP_FLAG_INVERSE 1

/* Image & SF Symbol rendering mode (UIImage.RenderingMode + SymbolRenderingMode, v1.2) */
#define OP_IMAGE_RENDERING_ORIGINAL 0
#define OP_IMAGE_RENDERING_TEMPLATE 1
#define OP_IMAGE_RENDERING_HIERARCHICAL 2
#define OP_IMAGE_RENDERING_PALETTE 3
#define OP_IMAGE_RENDERING_MULTICOLOR 4

/* Path verbs (CGPathElementType raw values) */
#define OP_PATH_MOVE 0
#define OP_PATH_LINE 1
#define OP_PATH_QUAD 2
#define OP_PATH_CUBIC 3
#define OP_PATH_CLOSE 4

/* Fill rule, line cap, line join (CAShapeLayer) */
#define OP_FILL_RULE_NONZERO 0
#define OP_FILL_RULE_EVEN_ODD 1
#define OP_LINE_CAP_BUTT 0
#define OP_LINE_CAP_ROUND 1
#define OP_LINE_CAP_SQUARE 2
#define OP_LINE_JOIN_MITER 0
#define OP_LINE_JOIN_ROUND 1
#define OP_LINE_JOIN_BEVEL 2

/* Text attributes (NSTextAlignment and NSLineBreakMode raw values) */
#define OP_TEXT_ALIGN_LEFT 0
#define OP_TEXT_ALIGN_CENTER 1
#define OP_TEXT_ALIGN_RIGHT 2
#define OP_TEXT_ALIGN_JUSTIFIED 3
#define OP_TEXT_ALIGN_NATURAL 4
#define OP_LINE_BREAK_WORD_WRAP 0
#define OP_LINE_BREAK_CHAR_WRAP 1
#define OP_LINE_BREAK_CLIP 2
#define OP_LINE_BREAK_TRUNCATE_HEAD 3
#define OP_LINE_BREAK_TRUNCATE_TAIL 4
#define OP_LINE_BREAK_TRUNCATE_MIDDLE 5
#define OP_FONT_TRAIT_ITALIC 1
#define OP_FONT_TRAIT_MONOSPACED_DIGIT 2

/* Animations */
#define OP_ANIM_BASIC 1
#define OP_ANIM_SPRING 2
#define OP_ANIM_KEYFRAME 3
#define OP_ANIM_FLAG_HAS_FROM 1
#define OP_ANIM_FLAG_HAS_TO 2
#define OP_ANIM_FLAG_HAS_BY 4
#define OP_ANIM_FLAG_HAS_KEY_TIMES 8
#define OP_ANIM_FLAG_AUTOREVERSES 16
#define OP_ANIM_FLAG_ADDITIVE 32
#define OP_ANIM_FLAG_CUMULATIVE 64
#define OP_ANIM_FLAG_REMOVED_ON_COMPLETION 128
#define OP_FILL_MODE_REMOVED 0
#define OP_FILL_MODE_FORWARDS 1
#define OP_FILL_MODE_BACKWARDS 2
#define OP_FILL_MODE_BOTH 3
#define OP_CALCULATION_LINEAR 0
#define OP_CALCULATION_DISCRETE 1
#define OP_CALCULATION_PACED 2
#define OP_CALCULATION_CUBIC 3
#define OP_CALCULATION_CUBIC_PACED 4

/* Animation key-path components: value index for VEC2/RECT fields, or a transform function */
#define OP_COMPONENT_ALL 255
#define OP_COMPONENT_X 0
#define OP_COMPONENT_Y 1
#define OP_COMPONENT_WIDTH 2
#define OP_COMPONENT_HEIGHT 3
#define OP_COMPONENT_ROTATION_X 32
#define OP_COMPONENT_ROTATION_Y 33
#define OP_COMPONENT_ROTATION_Z 34
#define OP_COMPONENT_SCALE 35
#define OP_COMPONENT_SCALE_X 36
#define OP_COMPONENT_SCALE_Y 37
#define OP_COMPONENT_SCALE_Z 38
#define OP_COMPONENT_TRANSLATION_X 39
#define OP_COMPONENT_TRANSLATION_Y 40
#define OP_COMPONENT_TRANSLATION_Z 41

/* Input (UITouch.Phase raw values; key phases) */
#define OP_TOUCH_PHASE_BEGAN 0
#define OP_TOUCH_PHASE_MOVED 1
#define OP_TOUCH_PHASE_STATIONARY 2
#define OP_TOUCH_PHASE_ENDED 3
#define OP_TOUCH_PHASE_CANCELLED 4
#define OP_KEY_PHASE_DOWN 0
#define OP_KEY_PHASE_UP 1

/* Screen traits (UIUserInterfaceIdiom, UIUserInterfaceStyle, UIInterfaceOrientation raw values) */
#define OP_IDIOM_PHONE 0
#define OP_IDIOM_PAD 1
#define OP_STYLE_LIGHT 1
#define OP_STYLE_DARK 2
#define OP_ORIENTATION_PORTRAIT 1
#define OP_ORIENTATION_PORTRAIT_UPSIDE_DOWN 2
#define OP_ORIENTATION_LANDSCAPE_RIGHT 3
#define OP_ORIENTATION_LANDSCAPE_LEFT 4

/* Status codes returned by host imports (negative = failure) */
#define OP_STATUS_OK 0
#define OP_STATUS_UNAVAILABLE -1
#define OP_STATUS_INVALID -2
#define OP_STATUS_NOT_FOUND -3
#define OP_STATUS_BUFFER_TOO_SMALL -4

/* op_run_loop_tick result bits */
#define OP_TICK_NEEDS_FRAME 1
#define OP_TICK_COMMITTED 2

/*
 * Structs written by host imports into wasm memory. Natural alignment; the offsets are part of the
 * contract and checked by _Static_assert in op_commit.c.
 *
 * op_screen_metrics_t is filled from the active device preset (packages/core/src/device-presets.ts):
 * size, scale and safe area follow the requested orientation; nothing is a literal in the SDK.
 */
typedef struct op_screen_metrics {
  double width;                 /* points, UIScreen.bounds in the current orientation */
  double height;
  double scale;                 /* UIScreen.scale */
  double native_scale;          /* physical pixels / points */
  double display_corner_radius; /* points */
  double safe_area_top;
  double safe_area_left;
  double safe_area_bottom;
  double safe_area_right;
  double status_bar_height;
  uint32_t maximum_frames_per_second;
  uint32_t idiom;               /* OP_IDIOM_* */
  uint32_t user_interface_style; /* OP_STYLE_* */
  uint32_t orientation;         /* OP_ORIENTATION_* */
} op_screen_metrics_t;

#define OP_SCREEN_METRICS_SIZE 96
#define OP_SCREEN_METRICS_OFFSET_WIDTH 0
#define OP_SCREEN_METRICS_OFFSET_HEIGHT 8
#define OP_SCREEN_METRICS_OFFSET_SCALE 16
#define OP_SCREEN_METRICS_OFFSET_NATIVE_SCALE 24
#define OP_SCREEN_METRICS_OFFSET_DISPLAY_CORNER_RADIUS 32
#define OP_SCREEN_METRICS_OFFSET_SAFE_AREA_TOP 40
#define OP_SCREEN_METRICS_OFFSET_SAFE_AREA_LEFT 48
#define OP_SCREEN_METRICS_OFFSET_SAFE_AREA_BOTTOM 56
#define OP_SCREEN_METRICS_OFFSET_SAFE_AREA_RIGHT 64
#define OP_SCREEN_METRICS_OFFSET_STATUS_BAR_HEIGHT 72
#define OP_SCREEN_METRICS_OFFSET_MAXIMUM_FRAMES_PER_SECOND 80
#define OP_SCREEN_METRICS_OFFSET_IDIOM 84
#define OP_SCREEN_METRICS_OFFSET_USER_INTERFACE_STYLE 88
#define OP_SCREEN_METRICS_OFFSET_ORIENTATION 92

/* Result of op_text_measure: the same paragraph the compositor paints (skia-text-measurer.ts). */
typedef struct op_text_metrics {
  double width;
  double height;
  double first_baseline;
  double last_baseline;
  uint32_t line_count;
  uint32_t truncated;           /* 1 when number_of_lines or height cut the text */
} op_text_metrics_t;

#define OP_TEXT_METRICS_SIZE 40
#define OP_TEXT_METRICS_OFFSET_WIDTH 0
#define OP_TEXT_METRICS_OFFSET_HEIGHT 8
#define OP_TEXT_METRICS_OFFSET_FIRST_BASELINE 16
#define OP_TEXT_METRICS_OFFSET_LAST_BASELINE 24
#define OP_TEXT_METRICS_OFFSET_LINE_COUNT 32
#define OP_TEXT_METRICS_OFFSET_TRUNCATED 36

/* Result of op_image_info; the image id is the return value. */
typedef struct op_image_info {
  double width;                 /* points */
  double height;
  double scale;
} op_image_info_t;

#define OP_IMAGE_INFO_SIZE 24
#define OP_IMAGE_INFO_OFFSET_WIDTH 0
#define OP_IMAGE_INFO_OFFSET_HEIGHT 8
#define OP_IMAGE_INFO_OFFSET_SCALE 16

/* Result of op_frame_clock (CADisplayLink timestamps, host clock seconds). */
typedef struct op_frame_clock {
  double timestamp;
  double target_timestamp;
  double duration;              /* 1 / preset fps */
  uint32_t frame_index;
  uint32_t reserved;
} op_frame_clock_t;

#define OP_FRAME_CLOCK_SIZE 32
#define OP_FRAME_CLOCK_OFFSET_TIMESTAMP 0
#define OP_FRAME_CLOCK_OFFSET_TARGET_TIMESTAMP 8
#define OP_FRAME_CLOCK_OFFSET_DURATION 16
#define OP_FRAME_CLOCK_OFFSET_FRAME_INDEX 24

/*
 * Host imports (SDK -> engine), wasm module OP_HOST_MODULE. All are synchronous.
 * On non-wasm hosts (swift test) they forward to a table installed with op_host_set_imports();
 * without a table they return OP_STATUS_UNAVAILABLE (op_clock_now returns 0).
 */
#define OP_HOST_MODULE "openpeach_host"

#if defined(__wasm__)
#define OP_HOST_IMPORT(name) __attribute__((import_module(OP_HOST_MODULE), import_name(#name)))
#else
#define OP_HOST_IMPORT(name)
#endif

/* Hands one encoded commit to the engine; returns OP_STATUS_OK or a negative status. */
OP_HOST_IMPORT(op_commit) int32_t op_commit(const uint8_t *bytes, uint32_t length);
/* Fills the screen metrics from the active device preset. */
OP_HOST_IMPORT(op_screen_metrics) int32_t op_screen_metrics(op_screen_metrics_t *out);
/* Measures a `text` encoding (see above) wrapped at max_width (<= 0 = unbounded). */
OP_HOST_IMPORT(op_text_measure) int32_t op_text_measure(const uint8_t *text, uint32_t length, double max_width, op_text_metrics_t *out);
/* Resolves a named or bundle image; returns its image id (> 0) or a negative status. */
OP_HOST_IMPORT(op_image_info) int32_t op_image_info(const uint8_t *name, uint32_t name_length, op_image_info_t *out);
/* Registers font data; writes the family name and returns its byte length or a negative status. */
OP_HOST_IMPORT(op_font_register) int32_t op_font_register(const uint8_t *data, uint32_t length, uint8_t *family_out, uint32_t family_capacity);
/* Monotonic host clock in seconds (CACurrentMediaTime). */
OP_HOST_IMPORT(op_clock_now) double op_clock_now(void);
/* Timestamps of the frame being produced. */
OP_HOST_IMPORT(op_frame_clock) int32_t op_frame_clock(op_frame_clock_t *out);
/* Presentation value of a layer field (hit-testing); writes the value, returns its byte size. */
OP_HOST_IMPORT(op_presentation_value) int32_t op_presentation_value(uint32_t layer_id, uint32_t field_id, uint8_t *out, uint32_t capacity);

#if !defined(__wasm__)
typedef struct op_host_imports {
  int32_t (*commit)(const uint8_t *bytes, uint32_t length);
  int32_t (*screen_metrics)(op_screen_metrics_t *out);
  int32_t (*text_measure)(const uint8_t *text, uint32_t length, double max_width, op_text_metrics_t *out);
  int32_t (*image_info)(const uint8_t *name, uint32_t name_length, op_image_info_t *out);
  int32_t (*font_register)(const uint8_t *data, uint32_t length, uint8_t *family_out, uint32_t family_capacity);
  double (*clock_now)(void);
  int32_t (*frame_clock)(op_frame_clock_t *out);
  int32_t (*presentation_value)(uint32_t layer_id, uint32_t field_id, uint8_t *out, uint32_t capacity);
} op_host_imports_t;

/* Installs (or with NULL removes) the host-test import table. The table must outlive its use. */
void op_host_set_imports(const op_host_imports_t *imports);
#endif

/*
 * Wasm exports (engine -> SDK). The SDK implements each with @_cdecl and the app link exports it;
 * the typedef fixes the signature, the name is the typedef name without "_export_t".
 */
typedef uint8_t *op_alloc_export_t(uint32_t size);
typedef void op_free_export_t(uint8_t *ptr);
/* Runs one run-loop turn for the frame in op_frame_clock; returns OP_TICK_* bits. */
typedef uint32_t op_run_loop_tick_export_t(void);
/* Delivers a touch in window points; returns 1 when a view handled it. */
typedef uint32_t op_dispatch_touch_export_t(uint32_t phase, double x, double y, double timestamp, uint32_t touch_id);
typedef uint32_t op_dispatch_key_export_t(uint32_t phase, uint32_t key_code, uint32_t modifiers, double timestamp);
typedef void op_insert_text_export_t(const uint8_t *utf8, uint32_t length);
typedef void op_delete_backward_export_t(void);
/* Screen metrics or traits changed; the SDK re-reads op_screen_metrics. */
typedef void op_screen_did_change_export_t(void);

#ifdef __cplusplus
}
#endif

#endif /* OP_COMMIT_H */
