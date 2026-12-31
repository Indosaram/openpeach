import CoreGraphics
import Foundation
import QuartzCore
import SwiftUI
import UIKit
import XCTest

// MARK: - Held-out BackyardBirds UITraitBridgedEnvironmentKey fixture

private struct TestPrefersTabNavigationKey: UITraitBridgedEnvironmentKey {
    static let defaultValue = false
    static func read(from traitCollection: UITraitCollection) -> Bool {
        traitCollection.userInterfaceIdiom == .phone || traitCollection.userInterfaceIdiom == .tv
    }
    static func write(to mutableTraits: inout UIMutableTraits, value: Bool) {
        _ = (mutableTraits, value)
    }
}

private extension EnvironmentValues {
    var testPrefersTabNavigation: Bool {
        get { self[TestPrefersTabNavigationKey.self] }
        set { self[TestPrefersTabNavigationKey.self] = newValue }
    }
}

private struct BackyardStyleRootView: View {
    @Environment(\.testPrefersTabNavigation) private var prefersTabs
    @Environment(\.horizontalSizeClass) private var hsc

    var body: some View {
        VStack {
            Text(prefersTabs ? "TAB_MODE" : "SPLIT_MODE")
            Text(hsc == .compact ? "HSC_COMPACT" : "HSC_REGULAR")
        }
    }
}

// MARK: - Held-out Food Truck vs Landmarks NavigationSplitView fixtures

private enum TestPanel: Hashable { case truck, orders }

private struct FoodTruckStyleSplitView: View {
    @State private var selection: TestPanel? = .truck
    @State private var path = NavigationPath()

    var body: some View {
        NavigationSplitView {
            List(selection: $selection) {
                NavigationLink(value: TestPanel.truck) {
                    Text("Truck")
                }
                NavigationLink(value: TestPanel.orders) {
                    Text("Orders")
                }
            }
            .navigationTitle("Food Truck")
        } detail: {
            NavigationStack(path: $path) {
                Text(selection == .orders ? "DETAIL_ORDERS" : "DETAIL_TRUCK")
                    .navigationTitle("Truck Detail")
            }
        }
    }
}

private struct LandmarksStyleSplitView: View {
    var body: some View {
        NavigationSplitView {
            List {
                NavigationLink("Turtle Rock") {
                    Text("DETAIL_TURTLE_ROCK")
                }
            }
            .navigationTitle("Landmarks")
        } detail: {
            Text("Select a Landmark")
        }
    }
}

private struct PreferredColumnDetailSplitView: View {
    @State private var visibility: NavigationSplitViewVisibility = .automatic
    @State private var compactColumn: NavigationSplitViewColumn = .detail

    var body: some View {
        NavigationSplitView(columnVisibility: $visibility, preferredCompactColumn: $compactColumn) {
            Text("SIDEBAR_ONLY")
        } detail: {
            Text("PREFERRED_DETAIL")
        }
    }
}

// MARK: - Held-out Scrumdinger nested @propertyWrapper + runaway loop guard fixtures

@propertyWrapper
private struct NonDynamicDataStore<T> {
    @State private var storage: T
    init(wrappedValue: T) {
        self._storage = State(initialValue: wrappedValue)
    }
    var wrappedValue: T {
        get { storage }
        nonmutating set { storage = newValue }
    }
}

private struct ScrumdingerWrapperView: View {
    @NonDynamicDataStore private var count: Int = 5
    var body: some View {
        VStack {
            Text("STORE_\(count)")
            Button("INC") { count += 1 }
        }
    }
}

private struct RunawaySelfInvalidatingView: View {
    @State private var tick: Int = 0
    var body: some View {
        Text("Tick \(tick)")
            .onAppear {
                tick += 1
            }
            .onChange(of: tick) { _, _ in
                tick += 1
            }
    }
}

@MainActor
private func collectVisibleLabels(in view: UIView) -> [String] {
    guard !view.isHidden, view.alpha > 0.01 else { return [] }
    var out: [String] = []
    if let label = view as? UILabel, let text = label.text, !text.isEmpty {
        out.append(text)
    }
    for sub in view.subviews {
        out.append(contentsOf: collectVisibleLabels(in: sub))
    }
    return out
}

@MainActor
final class Phase3HeldOutLayoutTests: XCTestCase {
    override func setUp() async throws {
        HostText.install()
    }

    override func tearDown() async throws {
        HostText.remove()
    }

