#include "op_backend.h"

#if defined(OPENPEACH_GRAPHITE_DAWN)

#include "include/core/SkColorSpace.h"
#include "include/core/SkSurface.h"
#include "include/core/SkSurfaceProps.h"
#include "include/gpu/graphite/Context.h"
#include "include/gpu/graphite/ContextOptions.h"
#include "include/gpu/graphite/Recorder.h"
#include "include/gpu/graphite/Surface.h"
#include "include/gpu/graphite/dawn/DawnBackendContext.h"
#include "include/gpu/graphite/dawn/DawnUtils.h"

#include <dawn/dawn_proc.h>
#include <dawn/native/DawnNative.h>
#include <webgpu/webgpu_cpp.h>

#include <memory>

namespace openpeach {

namespace {

class DawnGraphiteBackend final : public CompositorBackend {
 public:
  DawnGraphiteBackend(
      std::unique_ptr<dawn::native::Instance> instance,
      wgpu::Device device,
      std::unique_ptr<skgpu::graphite::Context> context,
      std::unique_ptr<skgpu::graphite::Recorder> recorder,
      sk_sp<SkFontMgr> fontMgr)
      : instance_(std::move(instance)),
        device_(std::move(device)),
        context_(std::move(context)),
        recorder_(std::move(recorder)),
        fontMgr_(std::move(fontMgr)) {}

  op_comp_backend_t kind() const override {
#if defined(__APPLE__)
    return OP_COMP_BACKEND_METAL;
#else
    return OP_COMP_BACKEND_VULKAN;
#endif
  }
  const char* name() const override { return "graphite-dawn"; }

  sk_sp<SkSurface> createSurface(uint32_t width, uint32_t height) override {
    if (!recorder_ || width == 0 || height == 0) return nullptr;
    SkImageInfo info = SkImageInfo::Make(
        static_cast<int>(width),
        static_cast<int>(height),
        kRGBA_8888_SkColorType,
        kPremul_SkAlphaType,
        SkColorSpace::MakeSRGB());
    SkSurfaceProps props(0, kRGB_H_SkPixelGeometry);
    return SkSurfaces::RenderTarget(recorder_.get(), info, skgpu::Mipmapped::kNo, &props);
  }

  void flush(SkSurface* /*surface*/) override {
    if (!context_ || !recorder_) return;
    auto recording = recorder_->snap();
    if (recording) {
      skgpu::graphite::InsertRecordingInfo info;
      info.fRecording = recording.get();
      context_->insertRecording(info);
      context_->submit(skgpu::graphite::SyncToCpu::kNo);
    }
  }

  sk_sp<SkFontMgr> fontManager() override { return fontMgr_; }

 private:
  std::unique_ptr<dawn::native::Instance> instance_;
  wgpu::Device device_;
  std::unique_ptr<skgpu::graphite::Context> context_;
  std::unique_ptr<skgpu::graphite::Recorder> recorder_;
  sk_sp<SkFontMgr> fontMgr_;
};

}  // namespace

std::unique_ptr<CompositorBackend> createDawnGraphiteBackend() {
  dawnProcSetProcs(&dawn::native::GetProcs());
  auto instance = std::make_unique<dawn::native::Instance>();
  wgpu::RequestAdapterOptions adapterOpts{};
  auto adapters = instance->EnumerateAdapters(&adapterOpts);
  if (adapters.empty()) return nullptr;

  wgpu::DeviceDescriptor devDesc{};
  WGPUDevice rawDevice = adapters.front().CreateDevice(&devDesc);
  if (!rawDevice) return nullptr;
  wgpu::Device device = wgpu::Device::Acquire(rawDevice);

  skgpu::graphite::DawnBackendContext backendCtx{};
  backendCtx.fInstance = wgpu::Instance(instance->Get());
  backendCtx.fDevice = device;
  backendCtx.fQueue = device.GetQueue();

  skgpu::graphite::ContextOptions opts{};
  auto context = skgpu::graphite::ContextFactory::MakeDawn(backendCtx, opts);
  if (!context) return nullptr;
  auto recorder = context->makeRecorder();
  if (!recorder) return nullptr;

  auto fallbackCpu = createCpuBackend();
  return std::make_unique<DawnGraphiteBackend>(
      std::move(instance),
      std::move(device),
      std::move(context),
      std::move(recorder),
      fallbackCpu ? fallbackCpu->fontManager() : nullptr);
}

}  // namespace openpeach

#else

namespace openpeach {

std::unique_ptr<CompositorBackend> createDawnGraphiteBackend() {
  return nullptr;
}

}  // namespace openpeach

#endif  // OPENPEACH_GRAPHITE_DAWN
