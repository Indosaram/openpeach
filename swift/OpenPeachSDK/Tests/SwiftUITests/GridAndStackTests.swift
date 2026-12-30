import XCTest
@testable import CoreGraphics
@testable import SwiftUI
@testable import UIKit

/// Every expected frame here was read from Apple's SwiftUI (Mac Catalyst 27) for the same views in a
/// 300x400 box.
@MainActor
final class GridAndStackTests: XCTestCase {
    override func setUp() async throws { HostText.install() }
    override func tearDown() async throws { HostText.remove() }

    private static let colors: [UIColor] = [.red, .green, .blue, .yellow, .orange, .purple]

    private func cell(_ index: Int, _ width: CGFloat? = nil, _ height: CGFloat? = nil) -> _FrameModifierView<Color> {
        Color(Self.colors[index]).frame(width: width, height: height)
    }

    /// The frames of the colored cells, by color.
    private func frames<V: View>(_ view: V, _ count: Int) throws -> [CGRect] {
        let host = hosted(view.ignoresSafeArea().frame(width: 300, height: 400), width: 300, height: 400)
        return try Self.colors.prefix(count).map { color in
            let found = try XCTUnwrap(views(UIView.self, in: host).first { $0.backgroundColor == color })
            return found.convert(found.bounds, to: host)
        }
    }

    private func grid(_ items: [GridItem], _ alignment: HorizontalAlignment = .center) throws -> [CGRect] {
        try frames(LazyVGrid(columns: items, alignment: alignment, spacing: 5) {
            cell(0, nil, 20); cell(1, 10, 30); cell(2, nil, 10); cell(3, nil, 10); cell(4, nil, 10)
        }, 5)
    }

    func testAdaptiveColumnsShareTheWidth() throws {
        XCTAssertEqual(try grid([GridItem(.adaptive(minimum: 130), spacing: 20, alignment: .top)]), [
            CGRect(x: 0, y: 170, width: 140, height: 20), CGRect(x: 225, y: 170, width: 10, height: 30),
            CGRect(x: 0, y: 205, width: 140, height: 10), CGRect(x: 160, y: 205, width: 140, height: 10),
            CGRect(x: 0, y: 220, width: 140, height: 10),
        ])
        XCTAssertEqual(try grid([GridItem(.adaptive(minimum: 80, maximum: 90), spacing: 10)]).map(\.minX), [5, 145, 205, 5, 105])
        XCTAssertEqual(try grid([GridItem(.adaptive(minimum: 80, maximum: 90), spacing: 10)], .leading).map(\.minX), [0, 100, 200, 0, 100])
    }

    func testMixedColumnsTakeTheirShare() throws {
        XCTAssertEqual(try grid([GridItem(.fixed(50)), GridItem(.flexible(), alignment: .bottomTrailing)]), [
            CGRect(x: 0, y: 175, width: 50, height: 20), CGRect(x: 290, y: 170, width: 10, height: 30),
            CGRect(x: 0, y: 205, width: 50, height: 10), CGRect(x: 58, y: 205, width: 242, height: 10),
            CGRect(x: 0, y: 220, width: 50, height: 10),
        ])
        let limited = try grid([GridItem(.flexible(maximum: 60)), GridItem(.flexible(minimum: 200)), GridItem(.flexible())])
        XCTAssertEqual([limited[0], limited[4], limited[2]].map(\.width), [60, 200, 24])
        let mixed = try grid([GridItem(.fixed(50), spacing: 3), GridItem(.adaptive(minimum: 60), spacing: 7), GridItem(.flexible())])
        XCTAssertEqual([mixed[0], mixed[4], mixed[2]].map { [$0.minX, $0.width] }, [[0, 50], [53, 120], [180, 120]])
        XCTAssertEqual(try grid([GridItem(.fixed(50)), GridItem(.fixed(60))]).map(\.minX), [91, 174, 91, 149, 91])
    }

    func testRowsOfAHorizontalGrid() throws {
        let frames = try frames(LazyHGrid(rows: [GridItem(.fixed(50)), GridItem(.flexible(), alignment: .leading)], spacing: 4) {
            cell(0, 20, 10); cell(1, 10, 30); cell(2, 10, 10)
        }, 3)
        XCTAssertEqual(frames, [
            CGRect(x: 133, y: 20, width: 20, height: 10), CGRect(x: 133, y: 214, width: 10, height: 30),
            CGRect(x: 157, y: 20, width: 10, height: 10),
        ])
    }

