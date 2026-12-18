import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  HmrErrorMessage,
  HmrUpdateMessage,
  SceneDiffPacket,
  ServerStreamMessage,
} from '../../streaming/src/protocol.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const ANDROID_FIXTURE_DIR = path.join(REPO_ROOT, 'examples/android-compose-app');

const tempDirs: string[] = [];

function copyFixtureToTemp(srcDir: string, prefix: string): string {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.cpSync(srcDir, dest, { recursive: true });
  tempDirs.push(dest);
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

function findNodeByTestId(node: any, testId: string): any | null {
  if (!node || typeof node !== 'object') return null;
  if (node.testID === testId) return node;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const found = findNodeByTestId(child, testId);
      if (found) return found;
    }
  }
  return null;
}

function listRuntimeHostJavaPids(): number[] {
  const res = Bun.spawnSync(['pgrep', '-f', 'OpenPeachRuntimeHostKt'], {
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
          timeoutMs = 60_000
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
        // ignore non-JSON frames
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

describe('Android / Jetpack Compose Live HMR E2E', () => {
  test(
    'runs openpeach CLI end-to-end: /api/run-config, /api/scene, tap state mutation, live .kt HMR with statePreserved, compile error & recovery, zero mutation, and 0 leaked java processes',
    async () => {
      const pidsBefore = new Set(listRuntimeHostJavaPids());
      const projectDir = copyFixtureToTemp(ANDROID_FIXTURE_DIR, 'op-e2e-android-');
      const filesBefore = listAllRelativeFiles(projectDir);
      const mainScreenPath = path.join(
        projectDir,
        'app/src/main/java/com/openpeach/demo/MainScreen.kt'
      );
      const originalSource = fs.readFileSync(mainScreenPath, 'utf8');

      const cli = await spawnOpenPeachRun(projectDir);
      const wsConn = await connectWsCollector(cli.port);

      try {
        // 1. /api/run-config verifies android + scene + default pixel-9
        const cfgRes = await fetch(`http://127.0.0.1:${cli.port}/api/run-config`);
        expect(cfgRes.status).toBe(200);
        const runConfig = (await cfgRes.json()) as Record<string, unknown>;
        expect(runConfig.projectType).toBe('android');
        expect(runConfig.framework).toBe('android');
        expect(runConfig.renderMode).toBe('scene');
        expect(runConfig.device).toBe('pixel-9');
        expect(runConfig.hmr).toBe(true);

        // 2. Initial keyframe arrives over WebSocket and /api/scene returns laid-out Scene IR
        const initialKeyframe = await wsConn.waitFor(
          (m): m is SceneDiffPacket => m.type === 'scene_diff' && m.isKeyframe === true,
          0,
          15_000
        );
        expect(initialKeyframe.fullScene).toBeTruthy();

        const sceneRes = await fetch(`http://127.0.0.1:${cli.port}/api/scene`);
        expect(sceneRes.status).toBe(200);
        const scenePayload = (await sceneRes.json()) as {
          scene: any;
          accessibilityTree: unknown;
          frameNumber: number;
        };
        expect(scenePayload.frameNumber).toBeGreaterThanOrEqual(1);
        expect(scenePayload.accessibilityTree).toBeTruthy();

        const initialCounterLabel = findNodeByTestId(scenePayload.scene, 'counter-label');
        expect(initialCounterLabel?.text).toBe('Count: 0');

        const incrementBtn = findNodeByTestId(scenePayload.scene, 'increment-btn');
        expect(incrementBtn).not.toBeNull();
        expect(incrementBtn.modelRect.width).toBeGreaterThan(0);
        expect(incrementBtn.modelRect.height).toBeGreaterThan(0);

        // 3. Coordinate tap mutates remember("counter") state from 0 -> 1
        const tapX = incrementBtn.modelRect.x + incrementBtn.modelRect.width / 2;
        const tapY = incrementBtn.modelRect.y + incrementBtn.modelRect.height / 2;
        const tapRes = await fetch(`http://127.0.0.1:${cli.port}/api/input`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'tap', x: tapX, y: tapY }),
        });
        expect(tapRes.status).toBe(200);
        const tappedSceneRes = await fetch(`http://127.0.0.1:${cli.port}/api/scene`);
        expect(tappedSceneRes.status).toBe(200);
        const tappedPayload = (await tappedSceneRes.json()) as { scene: any };
        const tappedCounterLabel = findNodeByTestId(tappedPayload.scene, 'counter-label');
        expect(tappedCounterLabel?.text).toBe('Count: 1');

        // 4. Live .kt edit triggers debounced HMR with statePreserved: true
        const beforeEditIdx = wsConn.messages.length;
        const updatedSource = originalSource.replace('text = "Count: "', 'text = "Live Count: "');
        expect(updatedSource).not.toBe(originalSource);
        fs.writeFileSync(mainScreenPath, updatedSource, 'utf8');

        const hmrUpdate = await wsConn.waitFor(
          (m): m is HmrUpdateMessage => m.type === 'hmr_update',
          beforeEditIdx,
          60_000
        );
        expect(hmrUpdate.statePreserved).toBe(true);
        expect(hmrUpdate.changedFile).toContain('MainScreen.kt');

        const postHmrSceneRes = await fetch(`http://127.0.0.1:${cli.port}/api/scene`);
        const postHmrScene = (await postHmrSceneRes.json()) as { scene: any };
        expect(findNodeByTestId(postHmrScene.scene, 'counter-label')?.text).toBe('Live Count: 1');

        // 5. Syntax error emits hmr_error (phase: 'compile') while preserving previous scene
        const beforeErrorIdx = wsConn.messages.length;
        fs.writeFileSync(
          mainScreenPath,
          updatedSource + '\nfun brokenSyntax( { invalid kotlin !!!\n',
          'utf8'
        );

        const hmrError = await wsConn.waitFor(
          (m): m is HmrErrorMessage => m.type === 'hmr_error',
          beforeErrorIdx,
          60_000
        );
        expect(hmrError.phase).toBe('compile');
        expect(hmrError.error.length).toBeGreaterThan(0);

        const duringErrorSceneRes = await fetch(`http://127.0.0.1:${cli.port}/api/scene`);
        const duringErrorScene = (await duringErrorSceneRes.json()) as { scene: any };
        expect(findNodeByTestId(duringErrorScene.scene, 'counter-label')?.text).toBe(
          'Live Count: 1'
        );

        // 6. Fixing syntax recovers with hmr_update and preserved counter state
        const beforeRecoveryIdx = wsConn.messages.length;
        const recoveredSource = originalSource.replace(
          'text = "Count: "',
          'text = "Recovered Count: "'
        );
        fs.writeFileSync(mainScreenPath, recoveredSource, 'utf8');

        const recoveryUpdate = await wsConn.waitFor(
          (m): m is HmrUpdateMessage => m.type === 'hmr_update',
          beforeRecoveryIdx,
          60_000
        );
        expect(recoveryUpdate.statePreserved).toBe(true);

        const recoveredSceneRes = await fetch(`http://127.0.0.1:${cli.port}/api/scene`);
        const recoveredScene = (await recoveredSceneRes.json()) as { scene: any };
        expect(findNodeByTestId(recoveredScene.scene, 'counter-label')?.text).toBe(
          'Recovered Count: 1'
        );

        // 7. Zero extra files written inside user project directory
        expect(listAllRelativeFiles(projectDir)).toEqual(filesBefore);
      } finally {
        wsConn.close();
        await cli.stop();
      }

      // 8. Verify 0 leaked OpenPeachRuntimeHostKt java processes remain
      await Bun.sleep(400);
      const leakedPids = listRuntimeHostJavaPids().filter((pid) => !pidsBefore.has(pid));
      expect(leakedPids).toEqual([]);
    },
    120_000
  );

  test('openpeach build <android-copy> exits non-zero with actionable D3 deferral message', () => {
    const projectDir = copyFixtureToTemp(ANDROID_FIXTURE_DIR, 'op-build-android-e2e-');
    const res = Bun.spawnSync(['bun', CLI_ENTRY, 'build', projectDir], {
      cwd: REPO_ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(res.exitCode).not.toBe(0);
    const combined = res.stdout.toString('utf8') + '\n' + res.stderr.toString('utf8');
    expect(combined).toContain('not yet supported for Android / Kotlin Compose');
    expect(combined).toContain('openpeach run');
  });
});
