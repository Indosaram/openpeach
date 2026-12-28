// OpenPeach Zero-VM UIKit Shim — Internal Shared Declarations

#pragma once

#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <WebKit/WebKit.h>
#import "OpenPeachDeviceConfig.h"

NS_ASSUME_NONNULL_BEGIN

#define OP_EXPORT extern "C" __attribute__((visibility("default")))

typedef struct UIEdgeInsets {
    CGFloat top, left, bottom, right;
} UIEdgeInsets;

@class UIApplication;
@class UIWindow;
@class UIViewController;
@class UIView;
@class UIScreen;
@class UIScrollView;
@class UIWindowScene;
@class UIColor;
@class UIFont;
@class UITraitCollection;

@interface UIColor : NSObject
@property (nonatomic, readonly) CGFloat red;
@property (nonatomic, readonly) CGFloat green;
@property (nonatomic, readonly) CGFloat blue;
@property (nonatomic, readonly) CGFloat alpha;
@property (nonatomic, readonly) CGColorRef CGColor;
+ (instancetype)colorWithRed:(CGFloat)r green:(CGFloat)g blue:(CGFloat)b alpha:(CGFloat)a;
+ (instancetype)colorWithWhite:(CGFloat)white alpha:(CGFloat)alpha;
+ (instancetype)whiteColor;
+ (instancetype)blackColor;
+ (instancetype)clearColor;
+ (instancetype)systemBlueColor;
+ (instancetype)systemGreenColor;
+ (instancetype)systemRedColor;
+ (instancetype)systemOrangeColor;
+ (instancetype)systemGrayColor;
+ (instancetype)systemBackgroundColor;
+ (instancetype)secondarySystemBackgroundColor;
+ (instancetype)labelColor;
+ (instancetype)secondaryLabelColor;
- (NSColor *)op_nsColor;
- (NSString *)op_hexString;
@end

@interface UIScreenMode : NSObject
@property (nonatomic, readonly) CGSize size;
@property (nonatomic, readonly) CGFloat pixelAspectRatio;
- (instancetype)initWithSize:(CGSize)size;
@end

@interface UIScreen : NSObject
@property (nonatomic, readonly) CGRect bounds;
@property (nonatomic, readonly) CGRect nativeBounds;
@property (nonatomic, readonly) CGFloat scale;
@property (nonatomic, readonly) CGFloat nativeScale;
@property (nonatomic, readonly) NSInteger maximumFramesPerSecond;
@property (nonatomic, readonly, strong) id coordinateSpace;
@property (nonatomic, readonly, copy) NSArray<UIScreenMode *> *availableModes;
@property (nonatomic, strong, nullable) UIScreenMode *currentMode;
@property (nonatomic, readonly, strong, nullable) UIScreenMode *preferredMode;
@property (nonatomic, readonly, strong, nullable) UIScreen *mirroredScreen;
+ (instancetype)mainScreen;
+ (NSArray<UIScreen *> *)screens;
- (CGRect)convertRect:(CGRect)rect toCoordinateSpace:(id)coordinateSpace;
- (CGRect)convertRect:(CGRect)rect fromCoordinateSpace:(id)coordinateSpace;
@end

@interface UIResponder : NSObject
- (nullable UIResponder *)nextResponder;
@end

@interface UIView : UIResponder {
@protected
    NSMutableArray *_mutableSubviews;
    CALayer *_layer;
}
@property (nonatomic) CGRect frame;
@property (nonatomic) CGRect bounds;
@property (nonatomic, strong, nullable) UIColor *backgroundColor;
@property (nonatomic) CGFloat alpha;
@property (nonatomic, getter=isHidden) BOOL hidden;
@property (nonatomic, getter=isOpaque) BOOL opaque;
@property (nonatomic, getter=isMultipleTouchEnabled) BOOL multipleTouchEnabled;
@property (nonatomic) CGFloat contentScaleFactor;
@property (nonatomic) NSUInteger autoresizingMask;
@property (nonatomic, readonly, copy) NSArray *subviews;
@property (nonatomic, weak, nullable) UIView *superview;
@property (nonatomic, readonly, nullable) UIWindow *window;
@property (nonatomic, readonly, strong) CALayer *layer;
@property (nonatomic, readonly) UIEdgeInsets safeAreaInsets;
@property (nonatomic, readonly, strong) UITraitCollection *traitCollection;
@property (nonatomic) NSInteger tag;
@property (nonatomic, copy, nullable) NSString *accessibilityIdentifier;
@property (nonatomic, copy, nullable) NSString *accessibilityLabel;
@property (nonatomic, getter=isUserInteractionEnabled) BOOL userInteractionEnabled;
@property (nonatomic) BOOL clipsToBounds;
@property (nonatomic) BOOL translatesAutoresizingMaskIntoConstraints;
+ (Class)layerClass;
- (instancetype)initWithFrame:(CGRect)frame;
- (void)addSubview:(id)view;
- (void)removeFromSuperview;
- (void)layoutSubviews;
- (void)setNeedsLayout;
- (void)layoutIfNeeded;
- (void)drawRect:(CGRect)rect;
- (void)setNeedsDisplay;
- (void)sizeToFit;
- (CGRect)convertRect:(CGRect)rect toCoordinateSpace:(id)coordinateSpace;
- (CGRect)convertRect:(CGRect)rect fromCoordinateSpace:(id)coordinateSpace;
- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId;
- (void)op_notifyWindowOfNativeSubviews;
@end

