#import <AppKit/AppKit.h>
#import <AudioToolbox/AudioToolbox.h>
#import <AuthenticationServices/AuthenticationServices.h>
#import <AVFoundation/AVFoundation.h>
#import <CoreAudio/CoreAudio.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreText/CoreText.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <IOKit/pwr_mgt/IOPMLib.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <UserNotifications/UserNotifications.h>
#import <WebKit/WebKit.h>

#include "macos_system_bridge.h"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <dlfcn.h>
#include <filesystem>
#include <fstream>
#include <sstream>

namespace fs = std::filesystem;

namespace {

std::string nsToStd(NSString* s) {
  if (!s) return "";
  const char* utf8 = [s UTF8String];
  return utf8 ? std::string(utf8) : "";
}

NSString* stdToNs(const std::string& s) {
  return [NSString stringWithUTF8String:s.c_str()];
}

void ensureAppKitInitialized() {
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    void (^initBlock)(void) = ^{
      if (NSApp == nil) {
        [NSApplication sharedApplication];
      }
      if ([NSApp activationPolicy] == NSApplicationActivationPolicyProhibited) {
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
      }
    };
    if ([NSThread isMainThread]) {
      initBlock();
    } else {
      dispatch_sync(dispatch_get_main_queue(), initBlock);
    }
  });
}

void runOnMainSync(void (^block)(void)) {
  if ([NSThread isMainThread]) {
    block();
  } else {
    dispatch_sync(dispatch_get_main_queue(), block);
  }
}

void pumpMainRunLoopUntil(BOOL (^doneCheck)(void), NSTimeInterval timeoutSec) {
  NSDate* deadline = [NSDate dateWithTimeIntervalSinceNow:timeoutSec];
  while (!doneCheck() && [deadline timeIntervalSinceNow] > 0) {
    @autoreleasepool {
      [[NSRunLoop mainRunLoop] runMode:NSDefaultRunLoopMode
                            beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    }
  }
}

}  // namespace

@interface OpenPeachAuthPresentationProvider : NSObject <ASWebAuthenticationPresentationContextProviding>
@property(nonatomic, strong) NSWindow* anchorWindow;
@end

@implementation OpenPeachAuthPresentationProvider
- (ASPresentationAnchor)presentationAnchorForWebAuthenticationSession:(ASWebAuthenticationSession*)session {
  (void)session;
  return self.anchorWindow;
}
@end

@interface OpenPeachPhotoCaptureDelegate : NSObject <AVCapturePhotoCaptureDelegate>
@property(nonatomic, strong) NSData* photoData;
@property(nonatomic, strong) NSError* captureError;
@property(nonatomic, strong) dispatch_semaphore_t doneSem;
@end

@implementation OpenPeachPhotoCaptureDelegate
- (void)captureOutput:(AVCapturePhotoOutput*)output
    didFinishProcessingPhoto:(AVCapturePhoto*)photo
                       error:(NSError*)error {
  (void)output;
  if (error) {
    self.captureError = error;
  } else {
    self.photoData = [photo fileDataRepresentation];
  }
  if (self.doneSem) dispatch_semaphore_signal(self.doneSem);
}
@end

@interface OpenPeachWebViewNavDelegate : NSObject <WKNavigationDelegate>
@property(nonatomic, assign) BOOL finished;
@property(nonatomic, strong) NSError* navError;
@end

@implementation OpenPeachWebViewNavDelegate
- (void)webView:(WKWebView*)webView didFinishNavigation:(WKNavigation*)navigation {
  (void)webView;
  (void)navigation;
  self.finished = YES;
}
- (void)webView:(WKWebView*)webView didFailNavigation:(WKNavigation*)navigation withError:(NSError*)error {
  (void)webView;
  (void)navigation;
  self.navError = error;
  self.finished = YES;
}
- (void)webView:(WKWebView*)webView didFailProvisionalNavigation:(WKNavigation*)navigation withError:(NSError*)error {
  (void)webView;
  (void)navigation;
  self.navError = error;
  self.finished = YES;
}
@end

namespace openpeach {

std::string mimeTypeForExtension(const std::string& path) {
  std::string ext = fs::path(path).extension().string();
  std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  if (!ext.empty() && ext[0] == '.') ext = ext.substr(1);
  if (ext.empty()) return "application/octet-stream";
  @autoreleasepool {
    UTType* ut = [UTType typeWithFilenameExtension:stdToNs(ext)];
    if (ut && ut.preferredMIMEType) {
      return nsToStd(ut.preferredMIMEType);
    }
  }
  if (ext == "png") return "image/png";
  if (ext == "jpg" || ext == "jpeg") return "image/jpeg";
  if (ext == "gif") return "image/gif";
  if (ext == "webp") return "image/webp";
  if (ext == "pdf") return "application/pdf";
  if (ext == "p12" || ext == "pfx") return "application/x-pkcs12";
  if (ext == "pem" || ext == "crt" || ext == "cer") return "application/x-pem-file";
  if (ext == "txt") return "text/plain";
  if (ext == "json") return "application/json";
  return "application/octet-stream";
}

bool inspectImageFileMac(const std::string& path,
                         int& outWidth,
                         int& outHeight,
                         std::string& outMime,
                         int64_t& outSize) {
  outWidth = 0;
  outHeight = 0;
  outMime = mimeTypeForExtension(path);
  outSize = 0;
  std::error_code ec;
  if (!fs::exists(path, ec)) return false;
  outSize = static_cast<int64_t>(fs::file_size(path, ec));
  @autoreleasepool {
    NSURL* url = [NSURL fileURLWithPath:stdToNs(path)];
    CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
    if (!src) return false;
    CFDictionaryRef props = CGImageSourceCopyPropertiesAtIndex(src, 0, NULL);
    if (props) {
      CFNumberRef wNum = (CFNumberRef)CFDictionaryGetValue(props, kCGImagePropertyPixelWidth);
      CFNumberRef hNum = (CFNumberRef)CFDictionaryGetValue(props, kCGImagePropertyPixelHeight);
      if (wNum) CFNumberGetValue(wNum, kCFNumberIntType, &outWidth);
      if (hNum) CFNumberGetValue(hNum, kCFNumberIntType, &outHeight);
      CFRelease(props);
    }
    CFStringRef uti = CGImageSourceGetType(src);
    if (uti) {
      UTType* ut = [UTType typeWithIdentifier:(__bridge NSString*)uti];
      if (ut && ut.preferredMIMEType) {
        outMime = nsToStd(ut.preferredMIMEType);
      }
    }
    CFRelease(src);
    return outWidth > 0 && outHeight > 0;
  }
}

bool cropImageFileMac(const std::string& srcPath,
                      int targetWidth,
                      int targetHeight,
                      const std::string& outPath,
                      int& outWidth,
                      int& outHeight,
                      int64_t& outSize,
                      std::string& outError) {
  @autoreleasepool {
    NSURL* srcUrl = [NSURL fileURLWithPath:stdToNs(srcPath)];
    CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)srcUrl, NULL);
    if (!src) {
      outError = "Failed to open source image: " + srcPath;
      return false;
    }
    CGImageRef cgImg = CGImageSourceCreateImageAtIndex(src, 0, NULL);
    CFRelease(src);
    if (!cgImg) {
      outError = "Failed to decode image: " + srcPath;
      return false;
    }
    size_t srcW = CGImageGetWidth(cgImg);
    size_t srcH = CGImageGetHeight(cgImg);
    int dstW = targetWidth > 0 ? targetWidth : static_cast<int>(srcW);
    int dstH = targetHeight > 0 ? targetHeight : static_cast<int>(srcH);

