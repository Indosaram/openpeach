import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_DEVICE_PRESET_ID, resolveDevicePreset } from '../../../core/src/index.ts';
import {
  analyzeMachOForNativeLoader,
  ensureOpenPeachUIKitDylib,
  rewriteAndRunMachOZeroVm,
} from '../macho-runner.ts';

const WORKTREE_ROOT = path.resolve(import.meta.dir, '../../../..');
const WORKTREE_SCRATCH = path.join(WORKTREE_ROOT, '.omo', 'work');
fs.mkdirSync(WORKTREE_SCRATCH, { recursive: true });
const TEST_WORK_ROOT = fs.mkdtempSync(path.join(WORKTREE_SCRATCH, 'native-loader-test-'));
const TEST_DYLIB_DIR = path.join(TEST_WORK_ROOT, 'native');
const EVIDENCE_DIR = path.join(TEST_WORK_ROOT, 'evidence');
const BLACKGEMINI_IPA =
  '/Users/indo/code/project/BlackGemini/src-tauri/gen/apple/build/arm64/BlackGemini.ipa';

afterAll(() => {
  fs.rmSync(TEST_WORK_ROOT, { recursive: true, force: true });
});

function readPngDimensions(pngPath: string): { width: number; height: number } {
  const buf = fs.readFileSync(pngPath);
  expect(Array.from(buf.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
  };
}

function getIosSdkPath(): string {
  const sdk = Bun.spawnSync(['/usr/bin/xcrun', '--sdk', 'iphoneos', '--show-sdk-path'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (sdk.exitCode !== 0) {
    throw new Error(`iPhoneOS SDK unavailable: ${new TextDecoder().decode(sdk.stderr)}`);
  }
  return new TextDecoder().decode(sdk.stdout).trim();
}

function buildIosFixtureIpa(opts: {
  name: string;
  bundleId: string;
  objcSource: string;
  frameworks: string[];
  outIpaPath: string;
}): string {
  const sdkPath = getIosSdkPath();
  const buildTmp = fs.mkdtempSync(path.join(TEST_WORK_ROOT, `build-${opts.name}-`));
  const srcFile = path.join(buildTmp, 'main.m');
  const appDir = path.join(buildTmp, 'Payload', `${opts.name}.app`);
  fs.mkdirSync(appDir, { recursive: true });
  const binPath = path.join(appDir, opts.name);

  fs.writeFileSync(srcFile, opts.objcSource, 'utf-8');

  const fwArgs = opts.frameworks.flatMap((fw) => ['-framework', fw]);
  const compile = Bun.spawnSync(
    [
      '/usr/bin/clang',
      '-fobjc-arc',
      '-arch',
      'arm64',
      '-isysroot',
      sdkPath,
      '-miphoneos-version-min=16.0',
      ...fwArgs,
      '-o',
      binPath,
      srcFile,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  if (compile.exitCode !== 0) {
    throw new Error(`Failed to compile ${opts.name}: ${new TextDecoder().decode(compile.stderr)}`);
  }

  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>${opts.name}</string>
  <key>CFBundleIdentifier</key><string>${opts.bundleId}</string>
  <key>CFBundleName</key><string>${opts.name}</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>CFBundleVersion</key><string>1</string>
</dict>
</plist>`;
  fs.writeFileSync(path.join(appDir, 'Info.plist'), infoPlist, 'utf-8');

  fs.mkdirSync(path.dirname(opts.outIpaPath), { recursive: true });
  if (fs.existsSync(opts.outIpaPath)) fs.unlinkSync(opts.outIpaPath);

  const zip = Bun.spawnSync(['/usr/bin/zip', '-qr', opts.outIpaPath, 'Payload'], {
    cwd: buildTmp,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  fs.rmSync(buildTmp, { recursive: true, force: true });
  if (zip.exitCode !== 0) {
    throw new Error(`Failed to zip ${opts.name}.ipa: ${new TextDecoder().decode(zip.stderr)}`);
  }
  return opts.outIpaPath;
}

describe('Zero-Xcode ARM64 Mach-O Native Loader + libOpenPeachUIKit.dylib', () => {
  test('builds libOpenPeachUIKit.dylib inside the worktree (never ~/.openpeach) with UIKit symbols', async () => {
    const sharedOpenPeachDir = path.join(os.homedir(), '.openpeach');
    expect(TEST_DYLIB_DIR.startsWith(sharedOpenPeachDir)).toBe(false);
    expect(TEST_DYLIB_DIR.startsWith(WORKTREE_ROOT)).toBe(true);

    const dylibPath = await ensureOpenPeachUIKitDylib(TEST_DYLIB_DIR);
    expect(fs.existsSync(dylibPath)).toBe(true);
    expect(dylibPath.startsWith(TEST_DYLIB_DIR)).toBe(true);

    const nm = Bun.spawnSync(['/usr/bin/nm', '-gU', dylibPath], { stdout: 'pipe', stderr: 'pipe' });
    const symbols = new TextDecoder().decode(nm.stdout);
    expect(symbols).toContain('_UIApplicationMain');
    expect(symbols).toContain('_OBJC_CLASS_$_UIWindow');
    expect(symbols).toContain('_OBJC_CLASS_$_UILabel');
    expect(symbols).toContain('_OBJC_CLASS_$_UIButton');
    expect(symbols).toContain('_OBJC_CLASS_$_UITextField');
  }, 30000);

  test('rewrites arm64-apple-ios UIKitDemo.ipa, passes resolved device preset + isolated HOME under workDir, and emits SceneTree + Skia PNG', async () => {
    const preset = resolveDevicePreset(DEFAULT_DEVICE_PRESET_ID);
    const ipaPath = buildIosFixtureIpa({
      name: 'UIKitDemo',
      bundleId: 'dev.openpeach.uikitdemo',
      frameworks: ['Foundation', 'CoreGraphics', 'UIKit'],
      outIpaPath: path.join(EVIDENCE_DIR, 'UIKitDemo.ipa'),
      objcSource: `
#import <UIKit/UIKit.h>
#include <stdio.h>
#include <stdlib.h>

@interface DemoViewController : UIViewController
@end

@implementation DemoViewController
- (void)viewDidLoad {
    [super viewDidLoad];
    self.title = @"OpenPeach Native Zero-VM";
    self.view.backgroundColor = [UIColor systemBackgroundColor];

    UIView *header = [[UIView alloc] initWithFrame:CGRectMake(0, 0, 393, 110)];
    header.backgroundColor = [UIColor systemBlueColor];
    header.accessibilityIdentifier = @"hero_header";
    [self.view addSubview:header];

    UILabel *titleLabel = [[UILabel alloc] initWithFrame:CGRectMake(20, 52, 353, 36)];
    titleLabel.text = @"OpenPeach Native UIKit";
    titleLabel.textColor = [UIColor whiteColor];
    titleLabel.font = [UIFont boldSystemFontOfSize:24.0];
    titleLabel.accessibilityIdentifier = @"title_label";
    [header addSubview:titleLabel];

    UITextField *input = [[UITextField alloc] initWithFrame:CGRectMake(20, 184, 353, 46)];
    input.placeholder = @"Enter command or query...";
    input.text = @"Zero-VM Mach-O OK";
    input.accessibilityIdentifier = @"query_input";
    [self.view addSubview:input];

    UIButton *primaryBtn = [UIButton buttonWithType:UIButtonTypeSystem];
    primaryBtn.frame = CGRectMake(20, 250, 353, 50);
    primaryBtn.backgroundColor = [UIColor systemGreenColor];
    [primaryBtn setTitle:@"Run Native Action" forState:UIControlStateNormal];
    [primaryBtn setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    primaryBtn.accessibilityIdentifier = @"primary_button";
    [self.view addSubview:primaryBtn];
}
@end

@interface AppDelegate : UIResponder <UIApplicationDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation AppDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application; (void)launchOptions;
    const char *homeEnv = getenv("HOME");
    const char *cfHomeEnv = getenv("CFFIXED_USER_HOME");
    printf("__HOME__=%s\\n", homeEnv ? homeEnv : "");
    printf("__CFFIXED_USER_HOME__=%s\\n", cfHomeEnv ? cfHomeEnv : "");

    CGRect sb = [UIScreen mainScreen].bounds;
    CGFloat sc = [UIScreen mainScreen].scale;
    CGFloat tsc = [UITraitCollection currentTraitCollection].displayScale;
    self.window = [[UIWindow alloc] initWithFrame:sb];
    self.window.backgroundColor = [UIColor whiteColor];
    DemoViewController *vc = [[DemoViewController alloc] init];
    self.window.rootViewController = vc;
    [self.window makeKeyAndVisible];
    UIEdgeInsets wsa = self.window.safeAreaInsets;
    UIEdgeInsets vsa = vc.view.safeAreaInsets;
    printf("__DEVICE__=%.1f,%.1f,%.2f,%.2f,%.1f,%.1f,%.1f,%.1f,%.1f,%.1f\\n",
           sb.size.width, sb.size.height, sc, tsc,
           wsa.top, wsa.bottom, wsa.left, wsa.right,
           vsa.top, vsa.bottom);
    fflush(stdout);
    return YES;
}
@end

int main(int argc, char * argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([AppDelegate class]));
    }
}
`,
    });

    const compat = await analyzeMachOForNativeLoader(ipaPath);
    expect(compat.arch).toBe('arm64');
    expect(compat.platform).toBe('IOS');
    expect(compat.encrypted).toBe(false);
    expect(compat.canRunZeroVm).toBe(true);
    expect(compat.supportedFrameworks).toContain('UIKit');
    expect(compat.unsupportedFrameworks).toEqual([]);

    const workDir = path.join(EVIDENCE_DIR, 'run-workdir');
    const sceneOutPath = path.join(EVIDENCE_DIR, 'scene.json');
    const screenshotOutPath = path.join(EVIDENCE_DIR, 'screenshot.png');

    const result = await rewriteAndRunMachOZeroVm({
      ipaOrBinaryPath: ipaPath,
      dylibOutDir: TEST_DYLIB_DIR,
      workDir,
      sceneOutPath,
      screenshotOutPath,
    });

    expect(result.success).toBe(true);
    expect(result.zeroVm).toBe(true);
    expect(result.beforePlatform).toBe('IOS');
    expect(result.afterPlatform).toBe('MACOS');
    expect(result.exitCode).toBe(0);
    expect(result.scene).not.toBeNull();
    expect(result.scene?.viewport.width).toBe(preset.width);
    expect(result.scene?.viewport.height).toBe(preset.height);
    expect(result.scene?.viewport.scale).toBe(preset.scale);
    expect(result.scene?.viewport.safeArea).toEqual(preset.safeArea);

    // Verify default HOME and CFFIXED_USER_HOME are isolated under workDir
    const expectedHome = path.join(workDir, 'home');
    expect(result.stdout).toContain(`__HOME__=${expectedHome}`);
    expect(result.stdout).toContain(`__CFFIXED_USER_HOME__=${expectedHome}`);
    expect(expectedHome).not.toBe(os.homedir());

    // Verify UIScreen, UITraitCollection, UIWindow.safeAreaInsets and UIView.safeAreaInsets
    const expectedDeviceLine = `__DEVICE__=${preset.width.toFixed(1)},${preset.height.toFixed(1)},${preset.scale.toFixed(2)},${preset.scale.toFixed(2)},${preset.safeArea.top.toFixed(1)},${preset.safeArea.bottom.toFixed(1)},${preset.safeArea.left.toFixed(1)},${preset.safeArea.right.toFixed(1)},${preset.safeArea.top.toFixed(1)},${preset.safeArea.bottom.toFixed(1)}`;
    expect(result.stdout).toContain(expectedDeviceLine);

    expect(fs.existsSync(sceneOutPath)).toBe(true);
    expect(fs.existsSync(screenshotOutPath)).toBe(true);
    expect(result.screenshotBytes).toBeGreaterThan(2000);

    // Verify shim fails fast with a clear message when device env vars are absent
    const missingEnvRun = Bun.spawnSync([result.rewrittenBinaryPath], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: expectedHome,
        CFFIXED_USER_HOME: expectedHome,
        DYLD_LIBRARY_PATH: TEST_DYLIB_DIR,
      },
    });
    const missingStderr = new TextDecoder().decode(missingEnvRun.stderr);
    expect(missingEnvRun.exitCode).toBe(2);
    expect(missingStderr).toContain('FATAL: Missing or invalid required device preset environment variable');
    expect(missingStderr).toContain('OPENPEACH_DEVICE_WIDTH');
    expect(missingStderr).toContain('OPENPEACH_DEVICE_SCALE');
    expect(missingStderr).toContain('OPENPEACH_SAFE_AREA_TOP');
  }, 30000);

  test('regression: pre-UIApplicationMain sharedApplication is nil, .app bundle satisfies UNUserNotificationCenter, and readiness capture outputs exact preset pixel size', async () => {
    const ipadPreset = resolveDevicePreset('ipad-pro-11');
    const ipaPath = buildIosFixtureIpa({
      name: 'TaoCompat',
      bundleId: 'dev.openpeach.taocompat',
      frameworks: ['Foundation', 'CoreGraphics', 'UIKit', 'WebKit', 'UserNotifications'],
      outIpaPath: path.join(EVIDENCE_DIR, 'TaoCompat.ipa'),
      objcSource: `
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <UserNotifications/UserNotifications.h>
#include <stdio.h>
#include <stdlib.h>

@interface TaoCompatDelegate : UIResponder <UIApplicationDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation TaoCompatDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)launchOptions;
    if (application == nil || [UIApplication sharedApplication] == nil) {
        fprintf(stderr, "FAIL: sharedApplication nil inside didFinishLaunching\\n");
        exit(11);
    }
    if ([application supportsMultipleScenes]) {
        fprintf(stderr, "FAIL: supportsMultipleScenes should be NO\\n");
        exit(12);
    }
    if ([[UIScreen screens] count] < 1) {
        fprintf(stderr, "FAIL: UIScreen.screens empty\\n");
        exit(13);
    }
    WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
    [cfg setValue:@YES forKey:@"allowsInlineMediaPlayback"];

    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    UIViewController *vc = [[UIViewController alloc] init];
    UIView *root = [[UIView alloc] initWithFrame:[UIScreen mainScreen].bounds];
    vc.view = root;
    self.window.rootViewController = vc;

    WKWebView *wv = [[WKWebView alloc] initWithFrame:root.bounds configuration:cfg];
    [wv setOpaque:NO];
    [wv setBackgroundColor:[UIColor systemBackgroundColor]];
    wv.scrollView.bounces = NO;
    [wv loadHTMLString:@"<html><body style='margin:0;background:#111;color:#fff;font-size:48px;padding:40px'><h1>TaoCompat OK</h1><div style='width:200px;height:120px;background:#0a84ff'></div></body></html>" baseURL:nil];
    [root addSubview:wv];
    [self.window makeKeyAndVisible];
    return YES;
}
@end

int main(int argc, char * argv[]) {
    @autoreleasepool {
        if ([UIApplication sharedApplication] != nil) {
            fprintf(stderr, "FAIL: sharedApplication was non-nil before UIApplicationMain\\n");
            return 10;
        }
        UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
        if (center == nil) {
            fprintf(stderr, "FAIL: currentNotificationCenter returned nil\\n");
            return 14;
        }
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([TaoCompatDelegate class]));
    }
}
`,
    });

    const capturePng = path.join(EVIDENCE_DIR, 'taocompat-window.png');
    const result = await rewriteAndRunMachOZeroVm({
      ipaOrBinaryPath: ipaPath,
      dylibOutDir: TEST_DYLIB_DIR,
      workDir: path.join(EVIDENCE_DIR, 'taocompat-workdir'),
      device: 'ipad-pro-11',
      captureWindowPngPath: capturePng,
      timeoutMs: 15000,
    });

    expect(result.success).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.rewrittenBinaryPath).toContain('TaoCompat.app/Contents/MacOS/TaoCompat');
    expect(result.scene).not.toBeNull();
    expect(JSON.stringify(result.scene)).toContain('WKWebView');
    expect(fs.existsSync(capturePng)).toBe(true);
    expect(result.screenshotBytes).toBeGreaterThan(2000);

    const dims = readPngDimensions(capturePng);
    expect(dims.width).toBe(ipadPreset.physicalWidth);
    expect(dims.height).toBe(ipadPreset.physicalHeight);
  }, 30000);

  test('readiness capture fails with success:false and clear reason when bounded timeout expires on blank page', async () => {
    const ipaPath = buildIosFixtureIpa({
      name: 'BlankTimeout',
      bundleId: 'dev.openpeach.blanktimeout',
      frameworks: ['Foundation', 'CoreGraphics', 'UIKit', 'WebKit'],
      outIpaPath: path.join(EVIDENCE_DIR, 'BlankTimeout.ipa'),
      objcSource: `
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

@interface BlankDelegate : UIResponder <UIApplicationDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation BlankDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application; (void)launchOptions;
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    UIViewController *vc = [[UIViewController alloc] init];
    UIView *root = [[UIView alloc] initWithFrame:[UIScreen mainScreen].bounds];
    vc.view = root;
    self.window.rootViewController = vc;

    WKWebView *wv = [[WKWebView alloc] initWithFrame:root.bounds configuration:[[WKWebViewConfiguration alloc] init]];
    [wv loadHTMLString:@"<html><body style='margin:0;background:#ffffff'></body></html>" baseURL:nil];
    [root addSubview:wv];
    [self.window makeKeyAndVisible];
    return YES;
}
@end

