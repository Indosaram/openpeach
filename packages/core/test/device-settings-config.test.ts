import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  DEVICE_PRESETS,
  VALID_DEVICE_PRESET_IDS,
  VALID_FOLDABLE_POSTURES,
  listDevicePresets,
  resolveDevicePreset,
  resolveDevicePresetWithOptions,
} from '../src/device-presets.ts';
import { DEVICE_PROFILES } from '../src/frameloop.ts';
import {
  DEFAULT_DEVICE_SETTINGS,
  DeviceSettingsStore,
  DeviceSettingsValidationError,
  FONT_SIZE_MAX,
  parseSettingsCliFlags,
  toEffectiveThemeEnvironment,
  validateDeviceSettingsPatch,
} from '../src/device-settings.ts';
import {
  ALLOWED_OPENPEACH_CONFIG_KEYS,
  OpenPeachConfigError,
  applyNetworkRemap,
  checkConfigApplicabilityWarnings,
  findOpenPeachConfigFile,
  loadOpenPeachConfig,
  mergeOpenPeachConfig,
  parseConfigFromUrl,
  resolveModuleOverride,
  resolvePackageNativeStub,
  satisfiesSemverRange,
  serializeConfigForUrl,
  type OpenPeachConfig,
  type PeachConfig,
} from '../src/openpeach-config.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFileRecursive(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Expanded Device Presets, Foldable Postures & Dynamic Resizing', () => {
  test('includes all 7 original presets first plus all 24 expanded iOS/iPadOS/Android/Dynamic presets synced to DEVICE_PROFILES', () => {
    expect(VALID_DEVICE_PRESET_IDS.length).toBe(31);
    expect(listDevicePresets().length).toBe(31);

    // Original 7 stay first in exact order
    expect(VALID_DEVICE_PRESET_IDS.slice(0, 7)).toEqual([
      'iphone-17-pro',
      'iphone-12-pro',
      'ipad-pro-11',
      'pixel-9',
      'galaxy-note20',
      'macos-desktop',
      'windows-desktop',
    ]);

    // Verify exact requested dimensions & densities for all 24 added presets
    const expectedDims: Record<string, { w: number; h: number; scale: number; osVersion?: string }> = {
      'iphone-se': { w: 375, h: 667, scale: 2, osVersion: '27.0' },
      'iphone-14': { w: 390, h: 844, scale: 3 },
      'iphone-15': { w: 393, h: 852, scale: 3 },
      'iphone-15-plus': { w: 430, h: 932, scale: 3 },
      'iphone-15-pro': { w: 393, h: 852, scale: 3 },
      'iphone-15-pro-max': { w: 430, h: 932, scale: 3 },
      'iphone-16': { w: 393, h: 852, scale: 3 },
      'iphone-16-plus': { w: 430, h: 932, scale: 3 },
      'iphone-16-pro': { w: 402, h: 874, scale: 3 },
      'iphone-16-pro-max': { w: 440, h: 956, scale: 3 },
      'iphone-17': { w: 402, h: 874, scale: 3 },
      'iphone-17-air': { w: 420, h: 912, scale: 3 },
      'iphone-17-pro-max': { w: 440, h: 956, scale: 3 },
      'iphone-duo': { w: 466, h: 678, scale: 3, osVersion: '27.1' },
      'ipad-mini': { w: 756, h: 1158, scale: 2 },
      'ipad-pro-13': { w: 1032, h: 1376, scale: 2 },
      dynamic: { w: 375, h: 753, scale: 2 },
      'pixel-8': { w: 411, h: 914, scale: 2.625 },
      'pixel-8-three-button': { w: 411, h: 914, scale: 2.625 },
      'pixel-9-pro-xl': { w: 448, h: 997, scale: 3 },
      'pixel-10': { w: 360, h: 808, scale: 3 },
      'galaxy-s24': { w: 360, h: 780, scale: 3 },
      'galaxy-s24-ultra': { w: 384, h: 832, scale: 3.75 },
      'galaxy-s26-ultra': { w: 384, h: 832, scale: 3.75 },
    };

    for (const [id, spec] of Object.entries(expectedDims)) {
      const preset = resolveDevicePreset(id);
      expect(preset.width).toBe(spec.w);
      expect(preset.height).toBe(spec.h);
      expect(preset.scale).toBe(spec.scale);
      if (spec.osVersion) expect(preset.osVersion).toBe(spec.osVersion);

      // Synced with FrameLoop DEVICE_PROFILES
      const profile = DEVICE_PROFILES[id];
      expect(profile).toBeDefined();
      expect(profile?.width).toBe(preset.width);
      expect(profile?.height).toBe(preset.height);
      expect(profile?.scale).toBe(preset.scale);
      expect(profile?.fps).toBe(preset.fps);
    }

    // Pixel 8 gesture vs 3-button nav distinction
    expect(DEVICE_PRESETS['pixel-8'].homeIndicator.kind).toBe('android-gesture-bar');
    expect(DEVICE_PRESETS['pixel-8'].safeArea.bottom).toBe(24);
    expect(DEVICE_PRESETS['pixel-8-three-button'].homeIndicator.kind).toBe('none');
    expect(DEVICE_PRESETS['pixel-8-three-button'].safeArea.bottom).toBe(48);
    expect(DEVICE_PRESETS['pixel-8-three-button'].navigationMode).toBe('three-button');
  });

  test('resolveDevicePresetWithOptions handles foldable postures on iphone-duo', () => {
    const duo = resolveDevicePreset('iphone-duo');
    expect(duo.foldable?.supported).toBe(true);
    expect(duo.foldable?.supportedPostures).toEqual(VALID_FOLDABLE_POSTURES);

    const closed = resolveDevicePresetWithOptions('iphone-duo', { posture: 'closed' });
    expect(closed.width).toBe(466);
    expect(closed.height).toBe(678);
    expect(closed.physicalWidth).toBe(1398);
    expect(closed.physicalHeight).toBe(2034);
    expect(closed.foldBounds).toBeNull();
    expect(closed.posture).toBe('closed');

    const open = resolveDevicePresetWithOptions('iphone-duo', { posture: 'open' });
    expect(open.width).toBe(932);
    expect(open.height).toBe(678);
    expect(open.physicalWidth).toBe(2796);
    expect(open.physicalHeight).toBe(2034);
    expect(open.posture).toBe('open');
    expect(open.foldBounds).toEqual({
      x: 466,
      y: 0,
      width: 0,
      height: 678,
      orientation: 'vertical',
      separating: false,
      hingeAngleDeg: 180,
      panes: [
        { x: 0, y: 0, width: 466, height: 678 },
        { x: 466, y: 0, width: 466, height: 678 },
      ],
    });

    const book = resolveDevicePresetWithOptions('iphone-duo', { posture: 'book' });
    expect(book.width).toBe(932);
    expect(book.height).toBe(678);
    expect(book.foldBounds?.orientation).toBe('vertical');
    expect(book.foldBounds?.separating).toBe(true);
    expect(book.foldBounds?.hingeAngleDeg).toBe(110);

    const laptop = resolveDevicePresetWithOptions('iphone-duo', { posture: 'laptop' });
    expect(laptop.width).toBe(678);
    expect(laptop.height).toBe(932);
    expect(laptop.foldBounds?.orientation).toBe('horizontal');
    expect(laptop.foldBounds?.y).toBe(466);
    expect(laptop.foldBounds?.separating).toBe(true);
    expect(laptop.foldBounds?.panes[0]).toEqual({ x: 0, y: 0, width: 678, height: 466 });
    expect(laptop.foldBounds?.panes[1]).toEqual({ x: 0, y: 466, width: 678, height: 466 });

    const tent = resolveDevicePresetWithOptions('iphone-duo', { posture: 'tent' });
    expect(tent.width).toBe(466);
    expect(tent.height).toBe(678);
    expect(tent.foldBounds).toBeNull();
  });

  test('resolveDevicePresetWithOptions handles orientation, landscapeSide, dynamic window resizing, and osVersionOverride', () => {
    const pixelLeft = resolveDevicePresetWithOptions('pixel-9', {
      orientation: 'landscape',
      landscapeSide: 'left',
      osVersionOverride: '16.0-beta',
    });
    expect(pixelLeft.width).toBeCloseTo(2424 / 2.625, 4);
    expect(pixelLeft.height).toBeCloseTo(1080 / 2.625, 4);
    expect(pixelLeft.safeArea.left).toBeCloseTo(173 / 2.625, 4);
    expect(pixelLeft.safeArea.right).toBe(0);
    expect(pixelLeft.osVersion).toBe('16.0-beta');

    const pixelRight = resolveDevicePresetWithOptions('pixel-9', {
      orientation: 'landscape',
      landscapeSide: 'right',
    });
    expect(pixelRight.safeArea.left).toBe(0);
    expect(pixelRight.safeArea.right).toBeCloseTo(173 / 2.625, 4);

    const dyn = resolveDevicePresetWithOptions('dynamic', {
      dynamicWidth: 820,
      dynamicHeight: 600,
    });
    expect(dyn.isDynamic).toBe(true);
    expect(dyn.width).toBe(820);
    expect(dyn.height).toBe(600);
    expect(dyn.physicalWidth).toBe(1640);
    expect(dyn.physicalHeight).toBe(1200);
    expect(dyn.orientation).toBe('landscape');
    expect(dyn.splitView.supported).toBe(true);
  });
});

