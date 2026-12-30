import CoreGraphics
import Foundation
import OpenPeachCommit
@testable import QuartzCore
import SwiftUI
import UIKit
import XCTest

// MARK: - Custom Layout Fixtures

private struct RadialWeightKey: LayoutValueKey {
    static let defaultValue: Double = 1.0
}

private final class LifecycleRecorder: @unchecked Sendable {
    var events: [String] = []
    var makeCacheCount: Int = 0
    var updateCacheCount: Int = 0
    var sizeThatFitsCount: Int = 0
    var placeSubviewsCount: Int = 0
    var measuredPriorities: [Double] = []
    var measuredWeights: [Double] = []
    var subviewCountsAcrossPasses: [Int] = []
}

private struct RadialLayout: Layout {
    struct Cache {
        var generation: Int
        var totalWeight: Double
    }

    let radius: CGFloat
    let recorder: LifecycleRecorder?

    init(radius: CGFloat = 80, recorder: LifecycleRecorder? = nil) {
        self.radius = radius
        self.recorder = recorder
    }

    func makeCache(subviews: Subviews) -> Cache {
        recorder?.events.append("makeCache")
        recorder?.makeCacheCount += 1
        let weightSum = subviews.reduce(0.0) { $0 + $1[RadialWeightKey.self] }
        return Cache(generation: 1, totalWeight: max(1.0, weightSum))
    }

    func updateCache(_ cache: inout Cache, subviews: Subviews) {
        recorder?.events.append("updateCache")
        recorder?.updateCacheCount += 1
        cache.generation += 1
        cache.totalWeight = max(1.0, subviews.reduce(0.0) { $0 + $1[RadialWeightKey.self] })
    }

    func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout Cache
    ) -> CGSize {
        recorder?.events.append("sizeThatFits")
        recorder?.sizeThatFitsCount += 1
        recorder?.subviewCountsAcrossPasses.append(subviews.count)
        recorder?.measuredPriorities = subviews.map { $0.priority }
        recorder?.measuredWeights = subviews.map { $0[RadialWeightKey.self] }

        var maxItemDim: CGFloat = 0
        for subview in subviews {
            let dims = subview.dimensions(in: .unspecified)
            maxItemDim = max(maxItemDim, max(dims.width, dims.height))
        }
        let ideal = (radius + maxItemDim) * 2
        let w = proposal.replacingUnspecifiedDimensions(by: CGSize(width: ideal, height: ideal)).width
        let h = proposal.replacingUnspecifiedDimensions(by: CGSize(width: ideal, height: ideal)).height
        return CGSize(
            width: w.isFinite ? max(0, min(w, ideal)) : ideal,
            height: h.isFinite ? max(0, min(h, ideal)) : ideal
        )
    }

    func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout Cache
    ) {
        _ = proposal
        recorder?.events.append("placeSubviews")
        recorder?.placeSubviewsCount += 1
        guard !subviews.isEmpty else { return }

        // Place highest priority first around the circle to verify priority access & index stability.
        let orderedIndices = subviews.indices.sorted { lhs, rhs in
            if subviews[lhs].priority != subviews[rhs].priority {
                return subviews[lhs].priority > subviews[rhs].priority
            }
            return lhs < rhs
        }
        let center = CGPoint(x: bounds.midX, y: bounds.midY)
        let angleStep = (2.0 * CGFloat.pi) / CGFloat(orderedIndices.count)

        for (slot, index) in orderedIndices.enumerated() {
            let angle = angleStep * CGFloat(slot)
            let weight = CGFloat(subviews[index][RadialWeightKey.self])
            let r = min(radius * max(0.5, min(1.5, weight)), min(bounds.width, bounds.height) * 0.4)
            let pt = CGPoint(
                x: center.x + cos(angle) * r,
                y: center.y + sin(angle) * r
            )
            let dims = subviews[index].dimensions(in: .unspecified)
            subviews[index].place(
                at: pt,
                anchor: .center,
                proposal: ProposedViewSize(width: dims.width, height: dims.height)
            )
        }
    }
}

private struct FlowLayout: Layout {
    let defaultSpacing: CGFloat

    init(spacing: CGFloat = 8) {
        self.defaultSpacing = spacing
    }

