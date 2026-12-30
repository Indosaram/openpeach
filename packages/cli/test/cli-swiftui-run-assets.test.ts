import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveBundledFontsDir } from '../../core/src/index.ts';
import type { ProjectManifest } from '../../core/src/project-fonts.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from '../../core/test/swiftwasm-compile-timeout.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const APP_ARGS = ['--name', 'a b', '--port=1', '</script><script>'];

let projectDir: string;
let proc: Bun.Subprocess<'ignore', 'pipe', 'inherit'>;
let baseUrl: string;

function writeProject(files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(projectDir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

async function readBaseUrl(stdout: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  const reader = stdout.getReader();
  let out = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) throw new Error(`openpeach run exited before listening:\n${out}`);
    out += decoder.decode(value, { stream: true });
    const url = out.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (url) {
      await reader.cancel();
      return url;
    }
  }
}

beforeAll(async () => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-swiftui-assets-'));
  writeProject({
    'App/ProbeApp.swift':
      'import SwiftUI\n\n@main\nstruct ProbeApp: App {\n    var body: some Scene { WindowGroup { Text("Probe") } }\n}\n',
    'App/Info.plist': '<plist><dict><key>UIAppFonts</key><array><string>Code.ttf</string></array></dict></plist>',
    'App/Assets.xcassets/Icons/Contents.json': '{"properties":{"provides-namespace":true}}',
    'App/Assets.xcassets/Icons/mark.imageset/Contents.json':
      '{"images":[{"filename":"mark.svg","idiom":"universal"}],"properties":{"template-rendering-intent":"template"}}',
    'App/Assets.xcassets/Icons/mark.imageset/mark.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 12"/>',
  });
  fs.copyFileSync(path.join(resolveBundledFontsDir(), 'JetBrainsMono-Variable.ttf'), path.join(projectDir, 'App/Code.ttf'));
  proc = Bun.spawn({
    cmd: [process.execPath, CLI_ENTRY, 'run', projectDir, '--port', '0', '--no-hmr', '--', ...APP_ARGS],
    cwd: REPO_ROOT,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  baseUrl = await readBaseUrl(proc.stdout);
}, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);

afterAll(async () => {
  proc?.kill();
  await proc?.exited;
  fs.rmSync(projectDir, { recursive: true, force: true });
});

test('arguments after -- reach an Android app run from its Gradle build', async () => {
  const androidDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-gradle-args-'));
  try {
    fs.mkdirSync(path.join(androidDir, 'app/src/main'), { recursive: true });
    fs.writeFileSync(path.join(androidDir, 'gradlew'), '#!/bin/sh\nexit 1\n');
    fs.writeFileSync(path.join(androidDir, 'settings.gradle.kts'), 'include(":app")\n');
    fs.writeFileSync(path.join(androidDir, 'app/build.gradle.kts'), 'plugins { id("com.android.application") }\n');
    fs.writeFileSync(path.join(androidDir, 'app/src/main/AndroidManifest.xml'), '<manifest/>\n');
    const run = Bun.spawn({
      cmd: [process.execPath, CLI_ENTRY, 'run', androidDir, '--port', '0', '--no-hmr', '--', '--ei', 'Page', 'three'],
      cwd: REPO_ROOT,
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'pipe',
    });
    // The adapter reads the extras before it builds, so a bad one ends the run.
    expect(await new Response(run.stderr).text()).toContain('three');
    expect(await run.exited).not.toBe(0);
  } finally {
    fs.rmSync(androidDir, { recursive: true, force: true });
  }
});

describe('openpeach run (SwiftUI): what the page gets from the project', () => {
  test('the manifest lists bundled fonts, image settings and the arguments after --', async () => {
    const manifest = (await (await fetch(`${baseUrl}/assets/project/manifest.json?launchArguments=url`)).json()) as ProjectManifest;
    expect(manifest.launchArguments).toEqual(APP_ARGS);
    expect(manifest.imageScales).toEqual({ 'Icons/mark': 1 });
    expect(manifest.templateImages).toEqual(['Icons/mark']);
    expect(manifest.fonts.map((f) => f.family)).toEqual(['JetBrains Mono']);
    expect(await (await fetch(baseUrl)).text()).not.toContain(APP_ARGS.at(-1)!);

    const font = await fetch(baseUrl + manifest.fonts[0]!.url);
    expect(font.headers.get('content-type')).toBe('font/ttf');
    expect((await font.arrayBuffer()).byteLength).toBe(fs.statSync(path.join(projectDir, 'App/Code.ttf')).size);
  });

  test('a namespaced catalog image is served with its viewBox size', async () => {
    const image = await fetch(`${baseUrl}/assets/project/images/${encodeURIComponent('Icons/mark')}`);
    expect(image.status).toBe(200);
    expect(await image.text()).toContain('width="24" height="12"');
  });

  test('the demo scene never stands in for a project that has not drawn', async () => {
    expect((await fetch(`${baseUrl}/api/scene`)).status).toBe(404);
    const switched = await fetch(`${baseUrl}/api/device`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device: 'iphone-12-pro' }),
    });
    expect(switched.status).toBe(200);
    expect(await switched.json()).not.toHaveProperty('scene');

    const received: string[] = [];
    const { promise: pong, resolve, reject } = Promise.withResolvers<void>();
    const ws = new WebSocket(`${baseUrl.replace('http', 'ws')}/ws`);
    ws.onerror = () => reject(new Error('WebSocket failed'));
    ws.onmessage = ({ data }) => {
      const type = (JSON.parse(String(data)) as { type: string }).type;
      received.push(type);
      // The server answers in order, so this reply comes after everything it sends on connect.
      if (type === 'error') resolve();
    };
    ws.onopen = () => ws.send('not json');
    await pong;
    ws.close();
    expect(received).toContain('target_changed');
    expect(received).not.toContain('scene_diff');
  });
});
