import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import CanvasKitInit from 'canvaskit-wasm';
import {
  resolvePackageRoot,
  resolveBundledFontsDir,
  resolveWebPublicDir,
  resolveEngineWasmPath,
  resolveCanvasKitPaths,
} from '../src/package-paths.ts';
import {
  loadDefaultFonts,
  resolveDefaultFontEntries,
  resolveDefaultFontPath,
} from '../src/font-registry.ts';

describe('package-paths cross-platform resolver', () => {
  test('resolves package root, web public dir, engine wasm, and bundled fonts (< 2 MB)', () => {
    const root = resolvePackageRoot();
    const pkgJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      name?: string;
    };
    expect(pkgJson.name).toBe('@openpeach/cli');

    const webPublicDir = resolveWebPublicDir();
    expect(fs.existsSync(webPublicDir)).toBe(true);
    expect(fs.existsSync(path.join(webPublicDir, 'index.html'))).toBe(true);

    const engineWasmPath = resolveEngineWasmPath();
    expect(engineWasmPath.endsWith(path.join('packages', 'web', 'public', 'openpeach_engine.wasm'))).toBe(true);
    expect(fs.existsSync(engineWasmPath)).toBe(true);

    const fontsDir = resolveBundledFontsDir();
    expect(fs.existsSync(fontsDir)).toBe(true);
    const files = fs.readdirSync(fontsDir);
    expect(files).toContain('LICENSE.txt');
    expect(files.some((f) => f.endsWith('.ttf') || f.endsWith('.otf'))).toBe(true);

    let totalBytes = 0;
    for (const file of files) {
      const stat = fs.statSync(path.join(fontsDir, file));
      if (stat.isFile()) {
        totalBytes += stat.size;
      }
    }
    expect(totalBytes).toBeGreaterThan(0);
    expect(totalBytes).toBeLessThan(2 * 1024 * 1024);
  });

  test('resolves CanvasKit JS and WASM paths via import.meta.resolve or package-relative fallback', () => {
    const ckPaths = resolveCanvasKitPaths();
    expect(fs.existsSync(ckPaths.jsPath)).toBe(true);
    expect(fs.existsSync(ckPaths.wasmPath)).toBe(true);
    expect(ckPaths.jsPath.endsWith('canvaskit.js')).toBe(true);
    expect(ckPaths.wasmPath.endsWith('canvaskit.wasm')).toBe(true);
  });
});

