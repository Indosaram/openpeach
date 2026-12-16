import { describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import CanvasKitInit from 'canvaskit-wasm';
import {
  buildSplitSdkPack,
  evaluateSplitSdkBudget,
  type SplitSdkManifest,
} from '../src/split-sdk-pack.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const WASM_PATH = path.join(REPO_ROOT, 'packages/web/public/openpeach_engine.wasm');
const CLI_PATH = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const EVIDENCE_DIR = path.join(
  REPO_ROOT,
  '.omo/ulw-loop/openpeach-peach-parity-20261215-2108/evidence'
);
const BUDGET_REPORT_PATH = path.join(EVIDENCE_DIR, 'm5-budget-report.json');
const LANDMARKS_SCREENSHOT_PATH = path.join(EVIDENCE_DIR, 'm5-browser-landmarks.png');
const RN_SCREENSHOT_PATH = path.join(EVIDENCE_DIR, 'm5-browser-rn.png');
const CHROME_BINARY = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TEST_PORT = 4305;
const BASE_URL = ['http:', '', `127.0.0.1:${TEST_PORT}`].join('/');

interface OpenPeachWasm64Exports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  op_wasm_int64_shl(val: bigint, shift: bigint): bigint;
  op_wasm_int64_from_f64(val: number): bigint;
  op_wasm_size_t_bytes(): number;
  op_wasm_narrow_ptr64_to_32(ptr64: bigint): number;
}

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void }
  >();
  private eventListeners = new Map<string, Array<(params: any) => void>>();

  constructor(wsUrl: string) {
    this.ws = new WebSocket(wsUrl);
  }

  async connect(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('CDP WebSocket connection timed out')),
        10_000
      );
      this.ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      this.ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('CDP WebSocket connection failed'));
      };
      this.ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (typeof msg.id === 'number') {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) {
              entry.reject(
                new Error(`CDP error (${msg.error.code}): ${msg.error.message}`)
              );
            } else {
              entry.resolve(msg.result);
            }
          }
        } else if (msg.method) {
          const listeners = this.eventListeners.get(msg.method);
          if (listeners) {
            for (const fn of listeners) fn(msg.params);
          }
        }
      };
    });
  }

  on(method: string, handler: (params: any) => void) {
    const list = this.eventListeners.get(method) ?? [];
    list.push(handler);
    this.eventListeners.set(method, list);
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP call timed out: ${method}`));
      }, 45_000);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForServerReady(baseUrl: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/sdk/manifest.json`);
      if (res.ok) return;
    } catch {
      // server not ready yet
    }
    await Bun.sleep(100);
  }
  throw new Error(`OpenPeach server at ${baseUrl} did not become ready within ${timeoutMs}ms`);
}

