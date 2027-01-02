// OpenPeach native-host frame-loop probe (macOS, Metal + CAMetalLayer).
//
// Drives the compositor frame loop (op_frame_loop_step) from a real
// CAMetalLayer display link on the display clock, with zero JS on the frame
// path. No window is created; the CAMetalLayer display-link API requires
// macOS 14+ and fires on the physical display refresh without a visible
// window.
//
// Evidence written per run (JSON to stdout):
//   - one record per tick: display timestamps from CADisplayLink.targetTimestamp,
//     frame-loop telemetry (duration, presented flag, ts_boundary_calls)
//   - a summary record: per-refresh interval stats (min/p50/p99/max),
//     vsync jitter vs the median interval, zero-TS gate result, and the
//     absolute path of the representative-scene PNG capture.
//
// Usage:
//   op_frame_loop_probe --frames 240 --scene scene.opcm --png scene.png \
//       [--frames-json frames.jsonl] [--size 393x852]
//
// Exit codes: 0 ok, 1 usage/compositor failure, 2 display-link failure,
//             3 zero-TS gate failed, 4 scene/png failure, 5 not all frames presented.

#import <Cocoa/Cocoa.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#import <QuartzCore/CADisplayLink.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <string>
#include <vector>

#include "op_compositor.h"
#include "op_frame_loop.h"

extern "C" {
int32_t op_backend_metal_is_active(void);
int32_t op_backend_metal_present_drawable(void* mtl_drawable);
}

namespace {

static constexpr uint32_t kOpcmMagic = 0x4D43504Fu;  // 'OPCM'
static constexpr size_t kOpcmHeaderBytes = 24u;
static constexpr size_t kMaxOpcmBytes = 64u * 1024u * 1024u;

static std::vector<std::vector<uint8_t>> ParseOpcmStream(const std::vector<uint8_t>& raw) {
  std::vector<std::vector<uint8_t>> frames;
  size_t pos = 0;
  while (pos + 4 <= raw.size()) {
    uint32_t word = 0;
    std::memcpy(&word, raw.data() + pos, 4);
    if (word == kOpcmMagic) {
      if (pos + kOpcmHeaderBytes > raw.size()) break;
      uint32_t byte_len = 0;
      std::memcpy(&byte_len, raw.data() + pos + 12, 4);
      if (byte_len < kOpcmHeaderBytes || pos + byte_len > raw.size()) break;
      frames.emplace_back(raw.begin() + static_cast<std::ptrdiff_t>(pos),
                          raw.begin() + static_cast<std::ptrdiff_t>(pos + byte_len));
      pos += byte_len;
    } else if (word >= kOpcmHeaderBytes && pos + 4 + word <= raw.size()) {
      uint32_t inner_magic = 0;
      std::memcpy(&inner_magic, raw.data() + pos + 4, 4);
      if (inner_magic != kOpcmMagic) break;
      frames.emplace_back(raw.begin() + static_cast<std::ptrdiff_t>(pos + 4),
                          raw.begin() + static_cast<std::ptrdiff_t>(pos + 4 + word));
      pos += 4 + word;
    } else {
      break;
    }
  }
  return frames;
}

static std::vector<std::vector<uint8_t>> LoadOpcmFile(const std::string& path) {
  std::ifstream ifs(path, std::ios::binary | std::ios::ate);
  if (!ifs.is_open()) return {};
  const std::streamsize sz = ifs.tellg();
  if (sz <= 0 || static_cast<uint64_t>(sz) > kMaxOpcmBytes) return {};
  std::vector<uint8_t> raw(static_cast<size_t>(sz));
  ifs.seekg(0, std::ios::beg);
  if (!ifs.read(reinterpret_cast<char*>(raw.data()), sz)) return {};
  return ParseOpcmStream(raw);
}

struct ProbeConfig {
  uint32_t frames = 240;
  uint32_t width = 393;
  uint32_t height = 852;
  std::string scene_path;
  std::string png_path;
  std::string frames_jsonl_path;
  bool metal_backend = true;
};

struct TickRecord {
  uint64_t frame = 0;
  double display_ts_ms = 0.0;
  double link_ts_ms = 0.0;
  double frame_duration_us = 0.0;
  uint32_t presented = 0;
  uint32_t ts_boundary_calls = 0;
};

}  // namespace

@class ProbeDriverRef;

