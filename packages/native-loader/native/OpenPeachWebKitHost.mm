// OpenPeach Zero-VM UIKit Shim — AppKit / WKWebView Compatibility & Readiness Capture

#import "OpenPeachUIKitInternal.h"
#import <objc/runtime.h>
#import <objc/message.h>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <unistd.h>

NS_ASSUME_NONNULL_BEGIN

// ---------------------------------------------------------------------------
// AppKit Categories for WKWebView / NSView iOS API Compatibility
// ---------------------------------------------------------------------------
static char kOpenPeachScrollViewKey;
static char kOpenPeachBgColorKey;
static char kOpenPeachOpaqueKey;
static char kOpenPeachScaleKey;
static char kOpenPeachInlineMediaKey;

@interface WKWebViewConfiguration (OpenPeachUIKit)
@property (nonatomic) BOOL allowsInlineMediaPlayback;
@property (nonatomic) BOOL allowsPictureInPictureMediaPlayback;
@end

@implementation WKWebViewConfiguration (OpenPeachUIKit)
- (BOOL)allowsInlineMediaPlayback {
    NSNumber *v = objc_getAssociatedObject(self, &kOpenPeachInlineMediaKey);
    return v ? [v boolValue] : YES;
}
- (void)setAllowsInlineMediaPlayback:(BOOL)allows {
    objc_setAssociatedObject(self, &kOpenPeachInlineMediaKey, @(allows), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}
- (BOOL)allowsPictureInPictureMediaPlayback { return YES; }
- (void)setAllowsPictureInPictureMediaPlayback:(BOOL)allows { (void)allows; }
@end

@interface NSView (OpenPeachUIKit)
- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId;
@end

@implementation NSView (OpenPeachUIKit)
- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId {
    NSMutableDictionary *dict = [NSMutableDictionary dictionary];
    dict[@"id"] = nodeId;
    dict[@"className"] = NSStringFromClass([self class]);
    dict[@"type"] = @"view";
    NSRect f = self.frame;
    dict[@"frame"] = @{
        @"x": @(f.origin.x),
        @"y": @(f.origin.y),
        @"width": @(f.size.width),
        @"height": @(f.size.height),
    };
    dict[@"alpha"] = @(self.alphaValue);
    dict[@"hidden"] = @(self.isHidden);
    return dict;
}
@end

@interface WKWebView (OpenPeachUIKit)
- (UIScrollView *)scrollView;
- (void)setOpaque:(BOOL)opaque;
- (BOOL)isOpaque;
- (void)setBackgroundColor:(nullable UIColor *)color;
- (nullable UIColor *)backgroundColor;
- (void)setContentScaleFactor:(CGFloat)scale;
- (CGFloat)contentScaleFactor;
- (void)setMultipleTouchEnabled:(BOOL)enabled;
@end

@implementation WKWebView (OpenPeachUIKit)
- (UIScrollView *)scrollView {
    UIScrollView *sv = objc_getAssociatedObject(self, &kOpenPeachScrollViewKey);
    if (!sv) {
        sv = [[UIScrollView alloc] initWithFrame:self.bounds];
        objc_setAssociatedObject(self, &kOpenPeachScrollViewKey, sv, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    return sv;
}
- (void)setOpaque:(BOOL)opaque {
    objc_setAssociatedObject(self, &kOpenPeachOpaqueKey, @(opaque), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    @try {
        [self setValue:@(opaque) forKey:@"drawsBackground"];
    } @catch (NSException *ignored) {
        (void)ignored;
    }
}
- (BOOL)isOpaque {
    NSNumber *v = objc_getAssociatedObject(self, &kOpenPeachOpaqueKey);
    return v ? [v boolValue] : YES;
}
- (void)setBackgroundColor:(nullable UIColor *)color {
    objc_setAssociatedObject(self, &kOpenPeachBgColorKey, color, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    if (color) {
        self.wantsLayer = YES;
        self.layer.backgroundColor = color.CGColor;
    }
}
- (nullable UIColor *)backgroundColor {
    return objc_getAssociatedObject(self, &kOpenPeachBgColorKey);
}
- (void)setContentScaleFactor:(CGFloat)scale {
    objc_setAssociatedObject(self, &kOpenPeachScaleKey, @(scale), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}
- (CGFloat)contentScaleFactor {
    NSNumber *v = objc_getAssociatedObject(self, &kOpenPeachScaleKey);
    return v ? [v doubleValue] : [UIScreen mainScreen].scale;
}
- (void)setMultipleTouchEnabled:(BOOL)enabled {
    (void)enabled;
}
@end

// ---------------------------------------------------------------------------
// Device-Preset Configuration on WKWebView
// ---------------------------------------------------------------------------
void op_configureWebViewForDevice(WKWebView *wv) {
    if (!wv) return;
    const OpenPeachDeviceConfig *cfg = op_getDeviceConfig();

    // Override WebKit's device scale factor so window.devicePixelRatio and
    // WKWebView snapshots render at the exact preset scale (e.g. @3x on a @2x Mac).
    SEL setScaleSel = NSSelectorFromString(@"_setOverrideDeviceScaleFactor:");
    if ([wv respondsToSelector:setScaleSel]) {
        ((void (*)(id, SEL, double))objc_msgSend)(wv, setScaleSel, (double)cfg->scale);
    }

    // Apply AppKit safe-area insets to the WKWebView (note: macOS WebKit does not
    // wire these into CSS env(safe-area-inset-*), which is iOS-only in WebCore).
    if ([wv respondsToSelector:@selector(setAdditionalSafeAreaInsets:)]) {
        wv.additionalSafeAreaInsets = NSEdgeInsetsMake(
            cfg->safeAreaTop,
            cfg->safeAreaLeft,
            cfg->safeAreaBottom,
            cfg->safeAreaRight
        );
    }
}

// ---------------------------------------------------------------------------
// Non-Empty Paint & Exact Pixel Size Verification
// ---------------------------------------------------------------------------
static BOOL op_bitmapHasNonEmptyPaint(NSBitmapImageRep *rep) {
    NSInteger w = rep.pixelsWide;
    NSInteger h = rep.pixelsHigh;
    if (w <= 0 || h <= 0) return NO;

    const NSInteger grid = 24;
    NSInteger stepX = MAX(1, w / grid);
    NSInteger stepY = MAX(1, h / grid);

    BOOL sawOpaque = NO;
    BOOL hasRef = NO;
    NSInteger refR = 0, refG = 0, refB = 0;

    for (NSInteger y = stepY / 2; y < h; y += stepY) {
        for (NSInteger x = stepX / 2; x < w; x += stepX) {
            NSColor *c = [[rep colorAtX:x y:y] colorUsingColorSpace:[NSColorSpace sRGBColorSpace]];
            if (!c) continue;
            if (c.alphaComponent > 0.05) {
                sawOpaque = YES;
                NSInteger r = (NSInteger)llround(c.redComponent * 255.0);
                NSInteger g = (NSInteger)llround(c.greenComponent * 255.0);
                NSInteger b = (NSInteger)llround(c.blueComponent * 255.0);
                if (!hasRef) {
                    refR = r; refG = g; refB = b;
                    hasRef = YES;
                } else {
                    if (labs(r - refR) >= 6 || labs(g - refG) >= 6 || labs(b - refB) >= 6) {
                        return YES;
                    }
                }
            }
        }
    }
    return NO && sawOpaque;
}

static NSBitmapImageRep * _Nullable op_bitmapRepFromNSImage(NSImage *image) {
    if (!image) return nil;
    CGImageRef cgImg = [image CGImageForProposedRect:NULL context:nil hints:nil];
    if (cgImg) {
        return [[NSBitmapImageRep alloc] initWithCGImage:cgImg];
    }
    NSData *tiff = [image TIFFRepresentation];
    return tiff ? [NSBitmapImageRep imageRepWithData:tiff] : nil;
}

static WKWebView * _Nullable op_findWKWebViewInApp(UIApplication *app) {
    for (UIWindow *win in app.windows) {
        NSWindow *nsWin = win.op_nsWindow;
        if (!nsWin || !nsWin.contentView) continue;
        NSMutableArray<NSView *> *queue = [NSMutableArray arrayWithObject:nsWin.contentView];
        while (queue.count > 0) {
            NSView *v = queue.firstObject;
            [queue removeObjectAtIndex:0];
            if ([v isKindOfClass:[WKWebView class]]) {
                return (WKWebView *)v;
            }
            for (NSView *sub in v.subviews) {
                [queue addObject:sub];
            }
        }
    }
    return nil;
}

// ---------------------------------------------------------------------------
// Readiness-Driven Capture Controller (zero fixed delay, bounded timeout)
// ---------------------------------------------------------------------------
@interface OpenPeachCaptureController : NSObject {
    UIApplication *_app;
    NSString *_delegateClassName;
    NSString *_capturePath;
    BOOL _autoExit;
    double _timeoutMs;
    BOOL _completed;
    BOOL _checkInFlight;
    BOOL _observingWebView;
    __weak WKWebView *_observedWebView;
    NSString *_lastStatus;
    dispatch_source_t _deadlineTimer;
    dispatch_source_t _retryTimer;
}
- (instancetype)initWithApp:(UIApplication *)app
          delegateClassName:(nullable NSString *)delegateClassName
                capturePath:(NSString *)capturePath
                  timeoutMs:(double)timeoutMs
                   autoExit:(BOOL)autoExit;
- (void)start;
- (void)handleWebViewAttached:(WKWebView *)wv;
@end

static OpenPeachCaptureController * _Nullable gCaptureController = nil;

@implementation OpenPeachCaptureController

- (instancetype)initWithApp:(UIApplication *)app
          delegateClassName:(nullable NSString *)delegateClassName
                capturePath:(NSString *)capturePath
                  timeoutMs:(double)timeoutMs
                   autoExit:(BOOL)autoExit {
    self = [super init];
    if (self) {
        _app = app;
        _delegateClassName = [delegateClassName copy] ?: @"";
        _capturePath = [capturePath copy];
        _timeoutMs = timeoutMs > 0 ? timeoutMs : 12000.0;
        _autoExit = autoExit;
        _lastStatus = @"waiting for WKWebView attachment";
    }
    return self;
}

- (void)cancelTimersAndObserver {
    if (_deadlineTimer) {
        dispatch_source_cancel(_deadlineTimer);
        _deadlineTimer = nil;
    }
    if (_retryTimer) {
        dispatch_source_cancel(_retryTimer);
        _retryTimer = nil;
    }
    if (_observingWebView && _observedWebView) {
        @try {
            [_observedWebView removeObserver:self forKeyPath:@"loading"];
            [_observedWebView removeObserver:self forKeyPath:@"URL"];
        } @catch (NSException *ignored) {
            (void)ignored;
        }
        _observingWebView = NO;
    }
}

- (void)failWithReason:(NSString *)reason {
    if (_completed) return;
    _completed = YES;
    [self cancelTimersAndObserver];
    [[NSFileManager defaultManager] removeItemAtPath:_capturePath error:nil];
    const char *errOut = getenv("OPENPEACH_CAPTURE_ERROR_OUT");
    if (errOut && errOut[0] != '\0') {
        NSString *nsErrOut = [NSString stringWithUTF8String:errOut];
        [reason writeToFile:nsErrOut atomically:YES encoding:NSUTF8StringEncoding error:nil];
    }
    fprintf(stderr, "[OpenPeachUIKit] CAPTURE_FAILED: %s\n", [reason UTF8String]);
    fflush(stderr);
    _exit(3);
}

- (void)start {
    __weak OpenPeachCaptureController *weakSelf = self;
    _deadlineTimer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    uint64_t ns = (uint64_t)(_timeoutMs * (double)NSEC_PER_MSEC);
    dispatch_source_set_timer(_deadlineTimer, dispatch_time(DISPATCH_TIME_NOW, (int64_t)ns), DISPATCH_TIME_FOREVER, 10 * NSEC_PER_MSEC);
    dispatch_source_set_event_handler(_deadlineTimer, ^{
        OpenPeachCaptureController *strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_completed) return;
        NSString *msg = [NSString stringWithFormat:@"Timed out after %.0f ms (%@)",
                         strongSelf->_timeoutMs, strongSelf->_lastStatus];
        [strongSelf failWithReason:msg];
    });
    dispatch_resume(_deadlineTimer);

    WKWebView *existing = op_findWKWebViewInApp(_app);
    if (existing) {
        [self handleWebViewAttached:existing];
        return;
    }

    // If no WKWebView is attached yet, check again on the next runloop turn.
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self->_completed) return;
        WKWebView *wv = op_findWKWebViewInApp(self->_app);
        if (wv) {
            [self handleWebViewAttached:wv];
        } else {
            // Check whether this is a non-WKWebView native AppKit window.
            UIWindow *targetWindow = self->_app.keyWindow ?: [self->_app.windows firstObject];
            NSWindow *nsWin = targetWindow.op_nsWindow;
            if (nsWin && nsWin.contentView && !targetWindow.op_hasNativeHostView) {
                [self captureNonWebViewWindow:nsWin];
            } else {
                self->_lastStatus = @"waiting for WKWebView to mount in NSWindow";
            }
        }
    });
}

- (void)handleWebViewAttached:(WKWebView *)wv {
    if (_completed || !wv) return;
    if (_observedWebView == wv && _observingWebView) {
        if (!wv.isLoading) {
            [self evaluateReadinessOnWebView:wv];
        }
        return;
    }
    if (_observingWebView && _observedWebView) {
        @try {
            [_observedWebView removeObserver:self forKeyPath:@"loading"];
            [_observedWebView removeObserver:self forKeyPath:@"URL"];
        } @catch (NSException *ignored) {
            (void)ignored;
        }
        _observingWebView = NO;
    }
    _observedWebView = wv;
    [wv addObserver:self forKeyPath:@"loading" options:NSKeyValueObservingOptionNew context:NULL];
    [wv addObserver:self forKeyPath:@"URL" options:NSKeyValueObservingOptionNew context:NULL];
    _observingWebView = YES;
    _lastStatus = @"WKWebView attached; waiting for navigation to finish";

    if (!wv.isLoading) {
        [self evaluateReadinessOnWebView:wv];
    }
}

- (void)observeValueForKeyPath:(nullable NSString *)keyPath
                      ofObject:(nullable id)object
                        change:(nullable NSDictionary<NSKeyValueChangeKey, id> *)change
                       context:(nullable void *)context {
    (void)change; (void)context;
    if (_completed) return;
    if ([object isKindOfClass:[WKWebView class]] &&
        ([keyPath isEqualToString:@"loading"] || [keyPath isEqualToString:@"URL"])) {
        WKWebView *wv = (WKWebView *)object;
        if (!wv.isLoading) {
            [self evaluateReadinessOnWebView:wv];
        } else {
            _lastStatus = [NSString stringWithFormat:@"WKWebView loading %@", wv.URL.absoluteString ?: @"(no URL)"];
        }
    }
}

- (void)scheduleRetryForWebView:(WKWebView *)wv delayMs:(uint64_t)delayMs {
    if (_completed) return;
    if (_retryTimer) {
        dispatch_source_cancel(_retryTimer);
        _retryTimer = nil;
    }
    __weak OpenPeachCaptureController *weakSelf = self;
    __weak WKWebView *weakWv = wv;
    _retryTimer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    dispatch_source_set_timer(_retryTimer, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delayMs * NSEC_PER_MSEC)), DISPATCH_TIME_FOREVER, 10 * NSEC_PER_MSEC);
    dispatch_source_set_event_handler(_retryTimer, ^{
        OpenPeachCaptureController *strongSelf = weakSelf;
        WKWebView *strongWv = weakWv;
        if (!strongSelf || !strongWv || strongSelf->_completed) return;
        [strongSelf evaluateReadinessOnWebView:strongWv];
    });
    dispatch_resume(_retryTimer);
}

