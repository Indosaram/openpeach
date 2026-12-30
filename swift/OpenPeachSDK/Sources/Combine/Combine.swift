// Clean-room Combine module for OpenPeachSDK (host macOS + wasm32).
// Implements Cancellable/AnyCancellable, ObservableObject/ObservableObjectPublisher/@Published,
// Publisher/Subscriber/Subscription/Subject, concrete publishers (PassthroughSubject,
// CurrentValueSubject, AnyPublisher, Just, Empty, Fail, Future, Deferred), Schedulers,
// and standard Combine operators.
//
// Note: On macOS host builds, system `Foundation.swiftmodule` imports `Combine`,
// so this module avoids `import Foundation` on macOS to prevent a module dependency cycle.

#if os(macOS)
import Darwin
#else
import Foundation
#if canImport(Dispatch)
import Dispatch
#endif
#endif

// MARK: - Internal Lock (zero Foundation dependency on macOS)

private final class _CombineLock: @unchecked Sendable {
    #if os(macOS)
    private let mutex: UnsafeMutablePointer<pthread_mutex_t>

    init() {
        mutex = .allocate(capacity: 1)
        pthread_mutex_init(mutex, nil)
    }

    deinit {
        pthread_mutex_destroy(mutex)
        mutex.deallocate()
    }

    func lock() {
        pthread_mutex_lock(mutex)
    }

    func unlock() {
        pthread_mutex_unlock(mutex)
    }
    #else
    private let inner = NSLock()

    init() {}

    func lock() {
        inner.lock()
    }

    func unlock() {
        inner.unlock()
    }
    #endif
}

// MARK: - CombineIdentifier

public struct CombineIdentifier: Hashable, Sendable {
    private let rawValue: UInt64

    private final class _Counter: @unchecked Sendable {
        static let shared = _Counter()
        private let lock = _CombineLock()
        private var next: UInt64 = 1

        func take() -> UInt64 {
            lock.lock()
            defer { lock.unlock() }
            let value = next
            next &+= 1
            return value
        }
    }

    public init() {
        self.rawValue = _Counter.shared.take()
    }

    public init(_ obj: AnyObject) {
        self.rawValue = UInt64(UInt(bitPattern: ObjectIdentifier(obj)))
    }
}

public protocol CustomCombineIdentifierConvertible {
    var combineIdentifier: CombineIdentifier { get }
}

public extension CustomCombineIdentifierConvertible where Self: AnyObject {
    var combineIdentifier: CombineIdentifier {
        CombineIdentifier(self)
    }
}

// MARK: - Cancellable & AnyCancellable

public protocol Cancellable {
    func cancel()
}

public final class AnyCancellable: Cancellable, Hashable, @unchecked Sendable {
    private let lock = _CombineLock()
    private var cancelClosure: (() -> Void)?

    public init(_ cancel: @escaping () -> Void) {
        self.cancelClosure = cancel
    }

    public init<C: Cancellable>(_ canceller: C) {
        self.cancelClosure = { canceller.cancel() }
    }

    public func cancel() {
        lock.lock()
        let action = cancelClosure
        cancelClosure = nil
        lock.unlock()
        action?()
    }

    deinit {
        cancel()
    }

    public static func == (lhs: AnyCancellable, rhs: AnyCancellable) -> Bool {
        ObjectIdentifier(lhs) == ObjectIdentifier(rhs)
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(ObjectIdentifier(self))
    }

    public func store<C: RangeReplaceableCollection>(in collection: inout C) where C.Element == AnyCancellable {
        collection.append(self)
    }

    public func store(in set: inout Set<AnyCancellable>) {
        set.insert(self)
    }
}

// MARK: - Subscribers Namespace

public enum Subscribers {
    public enum Completion<Failure: Error> {
        case finished
        case failure(Failure)
    }

    public struct Demand: Equatable, Comparable, Hashable, Sendable {
        public let max: Int?

        private init(rawMax: Int?) {
            self.max = rawMax
        }

        public static let unlimited = Demand(rawMax: nil)
        public static let none = Demand(rawMax: 0)

        public static func max(_ value: Int) -> Demand {
            precondition(value >= 0, "Demand cannot be negative")
            return Demand(rawMax: value)
        }

        public static func < (lhs: Demand, rhs: Demand) -> Bool {
            switch (lhs.max, rhs.max) {
            case (nil, nil): return false
            case (nil, .some): return false
            case (.some, nil): return true
            case let (.some(a), .some(b)): return a < b
            }
        }

        public static func + (lhs: Demand, rhs: Demand) -> Demand {
            switch (lhs.max, rhs.max) {
            case (nil, _), (_, nil): return .unlimited
            case let (.some(a), .some(b)):
                let (sum, overflow) = a.addingReportingOverflow(b)
                return overflow ? .unlimited : .max(sum)
            }
        }

        public static func += (lhs: inout Demand, rhs: Demand) {
            lhs = lhs + rhs
        }

        public static func + (lhs: Demand, rhs: Int) -> Demand {
            switch lhs.max {
            case nil: return .unlimited
            case .some(let a):
                let (sum, overflow) = a.addingReportingOverflow(rhs)
                if overflow { return .unlimited }
                return .max(Swift.max(0, sum))
            }
        }

        public static func += (lhs: inout Demand, rhs: Int) {
            lhs = lhs + rhs
        }

        public static func - (lhs: Demand, rhs: Demand) -> Demand {
            switch (lhs.max, rhs.max) {
            case (nil, nil): return .none
            case (nil, .some): return .unlimited
            case (.some, nil): return .none
            case let (.some(a), .some(b)): return .max(Swift.max(0, a - b))
            }
        }

        public static func -= (lhs: inout Demand, rhs: Demand) {
            lhs = lhs - rhs
        }

        public static func - (lhs: Demand, rhs: Int) -> Demand {
            switch lhs.max {
            case nil: return .unlimited
            case .some(let a): return .max(Swift.max(0, a - rhs))
            }
        }

        public static func -= (lhs: inout Demand, rhs: Int) {
            lhs = lhs - rhs
        }
    }
}

extension Subscribers.Completion: Equatable where Failure: Equatable {}
extension Subscribers.Completion: Hashable where Failure: Hashable {}
extension Subscribers.Completion: Sendable where Failure: Sendable {}

// MARK: - Subscription & Subscriptions

public protocol Subscription: Cancellable, CustomCombineIdentifierConvertible {
    func request(_ demand: Subscribers.Demand)
}

public enum Subscriptions {
    private final class _EmptySubscription: Subscription, @unchecked Sendable {
        func request(_ demand: Subscribers.Demand) {}
        func cancel() {}
    }

    public static var empty: any Subscription {
        _EmptySubscription()
    }
}

private final class _ClosureSubscription: Subscription, @unchecked Sendable {
    private let lock = _CombineLock()
    private var onRequest: ((Subscribers.Demand) -> Void)?
    private var onCancel: (() -> Void)?

    init(
        onRequest: @escaping (Subscribers.Demand) -> Void = { _ in },
        onCancel: @escaping () -> Void = {}
    ) {
        self.onRequest = onRequest
        self.onCancel = onCancel
    }

    func request(_ demand: Subscribers.Demand) {
        lock.lock()
        let handler = onRequest
        lock.unlock()
        handler?(demand)
    }

    func cancel() {
        lock.lock()
        let cancelHandler = onCancel
        onRequest = nil
        onCancel = nil
        lock.unlock()
        cancelHandler?()
    }
}

// MARK: - Subscriber & AnySubscriber

public protocol Subscriber<Input, Failure>: CustomCombineIdentifierConvertible {
    associatedtype Input
    associatedtype Failure: Error

    func receive(subscription: any Subscription)
    func receive(_ input: Input) -> Subscribers.Demand
    func receive(completion: Subscribers.Completion<Failure>)
}

public extension Subscriber where Input == Void {
    func receive() -> Subscribers.Demand {
        receive(())
    }
}

public struct AnySubscriber<Input, Failure: Error>: Subscriber, CustomCombineIdentifierConvertible {
    public let combineIdentifier: CombineIdentifier
    private let _receiveSubscription: (any Subscription) -> Void
    private let _receiveValue: (Input) -> Subscribers.Demand
    private let _receiveCompletion: (Subscribers.Completion<Failure>) -> Void

    public init<S: Subscriber>(_ subscriber: S) where S.Input == Input, S.Failure == Failure {
        self.combineIdentifier = subscriber.combineIdentifier
        self._receiveSubscription = { subscriber.receive(subscription: $0) }
        self._receiveValue = { subscriber.receive($0) }
        self._receiveCompletion = { subscriber.receive(completion: $0) }
    }

    public init(
        receiveSubscription: ((any Subscription) -> Void)? = nil,
        receiveValue: ((Input) -> Subscribers.Demand)? = nil,
        receiveCompletion: ((Subscribers.Completion<Failure>) -> Void)? = nil
    ) {
        self.combineIdentifier = CombineIdentifier()
        self._receiveSubscription = receiveSubscription ?? { $0.request(.unlimited) }
        self._receiveValue = receiveValue ?? { _ in .none }
        self._receiveCompletion = receiveCompletion ?? { _ in }
    }

    public func receive(subscription: any Subscription) {
        _receiveSubscription(subscription)
    }

    public func receive(_ input: Input) -> Subscribers.Demand {
        _receiveValue(input)
    }

    public func receive(completion: Subscribers.Completion<Failure>) {
        _receiveCompletion(completion)
    }
}

// MARK: - Publisher & AnyPublisher

public protocol Publisher<Output, Failure> {
    associatedtype Output
    associatedtype Failure: Error

    func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure
}

public extension Publisher {
    func subscribe<S: Subscriber>(_ subscriber: S) where S.Input == Output, S.Failure == Failure {
        receive(subscriber: subscriber)
    }

