import { describe, expect, test } from 'bun:test';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';

/** (module (import WASI args_sizes_get, args_get) (memory (export "memory") 1) (export both imports)) */
function moduleThatExportsItsArguments(): Uint8Array<ArrayBuffer> {
  const text = (value: string): number[] => [value.length, ...Buffer.from(value)];
  const section = (id: number, ...body: number[]): number[] => [id, body.length, ...body];
  const I32 = 0x7f;
  const wasi = (name: string): number[] => [...text('wasi_snapshot_preview1'), ...text(name), 0, 0];
  return Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, 1, 0x60, 2, I32, I32, 1, I32),
    ...section(2, 2, ...wasi('args_sizes_get'), ...wasi('args_get')),
    ...section(5, 1, 0, 1),
    ...section(7, 3, ...text('memory'), 2, 0, ...text('args_sizes_get'), 0, 0, ...text('args_get'), 0, 1),
  ]);
}

async function readArguments(options: { appName?: string; launchArguments?: string[] }): Promise<string[]> {
  let exports: WebAssembly.Exports | undefined;
  const wasmModule = await WebAssembly.compile(moduleThatExportsItsArguments());
  const instantiate = WebAssembly.instantiate;
  // The runtime hands out no exports, so keep the instance it makes.
  const spy = async (module: WebAssembly.Module, imports: WebAssembly.Imports): Promise<WebAssembly.Instance> => {
    const instance = await instantiate(module, imports);
    ({ exports } = instance);
    return instance;
  };
  Object.assign(WebAssembly, { instantiate: spy });
  try {
    await instantiateSwiftWasmApp({ wasmModule, ...options });
  } finally {
    Object.assign(WebAssembly, { instantiate });
  }
  const { memory, args_sizes_get, args_get } = exports as unknown as {
    memory: WebAssembly.Memory;
    args_sizes_get: (count: number, size: number) => number;
    args_get: (pointers: number, bytes: number) => number;
  };
  const view = new DataView(memory.buffer);
  expect(args_sizes_get(0, 4)).toBe(0);
  const [count, size] = [view.getUint32(0, true), view.getUint32(4, true)];
  const strings = 8 + count * 4;
  new Uint8Array(memory.buffer).fill(0xff, 8);
  expect(args_get(8, strings)).toBe(0);
  const bytes = Buffer.from(memory.buffer);
  const values = Array.from({ length: count }, (_, at) => {
    const start = view.getUint32(8 + at * 4, true);
    return bytes.toString('utf8', start, bytes.indexOf(0, start));
  });
  expect(bytes.indexOf(0xff, strings)).toBe(strings + size);
  return values;
}

describe('launch arguments', () => {
  test('follow the app name unchanged', async () => {
    const launchArguments = ['-AppleLanguages', '(ko)', '', 'caf\u00e9 \ud55c\uad6d\uc5b4 \u{1f351}', '--a b="c"'];
    expect(await readArguments({ appName: 'Tally', launchArguments })).toEqual(['Tally', ...launchArguments]);
    expect(await readArguments({ appName: 'Tally', launchArguments: [] })).toEqual(['Tally']);
  });

  test('are absent by default', async () => {
    expect(await readArguments({ appName: 'Tally' })).toEqual(['openpeach_app.wasm']);
  });
});
