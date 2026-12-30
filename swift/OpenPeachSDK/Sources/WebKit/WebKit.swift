import CoreGraphics
import OpenPeachFoundation
import Network
import UIKit

// MARK: - Navigation

public final class WKNavigation: NSObject, @unchecked Sendable {}

public enum WKNavigationActionPolicy: Int, Sendable { case cancel = 0, allow, download }
public enum WKNavigationResponsePolicy: Int, Sendable { case cancel = 0, allow, download }
public enum WKNavigationType: Int, Sendable {
    case linkActivated = 0, formSubmitted, backForward, reload, formResubmitted
    case other = -1
}
public enum WKPermissionDecision: Int, Sendable { case prompt = 0, grant, deny }
public enum WKMediaCaptureType: Int, Sendable { case camera = 0, microphone, cameraAndMicrophone }

@MainActor
public final class WKSecurityOrigin: NSObject {
    public let `protocol`: String
    public let host: String
    /// 0 when the address names none, as WebKit has it.
    public let port: Int

    init(_ values: [String: Any]) {
        `protocol` = values["scheme"] as? String ?? ""
        host = values["host"] as? String ?? ""
        port = values["port"] as? Int ?? 0
        super.init()
    }
}

@MainActor
public final class WKFrameInfo: NSObject {
    public let isMainFrame: Bool
    public let request: URLRequest
    public let securityOrigin: WKSecurityOrigin
    public private(set) weak var webView: WKWebView?

    init(_ values: [String: Any], in webView: WKWebView?) {
        isMainFrame = values["main"] as? Bool ?? false
        request = URLRequest(url: (values["url"] as? String).flatMap(URL.init(string:)) ?? blank)
        securityOrigin = WKSecurityOrigin(values)
        self.webView = webView
        super.init()
    }
}

let blank = URL(string: "about:blank")!

extension URLRequest {
    init(_ values: [String: Any]) {
        self.init(url: (values["url"] as? String).flatMap(URL.init(string:)) ?? blank)
        httpMethod = values["method"] as? String ?? "GET"
        allHTTPHeaderFields = values["headers"] as? [String: String]
        httpBody = (values["body"] as? String).flatMap { Data(base64Encoded: $0) }
    }

    var message: [String: Any] {
        var all: [String: Any] = [
            "url": url?.absoluteString ?? "", "method": httpMethod ?? "GET", "headers": allHTTPHeaderFields ?? [:],
        ]
        if let httpBody { all["body"] = httpBody.base64EncodedString() }
        return all
    }
}

@MainActor
public final class WKNavigationAction: NSObject {
    public let request: URLRequest
    public let sourceFrame: WKFrameInfo
    /// Nil when it opens a new window.
    public let targetFrame: WKFrameInfo?
    public let navigationType: WKNavigationType
    public let shouldPerformDownload: Bool

    init(_ values: [String: Any], in webView: WKWebView) {
        request = URLRequest(values)
        sourceFrame = WKFrameInfo(values["frame"] as? [String: Any] ?? [:], in: webView)
        targetFrame = (values["target"] as? [String: Any]).map { WKFrameInfo($0, in: webView) }
        navigationType = (values["type"] as? Int).flatMap(WKNavigationType.init) ?? .other
        shouldPerformDownload = values["download"] as? Bool ?? false
        super.init()
    }
}

@MainActor
public final class WKNavigationResponse: NSObject {
    public let isForMainFrame: Bool
    public let response: URLResponse
    public let canShowMIMEType: Bool

    init(_ values: [String: Any]) {
        isForMainFrame = values["main"] as? Bool ?? true
        canShowMIMEType = values["canShow"] as? Bool ?? true
        let url = (values["url"] as? String).flatMap(URL.init(string:)) ?? blank
        let mime = values["mime"] as? String
        response = (values["status"] as? Int).flatMap {
            var headers = values["headers"] as? [String: String] ?? [:]
            if let mime, !headers.keys.contains(where: { $0.lowercased() == "content-type" }) { headers["Content-Type"] = mime }
            return HTTPURLResponse(url: url, statusCode: $0, httpVersion: "HTTP/1.1", headerFields: headers)
        } ?? URLResponse(url: url, mimeType: mime, expectedContentLength: -1, textEncodingName: nil)
        super.init()
    }
}

public final class WKWindowFeatures: NSObject, @unchecked Sendable {}