    func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) -> CGSize {
        _ = cache
        let maxW: CGFloat
        if let pw = proposal.width {
            maxW = pw.isFinite ? max(0, pw) : 10000
        } else {
            maxW = 10000
        }
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        var maxRowW: CGFloat = 0

        for i in subviews.indices {
            let sz = subviews[i].sizeThatFits(.unspecified)
            let gap: CGFloat = i > 0 ? max(defaultSpacing, subviews[i - 1].spacing.distance(to: subviews[i].spacing, along: .horizontal)) : 0
            if x > 0 && x + gap + sz.width > maxW {
                maxRowW = max(maxRowW, x)
                x = 0
                y += rowHeight + defaultSpacing
                rowHeight = 0
            }
            if x > 0 { x += gap }
            x += sz.width
            rowHeight = max(rowHeight, sz.height)
        }
        maxRowW = max(maxRowW, x)
        let totalH = y + rowHeight
        return CGSize(width: maxRowW, height: totalH)
    }

    func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) {
        _ = (proposal, cache)
        var x = bounds.minX
        var y = bounds.minY
        var rowHeight: CGFloat = 0

        for i in subviews.indices {
            let sz = subviews[i].sizeThatFits(.unspecified)
            let gap: CGFloat = i > 0 ? max(defaultSpacing, subviews[i - 1].spacing.distance(to: subviews[i].spacing, along: .horizontal)) : 0
            if x > bounds.minX && x + gap + sz.width > bounds.maxX {
                x = bounds.minX
                y += rowHeight + defaultSpacing
                rowHeight = 0
            }
            if x > bounds.minX { x += gap }
            subviews[i].place(
                at: CGPoint(x: x, y: y),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: sz.width, height: sz.height)
            )
            x += sz.width
            rowHeight = max(rowHeight, sz.height)
        }
    }
}

private struct EdgeProbeLayout: Layout {
    let probeProposals: [ProposedViewSize]
    let recordedSizes: Box<[CGSize]>

    final class Box<T>: @unchecked Sendable {
        var value: T
        init(_ value: T) { self.value = value }
    }

    func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) -> CGSize {
        _ = cache
        for p in probeProposals {
            for sub in subviews {
                recordedSizes.value.append(sub.sizeThatFits(p))
            }
        }
        let fallback = CGSize(width: 120, height: 80)
        let resolved = proposal.replacingUnspecifiedDimensions(by: fallback)
        return CGSize(
            width: resolved.width.isFinite ? max(0, min(resolved.width, 400)) : fallback.width,
            height: resolved.height.isFinite ? max(0, min(resolved.height, 400)) : fallback.height
        )
    }

    func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) {
        _ = (proposal, cache)
        for (idx, sub) in subviews.enumerated() {
            let p = probeProposals[idx % max(1, probeProposals.count)]
            sub.place(at: CGPoint(x: bounds.minX, y: bounds.minY), anchor: .topLeading, proposal: p)
        }
    }
}

// MARK: - LayoutProtocolTests

@MainActor
final class LayoutProtocolTests: XCTestCase {
    func testTwoPassLifecycleMakeUpdateSizePlaceAndCacheReuse() {
        let recorder = LifecycleRecorder()
        let root = RadialLayout(radius: 60, recorder: recorder) {
            Color.red.frame(width: 24, height: 24).layoutPriority(2).layoutValue(key: RadialWeightKey.self, value: 1.2)
            Color.green.frame(width: 20, height: 20).layoutPriority(0).layoutValue(key: RadialWeightKey.self, value: 0.8)
            Color.blue.frame(width: 30, height: 30).layoutPriority(1).layoutValue(key: RadialWeightKey.self, value: 1.0)
        }

        let host = _UIHostingView(rootView: root)
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 320)
        host.renderNow()

        XCTAssertEqual(recorder.makeCacheCount, 1)
        XCTAssertEqual(recorder.updateCacheCount, 0)
        XCTAssertEqual(recorder.sizeThatFitsCount, 1)
        XCTAssertEqual(recorder.placeSubviewsCount, 1)
        XCTAssertEqual(recorder.events, ["makeCache", "sizeThatFits", "placeSubviews"])
        XCTAssertEqual(recorder.measuredPriorities, [2.0, 0.0, 1.0])
        XCTAssertEqual(recorder.measuredWeights, [1.2, 0.8, 1.0])

