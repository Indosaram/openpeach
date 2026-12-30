import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STUDIO_KEY_HEADER, createStudioKey, resolveStudioAccess, withStudioKey } from '../src/studio-access.ts';
import {
  STUDIO_RECORDS_DIR_ENV,
  StudioClient,
  findStudio,
  formatStudioError,
  writeStudioRecord,
} from '../src/studio-client.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');

// Several tests start the CLI, which takes longer than the default 5 s on a busy machine.
setDefaultTimeout(60_000);

let tmpDir: string;
let previousRecordsDir: string | undefined;
const servers: Array<ReturnType<typeof Bun.serve>> = [];

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-studio-client-')));
  previousRecordsDir = process.env[STUDIO_RECORDS_DIR_ENV];
  process.env[STUDIO_RECORDS_DIR_ENV] = path.join(tmpDir, 'records');
});

afterEach(async () => {
  if (previousRecordsDir === undefined) delete process.env[STUDIO_RECORDS_DIR_ENV];
  else process.env[STUDIO_RECORDS_DIR_ENV] = previousRecordsDir;
  await Promise.all(servers.splice(0).map((server) => server.stop(true)));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function studioStatus(projectDir: string, extra: Record<string, unknown> = {}) {
  return {
    ok: true,
    studioMode: true,
    access: 'full',
    projectDir,
    appName: 'TestApp',
    device: 'iphone-17-pro',
    url: 'http://127.0.0.1:1',
    lanUrl: null,
    files: ['App.swift'],
    canUndo: false,
    undoDepth: 0,
    undoLabel: null,
    previewTabs: 0,
    build: { status: 'ok', version: 0 },
    activities: [],
    ...extra,
  };
}

/** A server that answers like a Studio for `projectDir`. */
function serveStudio(projectDir: string, handler?: (req: Request, pathname: string) => Response | undefined): string {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const { pathname } = new URL(req.url);
      return handler?.(req, pathname) ?? Response.json(studioStatus(projectDir));
    },
  });
  servers.push(server);
  return `http://127.0.0.1:${server.port}`;
}

/** A process that has already ended, so its id belongs to nobody. */
async function deadPid(): Promise<number> {
  const proc = Bun.spawn(['true']);
  await proc.exited;
  return proc.pid;
}

function project(name: string): string {
  const dir = path.join(tmpDir, name);
  fs.mkdirSync(path.join(dir, 'Sources'), { recursive: true });
  return dir;
}

describe('Studio access', () => {
  const key = createStudioKey();
  const access = (host: string, peerAddress: string, extra: Record<string, string> = {}, queryKey: string | null = null) =>
    resolveStudioAccess({ headers: new Headers({ host, ...extra }), peerAddress, key, queryKey });

  test('is full for this machine, and for others only with the key', () => {
    expect(access('127.0.0.1:4173', '127.0.0.1')).toBe('full');
    expect(access('localhost:4173', '::1')).toBe('full');
    expect(access('192.168.1.42:4173', '192.168.1.7')).toBe('play');
    expect(access('192.168.1.42:4173', '192.168.1.7', { [STUDIO_KEY_HEADER]: 'wrong' })).toBe('play');
    expect(access('192.168.1.42:4173', '192.168.1.7', { [STUDIO_KEY_HEADER]: key })).toBe('full');
    expect(access('192.168.1.42:4173', '192.168.1.7', {}, key)).toBe('full');
  });

  test('a tunnel or a rebound host name does not pass for this machine', () => {
    expect(access('demo.trycloudflare.com', '127.0.0.1')).toBe('play');
    expect(access('evil.example:4173', '127.0.0.1')).toBe('play');
    expect(access('127.0.0.1:4173', '127.0.0.1', { 'x-forwarded-for': '203.0.113.9' })).toBe('play');
    expect(access('127.0.0.1:4173', '192.168.1.7')).toBe('play');
  });

  test('withStudioKey adds the key to the page address', () => {
    expect(new URL(withStudioKey('http://192.168.1.42:4173', key)).searchParams.get('key')).toBe(key);
  });
});

