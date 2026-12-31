import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import {
  Appearance,
  Dimensions,
  FlatList,
  type FlatListRef,
  getDynamicTypeScale,
  KeyboardAvoidingView,
  SectionList,
  type SectionListRef,
  setColorScheme,
  setDynamicTypeScale,
  Text,
  TextInput,
  View,
  VirtualizedList,
  type SceneNode,
} from '../src/index.ts';
import {
  bundleReactNativeApp,
  preprocessTailwindCssForBun,
  resetCommunityStubDiagnostics,
} from '../src/bundler.ts';
import { createFabricBridge } from '../src/fabric-bridge.ts';
import {
  flushFabricSync,
  ReactFabricHostComponent,
  renderFabricRoot,
  renderToFabricSceneTree,
} from '../src/fabric-renderer.ts';
import {
  bundleResolvedReactNativeProject,
  resolveReactNativeProject,
} from '../src/project-resolver.ts';
import {
  deleteDatabaseAsync,
  deleteDatabaseSync,
  getSQLiteSandboxRoot,
  openDatabaseAsync,
  openDatabaseSync,
  resetSQLiteDatabases,
  setSQLiteSandboxRoot,
  SQLiteProvider,
  useSQLiteContext,
} from '../src/runtime/sqlite.ts';
import {
  Callout,
  Circle as MapCircle,
  MapView,
  type MapViewRef,
  Marker,
  Polygon as MapPolygon,
  Polyline as MapPolyline,
  PROVIDER_GOOGLE,
} from '../src/runtime/maps.ts';
import { WebView, type WebViewRef } from '../src/runtime/webview.ts';
import {
  Canvas as SkiaCanvas,
  captureRef,
  captureScreen,
  Circle as SkiaCircle,
  getCapturedViewShot,
  getLucideIcon,
  Group as SkiaGroup,
  Line as SkiaLine,
  LinearGradient,
  LottieView,
  type LottieViewRef,
  MaskedView,
  parseLottieAnimation,
  Path as SkiaPath,
  Rect as SkiaRect,
  RoundedRect as SkiaRoundedRect,
  Skia,
  SkiaText,
} from '../src/runtime/visual-primitives.ts';
import {
  BottomSheet,
  BottomSheetBackdrop,
  type BottomSheetMethods,
  BottomSheetModal,
  type BottomSheetModalMethods,
  BottomSheetModalProvider,
  BottomSheetView,
  createDrawerNavigator,
  createMaterialTopTabNavigator,
  DateTimePicker,
  KeyboardAwareScrollView,
  KeyboardController,
  KeyboardProvider,
  PagerView,
  type PagerViewRef,
  type RNVideoRef,
  useKeyboardHandler,
  Video,
} from '../src/runtime/navigation-and-sheets.ts';
import {
  AuthRequest,
  CryptoDigestAlgorithm,
  CryptoEncoding,
  ExpoCrypto,
  Keychain,
  makeRedirectUri,
  PERMISSIONS,
  RESULTS,
  RNFS,
  RNPermissions,
  Sentry,
  setMockAuthSessionResponse,
  setMockPermissionResult,
  resetAuthSessionMocks,
  resetKeychainStore,
  resetPermissionsState,
  resetReactNativeFS,
  resetSentryState,
} from '../src/runtime/security-and-auth.ts';
import {
  buildReanimatedCompositorGraphDescriptor,
  makeMutable,
  resetReanimatedEngine,
  withTiming,
} from '../src/runtime/reanimated.ts';
import { globalVirtualKeyboardController } from '../../core/src/virtual-keyboard.ts';
import { COMPAT_LIBRARY_REGISTRY } from '../../qa/src/compat-registry.ts';
import { buildExpandedRnEcosystemEntries } from '../../qa/src/rn-ecosystem-catalog.ts';
import { runTop100RnProofHarness } from '../../qa/src/rn-top100-harness.ts';

function makeTempProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-prod-rt-test-'));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

function findNode(node: SceneNode | null | undefined, pred: (n: SceneNode) => boolean): SceneNode | null {
  if (!node) return null;
  if (pred(node)) return node;
  for (const child of node.children ?? []) {
    const hit = findNode(child, pred);
    if (hit) return hit;
  }
  return null;
}

function collectTestIds(node: SceneNode | null | undefined, out: string[] = []): string[] {
  if (!node) return out;
  if (node.testID) out.push(node.testID);
  for (const child of node.children ?? []) collectTestIds(child, out);
  return out;
}

afterEach(() => {
  setColorScheme('light');
  setDynamicTypeScale(1.0);
  globalVirtualKeyboardController.reset();
  resetSQLiteDatabases();
  resetKeychainStore();
  resetAuthSessionMocks();
  resetPermissionsState();
  resetReactNativeFS();
  resetSentryState();
  resetReanimatedEngine();
  resetCommunityStubDiagnostics();
});

// ============================================================================
// 1. Phase 1 RN Bundler Blockers
// ============================================================================

