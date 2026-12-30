import XCTest
@testable import CoreGraphics
@testable import SwiftUI
@testable import UIKit

/// Expected lists were printed by the same views in Apple's SwiftUI (Mac Catalyst 27): label, value and
/// the raw trait bits of each element, with containers in braces.
@MainActor
final class AccessibilityTreeTests: XCTestCase {
    override func setUp() async throws { HostText.install() }
    override func tearDown() async throws { HostText.remove() }

    private func list<V: View>(_ view: V) -> String {
        func describe(_ element: UIAccessibilityElement) -> String {
            if let inner = element.accessibilityElements as? [UIAccessibilityElement], !element.isAccessibilityElement {
                return "{\(element.accessibilityLabel ?? "nil")\(element.accessibilityViewIsModal ? " modal" : "") "
                    + inner.map(describe).joined(separator: " ") + "}"
            }
            return "[\(element.accessibilityLabel ?? "nil")|\(element.accessibilityValue ?? "nil")|\(element.accessibilityTraits.rawValue)]"
        }
        let host = hosted(view)
        return (host.accessibilityElements as? [UIAccessibilityElement] ?? []).map(describe).joined(separator: " ")
    }

    private var pair: some View { VStack { Text("A"); Text("B") } }

    func testStacksListTheirTextsAndLayersListTheFrontFirst() {
        XCTAssertEqual(list(pair), "[A|nil|64] [B|nil|64]")
        XCTAssertEqual(list(ZStack { Text("A"); Text("B") }), "[B|nil|64] [A|nil|64]")
        XCTAssertEqual(
            list(Text("A").overlay(alignment: .top) { Text("B") }.background { Text("C") }), "[B|nil|64] [A|nil|64] [C|nil|64]")
        XCTAssertEqual(list(HStack { Text("A"); Text("B") }.onTapGesture {}), "[A|nil|64] [B|nil|64]")
    }

    func testCombineMakesOneElementOfItsChildren() {
        XCTAssertEqual(list(pair.accessibilityElement(children: .combine)), "[A, B|nil|64]")
        XCTAssertEqual(list(pair.accessibilityElement(children: .combine).accessibilityLabel(Text("L"))), "[L|nil|64]")
        XCTAssertEqual(
            list(VStack { Text("A").accessibilityAddTraits(.isHeader); Text("B").accessibilityValue(Text("v")) }
                .accessibilityElement(children: .combine)), "[A, B|v|65600]")
        XCTAssertEqual(
            list(HStack { Text("A"); Button("Go") {} }.accessibilityElement(children: .combine)), "[A, Go|nil|1]")
        XCTAssertEqual(
            list(VStack { Text("A").accessibilityHidden(true); Text("B"); Image(systemName: "star") }
                .accessibilityElement(children: .combine)), "[B|nil|64]")
        XCTAssertEqual(
            list(HStack { Image(systemName: "star"); Image(systemName: "trash") }.accessibilityElement(children: .combine)),
            "[Favorite, Trash|nil|0]")
        XCTAssertEqual(
            list(VStack { pair.accessibilityElement(children: .contain); Text("C") }.accessibilityElement(children: .combine)),
            "[C|nil|0]")
    }

    func testIgnoreDropsTheChildrenAndContainKeepsThem() {
        XCTAssertEqual(list(pair.accessibilityElement(children: .ignore)), "[nil|nil|0]")
        XCTAssertEqual(
            list(pair.accessibilityElement().accessibilityLabel(Text("L")).accessibilityValue(Text("V"))), "[L|V|0]")
        XCTAssertEqual(
            list(pair.accessibilityElement(children: .ignore).accessibilityLabel(Text("L")).accessibilityAddTraits(.isButton)),
            "[L|nil|1]")
        XCTAssertEqual(
            list(pair.accessibilityElement(children: .contain).accessibilityLabel(Text("L"))), "{L [A|nil|64] [B|nil|64]}")
        XCTAssertEqual(
            list(ZStack {
                Text("A")
                VStack { Text("B") }.accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            }), "{nil modal [B|nil|64]}")
    }

