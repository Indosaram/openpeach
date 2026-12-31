#import <CoreFoundation/CoreFoundation.h>
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>

#include "op_backend.h"

#include "include/core/SkBlendMode.h"
#include "include/core/SkCanvas.h"
#include "include/core/SkColor.h"
#include "include/core/SkColorSpace.h"
#include "include/core/SkImage.h"
#include "include/core/SkPaint.h"
#include "include/core/SkRect.h"
#include "include/core/SkSamplingOptions.h"
#include "include/gpu/GpuTypes.h"
#include "include/gpu/ganesh/GrBackendSurface.h"
#include "include/gpu/ganesh/GrDirectContext.h"
#include "include/gpu/ganesh/SkSurfaceGanesh.h"
#include "include/gpu/ganesh/mtl/GrMtlBackendContext.h"
#include "include/gpu/ganesh/mtl/GrMtlBackendSurface.h"
#include "include/gpu/ganesh/mtl/GrMtlDirectContext.h"
#include "include/gpu/ganesh/mtl/GrMtlTypes.h"
#include "include/ports/SkFontMgr_mac_ct.h"

#include <mutex>

namespace openpeach {

namespace {

class MetalBackend;

std::mutex g_metal_backend_mu;
MetalBackend* g_active_metal_backend = nullptr;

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
    std::lock_guard<std::mutex> lock(g_metal_backend_mu);
    g_active_metal_backend = this;
  }

  ~MetalBackend() override {
    {
      std::lock_guard<std::mutex> lock(g_metal_backend_mu);
      if (g_active_metal_backend == this) {
        g_active_metal_backend = nullptr;
      }
    }
    drawable_texture_ = nil;
    last_gpu_snapshot_.reset();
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
    std::lock_guard<std::mutex> lock(g_metal_backend_mu);
    if (!d_context_ || width == 0 || height == 0) {
      return nullptr;
    }
    last_gpu_snapshot_.reset();
    SkImageInfo info = SkImageInfo::Make(
        static_cast<int>(width),
        static_cast<int>(height),
        kRGBA_8888_SkColorType,
        kPremul_SkAlphaType,
        SkColorSpace::MakeSRGB());
    // Preserve LCD subpixel AA on macOS Metal render targets
    SkSurfaceProps props(0, kRGB_H_SkPixelGeometry);
    return SkSurfaces::RenderTarget(
        d_context_.get(),
        skgpu::Budgeted::kNo,
        info,
        /*sampleCount=*/0,
        kTopLeft_GrSurfaceOrigin,
        &props);
  }

  void flush(SkSurface* surface) override {
    std::lock_guard<std::mutex> lock(g_metal_backend_mu);
    if (!d_context_) return;
    if (surface) {
      // Zero-copy GPU-backed snapshot of the Metal offscreen SkSurface
      last_gpu_snapshot_ = surface->makeImageSnapshot();
    }
    if (drawable_texture_ && last_gpu_snapshot_) {
      renderSnapshotToTexture(
          drawable_texture_,
          static_cast<uint32_t>(drawable_texture_.width),
          static_cast<uint32_t>(drawable_texture_.height));
    }
    d_context_->flushAndSubmit(GrSyncCpu::kNo);
  }

  GrDirectContext* directContext() override { return d_context_.get(); }
  sk_sp<SkFontMgr> fontManager() override { return font_mgr_; }

  void setDrawableTexture(id<MTLTexture> texture) {
    drawable_texture_ = texture;
  }