    func testACellKeepsItsModifiers() throws {
        let host = hosted(LazyVGrid(columns: [GridItem(.adaptive(minimum: 130))]) {
            VStack(alignment: .leading, spacing: 3) { Text("A").font(.caption); Text("B") }
                .padding(9).overlay { Color(UIColor.red) }
        }, width: 300)
        let (first, second) = (try XCTUnwrap(label("A", in: host)), try XCTUnwrap(label("B", in: host)))
        XCTAssertLessThan(first.font.pointSize, second.font.pointSize)
        XCTAssertEqual(second.convert(second.bounds, to: host).minY - first.convert(first.bounds, to: host).maxY, 3, accuracy: 0.1)
        let cover = try XCTUnwrap(views(UIView.self, in: host).first { $0.backgroundColor == .red })
        let covered = cover.convert(cover.bounds, to: host)
        XCTAssertEqual(first.convert(first.bounds, to: host).minX - covered.minX, 9)
        XCTAssertEqual(covered.height, first.bounds.height + second.bounds.height + 3 + 18, accuracy: 0.1)
    }

    func testAZStackIsAsLargeAsItsLargestChild() throws {
        let stack = ZStack { Color(UIColor.green); VStack { cell(0, 50, 20); cell(2, 60, 30) } }
        XCTAssertEqual(try frames(stack, 3), [
            CGRect(x: 125, y: 171, width: 50, height: 20), CGRect(x: 0, y: 0, width: 300, height: 400),
            CGRect(x: 120, y: 199, width: 60, height: 30),
        ])
        XCTAssertEqual(try frames(ScrollView { stack }, 3), [
            CGRect(x: 125, y: 0, width: 50, height: 20), CGRect(x: 0, y: 0, width: 300, height: 58),
            CGRect(x: 120, y: 28, width: 60, height: 30),
        ])
        XCTAssertEqual(try frames(ScrollView { Color(UIColor.green); cell(0, 50, 20) }, 2), [
            CGRect(x: 125, y: 18, width: 50, height: 20), CGRect(x: 0, y: 0, width: 300, height: 10),
        ])
    }

    func testATranslucentBackgroundInAZStackShows() {
        let host = hosted(ZStack { Color.green; Text("A").background(Color.red.opacity(0.5)) })
        XCTAssertTrue(views(UIView.self, in: host).contains { abs(($0.backgroundColor?.cgColor.alpha ?? 0) - 0.5) < 0.01 })
    }

    func testTransformsApplyInOrderAndAroundTheirAnchor() throws {
        let box = cell(0, 20, 10)
        XCTAssertEqual(try frames(box.offset(x: 50).rotationEffect(.degrees(90)), 1)[0].integral, CGRect(x: 145, y: 240, width: 10, height: 20))
        XCTAssertEqual(try frames(box.rotationEffect(.degrees(90)).offset(x: 50), 1)[0].integral, CGRect(x: 195, y: 190, width: 10, height: 20))
        XCTAssertEqual(try frames(box.scaleEffect(2, anchor: .topLeading), 1), [CGRect(x: 140, y: 195, width: 40, height: 20)])
        XCTAssertEqual(
            try frames(box.offset(x: 30).scaleEffect(x: 2, y: 3, anchor: .bottomTrailing), 1), [CGRect(x: 180, y: 175, width: 40, height: 30)])
    }

    func testATextMakesRoomForItsMinimumLines() throws {
        func height<V: View>(_ view: V) -> CGFloat {
            let host = hosted(VStack(spacing: 0) { cell(0, nil, 1); view; cell(2, nil, 1) })
            let edges = [UIColor.red, .blue].compactMap { color in views(UIView.self, in: host).first { $0.backgroundColor == color } }
            return edges[1].convert(edges[1].bounds, to: host).minY - edges[0].convert(edges[0].bounds, to: host).maxY
        }
        let three = height(Text("a\na\na"))
        XCTAssertGreaterThan(three, height(Text("a")) * 2)
        XCTAssertEqual(height(Text("a").lineLimit(3, reservesSpace: true)), three)
        XCTAssertEqual(height(Text("a").lineLimit(3...5)), three)
        XCTAssertEqual(height(Text("a").lineLimit(3...)), three)
        XCTAssertEqual(height(Text("a").lineLimit(3)), height(Text("a")))
        XCTAssertEqual(height(Text("a").lineLimit(3...).lineLimit(1)), three, "the inner limit counts")
        XCTAssertEqual(try XCTUnwrap(label("a", in: hosted(Text("a").lineLimit(3...)))).frame.minY, 0)
    }
}

