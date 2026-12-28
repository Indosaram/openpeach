// OpenPeach Zero-VM UIKit Shim — Core UIKit & SafariServices Classes

#import "OpenPeachUIKitInternal.h"
#import <objc/runtime.h>
#import <objc/message.h>
#include <cmath>
#include <cstring>

NS_ASSUME_NONNULL_BEGIN

// ---------------------------------------------------------------------------
// Exported UIKit Notification & UserInfo Constants
// ---------------------------------------------------------------------------
OP_EXPORT NSString * const UIApplicationDidBecomeActiveNotification = @"UIApplicationDidBecomeActiveNotification";
OP_EXPORT NSString * const UIApplicationWillResignActiveNotification = @"UIApplicationWillResignActiveNotification";
OP_EXPORT NSString * const UIApplicationDidEnterBackgroundNotification = @"UIApplicationDidEnterBackgroundNotification";
OP_EXPORT NSString * const UIApplicationWillEnterForegroundNotification = @"UIApplicationWillEnterForegroundNotification";
OP_EXPORT NSString * const UIApplicationWillTerminateNotification = @"UIApplicationWillTerminateNotification";
OP_EXPORT NSString * const UIApplicationDidFinishLaunchingNotification = @"UIApplicationDidFinishLaunchingNotification";
OP_EXPORT NSString * const UIKeyboardWillShowNotification = @"UIKeyboardWillShowNotification";
OP_EXPORT NSString * const UIKeyboardDidShowNotification = @"UIKeyboardDidShowNotification";
OP_EXPORT NSString * const UIKeyboardWillHideNotification = @"UIKeyboardWillHideNotification";
OP_EXPORT NSString * const UIKeyboardDidHideNotification = @"UIKeyboardDidHideNotification";
OP_EXPORT NSString * const UIKeyboardWillChangeFrameNotification = @"UIKeyboardWillChangeFrameNotification";
OP_EXPORT NSString * const UIKeyboardDidChangeFrameNotification = @"UIKeyboardDidChangeFrameNotification";
OP_EXPORT NSString * const UIKeyboardFrameBeginUserInfoKey = @"UIKeyboardFrameBeginUserInfoKey";
OP_EXPORT NSString * const UIKeyboardFrameEndUserInfoKey = @"UIKeyboardFrameEndUserInfoKey";
OP_EXPORT NSString * const UIKeyboardAnimationDurationUserInfoKey = @"UIKeyboardAnimationDurationUserInfoKey";
OP_EXPORT NSString * const UIKeyboardAnimationCurveUserInfoKey = @"UIKeyboardAnimationCurveUserInfoKey";
OP_EXPORT NSString * const UIImagePickerControllerMediaURL = @"UIImagePickerControllerMediaURL";
OP_EXPORT NSString * const UIImagePickerControllerOriginalImage = @"UIImagePickerControllerOriginalImage";
OP_EXPORT NSString * const UIPasteboardOptionLocalOnly = @"UIPasteboardOptionLocalOnly";
OP_EXPORT NSString * const UIContentSizeCategoryDidChangeNotification = @"UIContentSizeCategoryDidChangeNotification";
OP_EXPORT NSString * const UIWindowSceneSessionRoleApplication = @"UIWindowSceneSessionRoleApplication";

BOOL op_isGuiModeEnabled(void) {
    const char *gui = getenv("OPENPEACH_GUI_MODE");
    if (gui && gui[0] != '\0' && strcmp(gui, "0") != 0) return YES;
    const char *cap = getenv("OPENPEACH_CAPTURE_PNG");
    if (cap && cap[0] != '\0') return YES;
    return NO;
}

static BOOL gAppKitStarted = NO;
static id _Nullable gOpenPeachActivityToken = nil;

