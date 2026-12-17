import { describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  FrameLoop,
  GestureRecognizer,
  type LongPressGestureEvent,
  type PanGestureEvent,
  type SwipeGestureEvent,
  type TapGestureEvent,
} from '../src/index.ts';
import { PanResponder, Pressable, Text, View } from '../../react-native/src/index.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const EVIDENCE_DIR = path.join(REPO_ROOT, '.omo/evidence/openpeach-1-0-complete');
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

  async longPress(x: number, y: number, holdMs = 580) {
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
    await Bun.sleep(holdMs);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: rx,
      y: ry,
      button: 'left',
      clickCount: 1,
    });
  }

  /**
   * Drags with explicit CDP event timestamps one `stepDelayMs` apart, so each PointerEvent's
   * `timeStamp` is the synthetic finger's time, not the moment a loaded renderer got to it
   * (each dispatch waits for the next frame, which can take 100+ ms under load).
   */
  async drag(fromX: number, fromY: number, toX: number, toY: number, steps = 8, stepDelayMs = 14) {
    const sx = Math.round(fromX);
    const sy = Math.round(fromY);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx, y: sy });
    const startSec = Date.now() / 1000;
    const stepSec = stepDelayMs / 1000;
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: sx,
      y: sy,
      button: 'left',
      clickCount: 1,
      timestamp: startSec,
    });
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const mx = Math.round(fromX + (toX - fromX) * t);
      const my = Math.round(fromY + (toY - fromY) * t);
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: mx,
        y: my,
        button: 'left',
        buttons: 1,
        timestamp: startSec + i * stepSec,
      });
      await Bun.sleep(stepDelayMs);
    }
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: Math.round(toX),
      y: Math.round(toY),
      button: 'left',
      clickCount: 1,
      timestamp: startSec + (steps + 1) * stepSec,
    });
  }

  async typeText(text: string) {
    for (const ch of text) {
      await this.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: ch,
        text: ch,
      });
      await this.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: ch,
      });
      await Bun.sleep(15);
    }
  }

  async wheel(x: number, y: number, deltaY: number) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: Math.round(x),
      y: Math.round(y),
      deltaX: 0,
      deltaY,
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
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for condition: ${label}`);
}

describe('Todo 6 — Gesture Recognizers (Tap, LongPress, Pan, Swipe)', () => {
  it('recognizes Tap when pointerUp occurs within slop and < 500ms', () => {
    const taps: TapGestureEvent[] = [];
    const longPresses: LongPressGestureEvent[] = [];
    const cancels: LongPressGestureEvent[] = [];

    const gr = new GestureRecognizer({
      onTap: (e) => taps.push(e),
      onLongPress: (e) => {
        longPresses.push(e);
      },
      onLongPressCancel: (e) => cancels.push(e),
    });

    gr.pointerDown(100, 120, 0);
    gr.pointerMove(103, 122, 60);
    gr.pointerUp(104, 123, 140);

    expect(taps.length).toBe(1);
    expect(taps[0]!.x).toBe(104);
    expect(taps[0]!.y).toBe(123);
    expect(longPresses.length).toBe(0);
    expect(cancels.length).toBe(1);
  });

  it('recognizes LongPress >= 500ms via tick and suppresses Tap on release', () => {
    const taps: TapGestureEvent[] = [];
    const longPresses: LongPressGestureEvent[] = [];

    const gr = new GestureRecognizer({
      onTap: (e) => taps.push(e),
      onLongPress: (e) => {
        longPresses.push(e);
      },
    });

    gr.pointerDown(80, 90, 1000);
    gr.tick(1400);
    expect(longPresses.length).toBe(0);

    gr.tick(1500);
    expect(longPresses.length).toBe(1);
    expect(longPresses[0]!.durationMs).toBeGreaterThanOrEqual(500);
    expect(longPresses[0]!.state).toBe('recognized');

    gr.pointerUp(80, 90, 1620);
    expect(taps.length).toBe(0);
    expect(longPresses.length).toBe(1);
  });

  it('aborts LongPress when released < 500ms or moved past slop without firing onLongPress', () => {
    const taps: TapGestureEvent[] = [];
    const longPresses: LongPressGestureEvent[] = [];
    const cancels: LongPressGestureEvent[] = [];
    const pans: PanGestureEvent[] = [];

    const gr = new GestureRecognizer({
      onTap: (e) => taps.push(e),
      onLongPress: (e) => {
        longPresses.push(e);
      },
      onLongPressCancel: (e) => cancels.push(e),
      onPanMove: (e) => pans.push(e),
    });

    // Case 1: released at 480ms (< 500ms) -> fires tap + cancel, no longPress
    gr.pointerDown(50, 50, 0);
    gr.tick(480);
    gr.pointerUp(50, 50, 480);
    expect(longPresses.length).toBe(0);
    expect(taps.length).toBe(1);
    expect(cancels.length).toBe(1);

    // Case 2: moved beyond slop before 500ms -> transitions to Pan, no longPress
    gr.pointerDown(50, 50, 1000);
    gr.pointerMove(90, 52, 1200);
    gr.tick(1600);
    gr.pointerUp(95, 52, 1650);
    expect(longPresses.length).toBe(0);
    expect(pans.length).toBeGreaterThan(0);
  });

  it('tracks Pan deltaX, deltaY, and velocityX/velocityY accurately', () => {
    const starts: PanGestureEvent[] = [];
    const moves: PanGestureEvent[] = [];
    const ends: PanGestureEvent[] = [];

    const gr = new GestureRecognizer({
      onPanStart: (e) => starts.push(e),
      onPanMove: (e) => moves.push(e),
      onPanEnd: (e) => ends.push(e),
    });

    gr.pointerDown(100, 200, 0);
    gr.pointerMove(130, 215, 50);
    gr.pointerMove(180, 240, 100);
    gr.pointerUp(180, 240, 100);

    expect(starts.length).toBe(1);
    expect(moves.length).toBe(2);
    expect(ends.length).toBe(1);

    const endEvt = ends[0]!;
    expect(endEvt.deltaX).toBe(80);
    expect(endEvt.deltaY).toBe(40);
    expect(endEvt.velocityX).toBeGreaterThan(400);
    expect(endEvt.velocityY).toBeGreaterThan(200);
  });

  it('recognizes Swipe left, right, up, and down directions', () => {
    const swipes: SwipeGestureEvent[] = [];
    const gr = new GestureRecognizer({
      onSwipe: (e) => swipes.push(e),
    });

    // Swipe right
    gr.pointerDown(50, 100, 0);
    gr.pointerMove(150, 105, 80);
    gr.pointerUp(160, 105, 100);

    // Swipe left
    gr.pointerDown(200, 100, 200);
    gr.pointerMove(90, 98, 280);
    gr.pointerUp(80, 98, 300);

    // Swipe up
    gr.pointerDown(100, 300, 400);
    gr.pointerMove(104, 180, 480);
    gr.pointerUp(104, 160, 500);

    // Swipe down
    gr.pointerDown(100, 100, 600);
    gr.pointerMove(96, 220, 680);
    gr.pointerUp(96, 240, 700);

    expect(swipes.map((s) => s.direction)).toEqual(['right', 'left', 'up', 'down']);
  });

  it('dispatches LongPress, PanResponder, and Swipe through FrameLoop pointer events', () => {
    let longPressCount = 0;
    let swipeDir = '';
    let lastPanDx = 0;

    const responder = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderMove: (_evt, gs) => {
        lastPanDx = gs.dx;
      },
    });

    const loop = new FrameLoop({
      renderRoot: () =>
        View(
          {
            testID: 'root',
            style: { width: 393, height: 852 },
          },
          Pressable(
            {
              testID: 'gesture-pad',
              style: { width: 300, height: 200 },
              onLongPress: () => {
                longPressCount += 1;
              },
              onSwipe: (e: SwipeGestureEvent) => {
                swipeDir = e.direction;
              },
              ...responder.panHandlers,
            },
            Text('Gesture Pad')
          )
        ),
    });

    // Trigger LongPress >= 500ms via FrameLoop pointerDown + step frames
    loop.enqueueInput({ type: 'pointerDown', x: 120, y: 80 });
    for (let i = 0; i < 34; i++) {
      loop.step(16.6667);
    }
    expect(longPressCount).toBe(1);
    loop.enqueueInput({ type: 'pointerUp', x: 120, y: 80 });
    loop.step(16.6667);

    // Trigger Pan + Swipe left
    loop.enqueueInput({ type: 'pointerDown', x: 240, y: 80 });
    loop.step(16.6667);
    loop.enqueueInput({ type: 'pointerMove', x: 160, y: 82 });
    loop.step(16.6667);
    loop.enqueueInput({ type: 'pointerMove', x: 90, y: 82 });
    loop.step(16.6667);
    loop.enqueueInput({ type: 'pointerUp', x: 80, y: 82 });
    loop.step(16.6667);

    expect(lastPanDx).toBeLessThanOrEqual(-150);
    expect(swipeDir).toBe('left');
  });

  it('fires Tap after a long hold when onLongPress reports the long press unhandled (RN Pressable onPress-only)', () => {
    const taps: TapGestureEvent[] = [];
    const longPresses: LongPressGestureEvent[] = [];
    const gr = new GestureRecognizer({
      onTap: (e) => taps.push(e),
      onLongPress: (e) => {
        longPresses.push(e);
        return false;
      },
    });

    gr.pointerDown(20, 20, 0);
    gr.tick(750);
    gr.pointerUp(20, 20, 760);
    expect(longPresses.length).toBe(1);
    expect(taps.length).toBe(1);

    // No onLongPress callback at all: the hold is unhandled, so release is still a Tap.
    const tapsWithoutHandler: TapGestureEvent[] = [];
    const bare = new GestureRecognizer({ onTap: (e) => tapsWithoutHandler.push(e) });
    bare.pointerDown(20, 20, 0);
    bare.pointerUp(20, 20, 750);
    expect(tapsWithoutHandler.length).toBe(1);
  });

  it('decays release velocity to ~0 after the finger pauses, so a paused fast drag is not a Swipe', () => {
    const swipes: SwipeGestureEvent[] = [];
    const ends: PanGestureEvent[] = [];
    const gr = new GestureRecognizer({
      onSwipe: (e) => swipes.push(e),
      onPanEnd: (e) => ends.push(e),
    });

    gr.pointerDown(0, 0, 0);
    gr.pointerMove(30, 0, 16);
    gr.pointerMove(80, 0, 32);
    gr.pointerUp(80, 0, 1032);

    expect(ends.length).toBe(1);
    expect(ends[0]!.velocityX).toBe(0);
    expect(swipes.length).toBe(0);
  });

  it('does not classify a slow drag past the distance threshold as a Swipe', () => {
    const swipes: SwipeGestureEvent[] = [];
    const gr = new GestureRecognizer({ onSwipe: (e) => swipes.push(e) });

    gr.pointerDown(0, 0, 0);
    for (let i = 1; i <= 70; i++) gr.pointerMove(i, 0, i * 43);
    gr.pointerUp(70, 0, 3020);

    expect(swipes.length).toBe(0);
  });
});

describe('Todo 6 — C1 Interactive Chrome CDP E2E', () => {
  it(
    'exercises real keyboard TextInput, inertial FlatList scroll, Modal/Alert hit-test trap, 3-level NavigationStack + TabView, and LongPress/Swipe gestures in headless Chrome with 0 errors',
    async () => {
      expect(fs.existsSync(CHROME_BIN)).toBe(true);
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

      const serverPort = 4700 + Math.floor(Math.random() * 300);
      const cdpPort = 9700 + Math.floor(Math.random() * 300);
      const userDataDir = `/tmp/openpeach-c1-e2e-${Date.now()}`;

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
            '--window-size=1280,1160',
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

        const initial = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            if (
              st &&
              st.ready === true &&
              st.target === 'c1-showcase' &&
              st.skiaLoaded === true &&
              st.lastRenderedFrame >= 1
            ) {
              return st;
            }
            return null;
          },
          'c1-showcase initial Skia render',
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

        expect(initial.state.activeTab).toBe('explore');
        expect(initial.state.navDepth).toBe(0);
        await waitPainted();

        // (a) Real keyboard typing "OpenPeach" into TextInput
        const inputPt = await getCanvasClientPoint('c1-search-input');
        await cdp.click(inputPt.x, inputPt.y);
        await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.inputFocused === true ? st : null;
          },
          'TextInput focused'
        );
        await cdp.typeText('OpenPeach');
        const afterType = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.searchText === 'OpenPeach' ? st : null;
          },
          'TextInput typed OpenPeach'
        );
        expect(afterType.state.searchText).toBe('OpenPeach');
        await waitPainted();
        await cdp.screenshotToFile(path.join(EVIDENCE_DIR, 'c1-e2e-1-text-input.png'));

        // (b) Inertial scroll on virtualized FlatList
        const listPt = await getCanvasClientPoint('c1-flatlist');
        await cdp.wheel(listPt.x, listPt.y, 260);
        const afterScroll = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.scrollY > 40 ? st : null;
          },
          'FlatList inertial scrollY > 40'
        );
        expect(afterScroll.state.scrollY).toBeGreaterThan(40);
        expect(afterScroll.state.virtualRenderedCount).toBeLessThan(afterScroll.state.virtualTotalCount);
        await waitPainted();
        await cdp.screenshotToFile(path.join(EVIDENCE_DIR, 'c1-e2e-2-flatlist-scroll.png'));

        // (c) Modal open + background tap trapped + dismiss, then Alert open + dismiss
        const modalBtnPt = await getCanvasClientPoint('c1-open-modal-btn');
        await cdp.click(modalBtnPt.x, modalBtnPt.y);
        await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.modalOpen === true ? st : null;
          },
          'Modal opened'
        );

        // Background tap on underlying input should be trapped (not increment background taps or focus input)
        const bgTapsBefore = (await cdp.evaluate<any>('window.__OPENPEACH_STATE__')).state.backgroundTapCount;
        await cdp.click(inputPt.x, inputPt.y);
        await Bun.sleep(150);
        const afterTrappedTap = await cdp.evaluate<any>('window.__OPENPEACH_STATE__');
        expect(afterTrappedTap.state.backgroundTapCount).toBe(bgTapsBefore);
        // Backdrop tap dismisses modal cleanly
        expect(afterTrappedTap.state.modalOpen).toBe(false);

        // Re-open Modal to capture visual QA screenshot, then dismiss via close button
        await cdp.click(modalBtnPt.x, modalBtnPt.y);
        await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.modalOpen === true ? st : null;
          },
          'Modal re-opened for screenshot'
        );
        await waitPainted();
        await cdp.screenshotToFile(path.join(EVIDENCE_DIR, 'c1-e2e-3-modal-sheet.png'));

        const closeModalPt = await getCanvasClientPoint('c1-modal-dismiss-btn');
        await cdp.click(closeModalPt.x, closeModalPt.y);
        await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.modalOpen === false ? st : null;
          },
          'Modal dismissed'
        );

        // Open Alert + dismiss
        const alertBtnPt = await getCanvasClientPoint('c1-open-alert-btn');
        await cdp.click(alertBtnPt.x, alertBtnPt.y);
        await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.alertOpen === true ? st : null;
          },
          'Alert opened'
        );
        await waitPainted();
        await cdp.screenshotToFile(path.join(EVIDENCE_DIR, 'c1-e2e-4-alert-dialog.png'));

        const alertOkPt = await getCanvasClientPoint('ios-alert-btn-0');
        await cdp.click(alertOkPt.x, alertOkPt.y);
        await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.alertOpen === false ? st : null;
          },
          'Alert dismissed'
        );

        // (d) 3-level NavigationStack push + back pop + TabView tab switch
        const pushPt1 = await getCanvasClientPoint('c1-nav-push-btn');
        await cdp.click(pushPt1.x, pushPt1.y);
        await waitForCondition(
          async () => ((await cdp!.evaluate<any>('window.__OPENPEACH_STATE__'))?.state?.navDepth === 1 ? true : null),
          'NavStack depth 1'
        );
        const pushPt2 = await getCanvasClientPoint('c1-nav-push-btn');
        await cdp.click(pushPt2.x, pushPt2.y);
        await waitForCondition(
          async () => ((await cdp!.evaluate<any>('window.__OPENPEACH_STATE__'))?.state?.navDepth === 2 ? true : null),
          'NavStack depth 2'
        );
        const pushPt3 = await getCanvasClientPoint('c1-nav-push-btn');
        await cdp.click(pushPt3.x, pushPt3.y);
        const atDepth3 = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.navDepth === 3 ? st : null;
          },
          'NavStack depth 3'
        );
        expect(atDepth3.state.navDepth).toBe(3);
        await waitPainted();
        await cdp.screenshotToFile(path.join(EVIDENCE_DIR, 'c1-e2e-5-navstack-depth3.png'));

        // Switch TabView to Gestures tab
        const gesturesTabPt = await getCanvasClientPoint('tab-item-gestures');
        await cdp.click(gesturesTabPt.x, gesturesTabPt.y);
        await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.activeTab === 'gestures' ? st : null;
          },
          'TabView switched to gestures'
        );

        // (e) LongPress >= 500ms and Swipe gesture on interactive gesture pad
        const padPt = await getCanvasClientPoint('c1-gesture-pad');
        await cdp.longPress(padPt.x, padPt.y, 580);
        const afterLongPress = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.longPressCount >= 1 ? st : null;
          },
          'LongPress recognized'
        );
        expect(afterLongPress.state.longPressCount).toBeGreaterThanOrEqual(1);

        // Swipe right across gesture pad
        await cdp.drag(padPt.x - 80, padPt.y, padPt.x + 80, padPt.y, 8, 12);
        const afterSwipe = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            return st?.state?.lastSwipeDirection === 'right' ? st : null;
          },
          'Swipe right recognized'
        );
        expect(afterSwipe.state.lastSwipeDirection).toBe('right');
        await waitPainted();
        await cdp.screenshotToFile(path.join(EVIDENCE_DIR, 'c1-e2e-6-gestures-tab.png'));

        // Zero console errors and zero uncaught page exceptions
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
