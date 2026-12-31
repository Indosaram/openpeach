#include "op_frame_loop.h"
#include "op_commit.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

static_assert(sizeof(op_flex_node_input_t) == 40, "op_flex_node_input_t must be 40 bytes");
static_assert(sizeof(op_layout_rect_out_t) == 24, "op_layout_rect_out_t must be 24 bytes");
static_assert(sizeof(op_frame_telemetry_t) == 96, "op_frame_telemetry_t must be 96 bytes");
static_assert(sizeof(op_frame_batch_summary_t) == 64, "op_frame_batch_summary_t must be 64 bytes");

namespace {

constexpr double kBudget120HzUs = 8333.333333;
constexpr double kSpringSubstepSec = 1.0 / 120.0;
constexpr double kEdgeBackMarginPt = 24.0;
constexpr double kEdgeBackTriggerDeltaPt = 84.0;
constexpr double kTapSlopPt = 10.0;
constexpr double kCaretBlinkPeriodMs = 530.0;

struct Spring1D {
  double value = 0.0;
  double velocity = 0.0;
  double target = 0.0;
  double stiffness = 260.0;
  double damping = 26.0;
  double mass = 1.0;
  double precision = 0.05;

  bool is_active() const {
    return std::fabs(value - target) > precision || std::fabs(velocity) > precision;
  }

  bool step(double dt_sec) {
    if (dt_sec <= 0.0) return is_active();
    const double clamped_dt = std::min(dt_sec, 0.05);
    const int substeps = static_cast<int>(std::max(1.0, std::ceil(clamped_dt / kSpringSubstepSec - 1e-3)));
    const double h = clamped_dt / static_cast<double>(substeps);
    for (int i = 0; i < substeps; ++i) {
      const double accel = (-stiffness * (value - target) - damping * velocity) / mass;
      velocity += accel * h;
      value += velocity * h;
    }
    if (!is_active()) {
      value = target;
      velocity = 0.0;
      return false;
    }
    return true;
  }
};

struct ScrollViewState {
  double offset_y = 0.0;
  double velocity_y = 0.0;  // pt/sec
  double content_height = 2400.0;
  double viewport_height = 852.0;
  double last_synced_offset_y = std::numeric_limits<double>::quiet_NaN();
};

struct TouchEvent {
  uint32_t phase;
  float x;
  float y;
  double timestamp_ms;
};

struct KeyEvent {
  uint32_t codepoint;
  uint32_t is_backspace;
};

struct TextInsertEvent {
  std::string utf8;
  bool clear_marked;
};

struct ComputedNodeRect {
  uint32_t node_id = 0;
  uint32_t parent_id = 0;
  uint32_t flags = 0;
  float x = 0.0f;
  float y = 0.0f;
  float width = 0.0f;
  float height = 0.0f;
};

void appendUtf8Codepoint(std::string& out, uint32_t cp) {
  // Reject surrogates, out-of-range scalars, and non-printable ASCII controls except \n and \t
  if (cp > 0x10FFFFu || (cp >= 0xD800u && cp <= 0xDFFFu)) return;
  if (cp < 0x20u && cp != '\n' && cp != '\t') return;
  if (cp == 0x7Fu) return;

  if (cp <= 0x7Fu) {
    out.push_back(static_cast<char>(cp));
  } else if (cp <= 0x7FFu) {
    out.push_back(static_cast<char>(0xC0u | (cp >> 6)));
    out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
  } else if (cp <= 0xFFFFu) {
    out.push_back(static_cast<char>(0xE0u | (cp >> 12)));
    out.push_back(static_cast<char>(0x80u | ((cp >> 6) & 0x3Fu)));
    out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
  } else {
    out.push_back(static_cast<char>(0xF0u | (cp >> 18)));
    out.push_back(static_cast<char>(0x80u | ((cp >> 12) & 0x3Fu)));
    out.push_back(static_cast<char>(0x80u | ((cp >> 6) & 0x3Fu)));
    out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
  }
}

void popLastUtf8Codepoint(std::string& buf) {
  if (buf.empty()) return;
  size_t i = buf.size() - 1;
  size_t steps = 0;
  while (i > 0 && steps < 3 && (static_cast<uint8_t>(buf[i]) & 0xC0u) == 0x80u) {
    --i;
    ++steps;
  }
  buf.resize(i);
}

size_t clampUtf8PrefixLen(const std::string& src, size_t max_bytes) {
  const size_t len = src.size();
  size_t n = std::min(len, max_bytes);
  while (n > 0 && n < len && (static_cast<uint8_t>(src[n]) & 0xC0u) == 0x80u) {
    --n;
  }
  return n;
}

uint32_t countUtf8Codepoints(const std::string& s) {
  uint32_t count = 0;
  for (unsigned char c : s) {
    if ((c & 0xC0u) != 0x80u) {
      ++count;
    }
  }
  return count;
}

class SyncCommitBuilder {
 public:
  explicit SyncCommitBuilder(uint32_t seq) : seq_(seq) {
    buf_.resize(OP_COMMIT_HEADER_SIZE, 0);
  }

  uint32_t opCount() const { return op_count_; }

