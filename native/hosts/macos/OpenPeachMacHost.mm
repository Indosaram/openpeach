#import <Cocoa/Cocoa.h>
#import <CoreVideo/CoreVideo.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "op_compositor.h"
#include "op_frame_loop.h"

namespace {

static int RunHeadlessTrace(uint32_t frame_count) {
  int32_t status = OP_COMP_OK;
  op_comp_handle_t comp = op_comp_create(393, 852, 1.0f, OP_COMP_BACKEND_AUTO, &status);
  if (!comp || status != OP_COMP_OK) {
    if (comp) op_comp_destroy(comp);
    std::fprintf(stderr, "[openpeach_mac_host] Failed to initialize compositor (status=%d)\n", status);
    return 1;
  }

  op_frame_loop_handle_t loop = op_frame_loop_create(comp, 393.0f, 852.0f);
  if (!loop) {
    op_comp_destroy(comp);
    return 1;
  }
  op_flex_node_input_t nodes[3] = {
    {1, 0, OP_FLEX_FLAG_HIT_TESTABLE, 0, 393.0f, 852.0f, 0.0f, 0.0f, 0.0f, 0.0f},
    {2, 1, OP_FLEX_FLAG_SCROLLABLE | OP_FLEX_FLAG_HIT_TESTABLE, 0, 393.0f, 2200.0f, 0.0f, 16.0f, 12.0f, 0.0f},
    {3, 1, OP_FLEX_FLAG_SHEET | OP_FLEX_FLAG_HIT_TESTABLE, 0, 393.0f, 420.0f, 0.0f, 16.0f, 8.0f, 28.0f},
  };
  op_frame_loop_set_layout_nodes(loop, nodes, 3);
  op_frame_loop_set_scroll_bounds(loop, 2200.0, 852.0);
  op_frame_loop_set_sheet_detent(loop, 432.0);
  op_frame_loop_push_touch(loop, OP_TOUCH_BEGAN, 196.0f, 600.0f, 0.0);
  op_frame_loop_push_touch(loop, OP_TOUCH_MOVED, 196.0f, 460.0f, 16.0);
  op_frame_loop_push_touch(loop, OP_TOUCH_ENDED, 196.0f, 340.0f, 32.0);

  op_frame_batch_summary_t summary{};
  const int32_t rc = op_frame_loop_run_batch(loop, frame_count, 32.0, 1000.0 / 120.0, &summary);
  op_frame_loop_destroy(loop);
  op_comp_destroy(comp);

  if (rc != OP_COMP_OK) {
    std::fprintf(stderr, "[openpeach_mac_host] Frame loop batch failed (%d)\n", rc);
    return 2;
  }

  std::printf(
      "{\"host\":\"macos\",\"frames\":%u,\"under_budget\":%u,\"ts_boundary_calls\":%u,\"avg_us\":%.2f,\"p99_us\":%.2f,\"scroll_y\":%.2f,\"sheet_y\":%.2f}\n",
      summary.frames_executed,
      summary.frames_under_budget,
      summary.ts_boundary_calls_total,
      summary.avg_frame_us,
      summary.p99_frame_us,
      summary.final_scroll_offset_y,
      summary.final_sheet_detent_y);
  return summary.ts_boundary_calls_total == 0 ? 0 : 3;
}

}  // namespace

@class OpenPeachMetalView;

@interface OpenPeachDisplayLinkProxy : NSObject
@property (nonatomic, weak) OpenPeachMetalView* target;
- (instancetype)initWithTarget:(OpenPeachMetalView*)target;
- (void)onDisplayLink:(CADisplayLink*)link API_AVAILABLE(macos(14.0));
@end

@interface OpenPeachMetalView : NSView
@property (nonatomic, strong) CAMetalLayer* metalLayer;
@property (nonatomic, assign) op_comp_handle_t compositor;
@property (nonatomic, assign) op_frame_loop_handle_t frameLoop;
@property (nonatomic, assign) uint64_t frameNumber;
@property (nonatomic, strong) CADisplayLink* caDisplayLink API_AVAILABLE(macos(14.0));
@property (nonatomic, assign) CVDisplayLinkRef cvDisplayLink;
- (void)stepOnMainThreadWithTimestampMs:(double)tsMs;
- (void)stopDisplayLinks;
@end

@implementation OpenPeachDisplayLinkProxy
- (instancetype)initWithTarget:(OpenPeachMetalView*)target {
  self = [super init];
  if (self) {
    _target = target;
  }
  return self;
}
- (void)onDisplayLink:(CADisplayLink*)link API_AVAILABLE(macos(14.0)) {
  [self.target stepOnMainThreadWithTimestampMs:link.targetTimestamp * 1000.0];
}
@end

