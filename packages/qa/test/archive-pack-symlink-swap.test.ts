import * as realFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, describe, expect, mock, test } from 'bun:test';

const realOpenSync = realFs.openSync;
const realReadFileSync = realFs.readFileSync;
let replaceBeforeRead: { filePath: string; replace: (filePath: string) => void } | null = null;

function replaceIfTargeted(file: unknown): void {
  const target = replaceBeforeRead;
  if (target && file === target.filePath) {
    replaceBeforeRead = null;
    target.replace(target.filePath);
  }
}

// The filesystem is the boundary: another process replaces a project file after
// packFilteredProjectArchive has lstat'ed it but before it opens or reads it.
mock.module('node:fs', () => ({
  ...realFs,
  openSync: (...args: Parameters<typeof realFs.openSync>) => {
    replaceIfTargeted(args[0]);
    return realOpenSync(...args);
  },
  readFileSync: (...args: Parameters<typeof realFs.readFileSync>) => {
    replaceIfTargeted(args[0]);
    return realReadFileSync(...args);
  },
}));

const { packFilteredProjectArchive } = await import('../src/archive');

const SECRET = 'SECRET-OUTSIDE-PROJECT'.padEnd(100, '!');
const tempDirs: string[] = [];
afterAll(() => {
  replaceBeforeRead = null;
  for (const dir of tempDirs) realFs.rmSync(dir, { recursive: true, force: true });
});

function makeProject(): { root: string; projectDir: string; outPath: string; outside: string } {
  const root = realFs.mkdtempSync(path.join(os.tmpdir(), 'op-archive-symlink-swap-'));
  tempDirs.push(root);
  const projectDir = path.join(root, 'project');
  realFs.mkdirSync(projectDir);
  realFs.writeFileSync(path.join(projectDir, 'a.txt'), 'a'.repeat(100));
  // Same length as the outside file, so a size check alone cannot notice the swap.
  realFs.writeFileSync(path.join(projectDir, 'b.txt'), 'b'.repeat(SECRET.length));
  const outside = path.join(root, 'outside-secret.txt');
  realFs.writeFileSync(outside, SECRET);
  return { root, projectDir, outPath: path.join(root, 'out.tar.gz'), outside };
}

function packedTextOrEmpty(outPath: string): string {
  if (!realFs.existsSync(outPath)) return '';
  return new TextDecoder().decode(gunzipSync(realReadFileSync(outPath)));
}

describe('packFilteredProjectArchive with a file replaced after the scan', () => {
  test('a file swapped for a symlink to an outside file fails the pack and never packs the target', async () => {
    const { projectDir, outPath, outside } = makeProject();
    replaceBeforeRead = {
      filePath: path.join(projectDir, 'b.txt'),
      replace: (filePath) => {
        realFs.rmSync(filePath);
        realFs.symlinkSync(outside, filePath);
      },
    };

    const packed = packFilteredProjectArchive(projectDir, outPath, { excludePatterns: [] });
    await expect(packed).rejects.toThrow('changed while packing');
    expect(packedTextOrEmpty(outPath)).not.toContain('SECRET-OUTSIDE-PROJECT');
  });

  test('a file replaced by a different same-size regular file fails the pack', async () => {
    const { root, projectDir, outPath } = makeProject();
    replaceBeforeRead = {
      filePath: path.join(projectDir, 'b.txt'),
      replace: (filePath) => {
        const staged = path.join(root, 'staged.txt');
        realFs.writeFileSync(staged, SECRET);
        realFs.renameSync(staged, filePath);
      },
    };

    await expect(packFilteredProjectArchive(projectDir, outPath, { excludePatterns: [] })).rejects.toThrow(
      'changed while packing',
    );
    expect(realFs.existsSync(outPath)).toBe(false);
  });
});
