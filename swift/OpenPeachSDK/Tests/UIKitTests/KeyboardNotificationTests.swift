import XCTest
import CoreGraphics
import Foundation
import UIKit
import SwiftUI

@MainActor
final class KeyboardNotificationTests: XCTestCase {
    override func setUp() {
        super.setUp()
        MainActor.assumeIsolated {
            UIKeyboardState.shared.reset()
        }
    }

    override func tearDown() {
        MainActor.assumeIsolated {
            UIKeyboardState.shared.reset()
        }
        super.tearDown()
    }

    func testUITextFieldFirstResponderPostsKeyboardShowAndHideNotifications() {
        let screenBounds = UIScreen.main.bounds
        let expectedHeight = UIKeyboardState.defaultKeyboardHeight(for: screenBounds)
        let expectedTopY = screenBounds.height - expectedHeight

        final class CaptureBox: @unchecked Sendable {
            var receivedNames: [Notification.Name] = []
            var showEndFrame: CGRect?
            var showDuration: Double?
            var hideEndFrame: CGRect?
        }
        let box = CaptureBox()

        let center = NotificationCenter.default
        let obs1 = center.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: nil) { note in
            box.receivedNames.append(note.name)
            box.showEndFrame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
            box.showDuration = note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double
        }
        let obs2 = center.addObserver(forName: UIResponder.keyboardDidShowNotification, object: nil, queue: nil) { note in
            box.receivedNames.append(note.name)
        }
        let obs3 = center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: nil) { note in
            box.receivedNames.append(note.name)
            box.hideEndFrame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
        }
        let obs4 = center.addObserver(forName: UIResponder.keyboardDidHideNotification, object: nil, queue: nil) { note in
            box.receivedNames.append(note.name)
        }
        defer {
            center.removeObserver(obs1)
            center.removeObserver(obs2)
            center.removeObserver(obs3)
            center.removeObserver(obs4)
        }

        let field = UITextField(frame: CGRect(x: 16, y: 760, width: 361, height: 44))
        XCTAssertTrue(field.canBecomeFirstResponder)
        XCTAssertFalse(field.isFirstResponder)
        XCTAssertFalse(UIKeyboardState.shared.isVisible)

        XCTAssertTrue(field.becomeFirstResponder())
        XCTAssertTrue(field.isFirstResponder)
        XCTAssertTrue(UIKeyboardState.shared.isVisible)
        XCTAssertEqual(UIKeyboardState.shared.keyboardHeight, expectedHeight, accuracy: 0.5)

        XCTAssertEqual(box.receivedNames, [
            UIResponder.keyboardWillShowNotification,
            UIResponder.keyboardDidShowNotification,
        ])
        XCTAssertEqual(box.showEndFrame?.height ?? 0, expectedHeight, accuracy: 0.5)
        XCTAssertEqual(box.showEndFrame?.origin.y ?? 0, expectedTopY, accuracy: 0.5)
        XCTAssertEqual(box.showDuration ?? 0, 0.25, accuracy: 0.01)

        XCTAssertTrue(field.resignFirstResponder())
        XCTAssertFalse(field.isFirstResponder)
        XCTAssertFalse(UIKeyboardState.shared.isVisible)
        XCTAssertEqual(UIKeyboardState.shared.keyboardHeight, 0, accuracy: 0.5)
        XCTAssertEqual(box.receivedNames, [
            UIResponder.keyboardWillShowNotification,
            UIResponder.keyboardDidShowNotification,
            UIResponder.keyboardWillHideNotification,
            UIResponder.keyboardDidHideNotification,
        ])
        XCTAssertEqual(box.hideEndFrame?.origin.y ?? 0, screenBounds.height, accuracy: 0.5)
    }

    func testUITextViewFirstResponderTogglesKeyboardState() {
        let textView = UITextView(frame: CGRect(x: 0, y: 400, width: 393, height: 120))
        XCTAssertTrue(textView.becomeFirstResponder())
        XCTAssertTrue(UIKeyboardState.shared.isVisible)
        XCTAssertTrue(UIKeyboardState.shared.activeResponder === textView)

        XCTAssertTrue(textView.resignFirstResponder())
        XCTAssertFalse(UIKeyboardState.shared.isVisible)
        XCTAssertNil(UIKeyboardState.shared.activeResponder)
    }

    func testSwiftUIKeyboardSafeAreaAvoidanceVsIgnoresSafeAreaKeyboard() throws {
        /// Where the text field is drawn, in the host's coordinates.
        func field(in host: UIView) throws -> CGRect {
            func find(_ view: UIView) -> UIView? { view.canBecomeFirstResponder ? view : view.subviews.lazy.compactMap(find).first }
            let field = try XCTUnwrap(find(host))
            return field.convert(field.bounds, to: host)
        }
        struct ComposerView: View {
            @State var draft: String = ""
            var body: some View {
                VStack {
                    Spacer()
                    TextField("Message...", text: $draft)
                }
            }
        }

        struct FullBleedView: View {
            @State var draft: String = ""
            var body: some View {
                VStack {
                    Spacer()
                    TextField("Full bleed...", text: $draft)
                }
                .ignoresSafeArea(.keyboard)
            }
        }

        let viewport = CGRect(x: 0, y: 0, width: 393, height: 852)
        let kbHeight: CGFloat = 336
        let kbTopY = viewport.height - kbHeight // 516

        let avoidingHost = _UIHostingView(rootView: ComposerView())
        avoidingHost.frame = viewport
        avoidingHost.renderNow()

        let fullBleedHost = _UIHostingView(rootView: FullBleedView())
        fullBleedHost.frame = viewport
        fullBleedHost.renderNow()

        let restingAvoidRoot = try field(in: avoidingHost)
        let restingFullRoot = try field(in: fullBleedHost)
        let restingAvoidMaxY = restingAvoidRoot.maxY
        let restingFullMaxY = restingFullRoot.maxY
        XCTAssertGreaterThan(restingAvoidMaxY, kbTopY)
        XCTAssertGreaterThan(restingFullMaxY, kbTopY)

        // Show keyboard: avoidingHost shrinks/shifts above kbTopY; fullBleedHost stays full-bleed!
        UIKeyboardState.shared.show(height: kbHeight, screenBounds: viewport)
        avoidingHost.layoutIfNeeded()
        fullBleedHost.layoutIfNeeded()

        let shiftedAvoidRoot = try field(in: avoidingHost)
        let shiftedFullRoot = try field(in: fullBleedHost)

        XCTAssertLessThanOrEqual(shiftedAvoidRoot.maxY, kbTopY + 0.5)
        XCTAssertLessThan(shiftedAvoidRoot.maxY, restingAvoidMaxY)

        // View with .ignoresSafeArea(.keyboard) stays full-bleed
        XCTAssertEqual(shiftedFullRoot.maxY, restingFullMaxY, accuracy: 0.5)

        // Hide keyboard -> avoidingHost restores to resting layout
        UIKeyboardState.shared.hide(screenBounds: viewport)
        avoidingHost.layoutIfNeeded()

        let restoredAvoidRoot = try field(in: avoidingHost)
        XCTAssertEqual(restoredAvoidRoot.maxY, restingAvoidMaxY, accuracy: 0.5)
    }

    func testTextFieldFocusTransferDoesNotEmitSpuriousHideShow() {
        let tfA = UITextField(frame: CGRect(x: 0, y: 0, width: 200, height: 40))
        let tfB = UITextField(frame: CGRect(x: 0, y: 50, width: 200, height: 40))
        var events: [Notification.Name] = []
        let names: [Notification.Name] = [
            UIResponder.keyboardWillShowNotification,
            UIResponder.keyboardDidShowNotification,
            UIResponder.keyboardWillHideNotification,
            UIResponder.keyboardDidHideNotification,
        ]
        let observers = names.map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { _ in
                MainActor.assumeIsolated { events.append(name) }
            }
        }
        defer { observers.forEach { NotificationCenter.default.removeObserver($0) } }

        XCTAssertTrue(tfA.becomeFirstResponder())
        XCTAssertEqual(events, [
            UIResponder.keyboardWillShowNotification,
            UIResponder.keyboardDidShowNotification,
        ])

        // Transferring focus directly to tfB keeps keyboard visible without hide/re-show
        events.removeAll()
        XCTAssertTrue(tfB.becomeFirstResponder())
        XCTAssertFalse(tfA.isFirstResponder)
        XCTAssertTrue(tfB.isFirstResponder)
        XCTAssertTrue(UIKeyboardState.shared.isVisible)
        XCTAssertTrue(UIKeyboardState.shared.activeResponder === tfB)
        XCTAssertTrue(events.isEmpty)

        XCTAssertTrue(tfB.resignFirstResponder())
        XCTAssertFalse(UIKeyboardState.shared.isVisible)
        XCTAssertEqual(events, [
            UIResponder.keyboardWillHideNotification,
            UIResponder.keyboardDidHideNotification,
        ])
    }
}
