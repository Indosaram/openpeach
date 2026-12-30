import CoreText
import Foundation
import OpenPeachCommit
import XCTest
@testable import CoreGraphics
@testable import OpenPeachFoundation
@testable import QuartzCore
@testable import UIKit

// Numbers called "measured" were printed by Apple's UIKit in an iOS 27.2 simulator or on Mac Catalyst.

private nonisolated(unsafe) var behaviorHost = op_host_imports_t()
private nonisolated(unsafe) var behaviorScreen = op_screen_metrics_t()

/// Every UTF-16 unit is 10 points wide, so widths can be counted; heights are the layout's own.
func measureTenPerUnit(
    _ bytes: UnsafePointer<UInt8>?, _ length: UInt32, _ maxWidth: Double, _ out: UnsafeMutablePointer<op_text_metrics_t>?
) -> Int32 {
    let data = UnsafeRawBufferPointer(start: bytes, count: Int(length))
    func number(_ at: Int) -> Int { Int(data.loadUnaligned(fromByteOffset: at, as: UInt32.self)) }
    var (at, width) = (16 + 4 * 8, 0)
    for _ in 0..<number(12) {
        for field in 0..<2 {
            let count = number(at)
            if field == 0 { width += 10 * String(decoding: data[(at + 4)..<(at + 4 + count)], as: UTF8.self).utf16.count }
            at += 4 + (count + 3) / 4 * 4
        }
        // size, weight, traits, color, kern, underline, strikethrough, baseline
        at += 8 + 8 + 4 + 4 * 8 + 8 + 4 + 4 + 8
    }
    out?.pointee = op_text_metrics_t(
        width: Double(width), height: 20, first_baseline: 16, last_baseline: 16, line_count: 1, truncated: 0)
    return Int32(OP_STATUS_OK)
}

@MainActor
final class UIKitBehaviorTests: XCTestCase {
    private var window: UIWindow!

    override func setUp() async throws {
        behaviorHost = op_host_imports_t(
            commit: { _, _ in Int32(OP_STATUS_OK) }, screen_metrics: nil, text_measure: measureTenPerUnit,
            image_info: { _, _, out in
                out?.pointee = op_image_info_t(width: 24, height: 24, scale: 2)
                return 7
            },
            font_register: nil, clock_now: { 0 }, frame_clock: nil, presentation_value: nil)
        withUnsafePointer(to: &behaviorHost) { op_host_set_imports($0) }
        CATransaction._resetForTesting()
        UIApplication.shared._resetForTesting()
        UIEvent._resetInputStateForTesting()
        window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        window.makeKeyAndVisible()
    }

    override func tearDown() async throws {
        window = nil
        UIApplication.shared._resetForTesting()
        op_host_set_imports(nil)
    }

    private func touch(_ phase: Int32, _ x: Double, _ y: Double, _ time: Double, id: UInt32 = 1) {
        UIEvent._dispatchTouch(phaseRawValue: UInt32(phase), x: x, y: y, timestamp: time, touchId: id)
    }

    // MARK: - Coordinates

    func testConvertingWithoutAViewUsesTheWindow() {
        let outer = UIView(frame: CGRect(x: 20, y: 30, width: 200, height: 200))
        let inner = UIView(frame: CGRect(x: 5, y: 6, width: 50, height: 50))
        window.addSubview(outer)
        outer.addSubview(inner)
        XCTAssertEqual(inner.convert(CGPoint(x: 1, y: 2), to: nil), CGPoint(x: 26, y: 38))
        XCTAssertEqual(inner.convert(CGPoint(x: 26, y: 38), from: nil), CGPoint(x: 1, y: 2))
        XCTAssertEqual(inner.convert(inner.bounds, to: nil), CGRect(x: 25, y: 36, width: 50, height: 50))
        XCTAssertEqual(inner.convert(CGRect(x: 25, y: 36, width: 5, height: 5), from: nil), CGRect(x: 0, y: 0, width: 5, height: 5))
    }

    func testConvertingAndHitTestingFollowTransforms() {
        let outer = UIView(frame: CGRect(x: 100, y: 100, width: 100, height: 100))
        let inner = UIView(frame: CGRect(x: 50, y: 50, width: 20, height: 20))
        window.addSubview(outer)
        outer.addSubview(inner)
        outer.transform = CGAffineTransform(scaleX: 2, y: 2)
        // The middle, 150/150, stays; the inner view's corner is at the middle.
        XCTAssertEqual(inner.convert(inner.bounds, to: nil), CGRect(x: 150, y: 150, width: 40, height: 40))
        XCTAssertEqual(inner.convert(CGPoint(x: 160, y: 170), from: nil), CGPoint(x: 5, y: 10))
        XCTAssertTrue(window.hitTest(CGPoint(x: 185, y: 185)) === inner)
        XCTAssertTrue(window.hitTest(CGPoint(x: 195, y: 195)) === outer)
        XCTAssertTrue(window.hitTest(CGPoint(x: 60, y: 60)) === outer)
    }

