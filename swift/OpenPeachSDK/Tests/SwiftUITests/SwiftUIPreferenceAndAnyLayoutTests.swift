import CoreGraphics
import Foundation
import XCTest
@testable import QuartzCore
@testable import SwiftUI
@testable import UIKit

// MARK: - Preference Keys for Testing

private struct SumPreferenceKey: PreferenceKey {
    static let defaultValue: Int = 0
    static func reduce(value: inout Int, nextValue: () -> Int) {
        value += nextValue()
    }
}

private struct OrderPreferenceKey: PreferenceKey {
    static let defaultValue: [String] = []
    static func reduce(value: inout [String], nextValue: () -> [String]) {
        value.append(contentsOf: nextValue())
    }
}

private struct BoundsDictKey: PreferenceKey {
    static let defaultValue: [String: Anchor<CGRect>] = [:]
    static func reduce(value: inout [String: Anchor<CGRect>], nextValue: () -> [String: Anchor<CGRect>]) {
        value.merge(nextValue(), uniquingKeysWith: { _, rhs in rhs })
    }
}

private struct CenterDictKey: PreferenceKey {
    static let defaultValue: [String: Anchor<CGPoint>] = [:]
    static func reduce(value: inout [String: Anchor<CGPoint>], nextValue: () -> [String: Anchor<CGPoint>]) {
        value.merge(nextValue(), uniquingKeysWith: { _, rhs in rhs })
    }
}

// MARK: - Custom Layouts with Distinct Cache Types

private final class LayoutLifecycleTracker {
    var makeCountA = 0
    var updateCountA = 0
    var makeCountB = 0
    var updateCountB = 0
}

private struct CustomCacheA {
    var tag: String
    var updates: Int
}

private struct CustomCacheB {
    var multiplier: CGFloat
    var updates: Int
}

private struct CustomLayoutA: Layout {
    let tracker: LayoutLifecycleTracker

    func makeCache(subviews: Subviews) -> CustomCacheA {
        tracker.makeCountA += 1
        return CustomCacheA(tag: "A:\(subviews.count)", updates: 0)
    }

    func updateCache(_ cache: inout CustomCacheA, subviews: Subviews) {
        tracker.updateCountA += 1
        cache.updates += 1
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout CustomCacheA) -> CGSize {
        _ = (proposal, cache)
        return CGSize(width: CGFloat(subviews.count) * 50, height: 40)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout CustomCacheA) {
        _ = (proposal, cache)
        for (i, sub) in subviews.enumerated() {
            sub.place(
                at: CGPoint(x: bounds.minX + CGFloat(i) * 50, y: bounds.minY),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: 50, height: 40)
            )
        }
    }
}

private struct CustomLayoutB: Layout {
    let tracker: LayoutLifecycleTracker

    func makeCache(subviews: Subviews) -> CustomCacheB {
        tracker.makeCountB += 1
        return CustomCacheB(multiplier: 2.0, updates: 0)
    }

    func updateCache(_ cache: inout CustomCacheB, subviews: Subviews) {
        tracker.updateCountB += 1
        cache.updates += 1
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout CustomCacheB) -> CGSize {
        _ = (proposal, cache)
        return CGSize(width: 60, height: CGFloat(subviews.count) * 35)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout CustomCacheB) {
        _ = (proposal, cache)
        for (i, sub) in subviews.enumerated() {
            sub.place(
                at: CGPoint(x: bounds.minX, y: bounds.minY + CGFloat(i) * 35),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: 60, height: 35)
            )
        }
    }
}

// MARK: - SwiftUIPreferenceAndAnyLayoutTests

