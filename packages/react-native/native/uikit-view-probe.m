// In-simulator UIKit view probe. Injected into a running app, it writes the key window's view
// tree (frames in window points, safe-area insets, layer/label/image details), every UITabBar's
// appearance and the SF Symbol outline of each tab icon (same extraction as
// sf-symbol-extract.swift) to <app data container>/tmp/probe.txt.
//
//   xcrun -sdk iphonesimulator clang -arch arm64 -mios-simulator-version-min=17.0 -dynamiclib \
//     -fobjc-arc -framework UIKit -framework CoreGraphics uikit-view-probe.m -o /tmp/probe.dylib
//   codesign -s - -f /tmp/probe.dylib
//   SIMCTL_CHILD_DYLD_INSERT_LIBRARIES=/tmp/probe.dylib xcrun simctl launch <udid> <bundle id>
//
// OP_PROBE_DELAY (seconds, default 8) sets when the dump runs. IOS_FLOATING_TAB_BAR_MEASUREMENTS
// (packages/core/src/device-presets.ts) and TAB_BAR_SF_SYMBOL_GLYPHS (src/bridges/sf-symbol-glyphs.ts)
// come from its output for the real StickerSmash build.
#import <UIKit/UIKit.h>
#import <objc/runtime.h>

static NSMutableString *gOut;

static NSString *colorStr(UIColor *c) {
  if (!c) return @"nil";
  CGFloat r = 0, g = 0, b = 0, a = 0;
  UIColor *resolved = [c resolvedColorWithTraitCollection:UITraitCollection.currentTraitCollection];
  if (![resolved getRed:&r green:&g blue:&b alpha:&a]) return resolved.description;
  return [NSString stringWithFormat:@"rgba(%.4f,%.4f,%.4f,%.4f)", r, g, b, a];
}

static NSString *insetsStr(UIEdgeInsets i) {
  return [NSString stringWithFormat:@"{%.3f,%.3f,%.3f,%.3f}", i.top, i.left, i.bottom, i.right];
}

static void dumpView(UIView *v, UIWindow *w, int depth) {
  CGRect f = [v convertRect:v.bounds toView:w];
  NSMutableString *line = [NSMutableString stringWithFormat:@"%*s%@ frame={%.3f,%.3f,%.3f,%.3f} safe=%@",
    depth * 2, "", NSStringFromClass(v.class), f.origin.x, f.origin.y, f.size.width, f.size.height,
    insetsStr(v.safeAreaInsets)];
  if ([NSStringFromClass(v.class) hasPrefix:@"RNCSafeAreaView"]) {
    // react-native-safe-area-context's description reports the insets committed to Yoga.
    NSRange r = [v.description rangeOfString:@"appliedRNCSafeAreaInsets = "];
    if (r.location != NSNotFound) [line appendFormat:@" applied=%@", [v.description substringFromIndex:NSMaxRange(r)]];
  }
  // Fabric's RCTViewComponentView keeps the committed Yoga result in _layoutMetrics
  // (facebook::react::LayoutMetrics: Rect frame, EdgeInsets contentInsets {left, top, right, bottom}, ...).
  Ivar lm = class_getInstanceVariable(v.class, "_layoutMetrics");
  if (lm) {
    const double *m = (const double *)((const char *)(__bridge const void *)v + ivar_getOffset(lm));
    [line appendFormat:@" yoga={frame=%.3f,%.3f,%.3f,%.3f padding(l,t,r,b)=%.3f,%.3f,%.3f,%.3f}",
      m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7]];
  }
  if (v.hidden) [line appendString:@" hidden"];
  if (v.alpha < 1) [line appendFormat:@" alpha=%.3f", v.alpha];
  if (v.backgroundColor) [line appendFormat:@" bg=%@", colorStr(v.backgroundColor)];
  if (v.layer.cornerRadius > 0) [line appendFormat:@" radius=%.3f curve=%@", v.layer.cornerRadius, v.layer.cornerCurve];
  if (v.layer.borderWidth > 0) [line appendFormat:@" border=%.3f", v.layer.borderWidth];
  if (v.layer.filters.count) [line appendFormat:@" filters=%@", [[v.layer.filters valueForKey:@"name"] componentsJoinedByString:@"|"]];
  if (v.layer.compositingFilter) [line appendFormat:@" compositing=%@", v.layer.compositingFilter];
  if (v.accessibilityIdentifier.length) [line appendFormat:@" axid=%@", v.accessibilityIdentifier];
  if ([v isKindOfClass:UILabel.class]) {
    UILabel *l = (UILabel *)v;
    NSDictionary *traits = [l.font.fontDescriptor objectForKey:UIFontDescriptorTraitsAttribute];
    [line appendFormat:@" text=\"%@\" font=%@ size=%.3f weight=%@ color=%@ align=%ld",
      l.text, l.font.fontName, l.font.pointSize, traits[UIFontWeightTrait], colorStr(l.textColor), (long)l.textAlignment];
  }
  if ([v isKindOfClass:UIImageView.class]) {
    UIImageView *iv = (UIImageView *)v;
    [line appendFormat:@" image=%@ imgSize={%.3f,%.3f} tint=%@ mode=%ld symbolCfg=%@",
      iv.image.accessibilityIdentifier ?: @"?", iv.image.size.width, iv.image.size.height,
      colorStr(iv.tintColor), (long)iv.contentMode, iv.image.symbolConfiguration.description];
  }
  if ([v isKindOfClass:UIVisualEffectView.class]) {
    [line appendFormat:@" effect=%@", ((UIVisualEffectView *)v).effect.description];
  }
  [gOut appendFormat:@"%@\n", line];
  for (UIView *s in v.subviews) dumpView(s, w, depth + 1);
}