    // MARK: - Paths

    func testRoundedCornerStartsWhereAppleDoes() {
        let path = UIBezierPath(
            roundedRect: CGRect(x: 0, y: 0, width: 40, height: 40), byRoundingCorners: .topLeft, cornerRadii: CGSize(width: 10, height: 10))
        var points: [CGPoint] = []
        path.cgPath.applyWithBlock { element in
            if element.pointee.type == .moveToPoint || element.pointee.type == .addLineToPoint { points.append(element.pointee.points[0]) }
        }
        // Measured: 15.2866 is 1.528665 radii.
        XCTAssertTrue(points.contains { abs($0.x - 15.2866) < 1e-3 && $0.y == 0 }, "\(points)")
        XCTAssertFalse(path.contains(CGPoint(x: 1, y: 1)))
        XCTAssertTrue(path.contains(CGPoint(x: 39, y: 39)))
    }

    func testFillRuleDecidesWhatIsInside() {
        let path = UIBezierPath(rect: CGRect(x: 0, y: 0, width: 30, height: 30))
        path.append(UIBezierPath(rect: CGRect(x: 10, y: 10, width: 10, height: 10)))
        XCTAssertTrue(path.contains(CGPoint(x: 15, y: 15)))
        path.usesEvenOddFillRule = true
        XCTAssertFalse(path.contains(CGPoint(x: 15, y: 15)))
        XCTAssertTrue(path.contains(CGPoint(x: 5, y: 15)))
    }

    // MARK: - Constraints

    func testConstraintsPlaceViews() {
        let (left, right) = (UIView(), UIView())
        for view in [left, right] {
            view.translatesAutoresizingMaskIntoConstraints = false
            window.addSubview(view)
        }
        let guide = UILayoutGuide()
        window.addLayoutGuide(guide)
        NSLayoutConstraint.activate([
            left.leadingAnchor.constraint(equalTo: window.leadingAnchor, constant: 10),
            left.topAnchor.constraint(equalTo: window.topAnchor, constant: 20),
            left.heightAnchor.constraint(equalToConstant: 40),
            right.leadingAnchor.constraint(equalTo: left.trailingAnchor, constant: 8),
            right.trailingAnchor.constraint(equalTo: window.trailingAnchor, constant: -10),
            right.widthAnchor.constraint(equalTo: left.widthAnchor, multiplier: 2),
            right.centerYAnchor.constraint(equalTo: left.centerYAnchor),
            right.heightAnchor.constraint(equalTo: left.heightAnchor, multiplier: 0.5),
            guide.leadingAnchor.constraint(equalTo: left.leadingAnchor),
            guide.trailingAnchor.constraint(equalTo: right.trailingAnchor),
            guide.topAnchor.constraint(equalTo: left.bottomAnchor),
            guide.heightAnchor.constraint(equalToConstant: 5),
        ])
        window.layoutIfNeeded()
        // 400 - 10 - 10 - 8 = 372 in thirds.
        XCTAssertEqual(left.frame, CGRect(x: 10, y: 20, width: 124, height: 40))
        XCTAssertEqual(right.frame, CGRect(x: 142, y: 30, width: 248, height: 20))
        XCTAssertEqual(guide.layoutFrame, CGRect(x: 10, y: 60, width: 380, height: 5))
    }

    func testPriorityAndChangedConstant() {
        let view = UIView()
        view.translatesAutoresizingMaskIntoConstraints = false
        window.addSubview(view)
        let wish = view.widthAnchor.constraint(equalToConstant: 300)
        wish.priority = .defaultHigh
        let limit = view.widthAnchor.constraint(lessThanOrEqualToConstant: 200)
        NSLayoutConstraint.activate([
            view.leftAnchor.constraint(equalTo: window.leftAnchor), view.topAnchor.constraint(equalTo: window.topAnchor),
            view.heightAnchor.constraint(equalToConstant: 10), wish, limit,
        ])
        window.layoutIfNeeded()
        XCTAssertEqual(view.frame.width, 200)
        limit.constant = 250
        window.layoutIfNeeded()
        XCTAssertEqual(view.frame.width, 250)
        limit.isActive = false
        window.layoutIfNeeded()
        XCTAssertEqual(view.frame.width, 300)
    }

    // MARK: - Zooming

    private final class Zoomer: NSObject, UIScrollViewDelegate {
        let view = UIView(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        func viewForZooming(in scrollView: UIScrollView) -> UIView? { view }
    }

