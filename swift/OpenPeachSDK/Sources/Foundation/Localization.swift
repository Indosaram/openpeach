import Foundation

#if os(WASI)

extension Bundle {
    /// Fallback `Bundle.module` for WASI builds when a target does not synthesize a resource bundle.
    public static var module: Bundle { .main }
}

extension URL {
    public static var documentsDirectory: URL {
        URL(fileURLWithPath: "/Documents", isDirectory: true)
    }

    public static var cachesDirectory: URL {
        URL(fileURLWithPath: "/Caches", isDirectory: true)
    }

    public static var temporaryDirectory: URL {
        URL(fileURLWithPath: "/tmp", isDirectory: true)
    }

    public func appending(path: String) -> URL {
        appendingPathComponent(path)
    }
}

extension String {
    /// Clean-room WASI implementation of Foundation's `String.LocalizationValue`.
    public struct LocalizationValue: ExpressibleByStringLiteral, ExpressibleByStringInterpolation, Equatable, Hashable, Sendable {
        public let key: String

        public init(_ value: String) {
            self.key = value
        }

        public init(stringLiteral value: String) {
            self.key = value
        }

        public init(stringInterpolation: StringInterpolation) {
            self.key = stringInterpolation.output
        }

        public struct StringInterpolation: StringInterpolationProtocol, Sendable {
            fileprivate var output: String = ""

            public init(literalCapacity: Int, interpolationCount: Int) {
                self.output.reserveCapacity(literalCapacity + interpolationCount * 8)
            }

            public mutating func appendLiteral(_ literal: String) {
                output.append(literal)
            }

            public mutating func appendInterpolation(_ value: String) {
                output.append(value)
            }

            public mutating func appendInterpolation(_ value: Substring) {
                output.append(contentsOf: value)
            }

            public mutating func appendInterpolation(_ value: Int) {
                output.append(String(value))
            }

            public mutating func appendInterpolation(_ value: Double) {
                output.append(String(value))
            }

            public mutating func appendInterpolation(_ value: Float) {
                output.append(String(value))
            }

            public mutating func appendInterpolation<T: CustomStringConvertible>(_ value: T) {
                output.append(value.description)
            }

            public mutating func appendInterpolation<T>(_ value: T) {
                output.append(String(describing: value))
            }

            public mutating func appendInterpolation<T: CVarArg>(_ value: T, specifier: String) {
                output.append(String(format: specifier, value))
            }

            public mutating func appendInterpolation(_ value: Int, specifier: String) {
                output.append(String(format: specifier, value))
            }

            public mutating func appendInterpolation(_ value: Double, specifier: String) {
                output.append(String(format: specifier, value))
            }

            public mutating func appendInterpolation(_ value: Float, specifier: String) {
                output.append(String(format: specifier, Double(value)))
            }
        }
    }

    public init(
        localized keyAndValue: String.LocalizationValue,
        table: String? = nil,
        bundle: Bundle? = nil,
        locale: Locale = .current,
        comment: StaticString? = nil
    ) {
        _ = table
        _ = bundle
        _ = locale
        _ = comment
        self = keyAndValue.key
    }

    public init(
        localized key: StaticString,
        defaultValue: String.LocalizationValue,
        table: String? = nil,
        bundle: Bundle? = nil,
        locale: Locale = .current,
        comment: StaticString? = nil
    ) {
        _ = key
        _ = table
        _ = bundle
        _ = locale
        _ = comment
        self = defaultValue.key
    }

    public init(localized resource: LocalizedStringResource) {
        self = resource.defaultValue.key
    }
}

public extension String.StandardComparator {
    static var localizedStandard: String.StandardComparator { .lexical }
}

public struct LocalizedStringResource: ExpressibleByStringLiteral, ExpressibleByStringInterpolation, Equatable, Hashable, Sendable {
    public enum BundleDescription: Equatable, Hashable, @unchecked Sendable {
        case main
        case atURL(URL)
        case forClass(AnyClass)