  void setBounds(uint32_t layer_id, double x, double y, double w, double h) {
    const size_t start = beginRecord(OP_CODE_SET_LAYER);
    appendU32(layer_id);
    appendU32(1u);
    appendU16(OP_FIELD_BOUNDS);
    appendU8(OP_VT_RECT);
    appendU8(0);
    appendF64(x);
    appendF64(y);
    appendF64(w);
    appendF64(h);
    endRecord(start);
  }

  void setPosition(uint32_t layer_id, double cx, double cy) {
    const size_t start = beginRecord(OP_CODE_SET_LAYER);
    appendU32(layer_id);
    appendU32(1u);
    appendU16(OP_FIELD_POSITION);
    appendU8(OP_VT_VEC2);
    appendU8(0);
    appendF64(cx);
    appendF64(cy);
    endRecord(start);
  }

  std::vector<uint8_t> finish() {
    const uint32_t magic = OP_COMMIT_MAGIC;
    const uint16_t major = OP_COMMIT_VERSION_MAJOR;
    const uint16_t minor = OP_COMMIT_VERSION_MINOR;
    const uint32_t hdr_size = OP_COMMIT_HEADER_SIZE;
    const uint32_t byte_len = static_cast<uint32_t>(buf_.size());
    std::memcpy(buf_.data() + 0, &magic, 4);
    std::memcpy(buf_.data() + 4, &major, 2);
    std::memcpy(buf_.data() + 6, &minor, 2);
    std::memcpy(buf_.data() + 8, &hdr_size, 4);
    std::memcpy(buf_.data() + 12, &byte_len, 4);
    std::memcpy(buf_.data() + 16, &op_count_, 4);
    std::memcpy(buf_.data() + 20, &seq_, 4);
    return buf_;
  }

 private:
  size_t beginRecord(uint16_t opcode) {
    const size_t start = buf_.size();
    appendU16(opcode);
    appendU16(0);
    appendU32(0);
    return start;
  }

  void endRecord(size_t start) {
    while ((buf_.size() & 3u) != 0) buf_.push_back(0);
    const uint32_t rec_len = static_cast<uint32_t>(buf_.size() - start);
    std::memcpy(buf_.data() + start + 4, &rec_len, 4);
    ++op_count_;
  }

  void appendU8(uint8_t v) { buf_.push_back(v); }
  void appendU16(uint16_t v) {
    const size_t off = buf_.size();
    buf_.resize(off + 2);
    std::memcpy(buf_.data() + off, &v, 2);
  }
  void appendU32(uint32_t v) {
    const size_t off = buf_.size();
    buf_.resize(off + 4);
    std::memcpy(buf_.data() + off, &v, 4);
  }
  void appendF64(double v) {
    const size_t off = buf_.size();
    buf_.resize(off + 8);
    std::memcpy(buf_.data() + off, &v, 8);
  }

  uint32_t seq_ = 1;
  uint32_t op_count_ = 0;
  std::vector<uint8_t> buf_;
};

}  // namespace

struct op_frame_loop {
  op_comp_handle_t compositor = nullptr;
  float viewport_width = 393.0f;
  float viewport_height = 852.0f;
  double default_content_height = 2400.0;
  double last_timestamp_ms = -1.0;

  // Thread-safe locks: state_mu guards frame/layout state; input_mu guards input enqueue
  std::mutex state_mu;
  std::mutex input_mu;
  std::vector<TouchEvent> pending_touches;
  std::vector<KeyEvent> pending_keys;
  std::vector<TextInsertEvent> pending_utf8_inserts;

  // Gesture recognizer state
  bool pointer_down = false;
  float start_x = 0.0f;
  float start_y = 0.0f;
  float last_x = 0.0f;
  float last_y = 0.0f;
  double last_touch_ms = 0.0;
  uint32_t gesture_state = OP_GESTURE_IDLE;
  uint32_t edge_back_triggered = 0;

  // Multiple independent scroll views keyed by layer_id (0 = legacy default scroll view)
  std::unordered_map<uint32_t, ScrollViewState> scroll_views;
  uint32_t primary_scroll_layer_id = 0;
  uint32_t active_scroll_layer_id = 0;

  // Sheet detent & keyboard height springs
  Spring1D sheet_spring{852.0, 0.0, 852.0, 320.0, 30.0, 1.0, 0.05};
  Spring1D keyboard_spring{0.0, 0.0, 0.0, 360.0, 34.0, 1.0, 0.05};
  double last_synced_sheet_y = std::numeric_limits<double>::quiet_NaN();
  uint32_t sync_commit_seq = 100000u;

  // Full UTF-8 software keyboard & IME composition state
  std::string text_buffer;
  std::string ime_marked_text;
  uint32_t ime_cursor_offset = 0;
  uint32_t caret_pos = 0;
  uint32_t caret_visible = 1;
  bool keyboard_visible = false;

  // Flexbox scene layout tree & presentation hit-test rects
  std::vector<op_flex_node_input_t> layout_inputs;
  std::vector<ComputedNodeRect> presentation_rects;
  uint32_t last_hit_node_id = 0;

  ScrollViewState& ensure_scroll_view(uint32_t layer_id) {
    auto it = scroll_views.find(layer_id);
    if (it != scroll_views.end()) return it->second;
    ScrollViewState sv;
    sv.content_height = default_content_height;
    sv.viewport_height = static_cast<double>(viewport_height);
    auto res = scroll_views.emplace(layer_id, sv);
    return res.first->second;
  }

