import Foundation

// MARK: - Combine (Clean-Room Reactive Publishers & Subscribers)

/// Clean-room cancellation token modeled after `Combine.AnyCancellable`.
public final class OPAnyCancellable: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelAction: (() -> Void)?

    public init(_ cancelAction: @escaping () -> Void) {
        self.cancelAction = cancelAction
    }

    public func cancel() {
        lock.lock()
        let action = cancelAction
        cancelAction = nil
        lock.unlock()
        action?()
    }

    public func store(in set: inout [OPAnyCancellable]) {
        set.append(self)
    }

    deinit {
        cancel()
    }
}

/// Clean-room subject modeled after `Combine.PassthroughSubject`.
public final class OPPassthroughSubject<Output: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var nextID: Int = 0
    private var subscribers: [Int: @Sendable (Output) -> Void] = [:]
    private var isFinished: Bool = false

    public init() {}

    public func send(_ value: Output) {
        lock.lock()
        guard !isFinished else {
            lock.unlock()
            return
        }
        let callbacks = Array(subscribers.values)
        lock.unlock()
        for callback in callbacks {
            callback(value)
        }
    }

    public func sendCompletion() {
        lock.lock()
        isFinished = true
        subscribers.removeAll()
        lock.unlock()
    }

    @discardableResult
    public func sink(_ receiveValue: @escaping @Sendable (Output) -> Void) -> OPAnyCancellable {
        lock.lock()
        if isFinished {
            lock.unlock()
            return OPAnyCancellable {}
        }
        let id = nextID
        nextID += 1
        subscribers[id] = receiveValue
        lock.unlock()

        return OPAnyCancellable { [weak self] in
            guard let self else { return }
            self.lock.lock()
            self.subscribers.removeValue(forKey: id)
            self.lock.unlock()
        }
    }

    public var subscriberCount: Int {
        lock.lock(); defer { lock.unlock() }
        return subscribers.count
    }
}

/// Clean-room stateful subject modeled after `Combine.CurrentValueSubject`.
public final class OPCurrentValueSubject<Output: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var _value: Output
    private var nextID: Int = 0
    private var subscribers: [Int: @Sendable (Output) -> Void] = [:]
    private var isFinished: Bool = false

    public init(_ initialValue: Output) {
        self._value = initialValue
    }

    public var value: Output {
        get {
            lock.lock(); defer { lock.unlock() }
            return _value
        }
        set {
            send(newValue)
        }
    }

    public func send(_ newValue: Output) {
        lock.lock()
        guard !isFinished else {
            lock.unlock()
            return
        }
        _value = newValue
        let callbacks = Array(subscribers.values)
        lock.unlock()
        for callback in callbacks {
            callback(newValue)
        }
    }

    public func sendCompletion() {
        lock.lock()
        isFinished = true
        subscribers.removeAll()
        lock.unlock()
    }

    @discardableResult
    public func sink(_ receiveValue: @escaping @Sendable (Output) -> Void) -> OPAnyCancellable {
        lock.lock()
        let current = _value
        if isFinished {
            lock.unlock()
            receiveValue(current)
            return OPAnyCancellable {}
        }
        let id = nextID
        nextID += 1
        subscribers[id] = receiveValue
        lock.unlock()

        receiveValue(current)

        return OPAnyCancellable { [weak self] in
            guard let self else { return }
            self.lock.lock()
            self.subscribers.removeValue(forKey: id)
            self.lock.unlock()
        }
    }
}

// MARK: - Network (Clean-Room NWPathMonitor Reachability State)

public enum OPNWPathStatus: String, Codable, Equatable, Sendable {
    case satisfied
    case unsatisfied
    case requiresConnection
}

public enum OPNWInterfaceType: String, Codable, Equatable, Sendable {
    case wifi
    case cellular
    case wiredEthernet
    case loopback
    case other
}

public struct OPNWPath: Codable, Equatable, Sendable {
    public let status: OPNWPathStatus
    public let availableInterfaces: [OPNWInterfaceType]
    public let isExpensive: Bool
    public let isConstrained: Bool

