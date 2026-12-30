import XCTest
@testable import SwiftUI
@testable import UIKit

@MainActor
final class DynamicTypeTests: XCTestCase {
    override func setUp() async throws { HostText.install() }
    override func tearDown() async throws { HostText.remove() }

    private func size<V: View>(_ view: V) throws -> CGFloat {
        let label = try XCTUnwrap(views(UILabel.self, in: hosted(view)).first)
        let font = label.attributedText?.attribute(NSAttributedString.Key("NSFont"), at: 0, effectiveRange: nil) as? UIFont
        return (font ?? label.font).pointSize
    }

    /// Sizes from the Dynamic Type tables of Apple's Human Interface Guidelines.
    func testTextStylesTakeThePublishedSizes() throws {
        XCTAssertEqual(try size(Text("a").font(.body).dynamicTypeSize(.xSmall)), 14)
        XCTAssertEqual(try size(Text("a").font(.body).dynamicTypeSize(.large)), 17)
        XCTAssertEqual(try size(Text("a").font(.body).dynamicTypeSize(.xxxLarge)), 23)
        XCTAssertEqual(try size(Text("a").font(.caption).dynamicTypeSize(.accessibility5)), 43)
        XCTAssertEqual(try size(Text("a").font(.largeTitle.bold()).dynamicTypeSize(.accessibility1)), 44)
        XCTAssertEqual(try size(Text("a").dynamicTypeSize(.xLarge)), 19, "text without a font is body text")
        XCTAssertEqual(try size((Text("a").bold() + Text("b")).dynamicTypeSize(.xLarge)), 19)
    }

    func testOnlySizesMadeToScaleDoSo() throws {
        XCTAssertEqual(try size(Text("a").font(.system(size: 20)).dynamicTypeSize(.accessibility5)), 20)
        XCTAssertEqual(try size(Text("a").font(.custom("Courier", fixedSize: 20)).dynamicTypeSize(.accessibility5)), 20)
        XCTAssertEqual(try size(Text("a").font(.custom("Courier", size: 34)).dynamicTypeSize(.xLarge)), 38)
        XCTAssertEqual(
            try size(Text("a").font(.custom("Courier", size: 24, relativeTo: .caption)).dynamicTypeSize(.xLarge)), 28)
    }

    func testARangeKeepsTheSizeWithinIt() throws {
        XCTAssertEqual(try size(Text("a").dynamicTypeSize(...DynamicTypeSize.xLarge).dynamicTypeSize(.accessibility5)), 19)
        XCTAssertEqual(try size(Text("a").dynamicTypeSize(.small ... .xLarge).dynamicTypeSize(.xSmall)), 15)
        XCTAssertEqual(try size(Text("a").dynamicTypeSize(.small ... .xLarge)), 17)
    }

    private struct Metered: View {
        @ScaledMetric private var side: CGFloat = 34
        @ScaledMetric(relativeTo: .largeTitle) private var title: CGFloat = 34
        var body: some View { Color.red.frame(width: side, height: title).accessibilityIdentifier("box") }
    }

    func testAScaledMetricGrowsWithItsStyle() throws {
        let host = hosted(Metered().dynamicTypeSize(.accessibility5))
        let box = try XCTUnwrap(views(UIView.self, in: host).first { $0.accessibilityIdentifier == "box" })
        XCTAssertEqual(box.bounds.size, CGSize(width: 106, height: 60))
    }
}
