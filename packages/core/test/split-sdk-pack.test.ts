import { describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  PHASE_B_MAX_INITIAL_GZIP_BYTES,
  buildEmbeddedRuntimePack,
  buildSplitSdkPack,
  computeSplitManifestSha256,
  createDeferredPackResponse,
  verifyDeferredPackChunk,
} from '../src/split-sdk-pack.ts';
import {
  DeferredPackIntegrityError,
  DeferredPackLoader,
  DeferredPackVersionMismatchError,
} from '../src/deferred-pack-client.ts';
import {
  EMBEDDED_SWIFT_SDK,
  FULL_SWIFT_SDK,
  detectEmbeddedSwiftIncompatibilities,
  normalizeSwiftWasmProfile,
  validateEmbeddedWasmCAbiBoundary,
} from '../src/swiftwasm-embedded.ts';
import { buildSwiftWasmProject } from '../src/swiftwasm-builder.ts';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';
import { computeLayout } from '../src/scene.ts';
import { installSkiaTextMeasurer, renderSceneWithSkia } from '../src/skia-renderer.ts';
import { fallbackRgbaDiffCount } from '../src/ffi.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');

const REPRESENTATIVE_EMBEDDED_APP_SWIFT = `
import SwiftUI

struct ContentView: View {
    var body: some View {
        VStack(spacing: 12) {
            Text("OpenPeach Phase B")
                .padding(12)
                .font(.system(size: 24, weight: .bold))
                .foregroundStyle(Color.white)
                .background { Color.blue }
                .cornerRadius(12)
            HStack(spacing: 8) {
                Color.green
                    .frame(width: 80, height: 40)
                    .cornerRadius(8)
                Color.orange
                    .frame(width: 80, height: 40)
                    .cornerRadius(8)
            }
            Text("Embedded Swift C-ABI")
                .padding(4)
                .font(.system(size: 15, weight: .regular))
                .foregroundStyle(Color.gray)
        }
        .padding(20)
        .background { Color.white }
    }
}

@main
struct EmbeddedSampleApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}
`;

const NON_EMBEDDED_REFLECTION_APP_SWIFT = `
import SwiftUI

struct ReflectionView: View {
    let label: String = {
        let m = Mirror(reflecting: 42)
        return "Children: \\(m.children.count)"
    }()

    var body: some View {
        VStack(spacing: 8) {
            Text(label)
                .padding(8)
        }
    }
}

@main
struct ReflectionFallbackApp: App {
    var body: some Scene {
        WindowGroup {
            ReflectionView()
        }
    }
}
`;

function countUniqueRgbaColors(rgba: Uint8Array): number {
  const seen = new Set<number>();
  for (let i = 0; i < rgba.length; i += 4) {
    const packed =
      ((rgba[i]! << 24) >>> 0) |
      (rgba[i + 1]! << 16) |
      (rgba[i + 2]! << 8) |
      rgba[i + 3]!;
    seen.add(packed);
  }
  return seen.size;
}

