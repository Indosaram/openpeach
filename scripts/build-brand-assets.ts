#!/usr/bin/env bun
/**
 * Renders the OpenPeach brand assets published with the landing page (`docs/`):
 *   - `docs/favicon.svg` (follows the light/dark colour scheme), `docs/favicon.ico` (16/32/48)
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

const PEACH_PATH =
  'M12 6.5C9.5 6.5 7.5 8.5 7.5 11.2C7.5 14.4 10.1 16.7 12 17.8C13.9 16.7 16.5 14.4 16.5 11.2C16.5 8.5 14.5 6.5 12 6.5Z';

function markSvg(accent: string, onAccent: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="6" fill="${accent}"/><path d="${PEACH_PATH}" fill="${onAccent}"/><path d="M12 6.5V17.8" stroke="${accent}" stroke-width="1.35" stroke-linecap="round"/></svg>`;
}

function fullBleedSvg(accent: string, onAccent: string, inset: number): string {
  const scale = 1 - inset * 2;
  const offset = 12 - 12 * scale;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="${accent}"/><g transform="translate(${offset} ${offset}) scale(${scale})"><path d="${PEACH_PATH}" fill="${onAccent}" transform="translate(-6 -6.15) scale(1.5)"/><path d="M12 6.5V17.8" stroke="${accent}" stroke-width="1.35" stroke-linecap="round" transform="translate(-6 -6.15) scale(1.5)"/></g></svg>`;
}

const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><style>.t{fill:${TOKENS.light.accent}}.p{fill:${TOKENS.light.onAccent}}.c{stroke:${TOKENS.light.accent}}@media (prefers-color-scheme:dark){.t{fill:${TOKENS.dark.accent}}.p{fill:${TOKENS.dark.onAccent}}.c{stroke:${TOKENS.dark.accent}}}</style><rect class="t" x="2" y="2" width="20" height="20" rx="6"/><path class="p" d="${PEACH_PATH}"/><path class="c" d="M12 6.5V17.8" stroke-width="1.35" stroke-linecap="round"/></svg>\n`;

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
  <div class="brand">${markSvg(TOKENS.dark.accent, TOKENS.dark.onAccent)}OpenPeach</div>
  <h1>Run mobile apps in the browser. <span>Zero mobile OS&nbsp;VM.</span></h1>
  <p>Unmodified React Native/Expo and SwiftUI apps, rendered by CanvasKit/Skia.</p>
  <div class="cli"><b>$</b>bunx openpeach run ./your-app</div>
</div>
<div class="phone" role="img" aria-label="OpenPeach simulator running the SwiftUI Landmarks app"></div>
</body></html>`;
}

const pages = new Map<string, string>();
const server = Bun.serve({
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

  const lightMark = markSvg(TOKENS.light.accent, TOKENS.light.onAccent);
  const icoEntries: { size: number; png: Uint8Array }[] = [];
  for (const size of [16, 32, 48]) {
    icoEntries.push({ size, png: await renderIcon(lightMark, size) });
  }
  fs.writeFileSync(path.join(docsDir, 'favicon.ico'), buildIco(icoEntries));

  const appIcon = fullBleedSvg(TOKENS.light.accent, TOKENS.light.onAccent, 0.08);
  await renderIcon(appIcon, 180, path.join(docsDir, 'apple-touch-icon.png'));
  await renderIcon(lightMark, 192, path.join(docsDir, 'icon-192.png'));
  await renderIcon(lightMark, 512, path.join(docsDir, 'icon-512.png'));
  // Maskable icons keep content inside the central 80% safe zone.
  await renderIcon(fullBleedSvg(TOKENS.light.accent, TOKENS.light.onAccent, 0.16), 512, path.join(docsDir, 'icon-maskable-512.png'));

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
