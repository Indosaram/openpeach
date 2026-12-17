// Clean-room OSLog module for OpenPeachSDK (host + wasm32).
// Implements Logger, OSLog, OSLogType, OSLogPrivacy, OSLogMessage with
// privacy-aware StringInterpolation, and a lightweight in-memory capture sink.

import Foundation

public struct OSLogType: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: UInt8

    public init(rawValue: UInt8) {
        self.rawValue = rawValue
    }

    public static let `default` = OSLogType(rawValue: 0x00)
    public static let info = OSLogType(rawValue: 0x01)
    public static let debug = OSLogType(rawValue: 0x02)
    public static let error = OSLogType(rawValue: 0x10)
    public static let fault = OSLogType(rawValue: 0x11)
}

public final class OSLog: Sendable {
    public static let `default` = OSLog(subsystem: "default", category: "default")
    public static let disabled = OSLog(subsystem: "", category: "", isDisabled: true)

    public let subsystem: String
    public let category: String
    public let isDisabled: Bool

    public init(subsystem: String, category: String) {
        self.subsystem = subsystem
        self.category = category
        self.isDisabled = false
    }

    private init(subsystem: String, category: String, isDisabled: Bool) {
        self.subsystem = subsystem
        self.category = category
        self.isDisabled = isDisabled
    }
}

public struct OSLogPrivacy: Equatable, Hashable, Sendable {
    public enum Mask: Equatable, Hashable, Sendable {
        case none
        case hash
    }

    private enum Kind: Equatable, Hashable, Sendable {
        case auto
        case `public`
        case `private`
        case sensitive
    }

    private let kind: Kind
    public let mask: Mask

    private init(kind: Kind, mask: Mask = .none) {
        self.kind = kind
        self.mask = mask
    }

    public static let auto = OSLogPrivacy(kind: .auto)
    public static let `public` = OSLogPrivacy(kind: .public)
    public static let `private` = OSLogPrivacy(kind: .private)
    public static let sensitive = OSLogPrivacy(kind: .sensitive)

    public static func auto(mask: Mask) -> OSLogPrivacy {
        OSLogPrivacy(kind: .auto, mask: mask)
    }

    public static func `private`(mask: Mask) -> OSLogPrivacy {
        OSLogPrivacy(kind: .private, mask: mask)
    }

    public static func sensitive(mask: Mask) -> OSLogPrivacy {
        OSLogPrivacy(kind: .sensitive, mask: mask)
    }

    internal var isRedacted: Bool {
        kind == .private || kind == .sensitive
    }
}

public struct OSLogMessage: ExpressibleByStringInterpolation, ExpressibleByStringLiteral, Sendable, CustomStringConvertible {
    public let description: String

    public init(stringLiteral value: String) {
        self.description = value
    }

    public init(stringInterpolation: StringInterpolation) {
        self.description = stringInterpolation.storage
    }

    public struct StringInterpolation: StringInterpolationProtocol, Sendable {
        fileprivate var storage: String

        public init(literalCapacity: Int, interpolationCount: Int) {
            self.storage = ""
            self.storage.reserveCapacity(literalCapacity + interpolationCount * 16)
        }

        public mutating func appendLiteral(_ literal: String) {
            storage.append(literal)
        }

        public mutating func appendInterpolation<T>(
            _ value: T,
            privacy: OSLogPrivacy = .auto
        ) {
            if privacy.isRedacted {
                storage.append("<private>")
            } else {
                storage.append(String(describing: value))
            }
        }
    }
}

public struct OSLogRecord: Equatable, Sendable {
    public let subsystem: String
    public let category: String
    public let level: OSLogType
    public let message: String

    public init(subsystem: String, category: String, level: OSLogType, message: String) {
        self.subsystem = subsystem
        self.category = category
        self.level = level
        self.message = message
    }
}

public enum OSLogStore {
    private final class Box: @unchecked Sendable {
        let lock = NSLock()
        var records: [OSLogRecord] = []
        let maxRecords = 256
    }

