import { describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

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
      expect(
        fs.existsSync(path.join(REPO_ROOT, 'packages/web/public/openpeach_landmarks.wasm'))
      ).toBe(true);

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
            '--window-size=1280,1040',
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
        await cdp.screenshotToFile(path.join(EVIDENCE_DIR, 'p2-landmarks-wasm-list.png'));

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