- (void)evaluateReadinessOnWebView:(WKWebView *)wv {
    if (_completed || _checkInFlight) return;
    if (wv.isLoading) {
        _lastStatus = [NSString stringWithFormat:@"WKWebView still loading %@", wv.URL.absoluteString ?: @"(no URL)"];
        return;
    }

    _checkInFlight = YES;
    _lastStatus = @"checking DOM readiness";

    NSString *js =
        @"(() => {"
        @"  const ready = document.readyState === 'complete';"
        @"  const body = document.body;"
        @"  const textLen = body ? (body.innerText || '').trim().length : 0;"
        @"  const childCount = body ? body.querySelectorAll('*').length : 0;"
        @"  const href = location ? String(location.href) : '';"
        @"  return { ready, textLen, childCount, href };"
        @"})()";

    [wv evaluateJavaScript:js completionHandler:^(id _Nullable result, NSError * _Nullable error) {
        if (self->_completed) return;
        if (error || ![result isKindOfClass:[NSDictionary class]]) {
            self->_checkInFlight = NO;
            self->_lastStatus = [NSString stringWithFormat:@"DOM readiness probe pending (%@)",
                                 error ? error.localizedDescription : @"no result"];
            [self scheduleRetryForWebView:wv delayMs:120];
            return;
        }
        NSDictionary *info = (NSDictionary *)result;
        BOOL ready = [info[@"ready"] boolValue];
        NSInteger textLen = [info[@"textLen"] integerValue];
        NSInteger childCount = [info[@"childCount"] integerValue];
        NSString *href = [info[@"href"] isKindOfClass:[NSString class]] ? info[@"href"] : @"";

        if (!ready || (textLen == 0 && childCount == 0)) {
            self->_checkInFlight = NO;
            self->_lastStatus = [NSString stringWithFormat:@"navigation not ready (ready=%d, textLen=%ld, children=%ld, href=%@)",
                                 ready ? 1 : 0, (long)textLen, (long)childCount, href];
            [self scheduleRetryForWebView:wv delayMs:120];
            return;
        }

        [self attemptSnapshotOnWebView:wv];
    }];
}

