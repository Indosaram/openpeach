import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDevicePreset } from '../../core/src/index.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const SECRET = 'OPENPEACH-SECRET-OUTSIDE-PROJECT';

const tempDirs: string[] = [];
const procs: Bun.Subprocess[] = [];

afterAll(async () => {
  for (const proc of procs) {
    proc.kill();
    await proc.exited;
  }
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function makeRnProject(): { projectDir: string; secretPath: string } {
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-rn-outside-'));
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-rn-assets-'));
  tempDirs.push(outsideDir, projectDir);
  const secretPath = path.join(outsideDir, 'secret.svg');
  fs.writeFileSync(secretPath, `<svg xmlns="http://www.w3.org/2000/svg"><!-- ${SECRET} --></svg>\n`);

  fs.mkdirSync(path.join(projectDir, 'assets'));
  fs.writeFileSync(path.join(projectDir, 'assets/ok.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  fs.writeFileSync(path.join(projectDir, 'assets/retarget.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  fs.symlinkSync(secretPath, path.join(projectDir, 'assets/escape.svg'));
  fs.writeFileSync(
    path.join(projectDir, 'package.json'),
    JSON.stringify({ name: 'rn-assets-demo', version: '1.0.0', main: 'App.tsx', dependencies: { react: '19.0.0', 'react-native': '0.79.0' } })
  );
  fs.writeFileSync(
    path.join(projectDir, 'App.tsx'),
    `import React from 'react';
import { SafeAreaView, Text } from 'react-native';
export default function App() {
  return (
    <SafeAreaView testID="safe-root" style={{ flex: 1 }}>
      <Text testID="safe-child">Inside safe area</Text>
    </SafeAreaView>
  );
}
`
  );
  return { projectDir, secretPath };
}

async function startRun(projectDir: string, device: string): Promise<string> {
  const proc = Bun.spawn({
    cmd: [process.execPath, CLI_ENTRY, 'run', projectDir, '--port', '0', '--no-hmr', '--device', device],
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'inherit',
  });
  procs.push(proc);
  const decoder = new TextDecoder();
  let out = '';
  const reader = proc.stdout.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
    const match = out.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/);
    if (match) {
      // Same as leaving a for-await loop early: cancel the stream.
      await reader.cancel();
      return match[1]!;
    }
  }
  throw new Error(`openpeach run exited before listening:\n${out}`);
}

function findByTestID(node: any, testID: string): any | null {
  if (!node || typeof node !== 'object') return null;
  if (node.testID === testID) return node;
  for (const child of node.children ?? []) {
    const hit = findByTestID(child, testID);
    if (hit) return hit;
  }
  return null;
}

async function safeChildTop(baseUrl: string): Promise<number> {
  const payload = (await (await fetch(`${baseUrl}/api/scene`)).json()) as any;
  const child = findByTestID(payload.scene, 'safe-child');
  expect(child).not.toBeNull();
  return child.modelRect.y;
}

describe('openpeach run (RN): device safe area and project asset containment', () => {
  test('asset route refuses symlinks whose real path escapes the project root, at discovery and at serve time', async () => {
    const { projectDir, secretPath } = makeRnProject();
    const baseUrl = await startRun(projectDir, 'iphone-17-pro');

    const ok = await fetch(`${baseUrl}/assets/project/assets/ok.svg`);
    expect(ok.status).toBe(200);

    const escaped = await fetch(`${baseUrl}/assets/project/assets/escape.svg`);
    expect(escaped.status).toBe(404);
    expect(await escaped.text()).not.toContain(SECRET);

    fs.rmSync(path.join(projectDir, 'assets/retarget.svg'));
    fs.symlinkSync(secretPath, path.join(projectDir, 'assets/retarget.svg'));
    const retargeted = await fetch(`${baseUrl}/assets/project/assets/retarget.svg`);
    expect(retargeted.status).toBe(404);
    expect(await retargeted.text()).not.toContain(SECRET);
  });

  test('SafeAreaView uses the selected --device insets and follows /api/device switches', async () => {
    const { projectDir } = makeRnProject();
    const baseUrl = await startRun(projectDir, 'ipad-pro-11');
    expect(await safeChildTop(baseUrl)).toBe(resolveDevicePreset('ipad-pro-11').safeArea.top);

    const switched = await fetch(`${baseUrl}/api/device`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device: 'iphone-17-pro' }),
    });
    expect(switched.status).toBe(200);
    expect(await safeChildTop(baseUrl)).toBe(resolveDevicePreset('iphone-17-pro').safeArea.top);
  });
});
