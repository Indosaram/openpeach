import OpenPeachFoundation

public typealias CMTimeValue = Int64
public typealias CMTimeScale = Int32
public typealias CMTimeEpoch = Int64

/// Raw values of CMTime.h.
public struct CMTimeFlags: OptionSet, Hashable, Sendable {
    public let rawValue: UInt32
    public init(rawValue: UInt32) { self.rawValue = rawValue }
    public static let valid = CMTimeFlags(rawValue: 1 << 0)
    public static let hasBeenRounded = CMTimeFlags(rawValue: 1 << 1)
    public static let positiveInfinity = CMTimeFlags(rawValue: 1 << 2)
    public static let negativeInfinity = CMTimeFlags(rawValue: 1 << 3)
    public static let indefinite = CMTimeFlags(rawValue: 1 << 4)
}

public struct CMTime: Hashable, Comparable, Sendable {
    public var value: CMTimeValue
    public var timescale: CMTimeScale
    public var flags: CMTimeFlags
    public var epoch: CMTimeEpoch

    /// CMTime.h: kCMTimeZero is 0/1, valid.
    public static let zero = CMTime(value: 0, timescale: 1)
    public static let invalid = CMTime()
    public static let positiveInfinity = CMTime(value: 0, timescale: 0, flags: [.valid, .positiveInfinity], epoch: 0)
    public static let negativeInfinity = CMTime(value: 0, timescale: 0, flags: [.valid, .negativeInfinity], epoch: 0)
    public static let indefinite = CMTime(value: 0, timescale: 0, flags: [.valid, .indefinite], epoch: 0)

    public init() { self.init(value: 0, timescale: 0, flags: [], epoch: 0) }

    public init(value: CMTimeValue, timescale: CMTimeScale, flags: CMTimeFlags, epoch: CMTimeEpoch) {
        (self.value, self.timescale, self.flags, self.epoch) = (value, timescale, flags, epoch)
    }

    public init(value: CMTimeValue, timescale: CMTimeScale) {
        self.init(value: value, timescale: timescale, flags: .valid, epoch: 0)
    }

    public init(seconds: Double, preferredTimescale: CMTimeScale) {
        guard seconds.isFinite else {
            self = seconds.isNaN ? .invalid : seconds > 0 ? .positiveInfinity : .negativeInfinity
            return
        }
        self.init(value: CMTimeValue((seconds * Double(preferredTimescale)).rounded()), timescale: preferredTimescale)
    }

    public var isValid: Bool { flags.contains(.valid) }
    public var isNumeric: Bool { flags.intersection([.valid, .positiveInfinity, .negativeInfinity, .indefinite]) == .valid }

    public var seconds: Double {
        if isNumeric { return timescale == 0 ? .nan : Double(value) / Double(timescale) }
        if flags.contains(.positiveInfinity) { return .infinity }
        if flags.contains(.negativeInfinity) { return -.infinity }
        return .nan
    }

    public static func == (lhs: CMTime, rhs: CMTime) -> Bool {
        guard lhs.isNumeric, rhs.isNumeric else { return lhs.flags == rhs.flags }
        return lhs.epoch == rhs.epoch
            && lhs.value.multipliedFullWidth(by: Int64(rhs.timescale)) == rhs.value.multipliedFullWidth(by: Int64(lhs.timescale))
    }

    public func hash(into hasher: inout Hasher) { hasher.combine(seconds) }
    public static func < (lhs: CMTime, rhs: CMTime) -> Bool { lhs.seconds < rhs.seconds }

    private static func add(_ lhs: CMTime, _ rhs: CMTime, _ sign: Int64) -> CMTime {
        guard lhs.isNumeric, rhs.isNumeric else { return lhs.isNumeric ? rhs : lhs }
        if lhs.timescale == rhs.timescale { return CMTime(value: lhs.value + sign * rhs.value, timescale: lhs.timescale) }
        let (a, b) = (Int64(lhs.timescale), Int64(rhs.timescale))
        var (x, y) = (a, b)
        while y != 0 { (x, y) = (y, x % y) }
        let common = a / x * b
        guard common <= Int64(Int32.max) else {
            return CMTime(seconds: lhs.seconds + Double(sign) * rhs.seconds, preferredTimescale: max(lhs.timescale, rhs.timescale))
        }
        return CMTime(value: lhs.value * (common / a) + sign * rhs.value * (common / b), timescale: Int32(common))
    }

    public static func + (lhs: CMTime, rhs: CMTime) -> CMTime { add(lhs, rhs, 1) }
    public static func - (lhs: CMTime, rhs: CMTime) -> CMTime { add(lhs, rhs, -1) }
}

public func CMTimeMake(value: CMTimeValue, timescale: CMTimeScale) -> CMTime { CMTime(value: value, timescale: timescale) }
public func CMTimeMakeWithSeconds(_ seconds: Double, preferredTimescale: CMTimeScale) -> CMTime {
    CMTime(seconds: seconds, preferredTimescale: preferredTimescale)
}
public func CMTimeGetSeconds(_ time: CMTime) -> Double { time.seconds }

public struct CMTimeRange: Hashable, Sendable {
    public var start: CMTime
    public var duration: CMTime

    public init(start: CMTime, duration: CMTime) { (self.start, self.duration) = (start, duration) }
    public init(start: CMTime, end: CMTime) { self.init(start: start, duration: end - start) }

    public static let zero = CMTimeRange(start: .zero, duration: .zero)
    public static let invalid = CMTimeRange(start: .invalid, duration: .invalid)
    public var end: CMTime { start + duration }
    public func containsTime(_ time: CMTime) -> Bool { time >= start && time < end }
}