- (void)attemptSnapshotOnWebView:(WKWebView *)wv {
    if (_completed) return;
    const OpenPeachDeviceConfig *cfg = op_getDeviceConfig();
    NSInteger targetPxW = (NSInteger)llround(cfg->width * cfg->scale);
    NSInteger targetPxH = (NSInteger)llround(cfg->height * cfg->scale);

    WKSnapshotConfiguration *snapCfg = [[WKSnapshotConfiguration alloc] init];
    snapCfg.rect = CGRectMake(0, 0, cfg->width, cfg->height);
    snapCfg.afterScreenUpdates = YES;

    [wv takeSnapshotWithConfiguration:snapCfg completionHandler:^(NSImage * _Nullable snapshotImage, NSError * _Nullable error) {
        if (self->_completed) return;
        self->_checkInFlight = NO;
        if (error || !snapshotImage) {
            self->_lastStatus = [NSString stringWithFormat:@"WKWebView snapshot error: %@",
                                 error ? error.localizedDescription : @"nil image"];
            [self scheduleRetryForWebView:wv delayMs:150];
            return;
        }

        NSBitmapImageRep *rep = op_bitmapRepFromNSImage(snapshotImage);
        if (!rep) {
            self->_lastStatus = @"failed to decode WKWebView snapshot bitmap";
            [self scheduleRetryForWebView:wv delayMs:150];
            return;
        }

        if (!op_bitmapHasNonEmptyPaint(rep)) {
            self->_lastStatus = @"WKWebView snapshot is blank/uniform; waiting for first non-empty paint";
            [self scheduleRetryForWebView:wv delayMs:150];
            return;
        }

        if (rep.pixelsWide != targetPxW || rep.pixelsHigh != targetPxH) {
            NSString *msg = [NSString stringWithFormat:@"Snapshot pixel size %ldx%ld does not match preset %ldx%ld (%.1fx%.1f @%.2fx)",
                             (long)rep.pixelsWide, (long)rep.pixelsHigh,
                             (long)targetPxW, (long)targetPxH,
                             cfg->width, cfg->height, cfg->scale];
            [self failWithReason:msg];
            return;
        }

        NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        if (!png || png.length == 0) {
            [self failWithReason:@"PNG encoding returned empty data"];
            return;
        }

        self->_completed = YES;
        [self cancelTimersAndObserver];
        op_emitScenePayload(self->_app, self->_delegateClassName);

        NSError *writeErr = nil;
        if (![png writeToFile:self->_capturePath options:NSDataWritingAtomic error:&writeErr]) {
            fprintf(stderr, "[OpenPeachUIKit] CAPTURE_FAILED: failed to write PNG: %s\n",
                    [[writeErr localizedDescription] UTF8String]);
            fflush(stderr);
            _exit(3);
        }

        fprintf(stderr, "[OpenPeachUIKit] Captured WKWebView PNG %ldx%ld (%lu bytes) -> %s\n",
                (long)rep.pixelsWide, (long)rep.pixelsHigh,
                (unsigned long)png.length, [self->_capturePath UTF8String]);
        fflush(stderr);

        if (self->_autoExit) {
            [[NSApplication sharedApplication] terminate:nil];
        }
    }];
}

