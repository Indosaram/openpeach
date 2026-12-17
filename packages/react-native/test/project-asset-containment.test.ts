import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import { resolveReactNativeProject, serveProjectAsset } from '../src/index.ts';

// Valid minimal 1x1 transparent PNG
const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

const createdTempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdTempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of createdTempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeProjectWithOutsideSecret() {
  const projectDir = makeTempDir('openpeach-asset-root-');
  const outsideDir = makeTempDir('openpeach-asset-outside-');
  const secretPath = path.join(outsideDir, 'secret.png');
  fs.writeFileSync(secretPath, TINY_PNG_BYTES);
  fs.mkdirSync(path.join(projectDir, 'assets'));
  fs.writeFileSync(path.join(projectDir, 'assets/hero.png'), TINY_PNG_BYTES);
  fs.writeFileSync(
    path.join(projectDir, 'package.json'),
    JSON.stringify({ name: 'asset-containment-app', main: './App.js' })
  );
  fs.writeFileSync(
    path.join(projectDir, 'App.js'),
    "const hero = require('./assets/hero.png');\nexport default function App() { return null; }\n"
  );
  return { projectDir, secretPath };
}

describe('RN project asset serving stays inside the project root', () => {
  test('a symlink inside the project pointing outside it is never discovered or served', () => {
    const { projectDir, secretPath } = makeProjectWithOutsideSecret();
    fs.symlinkSync(secretPath, path.join(projectDir, 'assets/leak.png'));
    fs.writeFileSync(
      path.join(projectDir, 'App.js'),
      "const hero = require('./assets/hero.png');\nconst leak = require('./assets/leak.png');\nexport default function App() { return null; }\n"
    );

    const resolved = resolveReactNativeProject(projectDir);
    expect(resolved.assets.map((a) => a.relativePath)).toEqual(['assets/hero.png']);
    expect(serveProjectAsset(resolved, '/assets/project/assets/leak.png')).toBeNull();
    expect(serveProjectAsset(resolved, '/assets/project/secret.png')).toBeNull();
    expect(serveProjectAsset(resolved, '/assets/project/assets/hero.png')?.bytes[0]).toBe(0x89);
  });

  test('an asset retargeted to a symlink after discovery is refused at serve time', () => {
    const { projectDir, secretPath } = makeProjectWithOutsideSecret();
    const resolved = resolveReactNativeProject(projectDir);
    expect(serveProjectAsset(resolved, '/assets/project/assets/hero.png')).not.toBeNull();

    const heroPath = path.join(projectDir, 'assets/hero.png');
    fs.rmSync(heroPath);
    fs.symlinkSync(secretPath, heroPath);
    expect(serveProjectAsset(resolved, '/assets/project/assets/hero.png')).toBeNull();
  });
});