void op_ensureNSApplicationInitialized(void) {
    if (gAppKitStarted) return;
    gAppKitStarted = YES;
    NSApplication *nsApp = [NSApplication sharedApplication];
    [nsApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    if (!gOpenPeachActivityToken) {
        gOpenPeachActivityToken = [[NSProcessInfo processInfo]
            beginActivityWithOptions:(NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical)
                              reason:@"OpenPeach Zero-VM rendering and capture"];
    }
}

// ---------------------------------------------------------------------------
// OpenPeachNSWindow: prevents macOS from shrinking the window below the
// requested device preset logical dimensions on smaller host screens, and
// keeps occlusionState visible so WebKit never suspends rAF/CSS animations
// when another app, fullscreen window, or Space occludes the host window.
// ---------------------------------------------------------------------------
@interface OpenPeachNSWindow : NSWindow
@end

@implementation OpenPeachNSWindow
- (NSRect)constrainFrameRect:(NSRect)frameRect toScreen:(nullable NSScreen *)screen {
    (void)screen;
    return frameRect;
}
- (NSWindowOcclusionState)occlusionState {
    return [super occlusionState] | NSWindowOcclusionStateVisible;
}
@end

// ---------------------------------------------------------------------------
// UIColor
// ---------------------------------------------------------------------------
@implementation UIColor {
    CGColorRef _cgColor;
}
- (instancetype)initWithRed:(CGFloat)r green:(CGFloat)g blue:(CGFloat)b alpha:(CGFloat)a {
    self = [super init];
    if (self) {
        _red = r; _green = g; _blue = b; _alpha = a;
        _cgColor = CGColorCreateSRGB(r, g, b, a);
    }
    return self;
}
- (void)dealloc {
    if (_cgColor) {
        CGColorRelease(_cgColor);
        _cgColor = NULL;
    }
}
- (CGColorRef)CGColor {
    return _cgColor;
}
- (NSColor *)op_nsColor {
    return [NSColor colorWithSRGBRed:_red green:_green blue:_blue alpha:_alpha];
}
+ (instancetype)colorWithRed:(CGFloat)r green:(CGFloat)g blue:(CGFloat)b alpha:(CGFloat)a {
    return [[self alloc] initWithRed:r green:g blue:b alpha:a];
}
+ (instancetype)colorWithWhite:(CGFloat)white alpha:(CGFloat)alpha {
    return [[self alloc] initWithRed:white green:white blue:white alpha:alpha];
}
+ (instancetype)whiteColor { return [self colorWithRed:1 green:1 blue:1 alpha:1]; }
+ (instancetype)blackColor { return [self colorWithRed:0 green:0 blue:0 alpha:1]; }
+ (instancetype)clearColor { return [self colorWithRed:0 green:0 blue:0 alpha:0]; }
+ (instancetype)systemBlueColor { return [self colorWithRed:0.0 green:0.478 blue:1.0 alpha:1.0]; }
+ (instancetype)systemGreenColor { return [self colorWithRed:0.204 green:0.780 blue:0.349 alpha:1.0]; }
+ (instancetype)systemRedColor { return [self colorWithRed:1.0 green:0.231 blue:0.188 alpha:1.0]; }
+ (instancetype)systemOrangeColor { return [self colorWithRed:1.0 green:0.584 blue:0.0 alpha:1.0]; }
+ (instancetype)systemGrayColor { return [self colorWithRed:0.557 green:0.557 blue:0.576 alpha:1.0]; }
+ (instancetype)systemBackgroundColor { return [self whiteColor]; }
+ (instancetype)secondarySystemBackgroundColor { return [self colorWithRed:0.949 green:0.949 blue:0.969 alpha:1.0]; }
+ (instancetype)labelColor { return [self blackColor]; }
+ (instancetype)secondaryLabelColor { return [self colorWithRed:0.235 green:0.235 blue:0.263 alpha:0.6]; }

- (NSString *)op_hexString {
    int r = (int)llround(fmax(0.0, fmin(1.0, _red)) * 255.0);
    int g = (int)llround(fmax(0.0, fmin(1.0, _green)) * 255.0);
    int b = (int)llround(fmax(0.0, fmin(1.0, _blue)) * 255.0);
    int a = (int)llround(fmax(0.0, fmin(1.0, _alpha)) * 255.0);
    if (a == 255) {
        return [NSString stringWithFormat:@"#%02X%02X%02X", r, g, b];
    }
    return [NSString stringWithFormat:@"#%02X%02X%02X%02X", r, g, b, a];
}
@end

// ---------------------------------------------------------------------------
// UIFont
// ---------------------------------------------------------------------------
@interface UIFont : NSObject
@property (nonatomic, readonly) CGFloat pointSize;
@property (nonatomic, readonly) CGFloat weight;
@property (nonatomic, copy, readonly) NSString *fontName;
+ (instancetype)systemFontOfSize:(CGFloat)fontSize;
+ (instancetype)boldSystemFontOfSize:(CGFloat)fontSize;
+ (instancetype)systemFontOfSize:(CGFloat)fontSize weight:(CGFloat)weight;
+ (instancetype)italicSystemFontOfSize:(CGFloat)fontSize;
@end

@implementation UIFont
- (instancetype)initWithSize:(CGFloat)size weight:(CGFloat)weight name:(NSString *)name {
    self = [super init];
    if (self) { _pointSize = size; _weight = weight; _fontName = [name copy]; }
    return self;
}
+ (instancetype)systemFontOfSize:(CGFloat)fontSize {
    return [[self alloc] initWithSize:fontSize weight:400 name:@".SFUI-Regular"];
}
+ (instancetype)boldSystemFontOfSize:(CGFloat)fontSize {
    return [[self alloc] initWithSize:fontSize weight:700 name:@".SFUI-Bold"];
}
+ (instancetype)systemFontOfSize:(CGFloat)fontSize weight:(CGFloat)weight {
    CGFloat cssWeight = (weight >= 0.3) ? 700 : ((weight >= 0.15) ? 600 : 400);
    return [[self alloc] initWithSize:fontSize weight:cssWeight name:@".SFUI-System"];
}
+ (instancetype)italicSystemFontOfSize:(CGFloat)fontSize {
    return [[self alloc] initWithSize:fontSize weight:400 name:@".SFUI-Italic"];
}
@end

// ---------------------------------------------------------------------------
// UITraitCollection (reads displayScale from resolved DevicePreset)
// ---------------------------------------------------------------------------
@interface UITraitCollection : NSObject
@property (nonatomic, readonly) NSInteger userInterfaceStyle;
@property (nonatomic, readonly) NSInteger forceTouchCapability;
@property (nonatomic, readonly) CGFloat displayScale;
@property (nonatomic, readonly) NSInteger userInterfaceIdiom;
@property (nonatomic, readonly) NSInteger horizontalSizeClass;
@property (nonatomic, readonly) NSInteger verticalSizeClass;
+ (instancetype)currentTraitCollection;
@end

@implementation UITraitCollection
+ (instancetype)currentTraitCollection {
    static UITraitCollection *shared = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{ shared = [[UITraitCollection alloc] init]; });
    return shared;
}
- (NSInteger)userInterfaceStyle { return 1; } // Light
- (NSInteger)forceTouchCapability { return 1; } // Unavailable
- (CGFloat)displayScale { return op_getDeviceConfig()->scale; }
- (NSInteger)userInterfaceIdiom { return 0; } // Phone
- (NSInteger)horizontalSizeClass { return 1; } // Compact
- (NSInteger)verticalSizeClass { return 2; } // Regular
@end

