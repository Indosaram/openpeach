import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

interface ProbeOutput {
  defaultMeasureW: number;
  koMeasureW: number;
  jaMeasureW: number;
  defaultRasterHash: string;
  koRasterHash: string;
  jaRasterHash: string;
}

function runCoreTextProbe(homeOverride?: string): ProbeOutput {
  const repoRoot = resolve(import.meta.dir, '../../..');
  const script = `
    import { createHash } from 'node:crypto';
    import {
      measureTextWithCoreText,
      rasterizeTextWithCoreText,
    } from './packages/core/src/ffi.ts';
    import { setPreferredLanguages } from './packages/core/src/skia-text-measurer.ts';

    const sample = '東京都千代田区 現在地';
    const hash = (rgba: Uint8Array) => createHash('sha256').update(rgba).digest('hex');

    function probe(langs: string[]) {
      setPreferredLanguages(langs);
      const m = measureTextWithCoreText({
        text: sample,
        maxWidthPt: 340,
        fontSize: 26,
        fontWeight: 700,
      });
      const r = rasterizeTextWithCoreText({
        text: sample,
        widthPt: 340,
        heightPt: 40,
        scale: 3,
        fontSize: 26,
        fontWeight: 700,
        colorR: 1,
        colorG: 1,
        colorB: 1,
        colorA: 1,
        textAlign: 'left',
      });
      if (!m || !r) throw new Error('CoreText probe returned null');
      return { w: m.width, h: hash(r.rgba) };
    }

    const def = probe([]);
    const ko = probe(['en-KR', 'ko-KR']);
    const ja = probe(['ja']);
    console.log(JSON.stringify({
      defaultMeasureW: def.w,
      koMeasureW: ko.w,
      jaMeasureW: ja.w,
      defaultRasterHash: def.h,
      koRasterHash: ko.h,
      jaRasterHash: ja.h,
    }));
  `;
  const env: Record<string, string | undefined> = { ...process.env };
  if (homeOverride) {
    env.HOME = homeOverride;
  }
  const proc = Bun.spawnSync(['bun', '-e', script], {
    cwd: repoRoot,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (proc.exitCode !== 0) {
    throw new Error(`Probe failed (${proc.exitCode}): ${new TextDecoder().decode(proc.stderr)}`);
  }
  return JSON.parse(new TextDecoder().decode(proc.stdout).trim()) as ProbeOutput;
}

describe('CoreText preferred languages host independence', () => {
  test.skipIf(process.platform !== 'darwin')(
    'op_measure_coretext and op_rasterize_coretext do not depend on host AppleLanguages',
    () => {
      const enUsHome = mkdtempSync(join(tmpdir(), 'openpeach-enus-home-'));
      try {
        mkdirSync(join(enUsHome, 'Library', 'Preferences'), { recursive: true });
        const defaultsRes = Bun.spawnSync(
          ['defaults', 'write', 'NSGlobalDomain', 'AppleLanguages', '-array', 'en-US'],
          { env: { ...process.env, HOME: enUsHome } }
        );
        expect(defaultsRes.exitCode).toBe(0);

        const hostOut = runCoreTextProbe();
        const enUsOut = runCoreTextProbe(enUsHome);

        // Unspecified languages must use the defined default, never the host AppleLanguages.
        expect(hostOut.defaultMeasureW).toBeCloseTo(enUsOut.defaultMeasureW, 4);
        expect(hostOut.defaultRasterHash).toBe(enUsOut.defaultRasterHash);

        // Explicit Korean and Japanese language lists must produce identical measurement and drawing
        // regardless of whether the host has en-US or en-KR/ko-KR AppleLanguages.
        expect(hostOut.koMeasureW).toBeCloseTo(enUsOut.koMeasureW, 4);
        expect(hostOut.koRasterHash).toBe(enUsOut.koRasterHash);
        expect(hostOut.jaMeasureW).toBeCloseTo(enUsOut.jaMeasureW, 4);
        expect(hostOut.jaRasterHash).toBe(enUsOut.jaRasterHash);

        // Korean vs Japanese vs default must actually exercise distinct CJK fallback cascades.
        expect(enUsOut.koRasterHash).not.toBe(enUsOut.defaultRasterHash);
        expect(enUsOut.jaRasterHash).not.toBe(enUsOut.koRasterHash);
        expect(Math.abs(enUsOut.koMeasureW - enUsOut.defaultMeasureW)).toBeGreaterThan(1);
      } finally {
        rmSync(enUsHome, { recursive: true, force: true });
      }
    }
  );
});
