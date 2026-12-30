import Foundation
import OpenPeachCommit
import XCTest
@testable import Combine
@testable import CoreGraphics
@testable import OpenPeachFoundation
@testable import QuartzCore
@testable import SwiftUI
@testable import UIKit

// MARK: - Deterministic Host Commit Capture for Reconciliation Tests

nonisolated(unsafe) private var reconScreen = op_screen_metrics_t()

private final class ReconTestHostState: @unchecked Sendable {
    static let shared = ReconTestHostState()
    var hostTable = op_host_imports_t()
    var commits: [[UInt8]] = []
    var nowSec: Double = 200.0
    var frameDurationSec: Double = 1.0 / 120.0

    func reset() {
        commits.removeAll()
        nowSec = 200.0
        frameDurationSec = 1.0 / 120.0
    }
}

private func reconHostCommit(_ bytes: UnsafePointer<UInt8>?, _ length: UInt32) -> Int32 {
    if let bytes, length > 0 {
        ReconTestHostState.shared.commits.append(
            Array(UnsafeBufferPointer(start: bytes, count: Int(length)))
        )
    }
    return Int32(OP_STATUS_OK)
}

private func reconHostClockNow() -> Double {
    ReconTestHostState.shared.nowSec
}

private func reconHostFrameClock(_ outClock: UnsafeMutablePointer<op_frame_clock_t>?) -> Int32 {
    guard let outClock else { return Int32(OP_STATUS_INVALID) }
    let t = ReconTestHostState.shared.nowSec
    let dt = ReconTestHostState.shared.frameDurationSec
    outClock.pointee = op_frame_clock_t(
        timestamp: t,
        target_timestamp: t + dt,
        duration: dt,
        frame_index: 0,
        reserved: 0
    )
    return Int32(OP_STATUS_OK)
}

// MARK: - Binary OPCM Commit Op Inspector

private struct OpcmOpSummary {
    var totalOps: Int = 0
    var createCount: Int = 0
    var destroyCount: Int = 0
    var insertCount: Int = 0
    var removeCount: Int = 0
    var setPropsCount: Int = 0
    var setContentCount: Int = 0
    var otherCount: Int = 0
    var createdLayerIds: [UInt32] = []
    var destroyedLayerIds: [UInt32] = []
    var mutatedLayerIds: Set<UInt32> = []
}

private func reconReadU16(_ b: [UInt8], _ o: Int) -> UInt16 {
    UInt16(b[o]) | (UInt16(b[o + 1]) << 8)
}

private func reconReadU32(_ b: [UInt8], _ o: Int) -> UInt32 {
    UInt32(b[o])
        | (UInt32(b[o + 1]) << 8)
        | (UInt32(b[o + 2]) << 16)
        | (UInt32(b[o + 3]) << 24)
}

private func summarizeOpcmCommits(_ commits: [[UInt8]]) -> OpcmOpSummary {
    var summary = OpcmOpSummary()
    for bytes in commits {
        guard bytes.count >= Int(OP_COMMIT_HEADER_SIZE) else { continue }
        let headerSize = Int(reconReadU32(bytes, Int(OP_COMMIT_HEADER_OFFSET_HEADER_SIZE)))
        let opCount = reconReadU32(bytes, Int(OP_COMMIT_HEADER_OFFSET_OP_COUNT))
        var cursor = headerSize
        for _ in 0..<opCount {
            guard cursor + Int(OP_COMMIT_RECORD_HEADER_SIZE) <= bytes.count else { break }
            let opcode = Int32(reconReadU16(bytes, cursor + Int(OP_COMMIT_RECORD_OFFSET_OPCODE)))
            let recLen = Int(reconReadU32(bytes, cursor + Int(OP_COMMIT_RECORD_OFFSET_LENGTH)))
            let payloadOffset = cursor + Int(OP_COMMIT_RECORD_HEADER_SIZE)
            let firstLayerId: UInt32? = (payloadOffset + 4 <= bytes.count)
                ? reconReadU32(bytes, payloadOffset)
                : nil

            summary.totalOps += 1
            switch opcode {
            case OP_CODE_CREATE:
                summary.createCount += 1
                if let id = firstLayerId { summary.createdLayerIds.append(id) }
            case OP_CODE_DESTROY:
                summary.destroyCount += 1
                if let id = firstLayerId { summary.destroyedLayerIds.append(id) }
            case OP_CODE_INSERT:
                summary.insertCount += 1
            case OP_CODE_REMOVE:
                summary.removeCount += 1
            case OP_CODE_SET_LAYER:
                summary.setPropsCount += 1
                if let id = firstLayerId { summary.mutatedLayerIds.insert(id) }
            case OP_CODE_SET_CONTENT:
                summary.setContentCount += 1
                if let id = firstLayerId { summary.mutatedLayerIds.insert(id) }
            default:
                summary.otherCount += 1
            }
            cursor += recLen
        }
    }
    return summary
}

// MARK: - View Hierarchy Helpers

@MainActor
private func collectAllViews(from root: UIView) -> [UIView] {
    var result: [UIView] = [root]
    for child in root.subviews {
        result.append(contentsOf: collectAllViews(from: child))
    }
    return result
}