    private static let box = Box()

    internal static func append(_ record: OSLogRecord) {
        box.lock.lock()
        defer { box.lock.unlock() }
        if box.records.count >= box.maxRecords {
            box.records.removeFirst(box.records.count - box.maxRecords + 1)
        }
        box.records.append(record)
    }

    public static func recentRecords() -> [OSLogRecord] {
        box.lock.lock()
        defer { box.lock.unlock() }
        return box.records
    }

    public static func clear() {
        box.lock.lock()
        defer { box.lock.unlock() }
        box.records.removeAll()
    }
}

public struct Logger: Sendable {
    public let subsystem: String
    public let category: String
    private let isDisabled: Bool

    public init(subsystem: String = "", category: String = "") {
        self.subsystem = subsystem
        self.category = category
        self.isDisabled = false
    }

    public init(_ log: OSLog) {
        self.subsystem = log.subsystem
        self.category = log.category
        self.isDisabled = log.isDisabled
    }

    public func log(_ message: OSLogMessage) {
        log(level: .default, message)
    }

    public func log(level: OSLogType, _ message: OSLogMessage) {
        guard !isDisabled else { return }
        OSLogStore.append(
            OSLogRecord(
                subsystem: subsystem,
                category: category,
                level: level,
                message: message.description
            )
        )
    }

    public func trace(_ message: OSLogMessage) {
        log(level: .debug, message)
    }

    public func debug(_ message: OSLogMessage) {
        log(level: .debug, message)
    }

    public func info(_ message: OSLogMessage) {
        log(level: .info, message)
    }

    public func notice(_ message: OSLogMessage) {
        log(level: .default, message)
    }

    public func warning(_ message: OSLogMessage) {
        log(level: .error, message)
    }

    public func error(_ message: OSLogMessage) {
        log(level: .error, message)
    }

    public func critical(_ message: OSLogMessage) {
        log(level: .fault, message)
    }

    public func fault(_ message: OSLogMessage) {
        log(level: .fault, message)
    }
}

public func os_log(_ type: OSLogType = .default, log: OSLog = .default, _ message: String) {
    Logger(log).log(level: type, OSLogMessage(stringLiteral: message))
}

public struct OSAllocatedUnfairLock<State>: @unchecked Sendable {
    private final class Storage: @unchecked Sendable {
        let lock = NSLock()
        var state: State

        init(state: State) {
            self.state = state
        }
    }

    private let storage: Storage

    public init(initialState: State) {
        self.storage = Storage(state: initialState)
    }

    public init(uncheckedState initialState: State) {
        self.storage = Storage(state: initialState)
    }

    public func withLock<R>(_ body: (inout State) throws -> R) rethrows -> R {
        storage.lock.lock()
        defer { storage.lock.unlock() }
        return try body(&storage.state)
    }

    public func withLockUnchecked<R>(_ body: (inout State) throws -> R) rethrows -> R {
        storage.lock.lock()
        defer { storage.lock.unlock() }
        return try body(&storage.state)
    }

    public func withLockIfAvailable<R>(_ body: (inout State) throws -> R) rethrows -> R? {
        guard storage.lock.try() else { return nil }
        defer { storage.lock.unlock() }
        return try body(&storage.state)
    }

    public func lock() {
        storage.lock.lock()
    }

    public func unlock() {
        storage.lock.unlock()
    }

    public func lockIfAvailable() -> Bool {
        storage.lock.try()
    }
}

public extension OSAllocatedUnfairLock where State == Void {
    init() {
        self.init(initialState: ())
    }

    func withLock<R>(_ body: () throws -> R) rethrows -> R {
        storage.lock.lock()
        defer { storage.lock.unlock() }
        return try body()
    }

    func withLockIfAvailable<R>(_ body: () throws -> R) rethrows -> R? {
        guard storage.lock.try() else { return nil }
        defer { storage.lock.unlock() }
        return try body()
    }
}