        public static func == (lhs: BundleDescription, rhs: BundleDescription) -> Bool {
            switch (lhs, rhs) {
            case (.main, .main): return true
            case let (.atURL(a), .atURL(b)): return a == b
            case let (.forClass(a), .forClass(b)): return ObjectIdentifier(a) == ObjectIdentifier(b)
            default: return false
            }
        }

        public func hash(into hasher: inout Hasher) {
            switch self {
            case .main:
                hasher.combine(0)
            case let .atURL(url):
                hasher.combine(1)
                hasher.combine(url)
            case let .forClass(cls):
                hasher.combine(2)
                hasher.combine(ObjectIdentifier(cls))
            }
        }
    }

    public let key: String
    public let defaultValue: String.LocalizationValue
    public let table: String?
    public var locale: Locale
    public let bundle: BundleDescription

    public init(
        _ key: StaticString,
        defaultValue: String.LocalizationValue? = nil,
        table: String? = nil,
        locale: Locale = .current,
        bundle: BundleDescription = .main,
        comment: StaticString? = nil
    ) {
        _ = comment
        let keyString = String(describing: key)
        self.key = keyString
        self.defaultValue = defaultValue ?? String.LocalizationValue(keyString)
        self.table = table
        self.locale = locale
        self.bundle = bundle
    }

    public init(stringLiteral value: String) {
        self.key = value
        self.defaultValue = String.LocalizationValue(value)
        self.table = nil
        self.locale = .current
        self.bundle = .main
    }

    @_disfavoredOverload
    public init(
        _ keyAndValue: String,
        table: String? = nil,
        locale: Locale = .current,
        bundle: BundleDescription = .main
    ) {
        self.key = keyAndValue
        self.defaultValue = String.LocalizationValue(keyAndValue)
        self.table = table
        self.locale = locale
        self.bundle = bundle
    }

    public init(stringInterpolation: String.LocalizationValue.StringInterpolation) {
        let val = String.LocalizationValue(stringInterpolation: stringInterpolation)
        self.key = val.key
        self.defaultValue = val
        self.table = nil
        self.locale = .current
        self.bundle = .main
    }
}

public extension Measurement {
    func formatted() -> String {
        "\(value) \(unit.symbol)"
    }
}

// MARK: - WASI URLSession / URLRequest Shims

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
        headers[field] = value
        allHTTPHeaderFields = headers
    }

    public mutating func addValue(_ value: String, forHTTPHeaderField field: String) {
        var headers = allHTTPHeaderFields ?? [:]
        if let existing = headers[field] {
            headers[field] = "\(existing),\(value)"
        } else {
            headers[field] = value
        }
        allHTTPHeaderFields = headers
    }

    public func value(forHTTPHeaderField field: String) -> String? {
        allHTTPHeaderFields?[field]
    }
}

open class URLResponse: @unchecked Sendable {
    public let url: URL?
    public let mimeType: String?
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

    public init?(
        url: URL,
        statusCode: Int,
        httpVersion: String?,
        headerFields: [String: String]?
    ) {
        _ = httpVersion
        self.statusCode = statusCode
        self.allHeaderFields = headerFields ?? [:]
        super.init(url: url, mimeType: nil, expectedContentLength: 0, textEncodingName: nil)
    }
}

open class URLSessionTask: @unchecked Sendable {
    public init() {}
    open func resume() {}
    open func cancel() {}
    open func suspend() {}
}

open class URLSessionDataTask: URLSessionTask {
    private let _onResume: (() -> Void)?
    public init(onResume: (() -> Void)? = nil) {
        self._onResume = onResume
        super.init()
    }
    open override func resume() {
        _onResume?()
    }
}

public final class URLSession: @unchecked Sendable {
    public static let shared = URLSession()

    private init() {}

    public func data(from url: URL) async throws -> (Data, URLResponse) {
        (Data(), URLResponse(url: url))
    }

