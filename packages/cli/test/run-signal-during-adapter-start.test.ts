import { afterEach, describe, expect, test } from 'bun:test';
import { createReadStream, mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

// `openpeach run` on a Tauri project awaits the adapter start (which spawns the detached
// beforeDevCommand group) before the server is fully up. A SIGTERM/SIGINT arriving while that
// start is still waiting for the dev server must still tear the detached group down.

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const TAURI_FIXTURE_DIR = path.join(REPO_ROOT, 'examples/tauri-demo-app');

const tempDirs: string[] = [];
const strayPids: number[] = [];

afterEach(() => {
  for (const pid of strayPids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function unusedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Could not acquire ephemeral port')));
        return;
      }
      srv.close(() => resolve(addr.port));
    });
  });
}

describe('openpeach run signal handling', () => {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    test(`${signal} during adapter start stops the detached dev command group`, async () => {
      if (process.platform === 'win32') return;
      const dir = mkdtempSync(path.join(tmpdir(), 'openpeach-run-signal-'));
      tempDirs.push(dir);
      const projectDir = path.join(dir, 'app');
      cpSync(TAURI_FIXTURE_DIR, projectDir, { recursive: true });
      const fifo = path.join(dir, 'dev.fifo');
      const mk = Bun.spawn(['mkfifo', fifo]);
      expect(await mk.exited).toBe(0);

      // The dev command never serves devUrl, so the adapter start stays pending on readiness.
      const confPath = path.join(projectDir, 'src-tauri', 'tauri.conf.json');
      const conf = JSON.parse(readFileSync(confPath, 'utf8')) as {
        build: { devUrl: string; beforeDevCommand: string };
      };
      conf.build.devUrl = `http://127.0.0.1:${await unusedPort()}`;
      conf.build.beforeDevCommand = `exec > '${fifo}'; echo ready $$; exec sleep 30`;
      writeFileSync(confPath, JSON.stringify(conf, null, 2) + '\n', 'utf8');

      const devStream = createReadStream(fifo, { encoding: 'utf8' });
      const devPid = new Promise<number>((resolve) => {
        devStream.once('data', (chunk) => resolve(Number(String(chunk).split(' ')[1])));
      });
      const devGone = new Promise<'gone'>((resolve) => {
        devStream.once('close', () => resolve('gone'));
      });

      const cli = Bun.spawn(['bun', CLI_ENTRY, 'run', projectDir, '--port', '0'], {
        cwd: REPO_ROOT,
        stdout: 'ignore',
        stderr: 'ignore',
      });
      strayPids.push(cli.pid);
      strayPids.push(await devPid);

      cli.kill(signal);
      await cli.exited;

      const outcome = await Promise.race([
        devGone,
        new Promise<'survived'>((resolve) => setTimeout(() => resolve('survived'), 3_000)),
      ]);
      expect(outcome).toBe('gone');
    }, 30_000);
  }
});
