import Foundation
import CoreGraphics
import UIKit

// MARK: - WKWebView Supporting Types

public final class WKNavigation: NSObject, @unchecked Sendable {}

public enum WKNavigationActionPolicy: Int, Equatable, Sendable {
    case cancel = 0
    case allow = 1
}

public final class WKNavigationAction: NSObject, @unchecked Sendable {
    public let request: URLRequest
    public init(request: URLRequest = URLRequest(url: URL(string: "about:blank")!)) {
        self.request = request
        super.init()
    }
}

public final class WKWindowFeatures: NSObject, @unchecked Sendable {}

public final class WKWebsiteDataStore: NSObject, @unchecked Sendable {
    private static let _default = WKWebsiteDataStore()
    public let isPersistent: Bool

    public init(persistent: Bool = true) {
        self.isPersistent = persistent
        super.init()
    }

    public static func `default`() -> WKWebsiteDataStore { _default }
    public static func nonPersistent() -> WKWebsiteDataStore { WKWebsiteDataStore(persistent: false) }
    public static func allWebsiteDataTypes() -> Set<String> { ["cookies", "localStorage", "cache"] }

    public func removeData(ofTypes dataTypes: Set<String>, modifiedSince date: Date, completionHandler: @escaping @Sendable () -> Void) {
        _ = (dataTypes, date)
        completionHandler()
    }
}

public final class WKScriptMessage: NSObject, @unchecked Sendable {
    public let name: String
    public let body: Any
    public init(name: String, body: Any) {
        self.name = name
        self.body = body
        super.init()
    }
}

public protocol WKScriptMessageHandler: AnyObject {
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage)
}

public enum WKUserScriptInjectionTime: Int, Sendable {
    case atDocumentStart = 0
    case atDocumentEnd = 1
}

public final class WKUserScript: NSObject, @unchecked Sendable {
    public let source: String
    public let injectionTime: WKUserScriptInjectionTime
    public let isForMainFrameOnly: Bool

    public init(source: String, injectionTime: WKUserScriptInjectionTime, forMainFrameOnly: Bool) {
        self.source = source
        self.injectionTime = injectionTime
        self.isForMainFrameOnly = forMainFrameOnly
        super.init()
    }
}

public final class WKUserContentController: NSObject, @unchecked Sendable {
    public private(set) var userScripts: [WKUserScript] = []
    private var handlers: [String: any WKScriptMessageHandler] = [:]

    public func addUserScript(_ userScript: WKUserScript) {
        userScripts.append(userScript)
    }

    public func removeAllUserScripts() {
        userScripts.removeAll()
    }

    public func add(_ scriptMessageHandler: any WKScriptMessageHandler, name: String) {
        handlers[name] = scriptMessageHandler
    }

    public func removeScriptMessageHandler(forName name: String) {
        handlers.removeValue(forKey: name)
    }
}

public final class WKWebViewConfiguration: NSObject, @unchecked Sendable {
    public var websiteDataStore: WKWebsiteDataStore = .default()
    public var userContentController: WKUserContentController = WKUserContentController()
    public var allowsInlineMediaPlayback: Bool = true
    public var applicationNameForUserAgent: String?
}

// MARK: - Delegates

public protocol WKNavigationDelegate: AnyObject {
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!)
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!)
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error)
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error)
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView)
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void)
}

public extension WKNavigationDelegate {
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {}
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {}
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {}
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {}
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {}
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(.allow)
    }
}

public protocol WKUIDelegate: AnyObject {
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView?
}

public extension WKUIDelegate {
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        nil
    }
}

// MARK: - WKWebView

open class WKWebView: UIView, @unchecked Sendable {
    public let configuration: WKWebViewConfiguration
    public weak var navigationDelegate: (any WKNavigationDelegate)?
    public weak var uiDelegate: (any WKUIDelegate)?
    public var customUserAgent: String?
    public private(set) var url: URL?
    public private(set) var title: String?
    public private(set) var isLoading: Bool = false
    public private(set) var canGoBack: Bool = false
    public private(set) var canGoForward: Bool = false
    public var allowsBackForwardNavigationGestures: Bool = false

    public init(frame: CGRect = .zero, configuration: WKWebViewConfiguration = WKWebViewConfiguration()) {
        self.configuration = configuration
        super.init(frame: frame)
    }

    @discardableResult
    public func load(_ request: URLRequest) -> WKNavigation? {
        self.url = request.url
        let nav = WKNavigation()
        navigationDelegate?.webView(self, didCommit: nav)
        navigationDelegate?.webView(self, didFinish: nav)
        return nav
    }

    @discardableResult
    public func loadHTMLString(_ string: String, baseURL: URL?) -> WKNavigation? {
        self.url = baseURL
        _ = string
        let nav = WKNavigation()
        navigationDelegate?.webView(self, didFinish: nav)
        return nav
    }

    @discardableResult
    public func reload() -> WKNavigation? {
        let nav = WKNavigation()
        navigationDelegate?.webView(self, didFinish: nav)
        return nav
    }

    public func stopLoading() {
        isLoading = false
    }

    public func evaluateJavaScript(_ javaScriptString: String, completionHandler: ((Any?, (any Error)?) -> Void)? = nil) {
        _ = javaScriptString
        completionHandler?(nil, nil)
    }

    public func evaluateJavaScript(_ javaScriptString: String) async throws -> Any {
        _ = javaScriptString
        return ""
    }
}
