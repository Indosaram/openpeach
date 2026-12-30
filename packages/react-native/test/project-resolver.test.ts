import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import {
  ProjectResolutionError,
  bundleResolvedReactNativeProject,
  renderFabricRoot as renderRoot,
  resolveReactNativeProject,
  serveProjectAsset,
  type SceneNode,
} from '../src/index.ts';
import { sfSymbolGlyph } from '../src/runtime/generated/sf-symbols.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const EXTERNAL_APPS_ROOT = path.join(REPO_ROOT, 'external-apps');

const BLANK_DIR = path.join(EXTERNAL_APPS_ROOT, 'expo-examples/blank');
const STICKERSMASH_DIR = path.join(EXTERNAL_APPS_ROOT, 'expo-examples/stickersmash');
const TS_STARTER_DIR = path.join(EXTERNAL_APPS_ROOT, 'expo-typescript-starter');
const CALCULATOR_DIR = path.join(EXTERNAL_APPS_ROOT, 'react-native-calculator');

function collectTextNodes(node: SceneNode | null): string[] {
  if (!node) return [];
  const out: string[] = [];
  if (node.type === 'Text' && typeof node.text === 'string') {
    out.push(node.text);
  }
  for (const child of node.children) {
    out.push(...collectTextNodes(child));
  }
  return out;
}

function collectNodes(node: SceneNode | null, predicate: (n: SceneNode) => boolean): SceneNode[] {
  if (!node) return [];
  const out: SceneNode[] = [];
  if (predicate(node)) out.push(node);
  for (const child of node.children) {
    out.push(...collectNodes(child, predicate));
  }
  return out;
}

// Valid minimal 1x1 transparent PNG
const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

const TINY_SVG_TEXT =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10" fill="#ff7f50"/></svg>';

// Minimal valid TrueType SFNT header bytes (0x00010000 + padding)
const TINY_TTF_BYTES = Buffer.from([
  0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x10, 0x00, 0x00, 0x00, 0x00, 0x68, 0x65, 0x61, 0x64,
]);

const createdTempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdTempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of createdTempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Todo 7: Universal RN/Expo Project & Static Asset Resolver', () => {
  describe.skipIf(!fs.existsSync(BLANK_DIR))('Unmodified external-apps RN/Expo repositories', () => {
    test('resolves and bundles external-apps/expo-examples/blank without mutation', async () => {
      const resolved = resolveReactNativeProject(BLANK_DIR);

      expect(resolved.projectDir).toBe(BLANK_DIR);
      expect(resolved.projectKind).toBe('expo');
      expect(resolved.entryPath).toBe(path.join(BLANK_DIR, 'App.js'));
      expect(resolved.packageJsonPath).toBe(path.join(BLANK_DIR, 'package.json'));

      const bundled = await bundleResolvedReactNativeProject(resolved);
      expect(fs.existsSync(bundled.bundlePath)).toBe(true);

      const mod = await bundled.loadModule<{ default: React.ComponentType }>();
      expect(typeof mod.default).toBe('function');

      const root = renderRoot(React.createElement(mod.default));
      try {
        const texts = collectTextNodes(root.getSceneTree());
        expect(texts).toContain('Universal React with Expo');
      } finally {
        root.unmount();
      }
    });

    test('resolves expo-router/entry, tsconfig aliases, and static PNG assets in external-apps/expo-examples/stickersmash', async () => {
      const resolved = resolveReactNativeProject(STICKERSMASH_DIR);

      expect(resolved.projectKind).toBe('expo-router');
      expect(resolved.name).toBe('stickersmash');
      expect(resolved.packageMain).toBe('expo-router/entry');
      expect(resolved.entryPath).toBe(path.join(STICKERSMASH_DIR, 'src/app/(tabs)/index.tsx'));
      expect(resolved.routerLayoutPath).toBe(path.join(STICKERSMASH_DIR, 'src/app/_layout.tsx'));
      expect(Object.keys(resolved.tsconfigPaths)).toContain('@/*');
      expect(Object.keys(resolved.tsconfigPaths)).toContain('@/assets/*');

      const bgAsset = resolved.assets.find(
        (a) => a.relativePath === 'assets/images/background-image.png'
      );
      expect(bgAsset).toBeDefined();
      expect(bgAsset?.mimeType).toBe('image/png');
      expect(bgAsset?.kind).toBe('image');
      expect(bgAsset?.httpRoute).toBe('/assets/project/assets/images/background-image.png');
      expect(bgAsset?.dataUri.startsWith('data:image/png;base64,')).toBe(true);
      expect(bgAsset?.referencedBy.length).toBeGreaterThanOrEqual(1);

      // Should also discover emoji1..emoji6 PNGs
      const emojiAssets = resolved.assets.filter((a) =>
        /^assets\/images\/emoji[1-6]\.png$/.test(a.relativePath)
      );
      expect(emojiAssets.length).toBe(6);

      // HTTP route serving returns exact PNG bytes
      const served = serveProjectAsset(resolved, '/assets/project/assets/images/background-image.png');
      expect(served).not.toBeNull();
      expect(served?.mimeType).toBe('image/png');
      expect(served?.bytes[0]).toBe(0x89);
      expect(served?.bytes[1]).toBe(0x50);
      expect(served?.bytes[2]).toBe(0x4e);
      expect(served?.bytes[3]).toBe(0x47);

      // Bundles unmodified stickersmash cleanly via universal resolver plugin
      const bundled = await bundleResolvedReactNativeProject(resolved, {
        assetMode: 'http-route',
      });
      expect(fs.existsSync(bundled.bundlePath)).toBe(true);
      expect(bundled.code).toContain('/assets/project/assets/images/background-image.png');
    });

    test('resolves node_modules/expo/AppEntry.js -> App.tsx and assets in external-apps/expo-typescript-starter', async () => {
      const resolved = resolveReactNativeProject(TS_STARTER_DIR);

      expect(resolved.projectKind).toBe('expo');
      expect(resolved.packageMain).toBe('node_modules/expo/AppEntry.js');
      expect(resolved.entryPath).toBe(path.join(TS_STARTER_DIR, 'App.tsx'));
      expect(resolved.assets.some((a) => a.relativePath === 'assets/icon.png')).toBe(true);
      expect(resolved.assets.some((a) => a.relativePath === 'assets/splash.png')).toBe(true);

      const bundled = await bundleResolvedReactNativeProject(resolved);
      const mod = await bundled.loadModule<{ default: React.ComponentType }>();
      const root = renderRoot(React.createElement(mod.default));
      try {
        const texts = collectTextNodes(root.getSceneTree());
        expect(texts.some((t) => t.includes('Open up App.js'))).toBe(true);
      } finally {
        root.unmount();
      }
    });

    test('resolves App.js, index.js registry entry, and images in external-apps/react-native-calculator', async () => {
      const resolved = resolveReactNativeProject(CALCULATOR_DIR);

      expect(resolved.projectKind).toBe('react-native-cli');
      expect(resolved.name).toBe('CalculaterApp');
      expect(resolved.entryPath).toBe(path.join(CALCULATOR_DIR, 'App.js'));
      expect(resolved.registryEntryPath).toBe(path.join(CALCULATOR_DIR, 'index.js'));
      expect(resolved.assets.length).toBeGreaterThanOrEqual(2);

      const bundled = await bundleResolvedReactNativeProject(resolved);
      const mod = await bundled.loadModule<{ default: React.ComponentType }>();
      const root = renderRoot(React.createElement(mod.default));
      try {
        const texts = collectTextNodes(root.getSceneTree());
        expect(texts).toContain('Result');
        expect(texts).toContain('DOLLAR');
      } finally {
        root.unmount();
      }
    });

    test('external-apps repositories remain 100% unmodified (git status --short empty)', () => {
      const externalRepos = [
        path.join(EXTERNAL_APPS_ROOT, 'expo-examples'),
        TS_STARTER_DIR,
        CALCULATOR_DIR,
        path.join(EXTERNAL_APPS_ROOT, 'expo-upstream'),
      ];

      for (const repo of externalRepos) {
        const proc = Bun.spawnSync(['git', '-C', repo, 'status', '--short'], {
          stdout: 'pipe',
          stderr: 'pipe',
        });
        expect(proc.exitCode).toBe(0);
        const status = new TextDecoder().decode(proc.stdout).trim();
        expect(status).toBe('');
      }
    });
  });

  describe('Temp fixture with nested require() PNG/SVG assets, custom .ttf fonts, local node_modules, @expo/vector-icons & expo-status-bar', () => {
    test('resolves and bundles nested PNG/SVG/TTF assets, local pure-JS node_modules, @expo/vector-icons, and expo-status-bar', async () => {
      const fixtureDir = makeTempDir('openpeach-t7-fixture-');

      fs.mkdirSync(path.join(fixtureDir, 'src/components'), { recursive: true });
      fs.mkdirSync(path.join(fixtureDir, 'assets/fonts'), { recursive: true });
      fs.mkdirSync(path.join(fixtureDir, 'node_modules/mini-formatter'), { recursive: true });

      // Write package.json
      fs.writeFileSync(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify(
          {
            name: 'fixture-rn-assets-app',
            main: './src/App.tsx',
            dependencies: {
              expo: '^52.0.0',
              'expo-status-bar': '^2.0.0',
              '@expo/vector-icons': '^14.0.0',
              'mini-formatter': '1.0.0',
              react: '19.0.0',
              'react-native': '0.76.0',
            },
          },
          null,
          2
        )
      );

      // Write local pure-JS package inside node_modules/mini-formatter
      fs.writeFileSync(
        path.join(fixtureDir, 'node_modules/mini-formatter/package.json'),
        JSON.stringify({
          name: 'mini-formatter',
          version: '1.0.0',
          main: 'index.js',
        })
      );
      fs.writeFileSync(
        path.join(fixtureDir, 'node_modules/mini-formatter/index.js'),
        `module.exports = { formatBadge: function(label) { return '[' + String(label).toUpperCase() + ']'; } };\n`
      );

      // Write binary/vector static assets
      fs.writeFileSync(path.join(fixtureDir, 'assets/hero.png'), TINY_PNG_BYTES);
      fs.writeFileSync(path.join(fixtureDir, 'assets/badge.svg'), TINY_SVG_TEXT, 'utf8');
      fs.writeFileSync(path.join(fixtureDir, 'assets/fonts/CustomSans.ttf'), TINY_TTF_BYTES);

      // Nested component using relative require() for PNG, SVG, TTF + vector icons + expo-status-bar + local node_modules
      fs.writeFileSync(
        path.join(fixtureDir, 'src/components/Banner.tsx'),
        `
import React from 'react';
import { View, Text, Image } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import Feather from '@expo/vector-icons/Feather';
import { formatBadge } from 'mini-formatter';

const heroImg = require('../../assets/hero.png');
const badgeSvg = require('../../assets/badge.svg');
const customFont = require('../../assets/fonts/CustomSans.ttf');

export const ASSET_REFS = { heroImg, badgeSvg, customFont };

export default function Banner() {
  return (
    <View testID="banner-root">
      <StatusBar style="light" />
      <Ionicons name="star" size={20} color="#ffd700" />
      <Feather name="check" size={16} color="#00ff88" />
      <Image testID="hero-image" source={heroImg} style={{ width: 120, height: 80 }} />
      <Image testID="badge-svg" source={badgeSvg} style={{ width: 24, height: 24 }} />
      <Text testID="formatted-label">{formatBadge('openpeach')}</Text>
      <Text testID="font-ref">{String(customFont)}</Text>
    </View>
  );
}
`
      );

      fs.writeFileSync(
        path.join(fixtureDir, 'src/App.tsx'),
        `
import React from 'react';
import Banner, { ASSET_REFS } from './components/Banner';
export { ASSET_REFS };
export default function App() {
  return <Banner />;
}
`
      );

      // 1. Inspect project via resolveReactNativeProject
      const resolved = resolveReactNativeProject(fixtureDir);
      expect(resolved.entryPath).toBe(path.join(fixtureDir, 'src/App.tsx'));
      expect(resolved.localPackages['mini-formatter']).toBeDefined();
      expect(resolved.localPackages['mini-formatter']?.isPureJs).toBe(true);

      const heroAsset = resolved.assets.find((a) => a.relativePath === 'assets/hero.png');
      const svgAsset = resolved.assets.find((a) => a.relativePath === 'assets/badge.svg');
      const fontAsset = resolved.assets.find(
        (a) => a.relativePath === 'assets/fonts/CustomSans.ttf'
      );

      expect(heroAsset?.mimeType).toBe('image/png');
      expect(heroAsset?.kind).toBe('image');
      expect(heroAsset?.dataUri.startsWith('data:image/png;base64,')).toBe(true);
      expect(heroAsset?.httpRoute).toBe('/assets/project/assets/hero.png');
      expect(heroAsset?.referencedBy).toContain('src/components/Banner.tsx');

      expect(svgAsset?.mimeType).toBe('image/svg+xml');
      expect(svgAsset?.kind).toBe('image');
      expect(svgAsset?.dataUri.startsWith('data:image/svg+xml;base64,')).toBe(true);
      expect(svgAsset?.httpRoute).toBe('/assets/project/assets/badge.svg');

      expect(fontAsset?.mimeType).toBe('font/ttf');
      expect(fontAsset?.kind).toBe('font');
      expect(fontAsset?.dataUri.startsWith('data:font/ttf;base64,')).toBe(true);
      expect(fontAsset?.httpRoute).toBe('/assets/project/assets/fonts/CustomSans.ttf');

      // 2. Bundle with data-uri mode and mount via real React Fiber reconciler
      const bundledDataUri = await bundleResolvedReactNativeProject(resolved, {
        assetMode: 'data-uri',
      });
      const modDataUri = await bundledDataUri.loadModule<{
        default: React.ComponentType;
        ASSET_REFS: { heroImg: string; badgeSvg: string; customFont: string };
      }>();

      expect(modDataUri.ASSET_REFS.heroImg.startsWith('data:image/png;base64,')).toBe(true);
      expect(modDataUri.ASSET_REFS.badgeSvg.startsWith('data:image/svg+xml;base64,')).toBe(true);
      expect(modDataUri.ASSET_REFS.customFont.startsWith('data:font/ttf;base64,')).toBe(true);

      const root = renderRoot(React.createElement(modDataUri.default));
      try {
        const tree = root.getSceneTree();
        const texts = collectTextNodes(tree);
        expect(texts).toContain('[OPENPEACH]');

        const images = collectNodes(tree, (n) => n.type === 'Image');
        expect(images.length).toBe(2);
        const heroNode = images.find((n) => n.testID === 'hero-image');
        const svgNode = images.find((n) => n.testID === 'badge-svg');
        expect(heroNode?.imagePath?.startsWith('data:image/png;base64,')).toBe(true);
        expect(svgNode?.imagePath?.startsWith('data:image/svg+xml;base64,')).toBe(true);

        const iconNodes = collectNodes(tree, (n) => Boolean(n.testID?.startsWith('vector-icon-')));
        expect(iconNodes.length).toBe(2);
      } finally {
        root.unmount();
      }

      // 3. Bundle with http-route mode and verify HTTP asset serving
      const bundledHttp = await bundleResolvedReactNativeProject(resolved, {
        assetMode: 'http-route',
      });
      const modHttp = await bundledHttp.loadModule<{
        ASSET_REFS: { heroImg: string; badgeSvg: string; customFont: string };
      }>();
      expect(modHttp.ASSET_REFS.heroImg).toBe('/assets/project/assets/hero.png');
      expect(modHttp.ASSET_REFS.badgeSvg).toBe('/assets/project/assets/badge.svg');
      expect(modHttp.ASSET_REFS.customFont).toBe('/assets/project/assets/fonts/CustomSans.ttf');

      const servedFont = serveProjectAsset(resolved, modHttp.ASSET_REFS.customFont);
      expect(servedFont).not.toBeNull();
      expect(servedFont?.mimeType).toBe('font/ttf');
      expect(Buffer.from(servedFont!.bytes).equals(TINY_TTF_BYTES)).toBe(true);

      const servedSvg = serveProjectAsset(resolved, modHttp.ASSET_REFS.badgeSvg);
      expect(servedSvg).not.toBeNull();
      expect(servedSvg?.mimeType).toBe('image/svg+xml');
      expect(new TextDecoder().decode(servedSvg!.bytes)).toContain('<circle');
    });

    test('supports all required static asset extensions (.jpg, .jpeg, .webp, .otf) and descriptor mode', async () => {
      const fixtureDir = makeTempDir('openpeach-t7-all-exts-');
      fs.mkdirSync(path.join(fixtureDir, 'assets'), { recursive: true });

      fs.writeFileSync(path.join(fixtureDir, 'assets/photo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
      fs.writeFileSync(path.join(fixtureDir, 'assets/banner.jpeg'), Buffer.from([0xff, 0xd8, 0xff, 0xe1]));
      fs.writeFileSync(path.join(fixtureDir, 'assets/card.webp'), Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary'));
      fs.writeFileSync(path.join(fixtureDir, 'assets/Display.otf'), Buffer.from('OTTO\x00\x01\x00\x00', 'binary'));

      fs.writeFileSync(
        path.join(fixtureDir, 'App.tsx'),
        `
import React from 'react';
import { View } from 'react-native';
export const EXTS = {
  jpg: require('./assets/photo.jpg'),
  jpeg: require('./assets/banner.jpeg'),
  webp: require('./assets/card.webp'),
  otf: require('./assets/Display.otf'),
};
export default function App() { return <View testID="exts-root" />; }
`
      );

      const resolved = resolveReactNativeProject(fixtureDir);
      expect(resolved.projectKind).toBe('bare-rn');
      expect(resolved.entryPath).toBe(path.join(fixtureDir, 'App.tsx'));
      expect(resolved.assets.map((a) => a.ext).sort()).toEqual(['.jpeg', '.jpg', '.otf', '.webp']);

      const bundledDesc = await bundleResolvedReactNativeProject(resolved, {
        assetMode: 'descriptor',
      });
      const mod = await bundledDesc.loadModule<{
        EXTS: Record<string, { uri: string; httpRoute: string; dataUri: string; mimeType: string; kind: string }>;
      }>();

      expect(mod.EXTS.jpg?.mimeType).toBe('image/jpeg');
      expect(mod.EXTS.jpg?.kind).toBe('image');
      expect(mod.EXTS.jpeg?.mimeType).toBe('image/jpeg');
      expect(mod.EXTS.webp?.mimeType).toBe('image/webp');
      expect(mod.EXTS.otf?.mimeType).toBe('font/otf');
      expect(mod.EXTS.otf?.kind).toBe('font');
      expect(mod.EXTS.otf?.httpRoute).toBe('/assets/project/assets/Display.otf');
      expect(mod.EXTS.otf?.dataUri.startsWith('data:font/otf;base64,')).toBe(true);
    });
  });

  describe('Metro platform resolution and expo-symbols on iOS', () => {
    test('a .ios.tsx sibling wins over the plain .tsx file for relative and tsconfig-alias imports (metro-resolver order)', async () => {
      const fixtureDir = makeTempDir('openpeach-platform-ext-');
      fs.mkdirSync(path.join(fixtureDir, 'components'), { recursive: true });
      fs.writeFileSync(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ name: 'platform-ext', main: './App.tsx', dependencies: { 'react-native': '0.86.0' } })
      );
      fs.writeFileSync(
        path.join(fixtureDir, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['./*'] } } })
      );
      fs.writeFileSync(path.join(fixtureDir, 'components/Icon.tsx'), `export const PLATFORM = 'default';\n`);
      fs.writeFileSync(path.join(fixtureDir, 'components/Icon.ios.tsx'), `export const PLATFORM = 'ios';\n`);
      fs.writeFileSync(
        path.join(fixtureDir, 'App.tsx'),
        `
import React from 'react';
import { View } from 'react-native';
import { PLATFORM as viaAlias } from '@/components/Icon';
import { PLATFORM as viaRelative } from './components/Icon';
export const RESOLVED = { viaAlias, viaRelative };
export default function App() { return <View />; }
`
      );
      const resolved = resolveReactNativeProject(fixtureDir, { platform: 'ios' });
      const bundled = await bundleResolvedReactNativeProject(resolved);
      const mod = await bundled.loadModule<{ RESOLVED: { viaAlias: string; viaRelative: string } }>();
      expect(mod.RESOLVED).toEqual({ viaAlias: 'ios', viaRelative: 'ios' });
    });

    test('expo-symbols SymbolView draws the UIKit SF Symbol glyph aspect-fit in its UIImage box (default size 24)', async () => {
      const fixtureDir = makeTempDir('openpeach-expo-symbols-');
      fs.writeFileSync(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ name: 'expo-symbols-fixture', main: './App.tsx', dependencies: { 'expo-symbols': '~57.0.0', 'react-native': '0.86.0' } })
      );
      fs.writeFileSync(
        path.join(fixtureDir, 'App.tsx'),
        `
import React from 'react';
import { View } from 'react-native';
import { SymbolView } from 'expo-symbols';
export default function App() {
  return (
    <View>
      <SymbolView testID="sized" name="house.fill" tintColor="#0a7ea4" resizeMode="scaleAspectFit" style={{ width: 28, height: 28 }} />
      <SymbolView testID="default" name="paperplane.fill" />
    </View>
  );
}
`
      );
      const resolved = resolveReactNativeProject(fixtureDir, { platform: 'ios' });
      const bundled = await bundleResolvedReactNativeProject(resolved);
      const mod = await bundled.loadModule<{ default: () => React.ReactElement }>();
      const root = renderRoot(React.createElement(mod.default));
      try {
        const find = (n: SceneNode | null, id: string): SceneNode | undefined => {
          if (!n) return undefined;
          if (n.testID === id) return n;
          for (const c of n.children) {
            const hit = find(c, id);
            if (hit) return hit;
          }
          return undefined;
        };
        const sized = find(root.getSceneTree(), 'sized')!;
        const house = sfSymbolGlyph('symbol-view', 'house.fill')!;
        expect(sized.style.width).toBe(28);
        expect(sized.vectorDrawList?.viewBox).toEqual({ x: 0, y: 0, width: house.width, height: house.height });
        expect(sized.vectorDrawList?.ops).toEqual([{ type: 'path', d: house.d, paint: { fill: '#0a7ea4' } }]);
        const fallback = find(root.getSceneTree(), 'default')!;
        expect(fallback.style.width).toBe(24);
        expect(fallback.style.height).toBe(24);
        expect(fallback.vectorDrawList?.ops[0]).toMatchObject({ d: sfSymbolGlyph('symbol-view', 'paperplane.fill')!.d });
      } finally {
        root.unmount();
      }
    });
  });

  describe('Failure paths (ProjectResolutionError)', () => {
    test('throws actionable ProjectResolutionError naming all checked candidate paths for empty directory', () => {
      const emptyDir = makeTempDir('openpeach-t7-empty-');

      let caught: unknown;
      try {
        resolveReactNativeProject(emptyDir);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ProjectResolutionError);
      const resErr = caught as ProjectResolutionError;
      expect(resErr.name).toBe('ProjectResolutionError');
      expect(resErr.projectDir).toBe(path.resolve(emptyDir));
      expect(resErr.checkedPaths.length).toBeGreaterThanOrEqual(5);
      expect(resErr.checkedPaths.some((p) => p.endsWith('package.json'))).toBe(true);
      expect(resErr.checkedPaths.some((p) => p.endsWith('App.tsx'))).toBe(true);
      expect(resErr.checkedPaths.some((p) => p.endsWith('App.js'))).toBe(true);
      expect(resErr.checkedPaths.some((p) => p.endsWith('index.js'))).toBe(true);

      // Error message must explicitly list every checked candidate path
      for (const candidate of resErr.checkedPaths) {
        expect(resErr.message).toContain(candidate);
      }
    });

    test('throws ProjectResolutionError for non-existent directory', () => {
      const missingDir = path.join(os.tmpdir(), `openpeach-t7-missing-${Date.now()}`);

      let caught: unknown;
      try {
        resolveReactNativeProject(missingDir);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ProjectResolutionError);
      const resErr = caught as ProjectResolutionError;
      expect(resErr.checkedPaths).toContain(path.resolve(missingDir));
      expect(resErr.message).toContain(path.resolve(missingDir));
    });

    test('throws ProjectResolutionError when package.json main is missing and no fallback App.*/index.* exists', () => {
      const brokenDir = makeTempDir('openpeach-t7-broken-main-');
      fs.writeFileSync(
        path.join(brokenDir, 'package.json'),
        JSON.stringify({ name: 'broken-app', main: './src/does-not-exist.tsx' })
      );

      let caught: unknown;
      try {
        resolveReactNativeProject(brokenDir);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ProjectResolutionError);
      const resErr = caught as ProjectResolutionError;
      expect(resErr.checkedPaths.some((p) => p.includes('does-not-exist.tsx'))).toBe(true);
      expect(resErr.message).toContain('does-not-exist.tsx');
    });
  });

  describe('Lazy localPackages and asset dataUri deferral', () => {
    test('defers node_modules scan and asset readFileSync until accessed while preserving Object.keys, JSON.stringify, and memoization', () => {
      const fixtureDir = makeTempDir('openpeach-lazy-resolver-');
      fs.writeFileSync(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({
          name: 'lazy-fixture',
          version: '1.0.0',
          main: 'App.tsx',
          dependencies: { react: '19.0.0', 'mini-util': '1.0.0' },
        })
      );
      fs.writeFileSync(
        path.join(fixtureDir, 'App.tsx'),
        `import React from 'react';\nexport default function App() { return null; }\n`
      );
      fs.mkdirSync(path.join(fixtureDir, 'node_modules/mini-util'), { recursive: true });
      fs.writeFileSync(
        path.join(fixtureDir, 'node_modules/mini-util/package.json'),
        JSON.stringify({ name: 'mini-util', version: '1.0.0', main: 'index.js' })
      );
      fs.writeFileSync(
        path.join(fixtureDir, 'node_modules/mini-util/index.js'),
        'module.exports = { ok: true };\n'
      );
      fs.mkdirSync(path.join(fixtureDir, 'assets'), { recursive: true });
      const photoPath = path.join(fixtureDir, 'assets/photo.png');
      fs.writeFileSync(photoPath, TINY_PNG_BYTES);

      const readFileSpy = spyOn(fs, 'readFileSync');
      const readdirSpy = spyOn(fs, 'readdirSync');
      try {
        const resolved = resolveReactNativeProject(fixtureDir);

        // 1. Neither node_modules nor asset bytes were read during resolveReactNativeProject()
        const nodeModulesDirReads = readdirSpy.mock.calls.filter(([p]) =>
          String(p).includes('node_modules')
        );
        const assetByteReads = readFileSpy.mock.calls.filter(([p]) =>
          String(p).endsWith('photo.png')
        );
        expect(nodeModulesDirReads).toHaveLength(0);
        expect(assetByteReads).toHaveLength(0);

        // 2. Object.keys and property descriptors remain enumerable & configurable without triggering getters
        expect(Object.keys(resolved)).toContain('localPackages');
        const lpDesc = Object.getOwnPropertyDescriptor(resolved, 'localPackages');
        expect(lpDesc?.enumerable).toBe(true);
        expect(lpDesc?.configurable).toBe(true);
        expect(typeof lpDesc?.get).toBe('function');

        const asset = resolved.assets.find((a) => a.relativePath === 'assets/photo.png');
        expect(asset).toBeDefined();
        expect(asset!.bytes).toBe(TINY_PNG_BYTES.byteLength);
        expect(Object.keys(asset!)).toContain('dataUri');
        const duDesc = Object.getOwnPropertyDescriptor(asset!, 'dataUri');
        expect(duDesc?.enumerable).toBe(true);
        expect(duDesc?.configurable).toBe(true);
        expect(typeof duDesc?.get).toBe('function');

        expect(
          readdirSpy.mock.calls.filter(([p]) => String(p).includes('node_modules'))
        ).toHaveLength(0);
        expect(
          readFileSpy.mock.calls.filter(([p]) => String(p).endsWith('photo.png'))
        ).toHaveLength(0);

        // 3. Accessing localPackages computes once and memoizes
        const firstPkgs = resolved.localPackages;
        const secondPkgs = resolved.localPackages;
        expect(firstPkgs).toBe(secondPkgs);
        expect(firstPkgs['mini-util']?.isPureJs).toBe(true);
        const nodeModulesScanCount = readdirSpy.mock.calls.filter(([p]) =>
          String(p).includes('node_modules')
        ).length;
        expect(nodeModulesScanCount).toBeGreaterThan(0);
        void resolved.localPackages;
        expect(
          readdirSpy.mock.calls.filter(([p]) => String(p).includes('node_modules')).length
        ).toBe(nodeModulesScanCount);

        // 4. Accessing asset.dataUri computes exact value once and memoizes
        const expectedDataUri = `data:image/png;base64,${TINY_PNG_BYTES.toString('base64')}`;
        expect(asset!.dataUri).toBe(expectedDataUri);
        expect(asset!.dataUri).toBe(expectedDataUri);
        expect(
          readFileSpy.mock.calls.filter(([p]) => String(p).endsWith('photo.png'))
        ).toHaveLength(1);

        // 5. JSON.stringify on a fresh unresolved instance serializes both lazy properties accurately
        const fresh = resolveReactNativeProject(fixtureDir);
        const serialized = JSON.parse(JSON.stringify(fresh)) as {
          localPackages: Record<string, { isPureJs: boolean }>;
          assets: Array<{ relativePath: string; dataUri: string }>;
        };
        expect(serialized.localPackages['mini-util']?.isPureJs).toBe(true);
        expect(
          serialized.assets.find((a) => a.relativePath === 'assets/photo.png')?.dataUri
        ).toBe(expectedDataUri);

        // 6. includeDataUris: false returns undefined without reading asset bytes
        readFileSpy.mockClear();
        const withoutDataUris = resolveReactNativeProject(fixtureDir, {
          includeDataUris: false,
        });
        const noUriAsset = withoutDataUris.assets.find(
          (a) => a.relativePath === 'assets/photo.png'
        );
        expect(noUriAsset).toBeDefined();
        expect(noUriAsset!.bytes).toBe(TINY_PNG_BYTES.byteLength);
        expect(noUriAsset!.dataUri).toBeUndefined();
        expect(
          readFileSpy.mock.calls.filter(([p]) => String(p).endsWith('photo.png'))
        ).toHaveLength(0);
      } finally {
        readFileSpy.mockRestore();
        readdirSpy.mockRestore();
      }
    });

    test('handles missing/deleted asset gracefully when lazy dataUri is accessed later', () => {
      const fixtureDir = makeTempDir('openpeach-lazy-deleted-asset-');
      fs.writeFileSync(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ name: 'deleted-asset-fixture', main: 'App.tsx' })
      );
      fs.writeFileSync(path.join(fixtureDir, 'App.tsx'), 'export default function App() { return null; }\n');
      fs.mkdirSync(path.join(fixtureDir, 'assets'), { recursive: true });
      const assetPath = path.join(fixtureDir, 'assets/ephemeral.png');
      fs.writeFileSync(assetPath, TINY_PNG_BYTES);

      const resolved = resolveReactNativeProject(fixtureDir);
      const asset = resolved.assets.find((a) => a.relativePath === 'assets/ephemeral.png');
      expect(asset).toBeDefined();
      expect(asset!.bytes).toBe(TINY_PNG_BYTES.byteLength);

      fs.unlinkSync(assetPath);
      expect(() => asset!.dataUri).not.toThrow();
      expect(asset!.dataUri).toBe('');
    });

    test('bad condition: resolves 1,200 node_modules packages and 150 binary assets (~59 MB) lazily in <50ms with minimal RSS', () => {
      const fixtureDir = makeTempDir('openpeach-lazy-bad-cond-');
      const deps: Record<string, string> = {};
      const nodeModulesDir = path.join(fixtureDir, 'node_modules');
      fs.mkdirSync(nodeModulesDir, { recursive: true });
      for (let i = 0; i < 1200; i++) {
        const name = `pkg-${i}`;
        deps[name] = '1.0.0';
        const dir = path.join(nodeModulesDir, name);
        fs.mkdirSync(dir);
        fs.writeFileSync(
          path.join(dir, 'package.json'),
          `{"name":"${name}","version":"1.0.0","main":"index.js"}`
        );
        fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = 1;\n');
      }
      fs.writeFileSync(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ name: 'heavy-app', main: 'App.tsx', dependencies: deps })
      );
      fs.writeFileSync(path.join(fixtureDir, 'App.tsx'), 'export default function App() { return null; }\n');

      const assetsDir = path.join(fixtureDir, 'assets');
      fs.mkdirSync(assetsDir, { recursive: true });
      const payload = Buffer.alloc(400 * 1024, 0x42); // 400 KB x 150 = ~58.6 MB
      for (let i = 0; i < 150; i++) {
        fs.writeFileSync(path.join(assetsDir, `img-${i}.png`), payload);
      }

      // Settle GC from fixture creation, then measure RSS delta and warm resolve latency
      Bun.gc(true);
      const rssBefore = process.memoryUsage().rss;
      const resolved = resolveReactNativeProject(fixtureDir);
      const rssDeltaMb = (process.memoryUsage().rss - rssBefore) / (1024 * 1024);

      const timings: number[] = [];
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        resolveReactNativeProject(fixtureDir);
        timings.push(performance.now() - t0);
      }
      timings.sort((a, b) => a - b);
      const medianMs = timings[1]!;

      expect(resolved.assets).toHaveLength(150);
      expect(resolved.assets[0]!.bytes).toBe(payload.byteLength);
      expect(medianMs).toBeLessThan(50);
      expect(rssDeltaMb).toBeLessThan(30);
    });
  });
});