@MainActor
final class SwiftUIPreferenceAndAnyLayoutTests: XCTestCase {
    func testPreferenceKeyBottomUpReductionTransformAndOnPreferenceChangeDeduplication() {
        final class Model {
            var thirdValue: Int = 30
            var receivedSums: [Int] = []
            var receivedOrder: [[String]] = []
        }

        struct PrefTreeView: View {
            let model: Model

            var body: some View {
                VStack {
                    Text("A")
                        .preference(key: SumPreferenceKey.self, value: 10)
                        .preference(key: OrderPreferenceKey.self, value: ["A"])
                    Text("B")
                        .preference(key: SumPreferenceKey.self, value: 20)
                        .preference(key: OrderPreferenceKey.self, value: ["B"])
                    Text("C")
                        .preference(key: SumPreferenceKey.self, value: model.thirdValue)
                        .preference(key: OrderPreferenceKey.self, value: ["C"])
                }
                .transformPreference(SumPreferenceKey.self) { $0 += 5 }
                .onPreferenceChange(SumPreferenceKey.self) { sum in
                    model.receivedSums.append(sum)
                }
                .onPreferenceChange(OrderPreferenceKey.self) { order in
                    model.receivedOrder.append(order)
                }
            }
        }

        let model = Model()
        let host = _UIHostingView(rootView: PrefTreeView(model: model))
        host.frame = CGRect(x: 0, y: 0, width: 300, height: 200)
        host.renderNow()

        // 10 + 20 + 30 + 5 = 65
        XCTAssertEqual(model.receivedSums, [65])
        XCTAssertEqual(model.receivedOrder, [["A", "B", "C"]])

        // Re-render without changing values -> onPreferenceChange must NOT fire again
        host.renderNow()
        XCTAssertEqual(model.receivedSums, [65])
        XCTAssertEqual(model.receivedOrder, [["A", "B", "C"]])

        // Mutate thirdValue -> 10 + 20 + 100 + 5 = 135 -> fires once with 135
        model.thirdValue = 100
        host.renderNow()
        XCTAssertEqual(model.receivedSums, [65, 135])
        XCTAssertEqual(model.receivedOrder, [["A", "B", "C"]])
    }

    func testAnchorPreferenceTransformAnchorAndOverlayBackgroundPreferenceValue() {
        final class Capture {
            var resolvedBounds: [String: CGRect] = [:]
            var resolvedCenters: [String: CGPoint] = [:]
            var backgroundCalled = false
        }

        struct AnchorHostView: View {
            let capture: Capture

            var body: some View {
                HStack(alignment: .top, spacing: 10) {
                    Color.red
                        .frame(width: 50, height: 30)
                        .anchorPreference(key: BoundsDictKey.self, value: .bounds) { ["first": $0] }
                        .transformAnchorPreference(key: CenterDictKey.self, value: .center) { dict, anchor in
                            dict["first"] = anchor
                        }
                    Color.blue
                        .frame(width: 70, height: 40)
                        .anchorPreference(key: BoundsDictKey.self, value: .bounds) { ["second": $0] }
                        .transformAnchorPreference(key: CenterDictKey.self, value: .center) { dict, anchor in
                            dict["second"] = anchor
                        }
                }
                .backgroundPreferenceValue(BoundsDictKey.self) { anchors in
                    _makeGeometryReader { proxy in
                        let _ = {
                            capture.backgroundCalled = true
                            for (k, a) in anchors {
                                capture.resolvedBounds[k] = proxy[a]
                            }
                        }()
                        Color.clear
                    }
                }
                .overlayPreferenceValue(CenterDictKey.self) { anchors in
                    _makeGeometryReader { proxy in
                        let _ = {
                            for (k, a) in anchors {
                                capture.resolvedCenters[k] = proxy[a]
                            }
                        }()
                        Color.clear
                    }
                }
            }
        }

        let capture = Capture()
        let host = _UIHostingView(rootView: AnchorHostView(capture: capture))
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 200)
        host.renderNow()

        XCTAssertTrue(capture.backgroundCalled)

        guard let firstRect = capture.resolvedBounds["first"],
              let secondRect = capture.resolvedBounds["second"]
        else {
            XCTFail("Expected both anchor bounds to be resolved")
            return
        }

        XCTAssertEqual(firstRect.origin.x, 0, accuracy: 0.5)
        XCTAssertEqual(firstRect.origin.y, 0, accuracy: 0.5)
        XCTAssertEqual(firstRect.size.width, 50, accuracy: 0.5)
        XCTAssertEqual(firstRect.size.height, 30, accuracy: 0.5)

        // Second child is offset by 50 (first width) + 10 (HStack spacing) = 60
        XCTAssertEqual(secondRect.origin.x, 60, accuracy: 0.5)
        XCTAssertEqual(secondRect.origin.y, 0, accuracy: 0.5)
        XCTAssertEqual(secondRect.size.width, 70, accuracy: 0.5)
        XCTAssertEqual(secondRect.size.height, 40, accuracy: 0.5)

