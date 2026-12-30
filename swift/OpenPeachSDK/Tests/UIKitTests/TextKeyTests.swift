import CoreText
import OpenPeachCommit
import XCTest
@testable import CoreGraphics
@testable import OpenPeachFoundation
@testable import QuartzCore
@testable import UIKit

private nonisolated(unsafe) var keyHost = op_host_imports_t()

/// What Apple's UITextView and UITextField do with hardware keys, read in an iOS 27.2 simulator (24B8117) with a
/// 37 characters wide monospaced font. Keys were sent as HID events, most arrows by XCUITest.
@MainActor
final class TextKeyTests: XCTestCase {
    /// View or field | text | selection | keys | selection after each | text at the end, "=" if it stays.
    /// Keys: L R U D arrows, H E Home and End, P N Page Up and Down, B F Delete and Delete Forward;
    /// before the plus: s shift, o option, c command.
    private static let measured = #"""
        V|$T|20|+L +L +L|19 18 17|=
        V|$T|20|+R +R +R|21 22 23|=
        V|$T|20|+U +U +U|15 4 0|=
        V|$T|20|+D +D +D|29 29 29|=
        V|$T|20|s+L s+L s+L|19-20 18-20 17-20|=
        V|$T|20|s+R s+R s+R|20-21 20-22 20-23|=
        V|$T|20|s+U s+U s+U|15-20 4-20 0-20|=
        V|$T|20|s+D s+D s+D|20-29 20-29 20-29|=
        V|$T|20|o+L o+L o+L|16 9 4|=
        V|$T|20|o+R o+R o+R|25 29 29|=
        V|$T|20|o+U o+U o+U|16 15 0|=
        V|$T|20|o+D o+D o+D|25 29 29|=
        V|$T|20|c+L c+L c+L|16 16 16|=
        V|$T|20|c+R c+R c+R|25 25 25|=
        V|$T|20|c+U c+U c+U|0 0 0|=
        V|$T|20|c+D c+D c+D|29 29 29|=
        V|$T|20|so+L so+L so+L|16-20 9-20 4-20|=
        V|$T|20|so+R so+R so+R|20-25 20-29 20-29|=
        V|$T|20|so+U so+U so+U|16-20 15-20 0-20|=
        V|$T|20|so+D so+D so+D|20-25 20-29 20-29|=
        V|$T|20|sc+L sc+L sc+L|16-20 16-20 16-20|=
        V|$T|20|sc+R sc+R sc+R|20-25 20-25 20-25|=
        V|$T|20|sc+U sc+U sc+U|0-20 0-20 0-20|=
        V|$T|20|sc+D sc+D sc+D|20-29 20-29 20-29|=
        F|$F|5|+L +L|4 3|=
        F|$F|5|+R +R|6 7|=
        F|$F|5|+U +U|0 0|=
        F|$F|5|+D +D|14 14|=
        F|$F|5|o+L o+L|4 0|=
        F|$F|5|o+R o+R|7 14|=
        F|$F|5|o+U o+U|0 0|=
        F|$F|5|o+D o+D|14 14|=
        F|$F|5|c+L c+L|0 0|=
        F|$F|5|c+R c+R|14 14|=
        F|$F|5|c+U c+U|0 0|=
        F|$F|5|c+D c+D|14 14|=
        V|$T|2-6|+L|2|=
        V|$T|2-6|+R|6|=
        V|$T|2-6|+U|0|=
        V|$T|2-6|+D|15|=
        V|$T|2-6|o+L|0|=
        V|$T|2-6|o+R|7|=
        V|$T|2-6|o+U|0|=
        V|$T|2-6|o+D|14|=
        V|$T|2-6|c+L|0|=
        V|$T|2-6|c+R|14|=
        V|$T|2-6|c+U|0|=
        V|$T|2-6|c+D|29|=
        V|$T|18-22|s+L s+L|17-22 16-22|=
        V|$T|18-22|s+R s+R|18-23 18-24|=
        V|$T|18-22|s+U s+U|15-22 2-22|=
        V|$T|18-22|s+D s+D|18-29 18-29|=
        V|$T|18-22|so+L so+L|16-22 9-22|=
        V|$T|18-22|so+R so+R|18-25 18-29|=
        V|$T|18-22|so+U so+U|16-22 15-22|=
        V|$T|18-22|so+D so+D|18-25 18-29|=
        V|$T|18-22|sc+L sc+L|16-22 16-22|=
        V|$T|18-22|sc+R sc+R|18-25 18-25|=
        V|$T|18-22|sc+U sc+U|0-22 0-22|=
        V|$T|18-22|sc+D sc+D|18-29 18-29|=
        V|$T|20|s+R s+R s+L s+L s+L s+L|20-21 20-22 20-21 20 19-20 18-20|=
        V|$T|20|so+R so+L so+L s+D s+U s+U|20-25 20-21 16-20 20-26 16-20 15-20|=
        V|$T|20|sc+R sc+L sc+L sc+R|20-25 16-20 16-20 20-25|=
        V|$T|20|sc+L sc+R sc+R|16-20 20-25 20-25|=
        V|$T|20|sc+U sc+D sc+U|0-20 20-29 0-20|=
        V|$T|12|+D +D +D +U +U +U|15 25 29 25 15 12|=
        V|$T|12|s+D s+D s+D s+D s+U s+U s+U s+U s+U|12-15 12-25 12-29 12-29 12-25 12-15 12 0-12 0-12|=
        V|$T|12|+D +D +L +U +U|15 25 24 15 8|=
        V|$T|0|+L o+L +U o+R o+R o+R o+R o+R o+R|0 0 0 3 7 14 20 25 29|=
        V|$T|29|+R o+R +D o+L o+L o+L o+L o+L o+L|29 29 29 26 21 16 9 4 0|=
        V|$T|5|o+D o+D o+D o+D o+U o+U o+U o+U|14 15 15 15 0 0 0 0|=
        V|$T|5|so+D so+D so+D so+U so+U so+U so+U so+U|5-14 5-15 5-15 0-5 0-5 0-5 0-5 0-5|=
        V|don't a-b c_d e.f 12.5|0|o+R o+R o+R o+R o+R o+R o+R|5 7 9 11 13 15 17|=
        V|don't a-b c_d e.f 12.5|22|o+L o+L o+L o+L o+L o+L o+L|18 16 14 12 10 8 6|=
        F|$F|14|+R o+L o+L +U +D|14 9 4 0 4|=
        V|$T|5|+U +D +D|0 5 15|=
        V|$T|27|+D +U +U|29 27 17|=
        V|$T|20|+U +U +U +D +D|15 4 0 4 15|=
        F|$F|5|+D +U +D +U +D|14 5 14 5 14|=
        V|$L|5|c+R c+L|34 0|=
        V|$L|5|c+R c+R +L|34 34 33|=
        V|$L|5|c+R +D|34 62|=
        V|$L|5|c+R +U|34 0|=
        V|$L|5|c+R +L +R|34 33 34|=
        V|$L|40|c+L c+L +L|34 34 33|=
        V|$L|5|sc+R sc+L|5-34 0-5|=
        V|$L|40|o+U|0|=
        V|$L|5|+D +U c+R|39 5 34|=
        V|$T|20|+B +B +B|19 18 17|one two, three\n\nf five\nsix
        F|$F|9|+B +B|8 7|one twothree
        V|$T|2-6|+B|2|ono, three\n\nfour five\nsix
        V|$T|20|+F +F +F|20 20 20|one two, three\n\nfourve\nsix
        F|$F|9|+F +F|9 9|one two, ree
        V|$T|2-6|+F|2|ono, three\n\nfour five\nsix
        V|$T|20|s+B s+B s+B|19 18 17|one two, three\n\nf five\nsix
        V|$T|2-6|s+B|2|ono, three\n\nfour five\nsix
        V|$T|20|s+F s+F s+F|20 20 20|one two, three\n\nfourve\nsix
        V|$T|2-6|s+F|2|ono, three\n\nfour five\nsix
        V|$T|20|o+B o+B o+B|16 9 4|one  five\nsix
        F|$F|9|o+B o+B|4 0|three
        V|$T|2-6|o+B|2|ono, three\n\nfour five\nsix
        V|$T|20|o+F o+F o+F|20 20 20|one two, three\n\nfour
        F|$F|9|o+F o+F|9 9|one two, 
        V|$T|2-6|o+F|2|ono, three\n\nfour five\nsix
        V|$T|20|c+B c+B c+B|16 16 16|one two, three\n\nfive\nsix
        F|$F|9|c+B c+B|0 0|three
        V|$T|2-6|c+B|2|ono, three\n\nfour five\nsix
        V|$T|20|c+F c+F c+F|20 20 20|=
        F|$F|9|c+F c+F|9 9|=
        V|$T|2-6|c+F|2-6|=
        V|$T|20|so+B so+B so+B|16 9 4|one  five\nsix
        V|$T|20|so+F so+F so+F|20 20 20|one two, three\n\nfour
        V|$T|20|sc+B sc+B sc+B|16 16 16|one two, three\n\nfive\nsix
        V|$T|20|sc+F sc+F sc+F|20 20 20|=
        V|$T|20|+H +H|20 20|=
        F|$F|9|+H +H|9 9|=
        V|$T|20|+E +E|20 20|=
        F|$F|9|+E +E|9 9|=
        V|$T|20|s+H s+H|20 20|=
        V|$T|20|s+E s+E|20 20|=
        V|$T|20|c+H c+H|16 16|=
        F|$F|9|c+H c+H|0 0|=
        V|$T|20|c+E c+E|25 25|=
        F|$F|9|c+E c+E|14 14|=
        V|$T|20|sc+H sc+H|16-20 16-20|=
        V|$T|20|sc+E sc+E|20-25 20-25|=
        V|$T|16|o+B o+B o+B o+B|9 4 0 0|four five\nsix
        V|$T|26|c+B c+B c+B|26 26 26|=
        V|$T|14|c+F o+F o+F +F|14 14 14 14|one two, threesix
        V|$L|40|c+B c+B|34 34|one two three four five six seven nine ten eleven twelve
        V|$L|5|c+F c+F|5 5|=
        V|don't a-b c_d e.f 12.5|22|o+B o+B o+B o+B o+B o+B o+B|18 16 14 12 10 8 6|don't 
        V|a👨‍👩‍👧b|1|+F +F|1 1|a
        V|a👨‍👩‍👧b|9|+B|1|ab
        V|$T|20|s+R s+L +L|20-21 20 19|=
        V|$T|20|+P +N s+P s+N|20 20 20 20|=
        V|$L|5|+E +E +R|5 5 6|=
        V|$L|40|+H +H +E +H|40 40 40 40|=
        V|$L|5|+E s+H|5 5|=
        V|$T|20|o+U +R o+D|16 17 25|=
        V|$L|5|c+R +L +R c+L|34 33 34 34|=
        V|$T|18-22|s+H s+E|18-22 18-22|=
        V|$T|27|+D +D +U|29 29 27|=
        """#

    private static let texts = [
        "$T": "one two, three\\n\\nfour five\\nsix",
        "$F": "one two, three",
        "$L": "one two three four five six seven eight nine ten eleven twelve",
    ]

    private static let usages: [Character: UInt32] = [
        "L": 0x50, "R": 0x4F, "U": 0x52, "D": 0x51, "H": 0x4A, "E": 0x4D, "P": 0x4B, "N": 0x4E, "B": 0x2A, "F": 0x4C,
    ]
    private static let flags: [Character: UIKeyModifierFlags] = ["s": .shift, "o": .alternate, "c": .command]

    private var window: UIWindow!

    override func setUp() async throws {
        keyHost = op_host_imports_t(
            commit: { _, _ in Int32(OP_STATUS_OK) }, screen_metrics: nil, text_measure: measureTenPerUnit, image_info: nil,
            font_register: nil, clock_now: { 0 }, frame_clock: nil, presentation_value: nil)
        withUnsafePointer(to: &keyHost) { op_host_set_imports($0) }
        UIApplication.shared._resetForTesting()
        window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        window.makeKeyAndVisible()
    }

    override func tearDown() async throws {
        window = nil
        UIApplication.shared._resetForTesting()
        op_host_set_imports(nil)
    }

    private func press(_ key: String) {
        let modifiers = key.prefix { $0 != "+" }.reduce(into: UIKeyModifierFlags()) { $0.formUnion(Self.flags[$1]!) }
        _ = op_dispatch_key(UInt32(OP_KEY_PHASE_DOWN), Self.usages[key.last!]!, UInt32(modifiers.rawValue), 0)
    }

    private func range(_ input: any UITextInput) -> String {
        let (start, range) = (input.beginningOfDocument, input.selectedTextRange!)
        let (from, to) = (input.offset(from: start, to: range.start), input.offset(from: start, to: range.end))
        return from == to ? "\(from)" : "\(from)-\(to)"
    }

    func testKeysMoveTheCaretAndDeleteAsMeasured() {
        for row in Self.measured.split(separator: "\n") {
            var parts = row.components(separatedBy: "|")
            parts[1] = Self.texts[parts[1]] ?? parts[1]
            if parts[5] == "=" { parts[5] = parts[1] }
            parts = parts.map { $0.replacingOccurrences(of: "\\n", with: "\n") }
            let place = parts[2].split(separator: "-").compactMap { Int($0) }
            let field = UITextField(frame: CGRect(x: 0, y: 0, width: 370, height: 40))
            // 370 points between the paddings: 37 characters.
            let view = UITextView(frame: CGRect(x: 0, y: 100, width: 380, height: 200))
            let input: any UITextInput & UIView = parts[0] == "F" ? field : view
            window.addSubview(input)
            if parts[0] == "F" { field.text = parts[1] } else { view.text = parts[1] }
            input.becomeFirstResponder()
            let edges = [place[0], place.last!].map { input.position(from: input.beginningOfDocument, offset: $0)! }
            input.selectedTextRange = input.textRange(from: edges[0], to: edges[1])
            let seen = parts[3].split(separator: " ").map { key in
                press(String(key))
                return range(input)
            }
            XCTAssertEqual(seen.joined(separator: " "), parts[4], "\(row)")
            XCTAssertEqual(parts[0] == "F" ? field.text : view.text, parts[5], "\(row)")
            input.resignFirstResponder()
            input.removeFromSuperview()
        }
    }

    /// Measured: the view scrolls until the caret is just inside. The first caret starts at 7.
    func testMovingKeepsTheCaretInSight() {
        let view = UITextView(frame: CGRect(x: 0, y: 100, width: 390, height: 130))
        window.addSubview(view)
        view.text = (0..<40).map { "line \($0)" }.joined(separator: "\n")
        view.becomeFirstResponder()
        view.layoutIfNeeded()
        press("c+D")
        XCTAssertEqual(view.contentOffset.y, view.caretRect(for: view.endOfDocument).maxY - 130, accuracy: 0.01)
        press("c+U")
        XCTAssertEqual(view.contentOffset.y, 7, accuracy: 0.01)
        press("+N")
        XCTAssertEqual(view.contentOffset.y, 7, accuracy: 0.01)
    }

    func testCaretStaysBehindAWrappedLine() throws {
        let view = UITextView(frame: CGRect(x: 0, y: 0, width: 390, height: 130))
        window.addSubview(view)
        view.text = "one two three four five six seven eight nine"
        view.becomeFirstResponder()
        view.selectedRange = NSRange(location: 5, length: 0)
        view.layoutIfNeeded()
        func caretTop() throws -> CGFloat {
            let caret = try XCTUnwrap(view.subviews.first?.layer.sublayers?.first { $0.zPosition == 1 })
            return caret.frame.minY
        }
        let first = try caretTop()
        press("c+R")
        XCTAssertEqual(view.selectedRange, NSRange(location: 34, length: 0))
        XCTAssertEqual(try caretTop(), first)
        view.selectedRange = NSRange(location: 34, length: 0)
        press("c+L")
        XCTAssertGreaterThan(try caretTop(), first)
    }

    private final class Refuser: NSObject, UITextViewDelegate {
        var asked: [NSRange] = []
        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            asked.append(range)
            return false
        }
    }

    func testDelegateIsAskedAboutTheWholeWord() {
        let (view, delegate) = (UITextView(frame: CGRect(x: 0, y: 0, width: 390, height: 130)), Refuser())
        window.addSubview(view)
        view.text = "one two"
        view.delegate = delegate
        view.becomeFirstResponder()
        press("o+B")
        press("c+B")
        XCTAssertEqual(delegate.asked, [NSRange(location: 4, length: 3), NSRange(location: 0, length: 7)])
        XCTAssertEqual(view.text, "one two")
    }
}
