import CoreGraphics
import Foundation
import OpenPeachFoundation
import UIKit

// MARK: - Error Type

/// Structured error surfaced by ExpoModulesCore dispatch, argument conversion, and Promise rejection.
public struct ExpoModuleError: Error, Equatable, Sendable, CustomStringConvertible {
    public let code: String
    public let message: String

    public init(code: String = "ERR_EXPO_MODULE", message: String) {
        self.code = code
        self.message = message
    }

    public var description: String {
        "\(code): \(message)"
    }
}

// MARK: - Enumerable Protocol

public protocol Enumerable: RawRepresentable {}

// MARK: - Argument Conversion

private func _tryConvertEnumerable<T>(_ value: Any, to type: T.Type) -> T? {
    func open<E: Enumerable>(_ enumType: E.Type) -> T? {
        if let raw = value as? E.RawValue, let parsed = E(rawValue: raw) {
            return parsed as? T
        }
        return nil
    }
    if let enumType = type as? any Enumerable.Type {
        return open(enumType)
    }
    return nil
}

internal protocol _ExpoOptionalProtocol {
    static var _expoNilValue: Self { get }
    static func _expoConvertWrapped(_ value: Any, name: String) throws -> Self
}

extension Optional: _ExpoOptionalProtocol {
    internal static var _expoNilValue: Optional<Wrapped> { .none }

    internal static func _expoConvertWrapped(_ value: Any, name: String) throws -> Optional<Wrapped> {
        let converted: Wrapped = try _convertExpoArgument(value, to: Wrapped.self, name: name)
        return .some(converted)
    }
}

internal func _convertExpoArgument<T>(_ value: Any?, to type: T.Type, name: String) throws -> T {
    if let value {
        if let direct = value as? T {
            return direct
        }
        if let convertedEnum = _tryConvertEnumerable(value, to: type) {
            return convertedEnum
        }
        if type == Double.self, let intVal = value as? Int {
            return Double(intVal) as! T
        }
        if type == CGFloat.self {
            if let doubleVal = value as? Double {
                return CGFloat(doubleVal) as! T
            }
            if let intVal = value as? Int {
                return CGFloat(intVal) as! T
            }
        }
        if type == Float.self {
            if let doubleVal = value as? Double {
                return Float(doubleVal) as! T
            }
            if let intVal = value as? Int {
                return Float(intVal) as! T
            }
        }
        if let optType = type as? any _ExpoOptionalProtocol.Type {
            if value is NSNull {
                return optType._expoNilValue as! T
            }
            return try optType._expoConvertWrapped(value, name: name) as! T
        }
        throw ExpoModuleError(
            code: "ERR_INVALID_ARGUMENT",
            message: "Invalid argument type for \(name): expected \(T.self), got \(Swift.type(of: value))"
        )
    }

    if let optType = type as? any _ExpoOptionalProtocol.Type {
        return optType._expoNilValue as! T
    }
    throw ExpoModuleError(
        code: "ERR_MISSING_ARGUMENT",
        message: "Missing required argument for \(name): expected \(T.self)"
    )
}

// MARK: - Promise

/// Promise handle passed to Promise-based `AsyncFunction` bodies and used by `ModuleRegistry`
/// to capture async resolution or rejection.
public final class Promise: @unchecked Sendable {
    public enum State {
        case pending
        case resolved(Any?)
        case rejected(code: String, description: String)
    }

    public private(set) var state: State = .pending
    private var onResolve: ((Any?) -> Void)?
    private var onReject: ((String, String) -> Void)?

    public init(
        resolver: ((Any?) -> Void)? = nil,
        rejecter: ((String, String) -> Void)? = nil
    ) {
        self.onResolve = resolver
        self.onReject = rejecter
    }

    public var isSettled: Bool {
        if case .pending = state { return false }
        return true
    }

    public func resolve(_ value: Any? = nil) {
        guard !isSettled else { return }
        state = .resolved(value)
        let cb = onResolve
        onResolve = nil
        onReject = nil
        cb?(value)
    }

