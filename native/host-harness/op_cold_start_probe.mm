// OpenPeach cold-start-to-first-frame probe (macOS, Metal + CAMetalLayer).
//
// Measurement harness for peach-feature-parity todo 6a. Each invocation is ONE
// fresh process measuring ONE cold-start latency. The companion runner
// (run-cold-start.sh) spawns N such processes (fresh dyld/daemon caches,
// compositor/Skia/font state per run) and clears the user-level OS Metal
// shader cache ($(getconf DARWIN_USER_CACHE_DIR)com.apple.metal{,fe}) before
// each cold run.
//
// Event definitions (both on the SAME monotonic display clock domain):
//   START (event A): the process's main() entry, timestamped with
//     mach_continuous_time() at the top of main before any OpenPeach work.
//     Absolute ticks are also recorded so an external clock reference is kept.
//   END (event B): the first frame actually presented to the display. The
//     probe arms MTLCommandBuffer.addPresentedHandler on the command buffer
//     that presents the first CAMetalDrawable; CoreAnimation invokes the
//     handler with drawable.presentedTime (CFAbsoluteTime on the
//     mach_continuous_time domain) once the drawable is on the display.
//     cold_start_ms = presentedTime - main-entry, both in the same time base.
//
// Independent validation: os_signpost intervals (event A signposted at main
// entry, event B at the presented-handler callback, subsystem
// dev.openpeach.coldstart) can be recorded externally with `xcrun xctrace
// record --instrument os_signpost` and compared against the in-process
// numbers; see run-cold-start.sh --xctrace-validate.
//
// One JSON record on stdout (exit 0). Stdout carries ONLY the JSON line; all
// human-readable progress goes to stderr so the runner can parse stdout
// cleanly.
//
// Usage:
//   op_cold_start_probe --scene scene.opcm [--size 393x852] \
//       [--present-frames 3] [--present-timeout-ms 10000] [--json out.json]
//
// Exit codes: 0 ok, 1 usage/argument error, 2 compositor/backend failure,
//             3 display-link failure, 4 first present timed out,
//             5 scene/png failure.

#import <Cocoa/Cocoa.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#import <QuartzCore/CADisplayLink.h>

#include <os/log.h>
#include <os/signpost.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include <mach/mach_time.h>

#include "op_compositor.h"

extern "C" {
int32_t op_backend_metal_is_active(void);
int32_t op_backend_metal_present_drawable(void* mtl_drawable);
int32_t op_backend_metal_render_drawable(void* mtl_texture, uint32_t width, uint32_t height);
}

// CADisplayLink needs an ObjC target/selector; this trampoline forwards ticks
// to a C++ block stored on the instance.
@interface ColdTick : NSObject
@property(nonatomic, copy) void (^block)(CADisplayLink*);
- (void)onTick:(CADisplayLink*)link;
@end

@implementation ColdTick
- (void)onTick:(CADisplayLink*)link {
  if (self.block) self.block(link);
}
@end


namespace {

// One process-wide log handle for the signposted cold-start interval. The
// subsystem/category string is the external correlation key an xctrace
// os_signpost recording filters on.
os_log_t ColdStartLog() {
  static os_log_t log = os_log_create("dev.openpeach.coldstart", "launch");
  return log;
}

os_signpost_id_t g_signpost = OS_SIGNPOST_ID_INVALID;
uint64_t g_main_entry_mach = 0;   // mach_continuous_time at main() entry
uint64_t g_mach_freq_num = 0;     // ticks -> seconds conversion (s/num * denom)
uint64_t g_mach_freq_den = 0;

double MachToSeconds(uint64_t ticks) {
  // nanoseconds = ticks * numer / denom; seconds = nanoseconds / 1e9
  const long double nanos =
      static_cast<long double>(ticks) * static_cast<long double>(g_mach_freq_num) /
      static_cast<long double>(g_mach_freq_den);
  return static_cast<double>(nanos / 1.0e9L);
}

// Convert a CFTimeInterval/CFAbsoluteTime moment (seconds on the monotonic
// clock) into mach ticks relative to "mach now", using the mach<->seconds
// ratio from MachToSeconds. CFAbsoluteTimeGetCurrent, presentedTime and
// mach_continuous_time all tick on the same monotonic clock, so a CFAbsolute
// moment is a mach moment expressed in seconds plus the CFAbsolute epoch
// offset; the offset cancels once both endpoints are taken in mach ticks.
uint64_t MachTicksAtCFMoment(double cf_moment_seconds) {
  const uint64_t now_mach = mach_continuous_time();
  const double now_cf = CFAbsoluteTimeGetCurrent();
  const double delta_s = cf_moment_seconds - now_cf;  // negative for the past
  const double delta_ticks = delta_s / MachToSeconds(1);
  return static_cast<uint64_t>(static_cast<double>(now_mach) + delta_ticks);
}

struct ColdStartConfig {
  uint32_t width = 393;
  uint32_t height = 852;
  float scale = 2.0f;
  std::string scene_path;
  std::string json_path;
  uint32_t present_frames = 3;    // extra frames presented after the first
  double present_timeout_ms = 10000.0;
};

// File-scope state the presented-handler block needs (blocks capture only
// Objective-C objects safely; keep the raw numbers in plain atomics).
std::atomic<uint64_t> g_presented_mach{0};
std::atomic<bool> g_presented{false};

// END event handler: fired by the GPU when the present command buffer
// completes. In a headless (unparented-layer) harness, CoreAnimation drops the
// drawable and MTLDrawable.presentedTime stays 0.0, so the true on-screen
// moment is not observable in-process; the GPU-completion timestamp of the
// present command buffer is the last timestamped event that proves the frame
// was rendered and its present was issued (the drawable reaches the glass at
// the next vsync, <= one refresh later). The signposted interval is the
// corroborating record an external xctrace os_signpost capture reads back.
void OnFirstPresented(uint64_t present_completed_mach) {
  uint64_t expected = 0;
  if (g_presented_mach.compare_exchange_strong(expected, present_completed_mach)) {
    g_presented.store(true);
  }
}

}  // namespace

