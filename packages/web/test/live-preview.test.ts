import { describe, expect, test } from 'bun:test';
import {
  LatestFrameQueue,
  LivePreview,
  type CapturedImage,
  type LivePreviewHost,
  type LivePreviewState,
  type LoadedPreview,
  type PreviewFrame,
  type PreviewRuntime,
} from '../src/live-preview.ts';

const IMAGE: CapturedImage = { pngBase64: 'cG5n', mimeType: 'image/png', imageDimensions: { width: 1, height: 1 } };
const VIEWPORT = { width: 402, height: 874 };

interface TestApp extends PreviewRuntime {
  name: string;
  touches: Array<{ phase: 'down' | 'up'; x: number; y: number; touchId: number; at: number }>;
  ticks: number[];
}

function app(name: string, overrides: Partial<PreviewRuntime> = {}): TestApp {
  const frame: PreviewFrame = { scene: { children: [{ text: name }] } };
  const touches: TestApp['touches'] = [];
  const ticks: number[] = [];
  return {
    name,
    touches,
    ticks,
    getSnapshot: () => frame,
    tick: (at) => {
      ticks.push(at);
      return frame;
    },
    pointerDown: (x, y, touchId, at) => {
      touches.push({ phase: 'down', x, y, touchId, at });
      return frame;
    },
    pointerUp: (x, y, touchId, at) => {
      touches.push({ phase: 'up', x, y, touchId, at });
      return frame;
    },
    ...overrides,
  };
}

/** A host whose loads the test finishes one by one, and whose clock only moves in `wait`. */
function createHost(overrides: Partial<LivePreviewHost> = {}) {
  const loads: Array<PromiseWithResolvers<LoadedPreview>> = [];
  const shown: string[] = [];
  const discarded: string[] = [];
  const states: LivePreviewState[] = [];
  let clock = 0;
  const host: LivePreviewHost = {
    load: () => {
      const pending = Promise.withResolvers<LoadedPreview>();
      loads.push(pending);
      return pending.promise;
    },
    present: () => {},
    capture: async () => IMAGE,
    viewport: () => VIEWPORT,
    onChange: (state) => states.push(state),
    isHidden: () => false,
    now: () => clock,
    wait: async (ms) => {
      clock += ms / 1000;
    },
    ...overrides,
  };
  const finish = (index: number, runtime: TestApp, version: number | null) => {
    const load = loads[index];
    if (!load) throw new Error(`load ${index} was not started`);
    load.resolve({
      runtime,
      version,
      show: () => shown.push(runtime.name),
      discard: () => discarded.push(runtime.name),
    });
  };
  return { host, loads, shown, discarded, states, finish };
}

async function running(runtime: TestApp, overrides: Partial<LivePreviewHost> = {}) {
  const setup = createHost(overrides);
  const preview = new LivePreview(setup.host);
  const loaded = preview.load(1);
  setup.finish(0, runtime, 1);
  await loaded;
  return { ...setup, preview };
}

describe('LivePreview builds', () => {
  test('keeps the app on screen until the new build is ready, also when that build fails', async () => {
    const { preview, loads, shown } = await running(app('first'));
    const reload = preview.buildReady(2);
    expect(preview.getState().status).toBe('reloading');
    expect(shown).toEqual(['first']);

    loads[1]?.reject(new Error('HTTP 500'));
    await reload;
    expect(preview.getState()).toEqual({ status: 'failed', version: 1, error: 'HTTP 500' });
    expect(shown).toEqual(['first']);
  });

  test('an older reload that finishes last does not replace the newer build', async () => {
    const { preview, finish, shown, discarded } = await running(app('first'));
    const second = preview.buildReady(2);
    const third = preview.buildReady(3);
    finish(2, app('third'), 3);
    await third;
    finish(1, app('second'), 2);
    await second;
    expect(shown).toEqual(['first', 'third']);
    expect(discarded).toEqual(['second']);
    expect(preview.getState().version).toBe(3);
  });

  test('loads the build it missed while the connection was down', async () => {
    const { preview, finish, loads, shown } = await running(app('first'));
    preview.servedVersion(1, 'run');
    expect(loads).toHaveLength(1);

    preview.servedVersion(4, 'run');
    expect(loads).toHaveLength(2);
    const reload = preview.buildReady(4);
    expect(loads).toHaveLength(2);
    finish(1, app('fourth'), 4);
    await reload;
    expect(shown).toEqual(['first', 'fourth']);
  });

  test('restart runs the same build from its start', async () => {
    const { preview, finish, shown } = await running(app('first'));
    const restarted = preview.restart();
    finish(1, app('again'), 1);
    await restarted;
    expect(shown).toEqual(['first', 'again']);
    expect(preview.getState()).toEqual({ status: 'running', version: 1, error: null });
  });
});

