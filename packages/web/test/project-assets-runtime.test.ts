import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { setTextMeasurer, computeLayout, resolveBundledFontsDir, type LayoutNode, type SceneNodeInput } from '../../core/src/index.ts';
import { resolveProjectFont, setProjectFonts, type ProjectManifest } from '../../core/src/project-fonts.ts';
import {
  encodeCommit,
  OP_CONTENT,
  OP_FIELD,
  OP_IMAGE_RENDERING,
  OP_KIND,
  OP_VCMD,
  OP_VT,
} from '../../core/src/scene-commit-format.ts';
import { SceneCommitApplier } from '../../core/src/scene-commit.ts';
import { getCanvasKit } from '../../core/src/skia-renderer.ts';
import { SvgRasterizer } from '../src/svg-rasterizer.ts';

/**
 * The page installs its text measurer once per module, so this file boots an instance of its own and
 * leaves the one other test files import as it was.
 */
const instance = '../src/browser-runtime.ts?project-assets-runtime';
const { createBrowserFrameworkRuntime } = (await import(instance)) as typeof import('../src/browser-runtime.ts');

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
  setTextMeasurer(null);
  setProjectFonts([]);
});

const uleb = (n: number): number[] => (n < 0x80 ? [n] : [(n & 0x7f) | 0x80, ...uleb(n >>> 7)]);
/** Signed LEB128 of a non-negative number. */
const sleb = (n: number): number[] => (n < 0x40 ? [n] : [(n & 0x7f) | 0x80, ...sleb(n >>> 7)]);
const vec = (items: number[][]): number[] => [...uleb(items.length), ...items.flat()];
const section = (id: number, bytes: number[]): number[] => [id, ...uleb(bytes.length), ...bytes];
const str = (s: string): number[] => [...uleb(s.length), ...new TextEncoder().encode(s)];

/** An app whose first tick asks for the image called `name` and commits one layer showing image id 1. */
function imageAppWasm(name: string): Uint8Array {
  const NAME_AT = 0;
  const INFO_AT = 64;
  const COMMIT_AT = 128;
  const commit = encodeCommit({
    sequence: 1,
    ops: [
      { op: 'create', id: 1, kind: OP_KIND.ROOT },
      {
        op: 'setContent',
        id: 1,
        content: { kind: OP_CONTENT.IMAGE, imageId: 1, renderingMode: OP_IMAGE_RENDERING.ORIGINAL, tint: [0, 0, 0, 0] },
      },
    ],
  });
  const i32 = 0x7f;
  const constant = (n: number) => [0x41, ...sleb(n)];
  const tick = [
    0x00,
    ...constant(NAME_AT), ...constant(name.length), ...constant(INFO_AT), 0x10, 0x00, 0x1a,
    ...constant(COMMIT_AT), ...constant(commit.byteLength), 0x10, 0x01, 0x1a,
    ...constant(0), 0x0b,
  ];
  const data = (at: number, bytes: Iterable<number>) => [0x00, ...constant(at), 0x0b, ...vec([...bytes].map((b) => [b]))];
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, vec([[0x60, ...vec([[i32], [i32], [i32]]), 1, i32], [0x60, ...vec([[i32], [i32]]), 1, i32], [0x60, 0, 1, i32]])),
    ...section(2, vec([
      [...str('openpeach_host'), ...str('op_image_info'), 0x00, 0],
      [...str('openpeach_host'), ...str('op_commit'), 0x00, 1],
    ])),
    ...section(3, vec([[2]])),
    ...section(5, vec([[0x00, 2]])),
    ...section(7, vec([[...str('memory'), 0x02, 0], [...str('op_run_loop_tick'), 0x00, 2]])),
    ...section(10, vec([[...uleb(tick.length), ...tick]])),
    ...section(11, vec([data(NAME_AT, new TextEncoder().encode(name)), data(COMMIT_AT, commit)])),
  ]);
}

describe('project assets in the framework runtime', () => {
  test('an image the app looked up by name reaches the scene under the id it got', async () => {
    const imageBase64 = 'data:image/png;base64,AAAA';
    const rt = await createBrowserFrameworkRuntime({
      wasmBytes: imageAppWasm('logo'),
      resolveImageInfo: (name) => (name === 'logo' ? { id: 1, width: 24, height: 24, imageBase64 } : null),
    });
    expect(rt.getSnapshot().scene.imageBase64).toBe(imageBase64);
  });

  test('an image the app hands over as its own data reaches the scene, once its size can be read', async () => {
    const shown = async (name: string) => {
      const rt = await createBrowserFrameworkRuntime({ wasmBytes: imageAppWasm(name) });
      return rt.getSnapshot().scene.imageBase64;
    };
    // The header of a GIF of 2 by 3 pixels (GIF89a, section 18).
    const gif = 'data:image/gif;base64,R0lGODlhAgADAA==';
    expect(await shown(gif)).toBe(gif);
    expect(await shown('data:image/png;base64,AAAA')).toBeUndefined();
  });

  test('the server manifest gives the app its fonts, on every boot', async () => {
    const fontsDir = resolveBundledFontsDir();
    const manifest: ProjectManifest = {
      fonts: [
        {
          family: 'App Sans',
          names: ['App Sans', 'AppSans-Bold'],
          postScriptName: 'AppSans-Bold',
          weight: 700,
          italic: false,
          instances: [],
          lineHeightRatio: 1.25,
          url: '/assets/project/fonts/App.ttf',
        },
      ],
      imageScales: {},
      templateImages: [],
      launchArguments: ['--scene', 'a b'],
    };
    const requested: string[] = [];
    stubGlobals({
      window: globalThis,
      document: {},
      location: { href: 'http://localhost:4173/?--url=ignored' },
      CanvasKitInit: () => getCanvasKit(),
      fetch: async (input: string | URL) => {
        const url = String(input);
        requested.push(url);
        if (url.endsWith('/assets/project/manifest.json')) return Response.json(manifest);
        if (/Inter-Variable\.ttf$|App\.ttf$/.test(url)) return new Response(fs.readFileSync(path.join(fontsDir, 'Inter-Variable.ttf')));
        return new Response(null, { status: 404 });
      },
    });
    const boot = () => createBrowserFrameworkRuntime({ wasmBytes: imageAppWasm('logo') });
    await boot();
    expect(requested).toContain('http://localhost:4173/assets/project/fonts/App.ttf');
    expect(resolveProjectFont('AppSans-Bold', 400)).toEqual({ family: 'AppSans-Bold', weight: 700 });

    requested.length = 0;
    await boot();
    expect(requested).toContain('http://localhost:4173/assets/project/manifest.json');
  });
});

