import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ExpoImagePicker,
  ExpoLocation,
  Linking,
  mockBridgeBus,
  resetMockBridgeBus,
  type LocationObject,
} from '../../react-native/src/runtime/expo-core.ts';
import {
  createMockPanelController,
  GPS_PRESETS,
  MOCK_IMAGE_SAMPLES,
  MockPanelController,
  validateDeepLinkUrl,
} from '../src/mock-panel-controller.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const EVIDENCE_DIR = path.join(REPO_ROOT, '.omo/evidence/openpeach-1-0-complete');
const SCREENSHOT_PATH = path.join(EVIDENCE_DIR, 'mock-panel-open.png');
const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
  ...(process.platform === 'win32'
    ? [
        path.join(
          process.env.PROGRAMFILES ?? 'C:\\Program Files',
          'Google',
          'Chrome',
          'Application',
          'chrome.exe',
        ),
        path.join(
          process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)',
          'Google',
          'Chrome',
          'Application',
          'chrome.exe',
        ),
        process.env.LOCALAPPDATA
          ? path.join(
              process.env.LOCALAPPDATA,
              'Google',
              'Chrome',
              'Application',
              'chrome.exe',
            )
          : undefined,
        path.join(
          process.env.PROGRAMFILES ?? 'C:\\Program Files',
          'Microsoft',
          'Edge',
          'Application',
          'msedge.exe',
        ),
        path.join(
          process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)',
          'Microsoft',
          'Edge',
          'Application',
          'msedge.exe',
        ),
      ]
    : []),
].filter((candidate): candidate is string => Boolean(candidate));
const CHROME_BIN = CHROME_CANDIDATES.find((candidate) => fs.existsSync(candidate)) ?? '';