    // Center-crop to target aspect ratio, then draw at dstW x dstH
    double srcAspect = srcH > 0 ? static_cast<double>(srcW) / static_cast<double>(srcH) : 1.0;
    double dstAspect = dstH > 0 ? static_cast<double>(dstW) / static_cast<double>(dstH) : 1.0;
    CGRect cropRect = CGRectMake(0, 0, static_cast<CGFloat>(srcW), static_cast<CGFloat>(srcH));
    if (srcAspect > dstAspect) {
      double newW = static_cast<double>(srcH) * dstAspect;
      cropRect.origin.x = static_cast<CGFloat>((static_cast<double>(srcW) - newW) * 0.5);
      cropRect.size.width = static_cast<CGFloat>(newW);
    } else if (srcAspect < dstAspect) {
      double newH = static_cast<double>(srcW) / dstAspect;
      cropRect.origin.y = static_cast<CGFloat>((static_cast<double>(srcH) - newH) * 0.5);
      cropRect.size.height = static_cast<CGFloat>(newH);
    }
    CGImageRef cropped = CGImageCreateWithImageInRect(cgImg, cropRect);
    CGImageRelease(cgImg);
    if (!cropped) {
      outError = "CGImageCreateWithImageInRect failed";
      return false;
    }

    CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(NULL, static_cast<size_t>(dstW), static_cast<size_t>(dstH),
                                             8, static_cast<size_t>(dstW) * 4, cs,
                                             kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(cs);
    if (!ctx) {
      CGImageRelease(cropped);
      outError = "CGBitmapContextCreate failed";
      return false;
    }
    CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
    CGContextDrawImage(ctx, CGRectMake(0, 0, dstW, dstH), cropped);
    CGImageRelease(cropped);
    CGImageRef resized = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    if (!resized) {
      outError = "CGBitmapContextCreateImage failed";
      return false;
    }

    fs::create_directories(fs::path(outPath).parent_path());
    NSURL* outUrl = [NSURL fileURLWithPath:stdToNs(outPath)];
    std::string ext = fs::path(outPath).extension().string();
    std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    CFStringRef destType = (ext == ".jpg" || ext == ".jpeg")
                               ? (__bridge CFStringRef)UTTypeJPEG.identifier
                               : (__bridge CFStringRef)UTTypePNG.identifier;
    CGImageDestinationRef dest = CGImageDestinationCreateWithURL((__bridge CFURLRef)outUrl, destType, 1, NULL);
    if (!dest) {
      CGImageRelease(resized);
      outError = "CGImageDestinationCreateWithURL failed";
      return false;
    }
    CGImageDestinationAddImage(dest, resized, NULL);
    bool finalized = CGImageDestinationFinalize(dest);
    CFRelease(dest);
    CGImageRelease(resized);
    if (!finalized) {
      outError = "CGImageDestinationFinalize failed";
      return false;
    }
    outWidth = dstW;
    outHeight = dstH;
    std::error_code ec;
    outSize = static_cast<int64_t>(fs::file_size(outPath, ec));
    return true;
  }
}

// ============================================================================
// RealMacSystemBoundary: real macOS frameworks, lazy-initialized on call only
// ============================================================================
class RealMacSystemBoundary final : public MacSystemBoundary {
 public:
  bool isInjected() const override { return false; }

  BrowserResult openBrowser(const std::string& url) override {
    BrowserResult res;
    @autoreleasepool {
      NSURL* nsUrl = [NSURL URLWithString:stdToNs(url)];
      if (!nsUrl) {
        res.type = "cancel";
        res.error = "Invalid URL: " + url;
      } else {
        BOOL opened = [[NSWorkspace sharedWorkspace] openURL:nsUrl];
        res.type = opened ? "opened" : "cancel";
        if (!opened) res.error = "NSWorkspace failed to open URL";
      }
    }
    recordCall("openBrowser", url, res.type);
    return res;
  }

