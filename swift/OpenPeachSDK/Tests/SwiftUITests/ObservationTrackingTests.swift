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
}
