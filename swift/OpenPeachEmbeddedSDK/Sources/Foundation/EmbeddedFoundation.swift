// OpenPeach Phase B Embedded Foundation
// Zero existentials, zero reflection, zero ICU/Foundation runtime overhead.

public typealias TimeInterval = Double

// MARK: - UUID (Deterministic Counter-Seeded 128-bit RFC 4122 v4 Hex)

private final class _UUIDCounter: @unchecked Sendable {
    static let shared = _UUIDCounter()
    private var state: UInt64 = 0x9E37_79B9_7F4A_7C15

    func nextWord() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}

public struct UUID: Equatable, Hashable, Sendable {
    public let hi: UInt64
    public let lo: UInt64

    public init() {
        var h = _UUIDCounter.shared.nextWord()
        var l = _UUIDCounter.shared.nextWord()
        // Set RFC 4122 version 4 and variant 1 bits
        h = (h & 0xFFFF_FFFF_FFFF_0FFF) | 0x0000_0000_0000_4000
        l = (l & 0x3FFF_FFFF_FFFF_FFFF) | 0x8000_0000_0000_0000
        self.hi = h
        self.lo = l
    }

    public init?(uuidString: String) {
        let utf8 = Array(uuidString.utf8)
        guard utf8.count == 36 else { return nil }
        guard utf8[8] == 45 && utf8[13] == 45 && utf8[18] == 45 && utf8[23] == 45 else {
            return nil
        }

        var h: UInt64 = 0
        var l: UInt64 = 0
        var nibbleIdx = 0
        for i in 0..<36 {
            if i == 8 || i == 13 || i == 18 || i == 23 { continue }
            guard let v = Self.hexValue(utf8[i]) else { return nil }
            if nibbleIdx < 16 {
                h = (h << 4) | UInt64(v)
            } else {
                l = (l << 4) | UInt64(v)
            }
            nibbleIdx += 1
        }
        self.hi = h
        self.lo = l
    }

    public var uuidString: String {
        var out: [UInt8] = []
        out.reserveCapacity(36)
        Self.appendHex(hi, nibbles: 0..<8, into: &out)
        out.append(45) // '-'
        Self.appendHex(hi, nibbles: 8..<12, into: &out)
        out.append(45)
        Self.appendHex(hi, nibbles: 12..<16, into: &out)
        out.append(45)
        Self.appendHex(lo, nibbles: 0..<4, into: &out)
        out.append(45)
        Self.appendHex(lo, nibbles: 4..<16, into: &out)
        return String(decoding: out, as: UTF8.self)
    }

    private static func hexChar(_ nibble: UInt8) -> UInt8 {
        nibble < 10 ? (48 + nibble) : (55 + nibble) // '0'-'9', 'A'-'F'
    }

    private static func hexValue(_ byte: UInt8) -> UInt8? {
        if byte >= 48 && byte <= 57 { return byte - 48 }
        if byte >= 65 && byte <= 70 { return byte - 55 }
        if byte >= 97 && byte <= 102 { return byte - 87 }
        return nil
    }

    private static func appendHex(_ word: UInt64, nibbles: Range<Int>, into out: inout [UInt8]) {
        for idx in nibbles {
            let shift = UInt64((15 - idx) * 4)
            let nibble = UInt8((word >> shift) & 0xF)
            out.append(hexChar(nibble))
        }
    }
}

// MARK: - Date (Lightweight Embedded Epoch Timestamp)

private final class _EmbeddedClock: @unchecked Sendable {
    static let shared = _EmbeddedClock()
    private var currentEpoch: TimeInterval = 1_735_689_600.0

    func now() -> TimeInterval {
        let t = currentEpoch
        currentEpoch += 0.001
        return t
    }
}

public struct Date: Equatable, Comparable, Hashable, Sendable {
    public var timeIntervalSince1970: TimeInterval

    public static var now: Date {
        Date()
    }