@interface ProbeDisplayLinkTarget : NSObject
- (void)onTick:(CADisplayLink*)link API_AVAILABLE(macos(14.0));
@end

static void (^g_tick_handler)(CADisplayLink*) = nil;

@implementation ProbeDisplayLinkTarget
- (void)onTick:(CADisplayLink*)link API_AVAILABLE(macos(14.0)) {
  if (g_tick_handler) {
    g_tick_handler(link);
  }
}
@end

namespace {

class ProbeDriver {
 public:
  CAMetalLayer* layer = nil;
  op_comp_handle_t comp = nullptr;
  op_frame_loop_handle_t loop = nullptr;
  CADisplayLink* link API_AVAILABLE(macos(14.0)) = nil;
  uint64_t frame_number = 0;
  uint32_t commits_applied = 0;
  int32_t direct_metal = 0;
  std::vector<TickRecord> ticks;
  ProbeConfig cfg;
  std::atomic<bool> done{false};

  bool setup() {
    int32_t status = OP_COMP_OK;
    comp = op_comp_create(cfg.width, cfg.height, 2.0f,
                          cfg.metal_backend ? OP_COMP_BACKEND_METAL : OP_COMP_BACKEND_AUTO,
                          &status);
    if (!comp || status != OP_COMP_OK) {
      std::fprintf(stderr, "[probe] compositor init failed status=%d\n", status);
      return false;
    }
    direct_metal = op_backend_metal_is_active();

    loop = op_frame_loop_create(comp, static_cast<float>(cfg.width), static_cast<float>(cfg.height));
    if (!loop) {
      std::fprintf(stderr, "[probe] frame loop init failed\n");
      return false;
    }

    if (!cfg.scene_path.empty()) {
      auto frames = LoadOpcmFile(cfg.scene_path);
      if (frames.empty()) {
        std::fprintf(stderr, "[probe] scene file %s yielded no OPCM commits\n", cfg.scene_path.c_str());
        return false;
      }
      for (const auto& f : frames) {
        if (op_comp_commit_and_render(comp, f.data(), f.size(), 0.0, OP_COMP_FLAG_NONE) == OP_COMP_OK) {
          commits_applied += 1;
        }
      }
      std::fprintf(stderr, "[probe] applied %u OPCM commits from %s\n",
                   commits_applied, cfg.scene_path.c_str());
    }

    op_flex_node_input_t nodes[3] = {
      {1, 0, OP_FLEX_FLAG_HIT_TESTABLE, 0, (float)cfg.width, (float)cfg.height, 0.0f, 0.0f, 0.0f, 0.0f},
      {2, 1, OP_FLEX_FLAG_SCROLLABLE | OP_FLEX_FLAG_HIT_TESTABLE, 0, (float)cfg.width, 2200.0f, 0.0f, 16.0f, 12.0f, 0.0f},
      {3, 1, OP_FLEX_FLAG_SHEET | OP_FLEX_FLAG_HIT_TESTABLE, 0, (float)cfg.width, 420.0f, 0.0f, 16.0f, 8.0f, 28.0f},
    };
    op_frame_loop_set_layout_nodes(loop, nodes, 3);
    op_frame_loop_set_scroll_bounds(loop, 2200.0, (double)cfg.height);
    op_frame_loop_set_sheet_detent(loop, 432.0);
    op_frame_loop_push_touch(loop, OP_TOUCH_BEGAN, 196.0f, 600.0f, 0.0);
    op_frame_loop_push_touch(loop, OP_TOUCH_MOVED, 196.0f, 460.0f, 16.0);
    op_frame_loop_push_touch(loop, OP_TOUCH_ENDED, 196.0f, 340.0f, 32.0);
    return true;
  }

  void tickFromLink(CADisplayLink* link) {
    tick(link.targetTimestamp * 1000.0, link.timestamp * 1000.0);
  }

