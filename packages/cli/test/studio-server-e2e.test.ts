import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STUDIO_KEY_HEADER } from '../src/studio-access.ts';
import { STUDIO_RECORDS_DIR_ENV } from '../src/studio-client.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');

// The CLI start-up and each build bring up several processes, slow on a busy machine.
setDefaultTimeout(120_000);

/** Bun.serve drops a request without a body once it has been quiet for 12 s (measured on Bun 1.4). */
const IDLE_LIMIT_SECONDS = 12;
const SLOW_BUILD_SECONDS = 8;

/**
 * Stands in for the Swift toolchain: a source that says `oops` does not compile, one that says
 * `slow` takes a few seconds, and everything else becomes an empty module.
 */
const FAKE_SWIFT = `#!/bin/sh
case "$1" in
  build) ;;
  sdk) echo "swift-6.4.3-RELEASE_wasm"; exit 0 ;;
  *) echo "Swift version 6.4.3"; exit 0 ;;
esac
while [ $# -gt 0 ]; do
  case "$1" in
    --scratch-path) mkdir -p "$2"; exit 0 ;;
    --package-path) package="$2" ;;
  esac
  shift
done
if grep -rqs slow "$package/Sources"; then sleep ${SLOW_BUILD_SECONDS}; fi
found=$(grep -rn oops "$package/Sources" | head -1)
if [ -n "$found" ]; then
  echo "$(echo "$found" | cut -d: -f1,2):9: error: cannot find 'oops' in scope"
  exit 1
fi
mkdir -p "$package/.build/release"
printf '\\000asm\\001\\000\\000\\000' > "$package/.build/release/OpenPeachWasmApp.wasm"
`;

const APP_SOURCE = `import SwiftUI

@main
struct TestApp: App {
    var body: some Scene { WindowGroup { Text("Hi") } }
}
`;

type Message = Record<string, unknown> & { type: string };

/** A WebSocket that lets a test wait for the message it needs. */
class Socket {
  readonly messages: Message[] = [];
  private readonly ws: WebSocket;
  private waiting: Array<() => void> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return;
      this.messages.push(JSON.parse(event.data) as Message);
      for (const wake of this.waiting.splice(0)) wake();
    });
  }

  static async open(url: string): Promise<Socket> {
    const ws = new WebSocket(url);
    const socket = new Socket(ws);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error(`Cannot open ${url}`)), { once: true });
    });
    return socket;
  }

  async next(matches: (message: Message) => boolean): Promise<Message> {
    for (;;) {
      const index = this.messages.findIndex(matches);
      const [message] = index === -1 ? [] : this.messages.splice(0, index + 1).slice(-1);
      if (message) return message;
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
  }

  send(message: Message): void {
    this.ws.send(JSON.stringify(message));
  }

  close(): void {
    this.ws.close();
  }
}

let tmpDir: string;
let projectDir: string;
let recordsDir: string;
let base: string;
let key: string;
let proc: Bun.Subprocess<'ignore', 'pipe', 'inherit'>;

beforeAll(async () => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-studio-e2e-')));
  projectDir = path.join(tmpDir, 'app');
  recordsDir = path.join(tmpDir, 'records');
  const imageset = path.join(projectDir, 'Assets.xcassets/Peach.imageset');
  fs.mkdirSync(imageset, { recursive: true });
  fs.writeFileSync(path.join(imageset, 'peach.png'), 'first');
  fs.writeFileSync(path.join(projectDir, 'App.swift'), APP_SOURCE);
  const swift = path.join(tmpDir, 'swift');
  fs.writeFileSync(swift, FAKE_SWIFT, { mode: 0o755 });

  proc = Bun.spawn(['bun', CLI_ENTRY, 'studio', projectDir, '--port', '0', '--embedded', 'off'], {
    cwd: REPO_ROOT,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'inherit',
    env: {
      ...process.env,
      OPENPEACH_SWIFT_BIN: swift,
      OPENPEACH_SWIFTC_BIN: swift,
      OPENPEACH_SWIFTWASM_CACHE_DIR: path.join(tmpDir, 'cache'),
      [STUDIO_RECORDS_DIR_ENV]: recordsDir,
    },
  });
  const decoder = new TextDecoder();
  let output = '';
  const reader = proc.stdout.getReader();
  while (!output.includes('OpenPeach Studio listening on')) {
    const { done, value } = await reader.read();
    if (done) throw new Error(`Studio stopped before it listened: ${output}`);
    output += decoder.decode(value, { stream: true });
  }
  const record = JSON.parse(fs.readFileSync(path.join(recordsDir, `${proc.pid}.json`), 'utf8')) as {
    url: string;
    key: string;
  };
  base = record.url;
  key = record.key;
});

