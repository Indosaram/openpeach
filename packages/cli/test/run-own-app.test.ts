import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSkiaTextMeasurer, getCanvasKit, resolveBundledFontsDir, type LayoutNode } from '../../core/src/index.ts';
import type { SceneNodeInput } from '../../core/src/scene.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from '../../core/test/swiftwasm-compile-timeout.ts';
import type { ServerStreamMessage } from '../../streaming/src/protocol.ts';
import { freeLoopbackPort } from './loopback-port.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const KOTLIN_TIMEOUT_MS = 180_000;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-own-app-'));
const running: Bun.Subprocess[] = [];
afterEach(async () => {
  for (const cli of running.splice(0)) {
    cli.kill();
    await cli.exited;
  }
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const chromeBinary = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
].find((candidate) => fs.existsSync(candidate));

function writeProject(name: string, files: Record<string, string>): string {
  const projectDir = path.join(root, name);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(projectDir, file)), { recursive: true });
    fs.writeFileSync(path.join(projectDir, file), content);
  }
  return projectDir;
}

async function startRun(projectDir: string, ...args: string[]): Promise<string> {
  const cli = Bun.spawn({
    cmd: [process.execPath, CLI_ENTRY, 'run', projectDir, '--port', String(await freeLoopbackPort()), ...args],
    cwd: REPO_ROOT,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  running.push(cli);
  const decoder = new TextDecoder();
  const reader = cli.stdout.getReader();
  let out = '';
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    out += decoder.decode(read.value, { stream: true });
    const url = out.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (url) {
      await reader.cancel();
      return url;
    }
  }
  throw new Error(`openpeach run exited before listening:\n${out}`);
}

type Message = ServerStreamMessage | { type: 'swiftwasm_reload' | 'target_changed' | 'hello_ack' };

/** A page's socket: `send` resolves with every message up to and including the first of type `until`. */
async function connect(url: string) {
  const socket = new WebSocket(`${url.replace('http', 'ws')}/ws`);
  let seen: Message[] = [];
  let look = () => {};
  socket.onmessage = ({ data }) => {
    seen.push(JSON.parse(String(data)) as Message);
    look();
  };
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  const send = (message: object, until: Message['type']) =>
    new Promise<Message[]>((resolve) => {
      seen = [];
      look = () => {
        if (seen.some(({ type }) => type === until)) resolve(seen);
      };
      socket.send(JSON.stringify(message));
    });
  // Whatever greets a new page has arrived once the server answers this.
  await send({ type: 'hello', encoding: 'json' }, 'hello_ack');
  return { send, close: () => socket.close() };
}

const texts = (node: SceneNodeInput | null | undefined): string[] =>
  node ? [...(node.text ? [node.text] : []), ...(node.children ?? []).flatMap(texts)] : [];
const sceneTexts = (messages: Message[]) =>
  messages.flatMap((message) => (message.type === 'scene_diff' ? texts(message.fullScene as SceneNodeInput) : []));
const post = (url: string) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });

describe('Reset App and Run QA Replay on a React Native project', () => {
  test('restart the project or say that they cannot, and never show the demo', async () => {
    const url = await startRun(
      writeProject('rn', {
        'package.json': JSON.stringify({
          name: 'own', version: '1.0.0', main: 'App.tsx', dependencies: { react: '19.0.0', 'react-native': '0.79.0' },
        }),
        'App.tsx': "import { Text } from 'react-native';\nexport default () => <Text>{'started ' + Date.now()}</Text>;\n",
      }),
      '--no-hmr'
    );
    const shown = async () => texts(((await (await fetch(`${url}/api/scene`)).json()) as { scene: SceneNodeInput }).scene);
    const page = await connect(url);
    const [before] = await shown();
    expect(before).toStartWith('started ');

    const [restarted, ...others] = sceneTexts(await page.send({ type: 'reset' }, 'scene_diff'));
    expect(restarted).toStartWith('started ');
    expect(restarted).not.toBe(before);
    expect(others).toEqual([]);

    const reset = (await (await post(`${url}/api/reset`)).json()) as { scene: SceneNodeInput };
    expect(texts(reset.scene)[0]).toStartWith('started ');
    const now = await shown();

    const replay = await page.send({ type: 'qa_run' }, 'hmr_error');
    expect(sceneTexts(replay)).toEqual([]);
    expect(replay.at(-1)).toMatchObject({ error: expect.stringContaining('QA Replay') });
    const refusal = async (response: Response) => {
      expect(response.status).toBe(409);
      return ((await response.json()) as { error: string }).error;
    };
    expect(await refusal(await post(`${url}/api/qa/run`))).toContain('QA Replay');
    expect(await refusal(await fetch(`${url}/api/recording`))).toContain('recording');
    expect(await refusal(await fetch(`${url}/api/recording/scrub?frame=1`))).toContain('recording');
    const toDemo = { method: 'POST', body: JSON.stringify({ target: 'demo' }) };
    expect(await refusal(await fetch(`${url}/api/target`, toDemo))).toContain('demo');

    expect(sceneTexts(await page.send({ type: 'go_live' }, 'scene_diff'))).toEqual(now);
    expect(await shown()).toEqual(now);
    page.close();
  }, 60_000);
});