  ScrollViewState& active_scroll_view() {
    const uint32_t target_id =
        active_scroll_layer_id != 0 ? active_scroll_layer_id : primary_scroll_layer_id;
    return ensure_scroll_view(target_id);
  }

  uint32_t find_scrollable_layer_at(float x, float y) const {
    // 1. Check front-most hit node and walk ancestors for OP_FLEX_FLAG_SCROLLABLE
    std::unordered_map<uint32_t, const ComputedNodeRect*> by_id;
    by_id.reserve(presentation_rects.size());
    for (const auto& r : presentation_rects) {
      by_id[r.node_id] = &r;
    }

    for (auto it = presentation_rects.rbegin(); it != presentation_rects.rend(); ++it) {
      const bool inside = (x >= it->x && x <= it->x + it->width &&
                           y >= it->y && y <= it->y + it->height);
      if (!inside) continue;

      if (it->flags & OP_FLEX_FLAG_SCROLLABLE) {
        return it->node_id;
      }

      // Walk up parent chain to find enclosing scroll container
      uint32_t pid = it->parent_id;
      int guard = 0;
      while (pid != 0 && guard++ < 64) {
        auto pit = by_id.find(pid);
        if (pit == by_id.end()) break;
        if (pit->second->flags & OP_FLEX_FLAG_SCROLLABLE) {
          return pit->second->node_id;
        }
        pid = pit->second->parent_id;
      }
    }

    // 2. Fallback: check scrollable containers directly by viewport bounding box
    for (auto it = presentation_rects.rbegin(); it != presentation_rects.rend(); ++it) {
      if ((it->flags & OP_FLEX_FLAG_SCROLLABLE) == 0) continue;
      if (x >= it->x && x <= it->x + it->width) {
        return it->node_id;
      }
    }
    return primary_scroll_layer_id;
  }

  void compute_flexbox_layout() {
    presentation_rects.clear();
    if (layout_inputs.empty()) return;
    presentation_rects.reserve(layout_inputs.size());

    std::unordered_map<uint32_t, std::vector<size_t>> children_by_parent;
    std::unordered_map<uint32_t, size_t> index_by_id;
    for (size_t i = 0; i < layout_inputs.size(); ++i) {
      index_by_id[layout_inputs[i].node_id] = i;
      children_by_parent[layout_inputs[i].parent_id].push_back(i);
    }

    std::vector<ComputedNodeRect> resolved(layout_inputs.size());
    std::vector<uint8_t> visited(layout_inputs.size(), 0);

    auto layout_subtree = [&](auto&& self, size_t idx, float origin_x, float origin_y,
                              float avail_w, float avail_h) -> void {
      if (idx >= layout_inputs.size() || visited[idx]) return;
      visited[idx] = 1;
      const auto& node = layout_inputs[idx];
      const float w = node.width > 0.0f ? node.width : avail_w;
      const float h = node.height > 0.0f ? node.height : avail_h;

      const float pos_x = origin_x;
      float pos_y = origin_y;

      // Apply per-layer scroll offset (each scroll view has independent state keyed by node_id!)
      if (node.flags & OP_FLEX_FLAG_SCROLLABLE) {
        const auto sit = scroll_views.find(node.node_id);
        const double offset_y = (sit != scroll_views.end()) ? sit->second.offset_y : 0.0;
        pos_y -= static_cast<float>(offset_y);
      }
      if (node.flags & OP_FLEX_FLAG_SHEET) {
        pos_y = static_cast<float>(sheet_spring.value);
      }

      resolved[idx] = ComputedNodeRect{node.node_id, node.parent_id, node.flags, pos_x, pos_y, w, h};

      auto it = children_by_parent.find(node.node_id);
      if (it == children_by_parent.end() || it->second.empty()) return;

      const auto& kids = it->second;
      const bool is_row = (node.flags & OP_FLEX_FLAG_ROW) != 0;
      const float pad = std::max(0.0f, node.padding);
      const float gap = std::max(0.0f, node.gap);
      const float inner_w = std::max(0.0f, w - 2.0f * pad);
      const float inner_h = std::max(0.0f, h - 2.0f * pad);

      float fixed_main = 0.0f;
      float total_grow = 0.0f;
      for (size_t ci : kids) {
        if (visited[ci]) continue;
        const auto& c = layout_inputs[ci];
        if (c.flex_grow > 0.0f) {
          total_grow += c.flex_grow;
        } else {
          fixed_main += is_row ? std::max(0.0f, c.width) : std::max(0.0f, c.height);
        }
      }
      const float total_gaps = kids.size() > 1 ? gap * static_cast<float>(kids.size() - 1) : 0.0f;
      const float main_avail = is_row ? inner_w : inner_h;
      const float rem_main = std::max(0.0f, main_avail - fixed_main - total_gaps);

      float cursor = 0.0f;
      for (size_t k = 0; k < kids.size(); ++k) {
        const size_t ci = kids[k];
        if (visited[ci]) continue;
        const auto& c = layout_inputs[ci];
        const float cw = is_row
            ? (c.flex_grow > 0.0f && total_grow > 0.0f
                   ? rem_main * (c.flex_grow / total_grow)
                   : (c.width > 0.0f ? c.width : inner_w))
            : (c.width > 0.0f ? c.width : inner_w);
        const float ch = !is_row
            ? (c.flex_grow > 0.0f && total_grow > 0.0f
                   ? rem_main * (c.flex_grow / total_grow)
                   : (c.height > 0.0f ? c.height : inner_h))
            : (c.height > 0.0f ? c.height : inner_h);

        const float cx = pos_x + pad + (is_row ? cursor : 0.0f);
        const float cy = pos_y + pad + (is_row ? 0.0f : cursor);
        self(self, ci, cx, cy, cw, ch);
        cursor += (is_row ? cw : ch) + gap;
      }
    };

    for (size_t i = 0; i < layout_inputs.size(); ++i) {
      const uint32_t pid = layout_inputs[i].parent_id;
      if (pid == 0 || !index_by_id.count(pid)) {
        layout_subtree(layout_subtree, i, 0.0f, 0.0f, viewport_width, viewport_height);
      }
    }
    for (size_t i = 0; i < layout_inputs.size(); ++i) {
      if (!visited[i]) {
        layout_subtree(layout_subtree, i, 0.0f, 0.0f, viewport_width, viewport_height);
      }
    }

    presentation_rects = std::move(resolved);
  }