    public func reject(_ code: String, _ description: String) {
        guard !isSettled else { return }
        state = .rejected(code: code, description: description)
        let cb = onReject
        onResolve = nil
        onReject = nil
        cb?(code, description)
    }

    public func reject(_ error: Error) {
        if let expoError = error as? ExpoModuleError {
            reject(expoError.code, expoError.message)
        } else {
            reject("ERR_UNEXPECTED", String(describing: error))
        }
    }
}

// MARK: - ModuleDefinition DSL Components

public protocol AnyDefinitionComponent {}

public struct Name: AnyDefinitionComponent {
    public let name: String

    public init(_ name: String) {
        self.name = name
    }
}

public struct Constants: AnyDefinitionComponent {
    public let provider: @MainActor () -> [String: Any]

    public init(_ constants: [String: Any]) {
        nonisolated(unsafe) let captured = constants
        self.provider = { captured }
    }

    public init(_ body: @escaping @MainActor () -> [String: Any]) {
        self.provider = body
    }
}

public struct Events: AnyDefinitionComponent {
    public let names: [String]

    public init(_ names: String...) {
        self.names = names
    }

    public init(_ names: [String]) {
        self.names = names
    }
}

public struct OnCreate: AnyDefinitionComponent {
    public let body: @MainActor () -> Void

    public init(_ body: @escaping @MainActor () -> Void) {
        self.body = body
    }
}

public struct OnDestroy: AnyDefinitionComponent {
    public let body: @MainActor () -> Void

    public init(_ body: @escaping @MainActor () -> Void) {
        self.body = body
    }
}

public struct Enum<T: Enumerable>: AnyDefinitionComponent {
    public let type: T.Type

    public init(_ type: T.Type) {
        self.type = type
    }
}

public struct Function: AnyDefinitionComponent {
    public let name: String
    public let body: @MainActor ([Any]) throws -> Any?

    public init(_ name: String, _ body: @escaping @MainActor () throws -> Any?) {
        self.name = name
        self.body = { _ in try body() }
    }

    public init<A>(_ name: String, _ body: @escaping @MainActor (A) throws -> Any?) {
        self.name = name
        self.body = { args in
            let a: A = try _convertExpoArgument(args.count > 0 ? args[0] : nil, to: A.self, name: "\(name)[0]")
            return try body(a)
        }
    }

    public init<A, B>(_ name: String, _ body: @escaping @MainActor (A, B) throws -> Any?) {
        self.name = name
        self.body = { args in
            let a: A = try _convertExpoArgument(args.count > 0 ? args[0] : nil, to: A.self, name: "\(name)[0]")
            let b: B = try _convertExpoArgument(args.count > 1 ? args[1] : nil, to: B.self, name: "\(name)[1]")
            return try body(a, b)
        }
    }

    public init<A, B, C>(_ name: String, _ body: @escaping @MainActor (A, B, C) throws -> Any?) {
        self.name = name
        self.body = { args in
            let a: A = try _convertExpoArgument(args.count > 0 ? args[0] : nil, to: A.self, name: "\(name)[0]")
            let b: B = try _convertExpoArgument(args.count > 1 ? args[1] : nil, to: B.self, name: "\(name)[1]")
            let c: C = try _convertExpoArgument(args.count > 2 ? args[2] : nil, to: C.self, name: "\(name)[2]")
            return try body(a, b, c)
        }
    }
}

public struct AsyncFunction: AnyDefinitionComponent {
    public let name: String
    internal let executor: @MainActor ([Any], Promise) async -> Void

    // Swift async/throws overloads

    public init(_ name: String, _ body: @escaping @MainActor () async throws -> Any?) {
        self.name = name
        self.executor = { _, promise in
            do {
                let result = try await body()
                promise.resolve(result)
            } catch {
                promise.reject(error)
            }
        }
    }

