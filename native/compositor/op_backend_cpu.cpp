#include "op_backend.h"

#include "include/core/SkColorSpace.h"
#include "include/core/SkExecutor.h"
#include "include/core/SkSurface.h"

#if defined(__APPLE__)
#include "include/ports/SkFontMgr_mac_ct.h"
#elif defined(_WIN32)
#include "include/ports/SkTypeface_win.h"
#endif

#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <mutex>
#include <string>
#include <thread>

namespace openpeach {

namespace {

void ensureBoundedSkExecutor() {
  static std::once_flag once;
  static std::unique_ptr<SkExecutor> executor;
  std::call_once(once, []() {
    unsigned int hw = std::thread::hardware_concurrency();
    int threads = static_cast<int>(std::clamp(hw == 0 ? 4u : hw, 2u, 8u));
    executor = SkExecutor::MakeFIFOThreadPool(threads, /*allowBorrowing=*/true);
    if (executor) {
      SkExecutor::SetDefault(executor.get());
    }
  });
}

std::string toLowerTrim(const char* raw) {
  if (!raw) return {};
  std::string out;
  for (const char* p = raw; *p; ++p) {
    unsigned char ch = static_cast<unsigned char>(*p);
    if (!std::isspace(ch)) {
      out.push_back(static_cast<char>(std::tolower(ch)));
    }
  }
  return out;
}

class CpuBackend final : public CompositorBackend {
 public:
  CpuBackend() {
    ensureBoundedSkExecutor();
#if defined(__APPLE__)
    font_mgr_ = SkFontMgr_New_CoreText(nullptr);
#elif defined(__linux__)
    font_mgr_ = createLinuxFontManager();
#elif defined(_WIN32)
    font_mgr_ = SkFontMgr_New_DirectWrite();
#endif
    if (!font_mgr_) {
      font_mgr_ = SkFontMgr::RefEmpty();
    }
  }

  op_comp_backend_t kind() const override { return OP_COMP_BACKEND_CPU; }
  const char* name() const override { return "cpu"; }

  sk_sp<SkSurface> createSurface(uint32_t width, uint32_t height) override {
    if (width == 0 || height == 0) {
      return nullptr;
    }
    SkImageInfo info = SkImageInfo::Make(
        static_cast<int>(width),
        static_cast<int>(height),
        kRGBA_8888_SkColorType,
        kPremul_SkAlphaType,
        SkColorSpace::MakeSRGB());
    SkSurfaceProps props(0, kUnknown_SkPixelGeometry);
    return SkSurfaces::Raster(info, &props);
  }

  void flush(SkSurface* /*surface*/) override {
    // Raster surface writes synchronously into CPU memory.
  }

  sk_sp<SkFontMgr> fontManager() override { return font_mgr_; }

 private:
  sk_sp<SkFontMgr> font_mgr_;
};

}  // namespace

std::unique_ptr<CompositorBackend> createCpuBackend() {
  return std::make_unique<CpuBackend>();
}

std::unique_ptr<CompositorBackend> createBackend(uint32_t backend_hint) {
  uint32_t requested = backend_hint;
  const std::string env = toLowerTrim(std::getenv("OPENPEACH_COMPOSITOR_BACKEND"));
  bool prefer_dawn = false;

  if (requested == OP_COMP_BACKEND_AUTO) {
    if (env == "cpu" || env == "raster" || env == "simd") {
      requested = OP_COMP_BACKEND_CPU;
    } else if (env == "metal") {
      requested = OP_COMP_BACKEND_METAL;
    } else if (env == "vulkan" || env == "vk") {
      requested = OP_COMP_BACKEND_VULKAN;
    } else if (env == "egl" || env == "gl") {
      requested = OP_COMP_BACKEND_EGL;
    } else if (env == "dawn" || env == "graphite" || env == "webgpu") {
      prefer_dawn = true;
    }
  }

  if (requested == OP_COMP_BACKEND_CPU) {
    return createCpuBackend();
  }

#if defined(OPENPEACH_GRAPHITE_DAWN)
  if (prefer_dawn || requested == OP_COMP_BACKEND_AUTO) {
    if (auto dawn = createDawnGraphiteBackend()) {
      return dawn;
    }
    if (prefer_dawn) {
      return nullptr;
    }
  }
#else
  (void)prefer_dawn;
#endif

#if defined(__APPLE__)
  if (requested == OP_COMP_BACKEND_METAL || requested == OP_COMP_BACKEND_AUTO) {
    if (auto metal = createMetalBackend()) {
      return metal;
    }
    if (requested == OP_COMP_BACKEND_METAL) {
      return nullptr;
    }
  }
  return createCpuBackend();
#elif defined(__linux__)
  if (requested == OP_COMP_BACKEND_VULKAN) {
    return createVulkanBackend();
  }
  if (requested == OP_COMP_BACKEND_EGL) {
    return createEglBackend();
  }
  // Linux AUTO order: headless Vulkan -> surfaceless EGL -> SIMD CPU.
  if (auto vk = createVulkanBackend()) {
    return vk;
  }
  if (auto egl = createEglBackend()) {
    return egl;
  }
  return createCpuBackend();
#else
  return createCpuBackend();
#endif
}

}  // namespace openpeach
