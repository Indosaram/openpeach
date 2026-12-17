#!/usr/bin/env bun
/**
 * Captures the landing page / README showcase media from a running dashboard
 * (`bun packages/cli/src/cli.ts serve --port 4517 --target demo`):
 *   - `docs/assets/simulator-rn-expo.png`, `docs/assets/simulator-swiftui.png` (1440x900 @2x)
 *   - `docs/assets/og-device-landmarks.png` (Landmarks bezel at native size, cropped to `#device-bezel`)
 *   - `docs/assets/openpeach-demo.gif` (1024x576, five captioned beats)
 * The perf HUD stays off: headless capture timings are not representative, so no
 * performance number is baked into published media.
 *
 * Usage: bun scripts/build-showcase-media.ts [dashboardUrl]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dir, '..');
const assetsDir = path.join(repoRoot, 'docs/assets');
const fontsDir = path.join(repoRoot, 'packages/core/assets/fonts');
const dashboardUrl = (process.argv[2] ?? 'http://127.0.0.1:4517/').replace(/\/?$/, '/');
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-showcase-'));

const VIEWPORT = { width: 1440, height: 900 };
const RENDER_SETTLE_MS = 2500;

async function openDashboard(target: string, height = VIEWPORT.height) {
  const view = new Bun.WebView({ width: VIEWPORT.width, height });
  await view.navigate(`${dashboardUrl}?target=${target}`);
  await view.evaluate(`new Promise((resolve, reject) => {
    const started = performance.now();
    (function poll() {
      const st = window.__OPENPEACH_STATE__;
      if (st && st.ready && st.lastRenderedFrame >= 1) return resolve(true);
      if (performance.now() - started > 60000) return reject(new Error('dashboard did not render ${target}'));
      setTimeout(poll, 100);
    })();
  })`);
  await Bun.sleep(RENDER_SETTLE_MS);
  return view;
}

async function clickById(view: Bun.WebView, id: string) {
  await view.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
  await Bun.sleep(RENDER_SETTLE_MS);
}

async function inspectCanvasAt(view: Bun.WebView, fx: number, fy: number) {
  await clickById(view, 'btn-toggle-inspector');
  const [x, y] = (await view.evaluate(`(() => {
    const r = document.getElementById('sim-canvas').getBoundingClientRect();
    return [r.left + r.width * ${fx}, r.top + r.height * ${fy}];
  })()`)) as [number, number];
  await view.click(x, y);
  await Bun.sleep(RENDER_SETTLE_MS);
}

async function shoot(view: Bun.WebView, name: string): Promise<string> {
  const file = path.join(workDir, `${name}.png`);
  await Bun.write(file, await view.screenshot());
  return file;
}

async function magick(...args: string[]) {
  const proc = Bun.spawn(['magick', ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (code !== 0) throw new Error(`magick ${args.join(' ')} failed: ${stderr}`);
}

type Beat = { shot: string; eyebrow: string; title: string; body: string; chips: string[] };

function beatHtml(beat: Beat, index: number, total: number): string {
  const font = (family: string, file: string) =>
    `@font-face{font-family:"${family}";src:url(/fonts/${file}) format("truetype");font-weight:100 900;}`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
${font('Inter', 'Inter-Variable.ttf')}${font('JetBrains Mono', 'JetBrainsMono-Variable.ttf')}
html,body{margin:0;width:1024px;height:576px;overflow:hidden;background:#F5F5F7;font-family:Inter,sans-serif;color:#0E0E10;}
.copy{position:absolute;left:36px;top:36px;bottom:36px;width:250px;display:flex;flex-direction:column;}
.brand{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:600;}
.brand svg{width:22px;height:22px;}
.eyebrow{margin-top:auto;font-family:"JetBrains Mono",monospace;font-size:10px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#C35039;}
h2{margin:10px 0 10px;font-size:26px;line-height:1.1;font-weight:600;letter-spacing:-0.02em;}
p{margin:0 0 16px;font-size:12.5px;line-height:1.5;color:#52525B;}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:auto;}
.chip{font-family:"JetBrains Mono",monospace;font-size:10px;font-weight:500;padding:4px 8px;border-radius:999px;background:#FFFFFF;border:1px solid #E4E4E7;color:#52525B;}
.progress{display:flex;gap:6px;}
.progress i{flex:1;height:3px;border-radius:2px;background:#E4E4E7;}
.progress i.on{background:#C35039;}
.shot{position:absolute;right:24px;top:24px;width:690px;height:528px;border-radius:12px;overflow:hidden;border:1px solid #E4E4E7;
  background:#0E0E10 url(/shot/${path.basename(beat.shot)}) no-repeat center/cover;}
</style></head><body>
<div class="copy">
  <div class="brand"><svg viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="6" fill="#C35039"/><path d="M12 6.5C9.5 6.5 7.5 8.5 7.5 11.2C7.5 14.4 10.1 16.7 12 17.8C13.9 16.7 16.5 14.4 16.5 11.2C16.5 8.5 14.5 6.5 12 6.5Z" fill="#FFFFFF"/><path d="M12 6.5V17.8" stroke="#C35039" stroke-width="1.35" stroke-linecap="round"/></svg>OpenPeach</div>
  <div class="eyebrow">${String(index + 1).padStart(2, '0')} · ${beat.eyebrow}</div>
  <h2>${beat.title}</h2>
  <p>${beat.body}</p>
  <div class="chips">${beat.chips.map((c) => `<span class="chip">${c}</span>`).join('')}</div>
  <div class="progress">${Array.from({ length: total }, (_, i) => `<i class="${i <= index ? 'on' : ''}"></i>`).join('')}</div>
</div>
<div class="shot"></div>
</body></html>`;
}

const server = Bun.serve({
  port: 0,
  fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith('/fonts/')) return new Response(Bun.file(path.join(fontsDir, path.basename(pathname))));
    if (pathname.startsWith('/shot/')) return new Response(Bun.file(path.join(workDir, path.basename(pathname))));
    const match = /^\/beat\/(\d+)$/.exec(pathname);
    if (match) return new Response(beatPages[Number(match[1])], { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    return new Response('not found', { status: 404 });
  },
});
const beatPages: string[] = [];

try {
  const rn = await openDashboard('rn');
  const rnLight = await shoot(rn, 'rn-light');
  await clickById(rn, 'btn-color-scheme');
  const rnDark = await shoot(rn, 'rn-dark');
  await inspectCanvasAt(rn, 0.37, 0.29);
  const rnInspect = await shoot(rn, 'rn-inspect');
  rn.close();
  fs.copyFileSync(rnInspect, path.join(assetsDir, 'simulator-rn-expo.png'));

  const landmarks = await openDashboard('landmarks-wasm');
  const landmarksShot = await shoot(landmarks, 'landmarks');
  landmarks.close();
  fs.copyFileSync(landmarksShot, path.join(assetsDir, 'simulator-swiftui.png'));

  // A taller viewport keeps the device at its native 402x874 size for the share card crop.
  const native = await openDashboard('landmarks-wasm', 1100);
  const bezel = (await native.evaluate(`(() => {
    const r = document.getElementById('device-bezel').getBoundingClientRect();
    return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * devicePixelRatio));
  })()`)) as [number, number, number, number];
  const nativeShot = await shoot(native, 'landmarks-native');
  native.close();
  await magick(nativeShot, '-crop', `${bezel[2]}x${bezel[3]}+${bezel[0]}+${bezel[1]}`, '+repage', path.join(assetsDir, 'og-device-landmarks.png'));

  const share = await openDashboard('demo');
  await clickById(share, 'btn-qr-share');
  const shareShot = await shoot(share, 'share');
  share.close();

  const beats: Beat[] = [
    { shot: rnLight, eyebrow: 'React Native / Expo', title: 'Zero-Xcode Live Simulator', body: 'Unmodified React Native and Expo apps run in the browser, rendered by CanvasKit/Skia.', chips: ['bunx openpeach run', 'Live HMR'] },
    { shot: rnDark, eyebrow: 'Appearance', title: 'Light and Dark, Live', body: 'Switch the simulated app between Light and Dark mode without a reload.', chips: ['useColorScheme()', 'Dynamic Type'] },
    { shot: rnInspect, eyebrow: 'Layout & Telemetry', title: 'SceneTree Inspector', body: 'Click any node to read its frame, padding, style tokens and ancestor path.', chips: ['Box model', 'Hitboxes'] },
    { shot: landmarksShot, eyebrow: 'SwiftUI via SwiftWasm', title: 'Native SwiftUI in the Browser', body: 'Apple sample SwiftUI views compiled with SwiftWasm and drawn by the same compositor.', chips: ['SwiftWasm', 'Skia'] },
    { shot: shareShot, eyebrow: 'Static Share', title: 'One-Link Previews', body: 'Share the running preview by URL or QR code, or export it as a self-contained static bundle.', chips: ['QR share', 'Offline export'] },
  ];

  const frames: string[] = [];
  for (const [i, beat] of beats.entries()) {
    beatPages[i] = beatHtml(beat, i, beats.length);
    await using view = new Bun.WebView({ width: 1024, height: 576 });
    await view.navigate(`http://127.0.0.1:${server.port}/beat/${i}`);
    await view.evaluate('document.fonts.ready');
    await Bun.sleep(300);
    const frame = path.join(workDir, `frame-${i}.png`);
    fs.writeFileSync(frame, await new Bun.Image(await view.screenshot()).resize(1024, 576).png().bytes());
    frames.push(frame);
  }

  const holdCs = 260;
  const frameArgs = frames.flatMap((frame) => ['(', frame, '-set', 'delay', String(holdCs), ')']);
  await magick(...frameArgs, '-loop', '0', '-layers', 'OptimizeFrame', path.join(assetsDir, 'openpeach-demo.gif'));

  console.log('Showcase media written to docs/assets/.');
} finally {
  server.stop(true);
  fs.rmSync(workDir, { recursive: true, force: true });
}
