import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CModuleLaunch } from '../../core/src/c-module-bridge.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from '../../core/test/swiftwasm-compile-timeout.ts';
import { cModuleEndpoint } from '../../web/src/c-module-launch.ts';
import { C_MODULE_TOKEN_GLOBAL } from '../../web/src/served-page.ts';
import { freeLoopbackPort } from './loopback-port.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const FIXTURE_DIR = path.join(REPO_ROOT, 'packages/core/test/fixtures/c-module-app');
const APP_SOURCE = 'App/TallyApp.swift';
/** The library calls back once during the call and twice from its own thread. */
const EXPECTED_TEXTS = ['42: 42 at home', 'first 42 \u2713', 'second 42 \u2713'];
const ENV = { ...process.env, OPENPEACH_C_LIBRARIES: 'host' };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-c-modules-run-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const chromeBinary = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
].find((candidate) => fs.existsSync(candidate));

function copyProject(name: string): string {
  fs.cpSync(FIXTURE_DIR, path.join(root, name), { recursive: true });
  return path.join(root, name, 'ios');
}

async function startServer(command: 'run' | 'studio', projectDir: string, ...args: string[]) {
  const cli = Bun.spawn({
    cmd: [process.execPath, CLI_ENTRY, command, projectDir, '--port', String(await freeLoopbackPort()), ...args],
    cwd: REPO_ROOT,
    env: ENV,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const decoder = new TextDecoder();
  const reader = cli.stdout.getReader();
  let out = '';
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    out += decoder.decode(read.value, { stream: true });
    const url = out.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (url) {
      await reader.cancel();
      return { cli, url };
    }
  }
  throw new Error(`openpeach ${command} exited before listening:\n${out}`);
}

/** Programs running for the server: the library's process has the app's container as its home. */
function hostProcesses(serverPid: number): number[] {
  const { stdout } = Bun.spawnSync(['ps', '-A', '-o', 'pid=,ppid=,command=']);
  return stdout
    .toString()
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(([, parent, command]) => Number(parent) === serverPid && command?.includes('c-modules'))
    .map(([pid]) => Number(pid));
}

async function ended(pid: number): Promise<void> {
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise(setImmediate);
  }
}

/** Runs in the page: resolves once the app shows `expected` and its frame loop has stopped. */
const settle = (expected: string[]) => `new Promise((resolve) => {
  const texts = (node) => node ? [...(node.label ? [node.label] : []), ...(node.children ?? []).flatMap(texts)] : [];
  const look = () => {
    const { accessibilityTree, needsFrame, frameNumber } = window.__OPENPEACH_STATE__;
    const shown = JSON.stringify(texts(accessibilityTree));
    if (needsFrame === false && ${JSON.stringify(expected)}.every((text) => shown.includes(text))) resolve(frameNumber);
    else requestAnimationFrame(look);
  };
  look();
})`;

const framesAfter = (displayed: number) => `new Promise((resolve) => {
  let left = ${displayed};
  const next = () => (left-- > 0 ? requestAnimationFrame(next) : resolve(window.__OPENPEACH_STATE__.frameNumber));
  next();
})`;

describe.skipIf(!chromeBinary).each(['run', 'studio'] as const)('openpeach %s with a hosted C library', (command) => {
  test('shows what the library says, goes idle, relaunches it on a rebuild and ends it on shutdown', async () => {
    const projectDir = copyProject(command);
    const { cli, url } = await startServer(command, projectDir);
    try {
      await using view = new Bun.WebView({ width: 1200, height: 1000, backend: { type: 'chrome', path: chromeBinary! } });
      await view.navigate(url);
      const frame = (await view.evaluate(settle(EXPECTED_TEXTS))) as number;
      expect(await view.evaluate(framesAfter(30))).toBe(frame);
      const [first, ...others] = hostProcesses(cli.pid);
      expect(first).toBeNumber();
      expect(others).toEqual([]);

      const source = path.join(projectDir, APP_SOURCE);
      fs.writeFileSync(source, fs.readFileSync(source, 'utf8').replace('Text(model.now)', 'Text("again " + model.now)'));
      await view.evaluate(settle([`again ${EXPECTED_TEXTS[0]}`, ...EXPECTED_TEXTS.slice(1)]));
      await ended(first!);
      const [second, ...rest] = hostProcesses(cli.pid);
      expect(second).toBeNumber();
      expect(rest).toEqual([]);

      cli.kill('SIGTERM');
      expect(await cli.exited).toBe(0);
      await ended(second!);
    } finally {
      cli.kill();
      await cli.exited;
    }
  }, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);
});

/** An address of this computer that other computers reach it at. */
const lanAddress = Object.values(os.networkInterfaces())
  .flat()
  .find((entry) => entry?.family === 'IPv4' && !entry.internal)?.address;

