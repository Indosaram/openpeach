import { afterEach, describe, expect, jest, test } from 'bun:test';
import { createReadStream, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDefaultXctraceProcessRunner } from '../src/xctrace-profiler';

// The default xctrace runner promises a flush signal followed by a SIGKILL fallback for the
// entire POSIX process group. A group member that ignores the flush signal and does not hold
// the runner's stdout/stderr pipes must still receive the SIGKILL after the leader exits.

const tempDirs: string[] = [];
const strayPids: number[] = [];

afterEach(() => {
  jest.useRealTimers();
  for (const pid of strayPids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('default xctrace runner SIGKILL fallback', () => {
  test('still SIGKILLs a SIGTERM-ignoring group member after the leader exits on abort', async () => {
    if (process.platform === 'win32') return;
    const dir = mkdtempSync(path.join(tmpdir(), 'xctrace-pgkill-'));
    tempDirs.push(dir);
    const fifo = path.join(dir, 'member.fifo');
    const mk = Bun.spawn(['mkfifo', fifo]);
    expect(await mk.exited).toBe(0);

    const memberStream = createReadStream(fifo, { encoding: 'utf8' });
    const memberPid = new Promise<number>((resolve) => {
      memberStream.once('data', (chunk) => resolve(Number(String(chunk).split(' ')[1])));
    });
    const memberGone = new Promise<'gone'>((resolve) => {
      memberStream.once('close', () => resolve('gone'));
    });

    const runner = createDefaultXctraceProcessRunner();
    const controller = new AbortController();
    const script = `sh -c "trap '' INT TERM; echo ready \\$\\$; exec sleep 30" > '${fifo}' 2>/dev/null & wait`;
    const run = runner.run('sh', ['-c', script], { signal: controller.signal, flushSignal: 'SIGINT', killGraceMs: 5_000 });

    const pid = await memberPid;
    strayPids.push(pid);

    jest.useFakeTimers();
    controller.abort();
    const result = await run;
    expect(result.aborted).toBe(true);

    jest.advanceTimersByTime(5_000);
    jest.useRealTimers();
    const outcome = await Promise.race([
      memberGone,
      new Promise<'survived'>((resolve) => setTimeout(() => resolve('survived'), 3_000)),
    ]);
    expect(outcome).toBe('gone');
  }, 10_000);
});