    public init<A>(_ name: String, _ body: @escaping @MainActor (A) async throws -> Any?) {
        self.name = name
        self.executor = { args, promise in
            do {
                let a: A = try _convertExpoArgument(args.count > 0 ? args[0] : nil, to: A.self, name: "\(name)[0]")
                let result = try await body(a)
                promise.resolve(result)
            } catch {
                promise.reject(error)
            }
        }
    }

    public init<A, B>(_ name: String, _ body: @escaping @MainActor (A, B) async throws -> Any?) {
        self.name = name
        self.executor = { args, promise in
            do {
                let a: A = try _convertExpoArgument(args.count > 0 ? args[0] : nil, to: A.self, name: "\(name)[0]")
                let b: B = try _convertExpoArgument(args.count > 1 ? args[1] : nil, to: B.self, name: "\(name)[1]")
                let result = try await body(a, b)
                promise.resolve(result)
            } catch {
                promise.reject(error)
            }
        }
    }

    public init<A, B, C>(_ name: String, _ body: @escaping @MainActor (A, B, C) async throws -> Any?) {
        self.name = name
        self.executor = { args, promise in
            do {
                let a: A = try _convertExpoArgument(args.count > 0 ? args[0] : nil, to: A.self, name: "\(name)[0]")
                let b: B = try _convertExpoArgument(args.count > 1 ? args[1] : nil, to: B.self, name: "\(name)[1]")
                let c: C = try _convertExpoArgument(args.count > 2 ? args[2] : nil, to: C.self, name: "\(name)[2]")
                let result = try await body(a, b, c)
                promise.resolve(result)
            } catch {
                promise.reject(error)
            }
        }
    }

    // Explicit Promise-taking overloads

    public init(_ name: String, _ body: @escaping @MainActor (Promise) -> Void) {
        self.name = name
        self.executor = { _, promise in
            body(promise)
        }
    }

    public init<A>(_ name: String, _ body: @escaping @MainActor (A, Promise) -> Void) {
        self.name = name
        self.executor = { args, promise in
            do {
                let a: A = try _convertExpoArgument(args.count > 0 ? args[0] : nil, to: A.self, name: "\(name)[0]")
                body(a, promise)
            } catch {
                promise.reject(error)
            }
        }
    }

    public init<A, B>(_ name: String, _ body: @escaping @MainActor (A, B, Promise) -> Void) {
        self.name = name
        self.executor = { args, promise in
            do {
                let a: A = try _convertExpoArgument(args.count > 0 ? args[0] : nil, to: A.self, name: "\(name)[0]")
                let b: B = try _convertExpoArgument(args.count > 1 ? args[1] : nil, to: B.self, name: "\(name)[1]")
                body(a, b, promise)
            } catch {
                promise.reject(error)
            }
        }
    }

    @MainActor
    public func call(args: [Any], promise: Promise) async {
        await executor(args, promise)
    }
}

// MARK: - ExpoView, Prop & View Definition

/// Base view class for Expo native views, backed directly by `UIKit.UIView`.
@MainActor
open class ExpoView: UIView {
    public weak var appContext: AppContext?

    public required init(appContext: AppContext? = nil) {
        self.appContext = appContext
        super.init(frame: .zero)
    }

    public override init(frame: CGRect) {
        self.appContext = nil
        super.init(frame: frame)
    }
}

public protocol AnyViewPropComponent {
    var name: String { get }
    @MainActor func apply(to view: UIView, value: Any?) throws
}

public struct Prop<ViewType: UIView, PropType>: AnyViewPropComponent, AnyDefinitionComponent {
    public let name: String
    private let setter: @MainActor (ViewType, PropType) -> Void

    public init(_ name: String, _ setter: @escaping @MainActor (ViewType, PropType) -> Void) {
        self.name = name
        self.setter = setter
    }

    @MainActor
    public func apply(to view: UIView, value: Any?) throws {
        guard let typedView = view as? ViewType else {
            throw ExpoModuleError(
                code: "ERR_VIEW_TYPE_MISMATCH",
                message: "Expected view of type \(ViewType.self) for prop '\(name)', got \(type(of: view))"
            )
        }
        let converted: PropType = try _convertExpoArgument(value, to: PropType.self, name: "prop '\(name)'")
        setter(typedView, converted)
    }
}

