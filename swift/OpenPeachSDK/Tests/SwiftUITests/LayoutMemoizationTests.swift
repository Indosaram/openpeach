import CoreGraphics
import Foundation
@testable import SwiftUI
@testable import UIKit
import XCTest

// MARK: - Helpers & Fixtures

private final class RenderCounter: @unchecked Sendable {
    var count: Int = 0
}

private struct CountingBox: View {
    let width: CGFloat
    let height: CGFloat
    let counter: RenderCounter

    var body: some View {
        let _ = { counter.count += 1 }()
        Color.red.frame(width: width, height: height)
    }
}

private struct NestedVStackLayout: View {
    let depth: Int
    let counter: RenderCounter

    var body: some View {
        if depth <= 0 {
            CountingBox(width: 80, height: 24, counter: counter)
        } else {
            VStackLayout(alignment: .leading, spacing: 4) {
                NestedVStackLayout(depth: depth - 1, counter: counter)
            }
        }
    }
}

private struct NestedHStackLayout: View {
    let depth: Int
    let counter: RenderCounter

    var body: some View {
        if depth <= 0 {
            CountingBox(width: 72, height: 28, counter: counter)
        } else {
            HStackLayout(alignment: .center, spacing: 4) {
                NestedHStackLayout(depth: depth - 1, counter: counter)
            }
        }
    }
}

private struct NestedAlternatingAnyLayout: View {
    let depth: Int
    let counter: RenderCounter

    var body: some View {
        if depth <= 0 {
            CountingBox(width: 64, height: 32, counter: counter)
        } else {
            let layout: AnyLayout = (depth % 2 == 0)
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
                : AnyLayout(HStackLayout(alignment: .top, spacing: 2))
            layout {
                NestedAlternatingAnyLayout(depth: depth - 1, counter: counter)
            }
        }
    }
}

private struct PaddedCustomLayout: Layout {
    let inset: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        _ = cache
        guard let first = subviews.first else { return .zero }
        let inner = ProposedViewSize(
            width: proposal.width.map { max(0, $0 - inset * 2) },
            height: proposal.height.map { max(0, $0 - inset * 2) }
        )
        let s = first.sizeThatFits(inner)
        return CGSize(width: s.width + inset * 2, height: s.height + inset * 2)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        _ = (proposal, cache)
        guard let first = subviews.first else { return }
        let inner = ProposedViewSize(
            width: max(0, bounds.width - inset * 2),
            height: max(0, bounds.height - inset * 2)
        )
        let s = first.sizeThatFits(inner)
        first.place(
            at: CGPoint(x: bounds.minX + inset, y: bounds.minY + inset),
            anchor: .topLeading,
            proposal: ProposedViewSize(width: s.width, height: s.height)
        )
    }
}

private struct NestedCustomLayout: View {
    let depth: Int
    let counter: RenderCounter

    var body: some View {
        if depth <= 0 {
            CountingBox(width: 50, height: 20, counter: counter)
        } else {
            PaddedCustomLayout(inset: 2) {
                NestedCustomLayout(depth: depth - 1, counter: counter)
            }
        }
    }
}

private struct ProposalCapturingLeaf: View {
    let widths: RenderBox<[CGFloat]>

    final class RenderBox<T>: @unchecked Sendable {
        var value: T
        init(_ value: T) { self.value = value }
    }

    var body: some View {
        _makeGeometryReader { proxy in
            let _ = { widths.value.append(proxy.size.width) }()
            Color.blue
        }
    }
}

private struct MultiProbeLayout: Layout {
    let probeProposals: [ProposedViewSize]
    let placeProposal: ProposedViewSize
    let recordedSizes: ProposalCapturingLeaf.RenderBox<[CGSize]>

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        _ = (proposal, cache)
        for p in probeProposals {
            for sub in subviews {
                recordedSizes.value.append(sub.sizeThatFits(p))
            }
        }
        return CGSize(
            width: placeProposal.width ?? 100,
            height: placeProposal.height ?? 50
        )
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        _ = (proposal, cache)
        for sub in subviews {
            // Re-probe the first proposal to verify cached size is intact even after other probes
            if let first = probeProposals.first {
                recordedSizes.value.append(sub.sizeThatFits(first))
            }
            sub.place(at: bounds.origin, anchor: .topLeading, proposal: placeProposal)
        }
    }
}

