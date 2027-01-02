#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <chrono>
#include <vector>

#include "op_compositor.h"
#include "op_frame_loop.h"

int main(int argc, char* argv[]) {
  uint32_t frame_count = 120;
  bool verify_zero_ts = false;
  uint32_t backend_hint = OP_COMP_BACKEND_AUTO;
  const char* png_path = nullptr;
  const char* jsonl_path = nullptr;
  const char* scene_path = nullptr;

  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--frames") == 0 && i + 1 < argc) {
      frame_count = static_cast<uint32_t>(std::max(1, std::atoi(argv[++i])));
    } else if (std::strcmp(argv[i], "--verify-zero-ts") == 0) {
      verify_zero_ts = true;
    } else if (std::strcmp(argv[i], "--png") == 0 && i + 1 < argc) {
      png_path = argv[++i];
    } else if (std::strcmp(argv[i], "--jsonl") == 0 && i + 1 < argc) {
      jsonl_path = argv[++i];
    } else if (std::strcmp(argv[i], "--scene") == 0 && i + 1 < argc) {
      scene_path = argv[++i];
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
  if (scene_path) {
    FILE* sf = std::fopen(scene_path, "rb");
    if (sf) {
      std::fseek(sf, 0, SEEK_END);
      const long sz = std::ftell(sf);
      std::fseek(sf, 0, SEEK_SET);
      std::vector<uint8_t> buf(static_cast<size_t>(sz));
      if (std::fread(buf.data(), 1, buf.size(), sf) == buf.size()) {
        op_comp_commit_and_render(comp, buf.data(), buf.size(), 0.0, 0);
      }
      std::fclose(sf);
    }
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

  FILE* jsonl = jsonl_path ? std::fopen(jsonl_path, "w") : nullptr;
  if (jsonl) std::fprintf(jsonl, "# per-frame wall-clock t_ns host=linux-headless\n");
  std::vector<uint64_t> ticks;
  ticks.reserve(frame_count);
  std::vector<double> frame_durations_us;
  frame_durations_us.reserve(frame_count);

  op_frame_batch_summary_t summary{};
  summary.struct_size = sizeof(summary);
  int32_t rc = OP_COMP_OK;
  const double interval_ms = 1000.0 / 120.0;
  const auto t0 = std::chrono::steady_clock::now();
  uint64_t frames_under_budget = 0;
  for (uint32_t i = 0; i < frame_count; ++i) {
    op_frame_telemetry_t telem{};
    telem.struct_size = sizeof(telem);
    const double ts = 32.0 + interval_ms * static_cast<double>(i);
    rc = op_frame_loop_step(loop, i, ts, &telem);
    if (rc != OP_COMP_OK) break;
    if (telem.frame_duration_us <= interval_ms * 1000.0) frames_under_budget++;
    frame_durations_us.push_back(telem.frame_duration_us);
    summary.ts_boundary_calls_total += telem.ts_boundary_calls;
    summary.final_scroll_offset_y = telem.scroll_offset_y;
    summary.final_sheet_detent_y = telem.sheet_detent_y;
    summary.final_keyboard_height = telem.keyboard_height;
    const auto now = std::chrono::steady_clock::now().time_since_epoch();
    ticks.push_back(static_cast<uint64_t>(std::chrono::duration_cast<std::chrono::nanoseconds>(now).count()));
  }
  const auto t1 = std::chrono::steady_clock::now();
  const double total_us = std::chrono::duration<double, std::micro>(t1 - t0).count();
  summary.frames_executed = static_cast<uint32_t>(ticks.size());
  summary.frames_under_budget = static_cast<uint32_t>(frames_under_budget);
  summary.avg_frame_us = ticks.empty() ? 0.0 : total_us / static_cast<double>(ticks.size());
  if (!frame_durations_us.empty()) {
    std::sort(frame_durations_us.begin(), frame_durations_us.end());
    summary.p99_frame_us = frame_durations_us[
        std::min(frame_durations_us.size() - 1, static_cast<size_t>(frame_durations_us.size() * 0.99))];
  }
  if (jsonl) {
    for (size_t i = 0; i < ticks.size(); ++i)
      std::fprintf(jsonl, "{\"frame\":%zu,\"t_ns\":%llu}\n", i, static_cast<unsigned long long>(ticks[i]));
    std::fclose(jsonl);
  }

  op_comp_stats_t comp_stats{};
  op_comp_get_stats(comp, &comp_stats);
  const char* backend_name = op_comp_backend_name(comp_stats.backend_kind);

  bool png_ok = true;
  if (png_path) {
    uint8_t* png = nullptr;
    size_t png_len = 0;
    if (op_comp_encode_png(comp, &png, &png_len) == OP_COMP_OK && png && png_len > 0) {
      FILE* f = std::fopen(png_path, "wb");
      if (f) {
        png_ok = std::fwrite(png, 1, png_len, f) == png_len;
        std::fclose(f);
      } else {
        png_ok = false;
      }
    } else {
      png_ok = false;
    }
    if (png) op_comp_free_buf(png);
  }

  op_frame_loop_destroy(loop);
  op_comp_destroy(comp);

  if (rc != OP_COMP_OK) {
    std::fprintf(stderr, "[openpeach_linux_host] batch step failed (%d)\n", rc);
    return 2;
  }

  std::printf(
      "{\"host\":\"linux-headless\",\"backend\":\"%s\",\"frames\":%u,\"under_budget\":%u,\"ts_boundary_calls\":%u,\"avg_us\":%.2f,\"p99_us\":%.2f,\"scroll_y\":%.2f,\"sheet_y\":%.2f,\"keyboard_h\":%.2f,\"png_ok\":%s}\n",
      backend_name ? backend_name : "unknown",
      summary.frames_executed,
      summary.frames_under_budget,
      summary.ts_boundary_calls_total,
      summary.avg_frame_us,
      summary.p99_frame_us,
      summary.final_scroll_offset_y,
      summary.final_sheet_detent_y,
      summary.final_keyboard_height,
      png_ok ? "true" : "false");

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
