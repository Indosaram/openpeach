import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEVICE_PRESETS } from '../../core/src/device-presets.ts';
import {
  DESKTOP_TOOLBAR_PRESETS,
  DEVICE_TOOLBAR_PRESETS,
  isDesktopDevicePreset,
  resolveDesktopToolbarPreset,
} from '../src/inspector-controller.ts';

const WEB_PUBLIC_DIR = path.resolve(import.meta.dir, '../public');
const INDEX_HTML_PATH = path.join(WEB_PUBLIC_DIR, 'index.html');
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function waitForLine(stream: ReadableStream<Uint8Array>, pattern: RegExp): Promise<string> {
  return new Promise((resolve, reject) => {
    const decoder = new TextDecoder();
    const reader = stream.getReader();
    let log = '';
    let found = false;
    (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (found) continue;
        log += decoder.decode(value, { stream: true });
        const match = log.match(pattern);
        if (match) {
          found = true;
          resolve(match[1]!);
        }
      }
      if (!found) reject(new Error(`process exited before ${pattern}:\n${log}`));
    })().catch(reject);
  });
}

class Cdp {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners: Array<(msg: any) => void> = [];

  constructor(private ws: WebSocket) {
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      const waiter = msg.id ? this.pending.get(msg.id) : undefined;
      if (waiter) {
        this.pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(msg.error.message));
        else waiter.resolve(msg.result);
      } else {
        for (const listener of this.listeners) listener(msg);
      }
    });
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  once(method: string): Promise<any> {
    return new Promise((resolve) => {
      const listener = (msg: any) => {
        if (msg.method !== method) return;
        this.listeners = this.listeners.filter((l) => l !== listener);
        resolve(msg.params);
      };
      this.listeners.push(listener);
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
    }
    return res.result.value as T;
  }

  setViewport(width: number, height: number): Promise<unknown> {
    return this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }
}