  int32_t renderSnapshotToTexture(id<MTLTexture> texture, uint32_t width, uint32_t height) {
    if (!d_context_ || !texture || width == 0 || height == 0 || !last_gpu_snapshot_) {
      return OP_COMP_ERR_BACKEND_UNAVAILABLE;
    }
    GrMtlTextureInfo mtlInfo;
    mtlInfo.fTexture.retain((__bridge GrMTLHandle)texture);
    GrBackendRenderTarget rt = GrBackendRenderTargets::MakeMtl(
        static_cast<int>(width),
        static_cast<int>(height),
        mtlInfo);
    if (!rt.isValid()) {
      return OP_COMP_ERR_RENDER_FAILED;
    }
    SkSurfaceProps props(0, kRGB_H_SkPixelGeometry);
    sk_sp<SkSurface> dst = SkSurfaces::WrapBackendRenderTarget(
        d_context_.get(),
        rt,
        kTopLeft_GrSurfaceOrigin,
        kBGRA_8888_SkColorType,
        SkColorSpace::MakeSRGB(),
        &props);
    if (!dst || !dst->getCanvas()) {
      return OP_COMP_ERR_RENDER_FAILED;
    }

    SkCanvas* canvas = dst->getCanvas();
    canvas->clear(SK_ColorTRANSPARENT);
    SkPaint copyPaint;
    copyPaint.setBlendMode(SkBlendMode::kSrc);
    if (static_cast<uint32_t>(last_gpu_snapshot_->width()) == width &&
        static_cast<uint32_t>(last_gpu_snapshot_->height()) == height) {
      canvas->drawImage(
          last_gpu_snapshot_.get(),
          0.0f,
          0.0f,
          SkSamplingOptions(SkFilterMode::kNearest),
          &copyPaint);
    } else {
      canvas->drawImageRect(
          last_gpu_snapshot_.get(),
          SkRect::MakeWH(static_cast<SkScalar>(width), static_cast<SkScalar>(height)),
          SkSamplingOptions(SkFilterMode::kLinear),
          &copyPaint);
    }
    d_context_->flushAndSubmit(GrSyncCpu::kNo);
    return OP_COMP_OK;
  }

  int32_t presentDrawable(id<CAMetalDrawable> drawable) {
    if (!drawable || !drawable.texture || !queue_) {
      return OP_COMP_ERR_INVALID_ARG;
    }
    const int32_t rc = renderSnapshotToTexture(
        drawable.texture,
        static_cast<uint32_t>(drawable.texture.width),
        static_cast<uint32_t>(drawable.texture.height));
    if (rc != OP_COMP_OK) {
      return rc;
    }
    id<MTLCommandBuffer> cmdBuf = [queue_ commandBuffer];
    if (!cmdBuf) {
      return OP_COMP_ERR_RENDER_FAILED;
    }
    [cmdBuf presentDrawable:drawable];
    [cmdBuf commit];
    return OP_COMP_OK;
  }

 private:
  id<MTLDevice> device_ = nil;
  id<MTLCommandQueue> queue_ = nil;
  id<MTLTexture> drawable_texture_ = nil;
  sk_sp<GrDirectContext> d_context_;
  sk_sp<SkImage> last_gpu_snapshot_;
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

extern "C" {

OP_COMP_API int32_t op_backend_metal_is_active(void) {
  std::lock_guard<std::mutex> lock(openpeach::g_metal_backend_mu);
  return openpeach::g_active_metal_backend != nullptr ? 1 : 0;
}

OP_COMP_API int32_t op_backend_metal_set_drawable_texture(void* mtl_texture) {
  @autoreleasepool {
    std::lock_guard<std::mutex> lock(openpeach::g_metal_backend_mu);
    if (!openpeach::g_active_metal_backend) {
      return OP_COMP_ERR_BACKEND_UNAVAILABLE;
    }
    id<MTLTexture> tex = mtl_texture ? (__bridge id<MTLTexture>)mtl_texture : nil;
    openpeach::g_active_metal_backend->setDrawableTexture(tex);
    return OP_COMP_OK;
  }
}

OP_COMP_API int32_t op_backend_metal_render_drawable(
    void* mtl_texture,
    uint32_t width,
    uint32_t height) {
  @autoreleasepool {
    std::lock_guard<std::mutex> lock(openpeach::g_metal_backend_mu);
    if (!openpeach::g_active_metal_backend) {
      return OP_COMP_ERR_BACKEND_UNAVAILABLE;
    }
    id<MTLTexture> tex = (__bridge id<MTLTexture>)mtl_texture;
    return openpeach::g_active_metal_backend->renderSnapshotToTexture(tex, width, height);
  }
}

OP_COMP_API int32_t op_backend_metal_present_drawable(void* mtl_drawable) {
  @autoreleasepool {
    std::lock_guard<std::mutex> lock(openpeach::g_metal_backend_mu);
    if (!openpeach::g_active_metal_backend) {
      return OP_COMP_ERR_BACKEND_UNAVAILABLE;
    }
    id<CAMetalDrawable> drawable = (__bridge id<CAMetalDrawable>)mtl_drawable;
    return openpeach::g_active_metal_backend->presentDrawable(drawable);
  }
}

}  // extern "C"
