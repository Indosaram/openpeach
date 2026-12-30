import Foundation

#if os(WASI)

// URL loading without a network. A program in WASI has no sockets and the host passes no requests on,
// so file: and data: addresses load and everything else fails the way it does on a device that is
// offline. An answer that never came must not look like an empty one.

/// The spelling a header already has, whatever its case (RFC 9110, 5.1).
private func _headerName(_ name: String, in headers: [String: String]) -> String {
    headers.keys.first { $0.caseInsensitiveCompare(name) == .orderedSame } ?? name
}

public struct URLRequest: Equatable, Hashable, Sendable {
    public var url: URL?
    public var httpMethod: String?
    public var allHTTPHeaderFields: [String: String]?
    public var httpBody: Data?
    public var timeoutInterval: TimeInterval

    public init(url: URL, timeoutInterval: TimeInterval = 60.0) {
        self.url = url
        self.httpMethod = "GET"
        self.allHTTPHeaderFields = nil
        self.httpBody = nil
        self.timeoutInterval = timeoutInterval
    }

    public mutating func setValue(_ value: String?, forHTTPHeaderField field: String) {
        var headers = allHTTPHeaderFields ?? [:]
        headers[_headerName(field, in: headers)] = value
        allHTTPHeaderFields = headers
    }

    public mutating func addValue(_ value: String, forHTTPHeaderField field: String) {
        var headers = allHTTPHeaderFields ?? [:]
        let name = _headerName(field, in: headers)
        headers[name] = headers[name].map { "\($0),\(value)" } ?? value
        allHTTPHeaderFields = headers
    }

    public func value(forHTTPHeaderField field: String) -> String? {
        allHTTPHeaderFields.flatMap { $0[_headerName(field, in: $0)] }
    }
}

open class URLResponse: @unchecked Sendable {
    public let url: URL?
    public let mimeType: String?
    /// -1 when the length is not known.
    public let expectedContentLength: Int64
    public let textEncodingName: String?

    public init(
        url: URL?,
        mimeType: String? = nil,
        expectedContentLength: Int = 0,
        textEncodingName: String? = nil
    ) {
        self.url = url
        self.mimeType = mimeType
        self.expectedContentLength = Int64(expectedContentLength)
        self.textEncodingName = textEncodingName
    }
}

open class HTTPURLResponse: URLResponse, @unchecked Sendable {
    public let statusCode: Int
    public let allHeaderFields: [AnyHashable: Any]
    private let headers: [String: String]

    public init?(
        url: URL,
        statusCode: Int,
        httpVersion: String?,
        headerFields: [String: String]?
    ) {
        _ = httpVersion
        self.statusCode = statusCode
        headers = headerFields ?? [:]
        allHeaderFields = headers
        let length = headers[_headerName("Content-Length", in: headers)].flatMap(Int.init)
        super.init(url: url, mimeType: nil, expectedContentLength: length ?? -1, textEncodingName: nil)
    }

    open func value(forHTTPHeaderField field: String) -> String? { headers[_headerName(field, in: headers)] }
}

open class URLSessionConfiguration: @unchecked Sendable {
    open var timeoutIntervalForRequest: TimeInterval = 60
    open var timeoutIntervalForResource: TimeInterval = 7 * 24 * 60 * 60
    open var allowsCellularAccess = true
    open var waitsForConnectivity = false
    open var httpAdditionalHeaders: [AnyHashable: Any]?
    open var httpMaximumConnectionsPerHost = 6
    open var connectionProxyDictionary: [AnyHashable: Any]?
    public let identifier: String?

    fileprivate init(identifier: String? = nil) { self.identifier = identifier }

    /// A new one each time, as in Apple's: changing one does not change the next.
    open class var `default`: URLSessionConfiguration { URLSessionConfiguration() }
    open class var ephemeral: URLSessionConfiguration { URLSessionConfiguration() }
    open class func background(withIdentifier identifier: String) -> URLSessionConfiguration {
        URLSessionConfiguration(identifier: identifier)
    }
}