// ---------------------------------------------------------------------------
// UIScreenMode & UIScreen (reads bounds, scale, fps from DevicePreset)
// ---------------------------------------------------------------------------
@implementation UIScreenMode
- (instancetype)initWithSize:(CGSize)size {
    self = [super init];
    if (self) { _size = size; _pixelAspectRatio = 1.0; }
    return self;
}
@end

@implementation UIScreen {
    UIScreenMode *_defaultMode;
}
+ (instancetype)mainScreen {
    static UIScreen *shared = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        shared = [[UIScreen alloc] init];
    });
    return shared;
}
+ (NSArray<UIScreen *> *)screens {
    return @[[self mainScreen]];
}
- (instancetype)init {
    self = [super init];
    if (self) {
        const OpenPeachDeviceConfig *cfg = op_getDeviceConfig();
        _bounds = CGRectMake(0, 0, cfg->width, cfg->height);
        _scale = cfg->scale;
        _nativeBounds = CGRectMake(0, 0, cfg->width * cfg->scale, cfg->height * cfg->scale);
        _nativeScale = cfg->scale;
        _maximumFramesPerSecond = cfg->fps;
        _defaultMode = [[UIScreenMode alloc] initWithSize:_nativeBounds.size];
        _currentMode = _defaultMode;
    }
    return self;
}
- (id)coordinateSpace { return self; }
- (NSArray<UIScreenMode *> *)availableModes { return @[_defaultMode]; }
- (nullable UIScreenMode *)preferredMode { return _defaultMode; }
- (nullable UIScreen *)mirroredScreen { return nil; }
- (CGRect)convertRect:(CGRect)rect toCoordinateSpace:(id)coordinateSpace { (void)coordinateSpace; return rect; }
- (CGRect)convertRect:(CGRect)rect fromCoordinateSpace:(id)coordinateSpace { (void)coordinateSpace; return rect; }
@end

// ---------------------------------------------------------------------------
// UIResponder
// ---------------------------------------------------------------------------
@implementation UIResponder
- (nullable UIResponder *)nextResponder { return nil; }
@end

// ---------------------------------------------------------------------------
// UIView (safeAreaInsets reads from resolved DevicePreset)
// ---------------------------------------------------------------------------
@implementation UIView
+ (Class)layerClass {
    return [CALayer class];
}
- (instancetype)init {
    return [self initWithFrame:CGRectZero];
}
- (instancetype)initWithFrame:(CGRect)frame {
    self = [super init];
    if (self) {
        _frame = frame;
        _bounds = CGRectMake(0, 0, frame.size.width, frame.size.height);
        _alpha = 1.0;
        _hidden = NO;
        _opaque = YES;
        _contentScaleFactor = [UIScreen mainScreen].scale;
        _userInteractionEnabled = YES;
        _translatesAutoresizingMaskIntoConstraints = YES;
        _mutableSubviews = [NSMutableArray array];
    }
    return self;
}
- (void)setFrame:(CGRect)frame {
    _frame = frame;
    _bounds = CGRectMake(0, 0, frame.size.width, frame.size.height);
}
- (void)setBounds:(CGRect)bounds {
    _bounds = bounds;
    _frame.size = bounds.size;
}
- (CALayer *)layer {
    if (!_layer) {
        Class cls = [[self class] layerClass] ?: [CALayer class];
        _layer = [[cls alloc] init];
        _layer.frame = _bounds;
    }
    return _layer;
}
- (nullable UIWindow *)window {
    UIView *cur = self;
    while (cur) {
        if ([cur isKindOfClass:NSClassFromString(@"UIWindow")]) {
            return (UIWindow *)cur;
        }
        cur = cur.superview;
    }
    return nil;
}
- (UIEdgeInsets)safeAreaInsets {
    CGSize sz = self.bounds.size;
    if (sz.width <= 0 || sz.height <= 0) {
        UIWindow *win = [self window];
        if (win) sz = win.bounds.size;
    }
    OpenPeachSafeAreaInsets sa = op_activeSafeAreaInsetsForSize(sz);
    return { sa.top, sa.left, sa.bottom, sa.right };
}
- (UITraitCollection *)traitCollection { return [UITraitCollection currentTraitCollection]; }
- (NSArray *)subviews {
    return [_mutableSubviews copy];
}
- (void)addSubview:(id)view {
    if (!view) return;
    if ([view isKindOfClass:[UIView class]]) {
        UIView *uiView = (UIView *)view;
        if (uiView.superview) {
            [uiView removeFromSuperview];
        }
        uiView.superview = self;
        [_mutableSubviews addObject:uiView];
    } else if ([view isKindOfClass:[NSView class]]) {
        NSView *nsView = (NSView *)view;
        if (![_mutableSubviews containsObject:nsView]) {
            [_mutableSubviews addObject:nsView];
        }
    } else {
        [_mutableSubviews addObject:view];
    }
    [self op_notifyWindowOfNativeSubviews];
}
- (void)op_notifyWindowOfNativeSubviews {
    UIWindow *win = [self window];
    if (win) {
        op_windowAttachNativeSubviews(win, self);
    }
}
- (void)removeFromSuperview {
    if (_superview) {
        [_superview->_mutableSubviews removeObject:self];
        _superview = nil;
    }
}
- (void)layoutSubviews {}
- (void)setNeedsLayout {}
- (void)layoutIfNeeded {}
- (void)drawRect:(CGRect)rect { (void)rect; }
- (void)setNeedsDisplay {}
- (void)sizeToFit {}
- (CGRect)convertRect:(CGRect)rect toCoordinateSpace:(id)coordinateSpace { (void)coordinateSpace; return rect; }
- (CGRect)convertRect:(CGRect)rect fromCoordinateSpace:(id)coordinateSpace { (void)coordinateSpace; return rect; }

- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId {
    NSMutableDictionary *dict = [NSMutableDictionary dictionary];
    dict[@"id"] = nodeId;
    dict[@"className"] = NSStringFromClass([self class]);
    dict[@"type"] = @"view";
    dict[@"frame"] = @{
        @"x": @(_frame.origin.x),
        @"y": @(_frame.origin.y),
        @"width": @(_frame.size.width),
        @"height": @(_frame.size.height),
    };
    dict[@"alpha"] = @(_alpha);
    dict[@"hidden"] = @(_hidden);
    if (_backgroundColor) {
        dict[@"backgroundColor"] = [_backgroundColor op_hexString];
    }
    if (_accessibilityIdentifier) {
        dict[@"accessibilityIdentifier"] = _accessibilityIdentifier;
    }
    if (_accessibilityLabel) {
        dict[@"accessibilityLabel"] = _accessibilityLabel;
    }
    return dict;
}
@end

// ---------------------------------------------------------------------------
// UILabel
// ---------------------------------------------------------------------------
@interface UILabel : UIView
@property (nonatomic, copy, nullable) NSString *text;
@property (nonatomic, strong, nullable) UIColor *textColor;
@property (nonatomic, strong, nullable) UIFont *font;
@property (nonatomic) NSInteger textAlignment;
@property (nonatomic) NSInteger numberOfLines;
@end

@implementation UILabel
- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (self) {
        _textColor = [UIColor labelColor];
        _font = [UIFont systemFontOfSize:17.0];
        _numberOfLines = 1;
    }
    return self;
}
- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId {
    NSMutableDictionary *dict = [super op_serializeNodeWithId:nodeId];
    dict[@"type"] = @"text";
    if (_text) dict[@"text"] = _text;
    if (_textColor) dict[@"textColor"] = [_textColor op_hexString];
    if (_font) {
        dict[@"fontSize"] = @(_font.pointSize);
        dict[@"fontWeight"] = @(_font.weight);
    }
    return dict;
}
@end

// ---------------------------------------------------------------------------
// UIControl & UIButton
// ---------------------------------------------------------------------------
@interface UIControl : UIView
@property (nonatomic, getter=isEnabled) BOOL enabled;
@property (nonatomic, getter=isSelected) BOOL selected;
@property (nonatomic, getter=isHighlighted) BOOL highlighted;
- (void)addTarget:(nullable id)target action:(SEL)action forControlEvents:(NSUInteger)controlEvents;
@end

@implementation UIControl
- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (self) { _enabled = YES; }
    return self;
}
- (void)addTarget:(nullable id)target action:(SEL)action forControlEvents:(NSUInteger)controlEvents {
    (void)target; (void)action; (void)controlEvents;
}
@end

@interface UIButton : UIControl {
    NSMutableDictionary<NSNumber *, NSString *> *_titles;
    NSMutableDictionary<NSNumber *, UIColor *> *_titleColors;
}
@property (nonatomic, strong, readonly) UILabel *titleLabel;
@property (nonatomic, copy, readonly, nullable) NSString *currentTitle;
+ (instancetype)buttonWithType:(NSInteger)buttonType;
- (void)setTitle:(nullable NSString *)title forState:(NSUInteger)state;
- (nullable NSString *)titleForState:(NSUInteger)state;
- (void)setTitleColor:(nullable UIColor *)color forState:(NSUInteger)state;
@end

@implementation UIButton
- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (self) {
        _titles = [NSMutableDictionary dictionary];
        _titleColors = [NSMutableDictionary dictionary];
        _titleLabel = [[UILabel alloc] initWithFrame:CGRectZero];
        _titleLabel.textColor = [UIColor systemBlueColor];
    }
    return self;
}
+ (instancetype)buttonWithType:(NSInteger)buttonType {
    (void)buttonType;
    return [[self alloc] initWithFrame:CGRectMake(0, 0, 120, 44)];
}
- (void)setTitle:(nullable NSString *)title forState:(NSUInteger)state {
    if (title) {
        _titles[@(state)] = [title copy];
        if (state == 0) _titleLabel.text = title;
    } else {
        [_titles removeObjectForKey:@(state)];
    }
}
- (nullable NSString *)titleForState:(NSUInteger)state {
    return _titles[@(state)] ?: _titles[@(0)];
}
- (nullable NSString *)currentTitle {
    return _titles[@(0)];
}
- (void)setTitleColor:(nullable UIColor *)color forState:(NSUInteger)state {
    if (color) {
        _titleColors[@(state)] = color;
        if (state == 0) _titleLabel.textColor = color;
    }
}
- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId {
    NSMutableDictionary *dict = [super op_serializeNodeWithId:nodeId];
    dict[@"type"] = @"button";
    dict[@"interactive"] = @YES;
    NSString *title = [self currentTitle];
    if (title) dict[@"text"] = title;
    UIColor *tc = _titleColors[@(0)] ?: _titleLabel.textColor;
    if (tc) dict[@"textColor"] = [tc op_hexString];
    if (_titleLabel.font) {
        dict[@"fontSize"] = @(_titleLabel.font.pointSize);
        dict[@"fontWeight"] = @(_titleLabel.font.weight);
    }
    return dict;
}
@end

