#pragma once

#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace openpeach {

struct BrowserResult {
  std::string type;  // "opened", "cancel", "dismiss", "success"
  std::string url;
  std::string error;
};

struct PickedFile {
  std::string path;
  std::string name;
  std::string mimeType;
  int64_t size = 0;
  int width = 0;
  int height = 0;
};

struct FilePickResult {
  bool canceled = false;
  std::vector<PickedFile> files;
  std::string error;
};

struct CameraCaptureResult {
  bool ok = false;
  std::string errorCode;
  std::string errorMessage;
  PickedFile file;
};

struct WebViewResult {
  bool ok = false;
  std::string url;
  std::string title;
  std::string evalResult;
  std::string error;
};

struct NotifPermResult {
  std::string status = "undetermined";  // "granted" | "denied" | "undetermined"
  bool granted = false;
  bool canAskAgain = false;
  bool hasBundleIdentity = false;
  std::string error;
};

struct NotifItem {
  std::string identifier;
  std::string title;
  std::string body;
  std::string dataJson;
  double dateMs = 0.0;
};

struct AudioDeviceInfo {
  std::string defaultOutputName;
  bool wiredHeadsetPluggedIn = false;
  bool speakerOn = true;
  bool micMuted = false;
};

struct HapticsResult {
  bool supported = false;
  bool performed = false;
};

struct BoundaryCallRecord {
  std::string method;
  std::string argsSummary;
  std::string outcome;
};

class MacSystemBoundary {
 public:
  virtual ~MacSystemBoundary() = default;

  virtual bool isInjected() const = 0;

  // ExpoWebBrowser
  virtual BrowserResult openBrowser(const std::string& url) = 0;
  virtual BrowserResult openAuthSession(const std::string& url, const std::string& redirectUrl) = 0;
  virtual void dismissBrowser() = 0;
  virtual void dismissAuthSession() = 0;

  // ExpoDocumentPicker / RNCImageCropPicker / SSLPinning.pickCertificate
  virtual FilePickResult openFilePanel(const std::string& title,
                                       const std::vector<std::string>& allowedExtensions,
                                       bool allowMultiple,
                                       bool allowDirectories) = 0;

  // Camera (AVFoundation)
  virtual std::string getCameraPermissionStatus() = 0;
  virtual bool hasCameraDevice() = 0;
  virtual CameraCaptureResult captureCameraPhoto(const std::string& outDir) = 0;

  // WebView (WKWebView)
  virtual bool webViewIsFileUploadSupported() = 0;
  virtual WebViewResult webViewLoadAndEval(const std::string& urlOrHtml,
                                           bool isHtml,
                                           const std::string& jsToEval) = 0;

  // Notifications (UserNotifications)
  virtual NotifPermResult getNotificationPermissions() = 0;
  virtual NotifPermResult requestNotificationPermissions() = 0;
  virtual std::string presentNotification(const NotifItem& item, std::string& outError) = 0;
  virtual std::vector<NotifItem> getPresentedNotifications() = 0;
  virtual bool dismissNotification(const std::string& identifier) = 0;
  virtual void dismissAllNotifications() = 0;
  virtual bool getLastNotificationResponse(NotifItem& outItem, std::string& outActionId) = 0;

  // SoundManager & InCallManager (AudioToolbox / CoreAudio)
  virtual bool playSound(const std::string& nameOrPath, std::string& outError) = 0;
  virtual void stopSound() = 0;
  virtual AudioDeviceInfo getAudioDeviceInfo() = 0;
  virtual bool setSpeakerphoneOn(bool on) = 0;
  virtual bool setMicrophoneMute(bool muted) = 0;
  virtual std::string chooseAudioRoute(const std::string& route) = 0;
  virtual bool setKeepScreenOn(bool on) = 0;

  // ExpoHaptics (NSHapticFeedbackManager)
  virtual HapticsResult performHaptic(const std::string& style) = 0;

  // RNLocalize (macOS CoreTime / timezone auto-sync preferences, zero prompt)
  virtual bool getAutoDateAndTime(bool& outValue) = 0;
  virtual bool getAutoTimeZone(bool& outValue) = 0;

  // Call audit log
  std::vector<BoundaryCallRecord> getCallRecords() const {
    std::lock_guard<std::mutex> lk(recordMutex_);
    return records_;
  }

 protected:
  void recordCall(const std::string& method, const std::string& args, const std::string& outcome) {
    std::lock_guard<std::mutex> lk(recordMutex_);
    records_.push_back({method, args, outcome});
  }

  mutable std::mutex recordMutex_;
  std::vector<BoundaryCallRecord> records_;
};

// Real ImageIO / CoreGraphics helpers (operate on real files on disk)
bool inspectImageFileMac(const std::string& path,
                         int& outWidth,
                         int& outHeight,
                         std::string& outMime,
                         int64_t& outSize);

bool cropImageFileMac(const std::string& srcPath,
                      int targetWidth,
                      int targetHeight,
                      const std::string& outPath,
                      int& outWidth,
                      int& outHeight,
                      int64_t& outSize,
                      std::string& outError);

bool renderFontGlyphsToPngMac(const std::string& glyphs,
                              const std::string& fontFamily,
                              const std::string& fontFilePath,
                              double fontSize,
                              const std::string& colorStr,
                              double lineHeight,
                              double scale,
                              const std::string& outPath,
                              double& outWidth,
                              double& outHeight,
                              std::string& outError);

std::string mimeTypeForExtension(const std::string& path);

std::shared_ptr<MacSystemBoundary> createRealMacSystemBoundary();
std::shared_ptr<MacSystemBoundary> createInjectedMacSystemBoundary(const std::string& jsonConfigPath,
                                                                   std::string& outError);

}  // namespace openpeach
