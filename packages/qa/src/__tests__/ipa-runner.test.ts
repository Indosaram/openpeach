import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createZipArchive } from '../ipa-loader';
import {
  createIpaInteractiveSession,
  discoverConnectedIosDevices,
  runIpaTest,
} from '../ipa-runner';

function makeXmlPlist(fields: Record<string, string>): string {
  const body = Object.entries(fields)
    .map(([k, v]) => `<key>${k}</key><string>${v}</string>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>${body}</dict></plist>`;
}

describe('ipa-runner: universal execution modes', () => {
  test('executes a React Native plain-JS .ipa in rn-jsbundle-skia mode and captures a PNG', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-ipa-rn-'));
    try {
      const jsBundle = `
        const React = require('react');
        const { View, Text, AppRegistry } = require('react-native');
        function DemoApp() {
          return React.createElement(
            View,
            { style: { flex: 1, backgroundColor: '#111827', padding: 24, justifyContent: 'center' } },
            React.createElement(Text, { style: { color: '#FFFFFF', fontSize: 28, fontWeight: '700' } }, 'IPA RN Test'),
            React.createElement(Text, { style: { color: '#93C5FD', fontSize: 16, marginTop: 8 } }, 'Rendered via OpenPeach Skia')
          );
        }
        AppRegistry.registerComponent('DemoApp', () => DemoApp);
      `;

      const ipaPath = path.join(dir, 'DemoRN.ipa');
      const shotPath = path.join(dir, 'rn.png');
      fs.writeFileSync(
        ipaPath,
        createZipArchive({
          'Payload/DemoRN.app/Info.plist': makeXmlPlist({
            CFBundleIdentifier: 'com.openpeach.demorn',
            CFBundleDisplayName: 'Demo RN',
            CFBundleShortVersionString: '1.0.0',
          }),
          'Payload/DemoRN.app/main.jsbundle': jsBundle,
        })
      );

      const report = await runIpaTest(ipaPath, {
        device: 'iphone-17-pro',
        screenshotOutPath: shotPath,
        scale: 1,
      });

      expect(report.passed).toBe(true);
      expect(report.framework).toBe('react-native');
      expect(report.executionMode).toBe('rn-jsbundle-skia');
      expect(report.nodeCount).toBeGreaterThan(0);
      expect(report.screenshotBytes).toBeGreaterThan(2000);
      expect(fs.existsSync(shotPath)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('executes a Capacitor web-bundle .ipa in webview-bundle mode via headless Chrome', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-ipa-cap-'));
    try {
      const ipaPath = path.join(dir, 'DemoCap.ipa');
      const shotPath = path.join(dir, 'cap.png');
      fs.writeFileSync(
        ipaPath,
        createZipArchive({
          'Payload/DemoCap.app/Info.plist': makeXmlPlist({
            CFBundleIdentifier: 'com.openpeach.democap',
            CFBundleDisplayName: 'Demo Cap',
            CFBundleShortVersionString: '2.0.0',
          }),
          'Payload/DemoCap.app/capacitor.config.json': JSON.stringify({
            appId: 'com.openpeach.democap',
            appName: 'Demo Cap',
          }),
          'Payload/DemoCap.app/public/index.html': `<!doctype html>
            <html>
              <head><title>Cap IPA Smoke</title></head>
              <body style="margin:0;background:#0f172a;color:#f8fafc;font-family:sans-serif;padding:64px 24px;">
                <h1>Capacitor IPA Works</h1>
                <p id="plat"></p>
                <script>
                  document.getElementById('plat').textContent = window.Capacitor ? window.Capacitor.getPlatform() : 'web';
                </script>
              </body>
            </html>`,
        })
      );

      const report = await runIpaTest(ipaPath, {
        device: 'iphone-17-pro',
        screenshotOutPath: shotPath,
        scale: 1,
      });

      expect(report.passed).toBe(true);
      expect(report.framework).toBe('capacitor');
      expect(report.executionMode).toBe('webview-bundle');
      expect(report.domTitle).toBe('Cap IPA Smoke');
      expect(report.screenshotBytes).toBeGreaterThan(1024);
      expect(fs.existsSync(shotPath)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  test('runs honest bundle-audit-preview for device-only native .ipa', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-ipa-audit-'));
    try {
      const ipaPath = path.join(dir, 'NativeApp.ipa');
      const shotPath = path.join(dir, 'audit.png');
      fs.writeFileSync(
        ipaPath,
        createZipArchive({
          'Payload/NativeApp.app/Info.plist': makeXmlPlist({
            CFBundleIdentifier: 'com.example.nativeapp',
            CFBundleDisplayName: 'Native App',
            CFBundleShortVersionString: '3.4.1',
            MinimumOSVersion: '16.0',
          }),
        })
      );

      const report = await runIpaTest(ipaPath, {
        device: 'iphone-17-pro',
        screenshotOutPath: shotPath,
        scale: 1,
      });

      expect(report.passed).toBe(true);
      expect(report.executionMode).toBe('bundle-audit-preview');
      expect(report.screenshotBytes).toBeGreaterThan(2000);
      expect(fs.existsSync(shotPath)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('executes a Metro __d/__r formatted main.jsbundle .ipa in rn-jsbundle-skia mode', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-ipa-metro-'));
    try {
      const metroBundle = `
        __d(function(g, r, iDefault, iAll, module, exports, depMap) {
          const React = r(depMap[0]);
          const RN = r(depMap[1]);
          module.exports = function MetroApp() {
            return React.createElement(
              RN.View,
              { style: { flex: 1, backgroundColor: '#0F172A', padding: 24 } },
              React.createElement(RN.Text, { style: { color: '#FFFFFF', fontSize: 24 } }, 'Metro Bundle OK')
            );
          };
        }, 1, ['react', 'react-native']);
        __d(function(g, r, iDefault, iAll, module, exports, depMap) {
          const RN = r(depMap[0]);
          const App = r(depMap[1]);
          RN.AppRegistry.registerComponent('MetroDemo', () => App);
        }, 0, ['react-native', 1]);
        __r(0);
      `;
      const ipaPath = path.join(dir, 'MetroDemo.ipa');
      fs.writeFileSync(
        ipaPath,
        createZipArchive({
          'Payload/MetroDemo.app/Info.plist': makeXmlPlist({
            CFBundleIdentifier: 'com.openpeach.metrodemo',
            CFBundleDisplayName: 'Metro Demo',
          }),
          'Payload/MetroDemo.app/main.jsbundle': metroBundle,
        })
      );

      const report = await runIpaTest(ipaPath, { scale: 1 });
      expect(report.passed).toBe(true);
      expect(report.executionMode).toBe('rn-jsbundle-skia');
      expect(report.checks.some((c) => c.id === 'rn_bundle_eval' && c.detail.includes('format=metro'))).toBe(true);
      expect(report.nodeCount).toBeGreaterThan(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('createIpaInteractiveSession supports interactive describe & tap and cleans up', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-ipa-interactive-'));
    try {
      const jsBundle = `
        const React = require('react');
        const { View, Text, TouchableOpacity, AppRegistry } = require('react-native');
        function CounterIpa() {
          const [count, setCount] = React.useState(0);
          return React.createElement(
            View,
            { style: { flex: 1, backgroundColor: '#FFFFFF', padding: 40 } },
            React.createElement(Text, { testID: 'count-text', style: { fontSize: 24, color: '#000' } }, 'Count: ' + count),
            React.createElement(
              TouchableOpacity,
              { testID: 'inc-btn', onPress: () => setCount(count + 1), style: { padding: 16, backgroundColor: '#007AFF' } },
              React.createElement(Text, { style: { color: '#FFF', fontSize: 18 } }, 'Increment')
            )
          );
        }
        AppRegistry.registerComponent('CounterIpa', () => CounterIpa);
      `;
      const ipaPath = path.join(dir, 'CounterIpa.ipa');
      fs.writeFileSync(
        ipaPath,
        createZipArchive({
          'Payload/CounterIpa.app/Info.plist': makeXmlPlist({
            CFBundleIdentifier: 'com.openpeach.counteripa',
            CFBundleDisplayName: 'Counter IPA',
          }),
          'Payload/CounterIpa.app/main.jsbundle': jsBundle,
        })
      );

      const session = await createIpaInteractiveSession(ipaPath);
      try {
        expect(session.executionMode).toBe('rn-jsbundle-skia');
        const beforeHash = session.loop.computeSceneHash();
        await session.detox.element(session.detox.by.id('inc-btn')).tap();
        expect(session.loop.frameNumber).toBeGreaterThan(0);
        expect(beforeHash.length).toBeGreaterThan(0);
      } finally {
        session.cleanup();
      }

      expect(Array.isArray(discoverConnectedIosDevices())).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('propagates non-default device width into RN status bar and Fabric viewport', async () => {
    const { resolveDevicePreset } = await import('../../../core/src/device-presets.ts');
    const ipad = resolveDevicePreset('ipad-pro-11');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-ipa-viewport-'));
    try {
      const jsBundle = `
        const React = require('react');
        const { View, Text, AppRegistry } = require('react-native');
        function ViewportApp() {
          return React.createElement(
            View,
            { style: { flex: 1, backgroundColor: '#FFFFFF' } },
            React.createElement(Text, { testID: 'vp-label' }, 'Viewport check')
          );
        }
        AppRegistry.registerComponent('ViewportApp', () => ViewportApp);
      `;
      const ipaPath = path.join(dir, 'ViewportApp.ipa');
      fs.writeFileSync(
        ipaPath,
        createZipArchive({
          'Payload/ViewportApp.app/Info.plist': makeXmlPlist({
            CFBundleIdentifier: 'com.openpeach.viewportapp',
            CFBundleDisplayName: 'Viewport App',
          }),
          'Payload/ViewportApp.app/main.jsbundle': jsBundle,
        })
      );

      const session = await createIpaInteractiveSession(ipaPath, { device: ipad.id });
      try {
        expect(session.device.width).toBe(ipad.width);
        const layout = session.loop.step(0).scene;
        const findByTestId = (node: typeof layout, id: string): typeof layout | null => {
          if (node.testID === id) return node;
          for (const child of node.children ?? []) {
            const hit = findByTestId(child, id);
            if (hit) return hit;
          }
          return null;
        };
        const statusBar = findByTestId(layout, 'ios-status-bar');
        expect(statusBar).not.toBeNull();
        expect(statusBar!.modelRect.width).toBe(ipad.width);
        const maxChildX = Math.max(...statusBar!.children.map((c) => c.modelRect.x));
        expect(maxChildX).toBeGreaterThan(ipad.width - 100);
      } finally {
        session.cleanup();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
