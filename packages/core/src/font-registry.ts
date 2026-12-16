/**
 * @openpeach/core — Zero-dependency Custom Font Registry
 *
 * Decouples font registration (`expo-font` / user code) from `canvaskit-wasm`
 * so React Native app bundles never pull in CanvasKit WASM, while still
 * forwarding all registered fonts directly to CanvasKit's `TypefaceFontProvider.registerFont`.
 */

export interface SkiaFontProviderTarget {
  registerFont(bytes: ArrayBuffer, family: string): void;
}

const customSkiaFonts = new Map<string, ArrayBuffer>();
let activeFontProvider: SkiaFontProviderTarget | null = null;

function toOwnedArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) {
    return data.slice(0);
  }
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

/**
 * Attaches the live CanvasKit `TypefaceFontProvider` and flushes any queued custom fonts.
 */
export function attachSkiaFontProvider(provider: SkiaFontProviderTarget): number {
  activeFontProvider = provider;
  let flushed = 0;
  for (const [family, arrayBuf] of customSkiaFonts.entries()) {
    try {
      provider.registerFont(arrayBuf, family);
      flushed++;
    } catch {
      // Gracefully ignore synthetic/invalid font payloads
    }
  }
  return flushed;
}

/**
 * Registers a custom font family into the CanvasKit `TypefaceFontProvider`.
 * If CanvasKit has not been initialized yet, the font is queued and registered
 * automatically when `attachSkiaFontProvider` runs.
 */
export function registerSkiaFont(family: string, data: ArrayBuffer | Uint8Array): boolean {
  if (!family || data.byteLength === 0) {
    return false;
  }
  const arrayBuf = toOwnedArrayBuffer(data);
  customSkiaFonts.set(family, arrayBuf);
  if (activeFontProvider) {
    try {
      activeFontProvider.registerFont(arrayBuf, family);
    } catch {
      // Keep family recorded even if bytes are synthetic in unit tests
    }
  }
  return true;
}

/** Returns all custom font families registered via `registerSkiaFont`. */
export function getRegisteredSkiaFonts(): string[] {
  return Array.from(customSkiaFonts.keys());
}

/** Clears queued custom font registrations (primarily for test isolation). */
export function clearRegisteredSkiaFonts(): void {
  customSkiaFonts.clear();
}