  BrowserResult openAuthSession(const std::string& url, const std::string& redirectUrl) override {
    BrowserResult res;
    @autoreleasepool {
      NSURL* authUrl = [NSURL URLWithString:stdToNs(url)];
      NSURL* cbUrl = [NSURL URLWithString:stdToNs(redirectUrl)];
      NSString* scheme = cbUrl.scheme;
      if (!authUrl) {
        res.type = "cancel";
        res.error = "Invalid auth URL";
        recordCall("openAuthSession", url, "error");
        return res;
      }
      ensureAppKitInitialized();
      __block BOOL done = NO;
      __block NSURL* returnedUrl = nil;
      __block NSError* authError = nil;
      runOnMainSync(^{
        NSWindow* anchor = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 1, 1)
                                                       styleMask:NSWindowStyleMaskBorderless
                                                         backing:NSBackingStoreBuffered
                                                           defer:NO];
        OpenPeachAuthPresentationProvider* provider = [OpenPeachAuthPresentationProvider new];
        provider.anchorWindow = anchor;
        ASWebAuthenticationSession* session =
            [[ASWebAuthenticationSession alloc] initWithURL:authUrl
                                          callbackURLScheme:scheme
                                          completionHandler:^(NSURL* callbackURL, NSError* error) {
                                            returnedUrl = callbackURL;
                                            authError = error;
                                            done = YES;
                                          }];
        session.presentationContextProvider = provider;
        activeAuthSession_ = session;
        if (![session start]) {
          done = YES;
        } else {
          pumpMainRunLoopUntil(^BOOL { return done; }, 120.0);
        }
        activeAuthSession_ = nil;
        [anchor close];
      });
      if (returnedUrl) {
        res.type = "success";
        res.url = nsToStd([returnedUrl absoluteString]);
      } else if (authError && authError.code == ASWebAuthenticationSessionErrorCodeCanceledLogin) {
        res.type = "cancel";
      } else {
        res.type = "dismiss";
        if (authError) res.error = nsToStd([authError localizedDescription]);
      }
    }
    recordCall("openAuthSession", url, res.type);
    return res;
  }

  void dismissBrowser() override {
    recordCall("dismissBrowser", "", "ok");
  }

  void dismissAuthSession() override {
    @autoreleasepool {
      if (activeAuthSession_) {
        runOnMainSync(^{
          [activeAuthSession_ cancel];
        });
      }
    }
    recordCall("dismissAuthSession", "", "ok");
  }

  FilePickResult openFilePanel(const std::string& title,
                               const std::vector<std::string>& allowedExtensions,
                               bool allowMultiple,
                               bool allowDirectories) override {
    FilePickResult res;
    FilePickResult* resPtr = &res;
    @autoreleasepool {
      ensureAppKitInitialized();
      runOnMainSync(^{
        NSOpenPanel* panel = [NSOpenPanel openPanel];
        if (!title.empty()) [panel setTitle:stdToNs(title)];
        [panel setCanChooseFiles:!allowDirectories];
        [panel setCanChooseDirectories:allowDirectories];
        [panel setAllowsMultipleSelection:allowMultiple];
        if (!allowedExtensions.empty()) {
          NSMutableArray<UTType*>* types = [NSMutableArray array];
          for (const auto& ext : allowedExtensions) {
            UTType* ut = [UTType typeWithFilenameExtension:stdToNs(ext)];
            if (ut) [types addObject:ut];
          }
          if ([types count] > 0) [panel setAllowedContentTypes:types];
        }
        NSModalResponse resp = [panel runModal];
        if (resp == NSModalResponseOK) {
          resPtr->canceled = false;
          for (NSURL* u in [panel URLs]) {
            PickedFile pf;
            pf.path = nsToStd([u path]);
            pf.name = nsToStd([u lastPathComponent]);
            pf.mimeType = mimeTypeForExtension(pf.path);
            std::error_code ec;
            pf.size = fs::exists(pf.path, ec) ? static_cast<int64_t>(fs::file_size(pf.path, ec)) : 0;
            inspectImageFileMac(pf.path, pf.width, pf.height, pf.mimeType, pf.size);
            resPtr->files.push_back(std::move(pf));
          }
        } else {
          resPtr->canceled = true;
        }
      });
    }
    recordCall("openFilePanel", title, res.canceled ? "canceled" : "picked:" + std::to_string(res.files.size()));
    return res;
  }

  std::string getCameraPermissionStatus() override {
    std::string status = "undetermined";
    @autoreleasepool {
      AVAuthorizationStatus s = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo];
      switch (s) {
        case AVAuthorizationStatusAuthorized: status = "granted"; break;
        case AVAuthorizationStatusDenied: status = "denied"; break;
        case AVAuthorizationStatusRestricted: status = "restricted"; break;
        case AVAuthorizationStatusNotDetermined: status = "undetermined"; break;
      }
    }
    recordCall("getCameraPermissionStatus", "", status);
    return status;
  }

  bool hasCameraDevice() override {
    bool has = false;
    @autoreleasepool {
      AVCaptureDevice* dev = [AVCaptureDevice defaultDeviceWithMediaType:AVMediaTypeVideo];
      has = (dev != nil);
    }
    recordCall("hasCameraDevice", "", has ? "true" : "false");
    return has;
  }

  CameraCaptureResult captureCameraPhoto(const std::string& outDir) override {
    CameraCaptureResult res;
    @autoreleasepool {
      AVCaptureDevice* dev = [AVCaptureDevice defaultDeviceWithMediaType:AVMediaTypeVideo];
      if (!dev) {
        res.ok = false;
        res.errorCode = "E_NO_CAMERA_AVAILABLE";
        res.errorMessage = "No camera device available on this Mac";
        recordCall("captureCameraPhoto", outDir, res.errorCode);
        return res;
      }
      AVAuthorizationStatus auth = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo];
      if (auth == AVAuthorizationStatusNotDetermined) {
        dispatch_semaphore_t permSem = dispatch_semaphore_create(0);
        __block BOOL granted = NO;
        [AVCaptureDevice requestAccessForMediaType:AVMediaTypeVideo
                                 completionHandler:^(BOOL ok) {
                                   granted = ok;
                                   dispatch_semaphore_signal(permSem);
                                 }];
        dispatch_semaphore_wait(permSem, dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC));
        auth = granted ? AVAuthorizationStatusAuthorized : AVAuthorizationStatusDenied;
      }
      if (auth != AVAuthorizationStatusAuthorized) {
        res.ok = false;
        res.errorCode = "E_NO_CAMERA_PERMISSION";
        res.errorMessage = "User did not grant camera permission.";
        recordCall("captureCameraPhoto", outDir, res.errorCode);
        return res;
      }

      NSError* inputErr = nil;
      AVCaptureDeviceInput* input = [AVCaptureDeviceInput deviceInputWithDevice:dev error:&inputErr];
      if (!input || inputErr) {
        res.ok = false;
        res.errorCode = "E_CAMERA_ERROR";
        res.errorMessage = inputErr ? nsToStd([inputErr localizedDescription]) : "Failed to open camera input";
        recordCall("captureCameraPhoto", outDir, res.errorCode);
        return res;
      }
      AVCaptureSession* session = [[AVCaptureSession alloc] init];
      session.sessionPreset = AVCaptureSessionPresetPhoto;
      AVCapturePhotoOutput* output = [[AVCapturePhotoOutput alloc] init];
      if (![session canAddInput:input] || ![session canAddOutput:output]) {
        res.ok = false;
        res.errorCode = "E_CAMERA_ERROR";
        res.errorMessage = "Cannot configure AVCaptureSession";
        recordCall("captureCameraPhoto", outDir, res.errorCode);
        return res;
      }
      [session addInput:input];
      [session addOutput:output];
      [session startRunning];

      OpenPeachPhotoCaptureDelegate* delegate = [OpenPeachPhotoCaptureDelegate new];
      delegate.doneSem = dispatch_semaphore_create(0);
      AVCapturePhotoSettings* settings = [AVCapturePhotoSettings photoSettings];
      [output capturePhotoWithSettings:settings delegate:delegate];
      dispatch_semaphore_wait(delegate.doneSem, dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC));
      [session stopRunning];

      if (delegate.captureError || !delegate.photoData) {
        res.ok = false;
        res.errorCode = "E_CAMERA_ERROR";
        res.errorMessage = delegate.captureError ? nsToStd([delegate.captureError localizedDescription])
                                                 : "Camera capture timed out";
        recordCall("captureCameraPhoto", outDir, res.errorCode);
        return res;
      }
      fs::create_directories(outDir);
      auto nowMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                       std::chrono::system_clock::now().time_since_epoch())
                       .count();
      std::string outPath = (fs::path(outDir) / ("camera_" + std::to_string(nowMs) + ".jpg")).string();
      [delegate.photoData writeToFile:stdToNs(outPath) atomically:YES];
      res.ok = true;
      res.file.path = outPath;
      res.file.name = fs::path(outPath).filename().string();
      inspectImageFileMac(outPath, res.file.width, res.file.height, res.file.mimeType, res.file.size);
    }
    recordCall("captureCameraPhoto", outDir, res.ok ? "ok" : res.errorCode);
    return res;
  }

  bool webViewIsFileUploadSupported() override {
    recordCall("webViewIsFileUploadSupported", "", "true");
    return true;
  }

  WebViewResult webViewLoadAndEval(const std::string& urlOrHtml,
                                   bool isHtml,
                                   const std::string& jsToEval) override {
    WebViewResult res;
    WebViewResult* resPtr = &res;
    @autoreleasepool {
      ensureAppKitInitialized();
      runOnMainSync(^{
        WKWebViewConfiguration* config = [[WKWebViewConfiguration alloc] init];
        WKWebView* webView = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 411, 914) configuration:config];
        OpenPeachWebViewNavDelegate* navDel = [OpenPeachWebViewNavDelegate new];
        webView.navigationDelegate = navDel;
        if (isHtml) {
          [webView loadHTMLString:stdToNs(urlOrHtml) baseURL:nil];
        } else {
          NSURL* u = [NSURL URLWithString:stdToNs(urlOrHtml)];
          if (u) [webView loadRequest:[NSURLRequest requestWithURL:u]];
        }
        pumpMainRunLoopUntil(^BOOL { return navDel.finished; }, 10.0);
        if (navDel.navError) {
          resPtr->ok = false;
          resPtr->error = nsToStd([navDel.navError localizedDescription]);
        } else {
          resPtr->ok = true;
          resPtr->url = nsToStd([[webView URL] absoluteString]);
          resPtr->title = nsToStd([webView title]);
          if (!jsToEval.empty()) {
            __block BOOL evalDone = NO;
            [webView evaluateJavaScript:stdToNs(jsToEval)
                      completionHandler:^(id result, NSError* error) {
                        if (error) {
                          resPtr->error = nsToStd([error localizedDescription]);
                        } else if (result) {
                          resPtr->evalResult = nsToStd([NSString stringWithFormat:@"%@", result]);
                        }
                        evalDone = YES;
                      }];
            pumpMainRunLoopUntil(^BOOL { return evalDone; }, 5.0);
          }
        }
        webView.navigationDelegate = nil;
      });
    }
    recordCall("webViewLoadAndEval", isHtml ? "<html-content>" : urlOrHtml, res.ok ? "ok" : "error");
    return res;
  }

  NotifPermResult getNotificationPermissions() override {
    NotifPermResult res;
    @autoreleasepool {
      NSString* bundleId = [[NSBundle mainBundle] bundleIdentifier];
      if (!bundleId || [bundleId length] == 0) {
        res.status = "undetermined";
        res.granted = false;
        res.canAskAgain = false;
        res.hasBundleIdentity = false;
        recordCall("getNotificationPermissions", "", "undetermined(unbundled)");
        return res;
      }
      res.hasBundleIdentity = true;
      NotifPermResult* resPtr = &res;
      dispatch_semaphore_t sem = dispatch_semaphore_create(0);
      UNUserNotificationCenter* center = [UNUserNotificationCenter currentNotificationCenter];
      [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings* settings) {
        switch (settings.authorizationStatus) {
          case UNAuthorizationStatusAuthorized:
          case UNAuthorizationStatusProvisional:
            resPtr->status = "granted";
            resPtr->granted = true;
            resPtr->canAskAgain = false;
            break;
          case UNAuthorizationStatusDenied:
            resPtr->status = "denied";
            resPtr->granted = false;
            resPtr->canAskAgain = false;
            break;
          case UNAuthorizationStatusNotDetermined:
          default:
            resPtr->status = "undetermined";
            resPtr->granted = false;
            resPtr->canAskAgain = true;
            break;
        }
        dispatch_semaphore_signal(sem);
      }];
      dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC));
    }
    recordCall("getNotificationPermissions", "", res.status);
    return res;
  }

  NotifPermResult requestNotificationPermissions() override {
    NotifPermResult res;
    @autoreleasepool {
      NSString* bundleId = [[NSBundle mainBundle] bundleIdentifier];
      if (!bundleId || [bundleId length] == 0) {
        res.status = "undetermined";
        res.granted = false;
        res.canAskAgain = false;
        res.hasBundleIdentity = false;
        res.error = "macOS UserNotifications requires an app bundle identifier";
        recordCall("requestNotificationPermissions", "", "undetermined(unbundled)");
        return res;
      }
      res.hasBundleIdentity = true;
      NotifPermResult* resPtr = &res;
      dispatch_semaphore_t sem = dispatch_semaphore_create(0);
      UNUserNotificationCenter* center = [UNUserNotificationCenter currentNotificationCenter];
      UNAuthorizationOptions opts = UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge;
      [center requestAuthorizationWithOptions:opts
                            completionHandler:^(BOOL granted, NSError* error) {
                              resPtr->granted = granted;
                              resPtr->status = granted ? "granted" : "denied";
                              resPtr->canAskAgain = false;
                              if (error) resPtr->error = nsToStd([error localizedDescription]);
                              dispatch_semaphore_signal(sem);
                            }];
      dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC));
    }
    recordCall("requestNotificationPermissions", "", res.status);
    return res;
  }

  std::string presentNotification(const NotifItem& item, std::string& outError) override {
    @autoreleasepool {
      NSString* bundleId = [[NSBundle mainBundle] bundleIdentifier];
      if (!bundleId || [bundleId length] == 0) {
        outError = "macOS UserNotifications requires an app bundle identifier";
        recordCall("presentNotification", item.identifier, "error(unbundled)");
        return "";
      }
      UNMutableNotificationContent* content = [[UNMutableNotificationContent alloc] init];
      content.title = stdToNs(item.title);
      content.body = stdToNs(item.body);
      NSString* reqId = item.identifier.empty() ? [[NSUUID UUID] UUIDString] : stdToNs(item.identifier);
      UNNotificationRequest* req = [UNNotificationRequest requestWithIdentifier:reqId
                                                                        content:content
                                                                        trigger:nil];
      dispatch_semaphore_t sem = dispatch_semaphore_create(0);
      __block NSError* addErr = nil;
      [[UNUserNotificationCenter currentNotificationCenter] addNotificationRequest:req
                                                             withCompletionHandler:^(NSError* error) {
                                                               addErr = error;
                                                               dispatch_semaphore_signal(sem);
                                                             }];
      dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC));
      if (addErr) {
        outError = nsToStd([addErr localizedDescription]);
        recordCall("presentNotification", nsToStd(reqId), "error");
        return "";
      }
      recordCall("presentNotification", nsToStd(reqId), "ok");
      return nsToStd(reqId);
    }
  }

  std::vector<NotifItem> getPresentedNotifications() override {
    std::vector<NotifItem> out;
    std::vector<NotifItem>* outPtr = &out;
    @autoreleasepool {
      NSString* bundleId = [[NSBundle mainBundle] bundleIdentifier];
      if (bundleId && [bundleId length] > 0) {
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        [[UNUserNotificationCenter currentNotificationCenter]
            getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification*>* notifications) {
              for (UNNotification* n in notifications) {
                NotifItem item;
                item.identifier = nsToStd(n.request.identifier);
                item.title = nsToStd(n.request.content.title);
                item.body = nsToStd(n.request.content.body);
                item.dateMs = [n.date timeIntervalSince1970] * 1000.0;
                outPtr->push_back(std::move(item));
              }
              dispatch_semaphore_signal(sem);
            }];
        dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC));
      }
    }
    recordCall("getPresentedNotifications", "", std::to_string(out.size()));
    return out;
  }

  bool dismissNotification(const std::string& identifier) override {
    @autoreleasepool {
      NSString* bundleId = [[NSBundle mainBundle] bundleIdentifier];
      if (bundleId && [bundleId length] > 0) {
        [[UNUserNotificationCenter currentNotificationCenter]
            removeDeliveredNotificationsWithIdentifiers:@[ stdToNs(identifier) ]];
      }
    }
    recordCall("dismissNotification", identifier, "ok");
    return true;
  }

  void dismissAllNotifications() override {
    @autoreleasepool {
      NSString* bundleId = [[NSBundle mainBundle] bundleIdentifier];
      if (bundleId && [bundleId length] > 0) {
        [[UNUserNotificationCenter currentNotificationCenter] removeAllDeliveredNotifications];
      }
    }
    recordCall("dismissAllNotifications", "", "ok");
  }

  bool getLastNotificationResponse(NotifItem& outItem, std::string& outActionId) override {
    (void)outItem;
    (void)outActionId;
    recordCall("getLastNotificationResponse", "", "null");
    return false;
  }

  bool playSound(const std::string& nameOrPath, std::string& outError) override {
    @autoreleasepool {
      if (fs::exists(nameOrPath)) {
        NSSound* snd = [[NSSound alloc] initWithContentsOfFile:stdToNs(nameOrPath) byReference:YES];
        if (snd) {
          activeSound_ = snd;
          [snd play];
          recordCall("playSound", nameOrPath, "ok(file)");
          return true;
        }
      }
      NSSound* sys = [NSSound soundNamed:stdToNs(nameOrPath)];
      if (sys) {
        activeSound_ = sys;
        [sys play];
        recordCall("playSound", nameOrPath, "ok(named)");
        return true;
      }
      // Fallback to macOS system alert sound
      AudioServicesPlaySystemSound(kSystemSoundID_UserPreferredAlert);
      recordCall("playSound", nameOrPath, "ok(systemAlert)");
      return true;
    }
  }

  void stopSound() override {
    @autoreleasepool {
      if (activeSound_) {
        [activeSound_ stop];
        activeSound_ = nil;
      }
    }
    recordCall("stopSound", "", "ok");
  }

  AudioDeviceInfo getAudioDeviceInfo() override {
    AudioDeviceInfo info;
    info.speakerOn = speakerOn_;
    info.micMuted = micMuted_;
    AudioDeviceID devId = kAudioObjectUnknown;
    UInt32 sz = sizeof(devId);
    AudioObjectPropertyAddress addr = {
        kAudioHardwarePropertyDefaultOutputDevice,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain,
    };
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &addr, 0, nullptr, &sz, &devId) == noErr &&
        devId != kAudioObjectUnknown) {
      CFStringRef nameRef = nullptr;
      UInt32 nameSz = sizeof(nameRef);
      AudioObjectPropertyAddress nameAddr = {
          kAudioDevicePropertyDeviceNameCFString,
          kAudioObjectPropertyScopeGlobal,
          kAudioObjectPropertyElementMain,
      };
      if (AudioObjectGetPropertyData(devId, &nameAddr, 0, nullptr, &nameSz, &nameRef) == noErr && nameRef) {
        info.defaultOutputName = nsToStd((__bridge NSString*)nameRef);
        CFRelease(nameRef);
      }
      UInt32 dataSource = 0;
      UInt32 dsSz = sizeof(dataSource);
      AudioObjectPropertyAddress dsAddr = {
          kAudioDevicePropertyDataSource,
          kAudioDevicePropertyScopeOutput,
          kAudioObjectPropertyElementMain,
      };
      if (AudioObjectGetPropertyData(devId, &dsAddr, 0, nullptr, &dsSz, &dataSource) == noErr) {
        // 'hdpn' = headphones, 'ispk' = internal speaker
        info.wiredHeadsetPluggedIn = (dataSource == 'hdpn');
        info.speakerOn = (dataSource == 'ispk') || speakerOn_;
      }
    }
    recordCall("getAudioDeviceInfo", "", info.defaultOutputName);
    return info;
  }

  bool setSpeakerphoneOn(bool on) override {
    speakerOn_ = on;
    recordCall("setSpeakerphoneOn", on ? "true" : "false", "ok");
    return true;
  }

  bool setMicrophoneMute(bool muted) override {
    micMuted_ = muted;
    AudioDeviceID inputId = kAudioObjectUnknown;
    UInt32 sz = sizeof(inputId);
    AudioObjectPropertyAddress addr = {
        kAudioHardwarePropertyDefaultInputDevice,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain,
    };
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &addr, 0, nullptr, &sz, &inputId) == noErr &&
        inputId != kAudioObjectUnknown) {
      UInt32 muteVal = muted ? 1 : 0;
      AudioObjectPropertyAddress muteAddr = {
          kAudioDevicePropertyMute,
          kAudioDevicePropertyScopeInput,
          kAudioObjectPropertyElementMain,
      };
      Boolean settable = false;
      if (AudioObjectIsPropertySettable(inputId, &muteAddr, &settable) == noErr && settable) {
        AudioObjectSetPropertyData(inputId, &muteAddr, 0, nullptr, sizeof(muteVal), &muteVal);
      }
    }
    recordCall("setMicrophoneMute", muted ? "true" : "false", "ok");
    return true;
  }

  std::string chooseAudioRoute(const std::string& route) override {
    speakerOn_ = (route == "SPEAKER_PHONE" || route == "SPEAKER");
    recordCall("chooseAudioRoute", route, "ok");
    return route;
  }

  ~RealMacSystemBoundary() override {
    if (keepScreenAssertionActive_) {
      IOPMAssertionRelease(keepScreenAssertionId_);
      keepScreenAssertionActive_ = false;
    }
  }

  bool setKeepScreenOn(bool on) override {
    if (on) {
      if (!keepScreenAssertionActive_) {
        IOReturn kr = IOPMAssertionCreateWithName(
            kIOPMAssertionTypePreventUserIdleDisplaySleep,
            kIOPMAssertionLevelOn,
            CFSTR("OpenPeach InCallManager.setKeepScreenOn"),
            &keepScreenAssertionId_);
        keepScreenAssertionActive_ = (kr == kIOReturnSuccess);
        recordCall("setKeepScreenOn", "true", keepScreenAssertionActive_ ? "assertion-created" : "assertion-failed");
        return keepScreenAssertionActive_;
      }
      recordCall("setKeepScreenOn", "true", "already-active");
      return true;
    }
    if (keepScreenAssertionActive_) {
      IOPMAssertionRelease(keepScreenAssertionId_);
      keepScreenAssertionActive_ = false;
    }
    recordCall("setKeepScreenOn", "false", "assertion-released");
    return true;
  }

  HapticsResult performHaptic(const std::string& style) override {
    HapticsResult res;
    @autoreleasepool {
      id<NSHapticFeedbackPerformer> performer = [NSHapticFeedbackManager defaultPerformer];
      if (performer != nil) {
        NSHapticFeedbackPattern pattern = NSHapticFeedbackPatternGeneric;
        if (style == "alignment" || style == "selection") {
          pattern = NSHapticFeedbackPatternAlignment;
        } else if (style == "levelChange" || style == "heavy" || style == "error") {
          pattern = NSHapticFeedbackPatternLevelChange;
        }
        [performer performFeedbackPattern:pattern performanceTime:NSHapticFeedbackPerformanceTimeNow];
        res.supported = true;
        res.performed = true;
      }
    }
    recordCall("performHaptic", style, res.performed ? "performed" : "no-actuator");
    return res;
  }

  bool getAutoDateAndTime(bool& outValue) override {
    static void* ctHandle = dlopen("/System/Library/PrivateFrameworks/CoreTime.framework/CoreTime", RTLD_LAZY);
    if (ctHandle) {
      using Fn = bool (*)();
      auto fn = reinterpret_cast<Fn>(dlsym(ctHandle, "TMIsAutomaticTimeEnabled"));
      if (fn) {
        outValue = fn();
        recordCall("getAutoDateAndTime", "", outValue ? "true" : "false");
        return true;
      }
    }
    recordCall("getAutoDateAndTime", "", "unavailable");
    return false;
  }

  bool getAutoTimeZone(bool& outValue) override {
    static void* ctHandle = dlopen("/System/Library/PrivateFrameworks/CoreTime.framework/CoreTime", RTLD_LAZY);
    if (ctHandle) {
      using Fn = bool (*)();
      auto fn = reinterpret_cast<Fn>(dlsym(ctHandle, "TMIsAutomaticTimeZoneEnabled"));
      if (fn) {
        outValue = fn();
        recordCall("getAutoTimeZone", "", outValue ? "true" : "false");
        return true;
      }
    }
    @autoreleasepool {
      NSDictionary* plist = [NSDictionary dictionaryWithContentsOfFile:@"/Library/Preferences/com.apple.timezone.auto.plist"];
      if ([plist isKindOfClass:[NSDictionary class]] && [plist objectForKey:@"Active"] != nil) {
        outValue = [[plist objectForKey:@"Active"] boolValue];
        recordCall("getAutoTimeZone", "", outValue ? "true(plist)" : "false(plist)");
        return true;
      }
    }
    recordCall("getAutoTimeZone", "", "unavailable");
    return false;
  }

 private:
  ASWebAuthenticationSession* activeAuthSession_ = nil;
  NSSound* activeSound_ = nil;
  bool speakerOn_ = true;
  bool micMuted_ = false;
  IOPMAssertionID keepScreenAssertionId_ = 0;
  bool keepScreenAssertionActive_ = false;
};