async function launchHeadlessChrome(): Promise<{
  proc: ReturnType<typeof Bun.spawn>;
  debugPort: number;
  userDataDir: string;
}> {
  if (!fs.existsSync(CHROME_BINARY)) {
    throw new Error(`Google Chrome binary not found at ${CHROME_BINARY}`);
  }
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-m5-chrome-'));
  const proc = Bun.spawn(
    [
      CHROME_BINARY,
      '--headless=new',
      '--enable-unsafe-webgpu',
      '--use-gl=angle',
      '--remote-debugging-port=0',
      '--window-size=1280,960',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-default-apps',
      '--disable-extensions',
      '--disable-sync',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    {
      stdout: 'pipe',
      stderr: 'pipe',
    }
  );

  // Wait for Chrome to write <userDataDir>/DevToolsActivePort (first line = port)
  const activePortFile = path.join(userDataDir, 'DevToolsActivePort');
  let debugPort: number | null = null;
  const deadline = Date.now() + 15_000;

  while (Date.now() < deadline) {
    if (fs.existsSync(activePortFile)) {
      const content = fs.readFileSync(activePortFile, 'utf8').trim();
      const firstLine = content.split(/\r?\n/)[0]?.trim();
      const parsed = Number(firstLine);
      if (Number.isInteger(parsed) && parsed > 0) {
        try {
          const checkBase = ['http:', '', `127.0.0.1:${parsed}`].join('/');
          const res = await fetch(`${checkBase}/json/version`);
          if (res.ok) {
            debugPort = parsed;
            break;
          }
        } catch {
          // wait for HTTP listener
        }
      }
    }
    await Bun.sleep(100);
  }

  if (!debugPort) {
    proc.kill('SIGKILL');
    fs.rmSync(userDataDir, { recursive: true, force: true });
    throw new Error(`Failed to detect headless Chrome DevToolsActivePort in ${userDataDir}`);
  }

  return { proc, debugPort, userDataDir };
}

async function analyzePngVariance(pngBytes: Uint8Array): Promise<{
  width: number;
  height: number;
  uniqueColors: number;
  lumaStdDev: number;
  nonWhiteNonBlackRatio: number;
}> {
  // Verify PNG magic signature
  const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < pngSig.length; i++) {
    expect(pngBytes[i]).toBe(pngSig[i]);
  }

  const ck = await CanvasKitInit({
    locateFile: (file: string) =>
      path.join(REPO_ROOT, 'node_modules/canvaskit-wasm/bin', file),
  });
  const img = ck.MakeImageFromEncoded(pngBytes);
  expect(img).not.toBeNull();
  try {
    const width = img!.width();
    const height = img!.height();
    const pixels = img!.readPixels(0, 0, {
      width,
      height,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    }) as Uint8Array;
    expect(pixels).not.toBeNull();

    const colors = new Set<number>();
    let sumLuma = 0;
    let sumLumaSq = 0;
    let nonExtremeCount = 0;
    let sampled = 0;

    // Sample every 4th pixel for fast, accurate variance calculation
    for (let i = 0; i < pixels.length; i += 16) {
      const r = pixels[i]!;
      const g = pixels[i + 1]!;
      const b = pixels[i + 2]!;
      colors.add(((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2));
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sumLuma += luma;
      sumLumaSq += luma * luma;
      if ((r > 10 || g > 10 || b > 10) && (r < 245 || g < 245 || b < 245)) {
        nonExtremeCount++;
      }
      sampled++;
    }

    const mean = sumLuma / sampled;
    const variance = Math.max(0, sumLumaSq / sampled - mean * mean);
    return {
      width,
      height,
      uniqueColors: colors.size,
      lumaStdDev: Math.sqrt(variance),
      nonWhiteNonBlackRatio: nonExtremeCount / sampled,
    };
  } finally {
    img!.delete();
  }
}

async function waitForPageRender(
  cdp: CdpClient,
  expectedTextSnippets: string[],
  timeoutMs = 25_000
): Promise<{
  wsStatus: string;
  gpuBackend: string;
  fontStatus: string;
  paintText: string;
  targetPill: string;
  a11yText: string;
}> {
  const deadline = Date.now() + timeoutMs;
  let lastState = {
    wsStatus: '',
    gpuBackend: '',
    fontStatus: '',
    paintText: '',
    targetPill: '',
    a11yText: '',
  };

  while (Date.now() < deadline) {
    const evalRes = await cdp.send<{ result: { value: string } }>('Runtime.evaluate', {
      expression: `JSON.stringify({
        wsStatus: document.getElementById('pill-ws')?.textContent || '',
        gpuBackend: document.getElementById('pill-gpu')?.textContent || '',
        fontStatus: document.getElementById('pill-font')?.textContent || '',
        paintText: document.getElementById('m-paint')?.textContent || '',
        targetPill: document.getElementById('pill-target')?.textContent || '',
        a11yText: document.getElementById('a11y-tree')?.textContent || ''
      })`,
      returnByValue: true,
    });
    lastState = JSON.parse(evalRes.result.value);

    const wsReady = lastState.wsStatus.includes('WS: Connected');
    const skiaReady = lastState.gpuBackend.includes('Skia-CanvasKit');
    const paintReady =
      lastState.paintText.length > 0 &&
      lastState.paintText !== '-' &&
      lastState.paintText.includes('ms');
    const snippetsReady = expectedTextSnippets.every((s) =>
      lastState.a11yText.includes(s)
    );

    if (wsReady && skiaReady && paintReady && snippetsReady) {
      // Allow 2 animation frames for Skia canvas flush
      await Bun.sleep(300);
      return lastState;
    }
    await Bun.sleep(150);
  }

  throw new Error(
    `Timed out waiting for browser render (${expectedTextSnippets.join(', ')}). Last state: ${JSON.stringify(lastState)}`
  );
}

describe('M5 — 64-bit Wasm Semantics, Deferred SDK HTTP 206 Split Loading & Real Headless Chrome Skia/WebGPU Execution', () => {
  test('1. openpeach_engine.wasm exports 64-bit Wasm semantics + 32-bit browser pointer narrowing (< 8 KB)', async () => {
    const stat = fs.statSync(WASM_PATH);
    expect(stat.size).toBeGreaterThan(256);
    expect(stat.size).toBeLessThan(8192);

    const bytes = fs.readFileSync(WASM_PATH);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const wasm = instance.exports as OpenPeachWasm64Exports;

    // 64-bit left shift: 1 << 40 == 1_099_511_627_776 (no 32-bit overflow to 0)
    expect(wasm.op_wasm_int64_shl(1n, 40n)).toBe(1_099_511_627_776n);
    expect(wasm.op_wasm_int64_shl(1n, 0n)).toBe(1n);
    expect(wasm.op_wasm_int64_shl(3n, 33n)).toBe(25_769_803_776n);
    expect(wasm.op_wasm_int64_shl(1n, 64n)).toBe(0n);
    expect(wasm.op_wasm_int64_shl(1n, -1n)).toBe(0n);

    // 64-bit float-to-int: Int(1.79e12) == 1_790_000_000_000 (no 32-bit trap)
    expect(wasm.op_wasm_int64_from_f64(1.79e12)).toBe(1_790_000_000_000n);
    expect(wasm.op_wasm_int64_from_f64(-1.79e12)).toBe(-1_790_000_000_000n);
    expect(wasm.op_wasm_int64_from_f64(Number.NaN)).toBe(0n);
    expect(wasm.op_wasm_int64_from_f64(Number.POSITIVE_INFINITY)).toBe(0n);

    // 64-bit iOS MemoryLayout<Int>.size == 8
    expect(wasm.op_wasm_size_t_bytes()).toBe(8);

    // 64-bit -> 32-bit browser linear memory pointer narrowing at browser boundary
    expect(wasm.op_wasm_narrow_ptr64_to_32(0x0000_0000_0010_4000n) >>> 0).toBe(0x0010_4000);
    expect(wasm.op_wasm_narrow_ptr64_to_32(0xffff_ffffn) >>> 0).toBe(0xffff_ffff);
    // Above 4 GiB cap -> error sentinel 0
    expect(wasm.op_wasm_narrow_ptr64_to_32(0x1_0000_0000n) >>> 0).toBe(0);
    expect(wasm.op_wasm_narrow_ptr64_to_32(0x0000_6000_0001_2340n) >>> 0).toBe(0);
  });

  test(
    '2. Live Bun Server serves HTTP 206 Deferred SDK Pack, passes ByteBudgetGuard, and renders BOTH M3 SwiftUI-Landmarks & M4 React Native in real Headless Chrome (Skia-CanvasKit)',
    async () => {
      // Ensure evidence directory exists
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

      // Start real OpenPeach Bun server on port 4305
      const serverProc = Bun.spawn(
        ['bun', CLI_PATH, 'serve', '--port', String(TEST_PORT), '--target', 'demo'],
        {
          cwd: REPO_ROOT,
          stdout: 'pipe',
          stderr: 'pipe',
        }
      );

      let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
      let chromeUserDataDir: string | null = null;
      let cdp: CdpClient | null = null;

      try {
        await waitForServerReady(BASE_URL);

        // --- Part A: Deferred SDK Split Loading & HTTP 206 Partial Content ---
        const manifestRes = await fetch(`${BASE_URL}/sdk/manifest.json`);
        expect(manifestRes.status).toBe(200);
        const manifest = (await manifestRes.json()) as SplitSdkManifest;

        expect(manifest.version).toBe('1.0');
        expect(manifest.packEndpoint).toBe('/sdk/deferred-pack.bin');
        expect(manifest.startup.map((m) => m.name)).toEqual([
          'openpeach_engine.wasm',
          'SwiftUI-Core',
        ]);
        expect(manifest.deferred.map((m) => m.name)).toEqual([
          'MapKit',
          'StoreKit',
          'AVFoundation',
          'UnicodeTables',
        ]);

        // Fetch every deferred module via real HTTP Range: bytes=<start>-<end>
        for (const entry of manifest.deferred) {
          const rangeStart = entry.offset;
          const rangeEnd = entry.offset + entry.length - 1;
          const rangeRes = await fetch(`${BASE_URL}/sdk/deferred-pack.bin`, {
            headers: { Range: `bytes=${rangeStart}-${rangeEnd}` },
          });

          expect(rangeRes.status).toBe(206);
          expect(rangeRes.headers.get('accept-ranges')).toBe('bytes');
          expect(rangeRes.headers.get('content-range')).toBe(
            `bytes ${rangeStart}-${rangeEnd}/${manifest.deferredByteSize}`
          );

          const sliceBytes = new Uint8Array(await rangeRes.arrayBuffer());
          expect(sliceBytes.byteLength).toBe(entry.length);

          const sliceHash = crypto.createHash('sha256').update(sliceBytes).digest('hex');
          expect(sliceHash).toBe(entry.sha256);

          if (entry.name === 'MapKit') {
            const parsed = JSON.parse(new TextDecoder().decode(sliceBytes));
            expect(parsed.module).toBe('MapKit');
            expect(parsed.symbols).toContain('MKCoordinateRegion');
          } else if (entry.name === 'UnicodeTables') {
            const magic = new TextDecoder().decode(sliceBytes.subarray(0, 8));
            expect(magic).toBe('OPUT0001');
          }
        }

        // Verify out-of-bounds range returns HTTP 416 Range Not Satisfiable
        const badRangeRes = await fetch(`${BASE_URL}/sdk/deferred-pack.bin`, {
          headers: { Range: 'bytes=99999999-99999999' },
        });
        expect(badRangeRes.status).toBe(416);

        // --- Part B: ByteBudgetGuard Enforcement & Report Emission ---
        const pack = buildSplitSdkPack({ repoRoot: REPO_ROOT });
        const budgetSummary = evaluateSplitSdkBudget(pack, {
          reportOutPath: BUDGET_REPORT_PATH,
        });
        expect(budgetSummary.passed).toBe(true);
        expect(budgetSummary.wasmSizeBytes).toBeLessThan(8192);
        expect(budgetSummary.startupTotalBytes).toBeLessThan(65_536);
        expect(budgetSummary.combinedTotalBytes).toBeLessThan(10 * 1024 * 1024);
        expect(fs.existsSync(BUDGET_REPORT_PATH)).toBe(true);

        // --- Part C: Real Headless Chrome WebGPU/Skia Execution (M3 + M4) ---
        const chrome = await launchHeadlessChrome();
        chromeProc = chrome.proc;
        chromeUserDataDir = chrome.userDataDir;

        const cdpBase = ['http:', '', `127.0.0.1:${chrome.debugPort}`].join('/');
        const targetsRes = await fetch(`${cdpBase}/json/list`);
        const targets = (await targetsRes.json()) as Array<{
          type: string;
          webSocketDebuggerUrl: string;
        }>;
        const pageTarget = targets.find((t) => t.type === 'page');
        expect(pageTarget).toBeDefined();

        cdp = new CdpClient(pageTarget!.webSocketDebuggerUrl);
        await cdp.connect();

        const consoleErrors: string[] = [];
        const pageExceptions: string[] = [];

        cdp.on('Runtime.consoleAPICalled', (params) => {
          if (params.type === 'error') {
            const text = (params.args || [])
              .map((a: any) => a.value ?? a.description ?? '')
              .join(' ');
            consoleErrors.push(text);
          }
        });
        cdp.on('Runtime.exceptionThrown', (params) => {
          pageExceptions.push(
            params.exceptionDetails?.exception?.description ||
              params.exceptionDetails?.text ||
              'Unknown exception'
          );
        });

        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1280,
          height: 960,
          deviceScaleFactor: 2,
          mobile: false,
        });

        // 1) M3 SwiftUI-Landmarks live browser execution
        await cdp.send('Page.navigate', { url: `${BASE_URL}/?target=landmarks` });
        const landmarksState = await waitForPageRender(cdp, ['Landmarks', 'Turtle Rock']);
        expect(landmarksState.gpuBackend).toContain('Skia-CanvasKit');

        const landmarksShot = await cdp.send<{ data: string }>('Page.captureScreenshot', {
          format: 'png',
        });
        const landmarksPng = new Uint8Array(Buffer.from(landmarksShot.data, 'base64'));
        fs.writeFileSync(LANDMARKS_SCREENSHOT_PATH, landmarksPng);

        const landmarksStats = await analyzePngVariance(landmarksPng);
        expect(landmarksStats.width).toBeGreaterThanOrEqual(1280);
        expect(landmarksStats.height).toBeGreaterThanOrEqual(960);
        expect(landmarksStats.uniqueColors).toBeGreaterThan(100);
        expect(landmarksStats.lumaStdDev).toBeGreaterThan(20);

        // 2) M4 React Native external Expo blank app live browser execution
        await cdp.send('Page.navigate', { url: `${BASE_URL}/?target=rn-external` });
        const rnState = await waitForPageRender(cdp, ['Universal React with Expo']);
        expect(rnState.gpuBackend).toContain('Skia-CanvasKit');

        const rnShot = await cdp.send<{ data: string }>('Page.captureScreenshot', {
          format: 'png',
        });
        const rnPng = new Uint8Array(Buffer.from(rnShot.data, 'base64'));
        fs.writeFileSync(RN_SCREENSHOT_PATH, rnPng);

        const rnStats = await analyzePngVariance(rnPng);
        expect(rnStats.width).toBeGreaterThanOrEqual(1280);
        expect(rnStats.height).toBeGreaterThanOrEqual(960);
        expect(rnStats.uniqueColors).toBeGreaterThan(50);
        expect(rnStats.lumaStdDev).toBeGreaterThan(15);

        // 0 console errors & 0 uncaught page exceptions across both M3 & M4 loads
        expect(consoleErrors).toEqual([]);
        expect(pageExceptions).toEqual([]);
      } finally {
        if (cdp) {
          cdp.close();
        }
        if (chromeProc) {
          try {
            chromeProc.kill('SIGTERM');
            await Promise.race([chromeProc.exited, Bun.sleep(2000)]);
            chromeProc.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
        if (chromeUserDataDir) {
          try {
            fs.rmSync(chromeUserDataDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
        }
        try {
          serverProc.kill('SIGTERM');
          await Promise.race([serverProc.exited, Bun.sleep(2000)]);
          serverProc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    },
    60_000
  );
});