@resultBuilder
public struct ViewDefinitionBuilder {
    public static func buildBlock(_ components: AnyDefinitionComponent...) -> [AnyDefinitionComponent] {
        components
    }

    public static func buildOptional(_ component: [AnyDefinitionComponent]?) -> [AnyDefinitionComponent] {
        component ?? []
    }

    public static func buildEither(first component: [AnyDefinitionComponent]) -> [AnyDefinitionComponent] {
        component
    }

    public static func buildEither(second component: [AnyDefinitionComponent]) -> [AnyDefinitionComponent] {
        component
    }

    public static func buildArray(_ components: [[AnyDefinitionComponent]]) -> [AnyDefinitionComponent] {
        components.flatMap { $0 }
    }
}

public struct ViewDefinition: AnyDefinitionComponent {
    public let viewType: UIView.Type
    public let factory: @MainActor (AppContext?) -> UIView
    public let props: [String: AnyViewPropComponent]
    public let events: [String]

    public init(
        viewType: UIView.Type,
        factory: @escaping @MainActor (AppContext?) -> UIView,
        props: [String: AnyViewPropComponent],
        events: [String]
    ) {
        self.viewType = viewType
        self.factory = factory
        self.props = props
        self.events = events
    }
}

public func View<ViewType: ExpoView>(
    _ viewType: ViewType.Type,
    @ViewDefinitionBuilder _ builder: () -> [AnyDefinitionComponent] = { [] }
) -> ViewDefinition {
    let components = builder()
    var propMap: [String: AnyViewPropComponent] = [:]
    var eventNames: [String] = []
    for component in components {
        if let prop = component as? AnyViewPropComponent {
            propMap[prop.name] = prop
        } else if let events = component as? Events {
            eventNames.append(contentsOf: events.names)
        }
    }
    return ViewDefinition(
        viewType: viewType,
        factory: { appContext in ViewType(appContext: appContext) },
        props: propMap,
        events: eventNames
    )
}

public func View<ViewType: UIView>(
    _ viewType: ViewType.Type,
    factory: @escaping @MainActor () -> ViewType,
    @ViewDefinitionBuilder _ builder: () -> [AnyDefinitionComponent] = { [] }
) -> ViewDefinition {
    let components = builder()
    var propMap: [String: AnyViewPropComponent] = [:]
    var eventNames: [String] = []
    for component in components {
        if let prop = component as? AnyViewPropComponent {
            propMap[prop.name] = prop
        } else if let events = component as? Events {
            eventNames.append(contentsOf: events.names)
        }
    }
    return ViewDefinition(
        viewType: viewType,
        factory: { _ in factory() },
        props: propMap,
        events: eventNames
    )
}

// MARK: - ModuleDefinition & Builder

public struct ModuleDefinition {
    public let name: String
    public let components: [AnyDefinitionComponent]

    public let functions: [String: Function]
    public let asyncFunctions: [String: AsyncFunction]
    public let constantsProviders: [@MainActor () -> [String: Any]]
    public let eventNames: [String]
    public let onCreateHooks: [@MainActor () -> Void]
    public let onDestroyHooks: [@MainActor () -> Void]
    public let viewDefinition: ViewDefinition?

    public init(name: String, components: [AnyDefinitionComponent] = []) {
        self.name = name
        self.components = components

        var funcs: [String: Function] = [:]
        var asyncFuncs: [String: AsyncFunction] = [:]
        var constProviders: [@MainActor () -> [String: Any]] = []
        var events: [String] = []
        var onCreates: [@MainActor () -> Void] = []
        var onDestroys: [@MainActor () -> Void] = []
        var viewDef: ViewDefinition? = nil

        for component in components {
            switch component {
            case let fn as Function:
                funcs[fn.name] = fn
            case let afn as AsyncFunction:
                asyncFuncs[afn.name] = afn
            case let c as Constants:
                constProviders.append(c.provider)
            case let e as Events:
                events.append(contentsOf: e.names)
            case let onCreate as OnCreate:
                onCreates.append(onCreate.body)
            case let onDestroy as OnDestroy:
                onDestroys.append(onDestroy.body)
            case let vd as ViewDefinition:
                viewDef = vd
            default:
                break
            }
        }

        self.functions = funcs
        self.asyncFunctions = asyncFuncs
        self.constantsProviders = constProviders
        self.eventNames = events
        self.onCreateHooks = onCreates
        self.onDestroyHooks = onDestroys
        self.viewDefinition = viewDef
    }