@MainActor
private func findViews(in root: UIView, accessibilityIdentifier: String) -> [UIView] {
    collectAllViews(from: root).filter { $0.accessibilityIdentifier == accessibilityIdentifier }
}

@MainActor
private func findFirst<T: UIView>(_ type: T.Type, in root: UIView) -> T? {
    collectAllViews(from: root).compactMap { $0 as? T }.first
}

// MARK: - Shared Test Models & Views

private struct IdentifiableRowItem: Identifiable {
    let id: String
    var title: String
}

private final class TrackedRowModel: ObservableObject {
    @Published var value: Int = 0
    let itemId: String

    init(itemId: String) {
        self.itemId = itemId
    }

    func bump() {
        value += 1
    }
}

@MainActor
private final class RowRegistry {
    var createdModels: [String: [TrackedRowModel]] = [:]
    var activeModels: [String: TrackedRowModel] = [:]
    var totalInits: Int = 0
    var rowLocalCounts: [String: Int] = [:]

    func registerCreation(_ model: TrackedRowModel) -> TrackedRowModel {
        totalInits += 1
        createdModels[model.itemId, default: []].append(model)
        activeModels[model.itemId] = model
        return model
    }
}

private struct HundredViewLeafCounterDemo: View {
    @State private var counter: Int = 0
    let items: [IdentifiableRowItem]

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 8) {
                Text("Counter: \(counter)")
                    .accessibilityIdentifier("counter-label")
                Button("Increment") {
                    counter += 1
                }
                .accessibilityIdentifier("counter-button")
            }
            ForEach(items, id: \.id) { item in
                Text(item.title)
                    .accessibilityIdentifier("row-\(item.id)")
            }
        }
    }
}

private struct StatefulRowView: View {
    let item: IdentifiableRowItem
    let registry: RowRegistry
    @StateObject private var model: TrackedRowModel
    @State private var localClicks: Int = 0

    init(item: IdentifiableRowItem, registry: RowRegistry) {
        self.item = item
        self.registry = registry
        self._model = StateObject(wrappedValue: registry.registerCreation(TrackedRowModel(itemId: item.id)))
    }

    var body: some View {
        let _ = { registry.rowLocalCounts[item.id] = localClicks }()
        HStack(spacing: 6) {
            Text("\(item.title):\(model.value):\(localClicks)")
                .accessibilityIdentifier("row-text-\(item.id)")
            Button("RowTap") {
                localClicks += 1
            }
            .accessibilityIdentifier("row-btn-\(item.id)")
        }
        .accessibilityIdentifier("row-container-\(item.id)")
    }
}

private final class ListOrderController: ObservableObject {
    @Published var items: [IdentifiableRowItem]
    @Published var headerCount: Int = 0

    init(items: [IdentifiableRowItem]) {
        self.items = items
    }
}

private struct ScrollableForEachDemo: View {
    @ObservedObject var controller: ListOrderController
    let registry: RowRegistry

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Header: \(controller.headerCount)")
                .accessibilityIdentifier("list-header")
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(controller.items, id: \.id) { item in
                        StatefulRowView(item: item, registry: registry)
                    }
                }
            }
            .frame(width: 320, height: 200)
        }
    }
}

// MARK: - Edge-Path Test Models & Views

private final class TrackedLifecycleObject: ObservableObject {
    @Published var tick: Int = 0
    let tag: String

    init(tag: String) {
        self.tag = tag
    }

    func mutate() {
        tick += 1
    }
}

@MainActor
private final class LifecycleRecorder {
    var createdObjects: [TrackedLifecycleObject] = []
    var activeByTag: [String: TrackedLifecycleObject] = [:]

    func record(_ obj: TrackedLifecycleObject) -> TrackedLifecycleObject {
        createdObjects.append(obj)
        activeByTag[obj.tag] = obj
        return obj
    }
}

private struct LifecycleLeafView: View {
    let tag: String
    let recorder: LifecycleRecorder
    @State private var localValue: Int = 10
    @StateObject private var observed: TrackedLifecycleObject

    init(tag: String, recorder: LifecycleRecorder) {
        self.tag = tag
        self.recorder = recorder
        self._observed = StateObject(wrappedValue: recorder.record(TrackedLifecycleObject(tag: tag)))
    }

    var body: some View {
        VStack(spacing: 4) {
            Text("\(tag):\(observed.tick):\(localValue)")
                .accessibilityIdentifier("leaf-\(tag)")
            Button("BumpLocal") {
                localValue += 1
            }
            .accessibilityIdentifier("leaf-btn-\(tag)")
        }
        .accessibilityIdentifier("leaf-box-\(tag)")
    }
}

private final class ExplicitIDController: ObservableObject {
    @Published var token: String = "token-1"
}

private struct ExplicitIDHostDemo: View {
    @ObservedObject var controller: ExplicitIDController
    let recorder: LifecycleRecorder

    var body: some View {
        VStack {
            LifecycleLeafView(tag: controller.token, recorder: recorder)
                .id(controller.token)
        }
    }
}

