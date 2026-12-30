import BackgroundTasks
import CoreTransferable
import Foundation
import LocalAuthentication
import Network
@testable import OpenPeachFoundation
import Testing
@testable import UIKit
import UniformTypeIdentifiers
@testable import UserNotifications
@testable import WebKit

@Suite(.serialized) @MainActor struct SystemServiceTests {
    // MARK: - Selectors, timers

    @MainActor final class Target {
        var seen: [String] = []
        func plain() { seen.append("plain") }
        func sent(_ text: String) -> Int {
            seen.append(text)
            return 7
        }
    }

    @Test func selectorsCarryTheirMethod() {
        let target = Target()
        let sent = OpenPeachSelector("sent:", method: Target.sent)
        #expect(sent == "sent:" && sent.description == "sent:")
        #expect(sent.send(to: target, with: "x").result as? Int == 7)
        #expect(!sent.send(to: target, with: 5).handled, "an argument of another type is not passed on")
        #expect(!sent.send(to: NSObject(), with: "x").handled)
        #expect(!OpenPeachSelector("plain").send(to: target).handled, "a bare name has no method")
        _ = OpenPeachSelector("plain", method: Target.plain).send(to: target, with: "ignored")
        #expect(target.seen == ["x", "plain"])
    }

    // MARK: - Notifications

    final class Center: NSObject, UNUserNotificationCenterDelegate {
        var options: UNNotificationPresentationOptions = [.list, .badge]
        var shown: [String] = []
        var responses: [UNNotificationResponse] = []
        func userNotificationCenter(
            _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
        ) {
            shown.append(notification.request.identifier)
            completionHandler(options)
        }
        func userNotificationCenter(
            _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
            withCompletionHandler completionHandler: @escaping () -> Void
        ) {
            responses.append(response)
            completionHandler()
        }
    }

