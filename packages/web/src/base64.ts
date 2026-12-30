const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_CODES = new Uint8Array(64);
for (let i = 0; i < 64; i++) BASE64_CODES[i] = BASE64_ALPHABET.charCodeAt(i);
const CHUNK = 0x8000;
const utf8Decoder = typeof TextDecoder === 'function' ? new TextDecoder() : null;

interface NativeBase64Uint8Array extends Uint8Array {
  toBase64(): string;
}

interface NativeBase64Uint8ArrayConstructor {
  fromBase64(text: string): Uint8Array<ArrayBuffer>;
}

const nativeToBase64 =
  typeof (Uint8Array.prototype as Partial<NativeBase64Uint8Array>).toBase64 === 'function'
    ? (Uint8Array.prototype as NativeBase64Uint8Array).toBase64
    : null;

const nativeFromBase64 =
  typeof (Uint8Array as unknown as Partial<NativeBase64Uint8ArrayConstructor>).fromBase64 === 'function'
    ? (Uint8Array as unknown as NativeBase64Uint8ArrayConstructor).fromBase64
    : null;

export function bytesToBase64Fallback(bytes: Uint8Array): string {
  const length = bytes.length;
  if (length === 0) return '';
  const out = new Uint8Array(Math.ceil(length / 3) * 4);
  const fullEnd = length - (length % 3);
  let outIndex = 0;
  for (let i = 0; i < fullEnd; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out[outIndex++] = BASE64_CODES[n >>> 18]!;
    out[outIndex++] = BASE64_CODES[(n >>> 12) & 63]!;
    out[outIndex++] = BASE64_CODES[(n >>> 6) & 63]!;
    out[outIndex++] = BASE64_CODES[n & 63]!;
  }
  const rem = length - fullEnd;
  if (rem === 1) {
    const a = bytes[fullEnd]!;
    out[outIndex++] = BASE64_CODES[a >>> 2]!;
    out[outIndex++] = BASE64_CODES[(a & 3) << 4]!;
    out[outIndex++] = 61;
    out[outIndex++] = 61;
  } else if (rem === 2) {
    const a = bytes[fullEnd]!;
    const b = bytes[fullEnd + 1]!;
    out[outIndex++] = BASE64_CODES[a >>> 2]!;
    out[outIndex++] = BASE64_CODES[((a & 3) << 4) | (b >>> 4)]!;
    out[outIndex++] = BASE64_CODES[(b & 15) << 2]!;
    out[outIndex++] = 61;
  }
  if (utf8Decoder !== null) return utf8Decoder.decode(out);
  let result = '';
  for (let at = 0; at < out.length; at += CHUNK) {
    result += String.fromCharCode(...out.subarray(at, at + CHUNK));
  }
  return result;
}

export function base64ToBytesFallback(text: string): Uint8Array<ArrayBuffer> {
  if (text.length === 0) return new Uint8Array(0);
  const binary = atob(text);
  const length = binary.length;
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  if (nativeToBase64 !== null) return nativeToBase64.call(bytes);
  return bytesToBase64Fallback(bytes);
}

export function base64ToBytes(text: string): Uint8Array<ArrayBuffer> {
  if (text.length === 0) return new Uint8Array(0);
  if (nativeFromBase64 !== null) return nativeFromBase64.call(Uint8Array, text);
  return base64ToBytesFallback(text);
}

export function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  return `data:${mimeType};base64,${bytesToBase64(bytes)}`;
}