private final class BranchToggleController: ObservableObject {
    @Published var showFirst: Bool = true
}

private struct BranchToggleDemo: View {
    @ObservedObject var controller: BranchToggleController
    let recorder: LifecycleRecorder

    var body: some View {
        VStack {
            if controller.showFirst {
                LifecycleLeafView(tag: "branch-A", recorder: recorder)
            } else {
                LifecycleLeafView(tag: "branch-B", recorder: recorder)
            }
        }
    }
}

// MARK: - HostingReconciliationTests

@MainActor
final class HostingReconciliationTests: XCTestCase {
    override func setUp() {
        super.setUp()
        ReconTestHostState.shared.reset()
        ReconTestHostState.shared.hostTable = op_host_imports_t()
        ReconTestHostState.shared.hostTable.commit = reconHostCommit
        ReconTestHostState.shared.hostTable.clock_now = reconHostClockNow
        ReconTestHostState.shared.hostTable.frame_clock = reconHostFrameClock
        withUnsafePointer(to: &ReconTestHostState.shared.hostTable) { op_host_set_imports($0) }
        CATransaction._resetForTesting()
        CADisplayLink._resetForTesting()
        _OpenPeachAnimationTransactionStack.shared.resetForTesting()
        ReconTestHostState.shared.commits.removeAll()
    }

    @MainActor
    func testASwitchOfTheScreenStyleDrawsAgain() {
        let state = ReconTestHostState.shared
        defer {
            state.hostTable.screen_metrics = nil
            withUnsafePointer(to: &state.hostTable) { op_host_set_imports($0) }
            op_screen_did_change()
        }
        func show(_ style: Int32) {
            reconScreen = op_screen_metrics_t()
            (reconScreen.width, reconScreen.height, reconScreen.scale) = (400, 800, 3)
            reconScreen.user_interface_style = UInt32(style)
            state.hostTable.screen_metrics = { out in
                out?.pointee = reconScreen
                return Int32(OP_STATUS_OK)
            }
            withUnsafePointer(to: &state.hostTable) { op_host_set_imports($0) }
            op_screen_did_change()
        }
        show(OP_STYLE_LIGHT)
        let host = UIHostingController(rootView: Text("Word").foregroundStyle(.secondary))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        window.rootViewController = host
        window.makeKeyAndVisible()
        for (style, traits) in [(OP_STYLE_LIGHT, UIUserInterfaceStyle.light), (OP_STYLE_DARK, .dark), (OP_STYLE_LIGHT, .light)] {
            show(style)
            window.layoutIfNeeded()
            // A text is drawn with the color of the moment, so only another render changes it.
            XCTAssertEqual(
                label("Word", in: host.view)?.textColor,
                UIColor.secondaryLabel.resolvedColor(with: UITraitCollection(userInterfaceStyle: traits)))
        }
    }

    @MainActor
    func testColorSchemeFollowsTheTraitsAndThePreference() {
        struct SchemeProbe: View, _OpenPeachPrimitiveRenderable {
            typealias Body = Never
            var body: Never { fatalError() }
            let seen: (ColorScheme, UIView) -> Void
            @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
                let (view, _) = context.reuseOrCreateView(as: UIView.self) { UIView() }
                seen(context.environment.colorScheme, view)
                return _RenderedNode(view: view, size: CGSize(width: 10, height: 10))
            }
        }
        var seen: ColorScheme?
        var ownView: UIView?
        func swatch(preferring scheme: ColorScheme?) -> some View {
            VStack {
                SchemeProbe { value, _ in seen = value }
                SchemeProbe { _, view in ownView = view }.environment(\.colorScheme, .dark)
            }
            .preferredColorScheme(scheme)
        }
        let host = UIHostingController(rootView: swatch(preferring: nil))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        window.rootViewController = host
        window.makeKeyAndVisible()
        let pass = { for _ in 0..<2 { host.view.setNeedsLayout(); host.view.layoutIfNeeded() } }
        pass()
        XCTAssertEqual(seen, .light)
        // The part of the tree with a scheme of its own resolves its colors for that one.
        XCTAssertEqual(ownView?.traitCollection.userInterfaceStyle, .dark)

        window.overrideUserInterfaceStyle = .dark
        pass()
        XCTAssertEqual(seen, .dark)

