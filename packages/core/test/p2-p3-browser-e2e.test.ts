import { describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import CanvasKitInit from 'canvaskit-wasm';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const EVIDENCE_DIR = path.join(
  REPO_ROOT,
  '.omo/ulw-loop/openpeach-universal-20261215-2307/evidence'
);
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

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
          details?.exception?.description ||
          details?.text ||
          JSON.stringify(details);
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

  async click(x: number, y: number) {
    const rx = Math.round(x);
    const ry = Math.round(y);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: rx,
      y: ry,
    });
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

  async screenshotToFile(filePath: string) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
  }

  close() {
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
    await Bun.sleep(150);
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
    await Bun.sleep(120);
  }
  throw new Error(`Timed out waiting for condition: ${label}`);
}

describe('P2 + P3 Browser-Native SwiftWasm & Real-Time Interaction E2E', () => {
  it(
    'executes unmodified SwiftUI-Landmarks SwiftWasm & StickerSmash RN directly in headless Chrome with real click E2E',
    async () => {
      expect(fs.existsSync(CHROME_BIN)).toBe(true);
      const landmarksWasmPath = path.join(REPO_ROOT, 'packages/web/public/openpeach_landmarks.wasm');
      if (!fs.existsSync(landmarksWasmPath)) {
        throw new Error(
          `Missing ${landmarksWasmPath}. Build it first with:\n` +
            `  bun packages/cli/src/cli.ts build-swiftwasm external-apps/SwiftUI-Landmarks --out packages/web/public/openpeach_landmarks.wasm`
        );
      }

      const serverPort = 4300 + Math.floor(Math.random() * 400);
      const cdpPort = 9300 + Math.floor(Math.random() * 400);
      const userDataDir = `/tmp/openpeach-chrome-e2e-${Date.now()}`;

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
            `--remote-debugging-port=${cdpPort}`,
            `--user-data-dir=${userDataDir}`,
            '--window-size=1440,1240',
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

        // -----------------------------------------------------------------
        // P2 + P3 Part 1: SwiftUI-Landmarks direct SwiftWasm in browser
        // -----------------------------------------------------------------
        await cdp.send('Page.navigate', {
          url: `http://127.0.0.1:${serverPort}/?target=landmarks-wasm`,
        });

        const initialLandmarks = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            if (
              st &&
              st.ready === true &&
              st.target === 'landmarks-wasm' &&
              st.skiaLoaded === true &&
              st.lastRenderedFrame >= 1
            ) {
              return st;
            }
            return null;
          },
          'landmarks-wasm initial Skia render',
          25000
        );

        const waitPainted = async () => {
          await waitForCondition(
            async () => {
              const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
              return st && st.frameNumber > 0 && st.lastRenderedFrame >= st.frameNumber ? st : null;
            },
            'compositor worker frame paint'
          );
          await cdp!.evaluate(
            'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))'
          );
          await Bun.sleep(150);
        };

        expect(initialLandmarks.state.runtime).toBe('swift-6.4.3-wasm-browser');
        expect(initialLandmarks.screen).toBe('list');
        expect(initialLandmarks.state.isFavoritesOnly).toBe(false);
        expect(initialLandmarks.state.visibleRowCount).toBe(12);
        await waitPainted();
        const listPngPath = path.join(EVIDENCE_DIR, 'p2-landmarks-wasm-list.png');
        await cdp.screenshotToFile(listPngPath);

        // Verify committed accessibility tree & rendered pixels:
        // 1) Navigation title "Landmarks" appears exactly once at scroll offset 0 (no hidden inline title)
        // 2) All 12 row photos are committed and actually rasterized (non-empty) in the screenshot
        type A11yNode = {
          type?: string;
          label?: string | null;
          bounds?: { x: number; y: number; width: number; height: number };
          children?: A11yNode[];
        };
        const layoutInspection = await cdp.evaluate<{
          a11yTree: A11yNode | null;
          canvasRect: { left: number; top: number; width: number; height: number };
          dpr: number;
          viewport: { width: number; height: number };
          safeAreaTop: number;
        }>(`(() => {
          const c = document.getElementById('sim-canvas');
          const b = c.getBoundingClientRect();
          const st = window.__OPENPEACH_STATE__ || {};
          return {
            a11yTree: st.accessibilityTree || null,
            canvasRect: { left: b.left, top: b.top, width: b.width, height: b.height },
            dpr: window.devicePixelRatio || 1,
            viewport: st.viewport || { width: b.width, height: b.height },
            safeAreaTop: st.safeArea?.top ?? 0,
          };
        })()`);

        const titleNodes: A11yNode[] = [];
        const imageNodes: A11yNode[] = [];
        const walkA11y = (node: A11yNode | null) => {
          if (!node) return;
          if (node.label === 'Landmarks') titleNodes.push(node);
          if (node.type === 'Image') imageNodes.push(node);
          for (const ch of node.children ?? []) walkA11y(ch);
        };
        walkA11y(layoutInspection.a11yTree);

        expect(titleNodes.length).toBe(1);
        expect(imageNodes.length).toBeGreaterThanOrEqual(12);

        const ck = await CanvasKitInit({
          locateFile: (file: string) =>
            path.join(REPO_ROOT, 'node_modules/canvaskit-wasm/bin', file),
        });
        const listPngBytes = new Uint8Array(fs.readFileSync(listPngPath));
        const decodedImg = ck.MakeImageFromEncoded(listPngBytes);
        expect(decodedImg).not.toBeNull();
        try {
          const pngW = decodedImg!.width();
          const pngH = decodedImg!.height();
          const rgba = decodedImg!.readPixels(0, 0, {
            width: pngW,
            height: pngH,
            colorType: ck.ColorType.RGBA_8888,
            alphaType: ck.AlphaType.Unpremul,
            colorSpace: ck.ColorSpace.SRGB,
          }) as Uint8Array;
          expect(rgba).not.toBeNull();

          const { canvasRect, dpr, viewport, safeAreaTop } = layoutInspection;
          const toPngX = (lx: number) =>
            Math.round((canvasRect.left + (lx / viewport.width) * canvasRect.width) * dpr);
          const toPngY = (ly: number) =>
            Math.round((canvasRect.top + (ly / viewport.height) * canvasRect.height) * dpr);

          // Assert every visible row photo has real photographic pixels (not empty white space)
          const visibleImages = imageNodes.filter((n) => {
            const b = n.bounds;
            return (
              b &&
              b.width >= 20 &&
              b.height >= 20 &&
              b.y >= 0 &&
              b.y + b.height <= viewport.height
            );
          });
          expect(visibleImages.length).toBeGreaterThanOrEqual(8);
          for (const imgNode of visibleImages) {
            const b = imgNode.bounds!;
            const x0 = Math.max(0, toPngX(b.x + 2));
            const y0 = Math.max(0, toPngY(b.y + 2));
            const x1 = Math.min(pngW - 1, toPngX(b.x + b.width - 2));
            const y1 = Math.min(pngH - 1, toPngY(b.y + b.height - 2));
            const colors = new Set<number>();
            let nonWhite = 0;
            for (let py = y0; py <= y1; py += 2) {
              for (let px = x0; px <= x1; px += 2) {
                const idx = (py * pngW + px) * 4;
                const r = rgba[idx]!;
                const g = rgba[idx + 1]!;
                const bl = rgba[idx + 2]!;
                colors.add(((r >> 3) << 10) | ((g >> 3) << 5) | (bl >> 3));
                if (r < 235 || g < 235 || bl < 235) nonWhite += 1;
              }
            }
            expect(nonWhite).toBeGreaterThan(20);
            expect(colors.size).toBeGreaterThanOrEqual(8);
          }

          // Assert large "Landmarks" title has dark ink pixels while the inline centered nav bar area does not
          const largeTitleBounds = titleNodes[0]!.bounds!;
          let largeTitleInk = 0;
          for (
            let py = Math.max(0, toPngY(largeTitleBounds.y));
            py <= Math.min(pngH - 1, toPngY(largeTitleBounds.y + largeTitleBounds.height));
            py += 1
          ) {
            for (
              let px = Math.max(0, toPngX(largeTitleBounds.x));
              px <= Math.min(pngW - 1, toPngX(largeTitleBounds.x + largeTitleBounds.width));
              px += 1
            ) {
              const idx = (py * pngW + px) * 4;
              const luma = 0.2126 * rgba[idx]! + 0.7152 * rgba[idx + 1]! + 0.0722 * rgba[idx + 2]!;
              if (luma < 100) largeTitleInk += 1;
            }
          }
          expect(largeTitleInk).toBeGreaterThan(40);

          let inlineCenteredInk = 0;
          const inlineTop = Math.max(0, toPngY(safeAreaTop + 10));
          const inlineBottom = Math.min(
            pngH - 1,
            toPngY(Math.min(largeTitleBounds.y - 6, safeAreaTop + 34))
          );
          const inlineLeft = Math.max(0, toPngX(viewport.width / 2 - 45));
          const inlineRight = Math.min(pngW - 1, toPngX(viewport.width / 2 + 45));
          for (let py = inlineTop; py <= inlineBottom; py += 1) {
            for (let px = inlineLeft; px <= inlineRight; px += 1) {
              const idx = (py * pngW + px) * 4;
              const luma = 0.2126 * rgba[idx]! + 0.7152 * rgba[idx + 1]! + 0.0722 * rgba[idx + 2]!;
              if (luma < 120) inlineCenteredInk += 1;
            }
          }
          expect(inlineCenteredInk).toBe(0);
        } finally {
          decodedImg!.delete();
        }

        // Helper to map logical canvas coords -> DOM viewport coords for genuine mouse click
        const getCanvasClientPoint = async (rectKey: string) => {
          return await cdp!.evaluate<{ x: number; y: number }>(`(() => {
            const c = document.getElementById('sim-canvas');
            const b = c.getBoundingClientRect();
            const r = window.__OPENPEACH_STATE__.rects[${JSON.stringify(rectKey)}];
            if (!r) throw new Error('Missing hitbox rect: ' + ${JSON.stringify(rectKey)});
            return {
              x: b.left + (r.cx / 402) * b.width,
              y: b.top + (r.cy / 874) * b.height
            };
          })()`);
        };

        // Click 1: Click "Favorites only" toggle switch
        const togglePt = await getCanvasClientPoint('favorites-only-switch');
        await cdp.click(togglePt.x, togglePt.y);

        const afterFavorites = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.isFavoritesOnly === true && st?.state?.visibleRowCount === 3
              ? st
              : null;
          },
          'Favorites only toggle -> 3 rows'
        );
        expect(afterFavorites.screen).toBe('favorites');
        expect(afterFavorites.state.visibleRowCount).toBe(3);
        await waitPainted();
        await cdp.screenshotToFile(path.join(EVIDENCE_DIR, 'p3-landmarks-wasm-favorites.png'));

        // Click 2: Click "Turtle Rock" row -> LandmarkDetail
        const turtlePt = await getCanvasClientPoint('row:Turtle Rock');
        await cdp.click(turtlePt.x, turtlePt.y);

        const afterDetail = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.screen === 'detail:1001' ? st : null;
          },
          'Turtle Rock row -> LandmarkDetail'
        );
        expect(afterDetail.state.currentScreenId).toBe('detail:1001');
        await waitPainted();
        await cdp.screenshotToFile(path.join(EVIDENCE_DIR, 'p3-landmarks-wasm-detail.png'));

        // Click 3: Click Back button -> return to list
        const backPt = await getCanvasClientPoint('detail-back-button');
        await cdp.click(backPt.x, backPt.y);

        const afterBack = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.screen === 'favorites' && st?.state?.visibleRowCount === 3 ? st : null;
          },
          'Back button -> return to favorites list'
        );
        expect(afterBack.state.currentScreenId).toBe('list');
        await waitPainted();
        await cdp.screenshotToFile(path.join(EVIDENCE_DIR, 'p3-landmarks-wasm-back.png'));

        // -----------------------------------------------------------------
        // P3 Part 2: StickerSmash RN real-time interaction + native bridge
        // -----------------------------------------------------------------
        await cdp.send('Page.navigate', {
          url: `http://127.0.0.1:${serverPort}/?target=stickersmash-rn`,
        });

        const initialSticker = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            if (
              st &&
              st.ready === true &&
              st.target === 'stickersmash-rn' &&
              st.skiaLoaded === true &&
              st.lastRenderedFrame >= 1
            ) {
              return st;
            }
            return null;
          },
          'stickersmash-rn initial Skia render',
          20000
        );
        expect(initialSticker.screen).toBe('home');
        expect(initialSticker.state.showAppOptions).toBe(false);
        expect(initialSticker.state.bridgeCallCount).toBe(0);
        await Bun.sleep(200);
        await cdp.screenshotToFile(path.join(EVIDENCE_DIR, 'p3-stickersmash-home.png'));

        // Click "Choose a photo" -> triggers ExpoImagePicker + ExpoHaptics + transitions to editor-options
        const choosePt = await getCanvasClientPoint('choose-photo-btn');
        await cdp.click(choosePt.x, choosePt.y);

        const afterChoose = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.showAppOptions === true && st?.state?.bridgeCallCount >= 2
              ? st
              : null;
          },
          'Choose a photo -> editor options + native bridge call'
        );
        expect(afterChoose.screen).toBe('editor-options');
        const calledModules = afterChoose.state.bridgeCalls.map(
          (c: any) => `${c.module}.${c.method}`
        );
        expect(calledModules).toContain('ExpoImagePicker.launchImageLibraryAsync');
        expect(calledModules).toContain('ExpoHaptics.impactAsync');
        await Bun.sleep(200);
        await cdp.screenshotToFile(path.join(EVIDENCE_DIR, 'p3-stickersmash-options.png'));

        // Click "+" -> EmojiPicker modal -> pick emoji1 -> click Save -> ExpoMediaLibrary.saveToLibraryAsync
        const addPt = await getCanvasClientPoint('add-sticker-btn');
        await cdp.click(addPt.x, addPt.y);
        await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.isModalVisible === true ? st : null;
          },
          'EmojiPicker modal open'
        );

        const emojiPt = await getCanvasClientPoint('pick-emoji1');
        await cdp.click(emojiPt.x, emojiPt.y);
        await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.hasPickedEmoji === true && st?.state?.isModalVisible === false
              ? st
              : null;
          },
          'Emoji sticker placed'
        );

        const savePt = await getCanvasClientPoint('save-btn');
        await cdp.click(savePt.x, savePt.y);
        const afterSave = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.savedCount === 1 ? st : null;
          },
          'Save -> ExpoMediaLibrary.saveToLibraryAsync'
        );
        const allModules = afterSave.state.bridgeCalls.map(
          (c: any) => `${c.module}.${c.method}`
        );
        expect(allModules).toContain('ExpoMediaLibrary.saveToLibraryAsync');
        await Bun.sleep(200);
        await cdp.screenshotToFile(path.join(EVIDENCE_DIR, 'p3-stickersmash-saved.png'));

        // Zero console errors & zero uncaught exceptions!
        expect(cdp.consoleErrors).toEqual([]);
        expect(cdp.pageExceptions).toEqual([]);
      } finally {
        cdp?.close();
        try {
          chromeProc?.kill();
        } catch {
          // ignore
        }
        try {
          serverProc.kill();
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
