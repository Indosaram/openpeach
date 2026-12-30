import CoreGraphics
import Foundation
import XCTest
@testable import UIKit

@MainActor
private final class PropagationProbeView: UIView {
    var safeAreaChangeCount = 0
    var observedSafeAreaInsets: [UIEdgeInsets] = []
    var traitChangeCount = 0
    var observedStyles: [UIUserInterfaceStyle] = []

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        safeAreaChangeCount += 1
        observedSafeAreaInsets.append(safeAreaInsets)
    }

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        traitChangeCount += 1
        observedStyles.append(traitCollection.userInterfaceStyle)
    }
}

@MainActor
final class SafeAreaAndTraitPropagationTests: XCTestCase {
    // MARK: - Safe Area Parity (Attached & Detached)

    func testSafeAreaPropagationAttachedAndDetached() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let screenSafe = window.safeAreaInsets
        XCTAssertGreaterThan(screenSafe.top, 0)
        XCTAssertGreaterThan(screenSafe.bottom, 0)

        // Build bottom-up while detached.
        let leafFull = PropagationProbeView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let leafMiddle = PropagationProbeView(frame: CGRect(x: 0, y: 200, width: 402, height: 200))
        let container = PropagationProbeView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        container.addSubview(leafFull)
        container.addSubview(leafMiddle)

        XCTAssertEqual(container.safeAreaInsets, .zero)
        XCTAssertEqual(leafFull.safeAreaInsets, .zero)
        XCTAssertEqual(leafMiddle.safeAreaInsets, .zero)
        XCTAssertEqual(container.safeAreaChangeCount, 0)
        XCTAssertEqual(leafFull.safeAreaChangeCount, 0)
        XCTAssertEqual(leafMiddle.safeAreaChangeCount, 0)

        // Pure origin shift while detached should not fire safeAreaInsetsDidChange.
        container.frame = CGRect(x: 1, y: 0, width: 402, height: 874)
        XCTAssertEqual(container.safeAreaChangeCount, 0)
        XCTAssertEqual(leafFull.safeAreaChangeCount, 0)
        container.frame = CGRect(x: 0, y: 0, width: 402, height: 874)

        // Attach to window: full subtree gets window safeArea, middle stays .zero.
        window.addSubview(container)
        XCTAssertEqual(container.safeAreaInsets, screenSafe)
        XCTAssertEqual(leafFull.safeAreaInsets, screenSafe)
        XCTAssertEqual(leafMiddle.safeAreaInsets, .zero)
        XCTAssertEqual(container.safeAreaChangeCount, 1)
        XCTAssertEqual(leafFull.safeAreaChangeCount, 1)
        XCTAssertEqual(leafMiddle.safeAreaChangeCount, 0)

        // Shift container down by 10pt inside window: top inset shrinks by 10pt for container & leafFull.
        container.frame = CGRect(x: 0, y: 10, width: 402, height: 874)
        XCTAssertEqual(container.safeAreaInsets.top, max(0, screenSafe.top - 10))
        XCTAssertEqual(leafFull.safeAreaInsets.top, max(0, screenSafe.top - 10))
        XCTAssertEqual(container.safeAreaChangeCount, 2)
        XCTAssertEqual(leafFull.safeAreaChangeCount, 2)
        XCTAssertEqual(leafMiddle.safeAreaChangeCount, 0)