  void tick(double target_ts_ms, double link_ts_ms) {
    frame_number += 1;
    op_frame_telemetry_t telemetry{};
    const int32_t rc = op_frame_loop_step(loop, frame_number, target_ts_ms, &telemetry);

    TickRecord rec;
    rec.frame = frame_number;
    rec.display_ts_ms = target_ts_ms;
    rec.link_ts_ms = link_ts_ms;
    rec.presented = 0;
    if (rc == OP_COMP_OK) {
      rec.frame_duration_us = telemetry.frame_duration_us;
      rec.ts_boundary_calls = telemetry.ts_boundary_calls;
      rec.presented = telemetry.presented;
      // Present the frame the frame loop just rendered into the compositor's
      // Metal surface. This is the zero-copy path: the compositor renders
      // straight into the CAMetalDrawable texture and presents it here.
      if (direct_metal) {
        id<CAMetalDrawable> drawable = [layer nextDrawable];
        if (drawable && op_backend_metal_present_drawable((__bridge void*)drawable) == OP_COMP_OK) {
          rec.presented = 1u;
        }
      }
    }
    ticks.push_back(rec);
    if (ticks.size() >= cfg.frames) {
      done.store(true);
      CFRunLoopStop(CFRunLoopGetMain());
    }
  }
};

static bool WritePng(op_comp_handle_t comp, const std::string& path) {
  uint8_t* png = nullptr;
  size_t png_len = 0;
  if (op_comp_encode_png(comp, &png, &png_len) != OP_COMP_OK || !png || png_len == 0) {
    return false;
  }
  std::ofstream ofs(path, std::ios::binary);
  ofs.write(reinterpret_cast<const char*>(png), static_cast<std::streamsize>(png_len));
  op_comp_free_buf(png);
  return ofs.good();
}

}  // namespace

