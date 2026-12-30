import Foundation

#if os(WASI)

private final class _OpenPeachNotificationObserver: NSObject, @unchecked Sendable {
    let name: Notification.Name?
    let objectID: ObjectIdentifier?
    let block: @Sendable (Notification) -> Void
    /// Set for target/selector registrations, which are not retained and are removed by target.
    weak var target: AnyObject?
    let hasTarget: Bool

    init(target: AnyObject, selector: Selector, name: Notification.Name?, object: Any?) {
        self.name = name
        self.objectID = (object as AnyObject?).map(ObjectIdentifier.init)
        self.target = target
        self.hasTarget = true
        nonisolated(unsafe) weak let weakTarget = target
        self.block = { note in
            guard let target = weakTarget else { return }
            nonisolated(unsafe) let (receiver, sent) = (target, note)
            MainActor.assumeIsolated { _ = selector.send(to: receiver, with: sent) }
        }
        super.init()
    }

    init(
        name: Notification.Name?,
        object: Any?,
        block: @escaping @Sendable (Notification) -> Void
    ) {
        self.name = name
        if let obj = object as AnyObject? {
            self.objectID = ObjectIdentifier(obj)
        } else {
            self.objectID = nil
        }
        self.block = block
        self.hasTarget = false
        super.init()
    }
}

private enum _OpenPeachNotificationStorage {
    // WASI is single-threaded; observers are keyed by NotificationCenter identity.
    nonisolated(unsafe) static var observers: [ObjectIdentifier: [_OpenPeachNotificationObserver]] = [:]
}

public final class OperationQueue: @unchecked Sendable {
    public static let main = OperationQueue()
    public init() {}
    public func addOperation(_ block: @escaping @Sendable () -> Void) {
        block()
    }
}

public final class OpenPeachTimer: @unchecked Sendable {
    public var tolerance: TimeInterval = 0
    public private(set) var isValid: Bool = true
    public let timeInterval: TimeInterval

    public init(
        timeInterval interval: TimeInterval,
        repeats: Bool,
        block: @escaping @Sendable (OpenPeachTimer) -> Void
    ) {
        self.timeInterval = interval
        self.repeats = repeats
        self.block = block
    }

    private let repeats: Bool
    private let block: @Sendable (OpenPeachTimer) -> Void
    private var scheduled: OpenPeachRunLoop.Timer?

    fileprivate func schedule() {
        guard isValid, scheduled == nil else { return }
        // NSTimer replaces a zero interval with 0.1 ms (Timer.timeInterval documentation).
        let every = max(timeInterval, 0.0001)
        let timer = OpenPeachRunLoop.Timer(
            fireTime: OpenPeachRunLoop.main.currentTime + every, interval: repeats ? every : 0
        ) { [self] _ in fire() }
        scheduled = timer
        OpenPeachRunLoop.main.add(timer)
    }

    @discardableResult
    public class func scheduledTimer(
        withTimeInterval interval: TimeInterval,
        repeats: Bool,
        block: @escaping @Sendable (OpenPeachTimer) -> Void
    ) -> OpenPeachTimer {
        let timer = OpenPeachTimer(timeInterval: interval, repeats: repeats, block: block)
        timer.schedule()
        return timer
    }

    public func invalidate() {
        isValid = false
        scheduled?.invalidate()
        scheduled = nil
    }

    public func fire() {
        guard isValid else { return }
        block(self)
        if !repeats { invalidate() }
    }
}

public final class OpenPeachByteCountFormatter: @unchecked Sendable {
    public enum CountStyle: Int, Sendable {
        case file = 0
        case memory = 1
        case decimal = 2
        case binary = 3
    }

