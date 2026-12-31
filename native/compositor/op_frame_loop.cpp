#include "op_frame_loop.h"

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

struct ComputedNodeRect {
  uint32_t node_id = 0;
  uint32_t flags = 0;
  float x = 0.0f;
  float y = 0.0f;
  float width = 0.0f;
  float height = 0.0f;
};

}  // namespace

struct op_frame_loop {
  op_comp_handle_t compositor = nullptr;
  float viewport_width = 393.0f;
  float viewport_height = 852.0f;
  double content_height = 2400.0;
  double last_timestamp_ms = -1.0;

  // Thread-safe locks: state_mu guards frame/layout state; input_mu guards lock-free input enqueue
  std::mutex state_mu;
  std::mutex input_mu;
  std::vector<TouchEvent> pending_touches;
  std::vector<KeyEvent> pending_keys;

  // Gesture recognizer state
  bool pointer_down = false;
  float start_x = 0.0f;
  float start_y = 0.0f;
  float last_x = 0.0f;
  float last_y = 0.0f;
  double last_touch_ms = 0.0;
  uint32_t gesture_state = OP_GESTURE_IDLE;
  uint32_t edge_back_triggered = 0;

  // Scroll momentum + overscroll bounce-back spring
  double scroll_offset_y = 0.0;
  double scroll_velocity_y = 0.0;  // pt/sec
  Spring1D sheet_spring{852.0, 0.0, 852.0, 320.0, 30.0, 1.0, 0.05};
  Spring1D keyboard_spring{0.0, 0.0, 0.0, 360.0, 34.0, 1.0, 0.05};

  // Software keyboard & caret state
  std::string text_buffer;
  uint32_t caret_pos = 0;
  uint32_t caret_visible = 1;
  bool keyboard_visible = false;

  // Flexbox scene layout tree & presentation hit-test rects
  std::vector<op_flex_node_input_t> layout_inputs;
  std::vector<ComputedNodeRect> presentation_rects;
  uint32_t last_hit_node_id = 0;

  void compute_flexbox_layout() {
    presentation_rects.clear();
    if (layout_inputs.empty()) return;
    presentation_rects.reserve(layout_inputs.size());

    // Map parent_id -> children indices
    std::unordered_map<uint32_t, std::vector<size_t>> children_by_parent;
    std::unordered_map<uint32_t, size_t> index_by_id;
    for (size_t i = 0; i < layout_inputs.size(); ++i) {
      index_by_id[layout_inputs[i].node_id] = i;
      children_by_parent[layout_inputs[i].parent_id].push_back(i);
    }

    std::vector<ComputedNodeRect> resolved(layout_inputs.size());
    std::vector<uint8_t> visited(layout_inputs.size(), 0);

    auto layout_subtree = [&](auto&& self, size_t idx, float origin_x, float origin_y, float avail_w, float avail_h) -> void {
      if (idx >= layout_inputs.size() || visited[idx]) return;
      visited[idx] = 1;
      const auto& node = layout_inputs[idx];
      float w = node.width > 0.0f ? node.width : avail_w;
      float h = node.height > 0.0f ? node.height : avail_h;

      float pos_x = origin_x;
      float pos_y = origin_y;

      // Apply live presentation-layer transforms directly in C++!
      if (node.flags & OP_FLEX_FLAG_SCROLLABLE) {
        pos_y -= static_cast<float>(scroll_offset_y);
      }
      if (node.flags & OP_FLEX_FLAG_SHEET) {
        pos_y = static_cast<float>(sheet_spring.value);
      }

      resolved[idx] = ComputedNodeRect{node.node_id, node.flags, pos_x, pos_y, w, h};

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
        float cw = is_row
            ? (c.flex_grow > 0.0f && total_grow > 0.0f ? rem_main * (c.flex_grow / total_grow) : (c.width > 0.0f ? c.width : inner_w))
            : (c.width > 0.0f ? c.width : inner_w);
        float ch = !is_row
            ? (c.flex_grow > 0.0f && total_grow > 0.0f ? rem_main * (c.flex_grow / total_grow) : (c.height > 0.0f ? c.height : inner_h))
            : (c.height > 0.0f ? c.height : inner_h);

        const float cx = pos_x + pad + (is_row ? cursor : 0.0f);
        const float cy = pos_y + pad + (is_row ? 0.0f : cursor);
        self(self, ci, cx, cy, cw, ch);
        cursor += (is_row ? cw : ch) + gap;
      }
    };

    // Layout all roots (parent_id == 0 or unknown parent) and break any cycles safely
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
    // Reverse paint order (front-most hit-testable presentation layer wins)
    for (auto it = presentation_rects.rbegin(); it != presentation_rects.rend(); ++it) {
      if ((it->flags & OP_FLEX_FLAG_HIT_TESTABLE) == 0) continue;
      if (x >= it->x && x <= it->x + it->width && y >= it->y && y <= it->y + it->height) {
        return it->node_id;
      }
    }
    return 0;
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
  return loop;
}