    public init(
        status: OPNWPathStatus = .satisfied,
        availableInterfaces: [OPNWInterfaceType] = [.wifi],
        isExpensive: Bool = false,
        isConstrained: Bool = false
    ) {
        self.status = status
        self.availableInterfaces = availableInterfaces
        self.isExpensive = isExpensive
        self.isConstrained = isConstrained
    }

    public func usesInterfaceType(_ type: OPNWInterfaceType) -> Bool {
        availableInterfaces.contains(type)
    }
}

/// Clean-room deterministic network reachability monitor modeled after `Network.NWPathMonitor`.
public final class OPNWPathMonitor: @unchecked Sendable {
    private let lock = NSLock()
    private var _currentPath: OPNWPath
    private var _isRunning: Bool = false
    private var _pathUpdateHandler: (@Sendable (OPNWPath) -> Void)?

    public init(initialPath: OPNWPath = OPNWPath()) {
        self._currentPath = initialPath
    }

    public var currentPath: OPNWPath {
        lock.lock(); defer { lock.unlock() }
        return _currentPath
    }

    public var isRunning: Bool {
        lock.lock(); defer { lock.unlock() }
        return _isRunning
    }

    public var pathUpdateHandler: (@Sendable (OPNWPath) -> Void)? {
        get { lock.lock(); defer { lock.unlock() }; return _pathUpdateHandler }
        set { lock.lock(); defer { lock.unlock() }; _pathUpdateHandler = newValue }
    }

    public func start() {
        lock.lock()
        _isRunning = true
        let path = _currentPath
        let handler = _pathUpdateHandler
        lock.unlock()
        handler?(path)
    }

    public func cancel() {
        lock.lock()
        _isRunning = false
        lock.unlock()
    }

    public func simulatePathChange(_ newPath: OPNWPath) {
        lock.lock()
        _currentPath = newPath
        let running = _isRunning
        let handler = _pathUpdateHandler
        lock.unlock()
        if running {
            handler?(newPath)
        }
    }
}

// MARK: - Security (Clean-Room In-Memory Keychain Store)

public enum OPKeychainError: Error, Equatable, Sendable {
    case itemNotFound(service: String, account: String)
    case duplicateItem(service: String, account: String)
}

/// Clean-room in-memory secure credential store modeled after `Security` Keychain Services.
public final class OPKeychain: @unchecked Sendable {
    private struct Key: Hashable {
        let service: String
        let account: String
    }

    private let lock = NSLock()
    private var items: [Key: Data] = [:]

    public init() {}

    public func add(data: Data, service: String, account: String) throws {
        lock.lock(); defer { lock.unlock() }
        let key = Key(service: service, account: account)
        if items[key] != nil {
            throw OPKeychainError.duplicateItem(service: service, account: account)
        }
        items[key] = data
    }

    public func set(data: Data, service: String, account: String) {
        lock.lock(); defer { lock.unlock() }
        items[Key(service: service, account: account)] = data
    }

    public func set(string: String, service: String, account: String) {
        set(data: Data(string.utf8), service: service, account: account)
    }

    public func getData(service: String, account: String) throws -> Data {
        lock.lock(); defer { lock.unlock() }
        guard let value = items[Key(service: service, account: account)] else {
            throw OPKeychainError.itemNotFound(service: service, account: account)
        }
        return value
    }

    public func getString(service: String, account: String) throws -> String {
        let data = try getData(service: service, account: account)
        return String(decoding: data, as: UTF8.self)
    }

    public func delete(service: String, account: String) throws {
        lock.lock(); defer { lock.unlock() }
        let key = Key(service: service, account: account)
        guard items.removeValue(forKey: key) != nil else {
            throw OPKeychainError.itemNotFound(service: service, account: account)
        }
    }

    public func accounts(forService service: String) -> [String] {
        lock.lock(); defer { lock.unlock() }
        return items.keys.filter { $0.service == service }.map(\.account).sorted()
    }
}

// MARK: - Accelerate (Clean-Room vDSP Vector Math)

/// Clean-room vector math primitives modeled after `Accelerate.vDSP`.
public enum vDSP {
    public static func add(_ lhs: [Double], _ rhs: [Double]) -> [Double] {
        let count = min(lhs.count, rhs.count)
        guard count > 0 else { return [] }
        return (0..<count).map { lhs[$0] + rhs[$0] }
    }