describe('text in a React Native project', () => {
  test('is laid out as wide as the browser draws it', async () => {
    const text = 'Wide heading';
    const style = { fontSize: 34, fontWeight: 700 };
    const url = await startRun(
      writeProject('rn-text', {
        'package.json': JSON.stringify({
          name: 'text', version: '1.0.0', main: 'App.tsx', dependencies: { react: '19.0.0', 'react-native': '0.79.0' },
        }),
        'App.tsx': `import { Text } from 'react-native';
export default () => <Text style={{ alignSelf: 'flex-start', fontSize: ${style.fontSize}, fontWeight: '${style.fontWeight}' }}>${text}</Text>;
`,
      }),
      '--no-hmr'
    );
    const { scene } = (await (await fetch(`${url}/api/scene`)).json()) as { scene: LayoutNode };
    const find = (node: LayoutNode): LayoutNode | undefined =>
      node.text === text ? node : node.children.map(find).find((found) => found);

    const ck = await getCanvasKit();
    const provider = ck.TypefaceFontProvider.Make();
    const font = fs.readFileSync(path.join(resolveBundledFontsDir(), 'Inter-Variable.ttf'));
    for (const name of ['Inter', 'SF Pro']) provider.registerFont(new Uint8Array(font).buffer, name);
    const drawn = createSkiaTextMeasurer(ck, provider)(text, style, Infinity)!;
    provider.delete();
    // Layout may round by less than a point.
    expect(Math.abs(find(scene)!.modelRect.width - drawn.width)).toBeLessThan(1);
  }, 60_000);
});

const plainRnApp = () =>
  writeProject('plain-rn', {
    'package.json': JSON.stringify({
      name: 'plain', version: '1.0.0', main: 'App.tsx', dependencies: { react: '19.0.0', 'react-native': '0.79.0' },
    }),
    'App.tsx': "import { Text } from 'react-native';\nexport default () => <Text>secret</Text>;\n",
  });

describe('requests from other sites', () => {
  /** What the server answers a WebSocket handshake with these headers. */
  const handshake = (url: string, headers: Record<string, string>) =>
    fetch(`${url}/ws`, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        ...headers,
      },
      signal: AbortSignal.timeout(5_000),
    }).then(({ status }) => status);

  test('cannot read the screen or send input, and the page itself still can', async () => {
    const url = await startRun(plainRnApp(), '--no-hmr');
    const foreignHost = { Host: 'evil.example' };
    const foreignOrigin = { Origin: 'https://evil.example' };
    const input = { method: 'POST', body: JSON.stringify({ type: 'touch', phase: 'began', x: 1, y: 1 }) };
    for (const headers of [foreignHost, foreignOrigin, { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors' }]) {
      expect((await fetch(`${url}/api/scene`, { headers })).status).toBe(403);
      expect((await fetch(`${url}/api/input`, { ...input, headers })).status).toBe(403);
      expect((await fetch(`${url}/api/reset`, { method: 'POST', headers })).status).toBe(403);
      expect(await handshake(url, headers)).toBe(403);
    }
    expect((await fetch(url, { headers: foreignHost })).status).toBe(403);

    // A link from elsewhere opens the page, whose own requests carry its origin.
    const followed = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' };
    expect((await fetch(url, { headers: followed })).status).toBe(200);
    const byName = url.replace('127.0.0.1', 'localhost');
    for (const origin of [url, byName]) {
      const headers = { Host: new URL(origin).host, Origin: origin };
      expect((await fetch(`${url}/api/scene`, { headers })).status).toBe(200);
      expect(await handshake(url, headers)).toBe(101);
    }
  }, 60_000);

  test('are told apart by Origin alone when --host opens the server to the network', async () => {
    const url = await startRun(plainRnApp(), '--no-hmr', '--host', '0.0.0.0');
    const Host = 'my-mac.local:4173';
    expect((await fetch(`${url}/api/scene`, { headers: { Host, Origin: `http://${Host}` } })).status).toBe(200);
    expect((await fetch(`${url}/api/scene`, { headers: { Host, Origin: 'https://evil.example' } })).status).toBe(403);
  }, 60_000);
});

