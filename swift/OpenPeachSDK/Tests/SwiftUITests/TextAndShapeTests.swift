import XCTest
@testable import CoreGraphics
@testable import QuartzCore
@testable import SwiftUI
@testable import UIKit

@MainActor
final class TextAndShapeTests: XCTestCase {
    override func setUp() async throws { HostText.install() }
    override func tearDown() async throws { HostText.remove() }

    private let long = "Several words that need more than one line in a narrow column of text"

    private func height<V: View>(_ view: V) throws -> CGFloat {
        let host = hosted(view.frame(width: 160))
        return try XCTUnwrap(views(UILabel.self, in: host).first).bounds.height
    }

    // MARK: Text

    func testLineSpacingAddsSpaceBetweenLines() throws {
        XCTAssertGreaterThan(try height(Text(long).lineSpacing(10)), try height(Text(long)) + 10)
    }

    func testLineHeightSetsTheDistanceBetweenLines() throws {
        let tight = try height(Text(long).lineHeight(.exact(points: 20)))
        let loose = try height(Text(long).lineHeight(.exact(points: 40)))
        XCTAssertEqual(loose, tight * 2, accuracy: 1)
    }

    func testKerningWidensText() throws {
        let plain = try XCTUnwrap(label("kerning", in: hosted(Text("kerning"))))
        let spaced = try XCTUnwrap(label("kerning", in: hosted(VStack { Text("kerning") }.kerning(3))))
        XCTAssertGreaterThan(spaced.bounds.width, plain.bounds.width + 3 * 5)
    }

    func testTruncationModeReachesTheLabel() throws {
        func lineBreak(_ mode: Text.TruncationMode) throws -> UILabel {
            try XCTUnwrap(views(UILabel.self, in: hosted(Text(long).lineLimit(1).truncationMode(mode))).first)
        }
        XCTAssertTrue(try lineBreak(.head).lineBreakMode == .byTruncatingHead)
        XCTAssertTrue(try lineBreak(.middle).lineBreakMode == .byTruncatingMiddle)
        XCTAssertTrue(try lineBreak(.tail).lineBreakMode == .byTruncatingTail)
    }

    func testAWordBesideASpacerKeepsItsWholeWidth() throws {
        let alone = try XCTUnwrap(label("System", in: hosted(Text("System"))))
        let host = hosted(HStack { Text("Theme"); Spacer(); Text("System"); Image(systemName: "chevron.right") })
        let inRow = try XCTUnwrap(label("System", in: host))
        XCTAssertGreaterThanOrEqual(inRow.bounds.width, alone.bounds.width)
    }

    func testStyledTextsJoinAndKeepTheirWeights() throws {
        let host = hosted(Text("Go to ") + Text("Settings").fontWeight(.semibold))
        let text = try XCTUnwrap(label("Go to Settings", in: host)?.attributedText)
        let font = try XCTUnwrap(
            text.attributes(at: 8, effectiveRange: nil).values.compactMap { $0 as? UIFont }.first
        )
        XCTAssertEqual(font, UIFont.systemFont(ofSize: 17, weight: .semibold))
    }

    func testCustomFontKeepsItsNameAndWeight() {
        let font = Font.custom("Body", fixedSize: 15).weight(.semibold).uiFont
        XCTAssertEqual(font.pointSize, 15)
        XCTAssertNotEqual(font, Font.custom("Body", size: 15).uiFont, "the weight is part of the font")
        XCTAssertEqual(Font.custom("Body", size: 15, relativeTo: .body).uiFont, Font.custom("Body", fixedSize: 15).uiFont)
        XCTAssertEqual(Font.custom("Body", fixedSize: 15)._scaled(for: .accessibility5).uiFont.pointSize, 15)
        XCTAssertGreaterThan(Font.custom("Body", size: 15)._scaled(for: .accessibility5).uiFont.pointSize, 15)
    }

    // MARK: Text fields and images

