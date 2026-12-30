import Combine
import CoreGraphics
import Foundation
import OpenPeachObservation
import QuartzCore
@testable import SwiftUI
import UIKit
import XCTest

// MARK: - Test Models & Views

@Observable
private final class DualCounterModel {
    var propertyA: Int
    var propertyB: Int

    init(propertyA: Int = 1, propertyB: Int = 100) {
        self.propertyA = propertyA
        self.propertyB = propertyB
    }
}

@Observable
private final class NestedCounterModel {
    var parentCounter: Int = 0
    var outerCounter: Int = 0
    var siblingCounter: Int = 0
}

@Observable
private final class BranchToggleModel {
    var showBranch: Bool = true
    var counter: Int = 0
}

@Observable
private final class SingleCounterModel {
    var count: Int = 0
}

@MainActor
private final class EvalCounter {
    var count: Int = 0
}

private struct ObserverViewA: View {
    let model: DualCounterModel
    let counter: EvalCounter

    var body: some View {
        counter.count += 1
        return Text("A: \(model.propertyA)")
    }
}

private struct ObserverViewB: View {
    let model: DualCounterModel
    let counter: EvalCounter

    var body: some View {
        counter.count += 1
        return Text("B: \(model.propertyB)")
    }
}

private struct DualObserverRootView: View {
    let model: DualCounterModel
    let counterA: EvalCounter
    let counterB: EvalCounter

    var body: some View {
        VStack(spacing: 8) {
            ObserverViewA(model: model, counter: counterA)
            ObserverViewB(model: model, counter: counterB)
        }
    }
}

private final class VisibilityController: ObservableObject {
    @Published var showChild: Bool = true
}

private struct ConditionalObservableRoot: View {
    @ObservedObject var controller: VisibilityController
    let model: DualCounterModel
    let childCounter: EvalCounter

    var body: some View {
        VStack {
            Text("Header")
            if controller.showChild {
                ObserverViewA(model: model, counter: childCounter)
            }
        }
    }
}

// MARK: - Helpers

@MainActor
private func collectLabels(in view: UIView) -> [UILabel] {
    var result: [UILabel] = []
    if let label = view as? UILabel {
        result.append(label)
    }
    for sub in view.subviews {
        result.append(contentsOf: collectLabels(in: sub))
    }
    return result
}

// MARK: - ObservationTrackingTests

@MainActor
final class ObservationTrackingTests: XCTestCase {

    override func setUp() {
        super.setUp()
        CATransaction.flush()
    }

    func testObservablePerPropertySubtreeInvalidation() {
        let model = DualCounterModel(propertyA: 1, propertyB: 100)
        let counterA = EvalCounter()
        let counterB = EvalCounter()

        let host = _UIHostingView(
            rootView: DualObserverRootView(model: model, counterA: counterA, counterB: counterB)
        )
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        host.renderNow(flush: true)

        XCTAssertEqual(counterA.count, 1, "Initial render must evaluate View 1 once")
        XCTAssertEqual(counterB.count, 1, "Initial render must evaluate View 2 once")

        let initialLabels = collectLabels(in: host)
        XCTAssertEqual(initialLabels.compactMap(\.text), ["A: 1", "B: 100"])
        let labelBInitial = initialLabels[1]

        // Happy path: Mutate property A; View 1 re-evaluates 1 time, View 2 re-evaluates 0 times.
        model.propertyA = 2
        host.layoutIfNeeded()

        XCTAssertEqual(counterA.count, 2, "Mutating property A must re-evaluate View 1 exactly 1 time")
        XCTAssertEqual(counterB.count, 1, "Mutating property A must re-evaluate View 2 0 times")

        let afterALabels = collectLabels(in: host)
        XCTAssertEqual(afterALabels.compactMap(\.text), ["A: 2", "B: 100"])
        XCTAssertTrue(afterALabels[1] === labelBInitial, "Skipped View 2 UILabel instance must remain mounted and reused")
        XCTAssertEqual(host.lastReconciliationMetrics.recreatedLayerCount, 0)

        // Mutate property B next; View 2's observation token must still be armed while View 1 stays skipped.
        model.propertyB = 200
        host.layoutIfNeeded()

        XCTAssertEqual(counterA.count, 2, "Mutating property B must re-evaluate View 1 0 times")
        XCTAssertEqual(counterB.count, 2, "Mutating property B must re-evaluate View 2 exactly 1 time")
        XCTAssertEqual(collectLabels(in: host).compactMap(\.text), ["A: 2", "B: 200"])
    }