    public init() {
        self.timeIntervalSince1970 = _EmbeddedClock.shared.now()
    }

    public init(timeIntervalSince1970: TimeInterval) {
        self.timeIntervalSince1970 = timeIntervalSince1970
    }

    public init(timeIntervalSinceNow: TimeInterval) {
        self.timeIntervalSince1970 = _EmbeddedClock.shared.now() + timeIntervalSinceNow
    }

    public func timeIntervalSince(_ other: Date) -> TimeInterval {
        timeIntervalSince1970 - other.timeIntervalSince1970
    }

    public func addingTimeInterval(_ timeInterval: TimeInterval) -> Date {
        Date(timeIntervalSince1970: timeIntervalSince1970 + timeInterval)
    }

    public static func < (lhs: Date, rhs: Date) -> Bool {
        lhs.timeIntervalSince1970 < rhs.timeIntervalSince1970
    }
}

// MARK: - UserDefaults (Zero-Existential, Zero-Dictionary Key-Value Store)

public final class UserDefaults: @unchecked Sendable {
    public static let standard = UserDefaults()

    private enum _Value {
        case string(String)
        case int(Int)
        case bool(Bool)
        case double(Double)
    }

    private struct _Entry {
        var key: String
        var value: _Value
    }

    private var entries: [_Entry] = []

    public init() {}

    private static func _utf8Equal(_ a: String, _ b: String) -> Bool {
        let au = a.utf8
        let bu = b.utf8
        if au.count != bu.count { return false }
        var ai = au.startIndex
        var bi = bu.startIndex
        while ai < au.endIndex {
            if au[ai] != bu[bi] { return false }
            ai = au.index(after: ai)
            bi = bu.index(after: bi)
        }
        return true
    }

    private func indexOf(_ key: String) -> Int? {
        for i in 0..<entries.count {
            if Self._utf8Equal(entries[i].key, key) { return i }
        }
        return nil
    }

    private func put(_ key: String, _ value: _Value) {
        if let idx = indexOf(key) {
            entries[idx].value = value
        } else {
            entries.append(_Entry(key: key, value: value))
        }
    }

    public func string(forKey defaultName: String) -> String? {
        guard let idx = indexOf(defaultName) else { return nil }
        if case let .string(s) = entries[idx].value { return s }
        return nil
    }

    public func integer(forKey defaultName: String) -> Int {
        guard let idx = indexOf(defaultName) else { return 0 }
        switch entries[idx].value {
        case .int(let v): return v
        case .bool(let b): return b ? 1 : 0
        case .double(let d): return Int(d)
        case .string: return 0
        }
    }

    public func bool(forKey defaultName: String) -> Bool {
        guard let idx = indexOf(defaultName) else { return false }
        switch entries[idx].value {
        case .bool(let b): return b
        case .int(let v): return v != 0
        case .double(let d): return d != 0
        case .string: return false
        }
    }

    public func double(forKey defaultName: String) -> Double {
        guard let idx = indexOf(defaultName) else { return 0.0 }
        switch entries[idx].value {
        case .double(let d): return d
        case .int(let v): return Double(v)
        case .bool(let b): return b ? 1.0 : 0.0
        case .string: return 0.0
        }
    }

    public func set(_ value: String?, forKey defaultName: String) {
        if let value {
            put(defaultName, .string(value))
        } else {
            removeObject(forKey: defaultName)
        }
    }

    public func set(_ value: Int, forKey defaultName: String) {
        put(defaultName, .int(value))
    }

    public func set(_ value: Bool, forKey defaultName: String) {
        put(defaultName, .bool(value))
    }

    public func set(_ value: Double, forKey defaultName: String) {
        put(defaultName, .double(value))
    }

    public func removeObject(forKey defaultName: String) {
        if let idx = indexOf(defaultName) {
            entries.remove(at: idx)
        }
    }

    @discardableResult
    public func synchronize() -> Bool {
        true
    }
}