@MainActor
public final class WKOpenPanelParameters: NSObject {
    public let allowsMultipleSelection: Bool
    public let allowsDirectories = false
    init(allowsMultipleSelection: Bool) {
        self.allowsMultipleSelection = allowsMultipleSelection
        super.init()
    }
}

@MainActor
public final class WKContextMenuElementInfo: NSObject {
    public let linkURL: URL?
    init(linkURL: URL?) {
        self.linkURL = linkURL
        super.init()
    }
}

// MARK: - Errors

public let WKErrorDomain = "WKErrorDomain"

/// The codes and the user info key are WKError.h's.
public struct WKError: Error, Sendable, CustomNSError {
    public enum Code: Int, Sendable {
        case unknown = 1, webContentProcessTerminated, webViewInvalidated, javaScriptExceptionOccurred, javaScriptResultTypeIsUnsupported
        case contentRuleListStoreCompileFailed, contentRuleListStoreLookUpFailed, contentRuleListStoreRemoveFailed
    }
    public let code: Code
    let message: String
    public static var errorDomain: String { WKErrorDomain }
    public var errorCode: Int { code.rawValue }
    public var errorUserInfo: [String: Any] {
        code == .javaScriptExceptionOccurred
            ? [NSLocalizedDescriptionKey: "A JavaScript exception occurred", "WKJavaScriptExceptionMessage": message]
            : [NSLocalizedDescriptionKey: message]
    }
}

// MARK: - Configuration

@MainActor
public final class WKWebsiteDataStore: NSObject {
    private static let shared = WKWebsiteDataStore(persistent: true)
    public let isPersistent: Bool
    /// A page cannot send a frame's traffic through a proxy. A web view whose store has one gets
    /// nothing from the network at all: what the app wanted kept behind the proxy does not get out.
    public var proxyConfigurations: [ProxyConfiguration] = []

    init(persistent: Bool) {
        isPersistent = persistent
        super.init()
    }

    public static func `default`() -> WKWebsiteDataStore { shared }
    public static func nonPersistent() -> WKWebsiteDataStore { WKWebsiteDataStore(persistent: false) }
    public static func allWebsiteDataTypes() -> Set<String> {
        [WKWebsiteDataTypeCookies, WKWebsiteDataTypeLocalStorage, WKWebsiteDataTypeSessionStorage, WKWebsiteDataTypeDiskCache,
         WKWebsiteDataTypeMemoryCache, WKWebsiteDataTypeIndexedDBDatabases]
    }

    /// The browser keeps website data per origin, out of the app's reach, so there is nothing here to remove.
    public func removeData(ofTypes dataTypes: Set<String>, modifiedSince date: Date, completionHandler: @escaping @MainActor () -> Void) {
        completionHandler()
    }
    public func removeData(ofTypes dataTypes: Set<String>, modifiedSince date: Date) async {}
}

public let WKWebsiteDataTypeCookies = "WKWebsiteDataTypeCookies"
public let WKWebsiteDataTypeLocalStorage = "WKWebsiteDataTypeLocalStorage"
public let WKWebsiteDataTypeSessionStorage = "WKWebsiteDataTypeSessionStorage"
public let WKWebsiteDataTypeDiskCache = "WKWebsiteDataTypeDiskCache"
public let WKWebsiteDataTypeMemoryCache = "WKWebsiteDataTypeMemoryCache"
public let WKWebsiteDataTypeIndexedDBDatabases = "WKWebsiteDataTypeIndexedDBDatabases"

@MainActor
public final class WKScriptMessage: NSObject {
    public let name: String
    public let body: Any
    public let frameInfo: WKFrameInfo
    public private(set) weak var webView: WKWebView?

    init(name: String, body: Any, frameInfo: WKFrameInfo, webView: WKWebView?) {
        (self.name, self.body, self.frameInfo, self.webView) = (name, body, frameInfo, webView)
        super.init()
    }
}

@MainActor
public protocol WKScriptMessageHandler: AnyObject {
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage)
}

public enum WKUserScriptInjectionTime: Int, Sendable { case atDocumentStart = 0, atDocumentEnd }

public final class WKUserScript: NSObject, Sendable {
    public let source: String
    public let injectionTime: WKUserScriptInjectionTime
    public let isForMainFrameOnly: Bool

    public init(source: String, injectionTime: WKUserScriptInjectionTime, forMainFrameOnly: Bool) {
        (self.source, self.injectionTime, isForMainFrameOnly) = (source, injectionTime, forMainFrameOnly)
        super.init()
    }
}