    func testClosuresCalledWhileDrawingAreObserved() {
        struct Rows: View {
            let model: DualCounterModel
            var body: some View {
                VStack {
                    ForEach([1, 2], id: \.self) { row in
                        if row == 1 { Text("A: \(model.propertyA)") } else { Text("row") }
                    }
                    GeometryReader { _ in Text("B: \(model.propertyB)") }
                }
            }
        }
        let model = DualCounterModel(propertyA: 1, propertyB: 100)
        let host = _UIHostingView(rootView: Rows(model: model))
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        host.renderNow(flush: true)
        for expected in [("A: 2", "B: 100"), ("A: 2", "B: 200"), ("A: 3", "B: 200")] {
            if expected.0 != "A: \(model.propertyA)" { model.propertyA += 1 } else { model.propertyB += 100 }
            host.layoutIfNeeded()
            XCTAssertEqual(collectLabels(in: host).compactMap(\.text), [expected.0, "row", expected.1])
        }
    }

    func testObservableUnmountCleansUpDanglingObservers() {
        let model = DualCounterModel(propertyA: 10, propertyB: 20)
        let controller = VisibilityController()
        let childCounter = EvalCounter()

        let host = _UIHostingView(
            rootView: ConditionalObservableRoot(
                controller: controller,
                model: model,
                childCounter: childCounter
            )
        )
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        host.renderNow(flush: true)

        XCTAssertEqual(childCounter.count, 1)
        XCTAssertEqual(collectLabels(in: host).compactMap(\.text), ["Header", "A: 10"])

        // Confirm live tracking works before unmount
        model.propertyA = 11
        host.layoutIfNeeded()
        XCTAssertEqual(childCounter.count, 2)
        XCTAssertEqual(collectLabels(in: host).compactMap(\.text), ["Header", "A: 11"])

        // Unmount child observer
        controller.showChild = false
        host.layoutIfNeeded()

        XCTAssertGreaterThanOrEqual(
            host.lastReconciliationMetrics.cancelledObservationCount,
            1,
            "Unmounting an observing view must cancel its Observation token"
        )
        XCTAssertEqual(collectLabels(in: host).compactMap(\.text), ["Header"])

        let rendersAfterUnmount = host.renderCount
        let evalsAfterUnmount = childCounter.count

        // Failure/Edge path: Mutate @Observable property after unmount -> 0 dangling callbacks or re-renders.
        model.propertyA = 999
        model.propertyA = 1000
        host.layoutIfNeeded()

        XCTAssertEqual(
            host.renderCount,
            rendersAfterUnmount,
            "Mutating @Observable property after view unmount must trigger 0 re-renders"
        )
        XCTAssertEqual(
            childCounter.count,
            evalsAfterUnmount,
            "Unmounted view body must evaluate 0 times after post-unmount mutations"
        )
    }

    func testCancellableObservationTokenDropsPostCancelMutations() {
        let model = DualCounterModel(propertyA: 5, propertyB: 50)
        let callbackCounter = EvalCounter()

        let token = OpenPeachObservationToken {
            MainActor.assumeIsolated {
                callbackCounter.count += 1
            }
        }
        let readVal = withCancellableObservationTracking(token: token) {
            model.propertyA
        }
        XCTAssertEqual(readVal, 5)

        token.cancel()
        XCTAssertTrue(token.cancelled)

        model.propertyA = 6
        XCTAssertEqual(callbackCounter.count, 0, "Cancelled observation token must not fire on subsequent mutation")
    }

