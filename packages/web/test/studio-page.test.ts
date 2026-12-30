import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBrowserRuntimeSplitPlugin } from '../../cli/src/commands/build.ts';
import { DEVICE_TOOLBAR_PRESETS } from '../src/inspector-controller.ts';
import { buildFrameworkTestWasmModule } from './framework-test-wasm.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'packages/web/public');
const TIMEOUT_MS = 20_000;

/** The real page and a runtime bundle of the current source, served by a small Studio stand-in. */
describe('Studio page in a browser', () => {
  const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-studio-page-'));
  const sockets = new Set<Bun.ServerWebSocket<undefined>>();
  const results = new Map<string, (result: Record<string, unknown>) => void>();
  let tabWaiters: Array<{ version: number; resolve: () => void }> = [];
  let studioMode = true;
  let build = 1;
  let runId = 'first run';
  let appWasm = buildFrameworkTestWasmModule();
  let appWasmGate = Promise.resolve();
  let onDisconnect: (() => void) | undefined;
  let server: Bun.Server<undefined>;
  let view: Bun.WebView;

  function withTimeout<T>(promise: Promise<T>, what: string): Promise<T> {
    const late = Promise.withResolvers<never>();
    const timer = setTimeout(() => late.reject(new Error(`timed out: ${what}`)), TIMEOUT_MS);
    return Promise.race([promise, late.promise]).finally(() => clearTimeout(timer));
  }

  /** Resolves when a tab says that this build is on screen. */
  function shown(version: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    tabWaiters.push({ version, resolve });
    return withTimeout(promise, `build ${version} on screen`);
  }

  const evaluate = async (expression: string): Promise<any> => JSON.parse(String(await view.evaluate(`JSON.stringify(${expression})`)));

  /** Waits in the page until the expression is true, looking again after every DOM change. */
  const pageUntil = (expression: string) =>
    withTimeout(
      Promise.resolve(
        view.evaluate(`new Promise((resolve) => {
          const check = () => { if (${expression}) { observer.disconnect(); resolve(true); } };
          const observer = new MutationObserver(check);
          observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
          check();
        })`)
      ),
      expression
    );

  const setSize = async (width: number, height: number) => {
    await view.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    // Two frames: one for the resize handlers, one for the layout they cause.
    await view.evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await view.evaluate('Promise.all(document.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))).then(() => true)');
  };

  const box = (selector: string) =>
    evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`) as Promise<
      Record<'left' | 'top' | 'right' | 'bottom', number>
    >;

  function command(action: Record<string, unknown>): Promise<Record<string, unknown>> {
    const requestId = crypto.randomUUID();
    const { promise, resolve } = Promise.withResolvers<Record<string, unknown>>();
    results.set(requestId, resolve);
    for (const socket of sockets) socket.send(JSON.stringify({ type: 'studio_preview_cmd', requestId, ...action }));
    return withTimeout(promise, 'a preview result');
  }

  async function open(width: number, height: number): Promise<void> {
    await view.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    const ready = studioMode ? shown(build) : Promise.resolve();
    await view.navigate(server.url.href);
    await ready;
  }

  const status = () => ({
    ok: true,
    studioMode: true,
    access: 'full',
    projectDir: '/tmp/app',
    url: server.url.origin,
    lanUrl: null,
    files: ['App.swift'],
    quickMods: [],
    templates: [],
    activities: [],
    appName: 'Test App',
    canUndo: false,
    undoLabel: null,
    build: { status: 'ok', version: build },
  });

  beforeAll(async () => {
    const bundle = await Bun.build({
      entrypoints: [path.join(REPO_ROOT, 'packages/web/src/browser-runtime.ts')],
      target: 'browser',
      format: 'iife',
      define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': '""', 'import.meta.dir': '"."' },
      plugins: [createBrowserRuntimeSplitPlugin('full', REPO_ROOT)],
      outdir: bundleDir,
    });
    const script = bundle.outputs[0];
    if (!script) throw new Error('no runtime bundle');

    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req, srv) {
        const { pathname } = new URL(req.url);
        const file = (name: string) => new Response(Bun.file(name));
        if (pathname === '/ws') return srv.upgrade(req) ? undefined : new Response(null, { status: 400 });
        if (pathname === '/') return file(path.join(PUBLIC_DIR, 'index.html'));
        if (pathname === '/openpeach-browser-runtime.js') return file(script.path);
        if (pathname === '/compositor-worker.js') return file(path.join(PUBLIC_DIR, 'compositor-worker.js'));
        if (pathname.startsWith('/canvaskit/')) return file(path.join(REPO_ROOT, 'node_modules/canvaskit-wasm/bin', path.basename(pathname)));
        if (pathname === '/api/run-config') {
          return Response.json({ mode: 'run', studioMode, projectType: 'swiftui', appName: 'Test App', device: 'iphone-17-pro', wasmUrl: '/app.wasm' });
        }
        if (pathname === '/app.wasm') await appWasmGate;
        if (pathname === '/app.wasm') return new Response(appWasm, { headers: { 'Content-Type': 'application/wasm' } });
        if (pathname === '/api/studio/status' && studioMode) return Response.json(status());
        if (pathname === '/api/studio/preview/result') {
          const result = (await req.json()) as Record<string, unknown>;
          results.get(String(result.requestId))?.(result);
          return Response.json({ ok: true });
        }
        return new Response(null, { status: 404 });
      },
      websocket: {
        open(socket) {
          sockets.add(socket);
          if (studioMode) socket.send(JSON.stringify({ type: 'studio_state', runId, ...status() }));
        },
        message(_socket, data) {
          const message = typeof data === 'string' ? JSON.parse(data) : {};
          if (message.type !== 'studio_tab') return;
          tabWaiters = tabWaiters.filter(({ version, resolve }) => {
            if (version === message.version) resolve();
            return version !== message.version;
          });
        },
        close(socket) {
          sockets.delete(socket);
          onDisconnect?.();
        },
      },
    });
    view = new Bun.WebView({ width: 1440, height: 900, backend: { type: 'chrome' } });
    await view.navigate('about:blank');
    await open(1440, 900);
  }, 60_000);

  afterAll(async () => {
    view?.close();
    await server?.stop(true);
    fs.rmSync(bundleDir, { recursive: true, force: true });
  });

  test('answers an agent with a real image of the build on screen', async () => {
    const result = await command({ action: 'tap', x: 0, y: 0 });
    expect(result).toMatchObject({ ok: true, version: 1, viewport: { width: 402, height: 874 }, mimeType: 'image/png' });
    expect(Buffer.from(String(result.pngBase64), 'base64').subarray(1, 4).toString()).toBe('PNG');
  }, 30_000);

  test('lays the app out for the exact size of the chosen device, also rotated', async () => {
    for (const preset of DEVICE_TOOLBAR_PRESETS) {
      await view.evaluate(`(() => { const s = document.getElementById('device-selector'); s.value = ${JSON.stringify(preset.id)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await view.evaluate("document.getElementById('btn-rotate-device').click()");
      expect((await command({ action: 'snapshot' })).viewport).toEqual({ width: preset.height, height: preset.width });
      await view.evaluate("document.getElementById('btn-rotate-device').click()");
      expect((await command({ action: 'snapshot' })).viewport).toEqual({ width: preset.width, height: preset.height });
    }
  }, 30_000);

  test.each([
    [1440, 900],
    [768, 1024],
    [390, 844],
  ])('shows the whole device and the panel side by side at %ix%i, for iPhone and iPad', async (width, height) => {
    await setSize(width, height);
    for (let device = 0; device < 2; device++) {
      await view.evaluate("document.getElementById('studio-btn-device').click()");
      await setSize(width, height);
      const [bezel, bar, panel] = [await box('.bezel'), await box('#studio-control-bar'), await box('#ios-studio-panel')];
      expect(bezel.top).toBeGreaterThanOrEqual(0);
      expect(bezel.right).toBeLessThanOrEqual(width);
      expect(bezel.bottom).toBeLessThanOrEqual(bar.top);
      expect(bar.bottom).toBeLessThanOrEqual(height);
      expect(panel.bottom).toBeLessThanOrEqual(height);
      if (panel.top > 0) expect(bar.bottom).toBeLessThanOrEqual(panel.top);
      else expect(bezel.left).toBeGreaterThanOrEqual(panel.right);
    }
  }, 30_000);

  test('the full-screen buttons do not cover the app', async () => {
    await setSize(390, 844);
    await view.evaluate("document.getElementById('studio-btn-full-screen').click()");
    await pageUntil("document.body.classList.contains('take-over-mode')");
    await setSize(390, 844);
    const [canvas, buttons] = [await box('#sim-canvas'), await box('#btn-exit-take-over')];
    expect(canvas.bottom).toBeLessThanOrEqual(buttons.top);
    expect(buttons.bottom).toBeLessThanOrEqual(844);
    await view.evaluate("document.getElementById('btn-exit-take-over').click()");
    await pageUntil("!document.body.classList.contains('take-over-mode')");
  }, 30_000);

  test('loads a build that was made while the connection was down', async () => {
    build = 2;
    const reloaded = shown(2);
    for (const socket of sockets) socket.close();
    await reloaded;
    expect(await command({ action: 'snapshot' })).toMatchObject({ ok: true, version: 2 });
  }, 30_000);

  test('loads the app again when Studio restarted, even with the same build number', async () => {
    await view.evaluate("document.getElementById('preview-note').dataset.status = 'old run'");
    runId = 'second run';
    for (const socket of sockets) socket.close();
    // Only loading the app writes this again.
    await pageUntil("document.getElementById('preview-note').dataset.status === 'running'");
    expect(await command({ action: 'snapshot' })).toMatchObject({ ok: true, version: build });
  }, 30_000);

  test('leaves the server when the person goes to another page', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    onDisconnect = resolve;
    await view.navigate('about:blank');
    await withTimeout(promise, 'the page to disconnect');
    onDisconnect = undefined;
    expect(sockets.size).toBe(0);
    await open(1440, 900);
  }, 30_000);

  test('does not show the scene of the server while the app is loading', async () => {
    const gate = Promise.withResolvers<void>();
    appWasmGate = gate.promise;
    await view.navigate(server.url.href);
    await pageUntil("document.getElementById('preview-note')?.dataset.status === 'starting'");
    await pageUntil("document.getElementById('studio-build-status')?.dataset.status !== undefined");
    const scene = { id: 'root', type: 'view', bounds: { x: 0, y: 0, width: 402, height: 874 }, children: [] };
    const packet = { type: 'scene_diff', full: true, scene, frameNumber: 77, sceneHash: 'server-scene', damageRects: [], timestampMs: Date.now() };
    const loaded = shown(build);
    for (const socket of sockets) {
      socket.send(JSON.stringify(packet));
      // Handled after the scene, so its effect says that the scene was handled too.
      socket.send(JSON.stringify({ type: 'controller_update', controllerId: 'x', spectatorCount: 6 }));
    }
    await pageUntil("document.getElementById('m-viewers').textContent.includes('6 spec')");
    expect(await evaluate("document.getElementById('m-frame').textContent")).not.toContain('server-scene');
    gate.resolve();
    await loaded;
  }, 30_000);

  test('a crash is visible, is reported to the agent, and a restart recovers from it', async () => {
    appWasm = buildFrameworkTestWasmModule({ trapOnTouch: true });
    build = 3;
    const reloaded = shown(3);
    for (const socket of sockets) socket.send(JSON.stringify({ type: 'swiftwasm_reload', version: 3 }));
    await reloaded;
    expect(await command({ action: 'tap', x: 0.5, y: 0.5 })).toMatchObject({ ok: false, code: 'app_crashed', version: 3 });
    expect(await evaluate("document.getElementById('preview-note').hidden")).toBe(false);

    const restarted = shown(3);
    await view.evaluate("document.getElementById('btn-preview-restart').click()");
    await restarted;
    expect(await evaluate("document.getElementById('preview-note').hidden")).toBe(true);
    expect(await command({ action: 'snapshot' })).toMatchObject({ ok: true, version: 3 });
  }, 30_000);

  test('a failed first start is shown as a failure', async () => {
    const good = appWasm;
    appWasm = new Uint8Array([1, 2, 3]);
    await view.navigate(server.url.href);
    await pageUntil("document.getElementById('preview-note')?.dataset.status === 'failed'");
    expect(await evaluate("document.getElementById('studio-build-status').dataset.status")).toBe('error');
    expect(await command({ action: 'snapshot' })).toMatchObject({ ok: false, code: 'preview_failed' });
    appWasm = good;
  }, 30_000);

  test('on a narrow dashboard the panel opens on the screen and says that no Studio is running', async () => {
    studioMode = false;
    await open(768, 1024);
    await view.evaluate("document.getElementById('btn-toggle-studio').click()");
    await pageUntil("!document.getElementById('studio-offline').hidden");
    await setSize(768, 1024);
    const panel = await box('#ios-studio-panel');
    expect(panel.top).toBeGreaterThanOrEqual(0);
    expect(panel.bottom).toBeLessThanOrEqual(1024);
    expect(panel.bottom - panel.top).toBeGreaterThan(200);
  }, 30_000);
});