OP_COMP_API void op_frame_loop_destroy(op_frame_loop_handle_t handle) {
  delete handle;
}

OP_COMP_API int32_t op_frame_loop_set_layout_nodes(
    op_frame_loop_handle_t handle,
    const op_flex_node_input_t* nodes,
    uint32_t count) {
  if (!handle) return OP_COMP_ERR_INVALID_ARG;
  if (count > 0 && !nodes) return OP_COMP_ERR_INVALID_ARG;
  std::lock_guard<std::mutex> lock(handle->state_mu);
  handle->layout_inputs.assign(nodes, nodes + count);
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
  handle->content_height = content_height;
  handle->viewport_height = static_cast<float>(viewport_height);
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
  if (!handle) return OP_COMP_ERR_INVALID_ARG;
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

  // 1. Drain C++ input queues (touches & software keyboard keys)
  std::vector<TouchEvent> touches;
  std::vector<KeyEvent> keys;
  {
    std::lock_guard<std::mutex> lock(handle->input_mu);
    touches.swap(handle->pending_touches);
    keys.swap(handle->pending_keys);
  }

  handle->edge_back_triggered = 0;
  if (touches.empty() && !handle->pointer_down &&
      (handle->gesture_state == OP_GESTURE_TAP || handle->gesture_state == OP_GESTURE_EDGE_BACK)) {
    handle->gesture_state = OP_GESTURE_IDLE;
  }

  // 2. Gesture recognizer (tap, pan/scroll drag, left-edge interactive back swipe)
  for (const auto& ev : touches) {
    if (ev.phase == OP_TOUCH_BEGAN) {
      handle->pointer_down = true;
      handle->start_x = ev.x;
      handle->start_y = ev.y;
      handle->last_x = ev.x;
      handle->last_y = ev.y;
      handle->last_touch_ms = ev.timestamp_ms;
      handle->scroll_velocity_y = 0.0;
      handle->gesture_state = OP_GESTURE_IDLE;
      handle->last_hit_node_id = handle->hit_test_presentation(ev.x, ev.y);
    } else if (ev.phase == OP_TOUCH_MOVED && handle->pointer_down) {
      const float dy = ev.y - handle->last_y;
      const float total_dx = ev.x - handle->start_x;
      const float total_dy = ev.y - handle->start_y;
      const double ev_dt_sec = std::max(0.001, (ev.timestamp_ms - handle->last_touch_ms) / 1000.0);

      if (handle->start_x <= kEdgeBackMarginPt && total_dx > 12.0f && std::fabs(total_dx) > std::fabs(total_dy)) {
        handle->gesture_state = OP_GESTURE_EDGE_BACK;
        if (total_dx >= kEdgeBackTriggerDeltaPt) {
          handle->edge_back_triggered = 1;
        }
      } else if (std::fabs(total_dy) > kTapSlopPt || handle->gesture_state == OP_GESTURE_PAN_SCROLL) {
        handle->gesture_state = OP_GESTURE_PAN_SCROLL;
        // Dragging finger upward (dy < 0) scrolls content downward (scroll_offset_y increases)
        const double max_scroll = std::max(0.0, handle->content_height - static_cast<double>(handle->viewport_height));
        double delta_scroll = -static_cast<double>(dy);
        if (handle->scroll_offset_y < 0.0 || handle->scroll_offset_y > max_scroll) {
          delta_scroll *= 0.55;  // iOS rubber-band resistance
        }
        handle->scroll_offset_y += delta_scroll;
        handle->scroll_velocity_y = delta_scroll / ev_dt_sec;
      }

      handle->last_x = ev.x;
      handle->last_y = ev.y;
      handle->last_touch_ms = ev.timestamp_ms;
    } else if ((ev.phase == OP_TOUCH_ENDED || ev.phase == OP_TOUCH_CANCELLED) && handle->pointer_down) {
      const float total_dx = ev.x - handle->start_x;
      const float total_dy = ev.y - handle->start_y;
      if (handle->gesture_state == OP_GESTURE_IDLE &&
          std::hypot(total_dx, total_dy) <= kTapSlopPt &&
          ev.phase == OP_TOUCH_ENDED) {
        handle->gesture_state = OP_GESTURE_TAP;
        handle->last_hit_node_id = handle->hit_test_presentation(ev.x, ev.y);
      } else if (handle->gesture_state == OP_GESTURE_EDGE_BACK) {
        if (total_dx >= kEdgeBackTriggerDeltaPt) {
          handle->edge_back_triggered = 1;
        }
      } else if (handle->gesture_state == OP_GESTURE_PAN_SCROLL && std::fabs(handle->scroll_velocity_y) > 20.0) {
        handle->gesture_state = OP_GESTURE_MOMENTUM;
      } else {
        handle->gesture_state = OP_GESTURE_IDLE;
      }
      handle->pointer_down = false;
    }
  }

  // 3. Software keyboard & caret processing
  for (const auto& k : keys) {
    if (k.is_backspace) {
      if (!handle->text_buffer.empty()) {
        handle->text_buffer.pop_back();
      }
    } else if (k.codepoint >= 32 && k.codepoint < 127) {
      handle->text_buffer.push_back(static_cast<char>(k.codepoint));
    }
    handle->caret_pos = static_cast<uint32_t>(handle->text_buffer.size());
  }
  const double blink_mod = std::fmod(std::max(0.0, display_timestamp_ms), 2.0 * kCaretBlinkPeriodMs);
  handle->caret_visible = handle->keyboard_visible ? (blink_mod < kCaretBlinkPeriodMs ? 1u : 0u) : 0u;

  // 4. Scroll momentum & rubber-band spring + sheet detent + keyboard height springs
  uint32_t active_springs = 0;
  const double max_scroll = std::max(0.0, handle->content_height - static_cast<double>(handle->viewport_height));
  if (!handle->pointer_down) {
    if (handle->scroll_offset_y < 0.0 || handle->scroll_offset_y > max_scroll) {
      // Overscroll bounce-back spring toward clamped boundary
      const double target = (handle->scroll_offset_y < 0.0) ? 0.0 : max_scroll;
      Spring1D bounce{handle->scroll_offset_y, handle->scroll_velocity_y, target, 240.0, 28.0, 1.0, 0.1};
      const bool running = bounce.step(dt_sec);
      handle->scroll_offset_y = bounce.value;
      handle->scroll_velocity_y = bounce.velocity;
      if (running) {
        active_springs += 1;
        handle->gesture_state = OP_GESTURE_MOMENTUM;
      } else {
        handle->gesture_state = OP_GESTURE_IDLE;
      }
    } else if (std::fabs(handle->scroll_velocity_y) > 5.0) {
      // iOS UIScrollView normal deceleration rate: 0.998^dt_ms
      const double decay = std::pow(0.998, dt_ms);
      handle->scroll_offset_y += handle->scroll_velocity_y * dt_sec;
      handle->scroll_velocity_y *= decay;
      if (std::fabs(handle->scroll_velocity_y) <= 5.0) {
        handle->scroll_velocity_y = 0.0;
        handle->gesture_state = OP_GESTURE_IDLE;
      } else {
        active_springs += 1;
        handle->gesture_state = OP_GESTURE_MOMENTUM;
      }
    }
  }

  if (handle->sheet_spring.step(dt_sec)) active_springs += 1;
  if (handle->keyboard_spring.step(dt_sec)) active_springs += 1;

  // 5. C++ Flexbox Layout (applying live scroll & sheet presentation offsets)
  handle->compute_flexbox_layout();

  // 6. Paint & Present via native Skia compositor (when attached)
  uint32_t presented = 0;
#if !defined(OP_FRAME_LOOP_STANDALONE)
  if (handle->compositor != nullptr) {
    const int32_t rc = op_comp_tick_and_render(
        handle->compositor,
        display_timestamp_ms / 1000.0,
        OP_COMP_FLAG_NONE);
    presented = (rc == OP_COMP_OK) ? 1u : 0u;
  } else {
    presented = 1u;
  }
#else
  presented = 1u;
#endif

  const auto t1 = std::chrono::steady_clock::now();
  const double duration_us =
      std::chrono::duration<double, std::micro>(t1 - t0).count();

  if (out_telemetry != nullptr) {
    out_telemetry->struct_size = static_cast<uint32_t>(sizeof(op_frame_telemetry_t));
    out_telemetry->ts_boundary_calls = 0u;  // Strictly ZERO JS/TS boundary calls in C++ frame loop!
    out_telemetry->frame_number = frame_number;
    out_telemetry->display_timestamp_ms = display_timestamp_ms;
    out_telemetry->frame_duration_us = duration_us;
    out_telemetry->scroll_offset_y = handle->scroll_offset_y;
    out_telemetry->scroll_velocity_y = handle->scroll_velocity_y;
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
  if (!handle || frame_count == 0 || !(frame_interval_ms > 0.0)) {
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
    const size_t n = std::min(len, out_cap - 1);
    std::memcpy(out_buf, handle->text_buffer.data(), n);
    out_buf[n] = '\0';
  }
  return OP_COMP_OK;
}

}  // extern "C"