// ============================================================================
// InjectedMacSystemBoundary: deterministic test double loaded from JSON
// ============================================================================
class InjectedMacSystemBoundary final : public MacSystemBoundary {
 public:
  explicit InjectedMacSystemBoundary(NSDictionary* cfg) : cfg_(cfg) {
    NSDictionary* notifCfg = [cfg_ objectForKey:@"notifications"];
    if ([notifCfg isKindOfClass:[NSDictionary class]]) {
      NSArray* initial = [notifCfg objectForKey:@"initialPresented"];
      if ([initial isKindOfClass:[NSArray class]]) {
        for (NSDictionary* d in initial) {
          if (![d isKindOfClass:[NSDictionary class]]) continue;
          NotifItem item;
          item.identifier = nsToStd([d objectForKey:@"identifier"]);
          item.title = nsToStd([d objectForKey:@"title"]);
          item.body = nsToStd([d objectForKey:@"body"]);
          item.dataJson = nsToStd([d objectForKey:@"dataJson"]);
          item.dateMs = [[d objectForKey:@"dateMs"] doubleValue];
          presented_.push_back(std::move(item));
        }
      }
    }
  }

  bool isInjected() const override { return true; }

  BrowserResult openBrowser(const std::string& url) override {
    BrowserResult res;
    NSDictionary* b = [cfg_ objectForKey:@"webBrowser"];
    if ([b isKindOfClass:[NSDictionary class]] && [[b objectForKey:@"openBrowserType"] isKindOfClass:[NSString class]]) {
      res.type = nsToStd([b objectForKey:@"openBrowserType"]);
    } else {
      res.type = "opened";
    }
    recordCall("openBrowser", url, res.type);
    return res;
  }

