#include "op_compositor.h"
#include "op_backdrop_materials.h"
#include "op_backend.h"
#include "op_commit.h"

#include "include/core/SkBlurTypes.h"
#include "include/core/SkCanvas.h"
#include "include/core/SkColor.h"
#include "include/core/SkColorFilter.h"
#include "include/core/SkColorSpace.h"
#include "include/core/SkData.h"
#include "include/core/SkFont.h"
#include "include/core/SkFontArguments.h"
#include "include/core/SkFontMgr.h"
#include "include/core/SkFontTypes.h"
#include "include/core/SkImage.h"
#include "include/core/SkImageFilter.h"
#include "include/core/SkImageInfo.h"
#include "include/core/SkM44.h"
#include "include/core/SkMaskFilter.h"
#include "include/core/SkPaint.h"
#include "include/core/SkPath.h"
#include "include/core/SkPathBuilder.h"
#include "include/core/SkPathEffect.h"
#include "include/core/SkPicture.h"
#include "include/core/SkPictureRecorder.h"
#include "include/core/SkPixmap.h"
#include "include/core/SkRRect.h"
#include "include/core/SkRect.h"
#include "include/core/SkSamplingOptions.h"
#include "include/core/SkShader.h"
#include "include/core/SkSurface.h"
#include "include/core/SkTileMode.h"
#include "include/effects/SkDashPathEffect.h"
#include "include/effects/SkGradientShader.h"
#include "include/effects/SkImageFilters.h"
#include "include/effects/SkTrimPathEffect.h"
#include "include/encode/SkPngEncoder.h"
#include "include/gpu/ganesh/GrDirectContext.h"
#include "modules/skparagraph/include/FontCollection.h"
#include "modules/skparagraph/include/Paragraph.h"
#include "modules/skparagraph/include/ParagraphBuilder.h"
#include "modules/skparagraph/include/ParagraphStyle.h"
#include "modules/skparagraph/include/TextStyle.h"
#include "modules/skparagraph/include/TypefaceFontProvider.h"
#include "modules/skunicode/include/SkUnicode.h"
#include "modules/skunicode/include/SkUnicode_icu.h"

