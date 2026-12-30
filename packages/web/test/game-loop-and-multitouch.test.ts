import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { OP_KEY_PHASE, OP_TICK, OP_TOUCH_PHASE } from '../../core/src/scene-commit-format.ts';
import { createBrowserFrameworkRuntime, createWebAudioEngine } from '../src/browser-runtime.ts';
import { DEVICE_TOOLBAR_PRESETS } from '../src/inspector-controller.ts';
import { buildFrameworkTestWasmModule } from './framework-test-wasm.ts';

const INDEX_HTML_PATH = path.resolve(import.meta.dir, '../public/index.html');

describe('framework runtime 60fps needsFrame propagation', () => {
  test('maps OP_TICK.NEEDS_FRAME bit (1 or 3 -> true; 0 or 2 -> false) across all render methods', async () => {
    let nextTickBits: number = OP_TICK.NEEDS_FRAME; // 1 on initial boot flush
    const rt = await createBrowserFrameworkRuntime({
      wasmBytes: buildFrameworkTestWasmModule(),
      appName: 'GameLoopTest',
      previewId: 'game-loop-test',
      hostImports: {
        test_tick: () => nextTickBits,
        test_touch: () => 1,
        test_key: () => 1,
      },
    });

    // Initial boot flushed with tickBits = 1
    expect(rt.needsFrame()).toBe(true);
    expect(rt.getSnapshot().needsFrame).toBe(true);

    // tickBits = 3 (NEEDS_FRAME | COMMITTED) -> needsFrame: true
    nextTickBits = OP_TICK.NEEDS_FRAME | OP_TICK.COMMITTED;
    const tickRes3 = rt.tick(1.016);
    expect(tickRes3.needsFrame).toBe(true);
    expect(rt.needsFrame()).toBe(true);

    // tickBits = 2 (COMMITTED only) -> needsFrame: false
    nextTickBits = OP_TICK.COMMITTED;
    const tickRes2 = rt.tick(1.032);
    expect(tickRes2.needsFrame).toBe(false);
    expect(rt.needsFrame()).toBe(false);

    // tickBits = 0 -> needsFrame: false
    nextTickBits = 0;
    const tickRes0 = rt.tick(1.048);
    expect(tickRes0.needsFrame).toBe(false);
    expect(rt.needsFrame()).toBe(false);

    // Verify all input & configuration methods propagate needsFrame
    nextTickBits = OP_TICK.NEEDS_FRAME;
    expect(rt.pointerDown(100, 200, 1, 1.1).needsFrame).toBe(true);
    expect(rt.pointerMove(110, 210, 1, 1.12).needsFrame).toBe(true);
    expect(rt.pointerUp(110, 210, 1, 1.14).needsFrame).toBe(true);
    expect(rt.pointerCancel(110, 210, 1, 1.16).needsFrame).toBe(true);
    expect(rt.tap(50, 50, 1).needsFrame).toBe(true);
    expect(rt.dispatchKey(OP_KEY_PHASE.DOWN, 32, 0, 1.2).needsFrame).toBe(true);
    expect(rt.insertText('a').needsFrame).toBe(true);
    expect(rt.deleteBackward().needsFrame).toBe(true);
    expect(rt.setDevice('iphone-17-pro').needsFrame).toBe(true);
    expect(rt.setOrientation('landscapeRight').needsFrame).toBe(true);
    expect(rt.setTheme({ colorScheme: 'dark' }).needsFrame).toBe(true);

    nextTickBits = 0;
    expect(rt.dispatchKey(OP_KEY_PHASE.UP, 32, 0, 1.25).needsFrame).toBe(false);
    expect(rt.getSnapshot().needsFrame).toBe(false);
    expect(rt.needsFrame()).toBe(false);
  });
});

describe('framework runtime screen metrics', () => {
  test('an app sees the exact size and insets of every toolbar device, upright and rotated', async () => {
    const screens: number[][] = [];
    const rt = await createBrowserFrameworkRuntime({
      wasmBytes: buildFrameworkTestWasmModule(),
      appName: 'MetricsTest',
      previewId: 'metrics-test',
      hostImports: {
        test_tick: () => 0,
        test_touch: () => 1,
        test_key: () => 1,
        test_screen: (_phase: number, width: number, height: number, safeAreaTop: number) => {
          screens.push([width, height, safeAreaTop]);
          return 0;
        },
      },
    });
    for (const preset of DEVICE_TOOLBAR_PRESETS) {
      rt.setDevice(preset.device, 'portrait');
      expect(screens.at(-1)).toEqual([preset.width, preset.height, preset.safeArea.top]);
      rt.setDevice(preset.device, 'landscapeRight');
      expect(screens.at(-1)).toEqual([preset.height, preset.width, preset.safeAreaLandscape.top]);
    }
  });
});