        guard let firstCenter = capture.resolvedCenters["first"],
              let secondCenter = capture.resolvedCenters["second"]
        else {
            XCTFail("Expected both anchor centers to be resolved")
            return
        }
        XCTAssertEqual(firstCenter.x, 25, accuracy: 0.5)
        XCTAssertEqual(firstCenter.y, 15, accuracy: 0.5)
        XCTAssertEqual(secondCenter.x, 95, accuracy: 0.5)
        XCTAssertEqual(secondCenter.y, 20, accuracy: 0.5)
    }

    func testAnyLayoutSwitchesBetweenVStackLayoutAndHStackLayoutWithRealTwoPassLayout() {
        final class Model {
            var isHorizontal = false
        }

        struct SwitchingLayoutView: View {
            let model: Model

            var body: some View {
                let layout = model.isHorizontal
                    ? AnyLayout(HStackLayout(alignment: .center, spacing: 12))
                    : AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
                layout {
                    Color.red.frame(width: 80, height: 30)
                    Color.blue.frame(width: 60, height: 40)
                }
            }
        }

        let model = Model()
        let host = _UIHostingView(rootView: SwitchingLayoutView(model: model))
        host.frame = CGRect(x: 0, y: 0, width: 300, height: 200)
        host.renderNow()

        guard let layoutContainer = host.subviews.first else {
            XCTFail("Missing rendered layout container")
            return
        }
        // VStackLayout(leading, spacing: 8): width = max(80, 60) = 80, height = 30 + 8 + 40 = 78
        XCTAssertEqual(layoutContainer.frame.size.width, 80, accuracy: 0.5)
        XCTAssertEqual(layoutContainer.frame.size.height, 78, accuracy: 0.5)
        XCTAssertEqual(layoutContainer.subviews.count, 2)
        XCTAssertEqual(layoutContainer.subviews[0].frame, CGRect(x: 0, y: 0, width: 80, height: 30))
        XCTAssertEqual(layoutContainer.subviews[1].frame, CGRect(x: 0, y: 38, width: 60, height: 40))

        // Switch dynamically to HStackLayout(center, spacing: 12)
        model.isHorizontal = true
        host.renderNow()

        // width = 80 + 12 + 60 = 152, height = max(30, 40) = 40
        XCTAssertEqual(layoutContainer.frame.size.width, 152, accuracy: 0.5)
        XCTAssertEqual(layoutContainer.frame.size.height, 40, accuracy: 0.5)
        XCTAssertEqual(layoutContainer.subviews.count, 2)
        XCTAssertEqual(layoutContainer.subviews[0].frame, CGRect(x: 0, y: 5, width: 80, height: 30))
        XCTAssertEqual(layoutContainer.subviews[1].frame, CGRect(x: 92, y: 0, width: 60, height: 40))
    }

    func testAnyLayoutCustomLayoutCacheReuseAndTypeSwitchSafety() {
        final class Model {
            var useB = false
        }

        let tracker = LayoutLifecycleTracker()

        struct DynamicCustomLayoutView: View {
            let model: Model
            let tracker: LayoutLifecycleTracker

            var body: some View {
                let layout = model.useB
                    ? AnyLayout(CustomLayoutB(tracker: tracker))
                    : AnyLayout(CustomLayoutA(tracker: tracker))
                layout {
                    Text("One")
                    Text("Two")
                    Text("Three")
                }
            }
        }

        let model = Model()
        let host = _UIHostingView(rootView: DynamicCustomLayoutView(model: model, tracker: tracker))
        host.frame = CGRect(x: 0, y: 0, width: 300, height: 200)

        // Render 1 (Layout A): makeCacheA called once
        host.renderNow()
        XCTAssertEqual(tracker.makeCountA, 1)
        XCTAssertEqual(tracker.updateCountA, 0)
        XCTAssertEqual(host.subviews.first?.frame.size, CGSize(width: 150, height: 40))

        // Render 2 (still Layout A): updateCacheA called, NOT makeCacheA
        host.renderNow()
        XCTAssertEqual(tracker.makeCountA, 1)
        XCTAssertEqual(tracker.updateCountA, 1)

        // Render 3 (switch to Layout B with incompatible Cache type): safely recreates CacheB
        model.useB = true
        host.renderNow()
        XCTAssertEqual(tracker.makeCountB, 1)
        XCTAssertEqual(tracker.updateCountB, 0)
        XCTAssertEqual(host.subviews.first?.frame.size, CGSize(width: 60, height: 105))

        // Render 4 (still Layout B): updateCacheB called
        host.renderNow()
        XCTAssertEqual(tracker.makeCountB, 1)
        XCTAssertEqual(tracker.updateCountB, 1)
    }
}
