#import <Cocoa/Cocoa.h>
#import <CoreVideo/CoreVideo.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <fstream>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "op_compositor.h"
#include "op_frame_loop.h"

// Direct zero-copy Metal drawable presentation symbols exported by libopenpeach_compositor
extern "C" {
int32_t op_backend_metal_is_active(void);
int32_t op_backend_metal_render_drawable(void* mtl_texture, uint32_t width, uint32_t height);
int32_t op_backend_metal_present_drawable(void* mtl_drawable);
}

namespace {

static constexpr NSUInteger kUploadRingCount = 3;
static constexpr uint32_t kOpcmMagic = 0x4D43504Fu;  // 'OPCM'
static constexpr size_t kOpcmHeaderBytes = 24u;
static constexpr size_t kMaxOpcmBytes = 64u * 1024u * 1024u;
static constexpr size_t kMaxQueuedOpcmFrames = 128u;

/**
 * Splits a raw byte stream into individual OPCM commit packets.
 * Accepts both concatenated raw OPCM frames (magic 'OPCM' + byte_length at +12)
 * and 4-byte little-endian length-prefixed OPCM frames.
 */
static std::vector<std::vector<uint8_t>> ParseOpcmStreamBuffer(const std::vector<uint8_t>& raw) {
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
  return ParseOpcmStreamBuffer(raw);
}

class OpcmIpcQueue {
 public:
  void enqueue(std::vector<uint8_t> frame) {
    enqueueTo(*state_, std::move(frame));
  }

  void enqueueAll(std::vector<std::vector<uint8_t>> frames) {
    std::lock_guard<std::mutex> lock(state_->mu);
    for (auto& f : frames) {
      if (state_->queue.size() >= kMaxQueuedOpcmFrames) {
        state_->queue.pop_front();
      }
      state_->queue.push_back(std::move(f));
    }
  }

  bool pop(std::vector<uint8_t>& out) {
    std::lock_guard<std::mutex> lock(state_->mu);
    if (state_->queue.empty()) return false;
    out = std::move(state_->queue.front());
    state_->queue.pop_front();
    return true;
  }

  void startStdinReader() {
    bool expected = false;
    if (!started_.compare_exchange_strong(expected, true)) {
      return;
    }
    auto state = state_;
    state->running.store(true);
    std::thread([state]() {
      std::vector<uint8_t> header(4);
      while (state->running.load()) {
        const size_t n = std::fread(header.data(), 1, 4, stdin);
        if (n < 4 || !state->running.load()) break;
        uint32_t word = 0;
        std::memcpy(&word, header.data(), 4);
        if (word == kOpcmMagic) {
          std::vector<uint8_t> rest_hdr(kOpcmHeaderBytes - 4);
          if (std::fread(rest_hdr.data(), 1, rest_hdr.size(), stdin) < rest_hdr.size()) break;
          uint32_t byte_len = 0;
          std::memcpy(&byte_len, rest_hdr.data() + 8, 4);
          if (byte_len < kOpcmHeaderBytes || byte_len > kMaxOpcmBytes) break;
          std::vector<uint8_t> packet(byte_len);
          std::memcpy(packet.data(), header.data(), 4);
          std::memcpy(packet.data() + 4, rest_hdr.data(), rest_hdr.size());
          const size_t body_len = byte_len - kOpcmHeaderBytes;
          if (body_len > 0 && std::fread(packet.data() + kOpcmHeaderBytes, 1, body_len, stdin) < body_len) {
            break;
          }
          if (!state->running.load()) break;
          enqueueTo(*state, std::move(packet));
        } else if (word >= kOpcmHeaderBytes && word <= kMaxOpcmBytes) {
          std::vector<uint8_t> packet(word);
          if (std::fread(packet.data(), 1, word, stdin) < word) break;
          if (!state->running.load()) break;
          enqueueTo(*state, std::move(packet));
        } else {
          break;
        }
      }
    }).detach();
  }

  void stop() { state_->running.store(false); }

 private:
  struct State {
    std::mutex mu;
    std::deque<std::vector<uint8_t>> queue;
    std::atomic<bool> running{false};
  };

  static void enqueueTo(State& s, std::vector<uint8_t> frame) {
    std::lock_guard<std::mutex> lock(s.mu);
    if (s.queue.size() >= kMaxQueuedOpcmFrames) {
      s.queue.pop_front();
    }
    s.queue.push_back(std::move(frame));
  }

