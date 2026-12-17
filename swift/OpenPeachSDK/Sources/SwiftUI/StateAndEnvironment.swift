import Foundation
import UIKit

// MARK: - ObservableObject & @Published

public final class ObjectWillChangePublisher: @unchecked Sendable {
    private var listeners: [UUID: () -> Void] = [:]

    public init() {}

    @discardableResult
    public func subscribe(_ listener: @escaping () -> Void) -> UUID {
        let token = UUID()
        listeners[token] = listener
        return token
    }

    public func unsubscribe(_ token: UUID) {
        listeners.removeValue(forKey: token)
    }

    public func send() {
        for listener in listeners.values {
            listener()
        }
    }
}

public protocol ObservableObject: AnyObject {
    var objectWillChange: ObjectWillChangePublisher { get }
}

private final class _ObservableObjectPublisherTable: @unchecked Sendable {
    static let shared = _ObservableObjectPublisherTable()
    private var publishers: [ObjectIdentifier: ObjectWillChangePublisher] = [:]

    func publisher(for object: AnyObject) -> ObjectWillChangePublisher {
        let key = ObjectIdentifier(object)
        if let existing = publishers[key] {
            return existing
        }
        let pub = ObjectWillChangePublisher()
        publishers[key] = pub
        return pub
    }
}

public extension ObservableObject {
    var objectWillChange: ObjectWillChangePublisher {
        _ObservableObjectPublisherTable.shared.publisher(for: self)
    }
}

@propertyWrapper
public final class Published<Value>: @unchecked Sendable {
    private var _value: Value
    internal weak var _enclosingPublisher: ObjectWillChangePublisher?

    public init(wrappedValue: Value) {
        self._value = wrappedValue
    }

    public var wrappedValue: Value {
        get { _value }
        set {
            _enclosingPublisher?.send()
            _value = newValue
        }
    }

    public static subscript<EnclosingSelf: ObservableObject>(
        _enclosingInstance instance: EnclosingSelf,
        wrapped wrappedKeyPath: ReferenceWritableKeyPath<EnclosingSelf, Value>,
        storage storageKeyPath: ReferenceWritableKeyPath<EnclosingSelf, Published<Value>>
    ) -> Value {
        get {
            let storage = instance[keyPath: storageKeyPath]
            storage._enclosingPublisher = instance.objectWillChange
            return storage._value
        }
        set {
            let storage = instance[keyPath: storageKeyPath]
            storage._enclosingPublisher = instance.objectWillChange
            instance.objectWillChange.send()
            storage._value = newValue
        }
    }
}

// MARK: - Dynamic Property Binding Hook

internal protocol _OpenPeachDynamicProperty {
    @MainActor
    func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    )
}

@MainActor
internal final class _OpenPeachStateStore {
    private var boxes: [String: AnyObject] = [:]
    private var subscriptions: [String: (publisher: ObjectWillChangePublisher, token: UUID)] = [:]

    func stateBox<Value>(
        forKey key: String,
        initialValue: @autoclosure () -> Value,
        onInvalidate: @escaping @MainActor () -> Void
    ) -> _StateBox<Value> {
        if let existing = boxes[key] as? _StateBox<Value> {
            existing.onInvalidate = onInvalidate
            return existing
        }
        let created = _StateBox(value: initialValue(), onInvalidate: onInvalidate)
        boxes[key] = created
        return created
    }

    func stateObject<ObjectType: ObservableObject>(
        forKey key: String,
        factory: () -> ObjectType,
        onInvalidate: @escaping @MainActor () -> Void
    ) -> ObjectType {
        let obj: ObjectType
        if let existing = boxes[key] as? ObjectType {
            obj = existing
        } else {
            obj = factory()
            boxes[key] = obj
        }
        observe(object: obj, key: key, onInvalidate: onInvalidate)
        return obj
    }

    func observe<ObjectType: ObservableObject>(
        object: ObjectType,
        key: String,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        if let prev = subscriptions[key] {
            prev.publisher.unsubscribe(prev.token)
        }
        let pub = object.objectWillChange
        let token = pub.subscribe {
            MainActor.assumeIsolated {
                onInvalidate()
            }
        }
        subscriptions[key] = (pub, token)
    }

    func clear() {
        for (_, sub) in subscriptions {
            sub.publisher.unsubscribe(sub.token)
        }
        subscriptions.removeAll()
        boxes.removeAll()
    }
}

// MARK: - @State

internal final class _StateBox<Value>: @unchecked Sendable {
    var value: Value
    var onInvalidate: (@MainActor () -> Void)?

    init(value: Value, onInvalidate: (@MainActor () -> Void)? = nil) {
        self.value = value
        self.onInvalidate = onInvalidate
    }
}

internal final class _StateStorageRef<Value>: @unchecked Sendable {
    var box: _StateBox<Value>
    init(initialValue: Value) {
        self.box = _StateBox(value: initialValue)
    }
}

@propertyWrapper
public struct _OpenPeachState<Value>: _OpenPeachDynamicProperty {
    private let _ref: _StateStorageRef<Value>

    public init(wrappedValue value: Value) {
        self._ref = _StateStorageRef(initialValue: value)
    }

    public init(initialValue value: Value) {
        self._ref = _StateStorageRef(initialValue: value)
    }

    public var wrappedValue: Value {
        get { _ref.box.value }
        nonmutating set {
            _ref.box.value = newValue
            if let invalidate = _ref.box.onInvalidate {
                MainActor.assumeIsolated {
                    invalidate()
                }
            }
        }
    }

