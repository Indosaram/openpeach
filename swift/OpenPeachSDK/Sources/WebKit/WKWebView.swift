import CoreGraphics
import OpenPeachFoundation
import QuartzCore
import UIKit

@MainActor
public final class WKContentWorld: NSObject {
    public let name: String?
    private init(_ name: String?) {
        self.name = name
        super.init()
    }
    public static let page = WKContentWorld(nil)
    /// Scripts share the page's world here: a frame has only one.
    public static let defaultClient = WKContentWorld(nil)
    public class func world(name: String) -> WKContentWorld { WKContentWorld(name) }
}

/// A web view shown by a frame of the browser OpenPeach runs in. See `_WebViewHost` for how.
@MainActor
open class WKWebView: UIView {
    private let ownConfiguration: WKWebViewConfiguration
    /// A copy, so changing it changes nothing; the objects in it are the web view's own.
    open var configuration: WKWebViewConfiguration { ownConfiguration.duplicate() }
    open weak var navigationDelegate: (any WKNavigationDelegate)?
    open weak var uiDelegate: (any WKUIDelegate)?
    open var customUserAgent: String? { didSet { _configurationChanged() } }
    open private(set) var url: URL?
    open private(set) var title: String?
    open private(set) var isLoading = false
    open private(set) var estimatedProgress = 0.0
    open private(set) var canGoBack = false
    open private(set) var canGoForward = false
    open var hasOnlySecureContent: Bool { url?.scheme == "https" }
    open var allowsBackForwardNavigationGestures = false
    open var allowsLinkPreview = true
    /// The browser's own developer tools show the page whatever this says.
    open var isInspectable = false
    open var pageZoom: CGFloat = 1 { didSet { _send("evaluate", ["call": 0, "source": "document.documentElement.style.zoom = \(pageZoom)"]) } }
    /// Holds the insets, colours and gestures an app sets. The page scrolls in its own frame, so the
    /// offset here stays where the app puts it.
    public let scrollView = UIScrollView()

    private var number = 0
    private var navigations: [Int: WKNavigation] = [:]
    private var lastNumber = 0
    private var calls: [Int: (Any?, (any Error)?) -> Void] = [:]
    private var tasks: [Int: SchemeTask] = [:]
    private var sentPlace: [String: Double]?
    private var isLeftToBrowser = false

    public init(frame: CGRect = .zero, configuration: WKWebViewConfiguration = WKWebViewConfiguration()) {
        ownConfiguration = configuration.duplicate()
        super.init(frame: frame)
        backgroundColor = .systemBackground
        scrollView.frame = bounds
        scrollView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(scrollView)
        number = _WebViewHost.shared.add(self)
        ownConfiguration.userContentController.use(by: self)
        _send("create", settings)
    }

    isolated deinit { _WebViewHost.shared.remove(number) }

    open override var _drawsOutsideLayers: Bool { true }

    open class func handlesURLScheme(_ urlScheme: String) -> Bool {
        ["http", "https", "about", "data", "blob", "file", "ftp", "javascript"].contains(urlScheme.lowercased())
    }

    // MARK: - Host

    func _send(_ op: String, _ values: [String: Any]) { _WebViewHost.shared.send(op, number, values) }

    private var settings: [String: Any] {
        let content = ownConfiguration.userContentController
        var all: [String: Any] = [
            "scripts": content.userScripts.map {
                ["source": $0.source, "atEnd": $0.injectionTime == .atDocumentEnd, "mainOnly": $0.isForMainFrameOnly] as [String: Any]
            },
            "handlers": content.handlers.keys.sorted(), "rules": content.ruleLists.map(\.rules),
            "schemes": ownConfiguration.schemeHandlers.keys.sorted(), "persistent": ownConfiguration.websiteDataStore.isPersistent,
            "proxied": !ownConfiguration.websiteDataStore.proxyConfigurations.isEmpty,
        ]
        if let agent = customUserAgent ?? ownConfiguration.applicationNameForUserAgent { all["userAgent"] = agent }
        return all
    }

    func _configurationChanged() { _send("configure", settings) }

