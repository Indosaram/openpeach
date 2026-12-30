/** What the page that `openpeach run` and `studio` serve gets from the server, and offers the runtime in it. */

import type { ProjectManifest } from '../../core/src/project-fonts.ts';
import type { SwiftWasmImageInfoEntry } from '../../core/src/swiftwasm-runtime.ts';

/** What the dev server answers at `/assets/project/manifest.json`. */
export interface ServedProjectManifest extends ProjectManifest {
  /** The app calls a native library that runs next to the dev server. */
  hostsCModules: boolean;
  /** Why part of the project is missing from this manifest, or `null`. */
  problem: string | null;
}

/** Page global holding the token of this server run. Only a page opened on the server's own computer has it. */
export const C_MODULE_TOKEN_GLOBAL = '__OPENPEACH_C_MODULE_TOKEN__';

/**
 * Functions of `packages/web/public/index.html`, whose script is a classic one, so they are globals.
 * Another page may lack them.
 */
interface PageFunctions {
  ensureFrameworkFrameLoop: () => void;
  showHmrErrorBanner: (message: { phase: string; error: string }) => void;
  loadProjectImages: (names: string[]) => Promise<Map<string, SwiftWasmImageInfoEntry>>;
  resolveStaticAssetUrl: (path: string) => string;
  resolveStaticBaseHref: () => string;
}

function pageFunction<Name extends keyof PageFunctions>(name: Name): PageFunctions[Name] | undefined {
  return (globalThis as Partial<PageFunctions>)[name];
}

/** The page stops its loop when a tick needs no other; this starts it again. */
export function requestPageFrame(): void {
  pageFunction('ensureFrameworkFrameLoop')?.();
}

export function showPageProblem(error: string): void {
  console.warn(`[openpeach] ${error}`);
  pageFunction('showHmrErrorBanner')?.({ phase: 'resolve', error });
}

/** The canvas of the page the app is drawn on; `null` on another page. */
export function pageCanvas(): HTMLCanvasElement | null {
  if (typeof HTMLCanvasElement === 'undefined') return null;
  const canvas = document.getElementById('sim-canvas');
  return canvas instanceof HTMLCanvasElement ? canvas : null;
}

/** How the device in the page is held; `undefined` on another page. */
export function pageOrientation(): 'portrait' | 'landscape' | undefined {
  const { __OPENPEACH_STATE__: state } = globalThis as { __OPENPEACH_STATE__?: { orientation?: unknown } };
  const held = state?.orientation;
  return held === 'portrait' || held === 'landscape' ? held : undefined;
}

/** How the page starts its compositor worker. */
export interface PageCompositor {
  url: string;
  baseUrl: string;
  assets?: unknown;
}

interface StaticConfig {
  mode?: string;
  compositorWorkerUrl?: string;
  assets?: unknown;
}

export function pageCompositor(): PageCompositor {
  const config = (globalThis as { __OPENPEACH_STATIC_CONFIG__?: StaticConfig }).__OPENPEACH_STATIC_CONFIG__;
  const [asset, base] = [pageFunction('resolveStaticAssetUrl'), pageFunction('resolveStaticBaseHref')];
  if (config?.mode !== 'static' || !asset || !base) return { url: '/compositor-worker.js', baseUrl: `${location.origin}/` };
  return { url: asset(config.compositorWorkerUrl || 'compositor-worker.js'), baseUrl: base(), assets: config.assets };
}

/** The answer of compositor-worker.js to `capture_png`. */
interface CaptureResult {
  type: 'capture_png_result';
  requestId: string;
  ok: boolean;
  blob?: Blob;
  pngBytes?: Uint8Array<ArrayBuffer>;
  error?: string;
}
type CaptureHandler = (result: CaptureResult) => void;

function captured({ ok, blob, pngBytes, error }: CaptureResult): Blob {
  if (ok && blob) return blob;
  if (ok && pngBytes) return new Blob([pngBytes], { type: 'image/png' });
  throw new Error(error ?? 'the compositor returned no picture');
}

/** What a compositor worker of our own shows, as PNG. */
export function captureCompositor(worker: Worker): Promise<Blob> {
  const requestId = crypto.getRandomValues(new Uint32Array(2)).join('-');
  return new Promise((resolve, reject) => {
    const onMessage = ({ data }: MessageEvent<CaptureResult>) => {
      if (data.type !== 'capture_png_result' || data.requestId !== requestId) return;
      worker.removeEventListener('message', onMessage);
      try {
        resolve(captured(data));
      } catch (error) {
        reject(error);
      }
    };
    worker.addEventListener('message', onMessage);
    worker.postMessage({ type: 'capture_png', requestId, frameNumber: 0 });
  });
}

const CAPTURE_HANDLER = '__OPENPEACH_ON_CAPTURE_RESULT__';

/**
 * Lets `change` finish every picture the page's compositor takes before the page gets it. The page
 * swaps its handler for each capture and puts the one it read back, hence a property that knows the
 * page's own function behind each one it gave out. Returns how to stop.
 */
export function onCapture(change: (picture: Blob) => Promise<Blob>): () => void {
  const page = globalThis as { [CAPTURE_HANDLER]?: CaptureHandler };
  let current = page[CAPTURE_HANDLER];
  const given = new WeakMap<CaptureHandler, CaptureHandler>();
  const own = new WeakMap<CaptureHandler, CaptureHandler>();
  const changed = new WeakSet<CaptureResult>();
  const wrap = (handler: CaptureHandler): CaptureHandler => {
    const known = given.get(handler);
    if (known) return known;
    const wrapped: CaptureHandler = (result) => {
      if (!result.ok || changed.has(result)) return handler(result);
      const { type, requestId } = result;
      void change(captured(result))
        .then(
          (blob): CaptureResult => ({ type, requestId, ok: true, blob }),
          (error: unknown): CaptureResult => {
            console.error('[openpeach] a capture could not include the web views', error);
            return { type, requestId, ok: false, error: String(error) };
          }
        )
        .then((next) => {
          changed.add(next);
          handler(next);
        });
    };
    given.set(handler, wrapped);
    own.set(wrapped, handler);
    return wrapped;
  };
  Object.defineProperty(page, CAPTURE_HANDLER, {
    configurable: true,
    get: () => current && wrap(current),
    set: (handler?: CaptureHandler) => void (current = handler && (own.get(handler) ?? handler)),
  });
  return () => void Object.defineProperty(page, CAPTURE_HANDLER, { configurable: true, writable: true, value: current });
}

/** Loads catalog images for the app and the compositor, numbered from 1 again; `null` on another page. */
export async function loadPageImages(names: string[]): Promise<Map<string, SwiftWasmImageInfoEntry> | null> {
  return (await pageFunction('loadProjectImages')?.(names)) ?? null;
}