    public func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        (Data(), URLResponse(url: request.url))
    }

    public func upload(for request: URLRequest, from bodyData: Data) async throws -> (Data, URLResponse) {
        (bodyData, URLResponse(url: request.url))
    }

    public func dataTask(
        with url: URL,
        completionHandler: @escaping @Sendable (Data?, URLResponse?, Error?) -> Void
    ) -> URLSessionDataTask {
        URLSessionDataTask {
            completionHandler(Data(), URLResponse(url: url), nil)
        }
    }

    public func dataTask(
        with request: URLRequest,
        completionHandler: @escaping @Sendable (Data?, URLResponse?, Error?) -> Void
    ) -> URLSessionDataTask {
        URLSessionDataTask {
            completionHandler(Data(), URLResponse(url: request.url), nil)
        }
    }
}

#endif

public extension AttributeScopes {
    struct OpenPeachTextAttributes: AttributeScope {
        public let kern: KernAttribute
    }
}

public enum KernAttribute: CodableAttributedStringKey {
    public typealias Value = Double
    public static let name = "OpenPeachKern"
}

public extension AttributeDynamicLookup {
    subscript<T: AttributedStringKey>(dynamicMember keyPath: KeyPath<AttributeScopes.OpenPeachTextAttributes, T>) -> T {
        self[T.self]
    }
}

#if os(WASI)
public struct DispatchTime: Equatable, Comparable, Sendable {
    public let uptimeNanoseconds: UInt64

    public init(uptimeNanoseconds: UInt64) {
        self.uptimeNanoseconds = uptimeNanoseconds
    }

    public static func now() -> DispatchTime {
        DispatchTime(uptimeNanoseconds: 0)
    }

    public static func < (lhs: DispatchTime, rhs: DispatchTime) -> Bool {
        lhs.uptimeNanoseconds < rhs.uptimeNanoseconds
    }

    public static func + (lhs: DispatchTime, rhs: Double) -> DispatchTime {
        let delta = rhs > 0 ? UInt64(rhs * 1_000_000_000) : 0
        return DispatchTime(uptimeNanoseconds: lhs.uptimeNanoseconds &+ delta)
    }

    public static func + (lhs: DispatchTime, rhs: DispatchTimeInterval) -> DispatchTime {
        let delta: UInt64
        switch rhs {
        case .seconds(let v): delta = v > 0 ? UInt64(v) * 1_000_000_000 : 0
        case .milliseconds(let v): delta = v > 0 ? UInt64(v) * 1_000_000 : 0
        case .microseconds(let v): delta = v > 0 ? UInt64(v) * 1_000 : 0
        case .nanoseconds(let v): delta = v > 0 ? UInt64(v) : 0
        case .never: delta = .max
        }
        return DispatchTime(uptimeNanoseconds: lhs.uptimeNanoseconds &+ delta)
    }
}

public enum DispatchTimeInterval: Equatable, Sendable {
    case seconds(Int)
    case milliseconds(Int)
    case microseconds(Int)
    case nanoseconds(Int)
    case never
}

public final class DispatchQueue: @unchecked Sendable {
    public static let main = DispatchQueue(label: "com.apple.main-thread")
    public let label: String

    public init(label: String) {
        self.label = label
    }

    public static func global(qos: Int = 0) -> DispatchQueue {
        _ = qos
        return main
    }

    public func async(execute work: @escaping @Sendable () -> Void) {
        work()
    }

    public func asyncAfter(deadline: DispatchTime, execute work: @escaping @Sendable () -> Void) {
        _ = (deadline, work)
    }
}
#endif

#if os(WASI)
public final class ListFormatter: @unchecked Sendable {
    public var locale: Locale = .current

    public init() {}

    public func string(from items: [Any]) -> String? {
        Self.localizedString(byJoining: items.map { String(describing: $0) })
    }

    public static func localizedString(byJoining strings: [String]) -> String {
        switch strings.count {
        case 0: return ""
        case 1: return strings[0]
        case 2: return "\(strings[0]) and \(strings[1])"
        default:
            let head = strings.dropLast().joined(separator: ", ")
            return "\(head), and \(strings[strings.count - 1])"
        }
    }
}
#endif
