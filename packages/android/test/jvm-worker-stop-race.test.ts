import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AndroidJvmWorker, runCommandAsync } from '../src/jvm-worker.ts';

const tempDirs: string[] = [];
const spawnedPids: number[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function waitForFile(filePath: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) return;
    await new Promise<void>((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for file: ${filePath}`);
}

afterEach(() => {
  for (const pid of spawnedPids.splice(0)) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already exited
      }
    }
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('AndroidJvmWorker stop() lifecycle invariants', () => {
  test('stop() during compileAndReload() must not respawn a zombie JVM process after compile finishes', async () => {
    const projectDir = makeTempDir('openpeach-android-stop-proj-');
    const cacheRoot = makeTempDir('openpeach-android-stop-cache-');
    const binDir = makeTempDir('openpeach-android-stop-bin-');

    const ktFile = path.join(projectDir, 'app/src/main/java/com/example/MainActivity.kt');
    fs.mkdirSync(path.dirname(ktFile), { recursive: true });
    fs.writeFileSync(
      ktFile,
      [
        'package com.example',
        'import androidx.compose.runtime.Composable',
        '@Composable',
        'fun MainScreen() {}',
      ].join('\n'),
      'utf8',
    );

    const compileStartedFile = path.join(binDir, 'compile-started');
    const compileReleaseFile = path.join(binDir, 'compile-release');
    const javaSpawnLogFile = path.join(binDir, 'java-spawns.log');

    const fakeKotlinc = path.join(binDir, 'fake-kotlinc.sh');
    fs.writeFileSync(
      fakeKotlinc,
      [
        '#!/bin/sh',
        'OUT=""',
        'PREV=""',
        'for arg in "$@"; do',
        '  if [ "$PREV" = "-d" ]; then OUT="$arg"; fi',
        '  PREV="$arg"',
        'done',
        'case "$OUT" in',
        '  *.jar)',
        '    mkdir -p "$(dirname "$OUT")"',
        '    printf "fake-jar" > "$OUT"',
        '    exit 0',
        '    ;;',
        '  *)',
        `    printf "started" > "${compileStartedFile}"`,
        `    while [ ! -f "${compileReleaseFile}" ]; do sleep 0.02; done`,
        '    mkdir -p "$OUT"',
        '    exit 0',
        '    ;;',
        'esac',
      ].join('\n'),
      { mode: 0o755 },
    );

    const fakeJava = path.join(binDir, 'fake-java.sh');
    fs.writeFileSync(
      fakeJava,
      [
        '#!/bin/sh',
        `echo "$$" >> "${javaSpawnLogFile}"`,
        'while IFS= read -r line; do',
        '  case "$line" in',
        '    *shutdown*) echo \'{"id":1,"ok":true}\'; exit 0 ;;',
        '    *) echo \'{"id":1,"ok":true,"scene":{},"stateSnapshot":{},"statePreserved":true}\' ;;',
        '  esac',
        'done',
      ].join('\n'),
      { mode: 0o755 },
    );

    const worker = new AndroidJvmWorker({
      projectDir,
      cacheRoot,
      kotlincBin: fakeKotlinc,
      javaBin: fakeJava,
      compileTimeoutMs: 10_000,
      rpcTimeoutMs: 2_000,
      shutdownTimeoutMs: 1_000,
    });

    try {
      const compilePromise = worker.compileAndReload('MainActivity.kt');
      await waitForFile(compileStartedFile);

      // Stop the worker while kotlinc is still compiling.
      await worker.stop();
      expect(worker.isRunning()).toBe(false);
      expect(worker.getWorkerPid()).toBeNull();

      const spawnsBeforeRelease = fs.existsSync(javaSpawnLogFile)
        ? fs.readFileSync(javaSpawnLogFile, 'utf8').trim().split('\n').filter(Boolean).length
        : 0;

      // Release kotlinc so compileAndReload finishes Step 4 and enters Step 5.
      fs.writeFileSync(compileReleaseFile, 'go', 'utf8');
      const result = await compilePromise;

      const leakedPid = worker.getWorkerPid();
      if (leakedPid !== null) {
        spawnedPids.push(leakedPid);
      }
      const spawnsAfterRelease = fs.existsSync(javaSpawnLogFile)
        ? fs.readFileSync(javaSpawnLogFile, 'utf8').trim().split('\n').filter(Boolean)
        : [];
      for (const line of spawnsAfterRelease) {
        const pid = Number.parseInt(line, 10);
        if (Number.isFinite(pid)) spawnedPids.push(pid);
      }

      expect(result.ok).toBe(false);
      expect(worker.isRunning()).toBe(false);
      expect(worker.getWorkerPid()).toBeNull();
      expect(spawnsAfterRelease.length).toBe(spawnsBeforeRelease);
    } finally {
      await worker.stop();
    }
  });
});

test.skipIf(process.platform === 'win32')('a stopped command ends with every process it started, also one that ignores the first signal', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-group-'));
  const started = Promise.withResolvers<void>();
  const watcher = fs.watch(dir, () => { if (fs.existsSync(path.join(dir, 'pid'))) started.resolve(); });
  const stop = new AbortController();
  // The first process leaves at once, and the one it started holds none of its pipes.
  const stubborn = "trap '' TERM; echo $$ > pid.part; mv pid.part pid; exec sleep 600";
  const script = "trap 'exit 0' TERM; sh -c \"$0\" >/dev/null 2>&1 & wait";
  const done = runCommandAsync('sh', ['-c', script, stubborn], 60_000, { cwd: dir, signal: stop.signal });
  await started.promise;
  watcher.close();
  const pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
  stop.abort();
  await done;
  const state = (await Bun.$`ps -o stat= -p ${pid}`.nothrow().text()).trim();
  if (state !== '') process.kill(pid, 'SIGKILL');
  fs.rmSync(dir, { recursive: true, force: true });
  // Z is a process that ended and that its parent hasn't asked about yet.
  expect(state.replace(/^Z.*/, '')).toBe('');
});
