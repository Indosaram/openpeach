#if defined(__linux__)

#include "op_backend.h"

#include "include/core/SkColorSpace.h"
#include "include/gpu/GpuTypes.h"
#include "include/gpu/ganesh/GrDirectContext.h"
#include "include/gpu/ganesh/SkSurfaceGanesh.h"
#include "include/ports/SkFontMgr_fontconfig.h"
#include "include/ports/SkFontScanner_FreeType.h"

#include <fontconfig/fontconfig.h>

#if defined(OP_COMP_HAS_VULKAN)
#include <vulkan/vulkan.h>
#include "include/gpu/ganesh/vk/GrVkDirectContext.h"
#include "include/gpu/vk/VulkanBackendContext.h"
#endif

#if defined(OP_COMP_HAS_EGL)
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include "include/gpu/ganesh/gl/GrGLDirectContext.h"
#include "include/gpu/ganesh/gl/GrGLInterface.h"
#include "include/gpu/ganesh/gl/egl/GrGLMakeEGLInterface.h"
#endif

#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

namespace openpeach {

sk_sp<SkFontMgr> createLinuxFontManager() {
  FcConfig* fc = FcInitLoadConfigAndFonts();
  if (fc) {
    // Honor pinned custom font directory via OPENPEACH_FONT_DIR if provided.
    if (const char* fontDir = std::getenv("OPENPEACH_FONT_DIR"); fontDir && *fontDir) {
      FcConfigAppFontAddDir(fc, reinterpret_cast<const FcChar8*>(fontDir));
    }
    // Also register bundled OFL font directory when available so Linux headless
    // runs have deterministic fallback typography even without system fonts.
    if (const char* bundledDir = std::getenv("OPENPEACH_BUNDLED_FONT_DIR");
        bundledDir && *bundledDir) {
      FcConfigAppFontAddDir(fc, reinterpret_cast<const FcChar8*>(bundledDir));
    } else {
      FcConfigAppFontAddDir(fc, reinterpret_cast<const FcChar8*>("packages/core/assets/fonts"));
    }
    auto mgr = SkFontMgr_New_FontConfig(fc, SkFontScanner_Make_FreeType());
    if (mgr) {
      return mgr;
    }
  }
  return SkFontMgr::RefEmpty();
}

#if defined(OP_COMP_HAS_VULKAN)
namespace {

class VulkanBackend final : public CompositorBackend {
 public:
  VulkanBackend(VkInstance instance,
                VkPhysicalDevice phys,
                VkDevice device,
                VkQueue queue,
                sk_sp<GrDirectContext> dContext)
      : instance_(instance),
        phys_(phys),
        device_(device),
        queue_(queue),
        d_context_(std::move(dContext)),
        font_mgr_(createLinuxFontManager()) {}

  ~VulkanBackend() override {
    if (d_context_) {
      d_context_->flushAndSubmit(GrSyncCpu::kYes);
      d_context_->releaseResourcesAndAbandonContext();
      d_context_.reset();
    }
    if (device_ != VK_NULL_HANDLE) {
      vkDeviceWaitIdle(device_);
      vkDestroyDevice(device_, nullptr);
    }
    if (instance_ != VK_NULL_HANDLE) {
      vkDestroyInstance(instance_, nullptr);
    }
  }