describe('findStudio', () => {
  test('uses the record of a running Studio, with its key', async () => {
    const dir = project('game');
    const seen: Array<string | null> = [];
    const url = serveStudio(dir, (req) => {
      seen.push(req.headers.get(STUDIO_KEY_HEADER));
      return undefined;
    });
    const forget = writeStudioRecord({ pid: process.pid, url, key: 'secret', projectDir: dir });
    const recordFile = path.join(tmpDir, 'records', `${process.pid}.json`);
    expect(fs.statSync(recordFile).mode & 0o777).toBe(0o600);

    expect((await findStudio({ cwd: tmpDir })).url).toBe(url);
    expect(seen).toEqual(['secret']);
    forget();
    expect(fs.existsSync(recordFile)).toBe(false);
  });

  test('drops records of processes that ended', async () => {
    const pid = await deadPid();
    const dir = project('gone');
    writeStudioRecord({ pid, url: serveStudio(dir), key: 'k', projectDir: dir });
    const live = project('live');
    const url = serveStudio(live);
    writeStudioRecord({ pid: process.pid, url, key: 'k', projectDir: live });
    expect((await findStudio({ cwd: tmpDir })).url).toBe(url);
    expect(fs.readdirSync(path.join(tmpDir, 'records'))).toEqual([`${process.pid}.json`]);
  });

  test('among several prefers the project around cwd, else asks for --studio', async () => {
    const [one, two] = [project('one'), project('two')];
    const [oneUrl, twoUrl] = [serveStudio(one), serveStudio(two)];
    writeStudioRecord({ pid: process.pid, url: oneUrl, key: 'k', projectDir: one });
    writeStudioRecord({ pid: process.ppid, url: twoUrl, key: 'k', projectDir: two });

    expect((await findStudio({ cwd: path.join(two, 'Sources') })).url).toBe(twoUrl);
    expect((await findStudio({ studioUrl: oneUrl, cwd: two })).url).toBe(oneUrl);
    const error = await findStudio({ cwd: tmpDir }).then(
      () => null,
      (err: unknown) => err
    );
    expect(error).toMatchObject({ code: 'ambiguous' });
    expect(String(error)).toContain(oneUrl);
    expect(String(error)).toContain(twoUrl);
  });

  test('names the command that starts one when the address has no Studio', async () => {
    const other = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('hello') });
    servers.push(other);
    const closed = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
    const closedUrl = `http://127.0.0.1:${closed.port}`;
    await closed.stop(true);
    for (const studioUrl of [`http://127.0.0.1:${other.port}`, closedUrl]) {
      await expect(findStudio({ studioUrl })).rejects.toThrow('openpeach studio <project-dir>');
    }
  });
});

describe('StudioClient', () => {
  test('waits for a change that is still building and fails like the change did', async () => {
    const diagnostics = [{ file: 'App.swift', line: 3, column: 5, message: "cannot find 'oops' in scope" }];
    const activity = { id: 'a1', source: 'cli', label: 'Edit', files: ['App.swift'], startedAt: 0 };
    let polls = 0;
    const url = serveStudio(tmpDir, (_req, pathname) => {
      if (pathname.endsWith('/edit')) {
        return Response.json({ ok: true, activityId: 'a1', building: true }, { status: 202 });
      }
      polls += 1;
      const outcome = polls === 1 ? { status: 'building' } : { status: 'failed', error: 'failed', diagnostics };
      return Response.json(studioStatus(tmpDir, { activities: [{ ...activity, ...outcome }] }));
    });
    const client = new StudioClient(url);
    const change = await client.edit([{ path: 'App.swift', content: 'oops' }], { source: 'cli', waitMs: 0 });
    const error = await client.finish(change).then(
      () => null,
      (err: unknown) => err
    );
    expect(polls).toBe(2);
    expect(error).toMatchObject({ code: 'build_failed', rolledBack: true, diagnostics });
    expect(formatStudioError(error)).toContain("App.swift:3:5: cannot find 'oops' in scope");
  });
});