    func testOnlyABorderedTextFieldDrawsABox() throws {
        for scheme in [ColorScheme.light, .dark] {
            func box<V: View>(_ field: V) throws -> _TextEntryView {
                try XCTUnwrap(views(_TextEntryView.self, in: hosted(field.environment(\.colorScheme, scheme))).first)
            }
            for plain in [try box(TextField("a", text: .constant(""))),
                          try box(TextField("a", text: .constant("")).textFieldStyle(.plain)),
                          try box(SecureField("a", text: .constant("")).textFieldStyle(.plain))] {
                XCTAssertEqual(plain.backgroundColor?.cgColor.alpha ?? 0, 0, "\(scheme)")
                XCTAssertEqual(plain.layer.borderWidth, 0)
            }
            let bordered = try box(TextField("a", text: .constant("")).textFieldStyle(.roundedBorder))
            XCTAssertNotNil(bordered.backgroundColor)
            XCTAssertGreaterThan(bordered.layer.borderWidth, 0)
        }
    }

    func testVerticalTextFieldGrowsUpToItsLineLimit() throws {
        func height(_ limit: Int?) throws -> CGFloat {
            let field = TextField(String(), text: .constant(long + long), axis: .vertical).lineLimit(limit).frame(width: 160)
            return try XCTUnwrap(views(_TextEntryView.self, in: hosted(field)).first).bounds.height
        }
        XCTAssertGreaterThan(try height(3), try height(1) * 2)
        XCTAssertGreaterThan(try height(nil), try height(3))
    }

    func testThePromptKeepsItsColor() throws {
        let host = hosted(TextField("x", text: .constant(""), prompt: Text("Ask").foregroundStyle(Color.red)))
        XCTAssertEqual(try XCTUnwrap(label("Ask", in: host)).textColor, Color.red.uiColor)
    }

    /// Expected values were read from the screen of an iOS 27.2 simulator.
    func testHierarchicalStylesTakeAShareOfWhatIsAround() throws {
        let red = UIColor.red
        for (scheme, style) in [(ColorScheme.light, UIUserInterfaceStyle.light), (.dark, .dark)] {
            let traits = UITraitCollection(userInterfaceStyle: style)
            func color<V: View>(_ view: V) throws -> UIColor {
                let host = hosted(view.environment(\.colorScheme, scheme))
                return try XCTUnwrap(label("T", in: host)?.textColor)
            }
            let text = Text("T")
            XCTAssertEqual(try color(text.foregroundStyle(.secondary)), UIColor.secondaryLabel.resolvedColor(with: traits))
            XCTAssertEqual(try color(HStack { text }.foregroundStyle(.tertiary)), UIColor.tertiaryLabel.resolvedColor(with: traits))
            for (share, view) in [(0.5, HStack { text.foregroundStyle(.secondary) }), (0.25, HStack { text.foregroundStyle(.tertiary) }),
                                  (0.18, HStack { text.foregroundStyle(.quaternary) })] {
                XCTAssertEqual(try color(view.foregroundStyle(Color(red))), red.withAlphaComponent(share))
            }
            let gray = UIColor.label.resolvedColor(with: traits).withAlphaComponent(0.5)
            XCTAssertEqual(try color(List { text.foregroundStyle(.secondary) }), gray, "a list's texts are neutral")
            XCTAssertEqual(try color(List { text.foregroundStyle(Color.secondary) }), UIColor.secondaryLabel.resolvedColor(with: traits))
        }
    }

    func testDividersAreLighterOnGlass() throws {
        func line<V: View>(_ view: V) throws -> CGFloat {
            let host = hosted(view.environment(\.colorScheme, .light))
            let hairline = 1 / UIScreen.main.scale
            let views = sequence(state: [host as UIView]) { (queue: inout [UIView]) -> UIView? in
                guard let next = queue.popLast() else { return nil }
                queue += next.subviews
                return next
            }
            let divider = try XCTUnwrap(views.first { abs($0.bounds.height - hairline) < 1e-4 && ($0.backgroundColor?.cgColor.alpha ?? 0) > 0 })
            return try XCTUnwrap(divider.backgroundColor).cgColor.alpha
        }
        // The screen of an iOS 27.2 simulator: 198 on white, and 25 less than the ground on glass.
        XCTAssertEqual(try line(Divider()), 0.29, accuracy: 0.001)
        XCTAssertEqual(try line(VStack { Divider() }.glassEffect(.regular, in: Rectangle())), 0.137, accuracy: 0.001)
    }