    func testBackyardBirdsTraitBridgedEnvironmentKeyAndSizeClassDefaults() {
        // iPhone portrait (402pt < 600pt): horizontalSizeClass == .compact & prefersTabNavigation == true
        let phoneHost = _UIHostingView(rootView: BackyardStyleRootView())
        phoneHost.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        phoneHost.renderNow(flush: false)
        let phoneTexts = collectVisibleLabels(in: phoneHost)
        XCTAssertTrue(phoneTexts.contains("TAB_MODE"), "Expected TAB_MODE on phone, got \(phoneTexts)")
        XCTAssertTrue(phoneTexts.contains("HSC_COMPACT"), "Expected HSC_COMPACT on 402pt, got \(phoneTexts)")

        // iPad width (1024pt >= 600pt): horizontalSizeClass == .regular
        let padHost = _UIHostingView(rootView: BackyardStyleRootView())
        padHost.frame = CGRect(x: 0, y: 0, width: 1024, height: 768)
        padHost.renderNow(flush: false)
        let padTexts = collectVisibleLabels(in: padHost)
        XCTAssertTrue(padTexts.contains("HSC_REGULAR"), "Expected HSC_REGULAR on 1024pt, got \(padTexts)")
    }

    func testFoodTruckCompactDetailPushPreservesLandmarksSidebarList() {
        // 1. Food Truck: initial non-nil List(selection:) pushes DetailColumn onto compact NavigationSplitView
        let foodTruckHost = _UIHostingView(rootView: FoodTruckStyleSplitView())
        foodTruckHost.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        foodTruckHost.renderNow(flush: false)
        let ftTexts = collectVisibleLabels(in: foodTruckHost)
        XCTAssertTrue(ftTexts.contains("DETAIL_TRUCK"), "Expected Food Truck compact split to show DETAIL_TRUCK, got \(ftTexts)")

        // 2. Landmarks non-regression: NO List(selection:) keeps showing the sidebar list!
        let landmarksHost = _UIHostingView(rootView: LandmarksStyleSplitView())
        landmarksHost.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        landmarksHost.renderNow(flush: false)
        let lmTexts = collectVisibleLabels(in: landmarksHost)
        XCTAssertTrue(lmTexts.contains("Turtle Rock"), "Expected Landmarks sidebar to keep showing Turtle Rock, got \(lmTexts)")
        XCTAssertFalse(lmTexts.contains("Select a Landmark"), "Expected Landmarks compact split NOT to push placeholder detail, got \(lmTexts)")

        // 3. Explicit preferredCompactColumn == .detail pushes detail column
        let prefHost = _UIHostingView(rootView: PreferredColumnDetailSplitView())
        prefHost.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        prefHost.renderNow(flush: false)
        let prefTexts = collectVisibleLabels(in: prefHost)
        XCTAssertTrue(prefTexts.contains("PREFERRED_DETAIL"), "Expected preferredCompactColumn .detail to show PREFERRED_DETAIL, got \(prefTexts)")
    }

    func testScrumdingerNestedPropertyWrapperAndRunawayTickBudgetGuard() {
        // 1. Non-DynamicProperty @propertyWrapper wrapping @State binds properly
        let storeHost = _UIHostingView(rootView: ScrumdingerWrapperView())
        storeHost.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        storeHost.renderNow(flush: false)
        XCTAssertTrue(collectVisibleLabels(in: storeHost).contains("STORE_5"))

        // 2. Runaway self-invalidating loop trips guard within bounded budget instead of hanging
        let runawayHost = _UIHostingView(rootView: RunawaySelfInvalidatingView())
        runawayHost.maxConsecutiveRenderPassesPerTick = 8
        runawayHost.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        for _ in 0..<20 {
            runawayHost.renderNow(flush: false)
        }
        XCTAssertTrue(runawayHost.didTripRenderBudgetGuard)
        XCTAssertLessThanOrEqual(runawayHost.renderCount, 10)
    }

    func testRTLLayoutDirectionAndLocaleEmitSemanticsMetadata() {
        let rtlView = HStack {
            Text("مرحبا")
        }
        .environment(\.layoutDirection, .rightToLeft)
        .environment(\.locale, Locale(identifier: "ar-SA"))

        let host = _UIHostingView(rootView: rtlView)
        host.frame = CGRect(x: 0, y: 0, width: 300, height: 100)
        host.renderNow(flush: false)

        func findSemanticsTarget(in layer: CALayer) -> [String] {
            var out: [String] = []
            if let act = layer.semantics?.actionTarget { out.append(act) }
            for sub in layer.sublayers ?? [] {
                out.append(contentsOf: findSemanticsTarget(in: sub))
            }
            return out
        }

        let targets = findSemanticsTarget(in: host.layer)
        XCTAssertTrue(targets.contains(where: { $0.contains("dir=rtl") }), "Expected dir=rtl in semantics targets: \(targets)")
        XCTAssertTrue(targets.contains(where: { $0.contains("loc=ar-SA") || $0.contains("loc=ar_SA") }), "Expected ar-SA locale in semantics targets: \(targets)")
    }
}