    private func zoomView() -> (UIScrollView, Zoomer) {
        let (scroll, zoomer) = (UIScrollView(frame: CGRect(x: 0, y: 0, width: 100, height: 100)), Zoomer())
        window.addSubview(scroll)
        scroll.addSubview(zoomer.view)
        scroll.contentSize = zoomer.view.frame.size
        scroll.delegate = zoomer
        scroll.maximumZoomScale = 5
        return (scroll, zoomer)
    }

    /// Measured: content 200x200, view 0,0,200,200, offset 50,50; 9 is held at the maximum.
    func testZoomingKeepsTheMiddle() {
        let (scroll, zoomer) = zoomView()
        scroll.zoomScale = 2
        XCTAssertEqual(scroll.contentSize, CGSize(width: 200, height: 200))
        XCTAssertEqual(zoomer.view.frame, CGRect(x: 0, y: 0, width: 200, height: 200))
        XCTAssertEqual(scroll.contentOffset, CGPoint(x: 50, y: 50))
        scroll.zoomScale = 9
        XCTAssertEqual(scroll.zoomScale, 5)
    }

    func testPinchZooms() {
        let (scroll, zoomer) = zoomView()
        defer { withExtendedLifetime(zoomer) {} }
        touch(OP_TOUCH_PHASE_BEGAN, 40, 50, 0, id: 1)
        touch(OP_TOUCH_PHASE_BEGAN, 60, 50, 0.01, id: 2)
        touch(OP_TOUCH_PHASE_MOVED, 30, 50, 0.02, id: 1)
        touch(OP_TOUCH_PHASE_MOVED, 70, 50, 0.03, id: 2)
        XCTAssertTrue(scroll.isZooming)
        XCTAssertEqual(scroll.zoomScale, 2, accuracy: 1e-9)
        touch(OP_TOUCH_PHASE_ENDED, 30, 50, 0.04, id: 1)
        touch(OP_TOUCH_PHASE_ENDED, 70, 50, 0.05, id: 2)
        XCTAssertFalse(scroll.isZooming)
        XCTAssertEqual(scroll.zoomScale, 2, accuracy: 1e-9)
    }

    // MARK: - Gestures

    func testLongPressFiresOnTimeOnly() {
        var states: [UIGestureRecognizer.State] = []
        let press = UILongPressGestureRecognizer { states.append($0.state) }
        window.addGestureRecognizer(press)
        touch(OP_TOUCH_PHASE_BEGAN, 50, 50, 1)
        UIApplication.shared._runLoopTick(now: 1.49)
        XCTAssertEqual(states, [])
        UIApplication.shared._runLoopTick(now: 1.5)
        XCTAssertEqual(states, [.began])
        touch(OP_TOUCH_PHASE_ENDED, 50, 50, 1.6)
        XCTAssertEqual(states, [.began, .ended])

        states = []
        touch(OP_TOUCH_PHASE_BEGAN, 50, 50, 3, id: 2)
        touch(OP_TOUCH_PHASE_MOVED, 70, 50, 3.1, id: 2)
        UIApplication.shared._runLoopTick(now: 4)
        XCTAssertEqual(states, [], "a finger that moved too far is no press")
        touch(OP_TOUCH_PHASE_ENDED, 70, 50, 4.1, id: 2)

        touch(OP_TOUCH_PHASE_BEGAN, 50, 50, 5, id: 3)
        UIApplication.shared._runLoopTick(now: 5.6)
        XCTAssertEqual(states, [.began], "a failed one starts over with the next touch")
    }

    func testDoubleTapHoldsBackSingleTap() {
        var log: [String] = []
        let (one, two) = (UITapGestureRecognizer { _ in log.append("one") }, UITapGestureRecognizer { _ in log.append("two") })
        two.numberOfTapsRequired = 2
        one.require(toFail: two)
        window.addGestureRecognizer(one)
        window.addGestureRecognizer(two)
        for (time, id) in [(1.0, UInt32(1)), (1.1, 2)] {
            touch(OP_TOUCH_PHASE_BEGAN, 50, 50, time, id: id)
            touch(OP_TOUCH_PHASE_ENDED, 50, 50, time + 0.05, id: id)
        }
        XCTAssertEqual(log, ["two"])
        touch(OP_TOUCH_PHASE_BEGAN, 50, 50, 5, id: 3)
        touch(OP_TOUCH_PHASE_ENDED, 50, 50, 5.05, id: 3)
        UIApplication.shared._runLoopTick(now: 5.1)
        XCTAssertEqual(log, ["two"])
        UIApplication.shared._runLoopTick(now: 6)
        XCTAssertEqual(log, ["two", "one"])
    }

