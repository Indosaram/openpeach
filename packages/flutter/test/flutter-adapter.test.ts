import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FLUTTER_MOUNT_PREFIX,
  FlutterProjectAdapter,
  detectFlutterProject,
  injectFlutterShimIntoHtml,
} from '../src/index.ts';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('@openpeach/flutter', () => {
  test('detectFlutterProject detects standalone Flutter app pubspec.yaml', () => {
    const dir = makeTempDir('op-flutter-app-');
    try {
      fs.writeFileSync(
        path.join(dir, 'pubspec.yaml'),
        'name: demo_flutter\ndependencies:\n  flutter:\n    sdk: flutter\n'
      );
      fs.mkdirSync(path.join(dir, 'build', 'web'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'build', 'web', 'index.html'), '<html><head><base href="/"></head><body></body></html>');

      const detected = detectFlutterProject(dir);
      expect(detected).not.toBeNull();
      expect(detected?.appName).toBe('demo_flutter');
      expect(detected?.hasBuiltWebDir).toBe(true);
      expect(detected?.isWorkspaceRoot).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('detectFlutterProject detects pub workspace with apps/* members', () => {
    const dir = makeTempDir('op-flutter-ws-');
    try {
      fs.writeFileSync(
        path.join(dir, 'pubspec.yaml'),
        'name: suite\nworkspace:\n  - packages/core\n  - apps/my_app\n'
      );
      fs.mkdirSync(path.join(dir, 'apps', 'my_app', 'lib'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'apps', 'my_app', 'pubspec.yaml'),
        'name: my_app\nresolution: workspace\ndependencies:\n  flutter:\n    sdk: flutter\n'
      );
      fs.writeFileSync(path.join(dir, 'apps', 'my_app', 'lib', 'main.dart'), 'void main() {}');

      const detected = detectFlutterProject(dir);
      expect(detected).not.toBeNull();
      expect(detected?.isWorkspaceRoot).toBe(true);
      expect(detected?.appName).toBe('my_app');
      expect(detected?.workspaceApps).toEqual(['apps/my_app']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('injectFlutterShimIntoHtml rewrites base href to ./ and injects Flutter host shim', () => {
    const html = '<!DOCTYPE html><html><head><base href="/"><title>App</title></head><body></body></html>';
    const out = injectFlutterShimIntoHtml(html, { appName: 'demo_flutter', platform: 'ios' });
    expect(out).toContain('<base href="./" />');
    expect(out).toContain('data-openpeach-flutter-shim="1"');
  });

  test('FlutterProjectAdapter serves prebuilt build/web with base href ./ and blocks path traversal', async () => {
    const dir = makeTempDir('op-flutter-serve-');
    try {
      fs.writeFileSync(
        path.join(dir, 'pubspec.yaml'),
        'name: serve_flutter\ndependencies:\n  flutter:\n    sdk: flutter\n'
      );
      fs.mkdirSync(path.join(dir, 'build', 'web'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'build', 'web', 'index.html'),
        '<html><head><base href="/"></head><body>Flutter Stage</body></html>'
      );

      const adapter = new FlutterProjectAdapter(dir);
      await adapter.start({
        projectDir: dir,
        device: resolveDevicePreset('iphone-17-pro'),
        hmr: false,
        openpeachPort: 4173,
      });

      const cfg = adapter.getRunConfig();
      expect(cfg.projectType).toBe('flutter');
      expect(cfg.renderMode).toBe('webview');
      expect(cfg.webviewUrl).toBe(`${FLUTTER_MOUNT_PREFIX}/index.html`);

      const resp = await adapter.handleHttp(
        new Request(`http://localhost:4173${FLUTTER_MOUNT_PREFIX}/index.html`),
        `${FLUTTER_MOUNT_PREFIX}/index.html`,
        new URLSearchParams()
      );
      expect(resp?.status).toBe(200);
      const body = await resp!.text();
      expect(body).toContain('<base href="./" />');
      expect(body).toContain('data-openpeach-flutter-shim="1"');

      const traversalResp = await adapter.handleHttp(
        new Request(`http://localhost:4173${FLUTTER_MOUNT_PREFIX}/../../pubspec.yaml`),
        `${FLUTTER_MOUNT_PREFIX}/../../pubspec.yaml`,
        new URLSearchParams()
      );
      expect(traversalResp?.status).toBe(403);

      await adapter.stop();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