describe.skipIf(!chromeBinary)('pages of an app with a hosted C library', () => {
  const chrome = () => new Bun.WebView({ width: 800, height: 900, backend: { type: 'chrome', path: chromeBinary! } });

  test('stay usable with six tabs open', async () => {
    const { cli, url } = await startServer('run', copyProject('tabs'));
    const tabs: Bun.WebView[] = [];
    try {
      // Chrome allows six connections to a host (kDefaultMaxSocketsPerGroup in client_socket_pool_manager.cc).
      while (tabs.length < 6) {
        const tab = chrome();
        tabs.push(tab);
        await tab.navigate(url);
        await tab.evaluate(settle(EXPECTED_TEXTS));
      }
      expect(hostProcesses(cli.pid)).toHaveLength(6);
      const seventh = chrome();
      tabs.push(seventh);
      await seventh.navigate(url);
      await seventh.evaluate(settle(EXPECTED_TEXTS));
      await tabs[0]!.reload();
      await tabs[0]!.evaluate(settle(EXPECTED_TEXTS));
    } finally {
      for (const tab of tabs) tab.close();
      cli.kill();
      await cli.exited;
    }
  }, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);

  test('say so when the library hangs, and work again after a reload', async () => {
    const projectDir = copyProject('hang');
    const source = path.join(projectDir, '../rust/lib.rs');
    const before = 'let tally = &*tally;';
    const code = fs.readFileSync(source, 'utf8');
    expect(code).toContain(before);
    const flag = path.join(root, 'hanging');
    fs.writeFileSync(source, code.replace(before, `while std::path::Path::new("${flag}").exists() { std::thread::park(); }\n    ${before}`));
    fs.writeFileSync(flag, '');
    const { cli, url } = await startServer('run', projectDir);
    try {
      await using stuck = chrome();
      const loading = stuck.navigate(url);
      let [hanging] = hostProcesses(cli.pid);
      while (hanging === undefined) {
        await fetch(`${url}/api/run-config`);
        [hanging] = hostProcesses(cli.pid);
      }
      await ended(hanging);
      await loading;
      const message = await stuck.evaluate(`new Promise((resolve) => {
        const look = () => {
          const said = document.body.innerText.match(/.*C library stopped.*/)?.[0];
          if (said) resolve(said); else requestAnimationFrame(look);
        };
        look();
      })`);
      expect(message).toContain('C library stopped');
      fs.rmSync(flag);
      await stuck.reload();
      await stuck.evaluate(settle(EXPECTED_TEXTS));
    } finally {
      cli.kill();
      await cli.exited;
    }
  }, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);
});

test.each([
  ['run', '127.0.0.1'],
  ['run', '0.0.0.0'],
  ['studio', '127.0.0.1'],
  ['studio', '0.0.0.0'],
] as const)('openpeach %s --host %s launches the library for its own page only', async (command, host) => {
  const { cli, url } = await startServer(command, copyProject(`guards-${command}-${host}`), '--host', host);
  try {
    const tokenIn = async (init?: RequestInit) =>
      (await (await fetch(url, init)).text()).match(new RegExp(`${C_MODULE_TOKEN_GLOBAL} = '([0-9a-f]+)'`))?.[1];
    const token = await tokenIn();
    expect(token).toBeString();
    expect(await tokenIn({ headers: { 'X-Forwarded-For': '203.0.113.1' } })).toBeUndefined();

    const open = (headers: Record<string, string>) =>
      fetch(`${url}${cModuleEndpoint(token!)}/open`, { method: 'POST', headers: { Origin: url, ...headers } });
    expect((await open({ Origin: 'http://elsewhere.example' })).status).toBe(403);
    const rebound = `elsewhere.example:${new URL(url).port}`;
    expect((await open({ Host: rebound, Origin: `http://${rebound}` })).status).toBe(403);
    expect(await tokenIn({ headers: { Host: rebound } })).toBeUndefined();
    expect((await open({ 'X-Forwarded-For': '203.0.113.1' })).status).toBe(403);
    const post = (base: string, token: string, headers?: Record<string, string>) =>
      fetch(`${base}${cModuleEndpoint(token)}/open`, { method: 'POST', headers });
    expect((await post(url, token!)).status).toBe(403);
    expect((await post(url, '0'.repeat(token!.length), { Origin: url })).status).toBe(403);
    if (host === '0.0.0.0' && lanAddress) {
      const lan = url.replace('127.0.0.1', lanAddress);
      expect((await post(lan, token!, { Origin: lan })).status).toBe(403);
      expect((await post(lan, token!, { Host: new URL(url).host, Origin: url })).status).toBe(403);
      expect(await (await fetch(lan)).text()).not.toContain(token!);
    }

    const own = await open({});
    expect(own.status).toBe(200);
    const { value } = await own.body!.getReader().read();
    expect((JSON.parse(new TextDecoder().decode(value!.subarray(8))) as CModuleLaunch).launch).toBeString();
  } finally {
    cli.kill();
    await cli.exited;
  }
}, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);

test('openpeach build refuses an app that needs its library hosted', async () => {
  const projectDir = copyProject('export');
  const outDir = path.join(root, 'exported');
  const build = Bun.spawn({
    cmd: [process.execPath, CLI_ENTRY, 'build', projectDir, '--out', outDir],
    cwd: REPO_ROOT,
    env: ENV,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stderr, exitCode] = await Promise.all([new Response(build.stderr).text(), build.exited]);
  expect(exitCode).toBe(1);
  expect(stderr).toContain('tally');
  expect(stderr).toContain('openpeach run');
  expect(fs.existsSync(outDir)).toBe(false);
}, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);
