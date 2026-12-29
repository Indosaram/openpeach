#!/usr/bin/env bun
/**
 * Renders the OpenPeach brand assets published with the landing page (`docs/`):
 *   - `docs/favicon.svg` (follows the light/dark colour scheme), `docs/favicon.ico` (16/32/48)
 *   - `docs/assets/brand/openpeach-mark.svg` (dark) and `openpeach-mark-light.svg` (light)
 *   - `docs/apple-touch-icon.png` (180), `docs/icon-192.png`, `docs/icon-512.png`, `docs/icon-maskable-512.png`
 *   - `docs/site.webmanifest`
 *   - `docs/assets/og-image.png` (1200x630 Open Graph card)
 *   - `docs/assets/social-preview.png` (1280x640, upload under GitHub repo Settings > Social preview)
 *
 * The device shot `docs/assets/og-device-landmarks.png` is a 2x capture of the live dashboard bezel
 * (SwiftUI Landmarks target, perf HUD off) cropped to `#device-bezel`'s measured rect.
 *
 * Colours are the DESIGN.md tokens; the mark is the landing page `.brand-mark`.
 * Icons are drawn onto an exact-size canvas in Bun.WebView (keeps transparency); the cards are
 * screenshotted at 2x and downsampled to the exact pixel size with Bun.Image.
 */

import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dir, '..');
const docsDir = path.join(repoRoot, 'docs');
const fontsDir = path.join(repoRoot, 'packages/core/assets/fonts');

const TOKENS = {
  light: { accent: '#C35039', onAccent: '#FFFFFF', canvas: '#F5F5F7' },
  dark: { accent: '#FF9473', onAccent: '#0E0E10', canvas: '#0E0E10' },
  inkPrimary: '#FFFFFF',
  inkSecondary: '#AAAAAA',
  border: '#232326',
  surfacePanel: '#131313',
} as const;

/**
 * The peach mark (chosen with OpenGestalt, `.gestalt/openpeach-logo/`): an asymmetric peach whose
 * suture (cleft) splits a lit half from a blush half, with a leaf off the stem. 64-unit grid.
 * `MARK_PALETTE` gives the lit/blush tones per scheme; the suture is cut in the surface colour.
 */
const MARK = {
  body: 'M32 15.5C19.5 11.5 8.5 20.5 9.5 35.5C10.5 50.5 21.5 58.5 34 57.5C47 56.5 55.5 46 54.5 33C53.5 19.5 43 12 32 15.5Z',
  blush: 'M32 15.5C22.5 25 22 43 30.5 57.6C31.6 57.7 32.8 57.6 34 57.5C47 56.5 55.5 46 54.5 33C53.5 19.5 43 12 32 15.5Z',
  suture: 'M32 15.5C22.5 25 22 43 30.5 57.6',
  leaf: 'M33 15C35 7.5 42 3.5 51 4.5C49.5 12.5 42 17 33 15Z',
} as const;
/** Union of the body and leaf bounds as measured by SVGGraphicsElement.getBBox() on `MARK` (y 4.348..57.584). */
const MARK_BOUNDS = { top: 4.348, bottom: 57.584 } as const;
/** Suture stroke on the 64 grid; one width for every surface so the cleft reads the same at 16 px and on cards. */
const SUTURE_WIDTH = 3;
const MARK_PALETTE = {
  light: { lit: '#E8795A', blush: TOKENS.light.accent },
  dark: { lit: TOKENS.dark.accent, blush: '#E8694A' },
} as const;

function markShapes(lit: string, blush: string, surface: string): string {
  return `<path d="${MARK.body}" fill="${lit}"/><path d="${MARK.blush}" fill="${blush}"/><path d="${MARK.suture}" fill="none" stroke="${surface}" stroke-width="${SUTURE_WIDTH}" stroke-linecap="round"/><path d="${MARK.leaf}" fill="${blush}"/>`;
}

/** The bare mark for one colour scheme, cut against that scheme's canvas. */
function markSvg(scheme: 'light' | 'dark'): string {
  const p = MARK_PALETTE[scheme];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${markShapes(p.lit, p.blush, TOKENS[scheme].canvas)}</svg>`;
}

/** App-icon tile: the dark mark on an obsidian square; `inset` keeps it inside maskable safe zones. */
function tileSvg(inset: number, radius: number): string {
  const p = MARK_PALETTE.dark;
  const scale = 1 - inset * 2;
  const offset = 32 - 32 * scale;
  // Centre the mark's measured vertical extent (leaf tip to body base) on the tile, not its 64 grid.
  const centerShift = (32 - (MARK_BOUNDS.top + MARK_BOUNDS.bottom) / 2) * scale;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="${radius}" fill="${TOKENS.dark.canvas}"/><g transform="translate(${offset} ${offset + centerShift}) scale(${scale})">${markShapes(p.lit, p.blush, TOKENS.dark.canvas)}</g></svg>`;
}

