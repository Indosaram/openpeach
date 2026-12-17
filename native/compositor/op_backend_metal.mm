#import <CoreFoundation/CoreFoundation.h>
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>

#include "op_backend.h"

#include "include/core/SkColorSpace.h"
#include "include/gpu/GpuTypes.h"
#include "include/gpu/ganesh/GrDirectContext.h"
#include "include/gpu/ganesh/SkSurfaceGanesh.h"
#include "include/gpu/ganesh/mtl/GrMtlBackendContext.h"
#include "include/gpu/ganesh/mtl/GrMtlDirectContext.h"
#include "include/ports/SkFontMgr_mac_ct.h"

namespace openpeach {

namespace {

class MetalBackend final : public CompositorBackend {
 public:
  MetalBackend(id<MTLDevice> device,
               id<MTLCommandQueue> queue,
               sk_sp<GrDirectContext> dContext)
      : device_(device), queue_(queue), d_context_(std::move(dContext)) {
    font_mgr_ = SkFontMgr_New_CoreText(nullptr);
    if (!font_mgr_) {
      font_mgr_ = SkFontMgr::RefEmpty();
    }
  }

  ~MetalBackend() override {
    if (d_context_) {
      d_context_->flushAndSubmit(GrSyncCpu::kYes);
      d_context_->releaseResourcesAndAbandonContext();
      d_context_.reset();
    }
    queue_ = nil;
    device_ = nil;
  }

  op_comp_backend_t kind() const override { return OP_COMP_BACKEND_METAL; }
  const char* name() const override { return "metal"; }

  sk_sp<SkSurface> createSurface(uint32_t width, uint32_t height) override {
    if (!d_context_ || width == 0 || height == 0) {
      return nullptr;
    }
    SkImageInfo info = SkImageInfo::Make(
        static_cast<int>(width),
        static_cast<int>(height),
        kRGBA_8888_SkColorType,
        kPremul_SkAlphaType,
        SkColorSpace::MakeSRGB());
    SkSurfaceProps props(0, kUnknown_SkPixelGeometry);
    return SkSurfaces::RenderTarget(
        d_context_.get(),
        skgpu::Budgeted::kNo,
        info,
        /*sampleCount=*/0,
        kTopLeft_GrSurfaceOrigin,
        &props);
  }

  void flush(SkSurface* /*surface*/) override {
    if (d_context_) {
      d_context_->flushAndSubmit(GrSyncCpu::kNo);
    }
  }

  GrDirectContext* directContext() override { return d_context_.get(); }
  sk_sp<SkFontMgr> fontManager() override { return font_mgr_; }

 private:
  id<MTLDevice> device_ = nil;
  id<MTLCommandQueue> queue_ = nil;
  sk_sp<GrDirectContext> d_context_;
  sk_sp<SkFontMgr> font_mgr_;
};

}  // namespace

std::unique_ptr<CompositorBackend> createMetalBackend() {
  @autoreleasepool {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) {
      return nullptr;
    }
    id<MTLCommandQueue> queue = [device newCommandQueue];
    if (!queue) {
      return nullptr;
    }

    GrMtlBackendContext backendContext = {};
    backendContext.fDevice.retain((__bridge GrMTLHandle)device);
    backendContext.fQueue.retain((__bridge GrMTLHandle)queue);

    sk_sp<GrDirectContext> dContext = GrDirectContexts::MakeMetal(backendContext);
    if (!dContext) {
      return nullptr;
    }
    return std::make_unique<MetalBackend>(device, queue, std::move(dContext));
  }
}

}  // namespace openpeach
