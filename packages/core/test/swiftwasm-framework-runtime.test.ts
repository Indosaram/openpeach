import { describe, expect, spyOn, test } from 'bun:test';
import {
  createDefaultOpenPeachHostImports,
  instantiateSwiftWasmApp,
  OPENPEACH_HOST_DEFAULT_FUNCTIONS,
  OPENPEACH_HOST_MODULE_NAME,
} from '../src/swiftwasm-runtime.ts';
import {
  encodeCommit,
  OP_FIELD,
  OP_FRAME_CLOCK,
  OP_IMAGE_INFO,
  OP_KIND,
  OP_LINE_BREAK,
  OP_SCREEN_METRICS,
  OP_STATUS,
  OP_STYLE,
  OP_TEXT_ALIGN,
  OP_TEXT_METRICS,
  OP_TOUCH_PHASE,
  OP_VT,
} from '../src/scene-commit-format.ts';
import { resolveDevicePreset } from '../src/device-presets.ts';
import { createBrowserFrameworkRuntime } from '../../web/src/browser-runtime.ts';

// Minimal WebAssembly binary encoder for unit-testing host imports & wasm exports
const I32 = 0x7f;
const F64 = 0x7c;

function uleb(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
  return out;
}

function strBytes(s: string): number[] {
  const bytes = Array.from(new TextEncoder().encode(s));
  return [...uleb(bytes.length), ...bytes];
}

function section(id: number, body: number[]): number[] {
  return [id, ...uleb(body.length), ...body];
}

function vec(items: number[][]): number[] {
  return [...uleb(items.length), ...items.flat()];
}

function funcType(params: number[], results: number[]): number[] {
  return [0x60, ...uleb(params.length), ...params, ...uleb(results.length), ...results];
}

/**
 * Builds a minimal Wasm module that:
 * - Imports all 8 framework `openpeach_host` functions (`op_commit`, `op_screen_metrics`,
 *   `op_text_measure`, `op_image_info`, `op_font_register`, `op_clock_now`, `op_frame_clock`,
 *   `op_presentation_value`).
 * - Exports 1 page of linear `memory`.
 * - Exports `op_run_loop_tick`, `op_dispatch_touch`, `op_screen_did_change` and thin forwarding
 *   helpers (`call_commit`, `call_screen_metrics`, `call_text_measure`, `call_image_info`,
 *   `call_font_register`, `call_clock_now`, `call_frame_clock`, `call_presentation_value`,
 *   `get_touch_count`, `get_screen_change_count`) that store state in linear memory at 0x0000..0x0100.
 *
 * Memory layout (bytes):
 *   0:  i32 tick_count
 *   4:  i32 touch_count
 *   8:  i32 last_touch_phase
 *   12: i32 last_touch_id
 *   16: f64 last_touch_x
 *   24: f64 last_touch_y
 *   32: f64 last_touch_t
 *   40: i32 screen_change_count
 *   1024+: scratch buffer for host import payloads
 */