    func subscribe<S: Subject>(_ subject: S) -> AnyCancellable where S.Output == Output, S.Failure == Failure {
        let sub = Subscribers.Sink<Output, Failure>(
            receiveCompletion: { completion in
                subject.send(completion: completion)
            },
            receiveValue: { value in
                subject.send(value)
            }
        )
        receive(subscriber: sub)
        return AnyCancellable(sub)
    }

    func eraseToAnyPublisher() -> AnyPublisher<Output, Failure> {
        AnyPublisher(self)
    }
}

public struct AnyPublisher<Output, Failure: Error>: Publisher {
    private let _receive: (AnySubscriber<Output, Failure>) -> Void

    public init<P: Publisher>(_ publisher: P) where P.Output == Output, P.Failure == Failure {
        self._receive = { subscriber in
            publisher.receive(subscriber: subscriber)
        }
    }

    public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
        _receive(AnySubscriber(subscriber))
    }
}

// MARK: - Sink & Assign Subscribers

public extension Subscribers {
    final class Sink<Input, Failure: Error>: Subscriber, Cancellable, @unchecked Sendable {
        private let lock = _CombineLock()
        private var subscription: (any Subscription)?
        private var receiveCompletionClosure: ((Subscribers.Completion<Failure>) -> Void)?
        private var receiveValueClosure: ((Input) -> Void)?

        public init(
            receiveCompletion: @escaping (Subscribers.Completion<Failure>) -> Void,
            receiveValue: @escaping (Input) -> Void
        ) {
            self.receiveCompletionClosure = receiveCompletion
            self.receiveValueClosure = receiveValue
        }

        public func receive(subscription: any Subscription) {
            lock.lock()
            let alreadyHas = self.subscription != nil || self.receiveValueClosure == nil
            if !alreadyHas {
                self.subscription = subscription
            }
            lock.unlock()
            if alreadyHas {
                subscription.cancel()
            } else {
                subscription.request(.unlimited)
            }
        }

        public func receive(_ value: Input) -> Subscribers.Demand {
            lock.lock()
            let handler = receiveValueClosure
            lock.unlock()
            handler?(value)
            return .none
        }

        public func receive(completion: Subscribers.Completion<Failure>) {
            lock.lock()
            let completionHandler = receiveCompletionClosure
            receiveCompletionClosure = nil
            receiveValueClosure = nil
            subscription = nil
            lock.unlock()
            completionHandler?(completion)
        }

        public func cancel() {
            lock.lock()
            let sub = subscription
            subscription = nil
            receiveCompletionClosure = nil
            receiveValueClosure = nil
            lock.unlock()
            sub?.cancel()
        }
    }

    final class Assign<Root, Input>: Subscriber, Cancellable, @unchecked Sendable {
        public typealias Failure = Never

        private let lock = _CombineLock()
        private var object: Root?
        private let keyPath: ReferenceWritableKeyPath<Root, Input>
        private var subscription: (any Subscription)?

        public init(object: Root, keyPath: ReferenceWritableKeyPath<Root, Input>) {
            self.object = object
            self.keyPath = keyPath
        }

        public func receive(subscription: any Subscription) {
            lock.lock()
            let cancelled = self.object == nil || self.subscription != nil
            if !cancelled {
                self.subscription = subscription
            }
            lock.unlock()
            if cancelled {
                subscription.cancel()
            } else {
                subscription.request(.unlimited)
            }
        }

        public func receive(_ value: Input) -> Subscribers.Demand {
            lock.lock()
            let target = object
            lock.unlock()
            target?[keyPath: keyPath] = value
            return .none
        }

        public func receive(completion: Subscribers.Completion<Never>) {
            cancel()
        }

        public func cancel() {
            lock.lock()
            let sub = subscription
            subscription = nil
            object = nil
            lock.unlock()
            sub?.cancel()
        }
    }
}

public extension Publisher {
    func sink(
        receiveCompletion: @escaping (Subscribers.Completion<Failure>) -> Void,
        receiveValue: @escaping (Output) -> Void
    ) -> AnyCancellable {
        let subscriber = Subscribers.Sink<Output, Failure>(
            receiveCompletion: receiveCompletion,
            receiveValue: receiveValue
        )
        receive(subscriber: subscriber)
        return AnyCancellable(subscriber)
    }
}

public extension Publisher where Failure == Never {
    func sink(receiveValue: @escaping (Output) -> Void) -> AnyCancellable {
        sink(receiveCompletion: { _ in }, receiveValue: receiveValue)
    }

    func assign<Root>(to keyPath: ReferenceWritableKeyPath<Root, Output>, on object: Root) -> AnyCancellable {
        let subscriber = Subscribers.Assign(object: object, keyPath: keyPath)
        receive(subscriber: subscriber)
        return AnyCancellable(subscriber)
    }

    func assign(to published: inout Published<Output>.Publisher) {
        let box = published._box
        let cancellable = sink { [weak box] value in
            box?.setFromAssign(value)
        }
        box.storeAssignCancellable(cancellable)
    }
}

// MARK: - Subject, PassthroughSubject, CurrentValueSubject

public protocol Subject<Output, Failure>: AnyObject, Publisher {
    func send(_ value: Output)
    func send(completion: Subscribers.Completion<Failure>)
    func send(subscription: any Subscription)
}

public extension Subject where Output == Void {
    func send() {
        send(())
    }
}

public final class PassthroughSubject<Output, Failure: Error>: Subject, @unchecked Sendable {
    private final class _Inner {
        let id: CombineIdentifier
        let subscriber: AnySubscriber<Output, Failure>
        var demand: Subscribers.Demand = .none
        var active = true

        init(subscriber: AnySubscriber<Output, Failure>) {
            self.id = subscriber.combineIdentifier
            self.subscriber = subscriber
        }
    }

    private let lock = _CombineLock()
    private var subscribers: [CombineIdentifier: _Inner] = [:]
    private var completion: Subscribers.Completion<Failure>?
    private var upstreamSubscriptions: [any Subscription] = []

    public init() {}

    public func send(subscription: any Subscription) {
        lock.lock()
        let isCompleted = completion != nil
        if !isCompleted {
            upstreamSubscriptions.append(subscription)
        }
        lock.unlock()
        if isCompleted {
            subscription.cancel()
        } else {
            subscription.request(.unlimited)
        }
    }

    public func send(_ input: Output) {
        lock.lock()
        if completion != nil {
            lock.unlock()
            return
        }
        let targets = Array(subscribers.values)
        lock.unlock()

        for target in targets {
            lock.lock()
            let canDeliver = target.active && (target.demand == .unlimited || (target.demand.max ?? 0) > 0)
            if canDeliver, target.demand != .unlimited {
                target.demand -= 1
            }
            lock.unlock()
            if canDeliver {
                let more = target.subscriber.receive(input)
                if more != .none {
                    lock.lock()
                    target.demand += more
                    lock.unlock()
                }
            }
        }
    }

    public func send(completion: Subscribers.Completion<Failure>) {
        lock.lock()
        if self.completion != nil {
            lock.unlock()
            return
        }
        self.completion = completion
        let targets = Array(subscribers.values)
        subscribers.removeAll()
        let upstreams = upstreamSubscriptions
        upstreamSubscriptions.removeAll()
        lock.unlock()

        for up in upstreams {
            up.cancel()
        }
        for target in targets where target.active {
            target.active = false
            target.subscriber.receive(completion: completion)
        }
    }

    public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
        let anySub = AnySubscriber(subscriber)
        lock.lock()
        if let completed = completion {
            lock.unlock()
            subscriber.receive(subscription: Subscriptions.empty)
            subscriber.receive(completion: completed)
            return
        }
        let inner = _Inner(subscriber: anySub)
        subscribers[inner.id] = inner
        lock.unlock()

        let subscription = _ClosureSubscription(
            onRequest: { [weak self] demand in
                guard let self else { return }
                self.lock.lock()
                inner.demand += demand
                self.lock.unlock()
            },
            onCancel: { [weak self] in
                guard let self else { return }
                self.lock.lock()
                inner.active = false
                self.subscribers.removeValue(forKey: inner.id)
                self.lock.unlock()
            }
        )
        subscriber.receive(subscription: subscription)
    }
}

public final class CurrentValueSubject<Output, Failure: Error>: Subject, @unchecked Sendable {
    private final class _Inner {
        let id: CombineIdentifier
        let subscriber: AnySubscriber<Output, Failure>
        var demand: Subscribers.Demand = .none
        var active = true
        var sentInitial = false

        init(subscriber: AnySubscriber<Output, Failure>) {
            self.id = subscriber.combineIdentifier
            self.subscriber = subscriber
        }
    }

    private let lock = _CombineLock()
    private var _value: Output
    private var subscribers: [CombineIdentifier: _Inner] = [:]
    private var completion: Subscribers.Completion<Failure>?
    private var upstreamSubscriptions: [any Subscription] = []

    public var value: Output {
        get {
            lock.lock()
            defer { lock.unlock() }
            return _value
        }
        set {
            send(newValue)
        }
    }

    public init(_ value: Output) {
        self._value = value
    }

    public func send(subscription: any Subscription) {
        lock.lock()
        let isCompleted = completion != nil
        if !isCompleted {
            upstreamSubscriptions.append(subscription)
        }
        lock.unlock()
        if isCompleted {
            subscription.cancel()
        } else {
            subscription.request(.unlimited)
        }
    }

    public func send(_ input: Output) {
        lock.lock()
        if completion != nil {
            lock.unlock()
            return
        }
        _value = input
        let targets = Array(subscribers.values)
        lock.unlock()

        for target in targets {
            lock.lock()
            let canDeliver = target.active && target.sentInitial && (target.demand == .unlimited || (target.demand.max ?? 0) > 0)
            if canDeliver, target.demand != .unlimited {
                target.demand -= 1
            }
            lock.unlock()
            if canDeliver {
                let more = target.subscriber.receive(input)
                if more != .none {
                    lock.lock()
                    target.demand += more
                    lock.unlock()
                }
            }
        }
    }