// ---------------------------------------------------------------------------
// UITextField
// ---------------------------------------------------------------------------
@interface UITextField : UIControl
@property (nonatomic, copy, nullable) NSString *text;
@property (nonatomic, copy, nullable) NSString *placeholder;
@property (nonatomic, strong, nullable) UIColor *textColor;
@property (nonatomic, strong, nullable) UIFont *font;
@property (nonatomic) NSInteger borderStyle;
@end

@implementation UITextField
- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (self) {
        _textColor = [UIColor labelColor];
        _font = [UIFont systemFontOfSize:16.0];
    }
    return self;
}
- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId {
    NSMutableDictionary *dict = [super op_serializeNodeWithId:nodeId];
    dict[@"type"] = @"input";
    dict[@"interactive"] = @YES;
    if (_text) dict[@"text"] = _text;
    if (_placeholder) dict[@"placeholder"] = _placeholder;
    if (_textColor) dict[@"textColor"] = [_textColor op_hexString];
    if (_font) dict[@"fontSize"] = @(_font.pointSize);
    return dict;
}
@end

// ---------------------------------------------------------------------------
// UIStackView
// ---------------------------------------------------------------------------
@interface UIStackView : UIView {
    NSMutableArray<UIView *> *_arranged;
}
@property (nonatomic) NSInteger axis;
@property (nonatomic) CGFloat spacing;
@property (nonatomic, readonly, copy) NSArray<UIView *> *arrangedSubviews;
- (instancetype)initWithArrangedSubviews:(NSArray<UIView *> *)views;
- (void)addArrangedSubview:(UIView *)view;
@end

@implementation UIStackView
- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (self) {
        _arranged = [NSMutableArray array];
        _axis = 0;
        _spacing = 0;
    }
    return self;
}
- (instancetype)initWithArrangedSubviews:(NSArray<UIView *> *)views {
    self = [self initWithFrame:CGRectZero];
    if (self) {
        for (UIView *v in views) [self addArrangedSubview:v];
    }
    return self;
}
- (NSArray<UIView *> *)arrangedSubviews { return [_arranged copy]; }
- (void)addArrangedSubview:(UIView *)view {
    if (!view) return;
    [_arranged addObject:view];
    [self addSubview:view];
}
- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId {
    NSMutableDictionary *dict = [super op_serializeNodeWithId:nodeId];
    dict[@"type"] = (_axis == 1) ? @"vstack" : @"hstack";
    dict[@"spacing"] = @(_spacing);
    return dict;
}
@end

// ---------------------------------------------------------------------------
// UIScrollView
// ---------------------------------------------------------------------------
@implementation UIScrollView
- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (self) {
        _scrollEnabled = YES;
        _bounces = YES;
        _showsVerticalScrollIndicator = YES;
        _showsHorizontalScrollIndicator = YES;
    }
    return self;
}
- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId {
    NSMutableDictionary *dict = [super op_serializeNodeWithId:nodeId];
    dict[@"type"] = @"scroll";
    return dict;
}
@end

// ---------------------------------------------------------------------------
// UINavigationItem, UIViewController, UINavigationController
// ---------------------------------------------------------------------------
@implementation UINavigationItem
@end

@implementation UIViewController
- (instancetype)init {
    self = [super init];
    if (self) {
        _navigationItem = [[UINavigationItem alloc] init];
    }
    return self;
}
- (void)loadView {
    _view = [[UIView alloc] initWithFrame:[UIScreen mainScreen].bounds];
    _view.backgroundColor = [UIColor systemBackgroundColor];
}
- (void)viewDidLoad {}
- (void)viewWillAppear:(BOOL)animated { (void)animated; }
- (void)viewDidAppear:(BOOL)animated { (void)animated; }
- (BOOL)shouldAutorotate { return YES; }
- (void)setNeedsStatusBarAppearanceUpdate {}
- (void)setNeedsUpdateOfHomeIndicatorAutoHidden {}
- (void)setNeedsUpdateOfScreenEdgesDeferringSystemGestures {}
+ (void)attemptRotationToDeviceOrientation {}
- (void)presentViewController:(UIViewController *)viewControllerToPresent animated:(BOOL)flag completion:(void (^ _Nullable)(void))completion {
    (void)viewControllerToPresent; (void)flag;
    if (completion) completion();
}
- (void)dismissViewControllerAnimated:(BOOL)flag completion:(void (^ _Nullable)(void))completion {
    (void)flag;
    if (completion) completion();
}
- (nullable UIView *)viewIfLoaded { return _view; }
- (UIView *)view {
    if (!_view) {
        [self loadView];
        if (!_didLoad) {
            _didLoad = YES;
            [self viewDidLoad];
        }
    }
    return _view;
}
- (void)setView:(UIView *)view {
    _view = view;
}
@end

@interface UINavigationController : UIViewController {
    NSMutableArray<UIViewController *> *_stack;
}
@property (nonatomic, readonly, copy) NSArray<UIViewController *> *viewControllers;
@property (nonatomic, readonly, nullable) UIViewController *topViewController;
- (instancetype)initWithRootViewController:(UIViewController *)rootViewController;
- (void)pushViewController:(UIViewController *)viewController animated:(BOOL)animated;
@end

