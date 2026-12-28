// OpenPeach Zero-VM UIKit Shim — Device Preset Configuration
// Strictly reads device dimensions, scale, and safe-area insets from env vars
// passed by the runner (resolved from DevicePreset). Fails fast if absent/invalid.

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
    NSInteger fps;
} OpenPeachDeviceConfig;

#ifdef __cplusplus
extern "C" {
#endif

const OpenPeachDeviceConfig *op_getDeviceConfig(void);

#ifdef __cplusplus
}
#endif
