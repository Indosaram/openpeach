import { describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getCanvasKit } from '../src/skia-renderer.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const EVIDENCE_DIR = path.join(REPO_ROOT, '.omo/evidence/openpeach-1-0-complete');
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const SHOT_TOKYO_PHOTO = path.join(EVIDENCE_DIR, 'c3-e2e-tokyo-photo.png');
const SHOT_PERMISSION_DENIED = path.join(EVIDENCE_DIR, 'c3-e2e-permission-denied.png');
const SHOT_RELOADED_STORAGE = path.join(EVIDENCE_DIR, 'c3-e2e-reloaded-storage.png');

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  public readonly pageErrors: string[] = [];
  public readonly consoleErrors: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
        } else {
          entry.resolve(msg.result);
        }
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails;
        const text =
          details?.exception?.description || details?.text || JSON.stringify(details);
        this.pageErrors.push(text);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || [])
          .map((a: any) => a.value ?? a.description ?? '')
          .join(' ');
        this.consoleErrors.push(text);
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (e) => reject(new Error(`CDP WS error: ${String(e)}`)), {
        once: true,
      });
    });
    return new CdpClient(ws);
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T = any>(expression: string): Promise<T> {
    const res = await this.send<any>('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'CDP evaluation error'
      );
    }
    return res.result?.value as T;
  }

  async click(x: number, y: number): Promise<void> {
    const rx = Math.round(x);
    const ry = Math.round(y);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rx, y: ry });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: rx,
      y: ry,
      button: 'left',
      clickCount: 1,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: rx,
      y: ry,
      button: 'left',
      clickCount: 1,
    });
  }

  async capturePng(outPath: string): Promise<number> {
    const { data } = await this.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(data, 'base64');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, buf);
    return buf.length;
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForHttp(url: string, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return;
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
  timeoutMs = 20000
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for condition: ${label}`);
}

async function synthesizeMockTilePng(z: number, x: number, y: number): Promise<Uint8Array<ArrayBuffer>> {
  const ck = await getCanvasKit();
  const surface = ck.MakeSurface(256, 256);
  if (!surface) {
    throw new Error('Failed to create CanvasKit surface for mock tile');
  }
  const canvas = surface.getCanvas();
  const seed = Math.abs(z * 131 + x * 37 + y * 17);

  // Distinct pastel map background tint per coordinate region
  const rBase = 224 + (seed % 22);
  const gBase = 232 + ((seed >> 2) % 18);
  const bBase = 220 + ((seed >> 4) % 26);
  canvas.clear(ck.Color4f(rBase / 255, gBase / 255, bBase / 255, 1));

  // Park block
  const parkPaint = new ck.Paint();
  parkPaint.setColor(ck.Color4f(0.75, 0.90, 0.72, 1));
  canvas.drawRect(ck.LTRBRect(18 + (seed % 40), 22, 110 + (seed % 30), 108), parkPaint);
  parkPaint.delete();

  // Water channel
  const waterPaint = new ck.Paint();
  waterPaint.setColor(ck.Color4f(0.68, 0.85, 0.97, 1));
  canvas.drawRect(ck.LTRBRect(0, 172 + (seed % 28), 256, 218 + (seed % 20)), waterPaint);
  waterPaint.delete();

  // Street grid
  const roadPaint = new ck.Paint();
  roadPaint.setStyle(ck.PaintStyle.Stroke);
  roadPaint.setStrokeWidth(3);
  roadPaint.setColor(ck.Color4f(1, 1, 1, 0.92));
  for (let i = 32; i < 256; i += 64) {
    canvas.drawLine(i, 0, i, 256, roadPaint);
    canvas.drawLine(0, i, 256, i, roadPaint);
  }
  roadPaint.delete();

  // Arterial avenue
  const arterialPaint = new ck.Paint();
  arterialPaint.setStyle(ck.PaintStyle.Stroke);
  arterialPaint.setStrokeWidth(5);
  arterialPaint.setColor(ck.Color4f(0.98, 0.80, 0.34, 1));
  canvas.drawLine(0, 88 + (seed % 50), 256, 144 - (seed % 40), arterialPaint);
  arterialPaint.delete();

  surface.flush();
  const img = surface.makeImageSnapshot();
  const encoded = img.encodeToBytes(ck.ImageFormat.PNG, 100);
  img.delete();
  surface.delete();
  if (!encoded) {
    throw new Error('Failed to encode mock tile PNG');
  }
  return new Uint8Array(encoded);
}

describe('Todo 16 — C3 Bridges, Mock Control Panel, and Live Tile MapView Chrome E2E', () => {
  it(
    'verifies AsyncStorage/SecureStore reload persistence, GPS + live/offline tile MapView, location=denied fallback, ImagePicker, and Linking deep links in Headless Chrome',
    async () => {
      if (!fs.existsSync(CHROME_BIN)) {
        throw new Error(`Headless Chrome not found at ${CHROME_BIN}`);
      }

      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

      const requestedMockTiles: string[] = [];
      const tileCache = new Map<string, Uint8Array<ArrayBuffer>>();

      // Local mock upstream HTTP tile server (zero external network dependency)
      const mockTileServer = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(req) {
          const url = new URL(req.url);
          const match = url.pathname.match(/^\/(\d+)\/(\d+)\/(\d+)\.png$/);
          if (!match) {
            return new Response('Not Found', { status: 404 });
          }
          const key = `${match[1]}/${match[2]}/${match[3]}`;
          requestedMockTiles.push(key);
          let png = tileCache.get(key);
          if (!png) {
            png = await synthesizeMockTilePng(Number(match[1]), Number(match[2]), Number(match[3]));
            tileCache.set(key, png);
          }
          return new Response(png, {
            status: 200,
            headers: {
              'Content-Type': 'image/png',
              'Cache-Control': 'no-store',
            },
          });
        },
      });

      const serverPort = 4420 + Math.floor(Math.random() * 400);
      const cdpPort = 9420 + Math.floor(Math.random() * 400);
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-c3-e2e-'));

      const serverProc = Bun.spawn(
        ['bun', path.join(REPO_ROOT, 'packages/cli/src/cli.ts'), 'serve', '--port', String(serverPort)],
        {
          cwd: REPO_ROOT,
          stdout: 'pipe',
          stderr: 'pipe',
          env: {
            ...process.env,
            OPENPEACH_MAP_TILE_URL: `http://127.0.0.1:${mockTileServer.port}/{z}/{x}/{y}.png`,
          },
        }
      );

      let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
      let cdp: CdpClient | null = null;

      try {
        await waitForHttp(`http://127.0.0.1:${serverPort}/`);

        chromeProc = Bun.spawn(
          [
            CHROME_BIN,
            '--headless=new',
            `--remote-debugging-port=${cdpPort}`,
            `--user-data-dir=${userDataDir}`,
            '--window-size=1440,1040',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-background-networking',
            'about:blank',
          ],
          {
            cwd: REPO_ROOT,
            stdout: 'pipe',
            stderr: 'pipe',
          }
        );

        await waitForHttp(`http://127.0.0.1:${cdpPort}/json`);
        const targets = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()) as any[];
        const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        expect(pageTarget).toBeTruthy();

        cdp = await CdpClient.connect(pageTarget.webSocketDebuggerUrl);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');

        // Helper to click a C3 node inside #sim-canvas by testID
        const tapCanvasTestID = async (testID: string) => {
          const pt = await cdp!.evaluate<{ x: number; y: number } | null>(`(() => {
            const c = document.getElementById('sim-canvas');
            const rect = window.__OPENPEACH_STATE__?.rects?.[${JSON.stringify(testID)}];
            if (!c || !rect) return null;
            const cr = c.getBoundingClientRect();
            const scaleX = cr.width / (window.__OPENPEACH_STATE__?.scene?.width || 402);
            const scaleY = cr.height / (window.__OPENPEACH_STATE__?.scene?.height || 874);
            return {
              x: cr.left + (rect.x + rect.width / 2) * scaleX,
              y: cr.top + (rect.y + rect.height / 2) * scaleY,
            };
          })()`);
          expect(pt).not.toBeNull();
          await cdp!.click(pt!.x, pt!.y);
        };

        // 1. Boot C3 Demo app via ?app=c3-demo
        await cdp.send('Page.navigate', {
          url: `http://127.0.0.1:${serverPort}/?app=c3-demo`,
        });

        await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st &&
              st.ready === true &&
              st.target === 'c3-demo' &&
              st.state?.mapImagePresent === true &&
              st.state?.mapRenderMode === 'live-tiles'
              ? st
              : null;
          },
          'C3 demo initial Seoul live tile MapView render',
          12000
        ).catch(async (err) => {
          const debugState = await cdp!.evaluate<any>(
            '({ state: window.__OPENPEACH_STATE__, targetStatus: document.getElementById("target-status")?.textContent })'
          );
          throw new Error(
            `${err.message} | debugState=${JSON.stringify(debugState)} | pageErrors=${JSON.stringify(cdp!.pageErrors)} | consoleErrors=${JSON.stringify(cdp!.consoleErrors)} | requestedMockTiles=${requestedMockTiles.length}`
          );
        });

        await waitForCondition(
          async () =>
            await cdp!.evaluate<boolean>(
              'Boolean(window.__OPENPEACH_MOCK_PANEL__ && document.getElementById("btn-toggle-mock-panel"))'
            ),
          'Mock Control Panel mounted'
        );

        // Open Mock Control Panel
        await cdp.evaluate(`document.getElementById('btn-toggle-mock-panel').click()`);
        await Bun.sleep(150);

        const initialState = await cdp.evaluate<any>('window.__OPENPEACH_STATE__.state');
        expect(initialState.locationLabel).toBe('Seoul');
        expect(initialState.coords.latitude).toBeCloseTo(37.5665, 4);
        expect(initialState.coords.longitude).toBeCloseTo(126.978, 4);
        expect(initialState.mapRenderMode).toBe('live-tiles');
        expect(initialState.mapTilesLoaded).toBeGreaterThanOrEqual(4);
        const seoulMapHash = initialState.mapImageHash as string;
        expect(seoulMapHash.length).toBeGreaterThan(0);

        // 2. GPS Preset: Click "Tokyo" in live Mock Control Panel -> coordinate text & MapView center update
        await cdp.evaluate(`document.querySelector('[data-gps-preset="tokyo"]').click()`);
        const tokyoState = await waitForCondition(
          async () => {
            const s = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__.state');
            return s &&
              s.locationLabel === 'Tokyo' &&
              Math.abs(s.coords.latitude - 35.6762) < 0.001 &&
              s.mapRenderMode === 'live-tiles' &&
              s.mapImageHash &&
              s.mapImageHash !== seoulMapHash
              ? s
              : null;
          },
          'Tokyo GPS preset + live tile MapView update',
          15000
        );
        expect(tokyoState.coords.latitude).toBeCloseTo(35.6762, 4);
        expect(tokyoState.coords.longitude).toBeCloseTo(139.6503, 4);
        expect(tokyoState.mapRenderMode).toBe('live-tiles');
        expect(tokyoState.mapTilesLoaded).toBeGreaterThanOrEqual(4);
        expect(tokyoState.mapImageHash).not.toBe(seoulMapHash);

        // Verify Seoul preset toggle round-trip as well, then return to Tokyo
        await cdp.evaluate(`document.querySelector('[data-gps-preset="seoul"]').click()`);
        await waitForCondition(
          async () => {
            const s = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__.state');
            return s && s.locationLabel === 'Seoul' && Math.abs(s.coords.latitude - 37.5665) < 0.001
              ? s
              : null;
          },
          'Seoul GPS preset round-trip'
        );
        await cdp.evaluate(`document.querySelector('[data-gps-preset="tokyo"]').click()`);
        await waitForCondition(
          async () => {
            const s = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__.state');
            return s && s.locationLabel === 'Tokyo' && s.mapRenderMode === 'live-tiles' ? s : null;
          },
          'Return to Tokyo live tile MapView'
        );

        // 3. Verify Offline Fallback MapView cleanly
        await tapCanvasTestID('c3-toggle-offline-map');
        const offlineState = await waitForCondition(
          async () => {
            const s = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__.state');
            return s && s.offlineMapMode === true && s.mapRenderMode === 'offline-fallback'
              ? s
              : null;
          },
          'MapView offline fallback mode',
          10000
        ).catch(async (err) => {
          const dbg = await cdp!.evaluate<any>(
            '({ state: window.__OPENPEACH_STATE__?.state, rects: window.__OPENPEACH_STATE__?.rects, canvasRect: document.getElementById("sim-canvas")?.getBoundingClientRect()?.toJSON() })'
          );
          throw new Error(`${err.message} | dbg=${JSON.stringify(dbg)}`);
        });
        expect(offlineState.mapAttribution).toBe('Offline Map Fallback');
        expect(offlineState.mapImagePresent).toBe(true);

        // Switch back to live tiles
        await tapCanvasTestID('c3-toggle-offline-map');
        await waitForCondition(
          async () => {
            const s = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__.state');
            return s && s.offlineMapMode === false && s.mapRenderMode === 'live-tiles' ? s : null;
          },
          'MapView restored to live tiles'
        );

        // 4. expo-image-picker: Select mock photo ("Tokyo Night") in Mock Control Panel -> app Image updates visibly
        await cdp.evaluate(`document.querySelector('[data-mock-sample="tokyo-neon"]').click()`);
        const photoState = await waitForCondition(
          async () => {
            const s = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__.state');
            return s &&
              s.pickedImagePresent === true &&
              typeof s.pickedImageLabel === 'string' &&
              s.pickedImageLabel.includes('tokyo-neon.svg')
              ? s
              : null;
          },
          'ImagePicker mock photo visible in app Image'
        );
        expect(photoState.pickedImageHash.length).toBeGreaterThan(0);

        // 5. Linking deep-link trigger: valid URL `myapp://profile/42` + malformed URL inline warning
        await cdp.evaluate(`(() => {
          const input = document.getElementById('mock-deeplink-input');
          const btn = document.getElementById('mock-deeplink-trigger');
          input.value = 'myapp://profile/42';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          btn.click();
        })()`);
        const linkState = await waitForCondition(
          async () => {
            const s = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__.state');
            return s && s.lastDeepLink === 'myapp://profile/42' ? s : null;
          },
          'Deep link myapp://profile/42 received in app'
        );
        expect(linkState.deepLinkCount).toBe(1);

        // Capture Screenshot 1: Tokyo GPS + Live Tile MapView + Mock Photo + Deep Link + Mock Panel Open
        await Bun.sleep(200);
        const shot1Bytes = await cdp.capturePng(SHOT_TOKYO_PHOTO);
        expect(shot1Bytes).toBeGreaterThan(15_000);

        // Trigger malformed deep link -> inline warning without crashing
        const malformedWarning = await cdp.evaluate<string>(`(() => {
          const input = document.getElementById('mock-deeplink-input');
          const btn = document.getElementById('mock-deeplink-trigger');
          input.value = 'not a valid url';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          btn.click();
          const errEl = document.getElementById('mock-deeplink-error');
          return errEl ? errEl.textContent.trim() : '';
        })()`);
        expect(malformedWarning.length).toBeGreaterThan(0);
        expect(malformedWarning.toLowerCase()).toContain('malformed');

        // 6. Permission Toggle: location=denied -> app displays permission-denied fallback UI cleanly
        await cdp.evaluate(`(() => {
          const locToggle = document.querySelector('[data-mock-perm="location"]');
          while (locToggle && locToggle.dataset.status !== 'denied') {
            locToggle.click();
          }
        })()`);
        const deniedSnapshot = await waitForCondition(
          async () => {
            const snap = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return snap &&
              snap.state?.locationPermission === 'denied' &&
              Boolean(snap.rects?.['c3-permission-denied-banner'])
              ? snap
              : null;
          },
          'Permission-denied fallback UI rendered'
        );
        expect(deniedSnapshot.state.locationPermission).toBe('denied');
        expect(deniedSnapshot.rects['c3-permission-denied-banner'].height).toBeGreaterThan(100);

        // Capture Screenshot 2: Permission Denied Fallback UI + Malformed Deep-Link Inline Warning
        await Bun.sleep(200);
        const shot2Bytes = await cdp.capturePng(SHOT_PERMISSION_DENIED);
        expect(shot2Bytes).toBeGreaterThan(15_000);

        // Restore location permission to granted
        await cdp.evaluate(`(() => {
          const locToggle = document.querySelector('[data-mock-perm="location"]');
          while (locToggle && locToggle.dataset.status !== 'granted') {
            locToggle.click();
          }
        })()`);
        await waitForCondition(
          async () => {
            const s = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__.state');
            return s && s.locationPermission === 'granted' && s.mapImagePresent === true ? s : null;
          },
          'Location permission restored to granted'
        );

        // 7. AsyncStorage & expo-secure-store: Save values, reload page, verify persistence across reload
        await tapCanvasTestID('c3-save-storage-btn');
        const savedState = await waitForCondition(
          async () => {
            const s = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__.state');
            return s &&
              s.asyncStorageValue === 'openpeach-c3-note-v1' &&
              s.secureStoreValue === 'sec-token-4242'
              ? s
              : null;
          },
          'AsyncStorage & SecureStore values saved'
        );
        expect(savedState.storageStatusText).toBe('Saved');

        // Full browser page reload
        await cdp.send('Page.reload', { ignoreCache: false });
        const reloadedState = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st &&
              st.ready === true &&
              st.target === 'c3-demo' &&
              st.state?.storageRestoredOnBoot === true &&
              st.state?.mapImagePresent === true &&
              st.state?.mapRenderMode === 'live-tiles'
              ? st.state
              : null;
          },
          'Persisted AsyncStorage & SecureStore restored after full browser reload',
          25000
        );
        expect(reloadedState.asyncStorageValue).toBe('openpeach-c3-note-v1');
        expect(reloadedState.secureStoreValue).toBe('sec-token-4242');
        expect(reloadedState.storageStatusText).toBe('Restored');

        // Capture Screenshot 3: Reloaded browser page with persisted AsyncStorage & SecureStore values
        await Bun.sleep(200);
        const shot3Bytes = await cdp.capturePng(SHOT_RELOADED_STORAGE);
        expect(shot3Bytes).toBeGreaterThan(15_000);

        // Final assertion: zero console errors & zero uncaught page exceptions
        expect(cdp.consoleErrors).toEqual([]);
        expect(cdp.pageErrors).toEqual([]);
      } finally {
        cdp?.close();
        try {
          chromeProc?.kill();
          await chromeProc?.exited;
        } catch {
          // ignore
        }
        try {
          serverProc.kill();
          await serverProc.exited;
        } catch {
          // ignore
        }
        try {
          mockTileServer.stop(true);
        } catch {
          // ignore
        }
        try {
          fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    },
    90000
  );
});
