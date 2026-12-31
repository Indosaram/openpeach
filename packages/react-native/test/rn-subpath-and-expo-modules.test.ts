import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bundleResolvedReactNativeProject, resolveReactNativeProject } from '../src/project-resolver.ts';

function makeTempProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-rn-subpath-test-'));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

describe('RN subpath shims, @shopify/flash-list, and expo-modules-core adapters', () => {
  test('bundles app importing react-native/* subpaths, @shopify/flash-list, and expo-modules-core cleanly', async () => {
    const projectDir = makeTempProject({
      'package.json': JSON.stringify({ name: 'subpath-demo', main: 'App.tsx' }),
      'App.tsx': `
        import React from 'react';
        import { View, Text } from 'react-native';
        import AppContainer from 'react-native/Libraries/ReactNative/AppContainer';
        import StyleAttrs from 'react-native/Libraries/Components/View/ReactNativeStyleAttributes';
        import { FlashList } from '@shopify/flash-list';
        import { Platform, EventEmitter, CodedError } from 'expo-modules-core';

        export const selectedPlatform = Platform.select({ ios: 'ios-ok', android: 'android', default: 'other' });
        export const hasStyleAttrs = Boolean(StyleAttrs && StyleAttrs.opacity);
        export const emitterWorks = (() => {
          const em = new EventEmitter();
          let hit = 0;
          const sub = em.addListener('ping', () => { hit++; });
          em.emit('ping');
          sub.remove();
          em.emit('ping');
          return hit === 1;
        })();
        export const errorCode = new CodedError('E_TEST', 'boom').code;

        export default function App() {
          return (
            <AppContainer>
              <View>
                <Text>{selectedPlatform}</Text>
                <FlashList data={['a', 'b']} renderItem={({ item }) => <Text>{item}</Text>} />
              </View>
            </AppContainer>
          );
        }
      `,
    });

    try {
      const resolved = resolveReactNativeProject(projectDir);
      const bundled = await bundleResolvedReactNativeProject(resolved);
      expect(bundled.code.length).toBeGreaterThan(100);
      const mod = await import(`data:text/javascript;base64,${Buffer.from(bundled.code).toString('base64')}`);
      expect(mod.selectedPlatform).toBe('ios-ok');
      expect(mod.hasStyleAttrs).toBe(true);
      expect(mod.emitterWorks).toBe(true);
      expect(mod.errorCode).toBe('E_TEST');
      expect(typeof mod.default).toBe('function');
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });

  test("requireOptionalNativeModule from 'expo' returns null for a module the app does not have", async () => {
    const projectDir = makeTempProject({
      'package.json': JSON.stringify({ name: 'optional-native-module-demo', main: 'App.tsx' }),
      'App.tsx': `
        import { NativeModule, registerWebModule, requireNativeModule, requireOptionalNativeModule } from 'expo';
        import { requireOptionalNativeModule as requireFromCore } from 'expo-modules-core';

        class Installed extends NativeModule {}
        registerWebModule(Installed, 'Installed');

        export const missing = requireOptionalNativeModule('Missing');
        export const missingFromCore = requireFromCore('Missing');
        export const findsInstalled = requireOptionalNativeModule('Installed') instanceof Installed;
        export const findsBuiltIn = requireOptionalNativeModule('ExpoLocalization')?.getLocales()[0].languageCode;
        export const requiredIsCallable = typeof requireNativeModule('Missing').anything;

        export default function App() {
          return null;
        }
      `,
    });

    try {
      const bundled = await bundleResolvedReactNativeProject(resolveReactNativeProject(projectDir));
      const mod = await import(`data:text/javascript;base64,${Buffer.from(bundled.code).toString('base64')}`);
      expect(mod.missing).toBeNull();
      expect(mod.missingFromCore).toBeNull();
      expect(mod.findsInstalled).toBe(true);
      expect(mod.findsBuiltIn).toBe('en');
      expect(mod.requiredIsCallable).toBe('function');
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });
});