describe('SvgRasterizer', () => {
  const svg = 'data:image/svg+xml;base64,PHN2Zy8+';

  /** A page whose images are `width` by `height`; returns what is drawn, box first. */
  function stubPage(width: number, height: number, decode: () => Promise<void> = async () => {}): number[][] {
    const drawn: number[][] = [];
    class FakeImage {
      src = '';
      naturalWidth = width;
      naturalHeight = height;
      decode = decode;
    }
    stubGlobals({
      Image: FakeImage,
      document: {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext() {
            return { drawImage: (_: unknown, ...box: number[]) => drawn.push([this.width, this.height, ...box]) };
          },
          toDataURL() {
            return `data:image/png;base64,${this.width}x${this.height}`;
          },
        }),
      },
    });
    return drawn;
  }

  const layout = (...children: SceneNodeInput[]): LayoutNode =>
    computeLayout({ type: 'View', children }, { x: 0, y: 0, width: 100, height: 100 });

  test('draws a vector image at the pixels its node covers, placed by its content mode', async () => {
    const drawn = stubPage(24, 12);
    const image = (contentMode: 'fill' | 'contain' | 'cover', width: number, height: number): SceneNodeInput => ({
      type: 'Image',
      imageBase64: svg,
      style: { width, height, contentMode },
    });
    const scene = () => layout(image('fill', 48, 24), image('fill', 10, 40), image('contain', 24, 24), image('cover', 24, 24));
    const rasterizer = new SvgRasterizer();
    await rasterizer.load(svg);
    const first = scene();
    rasterizer.rasterizeScene(first, 3);
    expect(first.children.map((n) => n.imageBase64)).toEqual(
      ['144x72', '30x120', '72x72', '72x72'].map((size) => `data:image/png;base64,${size}`)
    );
    expect(drawn).toEqual([
      [144, 72, 0, 0, 144, 72],
      [30, 120, 0, 0, 30, 120],
      [72, 72, 0, 18, 72, 36],
      [72, 72, -36, 0, 144, 72],
    ]);

    rasterizer.rasterizeScene(scene(), 3);
    expect(drawn.length).toBe(4);
  });

  test('a very wide drawing stretched into a square needs no more pixels than the square', async () => {
    const drawn = stubPage(1000, 1);
    const rasterizer = new SvgRasterizer();
    await rasterizer.load(svg);
    const scene = layout({ type: 'Image', imageBase64: svg, style: { width: 90, height: 90, contentMode: 'fill' } });
    rasterizer.rasterizeScene(scene, 3);
    expect(drawn).toEqual([[270, 270, 0, 0, 270, 270]]);
  });

  test('an image the browser cannot decode is left out instead of failing the boot', async () => {
    stubPage(1, 1, () => Promise.reject(new DOMException('The source image cannot be decoded.', 'EncodingError')));
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await new SvgRasterizer().load(svg);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test('an SVG a canvas draws reaches the compositor as pixels', async () => {
    stubPage(24, 12);
    const applier = new SceneCommitApplier({ resolveImage: () => ({ imageBase64: svg }) });
    applier.applyBytes(
      encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'setLayer', id: 1, fields: [{ field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 100, 100] } }] },
          {
            op: 'setContent',
            id: 1,
            content: {
              kind: OP_CONTENT.CANVAS,
              commands: [
                { op: OP_VCMD.TRANSFORM, matrix: [2, 0, 0, 2, 0, 0] },
                { op: OP_VCMD.DRAW_IMAGE, imageId: 7, rect: [0, 0, 20, 10], renderingMode: OP_IMAGE_RENDERING.ORIGINAL, tint: [0, 0, 0, 0] },
              ],
            },
          },
        ],
      })
    );
    const rasterizer = new SvgRasterizer();
    await rasterizer.load(svg);
    const scene = computeLayout(applier.toSceneInput()!, { x: 0, y: 0, width: 100, height: 100 });
    rasterizer.rasterizeScene(scene, 3);
    // 20x10 pt at 2x and 3 pixels per point is 120x60, drawn at the next doubling of 24x12.
    const image = { type: 'image', imageId: 7, imageBase64: 'data:image/png;base64,192x96' };
    expect(scene.vectorDrawList).toMatchObject({ ops: [{ type: 'group', children: [image] }] });
  });
});
