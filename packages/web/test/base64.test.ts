import { describe, expect, test } from 'bun:test';
import {
  base64ToBytes,
  base64ToBytesFallback,
  bytesToBase64,
  bytesToBase64Fallback,
  bytesToDataUrl,
} from '../src/base64.ts';

function patternBytes(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = (i * 31 + 17) & 0xff;
  return bytes;
}

describe('base64 encode/decode parity (native + fallback)', () => {
  test.each([0, 1, 2, 3, 4, 255, 256, 65537])('round-trips %i bytes with byte-for-byte parity', (length) => {
    const input = patternBytes(length);
    const expectedB64 = Buffer.from(input).toString('base64');

    const nativeB64 = bytesToBase64(input);
    const fallbackB64 = bytesToBase64Fallback(input);

    expect(nativeB64).toBe(expectedB64);
    expect(fallbackB64).toBe(expectedB64);

    const nativeDecoded = base64ToBytes(nativeB64);
    const fallbackDecoded = base64ToBytesFallback(fallbackB64);

    expect(nativeDecoded).toEqual(input);
    expect(fallbackDecoded).toEqual(input);
    expect(nativeDecoded.buffer instanceof ArrayBuffer).toBe(true);
    expect(fallbackDecoded.buffer instanceof ArrayBuffer).toBe(true);
  });

  test('round-trips all 256 byte values (0x00..0xff)', () => {
    const allBytes = new Uint8Array(256);
    for (let i = 0; i < 256; i++) allBytes[i] = i;

    const nativeB64 = bytesToBase64(allBytes);
    const fallbackB64 = bytesToBase64Fallback(allBytes);

    expect(nativeB64).toBe(fallbackB64);
    expect(nativeB64).toBe(Buffer.from(allBytes).toString('base64'));
    expect(base64ToBytes(nativeB64)).toEqual(allBytes);
    expect(base64ToBytesFallback(fallbackB64)).toEqual(allBytes);
  });

  test('encodes subarrays with non-zero byteOffset and trimmed length', () => {
    const backing = patternBytes(64);
    for (const [offset, length] of [
      [1, 0],
      [3, 1],
      [5, 2],
      [7, 3],
      [9, 17],
      [13, 32],
    ] as const) {
      const view = backing.subarray(offset, offset + length);
      expect(view.byteOffset).toBe(offset);
      const expected = Buffer.from(backing.buffer, offset, length).toString('base64');

      expect(bytesToBase64(view)).toBe(expected);
      expect(bytesToBase64Fallback(view)).toBe(expected);
      expect(base64ToBytes(expected)).toEqual(view);
      expect(base64ToBytesFallback(expected)).toEqual(view);
    }
  });

  test('handles ASCII whitespace and unpadded base64 identically to atob', () => {
    const validCases = [
      '',
      '   \t\n\r\f ',
      'SGVsbG8=',
      'SGVsbG8',
      'SGVs\nbG8\t=\r ',
      'AA==',
      'AA',
      'AB==',
      'AB',
    ];
    for (const input of validCases) {
      const fromNative = base64ToBytes(input);
      const fromFallback = base64ToBytesFallback(input);
      expect(fromNative).toEqual(fromFallback);
    }
  });

  test('throws on invalid base64 inputs on both native and fallback paths', () => {
    const invalidCases = [
      'A',
      'A===',
      'SGVs=',
      'SGVsbG8==',
      'SGVs!G8=',
      'SGVs\u000bG8=',
      'SGVs\u00a0G8=',
      '====',
    ];
    for (const input of invalidCases) {
      expect(() => base64ToBytes(input)).toThrow();
      expect(() => base64ToBytesFallback(input)).toThrow();
    }
  });

  test('bytesToDataUrl prefixes mime type cleanly', () => {
    const bytes = new Uint8Array([72, 101, 108, 108, 111]);
    expect(bytesToDataUrl(bytes, 'text/plain')).toBe('data:text/plain;base64,SGVsbG8=');
    expect(bytesToDataUrl(new Uint8Array(0), 'image/png')).toBe('data:image/png;base64,');
  });

  test('bad condition: 12.6 MB RGBA buffer encode/decode stays fast and byte-exact', () => {
    const size = 12_600_000;
    const rgba = new Uint8Array(size);
    for (let i = 0; i < size; i++) rgba[i] = (i * 131) & 0xff;

    const t0 = performance.now();
    const encoded = bytesToBase64(rgba);
    const decoded = base64ToBytes(encoded);
    const elapsedMs = performance.now() - t0;

    expect(decoded.byteLength).toBe(size);
    expect(decoded[0]).toBe(rgba[0]);
    expect(decoded[size >> 1]).toBe(rgba[size >> 1]);
    expect(decoded[size - 1]).toBe(rgba[size - 1]);
    expect(Buffer.compare(decoded, rgba)).toBe(0);
    // Native path takes ~2-10ms; generous ceiling avoids CI flakiness while catching regressions
    expect(elapsedMs).toBeLessThan(1000);

    // Also verify old-device fallback on a 1 MB slice for byte-exact parity
    const slice = rgba.subarray(0, 1_000_000);
    const fallbackEncoded = bytesToBase64Fallback(slice);
    expect(fallbackEncoded).toBe(bytesToBase64(slice));
    const fallbackDecoded = base64ToBytesFallback(fallbackEncoded);
    expect(Buffer.compare(fallbackDecoded, slice)).toBe(0);
  });
});