        // Re-render must invoke updateCache instead of makeCache.
        host.renderNow()
        XCTAssertEqual(recorder.makeCacheCount, 1)
        XCTAssertEqual(recorder.updateCacheCount, 1)
        XCTAssertEqual(recorder.sizeThatFitsCount, 2)
        XCTAssertEqual(recorder.placeSubviewsCount, 2)
        XCTAssertEqual(
            recorder.events,
            ["makeCache", "sizeThatFits", "placeSubviews", "updateCache", "sizeThatFits", "placeSubviews"]
        )
    }

    func testCustomRadialLayoutPlacesSubviewsByPriorityAndLayoutValue() {
        let recorder = LifecycleRecorder()
        let root = RadialLayout(radius: 70, recorder: recorder) {
            Color.red.frame(width: 20, height: 20).layoutPriority(10).layoutValue(key: RadialWeightKey.self, value: 1.0)
            Color.green.frame(width: 20, height: 20).layoutPriority(1).layoutValue(key: RadialWeightKey.self, value: 1.0)
            Color.blue.frame(width: 20, height: 20).layoutPriority(5).layoutValue(key: RadialWeightKey.self, value: 1.0)
        }

        let host = _UIHostingView(rootView: root)
        host.frame = CGRect(x: 0, y: 0, width: 240, height: 240)
        host.renderNow()

        guard let container = host.subviews.first else {
            XCTFail("Expected rendered layout container")
            return
        }
        XCTAssertEqual(container.subviews.count, 3)

        // Subview 0 has priority 10 -> placed at slot 0 (angle 0 -> +x, midY).
        // Subview 2 has priority 5  -> placed at slot 1 (angle 120 deg).
        // Subview 1 has priority 1  -> placed at slot 2 (angle 240 deg).
        let f0 = container.subviews[0].frame
        let f1 = container.subviews[1].frame
        let f2 = container.subviews[2].frame

        XCTAssertEqual(f0.size.width, 20, accuracy: 0.5)
        XCTAssertEqual(f0.size.height, 20, accuracy: 0.5)
        XCTAssertGreaterThan(f0.midX, container.bounds.midX)
        XCTAssertEqual(f0.midY, container.bounds.midY, accuracy: 1.0)
        // Slot 1 (angle 120 deg) has sin > 0 -> midY > center.y; slot 2 (240 deg) has sin < 0 -> midY < center.y.
        XCTAssertGreaterThan(f2.midY, container.bounds.midY)
        XCTAssertLessThan(f1.midY, container.bounds.midY)
    }

    func testCustomFlowLayoutWrapsLinesAndHonorsSpacing() {
        let root = FlowLayout(spacing: 10) {
            Color.red.frame(width: 60, height: 24)
            Color.green.frame(width: 60, height: 24)
            Color.blue.frame(width: 60, height: 24)
        }

        let host = _UIHostingView(rootView: root)
        host.frame = CGRect(x: 0, y: 0, width: 150, height: 200)
        host.renderNow()

        guard let container = host.subviews.first else {
            XCTFail("Expected rendered FlowLayout container")
            return
        }
        XCTAssertEqual(container.subviews.count, 3)
        let f0 = container.subviews[0].frame
        let f1 = container.subviews[1].frame
        let f2 = container.subviews[2].frame

        // First two items fit on row 1 (60 + 10 + 60 = 130 <= 150); third wraps to row 2.
        XCTAssertEqual(f0.origin.x, 0, accuracy: 0.5)
        XCTAssertEqual(f0.origin.y, 0, accuracy: 0.5)
        XCTAssertEqual(f1.origin.x, 70, accuracy: 0.5)
        XCTAssertEqual(f1.origin.y, 0, accuracy: 0.5)
        XCTAssertEqual(f2.origin.x, 0, accuracy: 0.5)
        XCTAssertEqual(f2.origin.y, 34, accuracy: 0.5)
    }

    func testEdgeProposedViewSizesProduceFiniteNonNaNFrames() {
        let recorded = EdgeProbeLayout.Box<[CGSize]>([])
        let root = EdgeProbeLayout(
            probeProposals: [.zero, .unspecified, .infinity, ProposedViewSize(width: 80, height: nil)],
            recordedSizes: recorded
        ) {
            Color.red
            Color.blue.frame(width: 32, height: 18)
            Text("Edge Probe")
        }

        let host = _UIHostingView(rootView: root)
        host.frame = CGRect(x: 0, y: 0, width: 200, height: 200)
        host.renderNow()

        XCTAssertEqual(recorded.value.count, 12)
        for sz in recorded.value {
            XCTAssertTrue(sz.width.isFinite && !sz.width.isNaN && sz.width >= 0, "Non-finite width: \(sz)")
            XCTAssertTrue(sz.height.isFinite && !sz.height.isNaN && sz.height >= 0, "Non-finite height: \(sz)")
        }

        guard let container = host.subviews.first else {
            XCTFail("Expected container")
            return
        }
        for child in container.subviews {
            let f = child.frame
            XCTAssertTrue(f.origin.x.isFinite && !f.origin.x.isNaN)
            XCTAssertTrue(f.origin.y.isFinite && !f.origin.y.isNaN)
            XCTAssertTrue(f.size.width.isFinite && !f.size.width.isNaN && f.size.width >= 0)
            XCTAssertTrue(f.size.height.isFinite && !f.size.height.isNaN && f.size.height >= 0)
        }
    }
}