/// Frames measured the same way: a view in the middle of a 300x400 box.
@MainActor
final class ViewThatFitsTests: XCTestCase {
    override func setUp() async throws { HostText.install() }
    override func tearDown() async throws { HostText.remove() }

    private static let colors: [UIColor] = [.red, .green, .blue, .yellow]

    private func cell(_ index: Int, _ width: CGFloat?, _ height: CGFloat?) -> _FrameModifierView<Color> {
        Color(Self.colors[index]).frame(width: width, height: height)
    }

    /// The frames of the cells that are drawn, by color.
    private func frames<V: View>(_ view: V) -> [Int: CGRect] {
        let host = hosted(view.ignoresSafeArea().frame(width: 300, height: 400), width: 300, height: 400)
        let shown = views(UIView.self, in: host).compactMap { found in
            Self.colors.firstIndex(of: found.backgroundColor ?? .clear).map { ($0, found.convert(found.bounds, to: host)) }
        }
        return Dictionary(shown, uniquingKeysWith: { first, _ in first })
    }

    func testTheFirstChildThatFitsIsDrawn() {
        XCTAssertEqual(frames(ViewThatFits(in: .horizontal) { cell(0, 200, 20); cell(1, 80, 30); cell(2, 40, 10) }.frame(width: 100)),
                       [1: CGRect(x: 110, y: 185, width: 80, height: 30)])
        XCTAssertEqual(frames(ViewThatFits(in: .horizontal) { cell(0, 200, 20); cell(1, 180, 30) }.frame(width: 100)),
                       [1: CGRect(x: 60, y: 185, width: 180, height: 30)], "the last one if none fits")
        XCTAssertEqual(frames(ViewThatFits(in: .vertical) { cell(0, 200, 90); cell(1, 80, 30) }.frame(width: 100, height: 50)),
                       [1: CGRect(x: 110, y: 185, width: 80, height: 30)])
        XCTAssertEqual(frames(ViewThatFits { cell(0, 200, 20); cell(1, 80, 90); cell(2, 50, 40) }.frame(width: 100, height: 50)),
                       [2: CGRect(x: 125, y: 180, width: 50, height: 40)])
        XCTAssertEqual(frames(ViewThatFits(in: .vertical) { cell(0, 50, 90); ScrollView { cell(1, 50, 90) } }.frame(width: 100, height: 50)),
                       [1: CGRect(x: 125, y: 175, width: 50, height: 90)])
    }