private struct MemoSumPreferenceKey: PreferenceKey {
    static let defaultValue: Int = 0
    static func reduce(value: inout Int, nextValue: () -> Int) {
        value += nextValue()
    }
}

private struct MemoLayoutWeightKey: LayoutValueKey {
    static let defaultValue: Int = 0
}

private struct MetadataCheckLayout: Layout {
    let onRead: @Sendable ([Double], [Int]) -> Void

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        _ = (proposal, cache)
        let priorities = subviews.map(\.priority)
        let weights = subviews.map { $0[MemoLayoutWeightKey.self] }
        onRead(priorities, weights)
        var maxW: CGFloat = 0
        var totalH: CGFloat = 0
        for sub in subviews {
            let s = sub.sizeThatFits(.unspecified)
            maxW = max(maxW, s.width)
            totalH += s.height
        }
        return CGSize(width: maxW, height: totalH)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        _ = (proposal, cache)
        var y = bounds.minY
        for sub in subviews {
            let s = sub.sizeThatFits(.unspecified)
            sub.place(at: CGPoint(x: bounds.minX, y: y), anchor: .topLeading, proposal: .unspecified)
            y += s.height
        }
    }
}

// MARK: - LayoutMemoizationTests

@MainActor
final class LayoutMemoizationTests: XCTestCase {
    func testDeeplyNestedVStackLayoutRendersInLinearEvaluations() {
        for depth in [8, 12] {
            let counter = RenderCounter()
            let host = _UIHostingView(rootView: NestedVStackLayout(depth: depth, counter: counter))
            host.frame = CGRect(x: 0, y: 0, width: 320, height: 640)

            let start = Date()
            host.renderNow()
            let elapsedMs = Date().timeIntervalSince(start) * 1000.0

            // O(D) leaf evaluations instead of O(4^D) (65,536 at d=8; 16,777,216 at d=12)
            XCTAssertLessThanOrEqual(counter.count, depth * 2 + 4, "depth=\(depth) rendered \(counter.count) times")
            XCTAssertGreaterThanOrEqual(counter.count, 1)
            XCTAssertLessThan(elapsedMs, 500.0, "depth=\(depth) took \(elapsedMs)ms")
            XCTAssertEqual(host.subviews.first?.frame.size, CGSize(width: 80, height: 24))
        }
    }

    func testDeeplyNestedHStackLayoutRendersInLinearEvaluations() {
        for depth in [8, 12] {
            let counter = RenderCounter()
            let host = _UIHostingView(rootView: NestedHStackLayout(depth: depth, counter: counter))
            host.frame = CGRect(x: 0, y: 0, width: 320, height: 640)

            let start = Date()
            host.renderNow()
            let elapsedMs = Date().timeIntervalSince(start) * 1000.0

            XCTAssertLessThanOrEqual(counter.count, depth * 2 + 4, "depth=\(depth) rendered \(counter.count) times")
            XCTAssertLessThan(elapsedMs, 500.0, "depth=\(depth) took \(elapsedMs)ms")
            XCTAssertEqual(host.subviews.first?.frame.size, CGSize(width: 72, height: 28))
        }
    }

