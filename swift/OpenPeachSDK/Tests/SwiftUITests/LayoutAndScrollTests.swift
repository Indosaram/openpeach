import Observation
import XCTest
@testable import CoreGraphics
@testable import QuartzCore
@testable import SwiftUI
@testable import UIKit

@Observable
private final class CounterModel {
    var count = 0
}

@MainActor
private func block(_ width: CGFloat, _ height: CGFloat) -> some View {
    Color.red.frame(width: width, height: height)
}

@MainActor
final class LayoutAndScrollTests: XCTestCase {
    override func setUp() async throws { HostText.install() }
    override func tearDown() async throws { HostText.remove() }

    func testAnAspectRatioBoxesItsContent() throws {
        let host = hosted(VStack { Color.red.aspectRatio(2, contentMode: .fit).accessibilityIdentifier("box") }, width: 300, height: 600)
        let box = try XCTUnwrap(views(UIView.self, in: host).first { $0.accessibilityIdentifier == "box" })
        XCTAssertEqual(box.bounds.size, CGSize(width: 300, height: 150))
    }

    /// Sizes that Apple's SwiftUI gives the same views in a 300 by 400 frame (Mac Catalyst 27, read with
    /// a `GeometryReader` behind each view). Widths and heights of text differ by font, so they are left out.
    func testFlexibleFramesTakeTheSizesAppleGivesThem() throws {
        func sizes<V: View>(_ view: V) throws -> [String: CGSize] {
            let host = hosted(view.frame(width: 300, height: 400))
            return Dictionary(uniqueKeysWithValues: views(UIView.self, in: host).compactMap { view in
                view.accessibilityIdentifier.map { ($0, view.bounds.size) }
            })
        }
        let hi = Text("Hi")
        XCTAssertEqual(try sizes(hi.frame(maxHeight: 100).accessibilityIdentifier("a"))["a"]?.height, 100)
        XCTAssertEqual(try sizes(hi.frame(maxHeight: 900).accessibilityIdentifier("a"))["a"]?.height, 400)
        XCTAssertEqual(
            try sizes(hi.frame(minWidth: 50, maxWidth: 200, minHeight: 20, maxHeight: 60).accessibilityIdentifier("a"))["a"],
            CGSize(width: 200, height: 60))
        XCTAssertEqual(
            try sizes(hi.frame(minWidth: 50, minHeight: 60).accessibilityIdentifier("a"))["a"], CGSize(width: 50, height: 60))
        XCTAssertEqual(
            try sizes(Color.red.frame(minWidth: 10, maxWidth: 80, maxHeight: 70).accessibilityIdentifier("a"))["a"],
            CGSize(width: 80, height: 70))
        XCTAssertEqual(try sizes(hi.frame(minWidth: 350).accessibilityIdentifier("a"))["a"]?.width, 350)

        let row = try sizes(HStack(spacing: 0) {
            hi.frame(maxWidth: 100).accessibilityIdentifier("a")
            hi.frame(maxWidth: .infinity).accessibilityIdentifier("b")
        })
        XCTAssertEqual([row["a"]?.width, row["b"]?.width], [100, 200])
        let beside = try sizes(VStack(spacing: 0) {
            hi.frame(maxHeight: 340).accessibilityIdentifier("a")
            Color.red.frame(height: 100)
        })
        XCTAssertEqual(beside["a"]?.height, 300)
        let column = try sizes(VStack(spacing: 0) {
            hi.frame(maxHeight: 300).accessibilityIdentifier("a")
            hi.frame(maxHeight: .infinity).accessibilityIdentifier("b")
        })
        XCTAssertEqual([column["a"]?.height, column["b"]?.height], [200, 200])
        let scrolled = try sizes(ScrollView { hi.frame(maxHeight: 100).accessibilityIdentifier("a") })
        XCTAssertLessThan(try XCTUnwrap(scrolled["a"]?.height), 30, "a scroll view offers no height")
    }

