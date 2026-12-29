#include "macos_system_bridge.h"

#include <algorithm>
#include <cctype>
#include <filesystem>
#include <fstream>
#include <sstream>

namespace openpeach {

namespace {

std::string lowerExt(const std::string& path) {
  auto dot = path.rfind('.');
  if (dot == std::string::npos) return "";
  std::string ext = path.substr(dot + 1);
  for (char& c : ext) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  return ext;
}

class PortableUnavailableBoundary final : public MacSystemBoundary {
 public:
  bool isInjected() const override { return false; }

  BrowserResult openBrowser(const std::string& url) override {
    recordCall("openBrowser", url, "unavailable:non-macos");
    return {"cancel", "", "Browser launch unavailable on non-macOS host"};
  }

  BrowserResult openAuthSession(const std::string& url, const std::string& redirectUrl) override {
    recordCall("openAuthSession", url + " -> " + redirectUrl, "unavailable:non-macos");
    return {"cancel", "", "ASWebAuthenticationSession unavailable on non-macOS host"};
  }

  void dismissBrowser() override { recordCall("dismissBrowser", "", "noop:non-macos"); }
  void dismissAuthSession() override { recordCall("dismissAuthSession", "", "noop:non-macos"); }

  FilePickResult openFilePanel(const std::string& title,
                               const std::vector<std::string>&,
                               bool,
                               bool) override {
    recordCall("openFilePanel", title, "unavailable:non-macos");
    FilePickResult r;
    r.error = "Native file panel unavailable on non-macOS host";
    return r;
  }

  std::string getCameraPermissionStatus() override {
    recordCall("getCameraPermissionStatus", "", "denied:non-macos");
    return "denied";
  }

  bool hasCameraDevice() override {
    recordCall("hasCameraDevice", "", "false:non-macos");
    return false;
  }

  CameraCaptureResult captureCameraPhoto(const std::string&) override {
    recordCall("captureCameraPhoto", "", "unavailable:non-macos");
    CameraCaptureResult r;
    r.ok = false;
    r.errorCode = "E_NO_CAMERA_PERMISSION";
    r.errorMessage = "Camera capture unavailable on non-macOS host";
    return r;
  }

  bool webViewIsFileUploadSupported() override {
    recordCall("webViewIsFileUploadSupported", "", "false:non-macos");
    return false;
  }

  WebViewResult webViewLoadAndEval(const std::string& urlOrHtml, bool, const std::string&) override {
    recordCall("webViewLoadAndEval", urlOrHtml, "unavailable:non-macos");
    WebViewResult r;
    r.ok = false;
    r.error = "WKWebView unavailable on non-macOS host";
    return r;
  }

  NotifPermResult getNotificationPermissions() override {
    recordCall("getNotificationPermissions", "", "undetermined:non-macos");
    NotifPermResult r;
    r.status = "undetermined";
    r.granted = false;
    r.canAskAgain = false;
    r.hasBundleIdentity = false;
    r.error = "UserNotifications unavailable on non-macOS host";
    return r;
  }

  NotifPermResult requestNotificationPermissions() override {
    return getNotificationPermissions();
  }

  std::string presentNotification(const NotifItem& item, std::string& outError) override {
    recordCall("presentNotification", item.title, "unavailable:non-macos");
    outError = "UserNotifications unavailable on non-macOS host";
    return "";
  }

  std::vector<NotifItem> getPresentedNotifications() override {
    recordCall("getPresentedNotifications", "", "empty:non-macos");
    return {};
  }

  bool dismissNotification(const std::string& identifier) override {
    recordCall("dismissNotification", identifier, "false:non-macos");
    return false;
  }

  void dismissAllNotifications() override {
    recordCall("dismissAllNotifications", "", "noop:non-macos");
  }

  bool getLastNotificationResponse(NotifItem&, std::string&) override {
    recordCall("getLastNotificationResponse", "", "none:non-macos");
    return false;
  }

  bool playSound(const std::string& nameOrPath, std::string& outError) override {
    recordCall("playSound", nameOrPath, "unavailable:non-macos");
    outError = "Audio playback unavailable on non-macOS host";
    return false;
  }

