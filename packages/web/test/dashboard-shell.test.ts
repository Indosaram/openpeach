import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEVICE_PRESETS, REFERENCE_DEVICE_METRICS } from '../../core/src/device-presets.ts';
import { DEVICE_TOOLBAR_PRESETS } from '../src/inspector-controller.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/** Drains a child stream and resolves with the first capture of `pattern`. */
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
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
    return res.result.value as T;
  }

  setViewport(width: number, height: number): Promise<unknown> {
    return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  }
}

let serverProc: ReturnType<typeof Bun.spawn> | null = null;
let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
let cdp: Cdp | null = null;
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-dashboard-shell-'));

beforeAll(async () => {
  serverProc = Bun.spawn([process.execPath, CLI_ENTRY, 'serve', '--port', '0'], {
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const origin = `http://${await waitForLine(serverProc.stdout as ReadableStream<Uint8Array>, /listening on (127\.0\.0\.1:\d+)/)}`;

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
  const browserWs = await waitForLine(chromeProc.stderr as ReadableStream<Uint8Array>, /DevTools listening on (ws:\/\/\S+)/);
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
  const loaded = cdp.once('Page.loadEventFired');
  await cdp.send('Page.navigate', { url: `${origin}/` });
  await loaded;
});

afterAll(async () => {
  chromeProc?.kill();
  serverProc?.kill();
  await Promise.all([chromeProc?.exited, serverProc?.exited]);
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

function expectedToolbarLabel(id: string): string {
  const preset = DEVICE_TOOLBAR_PRESETS.find((p) => p.id === id)!;
  const core = DEVICE_PRESETS[preset.runtimePresetId];
  const name =
    core.width === preset.width && core.height === preset.height && core.scale === preset.scale ? core.name : preset.name;
  return `${name} (${Math.round(preset.width)}×${Math.round(preset.height)} @${preset.scale}x)`;
}

describe('dashboard shell (live page)', () => {
  test('device menu and status pill name the active device from the same preset data', async () => {
    const state = await cdp!.evaluate<{ options: Array<[string, string]>; selected: string; pill: string }>(`(() => {
      const sel = document.getElementById('device-selector');
      return {
        options: Array.from(sel.options).map((o) => [o.value, o.textContent]),
        selected: sel.options[sel.selectedIndex].textContent,
        pill: document.getElementById('pill-device').textContent,
      };
    })()`);
    expect(state.options).toEqual(DEVICE_TOOLBAR_PRESETS.map((p) => [p.id, expectedToolbarLabel(p.id)]));
    expect(state.pill).toBe(`Device: ${state.selected}`);
    expect(state.selected).toContain(DEVICE_PRESETS['iphone-17-pro'].name);
    expect(state.options.map(([, label]) => label)).toContain(expectedToolbarLabel('iphone-se'));
    expect(expectedToolbarLabel('iphone-se')).toContain(REFERENCE_DEVICE_METRICS['iphone-se-3'].width.toString());
  });

  test('icon-only toolbar buttons expose an accessible name and the 32px icon-button width', async () => {
    await cdp!.setViewport(1280, 800);
    const buttons = await cdp!.evaluate<Array<{ id: string; label: string | null; text: string; hidden: boolean; width: string }>>(`
      Array.from(document.querySelectorAll('#collab-toolbar > .toolbar-btn')).map((btn) => {
        const span = btn.querySelector(':scope > span');
        return {
          id: btn.id,
          label: btn.getAttribute('aria-label'),
          text: span ? span.textContent : '',
          hidden: span ? getComputedStyle(span).display === 'none' : false,
          width: getComputedStyle(btn).width,
        };
      })`);
    expect(buttons.length).toBe(6);
    for (const btn of buttons) {
      expect(btn.hidden).toBe(true);
      expect(btn.width).toBe('32px');
      expect(btn.label?.startsWith(btn.text)).toBe(true);
    }
  });

  test('the topbar stays pinned on the desktop shell and scrolls away on the stacked layout', async () => {
    await cdp!.setViewport(1440, 900);
    expect(await cdp!.evaluate<string>(`getComputedStyle(document.querySelector('.studio-topbar')).position`)).toBe('sticky');

    await cdp!.setViewport(390, 844);
    const stacked = await cdp!.evaluate<{ position: string; bottomAfterScroll: number }>(`(() => {
      const bar = document.querySelector('.studio-topbar');
      window.scrollTo(0, bar.offsetHeight + 1);
      const result = { position: getComputedStyle(bar).position, bottomAfterScroll: bar.getBoundingClientRect().bottom };
      window.scrollTo(0, 0);
      return result;
    })()`);
    expect(stacked.position).toBe('static');
    expect(stacked.bottomAfterScroll).toBeLessThanOrEqual(0);
  });
});
