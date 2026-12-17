#include "op_compositor.h"
#include "op_backend.h"
#include "op_commit.h"

#include "include/core/SkCanvas.h"
#include "include/core/SkColor.h"
#include "include/core/SkColorSpace.h"
#include "include/core/SkData.h"
#include "include/core/SkFontMgr.h"
#include "include/core/SkImage.h"
#include "include/core/SkImageInfo.h"
#include "include/core/SkM44.h"
#include "include/core/SkPaint.h"
#include "include/core/SkPath.h"
#include "include/core/SkPathBuilder.h"
#include "include/core/SkPathEffect.h"
#include "include/core/SkRRect.h"
#include "include/core/SkRect.h"
#include "include/core/SkSurface.h"
#include "include/effects/SkDashPathEffect.h"
#include "include/encode/SkPngEncoder.h"
#include "include/gpu/ganesh/GrDirectContext.h"
#include "modules/skparagraph/include/FontCollection.h"
#include "modules/skparagraph/include/Paragraph.h"
#include "modules/skparagraph/include/ParagraphBuilder.h"
#include "modules/skparagraph/include/ParagraphStyle.h"
#include "modules/skparagraph/include/TextStyle.h"
#include "modules/skunicode/include/SkUnicode.h"
#include "modules/skunicode/include/SkUnicode_icu.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace openpeach {

namespace {

constexpr uint32_t kMaxViewportDim = 16384u;

using Clock = std::chrono::steady_clock;

double elapsedMs(Clock::time_point start, Clock::time_point end) {
  return std::chrono::duration<double, std::milli>(end - start).count();
}

struct Rgba {
  double r = 0.0;
  double g = 0.0;
  double b = 0.0;
  double a = 0.0;

  SkColor toSkColor() const {
    auto clamp255 = [](double v) -> U8CPU {
      const double c = std::clamp(v, 0.0, 1.0);
      return static_cast<U8CPU>(std::lround(c * 255.0));
    };
    return SkColorSetARGB(clamp255(a), clamp255(r), clamp255(g), clamp255(b));
  }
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
  uint32_t mask_layer = 0;
  double contents_scale = 1.0;

  uint32_t content_kind = OP_CONTENT_NONE;
  TextData text_content;
  std::vector<ShapeData> shapes;
};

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

 private:
  const uint8_t* data_;
  size_t len_;
  size_t pos_;
};

}  // namespace
}  // namespace openpeach

struct op_compositor {
  std::unique_ptr<openpeach::CompositorBackend> backend;
  sk_sp<SkSurface> surface;
  sk_sp<SkUnicode> unicode;
  sk_sp<skia::textlayout::FontCollection> font_collection;

  uint32_t width = 0;
  uint32_t height = 0;
  float scale = 1.0f;

  std::unordered_map<uint32_t, openpeach::LayerNode> layers;
  uint32_t root_layer_id = 0;

  op_comp_stats_t stats{};

  void initTextSubsystem() {
    unicode = SkUnicodes::ICU::Make();
    font_collection = sk_make_sp<skia::textlayout::FontCollection>();
    if (backend) {
      sk_sp<SkFontMgr> fm = backend->fontManager();
      if (fm) {
        font_collection->setDefaultFontManager(fm);
      }
    }
  }

  bool allocatePersistentSurface(uint32_t w, uint32_t h) {
    sk_sp<SkSurface> new_surface = backend->createSurface(w, h);
    if (!new_surface) {
      return false;
    }
    surface = std::move(new_surface);
    width = w;
    height = h;
    stats.viewport_width = w;
    stats.viewport_height = h;
    stats.viewport_pixel_area = static_cast<uint64_t>(w) * static_cast<uint64_t>(h);
    stats.surface_alloc_count += 1;
    return true;
  }