    func testEdgePanNeedsTheEdge() {
        let pan = UIScreenEdgePanGestureRecognizer(target: nil, action: nil)
        pan.edges = .left
        window.addGestureRecognizer(pan)
        touch(OP_TOUCH_PHASE_BEGAN, 200, 300, 0)
        touch(OP_TOUCH_PHASE_MOVED, 260, 300, 0.1)
        XCTAssertNotEqual(pan.state, .began)
        touch(OP_TOUCH_PHASE_ENDED, 260, 300, 0.2)
        touch(OP_TOUCH_PHASE_BEGAN, 3, 300, 1, id: 2)
        touch(OP_TOUCH_PHASE_MOVED, 60, 300, 1.1, id: 2)
        XCTAssertTrue(pan.state == .began || pan.state == .changed)
    }

    // MARK: - Text

    private func bareTextView(width: CGFloat = 100) -> UITextView {
        let view = UITextView(frame: CGRect(x: 0, y: 0, width: width, height: 200))
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.font = .systemFont(ofSize: 17)
        window.addSubview(view)
        return view
    }

    /// Measured at 17 points.
    func testTextHeights() {
        let view = bareTextView()
        for (text, height) in [("", 20.333), ("a\nb", 40.667), ("a\nb\nc\nd\ne", 101.667)] {
            view.text = text
            XCTAssertEqual(view.sizeThatFits(CGSize(width: 100, height: 1000)).height, height, accuracy: 0.001, text)
        }
    }

    /// Measured: 0,-1,2,22 at the start, the second line at 19.333.
    func testCaretPlaces() {
        let view = bareTextView()
        view.text = "ab\ncd"
        XCTAssertEqual(view.caretRect(for: view.beginningOfDocument), CGRect(x: 0, y: -1, width: 2, height: 22))
        let end = view.caretRect(for: view.endOfDocument)
        // As measured, a caret stands one point before its character.
        XCTAssertEqual(end.origin.x, 19, accuracy: 0.001)
        XCTAssertEqual(end.origin.y, 19.333, accuracy: 0.001)
    }

    func testLinesWrapAtWords() {
        let view = bareTextView(width: 55)
        view.text = "ab cd ef"
        let third = view.position(from: view.beginningOfDocument, offset: 6)!
        XCTAssertEqual(view.caretRect(for: third).origin.x, 0, accuracy: 0.001)
        XCTAssertEqual(view.caretRect(for: third).origin.y, 19.333, accuracy: 0.001)
        let all = view.textRange(from: view.beginningOfDocument, to: view.endOfDocument)!
        XCTAssertEqual(view.selectionRects(for: all).filter { $0.rect.width > 0 }.count, 2)
    }

    /// Measured: indents 8 and 22, spacing 5 and 3 put offset 0 at x 7 and the wrapped line at x 21 plus the caret's place.
    func testParagraphIndents() {
        let style = CoreText.NSMutableParagraphStyle()
        (style.firstLineHeadIndent, style.headIndent, style.lineSpacing, style.paragraphSpacing) = (8, 22, 3, 5)
        let view = bareTextView(width: 80)
        view.attributedText = NSAttributedString(
            string: "ab cd ef\ngh", attributes: [
                NSAttributedString.Key("NSFont"): UIFont.systemFont(ofSize: 17), NSAttributedString.Key("NSParagraphStyle"): style,
            ])
        func caret(_ offset: Int) -> CGRect { view.caretRect(for: view.position(from: view.beginningOfDocument, offset: offset)!) }
        let line = UIFont.systemFont(ofSize: 17).lineHeight
        XCTAssertEqual(caret(6).origin.x - caret(0).origin.x, 14, accuracy: 0.5)
        XCTAssertEqual(caret(6).origin.y - caret(0).origin.y, line + 3, accuracy: 0.5)
        XCTAssertEqual(caret(9).origin.x, caret(0).origin.x, accuracy: 0.5)
        XCTAssertEqual(caret(9).origin.y - caret(6).origin.y, line + 3 + 5, accuracy: 3.5)
    }

    private final class Listener: NSObject, UITextViewDelegate {
        var log: [String] = []
        var allows = true
        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            log.append("should \(range.location),\(range.length) \(text)")
            return allows
        }
        func textViewDidChange(_ textView: UITextView) { log.append("change") }
        func textViewDidChangeSelection(_ textView: UITextView) { log.append("select") }
    }

    /// Measured order: programmatic edits send selection, then change, and never ask.
    func testTextViewDelegateOrder() {
        let (view, listener) = (bareTextView(), Listener())
        view.delegate = listener
        view.text = "abc"
        XCTAssertEqual(listener.log, ["select"])
        listener.log = []
        view.insertText("d")
        XCTAssertEqual(listener.log, ["select", "change"])
        XCTAssertEqual(view.text, "abcd")
        XCTAssertEqual(view.selectedRange, NSRange(location: 4, length: 0))
    }