  op_comp_backend_t kind() const override { return OP_COMP_BACKEND_VULKAN; }
  const char* name() const override { return "vulkan"; }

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
    // Headless Vulkan offscreen RenderTarget without WSI swapchain.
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
  VkInstance instance_ = VK_NULL_HANDLE;
  VkPhysicalDevice phys_ = VK_NULL_HANDLE;
  VkDevice device_ = VK_NULL_HANDLE;
  VkQueue queue_ = VK_NULL_HANDLE;
  sk_sp<GrDirectContext> d_context_;
  sk_sp<SkFontMgr> font_mgr_;
};

}  // namespace

std::unique_ptr<CompositorBackend> createVulkanBackend() {
  VkApplicationInfo appInfo{};
  appInfo.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO;
  appInfo.pApplicationName = "openpeach_compositor";
  appInfo.applicationVersion = VK_MAKE_VERSION(1, 0, 0);
  appInfo.pEngineName = "openpeach";
  appInfo.engineVersion = VK_MAKE_VERSION(1, 0, 0);
  appInfo.apiVersion = VK_API_VERSION_1_1;

  VkInstanceCreateInfo instInfo{};
  instInfo.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO;
  instInfo.pApplicationInfo = &appInfo;
  // Strictly headless: zero WSI surface/swapchain instance extensions.

  VkInstance instance = VK_NULL_HANDLE;
  if (vkCreateInstance(&instInfo, nullptr, &instance) != VK_SUCCESS) {
    return nullptr;
  }

  uint32_t physCount = 0;
  if (vkEnumeratePhysicalDevices(instance, &physCount, nullptr) != VK_SUCCESS || physCount == 0) {
    vkDestroyInstance(instance, nullptr);
    return nullptr;
  }
  std::vector<VkPhysicalDevice> physDevices(physCount);
  vkEnumeratePhysicalDevices(instance, &physCount, physDevices.data());

  auto deviceTypeScore = [](VkPhysicalDeviceType type) -> int {
    switch (type) {
      case VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU:
        return 4;
      case VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU:
        return 3;
      case VK_PHYSICAL_DEVICE_TYPE_VIRTUAL_GPU:
        return 2;
      case VK_PHYSICAL_DEVICE_TYPE_OTHER:
        return 1;
      case VK_PHYSICAL_DEVICE_TYPE_CPU:
      default:
        return 0;
    }
  };

  VkPhysicalDevice chosenPhys = VK_NULL_HANDLE;
  uint32_t chosenQueueFamily = UINT32_MAX;
  int bestScore = -1;
  for (VkPhysicalDevice pd : physDevices) {
    uint32_t qfCount = 0;
    vkGetPhysicalDeviceQueueFamilyProperties(pd, &qfCount, nullptr);
    std::vector<VkQueueFamilyProperties> qfProps(qfCount);
    vkGetPhysicalDeviceQueueFamilyProperties(pd, &qfCount, qfProps.data());
    uint32_t graphicsQueueFamily = UINT32_MAX;
    for (uint32_t i = 0; i < qfCount; ++i) {
      if ((qfProps[i].queueFlags & VK_QUEUE_GRAPHICS_BIT) != 0) {
        graphicsQueueFamily = i;
        break;
      }
    }
    if (graphicsQueueFamily == UINT32_MAX) continue;

    VkPhysicalDeviceProperties props{};
    vkGetPhysicalDeviceProperties(pd, &props);
    const int score = deviceTypeScore(props.deviceType);
    if (score > bestScore) {
      bestScore = score;
      chosenPhys = pd;
      chosenQueueFamily = graphicsQueueFamily;
    }
  }

  if (chosenPhys == VK_NULL_HANDLE) {
    vkDestroyInstance(instance, nullptr);
    return nullptr;
  }

  float priority = 1.0f;
  VkDeviceQueueCreateInfo queueInfo{};
  queueInfo.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO;
  queueInfo.queueFamilyIndex = chosenQueueFamily;
  queueInfo.queueCount = 1;
  queueInfo.pQueuePriorities = &priority;

  VkDeviceCreateInfo devInfo{};
  devInfo.sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO;
  devInfo.queueCreateInfoCount = 1;
  devInfo.pQueueCreateInfos = &queueInfo;

  VkDevice device = VK_NULL_HANDLE;
  if (vkCreateDevice(chosenPhys, &devInfo, nullptr, &device) != VK_SUCCESS) {
    vkDestroyInstance(instance, nullptr);
    return nullptr;
  }

  VkQueue queue = VK_NULL_HANDLE;
  vkGetDeviceQueue(device, chosenQueueFamily, 0, &queue);

  skgpu::VulkanBackendContext backendCtx{};
  backendCtx.fInstance = instance;
  backendCtx.fPhysicalDevice = chosenPhys;
  backendCtx.fDevice = device;
  backendCtx.fQueue = queue;
  backendCtx.fGraphicsQueueIndex = chosenQueueFamily;
  backendCtx.fMaxAPIVersion = VK_API_VERSION_1_1;
  backendCtx.fGetProc = [](const char* name, VkInstance inst, VkDevice dev) -> PFN_vkVoidFunction {
    if (dev != VK_NULL_HANDLE) {
      return vkGetDeviceProcAddr(dev, name);
    }
    return vkGetInstanceProcAddr(inst, name);
  };

  sk_sp<GrDirectContext> dContext = GrDirectContexts::MakeVulkan(backendCtx);
  if (!dContext) {
    vkDestroyDevice(device, nullptr);
    vkDestroyInstance(instance, nullptr);
    return nullptr;
  }

  return std::make_unique<VulkanBackend>(instance, chosenPhys, device, queue, std::move(dContext));
}
#else
std::unique_ptr<CompositorBackend> createVulkanBackend() { return nullptr; }
#endif  // OP_COMP_HAS_VULKAN

#if defined(OP_COMP_HAS_EGL)
namespace {

#ifndef EGL_PLATFORM_SURFACELESS_MESA
#define EGL_PLATFORM_SURFACELESS_MESA 0x31DD
#endif

class EglBackend final : public CompositorBackend {
 public:
  EglBackend(EGLDisplay display,
             EGLContext context,
             sk_sp<GrDirectContext> dContext)
      : display_(display),
        context_(context),
        d_context_(std::move(dContext)),
        font_mgr_(createLinuxFontManager()) {}

