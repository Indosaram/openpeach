// Clean-Room OpenPeach UIKit Runtime Shim for Zero-VM macOS ARM64 Execution
// Exports real Objective-C UIKit classes & UIApplicationMain entry point.
// Traverses the live UIWindow / UIViewController / UIView hierarchy and emits
// structured OpenPeach SceneTree JSON to OPENPEACH_SCENE_OUT and stdout.

#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <objc/runtime.h>
#import <objc/message.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>

NS_ASSUME_NONNULL_BEGIN

// Forward declarations
@class UIApplication;
@class UIWindow;
@class UIViewController;

// ---------------------------------------------------------------------------
// Exported UIKit Notification & UserInfo Constants
// ---------------------------------------------------------------------------
#define OP_EXPORT extern "C" __attribute__((visibility("default")))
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

// ---------------------------------------------------------------------------
// UIColor
// ---------------------------------------------------------------------------
@interface UIColor : NSObject
@property (nonatomic, readonly) CGFloat red;
@property (nonatomic, readonly) CGFloat green;
@property (nonatomic, readonly) CGFloat blue;
@property (nonatomic, readonly) CGFloat alpha;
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
- (NSString *)op_hexString;
@end

@implementation UIColor
- (instancetype)initWithRed:(CGFloat)r green:(CGFloat)g blue:(CGFloat)b alpha:(CGFloat)a {
    self = [super init];
    if (self) { _red = r; _green = g; _blue = b; _alpha = a; }
    return self;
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
// UIScreen
// ---------------------------------------------------------------------------
@interface UIScreen : NSObject
@property (nonatomic, readonly) CGRect bounds;
@property (nonatomic, readonly) CGFloat scale;
+ (instancetype)mainScreen;
@end

@implementation UIScreen
+ (instancetype)mainScreen {
    static UIScreen *shared = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        shared = [[UIScreen alloc] init];
    });
    return shared;
}
- (instancetype)init {
    self = [super init];
    if (self) {
        _bounds = CGRectMake(0, 0, 393, 852);
        _scale = 3.0;
    }
    return self;
}
@end

// ---------------------------------------------------------------------------
// UIResponder
// ---------------------------------------------------------------------------
@interface UIResponder : NSObject
- (nullable UIResponder *)nextResponder;
@end

@implementation UIResponder
- (nullable UIResponder *)nextResponder { return nil; }
@end

// ---------------------------------------------------------------------------
// UIView
// ---------------------------------------------------------------------------
@interface UIView : UIResponder {
@protected
    NSMutableArray<UIView *> *_mutableSubviews;
}
@property (nonatomic) CGRect frame;
@property (nonatomic) CGRect bounds;
@property (nonatomic, strong, nullable) UIColor *backgroundColor;
@property (nonatomic) CGFloat alpha;
@property (nonatomic, getter=isHidden) BOOL hidden;
@property (nonatomic, readonly, copy) NSArray<UIView *> *subviews;
@property (nonatomic, weak, nullable) UIView *superview;
@property (nonatomic) NSInteger tag;
@property (nonatomic, copy, nullable) NSString *accessibilityIdentifier;
@property (nonatomic, copy, nullable) NSString *accessibilityLabel;
@property (nonatomic, getter=isUserInteractionEnabled) BOOL userInteractionEnabled;
@property (nonatomic) BOOL clipsToBounds;
@property (nonatomic) BOOL translatesAutoresizingMaskIntoConstraints;
- (instancetype)initWithFrame:(CGRect)frame;
- (void)addSubview:(UIView *)view;
- (void)removeFromSuperview;
- (void)layoutSubviews;
- (void)sizeToFit;
- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId;
@end

@implementation UIView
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
- (NSArray<UIView *> *)subviews {
    return [_mutableSubviews copy];
}
- (void)addSubview:(UIView *)view {
    if (!view) return;
    if (view.superview) {
        [view removeFromSuperview];
    }
    view.superview = self;
    [_mutableSubviews addObject:view];
}
- (void)removeFromSuperview {
    if (_superview) {
        [_superview->_mutableSubviews removeObject:self];
        _superview = nil;
    }
}
- (void)layoutSubviews {}
- (void)sizeToFit {}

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
@property (nonatomic) NSInteger axis; // 0 = horizontal, 1 = vertical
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
@interface UIScrollView : UIView
@property (nonatomic) CGSize contentSize;
@property (nonatomic) CGPoint contentOffset;
@property (nonatomic, getter=isScrollEnabled) BOOL scrollEnabled;
@end

