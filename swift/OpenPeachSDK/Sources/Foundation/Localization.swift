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
        DispatchTime(uptimeNanoseconds: UInt64(max(0, OpenPeachRunLoop.main.currentTime) * 1_000_000_000))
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
        let (sum, overflows) = lhs.uptimeNanoseconds.addingReportingOverflow(delta)
        return DispatchTime(uptimeNanoseconds: overflows ? .max : sum)
    }

    /// Never.
    public static let distantFuture = DispatchTime(uptimeNanoseconds: .max)
}

/// A timer source. It fires on the main run loop, which every queue drains on.
public final class DispatchSourceTimer: @unchecked Sendable {
    private var handler: (() -> Void)?
    private var schedule: (start: Double, interval: Double)?
    private var timer: OpenPeachRunLoop.Timer?
    private var isResumed = false
    public private(set) var isCancelled = false

    public func schedule(
        deadline: DispatchTime, repeating interval: DispatchTimeInterval = .never, leeway: DispatchTimeInterval = .nanoseconds(0)
    ) {
        let step: Double
        switch interval {
        case .never: step = 0
        case .seconds(let count): step = Double(count)
        case .milliseconds(let count): step = Double(count) / 1_000
        case .microseconds(let count): step = Double(count) / 1_000_000
        case .nanoseconds(let count): step = Double(count) / 1_000_000_000
        }
        schedule(deadline: deadline, repeating: step, leeway: leeway)
    }

    public func schedule(deadline: DispatchTime, repeating interval: Double, leeway: DispatchTimeInterval = .nanoseconds(0)) {
        schedule = (Double(deadline.uptimeNanoseconds) / 1_000_000_000, interval)
        if isResumed { start() }
    }

    public func setEventHandler(handler: (() -> Void)?) { self.handler = handler }

    public func resume() {
        isResumed = true
        start()
    }
    public func activate() { resume() }
    public func suspend() {
        isResumed = false
        timer?.invalidate()
    }
    public func cancel() {
        isCancelled = true
        timer?.invalidate()
        handler = nil
    }

    private func start() {
        timer?.invalidate()
        guard !isCancelled, let schedule else { return }
        let timer = OpenPeachRunLoop.Timer(fireTime: schedule.start, interval: schedule.interval) { [weak self] _ in self?.handler?() }
        self.timer = timer
        OpenPeachRunLoop.main.add(timer)
    }

    deinit { timer?.invalidate() }
}

public enum DispatchSource {
    public static func makeTimerSource(queue: DispatchQueue? = nil) -> DispatchSourceTimer { DispatchSourceTimer() }
}

public enum DispatchTimeInterval: Equatable, Sendable {
    case seconds(Int)
    case milliseconds(Int)
    case microseconds(Int)
    case nanoseconds(Int)
    case never
}

public struct DispatchQoS: Equatable, Sendable {
    public enum QoSClass: Sendable {
        case background
        case utility
        case `default`
        case userInitiated
        case userInteractive
        case unspecified
    }

    public let qosClass: QoSClass
    public let relativePriority: Int
    public init(qosClass: QoSClass, relativePriority: Int) {
        self.qosClass = qosClass
        self.relativePriority = relativePriority
    }

    public static let background = DispatchQoS(qosClass: .background, relativePriority: 0)
    public static let utility = DispatchQoS(qosClass: .utility, relativePriority: 0)
    public static let `default` = DispatchQoS(qosClass: .default, relativePriority: 0)
    public static let userInitiated = DispatchQoS(qosClass: .userInitiated, relativePriority: 0)
    public static let userInteractive = DispatchQoS(qosClass: .userInteractive, relativePriority: 0)
    public static let unspecified = DispatchQoS(qosClass: .unspecified, relativePriority: 0)
}

public struct DispatchWorkItemFlags: OptionSet, Sendable {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    // dispatch/block.h
    public static let barrier = DispatchWorkItemFlags(rawValue: 0x1)
    public static let detached = DispatchWorkItemFlags(rawValue: 0x2)
    public static let assignCurrentContext = DispatchWorkItemFlags(rawValue: 0x4)
    public static let noQoS = DispatchWorkItemFlags(rawValue: 0x8)
    public static let inheritQoS = DispatchWorkItemFlags(rawValue: 0x10)
    public static let enforceQoS = DispatchWorkItemFlags(rawValue: 0x20)
}

public final class DispatchQueue: @unchecked Sendable {
    public static let main = DispatchQueue(label: "com.apple.main-thread")
    public let label: String

    public init(label: String) {
        self.label = label
    }

    public convenience init(
        label: String,
        qos: DispatchQoS = .unspecified,
        attributes: Attributes = [],
        autoreleaseFrequency: AutoreleaseFrequency = .inherit,
        target: DispatchQueue? = nil
    ) {
        // WASI has one thread, so every queue drains on the main run loop and priorities do not apply.
        _ = (qos, attributes, autoreleaseFrequency, target)
        self.init(label: label)
    }

    public struct Attributes: OptionSet, Sendable {
        public let rawValue: UInt64
        public init(rawValue: UInt64) { self.rawValue = rawValue }
        public static let concurrent = Attributes(rawValue: 1 << 1)
        public static let initiallyInactive = Attributes(rawValue: 1 << 2)
    }

    public enum AutoreleaseFrequency: Sendable {
        case inherit
        case workItem
        case never
    }

    public static func global(qos: DispatchQoS.QoSClass = .default) -> DispatchQueue {
        _ = qos
        return main
    }

    /// Runs `work` on a later block-draining point of the main run loop, never inside the call.
    public func async(execute work: @escaping @Sendable () -> Void) {
        OpenPeachRunLoop.main.perform(work)
    }

    /// Runs `work` immediately: with one thread nothing else can hold the queue, so flags change nothing.
    public func sync<T>(flags: DispatchWorkItemFlags = [], execute work: () throws -> T) rethrows -> T {
        try work()
    }

    public func asyncAfter(deadline: DispatchTime, execute work: @escaping @Sendable () -> Void) {
        OpenPeachRunLoop.main.perform(at: Double(deadline.uptimeNanoseconds) / 1_000_000_000, work)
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