  ~EglBackend() override {
    if (d_context_) {
      d_context_->flushAndSubmit(GrSyncCpu::kYes);
      d_context_->releaseResourcesAndAbandonContext();
      d_context_.reset();
    }
    if (display_ != EGL_NO_DISPLAY) {
      eglMakeCurrent(display_, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
      if (context_ != EGL_NO_CONTEXT) {
        eglDestroyContext(display_, context_);
      }
      eglTerminate(display_);
    }
  }

  op_comp_backend_t kind() const override { return OP_COMP_BACKEND_EGL; }
  const char* name() const override { return "egl"; }

  sk_sp<SkSurface> createSurface(uint32_t width, uint32_t height) override {
    if (!d_context_ || width == 0 || height == 0) {
      return nullptr;
    }
    eglMakeCurrent(display_, EGL_NO_SURFACE, EGL_NO_SURFACE, context_);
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
      eglMakeCurrent(display_, EGL_NO_SURFACE, EGL_NO_SURFACE, context_);
      d_context_->flushAndSubmit(GrSyncCpu::kNo);
    }
  }

  GrDirectContext* directContext() override { return d_context_.get(); }
  sk_sp<SkFontMgr> fontManager() override { return font_mgr_; }

 private:
  EGLDisplay display_ = EGL_NO_DISPLAY;
  EGLContext context_ = EGL_NO_CONTEXT;
  sk_sp<GrDirectContext> d_context_;
  sk_sp<SkFontMgr> font_mgr_;
};

}  // namespace

std::unique_ptr<CompositorBackend> createEglBackend() {
  auto getPlatformDisplay = reinterpret_cast<PFNEGLGETPLATFORMDISPLAYEXTPROC>(
      eglGetProcAddress("eglGetPlatformDisplayEXT"));
  EGLDisplay display = EGL_NO_DISPLAY;
  if (getPlatformDisplay) {
    display = getPlatformDisplay(EGL_PLATFORM_SURFACELESS_MESA, EGL_DEFAULT_DISPLAY, nullptr);
  }
  if (display == EGL_NO_DISPLAY) {
    display = eglGetDisplay(EGL_DEFAULT_DISPLAY);
  }
  if (display == EGL_NO_DISPLAY) {
    return nullptr;
  }

  EGLint major = 0, minor = 0;
  if (!eglInitialize(display, &major, &minor)) {
    return nullptr;
  }

  const EGLint configAttribs[] = {
      EGL_SURFACE_TYPE, EGL_PBUFFER_BIT,
      EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT,
      EGL_RED_SIZE, 8,
      EGL_GREEN_SIZE, 8,
      EGL_BLUE_SIZE, 8,
      EGL_ALPHA_SIZE, 8,
      EGL_NONE,
  };
  EGLConfig config = nullptr;
  EGLint numConfigs = 0;
  if (!eglChooseConfig(display, configAttribs, &config, 1, &numConfigs) || numConfigs == 0) {
    eglTerminate(display);
    return nullptr;
  }

  if (!eglBindAPI(EGL_OPENGL_ES_API)) {
    eglTerminate(display);
    return nullptr;
  }

  const EGLint ctxAttribs[] = {
      EGL_CONTEXT_CLIENT_VERSION, 3,
      EGL_NONE,
  };
  EGLContext context = eglCreateContext(display, config, EGL_NO_CONTEXT, ctxAttribs);
  if (context == EGL_NO_CONTEXT) {
    const EGLint ctxAttribs2[] = {
        EGL_CONTEXT_CLIENT_VERSION, 2,
        EGL_NONE,
    };
    context = eglCreateContext(display, config, EGL_NO_CONTEXT, ctxAttribs2);
  }
  if (context == EGL_NO_CONTEXT) {
    eglTerminate(display);
    return nullptr;
  }

  if (!eglMakeCurrent(display, EGL_NO_SURFACE, EGL_NO_SURFACE, context)) {
    eglDestroyContext(display, context);
    eglTerminate(display);
    return nullptr;
  }

  sk_sp<const GrGLInterface> glInterface = GrGLInterfaces::MakeEGL();
  if (!glInterface) {
    eglMakeCurrent(display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
    eglDestroyContext(display, context);
    eglTerminate(display);
    return nullptr;
  }

  sk_sp<GrDirectContext> dContext = GrDirectContexts::MakeGL(std::move(glInterface));
  if (!dContext) {
    eglMakeCurrent(display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
    eglDestroyContext(display, context);
    eglTerminate(display);
    return nullptr;
  }

  return std::make_unique<EglBackend>(display, context, std::move(dContext));
}
#else
std::unique_ptr<CompositorBackend> createEglBackend() { return nullptr; }
#endif  // OP_COMP_HAS_EGL

}  // namespace openpeach

#endif  // __linux__