@implementation UINavigationController
- (instancetype)initWithRootViewController:(UIViewController *)rootViewController {
    self = [super init];
    if (self) {
        _stack = [NSMutableArray array];
        if (rootViewController) [_stack addObject:rootViewController];
    }
    return self;
}
- (NSArray<UIViewController *> *)viewControllers { return [_stack copy]; }
- (nullable UIViewController *)topViewController { return [_stack lastObject]; }
- (void)pushViewController:(UIViewController *)viewController animated:(BOOL)animated {
    (void)animated;
    if (viewController) [_stack addObject:viewController];
}
- (void)loadView {
    [super loadView];
    UIViewController *top = [self topViewController];
    if (top) {
        UIView *topView = top.view;
        [self.view addSubview:topView];
    }
}
@end

// ---------------------------------------------------------------------------
// UIApplication & UIWindow
// ---------------------------------------------------------------------------
// On real iOS, +[UIApplication sharedApplication] returns nil BEFORE
// UIApplicationMain() is called. tao's EventLoop::run asserts this.
static UIApplication * _Nullable gSharedApplication = nil;

@implementation UIApplication
+ (nullable instancetype)sharedApplication {
    return gSharedApplication;
}
+ (void)op_setSharedApplication:(nullable UIApplication *)app {
    gSharedApplication = app;
}
- (instancetype)init {
    self = [super init];
    if (self) {
        _windows = [NSMutableArray array];
    }
    return self;
}
- (NSArray<UIWindow *> *)windows { return [_windows copy]; }
- (CGRect)statusBarFrame {
    const OpenPeachDeviceConfig *cfg = op_getDeviceConfig();
    return CGRectMake(0, 0, cfg->width, cfg->safeAreaTop);
}
- (NSInteger)applicationState { return 0; } // UIApplicationStateActive
- (BOOL)supportsMultipleScenes { return NO; }
- (NSSet *)connectedScenes { return [NSSet set]; }
- (void)openURL:(NSURL *)url options:(NSDictionary *)options completionHandler:(void (^ _Nullable)(BOOL success))completion {
    (void)url; (void)options;
    if (completion) completion(NO);
}
- (void)registerForRemoteNotifications {}
- (void)op_registerWindow:(UIWindow *)window makeKey:(BOOL)makeKey {
    if (!window) return;
    if (![_windows containsObject:window]) {
        [_windows addObject:window];
    }
    if (makeKey || !_keyWindow) {
        _keyWindow = window;
    }
}
@end

@implementation UIWindow
- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (self) {
        _screen = [UIScreen mainScreen];
        [[UIApplication sharedApplication] op_registerWindow:self makeKey:NO];
    }
    return self;
}
- (BOOL)isKeyWindow {
    return [UIApplication sharedApplication].keyWindow == self;
}
- (nullable NSWindow *)op_nsWindow {
    return _nsWindow;
}
- (BOOL)op_hasNativeHostView {
    return _hasNativeHostView;
}
- (void)setRootViewController:(nullable UIViewController *)rootViewController {
    _rootViewController = rootViewController;
    if (_rootViewController) {
        UIView *rv = _rootViewController.view;
        if (rv && rv.superview != self) {
            [self addSubview:rv];
        }
        [self op_attachNativeSubviewsFromView:self];
    }
}
- (void)op_ensureAppKitWindowAndShow {
    op_ensureNSApplicationInitialized();
    const OpenPeachDeviceConfig *cfg = op_getDeviceConfig();
    CGFloat w = self.bounds.size.width > 0 ? self.bounds.size.width : cfg->width;
    CGFloat h = self.bounds.size.height > 0 ? self.bounds.size.height : cfg->height;
    if (!_nsWindow) {
        NSRect contentRect = NSMakeRect(120, 120, w, h);
        NSWindowStyleMask style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;
        _nsWindow = [[OpenPeachNSWindow alloc] initWithContentRect:contentRect
                                                         styleMask:style
                                                           backing:NSBackingStoreBuffered
                                                             defer:NO];
        NSString *appName = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"CFBundleDisplayName"]
            ?: [[NSBundle mainBundle] objectForInfoDictionaryKey:@"CFBundleName"]
            ?: @"OpenPeach";
        [_nsWindow setTitle:appName];
        [_nsWindow setReleasedWhenClosed:NO];
        [_nsWindow setBackgroundColor:[NSColor windowBackgroundColor]];
        [_nsWindow setContentSize:NSMakeSize(w, h)];
        [_nsWindow center];
    }
    [_nsWindow makeKeyAndOrderFront:nil];
    [[NSApplication sharedApplication] activateIgnoringOtherApps:YES];
}
- (void)op_attachNativeSubviewsFromView:(UIView *)rootView {
    if (!rootView) return;
    for (id child in rootView.subviews) {
        if ([child isKindOfClass:[NSView class]]) {
            _hasNativeHostView = YES;
            NSView *nsChild = (NSView *)child;
            [self op_ensureAppKitWindowAndShow];
            NSView *contentView = _nsWindow.contentView;
            if (contentView && nsChild.superview != contentView) {
                nsChild.frame = contentView.bounds;
                nsChild.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
                [contentView addSubview:nsChild];
            }
            if ([nsChild isKindOfClass:[WKWebView class]]) {
                WKWebView *wv = (WKWebView *)nsChild;
                op_configureWebViewForDevice(wv);
                op_notifyCaptureHostWebViewAttached(wv);
            }
        } else if ([child isKindOfClass:[UIView class]]) {
            [self op_attachNativeSubviewsFromView:(UIView *)child];
        }
    }
}
- (void)becomeKeyWindow {}
- (void)resignKeyWindow {}
- (void)makeKeyAndVisible {
    self.hidden = NO;
    [[UIApplication sharedApplication] op_registerWindow:self makeKey:YES];
    if (self.rootViewController) {
        UIView *rootView = self.rootViewController.view;
        if (rootView && rootView.superview != self) {
            [self addSubview:rootView];
        }
        [self.rootViewController viewWillAppear:NO];
        [self.rootViewController viewDidAppear:NO];
    }
    [self op_attachNativeSubviewsFromView:self];
    if (op_isGuiModeEnabled() || _hasNativeHostView) {
        [self op_ensureAppKitWindowAndShow];
    }
    [self becomeKeyWindow];
}
- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId {
    NSMutableDictionary *dict = [super op_serializeNodeWithId:nodeId];
    dict[@"type"] = @"window";
    if (self.rootViewController.title) {
        dict[@"title"] = self.rootViewController.title;
    } else if (self.rootViewController.navigationItem.title) {
        dict[@"title"] = self.rootViewController.navigationItem.title;
    }
    return dict;
}
@end

