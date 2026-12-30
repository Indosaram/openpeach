import Foundation

/// A method reference that can be sent without an Objective-C runtime.
///
/// `#selector` needs that runtime, which wasm does not have. A selector here carries the name and,
/// when built with `init(_:method:)`, the unapplied method itself, so target/action API can call it.
/// A selector built from a string alone has no method: it compares equal by name, and sending it
/// reports that nothing handled it, like `UIApplication.sendAction` finding no responder.
public struct OpenPeachSelector: Hashable, ExpressibleByStringLiteral, CustomStringConvertible, Sendable {
    /// The Objective-C spelling: `copy:`, `touched`, `moved:with:`.
    public let description: String
    private let method: (@Sendable @MainActor (AnyObject, Any?, Any?) -> (handled: Bool, result: Any?))?
    private let fits: (@Sendable (AnyObject) -> Bool)?

    public init(_ name: String) {
        description = Self.normalized(name, arguments: nil)
        method = nil
        fits = nil
    }

    public init(stringLiteral value: String) {
        self.init(value)
    }

    public init<Target, Result>(_ name: String, method: @escaping @MainActor (Target) -> @MainActor () -> Result) {
        nonisolated(unsafe) let method = method
        description = Self.normalized(name, arguments: 0)
        fits = { $0 is Target }
        self.method = { target, _, _ in
            guard let target = target as? Target else { return (false, nil) }
            return (true, method(target)())
        }
    }

    public init<Target, Sender, Result>(
        _ name: String, method: @escaping @MainActor (Target) -> @MainActor (Sender) -> Result
    ) {
        nonisolated(unsafe) let method = method
        description = Self.normalized(name, arguments: 1)
        fits = { $0 is Target }
        self.method = { target, sender, _ in
            guard let target = target as? Target, let sender = Self.argument(sender, as: Sender.self) else {
                return (false, nil)
            }
            return (true, method(target)(sender))
        }
    }

    public init<Target, First, Second, Result>(
        _ name: String, method: @escaping @MainActor (Target) -> @MainActor (First, Second) -> Result
    ) {
        nonisolated(unsafe) let method = method
        description = Self.normalized(name, arguments: 2)
        fits = { $0 is Target }
        self.method = { target, first, second in
            guard let target = target as? Target, let first = Self.argument(first, as: First.self),
                let second = Self.argument(second, as: Second.self)
            else { return (false, nil) }
            return (true, method(target)(first, second))
        }
    }

    /// For `#selector(getter:)`.
    public init<Target, Value>(_ name: String, getter: @escaping @MainActor (Target) -> Value) {
        nonisolated(unsafe) let getter = getter
        description = Self.normalized(name, arguments: 0)
        fits = { $0 is Target }
        method = { target, _, _ in
            guard let target = target as? Target else { return (false, nil) }
            return (true, getter(target))
        }
    }

    /// True when the selector carries a method, i.e. sending it can do something.
    public var isSendable: Bool { method != nil }

    /// Whether the selector carries a method that `target` has.
    public func isImplemented(by target: AnyObject) -> Bool { fits?(target) ?? false }

    /// Calls the method on `target`. `handled` is false when the target or an argument has another type.
    @MainActor
    @discardableResult
    public func send(to target: AnyObject, with first: Any? = nil, with second: Any? = nil) -> (handled: Bool, result: Any?) {
        method?(target, first, second) ?? (false, nil)
    }

    private static func argument<T>(_ value: Any?, as type: T.Type) -> T? {
        // `Any?` parameters take a missing sender; other types need a value of that type.
        (value as Any) as? T
    }

    private static func normalized(_ name: String, arguments: Int?) -> String {
        let trimmed = name.filter { !$0.isWhitespace }
        let open = trimmed.firstIndex(of: "(")
        var base = String(trimmed[..<(open ?? trimmed.endIndex)])
        if let dot = base.lastIndex(of: ".") { base = String(base[base.index(after: dot)...]) }
        if let open {
            let labels = trimmed[open...].dropFirst().split(separator: ":").filter { $0 != ")" }
            guard let first = labels.first else { return base }
            let head = first == "_" ? base : base + "With" + first.prefix(1).uppercased() + first.dropFirst()
            return ([head] + labels.dropFirst().map { $0 == "_" ? "" : String($0) }).map { $0 + ":" }.joined()
        }
        guard let arguments, !base.hasSuffix(":") else { return base }
        return base + String(repeating: ":", count: arguments)
    }

    public static func == (lhs: Self, rhs: Self) -> Bool { lhs.description == rhs.description }
    public func hash(into hasher: inout Hasher) { hasher.combine(description) }
}

#if !canImport(ObjectiveC)
public typealias Selector = OpenPeachSelector

@MainActor
public extension NSObject {
    /// Whether `selector` can be sent here. Only methods the selector carries are known.
    func responds(to selector: Selector!) -> Bool {
        selector?.isImplemented(by: self) ?? false
    }

    @discardableResult
    func perform(_ selector: Selector!, with object: Any? = nil) -> Unmanaged<AnyObject>? {
        guard let selector else { return nil }
        let sent = selector.send(to: self, with: object)
        // The object is autoreleased in Cocoa; without a pool it is handed over retained.
        return sent.handled ? .passRetained((sent.result ?? self) as AnyObject) : nil
    }
}
#endif
