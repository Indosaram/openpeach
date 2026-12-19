import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const EVIDENCE_DIR = path.join(REPO_ROOT, '.omo/evidence/openpeach-1-0-complete');
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const LANDMARKS_DIR = path.join(REPO_ROOT, 'external-apps/SwiftUI-Landmarks');
const hasChromeAndLandmarksCheckout = fs.existsSync(CHROME_BIN) && fs.existsSync(LANDMARKS_DIR);

const tempDirsToCleanup: string[] = [];

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  public consoleErrors: string[] = [];
  public pageExceptions: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
        } else {
          entry.resolve(msg.result);
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails;
        const text =
          details?.exception?.description || details?.text || JSON.stringify(details);
        this.pageExceptions.push(text);
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        if (msg.params?.type === 'error') {
          const text = (msg.params.args || [])
            .map((a: any) => a.value ?? a.description ?? '')
            .join(' ');
          this.consoleErrors.push(text);
        }
      }
    };
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error(`Failed to open CDP WebSocket: ${wsUrl}`));
    });
    return new CdpClient(ws);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T = any>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Evaluate exception: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
      );
    }
    return res.result?.value as T;
  }

  async screenshotToFile(filePath: string): Promise<Buffer> {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(data, 'base64');
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, buf);
    return buf;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForHttp(url: string, timeoutMs = 20000): Promise<Response> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return resp;
    } catch {
      // retry
    }
    await Bun.sleep(150);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${url}`);
}

async function waitForCondition<T>(
  fn: () => Promise<T | null | false | undefined>,
  label: string,
  timeoutMs = 25000
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await Bun.sleep(120);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition: ${label}`);
}

async function stopProcessGracefully(
  proc: ReturnType<typeof Bun.spawn>,
  timeoutMs = 5000
): Promise<number> {
  try {
    proc.kill('SIGTERM');
  } catch {
    // already exited
  }
  const exitCode = await Promise.race([
    proc.exited,
    Bun.sleep(timeoutMs).then(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      return proc.exited;
    }),
  ]);
  return exitCode;
}

function makeTempRnAppSource(opts: {
  title: string;
  subtitle: string;
  badgeText: string;
  accentColor: string;
  badgeBg: string;
  statusLine: string;
  revisionText: string;
}): string {
  return `import React, { useRef } from 'react';
import { View, Text, StyleSheet } from 'react-native';

const badgeAsset = require('./assets/badge.svg');

export default function App() {
  const mountIdRef = useRef('session-' + Math.floor(Math.random() * 100000));

  return (
    <View style={styles.screen} testID="c2-root">
      <View style={styles.heroCard}>
        <View style={styles.heroTopRow}>
          <Text style={styles.kicker}>OPENPEACH CLI RUN</Text>
          <View style={[styles.badge, { backgroundColor: '${opts.badgeBg}' }]}>
            <Text style={styles.badgeText}>${opts.badgeText}</Text>
          </View>
        </View>
        <Text style={styles.title} testID="c2-title">${opts.title}</Text>
        <Text style={styles.subtitle} testID="c2-subtitle">${opts.subtitle}</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardLabel}>LIVE HMR STATUS</Text>
        <Text style={styles.cardValue} testID="c2-status">${opts.statusLine}</Text>
        <Text style={styles.cardMeta} testID="c2-revision">${opts.revisionText}</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardLabel}>STATIC ASSET & STATE</Text>
        <Text style={styles.cardMeta}>{badgeAsset ? 'Asset wired: badge.svg' : 'Asset wired: missing'}</Text>
        <Text style={styles.cardMeta} testID="c2-mount-id">{\`Mount ID: \${mountIdRef.current}\`}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F2F2F7',
    paddingTop: 72,
    paddingHorizontal: 20,
    gap: 16,
  },
  heroCard: {
    backgroundColor: '${opts.accentColor}',
    borderRadius: 20,
    padding: 20,
    gap: 8,
  },
  heroTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  kicker: {
    fontSize: 12,
    fontWeight: '700',
    color: '#E5E7EB',
  },
  badge: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  title: {
    fontSize: 26,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  subtitle: {
    fontSize: 15,
    fontWeight: '500',
    color: '#F3F4F6',
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 18,
    gap: 6,
  },
  cardLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#6B7280',
  },
  cardValue: {
    fontSize: 18,
    fontWeight: '700',
    color: '#111827',
  },
  cardMeta: {
    fontSize: 14,
    fontWeight: '400',
    color: '#374151',
  },
});
`;
}