    public struct Units: OptionSet, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }
        public static let useDefault = Units([])
        public static let useBytes = Units(rawValue: 1 << 0)
        public static let useKB = Units(rawValue: 1 << 1)
        public static let useMB = Units(rawValue: 1 << 2)
        public static let useGB = Units(rawValue: 1 << 3)
        public static let useTB = Units(rawValue: 1 << 4)
        public static let useAll = Units(rawValue: 0xFFFF)
    }

    public var countStyle: CountStyle = .file
    public var allowedUnits: Units = .useDefault
    public var allowsNonnumericFormatting: Bool = true
    public var includesUnit: Bool = true
    public var includesCount: Bool = true
    public var zeroPadsFractionDigits: Bool = false

    public init() {}

    public func string(fromByteCount byteCount: Int64) -> String {
        if byteCount == 0 && allowsNonnumericFormatting {
            return "Zero KB"
        }
        let sign = byteCount < 0 ? "-" : ""
        let absBytes = Double(byteCount == Int64.min ? UInt64(Int64.max) + 1 : UInt64(abs(byteCount)))
        let base: Double = (countStyle == .binary || countStyle == .memory) ? 1024.0 : 1000.0
        let units = ["bytes", "KB", "MB", "GB", "TB", "PB"]
        if absBytes < base {
            let n = Int64(absBytes)
            if n == 0 { return "0 bytes" }
            if n == 1 { return "\(sign)1 byte" }
            return "\(sign)\(n) bytes"
        }
        var value = absBytes
        var idx = 0
        while value >= base && idx + 1 < units.count {
            value /= base
            idx += 1
        }
        let rounded = (value * 10.0).rounded() / 10.0
        let formatted: String
        if rounded == rounded.rounded() && !zeroPadsFractionDigits {
            formatted = "\(Int64(rounded))"
        } else {
            let whole = Int64(rounded)
            let frac = Int64(((rounded - Double(whole)) * 10.0).rounded())
            formatted = "\(whole).\(abs(frac))"
        }
        return "\(sign)\(formatted) \(units[idx])"
    }

    public class func string(fromByteCount byteCount: Int64, countStyle: CountStyle) -> String {
        let f = OpenPeachByteCountFormatter()
        f.countStyle = countStyle
        return f.string(fromByteCount: byteCount)
    }
}

public extension NotificationCenter {
    @discardableResult
    func addObserver(
        forName name: Notification.Name?,
        object obj: Any?,
        queue: OperationQueue? = nil,
        using block: @escaping @Sendable (Notification) -> Void
    ) -> any NSObjectProtocol {
        let token = _OpenPeachNotificationObserver(name: name, object: obj, block: block)
        let centerID = ObjectIdentifier(self)
        _OpenPeachNotificationStorage.observers[centerID, default: []].append(token)
        return token
    }

    /// Target/selector registration. The observer is not retained, as in Foundation.
    func addObserver(_ observer: Any, selector aSelector: Selector, name aName: Notification.Name?, object anObject: Any?) {
        let entry = _OpenPeachNotificationObserver(
            target: observer as AnyObject, selector: aSelector, name: aName, object: anObject)
        _OpenPeachNotificationStorage.observers[ObjectIdentifier(self), default: []].append(entry)
    }

    private func removeTargets(_ observer: Any, where matches: (_OpenPeachNotificationObserver) -> Bool) {
        let target = observer as AnyObject
        _OpenPeachNotificationStorage.observers[ObjectIdentifier(self)]?.removeAll { entry in
            entry.hasTarget && (entry.target == nil || (entry.target === target && matches(entry)))
        }
    }

    func removeObserver(_ observer: Any) {
        guard let token = observer as? _OpenPeachNotificationObserver else {
            return removeTargets(observer) { _ in true }
        }
        let centerID = ObjectIdentifier(self)
        _OpenPeachNotificationStorage.observers[centerID]?.removeAll { $0 === token }
    }

    func removeObserver(
        _ observer: Any,
        name aName: Notification.Name?,
        object anObject: Any?
    ) {
        guard let token = observer as? _OpenPeachNotificationObserver else {
            let objectID = (anObject as AnyObject?).map(ObjectIdentifier.init)
            return removeTargets(observer) { entry in
                (aName == nil || entry.name == aName) && (objectID == nil || entry.objectID == objectID)
            }
        }
        let centerID = ObjectIdentifier(self)
        let targetObjectID = (anObject as AnyObject?).map(ObjectIdentifier.init)
        _OpenPeachNotificationStorage.observers[centerID]?.removeAll { entry in
            guard entry === token else { return false }
            let nameMatches = aName == nil || entry.name == aName
            let objectMatches = targetObjectID == nil || entry.objectID == targetObjectID
            return nameMatches && objectMatches
        }
    }

    func post(_ notification: Notification) {
        let centerID = ObjectIdentifier(self)
        guard let snapshot = _OpenPeachNotificationStorage.observers[centerID], !snapshot.isEmpty else {
            return
        }
        let postedObjectID = (notification.object as AnyObject?).map(ObjectIdentifier.init)
        for entry in snapshot {
            if let expectedName = entry.name, expectedName != notification.name {
                continue
            }
            if let expectedObjectID = entry.objectID, expectedObjectID != postedObjectID {
                continue
            }
            entry.block(notification)
        }
    }

    func post(
        name aName: Notification.Name,
        object anObject: Any?,
        userInfo aUserInfo: [AnyHashable: Any]? = nil
    ) {
        post(Notification(name: aName, object: anObject, userInfo: aUserInfo))
    }
}

public extension RunLoop {
    func add(_ timer: OpenPeachTimer, forMode mode: RunLoop.Mode) {
        _ = mode
        timer.schedule()
    }
}

#endif
