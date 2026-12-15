import { describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const WASM_PATH = path.join(REPO_ROOT, 'packages/web/public/openpeach_swift.wasm');
const EVIDENCE_DIR = path.join(
  REPO_ROOT,
  '.omo/ulw-loop/openpeach-deep-parity-20261215-2207/evidence'
);
const REPORT_PATH = path.join(EVIDENCE_DIR, 'g3-swiftwasm-report.json');
const CHROME_BINARY = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TEST_PORT = 4315;
const BASE_URL = ['http:', '', `127.0.0.1:${TEST_PORT}`].join('/');

interface SwiftWasmReport {
  runtime: string;
  int64Shift1By40: number;
  int64From1_79e12: number;
  int64ByteSize: number;
  pointerByteSize: number;
  springStep1Position: number;
  springStep60Position: number;
  springStep60Velocity: number;
  landmarkCount: number;
  favoriteCount: number;
  featuredCount: number;
  favoriteNames: string[];
  featuredNames: string[];
  categoryCounts: Record<string, number>;
  firstLandmarkName: string;
  firstLandmarkPark: string;
  firstLandmarkLatitude: number;
  firstLandmarkLongitude: number;
}

interface SwiftWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  _start(): void;
  op_swift_int64_shl(val: bigint, shift: bigint): bigint;
  op_swift_int64_from_f64(val: number): bigint;
  op_swift_spring_step(
    pos: number,
    vel: number,
    target: number,
    stiffness: number,
    damping: number,
    dt: number
  ): number;
  op_swift_landmark_count(): number;
  op_swift_favorite_count(): number;
}

class WasiExit extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`WASI proc_exit(${code})`);
    this.code = code;
  }
}

function createWasiShim() {
  let memory: WebAssembly.Memory | null = null;
  const stdoutChunks: Uint8Array[] = [];
  const stderrChunks: Uint8Array[] = [];

  const EBADF = 8;
  const ENOSYS = 52;

  const getView = () => new DataView(memory!.buffer);
  const getBytes = () => new Uint8Array(memory!.buffer);

  const imports: Record<string, (...args: any[]) => any> = {
    args_sizes_get(argcPtr: number, argvBufSizePtr: number) {
      const view = getView();
      view.setUint32(argcPtr, 0, true);
      view.setUint32(argvBufSizePtr, 0, true);
      return 0;
    },
    args_get() {
      return 0;
    },
    environ_sizes_get(countPtr: number, bufSizePtr: number) {
      const view = getView();
      view.setUint32(countPtr, 0, true);
      view.setUint32(bufSizePtr, 0, true);
      return 0;
    },
    environ_get() {
      return 0;
    },
    clock_res_get(_clockId: number, resPtr: number) {
      getView().setBigUint64(resPtr, 1_000_000n, true);
      return 0;
    },
    clock_time_get(_clockId: number, _precision: bigint, timePtr: number) {
      const ns = BigInt(Date.now()) * 1_000_000n;
      getView().setBigUint64(timePtr, ns, true);
      return 0;
    },
    fd_write(fd: number, iovsPtr: number, iovsLen: number, nwrittenPtr: number) {
      const view = getView();
      const mem = getBytes();
      let written = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovsPtr + i * 8, true);
        const len = view.getUint32(iovsPtr + i * 8 + 4, true);
        const slice = mem.slice(ptr, ptr + len);
        if (fd === 1) {
          stdoutChunks.push(slice);
        } else if (fd === 2) {
          stderrChunks.push(slice);
        }
        written += len;
      }
      view.setUint32(nwrittenPtr, written, true);
      return 0;
    },
    fd_fdstat_get(fd: number, statPtr: number) {
      if (fd > 2) return EBADF;
      const view = getView();
      view.setUint8(statPtr, 2); // CHARACTER_DEVICE
      view.setUint16(statPtr + 2, 0, true);
      view.setBigUint64(statPtr + 8, 0n, true);
      view.setBigUint64(statPtr + 16, 0n, true);
      return 0;
    },
    fd_prestat_get() {
      return EBADF;
    },
    fd_prestat_dir_name() {
      return EBADF;
    },
    fd_close() {
      return 0;
    },
    fd_fdstat_set_flags() {
      return ENOSYS;
    },
    fd_filestat_get() {
      return EBADF;
    },
    fd_filestat_set_size() {
      return ENOSYS;
    },
    fd_filestat_set_times() {
      return ENOSYS;
    },
    fd_pread() {
      return ENOSYS;
    },
    fd_read() {
      return ENOSYS;
    },
    fd_readdir() {
      return ENOSYS;
    },
    fd_seek() {
      return ENOSYS;
    },
    fd_sync() {
      return 0;
    },
    fd_tell() {
      return ENOSYS;
    },
    path_create_directory() {
      return ENOSYS;
    },
    path_filestat_get() {
      return ENOSYS;
    },
    path_filestat_set_times() {
      return ENOSYS;
    },
    path_link() {
      return ENOSYS;
    },
    path_open() {
      return ENOSYS;
    },
    path_readlink() {
      return ENOSYS;
    },
    path_remove_directory() {
      return ENOSYS;
    },
    path_rename() {
      return ENOSYS;
    },
    path_symlink() {
      return ENOSYS;
    },
    path_unlink_file() {
      return ENOSYS;
    },
    poll_oneoff() {
      return ENOSYS;
    },
    proc_exit(code: number) {
      throw new WasiExit(code);
    },
    random_get(bufPtr: number, bufLen: number) {
      const mem = getBytes();
      crypto.getRandomValues(mem.subarray(bufPtr, bufPtr + bufLen));
      return 0;
    },
  };

  return {
    imports: { wasi_snapshot_preview1: imports },
    bindMemory(mem: WebAssembly.Memory) {
      memory = mem;
    },
    getStdout(): string {
      const total = stdoutChunks.reduce((acc, c) => acc + c.byteLength, 0);
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const c of stdoutChunks) {
        merged.set(c, offset);
        offset += c.byteLength;
      }
      return new TextDecoder().decode(merged).trim();
    },
    getStderr(): string {
      const total = stderrChunks.reduce((acc, c) => acc + c.byteLength, 0);
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const c of stderrChunks) {
        merged.set(c, offset);
        offset += c.byteLength;
      }
      return new TextDecoder().decode(merged).trim();
    },
  };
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
      }, 20_000);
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