async function waitForCondition<T>(
  fn: () => Promise<T>,
  predicate: (val: T) => boolean,
  timeoutMs = 5000
): Promise<T> {
  const start = Date.now();
  let lastVal: T;
  for (;;) {
    lastVal = await fn();
    if (predicate(lastVal)) return lastVal;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for condition. Last value: ${JSON.stringify(lastVal)}`);
    }
    await Bun.sleep(40);
  }
}

describe('Task 9 — Desktop Toolbar Presets & DOM Contracts', () => {
  test('exports DESKTOP_TOOLBAR_PRESETS separately while keeping 4 mobile DEVICE_TOOLBAR_PRESETS untouched', () => {
    expect(DEVICE_TOOLBAR_PRESETS).toHaveLength(4);
    expect(DESKTOP_TOOLBAR_PRESETS.map((p) => p.id)).toEqual([
      'macos-desktop',
      'windows-desktop',
    ]);

    const mac = resolveDesktopToolbarPreset('macos-desktop')!;
    expect(mac.formFactor).toBe('desktop');
    expect(mac.width).toBe(DEVICE_PRESETS['macos-desktop'].width);
    expect(mac.height).toBe(DEVICE_PRESETS['macos-desktop'].height);
    expect(mac.scale).toBe(2);
    expect(mac.hasDynamicIsland).toBe(false);
    expect(mac.hasHomeIndicator).toBe(false);
    expect(mac.titleBarHeight).toBe(28);

    const win = resolveDesktopToolbarPreset('windows-desktop')!;
    expect(win.formFactor).toBe('desktop');
    expect(win.width).toBe(DEVICE_PRESETS['windows-desktop'].width);
    expect(win.height).toBe(DEVICE_PRESETS['windows-desktop'].height);
    expect(win.scale).toBe(1);
    expect(win.hasDynamicIsland).toBe(false);
    expect(win.hasHomeIndicator).toBe(false);
    expect(win.titleBarHeight).toBe(32);

    expect(isDesktopDevicePreset('macos-desktop')).toBe(true);
    expect(isDesktopDevicePreset('windows-desktop')).toBe(true);
    expect(isDesktopDevicePreset('pixel-9')).toBe(false);
    expect(isDesktopDevicePreset('iphone-17-pro')).toBe(false);
    expect(resolveDesktopToolbarPreset('pixel-9')).toBeNull();
  });

  test('index.html defines Tauri WebView stage without static src, desktop chrome, and preserves DOM contracts', () => {
    const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');

    expect(html).toContain(
      '<iframe id="tauri-webview-stage" title="Tauri WebView Stage" hidden sandbox="allow-scripts allow-same-origin allow-forms allow-modals"></iframe>'
    );
    expect(html).toContain('id="desktop-window-chrome"');
    expect(html).toContain('id="desktop-window-title"');
    expect(html).toContain('id="tauri-inspector-section"');
    expect(html).toContain('id="tauri-commands-list"');
    expect(html).toContain('id="tauri-ipc-log"');
    expect(html).toContain('id="hmr-error-banner" class="hmr-error-banner" role="alert"');
    expect(html).toContain('.bezel[data-device="macos-desktop"] .island');
    expect(html).toContain('.bezel[data-device="windows-desktop"] .island');

    const rootAbsoluteAttrs = html.match(/(?:src|href)=["']\/[^"']*["']/g) ?? [];
    expect(rootAbsoluteAttrs).toEqual(['src="/openpeach-browser-runtime.js"']);
  });
});

const hasChrome = fs.existsSync(CHROME_BIN);

describe.skipIf(!hasChrome)('Task 9 — Live Browser Stage (Desktop Chrome, Tauri WebView & Android Compose)', () => {
  let mockServer: ReturnType<typeof Bun.serve> | null = null;
  let proxyServer: ReturnType<typeof Bun.serve> | null = null;
  let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
  let cdp: Cdp | null = null;
  const wsClients = new Set<any>();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-t9-stage-'));
  let activeRunConfig: Record<string, unknown> = { mode: 'serve', target: 'demo', device: 'iphone-17-pro' };
  let serverOrigin = '';
  let proxyOrigin = '';

  function broadcastWs(payload: Record<string, unknown>) {
    const raw = JSON.stringify(payload);
    for (const client of wsClients) {
      client.send(raw);
    }
  }

  beforeAll(async () => {
    proxyServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        return new Response(
          `<!DOCTYPE html><html><head><title>Tauri Mock App</title></head><body><main id="tauri-app-root" data-reload="${url.searchParams.get('_op_reload') || '0'}">Hello Tauri</main></body></html>`,
          { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      },
    });
    proxyOrigin = `http://127.0.0.1:${proxyServer.port}`;

    mockServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, server) {
        const url = new URL(req.url);
        if (url.pathname === '/ws') {
          if (server.upgrade(req, { data: undefined })) return undefined;
          return new Response('Upgrade failed', { status: 400 });
        }
        if (url.pathname === '/api/run-config') {
          return Response.json(activeRunConfig);
        }
        if (url.pathname === '/api/device' && req.method === 'POST') {
          return Response.json({ ok: true });
        }
        if (url.pathname === '/api/recording') {
          return Response.json({ timeline: [], jsonl: '' });
        }
        const filePath =
          url.pathname === '/'
            ? INDEX_HTML_PATH
            : path.join(WEB_PUBLIC_DIR, url.pathname.replace(/^\/+/, ''));
        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          return new Response(Bun.file(filePath));
        }
        return new Response('Not Found', { status: 404 });
      },
      websocket: {
        open(ws) {
          wsClients.add(ws);
        },
        close(ws) {
          wsClients.delete(ws);
        },
        message() {},
      },
    });
    serverOrigin = `http://127.0.0.1:${mockServer.port}`;

    chromeProc = Bun.spawn(
      [
        CHROME_BIN,
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        'about:blank',
      ],
      { stdout: 'ignore', stderr: 'pipe' }
    );
    const browserWs = await waitForLine(
      chromeProc.stderr as ReadableStream<Uint8Array>,
      /DevTools listening on (ws:\/\/\S+)/
    );
    const targets = (await (await fetch(`http://${new URL(browserWs).host}/json`)).json()) as any[];
    const page = targets.find((t) => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    cdp = new Cdp(ws);
    await cdp.send('Page.enable');
    await cdp.setViewport(1440, 900);
  });

  afterAll(async () => {
    chromeProc?.kill();
    await chromeProc?.exited;
    mockServer?.stop(true);
    proxyServer?.stop(true);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  });

  test('renders Tauri WebView stage with macOS/Windows desktop chrome, tauri_reload, tauri_ipc_event, and hmr_error', async () => {
    activeRunConfig = {
      mode: 'run',
      projectType: 'tauri',
      framework: 'tauri',
      renderMode: 'webview',
      appName: 'TauriDemo',
      windowTitle: 'Tauri Demo Window',
      device: 'macos-desktop',
      tauriProxyUrl: `${proxyOrigin}/`,
      tauriVersion: 'v2',
      commands: ['greet', 'save_note'],
    };

    const loaded = cdp!.once('Page.loadEventFired');
    await cdp!.send('Page.navigate', { url: `${serverOrigin}/` });
    await loaded;

    const initial = await waitForCondition(
      () =>
        cdp!.evaluate<any>(`(() => {
          const bezel = document.getElementById('device-bezel');
          const island = bezel.querySelector('.island');
          const chrome = document.getElementById('desktop-window-chrome');
          const tl = bezel.querySelector('.desktop-traffic-lights');
          const winBtns = bezel.querySelector('.desktop-win-controls');
          const title = document.getElementById('desktop-window-title');
          const canvas = document.getElementById('sim-canvas');
          const iframe = document.getElementById('tauri-webview-stage');
          const sel = document.getElementById('device-selector');
          const cmds = Array.from(document.querySelectorAll('#tauri-commands-list .tauri-command-chip')).map((el) => el.textContent);
          return {
            device: bezel.getAttribute('data-device'),
            islandDisplay: getComputedStyle(island).display,
            chromeDisplay: getComputedStyle(chrome).display,
            tlDisplay: getComputedStyle(tl).display,
            winDisplay: getComputedStyle(winBtns).display,
            titleText: title.textContent,
            canvasHidden: canvas.hidden,
            iframeHidden: iframe.hidden,
            iframeSrc: iframe.src,
            iframeWidth: parseFloat(getComputedStyle(iframe).width),
            iframeHeight: parseFloat(getComputedStyle(iframe).height),
            options: Array.from(sel.options).map((o) => o.value),
            cmds,
            wsConnected: document.getElementById('pill-ws').textContent === 'WS: Connected',
          };
        })()`),
      (v) => v.device === 'macos-desktop' && v.iframeHidden === false && v.wsConnected === true
    );

    expect(initial.islandDisplay).toBe('none');
    expect(initial.chromeDisplay).toBe('flex');
    expect(initial.tlDisplay).toBe('flex');
    expect(initial.winDisplay).toBe('none');
    expect(initial.titleText).toBe('Tauri Demo Window');
    expect(initial.canvasHidden).toBe(true);
    expect(initial.iframeHidden).toBe(false);
    expect(initial.iframeSrc).toBe(`${proxyOrigin}/`);
    expect(initial.iframeWidth).toBeGreaterThan(300);
    expect(initial.iframeHeight).toBeGreaterThan(200);
    expect(initial.options).toContain('macos-desktop');
    expect(initial.options).toContain('windows-desktop');
    expect(initial.cmds).toEqual(['greet', 'save_note']);

    // Switch to windows-desktop via #device-selector
    const winState = await cdp!.evaluate<any>(`(() => {
      const sel = document.getElementById('device-selector');
      sel.value = 'windows-desktop';
      sel.dispatchEvent(new Event('change'));
      const bezel = document.getElementById('device-bezel');
      return {
        device: bezel.getAttribute('data-device'),
        islandDisplay: getComputedStyle(bezel.querySelector('.island')).display,
        tlDisplay: getComputedStyle(bezel.querySelector('.desktop-traffic-lights')).display,
        winDisplay: getComputedStyle(bezel.querySelector('.desktop-win-controls')).display,
      };
    })()`);
    expect(winState.device).toBe('windows-desktop');
    expect(winState.islandDisplay).toBe('none');
    expect(winState.tlDisplay).toBe('none');
    expect(winState.winDisplay).toBe('flex');

    // Broadcast tauri_reload (Rust sidecar rebuild) -> reloads iframe and updates commands
    broadcastWs({
      type: 'tauri_reload',
      version: 2,
      scope: 'rust',
      changedFile: 'src-tauri/src/lib.rs',
      rebuildMs: 412,
      commands: ['greet', 'save_note', 'get_version'],
      timestampMs: Date.now(),
    });

    const afterReload = await waitForCondition(
      () =>
        cdp!.evaluate<any>(`(() => ({
          hud: document.getElementById('hmr-hud').textContent,
          iframeSrc: document.getElementById('tauri-webview-stage').src,
          reloadCount: window.__OPENPEACH_STATE__.tauri?.reloadCount ?? 0,
          cmds: Array.from(document.querySelectorAll('#tauri-commands-list .tauri-command-chip')).map((el) => el.textContent),
        }))()`),
      (v) => v.reloadCount >= 1
    );
    expect(afterReload.hud).toContain('Tauri rust v2');
    expect(afterReload.iframeSrc).toContain('_op_reload=1');
    expect(afterReload.cmds).toEqual(['greet', 'save_note', 'get_version']);

    // Broadcast tauri_ipc_event -> logged in inspector
    broadcastWs({
      type: 'tauri_ipc_event',
      event: 'app://counter-updated',
      payload: { count: 7 },
      windowLabel: 'main',
      timestampMs: Date.now(),
    });

    const afterIpc = await waitForCondition(
      () =>
        cdp!.evaluate<any>(`(() => ({
          logText: document.getElementById('tauri-ipc-log').textContent,
          count: window.__OPENPEACH_STATE__.tauri?.ipcEvents?.length ?? 0,
        }))()`),
      (v) => v.count >= 1
    );
    expect(afterIpc.logText).toContain('app://counter-updated');
    expect(afterIpc.logText).toContain('"count":7');

    // Broadcast hmr_error (compile) -> visible role="alert" banner
    broadcastWs({
      type: 'hmr_error',
      version: 3,
      phase: 'compile',
      changedFile: 'src-tauri/src/lib.rs',
      error: 'error[E0308]: mismatched types',
      rebuildMs: 180,
      timestampMs: Date.now(),
    });

    const compileErr = await waitForCondition(
      () =>
        cdp!.evaluate<any>(`(() => {
          const b = document.getElementById('hmr-error-banner');
          return {
            visible: b.classList.contains('visible'),
            role: b.getAttribute('role'),
            heading: document.getElementById('hmr-error-heading').textContent,
            meta: document.getElementById('hmr-error-meta').textContent,
            body: document.getElementById('hmr-error-body').textContent,
          };
        })()`),
      (v) => v.visible === true
    );
    expect(compileErr.role).toBe('alert');
    expect(compileErr.heading).toBe('HMR COMPILE Error');
    expect(compileErr.meta).toContain('src-tauri/src/lib.rs');
    expect(compileErr.body).toContain('error[E0308]');

    // Broadcast hmr_error (ipc)
    broadcastWs({
      type: 'hmr_error',
      version: 4,
      phase: 'ipc',
      changedFile: 'invoke',
      error: 'Unknown Tauri command: missing_cmd',
      rebuildMs: 0,
      timestampMs: Date.now(),
    });

    const ipcErr = await waitForCondition(
      () =>
        cdp!.evaluate<any>(`(() => ({
          heading: document.getElementById('hmr-error-heading').textContent,
          body: document.getElementById('hmr-error-body').textContent,
        }))()`),
      (v) => v.heading === 'HMR IPC Error'
    );
    expect(ipcErr.body).toContain('Unknown Tauri command: missing_cmd');
  });

  test('renders Android/Compose stage on pixel-9 canvas with framework badge, hmr_update, and compile hmr_error', async () => {
    activeRunConfig = {
      mode: 'run',
      projectType: 'android',
      framework: 'android',
      renderMode: 'scene',
      appName: 'ComposeCounter',
      device: 'pixel-9',
      hmr: true,
    };

    const loaded = cdp!.once('Page.loadEventFired');
    await cdp!.send('Page.navigate', { url: `${serverOrigin}/` });
    await loaded;

    const initial = await waitForCondition(
      () =>
        cdp!.evaluate<any>(`(() => {
          const bezel = document.getElementById('device-bezel');
          const chrome = document.getElementById('desktop-window-chrome');
          const canvas = document.getElementById('sim-canvas');
          const iframe = document.getElementById('tauri-webview-stage');
          return {
            device: bezel.getAttribute('data-device'),
            chromeDisplay: getComputedStyle(chrome).display,
            canvasHidden: canvas.hidden,
            iframeHidden: iframe.hidden,
            targetPill: document.getElementById('pill-target').textContent,
            targetStatus: document.getElementById('target-status').textContent,
            hud: document.getElementById('hmr-hud').textContent,
            framework: window.__OPENPEACH_STATE__.framework,
            renderMode: window.__OPENPEACH_STATE__.renderMode,
            wsConnected: document.getElementById('pill-ws').textContent === 'WS: Connected',
          };
        })()`),
      (v) => v.device === 'pixel-9' && v.framework === 'android' && v.wsConnected === true
    );

    expect(initial.chromeDisplay).toBe('none');
    expect(initial.canvasHidden).toBe(false);
    expect(initial.iframeHidden).toBe(true);
    expect(initial.targetPill).toBe('Target: Android Compose');
    expect(initial.targetStatus).toBe('Android Compose: ComposeCounter');
    expect(initial.hud).toContain('Android Compose');
    expect(initial.renderMode).toBe('scene');

    // Broadcast hmr_update with statePreserved
    broadcastWs({
      type: 'hmr_update',
      version: 2,
      changedFile: 'MainScreen.kt',
      rebuildMs: 245,
      bundleMs: 0,
      timestampMs: Date.now(),
      statePreserved: true,
      diff: {
        type: 'scene_diff',
        isKeyframe: true,
        frameNumber: 2,
        sceneHash: 'android-v2',
        fullScene: {
          type: 'View',
          testID: 'root',
          modelRect: { x: 0, y: 0, width: 412, height: 915 },
          presentationRect: { x: 0, y: 0, width: 412, height: 915 },
          style: { backgroundColor: '#FFFFFF' },
          children: [],
        },
        accessibilityTree: [],
        damageRects: [],
      },
    });

    const afterHmr = await waitForCondition(
      () =>
        cdp!.evaluate<any>(`(() => ({
          hud: document.getElementById('hmr-hud').textContent,
          hmr: window.__OPENPEACH_STATE__.hmr,
        }))()`),
      (v) => v.hmr?.status === 'ok' && v.hmr?.version === 2
    );
    expect(afterHmr.hud).toContain('state kept');
    expect(afterHmr.hmr.statePreserved).toBe(true);

    // Broadcast compile hmr_error
    broadcastWs({
      type: 'hmr_error',
      version: 3,
      phase: 'compile',
      changedFile: 'MainScreen.kt',
      error: 'MainScreen.kt:12:5: error: unresolved reference: brokenSymbol',
      rebuildMs: 110,
      timestampMs: Date.now(),
    });

    const compileErr = await waitForCondition(
      () =>
        cdp!.evaluate<any>(`(() => {
          const b = document.getElementById('hmr-error-banner');
          return {
            visible: b.classList.contains('visible'),
            role: b.getAttribute('role'),
            heading: document.getElementById('hmr-error-heading').textContent,
            body: document.getElementById('hmr-error-body').textContent,
          };
        })()`),
      (v) => v.visible === true
    );
    expect(compileErr.role).toBe('alert');
    expect(compileErr.heading).toBe('HMR COMPILE Error');
    expect(compileErr.body).toContain('unresolved reference: brokenSymbol');
  });
});
