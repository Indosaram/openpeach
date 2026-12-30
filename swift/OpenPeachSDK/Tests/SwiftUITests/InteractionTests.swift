import OpenPeachCommit
import XCTest
@testable import CoreGraphics
@testable import QuartzCore
@testable import SwiftUI
@testable import UIKit

@MainActor
final class InteractionTests: XCTestCase {
    @MainActor
    private final class Model {
        var text = ""
        var events: [String] = []
        var proxyFocus: ((Bool) -> Void)?
        weak var page: UIViewController?
    }

    override func setUp() async throws {
        HostText.install()
        UIKeyboardState.shared.reset()
    }

    override func tearDown() async throws {
        UIApplication.shared._resetForTesting()
        HostText.remove()
        UIKeyboardState.shared.reset()
    }

    /// Puts the view in a window, so that touches reach it.
    private func onScreen<V: View>(_ view: V) -> (UIWindow, _UIHostingView<V>) {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let host = _UIHostingView(rootView: view)
        host.frame = window.bounds
        window.addSubview(host)
        window.makeKeyAndVisible()
        host.renderNow()
        return (window, host)
    }

    private func touch(_ phase: Int32, _ x: CGFloat, _ y: CGFloat, at time: Double) {
        _ = op_dispatch_touch(UInt32(phase), Double(x), Double(y), time, 1)
    }

    private func center(of view: UIView) -> CGPoint {
        view.convert(CGPoint(x: view.bounds.midX, y: view.bounds.midY), to: view.window)
    }

    // MARK: What takes a touch

    func testAnEmptyOverlayLeavesTouchesToWhatIsBelowIt() {
        let model = Model()
        struct Notices: View {
            var body: some View {
                VStack { Color.clear.frame(height: 10); Spacer() }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityElement(children: .contain)
            }
        }
        _ = onScreen(
            Button { model.events.append("below") } label: { Color.red.frame(width: 200, height: 200) }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .overlay { Notices() }
                .overlay { Color.clear })
        touch(OP_TOUCH_PHASE_BEGAN, 195, 422, at: 1)
        touch(OP_TOUCH_PHASE_ENDED, 195, 422, at: 1.05)
        XCTAssertEqual(model.events, ["below"])
    }

    func testAnOverlayThatDrawsOrHasAShapeKeepsItsTouches() {
        let model = Model()
        func tapped<Cover: View>(under cover: Cover) -> [String] {
            model.events = []
            _ = onScreen(
                Button { model.events.append("below") } label: { Color.red.frame(width: 200, height: 200) }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .overlay { cover })
            touch(OP_TOUCH_PHASE_BEGAN, 195, 422, at: 1)
            touch(OP_TOUCH_PHASE_ENDED, 195, 422, at: 1.05)
            return model.events
        }
        XCTAssertEqual(tapped(under: Color.blue), [])
        XCTAssertEqual(tapped(under: Color.clear.contentShape(Rectangle())), [])
        XCTAssertEqual(tapped(under: Color.clear.contentShape(Rectangle()).onTapGesture { model.events.append("cover") }), ["cover"])
        XCTAssertEqual(tapped(under: Color.blue.allowsHitTesting(false)), ["below"])
    }