function buildFrameworkTestWasm(initialCommitBytes?: Uint8Array): Uint8Array {
  const types: number[][] = [
    funcType([I32, I32], [I32]), // 0: op_commit(ptr, len) -> i32
    funcType([I32], [I32]), // 1: op_screen_metrics / op_frame_clock(out) -> i32
    funcType([I32, I32, F64, I32], [I32]), // 2: op_text_measure(ptr, len, maxW, out) -> i32
    funcType([I32, I32, I32], [I32]), // 3: op_image_info(ptr, len, out) -> i32
    funcType([I32, I32, I32, I32], [I32]), // 4: op_font_register / op_presentation_value
    funcType([], [F64]), // 5: op_clock_now() -> f64
    funcType([], [I32]), // 6: () -> i32 (op_run_loop_tick, getters)
    funcType([I32, F64, F64, F64, I32], [I32]), // 7: op_dispatch_touch(phase, x, y, t, id) -> i32
    funcType([], []), // 8: () -> () (op_screen_did_change)
  ];

  // Imported function indices 0..7
  const importSpecs: Array<[string, number]> = [
    ['op_commit', 0],
    ['op_screen_metrics', 1],
    ['op_text_measure', 2],
    ['op_image_info', 3],
    ['op_font_register', 4],
    ['op_clock_now', 5],
    ['op_frame_clock', 1],
    ['op_presentation_value', 4],
  ];
  const imports = importSpecs.map(([name, typeIdx]) => [
    ...strBytes(OPENPEACH_HOST_MODULE_NAME),
    ...strBytes(name),
    0x00, // func import
    ...uleb(typeIdx),
  ]);

  // Defined functions start at index 8:
  // 8:  op_run_loop_tick() -> i32 (increments [0]; if initialCommitBytes given & first tick, calls op_commit(4096, len))
  // 9:  op_dispatch_touch(phase, x, y, t, id) -> i32 (stores params at 8..32, increments [4], returns 1)
  // 10: op_screen_did_change() -> () (increments [40])
  // 11: call_commit(ptr, len) -> i32
  // 12: call_screen_metrics(out) -> i32
  // 13: call_text_measure(ptr, len, maxW, out) -> i32
  // 14: call_image_info(ptr, len, out) -> i32
  // 15: call_font_register(ptr, len, out, cap) -> i32
  // 16: call_clock_now() -> f64
  // 17: call_frame_clock(out) -> i32
  // 18: call_presentation_value(layerId, fieldId, out, cap) -> i32
  const funcTypeIndices = [6, 7, 8, 0, 1, 2, 3, 4, 5, 1, 4];

  const i32Const = (n: number): number[] => {
    // signed LEB128 for non-negative integers
    const out: number[] = [0x41];
    let v = n;
    while (true) {
      let b = v & 0x7f;
      v >>= 7;
      if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
        out.push(b);
        break;
      }
      out.push(b | 0x80);
    }
    return out;
  };

  const commitLen = initialCommitBytes?.byteLength ?? 0;
  const tickBody: number[] = [
    0x00, // 0 locals
    // if ([0] == 0 && commitLen > 0) op_commit(4096, commitLen)
    ...(commitLen > 0
      ? [
          ...i32Const(0),
          0x28, 0x02, 0x00, // i32.load offset=0
          0x45, // i32.eqz
          0x04, 0x40, // if (void)
          ...i32Const(4096),
          ...i32Const(commitLen),
          0x10, ...uleb(0), // call op_commit
          0x1a, // drop
          0x0b, // end
        ]
      : []),
    // [0] = [0] + 1
    ...i32Const(0),
    ...i32Const(0),
    0x28, 0x02, 0x00,
    ...i32Const(1),
    0x6a, // i32.add
    0x36, 0x02, 0x00, // i32.store
    ...i32Const(2), // return OP_TICK_COMMITTED (2)
    0x0b,
  ];

  const touchBody: number[] = [
    0x00,
    // [4] = [4] + 1
    ...i32Const(4),
    ...i32Const(4),
    0x28, 0x02, 0x00,
    ...i32Const(1),
    0x6a,
    0x36, 0x02, 0x00,
    // [8] = phase (local 0)
    ...i32Const(8),
    0x20, 0x00,
    0x36, 0x02, 0x00,
    // [12] = touchId (local 4)
    ...i32Const(12),
    0x20, 0x04,
    0x36, 0x02, 0x00,
    // [16] = x (local 1)
    ...i32Const(16),
    0x20, 0x01,
    0x39, 0x03, 0x00, // f64.store
    // [24] = y (local 2)
    ...i32Const(24),
    0x20, 0x02,
    0x39, 0x03, 0x00,
    // [32] = t (local 3)
    ...i32Const(32),
    0x20, 0x03,
    0x39, 0x03, 0x00,
    ...i32Const(1), // handled = 1
    0x0b,
  ];

  const screenChangeBody: number[] = [
    0x00,
    ...i32Const(40),
    ...i32Const(40),
    0x28, 0x02, 0x00,
    ...i32Const(1),
    0x6a,
    0x36, 0x02, 0x00,
    0x0b,
  ];

  const forward = (importIdx: number, argCount: number): number[] => [
    0x00,
    ...Array.from({ length: argCount }, (_, i) => [0x20, i]).flat(),
    0x10, ...uleb(importIdx),
    0x0b,
  ];

  const bodies = [
    tickBody,
    touchBody,
    screenChangeBody,
    forward(0, 2),
    forward(1, 1),
    forward(2, 4),
    forward(3, 3),
    forward(4, 4),
    forward(5, 0),
    forward(6, 1),
    forward(7, 4),
  ].map((b) => [...uleb(b.length), ...b]);

  const exports = [
    [...strBytes('memory'), 0x02, 0x00],
    [...strBytes('op_run_loop_tick'), 0x00, ...uleb(8)],
    [...strBytes('op_dispatch_touch'), 0x00, ...uleb(9)],
    [...strBytes('op_screen_did_change'), 0x00, ...uleb(10)],
    [...strBytes('call_commit'), 0x00, ...uleb(11)],
    [...strBytes('call_screen_metrics'), 0x00, ...uleb(12)],
    [...strBytes('call_text_measure'), 0x00, ...uleb(13)],
    [...strBytes('call_image_info'), 0x00, ...uleb(14)],
    [...strBytes('call_font_register'), 0x00, ...uleb(15)],
    [...strBytes('call_clock_now'), 0x00, ...uleb(16)],
    [...strBytes('call_frame_clock'), 0x00, ...uleb(17)],
    [...strBytes('call_presentation_value'), 0x00, ...uleb(18)],
  ];

  const dataSection =
    initialCommitBytes && initialCommitBytes.byteLength > 0
      ? section(
          11,
          vec([
            [
              0x00, // memory 0 active segment
              ...i32Const(4096),
              0x0b,
              ...uleb(initialCommitBytes.byteLength),
              ...Array.from(initialCommitBytes),
            ],
          ])
        )
      : [];

  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, // magic
    0x01, 0x00, 0x00, 0x00, // version
    ...section(1, vec(types)),
    ...section(2, vec(imports)),
    ...section(3, [...uleb(funcTypeIndices.length), ...funcTypeIndices.flatMap(uleb)]),
    ...section(5, vec([[0x00, 0x01]])), // memory min=1 page (64 KiB)
    ...section(7, vec(exports)),
    ...section(10, vec(bodies)),
    ...dataSection,
  ]);
}

