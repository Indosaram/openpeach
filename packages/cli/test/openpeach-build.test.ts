import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildStaticPreview,
  normalizeBaseUrl,
  parseBuildArgs,
  StaticBuildError,
  type StaticExportManifest,
} from '../src/commands/build.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createSampleRnProject(rootDir: string, appName = 'static-rn-demo'): string {
  fs.mkdirSync(rootDir, { recursive: true });
  fs.writeFileSync(
    path.join(rootDir, 'package.json'),
    JSON.stringify(
      {
        name: appName,
        version: '1.0.0',
        main: 'App.tsx',
        dependencies: {
          react: '^19.0.0',
          'react-native': '^0.79.0',
          expo: '^53.0.0',
        },
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(rootDir, 'App.tsx'),
    `import React, { useState } from 'react';
import { View, Text, Pressable } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

export default function App() {
  const [count, setCount] = useState(0);

  const handlePress = () => {
    const next = count + 1;
    setCount(next);
    AsyncStorage.setItem('tap_count', String(next));
  };

  return (
    <View
      testID="static-rn-root"
      style={{
        flex: 1,
        backgroundColor: '#0F172A',
        paddingTop: 80,
        paddingHorizontal: 24,
        alignItems: 'center',
      }}
    >
      <Text
        testID="static-rn-title"
        style={{ color: '#F8FAFC', fontSize: 24, fontWeight: '700', marginBottom: 16 }}
      >
        OpenPeach Static RN
      </Text>
      <Text
        testID="static-rn-counter"
        style={{ color: '#38BDF8', fontSize: 20, marginBottom: 24 }}
      >
        Count: {count}
      </Text>
      <Pressable
        testID="static-rn-increment"
        onPress={handlePress}
        style={{
          backgroundColor: '#2563EB',
          paddingHorizontal: 24,
          paddingVertical: 14,
          borderRadius: 12,
        }}
      >
        <Text style={{ color: '#FFFFFF', fontSize: 16, fontWeight: '600' }}>
          Increment
        </Text>
      </Pressable>
    </View>
  );
}
`,
    'utf8'
  );
  return rootDir;
}

function createSampleSwiftUIProject(rootDir: string): string {
  fs.mkdirSync(rootDir, { recursive: true });
  fs.writeFileSync(
    path.join(rootDir, 'StaticDemoApp.swift'),
    `import SwiftUI

@main
struct StaticDemoApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

struct ContentView: View {
    var body: some View {
        VStack(spacing: 12) {
            Text("Hello SwiftUI Static Export")
                .font(.title)
            Text("Zero Server Preview")
                .font(.body)
        }
        .padding()
    }
}
`,
    'utf8'
  );
  return rootDir;
}

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  public consoleErrors: string[] = [];
  public pageExceptions: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
        } else {
          entry.resolve(msg.result);
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails;
        const text =
          details?.exception?.description || details?.text || JSON.stringify(details);
        this.pageExceptions.push(text);
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        if (msg.params?.type === 'error') {
          const text = (msg.params.args || [])
            .map((a: any) => a.value ?? a.description ?? '')
            .join(' ');
          this.consoleErrors.push(text);
        }
      }
    };
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error(`Failed to open CDP WebSocket: ${wsUrl}`));
    });
    return new CdpClient(ws);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T = any>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Evaluate exception: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
      );
    }
    return res.result?.value as T;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForHttp(url: string, timeoutMs = 15000): Promise<Response> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return resp;
    } catch {
      // retry
    }
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForCondition<T>(
  fn: () => Promise<T | null | false | undefined>,
  label: string,
  timeoutMs = 25000
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await Bun.sleep(120);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

function getStaticMime(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.js') return 'application/javascript; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.wasm') return 'application/wasm';
  if (ext === '.ttf') return 'font/ttf';
  if (ext === '.otf') return 'font/otf';
  if (ext === '.woff2') return 'font/woff2';
  if (ext === '.png') return 'image/png';
  return 'application/octet-stream';
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('openpeach build — Self-Contained Static Export', () => {
  test('1. parseBuildArgs & normalizeBaseUrl handle defaults, subpath baseUrl, and unsafe previewId sanitization', () => {
    expect(normalizeBaseUrl(undefined)).toBe('./');
    expect(normalizeBaseUrl('./')).toBe('./');
    expect(normalizeBaseUrl('/previews/test-42')).toBe('/previews/test-42/');
    expect(normalizeBaseUrl('/previews/test-42/')).toBe('/previews/test-42/');
    expect(normalizeBaseUrl('https://cdn.example.com/previews/app')).toBe(
      'https://cdn.example.com/previews/app/'
    );
    expect(normalizeBaseUrl('http://localhost:8080/preview/')).toBe(
      'http://localhost:8080/preview/'
    );

    // T22-ADV-01 security regression: reject path traversal, unsafe schemes, protocol-relative URLs, HTML/control chars
    for (const invalidBaseUrl of [
      '../evil',
      '/previews/../../evil',
      'javascript:alert(1)',
      'data:text/javascript,alert(1)',
      '/a/"><script>',
      '//evil.com/x',
      '/previews\\evil',
      '/previews/bad space',
      'https://cdn.example.com/previews/../../evil',
      '/previews/\x00null',
    ]) {
      expect(() => normalizeBaseUrl(invalidBaseUrl)).toThrow(StaticBuildError);
    }

    const parsed = parseBuildArgs([
      './my-app',
      '--out',
      './build-out',
      '--base-url',
      '/previews/demo',
      '--preview-id',
      '../evil/id!!',
      '--device',
      'pixel-9',
    ]);
    expect(parsed.baseUrl).toBe('/previews/demo/');
    expect(parsed.previewId).toBe('evil-id');
    expect(parsed.devicePreset.id).toBe('pixel-9');
  });

  test('2. Failure path: nonexistent project exits non-zero with actionable error and leaves ZERO partial output dir', async () => {
    const outDir = path.join(makeTempDir('op-build-fail-parent-'), 'should-not-exist');
    const proc = Bun.spawnSync(
      ['bun', CLI_ENTRY, 'build', '/nonexistent/app', '--out', outDir],
      { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' }
    );
    const stderr = proc.stderr.toString('utf8');
    expect(proc.exitCode).not.toBe(0);
    expect(stderr).toContain('does not exist');
    expect(fs.existsSync(outDir)).toBe(false);

    // Also verify empty unrecognized directory fails cleanly without creating output dir
    const emptyDir = makeTempDir('op-build-empty-proj-');
    const outDir2 = path.join(makeTempDir('op-build-fail-parent2-'), 'should-not-exist-2');
    await expect(
      buildStaticPreview({ projectDir: emptyDir, outDir: outDir2 })
    ).rejects.toBeInstanceOf(StaticBuildError);
    expect(fs.existsSync(outDir2)).toBe(false);
  });

  test('3. Happy path (RN/Expo): emits content-hashed assets, manifest.json, and ZERO root-absolute URLs when baseUrl is ./', async () => {
    const projectDir = createSampleRnProject(makeTempDir('op-rn-static-proj-'));
    const outDir = path.join(makeTempDir('op-rn-static-out-'), 'dist');

    const proc = Bun.spawnSync(
      [
        'bun',
        CLI_ENTRY,
        'build',
        projectDir,
        '--out',
        outDir,
        '--preview-id',
        'rn-preview-42',
        '--device',
        'iphone-17-pro',
      ],
      { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' }
    );

    if (proc.exitCode !== 0) {
      throw new Error(
        `openpeach build failed (exit ${proc.exitCode}):\n${proc.stderr.toString('utf8')}`
      );
    }

    const manifestPath = path.join(outDir, 'manifest.json');
    expect(fs.existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as StaticExportManifest;

    expect(manifest.mode).toBe('static');
    expect(manifest.platform).toBe('rn');
    // Regression: appName must come from the resolved project's package.json name
    expect(manifest.appName).toBe('static-rn-demo');
    expect(manifest.previewId).toBe('rn-preview-42');
    expect(manifest.baseUrl).toBe('./');
    expect(manifest.appBundle).toMatch(/^assets\/app\.[0-9a-f]{8}\.js$/);
    expect(manifest.browserRuntimeUrl).toMatch(/^assets\/browser-runtime\.[0-9a-f]{8}\.js$/);
    expect(manifest.compositorWorkerUrl).toMatch(/^compositor-worker\.[0-9a-f]{8}\.js$/);
    expect(manifest.assets.engineWasmUrl).toMatch(/^assets\/openpeach_engine\.[0-9a-f]{8}\.wasm$/);
    expect(manifest.assets.canvaskitJsUrl).toMatch(/^canvaskit\/canvaskit\.[0-9a-f]{8}\.js$/);
    expect(manifest.assets.canvaskitWasmUrl).toMatch(/^canvaskit\/canvaskit\.[0-9a-f]{8}\.wasm$/);
    expect(manifest.assets.fonts.length).toBeGreaterThan(0);

    // Every file declared in manifest exists on disk with exact byte count
    for (const f of manifest.files) {
      const abs = path.join(outDir, f.path);
      expect(fs.existsSync(abs)).toBe(true);
      expect(fs.statSync(abs).size).toBe(f.bytes);
    }

    // Verify ZERO root-absolute src="/" or href="/" URLs in index.html when baseUrl === './'
    const indexHtml = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    expect(indexHtml).toContain('window.__OPENPEACH_STATIC_CONFIG__');
    expect(indexHtml).toContain(`src="./${manifest.browserRuntimeUrl}"`);
    expect(indexHtml).not.toMatch(/\b(?:src|href)="\/(?!\/)/);
    expect(indexHtml).not.toContain("'/compositor-worker.js'");
  });

  test('4. Happy path (SwiftUI): compiles SwiftWasm .wasm + emits self-contained static export', async () => {
    const projectDir = createSampleSwiftUIProject(makeTempDir('op-swift-static-proj-'));
    const outDir = path.join(makeTempDir('op-swift-static-out-'), 'dist');

    const result = await buildStaticPreview({
      projectDir,
      outDir,
      previewId: 'swift-preview-7',
      baseUrl: './',
      device: 'iphone-17-pro',
    });

    expect(result.platform).toBe('swiftui');
    expect(result.manifest.mode).toBe('static');
    expect(result.manifest.previewId).toBe('swift-preview-7');
    expect(result.manifest.wasmUrl).toMatch(/^assets\/app\.[0-9a-f]{8}\.wasm$/);

    const wasmAbs = path.join(outDir, result.manifest.wasmUrl!);
    expect(fs.existsSync(wasmAbs)).toBe(true);
    const wasmBytes = fs.readFileSync(wasmAbs);
    // Wasm magic bytes: \0asm
    expect(wasmBytes[0]).toBe(0x00);
    expect(wasmBytes[1]).toBe(0x61);
    expect(wasmBytes[2]).toBe(0x73);
    expect(wasmBytes[3]).toBe(0x6d);

    const indexHtml = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    expect(indexHtml).toContain('"platform":"swiftui"');
    expect(indexHtml).not.toMatch(/\b(?:src|href)="\/(?!\/)/);

    // Every icon/manifest link in <head>, and every icon the web manifest lists, resolves in the export.
    const docsDir = path.join(REPO_ROOT, 'docs');
    const headLinks = [...indexHtml.matchAll(/<link rel="(?:icon|apple-touch-icon|manifest)" href="([^"]+)"/g)].map((m) => m[1]!);
    expect(headLinks.length).toBe(4);
    const webManifest = JSON.parse(fs.readFileSync(path.join(outDir, 'site.webmanifest'), 'utf8')) as { icons: Array<{ src: string }> };
    const exported = [...headLinks.map((href) => path.join(outDir, href)), ...webManifest.icons.map((icon) => path.join(outDir, icon.src))];
    for (const file of exported) {
      expect(fs.readFileSync(file).equals(fs.readFileSync(path.join(docsDir, path.basename(file))))).toBe(true);
      expect(result.manifest.files.some((f) => f.path === path.basename(file))).toBe(true);
    }
  }, 90000);

  test('5. Headless Chrome CDP E2E: subpath /previews/test-42/ renders non-blank Skia canvas with ZERO 404s, ZERO /ws attempts, and isolated previewId storage', async () => {
    if (!fs.existsSync(CHROME_BIN)) {
      console.warn(`Skipping Chrome CDP E2E test: Chrome binary not found at ${CHROME_BIN}`);
      return;
    }

    const projectDir = createSampleRnProject(makeTempDir('op-e2e-rn-proj-'), 'subpath-rn-demo');
    const outDir = path.join(makeTempDir('op-e2e-rn-out-'), 'dist');

    const built = await buildStaticPreview({
      projectDir,
      outDir,
      baseUrl: '/previews/test-42/',
      previewId: 'test-42',
      device: 'iphone-17-pro',
    });

    const mountPrefix = '/previews/test-42/';
    const requestLog: Array<{ pathname: string; status: number }> = [];
    const wsAttempts: string[] = [];

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/ws' || req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
          wsAttempts.push(url.pathname);
          requestLog.push({ pathname: url.pathname, status: 404 });
          return new Response('WebSocket disabled in static mode', { status: 404 });
        }
        if (!url.pathname.startsWith(mountPrefix)) {
          requestLog.push({ pathname: url.pathname, status: 404 });
          return new Response('Not Found (outside subpath mount)', { status: 404 });
        }
        let rel = url.pathname.slice(mountPrefix.length);
        if (!rel || rel.endsWith('/')) {
          rel = `${rel}index.html`;
        }
        const safePath = path.resolve(outDir, rel);
        if (!safePath.startsWith(outDir) || !fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
          requestLog.push({ pathname: url.pathname, status: 404 });
          return new Response('Not Found', { status: 404 });
        }
        requestLog.push({ pathname: url.pathname, status: 200 });
        return new Response(Bun.file(safePath), {
          status: 200,
          headers: {
            'Content-Type': getStaticMime(safePath),
            'Cache-Control': 'no-cache',
          },
        });
      },
    });

    const cdpUserDataDir = makeTempDir('op-chrome-static-e2e-');
    const cdpPort = 9300 + Math.floor(Math.random() * 500);
    const chromeProc = Bun.spawn(
      [
        CHROME_BIN,
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${cdpUserDataDir}`,
        '--window-size=1280,960',
        'about:blank',
      ],
      { stdout: 'pipe', stderr: 'pipe' }
    );

    let cdp: CdpClient | null = null;
    try {
      const listResp = await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`, 15000);
      const targets = (await listResp.json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
      const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (!pageTarget?.webSocketDebuggerUrl) {
        throw new Error('Could not find Chrome CDP page target');
      }

      cdp = await CdpClient.connect(pageTarget.webSocketDebuggerUrl);
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');

      const previewUrl = `http://127.0.0.1:${server.port}${mountPrefix}`;
      await cdp.send('Page.navigate', { url: previewUrl });

      const readyState = await waitForCondition(async () => {
        const st = await cdp!.evaluate<any>(`({
          ready: Boolean(window.__OPENPEACH_STATE__?.ready),
          skiaLoaded: Boolean(window.__OPENPEACH_STATE__?.skiaLoaded),
          lastRenderedFrame: Number(window.__OPENPEACH_STATE__?.lastRenderedFrame || 0),
          staticMode: Boolean(window.__OPENPEACH_STATE__?.staticMode),
          previewId: window.__OPENPEACH_STATE__?.previewId || null,
          staticBootError: window.__OPENPEACH_STATE__?.staticBootError || null,
          a11yText: JSON.stringify(window.__OPENPEACH_STATE__?.accessibilityTree || {}),
          wsPillText: document.getElementById('pill-ws')?.textContent || '',
        })`);
        if (st.staticBootError) {
          throw new Error(`Static boot failed in Chrome: ${st.staticBootError}`);
        }
        return st.ready && st.skiaLoaded && st.lastRenderedFrame >= 1 ? st : null;
      }, 'static preview ready + Skia first frame');

      expect(readyState.staticMode).toBe(true);
      expect(readyState.previewId).toBe('test-42');
      expect(readyState.wsPillText).toContain('Static Mode');
      expect(readyState.a11yText).toContain('OpenPeach Static RN');
      expect(readyState.a11yText).toContain('Count: 0');

      // Verify ZERO /ws attempts and ZERO 404s (ignoring browser's automatic /favicon.ico probe)
      const nonFavicon404s = requestLog.filter(
        (r) => r.status === 404 && r.pathname !== '/favicon.ico'
      );
      expect(wsAttempts).toEqual([]);
      expect(nonFavicon404s).toEqual([]);

      // Verify non-blank screenshot via CDP
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const pngBytes = Buffer.from(shot.data, 'base64');
      expect(pngBytes.byteLength).toBeGreaterThan(5000);

      // Verify isolated previewId storage & interactive Mock Panel / mockBridgeBus
      const storageAndMockCheck = await cdp.evaluate<any>(`(async () => {
        const rt = window.OpenPeachBrowserRuntime;
        const storageMod = window.__OPENPEACH_HOST_MODULES__['__bridge__:storage'];
        await rt.AsyncStorage.setItem('theme_pref', 'ocean');
        const readBack = await rt.AsyncStorage.getItem('theme_pref');
        const localKeys = [];
        for (let i = 0; i < localStorage.length; i++) {
          localKeys.push(localStorage.key(i));
        }
        const idbDbs = typeof indexedDB.databases === 'function'
          ? (await indexedDB.databases()).map((d) => d.name)
          : [];
        const otherBridge = storageMod.createStorageBridges({ previewId: 'other-99' });
        const otherRead = await otherBridge.AsyncStorage.getItem('theme_pref');
        rt.mockBridgeBus.setLocation({ latitude: 37.5665, longitude: 126.978 });
        const loc = rt.mockBridgeBus.getState().location;
        return {
          readBack,
          otherRead,
          resolvedPreviewId: storageMod.resolvePreviewId(),
          localKeys,
          idbDbs,
          loc,
        };
      })()`);

      expect(storageAndMockCheck.resolvedPreviewId).toBe('test-42');
      expect(storageAndMockCheck.readBack).toBe('ocean');
      expect(storageAndMockCheck.otherRead).toBeNull();
      const hasNamespacedLocalKey = storageAndMockCheck.localKeys.some(
        (k: string) => k.startsWith('openpeach:test-42:') && k.includes('theme_pref')
      );
      const hasNamespacedIdb = storageAndMockCheck.idbDbs.includes('openpeach-db-test-42');
      expect(hasNamespacedLocalKey || hasNamespacedIdb).toBe(true);
      expect(storageAndMockCheck.loc.latitude).toBeCloseTo(37.5665, 3);

      // Verify zero uncaught page exceptions
      expect(cdp.pageExceptions).toEqual([]);
      expect(built.manifest.appBundle).toBeTruthy();
    } finally {
      cdp?.close();
      chromeProc.kill();
      server.stop(true);
    }
  }, 60000);
});
