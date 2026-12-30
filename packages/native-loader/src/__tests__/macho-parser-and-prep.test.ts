import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  analyzeMachOForNativeLoader,
  ensureOpenPeachUIKitDylib,
  parseMachO64Buffer,
  parseMachO64Header,
  rewriteAndRunMachOZeroVm,
} from '../macho-runner.ts';

const WORKTREE_ROOT = path.resolve(import.meta.dir, '../../../..');
const WORKTREE_SCRATCH = path.join(WORKTREE_ROOT, '.omo', 'work');
fs.mkdirSync(WORKTREE_SCRATCH, { recursive: true });
const TEST_WORK_ROOT = fs.mkdtempSync(path.join(WORKTREE_SCRATCH, 'macho-parser-test-'));
const TEST_DYLIB_DIR = path.join(WORKTREE_SCRATCH, 'native-loader-test-dylib');

afterAll(() => {
  fs.rmSync(TEST_WORK_ROOT, { recursive: true, force: true });
});

function runCmd(cmd: string[], cwd?: string): { exitCode: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  return {
    exitCode: proc.exitCode ?? -1,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

function getIosSdkPath(): string {
  const sdk = runCmd(['/usr/bin/xcrun', '--sdk', 'iphoneos', '--show-sdk-path']);
  if (sdk.exitCode !== 0) {
    throw new Error(`iPhoneOS SDK unavailable: ${sdk.stderr}`);
  }
  return sdk.stdout.trim();
}

function compileIosAppBundle(opts: {
  name: string;
  frameworks: string[];
  parentDir: string;
  extraResources?: Record<string, string>;
  objcSource?: string;
}): { appDir: string; binaryPath: string } {
  const sdkPath = getIosSdkPath();
  const appDir = path.join(opts.parentDir, `${opts.name}.app`);
  fs.mkdirSync(appDir, { recursive: true });
  const srcPath = path.join(opts.parentDir, `${opts.name}.m`);
  const binaryPath = path.join(appDir, opts.name);

  const source =
    opts.objcSource ??
    `
#import <UIKit/UIKit.h>
@interface ParityDelegate : UIResponder <UIApplicationDelegate>
@property (strong, nonatomic) UIWindow *window;
@end
@implementation ParityDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application; (void)launchOptions;
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    UIViewController *vc = [[UIViewController alloc] init];
    vc.view = [[UIView alloc] initWithFrame:[UIScreen mainScreen].bounds];
    self.window.rootViewController = vc;
    [self.window makeKeyAndVisible];
    return YES;
}
@end
int main(int argc, char *argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([ParityDelegate class]));
    }
}
`;
  fs.writeFileSync(srcPath, source, 'utf-8');

  const fwArgs = opts.frameworks.flatMap((fw) => ['-framework', fw]);
  const compile = runCmd([
    '/usr/bin/clang',
    '-fobjc-arc',
    '-arch',
    'arm64',
    '-isysroot',
    sdkPath,
    '-miphoneos-version-min=16.0',
    ...fwArgs,
    '-o',
    binaryPath,
    srcPath,
  ]);
  if (compile.exitCode !== 0) {
    throw new Error(`Failed to compile ${opts.name}: ${compile.stderr}`);
  }

  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>${opts.name}</string>
  <key>CFBundleIdentifier</key><string>dev.openpeach.${opts.name.toLowerCase()}</string>
  <key>CFBundleName</key><string>${opts.name}</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>CFBundleVersion</key><string>1</string>
</dict>
</plist>`;
  fs.writeFileSync(path.join(appDir, 'Info.plist'), infoPlist, 'utf-8');
  fs.writeFileSync(path.join(appDir, 'PkgInfo'), 'APPL????', 'utf-8');

  if (opts.extraResources) {
    for (const [relPath, content] of Object.entries(opts.extraResources)) {
      const full = path.join(appDir, relPath);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, 'utf-8');
    }
  }

  return { appDir, binaryPath };
}

function zipAppToIpa(appDir: string, outIpaPath: string): string {
  const stageDir = fs.mkdtempSync(path.join(TEST_WORK_ROOT, 'zip-stage-'));
  const payloadDir = path.join(stageDir, 'Payload');
  fs.mkdirSync(payloadDir, { recursive: true });
  fs.cpSync(appDir, path.join(payloadDir, path.basename(appDir)), { recursive: true });
  if (fs.existsSync(outIpaPath)) fs.unlinkSync(outIpaPath);
  const zip = runCmd(['/usr/bin/zip', '-qr', outIpaPath, 'Payload'], stageDir);
  fs.rmSync(stageDir, { recursive: true, force: true });
  if (zip.exitCode !== 0) {
    throw new Error(`Failed to zip IPA: ${zip.stderr}`);
  }
  return outIpaPath;
}

describe('Direct 64-bit Mach-O parser, single-unzip IPA prep & combined install_name_tool', () => {
  test('parseMachO64Header matches otool/vtool/file field-for-field on real arm64 iOS Mach-O', () => {
    const buildDir = fs.mkdtempSync(path.join(TEST_WORK_ROOT, 'parity-'));
    const { binaryPath } = compileIosAppBundle({
      name: 'ParityApp',
      frameworks: ['Foundation', 'CoreGraphics', 'UIKit', 'SafariServices'],
      parentDir: buildDir,
      objcSource: `
#import <UIKit/UIKit.h>
#import <SafariServices/SafariServices.h>
int main(int argc, char *argv[]) {
    (void)argc; (void)argv;
    (void)[SFSafariViewController class];
    return UIApplicationMain(0, NULL, nil, nil);
}
`,
    });

    const parsed = parseMachO64Header(binaryPath);
    expect(parsed).not.toBeNull();

    const fileOut = runCmd(['/usr/bin/file', binaryPath]).stdout;
    const expectedArch = fileOut.includes('arm64') ? 'arm64' : 'unknown';

    const vtoolOut = runCmd(['/usr/bin/vtool', '-show-build', binaryPath]).stdout;
    const expectedPlatform = vtoolOut.match(/platform\s+([A-Z0-9_]+)/)?.[1] ?? 'UNKNOWN';
    const expectedMinos = vtoolOut.match(/minos\s+([0-9.]+)/)?.[1] ?? null;
    const expectedSdk = vtoolOut.match(/sdk\s+([0-9.]+)/)?.[1] ?? null;

    const otoolLOut = runCmd(['/usr/bin/otool', '-L', binaryPath]).stdout;
    const expectedLibs = otoolLOut
      .split('\n')
      .slice(1)
      .map((line) => line.trim().split(' ')[0])
      .filter((lib) => lib.length > 0);

    const otoolLoadOut = runCmd(['/usr/bin/otool', '-l', binaryPath]).stdout;
    const cryptMatch = otoolLoadOut.match(/cryptid\s+(\d+)/);
    const expectedEncrypted = cryptMatch ? Number(cryptMatch[1]) !== 0 : false;

    expect(parsed!.arch).toBe(expectedArch);
    expect(parsed!.platform).toBe(expectedPlatform);
    expect(parsed!.minos).toBe(expectedMinos);
    expect(parsed!.sdk).toBe(expectedSdk);
    expect(parsed!.isEncrypted).toBe(expectedEncrypted);
    expect(parsed!.linkedLibraries).toEqual(expectedLibs);
  });

  test('parseMachO64Buffer handles encrypted Mach-O, weak/reexport/lazy dylibs, and returns null for fat binaries', async () => {
    // 1. Fat/universal binary fallback safety: real macOS /bin/ls is a universal binary
    expect(parseMachO64Header('/bin/ls')).toBeNull();

    // Synthetic fat magic headers (big-endian 0xcafebabe and little-endian 0xbebafeca)
    const fatBe = new Uint8Array(64);
    new DataView(fatBe.buffer).setUint32(0, 0xcafebabe, true);
    expect(parseMachO64Buffer(fatBe)).toBeNull();

    const fatLe = new Uint8Array(64);
    new DataView(fatLe.buffer).setUint32(0, 0xbebafeca, true);
    expect(parseMachO64Buffer(fatLe)).toBeNull();

    // Unknown magic and truncated buffers
    expect(parseMachO64Buffer(new Uint8Array(16))).toBeNull();
    expect(parseMachO64Buffer(new Uint8Array([0x7f, 0x45, 0x4c, 0x46]))).toBeNull();

    // Real fat binary analysis falls back cleanly to file/vtool/otool
    const lsReport = await analyzeMachOForNativeLoader('/bin/ls');
    expect(lsReport.arch).toBe('arm64');
    expect(lsReport.platform).toBe('MACOS');
    expect(lsReport.linkedLibraries.length).toBeGreaterThan(0);

    // 2. Synthetic 64-bit Mach-O with LC_BUILD_VERSION + LC_ENCRYPTION_INFO_64 (cryptid=1) + weak/reexport/lazy dylibs
    const encoder = new TextEncoder();
    const makeDylibCmd = (cmd: number, name: string): Uint8Array => {
      const nameBytes = encoder.encode(`${name}\0`);
      const rawLen = 24 + nameBytes.length;
      const cmdsize = (rawLen + 7) & ~7;
      const buf = new Uint8Array(cmdsize);
      const dv = new DataView(buf.buffer);
      dv.setUint32(0, cmd, true);
      dv.setUint32(4, cmdsize, true);
      dv.setUint32(8, 24, true); // name offset
      buf.set(nameBytes, 24);
      return buf;
    };

    const buildVer = new Uint8Array(24);
    {
      const dv = new DataView(buildVer.buffer);
      dv.setUint32(0, 0x32, true); // LC_BUILD_VERSION
      dv.setUint32(4, 24, true);
      dv.setUint32(8, 2, true); // PLATFORM_IOS
      dv.setUint32(12, (16 << 16) | (4 << 8), true); // minos 16.4
      dv.setUint32(16, (17 << 16) | (2 << 8) | 1, true); // sdk 17.2.1
    }

    const encInfo = new Uint8Array(24);
    {
      const dv = new DataView(encInfo.buffer);
      dv.setUint32(0, 0x2c, true); // LC_ENCRYPTION_INFO_64
      dv.setUint32(4, 24, true);
      dv.setUint32(16, 1, true); // cryptid = 1 (encrypted)
    }

    const cmds = [
      buildVer,
      encInfo,
      makeDylibCmd(0x0c, '/System/Library/Frameworks/UIKit.framework/UIKit'),
      makeDylibCmd(0x80000018, '/System/Library/Frameworks/WebKit.framework/WebKit'),
      makeDylibCmd(0x8000001f, '/usr/lib/libSystem.B.dylib'),
      makeDylibCmd(0x20, '/System/Library/Frameworks/Foundation.framework/Foundation'),
    ];
    const sizeofcmds = cmds.reduce((acc, c) => acc + c.length, 0);
    const synthetic = new Uint8Array(32 + sizeofcmds);
    const hdr = new DataView(synthetic.buffer);
    hdr.setUint32(0, 0xfeedfacf, true); // MH_MAGIC_64
    hdr.setUint32(4, 0x0100000c, true); // CPU_TYPE_ARM64
    hdr.setUint32(12, 2, true); // MH_EXECUTE
    hdr.setUint32(16, cmds.length, true);
    hdr.setUint32(20, sizeofcmds, true);

    let off = 32;
    for (const c of cmds) {
      synthetic.set(c, off);
      off += c.length;
    }

    const parsed = parseMachO64Buffer(synthetic);
    expect(parsed).not.toBeNull();
    expect(parsed!.arch).toBe('arm64');
    expect(parsed!.platform).toBe('IOS');
    expect(parsed!.minos).toBe('16.4');
    expect(parsed!.sdk).toBe('17.2.1');
    expect(parsed!.isEncrypted).toBe(true);
    expect(parsed!.linkedLibraries).toEqual([
      '/System/Library/Frameworks/UIKit.framework/UIKit',
      '/System/Library/Frameworks/WebKit.framework/WebKit',
      '/usr/lib/libSystem.B.dylib',
      '/System/Library/Frameworks/Foundation.framework/Foundation',
    ]);
  });

  test('rewriteAndRunMachOZeroVm preserves user .app dirs, moves ephemeral .ipa resources, and combines install_name_tool cleanly', async () => {
    const dylibPath = await ensureOpenPeachUIKitDylib(TEST_DYLIB_DIR);
    const dylibDir = path.dirname(dylibPath);

    // 1. User-supplied .app bundle (UIKit only, no SafariServices)
    const appSrcParent = fs.mkdtempSync(path.join(TEST_WORK_ROOT, 'user-app-'));
    const { appDir } = compileIosAppBundle({
      name: 'PreserveApp',
      frameworks: ['Foundation', 'CoreGraphics', 'UIKit'],
      parentDir: appSrcParent,
      extraResources: {
        'assets/hello.txt': 'do-not-mutate-source-app',
      },
    });

    const appWorkDir = path.join(TEST_WORK_ROOT, 'work-from-app');
    const appResult = await rewriteAndRunMachOZeroVm({
      ipaOrBinaryPath: appDir,
      dylibPath,
      workDir: appWorkDir,
    });
    expect(appResult.success).toBe(true);
    expect(appResult.beforePlatform).toBe('IOS');
    expect(appResult.afterPlatform).toBe('MACOS');

    // Source .app directory must remain completely intact!
    expect(fs.existsSync(path.join(appDir, 'Info.plist'))).toBe(true);
    expect(fs.existsSync(path.join(appDir, 'PkgInfo'))).toBe(true);
    expect(fs.readFileSync(path.join(appDir, 'assets/hello.txt'), 'utf-8')).toBe(
      'do-not-mutate-source-app',
    );
    expect(fs.existsSync(path.join(appDir, 'PreserveApp'))).toBe(true);

    // Staged macOS .app bundle in workDir must contain all resources
    const stagedApp = path.join(appWorkDir, 'PreserveApp.app');
    expect(fs.existsSync(path.join(stagedApp, 'Contents/Info.plist'))).toBe(true);
    expect(fs.existsSync(path.join(stagedApp, 'Contents/PkgInfo'))).toBe(true);
    expect(
      fs.readFileSync(path.join(stagedApp, 'Contents/Resources/assets/hello.txt'), 'utf-8'),
    ).toBe('do-not-mutate-source-app');

    // Verify combined install_name_tool rewrote UIKit -> @rpath/libOpenPeachUIKit.dylib and added rpath
    const appParsed = parseMachO64Header(appResult.rewrittenBinaryPath);
    expect(appParsed).not.toBeNull();
    expect(appParsed!.platform).toBe('MACOS');
    expect(appParsed!.linkedLibraries).toContain('@rpath/libOpenPeachUIKit.dylib');
    expect(appParsed!.linkedLibraries).not.toContain(
      '/System/Library/Frameworks/UIKit.framework/UIKit',
    );
    const rpathCheck = runCmd(['/usr/bin/otool', '-l', appResult.rewrittenBinaryPath]).stdout;
    expect(rpathCheck).toContain(`path ${dylibDir}`);

    // 2. Ephemeral .ipa linking BOTH UIKit and SafariServices (single unzip + renameSync + combined install_name_tool)
    const safariSrcParent = fs.mkdtempSync(path.join(TEST_WORK_ROOT, 'safari-app-'));
    const { appDir: safariAppDir } = compileIosAppBundle({
      name: 'SafariDualApp',
      frameworks: ['Foundation', 'CoreGraphics', 'UIKit', 'SafariServices'],
      parentDir: safariSrcParent,
      extraResources: {
        'assets/nested/config.json': '{"ok":true}',
      },
      objcSource: `
#import <UIKit/UIKit.h>
#import <SafariServices/SafariServices.h>
@interface DualDelegate : UIResponder <UIApplicationDelegate>
@property (strong, nonatomic) UIWindow *window;
@end
@implementation DualDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application; (void)launchOptions;
    (void)[SFSafariViewController class];
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    UIViewController *vc = [[UIViewController alloc] init];
    vc.view = [[UIView alloc] initWithFrame:[UIScreen mainScreen].bounds];
    self.window.rootViewController = vc;
    [self.window makeKeyAndVisible];
    return YES;
}
@end
int main(int argc, char *argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([DualDelegate class]));
    }
}
`,
    });
    const safariIpa = zipAppToIpa(safariAppDir, path.join(TEST_WORK_ROOT, 'SafariDualApp.ipa'));
    const ipaWorkDir = path.join(TEST_WORK_ROOT, 'work-from-ipa');
    const ipaResult = await rewriteAndRunMachOZeroVm({
      ipaOrBinaryPath: safariIpa,
      dylibPath,
      workDir: ipaWorkDir,
    });
    expect(ipaResult.success).toBe(true);
    expect(ipaResult.beforePlatform).toBe('IOS');
    expect(ipaResult.afterPlatform).toBe('MACOS');
    expect(
      fs.readFileSync(
        path.join(ipaWorkDir, 'SafariDualApp.app/Contents/Resources/assets/nested/config.json'),
        'utf-8',
      ),
    ).toBe('{"ok":true}');

    const ipaParsed = parseMachO64Header(ipaResult.rewrittenBinaryPath);
    expect(ipaParsed).not.toBeNull();
    expect(ipaParsed!.linkedLibraries).toContain('@rpath/libOpenPeachUIKit.dylib');
    expect(ipaParsed!.linkedLibraries).not.toContain(
      '/System/Library/Frameworks/UIKit.framework/UIKit',
    );
    expect(ipaParsed!.linkedLibraries).not.toContain(
      '/System/Library/Frameworks/SafariServices.framework/SafariServices',
    );
  }, 30000);

  test('bad condition: large synthetic 16 MB Mach-O + 1,000-file .ipa analyzes in < 100 ms', async () => {
    const buildDir = fs.mkdtempSync(path.join(TEST_WORK_ROOT, 'large-ipa-'));
    const { appDir, binaryPath } = compileIosAppBundle({
      name: 'LargeSyntheticApp',
      frameworks: ['Foundation', 'CoreGraphics', 'UIKit'],
      parentDir: buildDir,
    });

    // Pad Mach-O binary to 16 MB (header + load commands remain valid at offset 0)
    const padBytes = 16 * 1024 * 1024;
    const padBuf = Buffer.alloc(padBytes, 0x90);
    fs.appendFileSync(binaryPath, padBuf);

    // Add 1,000 resource files
    const resDir = path.join(appDir, 'res');
    fs.mkdirSync(resDir, { recursive: true });
    for (let i = 0; i < 1000; i++) {
      fs.writeFileSync(path.join(resDir, `asset_${i}.txt`), `payload-${i}`, 'utf-8');
    }

    const largeIpaPath = zipAppToIpa(appDir, path.join(TEST_WORK_ROOT, 'LargeSyntheticApp.ipa'));

    const t0 = performance.now();
    const report = await analyzeMachOForNativeLoader(largeIpaPath);
    const elapsedMs = performance.now() - t0;

    expect(report.arch).toBe('arm64');
    expect(report.platform).toBe('IOS');
    expect(report.encrypted).toBe(false);
    expect(report.canRunZeroVm).toBe(true);
    expect(report.supportedFrameworks).toContain('UIKit');
    expect(elapsedMs).toBeLessThan(100);
  }, 30000);
});