    func testTypingAsksTheDelegate() {
        let (view, listener) = (bareTextView(), Listener())
        view.delegate = listener
        view.becomeFirstResponder()
        listener.log = []
        Array("hi".utf8).withUnsafeBufferPointer { op_insert_text($0.baseAddress, 2) }
        XCTAssertEqual(listener.log.first, "should 0,0 hi")
        XCTAssertEqual(view.text, "hi")
        listener.allows = false
        op_delete_backward()
        XCTAssertEqual(view.text, "hi")
        listener.allows = true
        view.selectedRange = NSRange(location: 0, length: 2)
        op_delete_backward()
        XCTAssertEqual(view.text, "")
    }

    func testBackspaceTakesAWholeCharacter() {
        let view = bareTextView()
        view.text = "a\u{1F468}\u{200D}\u{1F469}"
        view.deleteBackward()
        XCTAssertEqual(view.text, "a")
    }

    func testMarkedTextIsReplaced() {
        let view = bareTextView()
        view.text = "a"
        view.setMarkedText("ni", selectedRange: NSRange(location: 2, length: 0))
        XCTAssertEqual(view.text, "ani")
        view.setMarkedText("\u{4F60}", selectedRange: NSRange(location: 1, length: 0))
        view.unmarkText()
        XCTAssertEqual(view.text, "a\u{4F60}")
        XCTAssertNil(view.markedTextRange)
    }

    func testTextStorageGathersEdits() {
        let storage = UIKit.NSTextStorage(string: "hello")
        var seen: [UIKit.NSTextStorage.EditActions] = []
        storage.edited = { seen.append($0) }
        storage.beginEditing()
        storage.replaceCharacters(in: NSRange(location: 0, length: 1), with: "JJ")
        storage.addAttribute(NSAttributedString.Key("k"), value: 1, range: NSRange(location: 3, length: 2))
        XCTAssertEqual(seen, [])
        storage.endEditing()
        XCTAssertEqual(storage.string, "JJello")
        XCTAssertEqual(seen, [[.editedCharacters, .editedAttributes]])
    }

    // MARK: - Appearance

    /// Changes the screen's style the way the host does while the app runs.
    private func showScreen(_ style: Int32) {
        behaviorScreen = op_screen_metrics_t()
        (behaviorScreen.width, behaviorScreen.height, behaviorScreen.scale) = (400, 800, 3)
        behaviorScreen.user_interface_style = UInt32(style)
        behaviorHost.screen_metrics = { out in
            out?.pointee = behaviorScreen
            return Int32(OP_STATUS_OK)
        }
        withUnsafePointer(to: &behaviorHost) { op_host_set_imports($0) }
        op_screen_did_change()
    }

    private func textColor(of layer: CALayer) -> [Double]? {
        guard case .text(let text) = layer.openPeachContent, let run = text.runs.first else { return nil }
        return [run.color.0, run.color.1, run.color.2, run.color.3]
    }

    /// Measured on UIKit: what a view sets from a color follows the style, a layer keeps the CGColor it was given.
    func testDynamicColorsFollowTheScreen() throws {
        showScreen(OP_STYLE_LIGHT)
        let plain = UILabel(), attributed = UILabel(), box = UIView(), field = UITextField(frame: CGRect(x: 0, y: 0, width: 100, height: 40))
        let view = bareTextView()
        plain.text = "a"
        attributed.attributedText = NSAttributedString(string: "a", attributes: [NSAttributedString.Key("NSColor"): UIColor.label])
        view.text = "a"
        (field.text, field.placeholder) = ("a", "b")
        box.backgroundColor = .systemBackground
        box.layer.borderColor = UIColor.label.cgColor
        window.backgroundColor = .label
        for each in [plain, attributed, box, field] { window.addSubview(each) }
        UIApplication.shared._performLayoutPass()
        let (black, white) = ([0, 0, 0, 1.0], [1, 1, 1, 1.0])
        func textColors() -> [[Double]] {
            func all(_ layer: CALayer) -> [[Double]] {
                (textColor(of: layer).map { [$0] } ?? []) + (layer.sublayers ?? []).flatMap(all)
            }
            return [plain, attributed, view].flatMap { all($0.layer) } + [all(field.layer).last ?? []]
        }
        XCTAssertEqual(textColors(), [black, black, black, black])
        showScreen(OP_STYLE_DARK)
        UIApplication.shared._performLayoutPass()
        XCTAssertEqual(textColors(), [white, white, white, white])
        XCTAssertEqual(box.layer.backgroundColor?.extendedSRGBComponents, black)
        XCTAssertEqual(window.layer.backgroundColor?.extendedSRGBComponents, white)
        XCTAssertEqual(box.layer.borderColor?.extendedSRGBComponents, black)
    }

