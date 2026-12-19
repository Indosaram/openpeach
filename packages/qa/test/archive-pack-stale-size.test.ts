import * as realFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, mock, test } from 'bun:test';

const realReadFileSync = realFs.readFileSync;
let rewriteBeforeRead: { filePath: string; contents: string } | null = null;

// The filesystem is the boundary: an external writer (editor, bundler) rewrites a project file
// after packFilteredProjectArchive has lstat'ed it but before it reads the bytes.
mock.module('node:fs', () => ({
  ...realFs,
  readFileSync: (...args: Parameters<typeof realFs.readFileSync>) => {
    const target = rewriteBeforeRead;
    if (target && args[0] === target.filePath) {
      rewriteBeforeRead = null;
      realFs.writeFileSync(target.filePath, target.contents);
    }
    return realReadFileSync(...args);
  },
}));

const { packFilteredProjectArchive } = await import('../src/archive');

const tempDirs: string[] = [];
afterAll(() => {
  rewriteBeforeRead = null;
  for (const dir of tempDirs) realFs.rmSync(dir, { recursive: true, force: true });
});

function makeProject(): { projectDir: string; outPath: string } {
  const root = realFs.mkdtempSync(path.join(os.tmpdir(), 'op-archive-stale-size-'));
  tempDirs.push(root);
  const projectDir = path.join(root, 'project');
  realFs.mkdirSync(projectDir);
  realFs.writeFileSync(path.join(projectDir, 'a.txt'), 'a'.repeat(100));
  realFs.writeFileSync(path.join(projectDir, 'b.txt'), 'b'.repeat(1000));
  return { projectDir, outPath: path.join(root, 'out.tar.gz') };
}

describe('packFilteredProjectArchive with a file rewritten during packing', () => {
  test('a file that grows between lstat and read fails the pack instead of overflowing the tar buffer', async () => {
    const { projectDir, outPath } = makeProject();
    rewriteBeforeRead = { filePath: path.join(projectDir, 'b.txt'), contents: 'b'.repeat(5000) };
    await expect(packFilteredProjectArchive(projectDir, outPath, { excludePatterns: [] })).rejects.toThrow(
      'changed while packing',
    );
    expect(realFs.existsSync(outPath)).toBe(false);
  });

  test('a file that shrinks between lstat and read fails the pack instead of reporting stale sizes', async () => {
    const { projectDir, outPath } = makeProject();
    rewriteBeforeRead = { filePath: path.join(projectDir, 'b.txt'), contents: 'b'.repeat(10) };
    await expect(packFilteredProjectArchive(projectDir, outPath, { excludePatterns: [] })).rejects.toThrow(
      'changed while packing',
    );
    expect(realFs.existsSync(outPath)).toBe(false);
  });
});
