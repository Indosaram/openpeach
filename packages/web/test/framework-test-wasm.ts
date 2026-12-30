export interface FrameworkTestWasmOptions {
  /** `op_dispatch_touch` traps, like an app that hits a failed precondition. */
  trapOnTouch?: boolean;
}

const encodeU32 = (n: number): number[] => {
  const out: number[] = [];
  let v = n >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return out;
};
const vector = (items: number[][]) => [...encodeU32(items.length), ...items.flat()];
const name = (s: string) => [...encodeU32(s.length), ...new TextEncoder().encode(s)];
const section = (id: number, body: number[]) => [id, ...encodeU32(body.length), ...body];

const I32 = 0x7f;
const F64 = 0x7c;
const funcType = (params: number[], results: number[]) => [0x60, params.length, ...params, results.length, ...results];
const TYPES = [
  funcType([], [I32]), // 0
  funcType([I32, F64, F64, F64, I32], [I32]), // 1
  funcType([I32, I32, I32, F64], [I32]), // 2
  funcType([I32, I32], []), // 3
  funcType([], []), // 4
  funcType([I32], [I32]), // 5
  funcType([I32], []), // 6
];

const END = 0x0b;
const UNREACHABLE = 0x00;
const DROP = 0x1a;
const call = (index: number) => [0x10, index];
const localGet = (index: number) => [0x20, index];
const i32Const = (value: number) => [0x41, value]; // 0..63 only
const f64Load = (offset: number) => [0x2b, 0x03, offset];

/**
 * Minimal Wasm module with the framework entry points, which report to `openpeach_host`:
 * `op_run_loop_tick` returns `test_tick()`, `op_dispatch_touch` and `op_dispatch_key` pass their
 * arguments to `test_touch` and `test_key`, and `op_screen_did_change` reads `op_screen_metrics` and
 * calls `test_screen(0, width, height, safeAreaTop, 0)`. The other entry points do nothing.
 */
export function buildFrameworkTestWasmModule(options: FrameworkTestWasmOptions = {}): Uint8Array<ArrayBuffer> {
  const imports: Array<[string, number]> = [
    ['test_tick', 0],
    ['test_touch', 1],
    ['test_key', 2],
    ['op_screen_metrics', 5],
    ['test_screen', 1],
  ];
  const functions: Array<[string, number, number[]]> = [
    ['op_run_loop_tick', 0, call(0)],
    ['op_dispatch_touch', 1, options.trapOnTouch ? [UNREACHABLE] : [...[0, 1, 2, 3, 4].flatMap(localGet), ...call(1)]],
    ['op_dispatch_key', 2, [...[0, 1, 2, 3].flatMap(localGet), ...call(2)]],
    ['op_insert_text', 3, []],
    ['op_delete_backward', 4, []],
    [
      'op_screen_did_change',
      4,
      [
        ...i32Const(0), ...call(3), DROP,
        // Offsets of OP_SCREEN_METRICS: width 0, height 8, safe area top 40.
        ...i32Const(0), ...[0, 8, 40].flatMap((offset) => [...i32Const(0), ...f64Load(offset)]), ...i32Const(0), ...call(4), DROP,
      ],
    ],
    ['op_alloc', 5, i32Const(32)],
    ['op_free', 6, []],
  ];
  const body = (code: number[]) => [...encodeU32(code.length + 2), 0x00, ...code, END];

  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, vector(TYPES)),
    ...section(2, vector(imports.map(([field, type]) => [...name('openpeach_host'), ...name(field), 0x00, type]))),
    ...section(3, vector(functions.map(([, type]) => [type]))),
    ...section(5, vector([[0x00, 0x01]])),
    ...section(7, vector([
      [...name('memory'), 0x02, 0x00],
      ...functions.map(([field], index) => [...name(field), 0x00, imports.length + index]),
    ])),
    ...section(10, vector(functions.map(([, , code]) => body(code)))),
  ]);
}