  std::shared_ptr<State> state_ = std::make_shared<State>();
  std::atomic<bool> started_{false};
};

static int RunHeadlessTrace(uint32_t frame_count, const std::string& opcm_file, bool read_stdin) {
  int32_t status = OP_COMP_OK;
  op_comp_handle_t comp = op_comp_create(393, 852, 1.0f, OP_COMP_BACKEND_AUTO, &status);
  if (!comp || status != OP_COMP_OK) {
    if (comp) op_comp_destroy(comp);
    std::fprintf(stderr, "[openpeach_mac_host] Failed to initialize compositor (status=%d)\n", status);
    return 1;
  }

  uint32_t commits_applied = 0;
  if (!opcm_file.empty()) {
    auto frames = LoadOpcmFile(opcm_file);
    for (const auto& f : frames) {
      if (op_comp_commit_and_render(comp, f.data(), f.size(), 0.0, OP_COMP_FLAG_NONE) == OP_COMP_OK) {
        commits_applied += 1;
      }
    }
  }
  if (read_stdin) {
    std::vector<uint8_t> raw;
    uint8_t chunk[4096];
    size_t got = 0;
    while ((got = std::fread(chunk, 1, sizeof(chunk), stdin)) > 0) {
      if (raw.size() + got > kMaxOpcmBytes) {
        std::fprintf(stderr, "[openpeach_mac_host] --opcm-stdin exceeded %zu byte limit\n", kMaxOpcmBytes);
        raw.clear();
        break;
      }
      raw.insert(raw.end(), chunk, chunk + got);
    }
    for (const auto& f : ParseOpcmStreamBuffer(raw)) {
      if (op_comp_commit_and_render(comp, f.data(), f.size(), 0.0, OP_COMP_FLAG_NONE) == OP_COMP_OK) {
        commits_applied += 1;
      }
    }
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
  const int32_t direct_metal = op_backend_metal_is_active();
  op_frame_loop_destroy(loop);
  op_comp_destroy(comp);

  if (rc != OP_COMP_OK) {
    std::fprintf(stderr, "[openpeach_mac_host] Frame loop batch failed (%d)\n", rc);
    return 2;
  }

  std::printf(
      "{\"host\":\"macos\",\"frames\":%u,\"under_budget\":%u,\"ts_boundary_calls\":%u,\"avg_us\":%.2f,\"p99_us\":%.2f,\"scroll_y\":%.2f,\"sheet_y\":%.2f,\"commits_applied\":%u,\"direct_metal\":%s}\n",
      summary.frames_executed,
      summary.frames_under_budget,
      summary.ts_boundary_calls_total,
      summary.avg_frame_us,
      summary.p99_frame_us,
      summary.final_scroll_offset_y,
      summary.final_sheet_detent_y,
      commits_applied,
      direct_metal ? "true" : "false");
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
@property (nonatomic, strong) id<MTLCommandQueue> commandQueue;
@property (nonatomic, assign) op_comp_handle_t compositor;
@property (nonatomic, assign) op_frame_loop_handle_t frameLoop;
@property (nonatomic, assign) uint64_t frameNumber;
@property (nonatomic, strong) CADisplayLink* caDisplayLink API_AVAILABLE(macos(14.0));
@property (nonatomic, assign) CVDisplayLinkRef cvDisplayLink;
- (void)loadOpcmFileAtPath:(NSString*)filePath;
- (void)enableOpcmStdinStream;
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
    OpenPeachDisplayLinkProxy* proxy = (__bridge OpenPeachDisplayLinkProxy*)ctx;
    OpenPeachMetalView* targetView = proxy ? proxy.target : nil;
    if (!targetView) {
      return kCVReturnSuccess;
    }
    __weak OpenPeachMetalView* weakView = targetView;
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

@implementation OpenPeachMetalView {
  std::vector<uint8_t> _pixelBuffer;
  uint32_t _physWidth;
  uint32_t _physHeight;
  CGFloat _backingScale;
  id<MTLTexture> _uploadTextures[kUploadRingCount];
  NSUInteger _ringIndex;
  dispatch_semaphore_t _inFlightSemaphore;
  void* _cvDisplayLinkProxy;
  OpcmIpcQueue _opcmQueue;
}

- (void)loadOpcmFileAtPath:(NSString*)filePath {
  if (!filePath || filePath.length == 0) return;
  auto frames = LoadOpcmFile(std::string([filePath UTF8String]));
  _opcmQueue.enqueueAll(std::move(frames));
}

- (void)enableOpcmStdinStream {
  _opcmQueue.startStdinReader();
}

- (void)configureSurfaceForLogicalSize:(NSSize)logicalSize scale:(CGFloat)scale {
  const CGFloat safeScale = scale > 0.0 ? scale : 2.0;
  const uint32_t newW = static_cast<uint32_t>(std::max(1.0, std::round(logicalSize.width * safeScale)));
  const uint32_t newH = static_cast<uint32_t>(std::max(1.0, std::round(logicalSize.height * safeScale)));
  if (_compositor && newW == _physWidth && newH == _physHeight && std::abs(_backingScale - safeScale) < 1e-4) {
    return;
  }

  if (_compositor) {
    if (op_comp_resize(_compositor, newW, newH, static_cast<float>(safeScale)) != OP_COMP_OK) {
      return;
    }
  } else {
    int32_t status = OP_COMP_OK;
    _compositor = op_comp_create(newW, newH, static_cast<float>(safeScale), OP_COMP_BACKEND_METAL, &status);
    if (!_compositor || status != OP_COMP_OK) {
      if (_compositor) op_comp_destroy(_compositor);
      _compositor = op_comp_create(newW, newH, static_cast<float>(safeScale), OP_COMP_BACKEND_CPU, &status);
    }
    if (!_compositor || status != OP_COMP_OK) {
      return;
    }
    _frameLoop = op_frame_loop_create(
        _compositor,
        static_cast<float>(std::max(1.0, logicalSize.width)),
        static_cast<float>(std::max(1.0, logicalSize.height)));
  }

  _physWidth = newW;
  _physHeight = newH;
  _backingScale = safeScale;
  _metalLayer.contentsScale = safeScale;
  _metalLayer.drawableSize = CGSizeMake(_physWidth, _physHeight);
  _pixelBuffer.assign(static_cast<size_t>(_physWidth) * static_cast<size_t>(_physHeight) * 4u, 0);

  if (_frameLoop) {
    const double viewH = std::max<double>(1.0, logicalSize.height);
    op_frame_loop_set_scroll_bounds(_frameLoop, std::max<double>(2200.0, viewH), viewH);
  }

  // Staging textures are retained for CPU backend fallback when Metal direct presentation is unavailable
  id<MTLDevice> device = _metalLayer.device;
  if (device) {
    MTLTextureDescriptor* desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                    width:_physWidth
                                                                                   height:_physHeight
                                                                                mipmapped:NO];
    desc.usage = MTLTextureUsageShaderRead;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    desc.storageMode = device.hasUnifiedMemory ? MTLStorageModeShared : MTLStorageModeManaged;
#pragma clang diagnostic pop
    for (NSUInteger i = 0; i < kUploadRingCount; ++i) {
      _uploadTextures[i] = [device newTextureWithDescriptor:desc];
    }
    _ringIndex = 0;
  }
}

- (instancetype)initWithFrame:(NSRect)frameRect {
  self = [super initWithFrame:frameRect];
  if (self) {
    self.wantsLayer = YES;
    _metalLayer = [CAMetalLayer layer];
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    _metalLayer.device = device;
    _metalLayer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    _metalLayer.framebufferOnly = NO;
    const CGFloat scale = NSScreen.mainScreen ? NSScreen.mainScreen.backingScaleFactor : 2.0;
    self.layer = _metalLayer;
    _inFlightSemaphore = dispatch_semaphore_create(kUploadRingCount);

    if (device) {
      _commandQueue = [device newCommandQueue];
    }
    [self configureSurfaceForLogicalSize:frameRect.size scale:scale];

    if (@available(macOS 14.0, *)) {
      OpenPeachDisplayLinkProxy* proxy = [[OpenPeachDisplayLinkProxy alloc] initWithTarget:self];
      _caDisplayLink = [self displayLinkWithTarget:proxy selector:@selector(onDisplayLink:)];
      [_caDisplayLink addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
    } else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
      CVDisplayLinkCreateWithActiveCGDisplays(&_cvDisplayLink);
      if (_cvDisplayLink) {
        OpenPeachDisplayLinkProxy* proxy = [[OpenPeachDisplayLinkProxy alloc] initWithTarget:self];
        _cvDisplayLinkProxy = (void*)CFBridgingRetain(proxy);
        CVDisplayLinkSetOutputCallback(_cvDisplayLink, &DisplayLinkCallback, _cvDisplayLinkProxy);
        CVDisplayLinkStart(_cvDisplayLink);
      }
#pragma clang diagnostic pop
    }
  }
  return self;
}

- (void)setFrameSize:(NSSize)newSize {
  [super setFrameSize:newSize];
  const CGFloat scale = self.window ? self.window.backingScaleFactor : _backingScale;
  [self configureSurfaceForLogicalSize:newSize scale:scale];
}

- (void)viewDidChangeBackingProperties {
  [super viewDidChangeBackingProperties];
  const CGFloat scale = self.window ? self.window.backingScaleFactor : _backingScale;
  [self configureSurfaceForLogicalSize:self.bounds.size scale:scale];
}

- (BOOL)acceptsFirstResponder {
  return YES;
}

- (NSPoint)flippedLocationForEvent:(NSEvent*)event {
  const NSPoint pt = [self convertPoint:event.locationInWindow fromView:nil];
  const CGFloat flippedY = self.bounds.size.height - pt.y;
  return NSMakePoint(pt.x, flippedY);
}

- (void)mouseDown:(NSEvent*)event {
  if (!_frameLoop) return;
  const NSPoint p = [self flippedLocationForEvent:event];
  op_frame_loop_push_touch(_frameLoop, OP_TOUCH_BEGAN, static_cast<float>(p.x), static_cast<float>(p.y), event.timestamp * 1000.0);
}

- (void)mouseDragged:(NSEvent*)event {
  if (!_frameLoop) return;
  const NSPoint p = [self flippedLocationForEvent:event];
  op_frame_loop_push_touch(_frameLoop, OP_TOUCH_MOVED, static_cast<float>(p.x), static_cast<float>(p.y), event.timestamp * 1000.0);
}

- (void)mouseUp:(NSEvent*)event {
  if (!_frameLoop) return;
  const NSPoint p = [self flippedLocationForEvent:event];
  op_frame_loop_push_touch(_frameLoop, OP_TOUCH_ENDED, static_cast<float>(p.x), static_cast<float>(p.y), event.timestamp * 1000.0);
}

- (void)keyDown:(NSEvent*)event {
  if (!_frameLoop) return;
  if (event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl)) {
    [super keyDown:event];
    return;
  }
  if (event.keyCode == 51) {
    op_frame_loop_push_key(_frameLoop, 0x7Fu, 1u);
    return;
  }
  NSString* chars = event.characters;
  if (!chars || chars.length == 0) return;

  NSData* utf32Data = [chars dataUsingEncoding:NSUTF32LittleEndianStringEncoding];
  if (!utf32Data || utf32Data.length < sizeof(uint32_t)) return;

  const uint32_t* codepoints = static_cast<const uint32_t*>(utf32Data.bytes);
  const size_t count = utf32Data.length / sizeof(uint32_t);
  for (size_t i = 0; i < count; ++i) {
    const uint32_t cp = codepoints[i];
    if (cp >= 0xF700u && cp <= 0xF8FFu) {
      continue;
    }
    if (cp == 0x7Fu || cp == 0x08u) {
      op_frame_loop_push_key(_frameLoop, 0x7Fu, 1u);
    } else if (cp == '\r') {
      op_frame_loop_push_key(_frameLoop, '\n', 0u);
    } else if (cp >= 0x20u || cp == '\n' || cp == '\t') {
      op_frame_loop_push_key(_frameLoop, cp, 0u);
    }
  }
}

- (void)stepOnMainThreadWithTimestampMs:(double)tsMs {
  if (!_frameLoop) return;
  _frameNumber += 1;
  const double effectiveTs = tsMs > 0.0 ? tsMs : static_cast<double>(_frameNumber) * (1000.0 / 120.0);

  // Drain any incoming OPCM commits from CLI file / stdin IPC stream
  if (_compositor) {
    std::vector<uint8_t> opcmPacket;
    while (_opcmQueue.pop(opcmPacket)) {
      op_comp_commit_and_render(
          _compositor,
          opcmPacket.data(),
          opcmPacket.size(),
          effectiveTs / 1000.0,
          OP_COMP_FLAG_NONE);
    }
  }

  op_frame_telemetry_t telemetry{};
  op_frame_loop_step(_frameLoop, _frameNumber, effectiveTs, &telemetry);

  if (!_compositor) {
    return;
  }

  // Fast path: Zero-copy direct CAMetalDrawable Skia Metal presentation
  // Eliminates per-frame CPU op_comp_read_pixels and RGBA->BGRA swizzle!
  id<CAMetalDrawable> drawable = nil;
  if (op_backend_metal_is_active()) {
    drawable = [_metalLayer nextDrawable];
    if (drawable &&
        op_backend_metal_present_drawable((__bridge void*)drawable) == OP_COMP_OK) {
      return;
    }
  }

  // CPU backend fallback path (triple-buffered staging texture upload + GPU blit)
  if (!_commandQueue || !_inFlightSemaphore || _pixelBuffer.empty()) {
    return;
  }
  if (dispatch_semaphore_wait(_inFlightSemaphore, DISPATCH_TIME_NOW) != 0) {
    return;
  }

  id<MTLTexture> uploadTexture = _uploadTextures[_ringIndex];
  if (!uploadTexture || op_comp_read_pixels(_compositor, _pixelBuffer.data(), _pixelBuffer.size()) != OP_COMP_OK) {
    dispatch_semaphore_signal(_inFlightSemaphore);
    return;
  }

  // Convert RGBA8888 (compositor output) -> BGRA8888 (CAMetalLayer requirement)
  uint8_t* px = _pixelBuffer.data();
  const size_t totalBytes = _pixelBuffer.size();
  for (size_t i = 0; i + 3 < totalBytes; i += 4) {
    std::swap(px[i], px[i + 2]);
  }

  [uploadTexture replaceRegion:MTLRegionMake2D(0, 0, _physWidth, _physHeight)
                   mipmapLevel:0
                     withBytes:_pixelBuffer.data()
                   bytesPerRow:static_cast<NSUInteger>(_physWidth) * 4u];

  if (!drawable) {
    drawable = [_metalLayer nextDrawable];
  }
  if (!drawable || !drawable.texture) {
    dispatch_semaphore_signal(_inFlightSemaphore);
    return;
  }

  id<MTLCommandBuffer> commandBuffer = [_commandQueue commandBuffer];
  if (!commandBuffer) {
    dispatch_semaphore_signal(_inFlightSemaphore);
    return;
  }

  id<MTLBlitCommandEncoder> blitEncoder = [commandBuffer blitCommandEncoder];
  if (blitEncoder) {
    const NSUInteger copyW = std::min<NSUInteger>(uploadTexture.width, drawable.texture.width);
    const NSUInteger copyH = std::min<NSUInteger>(uploadTexture.height, drawable.texture.height);
    if (copyW > 0 && copyH > 0) {
      [blitEncoder copyFromTexture:uploadTexture
                       sourceSlice:0
                       sourceLevel:0
                      sourceOrigin:MTLOriginMake(0, 0, 0)
                        sourceSize:MTLSizeMake(copyW, copyH, 1)
                         toTexture:drawable.texture
                  destinationSlice:0
                  destinationLevel:0
                 destinationOrigin:MTLOriginMake(0, 0, 0)];
    }
    [blitEncoder endEncoding];
  }

  _ringIndex = (_ringIndex + 1) % kUploadRingCount;
  dispatch_semaphore_t sem = _inFlightSemaphore;
  [commandBuffer addCompletedHandler:^(__unused id<MTLCommandBuffer> buf) {
    dispatch_semaphore_signal(sem);
  }];
  [commandBuffer presentDrawable:drawable];
  [commandBuffer commit];
}

- (void)stopDisplayLinks {
  _opcmQueue.stop();
  if (@available(macOS 14.0, *)) {
    if (_caDisplayLink) {
      [_caDisplayLink invalidate];
      _caDisplayLink = nil;
    }
  }
  if (_cvDisplayLinkProxy) {
    OpenPeachDisplayLinkProxy* proxy = (__bridge OpenPeachDisplayLinkProxy*)_cvDisplayLinkProxy;
    proxy.target = nil;
  }
  if (_cvDisplayLink) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    CVDisplayLinkStop(_cvDisplayLink);
    CVDisplayLinkRelease(_cvDisplayLink);
#pragma clang diagnostic pop
    _cvDisplayLink = nullptr;
  }
  if (_cvDisplayLinkProxy) {
    CFRelease(_cvDisplayLinkProxy);
    _cvDisplayLinkProxy = nullptr;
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
    uint32_t headlessFrames = 0;
    std::string opcmFilePath;
    bool opcmStdin = false;

    for (int i = 1; i < argc; ++i) {
      if (std::strcmp(argv[i], "--headless-frames") == 0 && i + 1 < argc) {
        headlessFrames = static_cast<uint32_t>(std::max(1, std::atoi(argv[++i])));
      } else if (std::strcmp(argv[i], "--opcm-file") == 0 && i + 1 < argc) {
        opcmFilePath = argv[++i];
      } else if (std::strcmp(argv[i], "--opcm-stdin") == 0) {
        opcmStdin = true;
      }
    }

    if (headlessFrames > 0) {
      return RunHeadlessTrace(headlessFrames, opcmFilePath, opcmStdin);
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
    if (!opcmFilePath.empty()) {
      [view loadOpcmFileAtPath:[NSString stringWithUTF8String:opcmFilePath.c_str()]];
    }
    if (opcmStdin) {
      [view enableOpcmStdinStream];
    }
    window.contentView = view;
    [window makeFirstResponder:view];
    [window center];
    [window makeKeyAndOrderFront:nil];
    [NSApp run];
  }
  return 0;
}