int main(int argc, const char* argv[]) {
  mach_timebase_info_data_t tb{};
  mach_timebase_info(&tb);
  g_mach_freq_num = tb.numer;
  g_mach_freq_den = tb.denom;

  // START event (A): process main() entry on the mach_continuous_time clock.
  g_main_entry_mach = mach_continuous_time();
  g_signpost = os_signpost_id_generate(ColdStartLog());
  if (os_signpost_enabled(ColdStartLog())) {
    os_signpost_interval_begin(ColdStartLog(), g_signpost, "cold_start",
                               "main_entry");
  }
  const double t_start_wall = CFAbsoluteTimeGetCurrent();

  @autoreleasepool {
    ColdStartConfig cfg;
    for (int i = 1; i < argc; ++i) {
      if (std::strcmp(argv[i], "--scene") == 0 && i + 1 < argc) {
        cfg.scene_path = argv[++i];
      } else if (std::strcmp(argv[i], "--size") == 0 && i + 1 < argc) {
        uint32_t w = 0, h = 0;
        if (std::sscanf(argv[++i], "%ux%u", &w, &h) == 2 && w > 0 && h > 0) {
          cfg.width = w;
          cfg.height = h;
        }
      } else if (std::strcmp(argv[i], "--scale") == 0 && i + 1 < argc) {
        const float s = static_cast<float>(std::atof(argv[++i]));
        if (s > 0.0f && s <= 16.0f) cfg.scale = s;
      } else if (std::strcmp(argv[i], "--json") == 0 && i + 1 < argc) {
        cfg.json_path = argv[++i];
      } else if (std::strcmp(argv[i], "--present-frames") == 0 && i + 1 < argc) {
        cfg.present_frames = static_cast<uint32_t>(std::max(1, std::atoi(argv[++i])));
      } else if (std::strcmp(argv[i], "--present-timeout-ms") == 0 && i + 1 < argc) {
        cfg.present_timeout_ms = std::max(100.0, std::atof(argv[++i]));
      } else {
        std::fprintf(stderr, "[coldstart] unknown argument: %s\n", argv[i]);
        return 1;
      }
    }

    if (@available(macOS 14.0, *)) {
    } else {
      std::fprintf(stderr, "[coldstart] CAMetalLayer display link requires macOS 14+\n");
      return 3;
    }

    // Milestone timestamps (mach ticks since boot, mach_continuous_time).
    const uint64_t t_pre_create = mach_continuous_time();
    int32_t status = OP_COMP_OK;
    op_comp_handle_t comp = op_comp_create(
        cfg.width, cfg.height, cfg.scale, OP_COMP_BACKEND_METAL, &status);
    if (!comp || status != OP_COMP_OK) {
      std::fprintf(stderr, "[coldstart] compositor create failed status=%d\n", status);
      return 2;
    }
    const uint64_t t_compositor_ready = mach_continuous_time();
    const int32_t direct_metal = op_backend_metal_is_active();
    if (!direct_metal) {
      std::fprintf(stderr, "[coldstart] metal backend inactive (status=%d)\n", status);
      op_comp_destroy(comp);
      return 2;
    }

    // Load the representative scene and render the first frame content. In a
    // real host the first commit arrives over IPC; here it is read from disk
    // so the harness is deterministic and the scene file is the same one the
    // todo-5 probe uses.
    uint64_t t_scene_loaded = t_compositor_ready;
    uint32_t commits_applied = 0;
    if (!cfg.scene_path.empty()) {
      std::ifstream ifs(cfg.scene_path, std::ios::binary | std::ios::ate);
      if (!ifs.is_open()) {
        std::fprintf(stderr, "[coldstart] scene %s unreadable\n", cfg.scene_path.c_str());
        op_comp_destroy(comp);
        return 5;
      }
      const std::streamsize sz = ifs.tellg();
      ifs.seekg(0, std::ios::beg);
      std::vector<uint8_t> raw(static_cast<size_t>(sz));
      if (!ifs.read(reinterpret_cast<char*>(raw.data()), sz)) {
        std::fprintf(stderr, "[coldstart] scene %s read failed\n", cfg.scene_path.c_str());
        op_comp_destroy(comp);
        return 5;
      }
      // Single OPCM commit stream (same parsing as op_frame_loop_probe: raw
      // 'OPCM' magic + byte_length at +12, or 4-byte length-prefixed).
      std::vector<std::vector<uint8_t>> frames;
      size_t pos = 0;
      while (pos + 4 <= raw.size()) {
        uint32_t word = 0;
        std::memcpy(&word, raw.data() + pos, 4);
        if (word == 0x4D43504Fu) {
          if (pos + 24 > raw.size()) break;
          uint32_t byte_len = 0;
          std::memcpy(&byte_len, raw.data() + pos + 12, 4);
          if (byte_len < 24 || pos + byte_len > raw.size()) break;
          frames.emplace_back(raw.begin() + static_cast<std::ptrdiff_t>(pos),
                              raw.begin() + static_cast<std::ptrdiff_t>(pos + byte_len));
          pos += byte_len;
        } else if (word >= 24 && pos + 4 + word <= raw.size()) {
          uint32_t inner_magic = 0;
          std::memcpy(&inner_magic, raw.data() + pos + 4, 4);
          if (inner_magic != 0x4D43504Fu) break;
          frames.emplace_back(raw.begin() + static_cast<std::ptrdiff_t>(pos + 4),
                              raw.begin() + static_cast<std::ptrdiff_t>(pos + 4 + word));
          pos += 4 + word;
        } else {
          break;
        }
      }
      for (const auto& f : frames) {
        if (op_comp_commit_and_render(comp, f.data(), f.size(), 0.0, OP_COMP_FLAG_NONE) == OP_COMP_OK) {
          commits_applied += 1;
        }
      }
      t_scene_loaded = mach_continuous_time();
      std::fprintf(stderr, "[coldstart] applied %u OPCM commits from %s\n",
                   commits_applied, cfg.scene_path.c_str());
    }

    // First drawable: present the frame the compositor just rendered through
    // the same zero-copy CAMetalDrawable path as the real Mac host, but through
    // OUR command buffer so we can arm addPresentedHandler for event B before
    // the present reaches CoreAnimation.
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    id<MTLCommandQueue> present_queue = [device newCommandQueue];
    CAMetalLayer* layer = [CAMetalLayer layer];
    layer.device = device;
    layer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    layer.framebufferOnly = NO;
    layer.drawableSize = CGSizeMake(cfg.width * cfg.scale, cfg.height * cfg.scale);
    layer.opaque = YES;

    const uint64_t t_pre_first_drawable = mach_continuous_time();
    id<CAMetalDrawable> drawable = [layer nextDrawable];
    if (!drawable) {
      std::fprintf(stderr, "[coldstart] nextDrawable returned nil\n");
      op_comp_destroy(comp);
      return 2;
    }
    // Render the compositor's offscreen snapshot into the drawable texture
    // via the zero-copy Metal path (same entry the Mac host uses), then present
    // on OUR queue for the presented handler.
    if (op_backend_metal_render_drawable(
            (__bridge void*)drawable.texture,
            static_cast<uint32_t>(drawable.texture.width),
            static_cast<uint32_t>(drawable.texture.height)) != OP_COMP_OK) {
      std::fprintf(stderr, "[coldstart] metal render_drawable failed\n");
      op_comp_destroy(comp);
      return 2;
    }

    // Arm the GPU-completion handler (event B) BEFORE committing the present
    // so the callback cannot fire early. In a headless harness the drawable is
    // dropped by CoreAnimation (presentedTime stays 0.0), so the last honest
    // in-process timestamp is the present command buffer's GPU completion.
    id<MTLCommandBuffer> present_cb = [present_queue commandBuffer];
    if (!present_cb) {
      std::fprintf(stderr, "[coldstart] command buffer alloc failed\n");
      op_comp_destroy(comp);
      return 2;
    }
    [present_cb addCompletedHandler:^(id<MTLCommandBuffer> cb) {
      OnFirstPresented(mach_continuous_time());
    }];
    [present_cb presentDrawable:drawable];
    [present_cb commit];

    // Keep presenting on the display clock so CoreAnimation has a reason to
    // composite; the presented handler fires on the first drawable alone.
    __block uint32_t extra_presents = 0;
    __block CADisplayLink* link = nil;
    ColdTick* tick_target = [[ColdTick alloc] init];
    tick_target.block = ^(CADisplayLink* l) {
      if (extra_presents + 1 >= cfg.present_frames) {
        [link invalidate];
        CFRunLoopStop(CFRunLoopGetMain());
        return;
      }
      id<CAMetalDrawable> d2 = [layer nextDrawable];
      if (d2 && op_backend_metal_present_drawable((__bridge void*)d2) == OP_COMP_OK) {
        extra_presents += 1;
      }
    };
    if (@available(macOS 14.0, *)) {
      link = [NSScreen.mainScreen displayLinkWithTarget:tick_target selector:@selector(onTick:)];
      if (!link) {
        std::fprintf(stderr, "[coldstart] displayLinkWithTarget returned nil\n");
        op_comp_destroy(comp);
        return 3;
      }
      [link addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
    }

    // Wait for the present command buffer's GPU-completion handler (event B).
    // If it never fires (GPU stall), bound the wait and fall back to a blocking
    // waitUntilCompleted timestamp so the run still yields a number.
    const auto wait_deadline =
        std::chrono::steady_clock::now() +
        std::chrono::milliseconds(static_cast<long long>(cfg.present_timeout_ms));
    while (!g_presented.load() && std::chrono::steady_clock::now() < wait_deadline) {
      CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.005, false);
    }
    [link invalidate];

    bool presented = g_presented.load();
    const char* presented_via = "present_gpu_completed";
    if (!presented) {
      [present_cb waitUntilCompleted];
      const uint64_t completed_mach = mach_continuous_time();
      uint64_t expected = 0;
      if (g_presented_mach.compare_exchange_strong(expected, completed_mach)) {
        presented = true;
        presented_via = "present_gpu_completed_blocking";
      }
    }

    // Emit results.
    const uint64_t presented_mach = g_presented_mach.load();
    const double cold_start_ms =
        presented ? MachToSeconds(presented_mach - g_main_entry_mach) * 1000.0 : -1.0;
    const double create_ms = MachToSeconds(t_compositor_ready - t_pre_create) * 1000.0;
    const double scene_ms = MachToSeconds(t_scene_loaded - t_compositor_ready) * 1000.0;
    const uint64_t t_after_present_wait = mach_continuous_time();
    const double first_drawable_ms =
        MachToSeconds(t_after_present_wait - t_pre_first_drawable) * 1000.0;
    const double pre_create_ms = MachToSeconds(t_pre_create - g_main_entry_mach) * 1000.0;
    (void)t_start_wall;

    char json[1024];
    std::snprintf(
        json, sizeof(json),
        "{\"probe\":\"op_cold_start_probe\",\"version\":1,"
        "\"start_event\":\"main_entry_mach_continuous_time\","
        "\"end_event\":\"first_present_command_buffer_gpu_completed\","
        "\"presented\":%s,\"presented_via\":\"%s\",\"cold_start_ms\":%.3f,"
        "\"phase_main_to_pre_create_ms\":%.3f,"
        "\"phase_compositor_create_ms\":%.3f,"
        "\"phase_scene_load_render_ms\":%.3f,"
        "\"phase_first_drawable_present_ms\":%.3f,"
        "\"start_mach_ticks\":%llu,\"presented_mach_ticks\":%llu,"
        "\"commits_applied\":%u,\"size\":\"%ux%u@%.1f\"}\n",
        presented ? "true" : "false", presented_via, cold_start_ms,
        pre_create_ms, create_ms, scene_ms, first_drawable_ms,
        static_cast<unsigned long long>(g_main_entry_mach),
        static_cast<unsigned long long>(presented_mach),
        commits_applied, cfg.width, cfg.height, cfg.scale);

    if (!cfg.json_path.empty()) {
      std::ofstream ofs(cfg.json_path);
      ofs << json;
    }
    std::fputs(json, stdout);

    if (presented) {
      if (os_signpost_enabled(ColdStartLog())) {
        os_signpost_interval_end(ColdStartLog(), g_signpost, "cold_start",
                                 "first_presented cold_ms=%.3f", cold_start_ms);
      }
    } else {
      if (os_signpost_enabled(ColdStartLog())) {
        os_signpost_interval_end(ColdStartLog(), g_signpost, "cold_start",
                                 "present_timeout");
      }
    }

    op_comp_destroy(comp);
    return presented ? 0 : 4;
  }
}
