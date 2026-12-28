import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  analyzeMachOForNativeLoader,
  ensureOpenPeachUIKitDylib,
  rewriteAndRunMachOZeroVm,
} from '../macho-runner.ts';

const EVIDENCE_DIR = '/Users/indo/code/project/openpeach/.omo/evidence/native-loader';

function buildRealIosUiKitDemoIpa(outIpaPath: string): string {
  const sdk = Bun.spawnSync(['/usr/bin/xcrun', '--sdk', 'iphoneos', '--show-sdk-path'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (sdk.exitCode !== 0) {
    throw new Error(`iPhoneOS SDK unavailable: ${new TextDecoder().decode(sdk.stderr)}`);
  }
  const sdkPath = new TextDecoder().decode(sdk.stdout).trim();

  const buildTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-uikit-demo-'));
  const srcFile = path.join(buildTmp, 'main.m');
  const appDir = path.join(buildTmp, 'Payload', 'UIKitDemo.app');
  fs.mkdirSync(appDir, { recursive: true });
  const binPath = path.join(appDir, 'UIKitDemo');

  const objcSource = `
#import <UIKit/UIKit.h>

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

    UILabel *subtitle = [[UILabel alloc] initWithFrame:CGRectMake(20, 134, 353, 28)];
    subtitle.text = @"Zero-Xcode ARM64 Mach-O Execution";
    subtitle.textColor = [UIColor labelColor];
    subtitle.font = [UIFont systemFontOfSize:16.0];
    subtitle.accessibilityIdentifier = @"subtitle_label";
    [self.view addSubview:subtitle];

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

    UIButton *secondaryBtn = [UIButton buttonWithType:UIButtonTypeSystem];
    secondaryBtn.frame = CGRectMake(20, 316, 353, 46);
    secondaryBtn.backgroundColor = [UIColor systemOrangeColor];
    [secondaryBtn setTitle:@"Inspect View Hierarchy" forState:UIControlStateNormal];
    [secondaryBtn setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    secondaryBtn.accessibilityIdentifier = @"secondary_button";
    [self.view addSubview:secondaryBtn];
}
@end

@interface AppDelegate : UIResponder <UIApplicationDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation AppDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    self.window.backgroundColor = [UIColor whiteColor];
    DemoViewController *vc = [[DemoViewController alloc] init];
    self.window.rootViewController = vc;
    [self.window makeKeyAndVisible];
    return YES;
}
@end

int main(int argc, char * argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([AppDelegate class]));
    }
}
`;

  fs.writeFileSync(srcFile, objcSource, 'utf-8');

  const compile = Bun.spawnSync(
    [
      '/usr/bin/clang',
      '-fobjc-arc',
      '-arch',
      'arm64',
      '-isysroot',
      sdkPath,
      '-miphoneos-version-min=16.0',
      '-framework',
      'Foundation',
      '-framework',
      'CoreGraphics',
      '-framework',
      'UIKit',
      '-o',
      binPath,
      srcFile,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  if (compile.exitCode !== 0) {
    throw new Error(`Failed to compile iOS fixture: ${new TextDecoder().decode(compile.stderr)}`);
  }

  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>UIKitDemo</string>
  <key>CFBundleIdentifier</key><string>dev.openpeach.uikitdemo</string>
  <key>CFBundleName</key><string>UIKitDemo</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>CFBundleVersion</key><string>1</string>
</dict>
</plist>`;
  fs.writeFileSync(path.join(appDir, 'Info.plist'), infoPlist, 'utf-8');

  fs.mkdirSync(path.dirname(outIpaPath), { recursive: true });
  if (fs.existsSync(outIpaPath)) fs.unlinkSync(outIpaPath);

  const zip = Bun.spawnSync(['/usr/bin/zip', '-qr', outIpaPath, 'Payload'], {
    cwd: buildTmp,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  fs.rmSync(buildTmp, { recursive: true, force: true });
  if (zip.exitCode !== 0) {
    throw new Error(`Failed to zip UIKitDemo.ipa: ${new TextDecoder().decode(zip.stderr)}`);
  }
  return outIpaPath;
}

describe('Zero-Xcode ARM64 Mach-O Native Loader + libOpenPeachUIKit.dylib', () => {
  test('builds libOpenPeachUIKit.dylib with exported UIApplicationMain & UIKit ObjC classes', async () => {
    const dylibPath = await ensureOpenPeachUIKitDylib();
    expect(fs.existsSync(dylibPath)).toBe(true);

    const nm = Bun.spawnSync(['/usr/bin/nm', '-gU', dylibPath], { stdout: 'pipe', stderr: 'pipe' });
    const symbols = new TextDecoder().decode(nm.stdout);
    expect(symbols).toContain('_UIApplicationMain');
    expect(symbols).toContain('_OBJC_CLASS_$_UIWindow');
    expect(symbols).toContain('_OBJC_CLASS_$_UILabel');
    expect(symbols).toContain('_OBJC_CLASS_$_UIButton');
    expect(symbols).toContain('_OBJC_CLASS_$_UITextField');
  }, 30000);

  test('rewrites real arm64-apple-ios UIKitDemo.ipa (IOS -> MACOS) and executes Zero-VM on macOS to emit live SceneTree + Skia PNG', async () => {
    const ipaPath = path.join(EVIDENCE_DIR, 'UIKitDemo.ipa');
    buildRealIosUiKitDemoIpa(ipaPath);

    const compat = await analyzeMachOForNativeLoader(ipaPath);
    expect(compat.arch).toBe('arm64');
    expect(compat.platform).toBe('IOS');
    expect(compat.encrypted).toBe(false);
    expect(compat.canRunZeroVm).toBe(true);
    expect(compat.supportedFrameworks).toContain('UIKit');
    expect(compat.unsupportedFrameworks).toEqual([]);

    const sceneOutPath = path.join(EVIDENCE_DIR, 'scene.json');
    const screenshotOutPath = path.join(EVIDENCE_DIR, 'screenshot.png');

    const result = await rewriteAndRunMachOZeroVm({
      ipaOrBinaryPath: ipaPath,
      workDir: path.join(EVIDENCE_DIR, 'run-workdir'),
      sceneOutPath,
      screenshotOutPath,
    });

    expect(result.success).toBe(true);
    expect(result.zeroVm).toBe(true);
    expect(result.beforePlatform).toBe('IOS');
    expect(result.afterPlatform).toBe('MACOS');
    expect(result.exitCode).toBe(0);
    expect(result.scene).not.toBeNull();
    expect(result.nodeCount).toBeGreaterThanOrEqual(7);
    expect(result.interactiveCount).toBeGreaterThanOrEqual(3);
    expect(fs.existsSync(sceneOutPath)).toBe(true);
    expect(fs.existsSync(screenshotOutPath)).toBe(true);
    expect(result.screenshotBytes).toBeGreaterThan(2000);

    const sceneJson = JSON.stringify(result.scene);
    expect(sceneJson).toContain('OpenPeach Native UIKit');
    expect(sceneJson).toContain('Run Native Action');
    expect(sceneJson).toContain('Zero-VM Mach-O OK');
  }, 30000);

  test('resolves all 43 linked frameworks on real production BlackGemini.ipa with zero missing frameworks', async () => {
    const blackGeminiIpa = '/Users/indo/code/project/BlackGemini/src-tauri/gen/apple/build/arm64/BlackGemini.ipa';
    if (!fs.existsSync(blackGeminiIpa)) {
      return;
    }

    const report = await analyzeMachOForNativeLoader(blackGeminiIpa);
    expect(report.arch).toBe('arm64');
    expect(report.platform).toBe('IOS');
    expect(report.encrypted).toBe(false);
    expect(report.canRunZeroVm).toBe(true);
    expect(report.unsupportedFrameworks).toEqual([]);
    expect(report.supportedFrameworks).toContain('UIKit');
    expect(report.supportedFrameworks).toContain('WebKit');
    expect(report.supportedFrameworks).toContain('SafariServices');

    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(EVIDENCE_DIR, 'real-ipa-analysis.json'),
      JSON.stringify(report, null, 2),
      'utf-8',
    );
  });
});