public protocol URLSessionDelegate: AnyObject, Sendable {
    func urlSession(_ session: URLSession, didBecomeInvalidWithError error: (any Error)?)
}
public extension URLSessionDelegate {
    func urlSession(_ session: URLSession, didBecomeInvalidWithError error: (any Error)?) {}
}

public protocol URLSessionTaskDelegate: URLSessionDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?)
}
public extension URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {}
}

public protocol URLSessionDataDelegate: URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void)
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data)
}
public extension URLSessionDataDelegate {
    func urlSession(
        _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) { completionHandler(.allow) }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {}
}

open class URLSessionTask: @unchecked Sendable {
    public enum State: Int, Sendable { case running, suspended, canceling, completed }

    public let taskIdentifier: Int
    public let originalRequest: URLRequest?
    open var currentRequest: URLRequest? { originalRequest }
    public private(set) var response: URLResponse?
    public private(set) var error: (any Error)?
    /// Tasks start out suspended.
    public private(set) var state = State.suspended
    private let session: URLSession
    private let finish: ((Data?, URLResponse?, (any Error)?) -> Void)?

    fileprivate init(
        _ request: URLRequest, in session: URLSession, finish: ((Data?, URLResponse?, (any Error)?) -> Void)?
    ) {
        taskIdentifier = session.makeIdentifier()
        originalRequest = request
        self.session = session
        self.finish = finish
        session.unfinished += 1
    }

    open func resume() {
        guard state == .suspended else { return }
        state = .running
        OpenPeachRunLoop.main.perform { self.load() }
    }

    open func suspend() { if state == .running { state = .suspended } }

    /// Ends the task with `.cancelled`, unless it is over.
    open func cancel() {
        guard state == .running || state == .suspended else { return }
        state = .canceling
        OpenPeachRunLoop.main.perform { self.complete(nil, URLError(.cancelled)) }
    }

    private func load() {
        guard state == .running, let request = originalRequest else { return }
        do {
            let (data, response) = try URLSession.load(request)
            self.response = response
            guard finish == nil, let task = self as? URLSessionDataTask,
                let delegate = session.delegate as? any URLSessionDataDelegate
            else { return complete(data, nil) }
            delegate.urlSession(session, dataTask: task, didReceive: response) { answer in
                guard answer != .cancel else { return self.cancel() }
                guard self.state == .running else { return }
                if !data.isEmpty { delegate.urlSession(self.session, dataTask: task, didReceive: data) }
                self.complete(data, nil)
            }
        } catch { complete(nil, error) }
    }

    private func complete(_ data: Data?, _ error: (any Error)?) {
        guard state == .running || state == .canceling else { return }
        state = .completed
        self.error = error
        if let finish {
            finish(data, response, error)
        } else {
            (session.delegate as? any URLSessionTaskDelegate)?.urlSession(session, task: self, didCompleteWithError: error)
        }
        session.unfinished -= 1
        session.invalidateIfDone()
    }
}

open class URLSessionDataTask: URLSessionTask, @unchecked Sendable {}
open class URLSessionUploadTask: URLSessionDataTask, @unchecked Sendable {}
open class URLSessionDownloadTask: URLSessionTask, @unchecked Sendable {}

public final class URLSession: @unchecked Sendable {
    public enum ResponseDisposition: Int, Sendable { case cancel, allow, becomeDownload, becomeStream }

    public static let shared = URLSession(configuration: .default)

    public let configuration: URLSessionConfiguration
    /// Kept until the session is invalidated, as Apple documents.
    public private(set) var delegate: (any URLSessionDelegate)?
    fileprivate var unfinished = 0
    private var isEnding = false
    private var tasks = 0

    /// Delegate calls come on the main queue, the only one, whatever `delegateQueue` is.
    public init(
        configuration: URLSessionConfiguration, delegate: (any URLSessionDelegate)? = nil, delegateQueue: OperationQueue? = nil
    ) {
        _ = delegateQueue
        self.configuration = configuration
        self.delegate = delegate
    }