  BrowserResult openAuthSession(const std::string& url, const std::string& redirectUrl) override {
    BrowserResult res;
    NSDictionary* b = [cfg_ objectForKey:@"webBrowser"];
    if ([b isKindOfClass:[NSDictionary class]]) {
      res.type = nsToStd([b objectForKey:@"authSessionType"]);
      res.url = nsToStd([b objectForKey:@"authSessionUrl"]);
    }
    if (res.type.empty()) {
      res.type = "success";
      res.url = redirectUrl.empty() ? (url + "#code=injected") : (redirectUrl + "?code=injected");
    }
    recordCall("openAuthSession", url, res.type);
    return res;
  }

  void dismissBrowser() override { recordCall("dismissBrowser", "", "ok"); }
  void dismissAuthSession() override { recordCall("dismissAuthSession", "", "ok"); }

  FilePickResult openFilePanel(const std::string& title,
                               const std::vector<std::string>& allowedExtensions,
                               bool allowMultiple,
                               bool allowDirectories) override {
    (void)allowedExtensions;
    (void)allowDirectories;
    FilePickResult res;
    NSDictionary* p = [cfg_ objectForKey:@"filePicker"];
    if ([p isKindOfClass:[NSDictionary class]]) {
      res.canceled = [[p objectForKey:@"canceled"] boolValue];
      if (!res.canceled) {
        NSArray* files = [p objectForKey:@"files"];
        if ([files isKindOfClass:[NSArray class]]) {
          for (id entry in files) {
            PickedFile pf;
            if ([entry isKindOfClass:[NSString class]]) {
              pf.path = nsToStd((NSString*)entry);
              pf.name = fs::path(pf.path).filename().string();
              pf.mimeType = mimeTypeForExtension(pf.path);
              std::error_code ec;
              pf.size = fs::exists(pf.path, ec) ? static_cast<int64_t>(fs::file_size(pf.path, ec)) : 0;
              inspectImageFileMac(pf.path, pf.width, pf.height, pf.mimeType, pf.size);
            } else if ([entry isKindOfClass:[NSDictionary class]]) {
              NSDictionary* d = (NSDictionary*)entry;
              pf.path = nsToStd([d objectForKey:@"path"]);
              pf.name = nsToStd([d objectForKey:@"name"]);
              if (pf.name.empty() && !pf.path.empty()) pf.name = fs::path(pf.path).filename().string();
              pf.mimeType = nsToStd([d objectForKey:@"mimeType"]);
              if (pf.mimeType.empty()) pf.mimeType = mimeTypeForExtension(pf.path);
              pf.size = [[d objectForKey:@"size"] longLongValue];
              pf.width = [[d objectForKey:@"width"] intValue];
              pf.height = [[d objectForKey:@"height"] intValue];
              if (!pf.path.empty() && (pf.width == 0 || pf.size == 0)) {
                int iw = 0, ih = 0;
                std::string im;
                int64_t isz = 0;
                if (inspectImageFileMac(pf.path, iw, ih, im, isz)) {
                  if (pf.width == 0) pf.width = iw;
                  if (pf.height == 0) pf.height = ih;
                  if (pf.size == 0) pf.size = isz;
                  if (pf.mimeType.empty()) pf.mimeType = im;
                } else {
                  std::error_code ec;
                  if (pf.size == 0 && fs::exists(pf.path, ec)) {
                    pf.size = static_cast<int64_t>(fs::file_size(pf.path, ec));
                  }
                }
              }
            }
            res.files.push_back(std::move(pf));
            if (!allowMultiple) break;
          }
        }
      }
    } else {
      res.error = "No filePicker entry configured in injected system boundary";
    }
    recordCall("openFilePanel", title, res.canceled ? "canceled" : "picked:" + std::to_string(res.files.size()));
    return res;
  }

