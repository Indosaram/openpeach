import { afterEach, describe, expect, test } from 'bun:test';
import type { SceneNodeInput } from '../../core/src/scene.ts';
import { createBrowserFrameworkRuntime } from '../src/browser-runtime.ts';
import type { ServedProjectManifest } from '../src/served-page.ts';

const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

function stubGlobals(values: Record<string, unknown>) {
  for (const [key, value] of Object.entries(values)) {
    if (!savedGlobals.has(key)) savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
}

afterEach(() => {
  for (const [key, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  savedGlobals.clear();
});

const str = (s: string): number[] => [s.length, ...new TextEncoder().encode(s)];
const section = (id: number, bytes: number[]): number[] => [id, bytes.length, ...bytes];

/** An app whose tick looks up the image "added" and reports the answer, its id, through `test_id`. */
const appWasm = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  ...section(1, [3, 0x60, 3, 0x7f, 0x7f, 0x7f, 1, 0x7f, 0x60, 1, 0x7f, 0, 0x60, 0, 1, 0x7f]),
  ...section(2, [2, ...str('openpeach_host'), ...str('op_image_info'), 0, 0, ...str('openpeach_host'), ...str('test_id'), 0, 1]),
  ...section(3, [1, 2]),
  ...section(5, [1, 0, 1]),
  ...section(7, [2, ...str('memory'), 2, 0, ...str('op_run_loop_tick'), 0, 2]),
  // test_id(op_image_info(0, 5, 32)); return 0
  ...section(10, [1, 14, 0, 0x41, 0, 0x41, 5, 0x41, 32, 0x10, 0, 0x10, 1, 0x41, 0, 0x0b]),
  ...section(11, [1, 0, 0x41, 0, 0x0b, ...str('added')]),
]);

function servePage(manifest: Partial<ServedProjectManifest>, functions: Record<string, unknown>) {
  const served: ServedProjectManifest = {
    fonts: [], imageScales: {}, templateImages: [], launchArguments: [], hostsCModules: false, problem: null, ...manifest,
  };
  stubGlobals({
    window: globalThis,
    document: {},
    location: { href: 'http://127.0.0.1:4173/' },
    fetch: async (input: string | URL) =>
      String(input).endsWith('/assets/project/manifest.json') ? Response.json(served) : new Response(null, { status: 404 }),
    ...functions,
  });
}

describe('the page the dev server serves', () => {
  test('loads images added after it listed them', async () => {
    const image = (id: number) => ({ id, width: 24, height: 12, imageBase64: 'data:image/png;base64,AAAA' });
    const asked: string[][] = [];
    servePage(
      { imageScales: { added: 1, first: 1 } },
      {
        loadProjectImages: async (names: string[]) => {
          asked.push(names);
          return new Map(names.map((name, index) => [name, image(index + 7)]));
        },
      }
    );
    const ids: number[] = [];
    const boot = (known: string[]) =>
      createBrowserFrameworkRuntime({
        wasmBytes: appWasm,
        resolveImageInfo: (name) => (known.includes(name) ? image(1) : null),
        hostImports: { test_id: (id: number) => void ids.push(id) },
      });
    await boot(['first']);
    expect(asked).toEqual([['added', 'first']]);
    expect(ids).toEqual([7]);

    await boot(['added', 'first']);
    expect(asked).toHaveLength(1);
    expect(ids).toEqual([7, 1]);
  });

  test('shows what is missing from the project, and the app starts all the same', async () => {
    const shown: Array<{ error: string }> = [];
    servePage({ problem: 'no fonts today' }, { showHmrErrorBanner: (message: { error: string }) => shown.push(message) });
    let ticks = 0;
    const rt = await createBrowserFrameworkRuntime({ wasmBytes: appWasm, hostImports: { test_id: () => void ticks++ } });
    expect(shown.map(({ error }) => error)).toEqual(['no fonts today']);
    expect(ticks).toBe(1);
    expect((rt.getSnapshot().scene as SceneNodeInput).type).toBeString();
  });
});