static void dumpControllers(UIViewController *vc, int depth) {
  [gOut appendFormat:@"%*sVC %@ view=%@ safe=%@ additional=%@\n", depth * 2, "", NSStringFromClass(vc.class),
    NSStringFromCGRect(vc.view.frame), insetsStr(vc.view.safeAreaInsets), insetsStr(vc.additionalSafeAreaInsets)];
  for (UIViewController *c in vc.childViewControllers) dumpControllers(c, depth + 1);
  if (vc.presentedViewController && vc.presentedViewController.presentingViewController == vc)
    dumpControllers(vc.presentedViewController, depth + 1);
}

static void snapshot(UIView *v, NSString *name) {
  UIGraphicsImageRendererFormat *fmt = [UIGraphicsImageRendererFormat preferredFormat];
  fmt.scale = v.window.screen.scale;
  UIGraphicsImageRenderer *r = [[UIGraphicsImageRenderer alloc] initWithBounds:v.bounds format:fmt];
  NSData *png = [r PNGDataWithActions:^(UIGraphicsImageRendererContext *ctx) {
    [v drawViewHierarchyInRect:v.bounds afterScreenUpdates:YES];
  }];
  [png writeToFile:[NSTemporaryDirectory() stringByAppendingPathComponent:name] atomically:YES];
}

