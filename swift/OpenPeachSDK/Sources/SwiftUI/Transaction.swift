import QuartzCore

/// The context of a state change: how, and whether, it animates.
public struct Transaction {
    public var animation: Animation?
    /// Suppresses the animations that views ask for themselves.
    public var disablesAnimations = false
    /// Whether the change is one step of a continuous interaction such as a drag.
    public var isContinuous = false

    public init() {}

    public init(animation: Animation?) {
        self.animation = animation
    }

    internal func run<Result>(_ body: () throws -> Result) rethrows -> Result {
        if disablesAnimations { return try withAnimation(nil, body) }
        guard let animation else { return try body() }
        return try withAnimation(animation, body)
    }
}

@discardableResult
public func withTransaction<Result>(_ transaction: Transaction, _ body: () throws -> Result) rethrows -> Result {
    try transaction.run(body)
}

public func withTransaction<R, V>(
    _ keyPath: WritableKeyPath<Transaction, V>, _ value: V, _ body: () throws -> R
) rethrows -> R {
    var transaction = Transaction()
    transaction[keyPath: keyPath] = value
    return try transaction.run(body)
}
