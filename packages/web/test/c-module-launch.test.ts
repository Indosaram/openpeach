import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { C_FRAME, C_MODULE_INTERFACE_SECTION, CFrameWriter, type CModuleInterface } from '../../core/src/c-module-interface.ts';
import type { LayoutNode } from '../../core/src/index.ts';
import { OP_TICK } from '../../core/src/scene-commit-format.ts';
import { createBrowserFrameworkRuntime } from '../src/browser-runtime.ts';
import { cModuleEndpoint } from '../src/c-module-launch.ts';
import { C_MODULE_TOKEN_GLOBAL, type ServedProjectManifest } from '../src/served-page.ts';

const TOKEN = 'a-token';
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

function stubGlobals(values: Record<string, unknown>) {
  for (const [key, value] of Object.entries(values)) {
    if (!savedGlobals.has(key)) savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
}

const str = (s: string): number[] => [s.length, ...new TextEncoder().encode(s)];
const section = (id: number, bytes: number[]): number[] => {
  const size = bytes.length;
  return [id, ...(size < 0x80 ? [size] : [(size & 0x7f) | 0x80, size >>> 7]), ...bytes];
};

/** An app whose tick and whose C callback are `test_tick` and `test_heard`; the callback is entry 0 of its table. */
function appWasm(): Uint8Array {
  const cInterface: CModuleInterface = { functions: [], callbacks: [{ params: [], result: { kind: 'void' } }], records: [] };
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, [2, 0x60, 0, 1, 0x7f, 0x60, 0, 0]),
    ...section(2, [2, ...str('openpeach_host'), ...str('test_tick'), 0, 0, ...str('openpeach_host'), ...str('test_heard'), 0, 1]),
    ...section(4, [1, 0x70, 0, 1]),
    ...section(5, [1, 0, 1]),
    ...section(7, [3, ...str('memory'), 2, 0, ...str('op_run_loop_tick'), 0, 0, ...str('__indirect_function_table'), 1, 0]),
    ...section(9, [1, 0, 0x41, 0, 0x0b, 1, 1]),
    ...section(0, [...str(C_MODULE_INTERFACE_SECTION), ...new TextEncoder().encode(JSON.stringify(cInterface))]),
  ]);
}

function framed(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + bytes.length);
  new DataView(out.buffer).setBigUint64(0, BigInt(bytes.length), true);
  out.set(bytes, 8);
  return out;
}

const texts = (node: LayoutNode): string[] => [...(node.text ? [node.text] : []), ...(node.children ?? []).flatMap(texts)];

let library: ReadableStreamDefaultController<Uint8Array>;
let requests: string[];
let answerOpen: () => Response;

beforeEach(() => {
  requests = [];
  answerOpen = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          library = controller;
          controller.enqueue(framed(new TextEncoder().encode(JSON.stringify({ launch: 'one', homeDirectory: '/home' }))));
        },
      })
    );
  const manifest: ServedProjectManifest = {
    fonts: [],
    imageScales: {},
    templateImages: [],
    launchArguments: [],
    hostsCModules: true,
    problem: null,
  };
  stubGlobals({
    window: globalThis,
    // Enough of a page to read the manifest; without CanvasKit, text keeps its estimated size.
    document: {},
    location: { href: 'http://127.0.0.1:4173/' },
    [C_MODULE_TOKEN_GLOBAL]: TOKEN,
    fetch: async (input: string | URL) => {
      const url = String(input);
      requests.push(url);
      if (url.endsWith('/assets/project/manifest.json')) return Response.json(manifest);
      if (url.endsWith('/open')) return answerOpen();
      return new Response(null, { status: 404 });
    },
  });
});

afterEach(() => {
  for (const [key, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  savedGlobals.clear();
});

describe('an app whose native library runs next to the dev server', () => {
  test('goes idle, and a callback from the library starts the page loop again', async () => {
    const started = Promise.withResolvers<void>();
    stubGlobals({ ensureFrameworkFrameLoop: () => started.resolve() });
    let ticks = 0;
    let heard = 0;
    const rt = await createBrowserFrameworkRuntime({
      wasmBytes: appWasm(),
      hostImports: { test_tick: () => (ticks++, OP_TICK.COMMITTED), test_heard: () => void heard++ },
    });
    expect(requests).toContain(`${cModuleEndpoint(TOKEN)}/open`);
    expect(rt.needsFrame()).toBe(false);
    expect(rt.tick(1).needsFrame).toBe(false);

    const ticksBefore = ticks;
    const posted = new CFrameWriter();
    posted.integer(C_FRAME.posted);
    posted.integer(0);
    posted.integer(0);
    library.enqueue(framed(posted.finish()));
    await started.promise;
    expect([heard, ticks]).toEqual([1, ticksBefore]);
    expect(rt.needsFrame()).toBe(true);

    expect(rt.tick(2).needsFrame).toBe(false);
    expect(rt.needsFrame()).toBe(false);
    library.close();
  });

  test('says where it runs, instead of starting, on a page without the token', async () => {
    Reflect.deleteProperty(globalThis, C_MODULE_TOKEN_GLOBAL);
    let ticks = 0;
    const rt = await createBrowserFrameworkRuntime({
      wasmBytes: appWasm(),
      hostImports: { test_tick: () => ticks++, test_heard: () => {} },
    });
    expect(texts(rt.getSnapshot().scene)).toEqual([expect.stringContaining('only on the computer that runs OpenPeach')]);
    expect(rt.pointerDown(10, 10).needsFrame).toBe(false);
    expect(ticks).toBe(0);
    expect(requests.filter((url) => url.includes('/api/c-modules'))).toEqual([]);
  });

  test('shows why the server refused', async () => {
    answerOpen = () => new Response('Reload it.', { status: 403 });
    const rt = await createBrowserFrameworkRuntime({
      wasmBytes: appWasm(),
      hostImports: { test_tick: () => 0, test_heard: () => {} },
    });
    expect(texts(rt.getSnapshot().scene)).toEqual([expect.stringContaining('403: Reload it.')]);
  });
});