static CVReturn DisplayLinkCallback(
    CVDisplayLinkRef,
    const CVTimeStamp* now,
    const CVTimeStamp*,
    CVOptionFlags,
    CVOptionFlags*,
    void* ctx) {
  @autoreleasepool {
    __weak OpenPeachMetalView* weakView = (__bridge OpenPeachMetalView*)ctx;
    const double ts_ms = (now && now->videoTimeScale > 0)
        ? (static_cast<double>(now->videoTime) / static_cast<double>(now->videoTimeScale)) * 1000.0
        : 0.0;
    dispatch_async(dispatch_get_main_queue(), ^{
      OpenPeachMetalView* strongView = weakView;
      if (strongView) {
        [strongView stepOnMainThreadWithTimestampMs:ts_ms];
      }
    });
  }
  return kCVReturnSuccess;
}

@implementation OpenPeachMetalView

- (instancetype)initWithFrame:(NSRect)frameRect {
  self = [super initWithFrame:frameRect];
  if (self) {
    self.wantsLayer = YES;
    _metalLayer = [CAMetalLayer layer];
    _metalLayer.device = MTLCreateSystemDefaultDevice();
    _metalLayer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    const CGFloat scale = NSScreen.mainScreen ? NSScreen.mainScreen.backingScaleFactor : 2.0;
    _metalLayer.contentsScale = scale;
    self.layer = _metalLayer;

    const uint32_t physW = static_cast<uint32_t>(std::max(1.0, frameRect.size.width * scale));
    const uint32_t physH = static_cast<uint32_t>(std::max(1.0, frameRect.size.height * scale));
    int32_t status = OP_COMP_OK;
    _compositor = op_comp_create(physW, physH, static_cast<float>(scale), OP_COMP_BACKEND_METAL, &status);
    if (!_compositor || status != OP_COMP_OK) {
      if (_compositor) op_comp_destroy(_compositor);
      _compositor = op_comp_create(physW, physH, static_cast<float>(scale), OP_COMP_BACKEND_CPU, &status);
    }
    _frameLoop = op_frame_loop_create(
        _compositor,
        static_cast<float>(std::max(1.0, frameRect.size.width)),
        static_cast<float>(std::max(1.0, frameRect.size.height)));

    if (@available(macOS 14.0, *)) {
      OpenPeachDisplayLinkProxy* proxy = [[OpenPeachDisplayLinkProxy alloc] initWithTarget:self];
      _caDisplayLink = [self displayLinkWithTarget:proxy selector:@selector(onDisplayLink:)];
      [_caDisplayLink addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
    } else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
      CVDisplayLinkCreateWithActiveCGDisplays(&_cvDisplayLink);
      if (_cvDisplayLink) {
        CVDisplayLinkSetOutputCallback(_cvDisplayLink, &DisplayLinkCallback, (__bridge void*)self);
        CVDisplayLinkStart(_cvDisplayLink);
      }
#pragma clang diagnostic pop
    }
  }
  return self;
}

- (void)stepOnMainThreadWithTimestampMs:(double)tsMs {
  if (!_frameLoop) return;
  _frameNumber += 1;
  const double effectiveTs = tsMs > 0.0 ? tsMs : static_cast<double>(_frameNumber) * (1000.0 / 120.0);
  op_frame_telemetry_t telemetry{};
  op_frame_loop_step(_frameLoop, _frameNumber, effectiveTs, &telemetry);
}

- (void)stopDisplayLinks {
  if (@available(macOS 14.0, *)) {
    if (_caDisplayLink) {
      [_caDisplayLink invalidate];
      _caDisplayLink = nil;
    }
  }
  if (_cvDisplayLink) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    CVDisplayLinkStop(_cvDisplayLink);
    CVDisplayLinkRelease(_cvDisplayLink);
#pragma clang diagnostic pop
    _cvDisplayLink = nullptr;
  }
}

- (void)viewWillMoveToWindow:(NSWindow*)newWindow {
  [super viewWillMoveToWindow:newWindow];
  if (!newWindow) {
    [self stopDisplayLinks];
  }
}

- (void)dealloc {
  [self stopDisplayLinks];
  if (_frameLoop) {
    op_frame_loop_destroy(_frameLoop);
    _frameLoop = nullptr;
  }
  if (_compositor) {
    op_comp_destroy(_compositor);
    _compositor = nullptr;
  }
}

@end

int main(int argc, const char* argv[]) {
  @autoreleasepool {
    for (int i = 1; i < argc; ++i) {
      if (std::strcmp(argv[i], "--headless-frames") == 0 && i + 1 < argc) {
        const uint32_t n = static_cast<uint32_t>(std::max(1, std::atoi(argv[i + 1])));
        return RunHeadlessTrace(n);
      }
    }

    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    NSRect frame = NSMakeRect(0, 0, 393, 852);
    NSWindow* window = [[NSWindow alloc] initWithContentRect:frame
                                                   styleMask:(NSWindowStyleMaskTitled |
                                                              NSWindowStyleMaskClosable |
                                                              NSWindowStyleMaskResizable)
                                                     backing:NSBackingStoreBuffered
                                                       defer:NO];
    window.title = @"OpenPeach Native 120Hz Host (Metal)";
    OpenPeachMetalView* view = [[OpenPeachMetalView alloc] initWithFrame:frame];
    window.contentView = view;
    [window center];
    [window makeKeyAndOrderFront:nil];
    [NSApp run];
  }
  return 0;
}
