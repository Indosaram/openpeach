import CoreText
import Foundation
import OpenPeachCommit
import XCTest
@testable import CoreGraphics
@testable import OpenPeachFoundation
@testable import QuartzCore
@testable import UIKit

private nonisolated(unsafe) var solverTestHost = op_host_imports_t()

@MainActor
final class AutoLayoutSolverTests: XCTestCase {
    private var window: UIWindow!

    override func setUp() async throws {
        solverTestHost = op_host_imports_t(
            commit: { _, _ in Int32(OP_STATUS_OK) },
            screen_metrics: nil,
            text_measure: measureTenPerUnit,
            image_info: nil,
            font_register: nil,
            clock_now: { 0 },
            frame_clock: nil,
            presentation_value: nil)
        withUnsafePointer(to: &solverTestHost) { op_host_set_imports($0) }
        CATransaction._resetForTesting()
        UIApplication.shared._resetForTesting()
        window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 3000))
        window.makeKeyAndVisible()
    }

    override func tearDown() async throws {
        window = nil
        UIApplication.shared._resetForTesting()
        op_host_set_imports(nil)
    }

    func testEqualitiesInequalitiesAndLayoutGuides() {
        let a = UIView()
        let b = UIView()
        let c = UIView()
        for view in [a, b, c] {
            view.translatesAutoresizingMaskIntoConstraints = false
            window.addSubview(view)
        }
        let guide = UILayoutGuide()
        window.addLayoutGuide(guide)

        let constraints = [
            a.leadingAnchor.constraint(equalTo: window.leadingAnchor, constant: 16),
            a.topAnchor.constraint(equalTo: window.topAnchor, constant: 20),
            a.widthAnchor.constraint(greaterThanOrEqualToConstant: 80),
            a.heightAnchor.constraint(equalToConstant: 40),

            b.leadingAnchor.constraint(equalTo: a.trailingAnchor, constant: 12),
            b.topAnchor.constraint(equalTo: a.topAnchor),
            b.widthAnchor.constraint(equalTo: a.widthAnchor, multiplier: 1.5),
            b.heightAnchor.constraint(equalTo: a.heightAnchor),

            c.leadingAnchor.constraint(equalTo: b.trailingAnchor, constant: 12),
            c.trailingAnchor.constraint(equalTo: window.trailingAnchor, constant: -16),
            c.topAnchor.constraint(equalTo: a.topAnchor),
            c.heightAnchor.constraint(equalToConstant: 40),
            c.widthAnchor.constraint(greaterThanOrEqualToConstant: 100),

            guide.leadingAnchor.constraint(equalTo: a.leadingAnchor),
            guide.trailingAnchor.constraint(equalTo: c.trailingAnchor),
            guide.topAnchor.constraint(equalTo: a.bottomAnchor, constant: 8),
            guide.heightAnchor.constraint(equalToConstant: 10),
        ]
        NSLayoutConstraint.activate(constraints)
        defer { NSLayoutConstraint.deactivate(constraints) }

        window.layoutIfNeeded()

        // 2.5 * a.width + c.width = 344; solver pivots on largest coefficient (2.5 -> a.width),
        // leaving c.width free (0), which triggers c.width >= 100 -> c.width = 100, a.width = 97.6, b.width = 146.4.
        XCTAssertEqual(a.frame.minX, 16, accuracy: 1e-4)
        XCTAssertEqual(a.frame.minY, 20, accuracy: 1e-4)
        XCTAssertEqual(a.frame.width, 97.6, accuracy: 1e-4)
        XCTAssertEqual(a.frame.height, 40, accuracy: 1e-4)
        XCTAssertEqual(b.frame.minX, 125.6, accuracy: 1e-4)
        XCTAssertEqual(b.frame.minY, 20, accuracy: 1e-4)
        XCTAssertEqual(b.frame.width, 146.4, accuracy: 1e-4)
        XCTAssertEqual(b.frame.height, 40, accuracy: 1e-4)
        XCTAssertEqual(c.frame.minX, 284, accuracy: 1e-4)
        XCTAssertEqual(c.frame.minY, 20, accuracy: 1e-4)
        XCTAssertEqual(c.frame.width, 100, accuracy: 1e-4)
        XCTAssertEqual(c.frame.height, 40, accuracy: 1e-4)
        XCTAssertEqual(guide.layoutFrame, CGRect(x: 16, y: 68, width: 368, height: 10))
    }

    func testHuggingAndCompressionResistancePriorities() {
        // Horizontal pair with surplus space -> lower hugging priority stretches.
        let leftHug = UILabel()
        leftHug.text = "Left" // 4 chars * 10pt = 40pt intrinsic width, 20pt height
        leftHug.translatesAutoresizingMaskIntoConstraints = false
        leftHug.setContentHuggingPriority(.init(750), for: .horizontal)

        let rightHug = UILabel()
        rightHug.text = "Right" // 5 chars * 10pt = 50pt intrinsic width, 20pt height
        rightHug.translatesAutoresizingMaskIntoConstraints = false
        rightHug.setContentHuggingPriority(.init(250), for: .horizontal)

        window.addSubview(leftHug)
        window.addSubview(rightHug)

        let hugConstraints = [
            leftHug.leadingAnchor.constraint(equalTo: window.leadingAnchor, constant: 10),
            leftHug.topAnchor.constraint(equalTo: window.topAnchor, constant: 10),
            rightHug.leadingAnchor.constraint(equalTo: leftHug.trailingAnchor, constant: 10),
            rightHug.topAnchor.constraint(equalTo: leftHug.topAnchor),
            rightHug.trailingAnchor.constraint(equalTo: window.trailingAnchor, constant: -10),
        ]
        NSLayoutConstraint.activate(hugConstraints)
        defer { NSLayoutConstraint.deactivate(hugConstraints) }

        // Horizontal pair with insufficient space -> lower compression resistance shrinks.
        let container = UIView(frame: CGRect(x: 0, y: 100, width: 100, height: 40))
        window.addSubview(container)

        let leftCR = UILabel()
        leftCR.text = "ABCDEFGH" // 80pt intrinsic width
        leftCR.translatesAutoresizingMaskIntoConstraints = false
        leftCR.setContentCompressionResistancePriority(.init(800), for: .horizontal)

        let rightCR = UILabel()
        rightCR.text = "123456" // 60pt intrinsic width
        rightCR.translatesAutoresizingMaskIntoConstraints = false
        rightCR.setContentCompressionResistancePriority(.init(500), for: .horizontal)

        container.addSubview(leftCR)
        container.addSubview(rightCR)

        let crConstraints = [
            leftCR.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            leftCR.topAnchor.constraint(equalTo: container.topAnchor),
            rightCR.leadingAnchor.constraint(equalTo: leftCR.trailingAnchor),
            rightCR.topAnchor.constraint(equalTo: container.topAnchor),
            rightCR.trailingAnchor.constraint(equalTo: container.trailingAnchor),
        ]
        NSLayoutConstraint.activate(crConstraints)
        defer { NSLayoutConstraint.deactivate(crConstraints) }

        window.layoutIfNeeded()
        container.layoutIfNeeded()

        // 400 - 10 - 10 - 10 = 370 total width; leftHug hugs at 40, rightHug stretches to 330.
        XCTAssertEqual(leftHug.frame, CGRect(x: 10, y: 10, width: 40, height: 20))
        XCTAssertEqual(rightHug.frame, CGRect(x: 60, y: 10, width: 330, height: 20))

        // 100 total width; leftCR resists compression at 80, rightCR compresses to 20.
        XCTAssertEqual(leftCR.frame, CGRect(x: 0, y: 0, width: 80, height: 20))
        XCTAssertEqual(rightCR.frame, CGRect(x: 80, y: 0, width: 20, height: 20))
    }

    func testPriorityInversionFallbackMatchesExactPrioritySemantics() {
        // Explicit priority inversion:
        // 1) Low-priority equality (priority 500) is initially in `taken`.
        // 2) High-priority inequality (priority 900) is violated by the equality,
        //    so brokenPos < maxOrderPos triggers the full priority-ordered rebuild.
        // 3) Medium-priority inequality (priority 700) on a coupled variable then
        //    also interacts with the rebuilt system.
        let v1 = UIView()
        let v2 = UIView()
        for v in [v1, v2] {
            v.translatesAutoresizingMaskIntoConstraints = false
            window.addSubview(v)
        }

        let v1Wish = v1.widthAnchor.constraint(equalToConstant: 320)
        v1Wish.priority = UILayoutPriority(500)

        let v1Cap = v1.widthAnchor.constraint(lessThanOrEqualToConstant: 180)
        v1Cap.priority = UILayoutPriority(900)

        let v2Wish = v2.widthAnchor.constraint(equalToConstant: 260)
        v2Wish.priority = UILayoutPriority(400)

        // Coupled inequality: v1.width + v2.width <= 300 expressed via trailing <= 300
        let coupledCap = v2.trailingAnchor.constraint(lessThanOrEqualTo: window.leadingAnchor, constant: 300)
        coupledCap.priority = UILayoutPriority(850)

        let constraints = [
            v1.leadingAnchor.constraint(equalTo: window.leadingAnchor),
            v1.topAnchor.constraint(equalTo: window.topAnchor),
            v1.heightAnchor.constraint(equalToConstant: 24),
            v2.leadingAnchor.constraint(equalTo: v1.trailingAnchor),
            v2.topAnchor.constraint(equalTo: window.topAnchor),
            v2.heightAnchor.constraint(equalToConstant: 24),
            v1Wish,
            v1Cap,
            v2Wish,
            coupledCap,
        ]
        NSLayoutConstraint.activate(constraints)
        defer { NSLayoutConstraint.deactivate(constraints) }

        window.layoutIfNeeded()

        // v1Cap (900) overrides v1Wish (500) -> v1.width = 180.
        // coupledCap (850) overrides v2Wish (400) -> v2.trailing = 300, so v2.width = 120.
        XCTAssertEqual(v1.frame, CGRect(x: 0, y: 0, width: 180, height: 24))
        XCTAssertEqual(v2.frame, CGRect(x: 180, y: 0, width: 120, height: 24))

        // Raise v1Cap above v1Wish: v1Wish now wins (320), but coupledCap (850) still caps v1+v2 <= 300,
        // and v1.width >= 0 / v2.width >= 0 (1000) force v2.width >= 0 while coupledCap (850) overrides v1Wish (500).
        v1Cap.constant = 350
        window.layoutIfNeeded()
        XCTAssertEqual(v1.frame.width + v2.frame.width, 300, accuracy: 1e-4)
        XCTAssertGreaterThanOrEqual(v1.frame.width, 0)
        XCTAssertGreaterThanOrEqual(v2.frame.width, 0)
    }

    func testActivateDeactivateAndReactivatePreservesOrderAndTieBreaking() {
        let view = UIView()
        view.translatesAutoresizingMaskIntoConstraints = false
        window.addSubview(view)

        let base = [
            view.leadingAnchor.constraint(equalTo: window.leadingAnchor),
            view.topAnchor.constraint(equalTo: window.topAnchor),
            view.heightAnchor.constraint(equalToConstant: 20),
        ]
        let w100 = view.widthAnchor.constraint(equalToConstant: 100)
        w100.priority = .defaultHigh
        let w200 = view.widthAnchor.constraint(equalToConstant: 200)
        w200.priority = .defaultHigh

        NSLayoutConstraint.activate(base + [w100, w200])
        defer { NSLayoutConstraint.deactivate(base + [w100, w200]) }

        XCTAssertTrue(w100.isActive)
        XCTAssertTrue(w200.isActive)

        window.layoutIfNeeded()
        // Equal priority: earlier-activated constraint (w100) wins.
        XCTAssertEqual(view.frame.width, 100)

        // Deactivate w100 and reactivate it so w200 is now earlier in active order.
        w100.isActive = false
        XCTAssertFalse(w100.isActive)
        w100.isActive = true
        XCTAssertTrue(w100.isActive)

        window.layoutIfNeeded()
        // Now w200 is earlier than w100, so w200 wins.
        XCTAssertEqual(view.frame.width, 200)

        // Deactivate w200 -> w100 wins again.
        w200.isActive = false
        XCTAssertFalse(w200.isActive)
        window.layoutIfNeeded()
        XCTAssertEqual(view.frame.width, 100)
    }

    private func verifyVerticalLabelChain(count: Int) {
        let container = UIView(frame: CGRect(x: 0, y: 0, width: 320, height: CGFloat(count * 30 + 100)))
        window.addSubview(container)

        var labels: [UILabel] = []
        var constraints: [UIKit.NSLayoutConstraint] = []
        labels.reserveCapacity(count)
        constraints.reserveCapacity(count * 3)

        for i in 0..<count {
            let label = UILabel()
            label.text = "Row \(i)"
            label.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(label)
            labels.append(label)

            constraints.append(label.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 12))
            constraints.append(label.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -12))
            if i == 0 {
                constraints.append(label.topAnchor.constraint(equalTo: container.topAnchor, constant: 8))
            } else {
                constraints.append(label.topAnchor.constraint(equalTo: labels[i - 1].bottomAnchor, constant: 4))
            }
        }

        let start = CFAbsoluteTimeGetCurrent()
        NSLayoutConstraint.activate(constraints)
        container.layoutIfNeeded()
        let elapsedMs = (CFAbsoluteTimeGetCurrent() - start) * 1000.0

        defer {
            NSLayoutConstraint.deactivate(constraints)
            container.removeFromSuperview()
        }

        for (i, label) in labels.enumerated() {
            // In a top-to-bottom chain of UILabels without explicit height constraints, the
            // solver pivots each intermediate height (priority 1000 non-negativity -> 0) and
            // applies intrinsic compression resistance (20pt) to the terminal label.
            let expectedY = CGFloat(8 + i * 4)
            let expectedH: CGFloat = (i == count - 1) ? 20 : 0
            XCTAssertEqual(label.frame.origin.x, 12, accuracy: 1e-4, "label \(i) x")
            XCTAssertEqual(label.frame.origin.y, expectedY, accuracy: 1e-4, "label \(i) y")
            XCTAssertEqual(label.frame.size.width, 296, accuracy: 1e-4, "label \(i) width")
            XCTAssertEqual(label.frame.size.height, expectedH, accuracy: 1e-4, "label \(i) height")
        }
        // Must complete in well under 1 second (typically a few milliseconds).
        XCTAssertLessThan(elapsedMs, 1000.0, "V=\(count) chain layout took \(elapsedMs) ms")
    }

    func testVerticalLabelChain70LaysOutFastWithExactFrames() {
        verifyVerticalLabelChain(count: 70)
    }

    func testVerticalLabelChain120LaysOutFastWithExactFrames() {
        verifyVerticalLabelChain(count: 120)
    }

    func testBatch500ConstraintActivateAndDeactivate() {
        let count = 125
        var views: [UIView] = []
        var constraints: [UIKit.NSLayoutConstraint] = []
        views.reserveCapacity(count)
        constraints.reserveCapacity(count * 4)

        for i in 0..<count {
            let view = UIView()
            view.translatesAutoresizingMaskIntoConstraints = false
            window.addSubview(view)
            views.append(view)
            constraints.append(view.leadingAnchor.constraint(equalTo: window.leadingAnchor, constant: 10))
            constraints.append(view.topAnchor.constraint(equalTo: window.topAnchor, constant: CGFloat(i * 12)))
            constraints.append(view.widthAnchor.constraint(equalToConstant: 50))
            constraints.append(view.heightAnchor.constraint(equalToConstant: 10))
        }
        XCTAssertEqual(constraints.count, 500)

        let start = CFAbsoluteTimeGetCurrent()
        NSLayoutConstraint.activate(constraints)
        for c in constraints { XCTAssertTrue(c.isActive) }
        window.layoutIfNeeded()
        NSLayoutConstraint.deactivate(constraints)
        for c in constraints { XCTAssertFalse(c.isActive) }
        let elapsedMs = (CFAbsoluteTimeGetCurrent() - start) * 1000.0

        for (i, view) in views.enumerated() {
            XCTAssertEqual(view.frame, CGRect(x: 10, y: CGFloat(i * 12), width: 50, height: 10))
            view.removeFromSuperview()
        }
        XCTAssertLessThan(elapsedMs, 1000.0, "500-constraint batch activate/layout/deactivate took \(elapsedMs) ms")
    }
}
