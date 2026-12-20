#!/usr/bin/env bun
/**
 * OpenPeach 4-Framework Real-World Static Preview Compatibility & Benchmark Suite
 *
 * Builds unmodified external open-source apps (RN/Expo, SwiftUI, Capacitor, Flutter)
 * via `openpeach build`, mounts each static export under `/previews/<id>/`, boots
 * Headless Chrome via CDP, measures build time / bundle size / First Meaningful Frame (FMF),
 * crawls interactive controls/tabs, and writes:
 *   - benchmarks/preview-scoreboard.json
 *   - benchmarks/PREVIEW_SCOREBOARD.md
 *
 * Usage:
 *   bun run bench:preview [--framework=react-native,swiftui,capacitor,flutter]
 *                         [--app=id1,id2] [--include-heldout] [--merge]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { resolvePackageRoot } from '../packages/core/src/package-paths.ts';

export type BenchFramework = 'react-native' | 'swiftui' | 'capacitor' | 'flutter';

interface ManifestApp {
  id: string;
  name: string;
  tier?: string;
  platform: string;
  framework: BenchFramework;
  repoUrl?: string;
  commitSha?: string;
  appDir: string;
  license?: string;
  buildEnv?: Record<string, string>;
  sourceManifest: 'core' | 'web-frameworks' | 'heldout';
}

export interface AppBenchmarkResult {
  id: string;
  name: string;
  framework: BenchFramework;
  platform: string;
  sourceManifest: 'core' | 'web-frameworks' | 'heldout';
  repoUrl?: string;
  commitSha?: string;
  license?: string;
  status: 'PASS' | 'BUILD_FAIL' | 'RUNTIME_FAIL';
  buildOk: boolean;
  buildMs: number;
  fileCount: number;
  totalBytes: number;
  gzipBytes: number;
  fmfMs: number | null;
  pagesVisited: number;
  exceptions: string[];
  consoleErrors: string[];
  local404s: string[];
  sample: string;
  failureReason?: string;
  measuredAt: string;
}

interface ScoreboardReport {
  schemaVersion: 1;
  generatedAt: string;
  summary: {
    totalApps: number;
    passedApps: number;
    passRatePct: number;
    byFramework: Record<
      BenchFramework,
      {
        total: number;
        passed: number;
        passRatePct: number;
        medianBuildMs: number | null;
        medianFmfMs: number | null;
        medianGzipKb: number | null;
      }
    >;
  };
  results: AppBenchmarkResult[];
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
};

function findChromeBinary(): string {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    Bun.which('google-chrome'),
    Bun.which('chromium'),
  ].filter((v): v is string => Boolean(v));
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error('Headless Chrome binary not found. Set CHROME_BIN or install Google Chrome.');
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1] + sorted[mid]) / 2) : Math.round(sorted[mid]);
}

function measureDirSizes(dir: string): { fileCount: number; totalBytes: number; gzipBytes: number } {
  let fileCount = 0;
  let totalBytes = 0;
  let gzipBytes = 0;
  const walk = (cur: string) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        fileCount += 1;
        const buf = fs.readFileSync(full);
        totalBytes += buf.byteLength;
        const ext = path.extname(entry.name).toLowerCase();
        if (['.js', '.mjs', '.css', '.html', '.wasm', '.json', '.svg', '.ttf', '.otf', '.xml', '.txt'].includes(ext)) {
          gzipBytes += zlib.gzipSync(buf, { level: 6 }).byteLength;
        } else {
          gzipBytes += buf.byteLength;
        }
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return { fileCount, totalBytes, gzipBytes };
}

class CdpClient {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private handlers = new Map<string, Array<(params: any) => void>>();

  constructor(private ws: WebSocket) {
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else entry.resolve(msg.result);
        }
      } else if (msg.method) {
        for (const fn of this.handlers.get(msg.method) ?? []) fn(msg.params);
      }
    };
  }

  on(method: string, fn: (params: any) => void): void {
    const list = this.handlers.get(method) ?? [];
    list.push(fn);
    this.handlers.set(method, list);
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 12000): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression: string): Promise<any> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'Runtime.evaluate exception');
    }
    return res?.result?.value;
  }
}

async function verifyInHeadlessChrome(
  distDir: string,
  mountPath: string,
  framework: BenchFramework,
  sharedAssetsDir?: string,
  sharedAssetsUrl = '/_openpeach_shared/'
): Promise<{
  ok: boolean;
  fmfMs: number | null;
  pagesVisited: number;
  exceptions: string[];
  consoleErrors: string[];
  local404s: string[];
  sample: string;
  failureReason?: string;
}> {
  const normMount = mountPath.endsWith('/') ? mountPath : `${mountPath}/`;
  const normShared = sharedAssetsUrl.endsWith('/') ? sharedAssetsUrl : `${sharedAssetsUrl}/`;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      const url = new URL(req.url);
      let rel = url.pathname;
      let rootDir = distDir;
      if (sharedAssetsDir && rel.startsWith(normShared)) {
        rootDir = sharedAssetsDir;
        rel = rel.slice(normShared.length);
      } else if (rel.startsWith(normMount)) {
        rel = rel.slice(normMount.length);
      } else if (rel === normMount.slice(0, -1)) {
        rel = '';
      } else {
        return new Response('Not Found', { status: 404 });
      }
      if (!rel || rel.endsWith('/')) rel = `${rel}index.html`;
      const abs = path.resolve(rootDir, rel);
      if (!abs.startsWith(path.resolve(rootDir)) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
        return new Response('Not Found', { status: 404 });
      }
      const ext = path.extname(abs).toLowerCase();
      return new Response(Bun.file(abs), {
        headers: { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' },
      });
    },
  });

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-bench-chrome-'));
  const chromeBin = findChromeBinary();
  const chrome = Bun.spawn(
    [
      chromeBin,
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--window-size=1280,960',
      'about:blank',
    ],
    { stdout: 'pipe', stderr: 'pipe' }
  );

  try {
    let wsEndpoint = '';
    const deadline = Date.now() + 25000;
    const reader = chrome.stderr.getReader();
    const decoder = new TextDecoder();
    let stderrBuf = '';
    (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            stderrBuf += decoder.decode(value, { stream: true });
            const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrBuf);
            if (m) wsEndpoint = m[1];
          }
        }
      } catch {}
    })();
    while (Date.now() < deadline && !wsEndpoint) {
      await Bun.sleep(100);
    }
    if (!wsEndpoint) throw new Error('Chrome DevTools WebSocket did not start in time.');

    const baseHttp = wsEndpoint.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
    const targetsResp = await fetch(`${baseHttp}/json/list`);
    const targets = (await targetsResp.json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pageTarget?.webSocketDebuggerUrl) throw new Error('No Chrome page target found.');

    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('CDP WebSocket failed to open'));
    });

    const cdp = new CdpClient(ws);
    const exceptions: string[] = [];
    const consoleErrors: string[] = [];
    const local404s: string[] = [];
    const originPrefix = `http://127.0.0.1:${server.port}`;

    cdp.on('Runtime.exceptionThrown', (p) => {
      const desc = p?.exceptionDetails?.exception?.description || p?.exceptionDetails?.text || 'exception';
      exceptions.push(String(desc).slice(0, 220));
    });
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p?.type === 'error') {
        const text = (p.args || []).map((a: any) => a.value ?? a.description ?? '').join(' ');
        if (text && !text.includes('previews.json')) consoleErrors.push(text.slice(0, 220));
      }
    });
    cdp.on('Network.responseReceived', (p) => {
      const status = p?.response?.status;
      const url = String(p?.response?.url ?? '');
      if (
        status >= 400 &&
        url.startsWith(originPrefix) &&
        !url.endsWith('/favicon.ico') &&
        !url.endsWith('/previews.json')
      ) {
        local404s.push(`${status} ${url}`);
      }
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    cdp.on('Page.javascriptDialogOpening', () => {
      cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    });

    const navStart = performance.now();
    await cdp.send('Page.navigate', { url: `${originPrefix}${normMount}` });

    let fmfMs: number | null = null;
    let pagesVisited = 0;
    let sample = '';
    let initialOk = false;

    if (framework === 'react-native' || framework === 'swiftui') {
      const readSceneTreeExpr = `(() => {
        const canvas = document.querySelector('#sim-canvas');
        const a11y = document.querySelector('#a11y-tree');
        const txt = a11y ? (a11y.textContent || '').trim() : '';
        const targets = [];
        const fallbackTargets = [];
        const textSnippets = [];
        const seenText = new Set();
        let logicalW = 0;
        let logicalH = 0;
        const INTERACTIVE_ROLES = new Set([
          'button', 'tab', 'link', 'switch', 'checkbox', 'menuitem',
          'radio', 'slider', 'textbox', 'searchbox', 'combobox', 'adjustable'
        ]);
        const INTERACTIVE_TYPES = new Set([
          'button', 'pressable', 'touchable', 'switch', 'input', 'slider'
        ]);
        const firstDescendantLabel = (node) => {
          if (!node || typeof node !== 'object') return '';
          const own = String(node.label || node.accessibilityLabel || node.text || '').trim();
          if (own) return own;
          if (Array.isArray(node.children)) {
            for (const c of node.children) {
              const found = firstDescendantLabel(c);
              if (found) return found;
            }
          }
          return '';
        };
        if (txt.startsWith('{') || txt.startsWith('[')) {
          try {
            const parsed = JSON.parse(txt);
            const rootBounds = parsed && parsed.bounds;
            if (rootBounds && rootBounds.width > 0 && rootBounds.height > 0) {
              logicalW = rootBounds.width;
              logicalH = rootBounds.height;
            }
            const walk = (n) => {
              if (!n || typeof n !== 'object') return;
              if (Array.isArray(n)) { n.forEach(walk); return; }
              const ownLbl = String(n.label || n.accessibilityLabel || n.text || '').trim().replace(/\\s+/g, ' ');
              if (ownLbl && !seenText.has(ownLbl) && textSnippets.length < 8) {
                seenText.add(ownLbl);
                textSnippets.push(ownLbl.slice(0, 32));
              }
              const f = n.bounds || n.frame || n.rect;
              const role = String(n.role || '').toLowerCase();
              const typ = String(n.type || '').toLowerCase();
              const isInteractive = Boolean(
                n.interactive || n.onPress || INTERACTIVE_ROLES.has(role) || INTERACTIVE_TYPES.has(typ)
              );
              if (f && f.width >= 12 && f.height >= 12) {
                const cx = f.x + f.width / 2;
                const cy = f.y + f.height / 2;
                const inBounds = (!logicalW || (cx >= 2 && cx <= logicalW - 2)) && (!logicalH || (cy >= 2 && cy <= logicalH - 2));
                if (inBounds && isInteractive) {
                  const lbl = (ownLbl || firstDescendantLabel(n) || n.testID || role || typ || 'control').trim().replace(/\\s+/g, ' ').slice(0, 36);
                  targets.push({ key: lbl + '@' + Math.round(cx) + ',' + Math.round(cy), label: lbl, cx, cy });
                } else if (inBounds && ownLbl && cy >= 64 && f.height <= 96 && f.width <= (logicalW || 500) * 0.95) {
                  const lbl = ownLbl.slice(0, 36);
                  fallbackTargets.push({ key: lbl + '@' + Math.round(cx) + ',' + Math.round(cy), label: lbl, cx, cy });
                }
              }
              if (Array.isArray(n.children)) n.children.forEach(walk);
            };
            walk(parsed);
          } catch {}
        }
        const rect = canvas ? canvas.getBoundingClientRect() : null;
        const isEmpty = txt.includes('static-rn-empty');
        const effectiveTargets = targets.length > 0 ? targets : (${JSON.stringify(framework)} === 'swiftui' ? fallbackTargets : []);
        return {
          w: canvas ? canvas.width : 0,
          h: canvas ? canvas.height : 0,
          logicalW: logicalW || (canvas ? canvas.width : 0),
          logicalH: logicalH || (canvas ? canvas.height : 0),
          a11yLen: txt.length,
          isEmpty,
          sample: textSnippets.join(' · ').slice(0, 100) || txt.slice(0, 100),
          rect: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null,
          targets: effectiveTargets.slice(0, 16),
        };
      })()`;
      let info: any = {};
      for (let i = 0; i < 24; i++) {
        info = await cdp.eval(readSceneTreeExpr);
        if (info.w > 0 && info.a11yLen > 20 && !info.isEmpty) {
          fmfMs = Math.round(performance.now() - navStart);
          initialOk = true;
          break;
        }
        await Bun.sleep(300);
      }
      sample = info.sample || '';
      if (initialOk) {
        pagesVisited = 1;
        const clickedKeys = new Set<string>();
        let current = info;
        for (let step = 0; step < 5; step++) {
          if (!current.rect || !current.logicalW || !current.logicalH) break;
          const nextTarget = (current.targets || []).find((t: any) => !clickedKeys.has(t.key));
          if (!nextTarget) break;
          clickedKeys.add(nextTarget.key);
          const scaleX = current.rect.width / current.logicalW;
          const scaleY = current.rect.height / current.logicalH;
          const px = current.rect.left + nextTarget.cx * scaleX;
          const py = current.rect.top + nextTarget.cy * scaleY;
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button: 'left', clickCount: 1 });
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px, y: py, button: 'left', clickCount: 1 });
          await Bun.sleep(350);
          pagesVisited += 1;
          current = await cdp.eval(readSceneTreeExpr);
        }
      }
    } else if (framework === 'capacitor') {
      let info: any = {};
      for (let i = 0; i < 20; i++) {
        info = await cdp.eval(`(() => {
          const ifr = document.querySelector('#tauri-webview-stage');
          const doc = ifr && ifr.contentDocument;
          const win = ifr && ifr.contentWindow;
          const text = doc && doc.body ? doc.body.innerText.trim() : '';
          const navEls = doc ? Array.from(doc.querySelectorAll('a[href], button, ion-tab-button, ion-button, [role="tab"], [role="button"]')) : [];
          const labels = [];
          const seen = new Set();
          for (const el of navEls) {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue;
            const lbl = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
            if (lbl && !seen.has(lbl)) { seen.add(lbl); labels.push(lbl); }
          }
          return {
            hasCap: !!(win && win.Capacitor),
            textLen: text.length,
            htmlLen: doc && doc.body ? doc.body.innerHTML.length : 0,
            href: win ? win.location.href : '',
            sample: text.slice(0, 100),
            labels: labels.slice(0, 8),
          };
        })()`);
        if (info.hasCap && (info.textLen > 0 || (info.htmlLen > 400 && (info.labels || []).length > 0))) {
          fmfMs = Math.round(performance.now() - navStart);
          initialOk = true;
          break;
        }
        await Bun.sleep(300);
      }
      sample = info.sample || '';
      if (initialOk) {
        pagesVisited = 1;
        for (const lbl of (info.labels || []).slice(0, 6)) {
          const clicked = await cdp.eval(`(async () => {
            const ifr = document.querySelector('#tauri-webview-stage');
            const doc = ifr && ifr.contentDocument;
            if (!doc) return false;
            const els = Array.from(doc.querySelectorAll('a[href], button, ion-tab-button, ion-button, [role="tab"], [role="button"]'));
            const target = els.find(el => {
              const r = el.getBoundingClientRect();
              if (r.width === 0 || r.height === 0) return false;
              const t = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
              return t === ${JSON.stringify(lbl)};
            });
            if (!target) return false;
            target.click();
            await new Promise(r => setTimeout(r, 300));
            return true;
          })()`);
          if (clicked) pagesVisited += 1;
        }
      }
    } else if (framework === 'flutter') {
      let info: any = {};
      for (let i = 0; i < 24; i++) {
        info = await cdp.eval(`(() => {
          const ifr = document.querySelector('#tauri-webview-stage');
          const doc = ifr && ifr.contentDocument;
          const win = ifr && ifr.contentWindow;
          function collectAll(root, selector, out = []) {
            if (!root) return out;
            try { out.push(...root.querySelectorAll(selector)); } catch {}
            const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
            for (const el of all) { if (el.shadowRoot) collectAll(el.shadowRoot, selector, out); }
            return out;
          }
          const canvases = collectAll(doc, 'canvas');
          const placeholders = collectAll(doc, 'flt-semantics-placeholder');
          for (const ph of placeholders) { try { ph.click(); } catch {} }
          const allSems = collectAll(doc, 'flt-semantics');
          const interactive = collectAll(doc, '[role="button"], [role="tab"], [role="link"], [role="switch"]');
          const labels = interactive
            .map(s => (s.getAttribute('aria-label') || s.textContent || '').trim().replace(/\\s+/g, ' '))
            .filter(l => l.length > 0 && l.length <= 50);
          return {
            hasFlutter: !!(win && (win._flutter || collectAll(doc, 'flutter-view, flt-glass-pane').length > 0 || canvases.length > 0)),
            canvasCount: canvases.length,
            semanticsCount: allSems.length,
            labels: Array.from(new Set(labels)).slice(0, 8),
            sample: Array.from(new Set(labels)).slice(0, 3).join(' | '),
          };
        })()`);
        if (info.hasFlutter && info.canvasCount > 0 && info.semanticsCount > 0) {
          fmfMs = Math.round(performance.now() - navStart);
          initialOk = true;
          break;
        }
        await Bun.sleep(400);
      }
      sample = info.sample || `canvases=${info.canvasCount || 0}, sems=${info.semanticsCount || 0}`;
      if (initialOk) {
        pagesVisited = 1;
        for (const lbl of (info.labels || []).slice(0, 6)) {
          const clicked = await cdp.eval(`(async () => {
            const ifr = document.querySelector('#tauri-webview-stage');
            const doc = ifr && ifr.contentDocument;
            if (!doc) return false;
            function collectAll(root, selector, out = []) {
              if (!root) return out;
              try { out.push(...root.querySelectorAll(selector)); } catch {}
              const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
              for (const el of all) { if (el.shadowRoot) collectAll(el.shadowRoot, selector, out); }
              return out;
            }
            const els = collectAll(doc, '[role="button"], [role="tab"], [role="link"], [role="switch"]');
            const target = els.find(s => ((s.getAttribute('aria-label') || s.textContent || '').trim().replace(/\\s+/g, ' ')) === ${JSON.stringify(lbl)});
            if (!target) return false;
            target.click();
            await new Promise(r => setTimeout(r, 350));
            return true;
          })()`);
          if (clicked) pagesVisited += 1;
        }
      }
    }

    ws.close();
    const ok = initialOk && exceptions.length === 0 && consoleErrors.length === 0 && local404s.length === 0;
    const failureReason = ok
      ? undefined
      : !initialOk
      ? 'initial render did not reach ready state'
      : exceptions[0] || consoleErrors[0] || local404s[0];
    return { ok, fmfMs, pagesVisited, exceptions, consoleErrors, local404s, sample, failureReason };
  } finally {
    chrome.kill('SIGKILL');
    server.stop(true);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

function loadCorpusApps(repoRoot: string, includeHeldout: boolean): ManifestApp[] {
  const apps: ManifestApp[] = [];
  const loadFile = (relPath: string, source: ManifestApp['sourceManifest']) => {
    const abs = path.join(repoRoot, relPath);
    if (!fs.existsSync(abs)) return;
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf8'));
    for (const a of parsed.apps || []) {
      apps.push({ ...a, sourceManifest: source });
    }
  };
  loadFile('benchmarks/external-apps-manifest.json', 'core');
  loadFile('benchmarks/web-frameworks-manifest.json', 'web-frameworks');
  if (includeHeldout) loadFile('benchmarks/heldout/manifest.json', 'heldout');
  return apps;
}

function buildReport(results: AppBenchmarkResult[]): ScoreboardReport {
  const frameworks: BenchFramework[] = ['react-native', 'swiftui', 'capacitor', 'flutter'];
  const byFramework = {} as ScoreboardReport['summary']['byFramework'];
  for (const fw of frameworks) {
    const group = results.filter((r) => r.framework === fw);
    const passed = group.filter((r) => r.status === 'PASS');
    byFramework[fw] = {
      total: group.length,
      passed: passed.length,
      passRatePct: group.length ? Math.round((passed.length / group.length) * 1000) / 10 : 0,
      medianBuildMs: median(passed.map((r) => r.buildMs)),
      medianFmfMs: median(passed.map((r) => r.fmfMs).filter((v): v is number => v !== null)),
      medianGzipKb: median(passed.map((r) => Math.round(r.gzipBytes / 1024))),
    };
  }
  const totalApps = results.length;
  const passedApps = results.filter((r) => r.status === 'PASS').length;
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    summary: {
      totalApps,
      passedApps,
      passRatePct: totalApps ? Math.round((passedApps / totalApps) * 1000) / 10 : 0,
      byFramework,
    },
    results,
  };
}

function renderMarkdownScoreboard(report: ScoreboardReport): string {
  const lines: string[] = [
    '# OpenPeach 4-Framework Real-World Preview Scoreboard',
    '',
    `Generated: \`${report.generatedAt}\` · Overall: **${report.summary.passedApps}/${report.summary.totalApps} PASS (${report.summary.passRatePct}%)**`,
    '',
    '## Summary by Framework',
    '',
    '| Framework | Pass Rate | Median Build (ms) | Median FMF (ms) | Median Gzip Bundle (KB) |',
    '| --- | ---: | ---: | ---: | ---: |',
  ];
  for (const fw of ['react-native', 'swiftui', 'capacitor', 'flutter'] as BenchFramework[]) {
    const s = report.summary.byFramework[fw];
    lines.push(
      `| \`${fw}\` | **${s.passed}/${s.total}** (${s.passRatePct}%) | ${s.medianBuildMs ?? '—'} | ${s.medianFmfMs ?? '—'} | ${s.medianGzipKb ?? '—'} |`
    );
  }
  lines.push(
    '',
    '## Per-App Results (Unmodified Open-Source Corpus)',
    '',
    '| App | Framework | Status | Build (ms) | FMF (ms) | Gzip (KB) | Pages/Taps | Errors / 404s | Notes |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |'
  );
  for (const r of report.results) {
    const errStr = `${r.exceptions.length + r.consoleErrors.length} / ${r.local404s.length}`;
    const note = (r.failureReason || r.sample || '').replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 70);
    lines.push(
      `| \`${r.id}\` | \`${r.framework}\` | **${r.status}** | ${r.buildMs} | ${r.fmfMs ?? '—'} | ${Math.round(r.gzipBytes / 1024)} | ${r.pagesVisited} | ${errStr} | ${note} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const argv = process.argv.slice(2);
  const repoRoot = resolvePackageRoot();
  const fwFilter = new Set(
    argv
      .filter((a) => a.startsWith('--framework='))
      .flatMap((a) => a.slice('--framework='.length).split(','))
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const appFilter = new Set(
    argv
      .filter((a) => a.startsWith('--app='))
      .flatMap((a) => a.slice('--app='.length).split(','))
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const includeHeldout = argv.includes('--include-heldout');
  const mergeExisting = argv.includes('--merge');
  const outJsonPath = path.join(repoRoot, 'benchmarks', 'preview-scoreboard.json');
  const outMdPath = path.join(repoRoot, 'benchmarks', 'PREVIEW_SCOREBOARD.md');
  const cliEntry = path.join(repoRoot, 'dist', 'cli.js');
  if (!fs.existsSync(cliEntry)) {
    throw new Error('dist/cli.js not found. Run `bun run build:cli` first.');
  }

  let selected = loadCorpusApps(repoRoot, includeHeldout);
  if (fwFilter.size > 0) selected = selected.filter((a) => fwFilter.has(a.framework));
  if (appFilter.size > 0) selected = selected.filter((a) => appFilter.has(a.id));

  const existingById = new Map<string, AppBenchmarkResult>();
  if (mergeExisting && fs.existsSync(outJsonPath)) {
    const prev = JSON.parse(fs.readFileSync(outJsonPath, 'utf8')) as ScoreboardReport;
    for (const r of prev.results || []) existingById.set(r.id, r);
  }

  const sharedAssetsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-bench-shared-'));
  const sharedAssetsUrl = '/_openpeach_shared/';
  const runResults: AppBenchmarkResult[] = [];
  try {
  for (const app of selected) {
    const absAppDir = path.join(repoRoot, app.appDir);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), `op-bench-${app.id}-`));
    const mountPath = `/previews/${app.id}/`;
    const t0 = performance.now();
    try {
      if (!fs.existsSync(absAppDir)) {
        throw new Error(`App directory missing on disk: ${app.appDir}`);
      }
      const extraNodeModules: string[] = [];
      for (const overlayRoot of ['.cache/openpeach-ext-deps', '.cache/openpeach-heldout-deps']) {
        const candidate = path.join(repoRoot, overlayRoot, app.id, 'node_modules');
        if (fs.existsSync(candidate)) extraNodeModules.push(candidate);
      }
      const buildProc = Bun.spawnSync(
        [
          'bun',
          cliEntry,
          'build',
          absAppDir,
          '--out',
          outDir,
          '--base-url',
          mountPath,
          '--preview-id',
          app.id,
          '--shared-assets-dir',
          sharedAssetsDir,
          '--shared-assets-url',
          sharedAssetsUrl,
        ],
        {
          cwd: repoRoot,
          env: {
            ...process.env,
            ...(app.buildEnv ?? {}),
            ...(extraNodeModules.length > 0
              ? { OPENPEACH_EXTRA_NODE_MODULES: extraNodeModules.join(path.delimiter) }
              : {}),
          },
          stdout: 'pipe',
          stderr: 'pipe',
        }
      );
      const buildMs = Math.round(performance.now() - t0);
      if (buildProc.exitCode !== 0) {
        const errText = new TextDecoder().decode(buildProc.stderr).trim() || new TextDecoder().decode(buildProc.stdout).trim();
        const result: AppBenchmarkResult = {
          id: app.id,
          name: app.name,
          framework: app.framework,
          platform: app.platform,
          sourceManifest: app.sourceManifest,
          repoUrl: app.repoUrl,
          commitSha: app.commitSha,
          license: app.license,
          status: 'BUILD_FAIL',
          buildOk: false,
          buildMs,
          fileCount: 0,
          totalBytes: 0,
          gzipBytes: 0,
          fmfMs: null,
          pagesVisited: 0,
          exceptions: [],
          consoleErrors: [],
          local404s: [],
          sample: '',
          failureReason: errText.split('\n')[0]?.slice(0, 180) || `exit ${buildProc.exitCode}`,
          measuredAt: new Date().toISOString(),
        };
        runResults.push(result);
        console.log(`[BUILD_FAIL] ${app.id} (${app.framework}) ${buildMs}ms — ${result.failureReason}`);
        continue;
      }

      const sizes = measureDirSizes(outDir);
      const chromeRes = await verifyInHeadlessChrome(
        outDir,
        mountPath,
        app.framework,
        sharedAssetsDir,
        sharedAssetsUrl
      );
      const result: AppBenchmarkResult = {
        id: app.id,
        name: app.name,
        framework: app.framework,
        platform: app.platform,
        sourceManifest: app.sourceManifest,
        repoUrl: app.repoUrl,
        commitSha: app.commitSha,
        license: app.license,
        status: chromeRes.ok ? 'PASS' : 'RUNTIME_FAIL',
        buildOk: true,
        buildMs,
        fileCount: sizes.fileCount,
        totalBytes: sizes.totalBytes,
        gzipBytes: sizes.gzipBytes,
        fmfMs: chromeRes.fmfMs,
        pagesVisited: chromeRes.pagesVisited,
        exceptions: chromeRes.exceptions,
        consoleErrors: chromeRes.consoleErrors,
        local404s: chromeRes.local404s,
        sample: chromeRes.sample,
        failureReason: chromeRes.failureReason,
        measuredAt: new Date().toISOString(),
      };
      runResults.push(result);
      console.log(
        `[${result.status}] ${app.id} (${app.framework}) build=${buildMs}ms fmf=${chromeRes.fmfMs ?? '-'}ms gzip=${Math.round(sizes.gzipBytes / 1024)}KB pages=${chromeRes.pagesVisited}${result.failureReason ? ` — ${result.failureReason}` : ''}`
      );
    } catch (err) {
      const result: AppBenchmarkResult = {
        id: app.id,
        name: app.name,
        framework: app.framework,
        platform: app.platform,
        sourceManifest: app.sourceManifest,
        repoUrl: app.repoUrl,
        commitSha: app.commitSha,
        license: app.license,
        status: 'BUILD_FAIL',
        buildOk: false,
        buildMs: Math.round(performance.now() - t0),
        fileCount: 0,
        totalBytes: 0,
        gzipBytes: 0,
        fmfMs: null,
        pagesVisited: 0,
        exceptions: [],
        consoleErrors: [],
        local404s: [],
        sample: '',
        failureReason: (err instanceof Error ? err.message : String(err)).slice(0, 180),
        measuredAt: new Date().toISOString(),
      };
      runResults.push(result);
      console.log(`[ERROR] ${app.id}: ${result.failureReason}`);
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }
  } finally {
    fs.rmSync(sharedAssetsDir, { recursive: true, force: true });
  }

  for (const r of runResults) existingById.set(r.id, r);
  const allResults = mergeExisting ? [...existingById.values()] : runResults;
  const report = buildReport(allResults);
  fs.writeFileSync(outJsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  fs.writeFileSync(outMdPath, renderMarkdownScoreboard(report), 'utf8');
  console.log(
    `\nScoreboard written: ${report.summary.passedApps}/${report.summary.totalApps} PASS (${report.summary.passRatePct}%) -> benchmarks/PREVIEW_SCOREBOARD.md`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