async function launchHeadlessChrome(): Promise<{
  proc: ReturnType<typeof Bun.spawn>;
  debugPort: number;
  userDataDir: string;
}> {
  if (!fs.existsSync(CHROME_BINARY)) {
    throw new Error(`Google Chrome binary not found at ${CHROME_BINARY}`);
  }
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-g3-chrome-'));
  const proc = Bun.spawn(
    [
      CHROME_BINARY,
      '--headless=new',
      '--remote-debugging-port=0',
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
          // wait for DevTools HTTP listener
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

function buildChromeHarnessHtml(): string {
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>OpenPeach G3 SwiftWasm Harness</title></head>
<body>
<pre id="status">loading</pre>
<script type="module">
class WasiExit extends Error {
  constructor(code) {
    super('WASI proc_exit(' + code + ')');
    this.code = code;
  }
}

async function run() {
  let memory = null;
  const stdoutChunks = [];
  const stderrChunks = [];
  const EBADF = 8;
  const ENOSYS = 52;
  const getView = () => new DataView(memory.buffer);
  const getBytes = () => new Uint8Array(memory.buffer);

  const wasi = {
    args_sizes_get(argcPtr, argvBufSizePtr) {
      const v = getView();
      v.setUint32(argcPtr, 0, true);
      v.setUint32(argvBufSizePtr, 0, true);
      return 0;
    },
    args_get() { return 0; },
    environ_sizes_get(countPtr, bufSizePtr) {
      const v = getView();
      v.setUint32(countPtr, 0, true);
      v.setUint32(bufSizePtr, 0, true);
      return 0;
    },
    environ_get() { return 0; },
    clock_res_get(_id, resPtr) {
      getView().setBigUint64(resPtr, 1000000n, true);
      return 0;
    },
    clock_time_get(_id, _prec, timePtr) {
      getView().setBigUint64(timePtr, BigInt(Date.now()) * 1000000n, true);
      return 0;
    },
    fd_write(fd, iovsPtr, iovsLen, nwrittenPtr) {
      const v = getView();
      const mem = getBytes();
      let written = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = v.getUint32(iovsPtr + i * 8, true);
        const len = v.getUint32(iovsPtr + i * 8 + 4, true);
        const slice = mem.slice(ptr, ptr + len);
        if (fd === 1) stdoutChunks.push(slice);
        else if (fd === 2) stderrChunks.push(slice);
        written += len;
      }
      v.setUint32(nwrittenPtr, written, true);
      return 0;
    },
    fd_fdstat_get(fd, statPtr) {
      if (fd > 2) return EBADF;
      const v = getView();
      v.setUint8(statPtr, 2);
      v.setUint16(statPtr + 2, 0, true);
      v.setBigUint64(statPtr + 8, 0n, true);
      v.setBigUint64(statPtr + 16, 0n, true);
      return 0;
    },
    fd_prestat_get() { return EBADF; },
    fd_prestat_dir_name() { return EBADF; },
    fd_close() { return 0; },
    fd_fdstat_set_flags() { return ENOSYS; },
    fd_filestat_get() { return EBADF; },
    fd_filestat_set_size() { return ENOSYS; },
    fd_filestat_set_times() { return ENOSYS; },
    fd_pread() { return ENOSYS; },
    fd_read() { return ENOSYS; },
    fd_readdir() { return ENOSYS; },
    fd_seek() { return ENOSYS; },
    fd_sync() { return 0; },
    fd_tell() { return ENOSYS; },
    path_create_directory() { return ENOSYS; },
    path_filestat_get() { return ENOSYS; },
    path_filestat_set_times() { return ENOSYS; },
    path_link() { return ENOSYS; },
    path_open() { return ENOSYS; },
    path_readlink() { return ENOSYS; },
    path_remove_directory() { return ENOSYS; },
    path_rename() { return ENOSYS; },
    path_symlink() { return ENOSYS; },
    path_unlink_file() { return ENOSYS; },
    poll_oneoff() { return ENOSYS; },
    proc_exit(code) { throw new WasiExit(code); },
    random_get(bufPtr, bufLen) {
      crypto.getRandomValues(getBytes().subarray(bufPtr, bufPtr + bufLen));
      return 0;
    },
  };

  const res = await fetch('/openpeach_swift.wasm');
  const bytes = await res.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {
    wasi_snapshot_preview1: wasi,
  });
  memory = instance.exports.memory;

  let exitCode = 0;
  try {
    instance.exports._start();
  } catch (err) {
    if (err instanceof WasiExit) {
      exitCode = err.code;
    } else {
      throw err;
    }
  }

  const total = stdoutChunks.reduce((acc, c) => acc + c.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of stdoutChunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  const stdout = new TextDecoder().decode(merged).trim();
  const report = JSON.parse(stdout);

  const cdeclResults = {
    int64Shift1By40: instance.exports.op_swift_int64_shl(1n, 40n).toString(),
    int64From1_79e12: instance.exports.op_swift_int64_from_f64(1.79e12).toString(),
    springStep1: instance.exports.op_swift_spring_step(0, 0, 100, 300, 24, 1 / 60),
    landmarkCount: instance.exports.op_swift_landmark_count(),
    favoriteCount: instance.exports.op_swift_favorite_count(),
  };

  window.__SWIFT_WASM_RESULT__ = {
    ok: true,
    exitCode,
    report,
    cdeclResults,
    userAgent: navigator.userAgent,
  };
  document.getElementById('status').textContent = 'done';
}

run().catch((err) => {
  window.__SWIFT_WASM_RESULT__ = {
    ok: false,
    error: String(err && err.stack ? err.stack : err),
  };
  document.getElementById('status').textContent = 'error';
});
</script>
</body>
</html>`;
}

function assertSwiftReport(report: SwiftWasmReport) {
  expect(report.runtime).toBe('OpenPeachSwiftWasm');
  expect(report.int64Shift1By40).toBe(1_099_511_627_776);
  expect(report.int64From1_79e12).toBe(1_790_000_000_000);
  expect(report.int64ByteSize).toBe(8);
  expect(report.pointerByteSize).toBe(4);
  expect(report.springStep1Position).toBeCloseTo(8.333333333333334, 6);
  expect(report.springStep60Position).toBeGreaterThan(99.5);
  expect(report.springStep60Position).toBeLessThan(100.5);
  expect(Math.abs(report.springStep60Velocity)).toBeLessThan(0.05);
  expect(report.landmarkCount).toBe(12);
  expect(report.favoriteCount).toBe(3);
  expect(report.featuredCount).toBe(3);
  expect(report.favoriteNames).toEqual([
    'Turtle Rock',
    'Chilkoot Trail',
    'St. Mary Lake',
  ]);
  expect(report.featuredNames).toEqual([
    'Turtle Rock',
    'St. Mary Lake',
    'Charley Rivers',
  ]);
  expect(report.categoryCounts).toEqual({
    Lakes: 6,
    Mountains: 3,
    Rivers: 3,
  });
  expect(report.firstLandmarkName).toBe('Turtle Rock');
  expect(report.firstLandmarkPark).toBe('Joshua Tree National Park');
  expect(report.firstLandmarkLatitude).toBeCloseTo(34.011286, 6);
  expect(report.firstLandmarkLongitude).toBeCloseTo(-116.166868, 6);
}

describe('G3 — Official SwiftWasm SDK Provisioning & Real Swift-to-WebAssembly Execution (Bun + Headless Chrome)', () => {
  const swiftlySwift = path.join(os.homedir(), '.swiftly/bin/swift');

  test('1. Official SwiftWasm SDK is installed and default Xcode swift remains untouched', () => {
    const swiftBinary = fs.existsSync(swiftlySwift) ? swiftlySwift : 'swift';
    const sdkListProc = Bun.spawnSync([swiftBinary, 'sdk', 'list'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(sdkListProc.exitCode).toBe(0);
    const sdkList = sdkListProc.stdout.toString().trim().split(/\r?\n/).filter(Boolean);
    const wasmSdk = sdkList.find((id) => id.includes('wasm'));
    expect(wasmSdk).toBeDefined();
    expect(sdkList).toContain('swift-6.4.3-RELEASE_wasm');

    // Verify default system Xcode swift is untouched
    const sysSwiftProc = Bun.spawnSync(['/usr/bin/swift', '--version'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(sysSwiftProc.exitCode).toBe(0);
    expect(sysSwiftProc.stdout.toString()).toContain('Apple Swift version');
  }, 30_000);

  test('2. packages/web/public/openpeach_swift.wasm is a valid Swift-compiled Wasm binary and executes in Bun', async () => {
    expect(fs.existsSync(WASM_PATH)).toBe(true);
    const bytes = new Uint8Array(fs.readFileSync(WASM_PATH));
    expect(bytes.byteLength).toBeGreaterThan(64 * 1024);

    // Valid WebAssembly magic header \0asm + version 1
    expect(bytes[0]).toBe(0x00);
    expect(bytes[1]).toBe(0x61);
    expect(bytes[2]).toBe(0x73);
    expect(bytes[3]).toBe(0x6d);
    expect(bytes[4]).toBe(0x01);
    expect(bytes[5]).toBe(0x00);
    expect(bytes[6]).toBe(0x00);
    expect(bytes[7]).toBe(0x00);

    const mod = await WebAssembly.compile(bytes);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('_start');
    expect(exportNames).toContain('memory');
    expect(exportNames).toContain('op_swift_int64_shl');
    expect(exportNames).toContain('op_swift_int64_from_f64');
    expect(exportNames).toContain('op_swift_spring_step');
    expect(exportNames).toContain('op_swift_landmark_count');
    expect(exportNames).toContain('op_swift_favorite_count');

    const wasi = createWasiShim();
    const instance = await WebAssembly.instantiate(mod, wasi.imports);
    const exports = instance.exports as SwiftWasmExports;
    wasi.bindMemory(exports.memory);

    let exitCode = 0;
    try {
      exports._start();
    } catch (err) {
      if (err instanceof WasiExit) {
        exitCode = err.code;
      } else {
        throw err;
      }
    }

    expect(exitCode).toBe(0);
    const stdout = wasi.getStdout();
    expect(stdout.length).toBeGreaterThan(0);
    const report = JSON.parse(stdout) as SwiftWasmReport;
    assertSwiftReport(report);

    // Direct C-ABI @_cdecl calls into Swift-compiled Wasm
    expect(exports.op_swift_int64_shl(1n, 40n)).toBe(1_099_511_627_776n);
    expect(exports.op_swift_int64_from_f64(1.79e12)).toBe(1_790_000_000_000n);
    expect(exports.op_swift_spring_step(0, 0, 100, 300, 24, 1 / 60)).toBeCloseTo(
      8.333333333333334,
      6
    );
    expect(exports.op_swift_landmark_count()).toBe(12);
    expect(exports.op_swift_favorite_count()).toBe(3);
  }, 30_000);

  test(
    '3. Headless Google Chrome instantiates & executes openpeach_swift.wasm and emits g3-swiftwasm-report.json',
    async () => {
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

      const swiftBinary = fs.existsSync(swiftlySwift) ? swiftlySwift : 'swift';
      const sdkList = Bun.spawnSync([swiftBinary, 'sdk', 'list'], { stdout: 'pipe' })
        .stdout.toString()
        .trim()
        .split(/\r?\n/)
        .filter(Boolean);
      const swiftlyVersion = Bun.spawnSync([swiftBinary, '--version'], { stdout: 'pipe' })
        .stdout.toString()
        .trim();
      const systemSwiftVersion = Bun.spawnSync(['/usr/bin/swift', '--version'], {
        stdout: 'pipe',
      })
        .stdout.toString()
        .trim();

      const wasmBytes = fs.readFileSync(WASM_PATH);
      const wasmSha256 = crypto.createHash('sha256').update(wasmBytes).digest('hex');
      const wasmMod = await WebAssembly.compile(wasmBytes);
      const wasmExports = WebAssembly.Module.exports(wasmMod).map((e) => e.name);

      // Run in Bun for side-by-side parity record
      const wasi = createWasiShim();
      const bunInstance = await WebAssembly.instantiate(wasmMod, wasi.imports);
      const bunExports = bunInstance.exports as SwiftWasmExports;
      wasi.bindMemory(bunExports.memory);
      let bunExitCode = 0;
      try {
        bunExports._start();
      } catch (err) {
        if (err instanceof WasiExit) bunExitCode = err.code;
        else throw err;
      }
      const bunReport = JSON.parse(wasi.getStdout()) as SwiftWasmReport;
      const bunCdecl = {
        int64Shift1By40: bunExports.op_swift_int64_shl(1n, 40n).toString(),
        int64From1_79e12: bunExports.op_swift_int64_from_f64(1.79e12).toString(),
        springStep1: bunExports.op_swift_spring_step(0, 0, 100, 300, 24, 1 / 60),
        landmarkCount: bunExports.op_swift_landmark_count(),
        favoriteCount: bunExports.op_swift_favorite_count(),
      };

      const harnessHtml = buildChromeHarnessHtml();
      const server = Bun.serve({
        port: TEST_PORT,
        hostname: '127.0.0.1',
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === '/openpeach_swift.wasm') {
            return new Response(Bun.file(WASM_PATH), {
              headers: { 'Content-Type': 'application/wasm' },
            });
          }
          return new Response(harnessHtml, {
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        },
      });

      let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
      let chromeUserDataDir: string | null = null;
      let cdp: CdpClient | null = null;

      try {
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
        await cdp.send('Page.navigate', { url: `${BASE_URL}/` });

        let chromeResult: any = null;
        const deadline = Date.now() + 30_000;
        while (Date.now() < deadline) {
          const evalRes = await cdp.send<{ result: { value?: string } }>(
            'Runtime.evaluate',
            {
              expression: `window.__SWIFT_WASM_RESULT__ ? JSON.stringify(window.__SWIFT_WASM_RESULT__) : ''`,
              returnByValue: true,
            }
          );
          if (evalRes.result.value) {
            chromeResult = JSON.parse(evalRes.result.value);
            break;
          }
          await Bun.sleep(100);
        }

        expect(chromeResult).not.toBeNull();
        expect(chromeResult.ok).toBe(true);
        expect(chromeResult.exitCode).toBe(0);
        assertSwiftReport(chromeResult.report as SwiftWasmReport);
        expect(chromeResult.cdeclResults).toEqual(bunCdecl);
        expect(chromeResult.report).toEqual(bunReport);
        expect(consoleErrors).toEqual([]);
        expect(pageExceptions).toEqual([]);

        const evidenceReport = {
          gate: 'G3',
          timestamp: new Date().toISOString(),
          sdkId: 'swift-6.4.3-RELEASE_wasm',
          installedSdks: sdkList,
          swiftlyToolchainVersion: swiftlyVersion,
          systemSwiftVersion,
          wasmPath: 'packages/web/public/openpeach_swift.wasm',
          wasmSizeBytes: wasmBytes.byteLength,
          wasmSha256,
          wasmExports,
          bunExecution: {
            exitCode: bunExitCode,
            report: bunReport,
            cdeclResults: bunCdecl,
          },
          chromeExecution: {
            exitCode: chromeResult.exitCode,
            report: chromeResult.report,
            cdeclResults: chromeResult.cdeclResults,
            consoleErrors,
            pageExceptions,
            userAgent: chromeResult.userAgent,
          },
          passed: true,
        };

        fs.writeFileSync(REPORT_PATH, JSON.stringify(evidenceReport, null, 2) + '\n');
        expect(fs.existsSync(REPORT_PATH)).toBe(true);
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
        server.stop(true);
      }
    },
    60_000
  );
});