// MARK: - CanvasRenderingTests

@MainActor
final class CanvasRenderingTests: XCTestCase {
    private func findCanvasLayer(in view: UIView) -> CALayer? {
        if case .canvas = view.layer.openPeachContent {
            return view.layer
        }
        for sub in view.subviews {
            if let found = findCanvasLayer(in: sub) {
                return found
            }
        }
        return nil
    }

    func testCanvasLiveBufferRecordsBezierDrawLayerTextImageAndClips() {
        let testImage = UIImage(openPeachRecordedShapes: [], size: CGSize(width: 32, height: 24))
        var measuredTextSize: CGSize = .zero
        var measuredBaseline: CGFloat = 0
        var resolvedImageSize: CGSize = .zero

        let root = Canvas { ctx, size in
            // 1. Cubic Bézier path fill + stroke
            var bezier = Path()
            bezier.move(to: CGPoint(x: 10, y: 10))
            bezier.addCurve(
                to: CGPoint(x: size.width - 10, y: size.height - 10),
                control1: CGPoint(x: size.width * 0.25, y: 0),
                control2: CGPoint(x: size.width * 0.75, y: size.height)
            )
            bezier.closeSubpath()
            ctx.fill(bezier, with: .color(.red))
            ctx.stroke(bezier, with: .color(.blue), style: StrokeStyle(lineWidth: 2.5, lineCap: .round, dash: [4, 2]))

            // 2. drawLayer with isolated clip + transform + opacity
            ctx.drawLayer { layerCtx in
                layerCtx.opacity = 0.65
                layerCtx.blendMode = .multiply
                layerCtx.translateBy(x: 12, y: 8)
                layerCtx.clip(to: Path(CGRect(x: 0, y: 0, width: 80, height: 60)))
                layerCtx.fill(Path(ellipseIn: CGRect(x: 4, y: 4, width: 40, height: 40)), with: .color(.green))
            }

            // 3. resolve(Text) + draw(Text)
            let resolvedText = ctx.resolve(Text("Canvas Vector").font(.system(size: 16, weight: .bold)))
            measuredTextSize = resolvedText.measure(in: CGSize(width: 200, height: 60))
            measuredBaseline = resolvedText.firstBaseline(in: CGSize(width: 200, height: 60))
            ctx.draw(resolvedText, at: CGPoint(x: 20, y: 100), anchor: .topLeading)

            // 4. resolve(Image) + draw(Image)
            let resolvedImg = ctx.resolve(Image(uiImage: testImage))
            resolvedImageSize = resolvedImg.size
            ctx.draw(resolvedImg, in: CGRect(x: 100, y: 20, width: 32, height: 24))
        }
        .frame(width: 200, height: 150)

        let host = _UIHostingView(rootView: root)
        host.frame = CGRect(x: 0, y: 0, width: 200, height: 150)
        host.renderNow()

        XCTAssertGreaterThan(measuredTextSize.width, 0)
        XCTAssertGreaterThan(measuredTextSize.height, 0)
        XCTAssertGreaterThan(measuredBaseline, 0)
        XCTAssertEqual(resolvedImageSize.width, 32, accuracy: 0.1)
        XCTAssertEqual(resolvedImageSize.height, 24, accuracy: 0.1)

        guard let canvasLayer = findCanvasLayer(in: host) else {
            XCTFail("Expected a CALayer with .canvas openPeachContent")
            return
        }
        guard case let .canvas(commands) = canvasLayer.openPeachContent else {
            XCTFail("Expected .canvas content")
            return
        }

        XCTAssertGreaterThan(commands.count, 10)
        XCTAssertTrue(commands.contains { if case .fillPath = $0 { return true }; return false })
        XCTAssertTrue(commands.contains { if case .strokePath = $0 { return true }; return false })
        XCTAssertTrue(commands.contains { if case .saveLayer = $0 { return true }; return false })
        XCTAssertTrue(commands.contains { if case .clipPath = $0 { return true }; return false })
        XCTAssertTrue(commands.contains { if case .transform = $0 { return true }; return false })
        XCTAssertTrue(commands.contains { if case .setOpacity = $0 { return true }; return false })
        XCTAssertTrue(commands.contains { if case .setBlendMode = $0 { return true }; return false })
        XCTAssertTrue(commands.contains { if case .drawText = $0 { return true }; return false })
        XCTAssertTrue(commands.contains { if case .drawImage = $0 { return true }; return false })

        // Verify OPCM wire encoding emits OP_COMMIT_VERSION_MAJOR/MINOR and OP_CONTENT_CANVAS == 5.
        let bytes = OPCommitEncoder.encode(sequence: 1, ops: [.setContent(id: 42, content: .canvas(commands))])
        XCTAssertGreaterThan(bytes.count, Int(OP_COMMIT_HEADER_SIZE))
        let major = UInt16(bytes[4]) | (UInt16(bytes[5]) << 8)
        let minor = UInt16(bytes[6]) | (UInt16(bytes[7]) << 8)
        XCTAssertEqual(major, UInt16(OP_COMMIT_VERSION_MAJOR))
        XCTAssertEqual(minor, UInt16(OP_COMMIT_VERSION_MINOR))
        // First record starts at offset 24: opcode(2) flags(2) recLen(4) layerId(4) contentKind(4)
        let b0 = UInt32(bytes[36])
        let b1 = UInt32(bytes[37]) << 8
        let b2 = UInt32(bytes[38]) << 16
        let b3 = UInt32(bytes[39]) << 24
        let contentKind = b0 | b1 | b2 | b3
        XCTAssertEqual(contentKind, UInt32(OP_CONTENT_CANVAS))
    }