const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><style>.l{fill:${MARK_PALETTE.light.lit}}.b{fill:${MARK_PALETTE.light.blush}}.s{stroke:${TOKENS.light.canvas}}@media (prefers-color-scheme:dark){.l{fill:${MARK_PALETTE.dark.lit}}.b{fill:${MARK_PALETTE.dark.blush}}.s{stroke:${TOKENS.dark.canvas}}}</style><path class="l" d="${MARK.body}"/><path class="b" d="${MARK.blush}"/><path class="s" d="${MARK.suture}" fill="none" stroke-width="${SUTURE_WIDTH}" stroke-linecap="round"/><path class="b" d="${MARK.leaf}"/></svg>\n`;

const fontFace = (family: string, file: string) =>
  `@font-face{font-family:"${family}";src:url(/fonts/${file}) format("truetype");font-weight:100 900;}`;

function cardHtml(width: number, height: number): string {
  const phoneW = Math.round(width * 0.3);
  const pad = Math.round(height * 0.115);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
${fontFace('Inter', 'Inter-Variable.ttf')}${fontFace('JetBrains Mono', 'JetBrainsMono-Variable.ttf')}
html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:${TOKENS.dark.canvas};}
body{position:relative;font-family:Inter,sans-serif;color:${TOKENS.inkPrimary};
  background-image:radial-gradient(circle at 1px 1px, rgba(255,255,255,0.06) 1px, transparent 0);background-size:24px 24px;}
.copy{position:absolute;left:${pad}px;top:${pad}px;bottom:${pad}px;width:${width - phoneW - pad * 3}px;display:flex;flex-direction:column;}
.brand{display:flex;align-items:center;gap:14px;font-size:30px;font-weight:600;letter-spacing:-0.02em;}
.brand svg{width:44px;height:44px;}
h1{margin:auto 0 22px;font-size:${Math.round(height * 0.098)}px;line-height:1.05;font-weight:600;letter-spacing:-0.032em;text-wrap:balance;}
h1 span{color:${TOKENS.dark.accent};white-space:nowrap;}
p{margin:0 0 30px;font-size:${Math.round(height * 0.037)}px;line-height:1.45;color:${TOKENS.inkSecondary};max-width:30ch;}
.cli{align-self:flex-start;font-family:"JetBrains Mono",monospace;font-size:21px;font-weight:500;padding:12px 18px;border-radius:10px;
  background:${TOKENS.surfacePanel};border:1px solid ${TOKENS.border};}
.cli b{color:${TOKENS.dark.accent};font-weight:500;margin-right:12px;}
.phone{position:absolute;right:${pad}px;top:${pad}px;width:${phoneW}px;height:${height - pad}px;
  background:url(/shot.png) no-repeat top center/100% auto;}
</style></head><body>
<div class="copy">
  <div class="brand">${markSvg('dark')}OpenPeach</div>
  <h1>Run mobile apps in the browser. <span>Zero mobile OS&nbsp;VM.</span></h1>
  <p>Unmodified React Native/Expo and SwiftUI apps, rendered by CanvasKit/Skia.</p>
  <div class="cli"><b>$</b>bunx openpeach run ./your-app</div>
</div>
<div class="phone" role="img" aria-label="OpenPeach simulator running the SwiftUI Landmarks app"></div>
</body></html>`;
}

const pages = new Map<string, string>();
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith('/fonts/')) return new Response(Bun.file(path.join(fontsDir, path.basename(pathname))));
    if (pathname === '/blank') return new Response('<!doctype html><title>icon</title>', { headers: { 'Content-Type': 'text/html' } });
    if (pathname === '/shot.png') return new Response(Bun.file(path.join(docsDir, 'assets/og-device-landmarks.png')));
    const html = pages.get(pathname);
    return html ? new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }) : new Response('not found', { status: 404 });
  },
});