    func testDeeplyNestedAnyLayoutRendersInLinearEvaluations() {
        for depth in [8, 12] {
            let counter = RenderCounter()
            let host = _UIHostingView(rootView: NestedAlternatingAnyLayout(depth: depth, counter: counter))
            host.frame = CGRect(x: 0, y: 0, width: 320, height: 640)

            let start = Date()
            host.renderNow()
            let elapsedMs = Date().timeIntervalSince(start) * 1000.0

            XCTAssertLessThanOrEqual(counter.count, depth * 2 + 4, "depth=\(depth) rendered \(counter.count) times")
            XCTAssertLessThan(elapsedMs, 500.0, "depth=\(depth) took \(elapsedMs)ms")
            XCTAssertEqual(host.subviews.first?.frame.size, CGSize(width: 64, height: 32))
        }
    }

    func testDeeplyNestedCustomLayoutRendersInLinearEvaluationsAndPreservesGeometry() {
        for depth in [8, 12] {
            let counter = RenderCounter()
            let host = _UIHostingView(rootView: NestedCustomLayout(depth: depth, counter: counter))
            host.frame = CGRect(x: 0, y: 0, width: 320, height: 640)

            let start = Date()
            host.renderNow()
            let elapsedMs = Date().timeIntervalSince(start) * 1000.0

            XCTAssertLessThanOrEqual(counter.count, depth * 3 + 4, "depth=\(depth) rendered \(counter.count) times")
            XCTAssertLessThan(elapsedMs, 500.0, "depth=\(depth) took \(elapsedMs)ms")

            // Each of the `depth` levels adds 2pt inset on each side (+4pt total per level)
            let expectedW = 50 + CGFloat(depth) * 4
            let expectedH = 20 + CGFloat(depth) * 4
            guard let outerSize = host.subviews.first?.frame.size else {
                XCTFail("Expected rendered container")
                return
            }
            XCTAssertEqual(outerSize.width, expectedW, accuracy: 0.5)
            XCTAssertEqual(outerSize.height, expectedH, accuracy: 0.5)
        }
    }

    func testDistinctProposalsPreserveCachedSizesAndFinalPlacedLiveViewState() {
        // Measure with Proposal A (200x40), then Proposal B (60x30), then place with Proposal A (200x40).
        // The live view MUST reflect Proposal A (not stale Proposal B) while Proposal A's cached size is preserved.
        let recordedA = ProposalCapturingLeaf.RenderBox<[CGSize]>([])
        let seenWidthsA = ProposalCapturingLeaf.RenderBox<[CGFloat]>([])
        let propA = ProposedViewSize(width: 200, height: 40)
        let propB = ProposedViewSize(width: 60, height: 30)

        let rootA = MultiProbeLayout(
            probeProposals: [propA, propB],
            placeProposal: propA,
            recordedSizes: recordedA
        ) {
            ProposalCapturingLeaf(widths: seenWidthsA)
        }
        let hostA = _UIHostingView(rootView: rootA)
        hostA.frame = CGRect(x: 0, y: 0, width: 300, height: 200)
        hostA.renderNow()

        XCTAssertEqual(recordedA.value.count, 3)
        XCTAssertEqual(recordedA.value[0], CGSize(width: 200, height: 40))
        XCTAssertEqual(recordedA.value[1], CGSize(width: 60, height: 30))
        // Third measurement is re-probing propA in placeSubviews -> must match propA
        XCTAssertEqual(recordedA.value[2], CGSize(width: 200, height: 40))
        // Final placed view frame and last rendered GeometryReader width must reflect propA (200)
        XCTAssertEqual(seenWidthsA.value.last, 200)
        XCTAssertEqual(hostA.subviews.first?.subviews.first?.frame.size, CGSize(width: 200, height: 40))

        // Measure with .unspecified, then place with fixed Proposal B (90x36).
        let recordedB = ProposalCapturingLeaf.RenderBox<[CGSize]>([])
        let seenWidthsB = ProposalCapturingLeaf.RenderBox<[CGFloat]>([])
        let propFixed = ProposedViewSize(width: 90, height: 36)
        let rootB = MultiProbeLayout(
            probeProposals: [.unspecified, .zero, .infinity],
            placeProposal: propFixed,
            recordedSizes: recordedB
        ) {
            ProposalCapturingLeaf(widths: seenWidthsB)
        }
        let hostB = _UIHostingView(rootView: rootB)
        hostB.frame = CGRect(x: 0, y: 0, width: 300, height: 200)
        hostB.renderNow()

        XCTAssertEqual(seenWidthsB.value.last, 90)
        XCTAssertEqual(hostB.subviews.first?.subviews.first?.frame.size, CGSize(width: 90, height: 36))
    }