test('the server of an .app bundle refuses requests from other sites and malformed paths', async () => {
  const app = writeProject('Own.app', {
    'Info.plist':
      '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>own.app</string>' +
      '<key>CFBundleExecutable</key><string>Own</string><key>CFBundleName</key><string>Own</string></dict></plist>',
    Own: '',
    'capacitor.config.json': JSON.stringify({ appId: 'own.app', appName: 'Own' }),
    'public/index.html': '<!doctype html><title>own</title>',
  });
  const url = await startRun(app);
  const page = `${url}/__ipa_webview__/index.html`;
  expect((await fetch(page)).status).toBe(200);
  expect((await fetch(page, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
  expect((await fetch(page, { headers: { Host: 'evil.example' } })).status).toBe(403);
  expect((await fetch(`${url}/__ipa_webview__/%E0%A4%A`)).status).toBe(400);
}, 60_000);

describe('arguments after --', () => {
  test.each([
    ['a React Native project', plainRnApp],
    ['an Android project without a Gradle application', () => path.join(REPO_ROOT, 'examples/android-compose-app')],
  ])('stop the run of %s, which cannot take them', async (_, project) => {
    const cli = Bun.spawn({
      cmd: [process.execPath, CLI_ENTRY, 'run', project(), '--port', '0', '--no-hmr', '--', '--scene', 'x'],
      cwd: REPO_ROOT,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    running.push(cli);
    const out = new Response(cli.stdout).text();
    const { value } = await cli.stderr.getReader().read();
    const error = new TextDecoder().decode(value);
    expect(error).toStartWith('Error: ');
    expect(error).toContain('--scene x');
    expect(await cli.exited).toBe(1);
    expect(await out).not.toContain('listening');
  }, KOTLIN_TIMEOUT_MS);
});

describe.skipIf(!Bun.which('kotlinc'))('Reset App on an Android project', () => {
  test('restarts a healthy app, and keeps only the error of one that does not compile', async () => {
    const projectDir = path.join(root, 'android');
    fs.cpSync(path.join(REPO_ROOT, 'examples/android-compose-app'), projectDir, { recursive: true });
    const url = await startRun(projectDir, '--no-hmr');
    const own = texts(((await (await fetch(`${url}/api/scene`)).json()) as { scene: SceneNodeInput }).scene);
    const page = await connect(url);
    expect(sceneTexts(await page.send({ type: 'reset' }, 'scene_diff'))).toEqual(own);
    // The page takes an error off the screen when it hears of an update.
    await page.send({ type: 'qa_run' }, 'hmr_error');
    expect(sceneTexts(await page.send({ type: 'reset' }, 'hmr_update'))).toEqual(own);

    const source = fs
      .readdirSync(projectDir, { recursive: true, encoding: 'utf8' })
      .find((file) => file.endsWith('.kt'))!;
    fs.appendFileSync(path.join(projectDir, source), '\nfun broken( {\n');
    const failed = await page.send({ type: 'reset' }, 'hmr_error');
    expect(sceneTexts(failed)).toEqual([]);
    expect((await fetch(`${url}/api/scene`)).status).toBe(404);
    page.close();
  }, KOTLIN_TIMEOUT_MS);
});

const swiftApp = (body: string) =>
  `import SwiftUI\n\n@main\nstruct OwnApp: App {\n    var body: some Scene { WindowGroup { ${body} } }\n}\n`;
const imageset = (file: string) => JSON.stringify({ images: [{ filename: file, idiom: 'universal' }] });
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 12"><path d="M0 0h24v12H0z"/></svg>';

describe('a SwiftUI project', () => {
  test.skipIf(!chromeBinary)('restarts on Reset App and shows an image added while it runs', async () => {
    const projectDir = writeProject('swift', {
      'App/OwnApp.swift': swiftApp('Image("first")'),
      'App/Assets.xcassets/first.imageset/Contents.json': imageset('first.svg'),
      'App/Assets.xcassets/first.imageset/first.svg': svg,
    });
    const url = await startRun(projectDir);
    expect((await fetch(`${url}/assets/project/images/%E0%A4%A`)).status).toBe(400);
    const page = await connect(url);
    expect(sceneTexts(await page.send({ type: 'reset' }, 'swiftwasm_reload'))).toEqual([]);
    expect((await post(`${url}/api/qa/run`)).status).toBe(409);
    page.close();

    await using view = new Bun.WebView({ backend: { type: 'chrome', path: chromeBinary! } });
    await view.navigate(url);
    // `currentScene` is the scene the page gave to its compositor.
    const imagesShown = (count: number) => `new Promise((resolve) => {
      const images = (node) => node ? [...(node.imageBase64 ? [node.imageBase64] : []), ...(node.children ?? []).flatMap(images)] : [];
      const look = () => {
        const shown = images(currentScene);
        if (shown.length === ${count}) resolve(shown.length); else requestAnimationFrame(look);
      };
      look();
    })`;
    expect(await view.evaluate(imagesShown(1))).toBe(1);
    writeProject('swift', {
      // Sorts before the image that is already there.
      'App/Assets.xcassets/added.imageset/added.svg': svg,
      'App/Assets.xcassets/added.imageset/Contents.json': imageset('added.svg'),
      'App/OwnApp.swift': swiftApp('VStack { Image("first"); Image("added") }'),
    });
    expect(await view.evaluate(imagesShown(2))).toBe(2);
    const config = (await (await fetch(`${url}/api/run-config`)).json()) as { imageAssets: string[] };
    expect(config.imageAssets.sort()).toEqual(['added', 'first']);
  }, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);
});
