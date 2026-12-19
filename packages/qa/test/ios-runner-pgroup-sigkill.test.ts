import { describe, expect, test } from 'bun:test';
import { DefaultProcessRunner } from '../src/native-ios-backend.ts';

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code === 'EPERM';
  }
}

describe('DefaultProcessRunner detached process-group SIGKILL escalation', () => {
  test(
    'keeps SIGKILL fallback timer armed after leader closes so SIGTERM-ignoring grandchildren are terminated',
    async () => {
      if (process.platform === 'win32') return;

      const runner = new DefaultProcessRunner();
      // Leader spawns a grandchild in the same process group that ignores SIGTERM
      // and has stdio ignored so leader exit immediately triggers 'close'.
      const script = [
        "const { spawn } = require('node:child_process');",
        "const gc = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\"], { stdio: 'ignore' });",
        "process.stdout.write('GRANDCHILD_PID=' + gc.pid + '\\n');",
        "process.on('SIGTERM', () => process.exit(0));",
        'setInterval(() => {}, 1000);',
      ].join(' ');

      let grandchildPid = 0;
      try {
        const res = await runner.run(process.execPath, ['-e', script], {
          timeoutMs: 250,
        });

        expect(res.timedOut).toBe(true);
        const match = /GRANDCHILD_PID=(\d+)/.exec(res.stdout);
        expect(match).not.toBeNull();
        grandchildPid = Number(match![1]);
        expect(grandchildPid).toBeGreaterThan(0);

        // Wait past SIGKILL_FALLBACK_DELAY_MS (5000ms) for process-group SIGKILL escalation
        const deadline = Date.now() + 6500;
        while (Date.now() < deadline && isPidAlive(grandchildPid)) {
          await new Promise((r) => setTimeout(r, 100));
        }

        expect(isPidAlive(grandchildPid)).toBe(false);
      } finally {
        if (grandchildPid > 0) {
          try {
            process.kill(grandchildPid, 'SIGKILL');
          } catch {
            // Already dead
          }
        }
      }
    },
    15_000,
  );
});
