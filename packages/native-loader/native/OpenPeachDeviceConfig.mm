// OpenPeach Zero-VM UIKit Shim — Strict Device Preset Configuration Loader
// No hardcoded fallback dimensions, scale, or safe-area insets.

#import "OpenPeachDeviceConfig.h"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <unistd.h>

static BOOL op_parseDoubleEnv(const char *name, double minVal, BOOL strictPositive, double *outVal) {
    const char *raw = getenv(name);
    if (!raw || raw[0] == '\0') {
        return NO;
    }
    char *endPtr = NULL;
    double val = strtod(raw, &endPtr);
    if (endPtr == raw || (endPtr && *endPtr != '\0') || !std::isfinite(val)) {
        return NO;
    }
    if (strictPositive ? (val <= minVal) : (val < minVal)) {
        return NO;
    }
    *outVal = val;
    return YES;
}

const OpenPeachDeviceConfig *op_getDeviceConfig(void) {
    static OpenPeachDeviceConfig gConfig;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        NSMutableArray<NSString *> *errors = [NSMutableArray array];

        double width = 0.0;
        double height = 0.0;
        double scale = 0.0;
        double safeTop = 0.0;
        double safeBottom = 0.0;
        double safeLeft = 0.0;
        double safeRight = 0.0;

        if (!op_parseDoubleEnv("OPENPEACH_DEVICE_WIDTH", 0.0, YES, &width)) {
            [errors addObject:@"OPENPEACH_DEVICE_WIDTH (must be > 0)"];
        }
        if (!op_parseDoubleEnv("OPENPEACH_DEVICE_HEIGHT", 0.0, YES, &height)) {
            [errors addObject:@"OPENPEACH_DEVICE_HEIGHT (must be > 0)"];
        }
        if (!op_parseDoubleEnv("OPENPEACH_DEVICE_SCALE", 0.0, YES, &scale)) {
            [errors addObject:@"OPENPEACH_DEVICE_SCALE (must be > 0)"];
        }
        if (!op_parseDoubleEnv("OPENPEACH_SAFE_AREA_TOP", 0.0, NO, &safeTop)) {
            [errors addObject:@"OPENPEACH_SAFE_AREA_TOP (must be >= 0)"];
        }
        if (!op_parseDoubleEnv("OPENPEACH_SAFE_AREA_BOTTOM", 0.0, NO, &safeBottom)) {
            [errors addObject:@"OPENPEACH_SAFE_AREA_BOTTOM (must be >= 0)"];
        }
        if (!op_parseDoubleEnv("OPENPEACH_SAFE_AREA_LEFT", 0.0, NO, &safeLeft)) {
            [errors addObject:@"OPENPEACH_SAFE_AREA_LEFT (must be >= 0)"];
        }
        if (!op_parseDoubleEnv("OPENPEACH_SAFE_AREA_RIGHT", 0.0, NO, &safeRight)) {
            [errors addObject:@"OPENPEACH_SAFE_AREA_RIGHT (must be >= 0)"];
        }

        if (errors.count > 0) {
            NSString *joined = [errors componentsJoinedByString:@", "];
            fprintf(
                stderr,
                "[OpenPeachUIKit] FATAL: Missing or invalid required device preset environment variable(s): %s. "
                "The runner must resolve a DevicePreset and pass device dimensions, scale, and safe-area insets.\n",
                [joined UTF8String]
            );
            fflush(stderr);
            _exit(2);
        }

        double fps = 60.0;
        if (!op_parseDoubleEnv("OPENPEACH_DEVICE_FPS", 0.0, YES, &fps)) {
            fps = 60.0;
        }

        gConfig.width = (CGFloat)width;
        gConfig.height = (CGFloat)height;
        gConfig.scale = (CGFloat)scale;
        gConfig.safeAreaTop = (CGFloat)safeTop;
        gConfig.safeAreaBottom = (CGFloat)safeBottom;
        gConfig.safeAreaLeft = (CGFloat)safeLeft;
        gConfig.safeAreaRight = (CGFloat)safeRight;
        gConfig.fps = (NSInteger)llround(fps);
    });
    return &gConfig;
}