describe('A change Studio no longer knows', () => {
  test('ends the wait with an error of its own', async () => {
    const client = new StudioClient(serveStudio(tmpDir));
    await expect(client.finish({ activityId: 'gone', building: true })).rejects.toMatchObject({
      code: 'activity_lost',
    });
  });
});

describe('openpeach studio on the command line', () => {
  async function runCli(args: string[], cwd = REPO_ROOT) {
    const proc = Bun.spawn(['bun', CLI_ENTRY, ...args], { cwd, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { stdout, stderr, exitCode };
  }

  test('sends an edit and prints the outcome', async () => {
    const bodies: unknown[] = [];
    const url = serveStudio(tmpDir, () => undefined);
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        if (req.method === 'GET') return fetch(`${url}/api/studio/status`);
        bodies.push(await req.json());
        return Response.json({
          ok: true,
          activityId: 'a1',
          editedPaths: ['App.swift'],
          editStats: [{ path: 'App.swift', added: 1, removed: 1 }],
          build: { status: 'ok', version: 7 },
          undoDepth: 1,
        });
      },
    });
    servers.push(server);
    const studio = ['--studio', `http://127.0.0.1:${server.port}`];
    const edit = await runCli(['studio', 'edit', 'App.swift', '--old', 'a = 1', '--new', '', ...studio]);
    expect(edit).toMatchObject({ exitCode: 0, stderr: '' });
    expect(edit.stdout).toContain('App.swift +1 -1');
    expect(edit.stdout).toContain('version 7');
    expect(bodies).toMatchObject([{ source: 'cli', edits: [{ path: 'App.swift', oldText: 'a = 1', newText: '' }] }]);

    const json = await runCli(['studio', 'status', '--json', ...studio]);
    expect(JSON.parse(json.stdout)).toMatchObject({ projectDir: tmpDir, files: ['App.swift'] });
  });

  test('explains wrong usage and missing Studios', async () => {
    const usage = await runCli(['studio', 'edit', 'App.swift', '--old', 'x']);
    expect(usage.exitCode).toBe(2);
    expect(usage.stderr).toContain('--content-file');
    const tap = await runCli(['studio', 'tap', '1.5', '0.5']);
    expect(tap.exitCode).toBe(2);
  });

  test('--help prints the Studio usage', async () => {
    const help = await runCli(['studio', '--help']);
    expect(help).toMatchObject({ exitCode: 0, stderr: '' });
    expect(help.stdout).toContain('openpeach studio status');
  });

  test('refuses a project that is not SwiftUI and names the command that runs it', async () => {
    const dir = project('rn-app');
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'rn-app', main: 'index.js', dependencies: { 'react-native': '*', react: '*' } })
    );
    fs.writeFileSync(path.join(dir, 'index.js'), "import { AppRegistry } from 'react-native';\n");
    for (const target of [dir, project('empty')]) {
      const result = await runCli(['studio', target, '--port', '0']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`openpeach run ${target}`);
      expect(result.stderr).toContain('Usage: openpeach studio');
      expect(result.stderr).not.toContain('Usage: openpeach run');
    }
  });

  test('says that the port is taken before it builds anything', async () => {
    const dir = project('swift-app');
    fs.writeFileSync(
      path.join(dir, 'App.swift'),
      'import SwiftUI\n@main struct TestApp: App { var body: some Scene { WindowGroup { Text("Hi") } } }\n'
    );
    for (const hostname of ['127.0.0.1', '0.0.0.0']) {
      const taken = Bun.serve({ hostname, port: 0, fetch: () => new Response('') });
      servers.push(taken);
      const result = await runCli(['studio', dir, '--port', String(taken.port)]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`Port ${taken.port} is already in use`);
      expect(result.stderr).not.toContain('    at ');
      expect(result.stdout).toBe('');
    }
  });
});