    public func send(completion: Subscribers.Completion<Failure>) {
        lock.lock()
        if self.completion != nil {
            lock.unlock()
            return
        }
        self.completion = completion
        let targets = Array(subscribers.values)
        subscribers.removeAll()
        let upstreams = upstreamSubscriptions
        upstreamSubscriptions.removeAll()
        lock.unlock()

        for up in upstreams {
            up.cancel()
        }
        for target in targets where target.active {
            target.active = false
            target.subscriber.receive(completion: completion)
        }
    }

    public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
        let anySub = AnySubscriber(subscriber)
        lock.lock()
        if let completed = completion {
            lock.unlock()
            subscriber.receive(subscription: Subscriptions.empty)
            subscriber.receive(completion: completed)
            return
        }
        let inner = _Inner(subscriber: anySub)
        subscribers[inner.id] = inner
        lock.unlock()

        let subscription = _ClosureSubscription(
            onRequest: { [weak self] demand in
                guard let self else { return }
                self.lock.lock()
                inner.demand += demand
                var initialToSend: Output?
                if inner.active && !inner.sentInitial && (inner.demand == .unlimited || (inner.demand.max ?? 0) > 0) {
                    inner.sentInitial = true
                    if inner.demand != .unlimited {
                        inner.demand -= 1
                    }
                    initialToSend = self._value
                }
                self.lock.unlock()

                if let initial = initialToSend {
                    let more = inner.subscriber.receive(initial)
                    if more != .none {
                        self.lock.lock()
                        inner.demand += more
                        self.lock.unlock()
                    }
                }
            },
            onCancel: { [weak self] in
                guard let self else { return }
                self.lock.lock()
                inner.active = false
                self.subscribers.removeValue(forKey: inner.id)
                self.lock.unlock()
            }
        )
        subscriber.receive(subscription: subscription)
    }
}

// MARK: - ObservableObject, ObservableObjectPublisher & @Published

public final class ObservableObjectPublisher: Publisher, @unchecked Sendable {
    public typealias Output = Void
    public typealias Failure = Never

    private let subject = PassthroughSubject<Void, Never>()

    public init() {}

    public func send() {
        subject.send(())
    }

    public func receive<S: Subscriber>(subscriber: S) where S.Input == Void, S.Failure == Never {
        subject.receive(subscriber: subscriber)
    }
}

public protocol ObservableObject: AnyObject {
    associatedtype ObjectWillChangePublisher: Publisher = ObservableObjectPublisher where ObjectWillChangePublisher.Failure == Never
    var objectWillChange: ObjectWillChangePublisher { get }
}

private final class _ObservableObjectPublisherTable: @unchecked Sendable {
    static let shared = _ObservableObjectPublisherTable()
    private let lock = _CombineLock()
    private var publishers: [ObjectIdentifier: ObservableObjectPublisher] = [:]

    func publisher(for object: AnyObject) -> ObservableObjectPublisher {
        let key = ObjectIdentifier(object)
        lock.lock()
        defer { lock.unlock() }
        if let existing = publishers[key] {
            return existing
        }
        let created = ObservableObjectPublisher()
        publishers[key] = created
        return created
    }
}

public extension ObservableObject where ObjectWillChangePublisher == ObservableObjectPublisher {
    var objectWillChange: ObservableObjectPublisher {
        _ObservableObjectPublisherTable.shared.publisher(for: self)
    }
}

internal final class _PublishedBox<Value>: @unchecked Sendable {
    private let lock = _CombineLock()
    private var _value: Value
    let subject: CurrentValueSubject<Value, Never>
    weak var enclosingPublisher: ObservableObjectPublisher?
    private var assignCancellable: AnyCancellable?

    init(_ value: Value) {
        self._value = value
        self.subject = CurrentValueSubject<Value, Never>(value)
    }

    var value: Value {
        get {
            lock.lock()
            defer { lock.unlock() }
            return _value
        }
        set {
            enclosingPublisher?.send()
            lock.lock()
            _value = newValue
            lock.unlock()
            subject.send(newValue)
        }
    }

    func setFromAssign(_ newValue: Value) {
        value = newValue
    }

    func storeAssignCancellable(_ cancellable: AnyCancellable) {
        lock.lock()
        assignCancellable = cancellable
        lock.unlock()
    }
}

@propertyWrapper
public final class Published<Value>: @unchecked Sendable {
    public struct Publisher: Combine.Publisher {
        public typealias Output = Value
        public typealias Failure = Never

        internal let _box: _PublishedBox<Value>

        internal init(box: _PublishedBox<Value>) {
            self._box = box
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Value, S.Failure == Never {
            _box.subject.receive(subscriber: subscriber)
        }
    }

    internal let _box: _PublishedBox<Value>
    private var _projected: Publisher

    public init(wrappedValue: Value) {
        let box = _PublishedBox(wrappedValue)
        self._box = box
        self._projected = Publisher(box: box)
    }

    public init(initialValue: Value) {
        let box = _PublishedBox(initialValue)
        self._box = box
        self._projected = Publisher(box: box)
    }

    public var wrappedValue: Value {
        get { _box.value }
        set { _box.value = newValue }
    }

    public var projectedValue: Publisher {
        get { _projected }
        set { _projected = newValue }
    }

    public static subscript<EnclosingSelf: ObservableObject>(
        _enclosingInstance instance: EnclosingSelf,
        wrapped wrappedKeyPath: ReferenceWritableKeyPath<EnclosingSelf, Value>,
        storage storageKeyPath: ReferenceWritableKeyPath<EnclosingSelf, Published<Value>>
    ) -> Value {
        get {
            let storage = instance[keyPath: storageKeyPath]
            if let pub = instance.objectWillChange as? ObservableObjectPublisher {
                storage._box.enclosingPublisher = pub
            }
            return storage._box.value
        }
        set {
            let storage = instance[keyPath: storageKeyPath]
            if let pub = instance.objectWillChange as? ObservableObjectPublisher {
                storage._box.enclosingPublisher = pub
            }
            storage._box.value = newValue
        }
    }
}

// MARK: - Concrete Publishers (Just, Empty, Fail, Future, Deferred)

public struct Just<Output>: Publisher {
    public typealias Failure = Never
    public let output: Output

    public init(_ output: Output) {
        self.output = output
    }

    public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Never {
        var delivered = false
        let output = self.output
        let subscription = _ClosureSubscription(
            onRequest: { demand in
                guard !delivered, demand > .none else { return }
                delivered = true
                _ = subscriber.receive(output)
                subscriber.receive(completion: .finished)
            },
            onCancel: {
                delivered = true
            }
        )
        subscriber.receive(subscription: subscription)
    }
}

extension Just: Equatable where Output: Equatable {}

public struct Empty<Output, Failure: Error>: Publisher, Equatable {
    public let completeImmediately: Bool

    public init(completeImmediately: Bool = true) {
        self.completeImmediately = completeImmediately
    }

    public init(
        completeImmediately: Bool = true,
        outputType: Output.Type,
        failureType: Failure.Type
    ) {
        self.completeImmediately = completeImmediately
    }

    public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
        subscriber.receive(subscription: Subscriptions.empty)
        if completeImmediately {
            subscriber.receive(completion: .finished)
        }
    }
}

public struct Fail<Output, Failure: Error>: Publisher {
    public let error: Failure

    public init(error: Failure) {
        self.error = error
    }

    public init(outputType: Output.Type, failure: Failure) {
        self.error = failure
    }

    public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
        subscriber.receive(subscription: Subscriptions.empty)
        subscriber.receive(completion: .failure(error))
    }
}

extension Fail: Equatable where Failure: Equatable {}

public final class Future<Output, Failure: Error>: Publisher, @unchecked Sendable {
    public typealias Promise = (Result<Output, Failure>) -> Void

    private final class _Inner {
        let id: CombineIdentifier
        let subscriber: AnySubscriber<Output, Failure>
        var demand: Subscribers.Demand = .none
        var active = true

        init(subscriber: AnySubscriber<Output, Failure>) {
            self.id = subscriber.combineIdentifier
            self.subscriber = subscriber
        }
    }

    private let lock = _CombineLock()
    private var result: Result<Output, Failure>?
    private var waiting: [CombineIdentifier: _Inner] = [:]

    public init(_ attemptToFulfill: @escaping (@escaping Promise) -> Void) {
        attemptToFulfill { [weak self] outcome in
            self?.fulfill(outcome)
        }
    }

    private func fulfill(_ outcome: Result<Output, Failure>) {
        lock.lock()
        if result != nil {
            lock.unlock()
            return
        }
        result = outcome
        let subscribers = Array(waiting.values)
        waiting.removeAll()
        lock.unlock()

        for inner in subscribers where inner.active {
            deliver(outcome, to: inner)
        }
    }

    private func deliver(_ outcome: Result<Output, Failure>, to inner: _Inner) {
        switch outcome {
        case .success(let value):
            lock.lock()
            let canDeliver = inner.active && inner.demand > .none
            if canDeliver { inner.active = false }
            lock.unlock()
            if canDeliver {
                _ = inner.subscriber.receive(value)
                inner.subscriber.receive(completion: .finished)
            }
        case .failure(let error):
            lock.lock()
            let wasActive = inner.active
            inner.active = false
            lock.unlock()
            if wasActive {
                inner.subscriber.receive(completion: .failure(error))
            }
        }
    }

    public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
        let inner = _Inner(subscriber: AnySubscriber(subscriber))
        lock.lock()
        let existingResult = result
        if existingResult == nil {
            waiting[inner.id] = inner
        }
        lock.unlock()

        let subscription = _ClosureSubscription(
            onRequest: { [weak self] demand in
                guard let self else { return }
                self.lock.lock()
                inner.demand += demand
                let outcome = self.result
                self.lock.unlock()
                if let outcome {
                    self.deliver(outcome, to: inner)
                }
            },
            onCancel: { [weak self] in
                guard let self else { return }
                self.lock.lock()
                inner.active = false
                self.waiting.removeValue(forKey: inner.id)
                self.lock.unlock()
            }
        )
        subscriber.receive(subscription: subscription)