    /// Where the web view is on screen at this moment of any animation, or nil if that is as last told.
    func _movedPlace() -> [String: Any]? {
        var shown = window != nil
        var alpha = 1.0
        let model = layer
        var rect = (model.presentation() ?? model).bounds
        var clip = CGRect.infinite
        let radius = Double((model.presentation() ?? model).cornerRadius)
        var next: CALayer? = model
        while let model = next {
            let now = model.presentation() ?? model
            if now.isHidden { shown = false }
            alpha *= Double(now.opacity)
            if now.masksToBounds { clip = clip.intersection(now.bounds) }
            if model === window?.layer { break }
            rect = Self.lift(rect, from: now)
            if !clip.isInfinite { clip = Self.lift(clip, from: now) }
            next = model.superlayer
        }
        let seen = clip.isInfinite ? rect : clip
        let place: [String: Double] = [
            "x": Double(rect.minX), "y": Double(rect.minY), "width": Double(rect.width), "height": Double(rect.height),
            "clipX": Double(seen.minX), "clipY": Double(seen.minY), "clipWidth": Double(seen.width), "clipHeight": Double(seen.height),
            "alpha": alpha, "hidden": shown ? 0 : 1, "radius": radius, "opaque": isOpaque ? 1 : 0,
        ]
        guard place != sentPlace else { return nil }
        sentPlace = place
        return [
            "x": place["x"]!, "y": place["y"]!, "width": place["width"]!, "height": place["height"]!,
            "clip": ["x": place["clipX"]!, "y": place["clipY"]!, "width": place["clipWidth"]!, "height": place["clipHeight"]!],
            "alpha": alpha, "hidden": !shown, "radius": radius, "opaque": isOpaque, "layer": Int(layer.openPeachLayerId),
        ]
    }

    /// A rectangle of a layer in its superlayer's coordinates.
    private static func lift(_ rect: CGRect, from layer: CALayer) -> CGRect {
        let bounds = layer.bounds
        let anchor = CGPoint(x: bounds.minX + bounds.width * layer.anchorPoint.x, y: bounds.minY + bounds.height * layer.anchorPoint.y)
        return rect.offsetBy(dx: -anchor.x, dy: -anchor.y).applying(CATransform3DGetAffineTransform(layer.transform))
            .offsetBy(dx: layer.position.x, dy: layer.position.y)
    }

    private func nextNumber() -> Int {
        lastNumber += 1
        return lastNumber
    }

    /// For a delegate's default: the browser does what it would do without an app.
    public func _leaveToBrowser() { isLeftToBrowser = true }

    private func answer(_ event: [String: Any], _ value: Any) {
        _send("answer", ["request": event["request"] ?? 0, "value": isLeftToBrowser ? "default" : value])
        isLeftToBrowser = false
    }

    func _schemeTaskEnded(_ task: Int) { tasks[task] = nil }

    private func navigation(_ event: [String: Any]) -> WKNavigation {
        let number = event["navigation"] as? Int ?? 0
        if let known = navigations[number] { return known }
        let new = WKNavigation()
        if number != 0 { navigations[number] = new }
        return new
    }

    private func end(_ event: [String: Any]) -> WKNavigation {
        defer { navigations[event["navigation"] as? Int ?? 0] = nil }
        isLoading = false
        return navigation(event)
    }