    func testIncrementalObservablePreservesNestedSubtreesAndRepresentablesAcrossMultipleTicks() {
        typealias NestedModel = NestedCounterModel

        @MainActor
        final class RepTracker {
            var makeCount = 0
            var updateCount = 0
            var dismantleCount = 0
            weak var lastView: UIView?
        }

        struct TrackedRep: UIViewRepresentable {
            final class Coordinator {
                let tracker: RepTracker
                init(tracker: RepTracker) { self.tracker = tracker }
            }
            let tracker: RepTracker
            let tag: Int

            func makeCoordinator() -> Coordinator { Coordinator(tracker: tracker) }

            func makeUIView(context: Context) -> UIView {
                tracker.makeCount += 1
                let v = UIView(frame: CGRect(x: 0, y: 0, width: 20, height: 20))
                v.tag = tag
                tracker.lastView = v
                return v
            }

            func updateUIView(_ uiView: UIView, context: Context) {
                tracker.updateCount += 1
            }

            func sizeThatFits(_ proposal: ProposedViewSize, uiView: UIView, context: Context) -> CGSize? {
                CGSize(width: 20, height: 20)
            }

            static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
                coordinator.tracker.dismantleCount += 1
            }
        }

        struct StaticLeafView: View {
            let tracker: RepTracker
            let evalCounter: EvalCounter
            var body: some View {
                evalCounter.count += 1
                return HStack {
                    Text("StaticLeaf")
                    TrackedRep(tracker: tracker, tag: 701)
                }
            }
        }

        struct NestedChildView: View {
            let model: NestedModel
            var body: some View {
                Text("Nested: \(model.parentCounter)")
            }
        }

        struct NestedParentView: View {
            let model: NestedModel
            let tracker: RepTracker
            let staticEval: EvalCounter
            let parentEval: EvalCounter
            var body: some View {
                parentEval.count += 1
                return VStack {
                    StaticLeafView(tracker: tracker, evalCounter: staticEval)
                    NestedChildView(model: model)
                }
            }
        }

        struct OuterCounterView: View {
            let model: NestedModel
            var body: some View {
                Text("Outer: \(model.outerCounter)")
            }
        }

        struct SiblingRepView: View {
            let model: NestedModel
            let tracker: RepTracker
            var body: some View {
                HStack {
                    Text("Sibling: \(model.siblingCounter)")
                    TrackedRep(tracker: tracker, tag: 702)
                }
            }
        }

        struct NestedRootView: View {
            let model: NestedModel
            let nestedRepTracker: RepTracker
            let siblingRepTracker: RepTracker
            let staticEval: EvalCounter
            let parentEval: EvalCounter
            var body: some View {
                VStack {
                    OuterCounterView(model: model)
                    NestedParentView(
                        model: model,
                        tracker: nestedRepTracker,
                        staticEval: staticEval,
                        parentEval: parentEval
                    )
                    SiblingRepView(model: model, tracker: siblingRepTracker)
                }
            }
        }

        let model = NestedModel()
        let nestedTracker = RepTracker()
        let siblingTracker = RepTracker()
        let staticEval = EvalCounter()
        let parentEval = EvalCounter()