    @MainActor
    public func evaluateConstants() -> [String: Any] {
        var merged: [String: Any] = [:]
        for provider in constantsProviders {
            for (k, v) in provider() {
                merged[k] = v
            }
        }
        return merged
    }
}

@resultBuilder
public struct ModuleDefinitionBuilder {
    public static func buildBlock(_ components: AnyDefinitionComponent...) -> [AnyDefinitionComponent] {
        components
    }

    public static func buildOptional(_ component: [AnyDefinitionComponent]?) -> [AnyDefinitionComponent] {
        component ?? []
    }

    public static func buildEither(first component: [AnyDefinitionComponent]) -> [AnyDefinitionComponent] {
        component
    }

    public static func buildEither(second component: [AnyDefinitionComponent]) -> [AnyDefinitionComponent] {
        component
    }

    public static func buildArray(_ components: [[AnyDefinitionComponent]]) -> [AnyDefinitionComponent] {
        components.flatMap { $0 }
    }
}

// MARK: - Base Module Class

@MainActor
open class Module {
    public weak var appContext: AppContext?
    internal var _registeredName: String?

    public required init() {}

    public required init(appContext: AppContext) {
        self.appContext = appContext
    }

    open func definition() -> ModuleDefinition {
        let typeName = String(describing: type(of: self))
        let stripped = typeName.hasSuffix("Module")
            ? String(typeName.dropLast("Module".count))
            : typeName
        let expoName = stripped.hasPrefix("Expo") ? stripped : "Expo\(stripped)"
        return ExpoModulesCore.ModuleDefinition(name: expoName, components: [Name(expoName)])
    }

    public func ModuleDefinition(
        @ModuleDefinitionBuilder _ builder: () -> [AnyDefinitionComponent]
    ) -> ModuleDefinition {
        let components = builder()
        let explicitName = components.compactMap { $0 as? Name }.first?.name
        let fallbackName = String(describing: type(of: self))
        return ExpoModulesCore.ModuleDefinition(
            name: explicitName ?? fallbackName,
            components: components
        )
    }

    /// Emits a named event through the owning `AppContext` and `ModuleRegistry`.
    @discardableResult
    public func sendEvent(_ name: String, _ body: [String: Any] = [:]) -> Bool {
        guard let registry = appContext?.moduleRegistry else {
            return false
        }
        let moduleName = _registeredName ?? definition().name
        return registry.dispatchEvent(moduleName: moduleName, eventName: name, body: body)
    }
}

// MARK: - AppContext

@MainActor
public final class AppContext {
    public let moduleRegistry: ModuleRegistry

    public init() {
        self.moduleRegistry = ModuleRegistry()
        self.moduleRegistry.appContext = self
    }

    public init(moduleRegistry: ModuleRegistry) {
        self.moduleRegistry = moduleRegistry
        self.moduleRegistry.appContext = self
    }

    public func module(named name: String) -> Module? {
        moduleRegistry.module(named: name)
    }

    public func dispose() {
        moduleRegistry.dispose()
    }
}

// MARK: - ModuleRegistry

/// Central runtime registry for Expo modules, view instances, object identity handles,
/// event/callback dispatch, and explicit disposal.
@MainActor
public final class ModuleRegistry {
    public typealias EventListener = @MainActor (_ body: [String: Any]) -> Void

    private struct RegisteredModuleEntry {
        let name: String
        let objectId: UInt32
        let module: Module
        let definition: ModuleDefinition
        var isDisposed: Bool = false
    }