        if case .failure = existingResult {
            deliver(existingResult!, to: inner)
        }
    }
}

public struct Deferred<DeferredPublisher: Publisher>: Publisher {
    public typealias Output = DeferredPublisher.Output
    public typealias Failure = DeferredPublisher.Failure

    public let createPublisher: () -> DeferredPublisher

    public init(createPublisher: @escaping () -> DeferredPublisher) {
        self.createPublisher = createPublisher
    }

    public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
        createPublisher().receive(subscriber: subscriber)
    }
}

// MARK: - Schedulers

public protocol SchedulerTimeIntervalConvertible {
    static func seconds(_ s: Int) -> Self
    static func seconds(_ s: Double) -> Self
    static func milliseconds(_ ms: Int) -> Self
    static func microseconds(_ us: Int) -> Self
    static func nanoseconds(_ ns: Int) -> Self
}

public protocol Scheduler<SchedulerTimeType> {
    associatedtype SchedulerTimeType: Strideable where SchedulerTimeType.Stride: SchedulerTimeIntervalConvertible
    associatedtype SchedulerOptions

    var now: SchedulerTimeType { get }
    var minimumTolerance: SchedulerTimeType.Stride { get }

    func schedule(options: SchedulerOptions?, _ action: @escaping () -> Void)
    func schedule(
        after date: SchedulerTimeType,
        tolerance: SchedulerTimeType.Stride,
        options: SchedulerOptions?,
        _ action: @escaping () -> Void
    )
    func schedule(
        after date: SchedulerTimeType,
        interval: SchedulerTimeType.Stride,
        tolerance: SchedulerTimeType.Stride,
        options: SchedulerOptions?,
        _ action: @escaping () -> Void
    ) -> Cancellable
}

public extension Scheduler {
    func schedule(_ action: @escaping () -> Void) {
        schedule(options: nil, action)
    }

    func schedule(
        after date: SchedulerTimeType,
        tolerance: SchedulerTimeType.Stride? = nil,
        options: SchedulerOptions? = nil,
        _ action: @escaping () -> Void
    ) {
        schedule(after: date, tolerance: tolerance ?? minimumTolerance, options: options, action)
    }

    func schedule(
        after date: SchedulerTimeType,
        interval: SchedulerTimeType.Stride,
        tolerance: SchedulerTimeType.Stride? = nil,
        options: SchedulerOptions? = nil,
        _ action: @escaping () -> Void
    ) -> Cancellable {
        schedule(
            after: date,
            interval: interval,
            tolerance: tolerance ?? minimumTolerance,
            options: options,
            action
        )
    }
}

public struct ImmediateScheduler: Scheduler, Sendable {
    public struct SchedulerTimeType: Strideable, Hashable, Sendable {
        public struct Stride: ExpressibleByFloatLiteral, Comparable, SignedNumeric, Codable, SchedulerTimeIntervalConvertible, Hashable, Sendable {
            public typealias Magnitude = Double
            public var magnitude: Double { abs(seconds) }
            public var seconds: Double

            public init(_ value: Double) {
                self.seconds = value
            }

            public init(integerLiteral value: Int) {
                self.seconds = Double(value)
            }

            public init(floatLiteral value: Double) {
                self.seconds = value
            }

            public init?<T: BinaryInteger>(exactly source: T) {
                guard let v = Double(exactly: source) else { return nil }
                self.seconds = v
            }

            public static func < (lhs: Stride, rhs: Stride) -> Bool { lhs.seconds < rhs.seconds }
            public static func + (lhs: Stride, rhs: Stride) -> Stride { Stride(lhs.seconds + rhs.seconds) }
            public static func - (lhs: Stride, rhs: Stride) -> Stride { Stride(lhs.seconds - rhs.seconds) }
            public static func * (lhs: Stride, rhs: Stride) -> Stride { Stride(lhs.seconds * rhs.seconds) }
            public static func *= (lhs: inout Stride, rhs: Stride) { lhs.seconds *= rhs.seconds }

            public static func seconds(_ s: Int) -> Stride { Stride(Double(s)) }
            public static func seconds(_ s: Double) -> Stride { Stride(s) }
            public static func milliseconds(_ ms: Int) -> Stride { Stride(Double(ms) / 1_000.0) }
            public static func microseconds(_ us: Int) -> Stride { Stride(Double(us) / 1_000_000.0) }
            public static func nanoseconds(_ ns: Int) -> Stride { Stride(Double(ns) / 1_000_000_000.0) }
        }

        private let timestamp: Double

        public init(timestamp: Double = 0) {
            self.timestamp = timestamp
        }

        public func distance(to other: SchedulerTimeType) -> Stride {
            Stride(other.timestamp - timestamp)
        }

        public func advanced(by n: Stride) -> SchedulerTimeType {
            SchedulerTimeType(timestamp: timestamp + n.seconds)
        }
    }

    public typealias SchedulerOptions = Never

    public static let shared = ImmediateScheduler()

    public var now: SchedulerTimeType { SchedulerTimeType() }
    public var minimumTolerance: SchedulerTimeType.Stride { .seconds(0) }

    public func schedule(options: Never?, _ action: @escaping () -> Void) {
        action()
    }

    public func schedule(
        after date: SchedulerTimeType,
        tolerance: SchedulerTimeType.Stride,
        options: Never?,
        _ action: @escaping () -> Void
    ) {
        action()
    }

    public func schedule(
        after date: SchedulerTimeType,
        interval: SchedulerTimeType.Stride,
        tolerance: SchedulerTimeType.Stride,
        options: Never?,
        _ action: @escaping () -> Void
    ) -> Cancellable {
        action()
        return AnyCancellable {}
    }
}

#if !os(macOS)
extension RunLoop: Scheduler {
    public struct SchedulerTimeType: Strideable, Codable, Hashable, Sendable {
        public struct Stride: ExpressibleByFloatLiteral, Comparable, SignedNumeric, Codable, SchedulerTimeIntervalConvertible, Hashable, Sendable {
            public typealias Magnitude = TimeInterval
            public var magnitude: TimeInterval { abs(timeInterval) }
            public var timeInterval: TimeInterval

            public init(_ value: TimeInterval) {
                self.timeInterval = value
            }

            public init(integerLiteral value: Int) {
                self.timeInterval = TimeInterval(value)
            }

            public init(floatLiteral value: Double) {
                self.timeInterval = value
            }

            public init?<T: BinaryInteger>(exactly source: T) {
                guard let v = TimeInterval(exactly: source) else { return nil }
                self.timeInterval = v
            }

            public static func < (lhs: Stride, rhs: Stride) -> Bool { lhs.timeInterval < rhs.timeInterval }
            public static func + (lhs: Stride, rhs: Stride) -> Stride { Stride(lhs.timeInterval + rhs.timeInterval) }
            public static func - (lhs: Stride, rhs: Stride) -> Stride { Stride(lhs.timeInterval - rhs.timeInterval) }
            public static func * (lhs: Stride, rhs: Stride) -> Stride { Stride(lhs.timeInterval * rhs.timeInterval) }
            public static func *= (lhs: inout Stride, rhs: Stride) { lhs.timeInterval *= rhs.timeInterval }

            public static func seconds(_ s: Int) -> Stride { Stride(TimeInterval(s)) }
            public static func seconds(_ s: Double) -> Stride { Stride(s) }
            public static func milliseconds(_ ms: Int) -> Stride { Stride(TimeInterval(ms) / 1_000.0) }
            public static func microseconds(_ us: Int) -> Stride { Stride(TimeInterval(us) / 1_000_000.0) }
            public static func nanoseconds(_ ns: Int) -> Stride { Stride(TimeInterval(ns) / 1_000_000_000.0) }
        }

        public var date: Date

        public init(_ date: Date) {
            self.date = date
        }

        public func distance(to other: SchedulerTimeType) -> Stride {
            Stride(other.date.timeIntervalSince(date))
        }

        public func advanced(by n: Stride) -> SchedulerTimeType {
            SchedulerTimeType(date.addingTimeInterval(n.timeInterval))
        }
    }

    public struct SchedulerOptions: Sendable {}

    public var now: SchedulerTimeType { SchedulerTimeType(Date()) }
    public var minimumTolerance: SchedulerTimeType.Stride { .seconds(0) }

    public func schedule(options: SchedulerOptions?, _ action: @escaping () -> Void) {
        action()
    }

    public func schedule(
        after date: SchedulerTimeType,
        tolerance: SchedulerTimeType.Stride,
        options: SchedulerOptions?,
        _ action: @escaping () -> Void
    ) {
        action()
    }

    public func schedule(
        after date: SchedulerTimeType,
        interval: SchedulerTimeType.Stride,
        tolerance: SchedulerTimeType.Stride,
        options: SchedulerOptions?,
        _ action: @escaping () -> Void
    ) -> Cancellable {
        action()
        return AnyCancellable {}
    }
}
#endif

#if !os(macOS) && canImport(Dispatch)
extension DispatchQueue: Scheduler {
    public struct SchedulerTimeType: Strideable, Hashable, Sendable {
        public struct Stride: ExpressibleByFloatLiteral, Comparable, SignedNumeric, SchedulerTimeIntervalConvertible, Hashable, Sendable {
            public typealias Magnitude = Double
            public var magnitude: Double { abs(seconds) }
            public var seconds: Double

            public init(_ value: Double) {
                self.seconds = value
            }

            public init(integerLiteral value: Int) {
                self.seconds = Double(value)
            }

            public init(floatLiteral value: Double) {
                self.seconds = value
            }

            public init?<T: BinaryInteger>(exactly source: T) {
                guard let v = Double(exactly: source) else { return nil }
                self.seconds = v
            }

            public static func < (lhs: Stride, rhs: Stride) -> Bool { lhs.seconds < rhs.seconds }
            public static func + (lhs: Stride, rhs: Stride) -> Stride { Stride(lhs.seconds + rhs.seconds) }
            public static func - (lhs: Stride, rhs: Stride) -> Stride { Stride(lhs.seconds - rhs.seconds) }
            public static func * (lhs: Stride, rhs: Stride) -> Stride { Stride(lhs.seconds * rhs.seconds) }
            public static func *= (lhs: inout Stride, rhs: Stride) { lhs.seconds *= rhs.seconds }