#if defined(__APPLE__)
#include <CoreFoundation/CoreFoundation.h>
#include <CoreGraphics/CoreGraphics.h>
#include <CoreText/CoreText.h>
#include "include/ports/SkTypeface_mac.h"
#endif

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <list>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace openpeach {

namespace {

constexpr uint32_t kMaxViewportDim = 16384u;
constexpr uint64_t kGlyphCacheNamespaceBit = 1ULL << 63;

using Clock = std::chrono::steady_clock;

double elapsedMs(Clock::time_point start, Clock::time_point end) {
  return std::chrono::duration<double, std::milli>(end - start).count();
}

struct Rgba {
  double r = 0.0;
  double g = 0.0;
  double b = 0.0;
  double a = 0.0;

  SkColor toSkColor(double alpha_mul = 1.0) const {
    auto clamp255 = [](double v) -> U8CPU {
      const double c = std::clamp(v, 0.0, 1.0);
      return static_cast<U8CPU>(std::lround(c * 255.0));
    };
    return SkColorSetARGB(clamp255(a * alpha_mul), clamp255(r), clamp255(g), clamp255(b));
  }

  bool operator==(const Rgba& o) const {
    return r == o.r && g == o.g && b == o.b && a == o.a;
  }
  bool operator!=(const Rgba& o) const { return !(*this == o); }
};

struct LinearGradientData {
  bool enabled = false;
  double x0 = 0.0;
  double y0 = 0.0;
  double x1 = 0.0;
  double y1 = 1.0;
  std::vector<SkColor> colors;
  std::vector<SkScalar> positions;
};

struct ShapeData {
  SkPath path;
  Rgba fill;
  Rgba stroke;
  double line_width = 0.0;
  uint32_t fill_rule = OP_FILL_RULE_NONZERO;
  uint32_t line_cap = OP_LINE_CAP_BUTT;
  uint32_t line_join = OP_LINE_JOIN_MITER;
  double miter_limit = 10.0;
  double stroke_start = 0.0;
  double stroke_end = 1.0;
  double dash_phase = 0.0;
  std::vector<double> dashes;
};

struct TextRunData {
  std::string text;
  std::string font_family;
  double font_size = 17.0;
  double font_weight = 0.0;
  uint32_t font_traits = 0;
  Rgba foreground{0.0, 0.0, 0.0, 1.0};
  double kern = 0.0;
  uint32_t underline_style = 0;
  uint32_t strikethrough_style = 0;
  double baseline_offset = 0.0;
};

struct TextData {
  uint32_t alignment = OP_TEXT_ALIGN_LEFT;
  uint32_t line_break_mode = OP_LINE_BREAK_WORD_WRAP;
  uint32_t number_of_lines = 0;
  double line_spacing = 0.0;
  double min_line_height = 0.0;
  double max_line_height = 0.0;
  double line_height_multiple = 0.0;
  std::vector<TextRunData> runs;
};

struct ImageContentData {
  uint32_t image_id = 0;
  uint32_t rendering_mode = OP_IMAGE_RENDERING_ORIGINAL;
  Rgba tint{0.0, 0.0, 0.0, 0.0};
};

struct CanvasCommand {
  uint32_t op = 0;
  std::array<double, 6> matrix = {1.0, 0.0, 0.0, 1.0, 0.0, 0.0};
  uint32_t fill_rule = OP_FILL_RULE_NONZERO;
  uint32_t clip_flags = 0;
  double opacity = 1.0;
  uint32_t blend_mode = 0;
  Rgba color{0.0, 0.0, 0.0, 0.0};
  double line_width = 1.0;
  uint32_t line_cap = OP_LINE_CAP_BUTT;
  uint32_t line_join = OP_LINE_JOIN_MITER;
  double miter_limit = 10.0;
  double dash_phase = 0.0;
  std::vector<double> dashes;
  SkPath path;
  double rect_x = 0.0;
  double rect_y = 0.0;
  double rect_w = 0.0;
  double rect_h = 0.0;
  TextData text;
  uint32_t image_id = 0;
  uint32_t rendering_mode = OP_IMAGE_RENDERING_ORIGINAL;
  uint32_t gradient_kind = OP_GRADIENT_LINEAR;
  std::array<double, 4> gradient_geometry = {0.0, 0.0, 0.0, 0.0};
  std::vector<std::pair<double, Rgba>> gradient_stops;
};

struct LayerNode {
  uint32_t id = 0;
  uint32_t kind = OP_KIND_LAYER;
  uint32_t parent_id = 0;
  std::vector<uint32_t> children;

  double bounds_x = 0.0;
  double bounds_y = 0.0;
  double bounds_w = 0.0;
  double bounds_h = 0.0;
  double pos_x = 0.0;
  double pos_y = 0.0;
  double anchor_x = 0.5;
  double anchor_y = 0.5;
  double z_position = 0.0;
  std::array<double, 16> transform = {
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1};
  std::array<double, 16> sublayer_transform = {
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1};
  double opacity = 1.0;
  bool hidden = false;
  Rgba background_color{0.0, 0.0, 0.0, 0.0};
  double corner_radius = 0.0;
  uint32_t corner_curve = OP_CORNER_CURVE_CIRCULAR;
  uint32_t masked_corners =
      OP_CORNER_MIN_X_MIN_Y | OP_CORNER_MAX_X_MIN_Y |
      OP_CORNER_MIN_X_MAX_Y | OP_CORNER_MAX_X_MAX_Y;
  double border_width = 0.0;
  Rgba border_color{0.0, 0.0, 0.0, 0.0};
  bool masks_to_bounds = false;
  Rgba shadow_color{0.0, 0.0, 0.0, 1.0};
  double shadow_opacity = 0.0;
  double shadow_radius = 3.0;
  double shadow_offset_x = 0.0;
  double shadow_offset_y = -3.0;
  bool has_shadow_path = false;
  SkPath shadow_path;
  uint32_t mask_layer = 0;
  double contents_rect_x = 0.0;
  double contents_rect_y = 0.0;
  double contents_rect_w = 1.0;
  double contents_rect_h = 1.0;
  uint32_t contents_gravity = OP_GRAVITY_RESIZE;
  double contents_scale = 1.0;
  bool is_double_sided = true;

  // Extended compositor effects (Liquid Glass / linear gradients / SF Symbol modes)
  double backdrop_blur_sigma = 0.0;
  Rgba backdrop_tint{0.0, 0.0, 0.0, 0.0};
  double glass_specular_opacity = 0.0;
  LinearGradientData gradient;
  uint32_t symbol_rendering_mode = OP_IMAGE_RENDERING_ORIGINAL;
  std::vector<Rgba> foreground_palette;

  // SwiftUI / UIKit semantic identity & state (v1.3 OP_FIELD_SEMANTICS)
  struct SemanticsData {
    bool present = false;
    uint32_t role = OP_ROLE_NONE;
    uint32_t flags = 0;
    uint32_t bool_value = 0;
    double number_value = 0.0;
    std::string text_value;
    std::string title;
    std::string image_name;
    std::string system_image;
    std::string action_target;
    bool has_layout_direction = false;
    bool is_rtl = false;
    std::string locale;
  } semantics;

  uint32_t content_kind = OP_CONTENT_NONE;
  TextData text_content;
  ImageContentData image_content;
  std::vector<ShapeData> shapes;
  std::vector<CanvasCommand> canvas_commands;

  // Versioning for dirty-rect & local-space SkPicture caching (Invariant 6)
  uint64_t local_content_version = 1;
  uint64_t visual_version = 1;
  sk_sp<SkPicture> cached_picture;
  uint64_t cached_picture_version = 0;
  uint64_t cached_picture_image_gen = 0;

  // Cached Liquid Glass shaders & GPU backdrop filter (keyed by local_content_version + bounds)
  uint64_t cached_glass_version = 0;
  double cached_glass_w = -1.0;
  double cached_glass_h = -1.0;
  sk_sp<SkImageFilter> cached_backdrop_filter;
  sk_sp<SkShader> cached_glass_sheen;
  sk_sp<SkShader> cached_glass_rim;
  sk_sp<SkShader> cached_glass_outer;

  // Cached z-sorted child order (invalidated on child insert/remove or z_position change)
  mutable std::vector<uint32_t> sorted_children_cache;
  mutable bool sorted_children_dirty = true;
  mutable bool sorted_uses_raw_children = true;
};

struct FrameLayerRecord {
  uint32_t id = 0;
  uint32_t parent_id = 0;
  uint32_t z_order_index = 0;
  LayerNode* node_ptr = nullptr;
  uint64_t local_content_version = 0;
  uint64_t visual_version = 0;
  uint64_t mask_visual_version = 0;
  uint64_t image_gen = 0;
  double opacity = 1.0;
  bool hidden = false;
  double backdrop_blur_sigma = 0.0;
  double glass_specular_opacity = 0.0;
  SkM44 world_matrix = SkM44();
  SkIRect world_bounds = SkIRect::MakeEmpty();
  SkIRect subtree_world_bounds = SkIRect::MakeEmpty();
  SkIRect world_clip = SkIRect::MakeEmpty();
  SkIRect rrect_world_bounds = SkIRect::MakeEmpty();
  int32_t rrect_corner_radius_px = 0;
  bool rrect_axis_aligned = true;
};

bool dirtyIntersectsRRectCornerFringe(
    const SkIRect& dirty,
    const FrameLayerRecord& rec) {
  if (rec.rrect_world_bounds.isEmpty() || rec.rrect_corner_radius_px <= 0) {
    return false;
  }
  if (!SkIRect::Intersects(dirty, rec.rrect_world_bounds)) {
    return false;
  }
  if (dirty.contains(rec.rrect_world_bounds)) {
    return false;
  }
  if (!rec.rrect_axis_aligned) {
    return true;
  }
  const SkIRect& b = rec.rrect_world_bounds;
  const int32_t r = rec.rrect_corner_radius_px;
  const SkIRect corners[4] = {
      SkIRect::MakeLTRB(b.fLeft, b.fTop, std::min(b.fRight, b.fLeft + r), std::min(b.fBottom, b.fTop + r)),
      SkIRect::MakeLTRB(std::max(b.fLeft, b.fRight - r), b.fTop, b.fRight, std::min(b.fBottom, b.fTop + r)),
      SkIRect::MakeLTRB(b.fLeft, std::max(b.fTop, b.fBottom - r), std::min(b.fRight, b.fLeft + r), b.fBottom),
      SkIRect::MakeLTRB(std::max(b.fLeft, b.fRight - r), std::max(b.fTop, b.fBottom - r), b.fRight, b.fBottom),
  };
  for (const auto& c : corners) {
    if (SkIRect::Intersects(dirty, c)) {
      return true;
    }
  }
  return false;
}

const sk_sp<SkColorSpace>& srgbColorSpace() {
  static const sk_sp<SkColorSpace> kSrgb = SkColorSpace::MakeSRGB();
  return kSrgb;
}

sk_sp<SkColorFilter> makeSaturationColorFilter(float s) {
  const float rw = 0.2126f * (1.0f - s);
  const float gw = 0.7152f * (1.0f - s);
  const float bw = 0.0722f * (1.0f - s);
  const float sat_matrix[20] = {
      rw + s, gw, bw, 0.0f, 0.0f,
      rw, gw + s, bw, 0.0f, 0.0f,
      rw, gw, bw + s, 0.0f, 0.0f,
      0.0f, 0.0f, 0.0f, 1.0f, 0.0f,
  };
  return SkColorFilters::Matrix(sat_matrix);
}

sk_sp<SkColorFilter> cachedSaturationColorFilter(float s) {
  if (std::fabs(s - 1.8f) < 1e-4f) {
    static const sk_sp<SkColorFilter> kSat18 = makeSaturationColorFilter(1.8f);
    return kSat18;
  }
  if (std::fabs(s - 1.5f) < 1e-4f) {
    static const sk_sp<SkColorFilter> kSat15 = makeSaturationColorFilter(1.5f);
    return kSat15;
  }
  return makeSaturationColorFilter(s);
}

bool matricesEqual(const SkM44& a, const SkM44& b) {
  if (a == b) return true;
  float ma[16], mb[16];
  a.getColMajor(ma);
  b.getColMajor(mb);
  for (int i = 0; i < 16; ++i) {
    if (std::fabs(ma[i] - mb[i]) > 1e-5f) return false;
  }
  return true;
}

bool isIdentityArray(const std::array<double, 16>& t) {
  return t[0] == 1.0 && t[5] == 1.0 && t[10] == 1.0 && t[15] == 1.0 &&
         t[1] == 0.0 && t[2] == 0.0 && t[3] == 0.0 &&
         t[4] == 0.0 && t[6] == 0.0 && t[7] == 0.0 &&
         t[8] == 0.0 && t[9] == 0.0 && t[11] == 0.0 &&
         t[12] == 0.0 && t[13] == 0.0 && t[14] == 0.0;
}

SkM44 arrayToSkM44(const std::array<double, 16>& t) {
  return SkM44(
      static_cast<SkScalar>(t[0]),  static_cast<SkScalar>(t[4]),
      static_cast<SkScalar>(t[8]),  static_cast<SkScalar>(t[12]),
      static_cast<SkScalar>(t[1]),  static_cast<SkScalar>(t[5]),
      static_cast<SkScalar>(t[9]),  static_cast<SkScalar>(t[13]),
      static_cast<SkScalar>(t[2]),  static_cast<SkScalar>(t[6]),
      static_cast<SkScalar>(t[10]), static_cast<SkScalar>(t[14]),
      static_cast<SkScalar>(t[3]),  static_cast<SkScalar>(t[7]),
      static_cast<SkScalar>(t[11]), static_cast<SkScalar>(t[15]));
}

SkM44 computeLocalLayerMatrix(const LayerNode& node) {
  const SkScalar tx = static_cast<SkScalar>(node.pos_x - node.anchor_x * node.bounds_w);
  const SkScalar ty = static_cast<SkScalar>(node.pos_y - node.anchor_y * node.bounds_h);
  SkM44 m = SkM44::Translate(tx, ty, 0.0f);
  if (!isIdentityArray(node.transform)) {
    const SkScalar ax = static_cast<SkScalar>(node.anchor_x * node.bounds_w);
    const SkScalar ay = static_cast<SkScalar>(node.anchor_y * node.bounds_h);
    m.preTranslate(ax, ay, 0.0f);
    m.preConcat(arrayToSkM44(node.transform));
    m.preTranslate(-ax, -ay, 0.0f);
  }
  return m;
}

SkM44 computeChildTransformMatrix(const LayerNode& node, const SkM44& layer_world) {
  SkM44 m = layer_world;
  if (!isIdentityArray(node.sublayer_transform)) {
    const SkScalar ax = static_cast<SkScalar>(node.anchor_x * node.bounds_w);
    const SkScalar ay = static_cast<SkScalar>(node.anchor_y * node.bounds_h);
    m.preTranslate(ax, ay, 0.0f);
    m.preConcat(arrayToSkM44(node.sublayer_transform));
    m.preTranslate(-ax, -ay, 0.0f);
  }
  if (node.bounds_x != 0.0 || node.bounds_y != 0.0) {
    m.preTranslate(static_cast<SkScalar>(-node.bounds_x),
                   static_cast<SkScalar>(-node.bounds_y),
                   0.0f);
  }
  return m;
}

SkRect projectRectThroughM44(const SkM44& m, const SkRect& r) {
  if (r.isEmpty()) return SkRect::MakeEmpty();
  const SkV4 corners[4] = {
      m.map(r.fLeft,  r.fTop,    0.0f, 1.0f),
      m.map(r.fRight, r.fTop,    0.0f, 1.0f),
      m.map(r.fRight, r.fBottom, 0.0f, 1.0f),
      m.map(r.fLeft,  r.fBottom, 0.0f, 1.0f),
  };
  float min_x = std::numeric_limits<float>::infinity();
  float min_y = std::numeric_limits<float>::infinity();
  float max_x = -std::numeric_limits<float>::infinity();
  float max_y = -std::numeric_limits<float>::infinity();
  for (const auto& c : corners) {
    const float inv_w = (std::fabs(c.w) > 1e-6f) ? (1.0f / c.w) : 1.0f;
    const float px = c.x * inv_w;
    const float py = c.y * inv_w;
    if (!std::isfinite(px) || !std::isfinite(py)) continue;
    min_x = std::min(min_x, px);
    min_y = std::min(min_y, py);
    max_x = std::max(max_x, px);
    max_y = std::max(max_y, py);
  }
  if (!std::isfinite(min_x) || !std::isfinite(min_y) ||
      !std::isfinite(max_x) || !std::isfinite(max_y)) {
    return SkRect::MakeEmpty();
  }
  return SkRect::MakeLTRB(min_x, min_y, max_x, max_y);
}

SkIRect roundOutAndClip(const SkRect& r, const SkIRect& clip) {
  if (r.isEmpty() || clip.isEmpty()) return SkIRect::MakeEmpty();
  SkIRect out = r.roundOut();
  if (!out.intersect(clip)) {
    return SkIRect::MakeEmpty();
  }
  return out;
}

SkRRect makeLayerRRect(const LayerNode& node, const SkRect& rect) {
  SkRRect rrect;
  if (node.corner_radius > 0.0 && rect.width() > 0.0f && rect.height() > 0.0f) {
    const SkScalar max_r = std::min(rect.width(), rect.height()) * 0.5f;
    const SkScalar r = std::min(static_cast<SkScalar>(node.corner_radius), max_r);
    SkVector radii[4] = {
        {(node.masked_corners & OP_CORNER_MIN_X_MIN_Y) ? r : 0.0f,
         (node.masked_corners & OP_CORNER_MIN_X_MIN_Y) ? r : 0.0f},
        {(node.masked_corners & OP_CORNER_MAX_X_MIN_Y) ? r : 0.0f,
         (node.masked_corners & OP_CORNER_MAX_X_MIN_Y) ? r : 0.0f},
        {(node.masked_corners & OP_CORNER_MAX_X_MAX_Y) ? r : 0.0f,
         (node.masked_corners & OP_CORNER_MAX_X_MAX_Y) ? r : 0.0f},
        {(node.masked_corners & OP_CORNER_MIN_X_MAX_Y) ? r : 0.0f,
         (node.masked_corners & OP_CORNER_MIN_X_MAX_Y) ? r : 0.0f},
    };
    rrect.setRectRadii(rect, radii);
  } else {
    rrect.setRect(rect);
  }
  return rrect;
}

// The measured material a layer shows, if its tint names one.
std::optional<BackdropMaterial> measuredBackdrop(const LayerNode& node) {
  if (!std::isfinite(node.backdrop_blur_sigma) || node.backdrop_blur_sigma <= 0.0 ||
      node.bounds_w <= 0.0 || node.bounds_h <= 0.0) {
    return std::nullopt;
  }
  const Rgba& tint = node.backdrop_tint;
  return backdropMaterialFor(
      {tint.r, tint.g, tint.b, tint.a},
      std::isfinite(node.glass_specular_opacity) && node.glass_specular_opacity > 0.0,
      static_cast<float>(node.bounds_w), static_cast<float>(node.bounds_h));
}

// Invariant 1: Compute local visual bounds including shadowRadius + abs(shadowOffset),
// borderWidth, vector stroke miter outsets, and anti-aliasing guard margin.
SkRect computeLocalVisualBounds(const LayerNode& node) {
  SkRect local = SkRect::MakeXYWH(
      0.0f, 0.0f,
      static_cast<SkScalar>(std::max(0.0, node.bounds_w)),
      static_cast<SkScalar>(std::max(0.0, node.bounds_h)));

  if (!node.masks_to_bounds) {
    for (const auto& shape : node.shapes) {
      SkRect sb = shape.path.getBounds();
      if (!sb.isEmpty()) {
        if (shape.stroke.a > 0.0 && shape.line_width > 0.0) {
          const SkScalar miter_factor =
              (shape.line_join == OP_LINE_JOIN_MITER)
                  ? static_cast<SkScalar>(std::max(1.0, std::min(shape.miter_limit, 10.0)) * 0.5)
                  : 0.5f;
          const SkScalar pad = static_cast<SkScalar>(shape.line_width) * miter_factor + 1.0f;
          sb.outset(pad, pad);
        }
        local.join(sb);
      }
    }
  }

  // Border outset (stroke is centered on the layer boundary)
  if (node.border_width > 0.0 && node.border_color.a > 0.0 &&
      node.bounds_w > 0.0 && node.bounds_h > 0.0) {
    const SkScalar border_pad = static_cast<SkScalar>(node.border_width * 0.5 + 1.0);
    SkRect border_rect = SkRect::MakeXYWH(
        0.0f, 0.0f,
        static_cast<SkScalar>(node.bounds_w),
        static_cast<SkScalar>(node.bounds_h));
    border_rect.outset(border_pad, border_pad);
    local.join(border_rect);
  }

  // Shadow outset (3 * sigma + shadowOffset)
  if (node.shadow_opacity > 0.0 && node.shadow_color.a > 0.0) {
    SkRect shadow_base =
        node.has_shadow_path
            ? node.shadow_path.getBounds()
            : SkRect::MakeXYWH(0.0f, 0.0f,
                               static_cast<SkScalar>(std::max(0.0, node.bounds_w)),
                               static_cast<SkScalar>(std::max(0.0, node.bounds_h)));
    if (!shadow_base.isEmpty()) {
      const SkScalar blur_pad = static_cast<SkScalar>(std::ceil(3.0 * std::max(0.0, node.shadow_radius)) + 2.0);
      shadow_base.offset(static_cast<SkScalar>(node.shadow_offset_x),
                         static_cast<SkScalar>(node.shadow_offset_y));
      shadow_base.outset(blur_pad, blur_pad);
      local.join(shadow_base);
    }
  }

  // The shadow glass casts
  const std::optional<BackdropMaterial> material = measuredBackdrop(node);
  if (material && material->rim && glassShadowOpacity(*material->rim, static_cast<float>(node.bounds_w),
                                             static_cast<float>(node.bounds_h)) > 0.0f) {
    SkRect cast = SkRect::MakeWH(static_cast<SkScalar>(node.bounds_w), static_cast<SkScalar>(node.bounds_h));
    cast.outset(3.0f * kGlassShadowSigma, 3.0f * kGlassShadowSigma);
    cast.offset(0.0f, kGlassShadowOffsetY);
    local.join(cast);
  }

  // Anti-aliasing / rotated-edge / text-overshoot guard margin on non-empty bounds
  if (!local.isEmpty()) {
    const SkScalar guard =
        (node.content_kind == OP_CONTENT_TEXT && !node.masks_to_bounds) ? 4.0f : 2.0f;
    local.outset(guard, guard);
  }
  return local;
}

uint64_t fnv1aHashBytes(const void* data, size_t len, uint64_t seed = 14695981039346656037ULL) {
  const auto* p = static_cast<const uint8_t*>(data);
  uint64_t h = seed;
  for (size_t i = 0; i < len; ++i) {
    h ^= static_cast<uint64_t>(p[i]);
    h *= 1099511628211ULL;
  }
  return h;
}

uint64_t hashTextData(const TextData& td, float max_width) {
  uint64_t h = 14695981039346656037ULL;
  h = fnv1aHashBytes(&td.alignment, sizeof(td.alignment), h);
  h = fnv1aHashBytes(&td.line_break_mode, sizeof(td.line_break_mode), h);
  h = fnv1aHashBytes(&td.number_of_lines, sizeof(td.number_of_lines), h);
  h = fnv1aHashBytes(&td.line_spacing, sizeof(td.line_spacing), h);
  h = fnv1aHashBytes(&max_width, sizeof(max_width), h);
  for (const auto& run : td.runs) {
    h = fnv1aHashBytes(run.text.data(), run.text.size(), h);
    h = fnv1aHashBytes(run.font_family.data(), run.font_family.size(), h);
    h = fnv1aHashBytes(&run.font_size, sizeof(run.font_size), h);
    h = fnv1aHashBytes(&run.font_weight, sizeof(run.font_weight), h);
    h = fnv1aHashBytes(&run.font_traits, sizeof(run.font_traits), h);
    h = fnv1aHashBytes(&run.foreground, sizeof(run.foreground), h);
    h = fnv1aHashBytes(&run.kern, sizeof(run.kern), h);
  }
  return h | kGlyphCacheNamespaceBit;
}

class BinaryReader {
 public:
  BinaryReader(const uint8_t* data, size_t len) : data_(data), len_(len), pos_(0) {}

  size_t remaining() const { return pos_ <= len_ ? (len_ - pos_) : 0; }

  bool readU8(uint8_t& out) {
    if (remaining() < 1) return false;
    out = data_[pos_++];
    return true;
  }

  bool readU16(uint16_t& out) {
    if (remaining() < 2) return false;
    std::memcpy(&out, data_ + pos_, 2);
    pos_ += 2;
    return true;
  }

  bool readU32(uint32_t& out) {
    if (remaining() < 4) return false;
    std::memcpy(&out, data_ + pos_, 4);
    pos_ += 4;
    return true;
  }

  bool readF64(double& out) {
    if (remaining() < 8) return false;
    std::memcpy(&out, data_ + pos_, 8);
    pos_ += 8;
    return true;
  }

  bool readColor(Rgba& out) {
    return readF64(out.r) && readF64(out.g) && readF64(out.b) && readF64(out.a);
  }

  bool skip(size_t n) {
    if (remaining() < n) return false;
    pos_ += n;
    return true;
  }

  bool readString(std::string& out) {
    uint32_t byte_len = 0;
    if (!readU32(byte_len)) return false;
    const size_t padded = (static_cast<size_t>(byte_len) + 3u) & ~static_cast<size_t>(3u);
    if (remaining() < padded) return false;
    out.assign(reinterpret_cast<const char*>(data_ + pos_), byte_len);
    pos_ += padded;
    return true;
  }

  bool readBytes(std::vector<uint8_t>& out) {
    uint32_t byte_len = 0;
    if (!readU32(byte_len)) return false;
    const size_t padded = (static_cast<size_t>(byte_len) + 3u) & ~static_cast<size_t>(3u);
    if (remaining() < padded) return false;
    out.assign(data_ + pos_, data_ + pos_ + byte_len);
    pos_ += padded;
    return true;
  }

  bool readBytesSlice(const uint8_t*& out_ptr, size_t& out_len) {
    uint32_t byte_len = 0;
    if (!readU32(byte_len)) return false;
    const size_t padded = (static_cast<size_t>(byte_len) + 3u) & ~static_cast<size_t>(3u);
    if (remaining() < padded) return false;
    out_ptr = data_ + pos_;
    out_len = byte_len;
    pos_ += padded;
    return true;
  }

  bool skipTypedValue(uint32_t vt) {
    switch (vt) {
      case OP_VT_U32: return skip(OP_VT_U32_SIZE);
      case OP_VT_F64: return skip(OP_VT_F64_SIZE);
      case OP_VT_VEC2: return skip(OP_VT_VEC2_SIZE);
      case OP_VT_RECT: return skip(OP_VT_RECT_SIZE);
      case OP_VT_COLOR: return skip(OP_VT_COLOR_SIZE);
      case OP_VT_TRANSFORM3D: return skip(OP_VT_TRANSFORM3D_SIZE);
      case OP_VT_BYTES: {
        uint32_t byte_len = 0;
        if (!readU32(byte_len)) return false;
        const size_t padded = (static_cast<size_t>(byte_len) + 3u) & ~static_cast<size_t>(3u);
        return skip(padded);
      }
      default:
        return false;
    }
  }

  bool readPath(SkPath& out) {
    uint32_t elem_count = 0;
    if (!readU32(elem_count)) return false;
    if (static_cast<size_t>(elem_count) > remaining() / 4u) return false;
    SkPathBuilder builder;
    for (uint32_t i = 0; i < elem_count; ++i) {
      uint32_t verb = 0;
      if (!readU32(verb)) return false;
      double x0 = 0, y0 = 0, x1 = 0, y1 = 0, x2 = 0, y2 = 0;
      switch (verb) {
        case OP_PATH_MOVE:
          if (!readF64(x0) || !readF64(y0)) return false;
          builder.moveTo(static_cast<SkScalar>(x0), static_cast<SkScalar>(y0));
          break;
        case OP_PATH_LINE:
          if (!readF64(x0) || !readF64(y0)) return false;
          builder.lineTo(static_cast<SkScalar>(x0), static_cast<SkScalar>(y0));
          break;
        case OP_PATH_QUAD:
          if (!readF64(x0) || !readF64(y0) || !readF64(x1) || !readF64(y1)) return false;
          builder.quadTo(static_cast<SkScalar>(x0), static_cast<SkScalar>(y0),
                         static_cast<SkScalar>(x1), static_cast<SkScalar>(y1));
          break;
        case OP_PATH_CUBIC:
          if (!readF64(x0) || !readF64(y0) || !readF64(x1) || !readF64(y1) ||
              !readF64(x2) || !readF64(y2)) {
            return false;
          }
          builder.cubicTo(static_cast<SkScalar>(x0), static_cast<SkScalar>(y0),
                          static_cast<SkScalar>(x1), static_cast<SkScalar>(y1),
                          static_cast<SkScalar>(x2), static_cast<SkScalar>(y2));
          break;
        case OP_PATH_CLOSE:
          builder.close();
          break;
        default:
          return false;
      }
    }
    out = builder.detach();
    return true;
  }

  bool readShape(ShapeData& out) {
    if (!readPath(out.path)) return false;
    if (!readColor(out.fill) || !readColor(out.stroke)) return false;
    if (!readF64(out.line_width)) return false;
    if (!readU32(out.fill_rule) || !readU32(out.line_cap) || !readU32(out.line_join)) return false;
    if (!readF64(out.miter_limit) || !readF64(out.stroke_start) ||
        !readF64(out.stroke_end) || !readF64(out.dash_phase)) {
      return false;
    }
    uint32_t dash_count = 0;
    if (!readU32(dash_count)) return false;
    if (static_cast<size_t>(dash_count) > remaining() / 8u) return false;
    out.dashes.resize(dash_count);
    for (uint32_t i = 0; i < dash_count; ++i) {
      if (!readF64(out.dashes[i])) return false;
    }
    out.path.setFillType(out.fill_rule == OP_FILL_RULE_EVEN_ODD
                             ? SkPathFillType::kEvenOdd
                             : SkPathFillType::kWinding);
    return true;
  }

  bool readText(TextData& out) {
    uint32_t run_count = 0;
    if (!readU32(out.alignment) || !readU32(out.line_break_mode) ||
        !readU32(out.number_of_lines) || !readU32(run_count)) {
      return false;
    }
    if (!readF64(out.line_spacing) || !readF64(out.min_line_height) ||
        !readF64(out.max_line_height) || !readF64(out.line_height_multiple)) {
      return false;
    }
    if (static_cast<size_t>(run_count) > remaining() / 84u) return false;
    out.runs.clear();
    out.runs.reserve(run_count);
    for (uint32_t i = 0; i < run_count; ++i) {
      TextRunData run;
      if (!readString(run.text) || !readString(run.font_family)) return false;
      if (!readF64(run.font_size) || !readF64(run.font_weight) || !readU32(run.font_traits)) {
        return false;
      }
      if (!readColor(run.foreground) || !readF64(run.kern) ||
          !readU32(run.underline_style) || !readU32(run.strikethrough_style) ||
          !readF64(run.baseline_offset)) {
        return false;
      }
      out.runs.push_back(std::move(run));
    }
    return true;
  }

  bool readCanvasCommand(CanvasCommand& out) {
    if (!readU32(out.op)) return false;
    switch (out.op) {
      case OP_VCMD_SAVE:
      case OP_VCMD_RESTORE:
        return true;
      case OP_VCMD_TRANSFORM:
        for (int i = 0; i < 6; ++i) {
          if (!readF64(out.matrix[i])) return false;
        }
        return true;
      case OP_VCMD_CLIP_PATH:
        if (!readU32(out.fill_rule) || !readU32(out.clip_flags) || !readPath(out.path)) {
          return false;
        }
        out.path.setFillType(out.fill_rule == OP_FILL_RULE_EVEN_ODD
                                 ? SkPathFillType::kEvenOdd
                                 : SkPathFillType::kWinding);
        return true;
      case OP_VCMD_SET_OPACITY:
        return readF64(out.opacity);
      case OP_VCMD_SET_BLEND_MODE:
        return readU32(out.blend_mode);
      case OP_VCMD_FILL_PATH:
        if (!readColor(out.color) || !readU32(out.fill_rule) || !readPath(out.path)) {
          return false;
        }
        out.path.setFillType(out.fill_rule == OP_FILL_RULE_EVEN_ODD
                                 ? SkPathFillType::kEvenOdd
                                 : SkPathFillType::kWinding);
        return true;
      case OP_VCMD_STROKE_PATH: {
        uint32_t dash_count = 0;
        if (!readColor(out.color) || !readF64(out.line_width) ||
            !readU32(out.line_cap) || !readU32(out.line_join) ||
            !readF64(out.miter_limit) || !readF64(out.dash_phase) ||
            !readU32(dash_count)) {
          return false;
        }
        if (static_cast<size_t>(dash_count) > remaining() / 8u) return false;
        out.dashes.resize(dash_count);
        for (uint32_t i = 0; i < dash_count; ++i) {
          if (!readF64(out.dashes[i])) return false;
        }
        return readPath(out.path);
      }
      case OP_VCMD_DRAW_TEXT:
        if (!readF64(out.rect_x) || !readF64(out.rect_y) ||
            !readF64(out.rect_w) || !readF64(out.rect_h)) {
          return false;
        }
        return readText(out.text);
      case OP_VCMD_DRAW_IMAGE:
        return readU32(out.image_id) && readU32(out.rendering_mode) &&
               readColor(out.color) &&
               readF64(out.rect_x) && readF64(out.rect_y) &&
               readF64(out.rect_w) && readF64(out.rect_h);
      case OP_VCMD_SAVE_LAYER:
        return readF64(out.opacity) && readU32(out.blend_mode);
      case OP_VCMD_FILL_GRADIENT: {
        if (!readU32(out.gradient_kind)) return false;
        for (double& value : out.gradient_geometry) {
          if (!readF64(value)) return false;
        }
        uint32_t stop_count = 0;
        if (!readU32(out.fill_rule) || !readU32(stop_count)) return false;
        if (static_cast<size_t>(stop_count) > remaining() / 40u) return false;
        out.gradient_stops.reserve(stop_count);
        for (uint32_t i = 0; i < stop_count; ++i) {
          std::pair<double, Rgba> stop;
          if (!readF64(stop.first) || !readColor(stop.second)) return false;
          out.gradient_stops.push_back(stop);
        }
        if (!readPath(out.path)) return false;
        out.path.setFillType(out.fill_rule == OP_FILL_RULE_EVEN_ODD
                                 ? SkPathFillType::kEvenOdd
                                 : SkPathFillType::kWinding);
        return true;
      }
      default:
        return false;
    }
  }

 private:
  const uint8_t* data_;
  size_t len_;
  size_t pos_;
};

struct AnimValue {
  uint32_t type = 0;
  std::vector<double> comps;
};

struct LayerAnimation {
  std::string key;
  uint16_t field = 0;
  uint8_t component = OP_COMPONENT_ALL;
  uint8_t kind = OP_ANIM_BASIC;
  uint32_t flags = 0;
  uint32_t fill_mode = OP_FILL_MODE_REMOVED;
  uint32_t calculation_mode = OP_CALCULATION_LINEAR;
  double begin_time = 0.0;
  double duration = 0.0;
  double speed = 1.0;
  double time_offset = 0.0;
  double repeat_count = 0.0;
  double repeat_duration = 0.0;
  std::array<double, 4> timing = {0.0, 0.0, 1.0, 1.0};
  std::array<double, 4> spring = {1.0, 100.0, 10.0, 0.0};
  bool has_from = false;
  bool has_to = false;
  bool has_by = false;
  AnimValue from;
  AnimValue to;
  AnimValue by;
  std::vector<AnimValue> kf_values;
  std::vector<double> kf_times;
  std::vector<std::array<double, 4>> kf_timings;
};

struct SharedValueBinding {
  uint32_t field_id = 0;
  uint32_t component = OP_COMPONENT_ALL;
  uint32_t slot_index = 0;
  uint32_t op_kind = OP_COMP_SV_OP_IDENTITY;
  double scale = 1.0;
  double bias = 0.0;
  std::vector<double> input_range;
  std::vector<double> output_range;
  uint32_t extrapolate_left = OP_COMP_EXTRAPOLATE_EXTEND;
  uint32_t extrapolate_right = OP_COMP_EXTRAPOLATE_EXTEND;
};

enum class AnimEvalStatus { Inactive, Active, Finished };

struct AnimEvalState {
  AnimEvalStatus status = AnimEvalStatus::Inactive;
  double fraction = 0.0;
  double iteration_time = 0.0;
  int64_t iteration = 0;
};

double animIterationDuration(const LayerAnimation& a) {
  return a.duration * ((a.flags & OP_ANIM_FLAG_AUTOREVERSES) ? 2.0 : 1.0);
}

double animActiveDuration(const LayerAnimation& a) {
  if (a.repeat_duration > 0.0) return a.repeat_duration;
  return animIterationDuration(a) * (a.repeat_count > 0.0 ? a.repeat_count : 1.0);
}

AnimEvalState evaluateAnimState(const LayerAnimation& a, double time) {
  AnimEvalState st;
  if (!std::isfinite(time) || !std::isfinite(a.begin_time) || !std::isfinite(a.speed)) {
    st.status = AnimEvalStatus::Inactive;
    return st;
  }
  const double local = (time - a.begin_time) * a.speed + a.time_offset;
  const double active = animActiveDuration(a);
  const bool fills_backwards =
      (a.fill_mode == OP_FILL_MODE_BACKWARDS || a.fill_mode == OP_FILL_MODE_BOTH);
  const bool fills_forwards =
      (a.fill_mode == OP_FILL_MODE_FORWARDS || a.fill_mode == OP_FILL_MODE_BOTH);
  double t = 0.0;
  if (local < 0.0) {
    if (!fills_backwards) {
      st.status = AnimEvalStatus::Inactive;
      return st;
    }
    t = 0.0;
  } else if (std::isfinite(active) && local >= active) {
    if ((a.flags & OP_ANIM_FLAG_REMOVED_ON_COMPLETION) || !fills_forwards) {
      st.status = AnimEvalStatus::Finished;
      return st;
    }
    t = active;
  } else {
    t = local;
  }
  st.status = AnimEvalStatus::Active;
  if (!(a.duration > 0.0) || !std::isfinite(a.duration)) {
    st.fraction = 1.0;
    st.iteration_time = 0.0;
    st.iteration = 0;
    return st;
  }
  const double iter_dur = animIterationDuration(a);
  int64_t iter = static_cast<int64_t>(std::floor(t / iter_dur));
  double within = t - static_cast<double>(iter) * iter_dur;
  if (std::isfinite(active) && t >= active && t > 0.0 && within == 0.0) {
    iter -= 1;
    within = iter_dur;
  }
  if ((a.flags & OP_ANIM_FLAG_AUTOREVERSES) && within > a.duration) {
    within = iter_dur - within;
  }
  st.fraction = std::clamp(within / a.duration, 0.0, 1.0);
  st.iteration_time = std::max(0.0, within);
  st.iteration = std::max<int64_t>(0, iter);
  return st;
}

double cubicBezierEase(double x, const std::array<double, 4>& q) {
  if (x <= 0.0) return 0.0;
  if (x >= 1.0) return 1.0;
  const double x1 = q[0], y1 = q[1], x2 = q[2], y2 = q[3];
  const double cx = 3.0 * x1;
  const double bx = 3.0 * (x2 - x1) - cx;
  const double ax = 1.0 - cx - bx;
  const double cy = 3.0 * y1;
  const double by = 3.0 * (y2 - y1) - cy;
  const double ay = 1.0 - cy - by;
  auto sampleX = [&](double t) { return ((ax * t + bx) * t + cx) * t; };
  auto sampleY = [&](double t) { return ((ay * t + by) * t + cy) * t; };
  auto slopeX = [&](double t) { return (3.0 * ax * t + 2.0 * bx) * t + cx; };
  constexpr double kEps = 1e-7;
  double t = x;
  for (int i = 0; i < 8; ++i) {
    const double err = sampleX(t) - x;
    if (std::fabs(err) < kEps) return sampleY(t);
    const double slope = slopeX(t);
    if (std::fabs(slope) < 1e-6) break;
    t -= err / slope;
  }
  double lo = 0.0, hi = 1.0;
  t = x;
  for (int i = 0; i < 24 && lo < hi; ++i) {
    const double val = sampleX(t);
    if (std::fabs(val - x) < kEps) break;
    if (x > val) lo = t;
    else hi = t;
    t = 0.5 * (lo + hi);
    if (hi - lo < kEps) break;
  }
  return sampleY(t);
}

double springProgress(double t, double mass, double stiffness, double damping, double initial_velocity) {
  if (!std::isfinite(t) || t <= 0.0) return 0.0;
  const double safe_mass = std::max(1e-4, std::isfinite(mass) ? mass : 1.0);
  const double safe_stiff = std::max(1e-3, std::isfinite(stiffness) ? stiffness : 100.0);
  const double safe_damp = std::max(1e-3, std::isfinite(damping) ? damping : 10.0);
  const double safe_vel = std::isfinite(initial_velocity) ? initial_velocity : 0.0;
  const double w0 = std::sqrt(safe_stiff / safe_mass);
  const double zeta = safe_damp / (2.0 * std::sqrt(safe_stiff * safe_mass));
  double res = 1.0;
  if (zeta < 1.0) {
    const double wd = w0 * std::sqrt(1.0 - zeta * zeta);
    const double b = (zeta * w0 - safe_vel) / wd;
    res = 1.0 - std::exp(-t * zeta * w0) * (std::cos(wd * t) + b * std::sin(wd * t));
  } else {
    const double b = w0 - safe_vel;
    res = 1.0 - (1.0 + b * t) * std::exp(-t * w0);
  }
  return std::isfinite(res) ? res : 1.0;
}

std::array<double, 16> concat3D(const std::array<double, 16>& a, const std::array<double, 16>& b) {
  std::array<double, 16> out{};
  for (int col = 0; col < 4; ++col) {
    for (int row = 0; row < 4; ++row) {
      double sum = 0.0;
      for (int k = 0; k < 4; ++k) {
        sum += a[static_cast<size_t>(k * 4 + row)] * b[static_cast<size_t>(col * 4 + k)];
      }
      out[static_cast<size_t>(col * 4 + row)] = sum;
    }
  }
  return out;
}

std::array<double, 16> transformFunctionMatrix(uint32_t component, double value) {
  std::array<double, 16> m = {
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1};
  const double c = std::cos(value);
  const double s = std::sin(value);
  switch (component) {
    case OP_COMPONENT_TRANSLATION_X: m[12] = value; break;
    case OP_COMPONENT_TRANSLATION_Y: m[13] = value; break;
    case OP_COMPONENT_TRANSLATION_Z: m[14] = value; break;
    case OP_COMPONENT_SCALE: m[0] = value; m[5] = value; m[10] = value; break;
    case OP_COMPONENT_SCALE_X: m[0] = value; break;
    case OP_COMPONENT_SCALE_Y: m[5] = value; break;
    case OP_COMPONENT_SCALE_Z: m[10] = value; break;
    case OP_COMPONENT_ROTATION_X: m[5] = c; m[6] = s; m[9] = -s; m[10] = c; break;
    case OP_COMPONENT_ROTATION_Y: m[0] = c; m[2] = -s; m[8] = s; m[10] = c; break;
    case OP_COMPONENT_ROTATION_Z: m[0] = c; m[1] = s; m[4] = -s; m[5] = c; break;
    default: break;
  }
  return m;
}

double evaluateSharedValueOp(const SharedValueBinding& b, double raw) {
  if (!std::isfinite(raw)) return 0.0;
  if (b.op_kind == OP_COMP_SV_OP_IDENTITY) {
    return raw;
  }
  if (b.op_kind == OP_COMP_SV_OP_AFFINE) {
    return raw * b.scale + b.bias;
  }
  if (b.op_kind == OP_COMP_SV_OP_INTERPOLATE) {
    const size_t n = std::min(b.input_range.size(), b.output_range.size());
    if (n == 0) return raw;
    if (n == 1) return b.output_range[0];
    if (raw <= b.input_range[0]) {
      if (b.extrapolate_left == OP_COMP_EXTRAPOLATE_CLAMP) return b.output_range[0];
      if (b.extrapolate_left == OP_COMP_EXTRAPOLATE_IDENTITY) return raw;
      const double span = b.input_range[1] - b.input_range[0];
      if (span == 0.0) return b.output_range[0];
      return b.output_range[0] + ((raw - b.input_range[0]) / span) * (b.output_range[1] - b.output_range[0]);
    }
    if (raw >= b.input_range[n - 1]) {
      if (b.extrapolate_right == OP_COMP_EXTRAPOLATE_CLAMP) return b.output_range[n - 1];
      if (b.extrapolate_right == OP_COMP_EXTRAPOLATE_IDENTITY) return raw;
      const double span = b.input_range[n - 1] - b.input_range[n - 2];
      if (span == 0.0) return b.output_range[n - 1];
      return b.output_range[n - 2] + ((raw - b.input_range[n - 2]) / span) * (b.output_range[n - 1] - b.output_range[n - 2]);
    }
    for (size_t i = 0; i + 1 < n; ++i) {
      if (raw >= b.input_range[i] && raw <= b.input_range[i + 1]) {
        const double span = b.input_range[i + 1] - b.input_range[i];
        if (span == 0.0) return b.output_range[i + 1];
        const double ratio = (raw - b.input_range[i]) / span;
        return b.output_range[i] + ratio * (b.output_range[i + 1] - b.output_range[i]);
      }
    }
    return b.output_range[n - 1];
  }
  return raw;
}

double extractScalarField(const LayerNode& node, uint32_t field_id, uint32_t component) {
  switch (field_id) {
    case OP_FIELD_OPACITY: return node.opacity;
    case OP_FIELD_CORNER_RADIUS: return node.corner_radius;
    case OP_FIELD_BORDER_WIDTH: return node.border_width;
    case OP_FIELD_Z_POSITION: return node.z_position;
    case OP_FIELD_SHADOW_OPACITY: return node.shadow_opacity;
    case OP_FIELD_SHADOW_RADIUS: return node.shadow_radius;
    case OP_FIELD_POSITION:
      return (component == OP_COMPONENT_Y) ? node.pos_y : node.pos_x;
    case OP_FIELD_BOUNDS:
      if (component == OP_COMPONENT_Y) return node.bounds_y;
      if (component == OP_COMPONENT_WIDTH) return node.bounds_w;
      if (component == OP_COMPONENT_HEIGHT) return node.bounds_h;
      return node.bounds_x;
    case OP_FIELD_TRANSFORM:
      if (component == OP_COMPONENT_TRANSLATION_X) return node.transform[12];
      if (component == OP_COMPONENT_TRANSLATION_Y) return node.transform[13];
      if (component == OP_COMPONENT_TRANSLATION_Z) return node.transform[14];
      if (component == OP_COMPONENT_SCALE || component == OP_COMPONENT_SCALE_X) return node.transform[0];
      if (component == OP_COMPONENT_SCALE_Y) return node.transform[5];
      if (component == OP_COMPONENT_SCALE_Z) return node.transform[10];
      return 0.0;
    default:
      return 0.0;
  }
}

void applyScalarField(LayerNode& node, uint32_t field_id, uint32_t component, double val, bool additive) {
  if (!std::isfinite(val)) return;
  switch (field_id) {
    case OP_FIELD_OPACITY:
      node.opacity = std::clamp(additive ? (node.opacity + val) : val, 0.0, 1.0);
      break;
    case OP_FIELD_CORNER_RADIUS:
      node.corner_radius = std::max(0.0, additive ? (node.corner_radius + val) : val);
      break;
    case OP_FIELD_BORDER_WIDTH:
      node.border_width = std::max(0.0, additive ? (node.border_width + val) : val);
      break;
    case OP_FIELD_Z_POSITION:
      node.z_position = additive ? (node.z_position + val) : val;
      break;
    case OP_FIELD_SHADOW_OPACITY:
      node.shadow_opacity = std::clamp(additive ? (node.shadow_opacity + val) : val, 0.0, 1.0);
      break;
    case OP_FIELD_SHADOW_RADIUS:
      node.shadow_radius = std::max(0.0, additive ? (node.shadow_radius + val) : val);
      break;
    case OP_FIELD_POSITION:
      if (component == OP_COMPONENT_Y) {
        node.pos_y = additive ? (node.pos_y + val) : val;
      } else {
        node.pos_x = additive ? (node.pos_x + val) : val;
      }
      break;
    case OP_FIELD_BOUNDS:
      if (component == OP_COMPONENT_X) node.bounds_x = additive ? (node.bounds_x + val) : val;
      else if (component == OP_COMPONENT_Y) node.bounds_y = additive ? (node.bounds_y + val) : val;
      else if (component == OP_COMPONENT_WIDTH) node.bounds_w = std::max(0.0, additive ? (node.bounds_w + val) : val);
      else if (component == OP_COMPONENT_HEIGHT) node.bounds_h = std::max(0.0, additive ? (node.bounds_h + val) : val);
      break;
    case OP_FIELD_TRANSFORM: {
      const auto mat = transformFunctionMatrix(component, val);
      node.transform = additive ? concat3D(mat, node.transform) : mat;
      break;
    }
    default:
      break;
  }
}

void hashAnimDouble(uint64_t& h, double v) {
  uint64_t bits = 0;
  std::memcpy(&bits, &v, sizeof(bits));
  h ^= bits + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
}

void mixAnimVisualVersion(LayerNode& node, uint32_t field_id, const std::vector<double>& vals) {
  uint64_t h = node.visual_version ^ (static_cast<uint64_t>(field_id) * 0x517cc1b727220a95ULL);
  for (double v : vals) hashAnimDouble(h, v);
  if (h == node.visual_version) h += 1;
  node.visual_version = h;
  node.local_content_version = h;
}

std::vector<double> evaluateAnimVector(
    const LayerAnimation& a,
    const AnimEvalState& st,
    const std::vector<double>& model_val) {
  auto lerpVec = [](const std::vector<double>& u, const std::vector<double>& v, double p) {
    const size_t n = std::min(u.size(), v.size());
    std::vector<double> out(n, 0.0);
    const double safe_p = std::isfinite(p) ? p : 1.0;
    for (size_t i = 0; i < n; ++i) {
      const double a_i = std::isfinite(u[i]) ? u[i] : 0.0;
      const double b_i = std::isfinite(v[i]) ? v[i] : a_i;
      const double val = a_i + (b_i - a_i) * safe_p;
      out[i] = std::isfinite(val) ? val : b_i;
    }
    return out;
  };
  auto applyCumulative = [&](std::vector<double>& out, const std::vector<double>& start_v, const std::vector<double>& end_v) {
    if ((a.flags & OP_ANIM_FLAG_CUMULATIVE) && st.iteration > 0) {
      const size_t n = std::min(out.size(), std::min(start_v.size(), end_v.size()));
      for (size_t i = 0; i < n; ++i) {
        const double delta = (end_v[i] - start_v[i]) * static_cast<double>(st.iteration);
        if (std::isfinite(delta)) out[i] += delta;
      }
    }
  };

  if (a.kind == OP_ANIM_KEYFRAME && !a.kf_values.empty()) {
    const size_t count = a.kf_values.size();
    if (count == 1) return a.kf_values[0].comps;
    const double progress = cubicBezierEase(st.fraction, a.timing);
    const bool discrete = (a.calculation_mode == OP_CALCULATION_DISCRETE);
    std::vector<double> times;
    if (a.calculation_mode == OP_CALCULATION_PACED || a.calculation_mode == OP_CALCULATION_CUBIC_PACED) {
      std::vector<double> lengths(count, 0.0);
      for (size_t i = 1; i < count; ++i) {
        const auto& u = a.kf_values[i - 1].comps;
        const auto& v = a.kf_values[i].comps;
        const size_t d = std::min(u.size(), v.size());
        double sq = 0.0;
        for (size_t k = 0; k < d; ++k) {
          const double diff = v[k] - u[k];
          sq += diff * diff;
        }
        lengths[i] = lengths[i - 1] + std::sqrt(sq);
      }
      if (lengths.back() > 0.0) {
        times.resize(count, 0.0);
        for (size_t i = 0; i < count; ++i) times[i] = lengths[i] / lengths.back();
      }
    } else if (a.kf_times.size() == count) {
      times = a.kf_times;
    }

    if (discrete) {
      if (times.size() != count) {
        times.resize(count, 0.0);
        for (size_t i = 0; i < count; ++i) {
          times[i] = static_cast<double>(i) / static_cast<double>(count);
        }
      }
      size_t index = 0;
      for (size_t i = 0; i < count; ++i) {
        if (progress >= times[i]) index = i;
      }
      std::vector<double> out = a.kf_values[index].comps;
      applyCumulative(out, a.kf_values.front().comps, a.kf_values.back().comps);
      return out;
    }

    if (times.size() != count) {
      times.resize(count, 0.0);
      for (size_t i = 0; i < count; ++i) {
        times[i] = static_cast<double>(i) / static_cast<double>(count - 1);
      }
    }

    size_t segment = 0;
    while (segment + 2 < count && progress > times[segment + 1]) {
      segment += 1;
    }
    const double t0 = times[segment];
    const double t1 = times[segment + 1];
    double local_p = (t1 > t0) ? ((progress - t0) / (t1 - t0)) : 1.0;
    local_p = std::clamp(local_p, 0.0, 1.0);
    if (segment < a.kf_timings.size()) {
      local_p = cubicBezierEase(local_p, a.kf_timings[segment]);
    }

    std::vector<double> out;
    if (a.calculation_mode == OP_CALCULATION_CUBIC || a.calculation_mode == OP_CALCULATION_CUBIC_PACED) {
      const auto& p0 = a.kf_values[segment > 0 ? segment - 1 : 0].comps;
      const auto& p1 = a.kf_values[segment].comps;
      const auto& p2 = a.kf_values[segment + 1].comps;
      const auto& p3 = a.kf_values[std::min(count - 1, segment + 2)].comps;
      const size_t n = std::min(p1.size(), p2.size());
      out.resize(n, 0.0);
      const double t = local_p;
      const double t2 = t * t;
      const double t3 = t2 * t;
      const double h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
      const double h10 = t3 - 2.0 * t2 + t;
      const double h01 = -2.0 * t3 + 3.0 * t2;
      const double h11 = t3 - t2;
      for (size_t i = 0; i < n; ++i) {
        const double v0 = i < p0.size() ? p0[i] : p1[i];
        const double v3 = i < p3.size() ? p3[i] : p2[i];
        const double m1 = 0.5 * (p2[i] - v0);
        const double m2 = 0.5 * (v3 - p1[i]);
        const double val = h00 * p1[i] + h10 * m1 + h01 * p2[i] + h11 * m2;
        out[i] = std::isfinite(val) ? val : p2[i];
      }
    } else {
      out = lerpVec(a.kf_values[segment].comps, a.kf_values[segment + 1].comps, local_p);
    }
    applyCumulative(out, a.kf_values.front().comps, a.kf_values.back().comps);
    return out;
  }

  std::vector<double> from = model_val;
  std::vector<double> to = model_val;
  if (a.has_from && a.has_to) {
    from = a.from.comps;
    to = a.to.comps;
  } else if (a.has_from && a.has_by) {
    from = a.from.comps;
    to = from;
    for (size_t i = 0; i < std::min(to.size(), a.by.comps.size()); ++i) to[i] += a.by.comps[i];
  } else if (a.has_by && a.has_to) {
    to = a.to.comps;
    from = to;
    for (size_t i = 0; i < std::min(from.size(), a.by.comps.size()); ++i) from[i] -= a.by.comps[i];
  } else if (a.has_from) {
    from = a.from.comps;
  } else if (a.has_to) {
    to = a.to.comps;
  } else if (a.has_by) {
    to = from;
    for (size_t i = 0; i < std::min(to.size(), a.by.comps.size()); ++i) to[i] += a.by.comps[i];
  }

  double p = 0.0;
  if (a.kind == OP_ANIM_SPRING) {
    p = springProgress(st.iteration_time, a.spring[0], a.spring[1], a.spring[2], a.spring[3]);
  } else {
    p = cubicBezierEase(st.fraction, a.timing);
  }
  auto out = lerpVec(from, to, p);
  applyCumulative(out, from, to);
  return out;
}

void applyAnimationToLayer(LayerNode& node, const LayerNode& model, const LayerAnimation& a, const AnimEvalState& st) {
  const bool additive = (a.flags & OP_ANIM_FLAG_ADDITIVE) != 0;
  if (a.component != OP_COMPONENT_ALL) {
    const double base_val = extractScalarField(model, a.field, a.component);
    const auto evaluated = evaluateAnimVector(a, st, {base_val});
    if (!evaluated.empty() && std::isfinite(evaluated[0])) {
      applyScalarField(node, a.field, a.component, evaluated[0], additive);
      if (a.field == OP_FIELD_BOUNDS || a.field == OP_FIELD_CORNER_RADIUS ||
          a.field == OP_FIELD_BORDER_WIDTH || a.field == OP_FIELD_SHADOW_OPACITY ||
          a.field == OP_FIELD_SHADOW_RADIUS) {
        mixAnimVisualVersion(node, a.field, evaluated);
      }
    }
    return;
  }
  switch (a.field) {
    case OP_FIELD_OPACITY:
    case OP_FIELD_Z_POSITION: {
      const double base_val = extractScalarField(model, a.field, OP_COMPONENT_ALL);
      const auto ev = evaluateAnimVector(a, st, {base_val});
      if (!ev.empty() && std::isfinite(ev[0])) {
        applyScalarField(node, a.field, OP_COMPONENT_ALL, ev[0], additive);
      }
      break;
    }
    case OP_FIELD_CORNER_RADIUS:
    case OP_FIELD_BORDER_WIDTH:
    case OP_FIELD_SHADOW_OPACITY:
    case OP_FIELD_SHADOW_RADIUS: {
      const double base_val = extractScalarField(model, a.field, OP_COMPONENT_ALL);
      const auto ev = evaluateAnimVector(a, st, {base_val});
      if (!ev.empty() && std::isfinite(ev[0])) {
        applyScalarField(node, a.field, OP_COMPONENT_ALL, ev[0], additive);
        mixAnimVisualVersion(node, a.field, ev);
      }
      break;
    }
    case OP_FIELD_POSITION: {
      const auto ev = evaluateAnimVector(a, st, {model.pos_x, model.pos_y});
      if (ev.size() >= 2 && std::isfinite(ev[0]) && std::isfinite(ev[1])) {
        node.pos_x = additive ? (node.pos_x + ev[0]) : ev[0];
        node.pos_y = additive ? (node.pos_y + ev[1]) : ev[1];
      }
      break;
    }
    case OP_FIELD_ANCHOR_POINT: {
      const auto ev = evaluateAnimVector(a, st, {model.anchor_x, model.anchor_y});
      if (ev.size() >= 2 && std::isfinite(ev[0]) && std::isfinite(ev[1])) {
        node.anchor_x = additive ? (node.anchor_x + ev[0]) : ev[0];
        node.anchor_y = additive ? (node.anchor_y + ev[1]) : ev[1];
      }
      break;
    }
    case OP_FIELD_SHADOW_OFFSET: {
      const auto ev = evaluateAnimVector(a, st, {model.shadow_offset_x, model.shadow_offset_y});
      if (ev.size() >= 2 && std::isfinite(ev[0]) && std::isfinite(ev[1])) {
        node.shadow_offset_x = additive ? (node.shadow_offset_x + ev[0]) : ev[0];
        node.shadow_offset_y = additive ? (node.shadow_offset_y + ev[1]) : ev[1];
        mixAnimVisualVersion(node, a.field, ev);
      }
      break;
    }
    case OP_FIELD_BOUNDS: {
      const auto ev = evaluateAnimVector(a, st, {model.bounds_x, model.bounds_y, model.bounds_w, model.bounds_h});
      if (ev.size() >= 4 && std::isfinite(ev[0]) && std::isfinite(ev[1]) &&
          std::isfinite(ev[2]) && std::isfinite(ev[3])) {
        node.bounds_x = additive ? (node.bounds_x + ev[0]) : ev[0];
        node.bounds_y = additive ? (node.bounds_y + ev[1]) : ev[1];
        node.bounds_w = std::max(0.0, additive ? (node.bounds_w + ev[2]) : ev[2]);
        node.bounds_h = std::max(0.0, additive ? (node.bounds_h + ev[3]) : ev[3]);
        mixAnimVisualVersion(node, a.field, ev);
      }
      break;
    }
    case OP_FIELD_BACKGROUND_COLOR: {
      const auto ev = evaluateAnimVector(a, st, {model.background_color.r, model.background_color.g, model.background_color.b, model.background_color.a});
      if (ev.size() >= 4) {
        node.background_color.r = std::clamp(additive ? (node.background_color.r + ev[0]) : ev[0], 0.0, 1.0);
        node.background_color.g = std::clamp(additive ? (node.background_color.g + ev[1]) : ev[1], 0.0, 1.0);
        node.background_color.b = std::clamp(additive ? (node.background_color.b + ev[2]) : ev[2], 0.0, 1.0);
        node.background_color.a = std::clamp(additive ? (node.background_color.a + ev[3]) : ev[3], 0.0, 1.0);
        mixAnimVisualVersion(node, a.field, ev);
      }
      break;
    }
    case OP_FIELD_BORDER_COLOR: {
      const auto ev = evaluateAnimVector(a, st, {model.border_color.r, model.border_color.g, model.border_color.b, model.border_color.a});
      if (ev.size() >= 4) {
        node.border_color.r = std::clamp(additive ? (node.border_color.r + ev[0]) : ev[0], 0.0, 1.0);
        node.border_color.g = std::clamp(additive ? (node.border_color.g + ev[1]) : ev[1], 0.0, 1.0);
        node.border_color.b = std::clamp(additive ? (node.border_color.b + ev[2]) : ev[2], 0.0, 1.0);
        node.border_color.a = std::clamp(additive ? (node.border_color.a + ev[3]) : ev[3], 0.0, 1.0);
        mixAnimVisualVersion(node, a.field, ev);
      }
      break;
    }
    case OP_FIELD_SHADOW_COLOR: {
      const auto ev = evaluateAnimVector(a, st, {model.shadow_color.r, model.shadow_color.g, model.shadow_color.b, model.shadow_color.a});
      if (ev.size() >= 4) {
        node.shadow_color.r = std::clamp(additive ? (node.shadow_color.r + ev[0]) : ev[0], 0.0, 1.0);
        node.shadow_color.g = std::clamp(additive ? (node.shadow_color.g + ev[1]) : ev[1], 0.0, 1.0);
        node.shadow_color.b = std::clamp(additive ? (node.shadow_color.b + ev[2]) : ev[2], 0.0, 1.0);
        node.shadow_color.a = std::clamp(additive ? (node.shadow_color.a + ev[3]) : ev[3], 0.0, 1.0);
        mixAnimVisualVersion(node, a.field, ev);
      }
      break;
    }
    case OP_FIELD_TRANSFORM: {
      std::vector<double> mvec(model.transform.begin(), model.transform.end());
      const auto ev = evaluateAnimVector(a, st, mvec);
      if (ev.size() >= 16) {
        std::array<double, 16> mat{};
        bool all_finite = true;
        for (size_t i = 0; i < 16; ++i) {
          if (!std::isfinite(ev[i])) {
            all_finite = false;
            break;
          }
          mat[i] = ev[i];
        }
        if (all_finite) {
          node.transform = additive ? concat3D(mat, node.transform) : mat;
        }
      }
      break;
    }
    case OP_FIELD_SUBLAYER_TRANSFORM: {
      std::vector<double> mvec(model.sublayer_transform.begin(), model.sublayer_transform.end());
      const auto ev = evaluateAnimVector(a, st, mvec);
      if (ev.size() >= 16) {
        std::array<double, 16> mat{};
        bool all_finite = true;
        for (size_t i = 0; i < 16; ++i) {
          if (!std::isfinite(ev[i])) {
            all_finite = false;
            break;
          }
          mat[i] = ev[i];
        }
        if (all_finite) {
          node.sublayer_transform = additive ? concat3D(mat, node.sublayer_transform) : mat;
        }
      }
      break;
    }
    default:
      break;
  }
}

bool readTypedAnimValue(BinaryReader& r, AnimValue& out) {
  uint32_t vtype = 0;
  if (!r.readU32(vtype)) return false;
  out.type = vtype;
  out.comps.clear();
  switch (vtype) {
    case OP_VT_U32: {
      uint32_t v = 0;
      if (!r.readU32(v)) return false;
      out.comps.push_back(static_cast<double>(v));
      return true;
    }
    case OP_VT_F64: {
      double v = 0.0;
      if (!r.readF64(v)) return false;
      out.comps.push_back(v);
      return true;
    }
    case OP_VT_VEC2: {
      out.comps.resize(2);
      return r.readF64(out.comps[0]) && r.readF64(out.comps[1]);
    }
    case OP_VT_RECT:
    case OP_VT_COLOR: {
      out.comps.resize(4);
      for (size_t i = 0; i < 4; ++i) {
        if (!r.readF64(out.comps[i])) return false;
      }
      return true;
    }
    case OP_VT_TRANSFORM3D: {
      out.comps.resize(16);
      for (size_t i = 0; i < 16; ++i) {
        if (!r.readF64(out.comps[i])) return false;
      }
      return true;
    }
    case OP_VT_BYTES: {
      std::vector<uint8_t> tmp;
      return r.readBytes(tmp);
    }
    default:
      return false;
  }
}

bool readAnimationRecord(BinaryReader& r, uint32_t& out_layer_id, LayerAnimation& out) {
  uint32_t raw_flags = 0;
  if (!r.readU32(out_layer_id) || !r.readString(out.key) ||
      !r.readU16(out.field) || !r.readU8(out.component) || !r.readU8(out.kind) ||
      !r.readU32(raw_flags) || !r.readU32(out.fill_mode) || !r.readU32(out.calculation_mode) ||
      !r.readF64(out.begin_time) || !r.readF64(out.duration) || !r.readF64(out.speed) ||
      !r.readF64(out.time_offset) || !r.readF64(out.repeat_count) || !r.readF64(out.repeat_duration)) {
    return false;
  }
  const uint32_t has_value_mask =
      OP_ANIM_FLAG_HAS_FROM | OP_ANIM_FLAG_HAS_TO | OP_ANIM_FLAG_HAS_BY | OP_ANIM_FLAG_HAS_KEY_TIMES;
  out.flags = raw_flags & ~has_value_mask;
  for (size_t i = 0; i < 4; ++i) {
    if (!r.readF64(out.timing[i])) return false;
  }
  for (size_t i = 0; i < 4; ++i) {
    if (!r.readF64(out.spring[i])) return false;
  }
  if (out.kind == OP_ANIM_KEYFRAME) {
    uint32_t count = 0;
    if (!r.readU32(count)) return false;
    if (static_cast<size_t>(count) > r.remaining() / 4u) return false;
    out.kf_values.resize(count);
    for (uint32_t i = 0; i < count; ++i) {
      if (!readTypedAnimValue(r, out.kf_values[i])) return false;
    }
    if (raw_flags & OP_ANIM_FLAG_HAS_KEY_TIMES) {
      if (static_cast<size_t>(count) > r.remaining() / 8u) return false;
      out.kf_times.resize(count);
      for (uint32_t i = 0; i < count; ++i) {
        if (!r.readF64(out.kf_times[i])) return false;
      }
    }
    uint32_t timings_count = 0;
    if (!r.readU32(timings_count)) return false;
    if (static_cast<size_t>(timings_count) > r.remaining() / 32u) return false;
    out.kf_timings.resize(timings_count);
    for (uint32_t i = 0; i < timings_count; ++i) {
      for (size_t j = 0; j < 4; ++j) {
        if (!r.readF64(out.kf_timings[i][j])) return false;
      }
    }
  } else {
    if (raw_flags & OP_ANIM_FLAG_HAS_FROM) {
      out.has_from = true;
      if (!readTypedAnimValue(r, out.from)) return false;
    }
    if (raw_flags & OP_ANIM_FLAG_HAS_TO) {
      out.has_to = true;
      if (!readTypedAnimValue(r, out.to)) return false;
    }
    if (raw_flags & OP_ANIM_FLAG_HAS_BY) {
      out.has_by = true;
      if (!readTypedAnimValue(r, out.by)) return false;
    }
  }
  return true;
}

// Combined decoded SkImage + glyph/CoreText paragraph bitmap LRU cache (<= 128 MB)
struct CombinedCacheEntry {
  uint64_t key = 0;
  uint64_t byte_size = 0;
  sk_sp<SkImage> image;
  std::shared_ptr<skia::textlayout::Paragraph> paragraph;
  SkScalar baseline_y_shift = 0.0f;
};

class CombinedLruCache {
 public:
  explicit CombinedLruCache(uint64_t budget_bytes = OP_COMP_DEFAULT_CACHE_BUDGET_BYTES)
      : budget_bytes_(budget_bytes) {}

  uint64_t bytes() const { return current_bytes_; }
  uint64_t budget() const { return budget_bytes_; }
  uint64_t evictions() const { return eviction_count_; }

  void setBudget(uint64_t new_budget) {
    budget_bytes_ = new_budget;
    evictToBudget();
  }

  void clear() {
    map_.clear();
    list_.clear();
    current_bytes_ = 0;
  }

  sk_sp<SkImage> getImage(uint32_t image_id) {
    const uint64_t key = static_cast<uint64_t>(image_id);
    auto it = map_.find(key);
    if (it == map_.end()) return nullptr;
    list_.splice(list_.begin(), list_, it->second);
    return it->second->image;
  }

  bool putImage(uint32_t image_id, sk_sp<SkImage> img, uint64_t byte_size) {
    if (!img) return false;
    const uint64_t key = static_cast<uint64_t>(image_id);
    eraseKey(key);
    if (byte_size > budget_bytes_) {
      // Never exceed the hard cap: evict stale entries and refuse oversized retention.
      evictToBudget();
      eviction_count_ += 1;
      return false;
    }
    while (current_bytes_ + byte_size > budget_bytes_ && !list_.empty()) {
      evictBack();
    }
    CombinedCacheEntry entry;
    entry.key = key;
    entry.byte_size = byte_size;
    entry.image = std::move(img);
    list_.push_front(std::move(entry));
    map_[key] = list_.begin();
    current_bytes_ += byte_size;
    return true;
  }

  std::shared_ptr<skia::textlayout::Paragraph> getParagraph(
      uint64_t glyph_key,
      SkScalar* out_baseline_y_shift = nullptr) {
    auto it = map_.find(glyph_key);
    if (it == map_.end()) return nullptr;
    list_.splice(list_.begin(), list_, it->second);
    if (out_baseline_y_shift) *out_baseline_y_shift = it->second->baseline_y_shift;
    return it->second->paragraph;
  }

  void putParagraph(uint64_t glyph_key,
                    std::shared_ptr<skia::textlayout::Paragraph> para,
                    uint64_t estimated_bytes,
                    SkScalar baseline_y_shift = 0.0f) {
    if (!para) return;
    eraseKey(glyph_key);
    if (estimated_bytes > budget_bytes_) return;
    while (current_bytes_ + estimated_bytes > budget_bytes_ && !list_.empty()) {
      evictBack();
    }
    CombinedCacheEntry entry;
    entry.key = glyph_key;
    entry.byte_size = estimated_bytes;
    entry.paragraph = std::move(para);
    entry.baseline_y_shift = baseline_y_shift;
    list_.push_front(std::move(entry));
    map_[glyph_key] = list_.begin();
    current_bytes_ += estimated_bytes;
  }

 private:
  void eraseKey(uint64_t key) {
    auto it = map_.find(key);
    if (it == map_.end()) return;
    const uint64_t sz = it->second->byte_size;
    current_bytes_ = (current_bytes_ >= sz) ? (current_bytes_ - sz) : 0;
    list_.erase(it->second);
    map_.erase(it);
  }

  void evictBack() {
    if (list_.empty()) return;
    const auto& back = list_.back();
    const uint64_t sz = back.byte_size;
    map_.erase(back.key);
    current_bytes_ = (current_bytes_ >= sz) ? (current_bytes_ - sz) : 0;
    list_.pop_back();
    eviction_count_ += 1;
  }

  void evictToBudget() {
    while (current_bytes_ > budget_bytes_ && !list_.empty()) {
      evictBack();
    }
  }

  uint64_t budget_bytes_ = OP_COMP_DEFAULT_CACHE_BUDGET_BYTES;
  uint64_t current_bytes_ = 0;
  uint64_t eviction_count_ = 0;
  std::list<CombinedCacheEntry> list_;
  std::unordered_map<uint64_t, std::list<CombinedCacheEntry>::iterator> map_;
};

}  // namespace
}  // namespace openpeach

