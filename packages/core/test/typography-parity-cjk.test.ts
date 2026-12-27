import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CJK_FONT_SPECS,
  clearLoadedCjkFonts,
  detectCjkScripts,
  ensureCjkFontsLoaded,
  renderSceneWithSkia,
  resolveBundledFontsDir,
  verifyFontSha256,
} from '../src/index.ts';
import type { LayoutNode } from '../src/scene.ts';

const IDENTITY_TRANSFORM = {
  translateX: 0,
  translateY: 0,
  scale: 1,
  scaleX: 1,
  scaleY: 1,
  rotate: 0,
  anchorX: 0.5,
  anchorY: 0.5,
  opacity: 1,
};

function makeLayoutBox(node: {
  type: LayoutNode['type'];
  id?: string;
  text?: string;
  style?: LayoutNode['style'];
  modelRect: NonNullable<LayoutNode['modelRect']>;
  children: LayoutNode[];
}): LayoutNode {
  return {
    ...node,
    presentationRect: { ...node.modelRect },
    presentationTransform: { ...IDENTITY_TRANSFORM },
  };
}

function makeCjkScene(): LayoutNode {
  return makeLayoutBox({
    type: 'View',
    id: 'root',
    style: { backgroundColor: '#FFFFFF' },
    modelRect: { x: 0, y: 0, width: 390, height: 220 },
    children: [
      makeLayoutBox({
        type: 'Text',
        id: 'title',
        text: '千代田区 / 성동구 / 曇り',
        style: {
          fontSize: 28,
          fontWeight: 600,
          color: '#111111',
        },
        modelRect: { x: 20, y: 24, width: 350, height: 48 },
        children: [],
      }),
      makeLayoutBox({
        type: 'Text',
        id: 'ko',
        text: '서울특별시 성동구 · 맑음 24°',
        style: {
          fontSize: 18,
          fontWeight: 400,
          color: '#222222',
        },
        modelRect: { x: 20, y: 84, width: 350, height: 34 },
        children: [],
      }),
      makeLayoutBox({
        type: 'Text',
        id: 'ja',
        text: '東京都 千代田区 · 曇り 21°',
        style: {
          fontSize: 18,
          fontWeight: 400,
          color: '#222222',
        },
        modelRect: { x: 20, y: 126, width: 350, height: 34 },
        children: [],
      }),
      makeLayoutBox({
        type: 'Text',
        id: 'multirun',
        text: 'Bold Red + Semibold Blue',
        style: {
          fontSize: 18,
          fontWeight: 700,
          color: 'rgba(255, 0, 0, 1)',
          textRuns: [
            { text: 'Bold Red', fontSize: 18, fontWeight: 700, color: 'rgba(255, 0, 0, 1)' },
            { text: ' + ', fontSize: 18, fontWeight: 200, color: 'rgba(128, 128, 128, 1)' },
            { text: 'Semibold Blue', fontSize: 18, fontWeight: 600, color: 'rgba(0, 0, 255, 1)' },
          ],
        },
        modelRect: { x: 20, y: 170, width: 350, height: 34 },
        children: [],
      }),
    ],
  });
}

function resolvePortableCjkCacheDir(): string | null {
  const candidates: string[] = [];
  const envFontDir = process.env.OPENPEACH_FONT_DIR?.trim();
  const envCacheDir = process.env.OPENPEACH_FONT_CACHE_DIR?.trim();
  if (envFontDir) candidates.push(envFontDir);
  if (envCacheDir) candidates.push(envCacheDir);

  const repoRoot = path.resolve(import.meta.dir, '../../..');
  candidates.push(path.join(repoRoot, '.openpeach-cache', 'fonts'));

  // When running inside a git worktree, also check the main repository's shared cache portably.
  const dotGitPath = path.join(repoRoot, '.git');
  try {
    if (fs.existsSync(dotGitPath) && fs.statSync(dotGitPath).isFile()) {
      const gitPtr = fs.readFileSync(dotGitPath, 'utf8').trim();
      const match = /^gitdir:\s*(.+)$/.exec(gitPtr);
      if (match?.[1]) {
        const gitDir = path.resolve(repoRoot, match[1].trim());
        const mainRepoRoot = path.resolve(gitDir, '../../..');
        candidates.push(path.join(mainRepoRoot, '.openpeach-cache', 'fonts'));
      }
    }
  } catch {
    // Ignore git pointer inspection failures
  }

  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, CJK_FONT_SPECS.kr.filename)) &&
      fs.existsSync(path.join(dir, CJK_FONT_SPECS.jp.filename))
    ) {
      return dir;
    }
  }
  return null;
}

