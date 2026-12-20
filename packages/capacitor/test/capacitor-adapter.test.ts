import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CAPACITOR_MOUNT_PREFIX,
  CapacitorProjectAdapter,
  detectCapacitorProject,
  injectCapacitorShimIntoHtml,
} from '../src/index.ts';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('@openpeach/capacitor', () => {
  test('detectCapacitorProject detects root capacitor.config.json and webDir', () => {
    const dir = makeTempDir('op-cap-json-');
    try {
      fs.writeFileSync(
        path.join(dir, 'capacitor.config.json'),
        JSON.stringify({ appId: 'com.test.app', appName: 'Test Cap', webDir: 'dist' })
      );
      fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<html><head></head><body>Hi</body></html>');

      const detected = detectCapacitorProject(dir);
      expect(detected).not.toBeNull();
      expect(detected?.appId).toBe('com.test.app');
      expect(detected?.appName).toBe('Test Cap');
      expect(detected?.hasBuiltWebDir).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('detectCapacitorProject detects mobile/capacitor.config.ts monorepo layout', () => {
    const dir = makeTempDir('op-cap-mono-');
    try {
      fs.mkdirSync(path.join(dir, 'mobile'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'web-dist'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'mobile', 'capacitor.config.ts'),
        `const config = { appId: 'com.mono.app', appName: 'MonoCap', webDir: '../web-dist' }; export default config;`
      );
      fs.writeFileSync(path.join(dir, 'web-dist', 'index.html'), '<html><head></head><body>Mono</body></html>');

      const detected = detectCapacitorProject(dir);
      expect(detected).not.toBeNull();
      expect(detected?.appId).toBe('com.mono.app');
      expect(detected?.appName).toBe('MonoCap');
      expect(detected?.hasBuiltWebDir).toBe(true);
      expect(detected?.webDirAbs).toBe(path.resolve(dir, 'web-dist'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('injectCapacitorShimIntoHtml injects Capacitor bridge and rewrites root-relative assets', () => {
    const html = '<!doctype html><html><head><base href="/"><script src="/assets/app.js"></script></head><body></body></html>';
    const out = injectCapacitorShimIntoHtml(
      html,
      { appId: 'com.test.app', appName: 'Test Cap', platform: 'ios' },
      true
    );
    expect(out).toContain('data-openpeach-capacitor-shim="1"');
    expect(out).toContain('<base href="./" />');
    expect(out).toContain('src="./assets/app.js"');
    expect(out).toContain("new URL('./', location.href).href");
  });

  test('CapacitorProjectAdapter serves built webDir with injected shim and blocks path traversal', async () => {
    const dir = makeTempDir('op-cap-serve-');
    try {
      fs.writeFileSync(
        path.join(dir, 'capacitor.config.json'),
        JSON.stringify({ appId: 'com.serve.app', appName: 'ServeCap', webDir: 'dist' })
      );
      fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<html><head></head><body>Hello Cap</body></html>');
      fs.writeFileSync(path.join(dir, 'dist', 'app.js'), 'console.log("ok");');

      const adapter = new CapacitorProjectAdapter(dir);
      await adapter.start({
        projectDir: dir,
        device: resolveDevicePreset('iphone-17-pro'),
        hmr: false,
        openpeachPort: 4173,
      });

      const cfg = adapter.getRunConfig();
      expect(cfg.projectType).toBe('capacitor');
      expect(cfg.renderMode).toBe('webview');
      expect(cfg.webviewUrl).toBe(`${CAPACITOR_MOUNT_PREFIX}/index.html`);

      const htmlResp = await adapter.handleHttp(
        new Request(`http://localhost:4173${CAPACITOR_MOUNT_PREFIX}/index.html`),
        `${CAPACITOR_MOUNT_PREFIX}/index.html`,
        new URLSearchParams()
      );
      expect(htmlResp?.status).toBe(200);
      const htmlBody = await htmlResp!.text();
      expect(htmlBody).toContain('data-openpeach-capacitor-shim="1"');
      expect(htmlBody).toContain('Hello Cap');

      const jsResp = await adapter.handleHttp(
        new Request(`http://localhost:4173${CAPACITOR_MOUNT_PREFIX}/app.js`),
        `${CAPACITOR_MOUNT_PREFIX}/app.js`,
        new URLSearchParams()
      );
      expect(jsResp?.status).toBe(200);
      expect(await jsResp!.text()).toBe('console.log("ok");');

      const traversalResp = await adapter.handleHttp(
        new Request(`http://localhost:4173${CAPACITOR_MOUNT_PREFIX}/../capacitor.config.json`),
        `${CAPACITOR_MOUNT_PREFIX}/../capacitor.config.json`,
        new URLSearchParams()
      );
      expect(traversalResp?.status).toBe(403);

      await adapter.stop();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
