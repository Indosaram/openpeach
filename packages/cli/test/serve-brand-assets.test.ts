import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const DOCS_DIR = path.join(REPO_ROOT, 'docs');

const BRAND_ASSETS: Array<[route: string, contentType: string]> = [
  ['/favicon.ico', 'image/x-icon'],
  ['/favicon.svg', 'image/svg+xml'],
  ['/apple-touch-icon.png', 'image/png'],
  ['/site.webmanifest', 'application/manifest+json'],
  ['/icon-192.png', 'image/png'],
  ['/icon-512.png', 'image/png'],
  ['/icon-maskable-512.png', 'image/png'],
];

let serverProc: ReturnType<typeof Bun.spawn> | null = null;
let origin = '';

/**
 * Resolves with the origin once `serve` logs its listening line (port 0 = OS-assigned), then keeps
 * draining stdout so the server never blocks on a full pipe.
 */
function readListeningOrigin(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Promise((resolve, reject) => {
    const decoder = new TextDecoder();
    let log = '';
    let found = false;
    (async () => {
      const reader = stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (found) continue;
        log += decoder.decode(value, { stream: true });
        const match = log.match(/listening on (127\.0\.0\.1:\d+)/);
        if (match) {
          found = true;
          resolve(`http://${match[1]}`);
        }
      }
      if (!found) reject(new Error(`serve exited before listening:\n${log}`));
    })().catch(reject);
  });
}

function metaContent(html: string, attr: 'property' | 'name', key: string): string | null {
  const match = html.match(new RegExp(`<meta ${attr}="${key.replace(/[.:]/g, '\\$&')}" content="([^"]*)"`));
  return match ? match[1] : null;
}

/** Width and height from a PNG's IHDR chunk. */
function pngSize(file: string): { width: number; height: number } {
  const bytes = fs.readFileSync(file);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

beforeAll(async () => {
  serverProc = Bun.spawn([process.execPath, CLI_ENTRY, 'serve', '--port', '0'], {
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'inherit',
  });
  origin = await readListeningOrigin(serverProc.stdout as ReadableStream<Uint8Array>);
});

afterAll(async () => {
  serverProc?.kill();
  await serverProc?.exited;
});

describe('openpeach serve: brand assets and share metadata', () => {
  for (const [route, contentType] of BRAND_ASSETS) {
    test(`GET ${route} serves docs${route} as ${contentType}`, async () => {
      const res = await fetch(`${origin}${route}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe(contentType);
      const body = new Uint8Array(await res.arrayBuffer());
      expect(Buffer.from(body).equals(fs.readFileSync(path.join(DOCS_DIR, route)))).toBe(true);
    });
  }

  test('brand routes stay inside docs/ and only match the brand file names', async () => {
    for (const route of ['/icon-..%2F..%2Fpackage.json', '/icon-../x.png', '/favicon.png', '/site.webmanifest.bak']) {
      const res = await fetch(`${origin}${route}`);
      expect(res.status).toBe(404);
    }
  });

  test('every icon the manifest lists resolves against the manifest URL', async () => {
    const manifestUrl = `${origin}/site.webmanifest`;
    const manifest = (await (await fetch(manifestUrl)).json()) as { icons: Array<{ src: string; sizes: string }> };
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) {
      const res = await fetch(new URL(icon.src, manifestUrl));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      const [w, h] = icon.sizes.split('x').map(Number);
      const bytes = Buffer.from(await res.arrayBuffer());
      expect({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }).toEqual({ width: w, height: h });
    }
  });

  test('the dashboard head links the served icons and manifest', async () => {
    const html = await (await fetch(`${origin}/`)).text();
    const links = [...html.matchAll(/<link rel="(icon|apple-touch-icon|manifest)" href="([^"]+)"([^>]*)>/g)];
    const resolved = links.map(([, rel, href, rest]) => [rel, new URL(href, `${origin}/`).pathname, rest.trim()]);
    expect(resolved).toEqual([
      ['icon', '/favicon.ico', 'sizes="32x32" /'],
      ['icon', '/favicon.svg', 'type="image/svg+xml" /'],
      ['apple-touch-icon', '/apple-touch-icon.png', '/'],
      ['manifest', '/site.webmanifest', '/'],
    ]);
    expect(html).not.toContain('rel="icon" type="image/svg+xml" href="data:');
  });

  test('og:url is injected from the request origin and og/twitter image tags match docs/ and the real PNG', async () => {
    const html = await (await fetch(`${origin}/`)).text();
    expect(metaContent(html, 'property', 'og:url')).toBe(`${origin}/`);

    const landing = fs.readFileSync(path.join(DOCS_DIR, 'index.html'), 'utf8');
    const imageUrl = metaContent(landing, 'property', 'og:image');
    expect(imageUrl).toStartWith('https://');
    expect(metaContent(html, 'property', 'og:image')).toBe(imageUrl);
    expect(metaContent(html, 'name', 'twitter:image')).toBe(imageUrl);
    expect(metaContent(html, 'property', 'og:image:type')).toBe('image/png');

    const pngPath = path.join(DOCS_DIR, new URL(imageUrl!).pathname.replace(/^\/openpeach\//, ''));
    const { width, height } = pngSize(pngPath);
    expect(metaContent(html, 'property', 'og:image:width')).toBe(String(width));
    expect(metaContent(html, 'property', 'og:image:height')).toBe(String(height));

    const alt = metaContent(landing, 'property', 'og:image:alt');
    expect(alt).toBeTruthy();
    expect(metaContent(html, 'property', 'og:image:alt')).toBe(alt);
    expect(metaContent(html, 'name', 'twitter:card')).toBe('summary_large_image');
  });
});