@interface UIScrollView : UIView
@property (nonatomic) CGSize contentSize;
@property (nonatomic) CGPoint contentOffset;
@property (nonatomic) UIEdgeInsets contentInset;
@property (nonatomic) UIEdgeInsets scrollIndicatorInsets;
@property (nonatomic, getter=isScrollEnabled) BOOL scrollEnabled;
@property (nonatomic) BOOL bounces;
@property (nonatomic) BOOL alwaysBounceVertical;
@property (nonatomic) BOOL alwaysBounceHorizontal;
@property (nonatomic) BOOL showsVerticalScrollIndicator;
@property (nonatomic) BOOL showsHorizontalScrollIndicator;
@property (nonatomic) NSInteger contentInsetAdjustmentBehavior;
@property (nonatomic, weak, nullable) id delegate;
@end

@interface UINavigationItem : NSObject
@property (nonatomic, copy, nullable) NSString *title;
@end

@interface UIViewController : UIResponder {
@protected
    UIView *_view;
    BOOL _didLoad;
}
@property (nonatomic, strong) UIView *view;
@property (nonatomic, readonly, nullable) UIView *viewIfLoaded;
@property (nonatomic, copy, nullable) NSString *title;
@property (nonatomic, strong, readonly) UINavigationItem *navigationItem;
- (void)loadView;
- (void)viewDidLoad;
- (void)viewWillAppear:(BOOL)animated;
- (void)viewDidAppear:(BOOL)animated;
- (BOOL)shouldAutorotate;
- (void)setNeedsStatusBarAppearanceUpdate;
- (void)setNeedsUpdateOfHomeIndicatorAutoHidden;
- (void)setNeedsUpdateOfScreenEdgesDeferringSystemGestures;
+ (void)attemptRotationToDeviceOrientation;
- (void)presentViewController:(UIViewController *)viewControllerToPresent animated:(BOOL)flag completion:(void (^ _Nullable)(void))completion;
- (void)dismissViewControllerAnimated:(BOOL)flag completion:(void (^ _Nullable)(void))completion;
@end

@interface UIApplication : UIResponder {
    NSMutableArray<UIWindow *> *_windows;
}
@property (nonatomic, strong, nullable) id delegate;
@property (nonatomic, readonly, copy) NSArray<UIWindow *> *windows;
@property (nonatomic, weak, nullable) UIWindow *keyWindow;
@property (nonatomic, readonly) CGRect statusBarFrame;
@property (nonatomic, readonly) NSInteger applicationState;
@property (nonatomic, readonly) BOOL supportsMultipleScenes;
@property (nonatomic, readonly, copy) NSSet *connectedScenes;
+ (nullable instancetype)sharedApplication;
+ (void)op_setSharedApplication:(nullable UIApplication *)app;
- (void)op_registerWindow:(UIWindow *)window makeKey:(BOOL)makeKey;
- (void)openURL:(NSURL *)url options:(NSDictionary *)options completionHandler:(void (^ _Nullable)(BOOL success))completion;
- (void)registerForRemoteNotifications;
@end

@interface UIWindow : UIView {
    NSWindow *_nsWindow;
    BOOL _hasNativeHostView;
}
@property (nonatomic, strong, nullable) UIViewController *rootViewController;
@property (nonatomic, strong, nullable) UIScreen *screen;
@property (nonatomic, strong, nullable) UIWindowScene *windowScene;
@property (nonatomic, readonly, getter=isKeyWindow) BOOL keyWindow;
@property (nonatomic, readonly, nullable) NSWindow *op_nsWindow;
@property (nonatomic, readonly) BOOL op_hasNativeHostView;
- (void)makeKeyAndVisible;
- (void)becomeKeyWindow;
- (void)resignKeyWindow;
- (void)op_ensureAppKitWindowAndShow;
- (void)op_attachNativeSubviewsFromView:(UIView *)rootView;
@end

BOOL op_isGuiModeEnabled(void);
void op_ensureNSApplicationInitialized(void);
void op_windowAttachNativeSubviews(id win, UIView *rootView);
void op_configureWebViewForDevice(WKWebView *wv);
void op_notifyCaptureHostWebViewAttached(WKWebView *wv);
BOOL op_emitScenePayload(UIApplication *app, NSString * _Nullable delegateClassName);
void op_startCaptureIfRequested(UIApplication *app, NSString * _Nullable delegateClassName);

NS_ASSUME_NONNULL_END