public final class WKContentRuleList: NSObject, Sendable {
    public let identifier: String
    let rules: String
    init(identifier: String, rules: String) {
        (self.identifier, self.rules) = (identifier, rules)
        super.init()
    }
}

/// Keeps rule lists while the app runs. The rules are handed to the host as written.
@MainActor
public final class WKContentRuleListStore: NSObject {
    private static let shared = WKContentRuleListStore()
    private var lists: [String: WKContentRuleList] = [:]

    public static func `default`() -> WKContentRuleListStore! { shared }

    /// Checks what WebKit's compiler checks first: a non-empty array of rules that each have a trigger
    /// with a url-filter and an action with a known type.
    @discardableResult
    public func compileContentRuleList(
        forIdentifier identifier: String!, encodedContentRuleList: String!
    ) async throws -> WKContentRuleList? {
        let kinds: Set = ["block", "block-cookies", "css-display-none", "ignore-previous-rules", "make-https"]
        guard let identifier, let encodedContentRuleList,
            let rules = try? JSONSerialization.jsonObject(with: Data(encodedContentRuleList.utf8)) as? [[String: Any]],
            !rules.isEmpty,
            rules.allSatisfy({ rule in
                (rule["trigger"] as? [String: Any])?["url-filter"] is String
                    && ((rule["action"] as? [String: Any])?["type"] as? String).map(kinds.contains) == true
            })
        else { throw WKError(code: .contentRuleListStoreCompileFailed, message: "Rule list compilation failed") }
        let list = WKContentRuleList(identifier: identifier, rules: encodedContentRuleList)
        lists[identifier] = list
        return list
    }

    public func contentRuleList(forIdentifier identifier: String!) async throws -> WKContentRuleList? {
        guard let list = identifier.flatMap({ lists[$0] }) else {
            throw WKError(code: .contentRuleListStoreLookUpFailed, message: "Rule list lookup failed")
        }
        return list
    }

    public func removeContentRuleList(forIdentifier identifier: String!) async throws {
        guard identifier.flatMap({ lists.removeValue(forKey: $0) }) != nil else {
            throw WKError(code: .contentRuleListStoreRemoveFailed, message: "Rule list removal failed")
        }
    }

    public func availableIdentifiers() async -> [String]? { lists.keys.sorted() }
}

@MainActor
public final class WKUserContentController: NSObject {
    public private(set) var userScripts: [WKUserScript] = [] { didSet { changed() } }
    private(set) var handlers: [String: any WKScriptMessageHandler] = [:] { didSet { changed() } }
    private(set) var ruleLists: [WKContentRuleList] = [] { didSet { changed() } }
    private struct Weak { weak var view: WKWebView? }
    private var users: [Weak] = []

    func use(by view: WKWebView) { users.append(Weak(view: view)) }
    private func changed() { users.forEach { $0.view?._configurationChanged() } }

    public func addUserScript(_ userScript: WKUserScript) { userScripts.append(userScript) }
    public func removeAllUserScripts() { userScripts = [] }
    public func add(_ scriptMessageHandler: any WKScriptMessageHandler, name: String) {
        precondition(handlers[name] == nil, "a script message handler with the name '\(name)' already exists")
        handlers[name] = scriptMessageHandler
    }
    public func removeScriptMessageHandler(forName name: String) { handlers[name] = nil }
    public func removeAllScriptMessageHandlers() { handlers = [:] }
    public func add(_ contentRuleList: WKContentRuleList) {
        ruleLists.removeAll { $0.identifier == contentRuleList.identifier }
        ruleLists.append(contentRuleList)
    }
    public func remove(_ contentRuleList: WKContentRuleList) { ruleLists.removeAll { $0.identifier == contentRuleList.identifier } }
    public func removeAllContentRuleLists() { ruleLists = [] }
}

@MainActor
public final class WKPreferences: NSObject {
    public var javaScriptCanOpenWindowsAutomatically = false
    public var isElementFullscreenEnabled = false
}

@MainActor
public final class WKWebpagePreferences: NSObject {
    public var allowsContentJavaScript = true
}

public struct WKAudiovisualMediaTypes: OptionSet, Sendable {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let audio = WKAudiovisualMediaTypes(rawValue: 1 << 0)
    public static let video = WKAudiovisualMediaTypes(rawValue: 1 << 1)
    public static let all = WKAudiovisualMediaTypes(rawValue: UInt.max)
}