    func testAScrollViewLeavesRoomForTheBarBelowIt() throws {
        let host = hosted(VStack(spacing: 0) {
            ScrollView { Color.red.frame(height: 2000) }
            Color.blue.frame(height: 50).padding(10).accessibilityIdentifier("bar")
        }.frame(width: 300, height: 400))
        let scroll = try XCTUnwrap(views(UIScrollView.self, in: host).first)
        XCTAssertEqual(scroll.bounds.height, 330)
        let bar = try XCTUnwrap(views(UIView.self, in: host).first { $0.accessibilityIdentifier == "bar" })
        XCTAssertEqual(bar.convert(bar.bounds, to: scroll.superview).minY, 330)
    }

    func testAMaximumWidthTakesWhatIsOfferedUpToIt() throws {
        func width(_ maximum: CGFloat) throws -> CGFloat {
            let host = hosted(VStack { Text("Hi").frame(maxWidth: maximum, alignment: .leading).accessibilityIdentifier("box") })
            return try XCTUnwrap(views(UIView.self, in: host).first { $0.accessibilityIdentifier == "box" }).bounds.width
        }
        XCTAssertEqual(try width(500), 390)
        XCTAssertEqual(try width(200), 200)
    }

    func testAFrameAtItsMaximumGivesWayInAStack() throws {
        let host = hosted(HStack(spacing: 0) {
            Text("Hi").frame(maxWidth: 340).accessibilityIdentifier("box")
            Color.red.frame(width: 100, height: 10)
        })
        let box = try XCTUnwrap(views(UIView.self, in: host).first { $0.accessibilityIdentifier == "box" })
        XCTAssertEqual(box.bounds.width, 290)
    }

    func testAHiddenViewKeepsItsPlace() throws {
        let host = hosted(VStack(spacing: 0) {
            Color.red.frame(width: 50, height: 40).hidden()
            Text("Below")
        })
        let below = try XCTUnwrap(label("Below", in: host))
        XCTAssertEqual(views(UIView.self, in: host).filter(\.isHidden).count, 1)
        XCTAssertGreaterThanOrEqual(below.convert(below.bounds, to: host).minY, 40)
    }

    @MainActor
    private final class Seen<Value> {
        var values: [Value] = []
    }

    // MARK: Layout

    func testFixedSizeKeepsTextOnOneLine() throws {
        let words = "Several words that do not fit here"
        let wrapped = try XCTUnwrap(label(words, in: hosted(Text(words).frame(width: 100))))
        let fixed = try XCTUnwrap(label(words, in: hosted(Text(words).fixedSize().frame(width: 100))))
        XCTAssertLessThanOrEqual(wrapped.bounds.width, 100)
        XCTAssertGreaterThan(fixed.bounds.width, 200)
        XCTAssertLessThan(fixed.bounds.height, wrapped.bounds.height)
    }

    func testAStackSharesWidthAfterItsRigidAndPriorityViews() throws {
        let words = "Several words that take a lot of room in one row"
        let host = hosted(HStack(spacing: 0) {
            Text(words).lineLimit(1)
            Text("important words").lineLimit(1).layoutPriority(1)
            block(100, 10)
        }, width: 300)
        let important = try XCTUnwrap(label("important words", in: host))
        let ideal = try XCTUnwrap(label("important words", in: hosted(Text("important words"))))
        XCTAssertEqual(important.bounds.width, ideal.bounds.width, accuracy: 0.5)
        XCTAssertLessThanOrEqual(try XCTUnwrap(label(words, in: host)).bounds.width, 200 - ideal.bounds.width + 0.5)
    }

    func testBaselineAlignmentLinesTextUp() throws {
        let host = hosted(HStack(alignment: .firstTextBaseline) {
            Text("big").font(.system(size: 40))
            Text("small").font(.system(size: 12))
        })
        func baseline(_ text: String) throws -> CGFloat {
            let view = try XCTUnwrap(label(text, in: host))
            return view.convert(.zero, to: host).y + view.font.ascender
        }
        XCTAssertEqual(try baseline("big"), try baseline("small"), accuracy: 0.5)
    }