    private struct PanWatcher: UIGestureRecognizerRepresentable {
        let onPan: () -> Void
        func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer { UIPanGestureRecognizer() }
        func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
            if recognizer.state == .began { onPan() }
        }
    }

    func testARecognizerOnAnOffsetViewLeavesTouchesToWhatIsBelowIt() {
        let model = Model()
        let (window, _) = onScreen(
            ZStack {
                Button { model.events.append("below") } label: { Color.red.frame(width: 200, height: 200) }
                Color.blue
                    .frame(width: 390, height: 844)
                    .offset(x: -390)
                    .gesture(PanWatcher { model.events.append("pan") })
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        )
        touch(OP_TOUCH_PHASE_BEGAN, 195, 422, at: 1)
        touch(OP_TOUCH_PHASE_ENDED, 195, 422, at: 1.05)
        XCTAssertEqual(model.events, ["below"])
        withExtendedLifetime(window) {}

        // When the view is on screen, the recognizer still sees drags on it.
        model.events = []
        let (shownWindow, _) = onScreen(
            ZStack {
                Button { model.events.append("below") } label: { Color.red.frame(width: 200, height: 200) }
                Color.blue
                    .frame(width: 390, height: 844)
                    .offset(x: 0)
                    .gesture(PanWatcher { model.events.append("pan") })
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        )
        touch(OP_TOUCH_PHASE_BEGAN, 195, 422, at: 2)
        touch(OP_TOUCH_PHASE_MOVED, 150, 422, at: 2.05)
        touch(OP_TOUCH_PHASE_ENDED, 150, 422, at: 2.1)
        XCTAssertEqual(model.events, ["pan"])
        withExtendedLifetime(shownWindow) {}
    }

    // MARK: Text input

    private struct Form: View {
        let model: Model
        @FocusState private var focused: Bool
        var body: some View {
            VStack {
                TextField("Name", text: Binding(get: { model.text }, set: { model.text = $0 }))
                    .focused($focused)
                    .submitLabel(.go)
                    .autocorrectionDisabled()
                    .onSubmit { model.events.append("submit") }
                Text(focused ? "typing" : "idle")
            }
            .onAppear { model.proxyFocus = { focused = $0 } }
        }
    }

    func testFocusStateAndTheFieldFollowEachOther() throws {
        let model = Model()
        let (window, host) = onScreen(Form(model: model))
        let entry = try XCTUnwrap(views(_TextEntryView.self, in: host).first)
        XCTAssertNotNil(label("idle", in: host))

        model.proxyFocus?(true)
        host.renderNow()
        XCTAssertTrue(entry.isFirstResponder)
        XCTAssertTrue(UIKeyboardState.shared.isVisible)
        XCTAssertNotNil(label("typing", in: host))

        entry.resignFirstResponder()
        host.renderNow()
        XCTAssertFalse(UIKeyboardState.shared.isVisible)
        XCTAssertNotNil(label("idle", in: host))

        entry.becomeFirstResponder()
        host.renderNow()
        XCTAssertNotNil(label("typing", in: host))
        withExtendedLifetime(window) {}
    }

    func testTypingEditsTheBindingAndReturnSubmits() throws {
        let model = Model()
        let host = hosted(Form(model: model))
        let entry = try XCTUnwrap(views(_TextEntryView.self, in: host).first)
        entry.becomeFirstResponder()
        type("meh")
        op_delete_backward()
        XCTAssertEqual(model.text, "me")
        XCTAssertEqual(entry.editor.returnKeyType, .go)
        XCTAssertEqual(entry.editor.autocorrectionType, .no)
        type("\n")
        XCTAssertEqual(model.events, ["submit"])
        XCTAssertFalse(entry.isFirstResponder)
    }

    private func type(_ text: String) {
        let bytes = Array(text.utf8)
        op_insert_text(bytes, UInt32(bytes.count))
    }

    /// Presses a key by its USB HID usage.
    private func press(_ key: UInt32) { _ = op_dispatch_key(UInt32(OP_KEY_PHASE_DOWN), key, 0, 0) }

    func testArrowKeysMoveTheCaretInAField() throws {
        let (right, left, down, up): (UInt32, UInt32, UInt32, UInt32) = (0x4F, 0x50, 0x51, 0x52)
        var text = ""
        let binding = Binding(get: { text }, set: { text = $0 })
        let (window, host) = onScreen(TextField("Ask", text: binding).frame(width: 100))
        let entry = try XCTUnwrap(views(_TextEntryView.self, in: host).first)
        XCTAssertFalse(entry.label.isHidden)
        entry.becomeFirstResponder()
        type("ac")
        press(left)
        type("b")
        XCTAssertEqual(text, "abc")
        press(right)
        type("d")
        XCTAssertEqual(text, "abcd")
        XCTAssertTrue(entry.label.isHidden, "the text is drawn once")
        host.rootView = TextField("Ask", text: binding).frame(width: 100)
        host.renderNow()
        press(left)
        type("-")
        XCTAssertEqual(text, "abc-d", "drawing again leaves the caret where it is")

        type(String(repeating: "wide ", count: 20))
        let caret = entry.editor.caretRect(for: try XCTUnwrap(entry.editor.selectedTextRange).end)
        XCTAssertGreaterThan(entry.editor.bounds.minX, 100, "a long line moves under the caret")
        XCTAssertEqual(caret.maxX, entry.editor.bounds.maxX, accuracy: 0.5)

        entry.resignFirstResponder()
        host.renderNow()
        XCTAssertFalse(entry.label.isHidden)
        XCTAssertEqual(entry.label.text, text)
        XCTAssertEqual(entry.subviews, [entry.label])

        var lines = "one\ntwo"
        let tall = Binding(get: { lines }, set: { lines = $0 })
        let (second, page) = onScreen(TextField("Ask", text: tall, axis: .vertical))
        let field = try XCTUnwrap(views(_TextEntryView.self, in: page).first)
        field.becomeFirstResponder()
        press(up)
        type("1")
        press(down)
        type("2")
        XCTAssertEqual(lines, "one1\ntwo2")
        withExtendedLifetime((window, second)) {}
    }

    func testTheEditedTextStaysWhereTheLabelDrewIt() throws {
        for isBordered in [false, true] {
            let field = TextField("Ask", text: .constant("Typed")).frame(width: 200)
            let host = isBordered ? hosted(field.textFieldStyle(.roundedBorder)) as UIView : hosted(field)
            let entry = try XCTUnwrap(views(_TextEntryView.self, in: host).first)
            let label = entry.label.frame
            entry.becomeFirstResponder()
            let caret = entry.editor.convert(entry.editor.caretRect(for: entry.editor.beginningOfDocument), to: entry)
            XCTAssertEqual(caret.minX, label.minX, accuracy: 1)
            XCTAssertEqual(caret.midY, label.midY, accuracy: 0.5)
            entry.resignFirstResponder()
        }
    }

    // MARK: App state

    private struct StatefulApp: App {
        @State private var word = "waiting"
        init() {}
        var body: some Scene {
            WindowGroup { Text(word).onAppear { word = "appeared" } }
        }
    }

    func testStateInTheAppRedrawsItsWindow() {
        let app = StatefulApp()
        let host = hosted(_SceneBody(owner: app) { app.body })
        XCTAssertNotNil(label("waiting", in: host))
        host.renderNow()
        XCTAssertNotNil(label("appeared", in: host))
    }

    func testAKeyboardShortcutTriggersItsButton() {
        let model = Model()
        let host = hosted(VStack {
            Button("Save") { model.events.append("save") }.keyboardShortcut("s")
            Button("Close") { model.events.append("close") }.keyboardShortcut(.cancelAction)
        })
        let window = UIWindow(frame: host.frame)
        window.addSubview(host)
        window.makeKeyAndVisible()
        XCTAssertTrue(UIApplication.shared._pressKey(UIKeyCommand.inputEscape, []))
        XCTAssertTrue(UIApplication.shared._pressKey("s", .command))
        XCTAssertFalse(UIApplication.shared._pressKey("x", .command))
        XCTAssertEqual(model.events, ["close", "save"])
    }

    func testANavigationPathStartsWithItsElements() {
        var path = NavigationPath(["a", "b"])
        path.append("c")
        XCTAssertEqual(path.count, 3)
        XCTAssertEqual(NavigationPath(["a", "b"]), NavigationPath("ab".map(String.init)))
    }

    func testAContentShapeLimitsWhereAButtonTakesTouches() throws {
        let model = Model()
        let (window, host) = onScreen(
            Button { model.events.append("tap") } label: { Color.red.frame(width: 100, height: 100).contentShape(Circle()) }
                .buttonStyle(.plain))
        let button = try XCTUnwrap(views(_OpenPeachInteractiveView.self, in: host).first)
        let middle = center(of: button)
        touch(OP_TOUCH_PHASE_BEGAN, middle.x - 48, middle.y - 48, at: 1)
        touch(OP_TOUCH_PHASE_ENDED, middle.x - 48, middle.y - 48, at: 1.05)
        XCTAssertEqual(model.events, [], "the corner is outside the circle")
        touch(OP_TOUCH_PHASE_BEGAN, middle.x - 48, middle.y, at: 3)
        touch(OP_TOUCH_PHASE_ENDED, middle.x - 48, middle.y, at: 3.05)
        XCTAssertEqual(model.events, ["tap"])
        withExtendedLifetime(window) {}
    }

    func testAContentShapeKeepsAFlexibleRowFlexible() throws {
        let host = hosted(HStack(spacing: 0) {
            Text("Hi").frame(maxWidth: .infinity).contentShape(Capsule())
            Color.red.frame(width: 100, height: 10)
        })
        let shape = try XCTUnwrap(views(_ContentShapeView.self, in: host).first)
        XCTAssertEqual(shape.bounds.width, 290)
    }

    func testAccessibilityTraitsAddUpAndGoAway() throws {
        func screen(_ isSelected: Bool) -> some View {
            Color.red.accessibilityAddTraits(isSelected ? .isSelected : []).accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("box")
        }
        let host = hosted(screen(true))
        func traits() throws -> UIAccessibilityTraits {
            try XCTUnwrap(views(UIView.self, in: host).first { $0.accessibilityIdentifier == "box" }).accessibilityTraits
        }
        XCTAssertEqual(try traits(), [.selected, .header])
        host.rootView = screen(false)
        host.renderNow()
        XCTAssertEqual(try traits(), .header)
    }

    func testUnderlineAndStrikethroughReachTheLabel() throws {
        let host = hosted(Text("a").underline() + Text("b").strikethrough())
        let text = try XCTUnwrap(label("ab", in: host)?.attributedText)
        // By raw name, because AppKit declares the same keys on a Mac.
        let (under, through) = (NSAttributedString.Key("NSUnderline"), NSAttributedString.Key("NSStrikethrough"))
        XCTAssertNotNil(text.attribute(under, at: 0, effectiveRange: nil))
        XCTAssertNil(text.attribute(through, at: 0, effectiveRange: nil))
        XCTAssertNotNil(text.attribute(through, at: 1, effectiveRange: nil))
    }

    func testAccessibilityTextReachesTheView() throws {
        let host = hosted(Color.red.accessibilityLabel(Text("Status")).accessibilityValue(Text("on"))
            .accessibilityHidden(true))
        let view = try XCTUnwrap(views(UIView.self, in: host).first { $0.accessibilityLabel == "Status" })
        XCTAssertEqual(view.accessibilityValue, "on")
        XCTAssertTrue(view.accessibilityElementsHidden)
    }

    // MARK: Buttons

    /// Reads the environment as `@Environment` does. The compiler cannot link the wrapper itself in a
    /// macOS test, because Apple's SwiftUI has one with the same symbol.
    private struct EnabledReader: _OpenPeachDynamicProperty {
        final class Box { var isEnabled = true }
        let box = Box()
        func _bind(
            store: _OpenPeachStateStore, key: String, environment: EnvironmentValues,
            onInvalidate: @escaping @MainActor () -> Void
        ) {
            box.isEnabled = environment.isEnabled
        }
    }

    private struct Loud: ButtonStyle {
        private let reader = EnabledReader()
        func makeBody(configuration: Configuration) -> some View {
            HStack {
                Text(configuration.isPressed ? "down" : reader.box.isEnabled ? "up" : "off")
                configuration.label
            }
        }
    }

    func testACustomButtonStyleDrawsTheButtonAndItsPress() throws {
        let (window, host) = onScreen(Button("Go") {}.buttonStyle(Loud()))
        XCTAssertNotNil(label("up", in: host))
        let point = center(of: try XCTUnwrap(label("Go", in: host)))
        touch(OP_TOUCH_PHASE_BEGAN, point.x, point.y, at: 1)
        host.renderNow()
        XCTAssertNotNil(label("down", in: host))
        touch(OP_TOUCH_PHASE_ENDED, point.x, point.y, at: 1.05)
        host.renderNow()
        XCTAssertNotNil(label("up", in: host))
        withExtendedLifetime(window) {}
    }

    func testACustomButtonStyleReadsItsEnvironment() {
        XCTAssertNotNil(label("off", in: hosted(Button("Go") {}.buttonStyle(Loud()).disabled(true))))
    }

    // MARK: Menus

    func testAMenuShowsItsItemsAndClosesOnAChoice() throws {
        let model = Model()
        let host = hosted(Menu("More") {
            Button("Archive") { model.events.append("archive") }
            Button("Delete", role: .destructive) {}
        })
        XCTAssertNil(label("Archive", in: host))
        try XCTUnwrap(views(_OpenPeachInteractiveView.self, in: host).first).triggerTap()
        host.renderNow()
        XCTAssertNotNil(label("Delete", in: host))
        let row = try XCTUnwrap(interactive(around: "Archive", in: host))
        row.triggerTap()
        host.renderNow()
        XCTAssertEqual(model.events, ["archive"])
        XCTAssertNil(label("Archive", in: host))
    }

    private func interactive(around text: String, in host: UIView) -> _OpenPeachInteractiveView? {
        var view: UIView? = label(text, in: host)
        while let current = view, !(current is _OpenPeachInteractiveView) { view = current.superview }
        return view as? _OpenPeachInteractiveView
    }

    func testAContextMenuOpensOnALongPressOnly() throws {
        let (window, host) = onScreen(Text("Row").contextMenu { Button("Unpin") {} })
        let row = try XCTUnwrap(label("Row", in: host))
        let point = center(of: row)
        touch(OP_TOUCH_PHASE_BEGAN, point.x, point.y, at: 1)
        _ = UIApplication.shared._runLoopTick(now: 1.4)
        host.renderNow()
        XCTAssertNil(label("Unpin", in: host))
        _ = UIApplication.shared._runLoopTick(now: 1 + UILongPressGestureRecognizer().minimumPressDuration)
        host.renderNow()
        XCTAssertNotNil(label("Unpin", in: host))
        touch(OP_TOUCH_PHASE_ENDED, point.x, point.y, at: 2)
        withExtendedLifetime(window) {}
    }

    // MARK: Swipes and gestures

    func testSwipingARowSidewaysUncoversItsActions() throws {
        let model = Model()
        let (window, host) = onScreen(
            Text("Row").frame(width: 300, height: 60).swipeActions { Button("Done") { model.events.append("done") } }
        )
        let swipe = try XCTUnwrap(views(_SwipeActionsView.self, in: host).first)
        let buttons = try XCTUnwrap(swipe.buttons)
        XCTAssertTrue(buttons.isHidden)
        let point = center(of: swipe)
        touch(OP_TOUCH_PHASE_BEGAN, point.x, point.y, at: 1)
        touch(OP_TOUCH_PHASE_MOVED, point.x - 20, point.y, at: 1.02)
        touch(OP_TOUCH_PHASE_MOVED, point.x - 120, point.y, at: 1.1)
        touch(OP_TOUCH_PHASE_ENDED, point.x - 120, point.y, at: 1.2)
        XCTAssertFalse(buttons.isHidden)
        XCTAssertEqual(swipe.content?.frame.minX, -buttons.bounds.width)
        try XCTUnwrap(interactive(around: "Done", in: host)).triggerTap()
        XCTAssertEqual(model.events, ["done"])
        XCTAssertEqual(swipe.content?.frame.minX, 0, "a choice shuts the row")
        withExtendedLifetime(window) {}
    }

    private func drag(_ start: CGPoint, by distance: CGSize, release: Bool = true) {
        touch(OP_TOUCH_PHASE_BEGAN, start.x, start.y, at: 1)
        for step in 1...10 {
            let part = CGFloat(step) / 10
            touch(OP_TOUCH_PHASE_MOVED, start.x + distance.width * part, start.y + distance.height * part, at: 1 + 0.1 * Double(step))
        }
        // Held still before it is let go, so there is no speed left.
        touch(OP_TOUCH_PHASE_MOVED, start.x + distance.width, start.y + distance.height, at: 3)
        if release { touch(OP_TOUCH_PHASE_ENDED, start.x + distance.width, start.y + distance.height, at: 3.1) }
    }

    func testAFullSwipePerformsTheFirstActionUnlessItMayNot() throws {
        for allowed in [true, false] {
            let model = Model()
            let (window, host) = onScreen(
                Text("Row").frame(width: 300, height: 60).swipeActions(allowsFullSwipe: allowed) {
                    Button("First") { model.events.append("first") }
                    Button("Next") { model.events.append("next") }
                }
            )
            let swipe = try XCTUnwrap(views(_SwipeActionsView.self, in: host).first)
            let (first, next) = (try XCTUnwrap(label("First", in: host)), try XCTUnwrap(label("Next", in: host)))
            XCTAssertGreaterThan(first.convert(first.bounds, to: swipe).minX, next.convert(next.bounds, to: swipe).maxX)
            drag(center(of: swipe), by: CGSize(width: -230, height: 0), release: false)
            XCTAssertEqual(swipe.filler.isHidden, !allowed)
            touch(OP_TOUCH_PHASE_ENDED, center(of: swipe).x - 230, center(of: swipe).y, at: 3.1)
            XCTAssertEqual(model.events, allowed ? ["first"] : [])
            XCTAssertEqual(swipe.content?.frame.minX == 0, allowed)
            withExtendedLifetime(window) {}
        }
    }

    func testIndicatorsShowWhileScrollingAndFade() throws {
        let (window, host) = onScreen(ScrollView { Color.red.frame(width: 100, height: 2000) })
        let scroll = try XCTUnwrap(views(_HostedScrollView.self, in: host).first)
        XCTAssertFalse(scroll.indicators.isShown)
        drag(CGPoint(x: 195, y: 600), by: CGSize(width: 0, height: -300), release: false)
        XCTAssertTrue(scroll.indicators.isShown)
        let bar = scroll.indicators.vertical
        XCTAssertEqual(bar.opacity, 1)
        XCTAssertTrue(scroll.indicators.horizontal.isHidden)
        XCTAssertEqual(bar.frame.maxX, scroll.bounds.width - 3)
        XCTAssertGreaterThan(bar.frame.minY, scroll.contentOffset.y + 50)
        XCTAssertLessThan(bar.frame.maxY, scroll.contentOffset.y + scroll.bounds.height)
        touch(OP_TOUCH_PHASE_ENDED, 195, 300, at: 3.1)
        _ = OpenPeachRunLoop.main.runTurn(now: CACurrentMediaTime() + 5)
        XCTAssertFalse(scroll.indicators.isShown)
        XCTAssertEqual(bar.opacity, 0)
        withExtendedLifetime(window) {}
    }

    func testIndicatorsFlashWhenAsked() throws {
        func shown<V: View>(_ view: V) throws -> Bool {
            try XCTUnwrap(views(_HostedScrollView.self, in: hosted(view)).first).indicators.isShown
        }
        let long = ScrollView { Color.red.frame(width: 100, height: 2000) }
        XCTAssertFalse(try shown(long))
        XCTAssertTrue(try shown(long.scrollIndicatorsFlash(onAppear: true)))
        XCTAssertFalse(try shown(long.scrollIndicatorsFlash(onAppear: false)))
        XCTAssertFalse(try shown(ScrollView { Text("short") }.scrollIndicatorsFlash(onAppear: true)))
        XCTAssertFalse(try shown(long.scrollIndicators(.hidden).scrollIndicatorsFlash(onAppear: true)))
        let host = hosted(long.scrollIndicatorsFlash(trigger: 1))
        let scroll = try XCTUnwrap(views(_HostedScrollView.self, in: host).first)
        XCTAssertFalse(scroll.indicators.isShown)
        host.rootView = long.scrollIndicatorsFlash(trigger: 2)
        host.renderNow()
        XCTAssertTrue(scroll.indicators.isShown)
    }

    func testBouncingFollowsTheAxesAndTheAskedBehaviour() throws {
        func bounces<V: View>(_ view: V) throws -> [Bool] {
            let scroll = try XCTUnwrap(views(_HostedScrollView.self, in: hosted(view)).first)
            return [scroll.alwaysBounceVertical, scroll.alwaysBounceHorizontal]
        }
        // Read from the UIScrollView behind each of these in Apple's SwiftUI.
        XCTAssertEqual(try bounces(ScrollView { Text("a") }), [true, false])
        XCTAssertEqual(try bounces(ScrollView(.horizontal) { Text("a") }), [false, true])
        XCTAssertEqual(try bounces(ScrollView { Text("a") }.scrollBounceBehavior(.basedOnSize)), [false, false])
        XCTAssertEqual(try bounces(ScrollView(.horizontal) { Text("a") }.scrollBounceBehavior(.basedOnSize)), [false, true])
        XCTAssertEqual(try bounces(ScrollView { Text("a") }.refreshable {}.scrollBounceBehavior(.basedOnSize)), [true, false])
    }

    func testPullingDownRefreshesOnce() async throws {
        let model = Model()
        let (window, host) = onScreen(
            ScrollView { Color.red.frame(width: 100, height: 100) }.refreshable { await MainActor.run { model.events.append("refresh") } }
        )
        let scroll = try XCTUnwrap(views(_HostedScrollView.self, in: host).first)
        XCTAssertEqual(scroll.refresh.spinner?.alpha, 0)
        drag(CGPoint(x: 195, y: 100), by: CGSize(width: 0, height: 40))
        XCTAssertFalse(scroll.refresh.isRefreshing)
        scroll.setContentOffset(.zero, animated: false)
        drag(CGPoint(x: 195, y: 100), by: CGSize(width: 0, height: 400))
        XCTAssertTrue(scroll.refresh.isRefreshing)
        XCTAssertEqual(scroll.refresh.spinner?.alpha, 1)
        XCTAssertEqual(scroll.contentInset.top, _PullToRefresh.height)
        await scroll.refresh.running?.value
        XCTAssertEqual(model.events, ["refresh"])
        XCTAssertFalse(scroll.refresh.isRefreshing)
        XCTAssertEqual(scroll.contentInset.top, 0)
        withExtendedLifetime(window) {}
    }

    func testPullingASheetDownClosesItUnlessItMayNot() throws {
        for disabled in [false, true] {
            let model = Model()
            let (window, host) = onScreen(
                Text("Base").sheet(isPresented: Binding(get: { true }, set: { model.events.append("\($0)") })) {
                    Text("Sheet").presentationDetents([.medium]).interactiveDismissDisabled(disabled)
                }
            )
            let sheet = try XCTUnwrap(label("Sheet", in: window))
            let start = sheet.convert(CGPoint(x: sheet.bounds.midX, y: sheet.bounds.midY), to: window)
            drag(start, by: CGSize(width: 0, height: 60), release: false)
            let pulled = sheet.convert(sheet.bounds, to: window).midY - start.y
            XCTAssertGreaterThan(pulled, 0)
            if disabled { XCTAssertLessThan(pulled, 40, "a sheet that stays resists") }
            touch(OP_TOUCH_PHASE_ENDED, start.x, start.y + 60, at: 3.1)
            XCTAssertEqual(model.events, [], "a short pull lets it spring back")
            XCTAssertEqual(sheet.convert(sheet.bounds, to: window).midY, start.y, accuracy: 0.5)
            drag(start, by: CGSize(width: 0, height: 300))
            XCTAssertEqual(model.events, disabled ? [] : ["false"])
            touch(OP_TOUCH_PHASE_BEGAN, 195, 40, at: 5)
            touch(OP_TOUCH_PHASE_ENDED, 195, 40, at: 5.05)
            XCTAssertEqual(model.events, disabled ? [] : ["false", "false"])
            withExtendedLifetime(window) {}
        }
    }

    func testHoldingASelectableTextOffersToCopyIt() throws {
        let (window, host) = onScreen(_ContextModifierView(content: Text("Code")) { $0.allowsTextSelection = true })
        let plain = hosted(Text("Code"))
        XCTAssertEqual(try XCTUnwrap(label("Code", in: host)).bounds.size, try XCTUnwrap(label("Code", in: plain)).bounds.size)
        let point = center(of: try XCTUnwrap(label("Code", in: host)))
        touch(OP_TOUCH_PHASE_BEGAN, point.x, point.y, at: 1)
        _ = UIApplication.shared._runLoopTick(now: 1 + UILongPressGestureRecognizer().minimumPressDuration)
        host.renderNow()
        try XCTUnwrap(interactive(around: "Copy", in: host)).triggerTap()
        XCTAssertEqual(UIPasteboard.general.string, "Code")
        touch(OP_TOUCH_PHASE_ENDED, point.x, point.y, at: 2)
        withExtendedLifetime(window) {}
    }

    func testAskingForAFileEndsAsCancelled() {
        let model = Model()
        let host = hosted(Text("a").fileImporter(
            isPresented: Binding(get: { true }, set: { model.events.append("\($0)") }), allowedContentTypes: [],
            allowsMultipleSelection: false, onCompletion: { _ in model.events.append("done") },
            onCancellation: { model.events.append("cancelled") }))
        XCTAssertEqual(model.events, ["false", "cancelled"])
        withExtendedLifetime(host) {}
    }

    private struct Drag: View {
        @GestureState private var offset: CGFloat = 0
        var body: some View {
            Text("offset \(Int(offset))")
                .frame(width: 200, height: 200)
                .gesture(DragGesture(minimumDistance: 0).updating($offset) { value, state, _ in
                    state = value.translation.width
                })
        }
    }

    func testGestureStateLastsAsLongAsTheGesture() throws {
        let (window, host) = onScreen(Drag())
        touch(OP_TOUCH_PHASE_BEGAN, 195, 422, at: 1)
        touch(OP_TOUCH_PHASE_MOVED, 225, 422, at: 1.1)
        host.renderNow()
        XCTAssertNotNil(label("offset 30", in: host))
        touch(OP_TOUCH_PHASE_ENDED, 225, 422, at: 1.2)
        host.renderNow()
        XCTAssertNotNil(label("offset 0", in: host))
        withExtendedLifetime(window) {}
    }

    // MARK: Accessibility, transactions, representables

    func testAccessibilityActionsBubbleToTheViewThatHasThem() throws {
        let model = Model()
        let host = hosted(VStack { Text("Inside") }
            .accessibilityAction(.escape) { model.events.append("escape") }
            .accessibilityAction(named: Text("Close")) { model.events.append("close") })
        let inside = try XCTUnwrap(label("Inside", in: host))
        XCTAssertTrue(_AccessibilityActions.perform(.escape, from: inside))
        XCTAssertTrue(_AccessibilityActions.perform(AccessibilityActionKind(named: Text("Close")), from: inside))
        XCTAssertFalse(_AccessibilityActions.perform(.magicTap, from: inside))
        XCTAssertEqual(model.events, ["escape", "close"])
    }

    func testATransactionCanTurnAnimationsOff() {
        var still = Transaction(animation: .default)
        still.disablesAnimations = true
        still.run {
            XCTAssertNil(_OpenPeachAnimationTransactionStack.shared.currentAnimation)
        }
        Transaction(animation: .default).run {
            XCTAssertNotNil(_OpenPeachAnimationTransactionStack.shared.currentAnimation)
        }
    }

    private final class Page: UIViewController {}

    private struct PageView: UIViewControllerRepresentable {
        let model: Model
        func makeUIViewController(context: Context) -> Page {
            let page = Page()
            model.page = page
            return page
        }
        func updateUIViewController(_ page: Page, context: Context) { page.view.tag += 1 }
        func sizeThatFits(_ proposal: ProposedViewSize, uiViewController: Page, context: Context) -> CGSize? {
            CGSize(width: 120, height: 70)
        }
        static func dismantleUIViewController(_ page: Page, coordinator: ()) { page.view.tag = -1 }
    }

    func testAHostedControllerIsDrawnSizedAndDismantled() throws {
        let model = Model()
        struct Screen: View {
            let page: PageView?
            var body: some View { VStack { if let page { page } } }
        }
        let host = hosted(Screen(page: PageView(model: model)))
        let page = try XCTUnwrap(model.page?.view)
        XCTAssertEqual(page.bounds.size, CGSize(width: 120, height: 70))
        XCTAssertGreaterThan(page.tag, 0)
        host.rootView = Screen(page: nil)
        host.renderNow()
        XCTAssertEqual(page.tag, -1)
    }

    private final class Delegate: NSObject, UIApplicationDelegate {
        let mark = "made by its own initializer"
    }

    func testTheDelegateAdaptorCreatesUIKitsDelegate() {
        let previous = UIApplication.shared.delegate
        defer { UIApplication.shared.delegate = previous }
        let adaptor = UIApplicationDelegateAdaptor(Delegate.self)
        XCTAssertEqual(adaptor.wrappedValue.mark, "made by its own initializer")
        XCTAssertTrue(UIApplication.shared.delegate === adaptor.wrappedValue)
    }
}