    func testLabelsValuesAndTraitsApplyToEveryElementInside() {
        XCTAssertEqual(list(pair.accessibilityLabel(Text("L"))), "[L|nil|64] [L|nil|64]")
        XCTAssertEqual(list(pair.accessibilityValue(Text("V"))), "[A|V|64] [B|V|64]")
        XCTAssertEqual(list(pair.accessibilityAddTraits(.isHeader)), "[A|nil|65600] [B|nil|65600]")
        XCTAssertEqual(list(Text("A").accessibilityLabel(Text("in")).accessibilityLabel(Text("out"))), "[out|nil|64]")
        XCTAssertEqual(list(Text("A").accessibilityRemoveTraits(.isStaticText)), "[A|nil|0]")
        XCTAssertEqual(list(Color.red.frame(width: 9, height: 9)), "")
        XCTAssertEqual(list(Color.red.frame(width: 9, height: 9).accessibilityLabel(Text("L"))), "[L|nil|0]")
    }

    func testAnAdjustableViewSaysSo() {
        XCTAssertEqual(list(pair.accessibilityAdjustableAction { _ in }), "[A|nil|4160] [B|nil|4160]")
        XCTAssertEqual(list(Color.red.frame(width: 9, height: 9).accessibilityAdjustableAction { _ in }), "[nil|nil|4096]")
    }

    func testHiddenViewsAreNotListed() {
        XCTAssertEqual(list(VStack { Text("A").accessibilityHidden(true); Text("B") }), "[B|nil|64]")
        XCTAssertEqual(
            list(VStack { Text("A").accessibilityHidden(false); Text("B") }.accessibilityHidden(true)), "")
        XCTAssertEqual(list(VStack { Text("A").opacity(0); Text("B") }), "[B|nil|64]")
        XCTAssertEqual(list(VStack { Text("A").hidden(); Text("B") }), "[B|nil|64]")
        XCTAssertEqual(list(Text(String())), "")
    }

    func testButtonsAndImages() {
        XCTAssertEqual(list(Button("Go") {}), "[Go|nil|1]")
        XCTAssertEqual(
            list(Button {} label: { HStack { Image(systemName: "star"); Text("A"); Text("B") } }), "[A, B|nil|1]")
        XCTAssertEqual(list(Button {} label: { Image(systemName: "trash") }), "[Trash|nil|1]")
        XCTAssertEqual(list(Button {} label: { Image(systemName: "trash") }.accessibilityLabel(Text("Remove"))), "[Remove|nil|1]")
        XCTAssertEqual(list(Button("Go") {}.disabled(true)), "[Go|nil|257]")
        XCTAssertEqual(list(Button("Go") {}.accessibilityAddTraits(.isSelected)), "[Go|nil|9]")
        XCTAssertEqual(list(Button("Go") {}.accessibilityAddTraits(.isToggle)), "[Go|0|9007199254740993]")
        XCTAssertEqual(list(Button("Go") {}.accessibilityAddTraits([.isToggle, .isSelected])), "[Go|1|9007199254740993]")
        XCTAssertEqual(list(Image(systemName: "star")), "[Favorite|nil|4]")
        XCTAssertEqual(list(Menu("M") { Button("x") {} }.accessibilityLabel(Text("L"))), "[L|nil|1099511627777]")
    }

    func testControls() {
        XCTAssertEqual(list(Toggle("T", isOn: .constant(true))), "[T|1|9007199254740993]")
        XCTAssertEqual(list(TextField("Prompt", text: .constant("abc"))), "[nil|abc|262144]")
        XCTAssertEqual(list(SecureField("Prompt", text: .constant("abc"))), "[nil|\u{2022}\u{2022}\u{2022}|17039360]")
        XCTAssertEqual(list(Slider(value: .constant(0.5))), "[nil|50%|4096]")
        XCTAssertEqual(list(ProgressView(value: 0.5)), "[nil|50%|512]")
        XCTAssertEqual(list(ProgressView()), "[nil|1|512]")
    }

    func testFramesAreInScreenCoordinates() throws {
        let host = hosted(
            Color.red.frame(width: 40, height: 20).accessibilityLabel(Text("L"))
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).ignoresSafeArea(), width: 200, height: 100)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        host.frame.origin = CGPoint(x: 30, y: 50)
        window.addSubview(host)
        host.renderNow()
        let element = try XCTUnwrap(host.accessibilityElements?.first as? UIAccessibilityElement)
        XCTAssertEqual(element.accessibilityFrame, CGRect(x: 30, y: 50, width: 40, height: 20))
    }
}