    func testTheChosenChildGetsTheWholeOffer() {
        let side = { (width: CGFloat) in
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 0) { self.cell(0, width, 20); Spacer(minLength: 0); self.cell(1, width, 20) }
                VStack(spacing: 0) { self.cell(2, 60, 20); self.cell(3, 60, 20) }
            }
            .frame(width: 100)
        }
        XCTAssertEqual(frames(side(30)), [0: CGRect(x: 100, y: 190, width: 30, height: 20), 1: CGRect(x: 170, y: 190, width: 30, height: 20)])
        XCTAssertEqual(frames(side(60)), [2: CGRect(x: 120, y: 180, width: 60, height: 20), 3: CGRect(x: 120, y: 200, width: 60, height: 20)])
    }

    func testItAsksForTheRoomAStackLeaves() {
        XCTAssertEqual(
            frames(HStack(spacing: 0) { ViewThatFits(in: .horizontal) { cell(0, 280, 20); cell(1, 80, 30) }; cell(2, 50, 10) }),
            [1: CGRect(x: 85, y: 185, width: 80, height: 30), 2: CGRect(x: 165, y: 195, width: 50, height: 10)])
        XCTAssertEqual(
            frames(VStack(spacing: 0) { ViewThatFits(in: .horizontal) { cell(0, 350, 20); cell(1, 280, 30) }; cell(2, 50, 10) }),
            [1: CGRect(x: 10, y: 180, width: 280, height: 30), 2: CGRect(x: 125, y: 210, width: 50, height: 10)])
        XCTAssertEqual(frames(ViewThatFits(in: .horizontal) { cell(0, 350, 20); cell(1, 80, 30) }.fixedSize()),
                       [0: CGRect(x: -25, y: 190, width: 350, height: 20)])
    }

    func testOnlyTheChosenChildAppears() {
        var log: [String] = []
        func content(_ room: CGFloat) -> some View {
            ViewThatFits(in: .horizontal) {
                cell(0, 200, 20).onAppear { log.append("wide") }.onDisappear { log.append("wide gone") }
                cell(1, 80, 20).onAppear { log.append("narrow") }
            }
            .frame(width: room)
        }
        let host = _UIHostingView(rootView: content(100))
        host.frame = CGRect(x: 0, y: 0, width: 300, height: 400)
        host.renderNow()
        XCTAssertEqual(log, ["narrow"])
        host.rootView = content(250)
        host.renderNow()
        XCTAssertEqual(log, ["narrow", "wide"])
        host.rootView = content(100)
        host.renderNow()
        XCTAssertEqual(log.sorted(), ["narrow", "narrow", "wide", "wide gone"])
    }

    func testAChildOfALayoutOrGridAppears() {
        var log: [String] = []
        let host = _UIHostingView(rootView: VStack {
            AnyLayout(HStackLayout()) { cell(0, 20, 20).onAppear { log.append("layout") } }
            LazyVGrid(columns: [GridItem()]) { cell(1, 20, 20).onAppear { log.append("grid") } }
        })
        host.frame = CGRect(x: 0, y: 0, width: 300, height: 400)
        host.renderNow()
        host.renderNow()
        XCTAssertEqual(log.sorted(), ["grid", "layout"])
    }

    func testAFrameTakesItsIdealLengthWithoutAnOffer() {
        let flexible = cell(0, nil, nil).frame(minWidth: 20, idealWidth: 70, maxWidth: .infinity, minHeight: 5, idealHeight: 33, maxHeight: 50)
        XCTAssertEqual(frames(HStack(spacing: 0) { flexible }.fixedSize()), [0: CGRect(x: 115, y: 183.5, width: 70, height: 33)])
        XCTAssertEqual(frames(cell(0, nil, nil).frame(idealWidth: 70, idealHeight: 33).fixedSize()),
                       [0: CGRect(x: 115, y: 183.5, width: 70, height: 33)])
        XCTAssertEqual(frames(cell(0, nil, nil).frame(idealWidth: 70, idealHeight: 33)), [0: CGRect(x: 0, y: 0, width: 300, height: 400)])
        XCTAssertEqual(frames(cell(0, 30, 10).frame(minWidth: 90, idealWidth: 100).background(Color(Self.colors[1])).fixedSize()),
                       [0: CGRect(x: 135, y: 195, width: 30, height: 10), 1: CGRect(x: 100, y: 195, width: 100, height: 10)])
    }
}

/// Sizes measured the same way, for an image of 40x20 points.
@MainActor
final class ImageSizeTests: XCTestCase {
    private func size<V: View>(_ view: V) throws -> CGSize {
        let host = hosted(view, width: 300, height: 400)
        let image = try XCTUnwrap(views(UIImageView.self, in: host).first)
        return image.convert(image.bounds, to: host).size
    }

    private let image = Image(uiImage: UIImage(openPeachRecordedShapes: [], size: CGSize(width: 40, height: 20)))

    func testAnImageTakesTheSizeAppleGivesIt() throws {
        XCTAssertEqual(try size(image), CGSize(width: 40, height: 20))
        XCTAssertEqual(try size(image.resizable()), CGSize(width: 300, height: 400))
        XCTAssertEqual(try size(image.resizable().scaledToFit()), CGSize(width: 300, height: 150))
        XCTAssertEqual(try size(image.resizable().scaledToFill()), CGSize(width: 800, height: 400))
        XCTAssertEqual(try size(image.resizable().scaledToFit().frame(maxHeight: 50)), CGSize(width: 100, height: 50))
        XCTAssertEqual(try size(image.resizable().frame(width: 60)), CGSize(width: 60, height: 400))
        XCTAssertEqual(try size(image.resizable().scaledToFill().frame(width: 30, height: 30).clipped()), CGSize(width: 60, height: 30))
        XCTAssertEqual(try size(ScrollView { image.resizable() }), CGSize(width: 300, height: 20))
        XCTAssertEqual(try size(ScrollView { image.resizable().scaledToFit() }), CGSize(width: 300, height: 150))
    }
}