afterAll(async () => {
  proc.kill('SIGTERM');
  await proc.exited;
  const forgotten = fs.readdirSync(recordsDir);
  // The builder keeps a package per project path inside the repository.
  const cacheName = createHash('sha256').update(projectDir).digest('hex').slice(0, 16);
  fs.rmSync(path.join(REPO_ROOT, '.build/swiftwasm-cache', cacheName), { recursive: true, force: true });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  expect(forgotten).toEqual([]);
});

function post(route: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${base}/api/studio/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

/** Looks like a request that came in through a tunnel. */
const REMOTE = { 'X-Forwarded-For': '203.0.113.9' };

function edit(oldText: string, newText: string) {
  return post('edit', { source: 'mcp', edits: [{ path: 'App.swift', oldText, newText }] });
}

describe('a running Studio', () => {
  test('gives a remote caller the app without the project unless it has the key', async () => {
    const config = (await (await fetch(`${base}/api/run-config`)).json()) as Record<string, unknown>;
    expect(config).toMatchObject({ studioMode: true, access: 'full', projectDir, imageAssets: ['Peach'] });
    const remote = (await (await fetch(`${base}/api/run-config`, { headers: REMOTE })).json()) as Record<string, unknown>;
    expect(remote).toMatchObject({ studioMode: true, access: 'play' });
    expect(remote).not.toHaveProperty('projectDir');
    expect(remote).not.toHaveProperty('lanUrl');

    expect((await fetch(`${base}/api/studio/file?path=App.swift`, { headers: REMOTE })).status).toBe(403);
    const withKey = await fetch(`${base}/api/studio/file?path=App.swift`, {
      headers: { ...REMOTE, [STUDIO_KEY_HEADER]: key },
    });
    expect(withKey.status).toBe(200);

    const device = await fetch(`${base}/api/device`, { method: 'POST', headers: REMOTE, body: '{"device":"pixel-9"}' });
    expect(device.status).toBe(403);
    const broken = await fetch(`${base}/api/input`, { method: 'POST', headers: REMOTE, body: '{' });
    expect(await broken.text()).not.toContain(REPO_ROOT);
  });

  test('builds an edit, reloads every page, and tells only full pages about the project', async () => {
    const wsBase = base.replace('http', 'ws');
    const full = await Socket.open(`${wsBase}/ws`);
    // A page on a rebound host name is not on this machine.
    const { port } = new URL(base);
    const play = await Socket.open(`ws://studio.localhost:${port}/ws`);
    try {
      expect(await full.next((m) => m.type === 'studio_state')).toMatchObject({ build: { status: 'ok' } });
      // The build number alone, so the page can tell that it missed a build.
      expect(await play.next((m) => m.type.startsWith('studio_'))).toEqual({
        type: 'studio_state',
        runId: expect.any(String),
        build: { status: 'ok', version: expect.any(Number) },
      });
      const response = await edit('"Hi"', '"Hello"');
      expect(response.status).toBe(200);
      const { build } = (await response.json()) as { build: { version: number } };
      expect(await full.next((m) => m.type === 'swiftwasm_reload')).toMatchObject({ version: build.version });
      // The next message about Studio or the app is the reload: nothing about the change itself.
      const next = await play.next((m) => m.type.startsWith('studio_') || m.type === 'swiftwasm_reload');
      expect(next).toMatchObject({ type: 'swiftwasm_reload', version: build.version });
      expect(await full.next((m) => m.type === 'studio_activity')).toMatchObject({ source: 'mcp', status: 'done' });
      expect(play.messages.filter((m) => m.type.startsWith('studio_'))).toEqual([]);
    } finally {
      full.close();
      play.close();
    }
  });

  test('takes back an edit that does not compile and names the project file and line', async () => {
    const before = fs.readFileSync(path.join(projectDir, 'App.swift'), 'utf8');
    const response = await edit('"Hello"', 'oops');
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: 'build_failed',
      diagnostics: [{ file: 'App.swift', line: 5, column: 9, message: "cannot find 'oops' in scope" }],
    });
    expect(fs.readFileSync(path.join(projectDir, 'App.swift'), 'utf8')).toBe(before);
  });

  test('sends preview actions to the tab that is on screen', async () => {
    const socket = await Socket.open(`${base.replace('http', 'ws')}/ws`);
    try {
      socket.send({ type: 'studio_tab', visible: true });
      const answer = post('preview', { action: 'tap', x: 0.25, y: 0.75 });
      const command = await socket.next((m) => m.type === 'studio_preview_cmd');
      expect(command).toMatchObject({ action: 'tap', x: 0.25, y: 0.75 });
      await post('preview/result', { requestId: command.requestId, ok: true, version: 1, texts: ['Hello'] });
      expect(await (await answer).json()).toMatchObject({ ok: true, texts: ['Hello'] });
    } finally {
      socket.close();
    }
  });

  test('picks up a save that breaks the build, its fix, and a replaced image', async () => {
    const socket = await Socket.open(`${base.replace('http', 'ws')}/ws`);
    const file = path.join(projectDir, 'App.swift');
    const good = fs.readFileSync(file, 'utf8');
    try {
      fs.writeFileSync(file, good.replace('"Hello"', 'oops'));
      const error = await socket.next((m) => m.type === 'hmr_error');
      expect(error.error).toContain('App.swift:5:9');
      fs.writeFileSync(file, good.replace('TestApp', 'RenamedApp'));
      await socket.next((m) => m.type === 'swiftwasm_reload');
      const config = (await (await fetch(`${base}/api/run-config`)).json()) as { appName: string };
      expect(config.appName).toBe('RenamedApp');

      fs.writeFileSync(path.join(projectDir, 'Assets.xcassets/Peach.imageset/peach.png'), 'second');
      await socket.next((m) => m.type === 'swiftwasm_reload');
      expect(await (await fetch(`${base}/assets/project/images/Peach`)).text()).toBe('second');
    } finally {
      socket.close();
    }
  });

  test('keeps an undo without a body open for longer than the idle limit', async () => {
    expect((await edit('"Hello"', '"Bye"')).status).toBe(200);
    const socket = await Socket.open(`${base.replace('http', 'ws')}/ws`);
    try {
      fs.writeFileSync(path.join(projectDir, 'Slow.swift'), '// slow\n');
      await socket.next((m) => m.type === 'studio_activity' && m.source === 'external' && m.status === 'building');
      // The undo waits for this build and then runs its own.
      const started = performance.now();
      const response = await fetch(`${base}/api/studio/undo`, { method: 'POST' });
      expect(performance.now() - started).toBeGreaterThan(IDLE_LIMIT_SECONDS * 1000);
      expect(response.status).toBe(200);
      expect(fs.readFileSync(path.join(projectDir, 'App.swift'), 'utf8')).toContain('"Hello"');
    } finally {
      socket.close();
    }
  });
});