  std::string getCameraPermissionStatus() override {
    NSDictionary* c = [cfg_ objectForKey:@"camera"];
    std::string st = [c isKindOfClass:[NSDictionary class]] ? nsToStd([c objectForKey:@"permission"]) : "undetermined";
    if (st.empty()) st = "undetermined";
    recordCall("getCameraPermissionStatus", "", st);
    return st;
  }

  bool hasCameraDevice() override {
    NSDictionary* c = [cfg_ objectForKey:@"camera"];
    bool has = [c isKindOfClass:[NSDictionary class]] && [c objectForKey:@"hasCamera"] != nil
                   ? [[c objectForKey:@"hasCamera"] boolValue]
                   : false;
    recordCall("hasCameraDevice", "", has ? "true" : "false");
    return has;
  }

  CameraCaptureResult captureCameraPhoto(const std::string& outDir) override {
    CameraCaptureResult res;
    NSDictionary* c = [cfg_ objectForKey:@"camera"];
    bool hasCam = [c isKindOfClass:[NSDictionary class]] && [[c objectForKey:@"hasCamera"] boolValue];
    std::string perm = [c isKindOfClass:[NSDictionary class]] ? nsToStd([c objectForKey:@"permission"]) : "denied";
    if (!hasCam) {
      res.ok = false;
      res.errorCode = "E_NO_CAMERA_AVAILABLE";
      res.errorMessage = "No camera device available";
    } else if (perm != "granted") {
      res.ok = false;
      res.errorCode = "E_NO_CAMERA_PERMISSION";
      res.errorMessage = "User did not grant camera permission.";
    } else {
      std::string photoPath = nsToStd([c objectForKey:@"photoPath"]);
      if (photoPath.empty()) {
        res.ok = false;
        res.errorCode = "E_CAMERA_ERROR";
        res.errorMessage = "No photoPath configured in injected camera boundary";
      } else {
        res.ok = true;
        res.file.path = photoPath;
        res.file.name = fs::path(photoPath).filename().string();
        inspectImageFileMac(photoPath, res.file.width, res.file.height, res.file.mimeType, res.file.size);
      }
    }
    recordCall("captureCameraPhoto", outDir, res.ok ? "ok" : res.errorCode);
    return res;
  }

  bool webViewIsFileUploadSupported() override {
    NSDictionary* w = [cfg_ objectForKey:@"webView"];
    bool sup = [w isKindOfClass:[NSDictionary class]] && [w objectForKey:@"fileUploadSupported"] != nil
                   ? [[w objectForKey:@"fileUploadSupported"] boolValue]
                   : true;
    recordCall("webViewIsFileUploadSupported", "", sup ? "true" : "false");
    return sup;
  }

  WebViewResult webViewLoadAndEval(const std::string& urlOrHtml,
                                   bool isHtml,
                                   const std::string& jsToEval) override {
    WebViewResult res;
    NSDictionary* w = [cfg_ objectForKey:@"webView"];
    res.ok = true;
    res.url = isHtml ? "about:blank" : urlOrHtml;
    res.title = [w isKindOfClass:[NSDictionary class]] ? nsToStd([w objectForKey:@"title"]) : "Injected WebView";
    res.evalResult = [w isKindOfClass:[NSDictionary class]] ? nsToStd([w objectForKey:@"evalResult"]) : jsToEval;
    recordCall("webViewLoadAndEval", isHtml ? "<html-content>" : urlOrHtml, "ok");
    return res;
  }

  NotifPermResult getNotificationPermissions() override {
    NotifPermResult res;
    NSDictionary* n = [cfg_ objectForKey:@"notifications"];
    if ([n isKindOfClass:[NSDictionary class]]) {
      res.status = nsToStd([n objectForKey:@"status"]);
      if (res.status.empty()) res.status = "undetermined";
      res.granted = (res.status == "granted");
      res.canAskAgain = [n objectForKey:@"canAskAgain"] != nil ? [[n objectForKey:@"canAskAgain"] boolValue]
                                                               : (res.status == "undetermined");
      res.hasBundleIdentity = [n objectForKey:@"hasBundleIdentity"] != nil
                                  ? [[n objectForKey:@"hasBundleIdentity"] boolValue]
                                  : true;
    }
    recordCall("getNotificationPermissions", "", res.status);
    return res;
  }