async function renderPng(html: string, width: number, height: number, outPath: string): Promise<void> {
  const key = `/${width}x${height}-${pages.size}.html`;
  pages.set(key, html);
  await using view = new Bun.WebView({ width, height });
  await view.navigate(`http://127.0.0.1:${server.port}${key}`);
  await view.evaluate('document.fonts.ready.then(() => Promise.all([...document.images].map((i) => i.decode())))');
  const shot = await view.screenshot();
  fs.writeFileSync(outPath, await new Bun.Image(shot).resize(width, height).png().bytes());
}

async function renderIcon(svg: string, size: number, outPath?: string): Promise<Uint8Array> {
  await using view = new Bun.WebView({ width: size, height: size });
  await view.navigate(`http://127.0.0.1:${server.port}/blank`);
  const dataUrl = await view.evaluate(`new Promise((resolve, reject) => {
    const img = new Image(${size}, ${size});
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = ${size};
      canvas.getContext('2d').drawImage(img, 0, 0, ${size}, ${size});
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = reject;
    img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(btoa(svg))};
  })`);
  const bytes = Uint8Array.fromBase64(String(dataUrl).slice('data:image/png;base64,'.length));
  if (outPath) fs.writeFileSync(outPath, bytes);
  return bytes;
}

function buildIco(entries: { size: number; png: Uint8Array }[]): Uint8Array {
  const header = 6 + entries.length * 16;
  const total = header + entries.reduce((n, e) => n + e.png.byteLength, 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint16(2, 1, true);
  dv.setUint16(4, entries.length, true);
  let offset = header;
  entries.forEach((e, i) => {
    const at = 6 + i * 16;
    dv.setUint8(at, e.size >= 256 ? 0 : e.size);
    dv.setUint8(at + 1, e.size >= 256 ? 0 : e.size);
    dv.setUint16(at + 4, 1, true);
    dv.setUint16(at + 6, 32, true);
    dv.setUint32(at + 8, e.png.byteLength, true);
    dv.setUint32(at + 12, offset, true);
    out.set(e.png, offset);
    offset += e.png.byteLength;
  });
  return out;
}

try {
  fs.writeFileSync(path.join(docsDir, 'favicon.svg'), faviconSvg);

  fs.mkdirSync(path.join(docsDir, 'assets/brand'), { recursive: true });
  fs.writeFileSync(path.join(docsDir, 'assets/brand/openpeach-mark.svg'), markSvg('dark') + '\n');
  fs.writeFileSync(path.join(docsDir, 'assets/brand/openpeach-mark-light.svg'), markSvg('light') + '\n');

  // Bitmap tab icons sit on light and dark browser chrome alike, so they use the obsidian tile.
  const tabIcon = tileSvg(0.06, 14);
  const icoEntries: { size: number; png: Uint8Array }[] = [];
  for (const size of [16, 32, 48]) {
    icoEntries.push({ size, png: await renderIcon(tabIcon, size) });
  }
  fs.writeFileSync(path.join(docsDir, 'favicon.ico'), buildIco(icoEntries));

  // iOS rounds the touch icon itself, so it is full-bleed.
  await renderIcon(tileSvg(0.1, 0), 180, path.join(docsDir, 'apple-touch-icon.png'));
  await renderIcon(tileSvg(0.08, 14), 192, path.join(docsDir, 'icon-192.png'));
  await renderIcon(tileSvg(0.08, 14), 512, path.join(docsDir, 'icon-512.png'));
  // Maskable icons keep content inside the central 80% safe zone.
  await renderIcon(tileSvg(0.18, 0), 512, path.join(docsDir, 'icon-maskable-512.png'));

  const manifest = {
    name: 'OpenPeach',
    short_name: 'OpenPeach',
    description: 'Run unmodified React Native/Expo and SwiftUI apps in the browser.',
    start_url: './',
    scope: './',
    display: 'standalone',
    background_color: TOKENS.light.canvas,
    theme_color: TOKENS.light.canvas,
    icons: [
      { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
  fs.writeFileSync(path.join(docsDir, 'site.webmanifest'), JSON.stringify(manifest, null, 2) + '\n');

  await renderPng(cardHtml(1200, 630), 1200, 630, path.join(docsDir, 'assets/og-image.png'));
  await renderPng(cardHtml(1280, 640), 1280, 640, path.join(docsDir, 'assets/social-preview.png'));

  console.log('Brand assets written to docs/.');
} finally {
  server.stop(true);
}