  uint32_t hit_test_presentation(float x, float y) const {
    for (auto it = presentation_rects.rbegin(); it != presentation_rects.rend(); ++it) {
      if ((it->flags & OP_FLEX_FLAG_HIT_TESTABLE) == 0) continue;
      if (x >= it->x && x <= it->x + it->width && y >= it->y && y <= it->y + it->height) {
        return it->node_id;
      }
    }
    return 0;
  }

  // Sync changed scroll view bounds & sheet positions directly into op_compositor.
  // Returns true if an OPCM commit was submitted and rendered; false if nothing to sync.
  bool sync_compositor_layers_locked(double frame_time_sec, int32_t* out_rc) {
    if (out_rc) *out_rc = OP_COMP_OK;
#if defined(OP_FRAME_LOOP_STANDALONE)
    (void)frame_time_sec;
    return false;
#else
    if (compositor == nullptr) return false;

    SyncCommitBuilder builder(++sync_commit_seq);

    // 1. Sync every scroll view whose layer_id exists in the attached op_compositor
    for (auto& kv : scroll_views) {
      const uint32_t layer_id = kv.first;
      if (layer_id == 0) continue;
      auto& sv = kv.second;
      if (std::isfinite(sv.last_synced_offset_y) &&
          std::fabs(sv.last_synced_offset_y - sv.offset_y) < 1e-4) {
        continue;
      }
      op_comp_presentation_t pres{};
      if (op_comp_get_presentation_layer(compositor, layer_id, frame_time_sec, &pres) == OP_COMP_OK) {
        builder.setBounds(layer_id, pres.bounds_x, sv.offset_y, pres.bounds_w, pres.bounds_h);
        sv.last_synced_offset_y = sv.offset_y;
      }
    }

    // 2. Sync any sheet node whose layer_id exists in the attached op_compositor
    if (!std::isfinite(last_synced_sheet_y) ||
        std::fabs(last_synced_sheet_y - sheet_spring.value) >= 1e-4) {
      for (const auto& node : layout_inputs) {
        if ((node.flags & OP_FLEX_FLAG_SHEET) == 0) continue;
        op_comp_presentation_t pres{};
        if (op_comp_get_presentation_layer(compositor, node.node_id, frame_time_sec, &pres) == OP_COMP_OK) {
          const double h = pres.bounds_h > 0.0 ? pres.bounds_h : static_cast<double>(node.height);
          builder.setPosition(node.node_id, pres.pos_x, sheet_spring.value + h * 0.5);
          last_synced_sheet_y = sheet_spring.value;
        }
      }
    }

    if (builder.opCount() == 0) {
      return false;
    }

    auto commit_buf = builder.finish();
    const int32_t rc = op_comp_commit_and_render(
        compositor,
        commit_buf.data(),
        commit_buf.size(),
        frame_time_sec,
        OP_COMP_FLAG_NONE);
    if (out_rc) *out_rc = rc;
    return true;
#endif
  }
};