    func testAlignmentGuideMovesOnlyItsOwnView() throws {
        let host = hosted(HStack(alignment: .firstTextBaseline, spacing: 0) {
            Text("mark").alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] }
            Text("words")
        })
        let mark = try XCTUnwrap(label("mark", in: host)), words = try XCTUnwrap(label("words", in: host))
        XCTAssertEqual(mark.convert(CGPoint(x: 0, y: mark.bounds.midY), to: host).y,
                       words.convert(.zero, to: host).y + words.font.ascender, accuracy: 0.5)
    }

    func testMaskIsTheMaskLayerOfTheContent() throws {
        let host = hosted(block(80, 40).mask(alignment: .leading) { block(20, 40) })
        let masked = try XCTUnwrap(views(UIView.self, in: host).first?.descendants.first { $0.layer.mask != nil })
        XCTAssertEqual(masked.bounds.size, CGSize(width: 80, height: 40))
        XCTAssertEqual(masked.layer.mask?.frame, CGRect(x: 0, y: 0, width: 20, height: 40))
    }

    func testPositionCentersTheViewOnThePoint() throws {
        let host = hosted(Text("here").position(x: 100, y: 200))
        let here = try XCTUnwrap(label("here", in: host))
        let center = here.convert(CGPoint(x: here.bounds.midX, y: here.bounds.midY), to: host)
        XCTAssertEqual(center.x, 100, accuracy: 0.5)
        XCTAssertEqual(center.y, 200, accuracy: 0.5)
    }

    // MARK: Geometry

    func testGeometryChangeReportsSizesOncePerChange() {
        let seen = Seen<CGSize>()
        func screen(_ width: CGFloat) -> some View {
            block(width, 20).onGeometryChange(for: CGSize.self) { $0.size } action: { seen.values.append($0) }
        }
        let host = hosted(screen(50))
        host.renderNow()
        host.rootView = screen(70)
        host.renderNow()
        XCTAssertEqual(seen.values, [CGSize(width: 50, height: 20), CGSize(width: 70, height: 20)])
    }

    func testFramesAreMeasuredInNamedAndGlobalSpaces() throws {
        let named = Seen<CGRect>()
        let host = hosted(VStack(spacing: 0) {
            block(100, 30)
            VStack(spacing: 0) {
                block(100, 40)
                block(100, 50).onGeometryChange(for: CGRect.self) { $0.frame(in: .named("column")) } action: {
                    named.values.append($0)
                }
            }
            .coordinateSpace(name: "column")
        })
        XCTAssertEqual(named.values, [CGRect(x: 0, y: 40, width: 100, height: 50)])
        withExtendedLifetime(host) {}
    }

    // MARK: Scrolling

    private struct Rows: View {
        var changed: (ScrollGeometry) -> Void = { _ in }
        var shown: (Bool) -> Void = { _ in }
        var proxy: (ScrollViewProxy) -> Void = { _ in }

        var body: some View {
            ScrollViewReader { reader in
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(0..<20, id: \.self) { row in
                            Color.red.frame(width: 100, height: 100)
                                .onScrollVisibilityChange { if row == 10 { shown($0) } }
                        }
                    }
                }
                .onScrollGeometryChange(for: ScrollGeometry.self) { $0 } action: { changed($1) }
                .onAppear { proxy(reader) }
            }
        }
    }

    func testScrollToMovesOnlyAsFarAsNeededOrToTheAnchor() throws {
        let proxies = Seen<ScrollViewProxy>()
        let host = hosted(Rows(proxy: { proxies.values.append($0) }), height: 500)
        let scroll = try XCTUnwrap(views(_HostedScrollView.self, in: host).first)
        let proxy = try XCTUnwrap(proxies.values.first)
        // The safe area is part of the scrolled content, above the first row and below the last.
        let insets = scroll.safeAreaContentInsets
        proxy.scrollTo(10)
        XCTAssertEqual(scroll.contentOffset.y, 1100 + insets.top + insets.bottom - 500, accuracy: 0.5)
        proxy.scrollTo(10, anchor: .top)
        XCTAssertEqual(scroll.contentOffset.y, 1000, accuracy: 0.5)
        proxy.scrollTo(19, anchor: .top)
        XCTAssertEqual(scroll.contentOffset.y, scroll.contentSize.height - 500, accuracy: 0.5, "it stops at the end")
    }

    func testScrollingReportsGeometryAndVisibility() throws {
        let offsets = Seen<CGFloat>(), shown = Seen<Bool>()
        let host = hosted(
            Rows(changed: { offsets.values.append($0.contentOffset.y) }, shown: { shown.values.append($0) }), height: 500
        )
        let scroll = try XCTUnwrap(views(_HostedScrollView.self, in: host).first)
        XCTAssertEqual(shown.values, [])
        scroll.contentOffset = CGPoint(x: 0, y: 1000)
        XCTAssertEqual(offsets.values.last, 1000 - scroll.safeAreaContentInsets.top)
        XCTAssertEqual(shown.values, [true])
        scroll.contentOffset = .zero
        XCTAssertEqual(shown.values, [true, false])
    }

    func testDefaultScrollAnchorFollowsTheEndUntilTheUserScrolls() throws {
        func screen(_ rows: Int) -> some View {
            ScrollView { VStack(spacing: 0) { ForEach(0..<rows, id: \.self) { _ in block(100, 100) } } }
                .defaultScrollAnchor(.bottom)
        }
        let host = hosted(screen(20), height: 500)
        let scroll = try XCTUnwrap(views(UIScrollView.self, in: host).first)
        XCTAssertEqual(scroll.contentOffset.y, scroll.contentSize.height - 500, accuracy: 0.5)
        host.rootView = screen(22)
        host.renderNow()
        XCTAssertGreaterThan(scroll.contentSize.height, 2200 - 0.5)
        XCTAssertEqual(scroll.contentOffset.y, scroll.contentSize.height - 500, accuracy: 0.5)
        scroll.contentOffset.y = 300
        host.rootView = screen(24)
        host.renderNow()
        XCTAssertEqual(scroll.contentOffset.y, 300)
    }

    func testContentsThatFitComeBackToWhereTheyStarted() throws {
        let host = hosted(ScrollView { block(100, 300) }, height: 874)
        let window = UIWindow(frame: host.frame)
        window.addSubview(host)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        host.renderNow()
        let scroll = try XCTUnwrap(views(_HostedScrollView.self, in: host).first)
        // The safe area is part of the content already, so there is nowhere to go.
        XCTAssertGreaterThan(scroll.safeAreaContentInsets.top, 0)
        XCTAssertEqual(scroll.contentOffset, .zero)
        for pulled in [CGFloat(80), -80] {
            scroll.contentOffset.y = pulled
            scroll.beginDecelerating(velocity: .zero, at: 0)
            for frame in 1...120 where !scroll.stepScrollPhysics(at: Double(frame) / 60) { break }
            XCTAssertFalse(scroll.isDecelerating)
            XCTAssertEqual(scroll.contentOffset, .zero, "pulled by \(pulled)")
        }
    }

    func testSafeAreaPaddingInsetsScrollContentNotTheViewport() throws {
        let host = hosted(ScrollView { block(100, 1000) }.safeAreaPadding(.bottom, 80), height: 500)
        let plain = hosted(ScrollView { block(100, 1000) }, height: 500)
        let padded = try XCTUnwrap(views(UIScrollView.self, in: host).first)
        let reference = try XCTUnwrap(views(UIScrollView.self, in: plain).first)
        XCTAssertEqual(padded.bounds.height, reference.bounds.height)
        XCTAssertEqual(padded.contentSize.height, reference.contentSize.height + 80, accuracy: 0.5)
    }

    // MARK: Representables

    func testAnUIKitViewWithoutItsOwnSizeLeavesRoomForItsNeighbours() throws {
        final class Page: UIView {}
        struct Plain: UIViewRepresentable {
            func makeUIView(context: Context) -> Page { Page() }
            func updateUIView(_ view: Page, context: Context) {}
        }
        let host = hosted(VStack(spacing: 0) {
            block(100, 50)
            ZStack { Plain() }
            block(100, 70)
        }, height: 500)
        let page = try XCTUnwrap(views(Page.self, in: host).first)
        XCTAssertEqual(page.bounds.height, host.bounds.height - 120)
    }

    func testAViewOfTheAppStaysWhenItMovesToAnotherPlace() throws {
        final class Page: UIView {}
        struct Kept: UIViewRepresentable {
            let page: Page
            func makeUIView(context: Context) -> Page { page }
            func updateUIView(_ view: Page, context: Context) {}
        }
        struct Places: View {
            let page: Page
            var place = 0
            var body: some View {
                switch place {
                case 0: VStack { Kept(page: page) }
                case 1: ZStack { Kept(page: page) }
                case 2: Text("away")
                default: HStack { Kept(page: page) }
                }
            }
        }
        let page = Page()
        let host = hosted(Places(page: page))
        for place in 1...3 {
            host.rootView = Places(page: page, place: place)
            host.renderNow()
        }
        XCTAssertTrue(page.isDescendant(of: host))
        XCTAssertFalse(page.layer.isDestroyed)
    }

    func testAViewWrittenAsSeveralGivesTheStackEachOfThem() {
        struct Lines: View {
            var body: some View {
                ForEach(0..<3, id: \.self) { Text("line \($0)").frame(height: 20) }
                Text("end").frame(height: 20)
            }
        }
        for host in [hosted(VStack(spacing: 0) { Lines() }) as UIView, hosted(VStack(spacing: 0) { Lines().background(Color.red) })] {
            let tops = views(UILabel.self, in: host).map { $0.convert(CGPoint(x: 0, y: $0.bounds.midY), to: host).y }.sorted()
            XCTAssertEqual(zip(tops.dropFirst(), tops).map { $0 - $1 }, [20, 20, 20])
        }
    }

    // MARK: Lists

    func testListRowsHideSeparatorsAndBackgrounds() throws {
        func table(_ hides: Bool) throws -> UITableView {
            let host = hosted(List {
                Text("a").listRowSeparator(hides ? .hidden : .automatic).listRowBackground(hides ? Color.clear : nil)
                Text("b").listRowSeparator(hides ? .hidden : .automatic).listRowBackground(hides ? Color.clear : nil)
            }
            .listStyle(.plain)
            .scrollContentBackground(hides ? .hidden : .visible))
            return try XCTUnwrap(views(UITableView.self, in: host).first)
        }
        let shown = try table(false), hidden = try table(true)
        XCTAssertGreaterThan(shown.backgroundColor?.cgColor.alpha ?? 0, 0)
        XCTAssertEqual(hidden.backgroundColor?.cgColor.alpha ?? 0, 0)
        func lines(_ table: UITableView) -> Int {
            table.subviews.filter { !($0 is UITableViewCell) && $0.bounds.height <= 1 && $0.bounds.width > 0 }.count
        }
        XCTAssertGreaterThan(lines(shown), 0)
        XCTAssertEqual(lines(hidden), 0)
        let cell = try XCTUnwrap(hidden.cellForRow(at: IndexPath(row: 0, section: 0)))
        XCTAssertEqual(cell.backgroundColor?.cgColor.alpha ?? 0, 0)
    }

    func testARowWithItsOwnBodyKeepsItsRowSettings() throws {
        struct Row: View {
            var hasMore = false
            var body: some View {
                Text("a").listRowSeparator(.hidden).listRowBackground(Color.clear)
                if hasMore { Text("more") }
            }
        }
        let host = hosted(List { ForEach([1, 2], id: \.self) { _ in Row() } }.listStyle(.plain).scrollContentBackground(.hidden))
        let table = try XCTUnwrap(views(UITableView.self, in: host).first)
        XCTAssertEqual(table.subviews.filter { !($0 is UITableViewCell) && $0.bounds.height <= 1 && $0.bounds.width > 0 }.count, 0)
        let cell = try XCTUnwrap(table.cellForRow(at: IndexPath(row: 0, section: 0)))
        XCTAssertEqual(cell.backgroundColor?.cgColor.alpha ?? 0, 0)
    }

    func testAStackInASheetStartsAtTheTopOfTheSheet() throws {
        struct Page: View {
            let hidden: Bool
            let detents: Set<PresentationDetent>
            var body: some View {
                Color.blue.sheet(isPresented: .constant(true)) {
                    NavigationStack {
                        VStack(spacing: 0) {
                            Color.red.frame(height: 20)
                            Spacer(minLength: 0)
                        }
                        .navigationTitle("Title")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar(hidden ? .hidden : .visible, for: .navigationBar)
                    }
                    .presentationDetents(detents)
                }
            }
        }
        for detents in [Set([PresentationDetent.large]), [.medium]] {
            for hidden in [true, false] {
                let host = _UIHostingView(rootView: Page(hidden: hidden, detents: detents))
                host.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
                let window = UIWindow(frame: host.frame)
                window.addSubview(host)
                window.makeKeyAndVisible()
                host.renderNow()
                let container = try XCTUnwrap(views(_HostedNavContainerView.self, in: host).first)
                let strip = try XCTUnwrap(views(UIView.self, in: host).first { $0.bounds.height == 20 && $0.bounds.width == container.bounds.width })
                let barView = try XCTUnwrap(views(UINavigationBar.self, in: host).first)
                XCTAssertEqual(barView.convert(CGPoint.zero, to: container).y, 0, accuracy: 0.01, "\(detents) \(hidden)")
                XCTAssertEqual(
                    strip.convert(CGPoint.zero, to: container).y, hidden ? 0 : barView.frame.height, accuracy: 0.01, "\(detents) \(hidden)")
                window.isHidden = true
            }
        }
    }

    func testAViewWithATransitionStaysWhenAnotherViewChanges() throws {
        struct Clock: View {
            let model: CounterModel
            var body: some View { Text("count \(model.count)") }
        }
        struct Page: View {
            @Namespace private var names
            var body: some View {
                Text("page").matchedGeometryEffect(id: "page", in: names).transition(.opacity)
            }
        }
        let model = CounterModel()
        let host = _UIHostingView(rootView: VStack {
            Clock(model: model)
            Page()
        })
        host.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        host.renderNow()
        let label = try XCTUnwrap(views(UILabel.self, in: host).first { $0.text == "page" })
        model.count = 1
        host.renderNow()
        XCTAssertNotNil(views(UILabel.self, in: host).first { $0.text == "count 1" })
        XCTAssertTrue(label.isDescendant(of: host))
        XCTAssertFalse(label.layer.isDestroyed)
    }

    func testAPushedPageFollowsTheValuesOfThePageThatDeclaredIt() throws {
        struct Pushed: View {
            @Binding var value: Int
            @State private var own = 0
            var body: some View {
                Text("value \(value), own \(own)").onAppear { own += 1 }
            }
        }
        struct Host: View {
            let model: CounterModel
            @State private var path = [1]
            @State private var value = 0
            var body: some View {
                NavigationStack(path: $path) {
                    Text("root").navigationDestination(for: Int.self) { _ in
                        VStack {
                            Pushed(value: $value)
                            Text("count \(model.count)")
                        }
                    }
                }
                .onAppear { value = 7 }
            }
        }
        let model = CounterModel()
        let host = _UIHostingView(rootView: Host(model: model))
        host.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        let window = UIWindow(frame: host.frame)
        window.addSubview(host)
        window.makeKeyAndVisible()
        func texts() -> [String] { views(UILabel.self, in: host).compactMap(\.text).filter { $0.contains("value") || $0.contains("count") } }
        host.renderNow()
        host.renderNow()
        XCTAssertEqual(texts(), ["value 7, own 1", "count 0"])
        model.count = 3
        host.renderNow()
        XCTAssertEqual(texts(), ["value 7, own 1", "count 3"])
        window.isHidden = true
    }

    func testAPageKeepsWhatItReportedWhenAnotherViewChanges() throws {
        struct Told: PreferenceKey {
            static let defaultValue = 0
            static func reduce(value: inout Int, nextValue: () -> Int) { value += nextValue() }
        }
        final class Values { var told: [Int] = [] }
        struct Counter: View {
            let model: CounterModel
            var body: some View { Text("count \(model.count)") }
        }
        struct Page: View {
            var body: some View {
                Text("page")
                    .preference(key: Told.self, value: 7)
                    .toolbar(.hidden, for: .navigationBar)
                    .sheet(isPresented: .constant(true)) { Text("in the sheet") }
            }
        }
        struct Host: View {
            let values: Values
            let model: CounterModel
            var body: some View {
                VStack {
                    Counter(model: model)
                    NavigationStack { Page().onPreferenceChange(Told.self) { values.told.append($0) } }
                }
            }
        }
        let values = Values()
        let model = CounterModel()
        let host = _UIHostingView(rootView: Host(values: values, model: model))
        host.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        host.renderNow()
        let bar = try XCTUnwrap(views(UINavigationBar.self, in: host).first)
        func text(_ text: String) -> UILabel? { views(UILabel.self, in: host).first { $0.text == text } }
        XCTAssertTrue(bar.isHidden)
        XCTAssertNotNil(text("in the sheet"))
        model.count = 1
        host.renderNow()
        XCTAssertNotNil(text("count 1"))
        XCTAssertTrue(bar.isHidden)
        XCTAssertNotNil(text("in the sheet"))
        XCTAssertEqual(values.told, [7])
    }

    /// The frames are those of iOS 27.2 simulators, where the sheet of an iPhone 12 Pro is 797 of 844 points high.
    func testALargeSheetStartsAtTheTopOfTheSafeArea() throws {
        struct Host: View {
            var nested = false
            var body: some View {
                Color.blue.sheet(isPresented: .constant(true)) {
                    GeometryReader { room in
                        Text("\(Int(room.size.height)) \(Int(room.safeAreaInsets.top)) \(Int(room.safeAreaInsets.bottom))")
                            .sheet(isPresented: .constant(nested)) { Text("inner") }
                    }
                }
            }
        }
        for nested in [false, true] {
            let host = _UIHostingView(rootView: Host(nested: nested))
            host.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
            let window = UIWindow(frame: host.frame)
            window.addSubview(host)
            window.makeKeyAndVisible()
            host.renderNow()
            let safe = window.safeAreaInsets
            XCTAssertGreaterThan(safe.top, 0)
            let text = nested ? "inner" : "\(Int(874 - safe.top - safe.bottom)) 0 \(Int(safe.bottom))"
            let label = try XCTUnwrap(views(UILabel.self, in: host).first { $0.text == text }, "\(views(UILabel.self, in: host).map { $0.text ?? "" })")
            let sheet = try XCTUnwrap(sequence(first: label as UIView, next: { $0.superview }).first { $0.layer.cornerRadius > 0 })
            XCTAssertEqual(sheet.layer.cornerRadius, 38)
            XCTAssertEqual(sheet.convert(sheet.bounds, to: host), CGRect(x: 0, y: safe.top, width: 402, height: 874 - safe.top))
            window.isHidden = true
        }
    }

    func testARowOfFixedWidthsKeepsItsWidthInAFullRow() throws {
        let host = hosted(HStack(spacing: 0) {
            HStack(spacing: 2) {
                ForEach(0..<3, id: \.self) { _ in Button {} label: { Color.red.frame(width: 44, height: 40) }.buttonStyle(.plain) }
            }
            .padding(2)
            .background(Color.blue)
            .accessibilityIdentifier("switch")
            GeometryReader { _ in Color.green.accessibilityIdentifier("room") }
            ForEach(0..<3, id: \.self) { _ in Color.red.frame(width: 44, height: 44) }
        }
        .frame(width: 378, height: 60))
        let named = { (name: String) in try XCTUnwrap(host.descendants.last { $0.accessibilityIdentifier == name }).bounds.width }
        XCTAssertEqual(try named("switch"), 140)
        XCTAssertEqual(try named("room"), 106)
    }

    func testMinimumRowHeightComesFromTheEnvironment() throws {
        let host = hosted(List { Text("a") }.listStyle(.plain).environment(\.defaultMinListRowHeight, 90))
        let table = try XCTUnwrap(views(UITableView.self, in: host).first)
        XCTAssertEqual(try XCTUnwrap(table.cellForRow(at: IndexPath(row: 0, section: 0))).bounds.height, 90)
    }
}

private extension UIView {
    var descendants: [UIView] { [self] + subviews.flatMap(\.descendants) }
}