        window.overrideUserInterfaceStyle = .light
        host.rootView = swatch(preferring: .dark)
        pass()
        XCTAssertEqual(host.view.traitCollection.userInterfaceStyle, .dark)
        XCTAssertEqual(seen, .dark)
        host.rootView = swatch(preferring: nil)
        pass()
        XCTAssertEqual(seen, .light)
    }

    override func tearDown() {
        CADisplayLink._resetForTesting()
        _OpenPeachAnimationTransactionStack.shared.resetForTesting()
        super.tearDown()
    }

    // MARK: - Happy Path Tests

    func testHappyPath100ViewHierarchySingleLeafMutationReusesLayersAndEmitsIncrementalOPCM() {
        let items = (0..<100).map { IdentifiableRowItem(id: "\($0)", title: "Row \($0)") }
        let host = _UIHostingView(rootView: HundredViewLeafCounterDemo(items: items))
        host.frame = CGRect(x: 0, y: 0, width: 390, height: 2400)
        host.layoutIfNeeded()
        CATransaction.flush()

        guard let counterLabelBefore = findViews(in: host, accessibilityIdentifier: "counter-label").first as? UILabel else {
            XCTFail("Expected counter-label UILabel on initial render")
            return
        }
        guard let incButton = findViews(in: host, accessibilityIdentifier: "counter-button").first as? _OpenPeachInteractiveView else {
            XCTFail("Expected counter-button _OpenPeachInteractiveView on initial render")
            return
        }
        XCTAssertEqual(counterLabelBefore.text, "Counter: 0")

        // Snapshot all 100 unchanged sibling views & layers before mutation.
        var rowViewsBefore: [String: UIView] = [:]
        var rowLayersBefore: [String: CALayer] = [:]
        for i in 0..<100 {
            let key = "row-\(i)"
            guard let rowView = findViews(in: host, accessibilityIdentifier: key).first else {
                XCTFail("Missing \(key) on initial render")
                return
            }
            rowViewsBefore[key] = rowView
            rowLayersBefore[key] = rowView.layer
        }
        let counterLayerBefore = counterLabelBefore.layer

        // Clear initial mount commits so we capture ONLY the incremental diff for 1 @State leaf change.
        ReconTestHostState.shared.commits.removeAll()

        // Mutate the single @State counter leaf via button tap.
        incButton.triggerTap()
        host.layoutIfNeeded()
        CATransaction.flush()

        let metrics = host.lastReconciliationMetrics
        XCTAssertGreaterThanOrEqual(metrics.layerReuseRatio, 0.95, "Expected >=95% CALayer reuse ratio, got \(metrics.layerReuseRatio)")
        XCTAssertEqual(metrics.recreatedLayerCount, 0, "Expected 0 recreated layers for single leaf state mutation")
        XCTAssertGreaterThanOrEqual(metrics.reusedLayerCount, 100, "Expected at least 100 reused layers")

        // Verify counter label reused in place with updated text.
        guard let counterLabelAfter = findViews(in: host, accessibilityIdentifier: "counter-label").first as? UILabel else {
            XCTFail("Expected counter-label after mutation")
            return
        }
        XCTAssertTrue(counterLabelAfter === counterLabelBefore, "Counter UILabel should be reused in place")
        XCTAssertTrue(counterLabelAfter.layer === counterLayerBefore, "Counter CALayer should be reused in place")
        XCTAssertEqual(counterLabelAfter.text, "Counter: 1")

        // Verify all 100 unchanged sibling rows preserved UIView & CALayer object identity (===).
        for i in 0..<100 {
            let key = "row-\(i)"
            guard let rowViewAfter = findViews(in: host, accessibilityIdentifier: key).first else {
                XCTFail("Missing \(key) after mutation")
                return
            }
            XCTAssertTrue(rowViewAfter === rowViewsBefore[key], "Unchanged sibling UIView \(key) must be reused")
            XCTAssertTrue(rowViewAfter.layer === rowLayersBefore[key], "Unchanged sibling CALayer \(key) must be reused")
        }

        // Verify OPCM emitted incremental dirty updates (0 creates, 0 destroys, minimal mutated layers).
        let opcm = summarizeOpcmCommits(ReconTestHostState.shared.commits)
        XCTAssertGreaterThan(opcm.totalOps, 0, "Expected at least one incremental OPCM op for counter text change")
        XCTAssertEqual(opcm.createCount, 0, "Incremental leaf mutation must emit 0 OP_CODE_CREATE ops")
        XCTAssertEqual(opcm.destroyCount, 0, "Incremental leaf mutation must emit 0 OP_CODE_DESTROY ops")
        XCTAssertEqual(opcm.insertCount, 0, "Unchanged hierarchy must emit 0 OP_CODE_INSERT ops")
        XCTAssertLessThanOrEqual(opcm.mutatedLayerIds.count, 4, "Only affected leaf/ancestor layers should be dirty, got \(opcm.mutatedLayerIds.count)")
    }

    func testHappyPathScrollableForEachReorderPreservesIdentityStateObjectScrollOffsetAndCAAnimation() {
        let initialItems = [
            IdentifiableRowItem(id: "A", title: "Alpha"),
            IdentifiableRowItem(id: "B", title: "Beta"),
            IdentifiableRowItem(id: "C", title: "Gamma"),
            IdentifiableRowItem(id: "D", title: "Delta"),
            IdentifiableRowItem(id: "E", title: "Epsilon"),
        ]
        let controller = ListOrderController(items: initialItems)
        let registry = RowRegistry()

        let host = _UIHostingView(rootView: ScrollableForEachDemo(controller: controller, registry: registry))
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 260)
        host.layoutIfNeeded()
        CATransaction.flush()

        XCTAssertEqual(registry.totalInits, 5, "Each ForEach row should initialize its @StateObject once")
        guard let scrollViewBefore = findFirst(UIScrollView.self, in: host) else {
            XCTFail("Expected UIScrollView in ScrollableForEachDemo")
            return
        }

        // Set non-zero scroll offset to verify preservation across updates and reorders.
        let expectedOffset = CGPoint(x: 0, y: 180)
        scrollViewBefore.contentOffset = expectedOffset
        XCTAssertEqual(scrollViewBefore.contentOffset, expectedOffset)

        // Snapshot row views, layers, and @StateObject instances.
        var rowContainerBefore: [String: UIView] = [:]
        var rowLayerBefore: [String: CALayer] = [:]
        var rowModelBefore: [String: TrackedRowModel] = [:]
        for item in initialItems {
            guard let container = findViews(in: host, accessibilityIdentifier: "row-container-\(item.id)").first else {
                XCTFail("Missing row-container-\(item.id)")
                return
            }
            rowContainerBefore[item.id] = container
            rowLayerBefore[item.id] = container.layer
            rowModelBefore[item.id] = registry.activeModels[item.id]
        }

        // Attach an active CAAnimation to row "B"'s CALayer.
        guard let rowBLayer = rowLayerBefore["B"] else {
            XCTFail("Missing layer for row B")
            return
        }
        let activeAnim = CABasicAnimation(keyPath: "opacity")
        activeAnim.fromValue = 1.0
        activeAnim.toValue = 0.5
        activeAnim.duration = 2.0
        rowBLayer.add(activeAnim, forKey: "row-b-pulse")
        XCTAssertNotNil(rowBLayer.animation(forKey: "row-b-pulse"))

        // Increment row "B"'s @State localClicks and mutate header counter.
        guard let rowBButton = findViews(in: host, accessibilityIdentifier: "row-btn-B").first as? _OpenPeachInteractiveView else {
            XCTFail("Missing row-btn-B")
            return
        }
        rowBButton.triggerTap()
        controller.headerCount = 1
        host.layoutIfNeeded()
        CATransaction.flush()

        XCTAssertEqual(registry.rowLocalCounts["B"], 1)
        XCTAssertEqual(scrollViewBefore.contentOffset, expectedOffset, "UIScrollView.contentOffset must survive state update")
        XCTAssertNotNil(rowBLayer.animation(forKey: "row-b-pulse"), "Active CAAnimation must survive state update")
        XCTAssertEqual(host.lastReconciliationMetrics.recreatedLayerCount, 0)
        XCTAssertGreaterThanOrEqual(host.lastReconciliationMetrics.layerReuseRatio, 0.95)

        // Now reorder ForEach items by explicit ID (A,B,C,D,E -> D,B,E,A,C) and check OPCM + identities.
        ReconTestHostState.shared.commits.removeAll()
        controller.items = [
            IdentifiableRowItem(id: "D", title: "Delta"),
            IdentifiableRowItem(id: "B", title: "Beta"),
            IdentifiableRowItem(id: "E", title: "Epsilon"),
            IdentifiableRowItem(id: "A", title: "Alpha"),
            IdentifiableRowItem(id: "C", title: "Gamma"),
        ]
        host.layoutIfNeeded()
        CATransaction.flush()

        let reorderMetrics = host.lastReconciliationMetrics
        XCTAssertGreaterThanOrEqual(reorderMetrics.layerReuseRatio, 0.95, "Expected >=95% layer reuse on ForEach reorder")
        XCTAssertEqual(reorderMetrics.recreatedLayerCount, 0, "Reordering by explicit ID must recreate 0 layers")
        XCTAssertEqual(registry.totalInits, 5, "@StateObject instances must NOT re-initialize on ForEach reorder")

        // Verify UIScrollView identity and contentOffset survived reorder.
        guard let scrollViewAfter = findFirst(UIScrollView.self, in: host) else {
            XCTFail("Expected UIScrollView after reorder")
            return
        }
        XCTAssertTrue(scrollViewAfter === scrollViewBefore, "UIScrollView must be reused in place")
        XCTAssertEqual(scrollViewAfter.contentOffset, expectedOffset, "UIScrollView.contentOffset must be preserved across reorder")

        // Verify every row's UIView, CALayer, and @StateObject preserved === identity.
        for id in ["D", "B", "E", "A", "C"] {
            guard let containerAfter = findViews(in: host, accessibilityIdentifier: "row-container-\(id)").first else {
                XCTFail("Missing row-container-\(id) after reorder")
                return
            }
            XCTAssertTrue(containerAfter === rowContainerBefore[id], "Row \(id) UIView must survive reorder")
            XCTAssertTrue(containerAfter.layer === rowLayerBefore[id], "Row \(id) CALayer must survive reorder")
            XCTAssertTrue(registry.activeModels[id] === rowModelBefore[id], "Row \(id) @StateObject must survive reorder")
        }

        // Verify row B's @State localClicks followed item B and its active CAAnimation survived.
        guard let rowBTextAfter = findViews(in: host, accessibilityIdentifier: "row-text-B").first as? UILabel else {
            XCTFail("Missing row-text-B after reorder")
            return
        }
        XCTAssertEqual(rowBTextAfter.text, "Beta:0:1", "Row B's @State must stay bound to explicit ID B after reorder")
        XCTAssertNotNil(rowBLayer.animation(forKey: "row-b-pulse"), "Active CAAnimation must survive ForEach reorder")

        // Verify OPCM emitted incremental reorder updates with 0 creates and 0 destroys.
        let opcm = summarizeOpcmCommits(ReconTestHostState.shared.commits)
        XCTAssertGreaterThan(opcm.totalOps, 0, "Expected incremental OPCM updates for reordered frames/sublayers")
        XCTAssertEqual(opcm.createCount, 0, "Reorder must emit 0 OP_CODE_CREATE ops")
        XCTAssertEqual(opcm.destroyCount, 0, "Reorder must emit 0 OP_CODE_DESTROY ops")
    }

    // MARK: - Edge / Failure Path Tests

    func testEdgePathExplicitIDChangeEvictsOldViewStateAndCancelsCombineSubscription() {
        let controller = ExplicitIDController()
        let recorder = LifecycleRecorder()

        let host = _UIHostingView(rootView: ExplicitIDHostDemo(controller: controller, recorder: recorder))
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 120)
        host.layoutIfNeeded()
        CATransaction.flush()

        guard let vm1 = recorder.activeByTag["token-1"] else {
            XCTFail("Expected TrackedLifecycleObject for token-1")
            return
        }
        guard let box1 = findViews(in: host, accessibilityIdentifier: "leaf-box-token-1").first else {
            XCTFail("Expected leaf-box-token-1")
            return
        }
        let layer1 = box1.layer

        // Confirm vm1 subscription is active while mounted.
        let rendersBeforeActiveMut = host.renderCount
        vm1.mutate()
        host.layoutIfNeeded()
        XCTAssertGreaterThan(host.renderCount, rendersBeforeActiveMut, "Mounted @StateObject mutation must trigger re-render")

        // Change .id() token from "token-1" -> "token-2".
        ReconTestHostState.shared.commits.removeAll()
        controller.token = "token-2"
        host.layoutIfNeeded()
        CATransaction.flush()

        let metrics = host.lastReconciliationMetrics
        XCTAssertGreaterThanOrEqual(metrics.evictedNodeCount, 1, "Old .id() subtree nodes must be evicted")
        XCTAssertGreaterThanOrEqual(metrics.evictedStateBoxCount, 2, "Old .id() @State and @StateObject boxes must be evicted")
        XCTAssertGreaterThanOrEqual(metrics.cancelledSubscriptionCount, 1, "Old .id() Combine subscription must be cancelled")

        // Zero leaked/orphan views or layers from token-1.
        XCTAssertNil(box1.superview, "Evicted UIView must have nil superview")
        XCTAssertNil(layer1.superlayer, "Evicted CALayer must have nil superlayer")
        XCTAssertTrue(findViews(in: host, accessibilityIdentifier: "leaf-box-token-1").isEmpty)

        // New token-2 view and @StateObject initialized cleanly.
        guard let vm2 = recorder.activeByTag["token-2"] else {
            XCTFail("Expected TrackedLifecycleObject for token-2")
            return
        }
        XCTAssertFalse(vm2 === vm1, "New .id() must initialize a fresh @StateObject")
        XCTAssertNotNil(findViews(in: host, accessibilityIdentifier: "leaf-box-token-2").first)

        // OPCM emitted OP_CODE_DESTROY for evicted layers.
        let opcm = summarizeOpcmCommits(ReconTestHostState.shared.commits)
        XCTAssertGreaterThan(opcm.destroyCount, 0, "Changing .id() must emit OP_CODE_DESTROY for evicted layers")

        // Mutating the unmounted vm1 must trigger 0 callbacks / 0 re-renders.
        let rendersAfterUnmount = host.renderCount
        vm1.mutate()
        vm1.mutate()
        host.layoutIfNeeded()
        XCTAssertEqual(host.renderCount, rendersAfterUnmount, "Mutating unmounted ObservableObject must trigger 0 re-renders")
    }

    func testEdgePathIfElseBranchSwitchEvictsUnmountedBranchAndCancelsSubscriptions() {
        let controller = BranchToggleController()
        let recorder = LifecycleRecorder()

        let host = _UIHostingView(rootView: BranchToggleDemo(controller: controller, recorder: recorder))
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 120)
        host.layoutIfNeeded()
        CATransaction.flush()

        guard let vmA1 = recorder.activeByTag["branch-A"],
              let boxA = findViews(in: host, accessibilityIdentifier: "leaf-box-branch-A").first
        else {
            XCTFail("Expected branch-A mounted initially")
            return
        }
        let layerA = boxA.layer

        // Toggle if/else branch: true -> false.
        ReconTestHostState.shared.commits.removeAll()
        controller.showFirst = false
        host.layoutIfNeeded()
        CATransaction.flush()

        let metrics = host.lastReconciliationMetrics
        XCTAssertGreaterThanOrEqual(metrics.evictedNodeCount, 1, "Unmounted if-branch views must be evicted")
        XCTAssertGreaterThanOrEqual(metrics.evictedStateBoxCount, 2, "Unmounted if-branch state boxes must be evicted")
        XCTAssertGreaterThanOrEqual(metrics.cancelledSubscriptionCount, 1, "Unmounted if-branch Combine subscription must be cancelled")
        XCTAssertNil(boxA.superview, "Evicted branch-A UIView must be detached")
        XCTAssertNil(layerA.superlayer, "Evicted branch-A CALayer must be detached")
        XCTAssertTrue(findViews(in: host, accessibilityIdentifier: "leaf-box-branch-A").isEmpty)
        XCTAssertNotNil(findViews(in: host, accessibilityIdentifier: "leaf-box-branch-B").first)

        let opcm = summarizeOpcmCommits(ReconTestHostState.shared.commits)
        XCTAssertGreaterThan(opcm.destroyCount, 0, "Branch toggle must emit OP_CODE_DESTROY for evicted branch layers")

        // Mutating unmounted branch-A's ObservableObject must trigger 0 callbacks.
        let rendersAfterSwitch = host.renderCount
        vmA1.mutate()
        host.layoutIfNeeded()
        XCTAssertEqual(host.renderCount, rendersAfterSwitch, "Unmounted branch-A ObservableObject must trigger 0 re-renders")

        // Switching back to branch-A must create a brand-new @StateObject (deterministic reset).
        controller.showFirst = true
        host.layoutIfNeeded()
        guard let vmA2 = recorder.activeByTag["branch-A"] else {
            XCTFail("Expected fresh branch-A @StateObject on remount")
            return
        }
        XCTAssertFalse(vmA2 === vmA1, "Remounting branch-A after eviction must create a fresh @StateObject")
    }

    func testEdgePathForEachDeletionEvictsDeletedRowsAndCancelsSubscriptions() {
        let initialItems = [
            IdentifiableRowItem(id: "0", title: "Zero"),
            IdentifiableRowItem(id: "1", title: "One"),
            IdentifiableRowItem(id: "2", title: "Two"),
            IdentifiableRowItem(id: "3", title: "Three"),
            IdentifiableRowItem(id: "4", title: "Four"),
        ]
        let controller = ListOrderController(items: initialItems)
        let registry = RowRegistry()

        let host = _UIHostingView(rootView: ScrollableForEachDemo(controller: controller, registry: registry))
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 260)
        host.layoutIfNeeded()
        CATransaction.flush()

        let stateBoxCountBefore = host._stateStore.stateBoxCount
        let subCountBefore = host._stateStore.activeSubscriptionCount
        let mountedNodesBefore = host._reconciler.mountedNodeCount

        guard let deletedView1 = findViews(in: host, accessibilityIdentifier: "row-container-1").first,
              let deletedView3 = findViews(in: host, accessibilityIdentifier: "row-container-3").first,
              let deletedModel1 = registry.activeModels["1"],
              let deletedModel3 = registry.activeModels["3"],
              let survivingView0 = findViews(in: host, accessibilityIdentifier: "row-container-0").first,
              let survivingView2 = findViews(in: host, accessibilityIdentifier: "row-container-2").first,
              let survivingView4 = findViews(in: host, accessibilityIdentifier: "row-container-4").first,
              let survivingModel0 = registry.activeModels["0"],
              let survivingModel2 = registry.activeModels["2"],
              let survivingModel4 = registry.activeModels["4"]
        else {
            XCTFail("Expected all 5 initial rows mounted")
            return
        }

        // Delete items "1" and "3".
        ReconTestHostState.shared.commits.removeAll()
        controller.items = [
            IdentifiableRowItem(id: "0", title: "Zero"),
            IdentifiableRowItem(id: "2", title: "Two"),
            IdentifiableRowItem(id: "4", title: "Four"),
        ]
        host.layoutIfNeeded()
        CATransaction.flush()

        let metrics = host.lastReconciliationMetrics
        XCTAssertEqual(metrics.recreatedLayerCount, 0, "Deleting ForEach items must not recreate surviving layers")
        XCTAssertGreaterThanOrEqual(metrics.evictedNodeCount, 2, "Deleted ForEach rows must evict their UIView/CALayer nodes")
        XCTAssertGreaterThanOrEqual(metrics.evictedStateBoxCount, 4, "Each deleted row had @State + @StateObject (4+ boxes)")
        XCTAssertGreaterThanOrEqual(metrics.cancelledSubscriptionCount, 2, "Both deleted rows' Combine subscriptions must cancel")

        // Deterministic store & reconciler shrinkage with zero orphans.
        XCTAssertLessThan(host._stateStore.stateBoxCount, stateBoxCountBefore)
        XCTAssertEqual(host._stateStore.activeSubscriptionCount, subCountBefore - 2)
        XCTAssertLessThan(host._reconciler.mountedNodeCount, mountedNodesBefore)

        XCTAssertNil(deletedView1.superview)
        XCTAssertNil(deletedView1.layer.superlayer)
        XCTAssertNil(deletedView3.superview)
        XCTAssertNil(deletedView3.layer.superlayer)
        XCTAssertTrue(findViews(in: host, accessibilityIdentifier: "row-container-1").isEmpty)
        XCTAssertTrue(findViews(in: host, accessibilityIdentifier: "row-container-3").isEmpty)

        // Surviving rows preserve exact UIView, CALayer, and @StateObject identity (===).
        XCTAssertTrue(findViews(in: host, accessibilityIdentifier: "row-container-0").first === survivingView0)
        XCTAssertTrue(findViews(in: host, accessibilityIdentifier: "row-container-2").first === survivingView2)
        XCTAssertTrue(findViews(in: host, accessibilityIdentifier: "row-container-4").first === survivingView4)
        XCTAssertTrue(registry.activeModels["0"] === survivingModel0)
        XCTAssertTrue(registry.activeModels["2"] === survivingModel2)
        XCTAssertTrue(registry.activeModels["4"] === survivingModel4)

        // OPCM emitted OP_CODE_DESTROY for deleted layers and 0 OP_CODE_CREATE ops.
        let opcm = summarizeOpcmCommits(ReconTestHostState.shared.commits)
        XCTAssertEqual(opcm.createCount, 0, "ForEach deletion must emit 0 OP_CODE_CREATE ops")
        XCTAssertGreaterThan(opcm.destroyCount, 0, "ForEach deletion must emit OP_CODE_DESTROY ops")

        // Mutating both deleted ObservableObjects triggers 0 callbacks / 0 re-renders.
        let rendersAfterDelete = host.renderCount
        deletedModel1.bump()
        deletedModel3.bump()
        host.layoutIfNeeded()
        XCTAssertEqual(host.renderCount, rendersAfterDelete, "Deleted ForEach @StateObjects must trigger 0 callbacks")

        // Sanity check: surviving @StateObject still triggers re-render.
        survivingModel2.bump()
        host.layoutIfNeeded()
        XCTAssertGreaterThan(host.renderCount, rendersAfterDelete, "Surviving ForEach @StateObject must remain subscribed")
    }

    // MARK: - Privacy: SecureField must never leak secret into committed OPCM bytes

    func testSecureFieldNeverCommitsSecretTextToSemanticsOrBytes() {
        final class LoginFormModel: ObservableObject {
            @Published var username: String = ""
            @Published var password: String = ""
        }

        struct LoginFormView: View {
            @ObservedObject var model: LoginFormModel
            var body: some View {
                VStack(spacing: 12) {
                    TextField("Username", text: Binding(
                        get: { model.username },
                        set: { model.username = $0 }
                    ))
                    .accessibilityIdentifier("login-username")
                    SecureField("Password", text: Binding(
                        get: { model.password },
                        set: { model.password = $0 }
                    ))
                    .accessibilityIdentifier("login-password")
                }
            }
        }

        func containsBytes(_ haystack: [UInt8], _ needle: [UInt8]) -> Bool {
            guard !needle.isEmpty, haystack.count >= needle.count else { return false }
            let limit = haystack.count - needle.count
            for i in 0...limit {
                var match = true
                for j in 0..<needle.count {
                    if haystack[i + j] != needle[j] {
                        match = false
                        break
                    }
                }
                if match { return true }
            }
            return false
        }

        let model = LoginFormModel()
        let host = _UIHostingView(rootView: LoginFormView(model: model))
        host.frame = CGRect(x: 0, y: 0, width: 390, height: 300)
        host.layoutIfNeeded()
        CATransaction.flush()

        // Type both a non-secret username and a secret password into the bindings.
        let secret = "TopSecret-P@ssw0rd-98765"
        let username = "alice_visible_user"
        ReconTestHostState.shared.commits.removeAll()
        model.username = username
        model.password = secret
        host.layoutIfNeeded()
        CATransaction.flush()

        XCTAssertFalse(ReconTestHostState.shared.commits.isEmpty, "Expected committed OPCM bytes after typing")

        guard let secureView = findViews(in: host, accessibilityIdentifier: "login-password").first else {
            XCTFail("Expected login-password view")
            return
        }
        guard let userView = findViews(in: host, accessibilityIdentifier: "login-username").first else {
            XCTFail("Expected login-username view")
            return
        }

        // Semantics check: SecureField has role=textField, placeholder title, and nil textValue.
        XCTAssertEqual(secureView.layer.semantics?.role, OPCommitRole.textField)
        XCTAssertEqual(secureView.layer.semantics?.title, "Password")
        XCTAssertNil(secureView.layer.semantics?.textValue, "SecureField must never populate semantics.textValue")
        XCTAssertEqual(userView.layer.semantics?.role, OPCommitRole.textField)
        XCTAssertEqual(userView.layer.semantics?.textValue, username)

        // Byte-level check across every committed OPCM buffer.
        let allCommittedBytes = ReconTestHostState.shared.commits.flatMap { $0 }
        XCTAssertTrue(
            containsBytes(allCommittedBytes, Array(username.utf8)),
            "Sanity check: non-secret TextField value should appear in committed bytes"
        )
        XCTAssertFalse(
            containsBytes(allCommittedBytes, Array(secret.utf8)),
            "SecureField secret must NEVER appear anywhere in committed OPCM bytes"
        )
        XCTAssertFalse(
            containsBytes(allCommittedBytes, Array("TopSecret".utf8)),
            "SecureField secret substring must NEVER appear anywhere in committed OPCM bytes"
        )
    }
}