// ============================================================================
// Minimal CDP Client (zero external npm dependencies)
// ============================================================================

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
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails;
        this.pageErrors.push(details?.exception?.description || details?.text || 'Unknown exception');
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a: any) => a.value ?? a.description ?? '').join(' ');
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

  async capturePng(outPath: string): Promise<number> {
    const { data } = await this.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(data, 'base64');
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

async function waitForHttp(url: string, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForCondition<T>(
  check: () => Promise<T | null | undefined | false>,
  label: string,
  timeoutMs = 20000
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await check();
    if (value) return value;
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

// ============================================================================
// 1. Unit Tests — Pure-TS MockPanelController wired to MockBridgeBus
// ============================================================================

describe('MockPanelController — Pure-TS State Controller & MockBridgeBus Integration', () => {
  let controller: MockPanelController;

  beforeEach(() => {
    resetMockBridgeBus();
    controller = createMockPanelController(mockBridgeBus);
  });

  afterEach(() => {
    controller.dispose();
    resetMockBridgeBus();
  });

  it('pushes Seoul (37.5665, 126.978), Joshua Tree, Tokyo, and Custom GPS coordinates immediately to watchPositionAsync subscribers', async () => {
    controller.setPermission('location', 'granted');

    const received: LocationObject[] = [];
    const sub = await ExpoLocation.watchPositionAsync({}, (loc) => {
      received.push(loc);
    });

    // Happy path: selecting "Seoul" preset pushes (37.5665, 126.978) immediately
    const seoulRes = controller.selectLocationPreset('Seoul');
    expect(seoulRes.ok).toBe(true);
    expect(received.length).toBeGreaterThanOrEqual(1);
    const seoulLoc = received[received.length - 1]!;
    expect(seoulLoc.coords.latitude).toBeCloseTo(37.5665, 4);
    expect(seoulLoc.coords.longitude).toBeCloseTo(126.978, 4);
    expect(controller.getState().activeLocationPreset).toBe('seoul');

    // Joshua Tree preset
    const jtRes = controller.selectLocationPreset('Joshua Tree');
    expect(jtRes.ok).toBe(true);
    expect(received[received.length - 1]!.coords.latitude).toBeCloseTo(33.8734, 4);
    expect(received[received.length - 1]!.coords.longitude).toBeCloseTo(-115.901, 3);
    expect(controller.getState().activeLocationPreset).toBe('joshua-tree');

    // Tokyo preset
    const tokyoRes = controller.selectLocationPreset('Tokyo');
    expect(tokyoRes.ok).toBe(true);
    expect(received[received.length - 1]!.coords.latitude).toBeCloseTo(35.6762, 4);
    expect(received[received.length - 1]!.coords.longitude).toBeCloseTo(139.6503, 4);
    expect(controller.getState().activeLocationPreset).toBe('tokyo');

    // Custom coordinates
    const customRes = controller.setCustomLocation(37.7749, -122.4194);
    expect(customRes.ok).toBe(true);
    expect(received[received.length - 1]!.coords.latitude).toBeCloseTo(37.7749, 4);
    expect(received[received.length - 1]!.coords.longitude).toBeCloseTo(-122.4194, 4);
    expect(controller.getState().activeLocationPreset).toBe('custom');

    // Invalid custom coordinates fail gracefully with inline error
    const badRes = controller.setCustomLocation(999, -200);
    expect(badRes.ok).toBe(false);
    expect(controller.getState().locationError).toBeTruthy();

    sub.remove();

    expect(GPS_PRESETS.map((p) => p.id)).toEqual(['seoul', 'joshua-tree', 'tokyo']);
    const log = controller.getCallLog();
    expect(log.some((entry) => entry.module === 'expo-location' && entry.method === 'setMockLocation')).toBe(
      true
    );
  });

  it('toggles location, camera, and mediaLibrary permissions between granted and denied and records bridge calls', async () => {
    controller.setPermission('location', 'denied');
    controller.setPermission('camera', 'granted');
    controller.setPermission('mediaLibrary', 'denied');

    expect((await ExpoLocation.getForegroundPermissionsAsync()).status).toBe('denied');
    expect((await ExpoImagePicker.getCameraPermissionsAsync()).status).toBe('granted');
    expect((await ExpoImagePicker.getMediaLibraryPermissionsAsync()).status).toBe('denied');

    const toggledLoc = controller.togglePermission('location');
    expect(toggledLoc).toBe('granted');
    expect((await ExpoLocation.getForegroundPermissionsAsync()).granted).toBe(true);

    const toggledCam = controller.togglePermission('camera');
    expect(toggledCam).toBe('denied');
    expect((await ExpoImagePicker.getCameraPermissionsAsync()).granted).toBe(false);

    const toggledLib = controller.togglePermission('mediaLibrary');
    expect(toggledLib).toBe('granted');
    expect((await ExpoImagePicker.getMediaLibraryPermissionsAsync()).granted).toBe(true);

    const permLogs = controller
      .getCallLog()
      .filter((entry) => entry.method === 'setMockPermission');
    expect(permLogs.length).toBeGreaterThanOrEqual(6);
  });

  it('selects built-in sample photos and handles custom uploaded files for ExpoImagePicker', async () => {
    controller.setPermission('mediaLibrary', 'granted');
    expect(MOCK_IMAGE_SAMPLES.length).toBeGreaterThanOrEqual(3);

    const sample = MOCK_IMAGE_SAMPLES[0]!;
    const pickRes = controller.selectSampleImage(sample.id);
    expect(pickRes.ok).toBe(true);
    expect(controller.getState().selectedImageId).toBe(sample.id);

    const launched = await ExpoImagePicker.launchImageLibraryAsync();
    expect(launched.canceled).toBe(false);
    if (!launched.canceled) {
      expect(launched.assets[0]!.uri).toBe(sample.asset.uri);
      expect(launched.assets[0]!.fileName).toBe(sample.asset.fileName);
    }

    // Custom file upload handler
    const uploadRes = controller.handleCustomImageUpload({
      name: 'custom-photo.png',
      type: 'image/png',
      size: 1024,
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      width: 640,
      height: 480,
    });
    expect(uploadRes.ok).toBe(true);
    expect(controller.getState().selectedImageId).toBe('custom-upload');

    const launchedCustom = await ExpoImagePicker.launchImageLibraryAsync();
    expect(launchedCustom.canceled).toBe(false);
    if (!launchedCustom.canceled) {
      expect(launchedCustom.assets[0]!.fileName).toBe('custom-photo.png');
      expect(launchedCustom.assets[0]!.width).toBe(640);
      expect(launchedCustom.assets[0]!.height).toBe(480);
    }

    // Rejects invalid custom upload without crashing
    const badUpload = controller.handleCustomImageUpload({
      name: 'notes.txt',
      type: 'text/plain',
      dataUrl: 'not-a-data-url',
    });
    expect(badUpload.ok).toBe(false);
    expect(controller.getState().imageError).toBeTruthy();

    const imgLogs = controller
      .getCallLog()
      .filter((entry) => entry.module === 'expo-image-picker');
    expect(imgLogs.some((e) => e.method === 'setMockImageSample')).toBe(true);
    expect(imgLogs.some((e) => e.method === 'setCustomImageUpload')).toBe(true);
  });

  it('validates and triggers deep links, showing inline warning on malformed URLs without crashing runtime', () => {
    const receivedUrls: string[] = [];
    const sub = Linking.addEventListener('url', (event) => {
      receivedUrls.push(event.url);
    });

    // Valid deep link
    const okRes = controller.triggerDeepLink('myapp://landmarks/1001?tab=map');
    expect(okRes.ok).toBe(true);
    expect(receivedUrls).toEqual(['myapp://landmarks/1001?tab=map']);
    expect(controller.getState().deepLinkError).toBeNull();
    expect(controller.getState().lastDeepLink).toBe('myapp://landmarks/1001?tab=map');

    // Failure path: malformed URLs never throw and set inline warning
    for (const badUrl of ['', '   ', 'not-a-url', 'myapp://', '://missing', 'myapp://bad host']) {
      expect(validateDeepLinkUrl(badUrl).valid).toBe(false);
      const res = controller.triggerDeepLink(badUrl);
      expect(res.ok).toBe(false);
      expect(controller.getState().deepLinkError).toBeTruthy();
    }

    // Listeners were NOT called for malformed URLs
    expect(receivedUrls).toEqual(['myapp://landmarks/1001?tab=map']);

    // Subsequent valid URL clears the inline error
    const recovered = controller.triggerDeepLink('myapp://profile/indo');
    expect(recovered.ok).toBe(true);
    expect(controller.getState().deepLinkError).toBeNull();
    expect(receivedUrls).toEqual(['myapp://landmarks/1001?tab=map', 'myapp://profile/indo']);

    sub.remove();

    const linkLogs = controller.getCallLog().filter((e) => e.module === 'Linking');
    expect(linkLogs.some((e) => e.method === 'triggerMockDeepLink')).toBe(true);
  });

  it('tracks open/close panel state and clears live native bridge call log', () => {
    expect(controller.getState().isOpen).toBe(false);
    controller.open();
    expect(controller.getState().isOpen).toBe(true);
    controller.toggle();
    expect(controller.getState().isOpen).toBe(false);
    controller.toggle();
    expect(controller.getState().isOpen).toBe(true);

    controller.selectLocationPreset('seoul');
    expect(controller.getCallLog().length).toBeGreaterThan(0);

    controller.clearCallLog();
    expect(controller.getCallLog().length).toBe(0);
  });
});

// ============================================================================
// 2. Headless Chrome CDP DOM + Geometry + Live Control Verification
// ============================================================================

describe('Todo 14 — Headless Chrome CDP Mock Control Panel E2E & Canvas Geometry', () => {
  it(
    'opens collapsible right-hand Mock Control Panel without overlapping or shrinking iPhone canvas, exercises GPS/permissions/media/deep-link controls, and captures mock-panel-open.png',
    async () => {
      expect(fs.existsSync(CHROME_BIN)).toBe(true);
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

      const serverPort = 4800 + Math.floor(Math.random() * 200);
      const cdpPort = 9800 + Math.floor(Math.random() * 200);
      const userDataDir = path.join(os.tmpdir(), `openpeach-mock-panel-e2e-${Date.now()}`);

      const serverProc = Bun.spawn(
        ['bun', 'packages/cli/src/cli.ts', 'serve', '--port', String(serverPort)],
        {
          cwd: REPO_ROOT,
          stdout: 'pipe',
          stderr: 'pipe',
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
            ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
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

        await cdp.send('Page.navigate', {
          url: `http://127.0.0.1:${serverPort}/?target=c1-showcase`,
        });

        await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st && st.ready === true && st.lastRenderedFrame >= 1 ? st : null;
          },
          'simulator canvas initial render',
          25000
        );

        await waitForCondition(
          async () => {
            return await cdp!.evaluate<boolean>(
              'Boolean(window.__OPENPEACH_MOCK_PANEL__ && document.getElementById("btn-toggle-mock-panel") && document.getElementById("mock-control-panel"))'
            );
          },
          'mock panel mounted'
        );

        // 1. Measure #sim-canvas bounding box when panel is CLOSED
        const closedGeom = await cdp.evaluate<{
          canvas: { left: number; right: number; top: number; bottom: number; width: number; height: number };
          bezelBottom: number;
          stageBottom: number;
          panelOpen: boolean;
        }>(`(() => {
          const c = document.getElementById('sim-canvas').getBoundingClientRect();
          const p = document.getElementById('mock-control-panel');
          return {
            canvas: { left: c.left, right: c.right, top: c.top, bottom: c.bottom, width: c.width, height: c.height },
            bezelBottom: document.getElementById('device-bezel').getBoundingClientRect().bottom,
            stageBottom: document.querySelector('.stage').getBoundingClientRect().bottom,
            panelOpen: p.classList.contains('open'),
          };
        })()`);

        expect(closedGeom.panelOpen).toBe(false);
        // The device scales down only as far as needed to fit the stage: iPhone 17 Pro
        // aspect ratio preserved, never larger than 1:1, and the whole bezel stays visible.
        expect(closedGeom.canvas.width).toBeLessThanOrEqual(402);
        expect(Math.abs(closedGeom.canvas.height - (closedGeom.canvas.width * 874) / 402)).toBeLessThanOrEqual(1);
        expect(closedGeom.bezelBottom).toBeLessThanOrEqual(closedGeom.stageBottom);

        // 2. Click toggle button to OPEN the right-hand Mock Control Panel
        await cdp.evaluate(`document.getElementById('btn-toggle-mock-panel').click()`);
        await Bun.sleep(150);

        // 3. Measure #sim-canvas AND #mock-control-panel bounding boxes when OPEN
        const openGeom = await cdp.evaluate<{
          canvas: { left: number; right: number; top: number; bottom: number; width: number; height: number };
          panel: { left: number; right: number; top: number; bottom: number; width: number; height: number };
          panelOpen: boolean;
        }>(`(() => {
          const c = document.getElementById('sim-canvas').getBoundingClientRect();
          const p = document.getElementById('mock-control-panel');
          const pr = p.getBoundingClientRect();
          return {
            canvas: { left: c.left, right: c.right, top: c.top, bottom: c.bottom, width: c.width, height: c.height },
            panel: { left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom, width: pr.width, height: pr.height },
            panelOpen: p.classList.contains('open'),
          };
        })()`);

        expect(openGeom.panelOpen).toBe(true);
        // Zero shrink: opening the panel keeps the exact closed canvas dimensions
        expect(Math.round(openGeom.canvas.width)).toBe(Math.round(closedGeom.canvas.width));
        expect(Math.round(openGeom.canvas.height)).toBe(Math.round(closedGeom.canvas.height));
        // Zero overlap: right-hand Mock Control Panel starts to the right of the canvas
        expect(openGeom.panel.width).toBeGreaterThanOrEqual(300);
        expect(openGeom.panel.left).toBeGreaterThanOrEqual(openGeom.canvas.right);

        // 4. Wire watchPositionAsync + Linking subscriber in-browser and exercise live controls
        const liveResult = await cdp.evaluate<{
          seoulCoords: { latitude: number; longitude: number } | null;
          permissions: Record<string, string>;
          pickedFileName: string | null;
          deepLinks: string[];
          malformedErrorText: string;
          callLogCount: number;
          callLogText: string;
        }>(`(async () => {
          const rt = window.OpenPeachBrowserRuntime;
          const panel = window.__OPENPEACH_MOCK_PANEL__;
          const gpsEvents = [];
          const deepLinks = [];

          // Grant location & mediaLibrary and toggle camera to denied via DOM toggles
          const locToggle = document.querySelector('[data-mock-perm="location"]');
          const camToggle = document.querySelector('[data-mock-perm="camera"]');
          const mediaToggle = document.querySelector('[data-mock-perm="mediaLibrary"]');
          while (locToggle.dataset.status !== 'granted') locToggle.click();
          while (mediaToggle.dataset.status !== 'granted') mediaToggle.click();
          while (camToggle.dataset.status !== 'denied') camToggle.click();

          const locSub = await rt.ExpoLocation.watchPositionAsync({}, (loc) => {
            gpsEvents.push(loc.coords);
          });
          const linkSub = rt.Linking.addEventListener('url', (ev) => {
            deepLinks.push(ev.url);
          });

          // Click "Seoul" GPS preset button in DOM
          document.querySelector('[data-gps-preset="seoul"]').click();

          // Select first sample mock photo in DOM
          document.querySelector('[data-mock-sample]').click();
          const picked = await rt.ExpoImagePicker.launchImageLibraryAsync();

          // Trigger valid deep link via DOM input + button
          const dlInput = document.getElementById('mock-deeplink-input');
          const dlBtn = document.getElementById('mock-deeplink-trigger');
          dlInput.value = 'myapp://landmarks/1001';
          dlInput.dispatchEvent(new Event('input', { bubbles: true }));
          dlBtn.click();

          // Trigger malformed deep link via DOM input + button -> inline warning, zero crash
          dlInput.value = 'not a valid url';
          dlInput.dispatchEvent(new Event('input', { bubbles: true }));
          dlBtn.click();

          const errEl = document.getElementById('mock-deeplink-error');
          const logEl = document.getElementById('mock-call-log');

          locSub.remove();
          linkSub.remove();

          return {
            seoulCoords: gpsEvents.length ? { latitude: gpsEvents[gpsEvents.length - 1].latitude, longitude: gpsEvents[gpsEvents.length - 1].longitude } : null,
            permissions: panel.getState().permissions,
            pickedFileName: (!picked.canceled && picked.assets[0]) ? picked.assets[0].fileName : null,
            deepLinks,
            malformedErrorText: errEl ? errEl.textContent.trim() : '',
            callLogCount: panel.getCallLog().length,
            callLogText: logEl ? logEl.textContent : '',
          };
        })()`);

        expect(liveResult.seoulCoords).not.toBeNull();
        expect(liveResult.seoulCoords!.latitude).toBeCloseTo(37.5665, 4);
        expect(liveResult.seoulCoords!.longitude).toBeCloseTo(126.978, 4);
        expect(liveResult.permissions.location).toBe('granted');
        expect(liveResult.permissions.mediaLibrary).toBe('granted');
        expect(liveResult.permissions.camera).toBe('denied');
        expect(liveResult.pickedFileName).toBeTruthy();
        expect(liveResult.deepLinks).toEqual(['myapp://landmarks/1001']);
        expect(liveResult.malformedErrorText.length).toBeGreaterThan(0);
        expect(liveResult.callLogCount).toBeGreaterThanOrEqual(5);
        expect(liveResult.callLogText).toContain('triggerMockDeepLink');

        // 5. Capture full-page screenshot with Mock Control Panel open for Visual QA
        await Bun.sleep(150);
        const pngBytes = await cdp.capturePng(SCREENSHOT_PATH);
        expect(pngBytes).toBeGreaterThan(10_000);
        expect(fs.existsSync(SCREENSHOT_PATH)).toBe(true);

        // 6. Close Mock Control Panel and confirm canvas still preserves exact 1:1 dimensions
        await cdp.evaluate(`document.getElementById('btn-toggle-mock-panel').click()`);
        await Bun.sleep(100);
        const reclosedGeom = await cdp.evaluate<{ width: number; height: number; panelOpen: boolean }>(
          `(() => {
            const c = document.getElementById('sim-canvas').getBoundingClientRect();
            const p = document.getElementById('mock-control-panel');
            return { width: c.width, height: c.height, panelOpen: p.classList.contains('open') };
          })()`
        );
        expect(reclosedGeom.panelOpen).toBe(false);
        expect(Math.round(reclosedGeom.width)).toBe(Math.round(closedGeom.canvas.width));
        expect(Math.round(reclosedGeom.height)).toBe(Math.round(closedGeom.canvas.height));

        // Zero uncaught page errors or console errors
        expect(cdp.pageErrors).toEqual([]);
        expect(cdp.consoleErrors).toEqual([]);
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
          fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    },
    60000
  );
});