describe('framework runtime multi-touch pointerId & keyboard dispatch', () => {
  test('dispatches simultaneous multi-touch thumb 1 and thumb 2 with distinct touchIds', async () => {
    const touches: Array<{ phase: number; x: number; y: number; ts: number; touchId: number }> = [];
    const keys: Array<{ phase: number; keyCode: number; modifiers: number; ts: number }> = [];

    const rt = await createBrowserFrameworkRuntime({
      wasmBytes: buildFrameworkTestWasmModule(),
      appName: 'MultiTouchGame',
      previewId: 'multi-touch-game',
      hostImports: {
        test_tick: () => OP_TICK.NEEDS_FRAME,
        test_touch: (phase: number, x: number, y: number, ts: number, touchId: number) => {
          touches.push({ phase, x, y, ts, touchId });
          return 1;
        },
        test_key: (phase: number, keyCode: number, modifiers: number, ts: number) => {
          keys.push({ phase, keyCode, modifiers, ts });
          return 1;
        },
      },
    });

    // Thumb 1 (left joystick) down, then Thumb 2 (fire button) down simultaneously
    rt.pointerDown(60, 720, 1, 10.0);
    rt.pointerDown(340, 720, 2, 10.01);
    // Both thumbs move independently
    rt.pointerMove(85, 700, 1, 10.02);
    rt.pointerMove(345, 715, 2, 10.03);
    // Thumb 2 lifts while Thumb 1 keeps steering
    rt.pointerUp(345, 715, 2, 10.04);
    rt.pointerMove(95, 690, 1, 10.05);
    // Thumb 1 cancels
    rt.pointerCancel(95, 690, 1, 10.06);

    expect(touches).toEqual([
      { phase: OP_TOUCH_PHASE.BEGAN, x: 60, y: 720, ts: 10.0, touchId: 1 },
      { phase: OP_TOUCH_PHASE.BEGAN, x: 340, y: 720, ts: 10.01, touchId: 2 },
      { phase: OP_TOUCH_PHASE.MOVED, x: 85, y: 700, ts: 10.02, touchId: 1 },
      { phase: OP_TOUCH_PHASE.MOVED, x: 345, y: 715, ts: 10.03, touchId: 2 },
      { phase: OP_TOUCH_PHASE.ENDED, x: 345, y: 715, ts: 10.04, touchId: 2 },
      { phase: OP_TOUCH_PHASE.MOVED, x: 95, y: 690, ts: 10.05, touchId: 1 },
      { phase: OP_TOUCH_PHASE.CANCELLED, x: 95, y: 690, ts: 10.06, touchId: 1 },
    ]);

    // Verify hardware keyboard forwarding
    rt.dispatchKey(OP_KEY_PHASE.DOWN, 32, 1, 10.1);
    rt.dispatchKey(OP_KEY_PHASE.UP, 32, 0, 10.2);
    expect(keys).toEqual([
      { phase: OP_KEY_PHASE.DOWN, keyCode: 32, modifiers: 1, ts: 10.1 },
      { phase: OP_KEY_PHASE.UP, keyCode: 32, modifiers: 0, ts: 10.2 },
    ]);
  });
});

describe('web host index.html game-loop, multi-touch, Safari CSS & keyboard wiring', () => {
  test('includes touch-action: none, ensureFrameworkFrameLoop, activePointers, and dispatchKey wiring', () => {
    const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');

    // Mobile Safari game-play CSS
    expect(html).toContain('touch-action: none');
    expect(html).toContain('-webkit-user-select: none');
    expect(html).toContain('-webkit-touch-callout: none');
    expect(html).toContain('#screen');

    // 60fps requestAnimationFrame framework loop
    expect(html).toContain('function ensureFrameworkFrameLoop');
    expect(html).toContain('function stopFrameworkFrameLoop');
    expect(html).toContain('browserRuntime.tick(now / 1000)');

    // Multi-touch pointerId map & zero-threshold framework forwarding
    expect(html).toContain('const activePointers = new Map()');
    expect(html).toContain('browserRuntime.pointerDown(x, y, e.pointerId, e.timeStamp / 1000)');
    expect(html).toContain('browserRuntime.pointerMove(x, y, e.pointerId, e.timeStamp / 1000)');
    expect(html).toContain('browserRuntime.pointerUp(x, y, e.pointerId, ts)');
    expect(html).toContain('browserRuntime.pointerCancel(x, y, e.pointerId, ts)');

    // Keyboard forwarding with editable guard & game key preventDefault
    expect(html).toContain('browserRuntime.dispatchKey(phase, keyCode, modifiers, e.timeStamp / 1000)');
    expect(html).toContain('GAME_PREVENT_DEFAULT_CODES');
    expect(html).toContain("'Space'");
    expect(html).toContain("'ArrowUp'");
    expect(html).toContain('isContentEditable');
    expect(html).toContain('unlockStudioGameAudio');
  });
});