    func testTemplateImagesTakeTheForegroundColor() throws {
        let image = Image(systemName: "star")
        for (scheme, style) in [(ColorScheme.light, UIUserInterfaceStyle.light), (.dark, .dark)] {
            let template = hosted(image.renderingMode(.template).foregroundColor(.red).environment(\.colorScheme, scheme))
            XCTAssertEqual(
                try XCTUnwrap(views(UIImageView.self, in: template).first).tintColor,
                Color.red.uiColor.resolvedColor(with: UITraitCollection(userInterfaceStyle: style)))
        }
    }

    // MARK: Shapes

    private func shapeLayers(_ layer: CALayer) -> [CAShapeLayer] {
        ((layer as? CAShapeLayer).map { [$0] } ?? []) + (layer.sublayers ?? []).flatMap(shapeLayers)
    }

    func testTrimmedPathKeepsTheAskedFractionOfALine() {
        var path = Path()
        path.move(to: .zero)
        path.addLine(to: CGPoint(x: 100, y: 0))
        path.addLine(to: CGPoint(x: 100, y: 100))
        let half = path.trimmedPath(from: 0.25, to: 0.75).boundingRect
        XCTAssertEqual(half.minX, 50, accuracy: 0.01)
        XCTAssertEqual(half.maxX, 100, accuracy: 0.01)
        XCTAssertEqual(half.maxY, 50, accuracy: 0.01)
        XCTAssertTrue(path.trimmedPath(from: 0.5, to: 0.5).isEmpty)
    }

    func testTrimmingACircleIsMeasuredAlongItsOutline() {
        let quarter = Path(ellipseIn: CGRect(x: 0, y: 0, width: 100, height: 100)).trimmedPath(from: 0, to: 0.25)
        let box = quarter.boundingRect
        XCTAssertEqual(box.width, 50, accuracy: 0.5)
        XCTAssertEqual(box.height, 50, accuracy: 0.5)
    }

    func testUnevenRoundedRectangleRoundsEachCornerByItself() throws {
        let shape = UnevenRoundedRectangle(topLeadingRadius: 40, style: .circular)
        let host = hosted(shape.fill(Color.red).frame(width: 100, height: 100))
        let path = try XCTUnwrap(shapeLayers(host.layer).compactMap(\.path).first)
        // The points where the outline starts, bends and ends.
        let points = path.elements.compactMap(\.points.last)
        XCTAssertFalse(points.contains(.zero), "the rounded corner is cut away")
        for corner in [CGPoint(x: 40, y: 0), CGPoint(x: 0, y: 40), CGPoint(x: 100, y: 0), CGPoint(x: 100, y: 100),
                       CGPoint(x: 0, y: 100)] {
            XCTAssertTrue(points.contains { hypot($0.x - corner.x, $0.y - corner.y) < 0.01 }, "\(corner)")
        }
    }

    func testAStrokedShapeIsDrawnAsALineWithoutFill() throws {
        let host = hosted(Circle().trim(from: 0, to: 0.5).stroke(Color.red, lineWidth: 4).frame(width: 40, height: 40))
        let stroked = try XCTUnwrap(shapeLayers(host.layer).first { $0.path != nil })
        XCTAssertEqual(stroked.lineWidth, 4)
        XCTAssertNotNil(stroked.strokeColor)
        XCTAssertEqual(stroked.fillColor?.alpha ?? 0, 0)
    }

    func testATextInsideATextKeepsItsStyle() throws {
        let name = Text("session.ts").foregroundStyle(Color.red)
        let inner = Text("src/\(name) \(2)")._resolvedRuns()
        XCTAssertEqual(inner.map(\.content), ["src/", "session.ts", " 2"])
        XCTAssertNotNil(inner[1].foregroundColorOverride)
        XCTAssertNil(inner[0].foregroundColorOverride)
    }