            public static func seconds(_ s: Int) -> Stride { Stride(Double(s)) }
            public static func seconds(_ s: Double) -> Stride { Stride(s) }
            public static func milliseconds(_ ms: Int) -> Stride { Stride(Double(ms) / 1_000.0) }
            public static func microseconds(_ us: Int) -> Stride { Stride(Double(us) / 1_000_000.0) }
            public static func nanoseconds(_ ns: Int) -> Stride { Stride(Double(ns) / 1_000_000_000.0) }
        }

        public var dispatchTime: DispatchTime

        public init(_ time: DispatchTime) {
            self.dispatchTime = time
        }

        public func distance(to other: SchedulerTimeType) -> Stride {
            let delta = Int64(bitPattern: other.dispatchTime.uptimeNanoseconds &- dispatchTime.uptimeNanoseconds)
            return Stride(Double(delta) / 1_000_000_000.0)
        }

        public func advanced(by n: Stride) -> SchedulerTimeType {
            SchedulerTimeType(dispatchTime + .nanoseconds(Int(n.seconds * 1_000_000_000.0)))
        }
    }

    public struct SchedulerOptions: Sendable {
        public var qos: DispatchQoS
        public var flags: DispatchWorkItemFlags

        public init(qos: DispatchQoS = .unspecified, flags: DispatchWorkItemFlags = []) {
            self.qos = qos
            self.flags = flags
        }
    }

    public var now: SchedulerTimeType { SchedulerTimeType(.now()) }
    public var minimumTolerance: SchedulerTimeType.Stride { .nanoseconds(0) }

    public func schedule(options: SchedulerOptions?, _ action: @escaping () -> Void) {
        if let options {
            async(qos: options.qos, flags: options.flags, execute: action)
        } else {
            async(execute: action)
        }
    }

    public func schedule(
        after date: SchedulerTimeType,
        tolerance: SchedulerTimeType.Stride,
        options: SchedulerOptions?,
        _ action: @escaping () -> Void
    ) {
        if let options {
            asyncAfter(deadline: date.dispatchTime, qos: options.qos, flags: options.flags, execute: action)
        } else {
            asyncAfter(deadline: date.dispatchTime, execute: action)
        }
    }

    public func schedule(
        after date: SchedulerTimeType,
        interval: SchedulerTimeType.Stride,
        tolerance: SchedulerTimeType.Stride,
        options: SchedulerOptions?,
        _ action: @escaping () -> Void
    ) -> Cancellable {
        let timer = DispatchSource.makeTimerSource(queue: self)
        let repeating = max(1, Int(interval.seconds * 1_000_000_000.0))
        timer.schedule(deadline: date.dispatchTime, repeating: .nanoseconds(repeating))
        timer.setEventHandler(handler: action)
        timer.resume()
        return AnyCancellable {
            timer.cancel()
        }
    }
}
#endif

// MARK: - Publishers Namespace & Operators

public enum Publishers {
    // MARK: Map
    public struct Map<Upstream: Publisher, Output>: Publisher {
        public typealias Failure = Upstream.Failure
        public let upstream: Upstream
        public let transform: (Upstream.Output) -> Output

        public init(upstream: Upstream, transform: @escaping (Upstream.Output) -> Output) {
            self.upstream = upstream
            self.transform = transform
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let transform = self.transform
            let inner = AnySubscriber<Upstream.Output, Failure>(
                receiveSubscription: { subscriber.receive(subscription: $0) },
                receiveValue: { subscriber.receive(transform($0)) },
                receiveCompletion: { subscriber.receive(completion: $0) }
            )
            upstream.receive(subscriber: inner)
        }
    }

    // MARK: CompactMap
    public struct CompactMap<Upstream: Publisher, Output>: Publisher {
        public typealias Failure = Upstream.Failure
        public let upstream: Upstream
        public let transform: (Upstream.Output) -> Output?

        public init(upstream: Upstream, transform: @escaping (Upstream.Output) -> Output?) {
            self.upstream = upstream
            self.transform = transform
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let transform = self.transform
            let inner = AnySubscriber<Upstream.Output, Failure>(
                receiveSubscription: { subscriber.receive(subscription: $0) },
                receiveValue: { value in
                    if let mapped = transform(value) {
                        return subscriber.receive(mapped)
                    }
                    return .max(1)
                },
                receiveCompletion: { subscriber.receive(completion: $0) }
            )
            upstream.receive(subscriber: inner)
        }
    }

    // MARK: Filter
    public struct Filter<Upstream: Publisher>: Publisher {
        public typealias Output = Upstream.Output
        public typealias Failure = Upstream.Failure
        public let upstream: Upstream
        public let isIncluded: (Upstream.Output) -> Bool

        public init(upstream: Upstream, isIncluded: @escaping (Upstream.Output) -> Bool) {
            self.upstream = upstream
            self.isIncluded = isIncluded
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let predicate = self.isIncluded
            let inner = AnySubscriber<Output, Failure>(
                receiveSubscription: { subscriber.receive(subscription: $0) },
                receiveValue: { value in
                    if predicate(value) {
                        return subscriber.receive(value)
                    }
                    return .max(1)
                },
                receiveCompletion: { subscriber.receive(completion: $0) }
            )
            upstream.receive(subscriber: inner)
        }
    }

    // MARK: RemoveDuplicates
    public struct RemoveDuplicates<Upstream: Publisher>: Publisher {
        public typealias Output = Upstream.Output
        public typealias Failure = Upstream.Failure
        public let upstream: Upstream
        public let predicate: (Upstream.Output, Upstream.Output) -> Bool

        private final class _State: @unchecked Sendable {
            var last: Output?
            init() {}
        }

        public init(upstream: Upstream, predicate: @escaping (Upstream.Output, Upstream.Output) -> Bool) {
            self.upstream = upstream
            self.predicate = predicate
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let predicate = self.predicate
            let state = _State()
            let inner = AnySubscriber<Output, Failure>(
                receiveSubscription: { subscriber.receive(subscription: $0) },
                receiveValue: { value in
                    if let previous = state.last, predicate(previous, value) {
                        return .max(1)
                    }
                    state.last = value
                    return subscriber.receive(value)
                },
                receiveCompletion: { subscriber.receive(completion: $0) }
            )
            upstream.receive(subscriber: inner)
        }
    }

    // MARK: Drop
    public struct Drop<Upstream: Publisher>: Publisher {
        public typealias Output = Upstream.Output
        public typealias Failure = Upstream.Failure
        public let upstream: Upstream
        public let count: Int

        private final class _State: @unchecked Sendable {
            var remaining: Int
            init(_ count: Int) { self.remaining = count }
        }

        public init(upstream: Upstream, count: Int) {
            self.upstream = upstream
            self.count = max(0, count)
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let state = _State(count)
            let inner = AnySubscriber<Output, Failure>(
                receiveSubscription: { subscriber.receive(subscription: $0) },
                receiveValue: { value in
                    if state.remaining > 0 {
                        state.remaining -= 1
                        return .max(1)
                    }
                    return subscriber.receive(value)
                },
                receiveCompletion: { subscriber.receive(completion: $0) }
            )
            upstream.receive(subscriber: inner)
        }
    }

    // MARK: Output (prefix)
    public struct Output<Upstream: Publisher>: Publisher {
        public typealias Output = Upstream.Output
        public typealias Failure = Upstream.Failure
        public let upstream: Upstream
        public let maxLength: Int

        private final class _State: @unchecked Sendable {
            var delivered = 0
            var finished = false
            var upstreamSub: (any Subscription)?
            init() {}
        }

        public init(upstream: Upstream, maxLength: Int) {
            self.upstream = upstream
            self.maxLength = max(0, maxLength)
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Upstream.Output, S.Failure == Failure {
            if maxLength == 0 {
                subscriber.receive(subscription: Subscriptions.empty)
                subscriber.receive(completion: .finished)
                return
            }
            let state = _State()
            let limit = maxLength
            let inner = AnySubscriber<Upstream.Output, Failure>(
                receiveSubscription: { sub in
                    state.upstreamSub = sub
                    subscriber.receive(subscription: sub)
                },
                receiveValue: { value in
                    guard !state.finished else { return .none }
                    state.delivered += 1
                    let demand = subscriber.receive(value)
                    if state.delivered >= limit {
                        state.finished = true
                        state.upstreamSub?.cancel()
                        state.upstreamSub = nil
                        subscriber.receive(completion: .finished)
                        return .none
                    }
                    return demand
                },
                receiveCompletion: { completion in
                    guard !state.finished else { return }
                    state.finished = true
                    state.upstreamSub = nil
                    subscriber.receive(completion: completion)
                }
            )
            upstream.receive(subscriber: inner)
        }
    }

    // MARK: FlatMap
    public struct FlatMap<NewPublisher: Publisher, Upstream: Publisher>: Publisher where NewPublisher.Failure == Upstream.Failure {
        public typealias Output = NewPublisher.Output
        public typealias Failure = Upstream.Failure

        public let upstream: Upstream
        public let maxPublishers: Subscribers.Demand
        public let transform: (Upstream.Output) -> NewPublisher

        private final class _Coordinator: @unchecked Sendable {
            let lock = _CombineLock()
            let downstream: AnySubscriber<Output, Failure>
            let transform: (Upstream.Output) -> NewPublisher
            var upstreamSub: (any Subscription)?
            var innerSubs: [CombineIdentifier: any Subscription] = [:]
            var upstreamFinished = false
            var terminated = false

            init(downstream: AnySubscriber<Output, Failure>, transform: @escaping (Upstream.Output) -> NewPublisher) {
                self.downstream = downstream
                self.transform = transform
            }

