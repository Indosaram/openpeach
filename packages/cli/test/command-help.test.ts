import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLI_ENTRYPOINT = path.resolve(import.meta.dir, '../src/cli.ts');
const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-help-'));

afterAll(() => {
  fs.rmSync(emptyDir, { recursive: true, force: true });
});

async function runCli(args: string[]) {
  const proc = Bun.spawn(['bun', CLI_ENTRYPOINT, ...args], {
    cwd: emptyDir,
    stdout: 'pipe',
    stderr: 'pipe',
    // A command that ignores --help may start a server and never exit.
    timeout: 15_000,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

describe('openpeach <command> --help', () => {
  // Commands without a usage text of their own print the general one.
  test.each([
    'test --help',
    'test -h',
    'test app.ipa --help',
    'inspect --help',
    'record --help',
    'replay --help',
    'open --help',
    'run --help',
    'build --help',
    'share --help',
    'doctor --help',
    'compat --help',
    'serve --help',
    'build-swiftwasm --help',
  ])('%s prints the usage and does nothing else', async (line) => {
    const { stdout, stderr, exitCode } = await runCli(line.split(' '));
    expect(exitCode).toBe(0);
    expect(stdout).toStartWith('OpenPeach CLI v');
    expect(stdout).not.toContain('PASS');
    expect(stderr).toBe('');
  }, 20_000);

  test.each([
    'describe --help',
    'do --help',
    'screenshot --help',
    'describe --ipa app.ipa --help',
    'do tap btn --ipa app.ipa --help',
    'screenshot --ipa app.ipa -h',
    'mcp --help',
    'daemon --help',
    'init-ci --help',
    'verify --help',
    'worker --help',
  ])('%s keeps its own usage', async (line) => {
    const { stdout, exitCode } = await runCli(line.split(' '));
    expect(exitCode).toBe(0);
    expect(stdout).toStartWith('Usage:');
  }, 20_000);
});