- (void)captureNonWebViewWindow:(NSWindow *)nsWin {
    if (_completed) return;
    const OpenPeachDeviceConfig *cfg = op_getDeviceConfig();
    NSInteger targetPxW = (NSInteger)llround(cfg->width * cfg->scale);
    NSInteger targetPxH = (NSInteger)llround(cfg->height * cfg->scale);

    NSView *cv = nsWin.contentView;
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
        initWithBitmapDataPlanes:NULL
                      pixelsWide:targetPxW
                      pixelsHigh:targetPxH
                   bitsPerSample:8
                 samplesPerPixel:4
                        hasAlpha:YES
                        isPlanar:NO
                  colorSpaceName:NSCalibratedRGBColorSpace
                     bytesPerRow:0
                    bitsPerPixel:0];
    rep.size = NSMakeSize(cfg->width, cfg->height);
    [cv cacheDisplayInRect:cv.bounds toBitmapImageRep:rep];

    NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    if (!png || png.length == 0) {
        [self failWithReason:@"Failed to capture NSWindow contentView PNG"];
        return;
    }

    _completed = YES;
    [self cancelTimersAndObserver];
    op_emitScenePayload(_app, _delegateClassName);
    [png writeToFile:_capturePath atomically:YES];
    fprintf(stderr, "[OpenPeachUIKit] Captured NSWindow PNG %ldx%ld (%lu bytes) -> %s\n",
            (long)rep.pixelsWide, (long)rep.pixelsHigh,
            (unsigned long)png.length, [_capturePath UTF8String]);
    fflush(stderr);

    if (_autoExit) {
        [[NSApplication sharedApplication] terminate:nil];
    }
}