    private func recordedFills(_ shading: GraphicsContext.Shading, in rect: CGRect) -> [(bounds: CGRect, rgba: [Double])] {
        let ctx = GraphicsContext(clipBoundingRect: rect)
        ctx.fill(Path(rect), with: shading)
        return ctx.recordedCommands.compactMap {
            guard case let .fillPath(path, c, _) = $0 else { return nil }
            return (path.boundingBox, [c.0, c.1, c.2, c.3])
        }
    }

    func testCanvasLinearGradientFillInterpolatesStopsAcrossThePath() {
        let rect = CGRect(x: 0, y: 0, width: 40, height: 100)
        let fills = recordedFills(
            .linearGradient(
                Gradient(colors: [
                    Color(red: 1, green: 0, blue: 0, opacity: 1), Color(red: 0, green: 0, blue: 1, opacity: 0.5),
                ]),
                startPoint: .zero,
                endPoint: CGPoint(x: 0, y: 100)
            ),
            in: rect
        )
        XCTAssertGreaterThan(fills.count, 16)
        XCTAssertEqual(fills[0].rgba[0], 1, accuracy: 0.05)
        XCTAssertEqual(fills[fills.count / 2].rgba[0], 0.5, accuracy: 0.06)
        XCTAssertEqual(fills[fills.count - 1].rgba[2], 1, accuracy: 0.05)
        XCTAssertEqual(fills[fills.count - 1].rgba[3], 0.5, accuracy: 0.05)
        // Bands tile the path exactly: no gap and no overlap that would double-composite alpha.
        XCTAssertEqual(fills[0].bounds.minY, 0, accuracy: 1e-6)
        for (a, b) in zip(fills, fills.dropFirst()) {
            XCTAssertEqual(a.bounds.maxY, b.bounds.minY, accuracy: 1e-6)
        }
        XCTAssertEqual(fills[fills.count - 1].bounds.maxY, 100, accuracy: 1e-6)
    }