    /// The values are UIKit's; systemRed's are also in the Human Interface Guidelines.
    func testSystemColorsHaveAValueForEachAppearance() {
        func value(_ color: UIColor, _ traits: UITraitCollection...) -> [Int] {
            color.resolvedColor(with: UITraitCollection(traitsFrom: traits)).cgColor.extendedSRGBComponents
                .map { Int(($0 * 255).rounded()) }
        }
        let (light, dark) = (UITraitCollection(userInterfaceStyle: .light), UITraitCollection(userInterfaceStyle: .dark))
        let high = UITraitCollection(accessibilityContrast: .high)
        XCTAssertEqual(value(.systemRed, light), [255, 56, 60, 255])
        XCTAssertEqual(value(.systemRed, dark), [255, 66, 69, 255])
        XCTAssertEqual(value(.systemRed, light, high), [233, 21, 45, 255])
        XCTAssertEqual(value(.systemRed, dark, high), [255, 97, 101, 255])
        XCTAssertEqual(value(.secondaryLabel, light), [60, 60, 67, 153])
        XCTAssertEqual(value(.secondaryLabel.withAlphaComponent(1), dark), [235, 235, 245, 255])
        let raised = UITraitCollection(userInterfaceLevel: .elevated)
        XCTAssertEqual(value(.systemBackground, dark, raised), [28, 28, 30, 255])
        XCTAssertEqual(value(.systemBackground, light, raised), [255, 255, 255, 255])
    }

    /// As Apple's: otherwise `if label.textColor != .label` leaves a black that stays black in the dark.
    func testDynamicColorIsNotTheColorItShows() {
        UITraitCollection(userInterfaceStyle: .light).performAsCurrent {
            XCTAssertNotEqual(UIColor.label, .black)
            XCTAssertEqual(UIColor.label.resolvedColor(with: .current), .black)
            XCTAssertEqual(UIColor.systemRed.withAlphaComponent(0.5), UIColor.systemRed.withAlphaComponent(0.5))
        }
    }

    func testDrawingRunsAgainForANewStyle() {
        final class Drawing: UIView {
            var styles: [UIUserInterfaceStyle] = []
            override func draw(_ rect: CGRect) { styles.append(UITraitCollection.current.userInterfaceStyle) }
        }
        showScreen(OP_STYLE_LIGHT)
        let view = Drawing(frame: CGRect(x: 0, y: 0, width: 10, height: 10))
        window.addSubview(view)
        view.setNeedsDisplay()
        view.layer.displayIfNeeded()
        showScreen(OP_STYLE_DARK)
        view.layer.displayIfNeeded()
        XCTAssertEqual(view.styles, [.light, .dark])
    }

    // MARK: - Keys

    private final class Commander: UIView {
        var log: [String] = []
        override var canBecomeFirstResponder: Bool { true }
        override var keyCommands: [UIKeyCommand]? {
            [UIKeyCommand(input: "k", modifierFlags: .command, action: OpenPeachSelector("find:", method: Self.find))]
        }
        func find(_ sender: Any?) { log.append((sender as? UIKeyCommand)?.input ?? "?") }
    }

    func testKeyCommandsAndUnhandledKeys() {
        let view = Commander()
        window.addSubview(view)
        view.becomeFirstResponder()
        var rest: [String] = []
        UIApplication.shared._unhandledKey = { input, _ in
            rest.append(input)
            return true
        }
        defer { UIApplication.shared._unhandledKey = nil }
        // USB HID usage tables, keyboard page: K is 0x0E, L is 0x0F.
        let command = UInt32(UIKeyModifierFlags.command.rawValue)
        XCTAssertEqual(op_dispatch_key(UInt32(OP_KEY_PHASE_DOWN), 0x0E, command, 0), 1)
        XCTAssertEqual(view.log, ["k"])
        XCTAssertEqual(op_dispatch_key(UInt32(OP_KEY_PHASE_DOWN), 0x0F, command, 0), 1)
        XCTAssertEqual(rest, ["l"])
    }

    func testArrowKeysAndSelectAll() {
        let view = bareTextView()
        view.text = "abc"
        view.becomeFirstResponder()
        UIApplication.shared._pressKey(UIKeyCommand.inputLeftArrow, [])
        XCTAssertEqual(view.selectedRange, NSRange(location: 2, length: 0))
        UIApplication.shared._pressKey(UIKeyCommand.inputLeftArrow, .shift)
        XCTAssertEqual(view.selectedRange, NSRange(location: 1, length: 1))
        UIApplication.shared._pressKey("a", .command)
        XCTAssertEqual(view.selectedRange, NSRange(location: 0, length: 3))
        UIApplication.shared._pressKey("x", .command)
        XCTAssertEqual(view.text, "")
        XCTAssertEqual(UIPasteboard.general.string, "abc")
    }

    // MARK: - Controls, menus, accessibility