function collectAccessibilityTexts(node: any): string[] {
  if (!node || typeof node !== 'object') return [];
  const out: string[] = [];
  if (typeof node.label === 'string' && node.label.length > 0) out.push(node.label);
  if (typeof node.text === 'string' && node.text.length > 0) out.push(node.text);
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      out.push(...collectAccessibilityTexts(child));
    }
  }
  return out;
}

afterAll(() => {
  for (const dir of tempDirsToCleanup) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
});

describe('Todo 11 — Universal openpeach run <dir> CLI + Live HMR + SwiftUI Auto-Detect E2E', () => {
  test(
    'RN/Expo HMR E2E: auto-detects project, serves /assets/project, renders in Headless Chrome, and hot-updates canvas without page reload',
    async () => {
      expect(fs.existsSync(CHROME_BIN)).toBe(true);

      const tempAppDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-c2-rn-'));
      tempDirsToCleanup.push(tempAppDir);

      fs.mkdirSync(path.join(tempAppDir, 'assets'), { recursive: true });
      fs.writeFileSync(
        path.join(tempAppDir, 'assets/badge.svg'),
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="28" fill="#6366F1"/></svg>\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(tempAppDir, 'package.json'),
        JSON.stringify(
          {
            name: 'c2-hmr-demo',
            version: '1.0.0',
            main: 'App.tsx',
            dependencies: { react: '19.0.0', 'react-native': '0.79.0' },
          },
          null,
          2
        ),
        'utf8'
      );
      const appFilePath = path.join(tempAppDir, 'App.tsx');
      fs.writeFileSync(
        appFilePath,
        makeTempRnAppSource({
          title: 'OpenPeach Live HMR',
          subtitle: 'Before Edit - Initial Bundle',
          badgeText: 'REV 1',
          accentColor: '#4F46E5',
          badgeBg: '#312E81',
          statusLine: 'Waiting for live edit',
          revisionText: 'Initial scene rendered via openpeach run',
        }),
        'utf8'
      );

      const serverPort = 4400 + Math.floor(Math.random() * 300);
      const cdpPort = 9400 + Math.floor(Math.random() * 300);
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-chrome-c2-rn-'));
      tempDirsToCleanup.push(userDataDir);

      const serverProc = Bun.spawn(
        ['bun', CLI_ENTRY, 'run', tempAppDir, '--port', String(serverPort)],
        {
          cwd: REPO_ROOT,
          stdout: 'pipe',
          stderr: 'pipe',
        }
      );

      let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
      let cdp: CdpClient | null = null;

      try {
        const cfgResp = await waitForHttp(`http://127.0.0.1:${serverPort}/api/run-config`, 20000);
        const runConfig = (await cfgResp.json()) as any;
        expect(runConfig.mode).toBe('run');
        expect(runConfig.projectType).toBe('rn');
        expect(runConfig.appName).toBe('c2-hmr-demo');
        expect(runConfig.hmr).toBe(true);

        // Verify static project asset serving at /assets/project/...
        const assetResp = await fetch(
          `http://127.0.0.1:${serverPort}/assets/project/assets/badge.svg`
        );
        expect(assetResp.status).toBe(200);
        expect(assetResp.headers.get('content-type')).toContain('image/svg+xml');
        expect(await assetResp.text()).toContain('<svg');

        chromeProc = Bun.spawn(
          [
            CHROME_BIN,
            '--headless=new',
            `--remote-debugging-port=${cdpPort}`,
            `--user-data-dir=${userDataDir}`,
            '--window-size=1280,1040',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-background-networking',
            'about:blank',
          ],
          { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' }
        );

        await waitForHttp(`http://127.0.0.1:${cdpPort}/json`, 15000);
        const targets = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()) as any[];
        const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        expect(pageTarget).toBeTruthy();

        cdp = await CdpClient.connect(pageTarget.webSocketDebuggerUrl);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');

        await cdp.send('Page.navigate', {
          url: `http://127.0.0.1:${serverPort}/`,
        });

        const beforeState = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            if (
              st &&
              st.ready === true &&
              st.skiaLoaded === true &&
              st.lastRenderedFrame >= 1 &&
              typeof st.sceneHash === 'string' &&
              st.sceneHash.length > 0
            ) {
              return st;
            }
            return null;
          },
          'initial RN scene rendered via Skia',
          25000
        );

        const beforeTexts = collectAccessibilityTexts(beforeState.accessibilityTree);
        expect(beforeTexts.some((t) => t.includes('Before Edit - Initial Bundle'))).toBe(true);

        // Set a page-scoped token to prove the upcoming HMR update does NOT reload the page
        await cdp.evaluate('window.__OPENPEACH_NO_RELOAD_TOKEN__ = "c2-hmr-persist-token"');
        await Bun.sleep(250);

        const beforeShotPath = path.join(EVIDENCE_DIR, 'c2-rn-before-hmr.png');
        const beforePng = await cdp.screenshotToFile(beforeShotPath);
        expect(beforePng.byteLength).toBeGreaterThan(5000);

        // Edit App.tsx live on disk to trigger WebSocket HMR
        fs.writeFileSync(
          appFilePath,
          makeTempRnAppSource({
            title: 'OpenPeach Live HMR',
            subtitle: 'After Live HMR - Instant Update',
            badgeText: 'REV 2',
            accentColor: '#059669',
            badgeBg: '#065F46',
            statusLine: 'Hot reload applied via WS',
            revisionText: 'Canvas updated live without page reload',
          }),
          'utf8'
        );

        const afterState = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            if (
              st &&
              st.hmr &&
              st.hmr.status === 'ok' &&
              st.hmr.version >= 1 &&
              st.sceneHash !== beforeState.sceneHash &&
              st.lastRenderedFrame > beforeState.lastRenderedFrame
            ) {
              return st;
            }
            return null;
          },
          'post-edit HMR update rendered on canvas',
          15000
        );

        // Verify zero page reload occurred
        const tokenAfter = await cdp.evaluate<string>('window.__OPENPEACH_NO_RELOAD_TOKEN__');
        expect(tokenAfter).toBe('c2-hmr-persist-token');

        const afterTexts = collectAccessibilityTexts(afterState.accessibilityTree);
        expect(afterTexts.some((t) => t.includes('After Live HMR - Instant Update'))).toBe(true);
        expect(afterTexts.some((t) => t.includes('Before Edit - Initial Bundle'))).toBe(false);

        await Bun.sleep(250);
        const afterShotPath = path.join(EVIDENCE_DIR, 'c2-rn-after-hmr.png');
        const afterPng = await cdp.screenshotToFile(afterShotPath);
        expect(afterPng.byteLength).toBeGreaterThan(5000);
        expect(Buffer.compare(beforePng, afterPng)).not.toBe(0);

        expect(cdp.consoleErrors).toEqual([]);
        expect(cdp.pageExceptions).toEqual([]);
      } finally {
        cdp?.close();
        if (chromeProc) {
          await stopProcessGracefully(chromeProc, 4000);
        }
        const serverExit = await stopProcessGracefully(serverProc, 5000);
        expect(serverExit).toBe(0);
      }
    },
    60000
  );

  test.skipIf(!hasChromeAndLandmarksCheckout)(
    'SwiftUI Auto-Detect E2E: openpeach run external-apps/SwiftUI-Landmarks compiles & renders via SwiftWasm with 0 errors and 0 external-apps git changes',
    async () => {
      expect(fs.existsSync(CHROME_BIN)).toBe(true);

      const landmarksDir = LANDMARKS_DIR;
      expect(fs.existsSync(landmarksDir)).toBe(true);

      const serverPort = 4700 + Math.floor(Math.random() * 300);
      const cdpPort = 9700 + Math.floor(Math.random() * 300);
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-chrome-c2-swift-'));
      tempDirsToCleanup.push(userDataDir);

      const serverProc = Bun.spawn(
        ['bun', CLI_ENTRY, 'run', landmarksDir, '--port', String(serverPort)],
        {
          cwd: REPO_ROOT,
          stdout: 'pipe',
          stderr: 'pipe',
        }
      );

      let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
      let cdp: CdpClient | null = null;

      try {
        // First build of SwiftUI-Landmarks SwiftWasm can take ~20-45s if cache is cold
        const cfgResp = await waitForHttp(`http://127.0.0.1:${serverPort}/api/run-config`, 90000);
        const runConfig = (await cfgResp.json()) as any;
        expect(runConfig.mode).toBe('run');
        expect(runConfig.projectType).toBe('swiftui');
        expect(runConfig.wasmUrl).toBe('/assets/swiftwasm/app.wasm');
        expect(Array.isArray(runConfig.jsonResources)).toBe(true);
        expect(runConfig.jsonResources).toContain('landmarkData.json');
        expect(Array.isArray(runConfig.imageAssets)).toBe(true);
        expect(runConfig.imageAssets.length).toBeGreaterThan(0);

        // Verify compiled SwiftWasm .wasm + xcassets/JSON resource routes
        const wasmHead = await fetch(`http://127.0.0.1:${serverPort}/assets/swiftwasm/app.wasm`, {
          method: 'HEAD',
        });
        expect(wasmHead.status).toBe(200);
        expect(wasmHead.headers.get('content-type')).toBe('application/wasm');

        const jsonResp = await fetch(
          `http://127.0.0.1:${serverPort}/assets/project/resources/landmarkData.json`
        );
        expect(jsonResp.status).toBe(200);
        const landmarksJson = (await jsonResp.json()) as any[];
        expect(landmarksJson.length).toBeGreaterThan(0);

        const imgResp = await fetch(
          `http://127.0.0.1:${serverPort}/assets/project/images/turtlerock.jpg`
        );
        expect(imgResp.status).toBe(200);
        expect(imgResp.headers.get('content-type')).toContain('image/');

        chromeProc = Bun.spawn(
          [
            CHROME_BIN,
            '--headless=new',
            `--remote-debugging-port=${cdpPort}`,
            `--user-data-dir=${userDataDir}`,
            '--window-size=1280,1040',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-background-networking',
            'about:blank',
          ],
          { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' }
        );

        await waitForHttp(`http://127.0.0.1:${cdpPort}/json`, 15000);
        const targets = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()) as any[];
        const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        expect(pageTarget).toBeTruthy();

        cdp = await CdpClient.connect(pageTarget.webSocketDebuggerUrl);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');

        // Navigate directly to root `/` — SwiftUI-Landmarks must auto-boot without `?target=`
        await cdp.send('Page.navigate', {
          url: `http://127.0.0.1:${serverPort}/`,
        });

        const landmarksState = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            if (
              st &&
              st.ready === true &&
              st.target === 'landmarks-wasm' &&
              st.skiaLoaded === true &&
              st.lastRenderedFrame >= 1
            ) {
              return st;
            }
            return null;
          },
          'SwiftUI-Landmarks auto-detected and rendered via SwiftWasm',
          45000
        );

        expect(landmarksState.target).toBe('landmarks-wasm');
        await Bun.sleep(300);

        const shotPath = path.join(EVIDENCE_DIR, 'c2-swiftui-landmarks.png');
        const shotBuf = await cdp.screenshotToFile(shotPath);
        expect(shotBuf.byteLength).toBeGreaterThan(10000);

        expect(cdp.consoleErrors).toEqual([]);
        expect(cdp.pageExceptions).toEqual([]);
      } finally {
        cdp?.close();
        if (chromeProc) {
          await stopProcessGracefully(chromeProc, 4000);
        }
        const serverExit = await stopProcessGracefully(serverProc, 5000);
        expect(serverExit).toBe(0);
      }

      // Verify external-apps/SwiftUI-Landmarks remains 100% unmodified
      const gitCheck = Bun.spawnSync(['git', '-C', landmarksDir, 'status', '--short'], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(gitCheck.exitCode).toBe(0);
      expect(Buffer.from(gitCheck.stdout).toString('utf8').trim()).toBe('');
    },
    120000
  );

  test('Failure Path: nonexistent path and empty non-project directory exit non-zero with clear usage/error output', () => {
    const missingProc = Bun.spawnSync(
      ['bun', CLI_ENTRY, 'run', '/nonexistent-path-openpeach'],
      { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' }
    );
    expect(missingProc.exitCode).not.toBe(0);
    const missingStderr = Buffer.from(missingProc.stderr).toString('utf8');
    expect(missingStderr).toContain('does not exist');
    expect(missingStderr).toContain('Usage: openpeach run <dir>');

    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-c2-empty-'));
    tempDirsToCleanup.push(emptyDir);
    const emptyProc = Bun.spawnSync(['bun', CLI_ENTRY, 'run', emptyDir], {
      cwd: REPO_ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(emptyProc.exitCode).not.toBe(0);
    const emptyStderr = Buffer.from(emptyProc.stderr).toString('utf8');
    expect(emptyStderr).toContain('neither a recognized React Native / Expo project nor a SwiftUI project');
    expect(emptyStderr).toContain('Usage: openpeach run <dir>');
  });
});
