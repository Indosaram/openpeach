// OpenPeach Zero-VM UIKit Shim — Device Preset Configuration
// Strictly reads device dimensions, scale, safe-area insets, and web device
// identity from env vars passed by the runner (resolved from DevicePreset).
// Fails fast if required geometry/safe-area env vars are absent/invalid.

#pragma once

#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>

typedef struct OpenPeachDeviceConfig {
    CGFloat width;
    CGFloat height;
    CGFloat scale;
    CGFloat safeAreaTop;
    CGFloat safeAreaBottom;
    CGFloat safeAreaLeft;
    CGFloat safeAreaRight;
    CGFloat safeAreaLandscapeTop;
    CGFloat safeAreaLandscapeBottom;
    CGFloat safeAreaLandscapeLeft;
    CGFloat safeAreaLandscapeRight;
    NSInteger fps;
    const char *webUserAgent;
    const char *webPlatform;
    const char *webVendor;
    NSInteger webMaxTouchPoints;
    const char *webPointer;
    const char *webHover;
    BOOL webHasTouch;
    BOOL hasWebIdentity;
} OpenPeachDeviceConfig;

typedef struct OpenPeachSafeAreaInsets {
    CGFloat top;
    CGFloat left;
    CGFloat bottom;
    CGFloat right;
} OpenPeachSafeAreaInsets;

#ifdef __cplusplus
extern "C" {
#endif

const OpenPeachDeviceConfig *op_getDeviceConfig(void);
OpenPeachSafeAreaInsets op_activeSafeAreaInsetsForSize(CGSize size);

#ifdef __cplusplus
}
#endif