            func start(upstream: Upstream) {
                let sub = _ClosureSubscription(
                    onRequest: { demand in
                        self.lock.lock()
                        let up = self.upstreamSub
                        self.lock.unlock()
                        up?.request(demand)
                    },
                    onCancel: {
                        self.cancelAll()
                    }
                )
                downstream.receive(subscription: sub)

                let outer = AnySubscriber<Upstream.Output, Failure>(
                    receiveSubscription: { [weak self] up in
                        guard let self else { up.cancel(); return }
                        self.lock.lock()
                        let isTerminated = self.terminated
                        if !isTerminated { self.upstreamSub = up }
                        self.lock.unlock()
                        if isTerminated {
                            up.cancel()
                        } else {
                            up.request(.unlimited)
                        }
                    },
                    receiveValue: { [weak self] value in
                        guard let self else { return .none }
                        self.spawnInner(self.transform(value))
                        return .unlimited
                    },
                    receiveCompletion: { [weak self] completion in
                        guard let self else { return }
                        switch completion {
                        case .failure(let err):
                            self.finish(with: .failure(err))
                        case .finished:
                            self.lock.lock()
                            self.upstreamFinished = true
                            let shouldFinish = self.innerSubs.isEmpty && !self.terminated
                            if shouldFinish { self.terminated = true }
                            self.lock.unlock()
                            if shouldFinish {
                                self.downstream.receive(completion: .finished)
                            }
                        }
                    }
                )
                upstream.receive(subscriber: outer)
            }

            private func spawnInner(_ publisher: NewPublisher) {
                let id = CombineIdentifier()
                let innerSubscriber = AnySubscriber<Output, Failure>(
                    receiveSubscription: { [weak self] sub in
                        guard let self else { sub.cancel(); return }
                        self.lock.lock()
                        let isTerminated = self.terminated
                        if !isTerminated { self.innerSubs[id] = sub }
                        self.lock.unlock()
                        if isTerminated {
                            sub.cancel()
                        } else {
                            sub.request(.unlimited)
                        }
                    },
                    receiveValue: { [weak self] val in
                        guard let self else { return .none }
                        self.lock.lock()
                        let isTerminated = self.terminated
                        self.lock.unlock()
                        guard !isTerminated else { return .none }
                        _ = self.downstream.receive(val)
                        return .unlimited
                    },
                    receiveCompletion: { [weak self] completion in
                        guard let self else { return }
                        switch completion {
                        case .failure(let err):
                            self.finish(with: .failure(err))
                        case .finished:
                            self.lock.lock()
                            self.innerSubs.removeValue(forKey: id)
                            let shouldFinish = self.upstreamFinished && self.innerSubs.isEmpty && !self.terminated
                            if shouldFinish { self.terminated = true }
                            self.lock.unlock()
                            if shouldFinish {
                                self.downstream.receive(completion: .finished)
                            }
                        }
                    }
                )
                publisher.receive(subscriber: innerSubscriber)
            }

            private func finish(with completion: Subscribers.Completion<Failure>) {
                lock.lock()
                if terminated {
                    lock.unlock()
                    return
                }
                terminated = true
                let up = upstreamSub
                let inners = Array(innerSubs.values)
                upstreamSub = nil
                innerSubs.removeAll()
                lock.unlock()

                up?.cancel()
                for sub in inners { sub.cancel() }
                downstream.receive(completion: completion)
            }

            private func cancelAll() {
                lock.lock()
                terminated = true
                let up = upstreamSub
                let inners = Array(innerSubs.values)
                upstreamSub = nil
                innerSubs.removeAll()
                lock.unlock()

                up?.cancel()
                for sub in inners { sub.cancel() }
            }
        }

        public init(
            upstream: Upstream,
            maxPublishers: Subscribers.Demand,
            transform: @escaping (Upstream.Output) -> NewPublisher
        ) {
            self.upstream = upstream
            self.maxPublishers = maxPublishers
            self.transform = transform
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let coord = _Coordinator(downstream: AnySubscriber(subscriber), transform: transform)
            coord.start(upstream: upstream)
        }
    }

    // MARK: CombineLatest
    public struct CombineLatest<A: Publisher, B: Publisher>: Publisher where A.Failure == B.Failure {
        public typealias Output = (A.Output, B.Output)
        public typealias Failure = A.Failure

        public let a: A
        public let b: B

        private final class _State: @unchecked Sendable {
            let lock = _CombineLock()
            var latestA: A.Output?
            var latestB: B.Output?
            var aFinished = false
            var bFinished = false
            var terminated = false
            var subA: (any Subscription)?
            var subB: (any Subscription)?
            init() {}
        }

        public init(_ a: A, _ b: B) {
            self.a = a
            self.b = b
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let state = _State()
            let downstream = AnySubscriber(subscriber)

            let subscription = _ClosureSubscription(
                onRequest: { _ in },
                onCancel: {
                    state.lock.lock()
                    state.terminated = true
                    let aSub = state.subA
                    let bSub = state.subB
                    state.subA = nil
                    state.subB = nil
                    state.lock.unlock()
                    aSub?.cancel()
                    bSub?.cancel()
                }
            )
            downstream.receive(subscription: subscription)

            func finishIfNeeded(_ completion: Subscribers.Completion<Failure>, isA: Bool) {
                state.lock.lock()
                if state.terminated {
                    state.lock.unlock()
                    return
                }
                switch completion {
                case .failure(let err):
                    state.terminated = true
                    let aSub = state.subA
                    let bSub = state.subB
                    state.subA = nil
                    state.subB = nil
                    state.lock.unlock()
                    aSub?.cancel()
                    bSub?.cancel()
                    downstream.receive(completion: .failure(err))
                case .finished:
                    if isA { state.aFinished = true } else { state.bFinished = true }
                    let bothDone = state.aFinished && state.bFinished
                    if bothDone { state.terminated = true }
                    state.lock.unlock()
                    if bothDone {
                        downstream.receive(completion: .finished)
                    }
                }
            }

            a.receive(subscriber: AnySubscriber<A.Output, Failure>(
                receiveSubscription: { sub in
                    state.lock.lock()
                    state.subA = sub
                    state.lock.unlock()
                    sub.request(.unlimited)
                },
                receiveValue: { val in
                    state.lock.lock()
                    guard !state.terminated else { state.lock.unlock(); return .none }
                    state.latestA = val
                    let pair = state.latestB.map { (val, $0) }
                    state.lock.unlock()
                    if let pair {
                        _ = downstream.receive(pair)
                    }
                    return .unlimited
                },
                receiveCompletion: { finishIfNeeded($0, isA: true) }
            ))

            b.receive(subscriber: AnySubscriber<B.Output, Failure>(
                receiveSubscription: { sub in
                    state.lock.lock()
                    state.subB = sub
                    state.lock.unlock()
                    sub.request(.unlimited)
                },
                receiveValue: { val in
                    state.lock.lock()
                    guard !state.terminated else { state.lock.unlock(); return .none }
                    state.latestB = val
                    let pair = state.latestA.map { ($0, val) }
                    state.lock.unlock()
                    if let pair {
                        _ = downstream.receive(pair)
                    }
                    return .unlimited
                },
                receiveCompletion: { finishIfNeeded($0, isA: false) }
            ))
        }
    }

    // MARK: Merge & MergeMany
    public struct Merge<A: Publisher, B: Publisher>: Publisher where A.Output == B.Output, A.Failure == B.Failure {
        public typealias Output = A.Output
        public typealias Failure = A.Failure

        public let a: A
        public let b: B

        private final class _State: @unchecked Sendable {
            let lock = _CombineLock()
            var finishedCount = 0
            var terminated = false
            var subA: (any Subscription)?
            var subB: (any Subscription)?
            init() {}
        }

        public init(_ a: A, _ b: B) {
            self.a = a
            self.b = b
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let state = _State()
            let downstream = AnySubscriber(subscriber)

            let subscription = _ClosureSubscription(
                onRequest: { _ in },
                onCancel: {
                    state.lock.lock()
                    state.terminated = true
                    let aSub = state.subA
                    let bSub = state.subB
                    state.subA = nil
                    state.subB = nil
                    state.lock.unlock()
                    aSub?.cancel()
                    bSub?.cancel()
                }
            )
            downstream.receive(subscription: subscription)

            func handleCompletion(_ completion: Subscribers.Completion<Failure>) {
                state.lock.lock()
                if state.terminated {
                    state.lock.unlock()
                    return
                }
                switch completion {
                case .failure(let err):
                    state.terminated = true
                    let aSub = state.subA
                    let bSub = state.subB
                    state.subA = nil
                    state.subB = nil
                    state.lock.unlock()
                    aSub?.cancel()
                    bSub?.cancel()
                    downstream.receive(completion: .failure(err))
                case .finished:
                    state.finishedCount += 1
                    let allDone = state.finishedCount >= 2
                    if allDone { state.terminated = true }
                    state.lock.unlock()
                    if allDone {
                        downstream.receive(completion: .finished)
                    }
                }
            }

            a.receive(subscriber: AnySubscriber<Output, Failure>(
                receiveSubscription: { sub in
                    state.lock.lock()
                    state.subA = sub
                    state.lock.unlock()
                    sub.request(.unlimited)
                },
                receiveValue: { val in
                    state.lock.lock()
                    let active = !state.terminated
                    state.lock.unlock()
                    if active { _ = downstream.receive(val) }
                    return .unlimited
                },
                receiveCompletion: handleCompletion
            ))

            b.receive(subscriber: AnySubscriber<Output, Failure>(
                receiveSubscription: { sub in
                    state.lock.lock()
                    state.subB = sub
                    state.lock.unlock()
                    sub.request(.unlimited)
                },
                receiveValue: { val in
                    state.lock.lock()
                    let active = !state.terminated
                    state.lock.unlock()
                    if active { _ = downstream.receive(val) }
                    return .unlimited
                },
                receiveCompletion: handleCompletion
            ))
        }
    }

    public struct MergeMany<Upstream: Publisher>: Publisher {
        public typealias Output = Upstream.Output
        public typealias Failure = Upstream.Failure