void op_windowAttachNativeSubviews(id win, UIView *rootView) {
    if ([win isKindOfClass:[UIWindow class]]) {
        [(UIWindow *)win op_attachNativeSubviewsFromView:rootView];
    }
}

// ---------------------------------------------------------------------------
// Extended UIKit & SafariServices Classes for Real-World iOS Apps
// ---------------------------------------------------------------------------
@interface UISceneSession : NSObject
@property (nonatomic, readonly, copy) NSString *role;
@end
@implementation UISceneSession
- (NSString *)role { return UIWindowSceneSessionRoleApplication; }
@end

@interface UISceneConfiguration : NSObject
@property (nonatomic, copy, nullable) NSString *name;
@property (nonatomic, copy, readonly) NSString *role;
@property (nonatomic, strong, nullable) Class delegateClass;
+ (instancetype)configurationWithName:(nullable NSString *)name sessionRole:(NSString *)sessionRole;
@end
@implementation UISceneConfiguration
+ (instancetype)configurationWithName:(nullable NSString *)name sessionRole:(NSString *)sessionRole {
    UISceneConfiguration *cfg = [[self alloc] init];
    cfg->_name = [name copy];
    cfg->_role = [sessionRole copy] ?: UIWindowSceneSessionRoleApplication;
    return cfg;
}
@end

@interface UIScene : UIResponder
@property (nonatomic, strong, nullable) id delegate;
@property (nonatomic, readonly) NSInteger activationState;
@property (nonatomic, readonly, strong) UISceneSession *session;
@end
@implementation UIScene
- (instancetype)init {
    self = [super init];
    if (self) { _session = [[UISceneSession alloc] init]; }
    return self;
}
- (NSInteger)activationState { return 0; }
@end

@interface UIWindowScene : UIScene
@property (nonatomic, readonly, copy) NSArray<UIWindow *> *windows;
@property (nonatomic, readonly, strong) UIScreen *screen;
@end
@implementation UIWindowScene
- (NSArray<UIWindow *> *)windows { return [UIApplication sharedApplication].windows ?: @[]; }
- (UIScreen *)screen { return [UIScreen mainScreen]; }
@end

@interface UIDevice : NSObject
@property (nonatomic, readonly, copy) NSString *name;
@property (nonatomic, readonly, copy) NSString *model;
@property (nonatomic, readonly, copy) NSString *systemName;
@property (nonatomic, readonly, copy) NSString *systemVersion;
@property (nonatomic, readonly) NSInteger userInterfaceIdiom;
+ (instancetype)currentDevice;
@end
@implementation UIDevice
+ (instancetype)currentDevice {
    static UIDevice *dev = nil;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ dev = [[UIDevice alloc] init]; });
    return dev;
}
- (NSString *)name { return @"OpenPeach Virtual iPhone"; }
- (NSString *)model { return @"iPhone"; }
- (NSString *)systemName { return @"iOS"; }
- (NSString *)systemVersion { return @"18.0"; }
- (NSInteger)userInterfaceIdiom { return 0; }
@end

@interface UIPasteboard : NSObject
@property (nonatomic, copy, nullable) NSString *string;
+ (instancetype)generalPasteboard;
- (void)setItems:(NSArray<NSDictionary<NSString *, id> *> *)items options:(NSDictionary<NSString *, id> *)options;
@end
@implementation UIPasteboard
+ (instancetype)generalPasteboard {
    static UIPasteboard *pb = nil;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ pb = [[UIPasteboard alloc] init]; });
    return pb;
}
- (void)setItems:(NSArray<NSDictionary<NSString *, id> *> *)items options:(NSDictionary<NSString *, id> *)options {
    (void)items; (void)options;
}
@end

@interface UIFeedbackGenerator : NSObject
- (void)prepare;
@end
@implementation UIFeedbackGenerator
- (void)prepare {}
@end

@interface UIImpactFeedbackGenerator : UIFeedbackGenerator
- (instancetype)initWithStyle:(NSInteger)style;
- (void)impactOccurred;
- (void)impactOccurredWithIntensity:(CGFloat)intensity;
@end
@implementation UIImpactFeedbackGenerator
- (instancetype)initWithStyle:(NSInteger)style { (void)style; return [super init]; }
- (void)impactOccurred {}
- (void)impactOccurredWithIntensity:(CGFloat)intensity { (void)intensity; }
@end

@interface UINotificationFeedbackGenerator : UIFeedbackGenerator
- (void)notificationOccurred:(NSInteger)notificationType;
@end
@implementation UINotificationFeedbackGenerator
- (void)notificationOccurred:(NSInteger)notificationType { (void)notificationType; }
@end