    private struct ListenerEntry {
        let token: UInt32
        let moduleName: String
        let eventName: String
        let listener: EventListener
    }

    public weak var appContext: AppContext?

    private var nextHandleId: UInt32 = 1
    private var nextListenerToken: UInt32 = 1

    private var entriesByName: [String: RegisteredModuleEntry] = [:]
    private var nameByObjectId: [UInt32: String] = [:]
    private var objectIdByIdentity: [ObjectIdentifier: UInt32] = [:]

    private var viewsById: [UInt32: (moduleName: String, view: UIView)] = [:]
    private var viewIdByIdentity: [ObjectIdentifier: UInt32] = [:]

    private var trackedObjectsById: [UInt32: AnyObject] = [:]
    private var trackedIdByIdentity: [ObjectIdentifier: UInt32] = [:]

    private var listeners: [ListenerEntry] = []
    public private(set) var isDisposed: Bool = false

    public init(appContext: AppContext? = nil) {
        self.appContext = appContext
    }

    private func allocateHandleId() -> UInt32 {
        let id = nextHandleId
        nextHandleId &+= 1
        if nextHandleId == 0 { nextHandleId = 1 }
        return id
    }

    // MARK: Registration & Lookup

    /// Registers a module instance, assigns a stable `UInt32` object handle, and invokes `OnCreate`.
    @discardableResult
    public func register(_ module: Module) -> UInt32 {
        isDisposed = false
        let def = module.definition()
        let name = def.name

        if let existing = entriesByName[name] {
            if existing.module === module && !existing.isDisposed {
                return existing.objectId
            }
            unregister(moduleName: name)
        }

        let handleId = allocateHandleId()
        module.appContext = appContext
        module._registeredName = name

        let entry = RegisteredModuleEntry(
            name: name,
            objectId: handleId,
            module: module,
            definition: def,
            isDisposed: false
        )
        entriesByName[name] = entry
        nameByObjectId[handleId] = name
        objectIdByIdentity[ObjectIdentifier(module)] = handleId

        for hook in def.onCreateHooks {
            hook()
        }
        return handleId
    }

    /// Instantiates and registers a module type.
    @discardableResult
    public func register<M: Module>(_ moduleType: M.Type) -> UInt32 {
        let instance: M
        if let appContext {
            instance = M(appContext: appContext)
        } else {
            instance = M()
        }
        return register(instance)
    }

    public func hasModule(named name: String) -> Bool {
        guard let entry = entriesByName[name] else { return false }
        return !entry.isDisposed
    }

    public var registeredModuleNames: [String] {
        entriesByName.values.filter { !$0.isDisposed }.map(\.name).sorted()
    }

    public func module(named name: String) -> Module? {
        guard let entry = entriesByName[name], !entry.isDisposed else { return nil }
        return entry.module
    }

    public func module(forObjectId id: UInt32) -> Module? {
        guard let name = nameByObjectId[id] else { return nil }
        return module(named: name)
    }

    public func objectId(for module: Module) -> UInt32? {
        objectIdByIdentity[ObjectIdentifier(module)]
    }

    public func definition(for name: String) -> ModuleDefinition? {
        guard let entry = entriesByName[name], !entry.isDisposed else { return nil }
        return entry.definition
    }

    // MARK: Constants

    public func constants(for moduleName: String) throws -> [String: Any] {
        let entry = try activeEntry(for: moduleName)
        return entry.definition.evaluateConstants()
    }

    // MARK: Sync & Async Function Dispatch

    @discardableResult
    public func callFunction(
        _ moduleName: String,
        method: String,
        args: [Any] = []
    ) throws -> Any? {
        let entry = try activeEntry(for: moduleName)
        guard let fn = entry.definition.functions[method] else {
            throw ExpoModuleError(
                code: "ERR_FUNCTION_NOT_FOUND",
                message: "Function '\(method)' not found on module '\(moduleName)'"
            )
        }
        return try fn.body(args)
    }