    func testEdgeProposalsZeroNegativeZeroNaNInfinityAndNilMemoizeSafely() {
        let counter = RenderCounter()
        let recorded = ProposalCapturingLeaf.RenderBox<[CGSize]>([])
        let negZero = ProposedViewSize(width: -0.0, height: -0.0)
        let posZero = ProposedViewSize(width: 0.0, height: 0.0)
        let nanProp = ProposedViewSize(width: .nan, height: .nan)

        let root = MultiProbeLayout(
            probeProposals: [posZero, negZero, nanProp, nanProp, .infinity, .infinity, .unspecified, .unspecified],
            placeProposal: posZero,
            recordedSizes: recorded
        ) {
            CountingBox(width: 40, height: 20, counter: counter)
        }
        let host = _UIHostingView(rootView: root)
        host.frame = CGRect(x: 0, y: 0, width: 200, height: 200)
        host.renderNow()

        // 4 distinct canonical proposal keys: (0,0) [posZero == negZero], (nan,nan), (inf,inf), (nil,nil)
        // Plus 1 final re-render on place(posZero) because lastKey was .unspecified.
        XCTAssertEqual(counter.count, 5, "Expected 4 unique probes + 1 final place render, got \(counter.count)")
        for sz in recorded.value {
            XCTAssertTrue(sz.width.isFinite && !sz.width.isNaN && sz.width >= 0)
            XCTAssertTrue(sz.height.isFinite && !sz.height.isNaN && sz.height >= 0)
        }
    }

    func testPreferencesMetadataAndLifecycleInsideLayoutFireCleanlyWithoutDuplication() {
        final class StateRecorder: @unchecked Sendable {
            var sums: [Int] = []
            var appearCount: Int = 0
            var readPriorities: [Double] = []
            var readWeights: [Int] = []
        }

        let rec = StateRecorder()

        struct PrefAndMetaView: View {
            let rec: StateRecorder
            var body: some View {
                MetadataCheckLayout(onRead: { p, w in
                    rec.readPriorities = p
                    rec.readWeights = w
                }) {
                    Color.red
                        .frame(width: 40, height: 20)
                        .layoutPriority(3)
                        .layoutValue(key: MemoLayoutWeightKey.self, value: 11)
                        .preference(key: MemoSumPreferenceKey.self, value: 10)
                        .onAppear { rec.appearCount += 1 }
                    Color.blue
                        .frame(width: 60, height: 30)
                        .layoutPriority(1)
                        .layoutValue(key: MemoLayoutWeightKey.self, value: 22)
                        .preference(key: MemoSumPreferenceKey.self, value: 25)
                }
                .onPreferenceChange(MemoSumPreferenceKey.self) { sum in
                    rec.sums.append(sum)
                }
            }
        }

        let host = _UIHostingView(rootView: PrefAndMetaView(rec: rec))
        host.frame = CGRect(x: 0, y: 0, width: 200, height: 200)
        host.renderNow()

        // Sum must be 10 + 25 = 35 (NOT multiplied by number of layout probes)
        XCTAssertEqual(rec.sums, [35])
        XCTAssertEqual(rec.appearCount, 1)
        XCTAssertEqual(rec.readPriorities, [3.0, 1.0])
        XCTAssertEqual(rec.readWeights, [11, 22])

        // Re-render must not duplicate onAppear or onPreferenceChange
        host.renderNow()
        XCTAssertEqual(rec.sums, [35])
        XCTAssertEqual(rec.appearCount, 1)
    }
}