describe('DeviceSettingsStore, Validation, CLI Flags & Theme Projection', () => {
  test('enforces strict precedence defaults < profile < runtime < CLI flags and notifies subscribers', () => {
    const store = new DeviceSettingsStore();
    const notifications: Array<{ keys: readonly string[]; scheme: string }> = [];
    const unsub = store.subscribe((settings, changedKeys) => {
      notifications.push({ keys: changedKeys, scheme: settings.colorScheme });
    });

    expect(store.get().deviceModel).toBe(DEFAULT_DEVICE_SETTINGS.deviceModel);
    expect(store.get().fontSize).toBe(1.0);
    expect(store.get().glassTintAmount).toBe(0.5);

    // Profile overrides defaults
    store.applyProfile(
      {
        deviceModel: 'iphone-16-pro-max',
        colorScheme: 'dark',
        reduceMotion: true,
        fontSize: 1.94,
        largerAccessibilitySizes: true,
      },
      'a11y-dark'
    );
    expect(store.get().deviceModel).toBe('iphone-16-pro-max');
    expect(store.get().colorScheme).toBe('dark');
    expect(store.get().reduceMotion).toBe(true);
    expect(store.get().fontSize).toBe(1.94);

    // Runtime overrides profile
    store.update({
      colorScheme: 'light',
      showTouches: true,
      fontSize: 2.76,
    });
    expect(store.get().colorScheme).toBe('light');
    expect(store.get().showTouches).toBe(true);
    expect(store.get().reduceMotion).toBe(true); // preserved from profile
    expect(store.get().fontSize).toBe(2.76);

    // CLI overrides runtime + profile + defaults
    store.applyCliOverrides([
      '--device',
      'iphone-duo',
      '--posture',
      'open',
      '--color-scheme=dark',
      '--no-show-frame',
      '--font-size',
      '3.12',
      '--a11y-mode',
      'active',
      '--a11y-depth=deep',
    ]);
    const current = store.get();
    expect(current.deviceModel).toBe('iphone-duo');
    expect(current.posture).toBe('open');
    expect(current.colorScheme).toBe('dark');
    expect(current.showFrame).toBe(false);
    expect(current.fontSize).toBe(FONT_SIZE_MAX);
    expect(current.a11yMode).toBe('active');
    expect(current.a11yDepth).toBe('deep');

    // Updating runtime later STILL does not beat CLI layer
    store.update({ colorScheme: 'light', boldText: true });
    expect(store.get().colorScheme).toBe('dark');
    expect(store.get().boldText).toBe(true);

    // Reset with keepCli preserves CLI layer while clearing profile/runtime
    store.reset({ keepCli: true });
    expect(store.get().colorScheme).toBe('dark');
    expect(store.get().boldText).toBe(false);
    expect(store.get().reduceMotion).toBe(false);

    // Full reset restores defaults
    store.reset();
    expect(store.get()).toEqual({
      ...DEFAULT_DEVICE_SETTINGS,
      preferredLanguages: [...DEFAULT_DEVICE_SETTINGS.preferredLanguages],
    });
    expect(notifications.length).toBeGreaterThanOrEqual(5);
    unsub();
  });

  test('validateDeviceSettingsPatch rejects invalid values and unknown keys cleanly', () => {
    const bad = validateDeviceSettingsPatch({
      deviceModel: 'not-a-device',
      fontSize: 5.0,
      glassTintAmount: 1.5,
      colorScheme: 'sepia',
      a11yMode: 'always',
      unknownSetting: true,
    });
    expect(bad.valid).toBe(false);
    expect(bad.errors.length).toBe(6);

    const store = new DeviceSettingsStore();
    expect(() => store.update({ fontSize: 99 })).toThrow(DeviceSettingsValidationError);
  });

  test('parseSettingsCliFlags parses all flag forms and preserves unknown CLI args in rest', () => {
    const parsed = parseSettingsCliFlags([
      '--port',
      '4173',
      '--device=galaxy-s26-ultra',
      '--orientation',
      'landscape',
      '--landscape-side=right',
      '--dark',
      '--bold-text',
      '--no-show-status-bar',
      '--glass-tint=0.85',
      '--language',
      'ko',
      '--preferred-languages=ko-KR,en-US',
      '--region',
      'KR',
      '--3d-mode',
      '--inspect-mode=true',
      'run',
    ]);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rest).toEqual(['--port', '4173', 'run']);
    expect(parsed.patch).toEqual({
      deviceModel: 'galaxy-s26-ultra',
      orientation: 'landscape',
      landscapeSide: 'right',
      colorScheme: 'dark',
      boldText: true,
      showStatusBar: false,
      glassTintAmount: 0.85,
      language: 'ko',
      preferredLanguages: ['ko-KR', 'en-US'],
      region: 'KR',
      threeDMode: true,
      inspectMode: true,
    });
  });

  test('toEffectiveThemeEnvironment resolves auto colorScheme against hostDark and preserves AX fontScale up to 3.12', () => {
    const autoLight = toEffectiveThemeEnvironment(DEFAULT_DEVICE_SETTINGS, false);
    expect(autoLight.colorScheme).toBe('light');
    expect(autoLight.dynamicTypeScale).toBe(1.0);
    expect(autoLight.fontScale).toBe(1.0);
    expect(autoLight.isAccessibilitySize).toBe(false);

    const autoDark = toEffectiveThemeEnvironment(DEFAULT_DEVICE_SETTINGS, true);
    expect(autoDark.colorScheme).toBe('dark');

    const ax5 = toEffectiveThemeEnvironment(
      {
        ...DEFAULT_DEVICE_SETTINGS,
        colorScheme: 'dark',
        fontSize: 3.12,
        largerAccessibilitySizes: true,
        increaseContrast: true,
        reduceMotion: true,
        glassTintAmount: 0.2,
      },
      false
    );
    expect(ax5.colorScheme).toBe('dark');
    expect(ax5.dynamicTypeScale).toBe(1.5); // ThemeEnvironment clamped range
    expect(ax5.fontScale).toBe(3.12); // Full Apple AX5 scale
    expect(ax5.isAccessibilitySize).toBe(true);
    expect(ax5.increaseContrast).toBe(true);
    expect(ax5.reduceMotion).toBe(true);
    expect(ax5.glassTintAmount).toBe(0.2);
  });
});