int main(int argc, char * argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([BlankDelegate class]));
    }
}
`,
    });

    const capturePng = path.join(EVIDENCE_DIR, 'blank-timeout.png');
    const result = await rewriteAndRunMachOZeroVm({
      ipaOrBinaryPath: ipaPath,
      dylibOutDir: TEST_DYLIB_DIR,
      workDir: path.join(EVIDENCE_DIR, 'blank-workdir'),
      captureWindowPngPath: capturePng,
      captureTimeoutMs: 600,
      timeoutMs: 10000,
    });

    expect(result.success).toBe(false);
    expect(result.exitCode).not.toBe(0);
    expect(result.error).not.toBeNull();
    expect(result.error ?? '').toContain('Timed out');
    expect(fs.existsSync(capturePng)).toBe(false);
  }, 20000);

  test('resolves all linked frameworks on real production BlackGemini.ipa with zero missing frameworks', async () => {
    if (!fs.existsSync(BLACKGEMINI_IPA)) {
      console.warn(
        `[native-loader] BlackGemini.ipa not found at ${BLACKGEMINI_IPA}; skipping external IPA framework analysis check.`,
      );
      return;
    }

    const report = await analyzeMachOForNativeLoader(BLACKGEMINI_IPA);
    expect(report.arch).toBe('arm64');
    expect(report.platform).toBe('IOS');
    expect(report.encrypted).toBe(false);
    expect(report.canRunZeroVm).toBe(true);
    expect(report.unsupportedFrameworks).toEqual([]);
    expect(report.supportedFrameworks).toContain('UIKit');
    expect(report.supportedFrameworks).toContain('WebKit');
    expect(report.supportedFrameworks).toContain('SafariServices');
  });

  test('launches real BlackGemini.ipa Zero-VM with default isolation and captures exact preset pixel PNG on readiness signal', async () => {
    if (!fs.existsSync(BLACKGEMINI_IPA)) {
      console.warn(
        `[native-loader] BlackGemini.ipa not found at ${BLACKGEMINI_IPA}; skipping external IPA Zero-VM launch check.`,
      );
      return;
    }

    const defaultPreset = resolveDevicePreset(DEFAULT_DEVICE_PRESET_ID);
    const workDir = path.join(EVIDENCE_DIR, 'bg-workdir');
    const capturePng = path.join(EVIDENCE_DIR, 'blackgemini-test-window.png');

    const result = await rewriteAndRunMachOZeroVm({
      ipaOrBinaryPath: BLACKGEMINI_IPA,
      dylibOutDir: TEST_DYLIB_DIR,
      workDir,
      captureWindowPngPath: capturePng,
      timeoutMs: 25000,
    });

    expect(result.success).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.beforePlatform).toBe('IOS');
    expect(result.afterPlatform).toBe('MACOS');
    expect(result.rewrittenBinaryPath).toContain('BlackGemini.app/Contents/MacOS/BlackGemini');
    expect(result.scene).not.toBeNull();
    expect(result.scene?.viewport.width).toBe(defaultPreset.width);
    expect(result.scene?.viewport.height).toBe(defaultPreset.height);
    expect(result.scene?.viewport.scale).toBe(defaultPreset.scale);
    const sceneJson = JSON.stringify(result.scene);
    expect(sceneJson).toContain('TaoUIWindow');
    expect(sceneJson).toContain('WryWebView');
    expect(fs.existsSync(capturePng)).toBe(true);
    expect(result.screenshotBytes).toBeGreaterThan(50000);
    const dims = readPngDimensions(capturePng);
    expect(dims.width).toBe(defaultPreset.physicalWidth);
    expect(dims.height).toBe(defaultPreset.physicalHeight);
  }, 35000);
});