    public var projectedValue: Binding<Value> {
        let ref = _ref
        return Binding(
            get: { ref.box.value },
            set: { newValue in
                ref.box.value = newValue
                if let invalidate = ref.box.onInvalidate {
                    MainActor.assumeIsolated {
                        invalidate()
                    }
                }
            }
        )
    }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        _ = environment
        _ref.box = store.stateBox(forKey: key, initialValue: _ref.box.value, onInvalidate: onInvalidate)
    }
}

public typealias State<Value> = _OpenPeachState<Value>

// MARK: - @Binding

@propertyWrapper
public struct Binding<Value> {
    private let getter: () -> Value
    private let setter: (Value) -> Void

    public init(get: @escaping () -> Value, set: @escaping (Value) -> Void, _op: _OpenPeachInitTag = .init()) {
        _ = _op
        self.getter = get
        self.setter = set
    }

    public static func constant(_ value: Value) -> Binding<Value> {
        Binding(get: { value }, set: { _ in })
    }

    public var wrappedValue: Value {
        get { getter() }
        nonmutating set { setter(newValue) }
    }

    public var projectedValue: Binding<Value> { self }
}

// MARK: - @ObservedObject

@propertyWrapper
public struct ObservedObject<ObjectType: ObservableObject>: _OpenPeachDynamicProperty {
    @dynamicMemberLookup
    public struct Wrapper {
        private let object: ObjectType
        init(_ object: ObjectType) { self.object = object }

        public subscript<Subject>(
            dynamicMember keyPath: ReferenceWritableKeyPath<ObjectType, Subject>
        ) -> Binding<Subject> {
            Binding(
                get: { object[keyPath: keyPath] },
                set: { object[keyPath: keyPath] = $0 }
            )
        }
    }

    public var wrappedValue: ObjectType

    public init(wrappedValue: ObjectType) {
        self.wrappedValue = wrappedValue
    }

    public var projectedValue: Wrapper { Wrapper(wrappedValue) }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        _ = environment
        store.observe(object: wrappedValue, key: key, onInvalidate: onInvalidate)
    }
}

// MARK: - @StateObject

internal final class _StateObjectStorageRef<ObjectType: ObservableObject>: @unchecked Sendable {
    var instance: ObjectType?
    let factory: () -> ObjectType

    init(factory: @escaping () -> ObjectType) {
        self.factory = factory
    }

    func getOrCreate() -> ObjectType {
        if let instance { return instance }
        let created = factory()
        self.instance = created
        return created
    }
}

@propertyWrapper
public struct StateObject<ObjectType: ObservableObject>: _OpenPeachDynamicProperty {
    private let _ref: _StateObjectStorageRef<ObjectType>

    public init(wrappedValue thunk: @autoclosure @escaping () -> ObjectType) {
        self._ref = _StateObjectStorageRef(factory: thunk)
    }

    public var wrappedValue: ObjectType {
        _ref.getOrCreate()
    }

    public var projectedValue: ObservedObject<ObjectType>.Wrapper {
        ObservedObject.Wrapper(wrappedValue)
    }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        _ = environment
        _ref.instance = store.stateObject(
            forKey: key,
            factory: _ref.factory,
            onInvalidate: onInvalidate
        )
    }
}

// MARK: - Environment

public protocol EnvironmentKey {
    associatedtype Value
    static var defaultValue: Self.Value { get }
}

public enum ColorScheme: String, Equatable, Hashable, Sendable {
    case light
    case dark
}

public struct DismissAction: @unchecked Sendable {
    private let action: () -> Void

    public init(_ action: @escaping () -> Void = {}) {
        self.action = action
    }

    public func callAsFunction() {
        action()
    }
}

private struct ColorSchemeKey: EnvironmentKey {
    static let defaultValue: ColorScheme = .light
}

private struct DismissKey: EnvironmentKey {
    static let defaultValue: DismissAction = DismissAction()
}

private struct IsEnabledKey: EnvironmentKey {
    static let defaultValue: Bool = true
}

public struct EnvironmentValues {
    private var storage: [ObjectIdentifier: Any] = [:]

    public init() {}

    public subscript<K: EnvironmentKey>(key: K.Type) -> K.Value {
        get { (storage[ObjectIdentifier(key)] as? K.Value) ?? K.defaultValue }
        set { storage[ObjectIdentifier(key)] = newValue }
    }

    public var colorScheme: ColorScheme {
        get { self[ColorSchemeKey.self] }
        set { self[ColorSchemeKey.self] = newValue }
    }

    public var dismiss: DismissAction {
        get { self[DismissKey.self] }
        set { self[DismissKey.self] = newValue }
    }

    public var isEnabled: Bool {
        get { self[IsEnabledKey.self] }
        set { self[IsEnabledKey.self] = newValue }
    }
}

internal final class _EnvironmentBox<Value>: @unchecked Sendable {
    var value: Value
    init(_ value: Value) { self.value = value }
}

@propertyWrapper
public struct Environment<Value>: _OpenPeachDynamicProperty {
    private let keyPath: KeyPath<EnvironmentValues, Value>
    private let _box: _EnvironmentBox<Value>

    public init(_ keyPath: KeyPath<EnvironmentValues, Value>) {
        self.keyPath = keyPath
        self._box = _EnvironmentBox(EnvironmentValues()[keyPath: keyPath])
    }

    public var wrappedValue: Value {
        _box.value
    }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        _ = store
        _ = key
        _ = onInvalidate
        _box.value = environment[keyPath: keyPath]
    }
}
