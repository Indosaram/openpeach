// Clean-Room OpenPeach UIKit Runtime Shim for Zero-VM macOS ARM64 Execution
// Entry point (UIApplicationMain) and live UIWindow SceneTree serialization.

#import "OpenPeachUIKitInternal.h"
#import <objc/runtime.h>
#import <objc/message.h>
#include <cstdio>
#include <cstdlib>

NS_ASSUME_NONNULL_BEGIN

// ---------------------------------------------------------------------------
// Recursive Tree Serialization
// ---------------------------------------------------------------------------
static NSDictionary *op_serializeTree(id view, NSInteger *counter) {
    NSString *nodeId = [NSString stringWithFormat:@"uikit_%ld", (long)(*counter)++];
    NSMutableDictionary *node = nil;
    if ([view respondsToSelector:@selector(op_serializeNodeWithId:)]) {
        node = [view op_serializeNodeWithId:nodeId];
    } else {
        node = [@{
            @"id": nodeId,
            @"className": NSStringFromClass([view class]),
            @"type": @"view",
            @"frame": @{@"x": @0, @"y": @0, @"width": @0, @"height": @0},
        } mutableCopy];
    }
    NSMutableArray *children = [NSMutableArray array];
    if ([view isKindOfClass:[UIView class]]) {
        for (id child in ((UIView *)view).subviews) {
            [children addObject:op_serializeTree(child, counter)];
        }
    }
    node[@"children"] = children;
    return node;
}

BOOL op_emitScenePayload(UIApplication *app, NSString * _Nullable delegateClassName) {
    UIWindow *targetWindow = app.keyWindow ?: [app.windows firstObject];
    if (!targetWindow && app.delegate && [app.delegate respondsToSelector:NSSelectorFromString(@"window")]) {
        targetWindow = ((UIWindow * (*)(id, SEL))objc_msgSend)(app.delegate, NSSelectorFromString(@"window"));
        if (targetWindow) {
            [targetWindow makeKeyAndVisible];
        }
    }
    if (!targetWindow) {
        targetWindow = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        targetWindow.backgroundColor = [UIColor systemBackgroundColor];
    } else if (targetWindow.rootViewController) {
        UIView *rv = targetWindow.rootViewController.view;
        if (rv && rv.superview != targetWindow) {
            [targetWindow addSubview:rv];
        }
    }

    NSInteger counter = 0;
    NSDictionary *rootNode = op_serializeTree(targetWindow, &counter);
    const OpenPeachDeviceConfig *cfg = op_getDeviceConfig();

    NSDictionary *payload = @{
        @"runtime": @"openpeach-uikit-native",
        @"zeroVm": @YES,
        @"delegateClass": delegateClassName ?: @"",
        @"viewport": @{
            @"width": @(cfg->width),
            @"height": @(cfg->height),
            @"scale": @(cfg->scale),
            @"safeArea": @{
                @"top": @(cfg->safeAreaTop),
                @"bottom": @(cfg->safeAreaBottom),
                @"left": @(cfg->safeAreaLeft),
                @"right": @(cfg->safeAreaRight),
            },
        },
        @"nodeCount": @(counter),
        @"root": rootNode,
    };

    NSError *err = nil;
    NSData *jsonData = [NSJSONSerialization dataWithJSONObject:payload options:0 error:&err];
    if (jsonData && !err) {
        const char *outPath = getenv("OPENPEACH_SCENE_OUT");
        if (outPath && outPath[0] != '\0') {
            NSString *nsOut = [NSString stringWithUTF8String:outPath];
            [jsonData writeToFile:nsOut atomically:YES];
        }
        NSString *jsonStr = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
        fprintf(stdout, "__OPENPEACH_SCENE_JSON__:%s\n", [jsonStr UTF8String]);
        fflush(stdout);
        return YES;
    }
    fprintf(stderr, "[OpenPeachUIKit] Failed to serialize scene: %s\n", [[err localizedDescription] UTF8String]);
    return NO;
}

// ---------------------------------------------------------------------------
// C Entry Point: UIApplicationMain
// ---------------------------------------------------------------------------
extern "C" int UIApplicationMain(
    int argc,
    char * _Nullable argv[_Nonnull],
    NSString * _Nullable principalClassName,
    NSString * _Nullable delegateClassName
) {
    (void)argc; (void)argv;
    NSSetUncaughtExceptionHandler([](NSException *ex) {
        fprintf(stderr, "[OpenPeachUIKit] Uncaught NSException: %s: %s\n",
            [[ex name] UTF8String], [[ex reason] UTF8String]);
        fflush(stderr);
    });
    @autoreleasepool {
        // Validate required device preset env vars immediately (fails fast if missing).
        (void)op_getDeviceConfig();

        BOOL guiMode = op_isGuiModeEnabled();
        if (guiMode) {
            op_ensureNSApplicationInitialized();
        }

        Class appClass = principalClassName ? NSClassFromString(principalClassName) : [UIApplication class];
        if (!appClass) appClass = [UIApplication class];
        UIApplication *app = [UIApplication sharedApplication];
        if (!app) {
            app = [[appClass alloc] init];
            [UIApplication op_setSharedApplication:app];
        }

        id delegate = nil;
        if (delegateClassName) {
            Class delClass = NSClassFromString(delegateClassName);
            if (delClass) {
                delegate = [[delClass alloc] init];
                app.delegate = delegate;
            }
        }

        SEL launchSel = NSSelectorFromString(@"application:didFinishLaunchingWithOptions:");
        if (delegate && [delegate respondsToSelector:launchSel]) {
            ((BOOL (*)(id, SEL, id, id))objc_msgSend)(delegate, launchSel, app, @{});
        }

        BOOL hasNativeHost = NO;
        for (UIWindow *w in app.windows) {
            if (w.op_hasNativeHostView) {
                hasNativeHost = YES;
                break;
            }
        }

        if (guiMode || hasNativeHost) {
            op_ensureNSApplicationInitialized();
            op_startCaptureIfRequested(app, delegateClassName);
            [[NSApplication sharedApplication] run];
            return 0;
        }

        if (!op_emitScenePayload(app, delegateClassName)) {
            return 1;
        }
    }
    return 0;
}

NS_ASSUME_NONNULL_END