@interface UISelectionFeedbackGenerator : UIFeedbackGenerator
- (void)selectionChanged;
@end
@implementation UISelectionFeedbackGenerator
- (void)selectionChanged {}
@end

@interface UIBarButtonItem : NSObject
@property (nonatomic, copy, nullable) NSString *title;
@property (nonatomic, weak, nullable) id target;
@property (nonatomic, nullable) SEL action;
- (instancetype)initWithTitle:(nullable NSString *)title style:(NSInteger)style target:(nullable id)target action:(nullable SEL)action;
- (instancetype)initWithBarButtonSystemItem:(NSInteger)systemItem target:(nullable id)target action:(nullable SEL)action;
@end
@implementation UIBarButtonItem
- (instancetype)initWithTitle:(nullable NSString *)title style:(NSInteger)style target:(nullable id)target action:(nullable SEL)action {
    (void)style;
    self = [super init];
    if (self) { _title = [title copy]; _target = target; _action = action; }
    return self;
}
- (instancetype)initWithBarButtonSystemItem:(NSInteger)systemItem target:(nullable id)target action:(nullable SEL)action {
    (void)systemItem;
    return [self initWithTitle:@"" style:0 target:target action:action];
}
@end

@interface UIAlertAction : NSObject
@property (nonatomic, copy, readonly, nullable) NSString *title;
@property (nonatomic, readonly) NSInteger style;
+ (instancetype)actionWithTitle:(nullable NSString *)title style:(NSInteger)style handler:(void (^ _Nullable)(UIAlertAction *action))handler;
@end
@implementation UIAlertAction
- (instancetype)initWithTitle:(nullable NSString *)title style:(NSInteger)style {
    self = [super init];
    if (self) { _title = [title copy]; _style = style; }
    return self;
}
+ (instancetype)actionWithTitle:(nullable NSString *)title style:(NSInteger)style handler:(void (^ _Nullable)(UIAlertAction *action))handler {
    (void)handler;
    return [[self alloc] initWithTitle:title style:style];
}
@end

@interface UIAlertController : UIViewController {
    NSMutableArray<UIAlertAction *> *_actions;
}
@property (nonatomic, copy, nullable) NSString *message;
@property (nonatomic, readonly) NSInteger preferredStyle;
@property (nonatomic, readonly, copy) NSArray<UIAlertAction *> *actions;
+ (instancetype)alertControllerWithTitle:(nullable NSString *)title message:(nullable NSString *)message preferredStyle:(NSInteger)preferredStyle;
- (void)addAction:(UIAlertAction *)action;
@end
@implementation UIAlertController
- (instancetype)initWithTitle:(nullable NSString *)title message:(nullable NSString *)message preferredStyle:(NSInteger)style {
    self = [super init];
    if (self) { self.title = title; _message = [message copy]; _preferredStyle = style; _actions = [NSMutableArray array]; }
    return self;
}
+ (instancetype)alertControllerWithTitle:(nullable NSString *)title message:(nullable NSString *)message preferredStyle:(NSInteger)preferredStyle {
    return [[self alloc] initWithTitle:title message:message preferredStyle:preferredStyle];
}
- (NSArray<UIAlertAction *> *)actions { return [_actions copy]; }
- (void)addAction:(UIAlertAction *)action { if (action) [_actions addObject:action]; }
@end

@interface UIActivityViewController : UIViewController
- (instancetype)initWithActivityItems:(NSArray *)activityItems applicationActivities:(nullable NSArray *)applicationActivities;
@end
@implementation UIActivityViewController
- (instancetype)initWithActivityItems:(NSArray *)activityItems applicationActivities:(nullable NSArray *)applicationActivities {
    (void)activityItems; (void)applicationActivities;
    return [super init];
}
@end

@interface UIDocumentPickerViewController : UIViewController
@property (nonatomic, weak, nullable) id delegate;
- (instancetype)initForOpeningContentTypes:(NSArray *)contentTypes;
- (instancetype)initForOpeningContentTypes:(NSArray *)contentTypes asCopy:(BOOL)asCopy;
@end
@implementation UIDocumentPickerViewController
- (instancetype)initForOpeningContentTypes:(NSArray *)contentTypes { (void)contentTypes; return [super init]; }
- (instancetype)initForOpeningContentTypes:(NSArray *)contentTypes asCopy:(BOOL)asCopy { (void)contentTypes; (void)asCopy; return [super init]; }
@end

@interface UIImage : NSObject
@property (nonatomic, readonly) CGSize size;
+ (nullable instancetype)imageNamed:(NSString *)name;
+ (nullable instancetype)imageWithData:(NSData *)data;
@end
@implementation UIImage
+ (nullable instancetype)imageNamed:(NSString *)name { (void)name; return [[self alloc] init]; }
+ (nullable instancetype)imageWithData:(NSData *)data { (void)data; return [[self alloc] init]; }
@end

@interface UIImageView : UIView
@property (nonatomic, strong, nullable) UIImage *image;
- (instancetype)initWithImage:(nullable UIImage *)image;
@end
@implementation UIImageView
- (instancetype)initWithImage:(nullable UIImage *)image {
    self = [super initWithFrame:CGRectZero];
    if (self) { _image = image; }
    return self;
}
@end

@interface SFSafariViewController : UIViewController
@property (nonatomic, strong, readonly) NSURL *url;
- (instancetype)initWithURL:(NSURL *)URL;
@end
@implementation SFSafariViewController
- (instancetype)initWithURL:(NSURL *)URL {
    self = [super init];
    if (self) { _url = URL; }
    return self;
}
@end

NS_ASSUME_NONNULL_END