    private func request(_ name: String, after delay: TimeInterval?, badge: NSNumber? = nil) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        (content.title, content.badge) = (name, badge)
        return UNNotificationRequest(
            identifier: name, content: content,
            trigger: delay.map { UNTimeIntervalNotificationTrigger(timeInterval: $0, repeats: false) })
    }

    @Test func notificationsComeWhenDue() async throws {
        let (center, delegate) = (UNUserNotificationCenter.current(), Center())
        center.removeAllDeliveredNotifications()
        defer { center.removeAllDeliveredNotifications() }
        center.delegate = delegate
        // Nothing suspends until the last turn, so no other test can move the clock in between.
        let start = OpenPeachRunLoop.main.currentTime + 1
        _ = OpenPeachRunLoop.main.runTurn(now: start)
        center.add(request("now", after: nil), withCompletionHandler: nil)
        center.add(request("later", after: 5, badge: 3), withCompletionHandler: nil)
        center.add(request("never", after: 5), withCompletionHandler: nil)
        center.removePendingNotificationRequests(withIdentifiers: ["never"])
        _ = OpenPeachRunLoop.main.runTurn(now: start + 4.9)
        #expect(delegate.shown == ["now"])
        _ = OpenPeachRunLoop.main.runTurn(now: start + 5)
        #expect(delegate.shown == ["now", "later"])
        #expect(await center.pendingNotificationRequests().isEmpty)
        #expect(await center.deliveredNotifications().map(\.request.identifier) == ["now", "later"])

        center._respond(to: "later", action: "reply", text: "hi")
        let response = try #require(delegate.responses.first as? UNTextInputNotificationResponse)
        #expect(response.actionIdentifier == "reply" && response.userText == "hi")
        #expect(await center.deliveredNotifications().map(\.request.identifier) == ["now"])
    }

    @Test func notificationCategories() async {
        let center = UNUserNotificationCenter.current()
        let action = UNTextInputNotificationAction(
            identifier: "reply", title: "Reply", options: [], textInputButtonTitle: "Send", textInputPlaceholder: "...")
        let category = UNNotificationCategory(identifier: "chat", actions: [action], intentIdentifiers: [], options: .customDismissAction)
        center.setNotificationCategories([category])
        #expect(await center.notificationCategories() == [category])
        center.setNotificationCategories([])
    }

    // MARK: - Things a browser does not have

    @Test func deviceOwnerCannotBeChecked() async {
        let context = LAContext()
        #expect(context.biometryType == .none)
        #expect(!context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil))
        await #expect(throws: LAError(.passcodeNotSet)) {
            try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "x")
        }
        context.invalidate()
        await #expect(throws: LAError(.invalidContext)) {
            try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "x")
        }
    }

    @Test func backgroundTasksAreUnavailable() {
        #expect(throws: BGTaskScheduler.Error(.unavailable)) {
            try BGTaskScheduler.shared.submit(BGAppRefreshTaskRequest(identifier: "a"))
        }
    }

    @Test func pathMonitorReportsOnItsQueue() async {
        let monitor = NWPathMonitor()
        let first = await withCheckedContinuation { continuation in
            var once: CheckedContinuation<NWPath, Never>? = continuation
            monitor.pathUpdateHandler = { path in
                once?.resume(returning: path)
                once = nil
            }
            monitor.start(queue: .main)
        }
        #expect(first.status == monitor.currentPath.status)
        monitor.cancel()
    }

    // MARK: - Transferable

    struct Note: Codable, Transferable, Equatable {
        var text: String
        static var transferRepresentation: some TransferRepresentation {
            CodableRepresentation(contentType: .json)
            FileRepresentation(importedContentType: .plainText) { received in
                Note(text: received.file.lastPathComponent + ":" + String(decoding: try Data(contentsOf: received.file), as: UTF8.self))
            }
        }
    }

    @Test func itemsAreReadByType() async throws {
        #expect(try await Note._read(Data(#"{"text":"a"}"#.utf8), types: [.json], fileName: nil) == Note(text: "a"))
        #expect(try await Note._read(Data("b".utf8), types: [.utf8PlainText], fileName: "x/n.txt") == Note(text: "n.txt:b"))
        #expect(try await Note._read(Data(), types: [.png], fileName: nil) == nil)
    }

    @Test func typeConformance() {
        #expect(UTType.png.conforms(to: .image) && UTType.mpeg4Movie.conforms(to: .audiovisualContent))
        #expect(!UTType.png.conforms(to: .audiovisualContent))
        #expect(UTType(filenameExtension: "jpeg") == .jpeg)
    }

    // MARK: - Web views

    final class Page: NSObject, WKScriptMessageHandler, WKURLSchemeHandler, WKNavigationDelegate {
        var messages: [(name: String, body: Any, frame: WKFrameInfo)] = []
        var started: [any WKURLSchemeTask] = []
        var stopped = 0
        var log: [String] = []
        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            messages.append((message.name, message.body, message.frameInfo))
        }
        func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) { started.append(urlSchemeTask) }
        func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) { stopped += 1 }
        func webView(
            _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
        ) {
            decisionHandler(navigationAction.request.url?.host == "bad.example" ? .cancel : .allow)
        }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { log.append("finish") }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
            let error = error as NSError
            log.append("\(error.domain) \(error.code) \(error.localizedDescription)")
        }
    }

    private func webView(_ page: Page) -> (WKWebView, Int) {
        _ = _WebViewHost.shared._poll()
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(page, forURLScheme: "app")
        configuration.userContentController.add(page, name: "bridge")
        configuration.userContentController.addUserScript(
            WKUserScript(source: "1", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let view = WKWebView(frame: CGRect(x: 10, y: 20, width: 100, height: 50), configuration: configuration)
        view.navigationDelegate = page
        return (view, _WebViewHost.shared._poll().first { $0["op"] as? String == "create" }?["view"] as? Int ?? -1)
    }

    /// Goes through the exported functions and their JSON, as the host does.
    private func poll() throws -> [[String: Any]] {
        let count = Int(op_web_view_poll())
        guard count > 0 else { return [] }
        let data = Data(bytes: try #require(op_web_view_batch()), count: count)
        return try #require(try JSONSerialization.jsonObject(with: data) as? [[String: Any]])
    }
    private func deliver(_ event: [String: Any]) throws {
        let data = try JSONSerialization.data(withJSONObject: [event])
        #expect(data.withUnsafeBytes { op_web_view_deliver($0.bindMemory(to: UInt8.self).baseAddress, UInt32($0.count)) } == 0)
    }

    @Test func webViewLoadsAndFinishes() throws {
        let page = Page()
        let (view, number) = webView(page)
        let navigation = try #require(view.load(URLRequest(url: URL(string: "app://page/index.html")!)))
        let load = try #require(try poll().first { $0["op"] as? String == "load" })
        #expect(load["url"] as? String == "app://page/index.html" && load["view"] as? Int == number)
        try deliver(["view": number, "event": "start", "navigation": load["navigation"]!])
        #expect(view.isLoading)
        try deliver(["view": number, "event": "state", "title": "T", "url": "app://page/index.html", "canGoBack": true])
        try deliver(["view": number, "event": "finish", "navigation": load["navigation"]!])
        #expect(view.title == "T" && view.canGoBack && !view.isLoading && page.log == ["finish"])
        withExtendedLifetime(navigation) {}
    }

    @Test func webViewMessagesAndFrames() throws {
        let page = Page()
        let (view, number) = webView(page)
        let frame: [String: Any] = ["main": false, "url": "https://a.example/x", "scheme": "https", "host": "a.example", "port": 8443]
        try deliver(["view": number, "event": "message", "name": "bridge", "body": ["n": 1], "frame": frame])
        try deliver(["view": number, "event": "message", "name": "other", "body": 1, "frame": frame])
        let message = try #require(page.messages.first)
        #expect(page.messages.count == 1 && (message.body as? [String: Int]) == ["n": 1])
        #expect(!message.frame.isMainFrame && message.frame.securityOrigin.host == "a.example" && message.frame.securityOrigin.port == 8443)
        withExtendedLifetime(view) {}
    }

    @Test func webViewKeepsTheErrorOfASchemeTask() throws {
        let page = Page()
        let (view, number) = webView(page)
        try deliver(["view": number, "event": "schemeStart", "task": 1, "url": "app://page/a", "method": "GET", "headers": [:]])
        try #require(page.started.first).didFailWithError(NSError(domain: "Feed", code: 7, userInfo: [NSLocalizedDescriptionKey: "none"]))
        let end = try #require(try poll().first { $0["op"] as? String == "schemeEnd" })
        #expect(end["domain"] as? String == "Feed" && end["code"] as? Int == 7 && end["error"] as? String == "none")
        try deliver(["view": number, "event": "fail", "navigation": 1, "provisional": true, "domain": "Feed", "code": 7, "message": "none"])
        #expect(page.log == ["Feed 7 none"])
        withExtendedLifetime(view) {}
    }

    @Test func webViewSchemeTask() throws {
        let page = Page()
        let (view, number) = webView(page)
        try deliver(["view": number, "event": "schemeStart", "task": 4, "url": "app://page/a.js", "method": "GET", "headers": ["X": "1"]])
        let task = try #require(page.started.first)
        #expect(task.request.url?.path == "/a.js" && task.request.value(forHTTPHeaderField: "X") == "1")
        task.didReceive(
            HTTPURLResponse(url: task.request.url!, statusCode: 201, httpVersion: nil, headerFields: ["Content-Type": "text/javascript"])!)
        task.didReceive(Data("hi".utf8))
        task.didFinish()
        let answers = try poll().filter { ($0["op"] as? String ?? "").hasPrefix("scheme") }
        #expect(answers.map { $0["op"] as? String } == ["schemeResponse", "schemeData", "schemeEnd"])
        #expect(answers.allSatisfy { $0["task"] as? Int == 4 })
        #expect(answers[0]["status"] as? Int == 201 && answers[1]["data"] as? String == "aGk=")
        try deliver(["view": number, "event": "schemeStart", "task": 5, "url": "app://page/b.js", "method": "GET"])
        try deliver(["view": number, "event": "schemeStop", "task": 5])
        #expect(page.stopped == 1)
        withExtendedLifetime(view) {}
    }

    @Test func webViewPolicyAndScripts() throws {
        let page = Page()
        let (view, number) = webView(page)
        for (request, host) in [(1, "good.example"), (2, "bad.example")] {
            try deliver(["view": number, "event": "action", "request": request, "url": "https://\(host)/", "method": "GET", "type": 0])
        }
        let answers = try poll().filter { $0["op"] as? String == "answer" }
        #expect(answers.map { $0["request"] as? Int } == [1, 2])
        #expect(answers.map { $0["value"] as? Bool } == [true, false])

        var results: [String] = []
        view.evaluateJavaScript("1+1") { value, error in results.append(error == nil ? "\(value as? Int ?? 0)" : "error") }
        view.evaluateJavaScript("x") { value, error in results.append(error == nil ? "value" : "error") }
        let calls = try poll().filter { $0["op"] as? String == "evaluate" }.compactMap { $0["call"] as? Int }
        #expect(calls.count == 2)
        try deliver(["view": number, "event": "evaluated", "call": calls[0], "value": 2])
        try deliver(["view": number, "event": "evaluated", "call": calls[1], "error": "x is not defined"])
        #expect(results == ["2", "error"])
    }

    @Test func webViewPlace() throws {
        let page = Page()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 300, height: 300))
        let clip = UIView(frame: CGRect(x: 50, y: 50, width: 60, height: 60))
        clip.clipsToBounds = true
        window.addSubview(clip)
        let (view, number) = webView(page)
        clip.addSubview(view)
        window.isHidden = false
        let place = try #require(try poll().last { $0["op"] as? String == "place" && $0["view"] as? Int == number })
        func rect(_ value: Any?) -> [Double] {
            ["x", "y", "width", "height"].map { ((value as? [String: Any])?[$0] as? NSNumber)?.doubleValue ?? .nan }
        }
        #expect(rect(place) == [60, 70, 100, 50])
        #expect(place["layer"] as? Int == Int(view.layer.openPeachLayerId), "what the host draws above the page")
        // The frame the clipping view leaves; the host cuts the web view to it.
        #expect(rect(place["clip"]) == [50, 50, 60, 60])
        #expect(try !poll().contains { $0["op"] as? String == "place" }, "a view that stays is not reported again")
    }

    // MARK: - Local Timezone (POSIX TZ) Date Formatting

    @Test func gregorianParsesPosixTzAndFormatsLocalTime() throws {
        #expect(_OpenPeachGregorian.parsePosixTimeZoneOffsetSeconds("UTC-9:00") == 9 * 3600)
        #expect(_OpenPeachGregorian.parsePosixTimeZoneOffsetSeconds("UTC+7:00") == -7 * 3600)
        #expect(_OpenPeachGregorian.parsePosixTimeZoneOffsetSeconds("UTC-5:30") == 5 * 3600 + 30 * 60)
        #expect(_OpenPeachGregorian.parsePosixTimeZoneOffsetSeconds("UTC+0:00") == 0)
        #expect(_OpenPeachGregorian.parsePosixTimeZoneOffsetSeconds("KST-9") == 9 * 3600)
        #expect(_OpenPeachGregorian.parsePosixTimeZoneOffsetSeconds("PST8PDT") == -8 * 3600)
        #expect(_OpenPeachGregorian.parsePosixTimeZoneOffsetSeconds("Asia/Seoul") == nil)
        #expect(_OpenPeachGregorian.parsePosixTimeZoneOffsetSeconds("") == nil)

        // 2026-06-15T00:00:00Z
        let utcMidnight = try #require(_OpenPeachGregorian.date(year: 2026, month: 6, day: 15, hour: 0, minute: 0, second: 0, timeZoneOffsetSeconds: 0))
        let kst = _OpenPeachGregorian.localTimeZoneOffsetSeconds(environment: ["TZ": "UTC-9:00"])
        let pdt = _OpenPeachGregorian.localTimeZoneOffsetSeconds(environment: ["TZ": "UTC+7:00"])
        #expect(kst == 32400)
        #expect(pdt == -25200)

        #expect(_OpenPeachGregorian.formatAbbreviatedDate(utcMidnight, timeZoneOffsetSeconds: kst) == "15 Jun 2026")
        #expect(_OpenPeachGregorian.formatShortTime(utcMidnight, timeZoneOffsetSeconds: kst) == "9:00 AM")
        #expect(_OpenPeachGregorian.formatAbbreviatedDate(utcMidnight, timeZoneOffsetSeconds: pdt) == "14 Jun 2026")
        #expect(_OpenPeachGregorian.formatShortTime(utcMidnight, timeZoneOffsetSeconds: pdt) == "5:00 PM")

        // Round-trip local midnight in KST back to civil components
        let kstMidnight = try #require(_OpenPeachGregorian.date(year: 2026, month: 6, day: 15, hour: 0, minute: 0, second: 0, timeZoneOffsetSeconds: kst))
        #expect(kstMidnight.timeIntervalSince1970 == utcMidnight.timeIntervalSince1970 - 32400)
        let roundTrip = _OpenPeachGregorian.components(from: kstMidnight, timeZoneOffsetSeconds: kst)
        #expect(roundTrip.year == 2026 && roundTrip.month == 6 && roundTrip.day == 15 && roundTrip.hour == 0)
    }
}