extern "C" {

OP_COMP_API op_frame_loop_handle_t op_frame_loop_create(
    op_comp_handle_t compositor,
    float viewport_width,
    float viewport_height) {
  if (!std::isfinite(viewport_width) || !std::isfinite(viewport_height) ||
      viewport_width <= 0.0f || viewport_height <= 0.0f) {
    return nullptr;
  }
  auto* loop = new op_frame_loop();
  loop->compositor = compositor;
  loop->viewport_width = viewport_width;
  loop->viewport_height = viewport_height;
  loop->sheet_spring.value = static_cast<double>(viewport_height);
  loop->sheet_spring.target = static_cast<double>(viewport_height);
  loop->ensure_scroll_view(0);
  return loop;
}

OP_COMP_API void op_frame_loop_destroy(op_frame_loop_handle_t handle) {
  delete handle;
}

OP_COMP_API int32_t op_frame_loop_detach_compositor(op_frame_loop_handle_t handle) {
  if (!handle) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->state_mu);
  handle->compositor = nullptr;
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_set_layout_nodes(
    op_frame_loop_handle_t handle,
    const op_flex_node_input_t* nodes,
    uint32_t count) {
  if (!handle) return OP_COMP_ERR_INVALID_ARG;
  if (count > 0 && !nodes) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->state_mu);
  handle->layout_inputs.assign(nodes, nodes + count);

  uint32_t first_scrollable = 0;
  for (const auto& n : handle->layout_inputs) {
    if ((n.flags & OP_FLEX_FLAG_SCROLLABLE) == 0) continue;
    if (first_scrollable == 0) first_scrollable = n.node_id;
    auto it = handle->scroll_views.find(n.node_id);
    if (it == handle->scroll_views.end()) {
      ScrollViewState sv;
      sv.content_height = n.height > 0.0f ? static_cast<double>(n.height) : handle->default_content_height;
      sv.viewport_height = static_cast<double>(handle->viewport_height);
      handle->scroll_views.emplace(n.node_id, sv);
    }
  }
  if (first_scrollable != 0) {
    handle->primary_scroll_layer_id = first_scrollable;
    if (handle->active_scroll_layer_id == 0) {
      handle->active_scroll_layer_id = first_scrollable;
    }
  }

  handle->compute_flexbox_layout();
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_set_scroll_bounds(
    op_frame_loop_handle_t handle,
    double content_height,
    double viewport_height) {
  if (!handle || !std::isfinite(content_height) || !std::isfinite(viewport_height) ||
      content_height < 0.0 || viewport_height <= 0.0) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  std::lock_guard<std::mutex> lock(handle->state_mu);
  handle->default_content_height = content_height;
  handle->viewport_height = static_cast<float>(viewport_height);
  auto& primary = handle->ensure_scroll_view(handle->primary_scroll_layer_id);
  primary.content_height = content_height;
  primary.viewport_height = viewport_height;
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_set_layer_scroll_bounds(
    op_frame_loop_handle_t handle,
    uint32_t layer_id,
    double content_height,
    double viewport_height) {
  if (!handle || !std::isfinite(content_height) || !std::isfinite(viewport_height) ||
      content_height < 0.0 || viewport_height <= 0.0) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  std::lock_guard<std::mutex> lock(handle->state_mu);
  auto& sv = handle->ensure_scroll_view(layer_id);
  sv.content_height = content_height;
  sv.viewport_height = viewport_height;
  if (handle->primary_scroll_layer_id == 0 && layer_id != 0) {
    handle->primary_scroll_layer_id = layer_id;
  }
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_set_layer_scroll_offset(
    op_frame_loop_handle_t handle,
    uint32_t layer_id,
    double offset_y,
    double velocity_y) {
  if (!handle || !std::isfinite(offset_y) || !std::isfinite(velocity_y)) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  std::lock_guard<std::mutex> lock(handle->state_mu);
  auto& sv = handle->ensure_scroll_view(layer_id);
  sv.offset_y = offset_y;
  sv.velocity_y = velocity_y;
  handle->compute_flexbox_layout();
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_get_layer_scroll_offset(
    op_frame_loop_handle_t handle,
    uint32_t layer_id,
    double* out_offset_y,
    double* out_velocity_y) {
  if (!handle) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->state_mu);
  const auto it = handle->scroll_views.find(layer_id);
  const double off = (it != handle->scroll_views.end()) ? it->second.offset_y : 0.0;
  const double vel = (it != handle->scroll_views.end()) ? it->second.velocity_y : 0.0;
  if (out_offset_y) *out_offset_y = off;
  if (out_velocity_y) *out_velocity_y = vel;
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_set_sheet_detent(
    op_frame_loop_handle_t handle,
    double target_y) {
  if (!handle || !std::isfinite(target_y)) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->state_mu);
  handle->sheet_spring.target = target_y;
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_set_keyboard_visible(
    op_frame_loop_handle_t handle,
    uint32_t visible,
    double target_height) {
  if (!handle || !std::isfinite(target_height)) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->state_mu);
  handle->keyboard_visible = (visible != 0);
  handle->keyboard_spring.target = handle->keyboard_visible ? std::max(0.0, target_height) : 0.0;
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_push_touch(
    op_frame_loop_handle_t handle,
    uint32_t phase,
    float x,
    float y,
    double timestamp_ms) {
  if (!handle || !std::isfinite(x) || !std::isfinite(y) || !std::isfinite(timestamp_ms)) {
    return OP_COMP_ERR_INVALID_ARG;
  }
  std::lock_guard<std::mutex> lock(handle->input_mu);
  handle->pending_touches.push_back(TouchEvent{phase, x, y, timestamp_ms});
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_push_key(
    op_frame_loop_handle_t handle,
    uint32_t codepoint,
    uint32_t is_backspace) {
  if (!handle) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->input_mu);
  handle->pending_keys.push_back(KeyEvent{codepoint, is_backspace});
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_push_utf8(
    op_frame_loop_handle_t handle,
    const char* utf8,
    size_t len) {
  if (!handle || (len > 0 && !utf8)) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->input_mu);
  handle->pending_utf8_inserts.push_back(TextInsertEvent{std::string(utf8 ? utf8 : "", len), false});
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_set_ime_marked_text(
    op_frame_loop_handle_t handle,
    const char* utf8,
    size_t len,
    uint32_t cursor_offset) {
  if (!handle || (len > 0 && !utf8)) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->state_mu);
  handle->ime_marked_text.assign(utf8 ? utf8 : "", len);
  handle->ime_cursor_offset = cursor_offset;
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_commit_ime_text(
    op_frame_loop_handle_t handle,
    const char* utf8,
    size_t len) {
  if (!handle || (len > 0 && !utf8)) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->input_mu);
  handle->pending_utf8_inserts.push_back(TextInsertEvent{std::string(utf8 ? utf8 : "", len), true});
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_get_ime_marked_text(
    op_frame_loop_handle_t handle,
    char* out_buf,
    size_t out_cap,
    size_t* out_len) {
  if (!handle) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->state_mu);
  const size_t len = handle->ime_marked_text.size();
  if (out_len) *out_len = len;
  if (out_buf && out_cap > 0) {
    const size_t n = clampUtf8PrefixLen(handle->ime_marked_text, out_cap - 1);
    if (n > 0) std::memcpy(out_buf, handle->ime_marked_text.data(), n);
    out_buf[n] = '\0';
  }
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_sync_compositor_layers(
    op_frame_loop_handle_t handle,
    double frame_time_sec) {
  if (!handle || !std::isfinite(frame_time_sec)) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->state_mu);
  int32_t rc = OP_COMP_OK;
  handle->sync_compositor_layers_locked(frame_time_sec, &rc);
  return rc;
}

OP_COMP_API int32_t op_frame_loop_step(
    op_frame_loop_handle_t handle,
    uint64_t frame_number,
    double display_timestamp_ms,
    op_frame_telemetry_t* out_telemetry) {
  if (!handle || !std::isfinite(display_timestamp_ms)) return OP_COMP_ERR_INVALID_ARG;

  std::lock_guard<std::mutex> state_lock(handle->state_mu);
  const auto t0 = std::chrono::steady_clock::now();

  double dt_ms = (handle->last_timestamp_ms >= 0.0)
      ? (display_timestamp_ms - handle->last_timestamp_ms)
      : (1000.0 / 120.0);
  if (!(dt_ms > 0.0)) dt_ms = 1000.0 / 120.0;
  dt_ms = std::min(dt_ms, 50.0);
  const double dt_sec = dt_ms / 1000.0;
  handle->last_timestamp_ms = display_timestamp_ms;

  // 1. Drain C++ input queues (touches, Unicode keys & IME UTF-8 inserts)
  std::vector<TouchEvent> touches;
  std::vector<KeyEvent> keys;
  std::vector<TextInsertEvent> utf8_inserts;
  {
    std::lock_guard<std::mutex> lock(handle->input_mu);
    touches.swap(handle->pending_touches);
    keys.swap(handle->pending_keys);
    utf8_inserts.swap(handle->pending_utf8_inserts);
  }

  handle->edge_back_triggered = 0;
  if (touches.empty() && !handle->pointer_down &&
      (handle->gesture_state == OP_GESTURE_TAP || handle->gesture_state == OP_GESTURE_EDGE_BACK)) {
    handle->gesture_state = OP_GESTURE_IDLE;
  }

  // 2. Gesture recognizer (tap, per-scroll-view pan/scroll drag, left-edge interactive back swipe)
  for (const auto& ev : touches) {
    if (ev.phase == OP_TOUCH_BEGAN) {
      handle->pointer_down = true;
      handle->start_x = ev.x;
      handle->start_y = ev.y;
      handle->last_x = ev.x;
      handle->last_y = ev.y;
      handle->last_touch_ms = ev.timestamp_ms;
      handle->gesture_state = OP_GESTURE_IDLE;
      handle->last_hit_node_id = handle->hit_test_presentation(ev.x, ev.y);
      handle->active_scroll_layer_id = handle->find_scrollable_layer_at(ev.x, ev.y);
      handle->active_scroll_view().velocity_y = 0.0;
    } else if (ev.phase == OP_TOUCH_MOVED && handle->pointer_down) {
      const float dy = ev.y - handle->last_y;
      const float total_dx = ev.x - handle->start_x;
      const float total_dy = ev.y - handle->start_y;
      const double ev_dt_sec = std::max(0.001, (ev.timestamp_ms - handle->last_touch_ms) / 1000.0);

      if (handle->start_x <= kEdgeBackMarginPt && total_dx > 12.0f &&
          std::fabs(total_dx) > std::fabs(total_dy)) {
        handle->gesture_state = OP_GESTURE_EDGE_BACK;
        if (total_dx >= kEdgeBackTriggerDeltaPt) {
          handle->edge_back_triggered = 1;
        }
      } else if (std::fabs(total_dy) > kTapSlopPt || handle->gesture_state == OP_GESTURE_PAN_SCROLL) {
        handle->gesture_state = OP_GESTURE_PAN_SCROLL;
        auto& sv = handle->active_scroll_view();
        const double max_scroll = std::max(0.0, sv.content_height - sv.viewport_height);
        double delta_scroll = -static_cast<double>(dy);
        if (sv.offset_y < 0.0 || sv.offset_y > max_scroll) {
          delta_scroll *= 0.55;  // iOS rubber-band resistance
        }
        sv.offset_y += delta_scroll;
        sv.velocity_y = delta_scroll / ev_dt_sec;
      }

      handle->last_x = ev.x;
      handle->last_y = ev.y;
      handle->last_touch_ms = ev.timestamp_ms;
    } else if ((ev.phase == OP_TOUCH_ENDED || ev.phase == OP_TOUCH_CANCELLED) && handle->pointer_down) {
      const float total_dx = ev.x - handle->start_x;
      const float total_dy = ev.y - handle->start_y;
      const auto& sv = handle->active_scroll_view();
      if (handle->gesture_state == OP_GESTURE_IDLE &&
          std::hypot(total_dx, total_dy) <= kTapSlopPt &&
          ev.phase == OP_TOUCH_ENDED) {
        handle->gesture_state = OP_GESTURE_TAP;
        handle->last_hit_node_id = handle->hit_test_presentation(ev.x, ev.y);
      } else if (handle->gesture_state == OP_GESTURE_EDGE_BACK) {
        if (total_dx >= kEdgeBackTriggerDeltaPt) {
          handle->edge_back_triggered = 1;
        }
      } else if (handle->gesture_state == OP_GESTURE_PAN_SCROLL && std::fabs(sv.velocity_y) > 20.0) {
        handle->gesture_state = OP_GESTURE_MOMENTUM;
      } else {
        handle->gesture_state = OP_GESTURE_IDLE;
      }
      handle->pointer_down = false;
    }
  }

  // 3. Full UTF-8 & IME software keyboard + caret processing (no ASCII-only drop!)
  for (const auto& k : keys) {
    if (k.is_backspace) {
      if (!handle->ime_marked_text.empty()) {
        popLastUtf8Codepoint(handle->ime_marked_text);
      } else {
        popLastUtf8Codepoint(handle->text_buffer);
      }
    } else {
      appendUtf8Codepoint(handle->text_buffer, k.codepoint);
    }
  }
  for (const auto& ins : utf8_inserts) {
    if (ins.clear_marked) {
      handle->ime_marked_text.clear();
      handle->ime_cursor_offset = 0;
    }
    handle->text_buffer.append(ins.utf8);
  }
  handle->caret_pos = countUtf8Codepoints(handle->text_buffer);

  const double blink_mod = std::fmod(std::max(0.0, display_timestamp_ms), 2.0 * kCaretBlinkPeriodMs);
  handle->caret_visible = handle->keyboard_visible ? (blink_mod < kCaretBlinkPeriodMs ? 1u : 0u) : 0u;

  // 4. Independent multi-scroll-view momentum & rubber-band springs + sheet & keyboard springs
  uint32_t active_springs = 0;
  bool any_scroll_momentum = false;
  for (auto& kv : handle->scroll_views) {
    const uint32_t lid = kv.first;
    auto& sv = kv.second;
    if (handle->pointer_down && lid == handle->active_scroll_layer_id) {
      continue;
    }
    const double max_scroll = std::max(0.0, sv.content_height - sv.viewport_height);
    if (sv.offset_y < 0.0 || sv.offset_y > max_scroll) {
      const double target = (sv.offset_y < 0.0) ? 0.0 : max_scroll;
      Spring1D bounce{sv.offset_y, sv.velocity_y, target, 240.0, 28.0, 1.0, 0.1};
      const bool running = bounce.step(dt_sec);
      sv.offset_y = bounce.value;
      sv.velocity_y = bounce.velocity;
      if (running) {
        active_springs += 1;
        any_scroll_momentum = true;
      }
    } else if (std::fabs(sv.velocity_y) > 5.0) {
      // iOS UIScrollView normal deceleration rate: 0.998^dt_ms
      const double decay = std::pow(0.998, dt_ms);
      sv.offset_y += sv.velocity_y * dt_sec;
      sv.velocity_y *= decay;
      if (std::fabs(sv.velocity_y) <= 5.0) {
        sv.velocity_y = 0.0;
      } else {
        active_springs += 1;
        any_scroll_momentum = true;
      }
    }
  }
  if (!handle->pointer_down && handle->gesture_state == OP_GESTURE_MOMENTUM && !any_scroll_momentum) {
    handle->gesture_state = OP_GESTURE_IDLE;
  } else if (!handle->pointer_down && any_scroll_momentum &&
             handle->gesture_state == OP_GESTURE_IDLE) {
    handle->gesture_state = OP_GESTURE_MOMENTUM;
  }

  if (handle->sheet_spring.step(dt_sec)) active_springs += 1;
  if (handle->keyboard_spring.step(dt_sec)) active_springs += 1;

  // 5. C++ Flexbox Layout (applying live per-layer scroll & sheet presentation offsets)
  handle->compute_flexbox_layout();

  // 6. Sync live layers into op_compositor & Paint/Present (when attached)
  uint32_t presented = 0;
#if !defined(OP_FRAME_LOOP_STANDALONE)
  if (handle->compositor != nullptr) {
    const double frame_time_sec = display_timestamp_ms / 1000.0;
    int32_t sync_rc = OP_COMP_OK;
    if (handle->sync_compositor_layers_locked(frame_time_sec, &sync_rc)) {
      presented = (sync_rc == OP_COMP_OK) ? 1u : 0u;
    } else {
      const int32_t rc = op_comp_tick_and_render(
          handle->compositor,
          frame_time_sec,
          OP_COMP_FLAG_NONE);
      presented = (rc == OP_COMP_OK) ? 1u : 0u;
    }
  } else {
    presented = 1u;
  }
#else
  presented = 1u;
#endif

  const auto t1 = std::chrono::steady_clock::now();
  const double duration_us =
      std::chrono::duration<double, std::micro>(t1 - t0).count();

  const auto& active_sv = handle->active_scroll_view();
  if (out_telemetry != nullptr) {
    out_telemetry->struct_size = static_cast<uint32_t>(sizeof(op_frame_telemetry_t));
    out_telemetry->ts_boundary_calls = 0u;  // Strictly ZERO JS/TS boundary calls in C++ frame loop!
    out_telemetry->frame_number = frame_number;
    out_telemetry->display_timestamp_ms = display_timestamp_ms;
    out_telemetry->frame_duration_us = duration_us;
    out_telemetry->scroll_offset_y = active_sv.offset_y;
    out_telemetry->scroll_velocity_y = active_sv.velocity_y;
    out_telemetry->sheet_detent_y = handle->sheet_spring.value;
    out_telemetry->keyboard_height = handle->keyboard_spring.value;
    out_telemetry->active_springs = active_springs;
    out_telemetry->gesture_state = handle->gesture_state;
    out_telemetry->caret_visible = handle->caret_visible;
    out_telemetry->caret_pos = handle->caret_pos;
    out_telemetry->hit_node_id = handle->last_hit_node_id;
    out_telemetry->layout_node_count = static_cast<uint32_t>(handle->presentation_rects.size());
    out_telemetry->presented = presented;
    out_telemetry->edge_back_triggered = handle->edge_back_triggered;
  }

  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_run_batch(
    op_frame_loop_handle_t handle,
    uint32_t frame_count,
    double start_timestamp_ms,
    double frame_interval_ms,
    op_frame_batch_summary_t* out_summary) {
  if (!handle || frame_count == 0 || frame_count > 1000000u ||
      !std::isfinite(start_timestamp_ms) || !std::isfinite(frame_interval_ms) ||
      !(frame_interval_ms > 0.0)) {
    return OP_COMP_ERR_INVALID_ARG;
  }

  std::vector<double> durations;
  durations.reserve(frame_count);
  uint32_t under_budget = 0;
  uint32_t ts_calls_total = 0;
  double sum_us = 0.0;
  double max_us = 0.0;
  op_frame_telemetry_t last{};

  for (uint32_t i = 0; i < frame_count; ++i) {
    const double ts = start_timestamp_ms + static_cast<double>(i) * frame_interval_ms;
    const int32_t rc = op_frame_loop_step(handle, static_cast<uint64_t>(i + 1), ts, &last);
    if (rc != OP_COMP_OK) return rc;
    durations.push_back(last.frame_duration_us);
    sum_us += last.frame_duration_us;
    if (last.frame_duration_us > max_us) max_us = last.frame_duration_us;
    if (last.frame_duration_us < kBudget120HzUs) under_budget += 1;
    ts_calls_total += last.ts_boundary_calls;
  }

  std::sort(durations.begin(), durations.end());
  const size_t p99_idx = std::min(
      durations.size() - 1,
      static_cast<size_t>(std::ceil(static_cast<double>(durations.size()) * 0.99)) - 1);

  if (out_summary != nullptr) {
    out_summary->struct_size = static_cast<uint32_t>(sizeof(op_frame_batch_summary_t));
    out_summary->frames_executed = frame_count;
    out_summary->frames_under_budget = under_budget;
    out_summary->ts_boundary_calls_total = ts_calls_total;
    out_summary->avg_frame_us = sum_us / static_cast<double>(frame_count);
    out_summary->max_frame_us = max_us;
    out_summary->p99_frame_us = durations[p99_idx];
    out_summary->final_scroll_offset_y = last.scroll_offset_y;
    out_summary->final_sheet_detent_y = last.sheet_detent_y;
    out_summary->final_keyboard_height = last.keyboard_height;
  }
  return OP_COMP_OK;
}

OP_COMP_API uint32_t op_frame_loop_hit_test(
    op_frame_loop_handle_t handle,
    float x,
    float y) {
  if (!handle) return 0u;
  std::lock_guard<std::mutex> lock(handle->state_mu);
  return handle->hit_test_presentation(x, y);
}

OP_COMP_API int32_t op_frame_loop_get_layout_rects(
    op_frame_loop_handle_t handle,
    op_layout_rect_out_t* out_rects,
    uint32_t max_count,
    uint32_t* out_actual_count) {
  if (!handle) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->state_mu);
  const uint32_t actual = static_cast<uint32_t>(handle->presentation_rects.size());
  if (out_actual_count != nullptr) *out_actual_count = actual;
  if (out_rects != nullptr && max_count > 0) {
    const uint32_t to_copy = std::min(actual, max_count);
    for (uint32_t i = 0; i < to_copy; ++i) {
      const auto& r = handle->presentation_rects[i];
      out_rects[i] = op_layout_rect_out_t{r.node_id, 0u, r.x, r.y, r.width, r.height};
    }
  }
  return OP_COMP_OK;
}

OP_COMP_API int32_t op_frame_loop_get_text(
    op_frame_loop_handle_t handle,
    char* out_buf,
    size_t out_cap,
    size_t* out_len) {
  if (!handle) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->state_mu);
  const size_t len = handle->text_buffer.size();
  if (out_len != nullptr) *out_len = len;
  if (out_buf != nullptr && out_cap > 0) {
    const size_t n = clampUtf8PrefixLen(handle->text_buffer, out_cap - 1);
    if (n > 0) std::memcpy(out_buf, handle->text_buffer.data(), n);
    out_buf[n] = '\0';
  }
  return OP_COMP_OK;
}

}  // extern "C"