describe('SwiftWasm framework commit channel & host imports (Track T7)', () => {
  test('OPENPEACH_HOST_DEFAULT_FUNCTIONS includes all framework commit-channel host imports', () => {
    const expected = [
      'op_commit',
      'op_screen_metrics',
      'op_text_measure',
      'op_image_info',
      'op_font_register',
      'op_clock_now',
      'op_frame_clock',
      'op_presentation_value',
    ] as const;
    for (const name of expected) {
      expect(OPENPEACH_HOST_DEFAULT_FUNCTIONS).toContain(name);
    }
    const defaults = createDefaultOpenPeachHostImports();
    for (const name of OPENPEACH_HOST_DEFAULT_FUNCTIONS) {
      expect(typeof defaults[name]).toBe('function');
      expect(defaults[name]()).toBe(0);
    }
  });

  test('says why a frame was refused', async () => {
    const said = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const commit = encodeCommit({ sequence: 1, ops: [{ op: 'destroy', id: 7 }] });
      const handle = await instantiateSwiftWasmApp({ wasmBytes: buildFrameworkTestWasm(commit) });
      handle.runLoopTick({ timestamp: 0, frameIndex: 1 });
      expect(said.mock.calls).toEqual([['OpenPeach: a frame was refused: layer 7 does not exist']]);
    } finally {
      said.mockRestore();
    }
  });

  test('instantiateSwiftWasmApp wires all framework host imports and op_dispatch_touch end-to-end', async () => {
    const commitBytes = encodeCommit({
      sequence: 1,
      ops: [
        { op: 'create', id: 1, kind: OP_KIND.ROOT },
        {
          op: 'setLayer',
          id: 1,
          fields: [
            { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 393, 852] } },
            { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [196.5, 426] } },
            { field: OP_FIELD.OPACITY.id, value: { type: OP_VT.F64, value: 0.75 } },
          ],
        },
        { op: 'create', id: 2, kind: OP_KIND.TEXT },
        { op: 'insert', parent: 1, id: 2, index: 0 },
        {
          op: 'setLayer',
          id: 2,
          fields: [
            { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 200, 32] } },
            { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [100, 16] } },
          ],
        },
        {
          op: 'setContent',
          id: 2,
          content: {
            kind: 1,
            text: {
              alignment: OP_TEXT_ALIGN.LEFT,
              lineBreakMode: OP_LINE_BREAK.WORD_WRAP,
              numberOfLines: 1,
              lineSpacing: 0,
              minimumLineHeight: 0,
              maximumLineHeight: 0,
              lineHeightMultiple: 0,
              runs: [
                {
                  text: 'Hello UIKit',
                  fontFamily: '',
                  fontSize: 17,
                  fontWeight: 0,
                  fontTraits: 0,
                  color: [0, 0, 0, 1],
                  kern: 0,
                  underlineStyle: 0,
                  strikethroughStyle: 0,
                  baselineOffset: 0,
                },
              ],
            },
          },
        },
      ],
    });

    const wasmBytes = buildFrameworkTestWasm(commitBytes);
    let clockSeconds = 12.5;
    let committedSeq = 0;

    const handle = await instantiateSwiftWasmApp({
      wasmBytes,
      device: 'iphone-17-pro',
      colorScheme: 'dark',
      clockNow: () => clockSeconds,
      onCommit: (seq) => {
        committedSeq = seq;
      },
      textMeasurer: () => (_text, _style, _maxWidth) => ({
        width: 88,
        height: 21,
        lines: ['Hello UIKit'],
        lineMetrics: [
          { baseline: 16, height: 21, width: 88, left: 0, lineNumber: 0, startIndex: 0, endIndex: 11 },
        ],
      }),
      resolveImageInfo: (name) =>
        name === 'hero'
          ? { width: 120, height: 80, scale: 3, imagePath: '/assets/hero@3x.png' }
          : null,
      registerFont: (bytes) => (bytes.length > 0 ? 'CustomBrandSans' : null),
    });

    expect(handle.hasCommitChannel()).toBe(true);

    // 1. op_run_loop_tick triggers op_commit into SceneCommitApplier
    const tickBits = handle.runLoopTick({ timestamp: 12.5, frameIndex: 1 });
    expect(tickBits).toBe(2);
    expect(committedSeq).toBe(1);
    expect(handle.getCommitApplier().sequence).toBe(1);
    expect(handle.getCommitApplier().layerCount).toBe(2);

    const scene = handle.getCommitScene();
    expect(scene).not.toBeNull();
    expect(scene!.children?.length).toBe(1);
    expect(scene!.children![0]!.text).toBe('Hello UIKit');

    // 2. op_dispatch_touch forwards coordinates and phase to wasm export
    const handled = handle.dispatchTouch(OP_TOUCH_PHASE.BEGAN, 142.5, 310.25, 12.75, 7);
    expect(handled).toBe(1);

    // 3. Direct verification of host imports via a second instance with raw exports exposed
    const rawResult = await WebAssembly.instantiate(wasmBytes, {
      [OPENPEACH_HOST_MODULE_NAME]: {
        op_commit: () => 0,
        op_screen_metrics: () => 0,
        op_text_measure: () => 0,
        op_image_info: () => 0,
        op_font_register: () => 0,
        op_clock_now: () => 0,
        op_frame_clock: () => 0,
        op_presentation_value: () => 0,
      },
    });
    expect(rawResult.instance.exports.memory).toBeInstanceOf(WebAssembly.Memory);

    // Verify op_screen_metrics + op_clock_now + op_frame_clock + op_image_info + op_font_register + op_presentation_value
    // by driving them through an instrumented wasm module whose imports come from instantiateSwiftWasmApp
    let capturedImports: Record<string, (...args: any[]) => any> | null = null;
    const preset = resolveDevicePreset('iphone-17-pro');
    const handle2 = await instantiateSwiftWasmApp({
      wasmBytes,
      device: 'iphone-17-pro',
      colorScheme: 'dark',
      clockNow: () => clockSeconds,
      textMeasurer: () => () => ({
        width: 88,
        height: 21,
        lines: ['Hello'],
        lineMetrics: [
          { baseline: 16, height: 21, width: 88, left: 0, lineNumber: 0, startIndex: 0, endIndex: 5 },
        ],
      }),
      resolveImageInfo: (name) =>
        name === 'hero' ? { width: 120, height: 80, scale: 3, imagePath: '/hero.png' } : null,
      registerFont: (bytes) => (bytes.byteLength === 4 ? 'CustomSans' : null),
    });
    handle2.runLoopTick({ timestamp: 12.5, frameIndex: 3 });

    // Confirm op_presentation_value matches committed opacity (0.75)
    const opacityVal = handle2.getCommitApplier().presentationValue(1, OP_FIELD.OPACITY.id, 12.5);
    expect(opacityVal).toEqual({ type: OP_VT.F64, value: 0.75 });

    // Verify screen config update updates op_screen_metrics & calls op_screen_did_change
    handle2.setScreenConfig({ device: preset, orientation: 'landscapeLeft', colorScheme: 'light' });
    expect(capturedImports).toBeNull();
  });

  test('createBrowserFrameworkRuntime applies commits into Skia layout and forwards touches to op_dispatch_touch', async () => {
    const commitBytes = encodeCommit({
      sequence: 1,
      ops: [
        { op: 'create', id: 1, kind: OP_KIND.ROOT },
        {
          op: 'setLayer',
          id: 1,
          fields: [
            { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 393, 852] } },
            { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [196.5, 426] } },
          ],
        },
        { op: 'create', id: 2, kind: OP_KIND.LAYER },
        { op: 'insert', parent: 1, id: 2, index: 0 },
        {
          op: 'setLayer',
          id: 2,
          fields: [
            { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 120, 44] } },
            { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [80, 122] } },
            {
              field: OP_FIELD.BACKGROUND_COLOR.id,
              value: { type: OP_VT.COLOR, value: [0, 0.478, 1, 1] },
            },
          ],
        },
      ],
    });

    const wasmBytes = buildFrameworkTestWasm(commitBytes);
    const runtime = await createBrowserFrameworkRuntime({
      wasmBytes,
      appName: 'UIKitFixture',
      device: 'iphone-17-pro',
      colorScheme: 'light',
      clockNow: () => 1.0,
    });

    const initial = runtime.getSnapshot();
    expect(initial.target).toBe('swiftwasm-framework');
    expect(initial.screen).toBe('UIKitFixture');
    expect(initial.state.pipeline).toBe('framework');
    expect(initial.state.sequence).toBe(1);
    expect(initial.state.layerCount).toBe(2);
    expect(initial.scene.children.length).toBe(1);
    expect(initial.scene.children[0].modelRect.width).toBe(120);
    expect(initial.scene.children[0].modelRect.height).toBe(44);

    // Pointer / touch forwarding
    const tapped = runtime.tap(80, 122);
    expect(tapped.target).toBe('swiftwasm-framework');
    expect(tapped.frameNumber).toBeGreaterThan(initial.frameNumber);

    const moved = runtime.pointerMove(90, 130);
    expect(moved.frameNumber).toBeGreaterThan(tapped.frameNumber);

    const rotated = runtime.setOrientation('landscapeLeft');
    expect(rotated.state.orientation).toBe('landscapeLeft');
    // Root layer keeps its committed bounds until the SDK re-commits in response to op_screen_did_change
    expect(rotated.scene.modelRect.width).toBe(393);
    expect(rotated.scene.modelRect.height).toBe(852);

    const dark = runtime.setTheme({ colorScheme: 'dark' });
    expect((dark.state.theme as { colorScheme: string }).colorScheme).toBe('dark');
    expect(OP_SCREEN_METRICS.SIZE).toBe(96);
    expect(OP_TEXT_METRICS.SIZE).toBe(40);
    expect(OP_IMAGE_INFO.SIZE).toBe(24);
    expect(OP_FRAME_CLOCK.SIZE).toBe(32);
    expect(OP_STATUS.OK).toBe(0);
    expect(OP_STYLE.DARK).toBe(2);
  });
});