        public let publishers: [Upstream]

        private final class _State: @unchecked Sendable {
            let lock = _CombineLock()
            var finishedCount = 0
            var terminated = false
            var subs: [any Subscription] = []
            init() {}
        }

        public init(_ upstream: Upstream...) {
            self.publishers = upstream
        }

        public init<S: Sequence>(_ upstream: S) where S.Element == Upstream {
            self.publishers = Array(upstream)
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            if publishers.isEmpty {
                subscriber.receive(subscription: Subscriptions.empty)
                subscriber.receive(completion: .finished)
                return
            }
            let state = _State()
            let total = publishers.count
            let downstream = AnySubscriber(subscriber)

            let subscription = _ClosureSubscription(
                onRequest: { _ in },
                onCancel: {
                    state.lock.lock()
                    state.terminated = true
                    let subs = state.subs
                    state.subs.removeAll()
                    state.lock.unlock()
                    for s in subs { s.cancel() }
                }
            )
            downstream.receive(subscription: subscription)

            for pub in publishers {
                pub.receive(subscriber: AnySubscriber<Output, Failure>(
                    receiveSubscription: { sub in
                        state.lock.lock()
                        let active = !state.terminated
                        if active { state.subs.append(sub) }
                        state.lock.unlock()
                        if active { sub.request(.unlimited) } else { sub.cancel() }
                    },
                    receiveValue: { val in
                        state.lock.lock()
                        let active = !state.terminated
                        state.lock.unlock()
                        if active { _ = downstream.receive(val) }
                        return .unlimited
                    },
                    receiveCompletion: { completion in
                        state.lock.lock()
                        if state.terminated { state.lock.unlock(); return }
                        switch completion {
                        case .failure(let err):
                            state.terminated = true
                            let subs = state.subs
                            state.subs.removeAll()
                            state.lock.unlock()
                            for s in subs { s.cancel() }
                            downstream.receive(completion: .failure(err))
                        case .finished:
                            state.finishedCount += 1
                            let done = state.finishedCount >= total
                            if done { state.terminated = true }
                            state.lock.unlock()
                            if done { downstream.receive(completion: .finished) }
                        }
                    }
                ))
            }
        }
    }

    private struct _FIFOQueue<Element> {
        private var storage: [Element?] = []
        private var head: Int = 0

        var isEmpty: Bool {
            head >= storage.count
        }

        mutating func append(_ element: Element) {
            storage.append(element)
        }

        mutating func popFirst() -> Element? {
            guard head < storage.count else { return nil }
            let element = storage[head]
            storage[head] = nil
            head += 1
            if head >= storage.count {
                storage.removeAll(keepingCapacity: true)
                head = 0
            } else if head >= 1024 && head * 2 >= storage.count {
                storage.removeFirst(head)
                head = 0
            }
            return element
        }

        mutating func removeAll() {
            storage.removeAll(keepingCapacity: false)
            head = 0
        }
    }

    // MARK: Zip
    public struct Zip<A: Publisher, B: Publisher>: Publisher where A.Failure == B.Failure {
        public typealias Output = (A.Output, B.Output)
        public typealias Failure = A.Failure

        public let a: A
        public let b: B

        private final class _State: @unchecked Sendable {
            let lock = _CombineLock()
            var queueA = _FIFOQueue<A.Output>()
            var queueB = _FIFOQueue<B.Output>()
            var aFinished = false
            var bFinished = false
            var terminated = false
            var subA: (any Subscription)?
            var subB: (any Subscription)?
            init() {}
        }

        public init(_ a: A, _ b: B) {
            self.a = a
            self.b = b
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let state = _State()
            let downstream = AnySubscriber(subscriber)

            let subscription = _ClosureSubscription(
                onRequest: { _ in },
                onCancel: {
                    var droppedA = _FIFOQueue<A.Output>()
                    var droppedB = _FIFOQueue<B.Output>()
                    state.lock.lock()
                    state.terminated = true
                    swap(&droppedA, &state.queueA)
                    swap(&droppedB, &state.queueB)
                    let aSub = state.subA
                    let bSub = state.subB
                    state.subA = nil
                    state.subB = nil
                    state.lock.unlock()
                    droppedA.removeAll()
                    droppedB.removeAll()
                    aSub?.cancel()
                    bSub?.cancel()
                }
            )
            downstream.receive(subscription: subscription)

            func drainAndCheckFinish() {
                while true {
                    state.lock.lock()
                    if state.terminated {
                        state.lock.unlock()
                        return
                    }
                    if !state.queueA.isEmpty && !state.queueB.isEmpty {
                        let aVal = state.queueA.popFirst()!
                        let bVal = state.queueB.popFirst()!
                        state.lock.unlock()
                        _ = downstream.receive((aVal, bVal))
                    } else if (state.aFinished && state.queueA.isEmpty) || (state.bFinished && state.queueB.isEmpty) {
                        var droppedA = _FIFOQueue<A.Output>()
                        var droppedB = _FIFOQueue<B.Output>()
                        state.terminated = true
                        swap(&droppedA, &state.queueA)
                        swap(&droppedB, &state.queueB)
                        let aSub = state.subA
                        let bSub = state.subB
                        state.subA = nil
                        state.subB = nil
                        state.lock.unlock()
                        droppedA.removeAll()
                        droppedB.removeAll()
                        aSub?.cancel()
                        bSub?.cancel()
                        downstream.receive(completion: .finished)
                        return
                    } else {
                        state.lock.unlock()
                        return
                    }
                }
            }

            func handleFailure(_ err: Failure) {
                var droppedA = _FIFOQueue<A.Output>()
                var droppedB = _FIFOQueue<B.Output>()
                state.lock.lock()
                if state.terminated { state.lock.unlock(); return }
                state.terminated = true
                swap(&droppedA, &state.queueA)
                swap(&droppedB, &state.queueB)
                let aSub = state.subA
                let bSub = state.subB
                state.subA = nil
                state.subB = nil
                state.lock.unlock()
                droppedA.removeAll()
                droppedB.removeAll()
                aSub?.cancel()
                bSub?.cancel()
                downstream.receive(completion: .failure(err))
            }

            a.receive(subscriber: AnySubscriber<A.Output, Failure>(
                receiveSubscription: { sub in
                    state.lock.lock()
                    state.subA = sub
                    state.lock.unlock()
                    sub.request(.unlimited)
                },
                receiveValue: { val in
                    state.lock.lock()
                    guard !state.terminated else { state.lock.unlock(); return .none }
                    state.queueA.append(val)
                    state.lock.unlock()
                    drainAndCheckFinish()
                    return .unlimited
                },
                receiveCompletion: { completion in
                    switch completion {
                    case .failure(let err): handleFailure(err)
                    case .finished:
                        state.lock.lock()
                        state.aFinished = true
                        state.lock.unlock()
                        drainAndCheckFinish()
                    }
                }
            ))

            b.receive(subscriber: AnySubscriber<B.Output, Failure>(
                receiveSubscription: { sub in
                    state.lock.lock()
                    state.subB = sub
                    state.lock.unlock()
                    sub.request(.unlimited)
                },
                receiveValue: { val in
                    state.lock.lock()
                    guard !state.terminated else { state.lock.unlock(); return .none }
                    state.queueB.append(val)
                    state.lock.unlock()
                    drainAndCheckFinish()
                    return .unlimited
                },
                receiveCompletion: { completion in
                    switch completion {
                    case .failure(let err): handleFailure(err)
                    case .finished:
                        state.lock.lock()
                        state.bFinished = true
                        state.lock.unlock()
                        drainAndCheckFinish()
                    }
                }
            ))
        }
    }

    // MARK: Debounce
    public struct Debounce<Upstream: Publisher, Context: Scheduler>: Publisher {
        public typealias Output = Upstream.Output
        public typealias Failure = Upstream.Failure

        public let upstream: Upstream
        public let dueTime: Context.SchedulerTimeType.Stride
        public let scheduler: Context
        public let options: Context.SchedulerOptions?

        private final class _State: @unchecked Sendable {
            let lock = _CombineLock()
            var generation: UInt64 = 0
            var pendingValue: Output?
            var terminated = false
            init() {}
        }

        public init(
            upstream: Upstream,
            dueTime: Context.SchedulerTimeType.Stride,
            scheduler: Context,
            options: Context.SchedulerOptions?
        ) {
            self.upstream = upstream
            self.dueTime = dueTime
            self.scheduler = scheduler
            self.options = options
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let state = _State()
            let downstream = AnySubscriber(subscriber)
            let dueTime = self.dueTime
            let scheduler = self.scheduler
            let options = self.options

            let inner = AnySubscriber<Output, Failure>(
                receiveSubscription: { downstream.receive(subscription: $0) },
                receiveValue: { value in
                    state.lock.lock()
                    guard !state.terminated else { state.lock.unlock(); return .none }
                    state.generation &+= 1
                    let gen = state.generation
                    state.pendingValue = value
                    state.lock.unlock()

                    scheduler.schedule(
                        after: scheduler.now.advanced(by: dueTime),
                        tolerance: scheduler.minimumTolerance,
                        options: options
                    ) {
                        state.lock.lock()
                        guard !state.terminated, state.generation == gen, let toSend = state.pendingValue else {
                            state.lock.unlock()
                            return
                        }
                        state.pendingValue = nil
                        state.lock.unlock()
                        _ = downstream.receive(toSend)
                    }
                    return .unlimited
                },
                receiveCompletion: { completion in
                    state.lock.lock()
                    guard !state.terminated else { state.lock.unlock(); return }
                    state.terminated = true
                    let pending = state.pendingValue
                    state.pendingValue = nil
                    state.lock.unlock()

                    scheduler.schedule(options: options) {
                        if case .finished = completion, let pending {
                            _ = downstream.receive(pending)
                        }
                        downstream.receive(completion: completion)
                    }
                }
            )
            upstream.receive(subscriber: inner)
        }
    }