  NotifPermResult requestNotificationPermissions() override {
    NotifPermResult res = getNotificationPermissions();
    NSDictionary* n = [cfg_ objectForKey:@"notifications"];
    if ([n isKindOfClass:[NSDictionary class]] && [[n objectForKey:@"requestResult"] isKindOfClass:[NSString class]]) {
      res.status = nsToStd([n objectForKey:@"requestResult"]);
      res.granted = (res.status == "granted");
      res.canAskAgain = false;
    }
    recordCall("requestNotificationPermissions", "", res.status);
    return res;
  }

  std::string presentNotification(const NotifItem& item, std::string& outError) override {
    NSDictionary* n = [cfg_ objectForKey:@"notifications"];
    bool hasBundle = ![n isKindOfClass:[NSDictionary class]] || [n objectForKey:@"hasBundleIdentity"] == nil ||
                     [[n objectForKey:@"hasBundleIdentity"] boolValue];
    if (!hasBundle) {
      outError = "macOS UserNotifications requires an app bundle identifier";
      recordCall("presentNotification", item.identifier, "error(unbundled)");
      return "";
    }
    NotifItem copy = item;
    if (copy.identifier.empty()) copy.identifier = "notif-" + std::to_string(++notifSeq_);
    if (copy.dateMs <= 0) {
      copy.dateMs = static_cast<double>(std::chrono::duration_cast<std::chrono::milliseconds>(
                                            std::chrono::system_clock::now().time_since_epoch())
                                            .count());
    }
    presented_.push_back(copy);
    recordCall("presentNotification", copy.identifier, "ok");
    return copy.identifier;
  }

  std::vector<NotifItem> getPresentedNotifications() override {
    recordCall("getPresentedNotifications", "", std::to_string(presented_.size()));
    return presented_;
  }

  bool dismissNotification(const std::string& identifier) override {
    auto prev = presented_.size();
    presented_.erase(std::remove_if(presented_.begin(), presented_.end(),
                                    [&](const NotifItem& it) { return it.identifier == identifier; }),
                     presented_.end());
    recordCall("dismissNotification", identifier, presented_.size() < prev ? "removed" : "not-found");
    return true;
  }

  void dismissAllNotifications() override {
    presented_.clear();
    recordCall("dismissAllNotifications", "", "ok");
  }

  bool getLastNotificationResponse(NotifItem& outItem, std::string& outActionId) override {
    NSDictionary* n = [cfg_ objectForKey:@"notifications"];
    NSDictionary* last = [n isKindOfClass:[NSDictionary class]] ? [n objectForKey:@"lastResponse"] : nil;
    if ([last isKindOfClass:[NSDictionary class]]) {
      outItem.identifier = nsToStd([last objectForKey:@"identifier"]);
      outItem.title = nsToStd([last objectForKey:@"title"]);
      outItem.body = nsToStd([last objectForKey:@"body"]);
      outItem.dataJson = nsToStd([last objectForKey:@"dataJson"]);
      outItem.dateMs = [[last objectForKey:@"dateMs"] doubleValue];
      outActionId = nsToStd([last objectForKey:@"actionIdentifier"]);
      if (outActionId.empty()) outActionId = "expo.modules.notifications.actions.DEFAULT";
      recordCall("getLastNotificationResponse", "", outItem.identifier);
      return true;
    }
    recordCall("getLastNotificationResponse", "", "null");
    return false;
  }

  bool playSound(const std::string& nameOrPath, std::string& outError) override {
    (void)outError;
    recordCall("playSound", nameOrPath, "ok(injected)");
    return true;
  }

  void stopSound() override { recordCall("stopSound", "", "ok(injected)"); }

  AudioDeviceInfo getAudioDeviceInfo() override {
    AudioDeviceInfo info;
    NSDictionary* a = [cfg_ objectForKey:@"audio"];
    info.defaultOutputName = [a isKindOfClass:[NSDictionary class]] ? nsToStd([a objectForKey:@"defaultOutputName"])
                                                                    : "Injected MacBook Pro Speakers";
    info.wiredHeadsetPluggedIn = [a isKindOfClass:[NSDictionary class]] && [[a objectForKey:@"wiredHeadsetPluggedIn"] boolValue];
    info.speakerOn = speakerOn_;
    info.micMuted = micMuted_;
    recordCall("getAudioDeviceInfo", "", info.defaultOutputName);
    return info;
  }

  bool setSpeakerphoneOn(bool on) override {
    speakerOn_ = on;
    recordCall("setSpeakerphoneOn", on ? "true" : "false", "ok");
    return true;
  }

  bool setMicrophoneMute(bool muted) override {
    micMuted_ = muted;
    recordCall("setMicrophoneMute", muted ? "true" : "false", "ok");
    return true;
  }

  std::string chooseAudioRoute(const std::string& route) override {
    speakerOn_ = (route == "SPEAKER_PHONE" || route == "SPEAKER");
    recordCall("chooseAudioRoute", route, "ok");
    return route;
  }

  bool setKeepScreenOn(bool on) override {
    keepScreenOn_ = on;
    recordCall("setKeepScreenOn", on ? "true" : "false", "injected");
    return true;
  }

  HapticsResult performHaptic(const std::string& style) override {
    NSDictionary* h = [cfg_ objectForKey:@"haptics"];
    bool sup = ![h isKindOfClass:[NSDictionary class]] || [h objectForKey:@"supported"] == nil ||
               [[h objectForKey:@"supported"] boolValue];
    HapticsResult res{sup, sup};
    recordCall("performHaptic", style, sup ? "performed" : "no-actuator");
    return res;
  }

  bool getAutoDateAndTime(bool& outValue) override {
    NSDictionary* loc = [cfg_ objectForKey:@"localize"];
    id val = [loc isKindOfClass:[NSDictionary class]] ? [loc objectForKey:@"usesAutoDateAndTime"]
                                                      : [cfg_ objectForKey:@"usesAutoDateAndTime"];
    if (val == [NSNull null]) {
      recordCall("getAutoDateAndTime", "", "unavailable(injected)");
      return false;
    }
    if (val != nil && [val respondsToSelector:@selector(boolValue)]) {
      outValue = [val boolValue];
      recordCall("getAutoDateAndTime", "", outValue ? "true(injected)" : "false(injected)");
      return true;
    }
    static void* ctHandle = dlopen("/System/Library/PrivateFrameworks/CoreTime.framework/CoreTime", RTLD_LAZY);
    if (ctHandle) {
      using Fn = bool (*)();
      auto fn = reinterpret_cast<Fn>(dlsym(ctHandle, "TMIsAutomaticTimeEnabled"));
      if (fn) {
        outValue = fn();
        recordCall("getAutoDateAndTime", "", outValue ? "true(host)" : "false(host)");
        return true;
      }
    }
    return false;
  }

  bool getAutoTimeZone(bool& outValue) override {
    NSDictionary* loc = [cfg_ objectForKey:@"localize"];
    id val = [loc isKindOfClass:[NSDictionary class]] ? [loc objectForKey:@"usesAutoTimeZone"]
                                                      : [cfg_ objectForKey:@"usesAutoTimeZone"];
    if (val == [NSNull null]) {
      recordCall("getAutoTimeZone", "", "unavailable(injected)");
      return false;
    }
    if (val != nil && [val respondsToSelector:@selector(boolValue)]) {
      outValue = [val boolValue];
      recordCall("getAutoTimeZone", "", outValue ? "true(injected)" : "false(injected)");
      return true;
    }
    static void* ctHandle = dlopen("/System/Library/PrivateFrameworks/CoreTime.framework/CoreTime", RTLD_LAZY);
    if (ctHandle) {
      using Fn = bool (*)();
      auto fn = reinterpret_cast<Fn>(dlsym(ctHandle, "TMIsAutomaticTimeZoneEnabled"));
      if (fn) {
        outValue = fn();
        recordCall("getAutoTimeZone", "", outValue ? "true(host)" : "false(host)");
        return true;
      }
    }
    return false;
  }