@end

void op_notifyCaptureHostWebViewAttached(WKWebView *wv) {
    if (gCaptureController && wv) {
        [gCaptureController handleWebViewAttached:wv];
    }
}

void op_startCaptureIfRequested(UIApplication *app, NSString * _Nullable delegateClassName) {
    const char *capPathEnv = getenv("OPENPEACH_CAPTURE_PNG");
    if (!capPathEnv || capPathEnv[0] == '\0') {
        return;
    }
    double timeoutMs = 12000.0;
    const char *timeoutEnv = getenv("OPENPEACH_CAPTURE_TIMEOUT_MS");
    if (timeoutEnv && timeoutEnv[0] != '\0') {
        double parsed = atof(timeoutEnv);
        if (parsed > 0) timeoutMs = parsed;
    }
    const char *autoExitEnv = getenv("OPENPEACH_AUTO_EXIT");
    BOOL autoExit = (autoExitEnv && autoExitEnv[0] != '\0' && strcmp(autoExitEnv, "0") != 0);

    NSString *capturePath = [NSString stringWithUTF8String:capPathEnv];
    gCaptureController = [[OpenPeachCaptureController alloc] initWithApp:app
                                                       delegateClassName:delegateClassName
                                                             capturePath:capturePath
                                                               timeoutMs:timeoutMs
                                                                autoExit:autoExit];
    [gCaptureController start];
}

NS_ASSUME_NONNULL_END
