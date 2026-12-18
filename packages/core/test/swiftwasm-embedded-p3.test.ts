import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  EMBEDDED_SWIFT_SDK,
  FULL_SWIFT_SDK,
  analyzeEmbeddedSwiftEligibility,
  canUseEmbeddedSwift,
  normalizeEmbeddedMode,
  selectSwiftWasmProfile,
  validateEmbeddedWasmCAbiBoundary,
} from '../src/swiftwasm-embedded.ts';
import {
  buildEmbeddedRuntimePack,
  buildSplitSdkPack,
  measureSplitPackStartupSavings,
} from '../src/split-sdk-pack.ts';
import {
  buildSwiftWasmProject,
  buildSwiftWasmProjectAsync,
  SwiftWasmBuildError,
} from '../src/swiftwasm-builder.ts';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const PHASE_A_BASELINE_RAW_BYTES = Math.round(13.38 * 1024 * 1024);
const PHASE_A_BASELINE_GZIP_BYTES = Math.round(5.01 * 1024 * 1024);

const EXPANDED_EMBEDDED_FORM_APP_SWIFT = `
import SwiftUI

struct FormStarterView: View {
    @State var username: String = ""
    @State var notificationsEnabled: Bool = true
    @State var tapCount: Int = 0

    var body: some View {
        ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    Image(systemName: "star.fill")
                        .font(.title2)
                        .foregroundStyle(Color.orange)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("OpenPeach Embedded")
                            .font(.system(size: 20, weight: .bold))
                            .foregroundStyle(Color.primary)
                        Text("Zero-existential SwiftUI Form")
                            .font(.footnote)
                            .foregroundStyle(Color.secondary)
                    }
                    Spacer()
                    ZStack {
                        Capsule()
                            .fill(Color.blue)
                            .frame(width: 48, height: 24)
                        Text("\\(tapCount)")
                            .font(.caption)
                            .foregroundStyle(Color.white)
                    }
                }
                .padding(12)
                .background(Color.white)
                .cornerRadius(12)
                .shadow(color: Color.black.opacity(0.12), radius: 6, x: 0, y: 2)

                Divider()

                Section("Account") {
                    TextField("Enter handle", text: $username)
                    Toggle("Enable Alerts", isOn: $notificationsEnabled)
                }

                RoundedRectangle(cornerRadius: 10)
                    .fill(Color.teal)
                    .frame(height: 6)
                    .opacity(0.85)

                ForEach(0..<3) { idx in
                    HStack {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundColor(Color.green)
                        Text("Checklist Item \\(idx + 1)")
                            .font(.subheadline)
                        Spacer()
                    }
                }

                Button("Increment") {
                    tapCount += 1
                }
                .padding(.vertical, 8)
                .padding(.horizontal, 16)
                .background(Color.blue)
                .foregroundColor(Color.white)
                .cornerRadius(8)
            }
            .padding(16)
        }
    }
}

@main
struct ExpandedEmbeddedApp: App {
    var body: some Scene {
        WindowGroup {
            FormStarterView()
        }
    }
}
`;

const INELIGIBLE_ANY_VIEW_SWIFT = `
import SwiftUI

struct DynamicHost: View {
    let child: any View
    var body: some View {
        AnyView(Text("Dynamic"))
    }
}
`;

const INELIGIBLE_SWIFTDATA_SWIFT = `
import SwiftUI
import SwiftData

@Model
final class Item {
    var title: String
    init(title: String) { self.title = title }
}

struct ItemsView: View {
    @Query var items: [Item]
    var body: some View {
        Text("Count: \\(items.count)")
    }
}
`;

const INELIGIBLE_MIRROR_CODABLE_UIKIT_SWIFT = `
import SwiftUI
import UIKit

struct Payload: Codable {
    let name: String
}

final class LegacyController: UIViewController {
    func inspect() -> Int {
        let m = Mirror(reflecting: self)
        return m.children.count
    }
}
`;