    func _receive(_ event: [String: Any]) {
        let frame = WKFrameInfo(event["frame"] as? [String: Any] ?? [:], in: self)
        let message = event["message"] as? String ?? ""
        switch event["event"] as? String {
        case "state":
            if let address = event["url"] as? String { url = URL(string: address) }
            if let new = event["title"] as? String { title = new }
            if let new = event["loading"] as? Bool { isLoading = new }
            if let new = event["progress"] as? Double { estimatedProgress = new }
            if let new = event["canGoBack"] as? Bool { canGoBack = new }
            if let new = event["canGoForward"] as? Bool { canGoForward = new }
        case "start":
            isLoading = true
            navigationDelegate?.webView(self, didStartProvisionalNavigation: navigation(event))
        case "commit": navigationDelegate?.webView(self, didCommit: navigation(event))
        case "finish":
            estimatedProgress = 1
            navigationDelegate?.webView(self, didFinish: end(event))
        case "fail":
            let error = NSError(
                domain: event["domain"] as? String ?? NSURLErrorDomain, code: event["code"] as? Int ?? NSURLErrorUnknown, userInfo: [NSLocalizedDescriptionKey: message])
            if event["provisional"] as? Bool ?? true {
                navigationDelegate?.webView(self, didFailProvisionalNavigation: end(event), withError: error)
            } else {
                navigationDelegate?.webView(self, didFail: end(event), withError: error)
            }
        case "crashed":
            isLoading = false
            navigationDelegate?.webViewWebContentProcessDidTerminate(self)
        case "message":
            let content = ownConfiguration.userContentController
            guard let name = event["name"] as? String, let handler = content.handlers[name] else { return }
            handler.userContentController(
                content, didReceive: WKScriptMessage(name: name, body: event["body"] ?? NSNull(), frameInfo: frame, webView: self))
        case "evaluated":
            guard let call = calls.removeValue(forKey: event["call"] as? Int ?? 0) else { return }
            if let thrown = event["error"] as? String {
                call(nil, WKError(code: .javaScriptExceptionOccurred, message: thrown))
            } else {
                call(event["value"], nil)
            }
        case "schemeStart":
            let request = URLRequest(event)
            guard let number = event["task"] as? Int, let scheme = request.url?.scheme,
                let handler = ownConfiguration.urlSchemeHandler(forURLScheme: scheme)
            else { return }
            let task = SchemeTask(number, request, handler, self)
            tasks[number] = task
            handler.webView(self, start: task)
        case "schemeStop":
            guard let task = tasks.removeValue(forKey: event["task"] as? Int ?? 0) else { return }
            task.stop()
            task.handler.webView(self, stop: task)
        case "action":
            guard let delegate = navigationDelegate else { return answer(event, true) }
            delegate.webView(self, decidePolicyFor: WKNavigationAction(event, in: self)) { self.answer(event, $0 == .allow) }
        case "response":
            let response = WKNavigationResponse(event)
            guard let delegate = navigationDelegate else { return answer(event, response.canShowMIMEType) }
            delegate.webView(self, decidePolicyFor: response) { self.answer(event, $0 == .allow) }
        case "window":
            let action = WKNavigationAction(event, in: self)
            let new = uiDelegate?.webView(self, createWebViewWith: configuration, for: action, windowFeatures: WKWindowFeatures())
            new?.load(action.request)
            answer(event, new != nil)
        case "alert":
            guard let uiDelegate else { return answer(event, true) }
            uiDelegate.webView(self, runJavaScriptAlertPanelWithMessage: message, initiatedByFrame: frame) { self.answer(event, true) }
        case "confirm":
            guard let uiDelegate else { return answer(event, false) }
            uiDelegate.webView(self, runJavaScriptConfirmPanelWithMessage: message, initiatedByFrame: frame) { self.answer(event, $0) }
        case "prompt":
            guard let uiDelegate else { return answer(event, NSNull()) }
            uiDelegate.webView(
                self, runJavaScriptTextInputPanelWithPrompt: message, defaultText: event["text"] as? String, initiatedByFrame: frame
            ) { self.answer(event, $0 ?? NSNull()) }
        case "files":
            guard let uiDelegate else { return answer(event, "default") }
            let wanted = WKOpenPanelParameters(allowsMultipleSelection: event["multiple"] as? Bool ?? false)
            uiDelegate.webView(self, runOpenPanelWith: wanted, initiatedByFrame: frame) { files in
                self.answer(event, (files ?? []).compactMap { file -> [String: Any]? in
                    (try? Data(contentsOf: file)).map { ["name": file.lastPathComponent, "data": $0.base64EncodedString()] }
                })
            }
        case "capture":
            guard let uiDelegate else { return answer(event, "default") }
            let type = WKMediaCaptureType(rawValue: event["type"] as? Int ?? 0) ?? .camera
            uiDelegate.webView(self, requestMediaCapturePermissionFor: frame.securityOrigin, initiatedByFrame: frame, type: type) {
                self.answer(event, $0 == .prompt ? "default" : $0 == .grant)
            }
        case "motion":
            guard let uiDelegate else { return answer(event, "default") }
            uiDelegate.webView(
                self, requestDeviceOrientationAndMotionPermissionFor: frame.securityOrigin, initiatedByFrame: frame
            ) { self.answer(event, $0 == .prompt ? "default" : $0 == .grant) }
        case "menu":
            guard let uiDelegate else { return answer(event, "default") }
            let element = WKContextMenuElementInfo(linkURL: (event["link"] as? String).flatMap(URL.init(string:)))
            uiDelegate.webView(self, contextMenuConfigurationForElement: element) { self.answer(event, $0 != nil) }
        case "closed": uiDelegate?.webViewDidClose(self)
        default: break
        }
    }