describe('Task 12 (GAP-4) — Phase B Embedded Swift & HTTP Range Deferred Runtime Pack', () => {
  test('1. Profile normalization & static Embedded Swift compatibility diagnostics', () => {
    expect(normalizeSwiftWasmProfile(undefined, undefined, {})).toBe('full');
    expect(normalizeSwiftWasmProfile('embedded', undefined, {})).toBe('embedded');
    expect(normalizeSwiftWasmProfile(undefined, EMBEDDED_SWIFT_SDK, {})).toBe('embedded');
    expect(
      normalizeSwiftWasmProfile(undefined, undefined, {
        OPENPEACH_SWIFTWASM_PROFILE: 'embedded',
      })
    ).toBe('embedded');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-emb-compat-'));
    try {
      const okFile = path.join(tmpDir, 'Ok.swift');
      const badFile = path.join(tmpDir, 'Bad.swift');
      fs.writeFileSync(okFile, REPRESENTATIVE_EMBEDDED_APP_SWIFT, 'utf8');
      fs.writeFileSync(badFile, NON_EMBEDDED_REFLECTION_APP_SWIFT, 'utf8');

      const okReport = detectEmbeddedSwiftIncompatibilities({
        swiftFiles: [okFile],
        importedModules: ['SwiftUI'],
        hasExternalDependencies: false,
        hasLocalPackageTargets: false,
      });
      expect(okReport.compatible).toBe(true);
      expect(okReport.issues).toEqual([]);

      const badReport = detectEmbeddedSwiftIncompatibilities({
        swiftFiles: [badFile],
        importedModules: ['SwiftUI', 'Foundation'],
        hasExternalDependencies: false,
        hasLocalPackageTargets: false,
      });
      expect(badReport.compatible).toBe(false);
      expect(badReport.issues.some((i) => i.code === 'NON_EMBEDDED_IMPORT')).toBe(true);
      expect(
        badReport.issues.some(
          (i) => i.code === 'NON_EMBEDDED_LANGUAGE_FEATURE' && i.detail.includes('Mirror')
        )
      ).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test(
    '2. Phase B Embedded Swift builds < 4.0 MB gzip over strict C-ABI boundary with 0.0% pixel diff vs Phase A',
    async () => {
      await installSkiaTextMeasurer();

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-phaseb-e2e-'));
      const appDir = path.join(tmpDir, 'EmbeddedSampleApp');
      fs.mkdirSync(appDir, { recursive: true });
      fs.writeFileSync(path.join(appDir, 'App.swift'), REPRESENTATIVE_EMBEDDED_APP_SWIFT, 'utf8');

      try {
        const phaseB = buildSwiftWasmProject(appDir, {
          profile: 'embedded',
          pipeline: 'framework',
        });
        expect(phaseB.buildProfile).toBe('embedded');
        expect(phaseB.requestedProfile).toBe('embedded');
        expect(phaseB.embeddedFallbackDiagnostic).toBeUndefined();
        expect(fs.existsSync(phaseB.wasmPath)).toBe(true);

        const bytesB = fs.readFileSync(phaseB.wasmPath);
        const gzipB = zlib.gzipSync(bytesB, { level: 9 });
        expect(gzipB.byteLength).toBeGreaterThan(1024);
        expect(gzipB.byteLength).toBeLessThan(PHASE_B_MAX_INITIAL_GZIP_BYTES);

        const cAbi = await validateEmbeddedWasmCAbiBoundary(bytesB);
        expect(cAbi.valid).toBe(true);
        expect(cAbi.missingRequiredExports).toEqual([]);
        expect(cAbi.disallowedImportModules).toEqual([]);

        const phaseA = buildSwiftWasmProject(appDir, {
          profile: 'full',
          pipeline: 'framework',
        });
        expect(phaseA.buildProfile).toBe('full');
        const bytesA = fs.readFileSync(phaseA.wasmPath);
        const gzipA = zlib.gzipSync(bytesA, { level: 9 });
        expect(gzipB.byteLength).toBeLessThan(gzipA.byteLength);

        const handleB = await instantiateSwiftWasmApp({ wasmBytes: bytesB });
        handleB.runLoopTick();
        const treeB = handleB.getCommitApplier().toSceneInput();
        expect(treeB).not.toBeNull();

        const handleA = await instantiateSwiftWasmApp({ wasmBytes: bytesA });
        handleA.runLoopTick();
        const treeA = handleA.getCommitApplier().toSceneInput();
        expect(treeA).not.toBeNull();

        const laidOutB = computeLayout(treeB!, { x: 0, y: 0, width: 402, height: 874 });
        const laidOutA = computeLayout(treeA!, { x: 0, y: 0, width: 402, height: 874 });
        const renderB = await renderSceneWithSkia(laidOutB, { width: 402, height: 874, scale: 2 });
        const renderA = await renderSceneWithSkia(laidOutA, { width: 402, height: 874, scale: 2 });

        // Ensure rendered frame is non-trivial (has real colors & text)
        expect(countUniqueRgbaColors(renderB.rgba)).toBeGreaterThan(20);

        const diffPixels = fallbackRgbaDiffCount(renderB.rgba, renderA.rgba, 0);
        expect(diffPixels).toBe(0);

        // Verify buildEmbeddedRuntimePack with real embedded .wasm + real bundled fonts + ICU + Unicode
        const embeddedPack = buildEmbeddedRuntimePack({
          repoRoot: REPO_ROOT,
          appWasmPath: phaseB.wasmPath,
          extraDeferredAssets: [
            {
              name: 'asset:welcome.json',
              bytes: new TextEncoder().encode(JSON.stringify({ greeting: 'hello-phase-b' })),
              contentType: 'application/json',
              kind: 'asset',
            },
          ],
        });

        expect(embeddedPack.initialPayloadWithinBudget).toBe(true);
        expect(embeddedPack.initialWasmGzipBytes).toBeLessThan(PHASE_B_MAX_INITIAL_GZIP_BYTES);
        expect(embeddedPack.manifest.manifestSha256).toMatch(/^[a-f0-9]{64}$/);
        expect(embeddedPack.manifest.deferred.map((e) => e.name)).toContain('ICULocaleData');
        expect(embeddedPack.manifest.deferred.map((e) => e.name)).toContain('UnicodeTables');
        expect(embeddedPack.manifest.deferred.some((e) => e.name.startsWith('font:'))).toBe(true);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    120_000
  );

  test('3. Live HTTP 206 Range deferred pack loading, caching, Range-disabled 200 fallback, and browser bundle wiring', async () => {
    const pack = buildEmbeddedRuntimePack({
      repoRoot: REPO_ROOT,
      appWasmBytes: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
      extraDeferredAssets: [
        {
          name: 'asset:theme.json',
          bytes: new TextEncoder().encode(JSON.stringify({ palette: 'peach' })),
          contentType: 'application/json',
          kind: 'asset',
        },
      ],
    });

    let rangeRequests = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/sdk/manifest.json') {
          return new Response(JSON.stringify(pack.manifest), {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-OpenPeach-Manifest-Sha256': pack.manifest.manifestSha256,
            },
          });
        }
        if (url.pathname === '/sdk/deferred-pack.bin') {
          rangeRequests += 1;
          return createDeferredPackResponse(pack, req.headers.get('range'));
        }
        if (url.pathname === '/sdk/deferred-pack-no-range.bin') {
          // Simulates a proxy/CDN that ignores Range and returns 200 OK with full body
          return new Response(pack.deferredPack, {
            status: 200,
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-OpenPeach-Manifest-Sha256': pack.manifest.manifestSha256,
            },
          });
        }
        return new Response('Not Found', { status: 404 });
      },
    });

    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const loader = new DeferredPackLoader({
        baseUrl,
        expectedManifestSha256: pack.manifest.manifestSha256,
      });

      const manifest = await loader.loadManifest();
      expect(manifest.manifestSha256).toBe(pack.manifest.manifestSha256);

      // Fetch ICU, Unicode, bundled font, and custom asset via HTTP 206 Range
      const icuBytes = await loader.fetchChunk('ICULocaleData');
      const icuParsed = JSON.parse(new TextDecoder().decode(icuBytes)) as {
        format: string;
        locales: Record<string, unknown>;
      };
      expect(icuParsed.format).toBe('openpeach-icu-cldr-v1');
      expect(icuParsed.locales['en_US']).toBeDefined();
      const icuEntry = pack.manifest.deferred.find((e) => e.name === 'ICULocaleData')!;
      expect(verifyDeferredPackChunk(icuBytes, icuEntry).verified).toBe(true);

      const unicodeBytes = await loader.fetchChunk('UnicodeTables');
      expect(new TextDecoder().decode(unicodeBytes.subarray(0, 8))).toBe('OPUT0001');

      const fontEntry = pack.manifest.deferred.find((e) => e.name.startsWith('font:'));
      expect(fontEntry).toBeDefined();
      const fontBytes = await loader.fetchChunk(fontEntry!.name);
      expect(fontBytes.byteLength).toBe(fontEntry!.length);
      expect(verifyDeferredPackChunk(fontBytes, fontEntry!).verified).toBe(true);

      const assetBytes = await loader.fetchChunk('asset:theme.json');
      expect(JSON.parse(new TextDecoder().decode(assetBytes))).toEqual({ palette: 'peach' });

      const requestsBeforeCacheHit = rangeRequests;
      const cachedFontBytes = await loader.fetchChunk(fontEntry!.name);
      expect(cachedFontBytes).toBe(fontBytes);
      expect(rangeRequests).toBe(requestsBeforeCacheHit);

      const metrics = loader.getFetchHistory();
      expect(metrics.filter((m) => !m.fromCache).every((m) => m.status === 206)).toBe(true);
      expect(metrics[metrics.length - 1]!.fromCache).toBe(true);

      // Verify Range-disabled 200 OK fallback slicing
      const fallbackLoader = new DeferredPackLoader({
        baseUrl,
        packUrl: '/sdk/deferred-pack-no-range.bin',
        expectedManifestSha256: pack.manifest.manifestSha256,
      });
      const fallbackIcu = await fallbackLoader.fetchChunk('ICULocaleData');
      expect(JSON.parse(new TextDecoder().decode(fallbackIcu)).format).toBe(
        'openpeach-icu-cldr-v1'
      );
      expect(fallbackLoader.getFetchHistory()[0]!.rangeFallbackFullFetch).toBe(true);

      // Verify browser SwiftUI runtime bundle includes DeferredPackLoader
      const swiftuiBundlePath = path.join(
        REPO_ROOT,
        'packages/web/public/openpeach-browser-runtime-swiftui.js'
      );
      const bundleText = fs.readFileSync(swiftuiBundlePath, 'utf8');
      expect(bundleText).toContain('DeferredPackLoader');
      expect(bundleText).toContain('DEFERRED_PACK_MANIFEST_MISMATCH');
      expect(bundleText).toContain('DEFERRED_PACK_CHUNK_CORRUPT');
    } finally {
      server.stop(true);
    }
  });

  test(
    '4. Edge case (a): Non-embedded Swift feature (Mirror reflection) produces clear diagnostic and automatic Phase A fallback',
    async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-phaseb-fallback-'));
      const appDir = path.join(tmpDir, 'ReflectionFallbackApp');
      fs.mkdirSync(appDir, { recursive: true });
      fs.writeFileSync(path.join(appDir, 'App.swift'), NON_EMBEDDED_REFLECTION_APP_SWIFT, 'utf8');

      try {
        const result = buildSwiftWasmProject(appDir, {
          profile: 'embedded',
          pipeline: 'framework',
        });

        expect(result.requestedProfile).toBe('embedded');
        expect(result.buildProfile).toBe('full');
        expect(result.embeddedFallbackDiagnostic).toBeDefined();
        expect(result.embeddedFallbackDiagnostic!.code).toBe('NON_EMBEDDED_LANGUAGE_FEATURE');
        expect(result.embeddedFallbackDiagnostic!.fallbackSdk).toBe(FULL_SWIFT_SDK);
        expect(
          result.embeddedFallbackDiagnostic!.details.some((d) => d.includes('Mirror'))
        ).toBe(true);
        expect(fs.existsSync(result.wasmPath)).toBe(true);

        // Verify the fallback Phase A binary runs cleanly
        const handle = await instantiateSwiftWasmApp({
          wasmBytes: fs.readFileSync(result.wasmPath),
        });
        handle.runLoopTick();
        expect(handle.getCommitApplier().toSceneInput()).not.toBeNull();
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    120_000
  );

  test('5. Edge case (b): Mismatched manifest hash & corrupted chunk bytes fail explicitly without silent corruption', async () => {
    const pack = buildSplitSdkPack({ repoRoot: REPO_ROOT });
    expect(pack.manifest.manifestSha256).toBe(computeSplitManifestSha256(pack.manifest));

    // (i) Manifest hash mismatch at manifest load time
    const staleExpectedHash = crypto.createHash('sha256').update('stale-manifest-v0').digest('hex');
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/sdk/manifest.json') {
          return new Response(JSON.stringify(pack.manifest), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.pathname === '/sdk/deferred-pack-drifted.bin') {
          const res = createDeferredPackResponse(pack, req.headers.get('range'));
          const headers = new Headers(res.headers);
          headers.set('X-OpenPeach-Manifest-Sha256', staleExpectedHash);
          return new Response(res.body, { status: res.status, headers });
        }
        if (url.pathname === '/sdk/deferred-pack-corrupt.bin') {
          const res = createDeferredPackResponse(pack, req.headers.get('range'));
          return res.arrayBuffer().then((buf) => {
            const corrupted = new Uint8Array(buf);
            if (corrupted.length > 0) corrupted[0] ^= 0xff;
            return new Response(corrupted, { status: res.status, headers: res.headers });
          });
        }
        return createDeferredPackResponse(pack, req.headers.get('range'));
      },
    });

    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;

      // Manifest-level version mismatch
      const mismatchedManifestLoader = new DeferredPackLoader({
        baseUrl,
        expectedManifestSha256: staleExpectedHash,
      });
      let manifestErr: unknown = null;
      try {
        await mismatchedManifestLoader.loadManifest();
      } catch (err) {
        manifestErr = err;
      }
      expect(manifestErr).toBeInstanceOf(DeferredPackVersionMismatchError);
      expect((manifestErr as DeferredPackVersionMismatchError).code).toBe(
        'DEFERRED_PACK_MANIFEST_MISMATCH'
      );
      expect((manifestErr as DeferredPackVersionMismatchError).source).toBe('manifest');

      // Range-header version drift (server redeployed deferred-pack.bin mid-session)
      const driftedLoader = new DeferredPackLoader({
        baseUrl,
        packUrl: '/sdk/deferred-pack-drifted.bin',
        expectedManifestSha256: pack.manifest.manifestSha256,
      });
      let driftErr: unknown = null;
      try {
        await driftedLoader.fetchChunk('UnicodeTables');
      } catch (err) {
        driftErr = err;
      }
      expect(driftErr).toBeInstanceOf(DeferredPackVersionMismatchError);
      expect((driftErr as DeferredPackVersionMismatchError).source).toBe('range-header');

      // Corrupted chunk bytes caught by Web Crypto SHA-256 verification
      const corruptLoader = new DeferredPackLoader({
        baseUrl,
        packUrl: '/sdk/deferred-pack-corrupt.bin',
        expectedManifestSha256: pack.manifest.manifestSha256,
      });
      let corruptErr: unknown = null;
      try {
        await corruptLoader.fetchChunk('UnicodeTables');
      } catch (err) {
        corruptErr = err;
      }
      expect(corruptErr).toBeInstanceOf(DeferredPackIntegrityError);
      expect((corruptErr as DeferredPackIntegrityError).code).toBe('DEFERRED_PACK_CHUNK_CORRUPT');

      // Out-of-bounds Range returns HTTP 416
      const oobRes = createDeferredPackResponse(pack, 'bytes=99999999-99999999');
      expect(oobRes.status).toBe(416);
    } finally {
      server.stop(true);
    }
  });
});