describe('Priority 3 — Embedded Swift Eligibility, Expanded SDK Size Budget & Range 206 Savings', () => {
  test('1. analyzeEmbeddedSwiftEligibility & canUseEmbeddedSwift classify eligible vs ineligible apps', () => {
    const eligible = analyzeEmbeddedSwiftEligibility([
      { path: 'FormStarterView.swift', content: EXPANDED_EMBEDDED_FORM_APP_SWIFT },
    ]);
    expect(eligible.eligible).toBe(true);
    expect(eligible.reasons).toEqual([]);
    expect(eligible.unsupportedImports).toEqual([]);
    expect(eligible.detectedImports).toEqual(['SwiftUI']);
    expect(eligible.detectedPrimitives).toContain('VStack');
    expect(eligible.detectedPrimitives).toContain('HStack');
    expect(eligible.detectedPrimitives).toContain('ZStack');
    expect(eligible.detectedPrimitives).toContain('ScrollView');
    expect(eligible.detectedPrimitives).toContain('Toggle');
    expect(eligible.detectedPrimitives).toContain('TextField');
    expect(eligible.detectedPrimitives).toContain('Image');
    expect(eligible.detectedPrimitives).toContain('ForEach');
    expect(eligible.detectedPrimitives).toContain('@State');
    expect(eligible.detectedPrimitives).toContain('.shadow');

    const anyView = analyzeEmbeddedSwiftEligibility([INELIGIBLE_ANY_VIEW_SWIFT]);
    expect(anyView.eligible).toBe(false);
    expect(anyView.reasons.some((r) => r.includes('any Protocol'))).toBe(true);
    expect(anyView.reasons.some((r) => r.includes('AnyView'))).toBe(true);

    const swiftData = analyzeEmbeddedSwiftEligibility([INELIGIBLE_SWIFTDATA_SWIFT]);
    expect(swiftData.eligible).toBe(false);
    expect(swiftData.unsupportedImports).toContain('SwiftData');
    expect(swiftData.reasons.some((r) => r.includes('@Model'))).toBe(true);
    expect(swiftData.reasons.some((r) => r.includes('@Query'))).toBe(true);

    const mirrorCodableUiKit = analyzeEmbeddedSwiftEligibility([
      INELIGIBLE_MIRROR_CODABLE_UIKIT_SWIFT,
    ]);
    expect(mirrorCodableUiKit.eligible).toBe(false);
    expect(mirrorCodableUiKit.unsupportedImports).toContain('UIKit');
    expect(mirrorCodableUiKit.reasons.some((r) => r.includes('Mirror'))).toBe(true);
    expect(mirrorCodableUiKit.reasons.some((r) => r.includes('Codable'))).toBe(true);
    expect(mirrorCodableUiKit.reasons.some((r) => r.includes('UIViewController'))).toBe(true);

    // Project directory scanner (`canUseEmbeddedSwift`) + `embeddedMode: 'off' | 'auto' | 'force'`
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-p3-elig-'));
    try {
      const okDir = path.join(tmpDir, 'OkApp');
      const badDir = path.join(tmpDir, 'BadApp');
      fs.mkdirSync(okDir, { recursive: true });
      fs.mkdirSync(badDir, { recursive: true });
      fs.writeFileSync(path.join(okDir, 'App.swift'), EXPANDED_EMBEDDED_FORM_APP_SWIFT, 'utf8');
      fs.writeFileSync(path.join(badDir, 'App.swift'), INELIGIBLE_SWIFTDATA_SWIFT, 'utf8');

      expect(canUseEmbeddedSwift(okDir).eligible).toBe(true);
      expect(canUseEmbeddedSwift(badDir).eligible).toBe(false);

      expect(normalizeEmbeddedMode(undefined, {})).toBe('off');
      expect(normalizeEmbeddedMode(undefined, { OPENPEACH_EMBEDDED_MODE: 'auto' })).toBe('auto');
      expect(normalizeEmbeddedMode('force', {})).toBe('force');

      const offSel = selectSwiftWasmProfile({ embeddedMode: 'off', projectDir: okDir, env: {} });
      expect(offSel.profile).toBe('full');
      expect(offSel.selectedSdk).toBe(FULL_SWIFT_SDK);

      const autoEligible = selectSwiftWasmProfile({
        embeddedMode: 'auto',
        projectDir: okDir,
        env: {},
      });
      expect(autoEligible.profile).toBe('embedded');
      expect(autoEligible.selectedSdk).toBe(EMBEDDED_SWIFT_SDK);
      expect(autoEligible.fallbackReason).toBeUndefined();

      const autoIneligible = selectSwiftWasmProfile({
        embeddedMode: 'auto',
        projectDir: badDir,
        env: {},
      });
      expect(autoIneligible.profile).toBe('full');
      expect(autoIneligible.selectedSdk).toBe(FULL_SWIFT_SDK);
      expect(autoIneligible.fallbackReason).toContain('falling back cleanly to Phase A');

      const forced = selectSwiftWasmProfile({
        embeddedMode: 'force',
        projectDir: badDir,
        env: {},
      });
      expect(forced.profile).toBe('embedded');
      expect(forced.selectedSdk).toBe(EMBEDDED_SWIFT_SDK);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test(
    '2. Expanded OpenPeachEmbeddedSDK compiles form/list app < 1 MB raw / < 300 KB gzip and runs cleanly',
    async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-p3-emb-build-'));
      const appDir = path.join(tmpDir, 'ExpandedEmbeddedApp');
      fs.mkdirSync(appDir, { recursive: true });
      fs.writeFileSync(path.join(appDir, 'App.swift'), EXPANDED_EMBEDDED_FORM_APP_SWIFT, 'utf8');

      try {
        const selection = selectSwiftWasmProfile({
          embeddedMode: 'auto',
          projectDir: appDir,
          env: {},
        });
        expect(selection.profile).toBe('embedded');

        const build = buildSwiftWasmProject(appDir, {
          profile: selection.profile,
          pipeline: 'framework',
        });

        expect(build.buildProfile).toBe('embedded');
        expect(build.embeddedFallbackDiagnostic).toBeUndefined();
        expect(fs.existsSync(build.wasmPath)).toBe(true);

        const rawBytes = new Uint8Array(fs.readFileSync(build.wasmPath));
        const gzipBytes = zlib.gzipSync(rawBytes, { level: 9 });

        // Strict Embedded Swift size budget vs Phase A (~13.38 MB raw / ~5.01 MB gzip)
        expect(rawBytes.byteLength).toBeGreaterThan(4 * 1024);
        expect(rawBytes.byteLength).toBeLessThan(1024 * 1024); // < 1 MB raw
        expect(gzipBytes.byteLength).toBeLessThan(300 * 1024); // < 300 KB gzip

        const cAbi = validateEmbeddedWasmCAbiBoundary(rawBytes);
        expect(cAbi.valid).toBe(true);
        expect(cAbi.missingRequiredExports).toEqual([]);
        expect(cAbi.disallowedImportModules).toEqual([]);

        const handle = await instantiateSwiftWasmApp({ wasmBytes: rawBytes });
        handle.runLoopTick();
        const scene = handle.getCommitApplier().toSceneInput();
        expect(scene).not.toBeNull();

        // Measure Range 206 cold-start savings on this real compiled Embedded .wasm pack
        const embeddedPack = buildEmbeddedRuntimePack({
          repoRoot: REPO_ROOT,
          appWasmBytes: rawBytes,
        });
        const bench = await measureSplitPackStartupSavings(embeddedPack, {
          deferredChunksToFetch: ['ICULocaleData', 'UnicodeTables'],
          phaseABaselineRawBytes: PHASE_A_BASELINE_RAW_BYTES,
          phaseABaselineGzipBytes: PHASE_A_BASELINE_GZIP_BYTES,
        });

        expect(bench.allFetchesReturned206).toBe(true);
        expect(bench.range206Fetches.length).toBe(2);
        expect(bench.totalRange206BytesFetched).toBeLessThan(bench.deferredTotalBytes);
        expect(bench.startupRawBytes).toBe(rawBytes.byteLength);
        expect(bench.startupGzipBytes).toBe(gzipBytes.byteLength);
        expect(bench.startupBytesSavedVsTotal).toBeGreaterThan(0);
        expect(bench.startupSavingsPercent).toBeGreaterThan(50);
        expect(bench.transferSummary.range206Count).toBe(2);
        expect(bench.transferSummary.initialSavingsRatio).toBeGreaterThan(0.5);
        expect(bench.phaseAComparison).toBeDefined();
        expect(bench.phaseAComparison!.rawReductionPercent).toBeGreaterThan(95);
        expect(bench.phaseAComparison!.gzipReductionPercent!).toBeGreaterThan(95);

        console.log(
          JSON.stringify(
            {
              metric: 'p3-embedded-pack-benchmark',
              embeddedRawBytes: rawBytes.byteLength,
              embeddedGzipBytes: gzipBytes.byteLength,
              phaseABaselineRawBytes: PHASE_A_BASELINE_RAW_BYTES,
              phaseABaselineGzipBytes: PHASE_A_BASELINE_GZIP_BYTES,
              rawReductionPercent: Number(bench.phaseAComparison!.rawReductionPercent.toFixed(2)),
              gzipReductionPercent: Number(bench.phaseAComparison!.gzipReductionPercent!.toFixed(2)),
              packStartupRawBytes: bench.startupRawBytes,
              packDeferredTotalBytes: bench.deferredTotalBytes,
              packTotalRawBytes: bench.totalPackRawBytes,
              packStartupSavingsPercent: Number(bench.startupSavingsPercent.toFixed(2)),
              range206FetchedBytes: bench.totalRange206BytesFetched,
              range206DeferredBytesAvoided: bench.range206DeferredBytesAvoided,
            },
            null,
            2
          )
        );
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    120_000
  );

  test('3. Split SDK Pack Range 206 startup core vs deferred chunk byte savings', async () => {
    const pack = buildSplitSdkPack({ repoRoot: REPO_ROOT });
    const bench = await measureSplitPackStartupSavings(pack, {
      deferredChunksToFetch: ['MapKit'],
    });

    expect(bench.allFetchesReturned206).toBe(true);
    expect(bench.range206Fetches.length).toBe(1);
    expect(bench.range206Fetches[0]!.entryName).toBe('MapKit');
    expect(bench.range206Fetches[0]!.status).toBe(206);
    expect(bench.range206Fetches[0]!.contentRange).toMatch(/^bytes \d+-\d+\/\d+$/);
    expect(bench.totalRange206BytesFetched).toBe(
      pack.manifest.deferred.find((e) => e.name === 'MapKit')!.length
    );
    expect(bench.totalRange206BytesFetched).toBeLessThan(bench.deferredTotalBytes);
    expect(bench.range206DeferredBytesAvoided).toBeGreaterThan(0);
    expect(bench.transferSummary.startupBytes).toBe(pack.manifest.startupByteSize);
    expect(bench.transferSummary.totalPackBytes).toBe(pack.manifest.totalByteSize);
    expect(bench.transferSummary.startupPlusFetchedBytes).toBeLessThan(
      pack.manifest.totalByteSize
    );
  });

  test(
    '4. buildSwiftWasmProject(Async) with embeddedMode: auto selects Embedded Swift (<300 KB raw / <100 KB gzip) for eligible pure-SwiftUI app and falls back to Phase A for Mirror/SwiftData/UIKit',
    async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-p4-embedded-auto-'));
      const eligibleDir = path.join(tmpDir, 'EligibleAutoApp');
      const ineligibleDir = path.join(tmpDir, 'IneligibleMirrorApp');
      fs.mkdirSync(eligibleDir, { recursive: true });
      fs.mkdirSync(ineligibleDir, { recursive: true });

      fs.writeFileSync(
        path.join(eligibleDir, 'App.swift'),
        EXPANDED_EMBEDDED_FORM_APP_SWIFT,
        'utf8'
      );

      // Valid Phase A SwiftUI app that uses UIKit + Mirror (ineligible for Embedded Swift)
      fs.writeFileSync(
        path.join(ineligibleDir, 'App.swift'),
        `import SwiftUI
import UIKit

struct MirrorDiagnosticView: View {
    let label: String = "Phase A Fallback"
    var body: some View {
        let count = Mirror(reflecting: self).children.count
        VStack {
            Text("\\(label) (\\(count))")
        }
    }
}

@main
struct IneligibleMirrorApp: App {
    var body: some Scene {
        WindowGroup {
            MirrorDiagnosticView()
        }
    }
}
`,
        'utf8'
      );

      try {
        // 1. Eligible pure-SwiftUI app with embeddedMode: 'auto' -> resolves to Embedded Swift
        const autoEligible = buildSwiftWasmProject(eligibleDir, {
          embeddedMode: 'auto',
          pipeline: 'framework',
        });
        expect(autoEligible.resolvedProfile).toBe('embedded');
        expect(autoEligible.buildProfile).toBe('embedded');
        expect(autoEligible.embeddedFallbackReason).toBeUndefined();
        expect(autoEligible.embeddedFallbackDiagnostic).toBeUndefined();

        const rawBytes = new Uint8Array(fs.readFileSync(autoEligible.wasmPath));
        const gzipBytes = zlib.gzipSync(rawBytes, { level: 9 });
        expect(rawBytes.byteLength).toBeGreaterThan(4 * 1024);
        expect(rawBytes.byteLength).toBeLessThan(300 * 1024); // < 300 KB raw
        expect(gzipBytes.byteLength).toBeLessThan(100 * 1024); // < 100 KB gzip

        // Also verify env OPENPEACH_EMBEDDED_MODE=auto works via async builder
        const autoEnvAsync = await buildSwiftWasmProjectAsync(eligibleDir, {
          pipeline: 'framework',
          env: { OPENPEACH_EMBEDDED_MODE: 'auto' },
        });
        expect(autoEnvAsync.resolvedProfile).toBe('embedded');
        expect(autoEnvAsync.buildProfile).toBe('embedded');
        expect(autoEnvAsync.embeddedFallbackReason).toBeUndefined();

        // 2. Ineligible app (UIKit + Mirror) with embeddedMode: 'auto' -> falls back cleanly to Phase A
        const autoFallback = await buildSwiftWasmProjectAsync(ineligibleDir, {
          embeddedMode: 'auto',
          pipeline: 'framework',
        });
        expect(autoFallback.resolvedProfile).toBe('standard');
        expect(autoFallback.buildProfile).toBe('full');
        expect(autoFallback.embeddedFallbackReason).toBeDefined();
        expect(autoFallback.embeddedFallbackReason).toContain('falling back');
        expect(autoFallback.embeddedFallbackDiagnostic).toBeDefined();
        expect(fs.existsSync(autoFallback.wasmPath)).toBe(true);

        console.log(
          JSON.stringify(
            {
              metric: 'p4-embedded-auto-wiring',
              eligibleResolvedProfile: autoEligible.resolvedProfile,
              eligibleRawBytes: rawBytes.byteLength,
              eligibleGzipBytes: gzipBytes.byteLength,
              fallbackResolvedProfile: autoFallback.resolvedProfile,
              fallbackRawBytes: autoFallback.wasmBytesSize,
              fallbackReason: autoFallback.embeddedFallbackReason,
            },
            null,
            2
          )
        );
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    180_000
  );

  test('5. buildSwiftWasmProject(Async) with embeddedMode: force fails loudly with clear diagnostic on ineligible app', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-p4-embedded-force-'));
    const ineligibleDir = path.join(tmpDir, 'IneligibleSwiftDataApp');
    fs.mkdirSync(ineligibleDir, { recursive: true });
    fs.writeFileSync(
      path.join(ineligibleDir, 'App.swift'),
      INELIGIBLE_SWIFTDATA_SWIFT,
      'utf8'
    );

    try {
      let syncErr: unknown;
      try {
        buildSwiftWasmProject(ineligibleDir, { embeddedMode: 'force' });
      } catch (err) {
        syncErr = err;
      }
      expect(syncErr).toBeInstanceOf(SwiftWasmBuildError);
      expect((syncErr as SwiftWasmBuildError).message).toContain('Embedded Swift forced build failed');
      expect((syncErr as SwiftWasmBuildError).message).toContain('SwiftData');

      let asyncErr: unknown;
      try {
        await buildSwiftWasmProjectAsync(ineligibleDir, { embeddedMode: 'force' });
      } catch (err) {
        asyncErr = err;
      }
      expect(asyncErr).toBeInstanceOf(SwiftWasmBuildError);
      expect((asyncErr as SwiftWasmBuildError).message).toContain('Embedded Swift forced build failed');
      expect((asyncErr as SwiftWasmBuildError).message).toContain('SwiftData');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test(
    '6. Wave P5-A commercial multi-screen app (NavigationStack, TabView, Form, Picker, Slider, Stepper, ProgressView, LazyVGrid, sheet, alert, UIKit, Foundation, SwiftData) compiles via embeddedMode: auto < 300 KB raw / < 100 KB gzip',
    async () => {
      const COMMERCIAL_EMBEDDED_APP_SWIFT = `
import SwiftUI
import Foundation
import UIKit
import SwiftData

struct ProductRecord: EmbeddedPersistentModel {
    static let modelSchemaName = "ProductRecord"
    let persistentID: UUID
    let title: String
    let priceCents: Int
}

struct CommercialMultiScreenView: View {
    @State var selectedTab: Int = 0
    @State var planTier: Int = 1
    @State var budget: Double = 45.0
    @State var seatCount: Int = 3
    @State var showSheet: Bool = false
    @State var showAlert: Bool = false
    @State var savedOrderCount: Int = 0

    let container = ModelContainer()

    init() {
        let defaults = UserDefaults.standard
        defaults.set("OpenPeach Pro", forKey: "workspace.name")
        defaults.set(true, forKey: "workspace.active")
        defaults.set(3, forKey: "workspace.seats")
        let ctx = container.mainContext
        let first = ProductRecord(persistentID: UUID(), title: "Starter Pack", priceCents: 1900)
        let second = ProductRecord(persistentID: UUID(), title: "Team Pack", priceCents: 4900)
        ctx.insert(first)
        ctx.insert(second)
        ctx.save()
    }

    var body: some View {
        let brandColor = Color(uiColor: UIColor.systemIndigo)
        let accentUIColor = UIColor(red: 0.12, green: 0.56, blue: 0.94, alpha: 1.0)
        let screenBounds = UIScreen.main.bounds
        let _ = UIFont.systemFont(ofSize: 16, weight: .semibold)
        let _ = UIEdgeInsets(top: 8, left: 12, bottom: 8, right: 12)
        let _ = Date.now.timeIntervalSince1970
        let workspaceName = UserDefaults.standard.string(forKey: "workspace.name") ?? "Workspace"
        let products = container.mainContext.fetch(ProductRecord.self)

        TabView(selection: $selectedTab) {
            NavigationStack {
                ScrollView(.vertical) {
                    LazyVStack(alignment: .leading, spacing: 14) {
                        HStack {
                            Text(workspaceName)
                                .font(.title2)
                                .foregroundStyle(brandColor)
                            Spacer()
                            Text("\\(Int(screenBounds.width))pt")
                                .font(.caption)
                                .foregroundStyle(Color.secondary)
                        }

                        ProgressView("Monthly Quota", value: budget, total: 100.0)
                            .tint(Color(uiColor: accentUIColor))

                        LazyVGrid(
                            columns: [
                                GridItem(.flexible(), spacing: 10),
                                GridItem(.flexible(), spacing: 10)
                            ],
                            spacing: 10
                        ) {
                            ForEach(0..<products.count) { idx in
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(products[idx].title)
                                        .font(.headline)
                                    Text("$\\(products[idx].priceCents / 100)")
                                        .font(.subheadline)
                                        .foregroundStyle(brandColor)
                                }
                                .padding(10)
                                .background(Color.secondarySystemBackground)
                                .cornerRadius(10)
                            }
                        }

                        NavigationLink("Order Details") {
                            VStack(alignment: .leading, spacing: 12) {
                                Text("Order Summary")
                                    .font(.title3)
                                Text("Stored records: \\(products.count)")
                                Text("Saved orders: \\(savedOrderCount)")
                            }
                            .padding(16)
                            .navigationTitle("Details")
                        }

                        LazyHStack(spacing: 8) {
                            Button("Quick Sheet") {
                                showSheet = true
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .background(brandColor)
                            .foregroundColor(Color.white)
                            .cornerRadius(8)

                            Button("Confirm Alert") {
                                showAlert = true
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .background(Color(uiColor: UIColor.systemTeal))
                            .foregroundColor(Color.white)
                            .cornerRadius(8)
                        }
                    }
                    .padding(16)
                }
                .navigationTitle("Catalog")
                .toolbar {
                    ToolbarItem(placement: .navigationBarTrailing) {
                        Button("New") {
                            let rec = ProductRecord(
                                persistentID: UUID(),
                                title: "Add-on",
                                priceCents: 900
                            )
                            container.mainContext.insert(rec)
                            container.mainContext.save()
                            savedOrderCount += 1
                        }
                    }
                }
            }
            .tabItem {
                Label("Catalog", systemImage: "star.fill")
            }
            .tag(0)

            NavigationStack {
                Form {
                    Section("Subscription") {
                        Picker("Tier", selection: $planTier) {
                            Text("Starter").tag(0)
                            Text("Pro").tag(1)
                            Text("Enterprise").tag(2)
                        }
                        .pickerStyle(.segmented)

                        Slider(value: $budget, in: 0...100, step: 5)
                        Stepper("Seats: \\(seatCount)", value: $seatCount, in: 1...50)
                    }
                }
                .navigationTitle("Settings")
            }
            .tabItem {
                Label("Settings", systemImage: "gearshape.fill")
            }
            .tag(1)
        }
        .sheet(isPresented: $showSheet) {
            VStack(spacing: 12) {
                Text("Quick Checkout")
                    .font(.headline)
                Button("Close") {
                    showSheet = false
                }
            }
        }
        .alert("Submit Order?", isPresented: $showAlert) {
            Button("Confirm") {
                savedOrderCount += 1
            }
        } message: {
            Text("This will save \\(seatCount) seats.")
        }
    }
}

@main
struct CommercialEmbeddedApp: App {
    var body: some Scene {
        WindowGroup {
            CommercialMultiScreenView()
        }
    }
}
`;

      // Static eligibility must approve commercial app using Embedded SwiftUI + Foundation + UIKit + SwiftData
      const eligibility = analyzeEmbeddedSwiftEligibility([
        { path: 'CommercialApp.swift', content: COMMERCIAL_EMBEDDED_APP_SWIFT },
      ]);
      expect(eligibility.eligible).toBe(true);
      expect(eligibility.reasons).toEqual([]);
      expect(eligibility.unsupportedImports).toEqual([]);
      expect(eligibility.detectedImports).toEqual(['Foundation', 'SwiftData', 'SwiftUI', 'UIKit']);
      expect(eligibility.detectedPrimitives).toContain('NavigationStack');
      expect(eligibility.detectedPrimitives).toContain('TabView');
      expect(eligibility.detectedPrimitives).toContain('Form');
      expect(eligibility.detectedPrimitives).toContain('Picker');
      expect(eligibility.detectedPrimitives).toContain('Slider');
      expect(eligibility.detectedPrimitives).toContain('Stepper');
      expect(eligibility.detectedPrimitives).toContain('ProgressView');
      expect(eligibility.detectedPrimitives).toContain('LazyVGrid');

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-p5-commercial-'));
      const appDir = path.join(tmpDir, 'CommercialEmbeddedApp');
      fs.mkdirSync(appDir, { recursive: true });
      fs.writeFileSync(path.join(appDir, 'App.swift'), COMMERCIAL_EMBEDDED_APP_SWIFT, 'utf8');

      try {
        const build = buildSwiftWasmProject(appDir, {
          embeddedMode: 'auto',
          pipeline: 'framework',
        });

        expect(build.resolvedProfile).toBe('embedded');
        expect(build.buildProfile).toBe('embedded');
        expect(build.embeddedFallbackReason).toBeUndefined();
        expect(build.embeddedFallbackDiagnostic).toBeUndefined();
        expect(fs.existsSync(build.wasmPath)).toBe(true);

        const rawBytes = new Uint8Array(fs.readFileSync(build.wasmPath));
        const gzipBytes = zlib.gzipSync(rawBytes, { level: 9 });

        // Strict Wave P5-A commercial app size budget (< 300 KB raw / < 100 KB gzip vs 13.38 MB Phase A)
        expect(rawBytes.byteLength).toBeGreaterThan(4 * 1024);
        expect(rawBytes.byteLength).toBeLessThan(300 * 1024);
        expect(gzipBytes.byteLength).toBeLessThan(100 * 1024);

        const cAbi = validateEmbeddedWasmCAbiBoundary(rawBytes);
        expect(cAbi.valid).toBe(true);
        expect(cAbi.missingRequiredExports).toEqual([]);
        expect(cAbi.disallowedImportModules).toEqual([]);

        const handle = await instantiateSwiftWasmApp({ wasmBytes: rawBytes });
        handle.runLoopTick();
        const scene = handle.getCommitApplier().toSceneInput();
        expect(scene).not.toBeNull();

        console.log(
          JSON.stringify(
            {
              metric: 'p5-commercial-embedded-app',
              resolvedProfile: build.resolvedProfile,
              commercialRawBytes: rawBytes.byteLength,
              commercialGzipBytes: gzipBytes.byteLength,
              phaseABaselineRawBytes: PHASE_A_BASELINE_RAW_BYTES,
              phaseABaselineGzipBytes: PHASE_A_BASELINE_GZIP_BYTES,
              rawReductionPercent: Number(
                (((PHASE_A_BASELINE_RAW_BYTES - rawBytes.byteLength) / PHASE_A_BASELINE_RAW_BYTES) * 100).toFixed(2)
              ),
              gzipReductionPercent: Number(
                (((PHASE_A_BASELINE_GZIP_BYTES - gzipBytes.byteLength) / PHASE_A_BASELINE_GZIP_BYTES) * 100).toFixed(2)
              ),
            },
            null,
            2
          )
        );
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    180_000
  );
});