struct op_compositor {
  std::unique_ptr<openpeach::CompositorBackend> backend;
  sk_sp<SkSurface> surface;
  sk_sp<SkUnicode> unicode;
  sk_sp<skia::textlayout::FontCollection> font_collection;
  sk_sp<skia::textlayout::TypefaceFontProvider> custom_font_provider;
  uint64_t font_generation = 0;

  uint32_t width = 0;
  uint32_t height = 0;
  float scale = 1.0f;

  std::unordered_map<uint32_t, openpeach::LayerNode> layers;
  std::unordered_map<uint32_t, std::vector<openpeach::LayerAnimation>> layer_animations;
  std::unordered_map<uint32_t, std::vector<openpeach::SharedValueBinding>> layer_sv_bindings;
  std::unordered_map<uint32_t, openpeach::LayerNode> presented_layers;
  uint32_t root_layer_id = 0;

  // Caller-owned lock-free SharedArrayBuffer (OPSV header + Float64Array slots)
  const uint8_t* sab_ptr = nullptr;
  size_t sab_byte_len = 0;
  std::vector<double> sv_snapshot;
  std::vector<double> sv_scratch;
  std::vector<uint32_t> animated_ids_scratch;

  // Combined decoded SkImage + glyph/paragraph LRU cache (<= 128 MB)
  openpeach::CombinedLruCache lru_cache{OP_COMP_DEFAULT_CACHE_BUDGET_BYTES};
  std::unordered_map<uint32_t, uint64_t> image_generations;

  // Previous & current frame state for 6-invariant dirty-rect damage calculation
  // (reused across frames to avoid per-frame hash-table heap allocations)
  bool has_rendered_once = false;
  bool scene_dirty = true;
  std::unordered_map<uint32_t, openpeach::FrameLayerRecord> prev_frame_records;
  std::unordered_map<uint32_t, openpeach::FrameLayerRecord> curr_frame_records;
  std::vector<uint32_t> curr_blur_record_ids;
  std::vector<uint32_t> curr_rrect_record_ids;

  // Reusable small offscreen raster surfaces for downsampled CPU backdrop blur
  sk_sp<SkSurface> cpu_blur_scratch_a;
  sk_sp<SkSurface> cpu_blur_scratch_b;

  op_comp_stats_t stats{};

  static bool isValidSfntPayload(const uint8_t* data_ptr, size_t data_len) {
    if (!data_ptr || data_len < 12) return false;
    const uint32_t tag = (static_cast<uint32_t>(data_ptr[0]) << 24) |
                         (static_cast<uint32_t>(data_ptr[1]) << 16) |
                         (static_cast<uint32_t>(data_ptr[2]) << 8) |
                         static_cast<uint32_t>(data_ptr[3]);
    if (tag != 0x00010000u && tag != 0x4F54544Fu && tag != 0x74727565u &&
        tag != 0x74746366u && tag != 0x74797031u) {
      return false;
    }
    if (tag != 0x74746366u) {
      const uint16_t num_tables = static_cast<uint16_t>(
          (static_cast<uint16_t>(data_ptr[4]) << 8) | static_cast<uint16_t>(data_ptr[5]));
      if (num_tables == 0 || data_len < 12u + static_cast<size_t>(num_tables) * 16u) {
        return false;
      }
    }
    return true;
  }

  static SkFontHinting resolveLinuxFreeTypeHinting() {
    if (const char* env = std::getenv("OPENPEACH_FREETYPE_HINTING"); env && *env) {
      if (std::strcmp(env, "normal") == 0 || std::strcmp(env, "kNormal") == 0) {
        return SkFontHinting::kNormal;
      }
    }
    return SkFontHinting::kSlight;
  }

  static void configureCalibratedSkFont(SkFont& font) {
    font.setSubpixel(true);
    font.setLinearMetrics(true);
#if defined(__linux__)
    font.setHinting(resolveLinuxFreeTypeHinting());
    font.setEdging(SkFont::Edging::kSubpixelAntiAlias);
#else
    font.setHinting(SkFontHinting::kNone);
    font.setEdging(SkFont::Edging::kAntiAlias);
#endif
  }

  // Exact iOS 27.2 UIFont.Weight raw values -> CSS weights (100..900),
  // matching packages/core/src/swift-host-text.ts UIFONT_WEIGHTS.
  struct UIFontWeightEntry {
    double raw;
    int css;
  };
  static constexpr std::array<UIFontWeightEntry, 9> kIosUIFontWeights = {{
      {-0.800000011920929, 100},   // ultraLight
      {-0.6000000238418579, 200},  // thin
      {-0.4000000059604645, 300},  // light
      {0.0, 400},                  // regular
      {0.23000000417232513, 500},  // medium
      {0.30000001192092896, 600},  // semibold
      {0.4000000059604645, 700},   // bold
      {0.5600000023841858, 800},   // heavy
      {0.6200000047683716, 900},   // black
  }};

  // iOS 27.2 SFUI.ttf hhea vertical metrics (ascender: 1950, descender: 494, unitsPerEm: 2048).
  static constexpr double kIosSfUnitsPerEm = 2048.0;
  static constexpr double kIosSfAscender = 1950.0;
  static constexpr double kIosSfDescender = 494.0;
  static constexpr double kIosSfNaturalLineHeightRatio =
      (kIosSfAscender + kIosSfDescender) / kIosSfUnitsPerEm;

  static int resolveCssWeightFromUIFontWeight(double raw_weight) {
    if (!std::isfinite(raw_weight)) return 400;
    if (raw_weight >= 100.0) {
      return std::clamp(static_cast<int>(std::round(raw_weight)), 100, 900);
    }
    const UIFontWeightEntry* best = &kIosUIFontWeights[3];
    double best_dist = std::abs(best->raw - raw_weight);
    for (const auto& entry : kIosUIFontWeights) {
      const double dist = std::abs(entry.raw - raw_weight);
      if (dist < best_dist) {
        best = &entry;
        best_dist = dist;
      }
    }
    return best->css;
  }

  // Apple CoreText UIFont.systemFont(ofSize:) optical tracking table for SF Pro,
  // matching packages/core/src/skia-renderer.ts resolveAppleSystemTracking.
  static std::optional<double> resolveAppleSystemTracking(double font_size) {
    if (font_size <= 12.0) return std::nullopt;
    if (font_size <= 13.5) return -0.08;
    if (font_size <= 14.5) return -0.15;
    if (font_size <= 15.5) return -0.23;
    if (font_size <= 16.5) return -0.31;
    if (font_size <= 17.5) return -0.43;
    if (font_size <= 20.5) return -0.45;
    if (font_size <= 23.5) return -0.26;
    if (font_size <= 27.5) return 0.36;
    if (font_size <= 33.5) return 0.38;
    return 0.4;
  }

  static bool isSystemSfFamily(const std::string& family) {
    return family.empty() || family == "System" || family == "SF Pro" ||
           family == "SF Pro Text" || family == "SF Pro Display";
  }

  static void configureParagraphStyle(
      skia::textlayout::ParagraphStyle& para_style,
      const openpeach::TextData& td,
      bool is_rtl = false) {
    para_style.setTextDirection(
        is_rtl ? skia::textlayout::TextDirection::kRtl
               : skia::textlayout::TextDirection::kLtr);
    switch (td.alignment) {
      case OP_TEXT_ALIGN_CENTER:
        para_style.setTextAlign(skia::textlayout::TextAlign::kCenter);
        break;
      case OP_TEXT_ALIGN_RIGHT:
        para_style.setTextAlign(skia::textlayout::TextAlign::kRight);
        break;
      case OP_TEXT_ALIGN_JUSTIFIED:
        para_style.setTextAlign(skia::textlayout::TextAlign::kJustify);
        break;
      case OP_TEXT_ALIGN_NATURAL:
        para_style.setTextAlign(skia::textlayout::TextAlign::kStart);
        break;
      default:
        para_style.setTextAlign(
            is_rtl ? skia::textlayout::TextAlign::kStart
                   : skia::textlayout::TextAlign::kLeft);
        break;
    }
    if (td.number_of_lines > 0) {
      para_style.setMaxLines(td.number_of_lines);
      const bool truncates =
          td.line_break_mode == OP_LINE_BREAK_TRUNCATE_HEAD ||
          td.line_break_mode == OP_LINE_BREAK_TRUNCATE_TAIL ||
          td.line_break_mode == OP_LINE_BREAK_TRUNCATE_MIDDLE;
      if (truncates) {
        para_style.setEllipsis(SkString("\xE2\x80\xA6"));
      }
    }
  }

