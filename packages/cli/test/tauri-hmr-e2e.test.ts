import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  HmrErrorMessage,
  ServerStreamMessage,
  TauriReloadMessage,
} from '../../streaming/src/protocol.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const TAURI_FIXTURE_DIR = path.join(REPO_ROOT, 'examples/tauri-demo-app');

const tempDirs: string[] = [];

function getEphemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Could not acquire ephemeral port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

async function copyTauriFixtureWithFreePort(prefix: string): Promise<string> {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.cpSync(TAURI_FIXTURE_DIR, dest, { recursive: true });
  tempDirs.push(dest);

  const devPort = await getEphemeralPort();
  const confPath = path.join(dest, 'src-tauri', 'tauri.conf.json');
  const conf = JSON.parse(fs.readFileSync(confPath, 'utf8')) as {
    build: { devUrl: string; beforeDevCommand: string; frontendDist: string };
    [key: string]: unknown;
  };
  conf.build.devUrl = `http://127.0.0.1:${devPort}`;
  conf.build.beforeDevCommand = `PORT=${devPort} bun run dev-server.ts`;
  fs.writeFileSync(confPath, JSON.stringify(conf, null, 2) + '\n', 'utf8');

  return dest;
}

function listAllRelativeFiles(rootDir: string, dir: string = rootDir): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listAllRelativeFiles(rootDir, full));
    } else if (entry.isFile()) {
      out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

function listTauriBridgePids(): number[] {
  const res = Bun.spawnSync(['pgrep', '-f', 'openpeach-tauri-bridge'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (res.exitCode !== 0) return [];
  return res.stdout
    .toString('utf8')
    .trim()
    .split(/\s+/)
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n > 0);
}

interface SpawnedCli {
  proc: Bun.Subprocess;
  port: number;
  stop: () => Promise<void>;
}

async function spawnOpenPeachRun(
  projectDir: string,
  extraArgs: string[] = [],
  startupTimeoutMs = 90_000
): Promise<SpawnedCli> {
  const proc = Bun.spawn(['bun', CLI_ENTRY, 'run', projectDir, '--port', '0', ...extraArgs], {
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let stdoutBuf = '';
  let port = 0;

  const deadline = Date.now() + startupTimeoutMs;
  while (Date.now() < deadline) {
    const readPromise = reader.read();
    const timeoutPromise = new Promise<{ value: undefined; done: true }>((resolve) =>
      setTimeout(() => resolve({ value: undefined, done: true }), Math.max(50, deadline - Date.now()))
    );
    const { value, done } = await Promise.race([readPromise, timeoutPromise]);
    if (done || !value) break;
    stdoutBuf += decoder.decode(value, { stream: true });
    const match = /http:\/\/127\.0\.0\.1:(\d+)/.exec(stdoutBuf);
    if (match) {
      port = Number(match[1]);
      break;
    }
  }
  reader.releaseLock();

  if (!port) {
    proc.kill('SIGKILL');
    await proc.exited;
    const stderrText = await new Response(proc.stderr).text();
    throw new Error(
      `openpeach run did not emit listening URL within ${startupTimeoutMs}ms.\nstdout:\n${stdoutBuf}\nstderr:\n${stderrText}`
    );
  }

  return {
    proc,
    port,
    async stop() {
      if (proc.exitCode === null) {
        proc.kill('SIGTERM');
        await Promise.race([proc.exited, Bun.sleep(10_000)]);
        if (proc.exitCode === null) {
          proc.kill('SIGKILL');
          await proc.exited;
        }
      }
    },
  };
}

function connectWsCollector(port: number): Promise<{
  ws: WebSocket;
  messages: ServerStreamMessage[];
  waitFor: <T extends ServerStreamMessage>(
    predicate: (msg: ServerStreamMessage) => msg is T,
    startIndex: number,
    timeoutMs?: number
  ) => Promise<T>;
  close: () => void;
}> {
  return new Promise((resolve, reject) => {
    const messages: ServerStreamMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

    const openTimer = setTimeout(() => {
      reject(new Error(`WebSocket failed to connect to ws://127.0.0.1:${port}/ws`));
    }, 10_000);

    ws.addEventListener('open', () => {
      clearTimeout(openTimer);
      resolve({
        ws,
        messages,
        async waitFor<T extends ServerStreamMessage>(
          predicate: (msg: ServerStreamMessage) => msg is T,
          startIndex: number,
          timeoutMs = 90_000
        ): Promise<T> {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            for (let i = startIndex; i < messages.length; i++) {
              const candidate = messages[i]!;
              if (predicate(candidate)) return candidate;
            }
            await Bun.sleep(50);
          }
          throw new Error(
            `Timed out after ${timeoutMs}ms waiting for WS message (seen ${messages.length - startIndex} since ${startIndex}): ${JSON.stringify(messages.slice(startIndex))}`
          );
        },
        close() {
          try {
            ws.close();
          } catch {
            // ignore
          }
        },
      });
    });

    ws.addEventListener('message', (event) => {
      try {
        const parsed = JSON.parse(String(event.data)) as ServerStreamMessage;
        messages.push(parsed);
      } catch {
        // ignore
      }
    });

    ws.addEventListener('error', (err) => {
      clearTimeout(openTimer);
      reject(err);
    });
  });
}

afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Tauri v2 Live HMR E2E', () => {
  test(
    'runs openpeach CLI end-to-end: /api/run-config, proxy IPC shim injection, 403 auth/Origin defense, real Rust invoke(), live .rs cargo rebuild + tauri_reload, compile error preserving sidecar & recovery, zero mutation, and 0 leaked sidecars',
    async () => {
      const pidsBefore = new Set(listTauriBridgePids());
      const projectDir = await copyTauriFixtureWithFreePort('op-e2e-tauri-');
      const filesBefore = listAllRelativeFiles(projectDir);
      const libRsPath = path.join(projectDir, 'src-tauri', 'src', 'lib.rs');
      const originalLibRs = fs.readFileSync(libRsPath, 'utf8');

      const cli = await spawnOpenPeachRun(projectDir);
      const wsConn = await connectWsCollector(cli.port);

      try {
        // 1. /api/run-config verifies tauri + webview + default macos-desktop + zero token leakage
        const cfgRes = await fetch(`http://127.0.0.1:${cli.port}/api/run-config`);
        expect(cfgRes.status).toBe(200);
        const runConfig = (await cfgRes.json()) as Record<string, unknown>;
        expect(runConfig.projectType).toBe('tauri');
        expect(runConfig.framework).toBe('tauri');
        expect(runConfig.renderMode).toBe('webview');
        expect(runConfig.device).toBe('macos-desktop');
        expect(typeof runConfig.tauriProxyUrl).toBe('string');
        expect(String(runConfig.tauriProxyUrl)).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
        expect(runConfig.commands).toEqual(['greet', 'add']);
        expect('ipcToken' in runConfig).toBe(false);

        const proxyUrl = String(runConfig.tauriProxyUrl);
        const proxyOrigin = new URL(proxyUrl).origin;

        // 2. Fetch tauriProxyUrl and verify <head> IPC shim injection + extract session nonce token
        const htmlRes = await fetch(proxyUrl);
        expect(htmlRes.status).toBe(200);
        const html = await htmlRes.text();
        expect(html).toContain('<script data-openpeach-tauri-shim="true">');
        expect(html).toContain('window.__TAURI_INTERNALS__');
        expect(html).toContain('window.__TAURI_EVENT_PLUGIN_INTERNALS__');

        const tokenMatch = /"ipcToken":"([a-f0-9]{64})"/.exec(html);
        expect(tokenMatch).not.toBeNull();
        const ipcToken = tokenMatch![1]!;
        expect(JSON.stringify(runConfig)).not.toContain(ipcToken);

        const invokeUrl = `http://127.0.0.1:${cli.port}/api/tauri/invoke`;

        // 3. Security: missing token, bad token, and evil Origin all return HTTP 403
        const missingTokenRes = await fetch(invokeUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: proxyOrigin,
          },
          body: JSON.stringify({ cmd: 'greet', args: { name: 'Attacker' } }),
        });
        expect(missingTokenRes.status).toBe(403);

        const badTokenRes = await fetch(invokeUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: proxyOrigin,
            'X-OpenPeach-Tauri-Token': '0'.repeat(64),
          },
          body: JSON.stringify({ cmd: 'greet', args: { name: 'Attacker' } }),
        });
        expect(badTokenRes.status).toBe(403);

        const evilOriginRes = await fetch(invokeUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://evil.example',
            'X-OpenPeach-Tauri-Token': ipcToken,
          },
          body: JSON.stringify({ cmd: 'greet', args: { name: 'Attacker' } }),
        });
        expect(evilOriginRes.status).toBe(403);

        // 4. Authenticated invoke() executes real Rust #[tauri::command]
        const greetV1Res = await fetch(invokeUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: proxyOrigin,
            'X-OpenPeach-Tauri-Token': ipcToken,
          },
          body: JSON.stringify({ cmd: 'greet', args: { name: 'OpenPeach' } }),
        });
        expect(greetV1Res.status).toBe(200);
        const greetV1Json = (await greetV1Res.json()) as { ok: boolean; result: string };
        expect(greetV1Json.ok).toBe(true);
        expect(greetV1Json.result).toBe('Hello, OpenPeach! From Rust v1.');

        const addRes = await fetch(invokeUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: proxyOrigin,
            'X-OpenPeach-Tauri-Token': ipcToken,
          },
          body: JSON.stringify({ cmd: 'add', args: { a: 19, b: 23 } }),
        });
        expect(addRes.status).toBe(200);
        const addJson = (await addRes.json()) as { ok: boolean; result: number };
        expect(addJson.ok).toBe(true);
        expect(addJson.result).toBe(42);

        // 5. Live .rs edit triggers real cargo rebuild + tauri_reload + updated Rust output
        const beforeEditIdx = wsConn.messages.length;
        const v2LibRs = originalLibRs.replace('From Rust v1.', 'From Rust v2.');
        expect(v2LibRs).not.toBe(originalLibRs);
        fs.writeFileSync(libRsPath, v2LibRs, 'utf8');

        const reloadV2 = await wsConn.waitFor(
          (m): m is TauriReloadMessage => m.type === 'tauri_reload',
          beforeEditIdx,
          90_000
        );
        expect(reloadV2.scope).toBe('rust');
        expect(reloadV2.commands).toContain('greet');

        const greetV2Res = await fetch(invokeUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: proxyOrigin,
            'X-OpenPeach-Tauri-Token': ipcToken,
          },
          body: JSON.stringify({ cmd: 'greet', args: { name: 'OpenPeach' } }),
        });
        expect(greetV2Res.status).toBe(200);
        const greetV2Json = (await greetV2Res.json()) as { ok: boolean; result: string };
        expect(greetV2Json.result).toBe('Hello, OpenPeach! From Rust v2.');

        // 6. Rust compile error emits hmr_error (phase: 'compile') while keeping healthy sidecar alive
        const beforeErrIdx = wsConn.messages.length;
        fs.writeFileSync(
          libRsPath,
          v2LibRs + '\nfn broken_rust() -> i32 { "not an int" }\n',
          'utf8'
        );

        const compileErr = await wsConn.waitFor(
          (m): m is HmrErrorMessage => m.type === 'hmr_error',
          beforeErrIdx,
          90_000
        );
        expect(compileErr.phase).toBe('compile');
        expect(compileErr.error.length).toBeGreaterThan(0);

        const duringErrRes = await fetch(invokeUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: proxyOrigin,
            'X-OpenPeach-Tauri-Token': ipcToken,
          },
          body: JSON.stringify({ cmd: 'greet', args: { name: 'StillAlive' } }),
        });
        expect(duringErrRes.status).toBe(200);
        const duringErrJson = (await duringErrRes.json()) as { ok: boolean; result: string };
        expect(duringErrJson.result).toBe('Hello, StillAlive! From Rust v2.');

        // 7. Fix Rust compile error -> tauri_reload recovery + v3 output
        const beforeRecoveryIdx = wsConn.messages.length;
        const v3LibRs = originalLibRs.replace('From Rust v1.', 'From Rust v3.');
        fs.writeFileSync(libRsPath, v3LibRs, 'utf8');

        const reloadV3 = await wsConn.waitFor(
          (m): m is TauriReloadMessage => m.type === 'tauri_reload',
          beforeRecoveryIdx,
          90_000
        );
        expect(reloadV3.scope).toBe('rust');

        const greetV3Res = await fetch(invokeUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: proxyOrigin,
            'X-OpenPeach-Tauri-Token': ipcToken,
          },
          body: JSON.stringify({ cmd: 'greet', args: { name: 'Recovered' } }),
        });
        expect(greetV3Res.status).toBe(200);
        const greetV3Json = (await greetV3Res.json()) as { ok: boolean; result: string };
        expect(greetV3Json.result).toBe('Hello, Recovered! From Rust v3.');

        // 8. Zero files created inside the user Tauri project directory
        expect(listAllRelativeFiles(projectDir)).toEqual(filesBefore);
      } finally {
        wsConn.close();
        await cli.stop();
      }

      // 9. Zero leaked openpeach-tauri-bridge sidecar processes remain
      await Bun.sleep(400);
      const leakedPids = listTauriBridgePids().filter((pid) => !pidsBefore.has(pid));
      expect(leakedPids).toEqual([]);
    },
    120_000
  );

  test(
    'supports --device windows-desktop and --device iphone-17-pro overrides on openpeach run',
    async () => {
      const projectDir = await copyTauriFixtureWithFreePort('op-e2e-tauri-devices-');

      const winCli = await spawnOpenPeachRun(projectDir, ['--device', 'windows-desktop', '--no-hmr']);
      try {
        const res = await fetch(`http://127.0.0.1:${winCli.port}/api/run-config`);
        expect(res.status).toBe(200);
        const cfg = (await res.json()) as Record<string, unknown>;
        expect(cfg.framework).toBe('tauri');
        expect(cfg.device).toBe('windows-desktop');
      } finally {
        await winCli.stop();
      }

      const iosCli = await spawnOpenPeachRun(projectDir, ['--device', 'iphone-17-pro', '--no-hmr']);
      try {
        const res = await fetch(`http://127.0.0.1:${iosCli.port}/api/run-config`);
        expect(res.status).toBe(200);
        const cfg = (await res.json()) as Record<string, unknown>;
        expect(cfg.framework).toBe('tauri');
        expect(cfg.device).toBe('iphone-17-pro');
      } finally {
        await iosCli.stop();
      }
    },
    120_000
  );

  test('openpeach build <tauri-copy> exits non-zero with actionable D3 deferral message', async () => {
    const projectDir = await copyTauriFixtureWithFreePort('op-build-tauri-e2e-');
    const res = Bun.spawnSync(['bun', CLI_ENTRY, 'build', projectDir], {
      cwd: REPO_ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(res.exitCode).not.toBe(0);
    const combined = res.stdout.toString('utf8') + '\n' + res.stderr.toString('utf8');
    expect(combined).toContain('not yet supported for Tauri');
    expect(combined).toContain('openpeach run');
  });
});