describe('LivePreview crashes', () => {
  const trap = () => {
    throw new WebAssembly.RuntimeError('unreachable');
  };

  test.each([
    ['a tick', (runtime: PreviewRuntime) => runtime.tick?.(1)],
    ['a touch', (runtime: PreviewRuntime) => runtime.pointerDown?.(1, 1, 0, 1)],
  ])('reports a trap in %s once and never calls the app again', async (_name, use) => {
    let calls = 0;
    const crash = () => {
      calls += 1;
      return trap();
    };
    const setup = createHost();
    const preview = new LivePreview(setup.host);
    const loaded = preview.load(1);
    let guarded: PreviewRuntime | null = null;
    setup.loads[0]?.resolve({
      runtime: app('crashing', { tick: crash, pointerDown: crash }),
      version: 1,
      show: (runtime) => {
        guarded = runtime;
      },
      discard: () => {},
    });
    await loaded;
    if (!guarded) throw new Error('the app was not shown');
    expect(use(guarded)).toBeNull();
    expect(use(guarded)).toBeNull();
    expect(calls).toBe(1);
    expect(preview.getState()).toEqual({ status: 'crashed', version: 1, error: 'unreachable' });

    const result = await preview.run({ requestId: 'r', action: 'snapshot' });
    expect(result).toMatchObject({ requestId: 'r', ok: false, version: 1, code: 'app_crashed' });
  });
});