@implementation UIScrollView
- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (self) { _scrollEnabled = YES; }
    return self;
}
- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId {
    NSMutableDictionary *dict = [super op_serializeNodeWithId:nodeId];
    dict[@"type"] = @"scroll";
    return dict;
}
@end

// ---------------------------------------------------------------------------
// UINavigationItem & UIViewController & UINavigationController
// ---------------------------------------------------------------------------
@interface UINavigationItem : NSObject
@property (nonatomic, copy, nullable) NSString *title;
@end
@implementation UINavigationItem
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
@interface UIApplication : UIResponder {
    NSMutableArray<UIWindow *> *_windows;
}
@property (nonatomic, strong, nullable) id delegate;
@property (nonatomic, readonly, copy) NSArray<UIWindow *> *windows;
@property (nonatomic, weak, nullable) UIWindow *keyWindow;
+ (instancetype)sharedApplication;
- (void)op_registerWindow:(UIWindow *)window makeKey:(BOOL)makeKey;
@end

@interface UIWindow : UIView
@property (nonatomic, strong, nullable) UIViewController *rootViewController;
@property (nonatomic, readonly, getter=isKeyWindow) BOOL keyWindow;
- (void)makeKeyAndVisible;
@end

static UIApplication *gSharedApplication = nil;

@implementation UIApplication
+ (instancetype)sharedApplication {
    if (!gSharedApplication) {
        gSharedApplication = [[UIApplication alloc] init];
    }
    return gSharedApplication;
}
- (instancetype)init {
    self = [super init];
    if (self) {
        _windows = [NSMutableArray array];
    }
    return self;
}
- (NSArray<UIWindow *> *)windows { return [_windows copy]; }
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
        [[UIApplication sharedApplication] op_registerWindow:self makeKey:NO];
    }
    return self;
}
- (BOOL)isKeyWindow {
    return [UIApplication sharedApplication].keyWindow == self;
}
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

// ---------------------------------------------------------------------------
// Extended UIKit & SafariServices Classes for Real-World iOS Apps
// ---------------------------------------------------------------------------
@interface UIScene : UIResponder
@property (nonatomic, strong, nullable) id delegate;
@property (nonatomic, readonly) NSInteger activationState;
@end
@implementation UIScene
- (NSInteger)activationState { return 0; }
@end

@interface UIWindowScene : UIScene
@property (nonatomic, readonly, copy) NSArray<UIWindow *> *windows;
@property (nonatomic, readonly, strong) UIScreen *screen;
@end
@implementation UIWindowScene
- (NSArray<UIWindow *> *)windows { return [UIApplication sharedApplication].windows; }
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

// ---------------------------------------------------------------------------
// Recursive Tree Serialization
// ---------------------------------------------------------------------------
static NSDictionary *op_serializeTree(UIView *view, NSInteger *counter) {
    NSString *nodeId = [NSString stringWithFormat:@"uikit_%ld", (long)(*counter)++];
    NSMutableDictionary *node = [view op_serializeNodeWithId:nodeId];
    NSMutableArray *children = [NSMutableArray array];
    for (UIView *child in view.subviews) {
        [children addObject:op_serializeTree(child, counter)];
    }
    node[@"children"] = children;
    return node;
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
    @autoreleasepool {
        Class appClass = principalClassName ? NSClassFromString(principalClassName) : [UIApplication class];
        if (!appClass) appClass = [UIApplication class];
        if (!gSharedApplication) {
            gSharedApplication = [[appClass alloc] init];
        }
        UIApplication *app = gSharedApplication;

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

        UIWindow *targetWindow = app.keyWindow ?: [app.windows firstObject];
        if (!targetWindow && delegate && [delegate respondsToSelector:NSSelectorFromString(@"window")]) {
            targetWindow = ((UIWindow * (*)(id, SEL))objc_msgSend)(delegate, NSSelectorFromString(@"window"));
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
        CGRect screenBounds = [UIScreen mainScreen].bounds;

        NSDictionary *payload = @{
            @"runtime": @"openpeach-uikit-native",
            @"zeroVm": @YES,
            @"delegateClass": delegateClassName ?: @"",
            @"viewport": @{
                @"width": @(screenBounds.size.width),
                @"height": @(screenBounds.size.height),
                @"scale": @([UIScreen mainScreen].scale),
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
        } else {
            fprintf(stderr, "[OpenPeachUIKit] Failed to serialize scene: %s\n", [[err localizedDescription] UTF8String]);
            return 1;
        }
    }
    return 0;
}

NS_ASSUME_NONNULL_END