        let host = _UIHostingView(
            rootView: NestedRootView(
                model: model,
                nestedRepTracker: nestedTracker,
                siblingRepTracker: siblingTracker,
                staticEval: staticEval,
                parentEval: parentEval
            )
        )
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 300)
        host.renderNow(flush: true)

        guard let initialStaticLabel = collectLabels(in: host).first(where: { $0.text == "StaticLeaf" }),
              let initialNestedRepView = nestedTracker.lastView,
              let initialSiblingRepView = siblingTracker.lastView
        else {
            XCTFail("Expected initial views to be mounted")
            return
        }
        let initialMountedCount = host._reconciler.mountedNodeCount
        XCTAssertEqual(nestedTracker.makeCount, 1)
        XCTAssertEqual(siblingTracker.makeCount, 1)
        XCTAssertEqual(nestedTracker.dismantleCount, 0)
        XCTAssertEqual(siblingTracker.dismantleCount, 0)

        // Tick 1: Dirty NestedChildView -> NestedParentView misses cache, StaticLeafView hits cache
        // and must propagate its mountedNodeIDs & mountedRepresentableIDs into NestedParentView's footprint.
        model.parentCounter = 1
        host.layoutIfNeeded()

        XCTAssertEqual(staticEval.count, 1, "StaticLeafView must hit cache on Tick 1")
        XCTAssertEqual(parentEval.count, 2, "NestedParentView re-evaluates on Tick 1")
        XCTAssertEqual(host.lastReconciliationMetrics.evictedNodeCount, 0)
        XCTAssertEqual(host.lastReconciliationMetrics.recreatedViewCount, 0)
        XCTAssertEqual(nestedTracker.dismantleCount, 0)
        XCTAssertEqual(siblingTracker.dismantleCount, 0)
        XCTAssertEqual(host._reconciler.mountedNodeCount, initialMountedCount)
        XCTAssertTrue(collectLabels(in: host).first(where: { $0.text == "StaticLeaf" }) === initialStaticLabel)
        XCTAssertTrue(nestedTracker.lastView === initialNestedRepView)
        XCTAssertTrue(siblingTracker.lastView === initialSiblingRepView)
        XCTAssertTrue(collectLabels(in: host).contains(where: { $0.text == "Nested: 1" }))

        // Tick 2: Dirty OuterCounterView -> NestedParentView ITSELF hits cache!
        // Its footprint from Tick 1 must keep StaticLeafView's UILabel & UIViewRepresentable alive.
        model.outerCounter = 1
        host.layoutIfNeeded()

        XCTAssertEqual(staticEval.count, 1, "StaticLeafView must remain cached on Tick 2")
        XCTAssertEqual(parentEval.count, 2, "NestedParentView must hit cache on Tick 2")
        XCTAssertEqual(host.lastReconciliationMetrics.evictedNodeCount, 0)
        XCTAssertEqual(host.lastReconciliationMetrics.recreatedViewCount, 0)
        XCTAssertEqual(nestedTracker.dismantleCount, 0)
        XCTAssertEqual(siblingTracker.dismantleCount, 0)
        XCTAssertEqual(host._reconciler.mountedNodeCount, initialMountedCount)
        XCTAssertTrue(collectLabels(in: host).first(where: { $0.text == "StaticLeaf" }) === initialStaticLabel)
        XCTAssertTrue(nestedTracker.lastView === initialNestedRepView)
        XCTAssertTrue(siblingTracker.lastView === initialSiblingRepView)
        XCTAssertTrue(collectLabels(in: host).contains(where: { $0.text == "Outer: 1" }))

        // Tick 3: Dirty SiblingRepView -> NestedParentView & OuterCounterView both hit cache.
        model.siblingCounter = 1
        host.layoutIfNeeded()

        XCTAssertEqual(staticEval.count, 1)
        XCTAssertEqual(parentEval.count, 2)
        XCTAssertEqual(host.lastReconciliationMetrics.evictedNodeCount, 0)
        XCTAssertEqual(host.lastReconciliationMetrics.recreatedViewCount, 0)
        XCTAssertEqual(nestedTracker.dismantleCount, 0)
        XCTAssertEqual(siblingTracker.dismantleCount, 0)
        XCTAssertEqual(host._reconciler.mountedNodeCount, initialMountedCount)
        XCTAssertTrue(collectLabels(in: host).first(where: { $0.text == "StaticLeaf" }) === initialStaticLabel)
        XCTAssertTrue(nestedTracker.lastView === initialNestedRepView)
        XCTAssertTrue(siblingTracker.lastView === initialSiblingRepView)
        XCTAssertTrue(collectLabels(in: host).contains(where: { $0.text == "Sibling: 1" }))
    }

    func testIncrementalObservableSweepsRemovedConditionalViewsAndRepresentables() {
        typealias ToggleModel = BranchToggleModel

        @MainActor
        final class DismantleTracker {
            var makeCount = 0
            var dismantleCount = 0
        }

        struct ConditionalRep: UIViewRepresentable {
            final class Coordinator {
                let tracker: DismantleTracker
                init(tracker: DismantleTracker) { self.tracker = tracker }
            }
            let tracker: DismantleTracker

            func makeCoordinator() -> Coordinator { Coordinator(tracker: tracker) }
            func makeUIView(context: Context) -> UIView {
                tracker.makeCount += 1
                return UIView(frame: CGRect(x: 0, y: 0, width: 16, height: 16))
            }
            func updateUIView(_ uiView: UIView, context: Context) {}
            static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
                coordinator.tracker.dismantleCount += 1
            }
        }

        struct CounterPane: View {
            let model: ToggleModel
            var body: some View { Text("Count: \(model.counter)") }
        }

        struct BranchPane: View {
            let model: ToggleModel
            let tracker: DismantleTracker
            var body: some View {
                VStack {
                    if model.showBranch {
                        Text("ConditionalText")
                        ConditionalRep(tracker: tracker)
                    }
                }
            }
        }

        struct Root: View {
            let model: ToggleModel
            let tracker: DismantleTracker
            var body: some View {
                VStack {
                    CounterPane(model: model)
                    BranchPane(model: model, tracker: tracker)
                }
            }
        }

        let model = ToggleModel()
        let tracker = DismantleTracker()
        let host = _UIHostingView(rootView: Root(model: model, tracker: tracker))
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        host.renderNow(flush: true)

        XCTAssertEqual(tracker.makeCount, 1)
        XCTAssertEqual(tracker.dismantleCount, 0)
        XCTAssertTrue(collectLabels(in: host).contains(where: { $0.text == "ConditionalText" }))

        // Unrelated incremental tick keeps conditional branch cached & mounted.
        model.counter = 1
        host.layoutIfNeeded()
        XCTAssertEqual(tracker.dismantleCount, 0)
        XCTAssertEqual(host.lastReconciliationMetrics.evictedNodeCount, 0)
        XCTAssertTrue(collectLabels(in: host).contains(where: { $0.text == "ConditionalText" }))

        // Removing the branch must sweep both its UIView and UIViewRepresentable cleanly.
        model.showBranch = false
        host.layoutIfNeeded()
        XCTAssertEqual(tracker.dismantleCount, 1, "Removed UIViewRepresentable must be dismantled")
        XCTAssertGreaterThanOrEqual(host.lastReconciliationMetrics.evictedNodeCount, 2)
        XCTAssertFalse(collectLabels(in: host).contains(where: { $0.text == "ConditionalText" }))
    }

    func testIncrementalObservable1200RowsFasterThanFullRender() {
        typealias CounterModel = SingleCounterModel

        struct CounterHeader: View {
            let model: CounterModel
            var body: some View {
                Text("Counter: \(model.count)")
            }
        }

        struct StaticRow: View {
            let index: Int
            var body: some View {
                HStack {
                    Text("Row \(index)")
                    Text("Subtitle \(index)")
                    Text("Tag \(index)")
                }
            }
        }

        struct LargeListRoot: View {
            let model: CounterModel
            let rowCount: Int
            var body: some View {
                VStack {
                    CounterHeader(model: model)
                    ForEach(0..<rowCount, id: \.self) { idx in
                        StaticRow(index: idx)
                    }
                }
            }
        }

        let model = CounterModel()
        let host = _UIHostingView(rootView: LargeListRoot(model: model, rowCount: 1200))
        host.frame = CGRect(x: 0, y: 0, width: 390, height: 844)

        let fullStart = CFAbsoluteTimeGetCurrent()
        host.renderNow(flush: true)
        let fullMs = (CFAbsoluteTimeGetCurrent() - fullStart) * 1000.0

        let incStart = CFAbsoluteTimeGetCurrent()
        model.count = 1
        host.layoutIfNeeded()
        let incMs = (CFAbsoluteTimeGetCurrent() - incStart) * 1000.0

        XCTAssertEqual(host.lastReconciliationMetrics.evictedNodeCount, 0)
        XCTAssertEqual(host.lastReconciliationMetrics.recreatedViewCount, 0)
        XCTAssertEqual(collectLabels(in: host).first?.text, "Counter: 1")
        XCTAssertLessThan(
            incMs,
            fullMs * 0.5,
            "Incremental 1-counter render (\(String(format: "%.2f", incMs)) ms) should be dramatically faster than full render (\(String(format: "%.2f", fullMs)) ms)"
        )
    }
}