    // MARK: Delay
    public struct Delay<Upstream: Publisher, Context: Scheduler>: Publisher {
        public typealias Output = Upstream.Output
        public typealias Failure = Upstream.Failure

        public let upstream: Upstream
        public let interval: Context.SchedulerTimeType.Stride
        public let tolerance: Context.SchedulerTimeType.Stride
        public let scheduler: Context
        public let options: Context.SchedulerOptions?

        public init(
            upstream: Upstream,
            interval: Context.SchedulerTimeType.Stride,
            tolerance: Context.SchedulerTimeType.Stride,
            scheduler: Context,
            options: Context.SchedulerOptions?
        ) {
            self.upstream = upstream
            self.interval = interval
            self.tolerance = tolerance
            self.scheduler = scheduler
            self.options = options
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let downstream = AnySubscriber(subscriber)
            let interval = self.interval
            let tolerance = self.tolerance
            let scheduler = self.scheduler
            let options = self.options

            let inner = AnySubscriber<Output, Failure>(
                receiveSubscription: { downstream.receive(subscription: $0) },
                receiveValue: { value in
                    scheduler.schedule(
                        after: scheduler.now.advanced(by: interval),
                        tolerance: tolerance,
                        options: options
                    ) {
                        _ = downstream.receive(value)
                    }
                    return .unlimited
                },
                receiveCompletion: { completion in
                    scheduler.schedule(
                        after: scheduler.now.advanced(by: interval),
                        tolerance: tolerance,
                        options: options
                    ) {
                        downstream.receive(completion: completion)
                    }
                }
            )
            upstream.receive(subscriber: inner)
        }
    }

    // MARK: ReceiveOn
    public struct ReceiveOn<Upstream: Publisher, Context: Scheduler>: Publisher {
        public typealias Output = Upstream.Output
        public typealias Failure = Upstream.Failure

        public let upstream: Upstream
        public let scheduler: Context
        public let options: Context.SchedulerOptions?

        public init(upstream: Upstream, scheduler: Context, options: Context.SchedulerOptions?) {
            self.upstream = upstream
            self.scheduler = scheduler
            self.options = options
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let downstream = AnySubscriber(subscriber)
            let scheduler = self.scheduler
            let options = self.options

            let inner = AnySubscriber<Output, Failure>(
                receiveSubscription: { downstream.receive(subscription: $0) },
                receiveValue: { value in
                    scheduler.schedule(options: options) {
                        _ = downstream.receive(value)
                    }
                    return .unlimited
                },
                receiveCompletion: { completion in
                    scheduler.schedule(options: options) {
                        downstream.receive(completion: completion)
                    }
                }
            )
            upstream.receive(subscriber: inner)
        }
    }

    // MARK: SubscribeOn
    public struct SubscribeOn<Upstream: Publisher, Context: Scheduler>: Publisher {
        public typealias Output = Upstream.Output
        public typealias Failure = Upstream.Failure

        public let upstream: Upstream
        public let scheduler: Context
        public let options: Context.SchedulerOptions?

        public init(upstream: Upstream, scheduler: Context, options: Context.SchedulerOptions?) {
            self.upstream = upstream
            self.scheduler = scheduler
            self.options = options
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let upstream = self.upstream
            let scheduler = self.scheduler
            let options = self.options
            scheduler.schedule(options: options) {
                upstream.receive(subscriber: subscriber)
            }
        }
    }

    // MARK: SetFailureType & ReplaceError
    public struct SetFailureType<Upstream: Publisher, Failure: Error>: Publisher where Upstream.Failure == Never {
        public typealias Output = Upstream.Output
        public let upstream: Upstream

        public init(upstream: Upstream) {
            self.upstream = upstream
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            let inner = AnySubscriber<Output, Never>(
                receiveSubscription: { subscriber.receive(subscription: $0) },
                receiveValue: { subscriber.receive($0) },
                receiveCompletion: { _ in subscriber.receive(completion: .finished) }
            )
            upstream.receive(subscriber: inner)
        }
    }

    public struct ReplaceError<Upstream: Publisher>: Publisher {
        public typealias Output = Upstream.Output
        public typealias Failure = Never
        public let upstream: Upstream
        public let output: Output

        public init(upstream: Upstream, output: Output) {
            self.upstream = upstream
            self.output = output
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Never {
            let fallback = self.output
            let inner = AnySubscriber<Output, Upstream.Failure>(
                receiveSubscription: { subscriber.receive(subscription: $0) },
                receiveValue: { subscriber.receive($0) },
                receiveCompletion: { completion in
                    switch completion {
                    case .finished:
                        subscriber.receive(completion: .finished)
                    case .failure:
                        _ = subscriber.receive(fallback)
                        subscriber.receive(completion: .finished)
                    }
                }
            )
            upstream.receive(subscriber: inner)
        }
    }
}

// MARK: - Publisher Operator Extensions

public extension Publisher {
    func map<T>(_ transform: @escaping (Output) -> T) -> Publishers.Map<Self, T> {
        Publishers.Map(upstream: self, transform: transform)
    }

    func compactMap<T>(_ transform: @escaping (Output) -> T?) -> Publishers.CompactMap<Self, T> {
        Publishers.CompactMap(upstream: self, transform: transform)
    }

    func flatMap<T, P: Publisher>(
        maxPublishers: Subscribers.Demand = .unlimited,
        _ transform: @escaping (Output) -> P
    ) -> Publishers.FlatMap<P, Self> where T == P.Output, Failure == P.Failure {
        Publishers.FlatMap(upstream: self, maxPublishers: maxPublishers, transform: transform)
    }

    func filter(_ isIncluded: @escaping (Output) -> Bool) -> Publishers.Filter<Self> {
        Publishers.Filter(upstream: self, isIncluded: isIncluded)
    }

    func removeDuplicates(by predicate: @escaping (Output, Output) -> Bool) -> Publishers.RemoveDuplicates<Self> {
        Publishers.RemoveDuplicates(upstream: self, predicate: predicate)
    }

    func dropFirst(_ count: Int = 1) -> Publishers.Drop<Self> {
        Publishers.Drop(upstream: self, count: count)
    }

    func prefix(_ maxLength: Int) -> Publishers.Output<Self> {
        Publishers.Output(upstream: self, maxLength: maxLength)
    }

    func combineLatest<P: Publisher>(
        _ other: P
    ) -> Publishers.CombineLatest<Self, P> where Failure == P.Failure {
        Publishers.CombineLatest(self, other)
    }

    func combineLatest<P: Publisher, T>(
        _ other: P,
        _ transform: @escaping (Output, P.Output) -> T
    ) -> Publishers.Map<Publishers.CombineLatest<Self, P>, T> where Failure == P.Failure {
        Publishers.CombineLatest(self, other).map(transform)
    }

    func merge<P: Publisher>(
        with other: P
    ) -> Publishers.Merge<Self, P> where Output == P.Output, Failure == P.Failure {
        Publishers.Merge(self, other)
    }

    func zip<P: Publisher>(
        _ other: P
    ) -> Publishers.Zip<Self, P> where Failure == P.Failure {
        Publishers.Zip(self, other)
    }

    func zip<P: Publisher, T>(
        _ other: P,
        _ transform: @escaping (Output, P.Output) -> T
    ) -> Publishers.Map<Publishers.Zip<Self, P>, T> where Failure == P.Failure {
        Publishers.Zip(self, other).map(transform)
    }

    func debounce<S: Scheduler>(
        for dueTime: S.SchedulerTimeType.Stride,
        scheduler: S,
        options: S.SchedulerOptions? = nil
    ) -> Publishers.Debounce<Self, S> {
        Publishers.Debounce(upstream: self, dueTime: dueTime, scheduler: scheduler, options: options)
    }

    func delay<S: Scheduler>(
        for interval: S.SchedulerTimeType.Stride,
        tolerance: S.SchedulerTimeType.Stride? = nil,
        scheduler: S,
        options: S.SchedulerOptions? = nil
    ) -> Publishers.Delay<Self, S> {
        Publishers.Delay(
            upstream: self,
            interval: interval,
            tolerance: tolerance ?? scheduler.minimumTolerance,
            scheduler: scheduler,
            options: options
        )
    }

    func receive<S: Scheduler>(
        on scheduler: S,
        options: S.SchedulerOptions? = nil
    ) -> Publishers.ReceiveOn<Self, S> {
        Publishers.ReceiveOn(upstream: self, scheduler: scheduler, options: options)
    }

    func subscribe<S: Scheduler>(
        on scheduler: S,
        options: S.SchedulerOptions? = nil
    ) -> Publishers.SubscribeOn<Self, S> {
        Publishers.SubscribeOn(upstream: self, scheduler: scheduler, options: options)
    }

    func replaceError(with output: Output) -> Publishers.ReplaceError<Self> {
        Publishers.ReplaceError(upstream: self, output: output)
    }
}

public extension Publisher where Output: Equatable {
    func removeDuplicates() -> Publishers.RemoveDuplicates<Self> {
        Publishers.RemoveDuplicates(upstream: self, predicate: ==)
    }
}

public extension Publisher where Failure == Never {
    func setFailureType<E: Error>(to failureType: E.Type) -> Publishers.SetFailureType<Self, E> {
        Publishers.SetFailureType(upstream: self)
    }
}

public protocol ConnectablePublisher: Publisher {
    func connect() -> Cancellable
}

public extension ConnectablePublisher {
    func autoconnect() -> Publishers.Autoconnect<Self> {
        Publishers.Autoconnect(upstream: self)
    }
}

public extension Publishers {
    final class Autoconnect<Upstream: ConnectablePublisher>: Publisher {
        public typealias Output = Upstream.Output
        public typealias Failure = Upstream.Failure
        public let upstream: Upstream
        private var connection: Cancellable?

        public init(upstream: Upstream) {
            self.upstream = upstream
        }

        public func receive<S: Subscriber>(subscriber: S) where S.Input == Output, S.Failure == Failure {
            if connection == nil {
                connection = upstream.connect()
            }
            upstream.receive(subscriber: subscriber)
        }
    }
}