    /// Calls an `AsyncFunction` with a caller-provided `Promise`.
    public func callAsyncFunction(
        _ moduleName: String,
        method: String,
        args: [Any] = [],
        promise: Promise
    ) async {
        let entry: RegisteredModuleEntry
        do {
            entry = try activeEntry(for: moduleName)
        } catch {
            promise.reject(error)
            return
        }
        guard let fn = entry.definition.asyncFunctions[method] else {
            promise.reject(
                "ERR_FUNCTION_NOT_FOUND",
                "AsyncFunction '\(method)' not found on module '\(moduleName)'"
            )
            return
        }
        await fn.call(args: args, promise: promise)
    }

    /// Calls an `AsyncFunction` and returns the resolved value or throws `ExpoModuleError`.
    @discardableResult
    public func callAsyncFunction(
        _ moduleName: String,
        method: String,
        args: [Any] = []
    ) async throws -> Any? {
        let promise = Promise()
        await callAsyncFunction(moduleName, method: method, args: args, promise: promise)
        switch promise.state {
        case .resolved(let value):
            return value
        case .rejected(let code, let description):
            throw ExpoModuleError(code: code, message: description)
        case .pending:
            throw ExpoModuleError(
                code: "ERR_PROMISE_UNSETTLED",
                message: "AsyncFunction '\(method)' on '\(moduleName)' did not settle its promise"
            )
        }
    }

    // MARK: Events & Callbacks

    @discardableResult
    public func addEventListener(
        moduleName: String,
        eventName: String,
        listener: @escaping EventListener
    ) -> UInt32 {
        let token = nextListenerToken
        nextListenerToken &+= 1
        if nextListenerToken == 0 { nextListenerToken = 1 }
        listeners.append(ListenerEntry(
            token: token,
            moduleName: moduleName,
            eventName: eventName,
            listener: listener
        ))
        return token
    }

    public func removeEventListener(token: UInt32) {
        listeners.removeAll { $0.token == token }
    }

    @discardableResult
    public func dispatchEvent(
        moduleName: String,
        eventName: String,
        body: [String: Any] = [:]
    ) -> Bool {
        guard let entry = entriesByName[moduleName], !entry.isDisposed else {
            return false
        }
        let declared = entry.definition.eventNames
        let viewEvents = entry.definition.viewDefinition?.events ?? []
        guard declared.contains(eventName) || viewEvents.contains(eventName) else {
            return false
        }
        let matching = listeners.filter {
            $0.moduleName == moduleName && $0.eventName == eventName
        }
        for item in matching {
            item.listener(body)
        }
        return true
    }

    // MARK: View Creation & Props

    /// Creates and tracks a `UIView` / `ExpoView` declared by the module's `View(...)` definition.
    @discardableResult
    public func createView(moduleName: String) throws -> (id: UInt32, view: UIView) {
        let entry = try activeEntry(for: moduleName)
        guard let viewDef = entry.definition.viewDefinition else {
            throw ExpoModuleError(
                code: "ERR_VIEW_NOT_FOUND",
                message: "Module '\(moduleName)' does not define a View"
            )
        }
        let view = viewDef.factory(appContext)
        let id = allocateHandleId()
        viewsById[id] = (moduleName: moduleName, view: view)
        viewIdByIdentity[ObjectIdentifier(view)] = id
        return (id, view)
    }

    public func view(forId id: UInt32) -> UIView? {
        viewsById[id]?.view
    }

    public func viewId(for view: UIView) -> UInt32? {
        viewIdByIdentity[ObjectIdentifier(view)]
    }

    public func setViewProp(
        moduleName: String,
        view: UIView,
        propName: String,
        value: Any?
    ) throws {
        let entry = try activeEntry(for: moduleName)
        guard let viewDef = entry.definition.viewDefinition else {
            throw ExpoModuleError(
                code: "ERR_VIEW_NOT_FOUND",
                message: "Module '\(moduleName)' does not define a View"
            )
        }
        guard let prop = viewDef.props[propName] else {
            throw ExpoModuleError(
                code: "ERR_PROP_NOT_FOUND",
                message: "Prop '\(propName)' not found on view for module '\(moduleName)'"
            )
        }
        try prop.apply(to: view, value: value)
    }

