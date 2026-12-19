import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Each role runs the real acquireBuildLock in its own process. Only fs calls are wrapped, to
// crash at a chosen syscall or to park until another process reaches a marked step.
const WORKER_SOURCE = (builderModuleUrl: string) => `import fs from 'node:fs';
import path from 'node:path';
import { acquireBuildLock } from ${JSON.stringify(builderModuleUrl)};

const [role, lockPath, markerDir, crashedPid] = process.argv.slice(2) as [string, string, string, string];
const marker = (name: string) => path.join(markerDir, name);
const mark = (name: string) => fs.writeFileSync(marker(name), role);
const waitFor = (name: string) => {
  const deadline = Date.now() + 15_000;
  while (!fs.existsSync(marker(name))) {
    if (Date.now() > deadline) throw new Error(role + ' never saw marker ' + name);
    Bun.sleepSync(2);
  }
};

const realReadFileSync = fs.readFileSync;
const realRenameSync = fs.renameSync;
let sawDeadGuard = false;
fs.readFileSync = ((file: fs.PathOrFileDescriptor, options?: unknown) => {
  const out = realReadFileSync(file, options as BufferEncoding);
  const isGuard =
    typeof file === 'string' && file !== lockPath && file.startsWith(lockPath + '.takeover');
  if (isGuard && !sawDeadGuard && String(out).includes('"pid":' + crashedPid)) {
    sawDeadGuard = true;
    if (role === 'first') {
      mark('first-saw-dead-guard');
      waitFor('second-in-takeover');
    } else if (role === 'second') {
      waitFor('first-saw-dead-guard');
    }
  }
  return out;
}) as typeof fs.readFileSync;
let renamedOnce = false;
fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
  if (to === lockPath && !renamedOnce) {
    renamedOnce = true;
    if (role === 'crash') process.kill(process.pid, 'SIGKILL');
    if (role === 'second') {
      mark('second-in-takeover');
      waitFor('first-done');
    }
  }
  realRenameSync(from, to);
}) as typeof fs.renameSync;

if (role === 'crash') {
  acquireBuildLock(lockPath, { timeoutMs: 5_000, pollIntervalMs: 5 });
} else if (role === 'first') {
  let held = false;
  try {
    const handle = acquireBuildLock(lockPath, { timeoutMs: 1_500, pollIntervalMs: 5 });
    held = true;
    mark('first-held');
    mark('first-done');
    waitFor('second-done');
    handle.release();
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes('Timed out')) throw err;
  } finally {
    if (!held) mark('first-done');
  }
} else {
  const handle = acquireBuildLock(lockPath, { timeoutMs: 15_000, pollIntervalMs: 5 });
  mark('second-held');
  mark('second-done');
  handle.release();
}
`;

async function runWorker(workerPath: string, args: string[]) {
  const proc = Bun.spawn([process.execPath, workerPath, ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  return { pid: proc.pid, code, signal: proc.signalCode, stderr: stderr.trim() };
}

describe('SwiftWasm build lock takeover guard recovery', () => {
  test('recovering a crashed takeover guard never deletes a live contender guard', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-swift-guard-recovery-'));
    tempDirs.push(dir);
    const lockPath = path.join(dir, '.build.lock');
    const markerDir = path.join(dir, 'markers');
    fs.mkdirSync(markerDir);
    const workerPath = path.join(dir, 'worker.ts');
    const builderModuleUrl = new URL('../src/swiftwasm-builder.ts', import.meta.url).href;
    fs.writeFileSync(workerPath, WORKER_SOURCE(builderModuleUrl), 'utf8');
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999_999_999, createdAt: Date.now() - 600_000, buildKey: 'crashed-build' }),
      'utf8'
    );

    // A contender dies inside the takeover critical section, leaving its guard behind.
    const crash = await runWorker(workerPath, ['crash', lockPath, markerDir, '0']);
    expect(crash.signal).toBe('SIGKILL');
    const leftovers = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith('.build.lock.takeover'))
      .map((name) => fs.readFileSync(path.join(dir, name), 'utf8'));
    expect(leftovers.some((raw) => raw.includes(`"pid":${crash.pid}`))).toBe(true);

    // Both survivors see the dead guard; the second enters the takeover while the first is
    // still deciding what to do with the guard it judged stale.
    const crashedPid = String(crash.pid);
    const [first, second] = await Promise.all([
      runWorker(workerPath, ['first', lockPath, markerDir, crashedPid]),
      runWorker(workerPath, ['second', lockPath, markerDir, crashedPid]),
    ]);
    expect(first.stderr).toBe('');
    expect(second.stderr).toBe('');
    expect(first.code).toBe(0);
    expect(second.code).toBe(0);

    const holders = ['first-held', 'second-held'].filter((name) =>
      fs.existsSync(path.join(markerDir, name))
    );
    expect(holders).toEqual(['second-held']);
    expect(fs.existsSync(lockPath)).toBe(false);
  });
});
