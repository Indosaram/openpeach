import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  createSkiaTextMeasurer,
  getTextMeasurer,
  resolveBundledFontsDir,
  setTextMeasurer,
} from '../../core/src/index.ts';
import { getCanvasKit } from '../../core/src/skia-renderer.ts';
import { createBrowserC1ShowcaseRuntime } from '../src/browser-runtime.ts';

const BROWSER_GLOBALS = ['window', 'document', 'location', 'CanvasKitInit', 'fetch'] as const;
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

function stubBrowserGlobals(fetchFn: (url: string) => Promise<Response>) {
  for (const key of BROWSER_GLOBALS) savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  const define = (key: string, value: unknown) =>
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  define('window', globalThis);
  define('document', {});
  define('location', { href: 'http://localhost:4173/' });
  define('CanvasKitInit', () => getCanvasKit());
  define('fetch', (input: string | URL) => fetchFn(String(input)));
}

beforeEach(() => {
  setTextMeasurer(null);
});

afterEach(() => {
  for (const [key, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as any)[key];
  }
  savedGlobals.clear();
  setTextMeasurer(null);
});

function collectTextNodes(node: any, out: any[] = []): any[] {
  if (node.type === 'Text' && typeof node.text === 'string' && node.text.length > 0) out.push(node);
  for (const child of node.children ?? []) collectTextNodes(child, out);
  return out;
}

describe('browser runtime installs the CanvasKit text measurer before layout', () => {
  test('createBrowserC1ShowcaseRuntime lays out Text with Skia paragraphs shaped by the compositor fonts', async () => {
    const interBytes = fs.readFileSync(path.join(resolveBundledFontsDir(), 'Inter-Variable.ttf'));
    const monoBytes = fs.readFileSync(path.join(resolveBundledFontsDir(), 'JetBrainsMono-Variable.ttf'));
    const requested: string[] = [];
    stubBrowserGlobals(async (url) => {
      requested.push(url);
      if (url === 'http://localhost:4173/fonts/Inter-Variable.ttf') return new Response(interBytes);
      if (url === 'http://localhost:4173/fonts/JetBrainsMono-Variable.ttf') return new Response(monoBytes);
      return new Response(null, { status: 404 });
    });

    expect(getTextMeasurer()).toBeNull();
    const rt = await createBrowserC1ShowcaseRuntime({ width: 402, height: 874 });
    expect(getTextMeasurer()).not.toBeNull();
    expect(requested).toContain('http://localhost:4173/fonts/Inter-Variable.ttf');

    const ck = await getCanvasKit();
    const provider = ck.TypefaceFontProvider.Make();
    try {
      const interBuffer = interBytes.buffer.slice(interBytes.byteOffset, interBytes.byteOffset + interBytes.byteLength);
      for (const family of ['SF Pro', 'SF Pro Text', 'SF Pro Display', 'Inter', 'sans-serif']) {
        provider.registerFont(interBuffer, family);
      }
      const reference = createSkiaTextMeasurer(ck, provider);

      const intrinsicTextNodes = collectTextNodes(rt.render().scene).filter((node) => {
        if (node.style?.width != null) return false;
        const ref = reference(node.text, node.style ?? {}, Infinity)!;
        // Skip nodes constrained/wrapped by a narrower parent container
        return node.modelRect.height <= Math.round(ref.height * 100) / 100 + 0.02;
      });
      expect(intrinsicTextNodes.length).toBeGreaterThan(3);
      for (const node of intrinsicTextNodes.slice(0, 8)) {
        const expectedW = Math.round(reference(node.text, node.style ?? {}, Infinity)!.width * 100) / 100;
        expect(node.modelRect.width).toBe(expectedW);
      }
    } finally {
      provider.delete();
    }
  });
});