describe('Typography parity & on-demand OFL CJK fallback', () => {
  const prevDisableSys = process.env.OPENPEACH_DISABLE_SYSTEM_FONTS;
  const prevFontDir = process.env.OPENPEACH_FONT_DIR;
  const prevCacheDir = process.env.OPENPEACH_FONT_CACHE_DIR;

  afterEach(() => {
    clearLoadedCjkFonts();
    if (prevDisableSys === undefined) delete process.env.OPENPEACH_DISABLE_SYSTEM_FONTS;
    else process.env.OPENPEACH_DISABLE_SYSTEM_FONTS = prevDisableSys;
    if (prevFontDir === undefined) delete process.env.OPENPEACH_FONT_DIR;
    else process.env.OPENPEACH_FONT_DIR = prevFontDir;
    if (prevCacheDir === undefined) delete process.env.OPENPEACH_FONT_CACHE_DIR;
    else process.env.OPENPEACH_FONT_CACHE_DIR = prevCacheDir;
  });

  test('detects Korean and Japanese CJK codepoint ranges accurately', () => {
    expect(detectCjkScripts('OpenPeach 17pt')).toEqual({
      hasCjk: false,
      needsKorean: false,
      needsJapanese: false,
      scripts: [],
    });
    expect(detectCjkScripts('성동구')).toEqual({
      hasCjk: true,
      needsKorean: true,
      needsJapanese: false,
      scripts: ['kr'],
    });
    expect(detectCjkScripts('千代田区 曇り')).toEqual({
      hasCjk: true,
      needsKorean: false,
      needsJapanese: true,
      scripts: ['jp'],
    });
    expect(detectCjkScripts('千代田区 / 성동구 / 曇り')).toEqual({
      hasCjk: true,
      needsKorean: true,
      needsJapanese: true,
      scripts: ['kr', 'jp'],
    });
  });

  test('bundled assets/fonts contains no proprietary Apple or CJK fonts and every file is <= 500 KB', () => {
    const MAX_BUNDLED_FONT_BYTES = 500 * 1024; // 512,000 bytes hard gate
    const fontsDir = resolveBundledFontsDir();
    const files = fs.readdirSync(fontsDir);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(file).not.toMatch(/sfns|sfui|apple|hiragino|noto.*(kr|jp|cjk)/i);
      const stat = fs.statSync(path.join(fontsDir, file));
      if (stat.isFile()) {
        expect(stat.size).toBeLessThanOrEqual(MAX_BUNDLED_FONT_BYTES);
      }
    }
  });

  test('offline CJK fetch failure with empty cache falls back gracefully without unhandled rejection', async () => {
    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-cjk-offline-'));
    try {
      const result = await ensureCjkFontsLoaded('千代田区 / 성동구 / 曇り', null, {
        cacheDir: tmpCache,
        env: {},
        fetchImpl: async () => {
          throw new Error('offline simulated network error');
        },
      });
      expect(result.neededScripts).toEqual(['kr', 'jp']);
      expect(result.loadedScripts).toEqual([]);
      expect(result.failedScripts.sort()).toEqual(['jp', 'kr']);
      expect(result.errors.kr).toContain('offline');
      expect(result.errors.jp).toContain('offline');
    } finally {
      fs.rmSync(tmpCache, { recursive: true, force: true });
    }
  });

  test('renders Korean + Japanese CJK and multi-run rich colors cleanly under OPENPEACH_DISABLE_SYSTEM_FONTS=1 with .openpeach-cache/fonts/', async () => {
    const repoCacheDir = resolvePortableCjkCacheDir();
    if (repoCacheDir) {
      expect(
        verifyFontSha256(
          fs.readFileSync(path.join(repoCacheDir, CJK_FONT_SPECS.kr.filename)),
          CJK_FONT_SPECS.kr.sha256
        )
      ).toBe(true);
      expect(
        verifyFontSha256(
          fs.readFileSync(path.join(repoCacheDir, CJK_FONT_SPECS.jp.filename)),
          CJK_FONT_SPECS.jp.sha256
        )
      ).toBe(true);
      process.env.OPENPEACH_FONT_CACHE_DIR = repoCacheDir;
    }

    process.env.OPENPEACH_DISABLE_SYSTEM_FONTS = '1';
    const rendered = await renderSceneWithSkia(makeCjkScene(), {
      width: 390,
      height: 220,
      scale: 2,
      backgroundColor: '#FFFFFF',
    });

    expect(rendered.width).toBe(780);
    expect(rendered.height).toBe(440);
    expect(rendered.png.byteLength).toBeGreaterThan(2000);

    // Count dark ink pixels in the CJK title band (y = 48..140 in 2x px) and red/blue pixels in multi-run band
    const px = rendered.rgba;
    let cjkInkPixels = 0;
    let redPixels = 0;
    let bluePixels = 0;
    for (let y = 48; y < 144; y++) {
      for (let x = 40; x < 700; x++) {
        const idx = (y * rendered.width + x) * 4;
        if (px[idx]! < 160 && px[idx + 1]! < 160 && px[idx + 2]! < 160) {
          cjkInkPixels++;
        }
      }
    }
    for (let y = 330; y < 420; y++) {
      for (let x = 40; x < 700; x++) {
        const idx = (y * rendered.width + x) * 4;
        const r = px[idx]!;
        const g = px[idx + 1]!;
        const b = px[idx + 2]!;
        if (r > 180 && g < 80 && b < 80) redPixels++;
        if (b > 180 && r < 80 && g < 80) bluePixels++;
      }
    }
    expect(cjkInkPixels).toBeGreaterThan(500);
    expect(redPixels).toBeGreaterThan(50);
    expect(bluePixels).toBeGreaterThan(50);
  });

  test('supports OPENPEACH_FONT_DIR offline pre-warm for CJK fonts', async () => {
    const portableCacheDir = resolvePortableCjkCacheDir();
    let prewarmDir = portableCacheDir;
    let tmpPrewarmDir: string | null = null;
    if (!prewarmDir) {
      // Portable CI/clean-machine fallback: seed a temp pre-warm dir with valid SFNT font bytes
      // so OPENPEACH_FONT_DIR offline resolution is always exercised without silently skipping.
      tmpPrewarmDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-cjk-prewarm-'));
      const bundledSfnt = fs.readFileSync(path.join(resolveBundledFontsDir(), 'Inter-Variable.ttf'));
      fs.writeFileSync(path.join(tmpPrewarmDir, CJK_FONT_SPECS.kr.filename), bundledSfnt);
      fs.writeFileSync(path.join(tmpPrewarmDir, CJK_FONT_SPECS.jp.filename), bundledSfnt);
      prewarmDir = tmpPrewarmDir;
    }
    const tmpEmptyCache = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-cjk-envdir-'));
    try {
      const registered: string[] = [];
      const mockProvider = {
        registerFont(_bytes: ArrayBuffer, family: string) {
          registered.push(family);
        },
      };
      const res = await ensureCjkFontsLoaded('千代田区 / 성동구', mockProvider, {
        cacheDir: tmpEmptyCache,
        env: { OPENPEACH_FONT_DIR: prewarmDir },
        fetchImpl: async () => {
          throw new Error('should not fetch when OPENPEACH_FONT_DIR satisfies request');
        },
      });
      expect(res.usedEnvDir).toBe(true);
      expect(res.loadedScripts.sort()).toEqual(['jp', 'kr']);
      expect(res.failedScripts).toEqual([]);
      expect(registered).toContain('Noto Sans KR');
      expect(registered).toContain('Noto Sans JP');
    } finally {
      fs.rmSync(tmpEmptyCache, { recursive: true, force: true });
      if (tmpPrewarmDir) {
        fs.rmSync(tmpPrewarmDir, { recursive: true, force: true });
      }
    }
  });
});