    fileprivate func makeIdentifier() -> Int {
        precondition(!isEnding, "the session was invalidated")
        tasks += 1
        return tasks
    }

    public func finishTasksAndInvalidate() {
        guard self !== Self.shared else { return }
        isEnding = true
        invalidateIfDone()
    }

    fileprivate func invalidateIfDone() {
        guard isEnding, unfinished == 0, let delegate else { return }
        self.delegate = nil
        delegate.urlSession(self, didBecomeInvalidWithError: nil)
    }

    fileprivate static func load(_ request: URLRequest) throws -> (Data, URLResponse) {
        guard let url = request.url else { throw URLError(.badURL) }
        switch url.scheme?.lowercased() {
        case "file":
            guard let data = FileManager.default.contents(atPath: url.path) else { throw URLError(.fileDoesNotExist) }
            return (data, URLResponse(url: url, expectedContentLength: data.count))
        case "data":
            // RFC 2397: data:[<type>][;base64],<data>
            let text = url.absoluteString.dropFirst("data:".count)
            guard let comma = text.firstIndex(of: ",") else { throw URLError(.badURL) }
            let (head, body) = (text[..<comma], String(text[text.index(after: comma)...]).removingPercentEncoding)
            let isBase64 = head.lowercased().hasSuffix(";base64")
            guard let body, let data = isBase64 ? Data(base64Encoded: body) : Data(body.utf8) else {
                throw URLError(.cannotDecodeContentData)
            }
            let type = head.split(separator: ";").first.map(String.init) ?? ""
            return (data, URLResponse(url: url, mimeType: type.contains("/") ? type : "text/plain", expectedContentLength: data.count))
        case "http", "https": throw URLError(.notConnectedToInternet)
        default: throw URLError(.unsupportedURL)
        }
    }

    // MARK: - Tasks

    public func dataTask(with request: URLRequest) -> URLSessionDataTask { URLSessionDataTask(request, in: self, finish: nil) }
    public func dataTask(with url: URL) -> URLSessionDataTask { dataTask(with: URLRequest(url: url)) }

    public func dataTask(
        with request: URLRequest,
        completionHandler: @escaping @Sendable (Data?, URLResponse?, (any Error)?) -> Void
    ) -> URLSessionDataTask {
        URLSessionDataTask(request, in: self, finish: completionHandler)
    }
    public func dataTask(
        with url: URL,
        completionHandler: @escaping @Sendable (Data?, URLResponse?, (any Error)?) -> Void
    ) -> URLSessionDataTask {
        dataTask(with: URLRequest(url: url), completionHandler: completionHandler)
    }

    // MARK: - async

    public func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let task = URLSessionBox()
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                let made = dataTask(with: request) { data, response, error in
                    if let data, let response {
                        continuation.resume(returning: (data, response))
                    } else {
                        continuation.resume(throwing: error ?? URLError(.unknown))
                    }
                }
                task.task = made
                made.resume()
            }
        } onCancel: { task.task?.cancel() }
    }
    public func data(from url: URL) async throws -> (Data, URLResponse) { try await data(for: URLRequest(url: url)) }

    public func upload(for request: URLRequest, from bodyData: Data) async throws -> (Data, URLResponse) {
        var request = request
        request.httpBody = bodyData
        return try await data(for: request)
    }

    /// The file is the caller's to move or delete.
    public func download(for request: URLRequest) async throws -> (URL, URLResponse) {
        let (data, response) = try await data(for: request)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("CFNetworkDownload_\(UUID().uuidString).tmp")
        try data.write(to: file)
        return (file, response)
    }
    public func download(from url: URL) async throws -> (URL, URLResponse) { try await download(for: URLRequest(url: url)) }
}

private final class URLSessionBox: @unchecked Sendable { var task: URLSessionDataTask? }

#endif