    public func setViewProp(viewId: UInt32, propName: String, value: Any?) throws {
        guard let record = viewsById[viewId] else {
            throw ExpoModuleError(
                code: "ERR_VIEW_DISPOSED",
                message: "View handle \(viewId) is not registered or was destroyed"
            )
        }
        try setViewProp(moduleName: record.moduleName, view: record.view, propName: propName, value: value)
    }

    public func destroyView(id: UInt32) {
        guard let removed = viewsById.removeValue(forKey: id) else { return }
        viewIdByIdentity.removeValue(forKey: ObjectIdentifier(removed.view))
        removed.view.removeFromSuperview()
    }

    // MARK: Generic Object Identity Tracking

    /// Tracks an arbitrary reference-type native object with a stable `UInt32` handle.
    /// Tracking the same instance twice returns the same handle.
    @discardableResult
    public func trackObject(_ object: AnyObject) -> UInt32 {
        let identity = ObjectIdentifier(object)
        if let existing = trackedIdByIdentity[identity] {
            return existing
        }
        let id = allocateHandleId()
        trackedObjectsById[id] = object
        trackedIdByIdentity[identity] = id
        return id
    }

    public func object(forId id: UInt32) -> AnyObject? {
        trackedObjectsById[id]
    }

    public func objectId(for object: AnyObject) -> UInt32? {
        trackedIdByIdentity[ObjectIdentifier(object)]
    }

    public func releaseObject(id: UInt32) {
        guard let removed = trackedObjectsById.removeValue(forKey: id) else { return }
        trackedIdByIdentity.removeValue(forKey: ObjectIdentifier(removed))
    }

    // MARK: Explicit Disposal

    /// Unregisters a single module, running its `OnDestroy` hooks, detaching views and listeners.
    public func unregister(moduleName: String) {
        guard var entry = entriesByName[moduleName] else { return }
        guard !entry.isDisposed else {
            entriesByName.removeValue(forKey: moduleName)
            return
        }

        entry.isDisposed = true
        entriesByName[moduleName] = entry

        for hook in entry.definition.onDestroyHooks {
            hook()
        }

        entry.module.appContext = nil
        entry.module._registeredName = nil

        entriesByName.removeValue(forKey: moduleName)
        nameByObjectId.removeValue(forKey: entry.objectId)
        objectIdByIdentity.removeValue(forKey: ObjectIdentifier(entry.module))
        listeners.removeAll { $0.moduleName == moduleName }

        let viewIdsToRemove = viewsById.compactMap { id, rec in
            rec.moduleName == moduleName ? id : nil
        }
        for vid in viewIdsToRemove {
            destroyView(id: vid)
        }
    }

    /// Explicitly disposes all registered modules, views, listeners, and tracked objects.
    /// Idempotent: calling `dispose()` multiple times only runs `OnDestroy` hooks once.
    public func dispose() {
        let names = Array(entriesByName.keys).sorted()
        for name in names {
            unregister(moduleName: name)
        }
        for vid in Array(viewsById.keys) {
            destroyView(id: vid)
        }
        trackedObjectsById.removeAll()
        trackedIdByIdentity.removeAll()
        listeners.removeAll()
        isDisposed = true
    }

    // MARK: Internal Helpers

    private func activeEntry(for moduleName: String) throws -> RegisteredModuleEntry {
        guard !isDisposed else {
            throw ExpoModuleError(
                code: "ERR_REGISTRY_DISPOSED",
                message: "ModuleRegistry has been disposed"
            )
        }
        guard let entry = entriesByName[moduleName], !entry.isDisposed else {
            throw ExpoModuleError(
                code: "ERR_MODULE_NOT_FOUND",
                message: "Module '\(moduleName)' is not registered or has been disposed"
            )
        }
        return entry
    }
}
