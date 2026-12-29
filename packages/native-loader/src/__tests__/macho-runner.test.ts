import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_DEVICE_PRESET_ID,
  encodeRgbaToPng,
  resolveDevicePreset,
} from '../../../core/src/index.ts';
import { decodePngToRgba } from '../../../qa/src/simctl-oracle.ts';
import {
  analyzeMachOForNativeLoader,
  compositeIOSStatusBarOnPng,
  detectStatusBarStyleFromRgba,
  ensureOpenPeachUIKitDylib,
  rewriteAndRunMachOZeroVm,
} from '../macho-runner.ts';
import {
  IOS_WKWEBVIEW_IDENTITY_PROVENANCE,
  resolveWebDeviceIdentity,
} from '../web-device-identity.ts';

const WORKTREE_ROOT = path.resolve(import.meta.dir, '../../../..');
const WORKTREE_SCRATCH = path.join(WORKTREE_ROOT, '.omo', 'work');
fs.mkdirSync(WORKTREE_SCRATCH, { recursive: true });
const TEST_WORK_ROOT = fs.mkdtempSync(path.join(WORKTREE_SCRATCH, 'native-loader-test-'));
const TEST_DYLIB_DIR = path.join(WORKTREE_SCRATCH, 'native-loader-test-dylib');
const EVIDENCE_DIR = path.join(TEST_WORK_ROOT, 'evidence');
const BLACKGEMINI_IPA =
  '/Users/indo/code/project/BlackGemini/src-tauri/gen/apple/build/arm64/BlackGemini.ipa';