describe('OpenPeachWebAudioEngine procedural SFX, mute toggle & unlock', () => {
  test('records all SFX presets, custom tones, play filename stems, and mute state without AudioContext', () => {
    const audio = createWebAudioEngine();
    expect(audio.isMuted()).toBe(false);
    expect(audio.isUnlocked()).toBe(false);
    // Gracefully no-ops in non-browser environment without AudioContext
    expect(audio.unlock()).toBe(false);

    const presets = ['jump', 'boost', 'trick', 'land', 'crash', 'coin', 'score', 'chime', 'pop'];
    for (const name of presets) {
      expect(audio.handleCommand(JSON.stringify({ op: 'sfx', name, volume: 0.5 }))).toBe(true);
    }

    expect(audio.handleCommand({ op: 'tone', freq: 660, duration: 0.2, wave: 'square', volume: 0.4 })).toBe(true);
    expect(audio.handleCommand({ op: 'play', name: 'sfx/jump.wav' })).toBe(true);
    expect(audio.handleCommand({ op: 'play', name: 'unknown_fx.ogg' })).toBe(true);
    expect(audio.handleCommand('{not-valid-json')).toBe(false);

    const log = audio.getLog();
    expect(log).toHaveLength(presets.length + 3);
    expect(log.slice(0, presets.length).map((c) => c.resolvedPreset)).toEqual(presets);
    expect(log[presets.length]).toMatchObject({ op: 'tone', freq: 660, duration: 0.2, wave: 'square', muted: false });
    expect(log[presets.length + 1]).toMatchObject({ op: 'play', name: 'sfx/jump.wav', resolvedPreset: 'jump' });
    expect(log[presets.length + 2]).toMatchObject({ op: 'play', name: 'unknown_fx.ogg', resolvedPreset: 'chime' });

    // Mute toggle
    audio.setMuted(true);
    expect(audio.isMuted()).toBe(true);
    expect(audio.handleCommand({ op: 'sfx', name: 'crash' })).toBe(true);
    expect(audio.playedCommands.at(-1)?.muted).toBe(true);
    expect(audio.playedCommands.at(-1)?.synthesized).toBe(false);

    audio.setMuted(false);
    expect(audio.isMuted()).toBe(false);
  });

  test('unlocks and synthesizes OscillatorNode + GainNode envelopes with a mock AudioContext', () => {
    let resumed = 0;
    let oscCount = 0;
    let stoppedCount = 0;

    class MockAudioContext {
      state = 'suspended';
      currentTime = 1.0;
      destination = {};
      async resume() {
        resumed += 1;
        this.state = 'running';
      }
      createBuffer() {
        return {};
      }
      createBufferSource() {
        return { buffer: null, connect() {}, start() {} };
      }
      createOscillator() {
        oscCount += 1;
        return {
          type: 'sine',
          frequency: {
            setValueAtTime() {},
            exponentialRampToValueAtTime() {},
          },
          connect() {},
          disconnect() {},
          start() {},
          stop() {
            stoppedCount += 1;
          },
          onended: null as null | (() => void),
        };
      }
      createGain() {
        return {
          gain: {
            setValueAtTime() {},
            linearRampToValueAtTime() {},
            exponentialRampToValueAtTime() {},
          },
          connect() {},
          disconnect() {},
        };
      }
    }

    const prevAudioCtx = (globalThis as any).AudioContext;
    (globalThis as any).AudioContext = MockAudioContext;
    try {
      const audio = createWebAudioEngine();
      expect(audio.unlock()).toBe(true);
      expect(audio.isUnlocked()).toBe(true);
      expect(resumed).toBe(1);

      expect(audio.handleCommand({ op: 'sfx', name: 'trick' })).toBe(true);
      expect(audio.playedCommands.at(-1)?.synthesized).toBe(true);
      // Trick arpeggio creates 3 notes
      expect(oscCount).toBe(3);

      expect(audio.handleCommand({ op: 'stop' })).toBe(true);
      expect(stoppedCount).toBeGreaterThanOrEqual(3);
    } finally {
      if (prevAudioCtx === undefined) {
        delete (globalThis as any).AudioContext;
      } else {
        (globalThis as any).AudioContext = prevAudioCtx;
      }
    }
  });

  test('createBrowserFrameworkRuntime exposes unlockAudio, setAudioMuted, isAudioMuted, and getAudioLog', async () => {
    const rt = await createBrowserFrameworkRuntime({
      wasmBytes: buildFrameworkTestWasmModule(),
      appName: 'AudioRuntimeTest',
      previewId: 'audio-runtime-test',
      hostImports: {
        test_tick: () => 0,
        test_touch: () => 1,
        test_key: () => 1,
      },
    });

    expect(typeof rt.unlockAudio).toBe('function');
    expect(typeof rt.setAudioMuted).toBe('function');
    expect(typeof rt.isAudioMuted).toBe('function');
    expect(typeof rt.getAudioLog).toBe('function');

    expect(rt.isAudioMuted()).toBe(false);
    rt.setAudioMuted(true);
    expect(rt.isAudioMuted()).toBe(true);
    rt.audioEngine.handleCommand({ op: 'sfx', name: 'jump' });
    expect(rt.getAudioLog()).toHaveLength(1);
    expect(rt.getAudioLog()[0]?.resolvedPreset).toBe('jump');
  });
});