    func testCanvasRadialGradientFadesOutwardAndSkipsTransparentExterior() {
        let fills = recordedFills(
            .radialGradient(
                Gradient(colors: [Color(red: 1, green: 1, blue: 1, opacity: 0.8), Color(red: 1, green: 1, blue: 1, opacity: 0)]),
                center: CGPoint(x: 50, y: 50),
                startRadius: 0,
                endRadius: 30
            ),
            in: CGRect(x: 0, y: 0, width: 100, height: 100)
        )
        XCTAssertGreaterThan(fills.count, 16)
        XCTAssertEqual(fills[0].bounds.width, 60, accuracy: 0.5)
        for (a, b) in zip(fills, fills.dropFirst()) {
            XCTAssertGreaterThan(a.bounds.width, b.bounds.width)
        }
        // Nested discs composite to the gradient's own alpha at the center.
        let centerAlpha = 1 - fills.reduce(1.0) { $0 * (1 - $1.rgba[3]) }
        XCTAssertEqual(centerAlpha, 0.8, accuracy: 0.02)
    }

    func testDragGestureReportsPressMoveAndRelease() {
        var changes: [DragGesture.Value] = []
        var ends: [DragGesture.Value] = []
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 200, height: 200))
        let host = _UIHostingView(rootView: Color.blue.gesture(
            DragGesture(minimumDistance: 0).onChanged { changes.append($0) }.onEnded { ends.append($0) }
        ).ignoresSafeArea())
        host.frame = window.bounds
        window.addSubview(host)
        window.makeKeyAndVisible()
        host.renderNow()

        XCTAssertEqual(op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 40, 60, 1.0, 7), 1)
        XCTAssertEqual(changes.count, 1, "minimumDistance 0 reports the press on touch-down")
        XCTAssertEqual(changes[0].startLocation, CGPoint(x: 40, y: 60))
        host.renderNow()
        XCTAssertEqual(op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 70, 100, 1.1, 7), 1)
        XCTAssertEqual(changes.last?.translation, CGSize(width: 30, height: 40))
        XCTAssertTrue(ends.isEmpty)
        XCTAssertEqual(op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 70, 100, 1.2, 7), 1)
        XCTAssertEqual(ends.count, 1)

        XCTAssertEqual(op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 10, 10, 2.0, 8), 1)
        XCTAssertEqual(changes.last?.startLocation, CGPoint(x: 10, y: 10), "recognizer re-arms for the next touch")
        XCTAssertEqual(op_dispatch_touch(UInt32(OP_TOUCH_PHASE_CANCELLED), 10, 10, 2.1, 8), 1)
        XCTAssertEqual(ends.count, 1, "a cancelled touch does not end the gesture")
    }

    func testDragGestureWaitsForMinimumDistance() {
        var changes = 0
        var ends = 0
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 200, height: 200))
        let host = _UIHostingView(rootView: Color.blue.gesture(
            DragGesture(minimumDistance: 20).onChanged { _ in changes += 1 }.onEnded { _ in ends += 1 }
        ).ignoresSafeArea())
        host.frame = window.bounds
        window.addSubview(host)
        window.makeKeyAndVisible()
        host.renderNow()

        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 50, 50, 1.0, 9)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 60, 50, 1.1, 9)
        XCTAssertEqual(changes, 0)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 60, 50, 1.2, 9)
        XCTAssertEqual(ends, 0, "a tap below the minimum distance is not a drag")
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 50, 50, 2.0, 10)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 50, 75, 2.1, 10)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 50, 75, 2.2, 10)
        XCTAssertEqual(changes, 1)
        XCTAssertEqual(ends, 1)
    }

    func testCanvasDrawLayerAndClipToLayerIsolation() {
        var outerOpacityAfter: Double = -1
        var outerTransformAfter: CGAffineTransform = .identity
        var outerBlendAfter: GraphicsContext.BlendMode = .xor
        var recordedCommands: [OPCommitVectorCommand] = []

        var ctx = GraphicsContext(clipBoundingRect: CGRect(x: 0, y: 0, width: 100, height: 100))
        ctx.opacity = 0.9
        ctx.blendMode = .normal
        ctx.translateBy(x: 5, y: 5)

        ctx.drawLayer { inner in
            inner.opacity = 0.25
            inner.blendMode = .screen
            inner.translateBy(x: 40, y: 40)
            inner.clipToLayer(opacity: 0.5) { nested in
                nested.scaleBy(x: 2, y: 2)
                nested.fill(Path(CGRect(x: 0, y: 0, width: 10, height: 10)), with: .color(.red))
            }
            XCTAssertEqual(inner.opacity, 0.25, accuracy: 1e-6)
            XCTAssertEqual(inner.transform.tx, 45, accuracy: 1e-6)
        }

        outerOpacityAfter = ctx.opacity
        outerTransformAfter = ctx.transform
        outerBlendAfter = ctx.blendMode
        recordedCommands = ctx.recordedCommands

        XCTAssertEqual(outerOpacityAfter, 0.9, accuracy: 1e-6)
        XCTAssertEqual(outerTransformAfter.tx, 5, accuracy: 1e-6)
        XCTAssertEqual(outerTransformAfter.ty, 5, accuracy: 1e-6)
        XCTAssertEqual(outerBlendAfter, .normal)

        // Balanced save/saveLayer vs restore counts.
        let saveCount = recordedCommands.filter {
            switch $0 {
            case .save, .saveLayer: return true
            default: return false
            }
        }.count
        let restoreCount = recordedCommands.filter {
            if case .restore = $0 { return true }
            return false
        }.count
        XCTAssertEqual(saveCount, restoreCount)
        XCTAssertGreaterThanOrEqual(saveCount, 3)
    }

    func testCanvasEdgeCasesEmptyPathsZeroSizeAndNonFiniteInputs() {
        // 1. Empty paths, zero-width stroke, non-finite transforms
        var ctx = GraphicsContext(clipBoundingRect: .zero)
        ctx.translateBy(x: .nan, y: .infinity)
        ctx.scaleBy(x: .nan, y: -.infinity)
        ctx.rotate(by: .radians(.nan))
        ctx.fill(Path(), with: .color(.red))
        ctx.stroke(Path(CGRect(x: 0, y: 0, width: 10, height: 10)), with: .color(.blue), lineWidth: 0)
        ctx.draw(Text(""), in: CGRect(x: 0, y: 0, width: 10, height: 10))
        ctx.draw(GraphicsContext.ResolvedImage(size: .zero), in: .zero)
        XCTAssertEqual(ctx.drawCommandCount, 0)
        XCTAssertTrue(ctx.transform.tx.isFinite && ctx.transform.ty.isFinite)

        // 2. Zero-size Canvas bounds in hosting view
        let zeroRoot = Canvas { c, sz in
            XCTAssertEqual(sz.width, 0, accuracy: 1e-6)
            XCTAssertEqual(sz.height, 0, accuracy: 1e-6)
            c.clipToLayer(opacity: 0.5) { nested in
                nested.fill(Path(), with: .color(.red))
            }
        }
        .frame(width: 0, height: 0)

        let host = _UIHostingView(rootView: zeroRoot)
        host.frame = CGRect(x: 0, y: 0, width: 100, height: 100)
        host.renderNow()
        XCTAssertNotNil(host.subviews.first)
        let frame = host.subviews.first!.frame
        XCTAssertTrue(frame.origin.x.isFinite && frame.origin.y.isFinite)
        XCTAssertEqual(frame.size.width, 0, accuracy: 1e-6)
        XCTAssertEqual(frame.size.height, 0, accuracy: 1e-6)
    }

    func testLiquidGlassAndSymbolAPIStubsCompileAndRender() {
        let regularGlass = Glass.regular.tint(.blue).interactive()
        XCTAssertEqual(regularGlass.variant, .regular)
        XCTAssertEqual(regularGlass.tintColor, .blue)
        XCTAssertTrue(regularGlass.isInteractive)

        let clearGlass = Glass.clear.interactive(false)
        XCTAssertEqual(clearGlass.variant, .clear)
        XCTAssertFalse(clearGlass.isInteractive)

        let view = GlassEffectContainer(spacing: 12) {
            VStack(spacing: 8) {
                Text("Liquid Glass")
                    .glassEffect()
                    .glassEffect(.regular.tint(.cyan), in: Capsule())
                    .glassEffect(.clear, in: RoundedRectangle(cornerRadius: 16))
                Button("Glass Action") {}
                    .buttonStyle(.glass)
                Button("Glass Prominent") {}
                    .buttonStyle(.glassProminent)
                Image(systemName: "cloud.rain.fill")
                    .symbolRenderingMode(.multicolor)
                    .foregroundStyle(Color.white, Color.blue)
                Image(systemName: "sun.max.fill")
                    .symbolRenderingMode(.palette)
                    .foregroundStyle(Color.yellow, Color.orange, Color.red)
            }
        }

        let host = _UIHostingView(rootView: view)
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        host.renderNow()
        XCTAssertFalse(host.subviews.isEmpty)
    }

    func testLiquidGlassMaterialsAndBlurEmitBackdropWireFields() {
        func collectLayers(_ view: UIView) -> [CALayer] {
            var result: [CALayer] = [view.layer]
            for sub in view.subviews {
                result.append(contentsOf: collectLayers(sub))
            }
            return result
        }

        let view = GlassEffectContainer(spacing: 12) {
            VStack(spacing: 10) {
                Group {
                    Text("Regular Glass")
                        .padding(12)
                        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                    Text("Clear Pill")
                        .padding(10)
                        .glassEffect(.clear, in: Capsule())
                    Text("Tinted Glass")
                        .padding(10)
                        .glassEffect(.regular.tint(.blue), in: Capsule())
                    Text("Identity Glass")
                        .glassEffect(.identity)
                }
                Group {
                    Text("UltraThin")
                        .padding(8)
                        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    Text("Thin")
                        .padding(8)
                        .background(.thinMaterial)
                    Text("Regular")
                        .padding(8)
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
                    Text("Thick")
                        .padding(8)
                        .background(.thickMaterial)
                    Text("UltraThick")
                        .padding(8)
                        .background(.ultraThickMaterial)
                    Text("Bar")
                        .padding(8)
                        .background(.bar)
                    Text("Blurred")
                        .blur(radius: 14)
                }
            }
        }

        let host = _UIHostingView(rootView: view)
        host.frame = CGRect(x: 0, y: 0, width: 360, height: 700)
        host.renderNow()

        let layers = collectLayers(host)
        let glassLayers = layers.filter { $0.glassSpecularOpacity > 0 }
        let materialLayers = layers.filter { $0.backdropBlurSigma > 0 && $0.glassSpecularOpacity == 0 && $0.backdropTint != nil }
        let blurOnlyLayers = layers.filter { abs(Double($0.backdropBlurSigma) - 14.0) < 1e-4 && $0.glassSpecularOpacity == 0 }

        XCTAssertGreaterThanOrEqual(glassLayers.count, 3, "Expected .regular, .clear, and tinted .glassEffect layers")
        let hasRegularGlass = glassLayers.contains { layer in
            abs(Double(layer.backdropBlurSigma) - 16.5) < 1e-4 && abs(Double(layer.glassSpecularOpacity) - 0.42) < 1e-4
        }
        let hasClearGlass = glassLayers.contains { layer in
            abs(Double(layer.backdropBlurSigma) - 0.5) < 1e-4 && abs(Double(layer.glassSpecularOpacity) - 0.30) < 1e-4
        }
        XCTAssertTrue(hasRegularGlass)
        XCTAssertTrue(hasClearGlass)
        XCTAssertGreaterThanOrEqual(materialLayers.count, 6, "Expected all 6 Material styles to emit backdrop blur + tint")
        let sigmas = materialLayers.map { Int($0.backdropBlurSigma.rounded()) }
        let materialSigmas = Set(sigmas)
        // Regular, thick and ultra thick share a blur.
        XCTAssertGreaterThanOrEqual(sigmas.filter { $0 == 30 }.count, 3)
        for expectedSigma in [12, 22, 28, 30] {
            XCTAssertTrue(materialSigmas.contains(expectedSigma), "Missing Material sigma \(expectedSigma)")
        }
        XCTAssertGreaterThanOrEqual(blurOnlyLayers.count, 1, "Expected .blur(radius: 14) to emit backdropBlurSigma = 14")
    }
}