const DETERMINISTIC_TEST_STATUS_BAR = {
  time: '9:41',
  batteryLevel: 100,
  charging: true,
  wifiBars: 3,
  cellularBars: 4,
} as const;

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
  }, 90000);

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
      statusBar: DETERMINISTIC_TEST_STATUS_BAR,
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
      statusBar: DETERMINISTIC_TEST_STATUS_BAR,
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

  test('regression: CSS env(safe-area-inset-*) matches DevicePreset in main frame, iframe, after rotation, and touch hit-testing aligns with drawn pixels', async () => {
    const preset = resolveDevicePreset('iphone-17-pro');
    const fixtureDir = path.join(EVIDENCE_DIR, 'safearea-reg-fixture');
    fs.mkdirSync(fixtureDir, { recursive: true });

    const externalCssPath = path.join(fixtureDir, 'ext.css');
    fs.writeFileSync(
      externalCssPath,
      `.ext-box { padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }\n`,
      'utf-8',
    );

    const childHtmlPath = path.join(fixtureDir, 'child.html');
    fs.writeFileSync(
      childHtmlPath,
      `<!doctype html><html><head><style>:root{--t:env(safe-area-inset-top);--r:env(safe-area-inset-right);--b:env(safe-area-inset-bottom);--l:env(safe-area-inset-left);}</style></head><body>child<script>
        function send() {
          const cs = getComputedStyle(document.documentElement);
          window.parent.postMessage({ __childSa: {
            top: cs.getPropertyValue('--t').trim(),
            right: cs.getPropertyValue('--r').trim(),
            bottom: cs.getPropertyValue('--b').trim(),
            left: cs.getPropertyValue('--l').trim()
          }}, '*');
        }
        window.addEventListener('message', (e) => {
          if (e.data && (e.data.__openpeachSafeArea || e.data.__queryChildSa)) {
            setTimeout(send, 0);
          }
        });
        window.addEventListener('load', () => setTimeout(send, 0));
      </script></body></html>`,
      'utf-8',
    );

    const mainHtmlPath = path.join(fixtureDir, 'index.html');
    fs.writeFileSync(
      mainHtmlPath,
      `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <link rel="stylesheet" href="ext.css">
  <style>
    :root {
      --sa-t: env(safe-area-inset-top);
      --sa-r: env(safe-area-inset-right);
      --sa-b: env(safe-area-inset-bottom);
      --sa-l: env(safe-area-inset-left);
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: 100%; height: 100%; background: #101218; overflow: hidden; }
    #top-bar { position: fixed; top: 0; left: 0; right: 0; padding-top: env(safe-area-inset-top); background: #1c1c1e; }
    #top-btn { display: block; width: 100%; height: 44px; background: #0a84ff; border: 0; }
    #bottom-bar { position: fixed; bottom: 0; left: 0; right: 0; padding-bottom: env(safe-area-inset-bottom); background: #1c1c1e; }
    #bottom-btn { display: block; width: 100%; height: 50px; background: #30d158; border: 0; }
    #child { position: fixed; top: 200px; left: 10px; width: 120px; height: 60px; border: 0; }
  </style>
</head>
<body>
  <div id="top-bar"><button id="top-btn">Top</button></div>
  <div id="ext" class="ext-box"></div>
  <div id="inline" style="padding-top: calc(env(safe-area-inset-top) + 10px);"></div>
  <iframe id="child" src="child.html"></iframe>
  <div id="bottom-bar"><button id="bottom-btn">Bottom</button></div>
  <script>
    window.__clicks = [];
    window.__lastChildSa = null;
    window.addEventListener('message', (e) => {
      if (e.data && e.data.__childSa) window.__lastChildSa = e.data.__childSa;
    });
    document.getElementById('top-btn').addEventListener('click', () => window.__clicks.push('top-btn'));
    document.getElementById('bottom-btn').addEventListener('click', () => window.__clicks.push('bottom-btn'));
    window.__collectState = function() {
      const rs = getComputedStyle(document.documentElement);
      const ext = getComputedStyle(document.getElementById('ext'));
      const inl = getComputedStyle(document.getElementById('inline'));
      const topBtn = document.getElementById('top-btn');
      const bottomBtn = document.getElementById('bottom-btn');
      const topRect = topBtn.getBoundingClientRect();
      const bottomRect = bottomBtn.getBoundingClientRect();
      const topHit = document.elementFromPoint(topRect.x + topRect.width / 2, topRect.y + topRect.height / 2);
      const bottomHit = document.elementFromPoint(bottomRect.x + bottomRect.width / 2, bottomRect.y + bottomRect.height / 2);
      if (topHit) topHit.click();
      if (bottomHit) bottomHit.click();
      return {
        main: {
          top: rs.getPropertyValue('--sa-t').trim(),
          right: rs.getPropertyValue('--sa-r').trim(),
          bottom: rs.getPropertyValue('--sa-b').trim(),
          left: rs.getPropertyValue('--sa-l').trim(),
        },
        extPadding: {
          top: ext.paddingTop,
          right: ext.paddingRight,
          bottom: ext.paddingBottom,
          left: ext.paddingLeft,
        },
        inlinePaddingTop: inl.paddingTop,
        child: window.__lastChildSa,
        topBtnRect: { x: topRect.x, y: topRect.y, width: topRect.width, height: topRect.height },
        bottomBtnRect: { x: bottomRect.x, y: bottomRect.y, width: bottomRect.width, height: bottomRect.height },
        topHitId: topHit ? topHit.id : null,
        bottomHitId: bottomHit ? bottomHit.id : null,
        clicks: window.__clicks.slice(),
      };
    };
  </script>
</body>
</html>`,
      'utf-8',
    );

    const reportPath = path.join(fixtureDir, 'report.json');
    const ipaPath = buildIosFixtureIpa({
      name: 'SafeAreaReg',
      bundleId: 'dev.openpeach.safeareareg',
      frameworks: ['Foundation', 'CoreGraphics', 'UIKit', 'WebKit'],
      outIpaPath: path.join(EVIDENCE_DIR, 'SafeAreaReg.ipa'),
      objcSource: `
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

@interface SafeAreaRegDelegate : UIResponder <UIApplicationDelegate, WKNavigationDelegate>
@property (strong, nonatomic) UIWindow *window;
@property (strong, nonatomic) WKWebView *webView;
@end

@implementation SafeAreaRegDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application; (void)launchOptions;
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    UIViewController *vc = [[UIViewController alloc] init];
    UIView *root = [[UIView alloc] initWithFrame:[UIScreen mainScreen].bounds];
    vc.view = root;
    self.window.rootViewController = vc;

    WKWebView *wv = [[WKWebView alloc] initWithFrame:root.bounds configuration:[[WKWebViewConfiguration alloc] init]];
    wv.navigationDelegate = self;
    self.webView = wv;
    NSURL *url = [NSURL fileURLWithPath:@${JSON.stringify(mainHtmlPath)}];
    [wv loadFileURL:url allowingReadAccessToURL:[url URLByDeletingLastPathComponent]];
    [root addSubview:wv];
    [self.window makeKeyAndVisible];
    return YES;
}
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    (void)navigation;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(250 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
        [webView evaluateJavaScript:@"JSON.stringify(window.__collectState())" completionHandler:^(id portraitRes, NSError *err1) {
            if (!portraitRes || err1) exit(21);
            NSString *portraitJson = [portraitRes description];
            // Rotate WKWebView to landscape (height x width) and verify updated env() values in main & child frames
            CGRect f = webView.frame;
            webView.frame = CGRectMake(0, 0, f.size.height, f.size.width);
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(250 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
                [webView evaluateJavaScript:@"JSON.stringify(window.__collectState())" completionHandler:^(id landRes, NSError *err2) {
                    if (!landRes || err2) exit(22);
                    NSString *combined = [NSString stringWithFormat:@"{\\"portrait\\":%@,\\"landscape\\":%@}", portraitJson, [landRes description]];
                    [combined writeToFile:@${JSON.stringify(reportPath)} atomically:YES encoding:NSUTF8StringEncoding error:nil];
                    exit(0);
                }];
            });
        }];
    });
}
@end

int main(int argc, char *argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([SafeAreaRegDelegate class]));
    }
}
`,
    });

    const result = await rewriteAndRunMachOZeroVm({
      ipaOrBinaryPath: ipaPath,
      dylibOutDir: TEST_DYLIB_DIR,
      workDir: path.join(EVIDENCE_DIR, 'safearea-reg-workdir'),
      device: 'iphone-17-pro',
      guiMode: true,
      timeoutMs: 20000,
    });

    expect(result.exitCode).toBe(0);
    expect(fs.existsSync(reportPath)).toBe(true);
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf-8')) as {
      portrait: {
        main: { top: string; right: string; bottom: string; left: string };
        extPadding: { top: string; right: string; bottom: string; left: string };
        inlinePaddingTop: string;
        child: { top: string; right: string; bottom: string; left: string };
        topBtnRect: { x: number; y: number; width: number; height: number };
        bottomBtnRect: { x: number; y: number; width: number; height: number };
        topHitId: string;
        bottomHitId: string;
        clicks: string[];
      };
      landscape: {
        main: { top: string; right: string; bottom: string; left: string };
        extPadding: { top: string; right: string; bottom: string; left: string };
        child: { top: string; right: string; bottom: string; left: string };
      };
    };

    // Portrait main frame, external stylesheet, inline calc(), and child iframe
    expect(report.portrait.main).toEqual({
      top: `${preset.safeArea.top}px`,
      right: `${preset.safeArea.right}px`,
      bottom: `${preset.safeArea.bottom}px`,
      left: `${preset.safeArea.left}px`,
    });
    expect(report.portrait.extPadding).toEqual({
      top: `${preset.safeArea.top}px`,
      right: `${preset.safeArea.right}px`,
      bottom: `${preset.safeArea.bottom}px`,
      left: `${preset.safeArea.left}px`,
    });
    expect(report.portrait.inlinePaddingTop).toBe(`${preset.safeArea.top + 10}px`);
    expect(report.portrait.child).toEqual({
      top: `${preset.safeArea.top}px`,
      right: `${preset.safeArea.right}px`,
      bottom: `${preset.safeArea.bottom}px`,
      left: `${preset.safeArea.left}px`,
    });

    // Hit-testing matches drawn geometry
    expect(report.portrait.topBtnRect.y).toBe(preset.safeArea.top);
    expect(report.portrait.bottomBtnRect.y).toBe(preset.height - preset.safeArea.bottom - 50);
    expect(report.portrait.topHitId).toBe('top-btn');
    expect(report.portrait.bottomHitId).toBe('bottom-btn');
    expect(report.portrait.clicks).toEqual(['top-btn', 'bottom-btn']);

    // Landscape after rotation (both main frame, external stylesheet, and child iframe)
    expect(report.landscape.main).toEqual({
      top: `${preset.safeAreaLandscape.top}px`,
      right: `${preset.safeAreaLandscape.right}px`,
      bottom: `${preset.safeAreaLandscape.bottom}px`,
      left: `${preset.safeAreaLandscape.left}px`,
    });
    expect(report.landscape.extPadding).toEqual({
      top: `${preset.safeAreaLandscape.top}px`,
      right: `${preset.safeAreaLandscape.right}px`,
      bottom: `${preset.safeAreaLandscape.bottom}px`,
      left: `${preset.safeAreaLandscape.left}px`,
    });
    expect(report.landscape.child).toEqual({
      top: `${preset.safeAreaLandscape.top}px`,
      right: `${preset.safeAreaLandscape.right}px`,
      bottom: `${preset.safeAreaLandscape.bottom}px`,
      left: `${preset.safeAreaLandscape.left}px`,
    });
  }, 30000);

  test('REVIEW4 item 1: web device identity matches iOS 27.2 WKWebView for active preset in main frame and iframe before page scripts', async () => {
    const iphonePreset = resolveDevicePreset('iphone-17-pro');
    const iphone12ProPreset = resolveDevicePreset('iphone-12-pro');
    const ipadPreset = resolveDevicePreset('ipad-pro-11');
    const iphoneId = resolveWebDeviceIdentity(iphonePreset);
    const iphone12ProId = resolveWebDeviceIdentity(iphone12ProPreset);
    const ipadId = resolveWebDeviceIdentity(ipadPreset);

    expect(IOS_WKWEBVIEW_IDENTITY_PROVENANCE.runtime).toBe('com.apple.CoreSimulator.SimRuntime.iOS-27-2');
    expect(IOS_WKWEBVIEW_IDENTITY_PROVENANCE.iphone12Pro.modelIdentifier).toBe('iPhone13,3');
    expect(iphoneId.platform).toBe('iPhone');
    expect(iphone12ProId.platform).toBe('iPhone');
    expect(ipadId.platform).toBe('iPad');
    expect(iphoneId.maxTouchPoints).toBe(5);
    expect(iphone12ProId.maxTouchPoints).toBe(5);
    expect(ipadId.maxTouchPoints).toBe(5);

    const fixtureDir = path.join(EVIDENCE_DIR, 'web-identity-fixture');
    fs.mkdirSync(fixtureDir, { recursive: true });

    const probeSnippet = `
      function __probeIdentity() {
        const mm = (q) => ({ q, m: window.matchMedia(q).matches });
        return {
          userAgent: navigator.userAgent,
          appVersion: navigator.appVersion,
          platform: navigator.platform,
          vendor: navigator.vendor,
          maxTouchPoints: navigator.maxTouchPoints,
          hasOntouchstart: 'ontouchstart' in window,
          isMacRegex: /Mac|Macintosh/i.test(navigator.platform || navigator.userAgent),
          mmPointerCoarse: mm('(pointer: coarse)').m,
          mmPointerFine: mm('(pointer: fine)').m,
          mmPointerNone: mm('(pointer: none)').m,
          mmAnyPointerCoarse: mm('(any-pointer: coarse)').m,
          mmAnyPointerFine: mm('(any-pointer: fine)').m,
          mmHoverNone: mm('(hover: none)').m,
          mmHoverHover: mm('(hover: hover)').m,
          mmAnyHoverNone: mm('(any-hover: none)').m,
          mmAnyHoverHover: mm('(any-hover: hover)').m,
        };
      }
    `;

    fs.writeFileSync(
      path.join(fixtureDir, 'child.html'),
      `<!doctype html><html><head><script>
        ${probeSnippet}
        window.__earlyChild = __probeIdentity();
        window.addEventListener('load', () => {
          window.parent.postMessage({ __childId: window.__earlyChild }, '*');
        });
      </script></head><body>child</body></html>`,
      'utf-8',
    );

    const mainHtmlPath = path.join(fixtureDir, 'index.html');
    fs.writeFileSync(
      mainHtmlPath,
      `<!doctype html><html><head>
      <script>
        ${probeSnippet}
        window.__earlyMain = __probeIdentity();
        window.__childId = null;
        window.addEventListener('message', (e) => {
          if (e.data && e.data.__childId) window.__childId = e.data.__childId;
        });
      </script>
      <style>
        #css-probe { --pc: 0; --pf: 0; --hn: 0; --hh: 0; }
        @media (pointer: coarse) { #css-probe { --pc: 1; } }
        @media (pointer: fine) { #css-probe { --pf: 1; } }
        @media (hover: none) { #css-probe { --hn: 1; } }
        @media (hover: hover) { #css-probe { --hh: 1; } }
      </style>
      </head><body>
        <div id="css-probe"></div>
        <iframe id="child" src="child.html"></iframe>
        <script>
          window.__collectIdentity = function() {
            const cs = getComputedStyle(document.getElementById('css-probe'));
            return {
              main: window.__earlyMain,
              child: window.__childId,
              cssMedia: {
                pointerCoarse: cs.getPropertyValue('--pc').trim(),
                pointerFine: cs.getPropertyValue('--pf').trim(),
                hoverNone: cs.getPropertyValue('--hn').trim(),
                hoverHover: cs.getPropertyValue('--hh').trim(),
              },
            };
          };
        </script>
      </body></html>`,
      'utf-8',
    );

    const reportPath = path.join(fixtureDir, 'identity-report.json');
    const ipaPath = buildIosFixtureIpa({
      name: 'WebIdentityReg',
      bundleId: 'dev.openpeach.webidentityreg',
      frameworks: ['Foundation', 'CoreGraphics', 'UIKit', 'WebKit'],
      outIpaPath: path.join(EVIDENCE_DIR, 'WebIdentityReg.ipa'),
      objcSource: `
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

@interface IdRegDelegate : UIResponder <UIApplicationDelegate, WKNavigationDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation IdRegDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application; (void)launchOptions;
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    UIViewController *vc = [[UIViewController alloc] init];
    UIView *root = [[UIView alloc] initWithFrame:[UIScreen mainScreen].bounds];
    vc.view = root;
    self.window.rootViewController = vc;
    WKWebView *wv = [[WKWebView alloc] initWithFrame:root.bounds configuration:[[WKWebViewConfiguration alloc] init]];
    wv.navigationDelegate = self;
    NSURL *url = [NSURL fileURLWithPath:@${JSON.stringify(mainHtmlPath)}];
    [wv loadFileURL:url allowingReadAccessToURL:[url URLByDeletingLastPathComponent]];
    [root addSubview:wv];
    [self.window makeKeyAndVisible];
    return YES;
}
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    (void)navigation;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(300 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
        [webView evaluateJavaScript:@"JSON.stringify(window.__collectIdentity())" completionHandler:^(id res, NSError *err) {
            if (!res || err) exit(31);
            [[res description] writeToFile:@${JSON.stringify(reportPath)} atomically:YES encoding:NSUTF8StringEncoding error:nil];
            exit(0);
        }];
    });
}
@end

int main(int argc, char *argv[]) {
    @autoreleasepool { return UIApplicationMain(argc, argv, nil, NSStringFromClass([IdRegDelegate class])); }
}
`,
    });

    interface IdentityProbe {
      userAgent: string;
      appVersion: string;
      platform: string;
      vendor: string;
      maxTouchPoints: number;
      hasOntouchstart: boolean;
      isMacRegex: boolean;
      mmPointerCoarse: boolean;
      mmPointerFine: boolean;
      mmPointerNone: boolean;
      mmAnyPointerCoarse: boolean;
      mmAnyPointerFine: boolean;
      mmHoverNone: boolean;
      mmHoverHover: boolean;
      mmAnyHoverNone: boolean;
      mmAnyHoverHover: boolean;
    }

    for (const [deviceId, expected] of [
      ['iphone-17-pro', iphoneId],
      ['iphone-12-pro', iphone12ProId],
      ['ipad-pro-11', ipadId],
    ] as const) {
      if (fs.existsSync(reportPath)) fs.unlinkSync(reportPath);
      const res = await rewriteAndRunMachOZeroVm({
        ipaOrBinaryPath: ipaPath,
        dylibOutDir: TEST_DYLIB_DIR,
        workDir: path.join(EVIDENCE_DIR, `web-id-${deviceId}`),
        device: deviceId,
        guiMode: true,
        timeoutMs: 30000,
      });
      expect(res.exitCode).toBe(0);
      const data = JSON.parse(fs.readFileSync(reportPath, 'utf-8')) as {
        main: IdentityProbe;
        child: IdentityProbe;
        cssMedia: { pointerCoarse: string; pointerFine: string; hoverNone: string; hoverHover: string };
      };
      for (const frame of [data.main, data.child]) {
        expect(frame.userAgent).toBe(expected.userAgent);
        expect(frame.platform).toBe(expected.platform);
        expect(frame.vendor).toBe(expected.vendor);
        expect(frame.maxTouchPoints).toBe(expected.maxTouchPoints);
        expect(frame.hasOntouchstart).toBe(expected.hasTouch);
        expect(frame.isMacRegex).toBe(false);
        expect(frame.mmPointerCoarse).toBe(true);
        expect(frame.mmPointerFine).toBe(false);
        expect(frame.mmPointerNone).toBe(false);
        expect(frame.mmAnyPointerCoarse).toBe(true);
        expect(frame.mmAnyPointerFine).toBe(false);
        expect(frame.mmHoverNone).toBe(true);
        expect(frame.mmHoverHover).toBe(false);
        expect(frame.mmAnyHoverNone).toBe(true);
        expect(frame.mmAnyHoverHover).toBe(false);
      }
      expect(data.cssMedia).toEqual({
        pointerCoarse: '1',
        pointerFine: '0',
        hoverNone: '1',
        hoverHover: '0',
      });
    }
  }, 60000);

  test('REVIEW4 item 2: CSS env() covers late styles, inline styles, adoptedStyleSheets, open/closed/declarative shadow roots, linked/@import CSS, max()/calc(), fallbacks, and non-cover pages', async () => {
    const preset = resolveDevicePreset('iphone-17-pro');
    const fixtureDir = path.join(EVIDENCE_DIR, 'css-env-cases');
    fs.mkdirSync(fixtureDir, { recursive: true });

    fs.writeFileSync(
      path.join(fixtureDir, 'imported.css'),
      `.imp-box { padding-top: env(safe-area-inset-top); }\n`,
      'utf-8',
    );
    fs.writeFileSync(
      path.join(fixtureDir, 'linked.css'),
      `@import url("imported.css");\n.link-box { padding-bottom: env(safe-area-inset-bottom); }\n`,
      'utf-8',
    );

    const coverHtmlPath = path.join(fixtureDir, 'cover.html');
    fs.writeFileSync(
      coverHtmlPath,
      `<!doctype html><html><head>
      <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
      <link rel="stylesheet" href="linked.css">
      <style>
        .calc-box { padding-top: calc(env(safe-area-inset-top) + 12px); }
        .max-box { padding-top: max(16px, env(safe-area-inset-top)); padding-bottom: max(calc(env(safe-area-inset-bottom) + 8px), 20px); }
        .fb-known { padding-top: env(safe-area-inset-top, 20px); }
        .fb-unknown { padding-top: env(x-nonexistent-inset, 20px); }
      </style>
      </head><body>
        <div id="link-el" class="link-box"></div>
        <div id="imp-el" class="imp-box"></div>
        <div id="calc-el" class="calc-box"></div>
        <div id="max-el" class="max-box"></div>
        <div id="fb-known" class="fb-known"></div>
        <div id="fb-unknown" class="fb-unknown"></div>
        <div id="inl-static" style="padding-top: env(safe-area-inset-top)"></div>
        <div id="inl-setattr"></div>
        <div id="inl-setprop"></div>
        <div id="inl-csstext"></div>
        <div id="inl-camel"></div>
        <div id="late-style-el" class="late-style"></div>
        <div id="insert-rule-el" class="ins-rule"></div>
        <div id="adopted-sync-el" class="adopted-sync"></div>
        <div id="adopted-async-el" class="adopted-async"></div>
        <div id="shadow-open-host"></div>
        <div id="shadow-closed-host"></div>
        <div id="shadow-decl-host"><template shadowrootmode="open"><style>.decl { padding-top: env(safe-area-inset-top); }</style><div id="decl-inner" class="decl"></div></template></div>
        <script>
          window.__runEdgeCases = async function() {
            // 1. Late <style> and insertRule after load
            const lateStyle = document.createElement('style');
            lateStyle.textContent = '.late-style { padding-top: env(safe-area-inset-top); }';
            document.head.appendChild(lateStyle);
            lateStyle.sheet.insertRule('.ins-rule { padding-bottom: env(safe-area-inset-bottom); }', lateStyle.sheet.cssRules.length);

            // 2. Inline style APIs
            document.getElementById('inl-setattr').setAttribute('style', 'padding-top: env(safe-area-inset-top)');
            document.getElementById('inl-setprop').style.setProperty('padding-top', 'env(safe-area-inset-top)');
            document.getElementById('inl-csstext').style.cssText = 'padding-top: env(safe-area-inset-top)';
            document.getElementById('inl-camel').style.paddingTop = 'env(safe-area-inset-top)';

            // 3. Constructed / adoptedStyleSheets (replaceSync + async replace)
            const sSync = new CSSStyleSheet();
            sSync.replaceSync('.adopted-sync { padding-top: env(safe-area-inset-top); }');
            const sAsync = new CSSStyleSheet();
            await sAsync.replace('.adopted-async { padding-bottom: env(safe-area-inset-bottom); }');
            document.adoptedStyleSheets = [sSync, sAsync];

            // 4. Shadow roots: imperative open & closed
            const openSr = document.getElementById('shadow-open-host').attachShadow({ mode: 'open' });
            openSr.innerHTML = '<style>.so { padding-top: env(safe-area-inset-top); }</style><div id="so-el" class="so"></div>';
            const closedSr = document.getElementById('shadow-closed-host').attachShadow({ mode: 'closed' });
            const csSheet = new CSSStyleSheet();
            csSheet.replaceSync('.sc { padding-bottom: env(safe-area-inset-bottom); }');
            closedSr.adoptedStyleSheets = [csSheet];
            const scDiv = document.createElement('div');
            scDiv.className = 'sc';
            closedSr.appendChild(scDiv);

            // Allow MutationObserver microtasks / rAF to flush
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

            const declSr = document.getElementById('shadow-decl-host').shadowRoot;
            return {
              linkedBottom: getComputedStyle(document.getElementById('link-el')).paddingBottom,
              importedTop: getComputedStyle(document.getElementById('imp-el')).paddingTop,
              calcTop: getComputedStyle(document.getElementById('calc-el')).paddingTop,
              maxTop: getComputedStyle(document.getElementById('max-el')).paddingTop,
              maxBottom: getComputedStyle(document.getElementById('max-el')).paddingBottom,
              fbKnownTop: getComputedStyle(document.getElementById('fb-known')).paddingTop,
              fbUnknownTop: getComputedStyle(document.getElementById('fb-unknown')).paddingTop,
              inlStatic: getComputedStyle(document.getElementById('inl-static')).paddingTop,
              inlSetAttr: getComputedStyle(document.getElementById('inl-setattr')).paddingTop,
              inlSetProp: getComputedStyle(document.getElementById('inl-setprop')).paddingTop,
              inlCssText: getComputedStyle(document.getElementById('inl-csstext')).paddingTop,
              inlCamel: getComputedStyle(document.getElementById('inl-camel')).paddingTop,
              lateStyleTop: getComputedStyle(document.getElementById('late-style-el')).paddingTop,
              insertRuleBottom: getComputedStyle(document.getElementById('insert-rule-el')).paddingBottom,
              adoptedSyncTop: getComputedStyle(document.getElementById('adopted-sync-el')).paddingTop,
              adoptedAsyncBottom: getComputedStyle(document.getElementById('adopted-async-el')).paddingBottom,
              shadowOpenTop: getComputedStyle(openSr.getElementById('so-el')).paddingTop,
              shadowClosedBottom: getComputedStyle(scDiv).paddingBottom,
              shadowDeclTop: declSr ? getComputedStyle(declSr.getElementById('decl-inner')).paddingTop : 'missing',
            };
          };
        </script>
      </body></html>`,
      'utf-8',
    );

    const noCoverHtmlPath = path.join(fixtureDir, 'nocover.html');
    fs.writeFileSync(
      noCoverHtmlPath,
      `<!doctype html><html><head>
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <style>
        #nc-top { padding-top: env(safe-area-inset-top); }
        #nc-fb { padding-top: env(safe-area-inset-top, 20px); }
      </style>
      </head><body>
        <div id="nc-top"></div><div id="nc-fb"></div>
      </body></html>`,
      'utf-8',
    );

    const reportPath = path.join(fixtureDir, 'cases-report.json');
    const ipaPath = buildIosFixtureIpa({
      name: 'SafeAreaEdgeCases',
      bundleId: 'dev.openpeach.safeareaedgecases',
      frameworks: ['Foundation', 'CoreGraphics', 'UIKit', 'WebKit'],
      outIpaPath: path.join(EVIDENCE_DIR, 'SafeAreaEdgeCases.ipa'),
      objcSource: `
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

@interface EdgeCasesDelegate : UIResponder <UIApplicationDelegate, WKNavigationDelegate>
@property (strong, nonatomic) UIWindow *window;
@property (assign, nonatomic) NSInteger stage;
@property (copy, nonatomic) NSString *coverJson;
@end

@implementation EdgeCasesDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application; (void)launchOptions;
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    UIViewController *vc = [[UIViewController alloc] init];
    UIView *root = [[UIView alloc] initWithFrame:[UIScreen mainScreen].bounds];
    vc.view = root;
    self.window.rootViewController = vc;
    WKWebView *wv = [[WKWebView alloc] initWithFrame:root.bounds configuration:[[WKWebViewConfiguration alloc] init]];
    wv.navigationDelegate = self;
    NSURL *url = [NSURL fileURLWithPath:@${JSON.stringify(coverHtmlPath)}];
    [wv loadFileURL:url allowingReadAccessToURL:[url URLByDeletingLastPathComponent]];
    [root addSubview:wv];
    [self.window makeKeyAndVisible];
    return YES;
}
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    (void)navigation;
    if (self.stage == 0) {
        self.stage = 1;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(300 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
            [webView callAsyncJavaScript:@"return JSON.stringify(await window.__runEdgeCases());" arguments:nil inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id res, NSError *err) {
                if (!res || err) exit(41);
                self.coverJson = [res description];
                NSURL *ncUrl = [NSURL fileURLWithPath:@${JSON.stringify(noCoverHtmlPath)}];
                [webView loadFileURL:ncUrl allowingReadAccessToURL:[ncUrl URLByDeletingLastPathComponent]];
            }];
        });
    } else if (self.stage == 1) {
        self.stage = 2;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(200 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
            [webView evaluateJavaScript:@"JSON.stringify({ top: getComputedStyle(document.getElementById('nc-top')).paddingTop, fb: getComputedStyle(document.getElementById('nc-fb')).paddingTop })" completionHandler:^(id res, NSError *err) {
                if (!res || err) exit(42);
                NSString *combined = [NSString stringWithFormat:@"{\\"cover\\":%@,\\"noCover\\":%@}", self.coverJson, [res description]];
                [combined writeToFile:@${JSON.stringify(reportPath)} atomically:YES encoding:NSUTF8StringEncoding error:nil];
                exit(0);
            }];
        });
    }
}
@end

int main(int argc, char *argv[]) {
    @autoreleasepool { return UIApplicationMain(argc, argv, nil, NSStringFromClass([EdgeCasesDelegate class])); }
}
`,
    });

    const res = await rewriteAndRunMachOZeroVm({
      ipaOrBinaryPath: ipaPath,
      dylibOutDir: TEST_DYLIB_DIR,
      workDir: path.join(EVIDENCE_DIR, 'css-env-workdir'),
      device: 'iphone-17-pro',
      guiMode: true,
      timeoutMs: 30000,
    });

    expect(res.exitCode).toBe(0);
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf-8')) as {
      cover: Record<string, string>;
      noCover: { top: string; fb: string };
    };

    const topPx = `${preset.safeArea.top}px`;
    const bottomPx = `${preset.safeArea.bottom}px`;
    expect(report.cover.linkedBottom).toBe(bottomPx);
    expect(report.cover.importedTop).toBe(topPx);
    expect(report.cover.calcTop).toBe(`${preset.safeArea.top + 12}px`);
    expect(report.cover.maxTop).toBe(`${Math.max(16, preset.safeArea.top)}px`);
    expect(report.cover.maxBottom).toBe(`${Math.max(preset.safeArea.bottom + 8, 20)}px`);
    expect(report.cover.fbKnownTop).toBe(topPx);
    expect(report.cover.fbUnknownTop).toBe('20px');
    expect(report.cover.inlStatic).toBe(topPx);
    expect(report.cover.inlSetAttr).toBe(topPx);
    expect(report.cover.inlSetProp).toBe(topPx);
    expect(report.cover.inlCssText).toBe(topPx);
    expect(report.cover.inlCamel).toBe(topPx);
    expect(report.cover.lateStyleTop).toBe(topPx);
    expect(report.cover.insertRuleBottom).toBe(bottomPx);
    expect(report.cover.adoptedSyncTop).toBe(topPx);
    expect(report.cover.adoptedAsyncBottom).toBe(bottomPx);
    expect(report.cover.shadowOpenTop).toBe(topPx);
    expect(report.cover.shadowClosedBottom).toBe(bottomPx);
    expect(report.cover.shadowDeclTop).toBe(topPx);
    expect(report.noCover).toEqual({ top: '0px', fb: '0px' });
  }, 45000);

  test('settled capture waits for late DOM render and finite fade-in animation without hanging on infinite background animation', async () => {
    const ipaPath = buildIosFixtureIpa({
      name: 'SettledCapture',
      bundleId: 'dev.openpeach.settledcapture',
      frameworks: ['Foundation', 'CoreGraphics', 'UIKit', 'WebKit'],
      outIpaPath: path.join(EVIDENCE_DIR, 'SettledCapture.ipa'),
      objcSource: `
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

@interface SettledDelegate : UIResponder <UIApplicationDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation SettledDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application; (void)launchOptions;
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    UIViewController *vc = [[UIViewController alloc] init];
    UIView *root = [[UIView alloc] initWithFrame:[UIScreen mainScreen].bounds];
    vc.view = root;
    self.window.rootViewController = vc;
    WKWebView *wv = [[WKWebView alloc] initWithFrame:root.bounds configuration:[[WKWebViewConfiguration alloc] init]];
    NSString *html = @"<!doctype html><html><head><style>"
      "html,body{margin:0;width:100%;height:100%;background:#101218;overflow:hidden;}"
      "@keyframes spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}"
      "@keyframes reveal{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:translateY(0)}}"
      "#orb{position:fixed;top:20px;left:20px;width:40px;height:40px;background:#222844;animation:spin 2s linear infinite;}"
      "#hero{position:fixed;top:300px;left:80px;width:240px;height:160px;background:#ffffff;animation:reveal 450ms ease-out forwards;}"
      "</style></head><body><div id='orb'></div><script>"
      "setTimeout(function(){ var d=document.createElement('div'); d.id='hero'; document.body.appendChild(d); }, 350);"
      "</script></body></html>";
    [wv loadHTMLString:html baseURL:nil];
    [root addSubview:wv];
    [self.window makeKeyAndVisible];
    return YES;
}
@end

int main(int argc, char *argv[]) {
    @autoreleasepool { return UIApplicationMain(argc, argv, nil, NSStringFromClass([SettledDelegate class])); }
}
`,
    });

    const capturePng = path.join(EVIDENCE_DIR, 'settled-capture.png');
    const capturePng2 = path.join(EVIDENCE_DIR, 'settled-capture-2.png');
    const result = await rewriteAndRunMachOZeroVm({
      ipaOrBinaryPath: ipaPath,
      dylibOutDir: TEST_DYLIB_DIR,
      workDir: path.join(EVIDENCE_DIR, 'settled-workdir'),
      captureWindowPngPath: capturePng,
      statusBar: DETERMINISTIC_TEST_STATUS_BAR,
      captureTimeoutMs: 12000,
      timeoutMs: 25000,
    });
    const result2 = await rewriteAndRunMachOZeroVm({
      ipaOrBinaryPath: ipaPath,
      dylibOutDir: TEST_DYLIB_DIR,
      workDir: path.join(EVIDENCE_DIR, 'settled-workdir-2'),
      captureWindowPngPath: capturePng2,
      statusBar: DETERMINISTIC_TEST_STATUS_BAR,
      captureTimeoutMs: 12000,
      timeoutMs: 25000,
    });

    expect(result.success).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result2.success).toBe(true);
    expect(result2.exitCode).toBe(0);
    expect(fs.existsSync(capturePng)).toBe(true);
    expect(fs.existsSync(capturePng2)).toBe(true);
    // Hero card (#ffffff) is 240x160pt at 3x scale = 720x480px; PNG must contain the revealed hero, not just dark #101218
    expect(result.screenshotBytes).toBeGreaterThan(8000);
    expect(result.durationMs).toBeGreaterThanOrEqual(700);
    // Infinite background animation (#orb) is frozen at currentTime=0 -> byte-identical repeat capture
    expect(Buffer.compare(fs.readFileSync(capturePng), fs.readFileSync(capturePng2))).toBe(0);
  }, 60000);

  test('REVIEW4 item 2 (cross-origin): linked HTTP stylesheet with CORS is rewritten; cross-origin without CORS stays blocked by SOP', async () => {
    const preset = resolveDevicePreset('iphone-17-pro');
    const topPx = `${preset.safeArea.top}px`;

    // Run the two HTTP origins in a child bun process because rewriteAndRunMachOZeroVm uses spawnSync.
    const serverScript = `
      const cssServer = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch(req) {
          const u = new URL(req.url);
          if (u.pathname === '/cors.css') {
            return new Response('.xo-cors { padding-top: env(safe-area-inset-top); }', {
              headers: { 'Content-Type': 'text/css', 'Access-Control-Allow-Origin': '*' },
            });
          }
          if (u.pathname === '/nocors.css') {
            return new Response('.xo-nocors { padding-top: env(safe-area-inset-top); }', {
              headers: { 'Content-Type': 'text/css' },
            });
          }
          return new Response('not found', { status: 404 });
        },
      });
      const pageServer = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch(req) {
          const u = new URL(req.url);
          if (u.pathname === '/same.css') {
            return new Response('.so-css { padding-top: env(safe-area-inset-top); }', {
              headers: { 'Content-Type': 'text/css' },
            });
          }
          return new Response(
            '<!doctype html><html><head>' +
              '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' +
              '<link rel="stylesheet" href="/same.css">' +
              '<link rel="stylesheet" href="http://127.0.0.1:' + cssServer.port + '/cors.css">' +
              '<link rel="stylesheet" href="http://127.0.0.1:' + cssServer.port + '/nocors.css">' +
            '</head><body>' +
              '<div id="so" class="so-css"></div>' +
              '<div id="cors" class="xo-cors"></div>' +
              '<div id="nocors" class="xo-nocors"></div>' +
              '<script>window.__collectCrossOrigin = () => ({' +
                'sameOrigin: getComputedStyle(document.getElementById("so")).paddingTop,' +
                'crossOriginCors: getComputedStyle(document.getElementById("cors")).paddingTop,' +
                'crossOriginNoCors: getComputedStyle(document.getElementById("nocors")).paddingTop,' +
              '});</script>' +
            '</body></html>',
            { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
          );
        },
      });
      console.log(JSON.stringify({ pagePort: pageServer.port, cssPort: cssServer.port }));
    `;
    const serverProc = Bun.spawn([process.execPath, '-e', serverScript], {
      stdout: 'pipe',
      stderr: 'pipe',
    });

    try {
      const reader = serverProc.stdout.getReader();
      let buf = '';
      while (!buf.includes('\n')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buf += new TextDecoder().decode(chunk.value);
      }
      reader.releaseLock();
      const { pagePort } = JSON.parse(buf.trim()) as { pagePort: number; cssPort: number };

      const fixtureDir = path.join(EVIDENCE_DIR, 'cross-origin-css');
      fs.mkdirSync(fixtureDir, { recursive: true });
      const reportPath = path.join(fixtureDir, 'report.json');
      const mainUrl = `http://127.0.0.1:${pagePort}/`;
      const ipaPath = buildIosFixtureIpa({
        name: 'CrossOriginCss',
        bundleId: 'dev.openpeach.crossorigincss',
        frameworks: ['Foundation', 'CoreGraphics', 'UIKit', 'WebKit'],
        outIpaPath: path.join(EVIDENCE_DIR, 'CrossOriginCss.ipa'),
        objcSource: `
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

@interface CrossOriginDelegate : UIResponder <UIApplicationDelegate, WKNavigationDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation CrossOriginDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application; (void)launchOptions;
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    UIViewController *vc = [[UIViewController alloc] init];
    UIView *root = [[UIView alloc] initWithFrame:[UIScreen mainScreen].bounds];
    vc.view = root;
    self.window.rootViewController = vc;
    WKWebView *wv = [[WKWebView alloc] initWithFrame:root.bounds configuration:[[WKWebViewConfiguration alloc] init]];
    wv.navigationDelegate = self;
    [wv loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@${JSON.stringify(mainUrl)}]]];
    [root addSubview:wv];
    [self.window makeKeyAndVisible];
    return YES;
}
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    (void)navigation;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(300 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
        [webView evaluateJavaScript:@"JSON.stringify(window.__collectCrossOrigin())" completionHandler:^(id res, NSError *err) {
            if (!res || err) exit(51);
            [[res description] writeToFile:@${JSON.stringify(reportPath)} atomically:YES encoding:NSUTF8StringEncoding error:nil];
            exit(0);
        }];
    });
}
@end

int main(int argc, char *argv[]) {
    @autoreleasepool { return UIApplicationMain(argc, argv, nil, NSStringFromClass([CrossOriginDelegate class])); }
}
`,
      });

      const res = await rewriteAndRunMachOZeroVm({
        ipaOrBinaryPath: ipaPath,
        dylibOutDir: TEST_DYLIB_DIR,
        workDir: path.join(EVIDENCE_DIR, 'cross-origin-workdir'),
        device: 'iphone-17-pro',
        guiMode: true,
        timeoutMs: 25000,
      });

      expect(res.exitCode).toBe(0);
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf-8')) as {
        sameOrigin: string;
        crossOriginCors: string;
        crossOriginNoCors: string;
      };
      expect(report.sameOrigin).toBe(topPx);
      expect(report.crossOriginCors).toBe(topPx);
      expect(report.crossOriginNoCors).toBe('0px');
    } finally {
      serverProc.kill();
    }
  }, 45000);

  test('regression: hidden/occluded window finite animation still settles to its real end state without timing out', async () => {
    const preset = resolveDevicePreset('iphone-17-pro');
    const ipaPath = buildIosFixtureIpa({
      name: 'HiddenOccludedAnim',
      bundleId: 'dev.openpeach.hiddenoccludedanim',
      frameworks: ['Foundation', 'CoreGraphics', 'UIKit', 'WebKit'],
      outIpaPath: path.join(EVIDENCE_DIR, 'HiddenOccludedAnim.ipa'),
      objcSource: `
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

@interface HiddenOccludedDelegate : UIResponder <UIApplicationDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation HiddenOccludedDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application; (void)launchOptions;
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    UIViewController *vc = [[UIViewController alloc] init];
    UIView *root = [[UIView alloc] initWithFrame:[UIScreen mainScreen].bounds];
    vc.view = root;
    self.window.rootViewController = vc;
    WKWebView *wv = [[WKWebView alloc] initWithFrame:root.bounds configuration:[[WKWebViewConfiguration alloc] init]];
    NSString *html = @"<!doctype html><html><head><style>"
      "html,body{margin:0;width:100%;height:100%;background:#101218;overflow:hidden;}"
      "@keyframes reveal{from{opacity:0;transform:translateY(20px)}to{opacity:1;transform:translateY(0)}}"
      "#ref{position:fixed;top:16px;left:16px;width:40px;height:40px;background:#223355;}"
      "#hero{position:fixed;top:300px;left:80px;width:240px;height:160px;background:#ffffff;opacity:0;animation:reveal 450ms ease-out forwards;}"
      "</style></head><body><div id='ref'></div><div id='hero'></div></body></html>";
    [wv loadHTMLString:html baseURL:nil];
    [root addSubview:wv];
    [self.window makeKeyAndVisible];
    // Explicitly order out the AppKit window so WebKit marks document.hidden=true
    // and freezes document.timeline; the finite CSS animation cannot progress by itself.
    SEL nsWinSel = NSSelectorFromString(@"op_nsWindow");
    if ([self.window respondsToSelector:nsWinSel]) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Warc-performSelector-leaks"
        id nsWin = [self.window performSelector:nsWinSel];
        SEL orderOutSel = NSSelectorFromString(@"orderOut:");
        if (nsWin && [nsWin respondsToSelector:orderOutSel]) {
            [nsWin performSelector:orderOutSel withObject:nil];
        }
#pragma clang diagnostic pop
    }
    return YES;
}
@end

int main(int argc, char *argv[]) {
    @autoreleasepool { return UIApplicationMain(argc, argv, nil, NSStringFromClass([HiddenOccludedDelegate class])); }
}
`,
    });

    const capturePng = path.join(EVIDENCE_DIR, 'hidden-occluded-anim.png');
    const result = await rewriteAndRunMachOZeroVm({
      ipaOrBinaryPath: ipaPath,
      dylibOutDir: TEST_DYLIB_DIR,
      workDir: path.join(EVIDENCE_DIR, 'hidden-occluded-workdir'),
      device: 'iphone-17-pro',
      captureWindowPngPath: capturePng,
      statusBar: DETERMINISTIC_TEST_STATUS_BAR,
      captureTimeoutMs: 6000,
      timeoutMs: 15000,
    });

    expect(result.success).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(fs.existsSync(capturePng)).toBe(true);
    const decoded = await decodePngToRgba(new Uint8Array(fs.readFileSync(capturePng)));
    expect(decoded.width).toBe(preset.physicalWidth);
    expect(decoded.height).toBe(preset.physicalHeight);
    // Center of #hero (left:80..320, top:300..460 pt -> center 200,380 pt) must be white (#ffffff),
    // proving the finite fade-in animation reached its real opacity:1 end state.
    const cx = Math.round(200 * preset.scale);
    const cy = Math.round(380 * preset.scale);
    const idx = (cy * decoded.width + cx) * 4;
    expect(decoded.rgba[idx]).toBeGreaterThanOrEqual(250);
    expect(decoded.rgba[idx + 1]).toBeGreaterThanOrEqual(250);
    expect(decoded.rgba[idx + 2]).toBeGreaterThanOrEqual(250);
    // Background pixel outside #hero (e.g. 200, 100 pt) must remain dark (#101218)
    const bx = Math.round(200 * preset.scale);
    const by = Math.round(100 * preset.scale);
    const bIdx = (by * decoded.width + bx) * 4;
    expect(decoded.rgba[bIdx]).toBeLessThanOrEqual(30);
    expect(decoded.rgba[bIdx + 1]).toBeLessThanOrEqual(30);
    expect(decoded.rgba[bIdx + 2]).toBeLessThanOrEqual(40);
  }, 30000);

  test('composites iOS status bar strictly within preset statusBarHeight and leaves web content below unchanged', async () => {
    const preset = resolveDevicePreset('iphone-12-pro');
    const w = preset.physicalWidth;
    const h = preset.physicalHeight;
    const statusPx = Math.round(preset.statusBarHeight * preset.scale);

    // 1. Dark background -> auto-detects 'light' (white glyphs), 0px changed below statusPx
    const darkRgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        darkRgba[i] = y < statusPx ? 11 : (x % 251);
        darkRgba[i + 1] = y < statusPx ? 11 : (y % 251);
        darkRgba[i + 2] = y < statusPx ? 12 : ((x + y) % 251);
        darkRgba[i + 3] = 255;
      }
    }
    expect(detectStatusBarStyleFromRgba(darkRgba, w, h, statusPx)).toBe('light');

    const darkPngPath = path.join(EVIDENCE_DIR, 'statusbar-dark-test.png');
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    fs.writeFileSync(darkPngPath, await encodeRgbaToPng(darkRgba, w, h));

    const applied = await compositeIOSStatusBarOnPng(darkPngPath, preset, {
      time: '23:28',
      batteryLevel: 60,
      charging: true,
      wifiBars: 2,
      cellularBars: 3,
    });
    expect(applied).toBe(true);

    const after = await decodePngToRgba(new Uint8Array(fs.readFileSync(darkPngPath)));
    let barChanged = 0;
    let belowChanged = 0;
    let greenPixels = 0;
    let whitePixels = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const diff =
          after.rgba[i] !== darkRgba[i] ||
          after.rgba[i + 1] !== darkRgba[i + 1] ||
          after.rgba[i + 2] !== darkRgba[i + 2];
        if (diff) {
          if (y < statusPx) {
            barChanged++;
            if ((after.rgba[i + 1] ?? 0) > (after.rgba[i] ?? 0) + 50) greenPixels++;
            if ((after.rgba[i] ?? 0) > 200 && (after.rgba[i + 1] ?? 0) > 200 && (after.rgba[i + 2] ?? 0) > 200) {
              whitePixels++;
            }
          } else {
            belowChanged++;
          }
        }
      }
    }
    expect(barChanged).toBeGreaterThan(3000);
    expect(whitePixels).toBeGreaterThan(1500);
    expect(greenPixels).toBeGreaterThan(400);
    expect(belowChanged).toBe(0);

    // 2. Light background -> auto-detects 'dark' (dark glyphs)
    const lightRgba = new Uint8Array(w * h * 4);
    lightRgba.fill(245);
    for (let i = 3; i < lightRgba.length; i += 4) lightRgba[i] = 255;
    expect(detectStatusBarStyleFromRgba(lightRgba, w, h, statusPx)).toBe('dark');
  }, 20000);
});
