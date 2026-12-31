#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "op_compositor.h"
#include "op_frame_loop.h"

int main(int argc, char* argv[]) {
  uint32_t frame_count = 120;
  bool verify_zero_ts = false;
  uint32_t backend_hint = OP_COMP_BACKEND_AUTO;

  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--frames") == 0 && i + 1 < argc) {
      frame_count = static_cast<uint32_t>(std::max(1, std::atoi(argv[++i])));
    } else if (std::strcmp(argv[i], "--verify-zero-ts") == 0) {
      verify_zero_ts = true;
    } else if (std::strcmp(argv[i], "--vulkan") == 0) {
      backend_hint = OP_COMP_BACKEND_VULKAN;
    } else if (std::strcmp(argv[i], "--cpu") == 0) {
      backend_hint = OP_COMP_BACKEND_CPU;
    }
  }

  int32_t status = OP_COMP_OK;
  op_comp_handle_t comp = op_comp_create(393, 852, 1.0f, backend_hint, &status);
  if (!comp || status != OP_COMP_OK) {
    if (comp) {
      op_comp_destroy(comp);
      comp = nullptr;
    }
    // Fallback cleanly to CPU headless compositor when Vulkan ICD is unavailable
    comp = op_comp_create(393, 852, 1.0f, OP_COMP_BACKEND_CPU, &status);
  }
  if (!comp || status != OP_COMP_OK) {
    if (comp) op_comp_destroy(comp);
    std::fprintf(stderr, "[openpeach_linux_host] compositor init failed (%d)\n", status);
    return 1;
  }

  op_frame_loop_handle_t loop = op_frame_loop_create(comp, 393.0f, 852.0f);
  if (!loop) {
    op_comp_destroy(comp);
    std::fprintf(stderr, "[openpeach_linux_host] frame loop init failed\n");
    return 1;
  }
  op_flex_node_input_t nodes[3] = {
    {1, 0, OP_FLEX_FLAG_HIT_TESTABLE, 0, 393.0f, 852.0f, 0.0f, 0.0f, 0.0f, 0.0f},
    {2, 1, OP_FLEX_FLAG_SCROLLABLE | OP_FLEX_FLAG_HIT_TESTABLE, 0, 393.0f, 2400.0f, 0.0f, 16.0f, 12.0f, 0.0f},
    {3, 1, OP_FLEX_FLAG_SHEET | OP_FLEX_FLAG_HIT_TESTABLE, 0, 393.0f, 360.0f, 0.0f, 16.0f, 8.0f, 24.0f},
  };
  op_frame_loop_set_layout_nodes(loop, nodes, 3);
  op_frame_loop_set_scroll_bounds(loop, 2400.0, 852.0);
  op_frame_loop_set_sheet_detent(loop, 492.0);
  op_frame_loop_set_keyboard_visible(loop, 1, 291.0);
  op_frame_loop_push_key(loop, 'H', 0);
  op_frame_loop_push_key(loop, 'i', 0);
  op_frame_loop_push_touch(loop, OP_TOUCH_BEGAN, 180.0f, 620.0f, 0.0);
  op_frame_loop_push_touch(loop, OP_TOUCH_MOVED, 180.0f, 480.0f, 16.0);
  op_frame_loop_push_touch(loop, OP_TOUCH_ENDED, 180.0f, 360.0f, 32.0);

  op_frame_batch_summary_t summary{};
  const int32_t rc = op_frame_loop_run_batch(loop, frame_count, 32.0, 1000.0 / 120.0, &summary);

  op_comp_stats_t comp_stats{};
  op_comp_get_stats(comp, &comp_stats);
  const char* backend_name = op_comp_backend_name(comp_stats.backend_kind);

  op_frame_loop_destroy(loop);
  op_comp_destroy(comp);

  if (rc != OP_COMP_OK) {
    std::fprintf(stderr, "[openpeach_linux_host] batch step failed (%d)\n", rc);
    return 2;
  }

  std::printf(
      "{\"host\":\"linux-headless\",\"backend\":\"%s\",\"frames\":%u,\"under_budget\":%u,\"ts_boundary_calls\":%u,\"avg_us\":%.2f,\"p99_us\":%.2f,\"scroll_y\":%.2f,\"sheet_y\":%.2f,\"keyboard_h\":%.2f}\n",
      backend_name ? backend_name : "unknown",
      summary.frames_executed,
      summary.frames_under_budget,
      summary.ts_boundary_calls_total,
      summary.avg_frame_us,
      summary.p99_frame_us,
      summary.final_scroll_offset_y,
      summary.final_sheet_detent_y,
      summary.final_keyboard_height);

  if (verify_zero_ts) {
    const double pass_ratio = static_cast<double>(summary.frames_under_budget) /
        static_cast<double>(summary.frames_executed);
    if (summary.ts_boundary_calls_total != 0 || pass_ratio < 0.99) {
      std::fprintf(stderr, "[openpeach_linux_host] Zero-TS 120Hz gate failed!\n");
      return 4;
    }
  }
  return 0;
}
