/**
 * Who may read and change the project through a running Studio.
 *
 * The person's own browser and agents on this machine are trusted by where they connect from.
 * Everyone else (the LAN, a public tunnel, a page using DNS rebinding) can only play the app,
 * unless they send the key that this run of Studio printed.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export type StudioAccess = 'full' | 'play';

export const STUDIO_KEY_HEADER = 'x-openpeach-studio-key';
export const STUDIO_KEY_PARAM = 'key';

const PROXY_HEADERS = ['x-forwarded-for', 'cf-connecting-ip', 'forwarded'];

/** 128 random bits: short enough for the LAN URL to fit the terminal QR code. */
export function createStudioKey(): string {
  return randomBytes(16).toString('base64url');
}

export function withStudioKey(baseUrl: string, key: string): string {
  return `${baseUrl}/?${STUDIO_KEY_PARAM}=${key}`;
}

export function isLoopbackHost(hostname: string): boolean {
  const bare = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/^::ffff:/, '');
  return bare === 'localhost' || bare === '::1' || /^127(\.\d{1,3}){3}$/.test(bare);
}

function parseHost(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function keysMatch(offered: string, key: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(offered), digest(key));
}

export function resolveStudioAccess(request: {
  headers: Headers;
  /** Address of the socket's other end, from the server, never from a header. */
  peerAddress: string | null;
  key: string;
  /** `?key=`, only for the WebSocket: a browser cannot set headers on one. */
  queryKey?: string | null;
}): StudioAccess {
  const { headers, peerAddress, key } = request;
  const offered = headers.get(STUDIO_KEY_HEADER) ?? request.queryKey;
  if (offered && keysMatch(offered, key)) return 'full';

  if (!peerAddress || !isLoopbackHost(peerAddress)) return 'play';
  if (PROXY_HEADERS.some((name) => headers.has(name))) return 'play';
  const host = parseHost(`http://${headers.get('host') ?? ''}`);
  if (!host || !isLoopbackHost(host.hostname)) return 'play';
  const origin = headers.get('origin');
  if (origin !== null && parseHost(origin)?.host !== host.host) return 'play';
  return 'full';
}
