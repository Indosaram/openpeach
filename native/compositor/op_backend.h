#pragma once

#include "op_compositor.h"

#include "include/core/SkFontMgr.h"
#include "include/core/SkImageInfo.h"
#include "include/core/SkRefCnt.h"
#include "include/core/SkSurface.h"
#include "include/core/SkSurfaceProps.h"

#include <cstdint>
#include <memory>

class GrDirectContext;

namespace openpeach {

class CompositorBackend {
 public:
  virtual ~CompositorBackend() = default;

  virtual op_comp_backend_t kind() const = 0;
  virtual const char* name() const = 0;

  virtual sk_sp<SkSurface> createSurface(uint32_t width, uint32_t height) = 0;
  virtual void flush(SkSurface* surface) = 0;
  virtual GrDirectContext* directContext() { return nullptr; }
  virtual sk_sp<SkFontMgr> fontManager() = 0;
};

// Always-available SIMD CPU backend (SkSurfaces::Raster + bounded SkExecutor thread pool).
std::unique_ptr<CompositorBackend> createCpuBackend();

// Optional Skia Graphite + Dawn GPU backend (enabled when -DOPENPEACH_USE_GRAPHITE_DAWN=ON).
std::unique_ptr<CompositorBackend> createDawnGraphiteBackend();

#if defined(__APPLE__)
// macOS Metal backend (GrDirectContexts::MakeMetal + SkSurfaces::RenderTarget).
std::unique_ptr<CompositorBackend> createMetalBackend();
#endif

#if defined(__linux__)
// Linux headless Vulkan offscreen backend (no WSI swapchain).
std::unique_ptr<CompositorBackend> createVulkanBackend();
// Linux surfaceless EGL backend (EGL_PLATFORM_SURFACELESS_MESA).
std::unique_ptr<CompositorBackend> createEglBackend();
// Linux FontConfig + FreeType font manager with pinned font path support.
sk_sp<SkFontMgr> createLinuxFontManager();
#endif

// Platform-ordered backend factory honoring `backend_hint` and `OPENPEACH_COMPOSITOR_BACKEND`.
std::unique_ptr<CompositorBackend> createBackend(uint32_t backend_hint);

}  // namespace openpeach