// Same outline extraction as packages/react-native/native/sf-symbol-extract.swift, for the exact
// UIImage a view shows: glyph path in the image's point space plus the image/view geometry.
static void dumpSymbolGlyphs(UIView *v, UIWindow *w) {
  if ([v isKindOfClass:UIImageView.class] && ((UIImageView *)v).image.isSymbolImage) {
    UIImageView *iv = (UIImageView *)v;
    UIImage *img = iv.image;
    NSObject *content = [img valueForKey:@"content"];
    NSObject *glyph = [content valueForKey:@"vectorGlyph"];
    CGPathRef path = (__bridge CGPathRef)[glyph performSelector:NSSelectorFromString(@"CGPath")];
    CGRect align = [[glyph valueForKey:@"alignmentRect"] CGRectValue];
    NSString *name = [glyph valueForKey:@"name"];
    CGFloat px = img.scale;
    CGRect bbox = CGPathGetPathBoundingBox(path);
    CGFloat dx = align.origin.x * px;
    CGFloat dy = img.size.height * px - align.origin.y * px - CGRectGetMaxY(bbox);
    NSMutableString *d = [NSMutableString string];
    CGPathApplyWithBlock(path, ^(const CGPathElement *el) {
      CGPoint *p = el->points;
      NSString *(^pt)(CGPoint) = ^NSString *(CGPoint q) {
        return [NSString stringWithFormat:@"%.4f %.4f", (q.x + dx) / px, (q.y + dy) / px];
      };
      switch (el->type) {
        case kCGPathElementMoveToPoint: [d appendFormat:@"M%@", pt(p[0])]; break;
        case kCGPathElementAddLineToPoint: [d appendFormat:@"L%@", pt(p[0])]; break;
        case kCGPathElementAddQuadCurveToPoint: [d appendFormat:@"Q%@ %@", pt(p[0]), pt(p[1])]; break;
        case kCGPathElementAddCurveToPoint: [d appendFormat:@"C%@ %@ %@", pt(p[0]), pt(p[1]), pt(p[2])]; break;
        case kCGPathElementCloseSubpath: [d appendString:@"Z"]; break;
      }
    });
    CGRect f = [iv convertRect:iv.bounds toView:w];
    UIEdgeInsets ai = img.alignmentRectInsets;
    [gOut appendFormat:@"GLYPH name=%@ view={%.4f,%.4f,%.4f,%.4f} image={%.4f,%.4f} alignInsets={%.4f,%.4f,%.4f,%.4f} baseline=%.4f mode=%ld tint=%@ d=%@\n",
      name, f.origin.x, f.origin.y, f.size.width, f.size.height, img.size.width, img.size.height,
      ai.top, ai.left, ai.bottom, ai.right, img.baselineOffsetFromBottom, (long)iv.contentMode, colorStr(iv.tintColor), d];
  }
  for (UIView *s in v.subviews) dumpSymbolGlyphs(s, w);
}

static void findTabBars(UIView *v, NSMutableArray *out) {
  if ([v isKindOfClass:UITabBar.class]) [out addObject:v];
  for (UIView *s in v.subviews) findTabBars(s, out);
}

static void runProbe(void) {
  gOut = [NSMutableString string];
  UIWindow *key = nil;
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:UIWindowScene.class]) continue;
    for (UIWindow *w in ((UIWindowScene *)scene).windows) {
      [gOut appendFormat:@"WINDOW %@ frame=%@ safe=%@ key=%d level=%.1f\n", NSStringFromClass(w.class),
        NSStringFromCGRect(w.frame), insetsStr(w.safeAreaInsets), w.isKeyWindow, w.windowLevel];
      if (w.isKeyWindow) key = w;
    }
  }
  if (!key) { [gOut appendString:@"NO KEY WINDOW\n"]; }
  else {
    dumpControllers(key.rootViewController, 0);
    dumpView(key, key, 0);
    NSMutableArray *bars = [NSMutableArray array];
    findTabBars(key, bars);
    for (NSUInteger i = 0; i < bars.count; i++) {
      UITabBar *bar = bars[i];
      UITabBarAppearance *ap = bar.standardAppearance;
      [gOut appendFormat:@"TABBAR %lu frame=%@ items=%lu tint=%@ unselTint=%@ bgEffect=%@ bgColor=%@ shadow=%@\n",
        (unsigned long)i, NSStringFromCGRect([bar convertRect:bar.bounds toView:key]), (unsigned long)bar.items.count,
        colorStr(bar.tintColor), colorStr(bar.unselectedItemTintColor), ap.backgroundEffect.description,
        colorStr(ap.backgroundColor), colorStr(ap.shadowColor)];
      UITabBarItemStateAppearance *n = ap.stackedLayoutAppearance.normal, *s = ap.stackedLayoutAppearance.selected;
      [gOut appendFormat:@"TABBAR_ITEM_APPEARANCE normal title=%@ icon=%@ / selected title=%@ icon=%@\n",
        n.titleTextAttributes, colorStr(n.iconColor), s.titleTextAttributes, colorStr(s.iconColor)];
      snapshot(bar, [NSString stringWithFormat:@"tabbar-%lu.png", (unsigned long)i]);
      dumpSymbolGlyphs(bar, key);
    }
    snapshot(key, @"window.png");
  }
  [gOut writeToFile:[NSTemporaryDirectory() stringByAppendingPathComponent:@"probe.txt"]
         atomically:YES encoding:NSUTF8StringEncoding error:nil];
}

__attribute__((constructor)) static void probeInit(void) {
  double delay = getenv("OP_PROBE_DELAY") ? atof(getenv("OP_PROBE_DELAY")) : 8.0;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    runProbe();
  });
}