describe('LivePreview agent requests', () => {
  test('answers with the texts, the image and the build that is on screen', async () => {
    const { preview } = await running(app('Score 0'));
    expect(await preview.run({ requestId: 'r1', action: 'snapshot' })).toEqual({
      requestId: 'r1',
      ok: true,
      version: 1,
      texts: ['Score 0'],
      viewport: VIEWPORT,
      ...IMAGE,
    });
  });

  test('taps exactly where it is asked to, including the edges', async () => {
    const runtime = app('game');
    const { preview } = await running(runtime);
    await preview.run({ requestId: 'r', action: 'tap', x: 0, y: 0 });
    await preview.run({ requestId: 'r', action: 'tap', x: 1, y: 0.5 });
    expect(runtime.touches.map(({ phase, x, y }) => [phase, x, y])).toEqual([
      ['down', 0, 0],
      ['up', 0, 0],
      ['down', VIEWPORT.width - 1, VIEWPORT.height / 2],
      ['up', VIEWPORT.width - 1, VIEWPORT.height / 2],
    ]);
  });

  test.each([undefined, Number.NaN, -0.1, 1.1, '0.5'])('refuses a tap at %p', async (x) => {
    const runtime = app('game');
    const { preview } = await running(runtime);
    const result = await preview.run({ requestId: 'r', action: 'tap', x, y: 0.5 });
    expect(result).toMatchObject({ ok: false, code: 'preview_failed' });
    expect(runtime.touches).toEqual([]);
  });

  test('a failed screenshot is an error, not a result without an image', async () => {
    const { preview } = await running(app('game'), { capture: () => Promise.reject(new Error('context lost')) });
    expect(await preview.run({ requestId: 'r', action: 'snapshot' })).toEqual({
      requestId: 'r',
      ok: false,
      version: 1,
      code: 'preview_failed',
      error: 'context lost',
    });
  });

  test.each([
    ['another build is shown', 'reloading'],
    ['the app traps', 'app_crashed'],
  ])('does not mix two states of the app when %s during the screenshot', async (_name, code) => {
    const captureStarted = Promise.withResolvers<void>();
    const image = Promise.withResolvers<CapturedImage>();
    const setup = createHost({
      capture: () => {
        captureStarted.resolve();
        return image.promise;
      },
    });
    const preview = new LivePreview(setup.host);
    const loaded = preview.load(1);
    let onScreen: PreviewRuntime | null = null;
    const first = app('first', {
      tick: () => {
        throw new WebAssembly.RuntimeError('unreachable');
      },
    });
    setup.loads[0]?.resolve({
      runtime: first,
      version: 1,
      show: (runtime) => {
        onScreen = runtime;
      },
      discard: () => {},
    });
    await loaded;
    const result = preview.run({ requestId: 'r', action: 'snapshot' });
    await captureStarted.promise;
    if (code === 'reloading') {
      const reload = preview.buildReady(2);
      setup.finish(1, app('second'), 2);
      await reload;
    } else {
      (onScreen as PreviewRuntime | null)?.tick?.(1);
    }
    image.resolve(IMAGE);
    expect(await result).toMatchObject({ ok: false, code });
  });

  test('waits for a reload and then uses the new app', async () => {
    const waiting = Promise.withResolvers<void>();
    const first = app('first');
    const second = app('second');
    const { preview, finish } = await running(first, { wait: () => waiting.promise });
    void preview.buildReady(2);
    const result = preview.run({ requestId: 'r', action: 'snapshot' });
    finish(1, second, 2);
    expect(await result).toMatchObject({ ok: true, version: 2, texts: ['second'] });
  });

  test('says that the app is reloading when a reload takes too long', async () => {
    const { preview } = await running(app('first'));
    void preview.buildReady(2);
    expect(await preview.run({ requestId: 'r', action: 'snapshot' })).toMatchObject({ ok: false, code: 'reloading' });
  });

  test('steps the app itself while the tab is hidden', async () => {
    const runtime = app('game');
    const { preview } = await running(runtime, {
      isHidden: () => true,
      wait: () => Promise.reject(new Error('timers do not run on time in a hidden tab')),
    });
    expect(await preview.run({ requestId: 'r', action: 'tap', x: 0.5, y: 0.5 })).toMatchObject({ ok: true });
    const [down, up] = runtime.touches;
    if (!down || !up) throw new Error('no tap');
    expect(up.at).toBeGreaterThan(down.at);
    expect(runtime.ticks.some((at) => at > down.at && at <= up.at)).toBe(true);
    expect(runtime.ticks.some((at) => at > up.at)).toBe(true);
    expect(runtime.ticks).toEqual([...runtime.ticks].sort((a, b) => a - b));
  });

  test('two requests at once do not mix their touches', async () => {
    const runtime = app('game');
    const { preview } = await running(runtime);
    await Promise.all([
      preview.run({ requestId: 'a', action: 'tap', x: 0.25, y: 0.5 }),
      preview.run({ requestId: 'b', action: 'tap', x: 0.75, y: 0.5 }),
    ]);
    expect(runtime.touches.map(({ phase }) => phase)).toEqual(['down', 'up', 'down', 'up']);
  });
});

describe('LatestFrameQueue', () => {
  test('sends one frame at a time and keeps the newest with all the damage', () => {
    const sent: Array<{ id: number; damageRects: unknown[] }> = [];
    const queue = new LatestFrameQueue<{ id: number; damageRects: unknown[] }>((frame) => sent.push(frame));
    for (const id of [1, 2, 3, 4]) queue.push({ id, damageRects: [`rect ${id}`] });
    expect(sent).toEqual([{ id: 1, damageRects: ['rect 1'] }]);

    queue.drawn();
    expect(sent.slice(1)).toEqual([{ id: 4, damageRects: ['rect 2', 'rect 3', 'rect 4'] }]);
    queue.drawn();
    queue.push({ id: 5, damageRects: [] });
    expect(sent.map(({ id }) => id)).toEqual([1, 4, 5]);
  });
});
