import XCTest
@testable import SwiftUI
@testable import UIKit

@MainActor
final class LifecycleTests: XCTestCase {
    func testAnOpenedURLReachesTheViewsOnTheScreen() throws {
        let url = try XCTUnwrap(URL(string: "app://page/1"))
        var opened: [URL] = []
        var shows = true
        let host = hosted(VStack { if shows { Color.red.onOpenURL { opened.append($0) } } })
        XCTAssertTrue(_openPeachOpenURL(url))
        XCTAssertEqual(opened, [url])
        shows = false
        host.rootView = VStack { if shows { Color.red.onOpenURL { opened.append($0) } } }
        host.renderNow()
        XCTAssertFalse(_openPeachOpenURL(url))
        XCTAssertEqual(opened, [url])
    }

    func testTheHostsExportOffersAURLToTheViewsAndThenToTheDelegate() {
        final class Delegate: UIResponder, UIApplicationDelegate {
            var opened: [URL] = []
            func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any]) -> Bool {
                opened.append(url)
                return url.scheme == "app"
            }
        }
        func open(_ link: String) -> UInt32 {
            let bytes = Array(link.utf8)
            return bytes.withUnsafeBufferPointer { op_open_url($0.baseAddress, UInt32($0.count)) }
        }
        let app = UIApplication.shared
        let (handler, delegate) = (app._openURLHandler, app.delegate)
        defer { (app._openURLHandler, app.delegate) = (handler, delegate) }
        let own = Delegate()
        (app._openURLHandler, app.delegate) = (_openPeachOpenURL, own)

        var opened: [String] = []
        let host = hosted(Color.red.onOpenURL { opened.append($0.absoluteString) })
        XCTAssertEqual(open("app://page/caf%C3%A9"), 1)
        XCTAssertEqual(opened, ["app://page/caf%C3%A9"])
        XCTAssertEqual(own.opened, [])

        host.rootView = Color.red.onOpenURL { _ in }
        app._openURLHandler = nil
        XCTAssertEqual(open("app://page/2"), 1)
        XCTAssertEqual(open("other://page/2"), 0)
        XCTAssertEqual(own.opened.count, 2)
        XCTAssertEqual(open(""), 0)
    }

    func testAPageDrawnBeforeItIsInAWindowAppearsOnce() {
        let log = Log()
        let host = _UIHostingView(rootView: Text("page")
            .onAppear { log.add("appear") }
            .onDisappear { log.add("disappear") }
            .ignoresSafeArea())
        host.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        host.renderNow()
        let window = UIWindow(frame: host.frame)
        window.addSubview(host)
        window.makeKeyAndVisible()
        host.renderNow()
        XCTAssertEqual(log.events, ["appear"])
        window.isHidden = true
    }

    @MainActor
    private final class Log {
        var events: [String] = []
        func add(_ event: String) { events.append(event) }
    }

    private struct Screen: View {
        let log: Log
        var shows = true
        var value = 0

        var body: some View {
            VStack {
                if shows {
                    Text("Row \(value)")
                        .onAppear { log.add("appear") }
                        .onDisappear { log.add("disappear") }
                        .onChange(of: value) { old, new in log.add("\(old)->\(new)") }
                }
            }
        }
    }

    private func host<V: View>(_ view: V) -> _UIHostingView<V> {
        let host = _UIHostingView(rootView: view)
        host.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        host.renderNow()
        return host
    }

    func testAppearanceChangeAndDisappearanceRunOncePerTransition() {
        let log = Log()
        let host = host(Screen(log: log))
        XCTAssertEqual(log.events, ["appear"])

        host.renderNow()
        XCTAssertEqual(log.events, ["appear"], "drawing the same tree again is not an appearance")

        host.rootView = Screen(log: log, value: 3)
        host.renderNow()
        XCTAssertEqual(log.events, ["appear", "0->3"])

        host.rootView = Screen(log: log, shows: false)
        host.renderNow()
        XCTAssertEqual(log.events, ["appear", "0->3", "disappear"])

        host.rootView = Screen(log: log)
        host.renderNow()
        XCTAssertEqual(log.events.last, "appear", "a view that comes back appears again")
    }

    func testInitialOnChangeReportsTheFirstValue() {
        let log = Log()
        let host = host(Text("a").onChange(of: 7, initial: true) { old, new in log.add("\(old)->\(new)") })
        XCTAssertEqual(log.events, ["7->7"])
        withExtendedLifetime(host) {}
    }

    func testTaskStartsOnAppearanceAndIsCancelledOnDisappearance() async {
        let started = expectation(description: "task started")
        let cancelled = expectation(description: "task cancelled")
        struct Screen: View {
            let shows: Bool
            let action: @MainActor () async -> Void
            var body: some View {
                VStack { if shows { Text("a").task { await action() } } }
            }
        }
        let action: @MainActor () async -> Void = {
            started.fulfill()
            let (stream, _) = AsyncStream<Void>.makeStream()
            // Never yields, so only cancellation ends it.
            for await _ in stream {}
            if Task.isCancelled { cancelled.fulfill() }
        }
        let host = host(Screen(shows: true, action: action))
        await fulfillment(of: [started], timeout: 5)
        host.rootView = Screen(shows: false, action: action)
        host.renderNow()
        await fulfillment(of: [cancelled], timeout: 5)
    }

    func testTaskWithAnIdentityRestartsWhenItChanges() async {
        let first = expectation(description: "first"), second = expectation(description: "second")
        struct Screen: View {
            let id: Int
            let ran: @MainActor (Int) -> Void
            var body: some View { Text("a").task(id: id) { ran(id) } }
        }
        let ran: @MainActor (Int) -> Void = { $0 == 1 ? first.fulfill() : second.fulfill() }
        let host = host(Screen(id: 1, ran: ran))
        await fulfillment(of: [first], timeout: 5)
        host.rootView = Screen(id: 2, ran: ran)
        host.renderNow()
        await fulfillment(of: [second], timeout: 5)
    }
}