  static void configureCalibratedTextStyle(
      skia::textlayout::TextStyle& ts,
      const openpeach::TextRunData& run,
      double opacity,
      const openpeach::TextData* text_data = nullptr,
      const std::string& locale = std::string()) {
    const double fsize = run.font_size > 0.0 ? run.font_size : 17.0;
    const bool uses_system_sf = isSystemSfFamily(run.font_family);
    ts.setFontSize(static_cast<SkScalar>(fsize));
    ts.setColor(run.foreground.toSkColor(opacity));
    if (!locale.empty()) {
      ts.setLocale(SkString(locale.c_str(), locale.size()));
    }
    if (!run.font_family.empty() && run.font_family != "System") {
      ts.setFontFamilies({
          SkString(run.font_family.c_str()),
          SkString("SF Pro"),
          SkString("SF Pro Text"),
#if defined(__APPLE__)
          SkString(".AppleSystemUIFont"),
#endif
          SkString("Inter"),
          SkString("Noto Sans KR"),
          SkString("Noto Sans JP"),
      });
    } else {
      ts.setFontFamilies({
          SkString("SF Pro"),
          SkString("SF Pro Text"),
#if defined(__APPLE__)
          SkString(".AppleSystemUIFont"),
#endif
          SkString("Inter"),
          SkString("Noto Sans KR"),
          SkString("Noto Sans JP"),
      });
    }
    const int weight = resolveCssWeightFromUIFontWeight(run.font_weight);
    const SkFontStyle::Slant slant =
        (run.font_traits & OP_FONT_TRAIT_ITALIC) ? SkFontStyle::kItalic_Slant : SkFontStyle::kUpright_Slant;
    ts.setFontStyle(SkFontStyle(weight, SkFontStyle::kNormal_Width, slant));

    // Apply wght + opsz variable font axes for optical weight/size parity.
    const SkFontArguments::VariationPosition::Coordinate var_coords[2] = {
        {SkSetFourByteTag('w', 'g', 'h', 't'), static_cast<float>(weight)},
        {SkSetFourByteTag('o', 'p', 's', 'z'), static_cast<float>(fsize)},
    };
    SkFontArguments font_args;
    font_args.setVariationDesignPosition({var_coords, 2});
    ts.setFontArguments(font_args);

    // Apple SF Pro size-dependent optical tracking, additive with explicit NSKern.
    const std::optional<double> optical_tracking =
        uses_system_sf ? resolveAppleSystemTracking(fsize) : std::nullopt;
    const bool has_explicit_kern =
        std::isfinite(run.kern) && run.kern != 0.0 &&
        !(optical_tracking.has_value() && std::abs(run.kern - *optical_tracking) <= 0.12);
    if (optical_tracking.has_value() || has_explicit_kern) {
      const double total_tracking =
          (optical_tracking.has_value() ? *optical_tracking : 0.0) +
          (has_explicit_kern ? run.kern : 0.0);
      ts.setLetterSpacing(static_cast<SkScalar>(total_tracking));
    }

    // Apply iOS SFUI.ttf vertical metrics (ascender: 1950, descender: 494, unitsPerEm: 2048)
    // and NSParagraphStyle line height constraints.
    const double min_lh = text_data ? text_data->min_line_height : 0.0;
    const double max_lh = text_data ? text_data->max_line_height : 0.0;
    const double lh_mult = text_data ? text_data->line_height_multiple : 0.0;
    const double line_spacing = text_data ? text_data->line_spacing : 0.0;
    if (min_lh > 0.0 && min_lh == max_lh) {
      ts.setHeight(static_cast<SkScalar>(min_lh / fsize));
      ts.setHeightOverride(true);
      ts.setHalfLeading(true);
    } else if (uses_system_sf) {
      const double natural = fsize * kIosSfNaturalLineHeightRatio;
      double effective_h = lh_mult > 0.0 ? natural * lh_mult : natural;
      if (max_lh > 0.0) effective_h = std::min(effective_h, max_lh);
      if (min_lh > 0.0) effective_h = std::max(effective_h, min_lh);
      if (line_spacing > 0.0) effective_h += line_spacing;
      ts.setHeight(static_cast<SkScalar>(effective_h / fsize));
      ts.setHeightOverride(true);
      ts.setHalfLeading(true);
    } else if (lh_mult > 0.0) {
      ts.setHeight(static_cast<SkScalar>(lh_mult));
      ts.setHeightOverride(true);
      ts.setHalfLeading(true);
    }

    ts.setSubpixel(true);
#if defined(__linux__)
    // Calibrated Linux FreeType rasterization: kSlight/kNormal hinting + kSubpixelAntiAlias
    // + linear metrics to stay within <= 0.25% cross-OS diff vs macOS CoreText.
    ts.setFontHinting(resolveLinuxFreeTypeHinting());
    ts.setFontEdging(SkFont::Edging::kSubpixelAntiAlias);
#else
    ts.setFontHinting(SkFontHinting::kNone);
    ts.setFontEdging(SkFont::Edging::kAntiAlias);
#endif
  }

  void initTextSubsystem() {
    unicode = SkUnicodes::ICU::Make();
    font_collection = sk_make_sp<skia::textlayout::FontCollection>();
    custom_font_provider = sk_make_sp<skia::textlayout::TypefaceFontProvider>();
    font_collection->setDynamicFontManager(custom_font_provider);
    if (backend) {
      sk_sp<SkFontMgr> fm = backend->fontManager();
      if (fm) {
        font_collection->setDefaultFontManager(fm);
      }
    }
  }

  void invalidateTextCaches() {
    font_generation += 1;
    scene_dirty = true;
    if (font_collection) {
      font_collection->clearCaches();
    }
    for (auto& kv : layers) {
      if (!kv.second.text_content.runs.empty() || !kv.second.canvas_commands.empty()) {
        kv.second.visual_version += 1;
        kv.second.cached_picture.reset();
      }
    }
  }

  int32_t registerCustomFont(const char* family_name, const uint8_t* data_ptr, size_t data_len) {
    if (!family_name || !*family_name || !isValidSfntPayload(data_ptr, data_len)) {
      return OP_COMP_ERR_INVALID_ARG;
    }
    if (!custom_font_provider || !font_collection) {
      return OP_COMP_ERR_RENDER_FAILED;
    }

    sk_sp<SkTypeface> typeface;
#if defined(__APPLE__)
    // Register in-memory TTF/OTF via CGFontCreateWithDataProvider + CTFontCreateWithGraphicsFont
    // (never deprecated CTFontManagerCreateGraphicsFont) and wrap as a CoreText SkTypeface.
    CFDataRef cf_data = CFDataCreate(kCFAllocatorDefault, data_ptr, static_cast<CFIndex>(data_len));
    if (!cf_data) return OP_COMP_ERR_INVALID_ARG;
    CGDataProviderRef provider = CGDataProviderCreateWithCFData(cf_data);
    CFRelease(cf_data);
    if (!provider) return OP_COMP_ERR_INVALID_ARG;
    CGFontRef cg_font = CGFontCreateWithDataProvider(provider);
    CGDataProviderRelease(provider);
    if (!cg_font) return OP_COMP_ERR_INVALID_ARG;
    CTFontRef ct_font = CTFontCreateWithGraphicsFont(cg_font, 0.0, nullptr, nullptr);
    CGFontRelease(cg_font);
    if (!ct_font) return OP_COMP_ERR_INVALID_ARG;
    typeface = SkMakeTypefaceFromCTFont(ct_font);
    CFRelease(ct_font);
#else
    if (backend && backend->fontManager()) {
      sk_sp<SkData> sk_data = SkData::MakeWithCopy(data_ptr, data_len);
      if (sk_data) {
        typeface = backend->fontManager()->makeFromData(std::move(sk_data), 0);
      }
    }
#endif
    if (!typeface) {
      return OP_COMP_ERR_INVALID_ARG;
    }

    // Validate linear metrics font instantiation works cleanly before registering.
    SkFont probe_font(typeface, 16.0f);
    configureCalibratedSkFont(probe_font);

    custom_font_provider->registerTypeface(std::move(typeface), SkString(family_name));
    invalidateTextCaches();
    return OP_COMP_OK;
  }

  int32_t clearCustomFonts() {
    if (!font_collection) return OP_COMP_OK;
    custom_font_provider = sk_make_sp<skia::textlayout::TypefaceFontProvider>();
    font_collection->setDynamicFontManager(custom_font_provider);
    invalidateTextCaches();
    return OP_COMP_OK;
  }

  bool allocatePersistentSurface(uint32_t w, uint32_t h) {
    sk_sp<SkSurface> new_surface = backend->createSurface(w, h);
    if (!new_surface) {
      return false;
    }
    surface = std::move(new_surface);
    width = w;
    height = h;
    has_rendered_once = false;
    scene_dirty = true;
    prev_frame_records.clear();
    stats.viewport_width = w;
    stats.viewport_height = h;
    stats.viewport_pixel_area = static_cast<uint64_t>(w) * static_cast<uint64_t>(h);
    stats.surface_alloc_count += 1;
    return true;
  }

  void syncCacheStats() {
    stats.cache_bytes = lru_cache.bytes();
    stats.cache_budget_bytes = lru_cache.budget();
    stats.cache_evictions = lru_cache.evictions();
  }

  void markParentChildrenDirty(uint32_t parent_id) {
    if (parent_id == 0) return;
    auto pit = layers.find(parent_id);
    if (pit != layers.end()) {
      pit->second.sorted_children_dirty = true;
    }
  }

  void detachFromParent(openpeach::LayerNode& node) {
    if (node.parent_id == 0) return;
    auto pit = layers.find(node.parent_id);
    if (pit != layers.end()) {
      auto& kids = pit->second.children;
      kids.erase(std::remove(kids.begin(), kids.end(), node.id), kids.end());
      pit->second.sorted_children_dirty = true;
    }
    node.parent_id = 0;
  }