    // MARK: - Loading

    private func navigate(_ op: String, _ values: [String: Any] = [:]) -> WKNavigation {
        let navigation = WKNavigation()
        let number = nextNumber()
        navigations[number] = navigation
        (isLoading, estimatedProgress) = (true, 0)
        _send(op, values.merging(["navigation": number]) { $1 })
        return navigation
    }

    @discardableResult
    open func load(_ request: URLRequest) -> WKNavigation? {
        url = request.url
        return navigate("load", request.message)
    }

    @discardableResult
    open func loadHTMLString(_ string: String, baseURL: URL?) -> WKNavigation? {
        url = baseURL ?? blank
        return navigate("html", ["html": string, "url": (baseURL ?? blank).absoluteString])
    }

    @discardableResult
    open func load(_ data: Data, mimeType MIMEType: String, characterEncodingName: String, baseURL: URL) -> WKNavigation? {
        url = baseURL
        return navigate("data", [
            "data": data.base64EncodedString(), "mime": "\(MIMEType); charset=\(characterEncodingName)", "url": baseURL.absoluteString,
        ])
    }

    @discardableResult
    open func reload() -> WKNavigation? { url == nil ? nil : navigate("reload") }
    @discardableResult
    open func goBack() -> WKNavigation? { canGoBack ? navigate("back") : nil }
    @discardableResult
    open func goForward() -> WKNavigation? { canGoForward ? navigate("forward") : nil }

    open func stopLoading() {
        isLoading = false
        _send("stop", [:])
    }

    // MARK: - JavaScript

    open func evaluateJavaScript(_ javaScriptString: String, completionHandler: (@MainActor (Any?, (any Error)?) -> Void)? = nil) {
        let call = completionHandler == nil ? 0 : nextNumber()
        calls[call] = completionHandler
        _send("evaluate", ["call": call, "source": javaScriptString])
    }

    @discardableResult
    open func evaluateJavaScript(_ javaScriptString: String) async throws -> Any {
        try await result { self.evaluateJavaScript(javaScriptString, completionHandler: $0) } ?? NSNull()
    }

    /// Runs the body of an async function with the arguments as its variables.
    open func callAsyncJavaScript(
        _ functionBody: String, arguments: [String: Any] = [:], in frame: WKFrameInfo? = nil, contentWorld: WKContentWorld
    ) async throws -> Any? {
        guard JSONSerialization.isValidJSONObject(arguments) else {
            throw WKError(code: .javaScriptResultTypeIsUnsupported, message: "An argument has a type JavaScript has no value for")
        }
        return try await result { done in
            let call = self.nextNumber()
            self.calls[call] = done
            self._send("evaluate", ["call": call, "source": functionBody, "arguments": arguments])
        }
    }

    private struct Box: @unchecked Sendable { let value: Any? }

    private func result(_ start: (@escaping @MainActor (Any?, (any Error)?) -> Void) -> Void) async throws -> Any? {
        try await withCheckedThrowingContinuation { (next: CheckedContinuation<Box, any Error>) in
            start { value, error in
                if let error { next.resume(throwing: error) } else { next.resume(returning: Box(value: value is NSNull ? nil : value)) }
            }
        }.value
    }
}
