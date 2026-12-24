/**
 * @openpeach/platform-cf — Web Crypto helpers (Cloudflare Workers compatible)
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.trim();
  const out = new Uint8Array(new ArrayBuffer(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function randomHex(byteLength: number): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(input));
  return toHex(new Uint8Array(digest));
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return toHex(new Uint8Array(sig));
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la.length !== lb.length || la.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < la.length; i++) {
    diff |= la.charCodeAt(i) ^ lb.charCodeAt(i);
  }
  return diff === 0;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100_000 },
    keyMaterial,
    256
  );
  return `pbkdf2_sha256:100000:${toHex(salt)}:${toHex(new Uint8Array(bits))}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 10_000 || iterations > 500_000) return false;
  const salt = fromHex(parts[2]!);
  const expectedHex = parts[3]!;
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    keyMaterial,
    256
  );
  return timingSafeEqualHex(toHex(new Uint8Array(bits)), expectedHex);
}

async function deriveAesKey(masterKey: string): Promise<CryptoKey> {
  const rawKey = await crypto.subtle.digest('SHA-256', enc.encode(masterKey));
  return crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function encryptJson(payload: unknown, masterKey: string): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const key = await deriveAesKey(masterKey);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    enc.encode(JSON.stringify(payload))
  );
  return `aes256gcm:${toHex(iv)}:${toHex(new Uint8Array(ciphertext))}`;
}

export async function decryptJson<T = Record<string, unknown>>(
  blob: string,
  masterKey: string
): Promise<T> {
  const parts = blob.split(':');
  if (parts.length !== 3 || parts[0] !== 'aes256gcm') {
    throw new Error('Invalid encrypted payload format');
  }
  const iv = fromHex(parts[1]!);
  const data = fromHex(parts[2]!);
  const key = await deriveAesKey(masterKey);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  return JSON.parse(dec.decode(plaintext)) as T;
}

export async function verifyCreemSignature(
  rawBody: string,
  sigHeader: string | null,
  webhookSecret: string
): Promise<boolean> {
  if (!sigHeader || !webhookSecret) return false;
  const sig = sigHeader.trim();
  if (!/^[0-9a-f]{64}$/i.test(sig)) return false;
  const expected = await hmacSha256Hex(webhookSecret, rawBody);
  return timingSafeEqualHex(sig, expected);
}

export async function signCreemPayloadForTest(
  rawBody: string,
  webhookSecret: string
): Promise<string> {
  return hmacSha256Hex(webhookSecret, rawBody);
}

export async function verifyStripeSignature(
  rawBody: string,
  sigHeader: string | null,
  webhookSecret: string,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<boolean> {
  if (!sigHeader || !webhookSecret) return false;
  const parts = sigHeader.split(',').map((s) => s.trim());
  let timestamp = '';
  const signatures: string[] = [];
  for (const part of parts) {
    const [k, v] = part.split('=');
    if (k === 't' && v) timestamp = v;
    if (k === 'v1' && v) signatures.push(v);
  }
  const tsNum = Number(timestamp);
  if (!timestamp || !Number.isFinite(tsNum) || signatures.length === 0) return false;
  if (Math.abs(nowSec - tsNum) > 300) return false;
  const expected = await hmacSha256Hex(webhookSecret, `${timestamp}.${rawBody}`);
  for (const sig of signatures) {
    if (!/^[0-9a-f]{64}$/i.test(sig)) continue;
    if (timingSafeEqualHex(sig, expected)) return true;
  }
  return false;
}