  void stopSound() override { recordCall("stopSound", "", "noop:non-macos"); }

  AudioDeviceInfo getAudioDeviceInfo() override {
    recordCall("getAudioDeviceInfo", "", "unavailable:non-macos");
    return AudioDeviceInfo{};
  }

  bool setSpeakerphoneOn(bool on) override {
    recordCall("setSpeakerphoneOn", on ? "true" : "false", "unavailable:non-macos");
    return false;
  }

  bool setMicrophoneMute(bool muted) override {
    recordCall("setMicrophoneMute", muted ? "true" : "false", "unavailable:non-macos");
    return false;
  }

  std::string chooseAudioRoute(const std::string& route) override {
    recordCall("chooseAudioRoute", route, "unavailable:non-macos");
    return "NONE";
  }

  bool setKeepScreenOn(bool on) override {
    recordCall("setKeepScreenOn", on ? "true" : "false", "unavailable:non-macos");
    return false;
  }

  HapticsResult performHaptic(const std::string& style) override {
    recordCall("performHaptic", style, "unsupported:non-macos");
    return {false, false};
  }

  bool getAutoDateAndTime(bool&) override {
    recordCall("getAutoDateAndTime", "", "unavailable:non-macos");
    return false;
  }

  bool getAutoTimeZone(bool&) override {
    recordCall("getAutoTimeZone", "", "unavailable:non-macos");
    return false;
  }
};

}  // namespace

std::string mimeTypeForExtension(const std::string& path) {
  std::string ext = lowerExt(path);
  if (ext == "png") return "image/png";
  if (ext == "jpg" || ext == "jpeg") return "image/jpeg";
  if (ext == "gif") return "image/gif";
  if (ext == "webp") return "image/webp";
  if (ext == "pdf") return "application/pdf";
  if (ext == "txt") return "text/plain";
  if (ext == "json") return "application/json";
  if (ext == "pem" || ext == "crt" || ext == "cer") return "application/x-pem-file";
  if (ext == "p12" || ext == "pfx") return "application/x-pkcs12";
  return "application/octet-stream";
}

bool inspectImageFileMac(const std::string& path,
                         int& outWidth,
                         int& outHeight,
                         std::string& outMime,
                         int64_t& outSize) {
  std::error_code ec;
  if (!std::filesystem::exists(path, ec)) return false;
  outSize = static_cast<int64_t>(std::filesystem::file_size(path, ec));
  outMime = mimeTypeForExtension(path);
  outWidth = 0;
  outHeight = 0;
  std::ifstream ifs(path, std::ios::binary);
  if (!ifs) return false;
  unsigned char hdr[24] = {};
  ifs.read(reinterpret_cast<char*>(hdr), sizeof(hdr));
  if (ifs.gcount() >= 24 && hdr[0] == 0x89 && hdr[1] == 'P' && hdr[2] == 'N' && hdr[3] == 'G') {
    outWidth = (hdr[16] << 24) | (hdr[17] << 16) | (hdr[18] << 8) | hdr[19];
    outHeight = (hdr[20] << 24) | (hdr[21] << 16) | (hdr[22] << 8) | hdr[23];
    return true;
  }
  return outSize > 0;
}

bool cropImageFileMac(const std::string&,
                      int,
                      int,
                      const std::string&,
                      int&,
                      int&,
                      int64_t&,
                      std::string& outError) {
  outError = "ImageIO cropping unavailable on non-macOS host";
  return false;
}

bool renderFontGlyphsToPngMac(const std::string&,
                              const std::string&,
                              const std::string&,
                              double,
                              const std::string&,
                              double,
                              double,
                              const std::string&,
                              double&,
                              double&,
                              std::string& outError) {
  outError = "CoreText font rendering unavailable on non-macOS host";
  return false;
}

std::shared_ptr<MacSystemBoundary> createRealMacSystemBoundary() {
  return std::make_shared<PortableUnavailableBoundary>();
}

std::shared_ptr<MacSystemBoundary> createInjectedMacSystemBoundary(const std::string&,
                                                                   std::string& outError) {
  outError = "Injected macOS system boundary requires macOS Objective-C++ build";
  return nullptr;
}

}  // namespace openpeach