  void detachFromParent(openpeach::LayerNode& node) {
    if (node.parent_id == 0) return;
    auto pit = layers.find(node.parent_id);
    if (pit != layers.end()) {
      auto& kids = pit->second.children;
      kids.erase(std::remove(kids.begin(), kids.end(), node.id), kids.end());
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
    (void)ver_minor;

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
          }
          break;
        }
        case OP_CODE_REMOVE: {
          uint32_t layer_id = 0;
          if (!rec.readU32(layer_id)) return OP_COMP_ERR_INVALID_COMMIT;
          auto it = layers.find(layer_id);
          if (it != layers.end()) {
            detachFromParent(it->second);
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
              case OP_FIELD_BOUNDS:
                if (value_type != OP_VT_RECT ||
                    !rec.readF64(node->bounds_x) || !rec.readF64(node->bounds_y) ||
                    !rec.readF64(node->bounds_w) || !rec.readF64(node->bounds_h)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_POSITION:
                if (value_type != OP_VT_VEC2 ||
                    !rec.readF64(node->pos_x) || !rec.readF64(node->pos_y)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_ANCHOR_POINT:
                if (value_type != OP_VT_VEC2 ||
                    !rec.readF64(node->anchor_x) || !rec.readF64(node->anchor_y)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_Z_POSITION:
                if (value_type != OP_VT_F64 || !rec.readF64(node->z_position)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_TRANSFORM:
                if (value_type != OP_VT_TRANSFORM3D) return OP_COMP_ERR_INVALID_COMMIT;
                for (double& m : node->transform) {
                  if (!rec.readF64(m)) return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_SUBLAYER_TRANSFORM:
                if (value_type != OP_VT_TRANSFORM3D) return OP_COMP_ERR_INVALID_COMMIT;
                for (double& m : node->sublayer_transform) {
                  if (!rec.readF64(m)) return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_OPACITY:
                if (value_type != OP_VT_F64 || !rec.readF64(node->opacity)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_HIDDEN: {
                uint32_t v = 0;
                if (value_type != OP_VT_U32 || !rec.readU32(v)) return OP_COMP_ERR_INVALID_COMMIT;
                node->hidden = (v != 0);
                break;
              }
              case OP_FIELD_BACKGROUND_COLOR:
                if (value_type != OP_VT_COLOR || !rec.readColor(node->background_color)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_CORNER_RADIUS:
                if (value_type != OP_VT_F64 || !rec.readF64(node->corner_radius)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_CORNER_CURVE:
                if (value_type != OP_VT_U32 || !rec.readU32(node->corner_curve)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_MASKED_CORNERS:
                if (value_type != OP_VT_U32 || !rec.readU32(node->masked_corners)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_BORDER_WIDTH:
                if (value_type != OP_VT_F64 || !rec.readF64(node->border_width)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_BORDER_COLOR:
                if (value_type != OP_VT_COLOR || !rec.readColor(node->border_color)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_MASKS_TO_BOUNDS: {
                uint32_t v = 0;
                if (value_type != OP_VT_U32 || !rec.readU32(v)) return OP_COMP_ERR_INVALID_COMMIT;
                node->masks_to_bounds = (v != 0);
                break;
              }
              case OP_FIELD_SHADOW_COLOR:
                if (value_type != OP_VT_COLOR || !rec.readColor(node->shadow_color)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_SHADOW_OPACITY:
                if (value_type != OP_VT_F64 || !rec.readF64(node->shadow_opacity)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_SHADOW_RADIUS:
                if (value_type != OP_VT_F64 || !rec.readF64(node->shadow_radius)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_SHADOW_OFFSET:
                if (value_type != OP_VT_VEC2 ||
                    !rec.readF64(node->shadow_offset_x) || !rec.readF64(node->shadow_offset_y)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_MASK_LAYER:
                if (value_type != OP_VT_U32 || !rec.readU32(node->mask_layer)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              case OP_FIELD_CONTENTS_SCALE:
                if (value_type != OP_VT_F64 || !rec.readF64(node->contents_scale)) {
                  return OP_COMP_ERR_INVALID_COMMIT;
                }
                break;
              default:
                if (!rec.skipTypedValue(value_type)) return OP_COMP_ERR_INVALID_COMMIT;
                break;
            }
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
          node.content_kind = content_kind;
          node.shapes.clear();
          if (content_kind == OP_CONTENT_TEXT) {
            if (!rec.readText(node.text_content)) return OP_COMP_ERR_INVALID_COMMIT;
          } else if (content_kind == OP_CONTENT_PATH) {
            openpeach::ShapeData shape;
            if (!rec.readShape(shape)) return OP_COMP_ERR_INVALID_COMMIT;
            node.shapes.push_back(std::move(shape));
          } else if (content_kind == OP_CONTENT_VECTOR) {
            uint32_t count = 0;
            if (!rec.readU32(count)) return OP_COMP_ERR_INVALID_COMMIT;
            node.shapes.reserve(count);
            for (uint32_t s = 0; s < count; ++s) {
              openpeach::ShapeData shape;
              if (!rec.readShape(shape)) return OP_COMP_ERR_INVALID_COMMIT;
              node.shapes.push_back(std::move(shape));
            }
          }
          break;
        }
        case OP_CODE_ADD_ANIMATION:
        case OP_CODE_REMOVE_ANIMATION:
        default:
          break;
      }

      cursor += rec_len;
    }

    stats.commit_count += 1;
    stats.last_commit_seq = sequence;
    stats.layer_count = static_cast<uint32_t>(layers.size());
    return OP_COMP_OK;
  }

  void drawTextContent(SkCanvas* canvas, const openpeach::LayerNode& node) {
    if (!font_collection || !unicode || node.text_content.runs.empty()) return;

    skia::textlayout::ParagraphStyle para_style;
    switch (node.text_content.alignment) {
      case OP_TEXT_ALIGN_CENTER:
        para_style.setTextAlign(skia::textlayout::TextAlign::kCenter);
        break;
      case OP_TEXT_ALIGN_RIGHT:
        para_style.setTextAlign(skia::textlayout::TextAlign::kRight);
        break;
      case OP_TEXT_ALIGN_JUSTIFIED:
        para_style.setTextAlign(skia::textlayout::TextAlign::kJustify);
        break;
      default:
        para_style.setTextAlign(skia::textlayout::TextAlign::kLeft);
        break;
    }
    if (node.text_content.number_of_lines > 0) {
      para_style.setMaxLines(node.text_content.number_of_lines);
    }

    auto builder = skia::textlayout::ParagraphBuilder::make(para_style, font_collection, unicode);
    if (!builder) return;

    for (const auto& run : node.text_content.runs) {
      skia::textlayout::TextStyle ts;
      ts.setColor(run.foreground.toSkColor());
      ts.setFontSize(static_cast<SkScalar>(run.font_size > 0.0 ? run.font_size : 17.0));
      if (!run.font_family.empty()) {
        ts.setFontFamilies({SkString(run.font_family.c_str())});
      }
      builder->pushStyle(ts);
      builder->addText(run.text.c_str(), run.text.size());
      builder->pop();
    }

    auto paragraph = builder->Build();
    if (!paragraph) return;
    const SkScalar max_width =
        node.bounds_w > 0.0 ? static_cast<SkScalar>(node.bounds_w) : static_cast<SkScalar>(width);
    paragraph->layout(max_width);
    paragraph->paint(canvas, 0.0f, 0.0f);
  }

  void drawLayerRecursive(SkCanvas* canvas, uint32_t layer_id) {
    auto it = layers.find(layer_id);
    if (it == layers.end()) return;
    const openpeach::LayerNode& node = it->second;
    if (node.hidden || node.opacity <= 0.0) return;

    canvas->save();

    const SkScalar tx = static_cast<SkScalar>(node.pos_x - node.anchor_x * node.bounds_w);
    const SkScalar ty = static_cast<SkScalar>(node.pos_y - node.anchor_y * node.bounds_h);
    canvas->translate(tx, ty);

    const SkScalar ax = static_cast<SkScalar>(node.anchor_x * node.bounds_w);
    const SkScalar ay = static_cast<SkScalar>(node.anchor_y * node.bounds_h);
    const bool is_identity =
        node.transform[0] == 1.0 && node.transform[5] == 1.0 &&
        node.transform[10] == 1.0 && node.transform[15] == 1.0 &&
        node.transform[1] == 0.0 && node.transform[2] == 0.0 && node.transform[3] == 0.0 &&
        node.transform[4] == 0.0 && node.transform[6] == 0.0 && node.transform[7] == 0.0 &&
        node.transform[8] == 0.0 && node.transform[9] == 0.0 && node.transform[11] == 0.0 &&
        node.transform[12] == 0.0 && node.transform[13] == 0.0 && node.transform[14] == 0.0;
    if (!is_identity) {
      canvas->translate(ax, ay);
      SkM44 m(
          static_cast<SkScalar>(node.transform[0]),  static_cast<SkScalar>(node.transform[4]),
          static_cast<SkScalar>(node.transform[8]),  static_cast<SkScalar>(node.transform[12]),
          static_cast<SkScalar>(node.transform[1]),  static_cast<SkScalar>(node.transform[5]),
          static_cast<SkScalar>(node.transform[9]),  static_cast<SkScalar>(node.transform[13]),
          static_cast<SkScalar>(node.transform[2]),  static_cast<SkScalar>(node.transform[6]),
          static_cast<SkScalar>(node.transform[10]), static_cast<SkScalar>(node.transform[14]),
          static_cast<SkScalar>(node.transform[3]),  static_cast<SkScalar>(node.transform[7]),
          static_cast<SkScalar>(node.transform[11]), static_cast<SkScalar>(node.transform[15]));
      canvas->concat(m);
      canvas->translate(-ax, -ay);
    }

    const SkRect rect = SkRect::MakeXYWH(
        0.0f, 0.0f,
        static_cast<SkScalar>(std::max(0.0, node.bounds_w)),
        static_cast<SkScalar>(std::max(0.0, node.bounds_h)));

    SkRRect rrect;
    if (node.corner_radius > 0.0) {
      const SkScalar r = static_cast<SkScalar>(node.corner_radius);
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

    const bool use_alpha_layer = node.opacity < 0.999;
    if (use_alpha_layer) {
      SkPaint layer_paint;
      layer_paint.setAlphaf(static_cast<float>(std::clamp(node.opacity, 0.0, 1.0)));
      canvas->saveLayer(nullptr, &layer_paint);
    }

    if (node.background_color.a > 0.0 && rect.width() > 0.0f && rect.height() > 0.0f) {
      SkPaint bg;
      bg.setAntiAlias(true);
      bg.setColor(node.background_color.toSkColor());
      if (node.corner_radius > 0.0) {
        canvas->drawRRect(rrect, bg);
      } else {
        canvas->drawRect(rect, bg);
      }
    }

    if (node.masks_to_bounds && rect.width() > 0.0f && rect.height() > 0.0f) {
      if (node.corner_radius > 0.0) {
        canvas->clipRRect(rrect, true);
      } else {
        canvas->clipRect(rect, true);
      }
    }

    if (node.content_kind == OP_CONTENT_TEXT) {
      drawTextContent(canvas, node);
    } else if (node.content_kind == OP_CONTENT_PATH || node.content_kind == OP_CONTENT_VECTOR) {
      for (const auto& shape : node.shapes) {
        if (shape.fill.a > 0.0) {
          SkPaint fill_paint;
          fill_paint.setAntiAlias(true);
          fill_paint.setStyle(SkPaint::kFill_Style);
          fill_paint.setColor(shape.fill.toSkColor());
          canvas->drawPath(shape.path, fill_paint);
        }
        if (shape.stroke.a > 0.0 && shape.line_width > 0.0) {
          SkPaint stroke_paint;
          stroke_paint.setAntiAlias(true);
          stroke_paint.setStyle(SkPaint::kStroke_Style);
          stroke_paint.setStrokeWidth(static_cast<SkScalar>(shape.line_width));
          stroke_paint.setColor(shape.stroke.toSkColor());
          stroke_paint.setStrokeMiter(static_cast<SkScalar>(shape.miter_limit));
          if (!shape.dashes.empty()) {
            std::vector<SkScalar> intervals;
            intervals.reserve(shape.dashes.size());
            for (double d : shape.dashes) intervals.push_back(static_cast<SkScalar>(d));
            stroke_paint.setPathEffect(
                SkDashPathEffect::Make(intervals, static_cast<SkScalar>(shape.dash_phase)));
          }
          canvas->drawPath(shape.path, stroke_paint);
        }
      }
    }

    if (node.bounds_x != 0.0 || node.bounds_y != 0.0) {
      canvas->translate(static_cast<SkScalar>(-node.bounds_x),
                        static_cast<SkScalar>(-node.bounds_y));
    }

    if (!node.children.empty()) {
      std::vector<uint32_t> sorted_children = node.children;
      std::stable_sort(sorted_children.begin(), sorted_children.end(),
                       [this](uint32_t a, uint32_t b) {
                         auto ia = layers.find(a);
                         auto ib = layers.find(b);
                         const double za = (ia != layers.end()) ? ia->second.z_position : 0.0;
                         const double zb = (ib != layers.end()) ? ib->second.z_position : 0.0;
                         return za < zb;
                       });
      for (uint32_t child_id : sorted_children) {
        drawLayerRecursive(canvas, child_id);
      }
    }

    if (node.border_width > 0.0 && node.border_color.a > 0.0 &&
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

    if (use_alpha_layer) {
      canvas->restore();
    }
    canvas->restore();
  }

  int32_t renderFrame(double frame_time_sec, uint32_t /*flags*/) {
    if (!surface || !backend) return OP_COMP_ERR_RENDER_FAILED;
    if (!std::isfinite(frame_time_sec)) return OP_COMP_ERR_INVALID_ARG;

    const auto start = openpeach::Clock::now();
    SkCanvas* canvas = surface->getCanvas();
    if (!canvas) return OP_COMP_ERR_RENDER_FAILED;

    canvas->save();
    canvas->clear(SK_ColorTRANSPARENT);
    if (scale > 0.0f && scale != 1.0f) {
      canvas->scale(static_cast<SkScalar>(scale), static_cast<SkScalar>(scale));
    }

    if (root_layer_id != 0 && layers.find(root_layer_id) != layers.end()) {
      drawLayerRecursive(canvas, root_layer_id);
    } else {
      for (const auto& kv : layers) {
        if (kv.second.parent_id == 0) {
          drawLayerRecursive(canvas, kv.first);
        }
      }
    }

    canvas->restore();
    backend->flush(surface.get());

    const auto end = openpeach::Clock::now();
    stats.frame_count += 1;
    stats.full_repaint_count += 1;
    stats.dirty_rect_count = 1;
    stats.dirty_pixel_area = stats.viewport_pixel_area;
    stats.last_frame_ms = openpeach::elapsedMs(start, end);
    stats.last_frame_time_sec = frame_time_sec;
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
  handle->surface.reset();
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
    handle->scale = scale;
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

}  // extern "C"