    func testSwitchSendsValueChanged() {
        let toggle = UISwitch(frame: CGRect(x: 10, y: 10, width: 60, height: 30))
        window.addSubview(toggle)
        var values: [Bool] = []
        toggle.addAction(UIAction { values.append(($0.sender as! UISwitch).isOn) }, for: .valueChanged)
        toggle.setOn(true, animated: false)
        XCTAssertEqual(values, [], "setting it in code sends nothing")
        touch(OP_TOUCH_PHASE_BEGAN, 30, 25, 0)
        touch(OP_TOUCH_PHASE_ENDED, 30, 25, 0.05)
        XCTAssertEqual(values, [false])
    }

    func testDisabledControlIsSilent() {
        let button = UIButton(frame: CGRect(x: 0, y: 0, width: 50, height: 50))
        window.addSubview(button)
        var count = 0
        button.addAction(UIAction { _ in count += 1 }, for: .touchUpInside)
        for enabled in [true, false] {
            button.isEnabled = enabled
            touch(OP_TOUCH_PHASE_BEGAN, 20, 20, enabled ? 0 : 1)
            touch(OP_TOUCH_PHASE_ENDED, 20, 20, enabled ? 0.05 : 1.05)
        }
        XCTAssertEqual(count, 1)
    }

    func testMenuReplacingChildren() {
        let menu = UIMenu(title: "A", identifier: .init("x"), children: [UIAction(title: "1") { _ in }])
        let other = menu.replacingChildren([])
        XCTAssertEqual(menu.children.count, 1)
        XCTAssertEqual(other.children.count, 0)
        XCTAssertEqual(other.identifier, menu.identifier)
    }

    func testAccessibilityFrameIsOnScreen() {
        let parent = UIView(frame: CGRect(x: 10, y: 20, width: 100, height: 100))
        window.addSubview(parent)
        let element = UIAccessibilityElement(accessibilityContainer: parent)
        element.accessibilityFrameInContainerSpace = CGRect(x: 1, y: 2, width: 3, height: 4)
        XCTAssertEqual(element.accessibilityFrame, CGRect(x: 11, y: 22, width: 3, height: 4))
    }

    // MARK: - Windows, controllers, application

    func testWindowLevelsOrderLayers() {
        let alert = UIWindow(frame: window.bounds)
        alert.windowLevel = .alert
        XCTAssertGreaterThan(alert.layer.zPosition, window.layer.zPosition)
        XCTAssertTrue(window.isKeyWindow)
        alert.makeKeyAndVisible()
        XCTAssertFalse(window.isKeyWindow)
        XCTAssertTrue(UIApplication.shared.keyWindow === alert)
    }

    private final class Shown: UIViewController {
        var log: [String] = []
        override func viewDidLoad() { log.append("load") }
        override func viewWillAppear(_ animated: Bool) { log.append("will") }
        override func viewDidAppear(_ animated: Bool) { log.append("did") }
        override func viewDidDisappear(_ animated: Bool) { log.append("gone") }
    }

    func testPresentAndDismiss() {
        let (root, shown) = (UIViewController(), Shown())
        window.rootViewController = root
        window.layoutIfNeeded()
        root.present(shown, animated: false)
        XCTAssertTrue(root.presentedViewController === shown)
        XCTAssertTrue(shown.view.window === window)
        XCTAssertEqual(shown.log, ["load", "will", "did"])
        var done = false
        shown.dismiss(animated: false) { done = true }
        UIApplication.shared._runLoopTick(now: 1)
        XCTAssertTrue(done)
        XCTAssertNil(root.presentedViewController)
        XCTAssertNil(shown.view.window)
        XCTAssertEqual(shown.log.last, "gone")
    }