int main(int argc, const char* argv[]) {
  @autoreleasepool {
    ProbeDriver driver;
    for (int i = 1; i < argc; ++i) {
      if (std::strcmp(argv[i], "--frames") == 0 && i + 1 < argc) {
        driver.cfg.frames = static_cast<uint32_t>(std::max(1, std::atoi(argv[++i])));
      } else if (std::strcmp(argv[i], "--scene") == 0 && i + 1 < argc) {
        driver.cfg.scene_path = argv[++i];
      } else if (std::strcmp(argv[i], "--png") == 0 && i + 1 < argc) {
        driver.cfg.png_path = argv[++i];
      } else if (std::strcmp(argv[i], "--frames-json") == 0 && i + 1 < argc) {
        driver.cfg.frames_jsonl_path = argv[++i];
      } else if (std::strcmp(argv[i], "--size") == 0 && i + 1 < argc) {
        uint32_t w = 0, h = 0;
        if (std::sscanf(argv[++i], "%ux%u", &w, &h) == 2 && w > 0 && h > 0) {
          driver.cfg.width = w;
          driver.cfg.height = h;
        }
      } else if (std::strcmp(argv[i], "--auto-backend") == 0) {
        driver.cfg.metal_backend = false;
      }
    }

    if (@available(macOS 14.0, *)) {
    } else {
      std::fprintf(stderr, "[probe] CAMetalLayer display link requires macOS 14+\n");
      return 2;
    }

    if (!driver.setup()) {
      if (driver.loop) op_frame_loop_destroy(driver.loop);
      if (driver.comp) op_comp_destroy(driver.comp);
      return 1;
    }

    driver.layer = [CAMetalLayer layer];
    driver.layer.device = MTLCreateSystemDefaultDevice();
    driver.layer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    driver.layer.framebufferOnly = NO;
    driver.layer.drawableSize = CGSizeMake(driver.cfg.width * 2, driver.cfg.height * 2);
    driver.layer.opaque = YES;

    ProbeDriver* driver_ptr = &driver;
    g_tick_handler = ^(CADisplayLink* l) {
      driver_ptr->tick(l.targetTimestamp * 1000.0, l.timestamp * 1000.0);
    };
    ProbeDisplayLinkTarget* target = [[ProbeDisplayLinkTarget alloc] init];
    NSScreen* screen = [NSScreen mainScreen];
    if (!screen) {
      std::fprintf(stderr, "[probe] no main screen for display link\n");
      return 2;
    }
    CADisplayLink* link = nil;
    if (@available(macOS 14.0, *)) {
      link = [screen displayLinkWithTarget:target selector:@selector(onTick:)];
    }
    if (!link) {
      std::fprintf(stderr, "[probe] NSScreen displayLinkWithTarget returned nil\n");
      return 2;
    }
    driver.link = link;
    [link addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];

    const double timeout_s = std::max<double>(15.0, driver.cfg.frames / 30.0);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(timeout_s * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), ^{
      if (!driver_ptr->done.load()) {
        std::fprintf(stderr, "[probe] timeout after %.1fs with %zu/%u ticks\n",
                     timeout_s, driver_ptr->ticks.size(), driver_ptr->cfg.frames);
        CFRunLoopStop(CFRunLoopGetMain());
      }
    });

    CFRunLoopRun();
    [link invalidate];

    if (driver.ticks.empty()) {
      std::fprintf(stderr, "[probe] display link never fired\n");
      return 2;
    }

    // Per-refresh pacing stats on the display clock (targetTimestamp deltas).
    std::vector<double> intervals;
    for (size_t i = 1; i < driver.ticks.size(); ++i) {
      intervals.push_back(driver.ticks[i].display_ts_ms - driver.ticks[i - 1].display_ts_ms);
    }
    std::sort(intervals.begin(), intervals.end());
    const double p50 = intervals.empty() ? 0.0 : intervals[intervals.size() / 2];
    const double p99 = intervals.empty() ? 0.0
        : intervals[std::min(intervals.size() - 1, (size_t)(intervals.size() * 0.99))];
    const double iv_min = intervals.empty() ? 0.0 : intervals.front();
    const double iv_max = intervals.empty() ? 0.0 : intervals.back();
    uint32_t within_25pct = 0;
    for (double iv : intervals) {
      if (p50 > 0.0 && std::fabs(iv - p50) <= 0.25 * p50) within_25pct += 1;
    }
    uint32_t presented_count = 0, ts_boundary_total = 0;
    double dur_sum = 0.0, dur_max = 0.0;
    for (const auto& t : driver.ticks) {
      presented_count += t.presented;
      ts_boundary_total += t.ts_boundary_calls;
      dur_sum += t.frame_duration_us;
      dur_max = std::max(dur_max, t.frame_duration_us);
    }

    if (!driver.cfg.frames_jsonl_path.empty()) {
      std::ofstream ofs(driver.cfg.frames_jsonl_path);
      // Fixed 6-decimal precision: the default ostream precision prints these
      // sub-millisecond timestamps in scientific notation with ~0.1 ms granularity.
      ofs << std::fixed << std::setprecision(6);
      for (const auto& t : driver.ticks) {
        ofs << "{\"frame\":" << t.frame
            << ",\"display_ts_ms\":" << t.display_ts_ms
            << ",\"link_ts_ms\":" << t.link_ts_ms
            << ",\"frame_duration_us\":" << t.frame_duration_us
            << ",\"presented\":" << t.presented
            << ",\"ts_boundary_calls\":" << t.ts_boundary_calls << "}\n";
      }
    }

    bool png_ok = true;
    if (!driver.cfg.png_path.empty()) {
      png_ok = WritePng(driver.comp, driver.cfg.png_path);
    }

    op_comp_stats_t stats{};
    op_comp_get_stats(driver.comp, &stats);
    const char* backend = op_comp_backend_name(stats.backend_kind);

    std::printf(
        "{\"host\":\"macos-metal\",\"backend\":\"%s\",\"direct_metal\":%s,"
        "\"frames\":%zu,\"presented\":%u,\"ts_boundary_calls\":%u,"
        "\"avg_frame_us\":%.2f,\"max_frame_us\":%.2f,"
        "\"interval_ms_min\":%.3f,\"interval_ms_p50\":%.3f,\"interval_ms_p99\":%.3f,\"interval_ms_max\":%.3f,"
        "\"within_25pct\":%u,\"intervals\":%zu,"
        "\"commits_applied\":%u,\"png\":\"%s\",\"png_ok\":%s}\n",
        backend ? backend : "unknown",
        driver.direct_metal ? "true" : "false",
        driver.ticks.size(), presented_count, ts_boundary_total,
        dur_sum / std::max<size_t>(1, driver.ticks.size()), dur_max,
        iv_min, p50, p99, iv_max,
        within_25pct, intervals.size(),
        driver.commits_applied,
        driver.cfg.png_path.c_str(), png_ok ? "true" : "false");

    op_frame_loop_destroy(driver.loop);
    op_comp_destroy(driver.comp);

    if (ts_boundary_total != 0) return 3;
    if (!png_ok) return 4;
    // Fail the run when the frame loop did not present every requested frame:
    // a run that stepped zero frames would otherwise pass the zero-TS gate
    // vacuously and still exit 0.
    if (presented_count != driver.cfg.frames) {
      std::fprintf(stderr, "[probe] presented %u/%u frames\n", presented_count, driver.cfg.frames);
      return 5;
    }
    return 0;
  }
}
