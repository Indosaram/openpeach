import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  createLocationWeatherBridge,
  resolveDeterministicPlacemark,
} from '../../core/src/location-weather-bridge.ts';
import {
  buildSwiftUIConformanceWasm,
  DEFAULT_CONFORMANCE_THRESHOLD,
  DEFAULT_SWIFTUI_CONFORMANCE_MAX_DIFF_PERCENT,
  gradeConformanceScreen,
  loadConformanceManifest,
  renderSwiftUIConformanceScreen,
} from '../src/conformance';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SWIFTUI_SUITE_DIR = resolve(REPO_ROOT, 'benchmarks/conformance/swiftui');
const EVIDENCE_DIR = resolve(
  process.env.OPENPEACH_CONFORMANCE_EVIDENCE_DIR ??
    resolve(REPO_ROOT, '.omo/evidence/simulator-pixel-perfect-parity/cal-t15')
);

describe('--weather-source live-sdk deterministic bridge & fallback contract', () => {
  test('Tokyo (35.6938, 139.7530) resolves 千代田区', () => {
    const bridge = createLocationWeatherBridge();
    const res = bridge.locationQuery({
      op: 'reverseGeocode',
      latitude: 35.6938,
      longitude: 139.7530,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.placemarks?.[0]?.locality).toBe('千代田区');
    expect(res.placemarks?.[0]?.administrativeArea).toBe('東京都');
  });

  test('Seoul (37.5635, 127.0365) resolves 성동구', () => {
    const bridge = createLocationWeatherBridge();
    const res = bridge.locationQuery({
      op: 'reverseGeocode',
      latitude: 37.5635,
      longitude: 127.0365,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.placemarks?.[0]?.locality).toBe('성동구');
    expect(res.placemarks?.[0]?.administrativeArea).toBe('서울특별시');
  });

  test('Unmapped coordinate falls back deterministically (and SwiftUI view falls back to 現在地 when unresolved)', async () => {
    const placemark = resolveDeterministicPlacemark(0.0, 0.0);
    expect(placemark.locality).toBe('0.0000, 0.0000');

    const weatherScreenPath = resolve(
      import.meta.dir,
      '../../../benchmarks/conformance/swiftui/SwiftUIConformanceApp/Sources/Screens/WeatherCompositeScreen.swift'
    );
    expect(existsSync(weatherScreenPath)).toBe(true);
    const source = await Bun.file(weatherScreenPath).text();
    expect(source).toContain('resolveLocality(for: location) ?? "現在地"');
  });

  test('14-weather-composite renders under --weather-source live-sdk within < 0.5% RGBA diff', async () => {
    const manifest = await loadConformanceManifest(SWIFTUI_SUITE_DIR);
    const screen = manifest.screens.find((s) => s.id === '14-weather-composite');
    expect(screen).toBeDefined();

    const rendersDir = join(EVIDENCE_DIR, 'renders');
    const diffsDir = join(EVIDENCE_DIR, 'diffs');
    mkdirSync(rendersDir, { recursive: true });
    mkdirSync(diffsDir, { recursive: true });

    const built = buildSwiftUIConformanceWasm({ repoRoot: REPO_ROOT });
    const outPngPath = join(rendersDir, '14-weather-composite-live-sdk.png');

    const rendered = await renderSwiftUIConformanceScreen({
      wasmBytes: built.wasmBytes,
      screenId: screen!.id,
      interfaceStyle: screen!.interfaceStyle ?? 'dark',
      preferredLanguages: screen!.preferredLanguages,
      width: screen!.width,
      height: screen!.height,
      scale: screen!.scale,
      includeDeviceChrome: true,
      includeCutout: false,
      outPngPath,
      extraArgs: ['--weather-source', 'live-sdk'],
    });

    const grade = await gradeConformanceScreen({
      suiteDir: SWIFTUI_SUITE_DIR,
      screen: screen!,
      actualInput: {
        screenId: screen!.id,
        actualPngPath: outPngPath,
        actualRgba: rendered.rgba,
        width: rendered.width,
        height: rendered.height,
      },
      threshold: manifest.grading?.threshold ?? DEFAULT_CONFORMANCE_THRESHOLD,
      maxDiffPercent:
        manifest.grading?.maxDiffPercent ?? DEFAULT_SWIFTUI_CONFORMANCE_MAX_DIFF_PERCENT,
      ignoreTopPx: manifest.grading?.ignoreTopPx ?? 0,
      ignoreBottomPx: manifest.grading?.ignoreBottomPx ?? 0,
      diffHeatmapDir: diffsDir,
    });

    expect(grade.diffPercent).toBeLessThan(0.5);
    expect(grade.passed).toBe(true);
  }, 120_000);
});