  int32_t validateAndApplyCommit(const uint8_t* commit_ptr, size_t commit_len) {
    if (!commit_ptr && commit_len > 0) {
      return OP_COMP_ERR_INVALID_COMMIT;
    }
    if (!commit_ptr || commit_len == 0) {
      return OP_COMP_OK;
    }
    if (commit_len < OP_COMMIT_HEADER_SIZE) {
      return OP_COMP_ERR_INVALID_COMMIT;
    }

    openpeach::BinaryReader hdr(commit_ptr, commit_len);
    uint32_t magic = 0;
    uint16_t ver_major = 0;
    uint16_t ver_minor = 0;
    uint32_t header_size = 0;
    uint32_t byte_length = 0;
    uint32_t op_count = 0;
    uint32_t sequence = 0;

    if (!hdr.readU32(magic) || !hdr.readU16(ver_major) || !hdr.readU16(ver_minor) ||
        !hdr.readU32(header_size) || !hdr.readU32(byte_length) ||
        !hdr.readU32(op_count) || !hdr.readU32(sequence)) {
      return OP_COMP_ERR_INVALID_COMMIT;
    }

    if (magic != OP_COMMIT_MAGIC || ver_major != OP_COMMIT_VERSION_MAJOR) {
      return OP_COMP_ERR_INVALID_COMMIT;
    }
    if (header_size < OP_COMMIT_HEADER_SIZE || byte_length < header_size ||
        byte_length > commit_len) {
      return OP_COMP_ERR_INVALID_COMMIT;
    }

    // Pass 1: Validate all record headers before mutating scene state.
    {
      size_t cursor = header_size;
      for (uint32_t i = 0; i < op_count; ++i) {
        if (cursor + OP_COMMIT_RECORD_HEADER_SIZE > byte_length) {
          return OP_COMP_ERR_INVALID_COMMIT;
        }
        uint32_t rec_len = 0;
        std::memcpy(&rec_len, commit_ptr + cursor + OP_COMMIT_RECORD_OFFSET_LENGTH, 4);
        if (rec_len < OP_COMMIT_RECORD_HEADER_SIZE || (rec_len % OP_COMMIT_ALIGNMENT) != 0 ||
            cursor + rec_len > byte_length) {
          return OP_COMP_ERR_INVALID_COMMIT;
        }
        cursor += rec_len;
      }
      if (cursor != byte_length) {
        return OP_COMP_ERR_INVALID_COMMIT;
      }
    }

    // Pass 2: Apply validated records.
    size_t cursor = header_size;
    for (uint32_t i = 0; i < op_count; ++i) {
      uint16_t opcode = 0;
      uint16_t rec_flags = 0;
      uint32_t rec_len = 0;
      std::memcpy(&opcode, commit_ptr + cursor + OP_COMMIT_RECORD_OFFSET_OPCODE, 2);
      std::memcpy(&rec_flags, commit_ptr + cursor + OP_COMMIT_RECORD_OFFSET_FLAGS, 2);
      std::memcpy(&rec_len, commit_ptr + cursor + OP_COMMIT_RECORD_OFFSET_LENGTH, 4);
      (void)rec_flags;

      openpeach::BinaryReader rec(commit_ptr + cursor + OP_COMMIT_RECORD_HEADER_SIZE,
                                  rec_len - OP_COMMIT_RECORD_HEADER_SIZE);

      switch (opcode) {
        case OP_CODE_CREATE: {
          uint32_t layer_id = 0;
          uint32_t kind = 0;
          if (!rec.readU32(layer_id) || !rec.readU32(kind)) return OP_COMP_ERR_INVALID_COMMIT;
          openpeach::LayerNode node;
          node.id = layer_id;
          node.kind = kind;
          layers[layer_id] = std::move(node);
          if (kind == OP_KIND_ROOT || root_layer_id == 0) {
            root_layer_id = layer_id;
          }
          break;
        }
        case OP_CODE_DESTROY: {
          uint32_t layer_id = 0;
          if (!rec.readU32(layer_id)) return OP_COMP_ERR_INVALID_COMMIT;
          auto it = layers.find(layer_id);
          if (it != layers.end()) {
            detachFromParent(it->second);
            for (uint32_t child_id : it->second.children) {
              auto cit = layers.find(child_id);
              if (cit != layers.end()) cit->second.parent_id = 0;
            }
            layers.erase(it);
            layer_animations.erase(layer_id);
            layer_sv_bindings.erase(layer_id);
            presented_layers.erase(layer_id);
            if (root_layer_id == layer_id) root_layer_id = 0;
          }
          break;
        }
        case OP_CODE_INSERT: {
          uint32_t parent_id = 0;
          uint32_t layer_id = 0;
          uint32_t index = 0;
          if (!rec.readU32(parent_id) || !rec.readU32(layer_id) || !rec.readU32(index)) {
            return OP_COMP_ERR_INVALID_COMMIT;
          }
          auto pit = layers.find(parent_id);
          auto cit = layers.find(layer_id);
          if (pit != layers.end() && cit != layers.end()) {
            detachFromParent(cit->second);
            cit->second.parent_id = parent_id;
            auto& kids = pit->second.children;
            if (index >= kids.size()) {
              kids.push_back(layer_id);
            } else {
              kids.insert(kids.begin() + static_cast<std::ptrdiff_t>(index), layer_id);
            }
            pit->second.sorted_children_dirty = true;
            cit->second.visual_version += 1;
          }
          break;
        }
        case OP_CODE_REMOVE: {
          uint32_t layer_id = 0;
          if (!rec.readU32(layer_id)) return OP_COMP_ERR_INVALID_COMMIT;
          auto it = layers.find(layer_id);
          if (it != layers.end()) {
            detachFromParent(it->second);
            it->second.visual_version += 1;
          }
          break;
        }
        case OP_CODE_SET_LAYER: {
          uint32_t layer_id = 0;
          uint32_t field_count = 0;
          if (!rec.readU32(layer_id) || !rec.readU32(field_count)) {
            return OP_COMP_ERR_INVALID_COMMIT;
          }
          auto it = layers.find(layer_id);
          openpeach::LayerNode* node = (it != layers.end()) ? &it->second : nullptr;

          bool local_changed = false;
          bool visual_changed = false;

          for (uint32_t f = 0; f < field_count; ++f) {
            uint16_t field_id = 0;
            uint8_t value_type = 0;
            uint8_t reserved = 0;
            if (!rec.readU16(field_id) || !rec.readU8(value_type) || !rec.readU8(reserved)) {
              return OP_COMP_ERR_INVALID_COMMIT;
            }
            (void)reserved;

            if (!node) {
              if (!rec.skipTypedValue(value_type)) return OP_COMP_ERR_INVALID_COMMIT;
              continue;
            }

            switch (field_id) {
              case OP_FIELD_BOUNDS: {
                double bx = 0, by = 0, bw = 0, bh = 0;
                if (value_type != OP_VT_RECT ||
                    !rec.readF64(bx) || !rec.readF64(by) ||
                    !rec.readF64(bw) || !rec.readF64(bh)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (bx != node->bounds_x || by != node->bounds_y ||
                    bw != node->bounds_w || bh != node->bounds_h) {
                  node->bounds_x = bx;
                  node->bounds_y = by;
                  node->bounds_w = bw;
                  node->bounds_h = bh;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_POSITION: {
                double px = 0, py = 0;
                if (value_type != OP_VT_VEC2 || !rec.readF64(px) || !rec.readF64(py)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (px != node->pos_x || py != node->pos_y) {
                  node->pos_x = px;
                  node->pos_y = py;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_ANCHOR_POINT: {
                double ax = 0, ay = 0;
                if (value_type != OP_VT_VEC2 || !rec.readF64(ax) || !rec.readF64(ay)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (ax != node->anchor_x || ay != node->anchor_y) {
                  node->anchor_x = ax;
                  node->anchor_y = ay;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_Z_POSITION: {
                double z = 0;
                if (value_type != OP_VT_F64 || !rec.readF64(z)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (z != node->z_position) {
                  node->z_position = z;
                  markParentChildrenDirty(node->parent_id);
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_TRANSFORM: {
                if (value_type != OP_VT_TRANSFORM3D) return OP_COMP_ERR_INVALID_COMMIT;
                std::array<double, 16> next{};
                for (double& m : next) {
                  if (!rec.readF64(m)) return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (next != node->transform) {
                  node->transform = next;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_SUBLAYER_TRANSFORM: {
                if (value_type != OP_VT_TRANSFORM3D) return OP_COMP_ERR_INVALID_COMMIT;
                std::array<double, 16> next{};
                for (double& m : next) {
                  if (!rec.readF64(m)) return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (next != node->sublayer_transform) {
                  node->sublayer_transform = next;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_OPACITY: {
                double op = 1.0;
                if (value_type != OP_VT_F64 || !rec.readF64(op)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (op != node->opacity) {
                  node->opacity = op;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_HIDDEN: {
                uint32_t v = 0;
                if (value_type != OP_VT_U32 || !rec.readU32(v)) return OP_COMP_ERR_INVALID_COMMIT;
                const bool h = (v != 0);
                if (h != node->hidden) {
                  node->hidden = h;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_BACKGROUND_COLOR: {
                openpeach::Rgba c;
                if (value_type != OP_VT_COLOR || !rec.readColor(c)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (c != node->background_color) {
                  node->background_color = c;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_CORNER_RADIUS: {
                double cr = 0.0;
                if (value_type != OP_VT_F64 || !rec.readF64(cr)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (cr != node->corner_radius) {
                  node->corner_radius = cr;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_CORNER_CURVE: {
                uint32_t cc = 0;
                if (value_type != OP_VT_U32 || !rec.readU32(cc)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (cc != node->corner_curve) {
                  node->corner_curve = cc;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_MASKED_CORNERS: {
                uint32_t mc = 0;
                if (value_type != OP_VT_U32 || !rec.readU32(mc)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (mc != node->masked_corners) {
                  node->masked_corners = mc;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_BORDER_WIDTH: {
                double bw = 0.0;
                if (value_type != OP_VT_F64 || !rec.readF64(bw)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (bw != node->border_width) {
                  node->border_width = bw;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_BORDER_COLOR: {
                openpeach::Rgba bc;
                if (value_type != OP_VT_COLOR || !rec.readColor(bc)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (bc != node->border_color) {
                  node->border_color = bc;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_MASKS_TO_BOUNDS: {
                uint32_t v = 0;
                if (value_type != OP_VT_U32 || !rec.readU32(v)) return OP_COMP_ERR_INVALID_COMMIT;
                const bool m = (v != 0);
                if (m != node->masks_to_bounds) {
                  node->masks_to_bounds = m;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_SHADOW_COLOR: {
                openpeach::Rgba sc;
                if (value_type != OP_VT_COLOR || !rec.readColor(sc)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (sc != node->shadow_color) {
                  node->shadow_color = sc;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_SHADOW_OPACITY: {
                double so = 0.0;
                if (value_type != OP_VT_F64 || !rec.readF64(so)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (so != node->shadow_opacity) {
                  node->shadow_opacity = so;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_SHADOW_RADIUS: {
                double sr = 0.0;
                if (value_type != OP_VT_F64 || !rec.readF64(sr)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (sr != node->shadow_radius) {
                  node->shadow_radius = sr;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_SHADOW_OFFSET: {
                double ox = 0.0, oy = 0.0;
                if (value_type != OP_VT_VEC2 || !rec.readF64(ox) || !rec.readF64(oy)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (ox != node->shadow_offset_x || oy != node->shadow_offset_y) {
                  node->shadow_offset_x = ox;
                  node->shadow_offset_y = oy;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_SHADOW_PATH: {
                if (value_type != OP_VT_BYTES) return OP_COMP_ERR_INVALID_COMMIT;
                const uint8_t* bytes_ptr = nullptr;
                size_t bytes_len = 0;
                if (!rec.readBytesSlice(bytes_ptr, bytes_len)) return OP_COMP_ERR_INVALID_COMMIT;
                if (bytes_len == 0) {
                  node->has_shadow_path = false;
                  node->shadow_path = SkPath();
                } else {
                  openpeach::BinaryReader pr(bytes_ptr, bytes_len);
                  SkPath sp;
                  if (pr.readPath(sp)) {
                    node->shadow_path = std::move(sp);
                    node->has_shadow_path = true;
                  } else {
                    node->has_shadow_path = false;
                  }
                }
                local_changed = true;
                visual_changed = true;
                break;
              }
              case OP_FIELD_MASK_LAYER: {
                uint32_t ml = 0;
                if (value_type != OP_VT_U32 || !rec.readU32(ml)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (ml != node->mask_layer) {
                  node->mask_layer = ml;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_CONTENTS_RECT: {
                double cx = 0, cy = 0, cw = 1, ch = 1;
                if (value_type != OP_VT_RECT ||
                    !rec.readF64(cx) || !rec.readF64(cy) ||
                    !rec.readF64(cw) || !rec.readF64(ch)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (cx != node->contents_rect_x || cy != node->contents_rect_y ||
                    cw != node->contents_rect_w || ch != node->contents_rect_h) {
                  node->contents_rect_x = cx;
                  node->contents_rect_y = cy;
                  node->contents_rect_w = cw;
                  node->contents_rect_h = ch;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_CONTENTS_GRAVITY: {
                uint32_t g = OP_GRAVITY_RESIZE;
                if (value_type != OP_VT_U32 || !rec.readU32(g)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (g != node->contents_gravity) {
                  node->contents_gravity = g;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_CONTENTS_SCALE: {
                double cs = 1.0;
                if (value_type != OP_VT_F64 || !rec.readF64(cs)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (cs != node->contents_scale) {
                  node->contents_scale = cs;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_IS_DOUBLE_SIDED: {
                uint32_t ds = 1;
                if (value_type != OP_VT_U32 || !rec.readU32(ds)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                const bool bds = (ds != 0);
                if (bds != node->is_double_sided) {
                  node->is_double_sided = bds;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_BACKDROP_BLUR_SIGMA: {
                double sigma = 0.0;
                if (value_type != OP_VT_F64 || !rec.readF64(sigma)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                const double sanitized =
                    (std::isfinite(sigma) && sigma > 0.0) ? std::min(sigma, 256.0) : 0.0;
                if (sanitized != node->backdrop_blur_sigma) {
                  node->backdrop_blur_sigma = sanitized;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_BACKDROP_TINT: {
                openpeach::Rgba tint;
                if (value_type != OP_VT_COLOR || !rec.readColor(tint)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (tint != node->backdrop_tint) {
                  node->backdrop_tint = tint;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_GLASS_SPECULAR_OPACITY: {
                double spec = 0.0;
                if (value_type != OP_VT_F64 || !rec.readF64(spec)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                const double sanitized =
                    std::isfinite(spec) ? std::clamp(spec, 0.0, 1.0) : 0.0;
                if (sanitized != node->glass_specular_opacity) {
                  node->glass_specular_opacity = sanitized;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_SYMBOL_RENDERING_MODE: {
                uint32_t mode = OP_IMAGE_RENDERING_ORIGINAL;
                if (value_type != OP_VT_U32 || !rec.readU32(mode)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                if (mode != node->symbol_rendering_mode) {
                  node->symbol_rendering_mode = mode;
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              case OP_FIELD_FOREGROUND_PALETTE: {
                if (value_type != OP_VT_BYTES) return OP_COMP_ERR_INVALID_COMMIT;
                const uint8_t* bytes_ptr = nullptr;
                size_t bytes_len = 0;
                if (!rec.readBytesSlice(bytes_ptr, bytes_len)) return OP_COMP_ERR_INVALID_COMMIT;
                std::vector<openpeach::Rgba> pal;
                if (bytes_len > 0) {
                  openpeach::BinaryReader pr(bytes_ptr, bytes_len);
                  uint32_t count = 0;
                  if (!pr.readU32(count) || count > 64) {
                    return OP_COMP_ERR_INVALID_COMMIT;
                  }
                  pal.reserve(count);
                  for (uint32_t ci = 0; ci < count; ++ci) {
                    openpeach::Rgba c;
                    if (!pr.readColor(c)) return OP_COMP_ERR_INVALID_COMMIT;
                    pal.push_back(c);
                  }
                }
                node->foreground_palette = std::move(pal);
                local_changed = true;
                visual_changed = true;
                break;
              }
              case OP_FIELD_LINEAR_GRADIENT: {
                if (value_type != OP_VT_BYTES) return OP_COMP_ERR_INVALID_COMMIT;
                const uint8_t* bytes_ptr = nullptr;
                size_t bytes_len = 0;
                if (!rec.readBytesSlice(bytes_ptr, bytes_len)) return OP_COMP_ERR_INVALID_COMMIT;
                if (bytes_len == 0) {
                  node->gradient.enabled = false;
                  node->gradient.colors.clear();
                  node->gradient.positions.clear();
                } else {
                  openpeach::BinaryReader gr(bytes_ptr, bytes_len);
                  double x0 = 0, y0 = 0, x1 = 0, y1 = 1;
                  uint32_t count = 0;
                  if (!gr.readF64(x0) || !gr.readF64(y0) || !gr.readF64(x1) || !gr.readF64(y1) ||
                      !gr.readU32(count) || count > 64) {
                    return OP_COMP_ERR_INVALID_COMMIT;
                  }
                  node->gradient.x0 = static_cast<float>(x0);
                  node->gradient.y0 = static_cast<float>(y0);
                  node->gradient.x1 = static_cast<float>(x1);
                  node->gradient.y1 = static_cast<float>(y1);
                  node->gradient.colors.clear();
                  node->gradient.positions.clear();
                  node->gradient.colors.reserve(count);
                  node->gradient.positions.reserve(count);
                  for (uint32_t gi = 0; gi < count; ++gi) {
                    double loc = 0;
                    openpeach::Rgba c;
                    if (!gr.readF64(loc) || !gr.readColor(c)) return OP_COMP_ERR_INVALID_COMMIT;
                    node->gradient.positions.push_back(static_cast<SkScalar>(loc));
                    node->gradient.colors.push_back(c.toSkColor());
                  }
                  node->gradient.enabled = (count >= 2);
                }
                local_changed = true;
                visual_changed = true;
                break;
              }
              case OP_FIELD_SEMANTICS: {
                if (value_type != OP_VT_BYTES) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                const uint8_t* bytes_ptr = nullptr;
                size_t bytes_len = 0;
                if (!rec.readBytesSlice(bytes_ptr, bytes_len)) return OP_COMP_ERR_INVALID_COMMIT;
                openpeach::LayerNode::SemanticsData sem;
                if (bytes_len > 0) {
                  openpeach::BinaryReader sr(bytes_ptr, bytes_len);
                  uint32_t sem_version = 0;
                  uint32_t role = 0;
                  uint32_t flags = 0;
                  if (!sr.readU32(sem_version) || !sr.readU32(role) || !sr.readU32(flags)) {
                    return OP_COMP_ERR_INVALID_COMMIT;
                  }
                  if (sem_version != OP_SEMANTICS_VERSION || role > OP_ROLE_MAX ||
                      (flags & ~static_cast<uint32_t>(OP_SEM_FLAG_ALL)) != 0) {
                    return OP_COMP_ERR_INVALID_COMMIT;
                  }
                  sem.present = true;
                  sem.role = role;
                  sem.flags = flags;
                  if (flags & OP_SEM_FLAG_HAS_BOOL_VALUE) {
                    if (!sr.readU32(sem.bool_value) || sem.bool_value > 1u) {
                      return OP_COMP_ERR_INVALID_COMMIT;
                    }
                  }
                  if (flags & OP_SEM_FLAG_HAS_NUMBER_VALUE) {
                    if (!sr.readF64(sem.number_value)) return OP_COMP_ERR_INVALID_COMMIT;
                  }
                  if (flags & OP_SEM_FLAG_HAS_TEXT_VALUE) {
                    if (!sr.readString(sem.text_value)) return OP_COMP_ERR_INVALID_COMMIT;
                  }
                  if (flags & OP_SEM_FLAG_HAS_TITLE) {
                    if (!sr.readString(sem.title)) return OP_COMP_ERR_INVALID_COMMIT;
                  }
                  if (flags & OP_SEM_FLAG_HAS_IMAGE_NAME) {
                    if (!sr.readString(sem.image_name)) return OP_COMP_ERR_INVALID_COMMIT;
                  }
                  if (flags & OP_SEM_FLAG_HAS_SYSTEM_IMAGE) {
                    if (!sr.readString(sem.system_image)) return OP_COMP_ERR_INVALID_COMMIT;
                  }
                  if (flags & OP_SEM_FLAG_HAS_ACTION_TARGET) {
                    if (!sr.readString(sem.action_target)) return OP_COMP_ERR_INVALID_COMMIT;
                    const size_t meta_pos = sem.action_target.find('\x1f');
                    if (meta_pos != std::string::npos) {
                      const std::string meta = sem.action_target.substr(meta_pos + 1);
                      sem.action_target.resize(meta_pos);
                      size_t start = 0;
                      while (start <= meta.size()) {
                        size_t end = meta.find(';', start);
                        if (end == std::string::npos) end = meta.size();
                        const std::string tok = meta.substr(start, end - start);
                        if (tok == "dir=rtl") {
                          sem.has_layout_direction = true;
                          sem.is_rtl = true;
                        } else if (tok == "dir=ltr") {
                          sem.has_layout_direction = true;
                          sem.is_rtl = false;
                        } else if (tok.size() > 4 && tok.compare(0, 4, "loc=") == 0) {
                          sem.locale = tok.substr(4);
                        }
                        if (end >= meta.size()) break;
                        start = end + 1;
                      }
                    }
                  }
                  if (sr.remaining() != 0) {
                    return OP_COMP_ERR_INVALID_COMMIT;
                  }
                }
                const bool text_env_changed =
                    node->semantics.is_rtl != sem.is_rtl ||
                    node->semantics.has_layout_direction != sem.has_layout_direction ||
                    node->semantics.locale != sem.locale;
                node->semantics = std::move(sem);
                if (text_env_changed) {
                  local_changed = true;
                  visual_changed = true;
                }
                break;
              }
              default:
                if (!rec.skipTypedValue(value_type)) return OP_COMP_ERR_INVALID_COMMIT;
                break;
            }
          }

          if (node) {
            if (local_changed) node->local_content_version += 1;
            if (visual_changed) node->visual_version += 1;
          }
          break;
        }
        case OP_CODE_SET_CONTENT: {
          uint32_t layer_id = 0;
          uint32_t content_kind = 0;
          if (!rec.readU32(layer_id) || !rec.readU32(content_kind)) {
            return OP_COMP_ERR_INVALID_COMMIT;
          }
          auto it = layers.find(layer_id);
          if (it == layers.end()) break;
          openpeach::LayerNode& node = it->second;
          if (content_kind == OP_CONTENT_IMAGE) {
            uint32_t image_id = 0;
            uint32_t rendering_mode = 0;
            openpeach::Rgba tint;
            if (!rec.readU32(image_id) || !rec.readU32(rendering_mode) || !rec.readColor(tint)) {
              return OP_COMP_ERR_INVALID_COMMIT;
            }
            if (node.content_kind == OP_CONTENT_IMAGE &&
                node.image_content.image_id == image_id &&
                node.image_content.rendering_mode == rendering_mode &&
                node.image_content.tint == tint) {
              break;
            }
            node.content_kind = content_kind;
            node.shapes.clear();
            node.canvas_commands.clear();
            node.image_content.image_id = image_id;
            node.image_content.rendering_mode = rendering_mode;
            node.image_content.tint = tint;
            node.local_content_version += 1;
            node.visual_version += 1;
            break;
          }
          node.content_kind = content_kind;
          node.shapes.clear();
          node.canvas_commands.clear();
          if (content_kind == OP_CONTENT_TEXT) {
            if (!rec.readText(node.text_content)) return OP_COMP_ERR_INVALID_COMMIT;
          } else if (content_kind == OP_CONTENT_PATH) {
            openpeach::ShapeData shape;
            if (!rec.readShape(shape)) return OP_COMP_ERR_INVALID_COMMIT;
            node.shapes.push_back(std::move(shape));
          } else if (content_kind == OP_CONTENT_VECTOR) {
            uint32_t count = 0;
            if (!rec.readU32(count)) return OP_COMP_ERR_INVALID_COMMIT;
            if (static_cast<size_t>(count) > rec.remaining() / 124u) {
              return OP_COMP_ERR_INVALID_COMMIT;
            }
            node.shapes.reserve(count);
            for (uint32_t s = 0; s < count; ++s) {
              openpeach::ShapeData shape;
              if (!rec.readShape(shape)) return OP_COMP_ERR_INVALID_COMMIT;
              node.shapes.push_back(std::move(shape));
            }
          } else if (content_kind == OP_CONTENT_CANVAS) {
            uint32_t count = 0;
            if (!rec.readU32(count)) return OP_COMP_ERR_INVALID_COMMIT;
            if (static_cast<size_t>(count) > rec.remaining() / 4u) {
              return OP_COMP_ERR_INVALID_COMMIT;
            }
            node.canvas_commands.reserve(count);
            for (uint32_t c = 0; c < count; ++c) {
              openpeach::CanvasCommand cmd;
              if (!rec.readCanvasCommand(cmd)) return OP_COMP_ERR_INVALID_COMMIT;
              node.canvas_commands.push_back(std::move(cmd));
            }
          }
          node.local_content_version += 1;
          node.visual_version += 1;
          break;
        }
        case OP_CODE_ADD_ANIMATION: {
          uint32_t layer_id = 0;
          openpeach::LayerAnimation anim;
          if (!openpeach::readAnimationRecord(rec, layer_id, anim)) {
            return OP_COMP_ERR_INVALID_COMMIT;
          }
          if (layers.find(layer_id) == layers.end()) {
            return OP_COMP_ERR_INVALID_COMMIT;
          }
          auto& vec = layer_animations[layer_id];
          vec.erase(
              std::remove_if(vec.begin(), vec.end(),
                             [&](const openpeach::LayerAnimation& existing) {
                               return existing.key == anim.key;
                             }),
              vec.end());
          vec.push_back(std::move(anim));
          break;
        }
        case OP_CODE_REMOVE_ANIMATION: {
          uint32_t layer_id = 0;
          std::string key;
          if (!rec.readU32(layer_id) || !rec.readString(key)) {
            return OP_COMP_ERR_INVALID_COMMIT;
          }
          auto ait = layer_animations.find(layer_id);
          if (ait != layer_animations.end()) {
            if (key.empty()) {
              layer_animations.erase(ait);
            } else {
              auto& vec = ait->second;
              vec.erase(
                  std::remove_if(vec.begin(), vec.end(),
                                 [&](const openpeach::LayerAnimation& existing) {
                                   return existing.key == key;
                                 }),
                  vec.end());
              if (vec.empty()) layer_animations.erase(ait);
            }
          }
          break;
        }
        default:
          break;
      }

      cursor += rec_len;
    }

    if (op_count > 0) {
      scene_dirty = true;
    }
    stats.commit_count += 1;
    stats.last_commit_seq = sequence;
    stats.layer_count = static_cast<uint32_t>(layers.size());
    return OP_COMP_OK;
  }

  const std::vector<uint32_t>& getSortedChildren(const openpeach::LayerNode& node) const {
    if (node.children.size() <= 1) {
      return node.children;
    }
    const bool has_presented = !presented_layers.empty();
    if (!node.sorted_children_dirty && !has_presented) {
      return node.sorted_uses_raw_children ? node.children : node.sorted_children_cache;
    }
    auto getZ = [this, has_presented](uint32_t id) -> double {
      if (has_presented) {
        auto pit = presented_layers.find(id);
        if (pit != presented_layers.end()) return pit->second.z_position;
      }
      auto it = layers.find(id);
      return (it != layers.end()) ? it->second.z_position : 0.0;
    };
    bool already_sorted = true;
    double prev_z = getZ(node.children[0]);
    for (size_t i = 1; i < node.children.size(); ++i) {
      const double cur_z = getZ(node.children[i]);
      if (cur_z < prev_z) {
        already_sorted = false;
        break;
      }
      prev_z = cur_z;
    }
    if (already_sorted) {
      if (!has_presented) {
        node.sorted_uses_raw_children = true;
        node.sorted_children_dirty = false;
        node.sorted_children_cache.clear();
      }
      return node.children;
    }
    node.sorted_children_cache = node.children;
    std::stable_sort(node.sorted_children_cache.begin(), node.sorted_children_cache.end(),
                     [&getZ](uint32_t a, uint32_t b) { return getZ(a) < getZ(b); });
    node.sorted_uses_raw_children = false;
    node.sorted_children_dirty = has_presented;
    return node.sorted_children_cache;
  }

  void pollSharedValues() {
    if (!sab_ptr || sab_byte_len < OP_COMP_SV_HEADER_BYTES) {
      sv_snapshot.clear();
      return;
    }
    uint32_t magic = 0;
    uint32_t version = 0;
    uint32_t capacity = 0;
    std::memcpy(&magic, sab_ptr + 0, 4);
    std::memcpy(&version, sab_ptr + 4, 4);
    std::memcpy(&capacity, sab_ptr + 8, 4);
    if (magic != OP_COMP_SV_MAGIC || version != OP_COMP_SV_VERSION || capacity == 0) {
      return;
    }
    const size_t max_slots = (sab_byte_len - OP_COMP_SV_HEADER_BYTES) / sizeof(double);
    const size_t count = std::min(static_cast<size_t>(capacity), max_slots);
    if (count == 0) return;

    if (sv_snapshot.size() != count) {
      sv_snapshot.assign(count, 0.0);
    }

    const auto* seq_ptr = reinterpret_cast<const uint32_t*>(sab_ptr + 16);
    const double* slots_ptr = reinterpret_cast<const double*>(sab_ptr + OP_COMP_SV_HEADER_BYTES);
    sv_scratch.resize(count);

    auto load_seq_acquire = [seq_ptr]() -> uint32_t {
#if defined(_MSC_VER)
      return std::atomic_ref<uint32_t>(*const_cast<uint32_t*>(seq_ptr))
          .load(std::memory_order_acquire);
#else
      return __atomic_load_n(seq_ptr, __ATOMIC_ACQUIRE);
#endif
    };

    for (int attempt = 0; attempt < 64; ++attempt) {
      const uint32_t seq1 = load_seq_acquire();
      if ((seq1 & 1u) != 0u) {
        continue;
      }
      std::memcpy(sv_scratch.data(), slots_ptr, count * sizeof(double));
      std::atomic_thread_fence(std::memory_order_acquire);
      const uint32_t seq2 = load_seq_acquire();
      if (seq1 == seq2) {
        sv_snapshot.swap(sv_scratch);
        return;
      }
    }
  }

  openpeach::LayerNode evaluatePresentationForLayer(
      const openpeach::LayerNode& model,
      double frame_time_sec,
      uint32_t* out_active_count,
      bool prune_finished) {
    openpeach::LayerNode pres = model;
    uint32_t active_for_layer = 0;

    auto ait = layer_animations.find(model.id);
    if (ait != layer_animations.end()) {
      auto& vec = ait->second;
      for (auto it = vec.begin(); it != vec.end();) {
        const auto st = openpeach::evaluateAnimState(*it, frame_time_sec);
        if (st.status == openpeach::AnimEvalStatus::Finished) {
          if (prune_finished && (it->flags & OP_ANIM_FLAG_REMOVED_ON_COMPLETION)) {
            it = vec.erase(it);
            continue;
          }
          ++it;
          continue;
        }
        if (st.status == openpeach::AnimEvalStatus::Active) {
          openpeach::applyAnimationToLayer(pres, model, *it, st);
          active_for_layer += 1;
        }
        ++it;
      }
      if (prune_finished && vec.empty()) {
        layer_animations.erase(ait);
      }
    }

    auto bit = layer_sv_bindings.find(model.id);
    if (bit != layer_sv_bindings.end() && !sv_snapshot.empty()) {
      bool transform_touched = false;
      std::array<double, 16> composed_transform = pres.transform;
      for (const auto& b : bit->second) {
        if (b.slot_index >= sv_snapshot.size()) continue;
        const double raw = sv_snapshot[b.slot_index];
        const double val = openpeach::evaluateSharedValueOp(b, raw);
        if (b.field_id == OP_FIELD_TRANSFORM && b.component != OP_COMPONENT_ALL) {
          const auto mat = openpeach::transformFunctionMatrix(b.component, val);
          composed_transform =
              transform_touched ? openpeach::concat3D(composed_transform, mat) : mat;
          transform_touched = true;
        } else {
          openpeach::applyScalarField(pres, b.field_id, b.component, val, false);
        }
        active_for_layer += 1;
      }
      if (transform_touched) {
        pres.transform = composed_transform;
      }
    }

    if (out_active_count) *out_active_count = active_for_layer;
    return pres;
  }

  void evaluateAllPresentations(double frame_time_sec) {
    if (layer_animations.empty() && layer_sv_bindings.empty()) {
      if (!presented_layers.empty()) {
        presented_layers.clear();
        scene_dirty = true;
      }
      stats.active_anim_count = 0;
      return;
    }

    scene_dirty = true;
    if (!layer_sv_bindings.empty()) {
      pollSharedValues();
    }
    presented_layers.clear();
    uint32_t total_active = 0;

    animated_ids_scratch.clear();
    animated_ids_scratch.reserve(layer_animations.size() + layer_sv_bindings.size());
    for (const auto& kv : layer_animations) animated_ids_scratch.push_back(kv.first);
    for (const auto& kv : layer_sv_bindings) {
      if (layer_animations.find(kv.first) == layer_animations.end()) {
        animated_ids_scratch.push_back(kv.first);
      }
    }

    for (uint32_t id : animated_ids_scratch) {
      auto lit = layers.find(id);
      if (lit == layers.end()) continue;
      uint32_t active_for_layer = 0;
      openpeach::LayerNode pres =
          evaluatePresentationForLayer(lit->second, frame_time_sec, &active_for_layer, true);
      total_active += active_for_layer;
      if (active_for_layer > 0) {
        presented_layers[id] = std::move(pres);
      }
    }
    stats.active_anim_count = total_active;
  }

  openpeach::LayerNode* findEffectiveLayerMut(uint32_t layer_id) {
    if (!presented_layers.empty()) {
      auto pit = presented_layers.find(layer_id);
      if (pit != presented_layers.end()) return &pit->second;
    }
    auto lit = layers.find(layer_id);
    if (lit != layers.end()) return &lit->second;
    return nullptr;
  }

  const openpeach::LayerNode* findEffectiveLayer(uint32_t layer_id) const {
    if (!presented_layers.empty()) {
      auto pit = presented_layers.find(layer_id);
      if (pit != presented_layers.end()) return &pit->second;
    }
    auto lit = layers.find(layer_id);
    if (lit != layers.end()) return &lit->second;
    return nullptr;
  }

  static void fillPresentationStruct(
      const openpeach::LayerNode& pres,
      uint32_t active_anim_count,
      op_comp_presentation_t* out_pres) {
    if (!out_pres) return;
    out_pres->layer_id = pres.id;
    out_pres->active_anim_count = active_anim_count;
    out_pres->opacity = pres.opacity;
    out_pres->pos_x = pres.pos_x;
    out_pres->pos_y = pres.pos_y;
    out_pres->bounds_x = pres.bounds_x;
    out_pres->bounds_y = pres.bounds_y;
    out_pres->bounds_w = pres.bounds_w;
    out_pres->bounds_h = pres.bounds_h;
    for (size_t i = 0; i < 16; ++i) {
      out_pres->transform[i] = pres.transform[i];
    }
  }

  // Collect world bounds and metadata for every visible layer (Invariants 1, 3, 4)
  SkIRect collectFrameRecordsRecursive(
      uint32_t layer_id,
      uint32_t z_order_index,
      const SkM44& parent_world,
      const SkIRect& parent_clip,
      std::unordered_map<uint32_t, openpeach::FrameLayerRecord>& out_records,
      bool parent_is_2d_aligned = false,
      float p_sx = 1.0f,
      float p_sy = 1.0f,
      float p_tx = 0.0f,
      float p_ty = 0.0f) {
    openpeach::LayerNode* node_ptr = findEffectiveLayerMut(layer_id);
    if (!node_ptr) return SkIRect::MakeEmpty();
    const openpeach::LayerNode& node = *node_ptr;
    if (node.hidden || node.opacity <= 0.0) return SkIRect::MakeEmpty();

    const bool is_leaf = node.children.empty();
    const bool identity_xform = openpeach::isIdentityArray(node.transform);
    const SkRect local_visual = openpeach::computeLocalVisualBounds(node);

    // Fast 2D axis-aligned viewport cull for off-screen leaf layers (e.g., off-screen scroll cards)
    if (is_leaf && node.mask_layer == 0 && identity_xform && parent_is_2d_aligned) {
      const float tx = static_cast<float>(node.pos_x - node.anchor_x * node.bounds_w);
      const float ty = static_cast<float>(node.pos_y - node.anchor_y * node.bounds_h);
      const float l = (local_visual.fLeft + tx) * p_sx + p_tx;
      const float t = (local_visual.fTop + ty) * p_sy + p_ty;
      const float r = (local_visual.fRight + tx) * p_sx + p_tx;
      const float b = (local_visual.fBottom + ty) * p_sy + p_ty;
      if (static_cast<int32_t>(std::floor(l)) >= parent_clip.fRight ||
          static_cast<int32_t>(std::ceil(r)) <= parent_clip.fLeft ||
          static_cast<int32_t>(std::floor(t)) >= parent_clip.fBottom ||
          static_cast<int32_t>(std::ceil(b)) <= parent_clip.fTop) {
        return SkIRect::MakeEmpty();
      }
    }

    const SkM44 layer_world = parent_world * openpeach::computeLocalLayerMatrix(node);
    SkIRect effective_clip = parent_clip;

    // Mask layer clip (Invariant 3)
    uint64_t mask_ver = 0;
    if (node.mask_layer != 0) {
      auto mit = layers.find(node.mask_layer);
      if (mit != layers.end()) {
        mask_ver = mit->second.visual_version;
        const SkM44 mask_world = layer_world * openpeach::computeLocalLayerMatrix(mit->second);
        const SkRect mask_local = SkRect::MakeXYWH(
            0.0f, 0.0f,
            static_cast<SkScalar>(std::max(0.0, mit->second.bounds_w)),
            static_cast<SkScalar>(std::max(0.0, mit->second.bounds_h)));
        const SkRect mask_proj = openpeach::projectRectThroughM44(mask_world, mask_local);
        effective_clip = openpeach::roundOutAndClip(mask_proj, effective_clip);
      }
    }

    const SkRect proj_visual = openpeach::projectRectThroughM44(layer_world, local_visual);
    const SkIRect world_bounds = openpeach::roundOutAndClip(proj_visual, effective_clip);

    // Off-screen leaf layer: completely clipped out of viewport; skip record creation & diffing.
    if (is_leaf && world_bounds.isEmpty()) {
      return SkIRect::MakeEmpty();
    }

    // Child clip (masks_to_bounds)
    SkIRect child_clip = effective_clip;
    if (node.masks_to_bounds) {
      const SkRect bounds_rect = SkRect::MakeXYWH(
          0.0f, 0.0f,
          static_cast<SkScalar>(std::max(0.0, node.bounds_w)),
          static_cast<SkScalar>(std::max(0.0, node.bounds_h)));
      const SkRect clip_proj = openpeach::projectRectThroughM44(layer_world, bounds_rect);
      child_clip = openpeach::roundOutAndClip(clip_proj, effective_clip);
    }

    SkIRect subtree_bounds = world_bounds;
    if (!is_leaf && !child_clip.isEmpty()) {
      const SkM44 child_world = openpeach::computeChildTransformMatrix(node, layer_world);
      float cm[16];
      child_world.getColMajor(cm);
      const bool child_2d_aligned =
          cm[0] > 0.0f && cm[5] > 0.0f &&
          std::fabs(cm[1]) < 1e-6f && std::fabs(cm[4]) < 1e-6f &&
          std::fabs(cm[3]) < 1e-6f && std::fabs(cm[7]) < 1e-6f &&
          std::fabs(cm[15] - 1.0f) < 1e-6f;
      const auto& sorted = getSortedChildren(node);
      for (uint32_t idx = 0; idx < static_cast<uint32_t>(sorted.size()); ++idx) {
        const SkIRect cb = collectFrameRecordsRecursive(
            sorted[idx], idx, child_world, child_clip, out_records,
            child_2d_aligned, cm[0], cm[5], cm[12], cm[13]);
        if (!cb.isEmpty()) {
          subtree_bounds.join(cb);
        }
      }
    }

    if (subtree_bounds.isEmpty()) {
      return SkIRect::MakeEmpty();
    }

    uint64_t img_gen = 0;
    if (node.content_kind == OP_CONTENT_IMAGE) {
      auto git = image_generations.find(node.image_content.image_id);
      if (git != image_generations.end()) img_gen = git->second;
    }

    openpeach::FrameLayerRecord rec;
    rec.id = layer_id;
    rec.parent_id = node.parent_id;
    rec.z_order_index = z_order_index;
    rec.node_ptr = node_ptr;
    rec.local_content_version = node.local_content_version;
    rec.visual_version = node.visual_version;
    rec.mask_visual_version = mask_ver;
    rec.image_gen = img_gen;
    rec.opacity = node.opacity;
    rec.hidden = node.hidden;
    rec.backdrop_blur_sigma = node.backdrop_blur_sigma;
    rec.glass_specular_opacity = node.glass_specular_opacity;
    rec.world_matrix = layer_world;
    rec.world_bounds = world_bounds;
    rec.subtree_world_bounds = subtree_bounds;
    rec.world_clip = effective_clip;
    if (node.corner_radius > 0.0 && node.bounds_w > 0.0 && node.bounds_h > 0.0) {
      const SkRect bounds_rect = SkRect::MakeXYWH(
          0.0f, 0.0f,
          static_cast<SkScalar>(node.bounds_w),
          static_cast<SkScalar>(node.bounds_h));
      SkRect rr_proj = openpeach::projectRectThroughM44(layer_world, bounds_rect);
      if (!rr_proj.isEmpty()) {
        rr_proj.outset(1.0f, 1.0f);
        rec.rrect_world_bounds = openpeach::roundOutAndClip(rr_proj, effective_clip);
        float m[16];
        layer_world.getColMajor(m);
        rec.rrect_axis_aligned =
            std::fabs(m[1]) < 1e-5f && std::fabs(m[4]) < 1e-5f &&
            std::fabs(m[3]) < 1e-5f && std::fabs(m[7]) < 1e-5f &&
            std::fabs(m[15] - 1.0f) < 1e-5f;
        const float max_scale = rec.rrect_axis_aligned
            ? std::max(std::fabs(m[0]), std::fabs(m[5]))
            : std::max(std::hypot(m[0], m[1]), std::hypot(m[4], m[5]));
        const double clamped_r = std::min(node.corner_radius, std::min(node.bounds_w, node.bounds_h) * 0.5);
        rec.rrect_corner_radius_px =
            static_cast<int32_t>(std::ceil(clamped_r * static_cast<double>(max_scale))) + 2;
      }
    }
    if (std::isfinite(rec.backdrop_blur_sigma) && rec.backdrop_blur_sigma > 0.0 &&
        !rec.world_bounds.isEmpty()) {
      curr_blur_record_ids.push_back(layer_id);
    }
    if (!rec.rrect_world_bounds.isEmpty() && rec.rrect_corner_radius_px > 0) {
      curr_rrect_record_ids.push_back(layer_id);
    }
    out_records[layer_id] = rec;

    return subtree_bounds;
  }

  SkScalar computeNegativeLeadingYShift(
      const openpeach::TextData& text_data,
      skia::textlayout::Paragraph* built) {
    if (!built || text_data.runs.empty()) return 0.0f;
    const double min_lh = text_data.min_line_height;
    const double max_lh = text_data.max_line_height;
    double explicit_lh = 0.0;
    if (min_lh > 0.0 && min_lh == max_lh) {
      explicit_lh = min_lh;
    } else if (max_lh > 0.0) {
      explicit_lh = max_lh;
    }
    if (explicit_lh <= 0.0) return 0.0f;

    std::vector<skia::textlayout::LineMetrics> line_metrics;
    built->getLineMetrics(line_metrics);
    if (line_metrics.empty()) return 0.0f;

    // Measure natural single-line height & descent without heightOverride for the primary run.
    const auto& run0 = text_data.runs.front();
    skia::textlayout::ParagraphStyle nat_ps;
    auto nat_builder = skia::textlayout::ParagraphBuilder::make(nat_ps, font_collection, unicode);
    if (!nat_builder) return 0.0f;
    skia::textlayout::TextStyle nat_ts;
    configureCalibratedTextStyle(nat_ts, run0, 1.0, nullptr);
    nat_ts.setHeightOverride(false);
    nat_ts.setHalfLeading(false);
    nat_builder->pushStyle(nat_ts);
    nat_builder->addText("Hg", 2);
    nat_builder->pop();
    auto nat_para = nat_builder->Build();
    if (!nat_para) return 0.0f;
    nat_para->layout(10000.0f);
    std::vector<skia::textlayout::LineMetrics> nat_metrics;
    nat_para->getLineMetrics(nat_metrics);
    if (nat_metrics.empty()) return 0.0f;
    const double nat_height = nat_metrics[0].fHeight;
    const double nat_descent = nat_metrics[0].fDescent;
    if (explicit_lh >= nat_height - 0.01) return 0.0f;

    // Apple TextKit / SwiftUI pins negative-leading baseline to (lineHeight - descent)
    // instead of Skia's halfLeading shifting glyphs downward.
    return static_cast<SkScalar>((explicit_lh - nat_descent) - line_metrics[0].fBaseline);
  }

  void resolveTextBiDiAndLocale(
      const openpeach::LayerNode& node,
      bool& out_is_rtl,
      std::string& out_locale) const {
    out_is_rtl = false;
    out_locale.clear();
    bool found_dir = false;
    bool found_loc = false;
    const openpeach::LayerNode* cur = &node;
    int depth = 0;
    while (cur && depth < 64 && (!found_dir || !found_loc)) {
      if (!found_dir && cur->semantics.has_layout_direction) {
        out_is_rtl = cur->semantics.is_rtl;
        found_dir = true;
      }
      if (!found_loc && !cur->semantics.locale.empty()) {
        out_locale = cur->semantics.locale;
        found_loc = true;
      }
      if (cur->parent_id == 0) break;
      auto it = layers.find(cur->parent_id);
      if (it == layers.end()) break;
      cur = &it->second;
      depth += 1;
    }
  }

  static uint64_t hashBiDiLocale(bool is_rtl, const std::string& locale) {
    uint64_t h = is_rtl ? 0xD1B54A32D192ED03ULL : 0x94D049BB133111EBULL;
    for (unsigned char c : locale) {
      h ^= static_cast<uint64_t>(c);
      h *= 1099511628211ULL;
    }
    return h;
  }

  void drawTextContent(SkCanvas* canvas, const openpeach::LayerNode& node) {
    if (!font_collection || !unicode || node.text_content.runs.empty()) return;

    bool is_rtl = false;
    std::string locale;
    resolveTextBiDiAndLocale(node, is_rtl, locale);

    const SkScalar max_width =
        node.bounds_w > 0.0 ? static_cast<SkScalar>(node.bounds_w) : static_cast<SkScalar>(width);
    const uint64_t glyph_key =
        (openpeach::hashTextData(node.text_content, max_width) ^
         (font_generation * 0x9E3779B97F4A7C15ULL) ^
         hashBiDiLocale(is_rtl, locale)) |
        openpeach::kGlyphCacheNamespaceBit;
    SkScalar cached_y_shift = 0.0f;
    auto cached_para = lru_cache.getParagraph(glyph_key, &cached_y_shift);
    if (cached_para) {
      cached_para->paint(canvas, 0.0f, cached_y_shift);
      return;
    }

    skia::textlayout::ParagraphStyle para_style;
    configureParagraphStyle(para_style, node.text_content, is_rtl);

    auto builder = skia::textlayout::ParagraphBuilder::make(para_style, font_collection, unicode);
    if (!builder) return;

    size_t total_chars = 0;
    double max_font_size = 17.0;
    for (const auto& run : node.text_content.runs) {
      skia::textlayout::TextStyle ts;
      const double fsize = run.font_size > 0.0 ? run.font_size : 17.0;
      max_font_size = std::max(max_font_size, fsize);
      configureCalibratedTextStyle(ts, run, 1.0, &node.text_content, locale);
      builder->pushStyle(ts);
      builder->addText(run.text.c_str(), run.text.size());
      builder->pop();
      total_chars += run.text.size();
    }

    std::unique_ptr<skia::textlayout::Paragraph> built = builder->Build();
    if (!built) return;
    built->layout(max_width);
    const SkScalar y_shift = computeNegativeLeadingYShift(node.text_content, built.get());
    built->paint(canvas, 0.0f, y_shift);

    // Store shaped paragraph / glyph bitmap footprint in combined <= 128 MB LRU cache
    const uint64_t est_bytes = std::max<uint64_t>(
        512ULL,
        static_cast<uint64_t>(total_chars) *
            static_cast<uint64_t>(std::max(12.0, max_font_size) * std::max(12.0, max_font_size)));
    std::shared_ptr<skia::textlayout::Paragraph> shared_para(std::move(built));
    lru_cache.putParagraph(glyph_key, std::move(shared_para), est_bytes, y_shift);
  }

  void drawImageContent(SkCanvas* canvas, const openpeach::LayerNode& node, const SkRect& rect) {
    if (rect.isEmpty()) return;
    sk_sp<SkImage> img = lru_cache.getImage(node.image_content.image_id);
    if (!img) return;

    const SkScalar iw = static_cast<SkScalar>(img->width());
    const SkScalar ih = static_cast<SkScalar>(img->height());
    if (iw <= 0.0f || ih <= 0.0f) return;

    const SkRect src = SkRect::MakeXYWH(
        static_cast<SkScalar>(node.contents_rect_x) * iw,
        static_cast<SkScalar>(node.contents_rect_y) * ih,
        static_cast<SkScalar>(node.contents_rect_w) * iw,
        static_cast<SkScalar>(node.contents_rect_h) * ih);

    SkRect dst = rect;
    if (node.contents_gravity == OP_GRAVITY_RESIZE_ASPECT ||
        node.contents_gravity == OP_GRAVITY_RESIZE_ASPECT_FILL) {
      const SkScalar sx = rect.width() / std::max(1.0f, src.width());
      const SkScalar sy = rect.height() / std::max(1.0f, src.height());
      const SkScalar s = (node.contents_gravity == OP_GRAVITY_RESIZE_ASPECT)
                             ? std::min(sx, sy)
                             : std::max(sx, sy);
      const SkScalar dw = src.width() * s;
      const SkScalar dh = src.height() * s;
      dst = SkRect::MakeXYWH(
          rect.fLeft + (rect.width() - dw) * 0.5f,
          rect.fTop + (rect.height() - dh) * 0.5f,
          dw, dh);
    }

    SkPaint paint;
    paint.setAntiAlias(true);
    const uint32_t effective_mode =
        (node.symbol_rendering_mode != OP_IMAGE_RENDERING_ORIGINAL)
            ? node.symbol_rendering_mode
            : node.image_content.rendering_mode;
    const openpeach::Rgba primary_tint =
        !node.foreground_palette.empty() ? node.foreground_palette[0] : node.image_content.tint;
    if (effective_mode == OP_IMAGE_RENDERING_TEMPLATE ||
        effective_mode == OP_IMAGE_RENDERING_HIERARCHICAL ||
        effective_mode == OP_IMAGE_RENDERING_PALETTE) {
      paint.setColorFilter(
          SkColorFilters::Blend(primary_tint.toSkColor(), SkBlendMode::kSrcIn));
    }
    const SkSamplingOptions sampling(SkFilterMode::kLinear, SkMipmapMode::kNone);
    canvas->drawImageRect(img, src, dst, sampling, &paint, SkCanvas::kFast_SrcRectConstraint);
  }

  void drawShapesContent(SkCanvas* canvas, const openpeach::LayerNode& node) {
    for (size_t idx = 0; idx < node.shapes.size(); ++idx) {
      const auto& shape = node.shapes[idx];
      openpeach::Rgba resolved_fill = shape.fill;
      if (node.symbol_rendering_mode == OP_IMAGE_RENDERING_HIERARCHICAL) {
        const openpeach::Rgba base =
            !node.foreground_palette.empty() ? node.foreground_palette[0] : shape.fill;
        const double role_alpha = (idx == 0) ? 1.0 : ((idx == 1) ? 0.5 : 0.25);
        resolved_fill = openpeach::Rgba{base.r, base.g, base.b, base.a * role_alpha};
      } else if (node.symbol_rendering_mode == OP_IMAGE_RENDERING_PALETTE &&
                 !node.foreground_palette.empty()) {
        const size_t pal_idx = std::min(idx, node.foreground_palette.size() - 1);
        resolved_fill = node.foreground_palette[pal_idx];
        if (node.foreground_palette.size() == 1) {
          const double role_alpha = (idx == 0) ? 1.0 : ((idx == 1) ? 0.5 : 0.25);
          resolved_fill.a *= role_alpha;
        }
      } else if (node.symbol_rendering_mode == OP_IMAGE_RENDERING_TEMPLATE &&
                 !node.foreground_palette.empty()) {
        resolved_fill = node.foreground_palette[0];
      }
      if (resolved_fill.a > 0.0) {
        SkPaint fill_paint;
        fill_paint.setAntiAlias(true);
        fill_paint.setStyle(SkPaint::kFill_Style);
        fill_paint.setColor(resolved_fill.toSkColor());
        canvas->drawPath(shape.path, fill_paint);
      }
      if (shape.stroke.a > 0.0 && shape.line_width > 0.0) {
        SkPaint stroke_paint;
        stroke_paint.setAntiAlias(true);
        stroke_paint.setStyle(SkPaint::kStroke_Style);
        stroke_paint.setStrokeWidth(static_cast<SkScalar>(shape.line_width));
        stroke_paint.setColor(shape.stroke.toSkColor());
        stroke_paint.setStrokeMiter(static_cast<SkScalar>(shape.miter_limit));

        switch (shape.line_cap) {
          case OP_LINE_CAP_ROUND: stroke_paint.setStrokeCap(SkPaint::kRound_Cap); break;
          case OP_LINE_CAP_SQUARE: stroke_paint.setStrokeCap(SkPaint::kSquare_Cap); break;
          default: stroke_paint.setStrokeCap(SkPaint::kButt_Cap); break;
        }
        switch (shape.line_join) {
          case OP_LINE_JOIN_ROUND: stroke_paint.setStrokeJoin(SkPaint::kRound_Join); break;
          case OP_LINE_JOIN_BEVEL: stroke_paint.setStrokeJoin(SkPaint::kBevel_Join); break;
          default: stroke_paint.setStrokeJoin(SkPaint::kMiter_Join); break;
        }

        sk_sp<SkPathEffect> effect;
        if (shape.stroke_start > 0.0 || shape.stroke_end < 1.0) {
          effect = SkTrimPathEffect::Make(
              static_cast<SkScalar>(std::clamp(shape.stroke_start, 0.0, 1.0)),
              static_cast<SkScalar>(std::clamp(shape.stroke_end, 0.0, 1.0)));
        }
        if (!shape.dashes.empty()) {
          std::vector<SkScalar> intervals;
          intervals.reserve(shape.dashes.size());
          for (double d : shape.dashes) intervals.push_back(static_cast<SkScalar>(d));
          auto dash = SkDashPathEffect::Make(intervals, static_cast<SkScalar>(shape.dash_phase));
          effect = effect ? SkPathEffect::MakeCompose(dash, effect) : dash;
        }
        if (effect) stroke_paint.setPathEffect(std::move(effect));
        canvas->drawPath(shape.path, stroke_paint);
      }
    }
  }

  static SkBlendMode skBlendModeFromOp(uint32_t mode) {
    switch (mode) {
      case 0: return SkBlendMode::kSrcOver;
      case 1: return SkBlendMode::kMultiply;
      case 2: return SkBlendMode::kScreen;
      case 3: return SkBlendMode::kOverlay;
      case 4: return SkBlendMode::kDarken;
      case 5: return SkBlendMode::kLighten;
      case 6: return SkBlendMode::kColorDodge;
      case 7: return SkBlendMode::kColorBurn;
      case 8: return SkBlendMode::kSoftLight;
      case 9: return SkBlendMode::kHardLight;
      case 10: return SkBlendMode::kDifference;
      case 11: return SkBlendMode::kExclusion;
      case 12: return SkBlendMode::kHue;
      case 13: return SkBlendMode::kSaturation;
      case 14: return SkBlendMode::kColor;
      case 15: return SkBlendMode::kLuminosity;
      case 16: return SkBlendMode::kClear;
      case 17: return SkBlendMode::kSrc;
      case 18: return SkBlendMode::kSrcIn;
      case 19: return SkBlendMode::kSrcOut;
      case 20: return SkBlendMode::kSrcATop;
      case 21: return SkBlendMode::kDstOver;
      case 22: return SkBlendMode::kDstIn;
      case 23: return SkBlendMode::kDstOut;
      case 24: return SkBlendMode::kDstATop;
      case 25: return SkBlendMode::kXor;
      case 26: return SkBlendMode::kDarken;
      case 27: return SkBlendMode::kPlus;
      default: return SkBlendMode::kSrcOver;
    }
  }

  void drawCanvasContent(SkCanvas* canvas, const openpeach::LayerNode& node) {
    if (node.canvas_commands.empty()) return;
    if (node.bounds_w <= 0.0 || node.bounds_h <= 0.0) return;

    struct DrawState {
      double opacity = 1.0;
      SkBlendMode blend_mode = SkBlendMode::kSrcOver;
    };
    const int base_save_count = canvas->getSaveCount();
    std::vector<DrawState> state_stack;
    DrawState cur;

    for (const auto& cmd : node.canvas_commands) {
      switch (cmd.op) {
        case OP_VCMD_SAVE:
          state_stack.push_back(cur);
          canvas->save();
          break;
        case OP_VCMD_SAVE_LAYER: {
          state_stack.push_back(cur);
          SkPaint lp;
          const double layer_alpha = std::isfinite(cmd.opacity) ? std::clamp(cmd.opacity, 0.0, 1.0) : 1.0;
          lp.setAlphaf(static_cast<float>(layer_alpha));
          lp.setBlendMode(skBlendModeFromOp(cmd.blend_mode));
          canvas->saveLayer(nullptr, &lp);
          cur.opacity = 1.0;
          cur.blend_mode = SkBlendMode::kSrcOver;
          break;
        }
        case OP_VCMD_RESTORE:
          if (!state_stack.empty() && canvas->getSaveCount() > base_save_count) {
            cur = state_stack.back();
            state_stack.pop_back();
            canvas->restore();
          }
          break;
        case OP_VCMD_TRANSFORM: {
          bool all_finite = true;
          for (double v : cmd.matrix) {
            if (!std::isfinite(v)) {
              all_finite = false;
              break;
            }
          }
          if (all_finite) {
            SkMatrix m = SkMatrix::MakeAll(
                static_cast<SkScalar>(cmd.matrix[0]),
                static_cast<SkScalar>(cmd.matrix[2]),
                static_cast<SkScalar>(cmd.matrix[4]),
                static_cast<SkScalar>(cmd.matrix[1]),
                static_cast<SkScalar>(cmd.matrix[3]),
                static_cast<SkScalar>(cmd.matrix[5]),
                0.0f, 0.0f, 1.0f);
            canvas->concat(m);
          }
          break;
        }
        case OP_VCMD_CLIP_PATH: {
          const SkClipOp clip_op = (cmd.clip_flags & OP_CLIP_FLAG_INVERSE)
                                       ? SkClipOp::kDifference
                                       : SkClipOp::kIntersect;
          canvas->clipPath(cmd.path, clip_op, true);
          break;
        }
        case OP_VCMD_SET_OPACITY:
          cur.opacity = std::isfinite(cmd.opacity) ? std::clamp(cmd.opacity, 0.0, 1.0) : 1.0;
          break;
        case OP_VCMD_SET_BLEND_MODE:
          cur.blend_mode = skBlendModeFromOp(cmd.blend_mode);
          break;
        case OP_VCMD_FILL_PATH: {
          if (cmd.path.isEmpty() || cur.opacity <= 0.0 || cmd.color.a <= 0.0) break;
          SkPaint fill_paint;
          fill_paint.setAntiAlias(true);
          fill_paint.setStyle(SkPaint::kFill_Style);
          fill_paint.setColor(cmd.color.toSkColor(cur.opacity));
          fill_paint.setBlendMode(cur.blend_mode);
          canvas->drawPath(cmd.path, fill_paint);
          break;
        }
        case OP_VCMD_FILL_GRADIENT: {
          if (cmd.path.isEmpty() || cur.opacity <= 0.0 || cmd.gradient_stops.empty()) break;
          const auto& g = cmd.gradient_geometry;
          const bool radial = cmd.gradient_kind == OP_GRADIENT_RADIAL;
          // Skia's stops run from the center, so a start radius becomes an offset for the first stop.
          const double inner = radial ? std::max(0.0, g[2]) : 0.0;
          const double outer = radial ? std::max(inner + 1e-6, g[3]) : 1.0;
          std::vector<SkColor> colors;
          std::vector<SkScalar> positions;
          for (const auto& [location, color] : cmd.gradient_stops) {
            colors.push_back(color.toSkColor(cur.opacity));
            positions.push_back(static_cast<SkScalar>((inner + (outer - inner) * location) / outer));
          }
          SkPaint gradient_paint;
          gradient_paint.setAntiAlias(true);
          gradient_paint.setBlendMode(cur.blend_mode);
          const SkPoint pts[2] = {
              SkPoint::Make(static_cast<SkScalar>(g[0]), static_cast<SkScalar>(g[1])),
              SkPoint::Make(static_cast<SkScalar>(g[2]), static_cast<SkScalar>(g[3])),
          };
          const int count = static_cast<int>(colors.size());
          gradient_paint.setShader(
              radial ? SkGradientShader::MakeRadial(pts[0], static_cast<SkScalar>(outer), colors.data(),
                                                    positions.data(), count, SkTileMode::kClamp)
                     : SkGradientShader::MakeLinear(pts, colors.data(), positions.data(), count,
                                                    SkTileMode::kClamp));
          canvas->drawPath(cmd.path, gradient_paint);
          break;
        }
        case OP_VCMD_STROKE_PATH: {
          if (cmd.path.isEmpty() || cur.opacity <= 0.0 || cmd.color.a <= 0.0 ||
              !std::isfinite(cmd.line_width) || cmd.line_width <= 0.0) {
            break;
          }
          SkPaint stroke_paint;
          stroke_paint.setAntiAlias(true);
          stroke_paint.setStyle(SkPaint::kStroke_Style);
          stroke_paint.setStrokeWidth(static_cast<SkScalar>(cmd.line_width));
          stroke_paint.setColor(cmd.color.toSkColor(cur.opacity));
          stroke_paint.setBlendMode(cur.blend_mode);
          stroke_paint.setStrokeMiter(static_cast<SkScalar>(
              std::isfinite(cmd.miter_limit) && cmd.miter_limit > 0.0 ? cmd.miter_limit : 10.0));
          switch (cmd.line_cap) {
            case OP_LINE_CAP_ROUND: stroke_paint.setStrokeCap(SkPaint::kRound_Cap); break;
            case OP_LINE_CAP_SQUARE: stroke_paint.setStrokeCap(SkPaint::kSquare_Cap); break;
            default: stroke_paint.setStrokeCap(SkPaint::kButt_Cap); break;
          }
          switch (cmd.line_join) {
            case OP_LINE_JOIN_ROUND: stroke_paint.setStrokeJoin(SkPaint::kRound_Join); break;
            case OP_LINE_JOIN_BEVEL: stroke_paint.setStrokeJoin(SkPaint::kBevel_Join); break;
            default: stroke_paint.setStrokeJoin(SkPaint::kMiter_Join); break;
          }
          if (!cmd.dashes.empty()) {
            std::vector<SkScalar> intervals;
            intervals.reserve(cmd.dashes.size());
            for (double d : cmd.dashes) {
              intervals.push_back(static_cast<SkScalar>(std::max(0.0, std::isfinite(d) ? d : 0.0)));
            }
            if (intervals.size() % 2 == 1) intervals.push_back(intervals.back());
            auto dash = SkDashPathEffect::Make(intervals, static_cast<SkScalar>(
                std::isfinite(cmd.dash_phase) ? cmd.dash_phase : 0.0));
            if (dash) stroke_paint.setPathEffect(std::move(dash));
          }
          canvas->drawPath(cmd.path, stroke_paint);
          break;
        }
        case OP_VCMD_DRAW_TEXT: {
          if (!font_collection || !unicode || cmd.text.runs.empty() || cur.opacity <= 0.0) break;
          if (!std::isfinite(cmd.rect_x) || !std::isfinite(cmd.rect_y)) break;
          const SkScalar layout_w = (std::isfinite(cmd.rect_w) && cmd.rect_w > 0.0)
                                        ? static_cast<SkScalar>(cmd.rect_w)
                                        : static_cast<SkScalar>(std::max(1.0, node.bounds_w));
          uint64_t op_bits = 0;
          std::memcpy(&op_bits, &cur.opacity, sizeof(op_bits));
          bool is_rtl = false;
          std::string locale;
          resolveTextBiDiAndLocale(node, is_rtl, locale);
          const uint64_t glyph_key =
              (openpeach::hashTextData(cmd.text, layout_w) ^
               (font_generation * 0x9E3779B97F4A7C15ULL) ^
               (op_bits * 0xBF58476D1CE4E5B9ULL) ^
               hashBiDiLocale(is_rtl, locale)) |
              openpeach::kGlyphCacheNamespaceBit;
          auto cached_para = lru_cache.getParagraph(glyph_key);
          if (cached_para) {
            cached_para->paint(canvas, static_cast<SkScalar>(cmd.rect_x), static_cast<SkScalar>(cmd.rect_y));
            break;
          }
          skia::textlayout::ParagraphStyle para_style;
          configureParagraphStyle(para_style, cmd.text, is_rtl);
          auto builder = skia::textlayout::ParagraphBuilder::make(para_style, font_collection, unicode);
          if (!builder) break;
          size_t text_bytes = 0;
          for (const auto& run : cmd.text.runs) {
            skia::textlayout::TextStyle ts;
            configureCalibratedTextStyle(ts, run, cur.opacity, &cmd.text, locale);
            builder->pushStyle(ts);
            builder->addText(run.text.c_str(), run.text.size());
            builder->pop();
            text_bytes += run.text.size();
          }
          std::shared_ptr<skia::textlayout::Paragraph> para(builder->Build().release());
          if (!para) break;
          para->layout(layout_w);
          para->paint(canvas, static_cast<SkScalar>(cmd.rect_x), static_cast<SkScalar>(cmd.rect_y));
          const uint64_t est_bytes = 2048ULL + static_cast<uint64_t>(text_bytes) * 32ULL;
          lru_cache.putParagraph(glyph_key, std::move(para), est_bytes);
          break;
        }
        case OP_VCMD_DRAW_IMAGE: {
          if (cur.opacity <= 0.0) break;
          if (!std::isfinite(cmd.rect_x) || !std::isfinite(cmd.rect_y) ||
              !std::isfinite(cmd.rect_w) || !std::isfinite(cmd.rect_h) ||
              cmd.rect_w <= 0.0 || cmd.rect_h <= 0.0) {
            break;
          }
          sk_sp<SkImage> img = lru_cache.getImage(cmd.image_id);
          if (!img) break;
          const SkRect dst = SkRect::MakeXYWH(
              static_cast<SkScalar>(cmd.rect_x),
              static_cast<SkScalar>(cmd.rect_y),
              static_cast<SkScalar>(cmd.rect_w),
              static_cast<SkScalar>(cmd.rect_h));
          SkPaint img_paint;
          img_paint.setAntiAlias(true);
          img_paint.setAlphaf(static_cast<float>(cur.opacity));
          img_paint.setBlendMode(cur.blend_mode);
          if (cmd.rendering_mode == OP_IMAGE_RENDERING_TEMPLATE ||
              cmd.rendering_mode == OP_IMAGE_RENDERING_HIERARCHICAL ||
              cmd.rendering_mode == OP_IMAGE_RENDERING_PALETTE) {
            img_paint.setColorFilter(
                SkColorFilters::Blend(cmd.color.toSkColor(), SkBlendMode::kSrcIn));
          }
          const SkSamplingOptions sampling(SkFilterMode::kLinear, SkMipmapMode::kNone);
          canvas->drawImageRect(img, dst, sampling, &img_paint);
          break;
        }
        default:
          break;
      }
    }

    canvas->restoreToCount(base_save_count);
  }

  // Draws the local-space content of a layer (shadow, background/gradient, content, and
  // optionally border if leaf). Independent of position/transform/opacity (Invariant 6).
  void drawLayerLocalBody(
      SkCanvas* canvas,
      const openpeach::LayerNode& node,
      bool include_border,
      bool unrounded_clip = false) {
    const SkRect rect = SkRect::MakeXYWH(
        0.0f, 0.0f,
        static_cast<SkScalar>(std::max(0.0, node.bounds_w)),
        static_cast<SkScalar>(std::max(0.0, node.bounds_h)));
    const SkRRect rrect = openpeach::makeLayerRRect(node, rect);

    // 1. Drop shadow (drawn outside masks_to_bounds clip)
    if (node.shadow_opacity > 0.0 && node.shadow_color.a > 0.0 &&
        (node.has_shadow_path || (!rect.isEmpty()))) {
      SkPaint shadow_paint;
      shadow_paint.setAntiAlias(true);
      shadow_paint.setColor(node.shadow_color.toSkColor(node.shadow_opacity));
      if (node.shadow_radius > 0.0) {
        shadow_paint.setMaskFilter(
            SkMaskFilter::MakeBlur(kNormal_SkBlurStyle, static_cast<SkScalar>(node.shadow_radius)));
      }
      canvas->save();
      if (!node.has_shadow_path && node.background_color.a <= 0.0) {
        // A layer without a color casts no shadow within its own outline.
        if (node.corner_radius > 0.0 && node.corner_curve == OP_CORNER_CURVE_CONTINUOUS) {
          canvas->clipPath(
              openpeach::continuousRoundedRect(rect, static_cast<float>(node.corner_radius), node.masked_corners),
              SkClipOp::kDifference, true);
        } else {
          canvas->clipRRect(rrect, SkClipOp::kDifference, true);
        }
      }
      canvas->translate(static_cast<SkScalar>(node.shadow_offset_x),
                        static_cast<SkScalar>(node.shadow_offset_y));
      if (node.has_shadow_path) {
        canvas->drawPath(node.shadow_path, shadow_paint);
      } else if (node.corner_radius > 0.0) {
        canvas->drawRRect(rrect, shadow_paint);
      } else {
        canvas->drawRect(rect, shadow_paint);
      }
      canvas->restore();
    }

    // 2. Background color or Linear Gradient
    if (rect.width() > 0.0f && rect.height() > 0.0f) {
      if (node.gradient.enabled && node.gradient.colors.size() >= 2) {
        SkPaint gp;
        gp.setAntiAlias(true);
        SkPoint pts[2] = {
            SkPoint::Make(static_cast<SkScalar>(node.gradient.x0) * rect.width(),
                          static_cast<SkScalar>(node.gradient.y0) * rect.height()),
            SkPoint::Make(static_cast<SkScalar>(node.gradient.x1) * rect.width(),
                          static_cast<SkScalar>(node.gradient.y1) * rect.height()),
        };
        const SkScalar* pos_ptr =
            (node.gradient.positions.size() == node.gradient.colors.size())
                ? node.gradient.positions.data()
                : nullptr;
        gp.setShader(SkGradientShader::MakeLinear(
            pts,
            node.gradient.colors.data(),
            pos_ptr,
            static_cast<int>(node.gradient.colors.size()),
            SkTileMode::kClamp));
        if (!unrounded_clip && node.corner_radius > 0.0) {
          canvas->drawRRect(rrect, gp);
        } else {
          canvas->drawRect(rect, gp);
        }
      } else if (node.background_color.a > 0.0) {
        SkPaint bg;
        bg.setAntiAlias(true);
        bg.setColor(node.background_color.toSkColor());
        if (!unrounded_clip && node.corner_radius > 0.0) {
          canvas->drawRRect(rrect, bg);
        } else {
          canvas->drawRect(rect, bg);
        }
      }
    }

    // 3. Content (clipped if masks_to_bounds)
    const bool has_content = (node.content_kind != OP_CONTENT_NONE);
    if (has_content) {
      canvas->save();
      if (node.masks_to_bounds && rect.width() > 0.0f && rect.height() > 0.0f) {
        if (!unrounded_clip && node.corner_radius > 0.0) {
          canvas->clipRRect(rrect, true);
        } else {
          canvas->clipRect(rect, !unrounded_clip);
        }
      }
      if (node.content_kind == OP_CONTENT_TEXT) {
        drawTextContent(canvas, node);
      } else if (node.content_kind == OP_CONTENT_IMAGE) {
        drawImageContent(canvas, node, rect);
      } else if (node.content_kind == OP_CONTENT_PATH || node.content_kind == OP_CONTENT_VECTOR) {
        drawShapesContent(canvas, node);
      } else if (node.content_kind == OP_CONTENT_CANVAS) {
        drawCanvasContent(canvas, node);
      }
      canvas->restore();
    }

    // 4. Border (when included in local picture for leaf layers)
    if (include_border && node.border_width > 0.0 && node.border_color.a > 0.0 &&
        rect.width() > 0.0f && rect.height() > 0.0f) {
      SkPaint border_paint;
      border_paint.setAntiAlias(true);
      border_paint.setStyle(SkPaint::kStroke_Style);
      border_paint.setStrokeWidth(static_cast<SkScalar>(node.border_width));
      border_paint.setColor(node.border_color.toSkColor());
      if (node.corner_radius > 0.0) {
        canvas->drawRRect(rrect, border_paint);
      } else {
        canvas->drawRect(rect, border_paint);
      }
    }
  }

  bool ensureCpuBlurScratchSurfaces(int req_w, int req_h) {
    if (req_w <= 0 || req_h <= 0) return false;
    auto ensureOne = [&](sk_sp<SkSurface>& surf) -> bool {
      if (surf && surf->width() >= req_w && surf->height() >= req_h) {
        return true;
      }
      const int alloc_w = std::max(req_w, surf ? surf->width() : 0);
      const int alloc_h = std::max(req_h, surf ? surf->height() : 0);
      SkImageInfo info = SkImageInfo::Make(
          alloc_w,
          alloc_h,
          kRGBA_8888_SkColorType,
          kPremul_SkAlphaType,
          SkColorSpace::MakeSRGB());
      SkSurfaceProps props(0, kUnknown_SkPixelGeometry);
      surf = SkSurfaces::Raster(info, &props);
      return surf != nullptr;
    };
    return ensureOne(cpu_blur_scratch_a) && ensureOne(cpu_blur_scratch_b);
  }

  // Fast downsampled CPU backdrop blur for large physical sigma (>= 6 px).
  // Reads the exact Invariant-2 src_rect (glass world_bounds + 3*sigma pad, clamped to viewport)
  // directly from the persistent raster surface via peekPixels(), downsamples into a reusable
  // scratch surface, applies separable SkImageFilters::Blur at reduced resolution, and upsamples
  // bilinearly inside the active clip. Because src_rect depends only on glass bounds & viewport
  // (never dirty_clip), dirty-rect and full-repaint outputs remain 0.0% bit-exact.
  bool drawCpuDownsampledBackdropBlur(
      SkCanvas* canvas,
      const openpeach::LayerNode& node,
      const openpeach::FrameLayerRecord& rec,
      bool on_root_surface) {
    if (!on_root_surface || !backend || backend->kind() != OP_COMP_BACKEND_CPU || !surface) {
      return false;
    }
    if (rec.world_bounds.isEmpty() || node.backdrop_blur_sigma <= 0.0) {
      return false;
    }

    float m[16];
    rec.world_matrix.getColMajor(m);
    const float max_scale = std::max(std::hypot(m[0], m[1]), std::hypot(m[4], m[5]));
    const double sigma_dev = node.backdrop_blur_sigma * static_cast<double>(max_scale);
    if (sigma_dev < 6.0) {
      return false;
    }

    const int32_t pad = static_cast<int32_t>(std::ceil(3.0 * sigma_dev)) + 2;
    const SkIRect viewport_rect = SkIRect::MakeWH(
        static_cast<int32_t>(width), static_cast<int32_t>(height));
    SkIRect src_rect = rec.world_bounds.makeOutset(pad, pad);
    if (!src_rect.intersect(viewport_rect) || src_rect.isEmpty()) {
      return false;
    }

    SkPixmap full_pm;
    if (!surface->peekPixels(&full_pm)) return false;
    SkPixmap sub_pm;
    if (!full_pm.extractSubset(&sub_pm, src_rect)) return false;
    sk_sp<SkImage> src_img = SkImages::RasterFromPixmap(sub_pm, nullptr, nullptr);
    if (!src_img) return false;

    const float ds = (sigma_dev >= 32.0) ? 0.25f : ((sigma_dev >= 12.0) ? 0.375f : 0.5f);
    const int ds_w = std::max(1, static_cast<int>(std::ceil(static_cast<float>(src_rect.width()) * ds)));
    const int ds_h = std::max(1, static_cast<int>(std::ceil(static_cast<float>(src_rect.height()) * ds)));
    if (!ensureCpuBlurScratchSurfaces(ds_w, ds_h)) {
      return false;
    }

    const float sx = static_cast<float>(ds_w) / static_cast<float>(src_rect.width());
    const float sy = static_cast<float>(ds_h) / static_cast<float>(src_rect.height());
    const SkIRect ds_irect = SkIRect::MakeWH(ds_w, ds_h);
    const SkRect ds_rect = SkRect::Make(ds_irect);
    const SkSamplingOptions linear_sampling(SkFilterMode::kLinear, SkMipmapMode::kNone);

    // Step 1: Downsample src_rect -> cpu_blur_scratch_a
    {
      SkCanvas* ca = cpu_blur_scratch_a->getCanvas();
      ca->save();
      ca->clipIRect(ds_irect);
      SkPaint copy_paint;
      copy_paint.setBlendMode(SkBlendMode::kSrc);
      ca->drawImageRect(src_img, ds_rect, linear_sampling, &copy_paint);
      ca->restore();
    }

    // Step 2: Separable Gaussian blur on tiny downsampled image -> cpu_blur_scratch_b
    SkPixmap a_pm, a_sub;
    if (!cpu_blur_scratch_a->peekPixels(&a_pm) || !a_pm.extractSubset(&a_sub, ds_irect)) {
      return false;
    }
    sk_sp<SkImage> ds_img = SkImages::RasterFromPixmap(a_sub, nullptr, nullptr);
    if (!ds_img) return false;

    {
      SkCanvas* cb = cpu_blur_scratch_b->getCanvas();
      cb->save();
      cb->clipIRect(ds_irect);
      SkPaint blur_paint;
      blur_paint.setBlendMode(SkBlendMode::kSrc);
      blur_paint.setImageFilter(SkImageFilters::Blur(
          static_cast<SkScalar>(sigma_dev * sx),
          static_cast<SkScalar>(sigma_dev * sy),
          SkTileMode::kClamp,
          nullptr));
      cb->drawImage(ds_img, 0.0f, 0.0f, linear_sampling, &blur_paint);
      cb->restore();
    }

    // Step 3: Bilinearly upsample blurred backdrop into clipped glass region on main canvas
    SkPixmap b_pm, b_sub;
    if (!cpu_blur_scratch_b->peekPixels(&b_pm) || !b_pm.extractSubset(&b_sub, ds_irect)) {
      return false;
    }
    sk_sp<SkImage> blurred_img = SkImages::RasterFromPixmap(b_sub, nullptr, nullptr);
    if (!blurred_img) return false;

    canvas->save();
    canvas->resetMatrix();
    SkPaint up_paint;
    up_paint.setAntiAlias(true);
    const bool is_colored_tint =
        node.backdrop_tint.a > 0.0 &&
        (std::max({node.backdrop_tint.r, node.backdrop_tint.g, node.backdrop_tint.b}) -
         std::min({node.backdrop_tint.r, node.backdrop_tint.g, node.backdrop_tint.b})) > 0.15;
    const float sat_amount =
        (std::isfinite(node.glass_specular_opacity) && node.glass_specular_opacity >= 0.35 &&
         !is_colored_tint)
            ? 1.8f
            : ((!std::isfinite(node.glass_specular_opacity) || node.glass_specular_opacity <= 0.0) &&
                       node.backdrop_blur_sigma >= 20.0
                   ? 1.5f
                   : 1.0f);
    if (sat_amount > 1.001f) {
      up_paint.setColorFilter(openpeach::cachedSaturationColorFilter(sat_amount));
    }
    canvas->drawImageRect(blurred_img, SkRect::Make(src_rect), linear_sampling, &up_paint);
    canvas->restore();
    return true;
  }

  std::vector<openpeach::GlassEdge> glass_edges, glass_shadows;

  // The kind of surface a layer lays under what is painted after it, or `under` where it lays none.
  static openpeach::TextSurface textSurfaceAfter(const openpeach::LayerNode& node, openpeach::TextSurface under) {
    if (node.backdrop_blur_sigma > 0.0 || node.glass_specular_opacity > 0.0) {
      return node.backdrop_tint.a > 0.0
                 ? openpeach::textSurfaceOf(node.backdrop_tint.a, node.glass_specular_opacity > 0.0) : under;
    }
    return node.background_color.a >= 0.95 ? openpeach::TextSurface::kNone : under;
  }

  // The surface a child lays under its later siblings if it covers its parent, as a background does.
  openpeach::TextSurface textSurfaceBehindSiblings(
      uint32_t child, const openpeach::LayerNode& parent, openpeach::TextSurface under) {
    for (auto it = layers.find(child); it != layers.end(); it = layers.find(it->second.children.front())) {
      const openpeach::LayerNode& view = it->second;
      if (view.backdrop_blur_sigma > 0.0 || view.glass_specular_opacity > 0.0) {
        const bool covers = view.bounds_w >= parent.bounds_w * 0.9 && view.bounds_h >= parent.bounds_h * 0.9;
        return covers ? textSurfaceAfter(view, under) : under;
      }
      if (view.children.size() != 1) break;
    }
    return under;
  }

  // Blends a text layer whose runs all have the secondary color; anything else on the layer would be blended too.
  static sk_sp<SkBlender> secondaryTextBlender(const openpeach::LayerNode& node, openpeach::TextSurface surface) {
    if (node.content_kind != OP_CONTENT_TEXT || node.text_content.runs.empty() || node.background_color.a > 0.0 ||
        node.border_width > 0.0 || node.shadow_opacity > 0.0) {
      return nullptr;
    }
    const openpeach::Rgba& color = node.text_content.runs.front().foreground;
    for (const auto& run : node.text_content.runs) if (!(run.foreground == color)) return nullptr;
    return openpeach::secondaryTextBlender(surface, {color.r, color.g, color.b, color.a});
  }

  void drawLayerRecursive(
      SkCanvas* canvas,
      uint32_t layer_id,
      const SkIRect& dirty_clip,
      const std::unordered_map<uint32_t, openpeach::FrameLayerRecord>& frame_records,
      bool on_root_surface = true,
      openpeach::TextSurface text_surface = openpeach::TextSurface::kNone) {
    // Cull entire subtree if not visible in viewport or doesn't intersect the dirty rect
    auto rit = frame_records.find(layer_id);
    if (rit == frame_records.end() ||
        !SkIRect::Intersects(rit->second.subtree_world_bounds, dirty_clip)) {
      return;
    }

    openpeach::LayerNode* node_ptr = rit->second.node_ptr;
    if (!node_ptr) {
      node_ptr = findEffectiveLayerMut(layer_id);
      if (!node_ptr) return;
    }
    openpeach::LayerNode& node = *node_ptr;
    if (node.hidden || node.opacity <= 0.0) return;

    canvas->save();

    const SkScalar tx = static_cast<SkScalar>(node.pos_x - node.anchor_x * node.bounds_w);
    const SkScalar ty = static_cast<SkScalar>(node.pos_y - node.anchor_y * node.bounds_h);
    canvas->translate(tx, ty);

    const SkScalar ax = static_cast<SkScalar>(node.anchor_x * node.bounds_w);
    const SkScalar ay = static_cast<SkScalar>(node.anchor_y * node.bounds_h);
    if (!openpeach::isIdentityArray(node.transform)) {
      canvas->translate(ax, ay);
      canvas->concat(openpeach::arrayToSkM44(node.transform));
      canvas->translate(-ax, -ay);
    }

    const SkRect rect = SkRect::MakeXYWH(
        0.0f, 0.0f,
        static_cast<SkScalar>(std::max(0.0, node.bounds_w)),
        static_cast<SkScalar>(std::max(0.0, node.bounds_h)));
    const SkRRect rrect = openpeach::makeLayerRRect(node, rect);

    const bool use_alpha_layer = node.opacity < 0.999;
    const bool use_mask_layer =
        (node.mask_layer != 0 && layers.find(node.mask_layer) != layers.end());

    if (use_alpha_layer) {
      SkPaint layer_paint;
      layer_paint.setAlphaf(static_cast<float>(std::clamp(node.opacity, 0.0, 1.0)));
      canvas->saveLayer(nullptr, &layer_paint);
    }

    if (use_mask_layer) {
      canvas->saveLayer(nullptr, nullptr);
    }

    const bool child_on_root_surface = on_root_surface && !use_alpha_layer && !use_mask_layer;
    const bool self_intersects_dirty =
        SkIRect::Intersects(rit->second.world_bounds, dirty_clip);

    // Liquid Glass / backdropFilter blur + tint + specular sheen + 0.75px rim highlight
    const bool has_backdrop_blur =
        std::isfinite(node.backdrop_blur_sigma) && node.backdrop_blur_sigma > 0.0;
    const bool has_backdrop_tint = node.backdrop_tint.a > 0.0;
    const bool has_glass_specular =
        std::isfinite(node.glass_specular_opacity) && node.glass_specular_opacity > 0.0;
    const std::optional<openpeach::BackdropMaterial> material =
        self_intersects_dirty ? openpeach::measuredBackdrop(node) : std::nullopt;
    bool painted_material = false;
    if (material) {
      const openpeach::BackdropShape shape{
          rect, rrect,
          std::min({static_cast<float>(std::max(0.0, node.corner_radius)), rect.width() * 0.5f, rect.height() * 0.5f}),
          static_cast<float>(node.backdrop_blur_sigma),
          node.corner_radius > 0.0 && node.corner_curve == OP_CORNER_CURVE_CONTINUOUS, node.masked_corners};
      SkPixmap pixels;
      painted_material =
          (child_on_root_surface && backend && backend->kind() == OP_COMP_BACKEND_CPU && surface && surface->peekPixels(&pixels) &&
           openpeach::paintBackdropMaterialRaster(canvas, pixels, *material, shape, glass_edges, glass_shadows)) ||
          openpeach::paintBackdropMaterial(canvas, *material, shape, &glass_shadows);
    }
    if (self_intersects_dirty && !painted_material &&
        (has_backdrop_blur || has_backdrop_tint || has_glass_specular) &&
        rect.width() > 0.0f && rect.height() > 0.0f) {
      const bool glass_cache_valid =
          node.cached_glass_version == node.local_content_version &&
          node.cached_glass_w == node.bounds_w &&
          node.cached_glass_h == node.bounds_h;
      if (!glass_cache_valid) {
        node.cached_backdrop_filter.reset();
        node.cached_glass_sheen.reset();
        node.cached_glass_rim.reset();
        node.cached_glass_outer.reset();
        node.cached_glass_version = node.local_content_version;
        node.cached_glass_w = node.bounds_w;
        node.cached_glass_h = node.bounds_h;
      }

      canvas->save();
      if (node.corner_radius > 0.0) {
        canvas->clipRRect(rrect, true);
      } else {
        canvas->clipRect(rect, true);
      }
      const bool is_colored_tint =
          has_backdrop_tint &&
          (std::max({node.backdrop_tint.r, node.backdrop_tint.g, node.backdrop_tint.b}) -
               std::min({node.backdrop_tint.r, node.backdrop_tint.g, node.backdrop_tint.b}) >
           0.15);
      const bool is_light_glass_tint =
          !is_colored_tint && has_backdrop_tint &&
          node.backdrop_tint.r > 0.9 && node.backdrop_tint.g > 0.9 &&
          node.backdrop_tint.b > 0.9 && node.backdrop_tint.a >= 0.4;
      const bool is_clear_glass =
          has_glass_specular && node.glass_specular_opacity <= 0.32 &&
          (!has_backdrop_tint || node.backdrop_tint.a < 0.25);
      if (has_backdrop_blur) {
        if (!drawCpuDownsampledBackdropBlur(canvas, node, rit->second, child_on_root_surface)) {
          if (!node.cached_backdrop_filter) {
            sk_sp<SkImageFilter> blur = SkImageFilters::Blur(
                static_cast<SkScalar>(node.backdrop_blur_sigma),
                static_cast<SkScalar>(node.backdrop_blur_sigma),
                SkTileMode::kClamp,
                nullptr);
            sk_sp<SkImageFilter> backdrop_filter = blur;
            const float sat_amount =
                (has_glass_specular && node.glass_specular_opacity >= 0.35 && !is_colored_tint)
                    ? 1.8f
                    : ((!has_glass_specular && node.backdrop_blur_sigma >= 20.0) ? 1.5f : 1.0f);
            if (sat_amount > 1.001f) {
              sk_sp<SkColorFilter> sat_cf = openpeach::cachedSaturationColorFilter(sat_amount);
              if (sat_cf) {
                backdrop_filter = SkImageFilters::ColorFilter(std::move(sat_cf), std::move(blur));
              }
            }
            node.cached_backdrop_filter = std::move(backdrop_filter);
          }
          SkCanvas::SaveLayerRec slr(&rect, nullptr, node.cached_backdrop_filter.get(), 0);
          canvas->saveLayer(slr);
          canvas->restore();
        }
      }

      if (has_backdrop_tint) {
        SkPaint tint_paint;
        tint_paint.setAntiAlias(true);
        tint_paint.setStyle(SkPaint::kFill_Style);
        tint_paint.setColor(node.backdrop_tint.toSkColor());
        const bool is_clear_white_glass =
            is_clear_glass &&
            node.backdrop_tint.r >= 0.98 &&
            node.backdrop_tint.g >= 0.98 &&
            node.backdrop_tint.b >= 0.98;
        if (is_clear_white_glass) {
          tint_paint.setBlendMode(SkBlendMode::kPlus);
        }
        if (node.corner_radius > 0.0) {
          canvas->drawRRect(rrect, tint_paint);
        } else {
          canvas->drawRect(rect, tint_paint);
        }
      }

      if (has_glass_specular) {
        if (!node.cached_glass_sheen) {
          const float raw_spec =
              static_cast<float>(std::clamp(node.glass_specular_opacity, 0.0, 1.0));
          const float edge_top = is_light_glass_tint
              ? 0.13f
              : is_clear_glass
                  ? std::clamp(raw_spec * 0.38f, 0.0f, 0.45f)
                  : is_colored_tint
                      ? std::clamp(raw_spec * 0.36f, 0.0f, 0.45f)
                      : std::clamp(raw_spec * 0.42f, 0.0f, 0.45f);
          const float inner_top =
              is_light_glass_tint ? 0.05f : std::clamp(raw_spec * 0.08f, 0.0f, 0.15f);
          const float inner_bot =
              is_light_glass_tint ? 0.05f : std::clamp(raw_spec * 0.04f, 0.0f, 0.15f);
          const float edge_bot = is_light_glass_tint
              ? 0.13f
              : is_clear_glass
                  ? std::clamp(raw_spec * 0.38f, 0.0f, 0.45f)
                  : is_colored_tint
                      ? std::clamp(raw_spec * 0.34f, 0.0f, 0.45f)
                      : std::clamp(raw_spec * 0.35f, 0.0f, 0.45f);
          const SkScalar top_stop = is_light_glass_tint
              ? std::min(0.12f, 1.6f / std::max(1.0f, rect.height()))
              : std::min(0.16f, 3.0f / std::max(1.0f, rect.height()));
          const SkScalar bot_stop = 1.0f - top_stop;
          const SkPoint pts[2] = {
              SkPoint::Make(0.0f, 0.0f),
              SkPoint::Make(0.0f, rect.height()),
          };
          const SkColor4f sheen_colors[5] = {
              SkColor4f{edge_top, edge_top, edge_top, 1.0f},
              SkColor4f{inner_top, inner_top, inner_top, 1.0f},
              SkColor4f{0.0f, 0.0f, 0.0f, 1.0f},
              SkColor4f{inner_bot, inner_bot, inner_bot, 1.0f},
              SkColor4f{edge_bot, edge_bot, edge_bot, 1.0f},
          };
          const SkScalar sheen_pos[5] = {0.0f, top_stop, 0.45f, bot_stop, 1.0f};
          node.cached_glass_sheen = SkGradientShader::MakeLinear(
              pts, sheen_colors, openpeach::srgbColorSpace(), sheen_pos, 5, SkTileMode::kClamp);
        }
        if (node.cached_glass_sheen) {
          SkPaint sheen_paint;
          sheen_paint.setAntiAlias(true);
          sheen_paint.setStyle(SkPaint::kFill_Style);
          sheen_paint.setShader(node.cached_glass_sheen);
          sheen_paint.setBlendMode(SkBlendMode::kColorDodge);
          if (node.corner_radius > 0.0) {
            canvas->drawRRect(rrect, sheen_paint);
          } else {
            canvas->drawRect(rect, sheen_paint);
          }
        }
      }

      if (has_glass_specular) {
        const SkScalar rim_w = (node.border_width > 0.0)
            ? static_cast<SkScalar>(node.border_width)
            : (is_clear_glass ? 0.62f : 0.75f);
        const SkScalar inset = rim_w * 0.5f;
        const SkRect rim_rect = SkRect::MakeLTRB(
            inset,
            inset,
            std::max(inset, rect.width() - inset),
            std::max(inset, rect.height() - inset));
        SkPaint rim_paint;
        rim_paint.setAntiAlias(true);
        rim_paint.setStyle(SkPaint::kStroke_Style);
        rim_paint.setStrokeWidth(rim_w);
        if (node.border_color.a > 0.0) {
          rim_paint.setColor(node.border_color.toSkColor());
        } else {
          if (!node.cached_glass_rim) {
            const float rim_dodge = is_clear_glass
                ? 0.52f
                : is_light_glass_tint
                    ? 0.06f
                    : is_colored_tint
                        ? 0.14f
                        : (node.glass_specular_opacity >= 0.35 ? 0.16f : 0.08f);
            const float clamped_r = static_cast<float>(
                std::min(std::max(0.0, node.corner_radius),
                         std::min(static_cast<double>(rect.width()), static_cast<double>(rect.height())) * 0.5));
            const SkScalar edge_band = is_clear_glass
                ? std::clamp(
                      (std::max(clamped_r, 12.0f) * 0.45f) / std::max(1.0f, rect.height()),
                      0.06f,
                      0.28f)
                : std::clamp(
                      (std::max(clamped_r, 12.0f) * 0.35f) / std::max(1.0f, rect.height()),
                      0.03f,
                      0.22f);
            const SkPoint rim_pts[2] = {
                SkPoint::Make(0.0f, 0.0f),
                SkPoint::Make(0.0f, rect.height()),
            };
            const SkColor4f rim_colors[4] = {
                SkColor4f{rim_dodge, rim_dodge, rim_dodge, 1.0f},
                SkColor4f{0.0f, 0.0f, 0.0f, 0.0f},
                SkColor4f{0.0f, 0.0f, 0.0f, 0.0f},
                SkColor4f{rim_dodge, rim_dodge, rim_dodge, 1.0f},
            };
            const SkScalar rim_pos[4] = {0.0f, edge_band, 1.0f - edge_band, 1.0f};
            node.cached_glass_rim = SkGradientShader::MakeLinear(
                rim_pts, rim_colors, openpeach::srgbColorSpace(), rim_pos, 4, SkTileMode::kClamp);
          }
          if (node.cached_glass_rim) {
            rim_paint.setShader(node.cached_glass_rim);
          }
          rim_paint.setBlendMode(SkBlendMode::kColorDodge);
        }
        if (node.corner_radius > 0.0) {
          SkRRect rim_rrect = rrect;
          rim_rrect.inset(inset, inset);
          canvas->drawRRect(rim_rrect, rim_paint);
        } else {
          canvas->drawRect(rim_rect, rim_paint);
        }
      }
      canvas->restore();

      // Subtle outer dark contact rim along Liquid Glass edges (outside clip, fading on top/bottom)
      if (has_glass_specular && !is_light_glass_tint && node.corner_radius > 0.0) {
        const SkScalar outer_w = 0.67f;
        const SkScalar outset = outer_w * 0.5f;
        SkPaint outer_paint;
        outer_paint.setAntiAlias(true);
        outer_paint.setStyle(SkPaint::kStroke_Style);
        outer_paint.setStrokeWidth(outer_w);
        if (!node.cached_glass_outer) {
          const SkPoint outer_pts[2] = {
              SkPoint::Make(0.0f, 0.0f),
              SkPoint::Make(0.0f, rect.height()),
          };
          const SkColor4f outer_colors[4] = {
              SkColor4f{0.0f, 0.0f, 0.0f, 0.0f},
              SkColor4f{0.0f, 0.0f, 0.0f, 0.58f},
              SkColor4f{0.0f, 0.0f, 0.0f, 0.58f},
              SkColor4f{0.0f, 0.0f, 0.0f, 0.0f},
          };
          const SkScalar outer_pos[4] = {0.0f, 0.18f, 0.82f, 1.0f};
          node.cached_glass_outer = SkGradientShader::MakeLinear(
              outer_pts, outer_colors, openpeach::srgbColorSpace(), outer_pos, 4, SkTileMode::kClamp);
        }
        if (node.cached_glass_outer) {
          outer_paint.setShader(node.cached_glass_outer);
        }
        canvas->save();
        canvas->clipRRect(rrect, SkClipOp::kDifference, true);
        SkRRect outer_rrect = rrect;
        outer_rrect.outset(outset, outset);
        canvas->drawRRect(outer_rrect, outer_paint);
        canvas->restore();
      }
      if (!glass_cache_valid && !presented_layers.empty()) {
        auto mit = layers.find(layer_id);
        if (mit != layers.end() && &mit->second != node_ptr &&
            mit->second.local_content_version == node.local_content_version &&
            mit->second.bounds_w == node.bounds_w &&
            mit->second.bounds_h == node.bounds_h) {
          mit->second.cached_glass_version = node.cached_glass_version;
          mit->second.cached_glass_w = node.cached_glass_w;
          mit->second.cached_glass_h = node.cached_glass_h;
          mit->second.cached_backdrop_filter = node.cached_backdrop_filter;
          mit->second.cached_glass_sheen = node.cached_glass_sheen;
          mit->second.cached_glass_rim = node.cached_glass_rim;
          mit->second.cached_glass_outer = node.cached_glass_outer;
        }
      }
    }

    // Invariant 6: Local-space SkPicture caching (transform/opacity independent)
    const bool is_leaf = node.children.empty();
    const bool isolate_rounded_clip =
        !is_leaf &&
        node.masks_to_bounds &&
        node.corner_radius > 0.0 &&
        rect.width() > 0.0f &&
        rect.height() > 0.0f &&
        !use_mask_layer &&
        !has_backdrop_blur &&
        !has_backdrop_tint &&
        !has_glass_specular &&
        node.shadow_opacity <= 0.0 &&
        node.border_width <= 0.0;
    if (isolate_rounded_clip) {
      canvas->saveLayer(&rect, nullptr);
    }
    const bool can_use_picture = (node.backdrop_blur_sigma <= 0.0) && !use_mask_layer && !isolate_rounded_clip;
    if (self_intersects_dirty) {
      const sk_sp<SkBlender> text_blender = secondaryTextBlender(node, text_surface);
      if (text_blender) {
        SkPaint text_paint;
        text_paint.setBlender(text_blender);
        const SkRect text_bounds = openpeach::computeLocalVisualBounds(node);
        canvas->saveLayer(&text_bounds, &text_paint);
      }
      if (can_use_picture) {
        uint64_t cur_img_gen = 0;
        if (node.content_kind == OP_CONTENT_IMAGE) {
          auto git = image_generations.find(node.image_content.image_id);
          if (git != image_generations.end()) cur_img_gen = git->second;
        }
        const uint64_t expected_ver =
            (node.local_content_version << 1) | (is_leaf ? 1ULL : 0ULL);
        if (node.cached_picture &&
            node.cached_picture_version == expected_ver &&
            node.cached_picture_image_gen == cur_img_gen) {
          stats.picture_cache_hits += 1;
          canvas->drawPicture(node.cached_picture);
        } else {
          stats.picture_cache_misses += 1;
          SkPictureRecorder recorder;
          const SkRect local_bounds = openpeach::computeLocalVisualBounds(node);
          SkCanvas* rec_canvas = recorder.beginRecording(local_bounds);
          drawLayerLocalBody(rec_canvas, node, is_leaf);
          node.cached_picture = recorder.finishRecordingAsPicture();
          node.cached_picture_version = expected_ver;
          node.cached_picture_image_gen = cur_img_gen;
          if (!presented_layers.empty()) {
            auto mit = layers.find(layer_id);
            if (mit != layers.end() && &mit->second != node_ptr &&
                mit->second.local_content_version == node.local_content_version) {
              mit->second.cached_picture = node.cached_picture;
              mit->second.cached_picture_version = expected_ver;
              mit->second.cached_picture_image_gen = cur_img_gen;
            }
          }
          if (node.cached_picture) {
            canvas->drawPicture(node.cached_picture);
          }
        }
      } else {
        drawLayerLocalBody(canvas, node, is_leaf, isolate_rounded_clip);
      }
      if (text_blender) canvas->restore();
    }

    // Children (with masks_to_bounds, sublayer_transform, and bounds origin scroll offset)
    if (!is_leaf) {
      canvas->save();
      if (node.masks_to_bounds && rect.width() > 0.0f && rect.height() > 0.0f) {
        if (isolate_rounded_clip) {
          canvas->clipRect(rect, false);
        } else if (node.corner_radius > 0.0) {
          canvas->clipRRect(rrect, true);
        } else {
          canvas->clipRect(rect, true);
        }
      }
      if (!openpeach::isIdentityArray(node.sublayer_transform)) {
        canvas->translate(ax, ay);
        canvas->concat(openpeach::arrayToSkM44(node.sublayer_transform));
        canvas->translate(-ax, -ay);
      }
      if (node.bounds_x != 0.0 || node.bounds_y != 0.0) {
        canvas->translate(static_cast<SkScalar>(-node.bounds_x),
                          static_cast<SkScalar>(-node.bounds_y));
      }
      const auto& sorted_children = getSortedChildren(node);
      openpeach::TextSurface behind = textSurfaceAfter(node, text_surface);
      const bool child_root = child_on_root_surface && !isolate_rounded_clip;
      for (uint32_t child_id : sorted_children) {
        drawLayerRecursive(canvas, child_id, dirty_clip, frame_records, child_root, behind);
        behind = textSurfaceBehindSiblings(child_id, node, behind);
      }
      canvas->restore();

      if (isolate_rounded_clip) {
        // Apply single-pass AA rounded alpha mask over the isolated background+children layer
        // to avoid double-AA color fringing along curved corners.
        SkPaint mask_layer_paint;
        mask_layer_paint.setBlendMode(SkBlendMode::kDstIn);
        SkPaint mask_fill_paint;
        mask_fill_paint.setAntiAlias(true);
        mask_fill_paint.setStyle(SkPaint::kFill_Style);
        mask_fill_paint.setColor(SK_ColorWHITE);
        canvas->saveLayer(&rect, &mask_layer_paint);
        if (node.corner_curve == OP_CORNER_CURVE_CONTINUOUS) {
          canvas->drawPath(
              openpeach::continuousRoundedRect(
                  rect, static_cast<float>(node.corner_radius), node.masked_corners),
              mask_fill_paint);
        } else {
          canvas->drawRRect(rrect, mask_fill_paint);
        }
        canvas->restore();
        canvas->restore();
      }

      // Draw border above children for non-leaf layers
      if (self_intersects_dirty && node.border_width > 0.0 && node.border_color.a > 0.0 &&
          rect.width() > 0.0f && rect.height() > 0.0f) {
        SkPaint border_paint;
        border_paint.setAntiAlias(true);
        border_paint.setStyle(SkPaint::kStroke_Style);
        border_paint.setStrokeWidth(static_cast<SkScalar>(node.border_width));
        border_paint.setColor(node.border_color.toSkColor());
        if (node.corner_radius > 0.0) {
          canvas->drawRRect(rrect, border_paint);
        } else {
          canvas->drawRect(rect, border_paint);
        }
      }
    }

    // Apply mask_layer via kDstIn alpha compositing
    if (use_mask_layer) {
      SkPaint mask_paint;
      mask_paint.setBlendMode(SkBlendMode::kDstIn);
      canvas->saveLayer(nullptr, &mask_paint);
      auto mit = layers.find(node.mask_layer);
      if (mit != layers.end()) {
        const auto& mnode = mit->second;
        canvas->save();
        canvas->concat(openpeach::computeLocalLayerMatrix(mnode));
        drawLayerLocalBody(canvas, mnode, true);
        canvas->restore();
      }
      canvas->restore();
      canvas->restore();
    }

    if (use_alpha_layer) {
      canvas->restore();
    }
    canvas->restore();
  }

  int32_t renderFrame(double frame_time_sec, uint32_t flags) {
    if (!surface || !backend) return OP_COMP_ERR_RENDER_FAILED;
    if (!std::isfinite(frame_time_sec)) return OP_COMP_ERR_INVALID_ARG;

    const auto start = openpeach::Clock::now();
    SkCanvas* canvas = surface->getCanvas();
    if (!canvas) return OP_COMP_ERR_RENDER_FAILED;

    const SkIRect viewport_rect = SkIRect::MakeWH(
        static_cast<int32_t>(width), static_cast<int32_t>(height));
    const SkM44 root_world = SkM44::Scale(
        static_cast<SkScalar>(scale), static_cast<SkScalar>(scale), 1.0f);

    // 0. Poll lock-free SharedArrayBuffer & evaluate OPCM animations at frame_time_sec
    evaluateAllPresentations(frame_time_sec);

    const bool force_full =
        !has_rendered_once || ((flags & OP_COMP_FLAG_FORCE_FULL_REPAINT) != 0);

    // Idle fast path: no commits/mutations, no animations/SAB bindings, and not forced repaint
    if (!scene_dirty && !force_full && layer_animations.empty() &&
        layer_sv_bindings.empty() && presented_layers.empty()) {
      const auto end = openpeach::Clock::now();
      stats.frame_count += 1;
      stats.dirty_rect_count = 0u;
      stats.dirty_pixel_area = 0ULL;
      stats.dirty_area_ratio = 0.0;
      stats.last_frame_ms = openpeach::elapsedMs(start, end);
      stats.last_frame_time_sec = frame_time_sec;
      syncCacheStats();
      return OP_COMP_OK;
    }

    // 1. Collect current frame world bounds & metadata (Invariants 1 & 3)
    curr_frame_records.clear();
    curr_blur_record_ids.clear();
    curr_rrect_record_ids.clear();
    auto& curr_records = curr_frame_records;
    const float root_scale = static_cast<float>(scale);
    const bool root_2d_aligned = root_scale > 0.0f;
    if (root_layer_id != 0 && layers.find(root_layer_id) != layers.end()) {
      collectFrameRecordsRecursive(
          root_layer_id, 0, root_world, viewport_rect, curr_records,
          root_2d_aligned, root_scale, root_scale, 0.0f, 0.0f);
    } else {
      uint32_t idx = 0;
      for (const auto& kv : layers) {
        if (kv.second.parent_id == 0) {
          collectFrameRecordsRecursive(
              kv.first, idx++, root_world, viewport_rect, curr_records,
              root_2d_aligned, root_scale, root_scale, 0.0f, 0.0f);
        }
      }
    }

    // 2. Compute 6-invariant dirty union
    SkIRect dirty_union = SkIRect::MakeEmpty();

    if (force_full) {
      dirty_union = viewport_rect;
    } else {
      // Invariant 4: deleted / hidden layers dirty their previous world bounds
      for (const auto& kv : prev_frame_records) {
        if (curr_records.find(kv.first) == curr_records.end()) {
          dirty_union.join(kv.second.world_bounds);
        }
      }

      // Added, mutated, reparented, or z-reordered layers dirty old + new world bounds
      for (const auto& kv : curr_records) {
        const auto& curr = kv.second;
        auto pit = prev_frame_records.find(kv.first);
        if (pit == prev_frame_records.end()) {
          dirty_union.join(curr.world_bounds);
          continue;
        }
        const auto& prev = pit->second;
        const bool changed =
            prev.local_content_version != curr.local_content_version ||
            prev.visual_version != curr.visual_version ||
            prev.mask_visual_version != curr.mask_visual_version ||
            prev.image_gen != curr.image_gen ||
            prev.parent_id != curr.parent_id ||
            prev.z_order_index != curr.z_order_index ||
            prev.hidden != curr.hidden ||
            std::fabs(prev.opacity - curr.opacity) > 1e-6 ||
            std::fabs(prev.backdrop_blur_sigma - curr.backdrop_blur_sigma) > 1e-6 ||
            std::fabs(prev.glass_specular_opacity - curr.glass_specular_opacity) > 1e-6 ||
            prev.world_clip != curr.world_clip ||
            !openpeach::matricesEqual(prev.world_matrix, curr.world_matrix);
        if (changed) {
          dirty_union.join(prev.world_bounds);
          dirty_union.join(curr.world_bounds);
        }
      }

      // Invariant 2 (backdrop blur 3*sigma) & RRect AA clip-boundary alignment:
      // On CPU SkSurfaces::Raster, clipping a drawRRect/clipRRect across its curved corner
      // fringe invokes SkEdgeClipper and alters analytic AA coverage vs full repaint.
      // Expanding dirty_union to enclose any intersected RRect corner fringe keeps CPU
      // and Metal 0-diff bit-exact while leaving unrelated flat interiors unexpanded.
      if (!dirty_union.isEmpty() &&
          (!curr_blur_record_ids.empty() || !curr_rrect_record_ids.empty())) {
        bool expanded = true;
        int guard = 0;
        while (expanded && guard++ < 8) {
          expanded = false;
          for (uint32_t bid : curr_blur_record_ids) {
            const auto& rec = curr_records[bid];
            const int32_t pad = static_cast<int32_t>(
                std::ceil(3.0 * rec.backdrop_blur_sigma * static_cast<double>(scale)) + 2.0);
            SkIRect glass_reach = rec.world_bounds.makeOutset(pad, pad);
            if (glass_reach.intersect(viewport_rect) &&
                SkIRect::Intersects(dirty_union, glass_reach)) {
              SkIRect before = dirty_union;
              dirty_union.join(glass_reach);
              if (dirty_union != before) expanded = true;
            }
          }
          for (uint32_t rid : curr_rrect_record_ids) {
            const auto& rec = curr_records[rid];
            if (openpeach::dirtyIntersectsRRectCornerFringe(dirty_union, rec)) {
              SkIRect before = dirty_union;
              dirty_union.join(rec.rrect_world_bounds);
              if (dirty_union != before) expanded = true;
            }
          }
        }
      }

      if (!dirty_union.isEmpty()) {
        if (!dirty_union.intersect(viewport_rect)) {
          dirty_union = SkIRect::MakeEmpty();
        }
      }
    }

    // 3. Invariant 5: Clip persistent surface to dirty_union and clear ONLY dirty region
    const uint64_t dirty_area =
        dirty_union.isEmpty()
            ? 0ULL
            : static_cast<uint64_t>(dirty_union.width()) *
                  static_cast<uint64_t>(dirty_union.height());
    const bool is_full_repaint =
        force_full || (dirty_area >= stats.viewport_pixel_area && stats.viewport_pixel_area > 0);

    if (!dirty_union.isEmpty()) {
      canvas->save();
      canvas->clipIRect(dirty_union);

      // Explicit kClear inside clipped dirty region prevents translucent alpha accumulation
      SkPaint clear_paint;
      clear_paint.setBlendMode(SkBlendMode::kClear);
      canvas->drawIRect(dirty_union, clear_paint);

      if (scale > 0.0f && scale != 1.0f) {
        canvas->scale(static_cast<SkScalar>(scale), static_cast<SkScalar>(scale));
      }

      if (root_layer_id != 0 && layers.find(root_layer_id) != layers.end()) {
        drawLayerRecursive(canvas, root_layer_id, dirty_union, curr_records);
      } else {
        for (const auto& kv : layers) {
          if (kv.second.parent_id == 0) {
            drawLayerRecursive(canvas, kv.first, dirty_union, curr_records);
          }
        }
      }

      canvas->restore();
      backend->flush(surface.get());
    }

    prev_frame_records.swap(curr_frame_records);
    has_rendered_once = true;
    if (layer_animations.empty() && layer_sv_bindings.empty() && presented_layers.empty()) {
      scene_dirty = false;
    }

    const auto end = openpeach::Clock::now();
    stats.frame_count += 1;
    if (is_full_repaint) {
      stats.full_repaint_count += 1;
    }
    stats.dirty_rect_count = dirty_union.isEmpty() ? 0u : 1u;
    stats.dirty_pixel_area = dirty_area;
    stats.dirty_area_ratio =
        (stats.viewport_pixel_area > 0)
            ? static_cast<double>(dirty_area) / static_cast<double>(stats.viewport_pixel_area)
            : 0.0;
    stats.last_frame_ms = openpeach::elapsedMs(start, end);
    stats.last_frame_time_sec = frame_time_sec;
    syncCacheStats();
    return OP_COMP_OK;
  }
};

extern "C" {

OP_COMP_API op_comp_handle_t op_comp_create(
    uint32_t width,
    uint32_t height,
    float scale,
    uint32_t backend_hint,
    int32_t* out_status) {
  auto set_status = [&](int32_t st) {
    if (out_status) *out_status = st;
  };

  if (width == 0 || height == 0 ||
      width > openpeach::kMaxViewportDim || height > openpeach::kMaxViewportDim) {
    set_status(OP_COMP_ERR_INVALID_VIEWPORT);
    return nullptr;
  }
  if (!std::isfinite(scale) || scale <= 0.0f || scale > 16.0f) {
    set_status(OP_COMP_ERR_INVALID_VIEWPORT);
    return nullptr;
  }

  auto backend = openpeach::createBackend(backend_hint);
  if (!backend) {
    set_status(OP_COMP_ERR_BACKEND_UNAVAILABLE);
    return nullptr;
  }

  auto* comp = new (std::nothrow) op_compositor();
  if (!comp) {
    set_status(OP_COMP_ERR_RENDER_FAILED);
    return nullptr;
  }
  comp->backend = std::move(backend);
  comp->scale = scale;
  comp->stats.struct_size = static_cast<uint32_t>(sizeof(op_comp_stats_t));
  comp->stats.backend_kind = static_cast<uint32_t>(comp->backend->kind());
  comp->stats.cache_budget_bytes = OP_COMP_DEFAULT_CACHE_BUDGET_BYTES;
  comp->initTextSubsystem();

  if (!comp->allocatePersistentSurface(width, height)) {
    delete comp;
    set_status(OP_COMP_ERR_RENDER_FAILED);
    return nullptr;
  }

  set_status(OP_COMP_OK);
  return comp;
}

OP_COMP_API void op_comp_destroy(op_comp_handle_t handle) {
  if (!handle) return;
  handle->sab_ptr = nullptr;
  handle->sab_byte_len = 0;
  handle->sv_snapshot.clear();
  handle->layer_animations.clear();
  handle->layer_sv_bindings.clear();
  handle->presented_layers.clear();
  handle->lru_cache.clear();
  handle->layers.clear();
  handle->prev_frame_records.clear();
  handle->surface.reset();
  handle->font_collection.reset();
  handle->custom_font_provider.reset();
  handle->unicode.reset();
  handle->backend.reset();
  delete handle;
}

OP_COMP_API int32_t op_comp_resize(
    op_comp_handle_t handle,
    uint32_t width,
    uint32_t height,
    float scale) {
  if (!handle) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  if (width == 0 || height == 0 ||
      width > openpeach::kMaxViewportDim || height > openpeach::kMaxViewportDim) {
    return OP_COMP_ERR_INVALID_VIEWPORT;
  }
  if (!std::isfinite(scale) || scale <= 0.0f || scale > 16.0f) {
    return OP_COMP_ERR_INVALID_VIEWPORT;
  }
  if (handle->width == width && handle->height == height) {
    if (handle->scale != scale) {
      handle->scale = scale;
      handle->has_rendered_once = false;
      handle->scene_dirty = true;
    }
    return OP_COMP_OK;
  }
  if (!handle->allocatePersistentSurface(width, height)) {
    return OP_COMP_ERR_RENDER_FAILED;
  }
  handle->scale = scale;
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_comp_commit_and_render(
    op_comp_handle_t handle,
    const uint8_t* commit_ptr,
    size_t commit_len,
    double frame_time_sec,
    uint32_t flags) {
  if (!handle) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  const int32_t commit_rc = handle->validateAndApplyCommit(commit_ptr, commit_len);
  if (commit_rc != OP_COMP_OK) {
    return commit_rc;
  }
  return handle->renderFrame(frame_time_sec, flags);
}

OP_COMP_API int32_t op_comp_tick_and_render(
    op_comp_handle_t handle,
    double frame_time_sec,
    uint32_t flags) {
  if (!handle) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  return handle->renderFrame(frame_time_sec, flags);
}

OP_COMP_API int32_t op_comp_read_pixels(
    op_comp_handle_t handle,
    uint8_t* out_ptr,
    size_t out_cap) {
  if (!handle || !out_ptr) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  if (!handle->surface) {
    return OP_COMP_ERR_RENDER_FAILED;
  }
  const size_t row_bytes = static_cast<size_t>(handle->width) * 4u;
  const size_t required = row_bytes * static_cast<size_t>(handle->height);
  if (out_cap < required) {
    return OP_COMP_ERR_BUFFER_TOO_SMALL;
  }
  const SkImageInfo dst_info = SkImageInfo::Make(
      static_cast<int>(handle->width),
      static_cast<int>(handle->height),
      kRGBA_8888_SkColorType,
      kPremul_SkAlphaType,
      SkColorSpace::MakeSRGB());
  if (!handle->surface->readPixels(dst_info, out_ptr, row_bytes, 0, 0)) {
    return OP_COMP_ERR_RENDER_FAILED;
  }
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_comp_encode_png(
    op_comp_handle_t handle,
    uint8_t** out_png_ptr,
    size_t* out_png_len) {
  if (!handle || !out_png_ptr || !out_png_len) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  *out_png_ptr = nullptr;
  *out_png_len = 0;

  if (!handle->surface) {
    return OP_COMP_ERR_ENCODE_FAILED;
  }
  sk_sp<SkImage> snapshot = handle->surface->makeImageSnapshot();
  if (!snapshot) {
    return OP_COMP_ERR_ENCODE_FAILED;
  }
  SkPngEncoder::Options opts;
  opts.fFilterFlags = SkPngEncoder::FilterFlag::kNone;
  opts.fZLibLevel = 1;
  sk_sp<SkData> png = SkPngEncoder::Encode(handle->backend->directContext(), snapshot.get(), opts);
  if (!png || png->size() == 0) {
    return OP_COMP_ERR_ENCODE_FAILED;
  }
  uint8_t* buf = static_cast<uint8_t*>(std::malloc(png->size()));
  if (!buf) {
    return OP_COMP_ERR_ENCODE_FAILED;
  }
  std::memcpy(buf, png->data(), png->size());
  *out_png_ptr = buf;
  *out_png_len = png->size();
  return OP_COMP_OK;
}

OP_COMP_API void op_comp_free_buf(void* ptr) {
  std::free(ptr);
}

OP_COMP_API int32_t op_comp_get_stats(
    op_comp_handle_t handle,
    op_comp_stats_t* stats_out) {
  if (!handle || !stats_out) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  handle->syncCacheStats();
  *stats_out = handle->stats;
  return OP_COMP_OK;
}

OP_COMP_API const char* op_comp_backend_name(uint32_t backend_kind) {
  switch (backend_kind) {
    case OP_COMP_BACKEND_METAL: return "metal";
    case OP_COMP_BACKEND_VULKAN: return "vulkan";
    case OP_COMP_BACKEND_EGL: return "egl";
    case OP_COMP_BACKEND_CPU: return "cpu";
    default: return "unknown";
  }
}

OP_COMP_API int32_t op_comp_register_image(
    op_comp_handle_t handle,
    uint32_t image_id,
    const uint8_t* data_ptr,
    size_t data_len) {
  if (!handle || !data_ptr || data_len == 0 || image_id == 0) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  sk_sp<SkData> data = SkData::MakeWithCopy(data_ptr, data_len);
  if (!data) return OP_COMP_ERR_RENDER_FAILED;
  sk_sp<SkImage> img = SkImages::DeferredFromEncodedData(std::move(data));
  if (!img) return OP_COMP_ERR_INVALID_ARG;
  // Force raster decode so decoded RGBA bytes are accounted accurately in the LRU cap.
  sk_sp<SkImage> raster = img->makeRasterImage(nullptr);
  if (!raster) raster = std::move(img);

  const uint64_t byte_size =
      static_cast<uint64_t>(std::max(1, raster->width())) *
      static_cast<uint64_t>(std::max(1, raster->height())) * 4ULL;
  handle->lru_cache.putImage(image_id, std::move(raster), byte_size);
  handle->image_generations[image_id] += 1;
  handle->scene_dirty = true;
  handle->syncCacheStats();
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_comp_register_image_rgba(
    op_comp_handle_t handle,
    uint32_t image_id,
    uint32_t width,
    uint32_t height,
    const uint8_t* rgba_ptr,
    size_t rgba_len) {
  if (!handle || !rgba_ptr || image_id == 0 || width == 0 || height == 0 ||
      width > openpeach::kMaxViewportDim || height > openpeach::kMaxViewportDim) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  const uint64_t required = static_cast<uint64_t>(width) * static_cast<uint64_t>(height) * 4ULL;
  if (rgba_len < required) {
    return OP_COMP_ERR_BUFFER_TOO_SMALL;
  }
  const SkImageInfo info = SkImageInfo::Make(
      static_cast<int>(width),
      static_cast<int>(height),
      kRGBA_8888_SkColorType,
      kPremul_SkAlphaType,
      SkColorSpace::MakeSRGB());
  sk_sp<SkData> copy = SkData::MakeWithCopy(rgba_ptr, static_cast<size_t>(required));
  if (!copy) return OP_COMP_ERR_RENDER_FAILED;
  sk_sp<SkImage> img = SkImages::RasterFromData(info, std::move(copy), static_cast<size_t>(width) * 4u);
  if (!img) return OP_COMP_ERR_RENDER_FAILED;

  handle->lru_cache.putImage(image_id, std::move(img), required);
  handle->image_generations[image_id] += 1;
  handle->scene_dirty = true;
  handle->syncCacheStats();
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_comp_set_layer_backdrop_blur(
    op_comp_handle_t handle,
    uint32_t layer_id,
    double sigma,
    double tint_r,
    double tint_g,
    double tint_b,
    double tint_a) {
  if (!handle || !std::isfinite(sigma)) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  auto it = handle->layers.find(layer_id);
  if (it == handle->layers.end()) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  auto& node = it->second;
  node.backdrop_blur_sigma = (sigma > 0.0) ? std::min(sigma, 256.0) : 0.0;
  auto clamp01 = [](double v) -> double {
    return std::isfinite(v) ? std::clamp(v, 0.0, 1.0) : 0.0;
  };
  node.backdrop_tint = {
      clamp01(tint_r), clamp01(tint_g), clamp01(tint_b), clamp01(tint_a)};
  node.local_content_version += 1;
  node.visual_version += 1;
  handle->scene_dirty = true;
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_comp_set_layer_gradient(
    op_comp_handle_t handle,
    uint32_t layer_id,
    double x0,
    double y0,
    double x1,
    double y1,
    const uint32_t* argb_colors,
    const float* positions,
    uint32_t count) {
  if (!handle) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  auto it = handle->layers.find(layer_id);
  if (it == handle->layers.end()) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  auto& node = it->second;
  if (count < 2 || !argb_colors) {
    node.gradient.enabled = false;
    node.gradient.colors.clear();
    node.gradient.positions.clear();
  } else {
    node.gradient.enabled = true;
    node.gradient.x0 = x0;
    node.gradient.y0 = y0;
    node.gradient.x1 = x1;
    node.gradient.y1 = y1;
    node.gradient.colors.resize(count);
    for (uint32_t i = 0; i < count; ++i) {
      node.gradient.colors[i] = static_cast<SkColor>(argb_colors[i]);
    }
    if (positions) {
      node.gradient.positions.assign(positions, positions + count);
    } else {
      node.gradient.positions.clear();
    }
  }
  node.local_content_version += 1;
  node.visual_version += 1;
  handle->scene_dirty = true;
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_comp_set_cache_budget(
    op_comp_handle_t handle,
    uint64_t budget_bytes) {
  if (!handle || budget_bytes == 0) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  handle->lru_cache.setBudget(budget_bytes);
  handle->syncCacheStats();
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_comp_attach_shared_values(
    op_comp_handle_t handle,
    const uint8_t* sab_ptr,
    size_t sab_byte_len) {
  if (!handle || !sab_ptr || sab_byte_len < OP_COMP_SV_HEADER_BYTES) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  uint32_t magic = 0;
  uint32_t version = 0;
  std::memcpy(&magic, sab_ptr + 0, 4);
  std::memcpy(&version, sab_ptr + 4, 4);
  if (magic != OP_COMP_SV_MAGIC || version != OP_COMP_SV_VERSION) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  handle->sab_ptr = sab_ptr;
  handle->sab_byte_len = sab_byte_len;
  handle->scene_dirty = true;
  handle->pollSharedValues();
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_comp_detach_shared_values(op_comp_handle_t handle) {
  if (!handle) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  handle->sab_ptr = nullptr;
  handle->sab_byte_len = 0;
  handle->sv_snapshot.clear();
  handle->scene_dirty = true;
  return OP_COMP_OK;
}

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
    uint32_t extrapolate_right) {
  if (!handle || handle->layers.find(layer_id) == handle->layers.end()) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  if (!std::isfinite(scale) || !std::isfinite(bias)) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  if (op_kind == OP_COMP_SV_OP_INTERPOLATE &&
      (range_count == 0 || !input_range || !output_range)) {
    return OP_COMP_ERR_INVALID_ARG;
  }

  openpeach::SharedValueBinding binding;
  binding.field_id = field_id;
  binding.component = component;
  binding.slot_index = slot_index;
  binding.op_kind = op_kind;
  binding.scale = scale;
  binding.bias = bias;
  binding.extrapolate_left = extrapolate_left;
  binding.extrapolate_right = extrapolate_right;
  if (op_kind == OP_COMP_SV_OP_INTERPOLATE && range_count > 0) {
    binding.input_range.assign(input_range, input_range + range_count);
    binding.output_range.assign(output_range, output_range + range_count);
  }

  auto& vec = handle->layer_sv_bindings[layer_id];
  vec.erase(
      std::remove_if(vec.begin(), vec.end(),
                     [&](const openpeach::SharedValueBinding& b) {
                       return b.field_id == field_id && b.component == component;
                     }),
      vec.end());
  vec.push_back(std::move(binding));
  handle->scene_dirty = true;
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_comp_unbind_layer_shared_values(
    op_comp_handle_t handle,
    uint32_t layer_id) {
  if (!handle) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  handle->layer_sv_bindings.erase(layer_id);
  handle->scene_dirty = true;
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_comp_get_presentation_layer(
    op_comp_handle_t handle,
    uint32_t layer_id,
    double frame_time_sec,
    op_comp_presentation_t* out_pres) {
  if (!handle || !out_pres || !std::isfinite(frame_time_sec)) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  auto it = handle->layers.find(layer_id);
  if (it == handle->layers.end()) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  handle->pollSharedValues();
  uint32_t active_count = 0;
  const openpeach::LayerNode pres =
      handle->evaluatePresentationForLayer(it->second, frame_time_sec, &active_count, false);
  op_compositor::fillPresentationStruct(pres, active_count, out_pres);
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_comp_cancel_animation(
    op_comp_handle_t handle,
    uint32_t layer_id,
    const char* key,
    double frame_time_sec,
    op_comp_presentation_t* out_pres) {
  if (!handle || !std::isfinite(frame_time_sec)) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  auto it = handle->layers.find(layer_id);
  if (it == handle->layers.end()) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  handle->pollSharedValues();
  uint32_t active_before = 0;
  openpeach::LayerNode frozen =
      handle->evaluatePresentationForLayer(it->second, frame_time_sec, &active_before, false);

  // Freeze the model layer's animatable fields to exact current presentation() values
  it->second.opacity = frozen.opacity;
  it->second.pos_x = frozen.pos_x;
  it->second.pos_y = frozen.pos_y;
  it->second.bounds_x = frozen.bounds_x;
  it->second.bounds_y = frozen.bounds_y;
  it->second.bounds_w = frozen.bounds_w;
  it->second.bounds_h = frozen.bounds_h;
  it->second.transform = frozen.transform;
  it->second.corner_radius = frozen.corner_radius;
  it->second.background_color = frozen.background_color;
  it->second.border_width = frozen.border_width;
  if (it->second.z_position != frozen.z_position) {
    it->second.z_position = frozen.z_position;
    handle->markParentChildrenDirty(it->second.parent_id);
  }
  it->second.shadow_opacity = frozen.shadow_opacity;
  it->second.shadow_radius = frozen.shadow_radius;
  it->second.visual_version += 1;

  const std::string key_str = key ? std::string(key) : std::string();
  auto ait = handle->layer_animations.find(layer_id);
  if (ait != handle->layer_animations.end()) {
    if (key_str.empty()) {
      handle->layer_animations.erase(ait);
    } else {
      auto& vec = ait->second;
      vec.erase(
          std::remove_if(vec.begin(), vec.end(),
                         [&](const openpeach::LayerAnimation& a) {
                           return a.key == key_str;
                         }),
          vec.end());
      if (vec.empty()) handle->layer_animations.erase(ait);
    }
  }
  if (key_str.empty()) {
    handle->layer_sv_bindings.erase(layer_id);
  }
  handle->presented_layers.erase(layer_id);
  handle->scene_dirty = true;

  if (out_pres) {
    op_compositor::fillPresentationStruct(it->second, 0u, out_pres);
  }
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_comp_register_font(
    op_comp_handle_t handle,
    const char* family_name,
    const uint8_t* data_ptr,
    size_t data_len) {
  if (!handle) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  return handle->registerCustomFont(family_name, data_ptr, data_len);
}

OP_COMP_API int32_t op_comp_clear_fonts(op_comp_handle_t handle) {
  if (!handle) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  return handle->clearCustomFonts();
}

OP_COMP_API int32_t op_comp_get_layer_semantics(
    op_comp_handle_t handle,
    uint32_t layer_id,
    op_comp_layer_semantics_t* out_sem) {
  if (!handle || !out_sem || out_sem->struct_size < sizeof(op_comp_layer_semantics_t)) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  auto it = handle->layers.find(layer_id);
  if (it == handle->layers.end()) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  const auto& sem = it->second.semantics;
  out_sem->present = sem.present ? 1u : 0u;
  out_sem->role = sem.role;
  out_sem->flags = sem.flags;
  out_sem->bool_value = sem.bool_value;
  out_sem->number_value = sem.number_value;
  out_sem->text_value = (sem.flags & OP_SEM_FLAG_HAS_TEXT_VALUE) ? sem.text_value.c_str() : nullptr;
  out_sem->title = (sem.flags & OP_SEM_FLAG_HAS_TITLE) ? sem.title.c_str() : nullptr;
  out_sem->image_name = (sem.flags & OP_SEM_FLAG_HAS_IMAGE_NAME) ? sem.image_name.c_str() : nullptr;
  out_sem->system_image = (sem.flags & OP_SEM_FLAG_HAS_SYSTEM_IMAGE) ? sem.system_image.c_str() : nullptr;
  out_sem->action_target = (sem.flags & OP_SEM_FLAG_HAS_ACTION_TARGET) ? sem.action_target.c_str() : nullptr;
  return OP_COMP_OK;
}

}  // extern "C"
