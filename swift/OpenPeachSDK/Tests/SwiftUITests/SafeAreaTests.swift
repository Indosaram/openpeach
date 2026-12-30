import OpenPeachCommit
import XCTest
@testable import CoreGraphics
@testable import SwiftUI
@testable import UIKit

/// Every expected frame was read from Apple's SwiftUI (Mac Catalyst 27) for the same views in a 300x400
/// window; only the size of the top inset differs.
@MainActor
final class SafeAreaTests: XCTestCase {
    override func setUp() async throws { HostText.install() }
    override func tearDown() async throws { HostText.remove() }

    private static let colors: [UIColor] = [.red, .green, .blue]
    private let top = UIScreen.main.safeAreaInsets.top
    private let bottom = 400 - UIScreen.main.safeAreaInsets.bottom

    private nonisolated static func fill(_ index: Int) -> Color { Color([UIColor.red, .green, .blue][index]) }
    private nonisolated static func box(_ index: Int, _ width: CGFloat, _ height: CGFloat) -> _FrameModifierView<Color> {
        fill(index).frame(width: width, height: height)
    }

    private func frame<V: View>(_ index: Int, in view: V) throws -> CGRect {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 300, height: 400))
        let host = _UIHostingView(rootView: view)
        host.frame = window.bounds
        window.addSubview(host)
        window.makeKeyAndVisible()
        host.renderNow()
        let found = try XCTUnwrap(views(UIView.self, in: host).first { $0.backgroundColor == Self.colors[index] })
        return found.convert(found.bounds, to: window)
    }

    private var column: some View {
        VStack(spacing: 0) { Self.box(0, 50, 20); Spacer(); Self.box(1, 60, 30) }
    }

    /// Apple's UIColor gives system colors other values on elevated surfaces, in dark mode only.
    func testASheetIsAnElevatedSurface() throws {
        for (scheme, style) in [(ColorScheme.light, UIUserInterfaceStyle.light), (.dark, .dark)] {
            let host = hosted(
                Color(UIColor.systemBackground).frame(width: 11, height: 11)
                    .sheet(isPresented: .constant(true)) { Color(UIColor.systemBackground).frame(width: 13, height: 13) }
                    .environment(\.colorScheme, scheme))
            func background(_ size: CGFloat) throws -> UIColor {
                let found = try XCTUnwrap(views(UIView.self, in: host).first { $0.bounds.width == size && $0.backgroundColor.map { $0 != .clear } == true })
                return try XCTUnwrap(found.backgroundColor).resolvedColor(with: found.traitCollection)
            }
            func expected(_ level: UIUserInterfaceLevel) -> UIColor {
                UIColor.systemBackground.resolvedColor(with: UITraitCollection(traitsFrom: [
                    UITraitCollection(userInterfaceStyle: style), UITraitCollection(userInterfaceLevel: level),
                ]))
            }
            XCTAssertEqual(try background(11), expected(.base))
            XCTAssertEqual(try background(13), expected(.elevated))
        }
    }

    /// Compared with a drawing by Apple's SwiftUI: 4 points of each end are cut off, and most of the corners with them.
    func testAScrollViewCutsOffARoundedGroupThatIsWiderThanItself() throws {
        let host = hosted(ScrollView {
            LazyVStack(spacing: 0) {
                Color.clear.frame(height: 40).padding(4)
                    .background(Color(UIColor.red), in: RoundedRectangle(cornerRadius: 10)).padding(.horizontal, -4)
            }
        }.padding(20), width: 300, height: 400)
        let scroll = try XCTUnwrap(views(UIScrollView.self, in: host).first)
        let group = try XCTUnwrap(views(_OpenPeachShapeView.self, in: scroll).first)
        let outline = try XCTUnwrap(views(UIView.self, in: group).lazy.flatMap { [$0.layer] + ($0.layer.sublayers ?? []) }
            .compactMap { ($0 as? CAShapeLayer)?.path }.first)
        XCTAssertEqual(outline.boundingBox.size, group.bounds.size)
        XCTAssertFalse(outline.contains(CGPoint(x: 2, y: 2)), "the corner is round")
        XCTAssertTrue(outline.contains(CGPoint(x: 4, y: 4)))
        let frame = group.convert(group.bounds, to: scroll)
        XCTAssertTrue(scroll.clipsToBounds)
        XCTAssertEqual([frame.minX, frame.maxX], [-4, scroll.bounds.width + 4])
    }

    func testTheKeyboardMovesContentUnlessItIsIgnored() throws {
        let column = { VStack(spacing: 0) { Spacer(); Color(UIColor.red).frame(width: 20, height: 30) } }
        func bottom<V: View>(_ view: V, keyboard: Bool) throws -> CGFloat {
            let host = _UIHostingView(rootView: view)
            host.frame = CGRect(x: 0, y: 0, width: 300, height: 400)
            defer { UIKeyboardState.shared.hide(screenBounds: host.bounds) }
            if keyboard { UIKeyboardState.shared.show(height: 150, screenBounds: host.bounds) }
            host.renderNow()
            let cell = try XCTUnwrap(views(UIView.self, in: host).first { $0.backgroundColor == .red })
            return cell.convert(cell.bounds, to: host).maxY
        }
        XCTAssertEqual(try bottom(column(), keyboard: false), 400)
        XCTAssertEqual(try bottom(column(), keyboard: true), 250)
        XCTAssertEqual(try bottom(column().ignoresSafeArea(.keyboard), keyboard: true), 400)
    }

    func testContentStaysInTheSafeArea() throws {
        XCTAssertEqual(try frame(0, in: column), CGRect(x: 125, y: top, width: 50, height: 20))
        XCTAssertEqual(try frame(1, in: column).maxY, bottom)
        XCTAssertEqual(try frame(0, in: Self.box(0, 50, 20)).midY, (top + bottom) / 2)
        XCTAssertEqual(try frame(0, in: Self.fill(0).padding(10)), CGRect(x: 10, y: top + 10, width: 280, height: bottom - top - 20))
    }

    func testIgnoringTheSafeAreaReachesTheScreenEdges() throws {
        XCTAssertEqual(try frame(0, in: column.ignoresSafeArea()).minY, 0)
        XCTAssertEqual(try frame(1, in: column.ignoresSafeArea()).maxY, 400)
        XCTAssertEqual(try frame(0, in: column.ignoresSafeArea(edges: .bottom)).minY, top)
        XCTAssertEqual(try frame(1, in: column.ignoresSafeArea(edges: .bottom)).maxY, 400)
        let layered = ZStack { Self.fill(2).ignoresSafeArea(); column }
        XCTAssertEqual(try frame(2, in: layered), CGRect(x: 0, y: 0, width: 300, height: 400))
        XCTAssertEqual(try frame(0, in: layered).minY, top)
        XCTAssertEqual(try frame(2, in: ZStack { Self.fill(2); column }), CGRect(x: 0, y: top, width: 300, height: bottom - top))
    }

    func testABackgroundGoesOnOnlyWhereItsViewTouchesTheBorder() throws {
        let screen = CGRect(x: 0, y: 0, width: 300, height: 400)
        XCTAssertEqual(try frame(2, in: column.frame(maxWidth: .infinity).background(Self.fill(2))), screen)
        XCTAssertEqual(
            try frame(2, in: column.frame(maxWidth: .infinity).background(Self.fill(2), ignoresSafeAreaEdges: [])),
            CGRect(x: 0, y: top, width: 300, height: bottom - top))
        XCTAssertEqual(try frame(2, in: Self.box(0, 50, 20).background(Self.fill(2))).size, CGSize(width: 50, height: 20))
        let bar = VStack(spacing: 0) { Self.box(0, 50, 20).frame(maxWidth: .infinity).background(Self.fill(2)); Spacer() }
        XCTAssertEqual(try frame(2, in: bar), CGRect(x: 0, y: 0, width: 300, height: top + 20))
    }

    func testAScrollViewFillsTheRoomAndStartsBelowIt() throws {
        XCTAssertEqual(try frame(0, in: ScrollView { Self.box(0, 50, 20) }), CGRect(x: 125, y: top, width: 50, height: 20))
        XCTAssertEqual(try frame(0, in: ScrollView { Self.box(0, 50, 20) }.ignoresSafeArea()).minY, 0)
        let framed = VStack(spacing: 0) { Self.box(0, 50, 20); ScrollView { Self.box(1, 60, 30) }; Self.box(2, 40, 40) }
        XCTAssertEqual(try frame(1, in: framed), CGRect(x: 120, y: top + 20, width: 60, height: 30))
        XCTAssertEqual(try frame(2, in: framed).maxY, bottom)
    }

    func testTouchesReachWhatGoesBeyondTheSafeArea() {
        var taps = 0
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 300, height: 400))
        let host = _UIHostingView(rootView: VStack(spacing: 0) {
            Self.fill(0).onTapGesture { taps += 1 }.ignoresSafeArea()
            Self.box(1, 60, 30)
        })
        host.frame = window.bounds
        window.addSubview(host)
        window.makeKeyAndVisible()
        host.renderNow()
        for (y, time) in [(20.0, 1.0), (390.0, 2.0)] {
            _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 150, y, time, 1)
            _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 150, y, time + 0.05, 1)
        }
        XCTAssertEqual(taps, 1, "the top edge is touched, the bottom one is not reached")
    }

    func testAPageGoesOnBehindTheNavigationBar() throws {
        let page = NavigationStack {
            Self.box(0, 50, 20).frame(maxWidth: .infinity, maxHeight: .infinity).background(Self.fill(2))
        }
        XCTAssertEqual(try frame(2, in: page), CGRect(x: 0, y: 0, width: 300, height: 400))
        let shown = try frame(0, in: page)
        XCTAssertGreaterThan(shown.midY, (top + bottom) / 2, "the content is in the middle below the bar")
        XCTAssertLessThan(shown.maxY, bottom)
        let scrolled = NavigationStack { ScrollView { Self.box(0, 50, 20) }.background(Self.fill(2)) }
        XCTAssertEqual(try frame(2, in: scrolled).maxY, 400)
        XCTAssertGreaterThan(try frame(0, in: scrolled).minY, top)
    }

    func testInsetsAndPaddingShrinkTheSafeArea() throws {
        let inset = VStack(spacing: 0) { Self.box(0, 50, 20); Spacer(); Self.box(2, 60, 30) }
            .safeAreaInset(edge: .bottom, spacing: 0) { Self.box(1, 60, 30) }
        XCTAssertEqual(try frame(1, in: inset).maxY, bottom)
        XCTAssertEqual(try frame(2, in: inset).maxY, bottom - 30)
        XCTAssertEqual(try frame(0, in: inset).minY, top)
        XCTAssertEqual(try frame(0, in: column.safeAreaPadding(.top, 10)).minY, top + 10)
    }
}