 private:
  NSDictionary* cfg_;
  std::vector<NotifItem> presented_;
  int notifSeq_ = 0;
  bool speakerOn_ = true;
  bool micMuted_ = false;
  bool keepScreenOn_ = false;
};

std::shared_ptr<MacSystemBoundary> createRealMacSystemBoundary() {
  return std::make_shared<RealMacSystemBoundary>();
}

static void parseColorString(const std::string& raw, CGFloat& r, CGFloat& g, CGFloat& b, CGFloat& a) {
  r = 0.0; g = 0.0; b = 0.0; a = 1.0;
  std::string s = raw;
  s.erase(0, s.find_first_not_of(" \t\r\n"));
  if (!s.empty()) s.erase(s.find_last_not_of(" \t\r\n") + 1);
  if (s.empty()) return;
  std::string lower = s;
  std::transform(lower.begin(), lower.end(), lower.begin(),
                 [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  if (lower == "white") { r = 1.0; g = 1.0; b = 1.0; return; }
  if (lower == "black") { r = 0.0; g = 0.0; b = 0.0; return; }
  if (lower == "red") { r = 1.0; g = 0.0; b = 0.0; return; }
  if (lower == "green") { r = 0.0; g = 0.502; b = 0.0; return; }
  if (lower == "blue") { r = 0.0; g = 0.0; b = 1.0; return; }
  if (lower == "transparent") { a = 0.0; return; }
  if (lower[0] == '#') {
    std::string hex = lower.substr(1);
    auto hexVal = [](char ch) -> int {
      if (ch >= '0' && ch <= '9') return ch - '0';
      if (ch >= 'a' && ch <= 'f') return 10 + (ch - 'a');
      return 0;
    };
    if (hex.size() == 3) {
      r = (hexVal(hex[0]) * 17) / 255.0;
      g = (hexVal(hex[1]) * 17) / 255.0;
      b = (hexVal(hex[2]) * 17) / 255.0;
    } else if (hex.size() == 6 || hex.size() == 8) {
      r = ((hexVal(hex[0]) << 4) | hexVal(hex[1])) / 255.0;
      g = ((hexVal(hex[2]) << 4) | hexVal(hex[3])) / 255.0;
      b = ((hexVal(hex[4]) << 4) | hexVal(hex[5])) / 255.0;
      if (hex.size() == 8) {
        a = ((hexVal(hex[6]) << 4) | hexVal(hex[7])) / 255.0;
      }
    }
  }
}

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
                              std::string& outError) {
  if (glyphs.empty()) {
    outError = "glyphs must not be empty";
    return false;
  }
  double effScale = (scale > 0.0 && std::isfinite(scale)) ? scale : 1.0;
  double effSize = (fontSize > 0.0 && std::isfinite(fontSize)) ? fontSize : 24.0;
  @autoreleasepool {
    CTFontRef font = nullptr;
    if (!fontFilePath.empty() && fs::exists(fontFilePath)) {
      CGDataProviderRef prov = CGDataProviderCreateWithFilename(fontFilePath.c_str());
      if (prov) {
        CGFontRef cgFont = CGFontCreateWithDataProvider(prov);
        CGDataProviderRelease(prov);
        if (cgFont) {
          font = CTFontCreateWithGraphicsFont(cgFont, static_cast<CGFloat>(effSize * effScale), nullptr, nullptr);
          CGFontRelease(cgFont);
        }
      }
    }
    if (!font && !fontFamily.empty()) {
      CFStringRef famRef = (__bridge CFStringRef)stdToNs(fontFamily);
      font = CTFontCreateWithName(famRef, static_cast<CGFloat>(effSize * effScale), nullptr);
    }
    if (!font) {
      font = CTFontCreateUIFontForLanguage(kCTFontUIFontSystem, static_cast<CGFloat>(effSize * effScale), nullptr);
    }
    if (!font) {
      outError = "Failed to create CoreText font";
      return false;
    }

    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGFloat comps[4];
    parseColorString(colorStr, comps[0], comps[1], comps[2], comps[3]);
    CGColorRef color = CGColorCreate(cs, comps);

    NSDictionary* attrs = @{
      (__bridge id)kCTFontAttributeName: (__bridge id)font,
      (__bridge id)kCTForegroundColorAttributeName: (__bridge id)color,
    };
    NSAttributedString* attrStr = [[NSAttributedString alloc] initWithString:stdToNs(glyphs) attributes:attrs];
    CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)attrStr);
    CGFloat ascent = 0, descent = 0, leading = 0;
    double typW = CTLineGetTypographicBounds(line, &ascent, &descent, &leading);
    double typH = (lineHeight > 0.0 && std::isfinite(lineHeight)) ? (lineHeight * effScale)
                                                                  : (ascent + descent);
    int pxW = std::max(1, static_cast<int>(std::ceil(typW)));
    int pxH = std::max(1, static_cast<int>(std::ceil(typH)));

    CGContextRef ctx = CGBitmapContextCreate(
        nullptr, static_cast<size_t>(pxW), static_cast<size_t>(pxH), 8, static_cast<size_t>(pxW) * 4,
        cs, kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    if (!ctx) {
      CFRelease(line);
      CGColorRelease(color);
      CGColorSpaceRelease(cs);
      CFRelease(font);
      outError = "Failed to create bitmap context";
      return false;
    }
    CGContextSetAllowsAntialiasing(ctx, true);
    CGContextSetShouldAntialias(ctx, true);
    CGContextSetTextMatrix(ctx, CGAffineTransformIdentity);
    CGFloat baselineY = descent + (static_cast<CGFloat>(pxH) - (ascent + descent)) * 0.5;
    CGContextSetTextPosition(ctx, 0.0, baselineY);
    CTLineDraw(line, ctx);

    CGImageRef img = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    CFRelease(line);
    CGColorRelease(color);
    CGColorSpaceRelease(cs);
    CFRelease(font);

    if (!img) {
      outError = "Failed to create CGImage";
      return false;
    }
    fs::path p(outPath);
    if (p.has_parent_path()) fs::create_directories(p.parent_path());
    NSURL* url = [NSURL fileURLWithPath:stdToNs(outPath)];
    CGImageDestinationRef dest = CGImageDestinationCreateWithURL(
        (__bridge CFURLRef)url, (__bridge CFStringRef)UTTypePNG.identifier, 1, nullptr);
    bool ok = false;
    if (dest) {
      CGImageDestinationAddImage(dest, img, nullptr);
      ok = CGImageDestinationFinalize(dest);
      CFRelease(dest);
    }
    CGImageRelease(img);
    if (!ok) {
      outError = "Failed to write PNG to " + outPath;
      return false;
    }
    outWidth = static_cast<double>(pxW) / effScale;
    outHeight = static_cast<double>(pxH) / effScale;
    return true;
  }
}

std::shared_ptr<MacSystemBoundary> createInjectedMacSystemBoundary(const std::string& jsonConfigPath,
                                                                   std::string& outError) {
  @autoreleasepool {
    NSData* data = [NSData dataWithContentsOfFile:stdToNs(jsonConfigPath)];
    if (!data) {
      outError = "Cannot read system boundary JSON: " + jsonConfigPath;
      return nullptr;
    }
    NSError* parseErr = nil;
    id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:&parseErr];
    if (parseErr || ![obj isKindOfClass:[NSDictionary class]]) {
      outError = parseErr ? nsToStd([parseErr localizedDescription]) : "System boundary JSON must be an object";
      return nullptr;
    }
    return std::make_shared<InjectedMacSystemBoundary>((NSDictionary*)obj);
  }
}

}  // namespace openpeach