        // Detach: safeArea resets to .zero and notifies affected descendants.
        container.removeFromSuperview()
        XCTAssertEqual(container.safeAreaInsets, .zero)
        XCTAssertEqual(leafFull.safeAreaInsets, .zero)
        XCTAssertEqual(container.safeAreaChangeCount, 3)
        XCTAssertEqual(leafFull.safeAreaChangeCount, 3)
    }

    func testAdditionalSafeAreaInsetsDetachedAndAttached() {
        let vc = UIViewController()
        vc.additionalSafeAreaInsets = UIEdgeInsets(top: 12, left: 4, bottom: 8, right: 6)

        let rootView = vc.view!
        rootView.frame = CGRect(x: 0, y: 0, width: 300, height: 600)
        let child = PropagationProbeView(frame: CGRect(x: 0, y: 0, width: 300, height: 600))
        rootView.addSubview(child)

        // Detached VC with additionalSafeAreaInsets propagates to child.
        XCTAssertEqual(rootView.safeAreaInsets, UIEdgeInsets(top: 12, left: 4, bottom: 8, right: 6))
        XCTAssertEqual(child.safeAreaInsets, UIEdgeInsets(top: 12, left: 4, bottom: 8, right: 6))
        XCTAssertEqual(child.safeAreaChangeCount, 1)

        // Updating additionalSafeAreaInsets back to .zero updates descendants.
        vc.additionalSafeAreaInsets = .zero
        XCTAssertEqual(rootView.safeAreaInsets, .zero)
        XCTAssertEqual(child.safeAreaInsets, .zero)
        XCTAssertEqual(child.safeAreaChangeCount, 2)

        // Attach to window and set additionalSafeAreaInsets on top of window safe area.
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        rootView.frame = window.bounds
        child.frame = rootView.bounds
        window.addSubview(rootView)

        let base = window.safeAreaInsets
        XCTAssertEqual(child.safeAreaInsets, base)
        let countBefore = child.safeAreaChangeCount

        vc.additionalSafeAreaInsets = UIEdgeInsets(top: 20, left: 0, bottom: 10, right: 0)
        XCTAssertEqual(
            child.safeAreaInsets,
            UIEdgeInsets(top: base.top + 20, left: base.left, bottom: base.bottom + 10, right: base.right)
        )
        XCTAssertEqual(child.safeAreaChangeCount, countBefore + 1)
    }

    // MARK: - Trait Collection Parity (Attached & Detached)

    func testTraitCollectionPropagationAndOverridesAttachedAndDetached() {
        let root = PropagationProbeView(frame: CGRect(x: 0, y: 0, width: 200, height: 200))
        let inherits = PropagationProbeView(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        let pinnedDark = PropagationProbeView(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        pinnedDark.overrideUserInterfaceStyle = .dark
        let underPinned = PropagationProbeView(frame: CGRect(x: 0, y: 0, width: 50, height: 50))
        pinnedDark.addSubview(underPinned)

        XCTAssertEqual(pinnedDark.traitChangeCount, 1)
        XCTAssertEqual(underPinned.traitCollection.userInterfaceStyle, .dark)
        XCTAssertEqual(underPinned.traitChangeCount, 1)

        root.addSubview(inherits)
        root.addSubview(pinnedDark)
        XCTAssertEqual(inherits.traitChangeCount, 0)
        XCTAssertEqual(pinnedDark.traitChangeCount, 1)
        XCTAssertEqual(underPinned.traitChangeCount, 1)

        // Detached root switches to .dark: inherits updates, pinnedDark & underPinned early-exit.
        root.overrideUserInterfaceStyle = .dark
        XCTAssertEqual(root.traitCollection.userInterfaceStyle, .dark)
        XCTAssertEqual(inherits.traitCollection.userInterfaceStyle, .dark)
        XCTAssertEqual(root.traitChangeCount, 1)
        XCTAssertEqual(inherits.traitChangeCount, 1)
        XCTAssertEqual(pinnedDark.traitChangeCount, 1)
        XCTAssertEqual(underPinned.traitChangeCount, 1)

        // Attach to light window and reset root override to .unspecified: inherits returns to .light,
        // pinnedDark & underPinned remain .dark.
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.overrideUserInterfaceStyle = .light
        window.addSubview(root)
        XCTAssertEqual(inherits.traitCollection.userInterfaceStyle, .dark)

        root.overrideUserInterfaceStyle = .unspecified
        XCTAssertEqual(root.traitCollection.userInterfaceStyle, .light)
        XCTAssertEqual(inherits.traitCollection.userInterfaceStyle, .light)
        XCTAssertEqual(inherits.traitChangeCount, 2)
        XCTAssertEqual(pinnedDark.traitCollection.userInterfaceStyle, .dark)
        XCTAssertEqual(underPinned.traitCollection.userInterfaceStyle, .dark)
        XCTAssertEqual(pinnedDark.traitChangeCount, 1)
        XCTAssertEqual(underPinned.traitChangeCount, 1)
    }

    // MARK: - Bad Conditions Performance Regression Guard (D=30, 3,101 views)

    func testDeepBottomUpBuildAndRootFrameShiftStayFast() {
        let depth = 30
        let siblingsPerLevel = 100

        let buildStart = CFAbsoluteTimeGetCurrent()
        var current = UIView(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        for _ in 0..<siblingsPerLevel {
            current.addSubview(UIView(frame: CGRect(x: 0, y: 0, width: 20, height: 20)))
        }
        for _ in 0..<depth {
            let parent = UIView(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
            for _ in 0..<(siblingsPerLevel - 1) {
                parent.addSubview(UIView(frame: CGRect(x: 0, y: 0, width: 20, height: 20)))
            }
            parent.addSubview(current)
            current = parent
        }
        let buildMs = (CFAbsoluteTimeGetCurrent() - buildStart) * 1000.0

        let shiftStart = CFAbsoluteTimeGetCurrent()
        current.frame = CGRect(x: 1, y: 0, width: 400, height: 800)
        let shiftMs = (CFAbsoluteTimeGetCurrent() - shiftStart) * 1000.0

        // Previously: bottomUpBuild ~3,583 ms, 1px root.frame shift ~95.5 ms.
        XCTAssertLessThan(buildMs, 250.0, "D=30 bottom-up build regressed: \(buildMs) ms")
        XCTAssertLessThan(shiftMs, 10.0, "D=30 1px root.frame shift regressed: \(shiftMs) ms")
    }
}