describe('font-registry cross-platform bundled font loading', () => {
  test('happy path: OPENPEACH_DISABLE_SYSTEM_FONTS=1 loads bundled fonts and renders visible glyphs in CanvasKit', async () => {
    const ckPaths = resolveCanvasKitPaths();
    const ck = await CanvasKitInit({
      locateFile: (file: string) =>
        file.endsWith('.wasm') ? ckPaths.wasmPath : path.join(ckPaths.binDir, file),
    });

    const provider = ck.TypefaceFontProvider.Make();
    const loaded = loadDefaultFonts(provider, {
      env: { OPENPEACH_DISABLE_SYSTEM_FONTS: '1' },
    });

    expect(loaded.source).toBe('bundled');
    expect(loaded.usedSystemFonts).toBe(false);
    expect(loaded.fonts.length).toBeGreaterThanOrEqual(2);
    for (const font of loaded.fonts) {
      expect(font.filePath.startsWith('/System/Library/Fonts')).toBe(false);
      expect(font.byteLength).toBeGreaterThan(10_000);
    }
    expect(loaded.registeredFamilies).toContain('SF Pro');
    expect(loaded.registeredFamilies).toContain('SF Mono');
    expect(loaded.registeredFamilies).toContain('Inter');
    expect(loaded.registeredFamilies).toContain('JetBrains Mono');

    const width = 260;
    const height = 96;
    const surface = ck.MakeSurface(width, height);
    expect(surface).not.toBeNull();
    if (!surface) {
      provider.delete();
      return;
    }

    const canvas = surface.getCanvas();
    canvas.clear(ck.Color4f(1, 1, 1, 1));

    const sansStyle = new ck.ParagraphStyle({
      textStyle: {
        color: ck.Color4f(0.05, 0.05, 0.05, 1),
        fontFamilies: ['SF Pro', 'Inter', 'sans-serif'],
        fontSize: 24,
      },
    });
    const sansBuilder = ck.ParagraphBuilder.MakeFromFontProvider(sansStyle, provider);
    sansBuilder.addText('OpenPeach 1.0');
    const sansParagraph = sansBuilder.build();
    sansParagraph.layout(width - 16);
    canvas.drawParagraph(sansParagraph, 8, 8);

    const monoStyle = new ck.ParagraphStyle({
      textStyle: {
        color: ck.Color4f(0.05, 0.05, 0.05, 1),
        fontFamilies: ['SF Mono', 'JetBrains Mono', 'monospace'],
        fontSize: 18,
      },
    });
    const monoBuilder = ck.ParagraphBuilder.MakeFromFontProvider(monoStyle, provider);
    monoBuilder.addText('0123456789 OK');
    const monoParagraph = monoBuilder.build();
    monoParagraph.layout(width - 16);
    canvas.drawParagraph(monoParagraph, 8, 48);

    surface.flush();
    const pixels = canvas.readPixels(0, 0, {
      width,
      height,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Premul,
      colorSpace: ck.ColorSpace.SRGB,
    });

    expect(pixels).not.toBeNull();
    let darkSansPixels = 0;
    let darkMonoPixels = 0;
    if (pixels) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const idx = (y * width + x) * 4;
          const r = pixels[idx] ?? 255;
          const g = pixels[idx + 1] ?? 255;
          const b = pixels[idx + 2] ?? 255;
          if (r < 200 && g < 200 && b < 200) {
            if (y < 44) darkSansPixels++;
            else darkMonoPixels++;
          }
        }
      }
    }

    sansParagraph.delete();
    sansBuilder.delete();
    monoParagraph.delete();
    monoBuilder.delete();
    surface.delete();
    provider.delete();

    expect(darkSansPixels).toBeGreaterThan(100);
    expect(darkMonoPixels).toBeGreaterThan(100);
  });

  test('failure path: OPENPEACH_FONT_DIR=/nonexistent cleanly falls back to bundled fonts with zero crash', () => {
    const result = loadDefaultFonts(null, {
      env: {
        OPENPEACH_FONT_DIR: '/nonexistent-openpeach-fonts-dir',
        OPENPEACH_DISABLE_SYSTEM_FONTS: '1',
      },
    });

    expect(result.source).toBe('bundled');
    expect(result.usedSystemFonts).toBe(false);
    expect(result.fallbackReason).toContain('/nonexistent-openpeach-fonts-dir');
    expect(result.fonts.length).toBeGreaterThanOrEqual(2);

    const bundledDir = resolveBundledFontsDir();
    for (const font of result.fonts) {
      expect(font.filePath.startsWith(bundledDir)).toBe(true);
      expect(font.byteLength).toBeGreaterThan(10_000);
    }
  });

  test('failure path: empty or non-directory OPENPEACH_FONT_DIR cleanly falls back to bundled fonts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-empty-fonts-'));
    const tmpFile = path.join(tmpDir, 'not-a-dir.txt');
    fs.writeFileSync(tmpFile, 'hello', 'utf8');

    try {
      const fromEmpty = loadDefaultFonts(null, {
        env: { OPENPEACH_FONT_DIR: tmpDir, OPENPEACH_DISABLE_SYSTEM_FONTS: '1' },
      });
      expect(fromEmpty.source).toBe('bundled');
      expect(fromEmpty.fallbackReason).toContain('no .ttf/.otf fonts');
      expect(fromEmpty.fonts.length).toBeGreaterThanOrEqual(2);

      const fromFile = loadDefaultFonts(null, {
        env: { OPENPEACH_FONT_DIR: tmpFile, OPENPEACH_DISABLE_SYSTEM_FONTS: '1' },
      });
      expect(fromFile.source).toBe('bundled');
      expect(fromFile.fallbackReason).toContain('not a directory');
      expect(fromFile.fonts.length).toBeGreaterThanOrEqual(2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('platform policy: bundled fonts are default on macOS & Linux; system fonts require darwin + OPENPEACH_USE_SYSTEM_FONTS=1', () => {
    const macDefault = resolveDefaultFontEntries({ env: {}, platform: 'darwin' });
    expect(macDefault.source).toBe('bundled');
    expect(macDefault.usedSystemFonts).toBe(false);

    const linuxOptIn = resolveDefaultFontEntries({
      env: { OPENPEACH_USE_SYSTEM_FONTS: '1' },
      platform: 'linux',
    });
    expect(linuxOptIn.source).toBe('bundled');
    expect(linuxOptIn.usedSystemFonts).toBe(false);

    const macDisableWins = resolveDefaultFontEntries({
      env: { OPENPEACH_USE_SYSTEM_FONTS: '1', OPENPEACH_DISABLE_SYSTEM_FONTS: '1' },
      platform: 'darwin',
    });
    expect(macDisableWins.source).toBe('bundled');
    expect(macDisableWins.usedSystemFonts).toBe(false);

    const sansPath = resolveDefaultFontPath('sans', {
      env: { OPENPEACH_DISABLE_SYSTEM_FONTS: '1' },
    });
    const monoPath = resolveDefaultFontPath('mono', {
      env: { OPENPEACH_DISABLE_SYSTEM_FONTS: '1' },
    });
    expect(sansPath).not.toBeNull();
    expect(monoPath).not.toBeNull();
    expect(sansPath?.startsWith(resolveBundledFontsDir())).toBe(true);
    expect(monoPath?.startsWith(resolveBundledFontsDir())).toBe(true);

    if (process.platform === 'darwin' && fs.existsSync('/System/Library/Fonts/SFNS.ttf')) {
      const macOptIn = resolveDefaultFontEntries({
        env: { OPENPEACH_USE_SYSTEM_FONTS: '1' },
        platform: 'darwin',
      });
      expect(macOptIn.source).toBe('system-macos');
      expect(macOptIn.usedSystemFonts).toBe(true);
      expect(macOptIn.entries.find((e) => e.role === 'sans')?.filePath).toBe(
        '/System/Library/Fonts/SFNS.ttf'
      );
    }
  });

  test('valid OPENPEACH_FONT_DIR overrides bundled fonts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-custom-fonts-'));
    const bundledDir = resolveBundledFontsDir();
    fs.copyFileSync(
      path.join(bundledDir, 'Inter-Variable.ttf'),
      path.join(tmpDir, 'CustomSans.ttf')
    );
    fs.copyFileSync(
      path.join(bundledDir, 'JetBrainsMono-Variable.ttf'),
      path.join(tmpDir, 'CustomMono.ttf')
    );

    try {
      const loaded = loadDefaultFonts(null, {
        env: { OPENPEACH_FONT_DIR: tmpDir, OPENPEACH_DISABLE_SYSTEM_FONTS: '1' },
      });
      expect(loaded.source).toBe('env-dir');
      expect(loaded.usedSystemFonts).toBe(false);
      expect(loaded.fallbackReason).toBeUndefined();
      expect(loaded.fonts.find((f) => f.role === 'sans')?.filePath).toBe(
        path.join(tmpDir, 'CustomSans.ttf')
      );
      expect(loaded.fonts.find((f) => f.role === 'mono')?.filePath).toBe(
        path.join(tmpDir, 'CustomMono.ttf')
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