    func testAlertButtonRunsItsAction() throws {
        let root = UIViewController()
        window.rootViewController = root
        let alert = UIAlertController(title: "T", message: "M", preferredStyle: .alert)
        var pressed = false
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in pressed = true })
        alert.addTextField { $0.text = "x" }
        root.present(alert, animated: false)
        window.layoutIfNeeded()
        func buttons(_ view: UIView) -> [UIButton] { view.subviews.flatMap { ($0 as? UIButton).map { [$0] } ?? buttons($0) } }
        let button = try XCTUnwrap(buttons(alert.view).first)
        XCTAssertGreaterThan(button.frame.width, 0)
        button.sendActions(for: .touchUpInside)
        UIApplication.shared._runLoopTick(now: 1)
        XCTAssertTrue(pressed)
        XCTAssertNil(root.presentedViewController)
        XCTAssertEqual(alert.textFields?.first?.text, "x")
    }

    /// Without a push service, registration fails the way it does in a simulator: code 3010.
    func testPushRegistrationFails() async {
        final class Delegate: NSObject, UIApplicationDelegate {
            var error: NSError?
            let answered = XCTestExpectation(description: "an answer")
            func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
                self.error = error as NSError
                answered.fulfill()
            }
        }
        let delegate = Delegate()
        UIApplication.shared.delegate = delegate
        UIApplication.shared.registerForRemoteNotifications()
        await fulfillment(of: [delegate.answered], timeout: 5)
        XCTAssertEqual(delegate.error?.code, 3010)
        XCTAssertFalse(UIApplication.shared.isRegisteredForRemoteNotifications)
        UIApplication.shared.delegate = nil
    }

    func testApplicationStateNotifications() {
        var log: [String] = []
        let names: [(Notification.Name, String)] = [
            (UIApplication.willResignActiveNotification, "resign"), (UIApplication.didEnterBackgroundNotification, "background"),
            (UIApplication.willEnterForegroundNotification, "foreground"), (UIApplication.didBecomeActiveNotification, "active"),
        ]
        let tokens = names.map { name, text in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { _ in
                MainActor.assumeIsolated { log.append(text) }
            }
        }
        defer { tokens.forEach(NotificationCenter.default.removeObserver) }
        UIApplication.shared._setApplicationState(.active)
        log = []
        UIApplication.shared._setApplicationState(.background)
        XCTAssertEqual(UIApplication.shared.applicationState, .background)
        UIApplication.shared._setApplicationState(.active)
        XCTAssertEqual(log, ["resign", "background", "foreground", "active"])
    }

    // MARK: - Fonts, images, pasteboard, layers

    /// Names measured in the simulator.
    func testFontDescriptorNames() throws {
        let system = UIFont.systemFont(ofSize: 17).fontDescriptor
        XCTAssertEqual(system.postscriptName, ".SFUI-Regular")
        XCTAssertEqual(try XCTUnwrap(system.withSymbolicTraits(.traitBold)).postscriptName, ".SFUI-Semibold")
        XCTAssertEqual(try XCTUnwrap(system.withDesign(.rounded)).postscriptName, ".AppleSystemUIFontRounded-Regular")
        XCTAssertEqual(try XCTUnwrap(system.withDesign(.monospaced)).postscriptName, ".AppleSystemUIFontMonospaced-Regular")
        XCTAssertEqual(UIFont(descriptor: system, size: 0).pointSize, 17)
        XCTAssertEqual(UIFont(descriptor: system, size: 20).pointSize, 20)
    }

    func testCatalogTemplateImages() throws {
        let before = UIImage.catalogTemplateNames
        defer { UIImage.catalogTemplateNames = before }
        UIImage.catalogTemplateNames = ["glyph"]
        XCTAssertEqual(try XCTUnwrap(UIImage(named: "glyph")).renderingMode, .alwaysTemplate)
        let photo = try XCTUnwrap(UIImage(named: "photo"))
        XCTAssertEqual(photo.renderingMode, .automatic)
        XCTAssertEqual(photo.size, CGSize(width: 24, height: 24))
        XCTAssertNil(UIImage(data: Data("not an image".utf8)))
    }

    func testBundledFontKeepsItsTraits() {
        let font = UIFont._openPeachCustomFont(name: "Inter", size: 12, weight: .bold, isItalic: true, isMonospacedDigit: false)
        XCTAssertEqual(font.pointSize, 12)
        XCTAssertTrue(font.fontDescriptor.symbolicTraits.contains(.traitItalic))
        XCTAssertNotEqual(font, .systemFont(ofSize: 12))
    }

    func testPasteboardKeepsOneKindOfItem() {
        let board = UIPasteboard.withUniqueName()
        let count = board.changeCount
        board.string = "text"
        XCTAssertEqual(board.changeCount, count + 1)
        XCTAssertTrue(board.hasStrings)
        XCTAssertFalse(board.hasImages)
        board.url = URL(string: "https://example.com/a")
        XCTAssertEqual(board.url?.absoluteString, "https://example.com/a")
        XCTAssertEqual(board.numberOfItems, 1)
    }

    func testSnapshotDoesNotFollowTheOriginal() throws {
        let view = UIView(frame: CGRect(x: 0, y: 0, width: 30, height: 30))
        let child = UIView(frame: CGRect(x: 5, y: 5, width: 10, height: 10))
        child.backgroundColor = .red
        view.addSubview(child)
        let copy = try XCTUnwrap(view.snapshotView(afterScreenUpdates: false))
        child.frame.origin.x = 20
        child.backgroundColor = .blue
        let still = try XCTUnwrap(copy.layer.sublayers?.first?.sublayers?.first)
        XCTAssertEqual(still.frame, CGRect(x: 5, y: 5, width: 10, height: 10))
        XCTAssertEqual(still.backgroundColor, UIColor.red.cgColor)
    }
}