    public static func subtract(_ lhs: [Double], _ rhs: [Double]) -> [Double] {
        let count = min(lhs.count, rhs.count)
        guard count > 0 else { return [] }
        return (0..<count).map { lhs[$0] - rhs[$0] }
    }

    public static func multiply(_ lhs: [Double], _ rhs: [Double]) -> [Double] {
        let count = min(lhs.count, rhs.count)
        guard count > 0 else { return [] }
        return (0..<count).map { lhs[$0] * rhs[$0] }
    }

    public static func dot(_ lhs: [Double], _ rhs: [Double]) -> Double {
        let count = min(lhs.count, rhs.count)
        guard count > 0 else { return 0 }
        var acc = 0.0
        for i in 0..<count {
            acc += lhs[i] * rhs[i]
        }
        return acc
    }

    public static func mean(_ values: [Double]) -> Double {
        guard !values.isEmpty else { return 0 }
        let sum = values.reduce(0.0, +)
        return sum / Double(values.count)
    }

    public static func sum(_ values: [Double]) -> Double {
        values.reduce(0.0, +)
    }

    public static func rootMeanSquare(_ values: [Double]) -> Double {
        guard !values.isEmpty else { return 0 }
        let sumSquares = values.reduce(0.0) { $0 + $1 * $1 }
        return (sumSquares / Double(values.count)).squareRoot()
    }
}

// MARK: - UserNotifications (Clean-Room Local Notification Schedule Queue)

public enum OPUNAuthorizationStatus: String, Codable, Equatable, Sendable {
    case notDetermined
    case denied
    case authorized
}

public struct OPUNNotificationContent: Codable, Equatable, Sendable {
    public let title: String
    public let body: String
    public let badge: Int?

    public init(title: String, body: String, badge: Int? = nil) {
        self.title = title
        self.body = body
        self.badge = badge
    }
}

public struct OPUNNotificationRequest: Codable, Equatable, Sendable {
    public let identifier: String
    public let content: OPUNNotificationContent
    public let timeInterval: Double

    public init(identifier: String, content: OPUNNotificationContent, timeInterval: Double) {
        self.identifier = identifier
        self.content = content
        self.timeInterval = max(0, timeInterval)
    }
}

/// Clean-room local notification scheduler modeled after `UserNotifications.UNUserNotificationCenter`.
public final class OPUNUserNotificationCenter: @unchecked Sendable {
    private let lock = NSLock()
    private var _authorizationStatus: OPUNAuthorizationStatus = .notDetermined
    private var pending: [OPUNNotificationRequest] = []
    private var delivered: [OPUNNotificationRequest] = []

    public init() {}

    public var authorizationStatus: OPUNAuthorizationStatus {
        lock.lock(); defer { lock.unlock() }
        return _authorizationStatus
    }

    @discardableResult
    public func requestAuthorization(granted: Bool = true) -> OPUNAuthorizationStatus {
        lock.lock(); defer { lock.unlock() }
        _authorizationStatus = granted ? .authorized : .denied
        return _authorizationStatus
    }

    public func add(_ request: OPUNNotificationRequest) {
        lock.lock(); defer { lock.unlock() }
        pending.removeAll { $0.identifier == request.identifier }
        pending.append(request)
    }

    public func pendingNotificationRequests() -> [OPUNNotificationRequest] {
        lock.lock(); defer { lock.unlock() }
        return pending
    }

    public func deliveredNotifications() -> [OPUNNotificationRequest] {
        lock.lock(); defer { lock.unlock() }
        return delivered
    }

    public func removePendingNotificationRequests(withIdentifiers identifiers: [String]) {
        lock.lock(); defer { lock.unlock() }
        let idSet = Set(identifiers)
        pending.removeAll { idSet.contains($0.identifier) }
    }

    /// Delivers all pending requests whose `timeInterval <= elapsedSeconds`.
    @discardableResult
    public func deliverDueNotifications(elapsedSeconds: Double) -> [OPUNNotificationRequest] {
        lock.lock(); defer { lock.unlock() }
        let due = pending.filter { $0.timeInterval <= elapsedSeconds }
        pending.removeAll { $0.timeInterval <= elapsedSeconds }
        delivered.append(contentsOf: due)
        return due
    }
}