describe('OpenPeachConfig Loader, Precedence, Remap, URL Serialization & Warnings', () => {
  test('findOpenPeachConfigFile prefers openpeach.config.* over peach.config.* and respects stopAtGitRoot', () => {
    const outer = makeTempDir('op-cfg-outer-');
    writeFileRecursive(path.join(outer, 'openpeach.config.ts'), 'export default {};\n');

    const repo = path.join(outer, 'repo');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    const nested = path.join(repo, 'apps', 'mobile');
    fs.mkdirSync(nested, { recursive: true });

    // Stops at .git root so outer config is NOT picked up
    expect(findOpenPeachConfigFile(nested, true)).toBeNull();
    // Without stopAtGitRoot, finds outer config
    expect(findOpenPeachConfigFile(nested, false)).toBe(path.join(outer, 'openpeach.config.ts'));

    // Fallback to peach.config.ts inside repo
    const peachPath = path.join(repo, 'peach.config.ts');
    writeFileRecursive(peachPath, 'export default {};\n');
    expect(findOpenPeachConfigFile(nested, true)).toBe(peachPath);

    // openpeach.config.ts takes precedence over peach.config.ts in same directory
    const openpeachPath = path.join(repo, 'openpeach.config.ts');
    writeFileRecursive(openpeachPath, 'export default {};\n');
    expect(findOpenPeachConfigFile(nested, true)).toBe(openpeachPath);
  });

  test('loadOpenPeachConfig validates unknown top-level keys and rejects path traversal outside project root', async () => {
    const badKeyDir = makeTempDir('op-cfg-badkey-');
    writeFileRecursive(
      path.join(badKeyDir, 'openpeach.config.ts'),
      'export default { unknownTopLevel: 123, anotherBad: true };\n'
    );

    let caught: Error | null = null;
    try {
      await loadOpenPeachConfig(badKeyDir);
    } catch (err) {
      caught = err as Error;
    }
    expect(caught).toBeInstanceOf(OpenPeachConfigError);
    expect(caught?.message).toContain('unknownTopLevel');
    for (const allowed of ALLOWED_OPENPEACH_CONFIG_KEYS) {
      expect(caught?.message).toContain(allowed);
    }

    const traversalDir = makeTempDir('op-cfg-traversal-');
    writeFileRecursive(
      path.join(traversalDir, 'openpeach.config.ts'),
      'export default { modules: { "analytics": { file: "../../etc/passwd" } } };\n'
    );
    await expect(loadOpenPeachConfig(traversalDir)).rejects.toThrow(OpenPeachConfigError);
  });

  test('loadOpenPeachConfig enforces stub precedence (app config > stub package > library package.json) and semver checks', async () => {
    const projectDir = makeTempDir('op-cfg-precedence-');

    // App config overrides maps MapView + adds analytics inline override + profile
    writeFileRecursive(
      path.join(projectDir, 'stubs', 'app-map-view.ts'),
      'export const AppMapView = () => null;\n'
    );
    writeFileRecursive(
      path.join(projectDir, 'openpeach.config.ts'),
      `export default {
        modules: {
          'react-native-analytics': 'noop',
          'react-native-analytics/tracker': { inline: { track: 'mocked' } },
          'legacy-sdk': false,
        },
        packages: {
          'react-native-maps': {
            views: { AIRMap: './stubs/app-map-view.ts' },
          },
        },
        env: { API_BASE: 'https://api.prod.example' },
        profiles: {
          tabletDark: { deviceModel: 'ipad-pro-13', colorScheme: 'dark', fontSize: 1.5 },
        },
        network: {
          remap: { 'api.prod.example': '127.0.0.1:4000' },
        },
        open: { scheme: 'MyApp', configuration: 'Debug' },
        versions: { runtime: '1.0.0' },
      };\n`
    );

    // Library 1: react-native-maps@1.14.0 with library manifest stub
    writeFileRecursive(
      path.join(projectDir, 'node_modules', 'react-native-maps', 'package.json'),
      JSON.stringify({
        name: 'react-native-maps',
        version: '1.14.0',
        openpeach: {
          modules: { AIRMapModule: './lib-map-mod.js', ExtraModule: './lib-extra.js' },
          views: { AIRMap: './lib-map-view.js', AIRMarker: './lib-marker.js' },
        },
      })
    );

    // Stub package 1: matching semver range ^1.10.0 for react-native-maps
    writeFileRecursive(
      path.join(projectDir, 'node_modules', 'openpeach-stub-react-native-maps', 'package.json'),
      JSON.stringify({
        name: 'openpeach-stub-react-native-maps',
        version: '0.2.0',
        openpeach: {
          target: 'react-native-maps',
          versions: '^1.10.0',
          modules: { AIRMapModule: './stub-map-mod.js' },
          views: { AIRMap: './stub-map-view.js', AIRMarker: './stub-marker.js' },
        },
      })
    );

    // Library 2: react-native-video@6.0.0 + incompatible peach-stub-react-native-video requiring ^5.0.0
    writeFileRecursive(
      path.join(projectDir, 'node_modules', 'react-native-video', 'package.json'),
      JSON.stringify({
        name: 'react-native-video',
        version: '6.0.0',
        peach: {
          views: { RCTVideo: './lib-video.js' },
        },
      })
    );
    writeFileRecursive(
      path.join(projectDir, 'node_modules', 'peach-stub-react-native-video', 'package.json'),
      JSON.stringify({
        name: 'peach-stub-react-native-video',
        version: '0.1.0',
        peach: {
          target: 'react-native-video',
          versions: '^5.0.0',
          views: { RCTVideo: './old-stub-video.js' },
        },
      })
    );

    const loaded = await loadOpenPeachConfig(projectDir);
    expect(loaded.configPath).toBe(path.join(projectDir, 'openpeach.config.ts'));
    expect(loaded.isLegacyPeachConfig).toBe(false);

    // 1. App config beats stub package and library manifest for AIRMap
    const mapViewStub = resolvePackageNativeStub('react-native-maps', 'view', 'AIRMap', loaded);
    expect(mapViewStub?.precedenceSource).toBe('app-config');
    expect(mapViewStub?.filePath).toBe(path.join(projectDir, 'stubs', 'app-map-view.ts'));

    // 2. Stub package beats library manifest for AIRMapModule and AIRMarker
    const mapModStub = resolvePackageNativeStub('react-native-maps', 'module', 'AIRMapModule', loaded);
    expect(mapModStub?.precedenceSource).toBe('stub-package');
    expect(mapModStub?.providerName).toBe('openpeach-stub-react-native-maps');
    expect(mapModStub?.filePath).toBe(
      path.join(projectDir, 'node_modules', 'openpeach-stub-react-native-maps', 'stub-map-mod.js')
    );

    // 3. Library manifest supplies ExtraModule when neither app config nor stub package defines it
    const extraStub = resolvePackageNativeStub('react-native-maps', 'module', 'ExtraModule', loaded);
    expect(extraStub?.precedenceSource).toBe('library-manifest');
    expect(extraStub?.filePath).toBe(
      path.join(projectDir, 'node_modules', 'react-native-maps', 'lib-extra.js')
    );

    // 4. Incompatible semver stub package (^5.0.0 vs 6.0.0) is skipped with warning, falling back to library manifest
    expect(
      loaded.warnings.some((w) => w.code === 'OPENPEACH_CONFIG_STUB_VERSION_MISMATCH')
    ).toBe(true);
    const videoStub = resolvePackageNativeStub('react-native-video', 'view', 'RCTVideo', loaded);
    expect(videoStub?.precedenceSource).toBe('library-manifest');
    expect(videoStub?.filePath).toBe(
      path.join(projectDir, 'node_modules', 'react-native-video', 'lib-video.js')
    );

    // 5. Longest-key-first module fragment matching
    const specificMatch = resolveModuleOverride(
      '/repo/node_modules/react-native-analytics/tracker.ts',
      loaded
    );
    expect(specificMatch?.matchedKey).toBe('react-native-analytics/tracker');
    expect(specificMatch?.kind).toBe('inline');
    expect(specificMatch?.inlineExports).toEqual({ track: 'mocked' });

    const generalMatch = resolveModuleOverride(
      '/repo/node_modules/react-native-analytics/index.js',
      loaded
    );
    expect(generalMatch?.matchedKey).toBe('react-native-analytics');
    expect(generalMatch?.kind).toBe('noop');

    const disabledMatch = resolveModuleOverride('legacy-sdk/client', loaded);
    expect(disabledMatch?.kind).toBe('disabled');
  });

  test('applyNetworkRemap, mergeOpenPeachConfig, URL serialization, semver & applicability warnings', () => {
    const remap = {
      'localhost:3000': '127.0.0.1:4500',
      'api.prod.example': 'staging.example.com:8443',
      'legacy.example.com:8080': 'https://modern.example.com',
    };

    expect(applyNetworkRemap('http://localhost:3000/v1/users?active=1#top', remap)).toBe(
      'http://127.0.0.1:4500/v1/users?active=1#top'
    );
    expect(applyNetworkRemap('https://api.prod.example/graphql?q=1', remap)).toBe(
      'https://staging.example.com:8443/graphql?q=1'
    );
    expect(applyNetworkRemap('http://legacy.example.com:8080/health', remap)).toBe(
      'https://modern.example.com/health'
    );
    expect(applyNetworkRemap('https://untouched.example/a', remap)).toBe(
      'https://untouched.example/a'
    );

    // Semver ranges
    expect(satisfiesSemverRange('1.4.2', '^1.2.0')).toBe(true);
    expect(satisfiesSemverRange('2.0.0', '^1.2.0')).toBe(false);
    expect(satisfiesSemverRange('1.2.9', '~1.2.3')).toBe(true);
    expect(satisfiesSemverRange('1.3.0', '~1.2.3')).toBe(false);
    expect(satisfiesSemverRange('1.5.0', '>=1.0.0 <2.0.0')).toBe(true);
    expect(satisfiesSemverRange('3.1.0', '^1.0.0 || >=3.0.0')).toBe(true);

    // Merge + PeachConfig type alias
    const base: PeachConfig = {
      env: { A: '1', B: '2' },
      network: { remap: { 'a.local': '127.0.0.1:1111' } },
      packages: { pkg: { modules: { ModA: 'noop' } } },
      open: { scheme: 'Base' },
    };
    const override: OpenPeachConfig = {
      env: { B: '20', C: '30' },
      network: { remap: { 'b.local': '127.0.0.1:2222' } },
      packages: { pkg: { views: { ViewB: 'noop' } } },
      versions: { runtime: '2.0.0' },
      profiles: { dark: { colorScheme: 'dark' } },
    };
    const merged = mergeOpenPeachConfig(base, override);
    expect(merged.env).toEqual({ A: '1', B: '20', C: '30' });
    expect(merged.packages?.pkg).toEqual({
      modules: { ModA: 'noop' },
      views: { ViewB: 'noop' },
    });

    // URL serialization strips CLI-only keys (versions, profiles, open)
    const qs = serializeConfigForUrl(merged);
    expect(qs).toContain('openpeach_config=');
    const roundTripped = parseConfigFromUrl(qs);
    expect(roundTripped.env).toEqual({ A: '1', B: '20', C: '30' });
    expect(roundTripped.network?.remap).toEqual({
      'a.local': '127.0.0.1:1111',
      'b.local': '127.0.0.1:2222',
    });
    expect(roundTripped.versions).toBeUndefined();
    expect(roundTripped.profiles).toBeUndefined();
    expect(roundTripped.open).toBeUndefined();

    // Applicability warnings per appKind
    const swiftWarnings = checkConfigApplicabilityWarnings(
      {
        modules: { foo: 'noop' },
        packages: { bar: 'noop' },
        open: { variant: 'debug', activity: '.MainActivity' },
        versions: { kotlinSdk: '2.0.0' },
      },
      'swift'
    );
    expect(swiftWarnings.map((w) => w.key)).toEqual([
      'modules',
      'packages',
      'open.variant',
      'open.activity',
      'versions.kotlinSdk',
    ]);

    const androidWarnings = checkConfigApplicabilityWarnings(
      {
        modules: { foo: 'noop' },
        open: { scheme: 'MyApp', target: 'MyApp', configuration: 'Release' },
        versions: { swiftSdk: '6.0' },
      },
      'android'
    );
    expect(androidWarnings.map((w) => w.key)).toEqual([
      'modules',
      'open.scheme',
      'open.target',
      'open.configuration',
      'versions.swiftSdk',
    ]);

    const rnWarnings = checkConfigApplicabilityWarnings(
      { modules: { foo: 'noop' }, packages: { bar: 'noop' }, env: { X: '1' } },
      'rn'
    );
    expect(rnWarnings).toEqual([]);
  });

  test('P0-3 & P1-12: symlink escape rejection, ..foo allowance, URL config path rejection, npm pkg traversal guard, semver prerelease, and IPv6 remap', async () => {
    // 1. Symlink escape outside project root must be rejected; valid `..foo` filename inside root allowed
    const projectDir = makeTempDir('op-cfg-symlink-');
    const outsideDir = makeTempDir('op-cfg-outside-');
    const secretFile = path.join(outsideDir, 'secret.ts');
    writeFileRecursive(secretFile, 'export const secret = 1;\n');
    fs.mkdirSync(path.join(projectDir, 'stubs'), { recursive: true });
    fs.symlinkSync(secretFile, path.join(projectDir, 'stubs', 'link-out.ts'));
    writeFileRecursive(path.join(projectDir, 'stubs', '..foo.ts'), 'export const ok = 1;\n');

    writeFileRecursive(
      path.join(projectDir, 'openpeach.config.ts'),
      'export default { modules: { "evil": { file: "./stubs/link-out.ts" } } };\n'
    );
    await expect(loadOpenPeachConfig(projectDir)).rejects.toThrow(OpenPeachConfigError);

    const dotDotDir = makeTempDir('op-cfg-dotdot-');
    writeFileRecursive(path.join(dotDotDir, '..foo.ts'), 'export const ok = 1;\n');
    writeFileRecursive(
      path.join(dotDotDir, 'openpeach.config.ts'),
      'export default { modules: { "ok": { file: "./..foo.ts" } } };\n'
    );
    const loadedDotDot = await loadOpenPeachConfig(dotDotDir);
    expect(loadedDotDot.config.modules?.ok).toEqual({
      file: path.join(dotDotDir, '..foo.ts'),
    });

    // 2. parseConfigFromUrl rejects untrusted host filesystem path fields and invalid schema
    const urlWithModuleFile = `openpeach_config=${encodeURIComponent(
      JSON.stringify({ modules: { analytics: { file: '/etc/passwd' } } })
    )}`;
    expect(() => parseConfigFromUrl(urlWithModuleFile)).toThrow(OpenPeachConfigError);

    const urlWithPkgSource = `openpeach_config=${encodeURIComponent(
      JSON.stringify({ packages: { maps: { source: '../../evil.js' } } })
    )}`;
    expect(() => parseConfigFromUrl(urlWithPkgSource)).toThrow(OpenPeachConfigError);

    const urlWithPkgModuleFile = `openpeach_config=${encodeURIComponent(
      JSON.stringify({ packages: { maps: { modules: { MapMod: './local.js' } } } })
    )}`;
    expect(() => parseConfigFromUrl(urlWithPkgModuleFile)).toThrow(OpenPeachConfigError);

    const urlWithPkgViewFile = `openpeach_config=${encodeURIComponent(
      JSON.stringify({ packages: { maps: { views: { MapView: '/tmp/v.js' } } } })
    )}`;
    expect(() => parseConfigFromUrl(urlWithPkgViewFile)).toThrow(OpenPeachConfigError);

    const urlWithUnknownKey = `openpeach_config=${encodeURIComponent(
      JSON.stringify({ bogusKey: true })
    )}`;
    expect(() => parseConfigFromUrl(urlWithUnknownKey)).toThrow(OpenPeachConfigError);

    // Valid URL config with noop/inline/env/network works and strips CLI-only keys
    const validUrlQs = `openpeach_config=${encodeURIComponent(
      JSON.stringify({
        modules: { analytics: 'noop', tracker: { inline: { ok: true } }, legacy: false },
        packages: { maps: { modules: { Mod: 'noop' }, views: { View: 'noop' } } },
        env: { MODE: 'qa' },
        network: { remap: { 'api.example.com': '127.0.0.1:4000' } },
        versions: { runtime: '9.9.9' },
        profiles: { dark: { colorScheme: 'dark' } },
        open: { scheme: 'Ignored' },
      })
    )}`;
    const parsedValid = parseConfigFromUrl(validUrlQs);
    expect(parsedValid.env).toEqual({ MODE: 'qa' });
    expect(parsedValid.versions).toBeUndefined();
    expect(parsedValid.profiles).toBeUndefined();
    expect(parsedValid.open).toBeUndefined();

    // 3. readInstalledPackageVersion ignores traversal targetPkg names
    const nmTraversalDir = makeTempDir('op-cfg-nm-trav-');
    writeFileRecursive(
      path.join(nmTraversalDir, 'package.json'),
      JSON.stringify({ name: 'root-app', version: '99.0.0' })
    );
    writeFileRecursive(
      path.join(nmTraversalDir, 'node_modules', 'openpeach-stub-trav', 'package.json'),
      JSON.stringify({
        name: 'openpeach-stub-trav',
        version: '1.0.0',
        openpeach: {
          target: '..',
          versions: '^1.0.0',
          modules: { Mod: 'noop' },
        },
      })
    );
    const loadedTrav = await loadOpenPeachConfig(nmTraversalDir);
    // Because `..` is rejected by npm package name regex, root package.json (99.0.0) is NOT read as mismatch
    expect(
      loadedTrav.warnings.some((w) => w.code === 'OPENPEACH_CONFIG_STUB_VERSION_MISMATCH')
    ).toBe(false);

    // 4. Semver prerelease rule (npm node-semver semantics)
    expect(satisfiesSemverRange('1.2.4-alpha.1', '^1.2.3')).toBe(false);
    expect(satisfiesSemverRange('2.0.0-beta.1', '>=1.0.0')).toBe(false);
    expect(satisfiesSemverRange('1.2.3-beta.1', '^1.2.3-alpha.1')).toBe(true);
    expect(satisfiesSemverRange('1.2.4-alpha.1', '^1.2.3-alpha.1')).toBe(false);
    expect(satisfiesSemverRange('1.2.3-alpha.2', '>=1.2.3-alpha.1 <2.0.0')).toBe(true);
    expect(satisfiesSemverRange('1.2.3', '^1.2.3-alpha.1')).toBe(true);

    // 5. IPv6 host & host:port network remapping
    expect(
      applyNetworkRemap('http://[::1]:8080/v1/test', { '[::1]': '127.0.0.1' })
    ).toBe('http://127.0.0.1:8080/v1/test');
    expect(
      applyNetworkRemap('http://[::1]:8080/v1/test', { '[::1]:8080': '127.0.0.1:9000' })
    ).toBe('http://127.0.0.1:9000/v1/test');
    expect(
      applyNetworkRemap('http://[::1]:8080/v1/test', { '[::1]:8080': 'api.local' })
    ).toBe('http://api.local/v1/test');
  });
});