@MainActor
public final class WKWebViewConfiguration: NSObject {
    public var websiteDataStore = WKWebsiteDataStore.default()
    public var userContentController = WKUserContentController()
    public var preferences = WKPreferences()
    public var defaultWebpagePreferences: WKWebpagePreferences! = WKWebpagePreferences()
    public var allowsInlineMediaPlayback = UIDevice.current.userInterfaceIdiom == .pad
    public var mediaTypesRequiringUserActionForPlayback: WKAudiovisualMediaTypes = .all
    public var suppressesIncrementalRendering = false
    public var applicationNameForUserAgent: String?
    private(set) var schemeHandlers: [String: any WKURLSchemeHandler] = [:]

    public func setURLSchemeHandler(_ urlSchemeHandler: (any WKURLSchemeHandler)?, forURLScheme urlScheme: String) {
        let scheme = urlScheme.lowercased()
        precondition(!WKWebView.handlesURLScheme(scheme), "'\(scheme)' is a URL scheme that WKWebView handles natively")
        precondition(schemeHandlers[scheme] == nil, "URL scheme '\(scheme)' already has a registered URL scheme handler")
        schemeHandlers[scheme] = urlSchemeHandler
    }
    public func urlSchemeHandler(forURLScheme urlScheme: String) -> (any WKURLSchemeHandler)? { schemeHandlers[urlScheme.lowercased()] }

    /// Another configuration with the same store, content controller and handlers.
    func duplicate() -> WKWebViewConfiguration {
        let other = WKWebViewConfiguration()
        (other.websiteDataStore, other.userContentController) = (websiteDataStore, userContentController)
        (other.preferences, other.defaultWebpagePreferences) = (preferences, defaultWebpagePreferences)
        (other.allowsInlineMediaPlayback, other.applicationNameForUserAgent) = (allowsInlineMediaPlayback, applicationNameForUserAgent)
        other.mediaTypesRequiringUserActionForPlayback = mediaTypesRequiringUserActionForPlayback
        other.suppressesIncrementalRendering = suppressesIncrementalRendering
        other.schemeHandlers = schemeHandlers
        return other
    }
}

// MARK: - URL schemes

@MainActor
public protocol WKURLSchemeTask: AnyObject {
    var request: URLRequest { get }
    func didReceive(_ response: URLResponse)
    func didReceive(_ data: Data)
    func didFinish()
    func didFailWithError(_ error: any Error)
}

@MainActor
public protocol WKURLSchemeHandler: AnyObject {
    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask)
    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask)
}

/// WebKit raises an exception when a task gets its parts out of order or after it ended or was stopped,
/// and so does this.
@MainActor
final class SchemeTask: WKURLSchemeTask {
    let request: URLRequest
    let handler: any WKURLSchemeHandler
    private let number: Int
    private weak var webView: WKWebView?
    private var hasResponse = false
    private var isOver = false

    init(_ number: Int, _ request: URLRequest, _ handler: any WKURLSchemeHandler, _ webView: WKWebView) {
        (self.number, self.request, self.handler, self.webView) = (number, request, handler, webView)
    }

    func stop() { isOver = true }

    private func send(_ op: String, _ values: [String: Any]) {
        precondition(!isOver, "This task has already been stopped")
        webView?._send(op, values.merging(["task": number]) { $1 })
    }

    func didReceive(_ response: URLResponse) {
        let http = response as? HTTPURLResponse
        var headers: [String: String] = [:]
        for (name, value) in http?.allHeaderFields ?? [:] { headers["\(name)"] = "\(value)" }
        send("schemeResponse", [
            "status": http?.statusCode ?? 200, "mime": response.mimeType ?? "application/octet-stream", "headers": headers,
        ])
        hasResponse = true
    }

    func didReceive(_ data: Data) {
        precondition(hasResponse, "No response has been sent for this task")
        send("schemeData", ["data": data.base64EncodedString()])
    }

    func didFinish() {
        precondition(hasResponse, "No response has been sent for this task")
        end([:])
    }

    func didFailWithError(_ error: any Error) {
        let error = error as NSError
        end(["error": error.localizedDescription, "domain": error.domain, "code": error.code])
    }

    private func end(_ values: [String: Any]) {
        send("schemeEnd", values)
        isOver = true
        webView?._schemeTaskEnded(number)
    }
}