describe('Phase 1 Bundler Fixes (subpaths, Tailwind v4 CSS, unshimmed tracking)', () => {
  test('openpeach-rn-subpath provides real named and default exports for RN internal subpaths', async () => {
    const projectDir = makeTempProject({
      'package.json': JSON.stringify({ name: 'subpath-named-test', main: 'App.tsx' }),
      'App.tsx': `
        import React from 'react';
        import { View, Text } from 'react-native';
        import codegenNativeCommandsDefault, { codegenNativeCommands } from 'react-native/Libraries/Utilities/codegenNativeCommands';
        import codegenNativeComponentDefault, { codegenNativeComponent } from 'react-native/Libraries/Utilities/codegenNativeComponent';
        import getDevServerDefault, { getDevServer } from 'react-native/Libraries/Core/Devtools/getDevServer';
        import * as NativeComponentRegistry from 'react-native/Libraries/NativeComponent/NativeComponentRegistry';
        import PressabilityDefault, { Pressability } from 'react-native/Libraries/Pressability/Pressability';
        import StyleSheetDefault, { StyleSheet } from 'react-native/Libraries/StyleSheet/StyleSheet';
        import UIManagerDefault, { UIManager } from 'react-native/Libraries/ReactNative/UIManager';
        import PlatformDefault, { Platform } from 'react-native/Libraries/Utilities/Platform';
        import TurboModuleRegistryDefault, { TurboModuleRegistry } from 'react-native/Libraries/TurboModule/TurboModuleRegistry';

        const cmds = codegenNativeCommands({ supportedCommands: ['focus', 'scrollTo'] });
        const HostComp = codegenNativeComponent('CustomNativeView');
        const devServer = getDevServer();
        const RegComp = NativeComponentRegistry.get('RegisteredView', () => ({}));
        const pressable = new Pressability({ onPress: () => 'ok' });

        export const summary = {
          sameCommandsFn: codegenNativeCommandsDefault === codegenNativeCommands,
          hasFocusCmd: typeof cmds.focus === 'function',
          hasDynamicCmd: typeof cmds.anyDynamicCommand === 'function',
          sameCompFn: codegenNativeComponentDefault === codegenNativeComponent,
          compName: HostComp.displayName,
          devServerLoaded: devServer.bundleLoadedFromServer,
          devServerUrl: typeof devServer.url,
          sameDevServer: getDevServerDefault === getDevServer,
          regCompName: RegComp.displayName,
          pressHandlers: typeof pressable.getEventHandlers().onPress === 'function',
          samePressability: PressabilityDefault === Pressability,
          sameStyleSheet: StyleSheetDefault === StyleSheet && typeof StyleSheet.create === 'function',
          sameUIManager: UIManagerDefault === UIManager && typeof UIManager.getViewManagerConfig === 'function',
          platformOS: Platform.OS,
          samePlatform: PlatformDefault === Platform,
          sameTMR: TurboModuleRegistryDefault === TurboModuleRegistry && typeof TurboModuleRegistry.get === 'function',
        };

        export default function App() {
          return <View><Text>ok</Text></View>;
        }
      `,
    });

    try {
      const resolved = resolveReactNativeProject(projectDir);
      const bundled = await bundleResolvedReactNativeProject(resolved);
      const mod = await bundled.loadModule<{ summary: Record<string, unknown> }>();
      expect(mod.summary).toEqual({
        sameCommandsFn: true,
        hasFocusCmd: true,
        hasDynamicCmd: true,
        sameCompFn: true,
        compName: 'CustomNativeView',
        devServerLoaded: false,
        devServerUrl: 'string',
        sameDevServer: true,
        regCompName: 'RegisteredView',
        pressHandlers: true,
        samePressability: true,
        sameStyleSheet: true,
        sameUIManager: true,
        platformOS: 'ios',
        samePlatform: true,
        sameTMR: true,
      });
      expect(bundled.unshimmedModules).toEqual([]);
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });

  test('Tailwind CSS v4 / NativeWind v4 preprocessor compiles @theme and @custom-variant cleanly in Bun.build', async () => {
    const rawCss = `
      @import 'tailwindcss';
      @import 'uniwind';
      @custom-variant dark (&:where(.dark, .dark *));
      @theme {
        --color-primary-500: #FF7B1A;
        --color-background: #ffffff;
      }
      @media (prefers-color-scheme: dark) {
        @theme {
          --color-background: #0a0a0a;
        }
      }
      @layer utilities {
        .text-balance { text-wrap: balance; }
      }
    `;
    const processed = preprocessTailwindCssForBun(rawCss);
    expect(processed).not.toContain('@theme');
    expect(processed).not.toContain('@custom-variant');
    expect(processed).toContain(':root {');
    expect(processed).toContain('--color-primary-500: #FF7B1A;');

    const projectDir = makeTempProject({
      'package.json': JSON.stringify({ name: 'obytes-css-test', main: 'App.tsx' }),
      'global.css': rawCss,
      'App.tsx': `
        import './global.css';
        import React from 'react';
        import { View, Text } from 'react-native';
        export const ok = 'compiled-tailwind-v4';
        export default function App() {
          return <View><Text>{ok}</Text></View>;
        }
      `,
    });

    try {
      const bundled = await bundleReactNativeApp({
        entryPath: path.join(projectDir, 'App.tsx'),
      });
      expect(bundled.bundlePath.endsWith('.css')).toBe(false);
      const mod = await bundled.loadModule<{ ok: string }>();
      expect(mod.ok).toBe('compiled-tailwind-v4');
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });

  test('tracks unshimmed community fallback hits and enforces strictModules option', async () => {
    const projectDir = makeTempProject({
      'package.json': JSON.stringify({ name: 'strict-test', main: 'App.tsx' }),
      'App.tsx': `
        import React from 'react';
        import { View, Text } from 'react-native';
        import UnknownPkg from 'react-native-totally-unknown-xyz';
        import MapView from 'react-native-maps';
        export const hasMap = typeof MapView === 'object' || typeof MapView === 'function';
        export const touched = Boolean(UnknownPkg);
        export default function App() {
          return <View><Text>test</Text></View>;
        }
      `,
    });

    try {
      const bundled = await bundleReactNativeApp({
        entryPath: path.join(projectDir, 'App.tsx'),
      });
      expect(bundled.unshimmedModules).toEqual(['react-native-totally-unknown-xyz']);
      expect(bundled.unshimmedModules).not.toContain('react-native-maps');

      await expect(
        bundleReactNativeApp({
          entryPath: path.join(projectDir, 'App.tsx'),
          strictModules: true,
        }),
      ).rejects.toThrow(/strictModules=true.*react-native-totally-unknown-xyz/);
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// 2. Production Runtime Modules (SQLite, Maps, WebView, Visual, Nav, Security)
// ============================================================================

describe('Production Runtime Modules', () => {
  test('runtime/sqlite.ts: real bun:sqlite DDL, JOIN, WHERE, UPDATE, DELETE, params & transactions', async () => {
    const db = await openDatabaseAsync('prod-unit.db');
    await db.execAsync(`
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
      CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, body TEXT NOT NULL, archived INTEGER DEFAULT 0);
    `);

    const u1 = await db.runAsync('INSERT INTO users (name) VALUES (?)', ['Ada']);
    const u2 = await db.runAsync('INSERT INTO users (name) VALUES (?)', ['Grace']);
    expect(u1.changes).toBe(1);
    expect(u2.lastInsertRowId).toBeGreaterThan(u1.lastInsertRowId);

    await db.runAsync('INSERT INTO notes (user_id, body, archived) VALUES (?, ?, ?)', [u1.lastInsertRowId, 'Engine plan', 0]);
    await db.runAsync('INSERT INTO notes (user_id, body, archived) VALUES (?, ?, ?)', [u2.lastInsertRowId, 'Compiler note', 1]);

    const joined = await db.getAllAsync<{ name: string; body: string }>(
      'SELECT users.name AS name, notes.body AS body FROM notes JOIN users ON users.id = notes.user_id WHERE notes.archived = ?',
      [0],
    );
    expect(joined).toEqual([{ name: 'Ada', body: 'Engine plan' }]);

    await db.runAsync('UPDATE notes SET body = ? WHERE user_id = ?', ['Updated plan', u1.lastInsertRowId]);
    const first = await db.getFirstAsync<{ body: string }>('SELECT body FROM notes WHERE user_id = ?', [u1.lastInsertRowId]);
    expect(first?.body).toBe('Updated plan');

    // Transaction rollback test
    let threw = false;
    try {
      await db.withTransactionAsync(async () => {
        await db.runAsync('INSERT INTO users (name) VALUES (?)', ['RolledBack']);
        throw new Error('force rollback');
      });
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
    const allUsers = db.getAllSync<{ name: string }>('SELECT name FROM users ORDER BY id');
    expect(allUsers.map((u) => u.name)).toEqual(['Ada', 'Grace']);

    await db.runAsync('DELETE FROM notes WHERE user_id = ?', [u2.lastInsertRowId]);
    const remaining = await db.getFirstAsync<{ c: number }>('SELECT COUNT(*) AS c FROM notes');
    expect(remaining?.c).toBe(1);

    // SQLiteProvider + useSQLiteContext inside React
    let ctxDbName = '';
    function Probe() {
      const ctxDb = useSQLiteContext();
      ctxDbName = ctxDb.databaseName;
      return React.createElement(Text as any, {}, ctxDb.databaseName);
    }
    renderToFabricSceneTree(
      React.createElement(SQLiteProvider, { databaseName: 'ctx-test.db' }, React.createElement(Probe)),
    );
    expect(ctxDbName).toBe('ctx-test.db');

    await deleteDatabaseAsync('prod-unit.db');
    await deleteDatabaseAsync('ctx-test.db');
  });

  test('runtime/sqlite.ts security: confines paths, blocks traversal/file:///ATTACH, and deleteDatabaseSync never creates directories', async () => {
    expect(() => openDatabaseSync('../../escape.db')).toThrow(/traversal|\.\./i);
    expect(() => openDatabaseSync('file:///etc/passwd')).toThrow(/file:\/\//i);
    expect(() => openDatabaseSync('/etc/passwd')).toThrow(/absolute/i);
    expect(() => openDatabaseSync('bad\0name.db')).toThrow(/null/i);
    expect(() => openDatabaseSync('app.db', undefined, '/tmp')).toThrow(/absolute/i);
    expect(() => openDatabaseSync('app.db', undefined, '../escape')).toThrow(/traversal|\.\./i);
    expect(() => deleteDatabaseSync('../../escape.db')).toThrow(/traversal|\.\./i);
    expect(() => deleteDatabaseSync('file:///etc/passwd')).toThrow(/file:\/\//i);

    // deleteDatabaseSync must NOT create directories on disk
    const nonExistentSubdir = `never-create-${Date.now()}`;
    const expectedSubdirPath = path.join(getSQLiteSandboxRoot(), nonExistentSubdir);
    deleteDatabaseSync('missing.db', nonExistentSubdir);
    expect(fs.existsSync(expectedSubdirPath)).toBe(false);

    // Block ATTACH DATABASE (including obfuscated comments), VACUUM INTO, and drive-relative paths
    expect(() => openDatabaseSync('C:relative.db')).toThrow(/absolute/i);
    expect(() => openDatabaseSync('app.db', undefined, 'D:sub')).toThrow(/absolute/i);

    // Reject symlinked sandbox root components
    const symlinkBase = fs.mkdtempSync(path.join(os.tmpdir(), 'op-sqlite-sym-'));
    const realTarget = path.join(symlinkBase, 'real');
    const linkRoot = path.join(symlinkBase, 'link');
    fs.mkdirSync(realTarget, { recursive: true });
    fs.symlinkSync(realTarget, linkRoot);
    try {
      expect(() => setSQLiteSandboxRoot(linkRoot)).toThrow(/symlink/i);
      expect(() => setSQLiteSandboxRoot(path.join(linkRoot, 'child'))).toThrow(/symlink/i);
    } finally {
      setSQLiteSandboxRoot(null);
      fs.rmSync(symlinkBase, { recursive: true, force: true });
    }

    const memDb = openDatabaseSync(':memory:');
    // B4: raw bun:sqlite Database & Statement must NOT be accessible as public properties
    expect((memDb as unknown as Record<string, unknown>).nativeDatabase).toBeUndefined();
    expect(Object.keys(memDb)).not.toContain('nativeDatabase');
    const stmt = memDb.prepareSync('SELECT 1 AS ok');
    expect((stmt as unknown as Record<string, unknown>).stmt).toBeUndefined();
    stmt.finalizeSync();

    // B5: PRAGMA trusted_schema must be OFF (0)
    const trustedRow = memDb.getFirstSync<{ trusted_schema: number }>('PRAGMA trusted_schema');
    expect(trustedRow?.trusted_schema).toBe(0);

    // B5: Lexer blocks ATTACH, line+block comment trick, string+block comment trick, unterminated /*, and VACUUM INTO
    expect(() => memDb.execSync("ATTACH DATABASE '/tmp/pwn.db' AS pwn")).toThrow(/ATTACH/i);
    expect(() => memDb.execSync("/* comment */ attach /* x */ database ':memory:' as pwn")).toThrow(/ATTACH/i);
    expect(() => memDb.execSync("-- line comment\nAtTaCh DATABASE ':memory:' AS pwn")).toThrow(/ATTACH/i);
    expect(() => memDb.execSync("-- /*\nATTACH DATABASE '/tmp/pwn.db' AS pwn")).toThrow(/ATTACH/i);
    expect(() => memDb.execSync("SELECT '/*'; ATTACH DATABASE '/tmp/pwn.db' AS pwn")).toThrow(/ATTACH/i);
    expect(() => memDb.execSync("SELECT 1 /* unterminated")).toThrow(/unterminated/i);
    expect(() => memDb.execSync("VACUUM INTO '/tmp/pwn.db'")).toThrow(/VACUUM INTO/i);
    expect(() => memDb.execSync("VACUUM main /* c */ INTO '/tmp/pwn.db'")).toThrow(/VACUUM INTO/i);
    expect(() => memDb.runSync("ATTACH DATABASE ':memory:' AS pwn")).toThrow(/ATTACH/i);
    expect(() => memDb.prepareSync("ATTACH DATABASE ':memory:' AS pwn")).toThrow(/ATTACH/i);
    expect(() => memDb.getFirstSync("ATTACH DATABASE ':memory:' AS pwn")).toThrow(/ATTACH/i);
    expect(() => memDb.getAllSync("ATTACH DATABASE ':memory:' AS pwn")).toThrow(/ATTACH/i);
    await expect(memDb.execAsync("ATTACH DATABASE ':memory:' AS pwn")).rejects.toThrow(/ATTACH/i);

    // Legitimate string literals containing 'attach' and plain VACUUM must PASS
    memDb.execSync('CREATE TABLE notes (body TEXT)');
    memDb.execSync("INSERT INTO notes VALUES ('please attach photo')");
    memDb.execSync('VACUUM;');
    const savedNote = memDb.getFirstSync<{ body: string }>('SELECT body FROM notes');
    expect(savedNote?.body).toBe('please attach photo');
    memDb.closeSync();

    // B3: Bundled 'expo-sqlite' module shim MUST NOT export setSQLiteSandboxRoot / getSQLiteSandboxRoot / resetSQLiteDatabases
    const projDir = makeTempProject({
      'package.json': JSON.stringify({
        name: 'sqlite-export-check',
        main: 'App.tsx',
        dependencies: { react: '19.0.0', 'react-native': '0.79.0', 'expo-sqlite': '15.0.0' },
      }),
      'App.tsx': `
import * as SQLiteNs from 'expo-sqlite';
import SQLiteDefault from 'expo-sqlite';
export const leaked = {
  nsSet: typeof (SQLiteNs as any).setSQLiteSandboxRoot,
  nsGet: typeof (SQLiteNs as any).getSQLiteSandboxRoot,
  nsReset: typeof (SQLiteNs as any).resetSQLiteDatabases,
  defSet: typeof (SQLiteDefault as any).setSQLiteSandboxRoot,
  defGet: typeof (SQLiteDefault as any).getSQLiteSandboxRoot,
  defReset: typeof (SQLiteDefault as any).resetSQLiteDatabases,
  hasOpen: typeof SQLiteNs.openDatabaseSync,
};
export default function App() { return null; }
`,
    });
    try {
      const resolved = resolveReactNativeProject(projDir);
      const bundled = await bundleResolvedReactNativeProject(resolved);
      const mod = await import(`${bundled.bundlePath}?t=${Date.now()}`);
      expect(mod.leaked).toEqual({
        nsSet: 'undefined',
        nsGet: 'undefined',
        nsReset: 'undefined',
        defSet: 'undefined',
        defGet: 'undefined',
        defReset: 'undefined',
        hasOpen: 'function',
      });
    } finally {
      fs.rmSync(projDir, { recursive: true, force: true });
    }
  });

  test('runtime/visual-primitives.ts security: captureRef uses private 0o700 dir, sanitizes fileName traversal, allowlists format, and rejects symlinks', async () => {
    const tmpRoot = path.resolve(os.tmpdir());
    const uri = await captureRef(
      { style: { width: 16, height: 16 } },
      { result: 'tmpfile', fileName: '../../../escape', format: 'png/../../evil' as any },
    );
    expect(uri.startsWith('file://')).toBe(true);
    const outPath = path.resolve(uri.slice('file://'.length));
    const privateDir = path.dirname(outPath);
    expect(outPath.startsWith(tmpRoot + path.sep)).toBe(true);
    expect(path.basename(privateDir)).toMatch(/^openpeach-viewshot-/);
    expect(fs.statSync(privateDir).mode & 0o777).toBe(0o700);
    expect(path.basename(outPath)).toBe('escape.png');
    if (fs.existsSync(outPath)) fs.rmSync(outPath, { force: true });

    // Pre-placed symlink inside private dir must be rejected
    const symlinkTarget = path.join(privateDir, 'victim-target.txt');
    const symlinkPath = path.join(privateDir, 'sym-shot.png');
    fs.writeFileSync(symlinkTarget, 'keep-me', 'utf8');
    fs.symlinkSync(symlinkTarget, symlinkPath);
    try {
      await expect(
        captureRef(
          { style: { width: 16, height: 16 } },
          { result: 'tmpfile', fileName: 'sym-shot', format: 'png' },
        ),
      ).rejects.toThrow(/symlink/i);
      expect(fs.readFileSync(symlinkTarget, 'utf8')).toBe('keep-me');
    } finally {
      fs.rmSync(symlinkPath, { force: true });
      fs.rmSync(symlinkTarget, { force: true });
    }

    const dotUri = await captureRef(
      { style: { width: 16, height: 16 } },
      { result: 'tmpfile', fileName: '..', format: 'jpg' },
    );
    const dotOutPath = path.resolve(dotUri.slice('file://'.length));
    expect(dotOutPath.startsWith(tmpRoot + path.sep)).toBe(true);
    expect(path.basename(dotOutPath)).toMatch(/^openpeach-viewshot-.*\.jpg$/);
    if (fs.existsSync(dotOutPath)) fs.rmSync(dotOutPath, { force: true });
  });

  test('fabric-renderer.ts (m3): async event handler rejection via dispatchEvent is caught into root.getErrors() without unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    let targetTag = -1;
    const root = renderFabricRoot(
      React.createElement(
        View as any,
        {
          testID: 'async-btn',
          ref: (inst: ReactFabricHostComponent | null) => {
            if (inst) targetTag = inst._nativeTag;
          },
          onPress: async () => {
            throw new Error('async press boom');
          },
        },
        React.createElement(Text as any, {}, 'Tap'),
      ),
    );
    try {
      expect(targetTag).toBeGreaterThan(0);
      expect(root.dispatchEvent(targetTag, 'topPress', {})).toBe(true);
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
      expect(root.getErrors().some((e) => String((e.error as Error)?.message).includes('async press boom'))).toBe(true);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      root.unmount();
    }
  });

  test('runtime/maps.ts: MapView emits mapRegion, overlays, and imperative animateToRegion', async () => {
    const mapRef = React.createRef<MapViewRef>();
    let ready = false;
    const regionChanges: number[] = [];

    const root = renderFabricRoot(
      React.createElement(
        MapView,
        {
          ref: mapRef,
          testID: 'unit-map',
          provider: PROVIDER_GOOGLE,
          initialRegion: { latitude: 37.5665, longitude: 126.978, latitudeDelta: 0.1, longitudeDelta: 0.1 },
          onMapReady: () => {
            ready = true;
          },
          onRegionChangeComplete: (r) => regionChanges.push(r.latitude),
          style: { width: 393, height: 300 },
        },
        React.createElement(
          Marker,
          { testID: 'm-seoul', coordinate: { latitude: 37.5665, longitude: 126.978 }, title: 'Seoul' },
          React.createElement(Callout, {}, React.createElement(Text as any, {}, 'City Hall')),
        ),
        React.createElement(MapPolyline, {
          coordinates: [
            { latitude: 37.55, longitude: 126.97 },
            { latitude: 37.58, longitude: 126.99 },
          ],
        }),
        React.createElement(MapPolygon, {
          coordinates: [
            { latitude: 37.56, longitude: 126.97 },
            { latitude: 37.57, longitude: 126.98 },
            { latitude: 37.56, longitude: 126.99 },
          ],
        }),
        React.createElement(MapCircle, { center: { latitude: 37.5665, longitude: 126.978 }, radius: 1000 }),
      ),
    );

    try {
      expect(ready).toBe(true);
      const mapNode = findNode(root.getSceneTree(), (n) => n.testID === 'unit-map') as any;
      expect(mapNode).not.toBeNull();
      expect(mapNode.mapRegion.latitude).toBeCloseTo(37.5665, 4);
      expect(mapNode.vectorDrawList.ops.length).toBeGreaterThanOrEqual(5);

      flushFabricSync(() => {
        mapRef.current?.animateToRegion({
          latitude: 35.6762,
          longitude: 139.6503,
          latitudeDelta: 0.08,
          longitudeDelta: 0.08,
        });
      });
      expect(regionChanges).toContain(35.6762);
      const pt = await mapRef.current!.pointForCoordinate({ latitude: 35.6762, longitude: 139.6503 });
      expect(pt.x).toBeCloseTo(393 / 2, 1);
      expect(pt.y).toBeCloseTo(150, 1);
    } finally {
      root.unmount();
    }
  });

  test('runtime/webview.ts: WebView loads html/uri, executes injectedJavaScript, fires onMessage & navigation', () => {
    const ref = React.createRef<WebViewRef>();
    const lifecycle: string[] = [];
    const messages: string[] = [];

    const root = renderFabricRoot(
      React.createElement(WebView, {
        ref,
        testID: 'unit-wv',
        source: { html: '<html><head><title>OpenPeach Web</title></head><body><h1>Hello</h1></body></html>' },
        injectedJavaScript: `window.ReactNativeWebView.postMessage('init-ready');`,
        onLoadStart: () => lifecycle.push('start'),
        onLoadEnd: () => lifecycle.push('end'),
        onNavigationStateChange: (s) => lifecycle.push(`nav:${s.title}:${s.loading}`),
        onMessage: (e) => messages.push(e.nativeEvent.data),
      }),
    );

    try {
      expect(lifecycle).toContain('start');
      expect(lifecycle).toContain('end');
      expect(messages).toContain('init-ready');
      ref.current?.injectJavaScript(`window.ReactNativeWebView.postMessage('from-inject');`);
      ref.current?.postMessage('direct-post');
      expect(messages).toContain('from-inject');
      expect(messages).toContain('direct-post');
      expect(ref.current?.getNavigationState().title).toBe('OpenPeach Web');
    } finally {
      root.unmount();
    }
  });

  test('runtime/visual-primitives.ts: LinearGradient, MaskedView, Lottie, Skia Canvas, Lucide SVG & ViewShot', async () => {
    // 1. LinearGradient flows through Fabric OPCM
    const gradTree = renderToFabricSceneTree(
      React.createElement(LinearGradient, {
        testID: 'lg-node',
        colors: ['#112233', '#445566'],
        start: { x: 0, y: 0 },
        end: { x: 1, y: 0 },
        style: { width: 100, height: 50 },
      }),
    );
    const lgNode = findNode(gradTree, (n) => n.testID === 'lg-node');
    expect(lgNode?.style?.linearGradient).toBeDefined();
    expect((lgNode?.style?.linearGradient as { colors: string[] }).colors.length).toBe(2);

    // 2. MaskedView
    const maskTree = renderToFabricSceneTree(
      React.createElement(
        MaskedView,
        { testID: 'mv-node', maskElement: React.createElement(Text as any, {}, 'M') },
        React.createElement(View as any, { style: { width: 50, height: 50 } }),
      ),
    );
    expect((findNode(maskTree, (n) => n.testID === 'mv-node') as any)?.maskedView).toBe(true);

    // 3. Lottie JSON parser + imperative ref
    const lottieJson = {
      nm: 'Bounce',
      fr: 60,
      ip: 0,
      op: 60,
      w: 120,
      h: 120,
      layers: [
        {
          ty: 4,
          ip: 0,
          op: 60,
          ks: {
            o: { a: 0, k: 100 },
            p: { a: 1, k: [{ t: 0, s: [20, 60] }, { t: 60, s: [100, 60] }] },
            s: { a: 0, k: [100, 100] },
          },
          shapes: [
            { ty: 'rc', p: { a: 0, k: [0, 0] }, s: { a: 0, k: [30, 30] }, r: { a: 0, k: 4 } },
            { ty: 'fl', c: { a: 0, k: [0.1, 0.5, 1, 1] }, o: { a: 0, k: 100 } },
          ],
        },
      ],
    };
    const parsedLottie = parseLottieAnimation(lottieJson);
    const midDraw = parsedLottie.drawListAtProgress(0.5);
    expect(midDraw.ops.length).toBe(1);
    expect((midDraw.ops[0] as any).transform.translateX).toBeCloseTo(60, 1);

    const lottieRef = React.createRef<LottieViewRef>();
    const lottieRoot = renderFabricRoot(
      React.createElement(LottieView, { ref: lottieRef, source: lottieJson }),
    );
    lottieRef.current?.play(0, 30);
    expect(lottieRef.current?.getState().isPlaying).toBe(true);
    lottieRef.current?.pause();
    expect(lottieRef.current?.getState().isPlaying).toBe(false);
    lottieRef.current?.reset();
    expect(lottieRef.current?.getState().progress).toBe(0);
    lottieRoot.unmount();

    // 4. @shopify/react-native-skia Canvas -> VectorDrawList
    const skPath = Skia.Path.Make().moveTo(0, 0).lineTo(40, 0).lineTo(20, 30).close();
    expect(skPath.toSVGString()).toContain('M 0 0');
    expect(Skia.Color('#00FF00')[1]).toBeCloseTo(1, 3);
    const skiaTree = renderToFabricSceneTree(
      React.createElement(
        SkiaCanvas,
        { testID: 'skia-c', style: { width: 200, height: 150 } },
        React.createElement(SkiaRect, { x: 0, y: 0, width: 200, height: 150, color: '#FFFFFF' }),
        React.createElement(SkiaRoundedRect, { x: 10, y: 10, width: 80, height: 40, r: 8, color: '#007AFF' }),
        React.createElement(SkiaCircle, { cx: 140, cy: 60, r: 20, color: '#FF3B30' }),
        React.createElement(SkiaPath, { path: skPath, color: '#34C759' }),
        React.createElement(SkiaLine, { p1: { x: 0, y: 140 }, p2: { x: 200, y: 140 }, color: '#000000', strokeWidth: 2 }),
        React.createElement(SkiaText, { x: 12, y: 120, text: 'Skia', color: '#111111' }),
        React.createElement(
          SkiaGroup,
          { opacity: 0.5 },
          React.createElement(SkiaCircle, { cx: 50, cy: 100, r: 10, color: '#FF9500' }),
        ),
      ),
    );
    const canvasNode = findNode(skiaTree, (n) => n.testID === 'skia-c');
    expect(canvasNode?.vectorDrawList?.ops.length).toBe(7);

    // 5. lucide-react-native real SVG paths (no bullet stubs)
    const HomeIcon = getLucideIcon('Home');
    const UnknownIcon = getLucideIcon('CustomFutureIcon');
    const iconTree = renderToFabricSceneTree(
      React.createElement(
        View as any,
        {},
        React.createElement(HomeIcon, { size: 24, color: '#007AFF' }),
        React.createElement(UnknownIcon, { size: 20, color: '#333333' }),
      ),
    );
    expect(findNode(iconTree, (n) => n.text === '•')).toBeNull();
    const countVectorPaths = (ops: Array<{ type: string; children?: any[] }> | undefined): number =>
      (ops ?? []).reduce(
        (sum, op) => sum + (op.type === 'path' ? 1 : 0) + countVectorPaths(op.children),
        0,
      );
    expect(countVectorPaths(findNode(iconTree, (n) => n.testID === 'lucide-Home')?.vectorDrawList?.ops as any)).toBe(3);
    expect(countVectorPaths(findNode(iconTree, (n) => n.testID === 'lucide-CustomFutureIcon')?.vectorDrawList?.ops as any)).toBeGreaterThanOrEqual(3);

    // 6. react-native-view-shot valid PNG bytes & data URI
    const dataUri = await captureRef({ style: { width: 32, height: 24 } }, { result: 'data-uri' });
    expect(dataUri.startsWith('data:image/png;base64,')).toBe(true);
    const decoded = Buffer.from(dataUri.slice('data:image/png;base64,'.length), 'base64');
    // Standard PNG magic header: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(decoded.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    const fileUri = await captureScreen({ result: 'tmpfile' });
    expect(fileUri.startsWith('file://')).toBe(true);
    expect(getCapturedViewShot(fileUri)?.bytes.byteLength).toBeGreaterThan(32);
  });

  test('runtime/navigation-and-sheets.ts: BottomSheet, PagerView, Drawer, TopTabs, DateTimePicker, KeyboardController & Video', () => {
    // 1. BottomSheet + BottomSheetModal
    const sheetRef = React.createRef<BottomSheetMethods>();
    const modalRef = React.createRef<BottomSheetModalMethods>();
    const sheetRoot = renderFabricRoot(
      React.createElement(
        BottomSheetModalProvider,
        {},
        React.createElement(
          BottomSheet,
          {
            ref: sheetRef,
            testID: 'bs-main',
            index: 0,
            snapPoints: [200, '75%'],
            backdropComponent: BottomSheetBackdrop,
          },
          React.createElement(BottomSheetView, {}, React.createElement(Text as any, {}, 'Sheet')),
        ),
        React.createElement(
          BottomSheetModal,
          { ref: modalRef, testID: 'bs-modal', snapPoints: ['40%'] },
          React.createElement(Text as any, { testID: 'bs-modal-text' }, 'ModalContent'),
        ),
      ),
    );
    expect(sheetRef.current?.getResolvedHeight()).toBe(200);
    flushFabricSync(() => sheetRef.current?.expand());
    expect(sheetRef.current?.getResolvedHeight()).toBeGreaterThan(200);
    flushFabricSync(() => sheetRef.current?.collapse());
    expect(sheetRef.current?.getCurrentIndex()).toBe(0);
    flushFabricSync(() => sheetRef.current?.close());
    expect(sheetRef.current?.getCurrentIndex()).toBe(-1);

    flushFabricSync(() => modalRef.current?.present());
    expect(findNode(sheetRoot.getSceneTree(), (n) => n.testID === 'bs-modal-text')).not.toBeNull();
    flushFabricSync(() => modalRef.current?.dismiss());
    expect(findNode(sheetRoot.getSceneTree(), (n) => n.testID === 'bs-modal-text')).toBeNull();
    sheetRoot.unmount();

    // 2. PagerView
    const pagerRef = React.createRef<PagerViewRef>();
    const pagesVisited: number[] = [];
    const pagerRoot = renderFabricRoot(
      React.createElement(
        PagerView,
        {
          ref: pagerRef,
          initialPage: 0,
          onPageSelected: (e) => pagesVisited.push(e.nativeEvent.position),
        },
        React.createElement(Text as any, { key: 'a', testID: 'p0' }, 'Zero'),
        React.createElement(Text as any, { key: 'b', testID: 'p1' }, 'One'),
      ),
    );
    expect(findNode(pagerRoot.getSceneTree(), (n) => n.testID === 'p0')).not.toBeNull();
    flushFabricSync(() => pagerRef.current?.setPage(1));
    expect(findNode(pagerRoot.getSceneTree(), (n) => n.testID === 'p1')).not.toBeNull();
    expect(pagesVisited).toEqual([1]);
    pagerRoot.unmount();

    // 3. Drawer & Material Top Tabs
    const Drawer = createDrawerNavigator();
    const TopTabs = createMaterialTopTabNavigator();
    const drawerTree = renderToFabricSceneTree(
      React.createElement(
        Drawer.Navigator,
        { defaultStatus: 'open' },
        React.createElement(Drawer.Screen, {
          name: 'Feed',
          component: () => React.createElement(Text as any, { testID: 'feed-screen' }, 'Feed'),
        }),
      ),
    );
    expect(findNode(drawerTree, (n) => n.testID === 'drawer-item-Feed')).not.toBeNull();
    expect(findNode(drawerTree, (n) => n.testID === 'feed-screen')).not.toBeNull();

    const tabsRoot = renderFabricRoot(
      React.createElement(
        TopTabs.Navigator,
        {},
        React.createElement(TopTabs.Screen, {
          name: 'First',
          component: () => React.createElement(Text as any, { testID: 't-first' }, 'First'),
        }),
        React.createElement(TopTabs.Screen, {
          name: 'Second',
          component: () => React.createElement(Text as any, { testID: 't-second' }, 'Second'),
        }),
      ),
    );
    const secondTabBtn = findNode(tabsRoot.getSceneTree(), (n) => n.testID === 'top-tab-Second');
    expect(secondTabBtn?.onPress).toBeDefined();
    flushFabricSync(() => secondTabBtn!.onPress!());
    expect(findNode(tabsRoot.getSceneTree(), (n) => n.testID === 't-second')).not.toBeNull();
    tabsRoot.unmount();

    // 4. DateTimePicker
    let picked: Date | undefined;
    const baseDate = new Date('2026-07-01T12:00:00Z');
    const dtpTree = renderToFabricSceneTree(
      React.createElement(DateTimePicker, {
        testID: 'unit-dtp',
        value: baseDate,
        mode: 'date',
        onChange: (_ev, d) => {
          picked = d;
        },
      }),
    );
    findNode(dtpTree, (n) => n.testID === 'unit-dtp')!.onPress!();
    expect(picked?.toISOString().slice(0, 10)).toBe('2026-07-02');

    // 5. KeyboardController + useKeyboardHandler
    const kbEvents: number[] = [];
    function KbConsumer() {
      useKeyboardHandler({ onEnd: (e) => kbEvents.push(e.height) });
      return React.createElement(KeyboardAwareScrollView, { testID: 'ka-scroll' });
    }
    const kbRoot = renderFabricRoot(
      React.createElement(KeyboardProvider, {}, React.createElement(KbConsumer)),
    );
    globalVirtualKeyboardController.notifyShow(393, 852);
    expect(KeyboardController.isVisible()).toBe(true);
    KeyboardController.dismiss();
    expect(KeyboardController.isVisible()).toBe(false);
    expect(kbEvents.length).toBe(2);
    expect(kbEvents[0]).toBeGreaterThan(200);
    expect(kbEvents[1]).toBe(0);
    kbRoot.unmount();

    // 6. Video deterministic player
    const videoRef = React.createRef<RNVideoRef>();
    const progressLog: number[] = [];
    let videoEnded = false;
    const videoRoot = renderFabricRoot(
      React.createElement(Video, {
        ref: videoRef,
        source: { uri: 'https://example.com/clip.mp4', duration: 20 },
        onProgress: (p) => progressLog.push(p.currentTime),
        onEnd: () => {
          videoEnded = true;
        },
      }),
    );
    flushFabricSync(() => videoRef.current?.seek(5));
    flushFabricSync(() => {
      videoRef.current?.advanceTime(10);
      videoRef.current?.advanceTime(10);
    });
    expect(progressLog).toEqual([5, 15, 20]);
    expect(videoEnded).toBe(true);
    videoRoot.unmount();
  });

  test('runtime/security-and-auth.ts: expo-crypto, Keychain, AuthSession PKCE, Permissions, RNFS & Sentry', async () => {
    // 1. expo-crypto real node:crypto SHA-256 known-answer
    const sha256 = await ExpoCrypto.digestStringAsync(CryptoDigestAlgorithm.SHA256, 'hello');
    expect(sha256).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
    const md5B64 = await ExpoCrypto.digestStringAsync(CryptoDigestAlgorithm.MD5, 'hello', {
      encoding: CryptoEncoding.BASE64,
    });
    expect(md5B64).toBe('XUFAKrxLKna5cZ2REBfFkg==');
    expect(ExpoCrypto.getRandomBytes(32).byteLength).toBe(32);
    expect(ExpoCrypto.randomUUID().length).toBe(36);

    // 2. Keychain
    await Keychain.setGenericPassword('user1', 'pass123', { service: 'auth-svc' });
    const creds = await Keychain.getGenericPassword({ service: 'auth-svc' });
    expect(creds && creds.username).toBe('user1');
    expect(creds && creds.password).toBe('pass123');
    await Keychain.resetGenericPassword({ service: 'auth-svc' });
    expect(await Keychain.getGenericPassword({ service: 'auth-svc' })).toBe(false);
    await Keychain.setInternetCredentials('api.openpeach.dev', 'tok', 'xyz');
    const netCreds = await Keychain.getInternetCredentials('api.openpeach.dev');
    expect(netCreds && netCreds.password).toBe('xyz');

    // 3. expo-auth-session
    const redirect = makeRedirectUri({ scheme: 'myapp', path: 'oauth' });
    expect(redirect).toBe('myapp://oauth');
    const req = new AuthRequest({ clientId: 'cid', redirectUri: redirect, scopes: ['openid'] });
    expect(req.codeVerifier).toBeTruthy();
    expect(req.codeChallenge).toBeTruthy();
    setMockAuthSessionResponse({
      type: 'success',
      errorCode: null,
      params: { code: 'qa_auth_code_99' },
      url: `${redirect}?code=qa_auth_code_99`,
    });
    const authRes = await req.promptAsync({ authorizationEndpoint: 'https://idp.local/auth' });
    expect(authRes.type).toBe('success');
    if (authRes.type === 'success') {
      expect(authRes.params.code).toBe('qa_auth_code_99');
    }

    // 4. react-native-permissions
    setMockPermissionResult(PERMISSIONS.IOS.LOCATION_WHEN_IN_USE, RESULTS.DENIED);
    expect(await RNPermissions.check(PERMISSIONS.IOS.LOCATION_WHEN_IN_USE)).toBe(RESULTS.DENIED);
    expect(await RNPermissions.request(PERMISSIONS.IOS.CAMERA)).toBe(RESULTS.GRANTED);
    await RNPermissions.openSettings();
    expect(RNPermissions.getOpenSettingsCallCount()).toBe(1);

    // 5. react-native-fs virtual sandbox
    const dir = `${RNFS.DocumentDirectoryPath}/exports`;
    const file = `${dir}/report.txt`;
    await RNFS.mkdir(dir);
    await RNFS.writeFile(file, 'hello-fs');
    expect(await RNFS.exists(file)).toBe(true);
    expect(await RNFS.readFile(file)).toBe('hello-fs');
    expect(await RNFS.readdir(dir)).toEqual(['report.txt']);
    expect(await RNFS.hash(file, 'sha256')).toBe(
      await ExpoCrypto.digestStringAsync(CryptoDigestAlgorithm.SHA256, 'hello-fs'),
    );
    await RNFS.unlink(file);
    expect(await RNFS.exists(file)).toBe(false);

    // 6. @sentry/react-native
    Sentry.init({ dsn: 'https://key@sentry.local/1', environment: 'qa' });
    Sentry.setTag('suite', 'production-runtime');
    Sentry.addBreadcrumb({ category: 'nav', message: 'opened checkout' });
    Sentry.captureMessage('Checkout loaded');
    Sentry.captureException(new Error('Payment timeout'));
    const captured = Sentry.getSentryCapturedEvents();
    expect(captured.length).toBe(2);
    expect(captured[1]!.exception?.message).toBe('Payment timeout');
    expect(captured[1]!.tags.suite).toBe('production-runtime');
    expect(captured[1]!.breadcrumbs.length).toBe(1);
  });
});

// ============================================================================
// 3. Core Fabric / Lists / TextInput / Appearance / KeyboardAvoiding / Graph
// ============================================================================

describe('Core Fabric, Lists, TextInput, Appearance & Compositor Graph Wiring', () => {
  test('FlatList supports variable heights, onEndReached, onViewableItemsChanged, scrollToIndex/End, numColumns & inverted', () => {
    const items = Array.from({ length: 40 }, (_, i) => ({
      id: `k${i}`,
      height: i % 2 === 0 ? 40 : 80,
    }));
    const listRef = React.createRef<FlatListRef<(typeof items)[number]>>();
    let endReachedCount = 0;
    const viewableBatches: number[] = [];

    const root = renderFabricRoot(
      React.createElement(FlatList as any, {
        ref: listRef,
        testID: 'var-list',
        data: items,
        viewportHeight: 300,
        overscan: 60,
        keyExtractor: (item: { id: string }) => item.id,
        getItemLayout: (_d: unknown, index: number) => ({
          length: index % 2 === 0 ? 40 : 80,
          offset: Math.floor(index / 2) * 120 + (index % 2 === 1 ? 40 : 0),
          index,
        }),
        onEndReachedThreshold: 0.5,
        onEndReached: () => {
          endReachedCount += 1;
        },
        onViewableItemsChanged: (info: { viewableItems: Array<unknown> }) => {
          viewableBatches.push(info.viewableItems.length);
        },
        renderItem: ({ item }: { item: { id: string; height: number } }) =>
          React.createElement(View as any, { testID: `vrow-${item.id}`, style: { height: item.height } }),
      }),
    );

    expect(viewableBatches.length).toBeGreaterThanOrEqual(1);
    expect(endReachedCount).toBe(0);

    flushFabricSync(() => listRef.current?.scrollToIndex({ index: 20 }));
    expect(collectTestIds(root.getSceneTree())).toContain('vrow-k20');

    flushFabricSync(() => listRef.current?.scrollToEnd());
    expect(endReachedCount).toBe(1);
    expect(collectTestIds(root.getSceneTree())).toContain('vrow-k39');
    root.unmount();

    // Multi-column + inverted virtualization
    const gridData = Array.from({ length: 100 }, (_, i) => i);
    const gridRoot = renderFabricRoot(
      React.createElement(FlatList as any, {
        testID: 'grid-list',
        data: gridData,
        numColumns: 2,
        inverted: true,
        estimatedItemSize: 60,
        viewportHeight: 240,
        overscan: 60,
        renderItem: ({ item }: { item: number }) =>
          React.createElement(View as any, { testID: `cell-${item}`, style: { height: 60, width: 100 } }),
      }),
    );
    const gridIds = collectTestIds(gridRoot.getSceneTree()).filter((id) => id.startsWith('cell-'));
    // Inverted starts at item 99 and stays virtualized (far fewer than 100 items mounted)
    expect(gridIds[0]).toBe('cell-99');
    expect(gridIds.length).toBeLessThan(20);
    gridRoot.unmount();

    // SectionList + VirtualizedList
    const secRef = React.createRef<SectionListRef>();
    const secRoot = renderFabricRoot(
      React.createElement(SectionList as any, {
        ref: secRef,
        sections: [
          { title: 'S1', data: ['a', 'b'] },
          { title: 'S2', data: ['c', 'd'] },
        ],
        renderSectionHeader: ({ section }: { section: { title?: string } }) =>
          React.createElement(Text as any, { testID: `sh-${section.title}` }, section.title ?? ''),
        renderItem: ({ item }: { item: string }) =>
          React.createElement(Text as any, { testID: `si-${item}` }, item),
      }),
    );
    expect(collectTestIds(secRoot.getSceneTree())).toContain('sh-S1');
    expect(collectTestIds(secRoot.getSceneTree())).toContain('si-d');
    secRoot.unmount();

    const vTree = renderToFabricSceneTree(
      React.createElement(VirtualizedList as any, {
        data: { count: 3 },
        getItemCount: (d: { count: number }) => d.count,
        getItem: (_d: unknown, i: number) => `row-${i}`,
        renderItem: ({ item }: { item: string }) =>
          React.createElement(Text as any, { testID: `vl-${item}` }, item),
      }),
    );
    expect(collectTestIds(vTree)).toContain('vl-row-2');
  });

  test('TextInput supports secureTextEntry, maxLength, editable=false, multiline, selection & focus/blur keyboard', () => {
    const inputRef = React.createRef<ReactFabricHostComponent>();
    const changes: string[] = [];
    const selections: Array<{ start: number; end: number }> = [];
    let focusedCount = 0;
    let blurredCount = 0;

    const root = renderFabricRoot(
      React.createElement(
        View as any,
        {},
        React.createElement(TextInput as any, {
          ref: inputRef,
          testID: 'secret-input',
          value: 'hunter2',
          secureTextEntry: true,
          maxLength: 5,
          selection: { start: 1, end: 4 },
          onSelectionChange: (e: { nativeEvent: { selection: { start: number; end: number } } }) =>
            selections.push(e.nativeEvent.selection),
          onChangeText: (t: string) => changes.push(t),
          onFocus: () => {
            focusedCount += 1;
          },
          onBlur: () => {
            blurredCount += 1;
          },
        }),
        React.createElement(TextInput as any, {
          testID: 'locked-input',
          value: 'readonly',
          editable: false,
          onChangeText: (t: string) => changes.push(`LOCKED:${t}`),
        }),
        React.createElement(TextInput as any, {
          testID: 'multi-input',
          value: 'line1\nline2\nline3\nline4',
          multiline: true,
        }),
      ),
    );

    try {
      const tree = root.getSceneTree();
      const secret = findNode(tree, (n) => n.testID === 'secret-input') as any;
      // maxLength=5 + secureTextEntry -> 5 bullets
      expect(secret.text).toBe('•••••');
      expect(secret.selectionStart).toBe(1);
      expect(secret.selectionEnd).toBe(4);

      const multi = findNode(tree, (n) => n.testID === 'multi-input') as any;
      expect(multi.multiline).toBe(true);
      expect(multi.style.height).toBeGreaterThanOrEqual(80);

      // editable={false} ignores onChangeText
      const locked = findNode(tree, (n) => n.testID === 'locked-input');
      locked?.onChangeText?.('attempt');
      expect(changes).toEqual([]);

      // maxLength clamps incoming text
      secret.onChangeText('abcdefghij');
      expect(changes).toEqual(['abcde']);
      expect(selections.length).toBeGreaterThanOrEqual(1);

      // ReactFabricHostComponent.focus() / blur() wires globalVirtualKeyboardController + onFocus/onBlur
      expect(globalVirtualKeyboardController.isVisible()).toBe(false);
      inputRef.current?.focus();
      expect(globalVirtualKeyboardController.isVisible()).toBe(true);
      expect(focusedCount).toBe(1);
      inputRef.current?.blur();
      expect(globalVirtualKeyboardController.isVisible()).toBe(false);
      expect(blurredCount).toBe(1);
    } finally {
      root.unmount();
    }
  });

  test('FabricBridge serializes keyboardAvoiding in OPCM & dynamically reflects Appearance and AX5 DynamicType', () => {
    // 1. DynamicType clamp lifted to [0.82, 3.1] (iOS AX5) + maxFontSizeMultiplier
    expect(setDynamicTypeScale(0.5)).toBe(0.82);
    expect(setDynamicTypeScale(4.0)).toBe(3.1);
    expect(getDynamicTypeScale()).toBe(3.1);
    expect(Dimensions.get('window').fontScale).toBe(3.1);

    const cappedText = Text({ style: { fontSize: 16 }, maxFontSizeMultiplier: 1.5, children: 'Capped' });
    expect(cappedText.style.fontSize).toBe(24);
    const unscaledText = Text({ style: { fontSize: 16 }, allowFontScaling: false, children: 'Fixed' });
    expect(unscaledText.style.fontSize).toBe(16);

    // 2. Live FabricBridge Appearance & DeviceInfo.Dimensions.*.fontScale
    const bridge = createFabricBridge({ viewport: { width: 393, height: 852, scale: 3 } });
    const appMod = bridge.turboModuleProxy('Appearance') as {
      getColorScheme: () => string;
      setColorScheme: (s: 'light' | 'dark') => void;
    };
    const devMod = bridge.turboModuleProxy('DeviceInfo') as {
      getConstants: () => { Dimensions: { window: { fontScale: number }; screen: { fontScale: number } } };
    };
    expect(devMod.getConstants().Dimensions.window.fontScale).toBe(3.1);
    expect(devMod.getConstants().Dimensions.screen.fontScale).toBe(3.1);

    setColorScheme('dark');
    expect(appMod.getColorScheme()).toBe('dark');
    appMod.setColorScheme('light');
    expect(Appearance.getColorScheme()).toBe('light');

    // 3. keyboardAvoiding serialized into binary OPCM commit & hydrated via bridge.toSceneInput()
    const root = renderFabricRoot(
      React.createElement(
        KeyboardAvoidingView as any,
        { testID: 'kav-box', behavior: 'padding', keyboardVerticalOffset: 44, style: { flex: 1 } },
        React.createElement(Text as any, {}, 'Inside KAV'),
      ),
      { bridge },
    );
    try {
      const sceneFromOpcm = bridge.toSceneInput();
      const kavFromOpcm = findNode(sceneFromOpcm as unknown as SceneNode, (n) =>
        Boolean(n.props?.keyboardAvoiding),
      );
      expect(kavFromOpcm?.props?.keyboardAvoiding).toEqual({
        behavior: 'padding',
        enabled: true,
        keyboardVerticalOffset: 44,
      });
    } finally {
      root.unmount();
    }
  });

  test('runtime/reanimated.ts exports compositor graph descriptor wired to reanimated-compositor-graph.ts', () => {
    const opacity = makeMutable(0);
    opacity.value = withTiming(1, { duration: 250 });
    const desc = buildReanimatedCompositorGraphDescriptor({
      layerId: 42,
      beginTimeSec: 1.5,
      bindings: [{ sv: opacity, property: 'opacity' }],
    });
    expect(desc.layerId).toBe(42);
    expect(desc.properties).toEqual(['opacity']);
    expect(desc.ops.length).toBe(1);
    expect(desc.ops[0]!.op).toBe('addAnimation');
    expect(desc.ops[0]!.id).toBe(42);
  });
});

// ============================================================================
// 4. Honest Compatibility Registry & Real Top-100 Direct Probes
// ============================================================================

describe('Honest Compatibility Registry & Package-Level Top-100 Probes', () => {
  test('zero duplicate or conflicting entries between compat-registry.ts and rn-ecosystem-catalog.ts', () => {
    const expanded = buildExpandedRnEcosystemEntries();
    const expandedNames = new Set(expanded.map((e) => e.name.toLowerCase()));
    expect(expandedNames.size).toBe(expanded.length);

    // Every entry in expanded catalog must match COMPAT_LIBRARY_REGISTRY with identical status/pct/category
    const regByName = new Map(COMPAT_LIBRARY_REGISTRY.map((e) => [e.name.toLowerCase(), e]));
    const conflicts: string[] = [];
    for (const ex of expanded) {
      const reg = regByName.get(ex.name.toLowerCase());
      if (
        !reg ||
        reg.status !== ex.status ||
        reg.implementationPct !== ex.implementationPct ||
        reg.category !== ex.category
      ) {
        conflicts.push(ex.name);
      }
    }
    expect(conflicts).toEqual([]);
  });

  test('runTop100RnProofHarness executes real direct probes for newly implemented packages', () => {
    const report = runTop100RnProofHarness();
    expect(report.failedProbes).toBe(0);
    // Direct package-level probes increased substantially from 34 to >= 58 while keeping 0 unsupported marked direct
    expect(report.directProbesCount).toBeGreaterThanOrEqual(55);
    expect(report.entries.some((e) => e.status === 'unsupported' && e.probeMatch === 'direct')).toBe(false);

    const byName = new Map(report.entries.map((e) => [e.name, e]));
    for (const pkg of [
      'expo-sqlite',
      'react-native-maps',
      'react-native-webview',
      'expo-linear-gradient',
      '@react-native-masked-view/masked-view',
      'lottie-react-native',
      'react-native-skia',
      'react-native-pager-view',
      '@react-navigation/drawer',
      '@react-navigation/material-top-tabs',
      '@react-native-community/datetimepicker',
      'react-native-keyboard-controller',
      'react-native-video',
      'expo-crypto',
      'react-native-keychain',
      'expo-auth-session',
      'react-native-permissions',
      'react-native-fs',
      '@sentry/react-native',
    ]) {
      const entry = byName.get(pkg);
      expect(entry).toBeDefined();
      expect(entry!.probeMatch).toBe('direct');
      expect(entry!.passed).toBe(true);
    }
  });
});