    func testABuilderTakesMoreThanTenViews() {
        let host = hosted(VStack(spacing: 0) {
            Text("1"); Text("2"); Text("3"); Text("4"); Text("5"); Text("6")
            Text("7"); Text("8"); Text("9"); Text("10"); Text("11"); Text("12")
        })
        XCTAssertEqual(views(UILabel.self, in: host).compactMap(\.text), (1...12).map(String.init))
    }

    func testLazyVStackFillsProposedWidthWithLeadingAlignment() throws {
        let host = hosted(
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    Text("Empty").padding(.leading, 15)
                }
            }
            .frame(width: 300, height: 200)
        )
        let scroll = try XCTUnwrap(views(UIScrollView.self, in: host).first)
        let textLabel = try XCTUnwrap(label("Empty", in: host))
        let origin = textLabel.convert(CGPoint.zero, to: scroll)
        XCTAssertEqual(origin.x, 15, accuracy: 0.5)
    }

    func testVStackDefaultSpacingOmitsGapNextToSpacer() throws {
        let host = hosted(
            VStack {
                Spacer()
                Color.red.frame(width: 40, height: 40)
                Spacer()
                Color.blue.frame(width: 100, height: 40)
            }
            .frame(width: 200, height: 200)
        )
        let red = try XCTUnwrap(views(UIView.self, in: host).first { $0.backgroundColor == Color.red.uiColor })
        let blue = try XCTUnwrap(views(UIView.self, in: host).first { $0.backgroundColor == Color.blue.uiColor })
        let redY = red.convert(CGPoint.zero, to: host).y
        let blueY = blue.convert(CGPoint.zero, to: host).y
        // 40pt red box centered in 160pt above blue footer -> blueY - redY == 100pt (60pt top + 40pt red + 60pt bottom).
        XCTAssertEqual(blueY - redY, 100, accuracy: 0.5)
    }

    func testSectionInsideLazyVStackInheritsParentZeroSpacing() throws {
        let host = hosted(
            LazyVStack(alignment: .leading, spacing: 0) {
                Section {
                    Color.red.frame(width: 100, height: 44)
                    Color.green.frame(width: 100, height: 44)
                } header: {
                    Color.blue.frame(width: 100, height: 40)
                }
            }
            .frame(width: 200, height: 200, alignment: .topLeading)
        )
        let blueY = try XCTUnwrap(views(UIView.self, in: host).first { $0.backgroundColor == Color.blue.uiColor }).convert(CGPoint.zero, to: host).y
        let redY = try XCTUnwrap(views(UIView.self, in: host).first { $0.backgroundColor == Color.red.uiColor }).convert(CGPoint.zero, to: host).y
        let greenY = try XCTUnwrap(views(UIView.self, in: host).first { $0.backgroundColor == Color.green.uiColor }).convert(CGPoint.zero, to: host).y
        XCTAssertEqual(redY - blueY, 40, accuracy: 0.5)
        XCTAssertEqual(greenY - blueY, 84, accuracy: 0.5)
    }

    func testFlexibleFrameWithZeroMinWidthDoesNotExpandForOverflowingFixedSizeChild() throws {
        let host = hosted(
            HStack(spacing: 0) {
                ForEach(0..<4, id: \.self) { idx in
                    VStack(spacing: 0) {
                        if idx == 1 {
                            Color.red.frame(width: 80, height: 10).fixedSize()
                        }
                        Color.blue.frame(height: 20)
                    }
                    .frame(minWidth: 0, maxWidth: .infinity)
                }
            }
            .frame(width: 120, height: 40)
        )
        let bars = views(UIView.self, in: host).filter { $0.backgroundColor == Color.blue.uiColor }
        XCTAssertEqual(bars.count, 4)
        for bar in bars {
            XCTAssertEqual(bar.bounds.width, 30, accuracy: 0.5)
        }
    }

    func testPlainTextFieldHasMinimumIOSHeightOf22Points() throws {
        let host = hosted(TextField("Search", text: .constant("")).font(.system(size: 14)).frame(width: 200))
        let entry = try XCTUnwrap(views(_TextEntryView.self, in: host).first)
        XCTAssertEqual(entry.bounds.height, 22, accuracy: 0.5)
    }
}
