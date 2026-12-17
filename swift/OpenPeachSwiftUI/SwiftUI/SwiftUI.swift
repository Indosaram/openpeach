@_exported import Foundation
@_exported import Observation
#if canImport(CoreGraphics)
@_exported import CoreGraphics
#endif
#if os(WASI)
import WASILibc
#endif

// MARK: - Clean-room #Preview Macro

@freestanding(declaration)
public macro Preview(
    _ name: String? = nil,
    @ViewBuilder body: @escaping () -> any View
) = #externalMacro(module: "OpenPeachPreviewMacros", type: "PreviewMacro")

// MARK: - OpenPeach SceneTree JSON IR

public struct OpenPeachStyle {
    public var width: Double?
    public var height: Double?
    public var backgroundColor: String?
    public var color: String?
    public var fontSize: Double?
    public var fontWeight: String?
    public var paddingTop: Double?
    public var paddingBottom: Double?
    public var paddingLeft: Double?
    public var paddingRight: Double?
    public var offsetX: Double?
    public var offsetY: Double?
    public var borderRadius: Double?
    public var borderColor: String?
    public var borderWidth: Double?
    public var shadowRadius: Double?
    public var alignment: String?
    public var opacity: Double?
    public var scale: Double?
    public var rotate: Double?

    public init(
        width: Double? = nil,
        height: Double? = nil,
        backgroundColor: String? = nil,
        color: String? = nil,
        fontSize: Double? = nil,
        fontWeight: String? = nil,
        paddingTop: Double? = nil,
        paddingBottom: Double? = nil,
        paddingLeft: Double? = nil,
        paddingRight: Double? = nil,
        offsetX: Double? = nil,
        offsetY: Double? = nil,
        borderRadius: Double? = nil,
        borderColor: String? = nil,
        borderWidth: Double? = nil,
        shadowRadius: Double? = nil,
        alignment: String? = nil,
        opacity: Double? = nil,
        scale: Double? = nil,
        rotate: Double? = nil
    ) {
        self.width = width
        self.height = height
        self.backgroundColor = backgroundColor
        self.color = color
        self.fontSize = fontSize
        self.fontWeight = fontWeight
        self.paddingTop = paddingTop
        self.paddingBottom = paddingBottom
        self.paddingLeft = paddingLeft
        self.paddingRight = paddingRight
        self.offsetX = offsetX
        self.offsetY = offsetY
        self.borderRadius = borderRadius
        self.borderColor = borderColor
        self.borderWidth = borderWidth
        self.shadowRadius = shadowRadius
        self.alignment = alignment
        self.opacity = opacity
        self.scale = scale
        self.rotate = rotate
    }

    public func toDictionary() -> [String: Any] {
        var d: [String: Any] = [:]
        if let width { d["width"] = width }
        if let height { d["height"] = height }
        if let backgroundColor { d["backgroundColor"] = backgroundColor }
        if let color { d["color"] = color }
        if let fontSize { d["fontSize"] = fontSize }
        if let fontWeight { d["fontWeight"] = fontWeight }
        if let paddingTop { d["paddingTop"] = paddingTop }
        if let paddingBottom { d["paddingBottom"] = paddingBottom }
        if let paddingLeft { d["paddingLeft"] = paddingLeft }
        if let paddingRight { d["paddingRight"] = paddingRight }
        if let offsetX { d["offsetX"] = offsetX }
        if let offsetY { d["offsetY"] = offsetY }
        if let borderRadius { d["borderRadius"] = borderRadius }
        if let borderColor { d["borderColor"] = borderColor }
        if let borderWidth { d["borderWidth"] = borderWidth }
        if let shadowRadius { d["shadowRadius"] = shadowRadius }
        if let alignment { d["alignment"] = alignment }
        if let opacity { d["opacity"] = opacity }
        if let scale { d["scale"] = scale }
        if let rotate { d["rotate"] = rotate }
        return d
    }
}

public struct OpenPeachSceneNode {
    public var type: String
    public var text: String?
    public var imageName: String?
    public var systemImage: String?
    public var isOn: Bool?
    public var navigationTitle: String?
    public var style: OpenPeachStyle
    public var children: [OpenPeachSceneNode]
    public var meta: [String: Any]

    public init(
        type: String,
        text: String? = nil,
        imageName: String? = nil,
        systemImage: String? = nil,
        isOn: Bool? = nil,
        navigationTitle: String? = nil,
        style: OpenPeachStyle = OpenPeachStyle(),
        children: [OpenPeachSceneNode] = [],
        meta: [String: Any] = [:]
    ) {
        self.type = type
        self.text = text
        self.imageName = imageName
        self.systemImage = systemImage
        self.isOn = isOn
        self.navigationTitle = navigationTitle
        self.style = style
        self.children = children
        self.meta = meta
    }

    public func toDictionary() -> [String: Any] {
        var d: [String: Any] = ["type": type]
        if let text { d["text"] = text }
        if let imageName { d["imageName"] = imageName }
        if let systemImage { d["systemImage"] = systemImage }
        if let isOn { d["isOn"] = isOn }
        if let navigationTitle { d["navigationTitle"] = navigationTitle }
        let s = style.toDictionary()
        if !s.isEmpty { d["style"] = s }
        if !children.isEmpty {
            d["children"] = children.map { $0.toDictionary() }
        }
        if !meta.isEmpty { d["meta"] = meta }
        return d
    }
}

// MARK: - OpenPeach Multi-Screen Environment Mode

public enum OpenPeachScreenMode {
    public nonisolated(unsafe) static var overrideScreen: String? = nil

    public static var rawScreen: String {
        if let overrideScreen, !overrideScreen.isEmpty {
            return overrideScreen
        }
        let raw = ProcessInfo.processInfo.environment["OPENPEACH_SCREEN"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return raw.isEmpty ? "list" : raw
    }

    public static var isFavorites: Bool {
        rawScreen == "favorites"
    }

    public static var detailTargetId: String? {
        if rawScreen == "detail" {
            return ""
        }
        if rawScreen.hasPrefix("detail:") {
            return String(rawScreen.dropFirst("detail:".count))
        }
        return nil
    }
}

public final class OpenPeachDestinationHolder {
    public var node: OpenPeachSceneNode?
    public init() {}
}

// MARK: - Environment Storage & ColorScheme

public enum ColorScheme: String, Equatable, Hashable, CaseIterable, Sendable {
    case light
    case dark
}

public struct DismissAction: Sendable {
    public init() {}
    public func callAsFunction() {}
}

public protocol EnvironmentKey {
    associatedtype Value
    static var defaultValue: Self.Value { get }
}

public enum ScenePhase: String, Hashable, Sendable {
    case active
    case inactive
    case background
}

public enum UserInterfaceSizeClass: String, Hashable, Sendable {
    case compact
    case regular
}

public struct EnvironmentValues: @unchecked Sendable {
    public var colorScheme: ColorScheme
    public var dynamicTypeScale: Double
    public var dismiss: DismissAction { DismissAction() }
    public var accessibilityDifferentiateWithoutColor: Bool = false
    public var accessibilityVoiceOverEnabled: Bool = false
    public var scenePhase: ScenePhase = .active
    public var horizontalSizeClass: UserInterfaceSizeClass? = .compact
    public var verticalSizeClass: UserInterfaceSizeClass? = .regular
    private var customValues: [ObjectIdentifier: Any] = [:]

    public init(
        colorScheme: ColorScheme = EnvironmentValues.defaultColorScheme,
        dynamicTypeScale: Double = EnvironmentValues.defaultDynamicTypeScale
    ) {
        self.colorScheme = colorScheme
        self.dynamicTypeScale = max(0.85, min(1.5, dynamicTypeScale.isFinite ? dynamicTypeScale : 1.0))
    }

    public subscript<K: EnvironmentKey>(key: K.Type) -> K.Value {
        get {
            if let value = customValues[ObjectIdentifier(key)] as? K.Value {
                return value
            }
            return K.defaultValue
        }
        set {
            customValues[ObjectIdentifier(key)] = newValue
        }
    }

    public static var defaultColorScheme: ColorScheme {
        let raw = ProcessInfo.processInfo.environment["OPENPEACH_COLOR_SCHEME"]?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased() ?? "light"
        return raw == "dark" ? .dark : .light
    }

    public static var defaultDynamicTypeScale: Double {
        let raw = ProcessInfo.processInfo.environment["OPENPEACH_DYNAMIC_TYPE_SCALE"]?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if let parsed = Double(raw), parsed.isFinite {
            return max(0.85, min(1.5, parsed))
        }
        return 1.0
    }
}

// MARK: - Persistent Structural Identity State Store & Action / Navigation Registries

public final class StateStorageBox<Value> {
    public var value: Value
    public init(_ value: Value) {
        self.value = value
    }
}

public protocol OpenPeachStateBacked {
    func bindToStateStore(_ store: OpenPeachStateStore, key: String)
}

public final class OpenPeachObservationCounter: @unchecked Sendable {
    public var invalidations: Int = 0
    public init() {}
    public func markInvalidated() {
        invalidations += 1
    }
    public func reset() {
        invalidations = 0
    }
}

public final class OpenPeachStateStore {
    public nonisolated(unsafe) static var shared = OpenPeachStateStore()
    private var storage: [String: AnyObject] = [:]
    public let observationCounter = OpenPeachObservationCounter()
    public var activeAnimation: Animation? = nil

    public init() {}

    public var count: Int { storage.count }
    public var observationInvalidations: Int { observationCounter.invalidations }

    public func box<Value>(forKey key: String, initial: () -> Value) -> StateStorageBox<Value> {
        if let existing = storage[key] as? StateStorageBox<Value> {
            return existing
        }
        let created = StateStorageBox(initial())
        storage[key] = created
        return created
    }

    public func reset() {
        storage.removeAll()
        observationCounter.reset()
        activeAnimation = nil
    }
}

public final class OpenPeachActionRegistry {
    private var actionsById: [String: () -> Void] = [:]
    private var actionsByLabel: [String: () -> Void] = [:]

    public init() {}

    public func reset() {
        actionsById.removeAll()
        actionsByLabel.removeAll()
    }

    public func register(id: String, label: String? = nil, action: @escaping () -> Void) {
        actionsById[id] = action
        if let label, !label.isEmpty {
            actionsByLabel[label] = action
        }
    }

    @discardableResult
    public func invoke(actionId: String? = nil, label: String? = nil) -> Bool {
        if let actionId, !actionId.isEmpty, let fn = actionsById[actionId] {
            fn()
            return true
        }
        if let label, !label.isEmpty, let fn = actionsByLabel[label] {
            fn()
            return true
        }
        return false
    }

    public var registeredActionIds: [String] {
        Array(actionsById.keys).sorted()
    }
}

public final class OpenPeachNavigationDestinationRegistry {
    private var builders: [ObjectIdentifier: (AnyHashable, OpenPeachEvalContext) -> OpenPeachSceneNode?] = [:]

    public init() {}

    public func register<Data: Hashable, Destination: View>(
        for dataType: Data.Type,
        destination: @escaping (Data) -> Destination
    ) {
        let typeId = ObjectIdentifier(dataType)
        builders[typeId] = { anyValue, ctx in
            guard let typed = anyValue.base as? Data else { return nil }
            let destView = destination(typed)
            return evaluateOpenPeachView(
                destView,
                context: ctx.withChildPath("navDest:\(String(describing: dataType))(\(String(describing: typed)))")
            )
        }
    }

    public func resolve(_ value: AnyHashable, context: OpenPeachEvalContext) -> OpenPeachSceneNode? {
        let baseType = type(of: value.base)
        let typeId = ObjectIdentifier(baseType)
        if let builder = builders[typeId] {
            return builder(value, context)
        }
        return nil
    }
}

public func openPeachBindStateProperties(of value: Any, store: OpenPeachStateStore, prefix: String) {
    let mirror = Mirror(reflecting: value)
    var slotIndex = 0
    for child in mirror.children {
        if let stateBacked = child.value as? OpenPeachStateBacked {
            let propName = child.label ?? "slot\(slotIndex)"
            stateBacked.bindToStateStore(store, key: "\(prefix).\(propName)#\(slotIndex)")
        }
        slotIndex += 1
    }
}

/// Metrics of the default device preset (`DEVICE_PRESETS['iphone-17-pro']` in
/// packages/core/src/device-presets.ts). The JS host passes no device metrics to Swift, so this is
/// the single Swift copy; packages/core/test/device-presets.test.ts fails if it drifts from the preset.
public enum OpenPeachDefaultDevice {
    public static let size = CGSize(width: 402, height: 874)
    public static let safeAreaInsets = EdgeInsets(top: 62, leading: 0, bottom: 34, trailing: 0)
}

public final class OpenPeachEvalContext {
    public var objects: [ObjectIdentifier: AnyObject] = [:]
    public var environmentValues: EnvironmentValues
    public var currentItemId: String?
    public let selectedDestination: OpenPeachDestinationHolder
    public let stateStore: OpenPeachStateStore
    public let actionRegistry: OpenPeachActionRegistry
    public var structuralPath: String
    public var navigationPathBinding: Binding<NavigationPath>?
    public var navigationDestinations: OpenPeachNavigationDestinationRegistry
    public var proposedSize: CGSize
    public var explicitFrameSize: CGSize?
    public var safeAreaInsets: EdgeInsets
    public var globalOrigin: CGPoint
    public var namedCoordinateSpaces: [String: CGRect]
    public var activeAnimation: Animation?

    public init(
        objects: [ObjectIdentifier: AnyObject] = [:],
        environmentValues: EnvironmentValues = EnvironmentValues(),
        currentItemId: String? = nil,
        selectedDestination: OpenPeachDestinationHolder = OpenPeachDestinationHolder(),
        stateStore: OpenPeachStateStore = OpenPeachStateStore.shared,
        actionRegistry: OpenPeachActionRegistry = OpenPeachActionRegistry(),
        structuralPath: String = "root",
        navigationPathBinding: Binding<NavigationPath>? = nil,
        navigationDestinations: OpenPeachNavigationDestinationRegistry = OpenPeachNavigationDestinationRegistry(),
        proposedSize: CGSize = OpenPeachDefaultDevice.size,
        explicitFrameSize: CGSize? = nil,
        safeAreaInsets: EdgeInsets = OpenPeachDefaultDevice.safeAreaInsets,
        globalOrigin: CGPoint = .zero,
        namedCoordinateSpaces: [String: CGRect] = [:],
        activeAnimation: Animation? = nil
    ) {
        self.objects = objects
        self.environmentValues = environmentValues
        self.currentItemId = currentItemId
        self.selectedDestination = selectedDestination
        self.stateStore = stateStore
        self.actionRegistry = actionRegistry
        self.structuralPath = structuralPath
        self.navigationPathBinding = navigationPathBinding
        self.navigationDestinations = navigationDestinations
        self.proposedSize = proposedSize
        self.explicitFrameSize = explicitFrameSize
        self.safeAreaInsets = safeAreaInsets
        self.globalOrigin = globalOrigin
        self.namedCoordinateSpaces = namedCoordinateSpaces
        self.activeAnimation = activeAnimation
    }

    private func clone(
        objects: [ObjectIdentifier: AnyObject]? = nil,
        environmentValues: EnvironmentValues? = nil,
        currentItemId: String?? = nil,
        structuralPath: String? = nil,
        navigationPathBinding: Binding<NavigationPath>?? = nil,
        navigationDestinations: OpenPeachNavigationDestinationRegistry? = nil,
        proposedSize: CGSize? = nil,
        explicitFrameSize: CGSize?? = nil,
        safeAreaInsets: EdgeInsets? = nil,
        globalOrigin: CGPoint? = nil,
        namedCoordinateSpaces: [String: CGRect]? = nil,
        activeAnimation: Animation?? = nil
    ) -> OpenPeachEvalContext {
        OpenPeachEvalContext(
            objects: objects ?? self.objects,
            environmentValues: environmentValues ?? self.environmentValues,
            currentItemId: currentItemId ?? self.currentItemId,
            selectedDestination: selectedDestination,
            stateStore: stateStore,
            actionRegistry: actionRegistry,
            structuralPath: structuralPath ?? self.structuralPath,
            navigationPathBinding: navigationPathBinding ?? self.navigationPathBinding,
            navigationDestinations: navigationDestinations ?? self.navigationDestinations,
            proposedSize: proposedSize ?? self.proposedSize,
            explicitFrameSize: explicitFrameSize ?? self.explicitFrameSize,
            safeAreaInsets: safeAreaInsets ?? self.safeAreaInsets,
            globalOrigin: globalOrigin ?? self.globalOrigin,
            namedCoordinateSpaces: namedCoordinateSpaces ?? self.namedCoordinateSpaces,
            activeAnimation: activeAnimation ?? self.activeAnimation
        )
    }

    public func withObject<T: AnyObject>(_ obj: T) -> OpenPeachEvalContext {
        var copy = objects
        copy[ObjectIdentifier(T.self)] = obj
        return clone(objects: copy)
    }

    public func withEnvironmentValue<V>(
        _ keyPath: WritableKeyPath<EnvironmentValues, V>,
        _ value: V
    ) -> OpenPeachEvalContext {
        var nextValues = environmentValues
        nextValues[keyPath: keyPath] = value
        return clone(environmentValues: nextValues)
    }

    public func withColorScheme(_ scheme: ColorScheme) -> OpenPeachEvalContext {
        withEnvironmentValue(\.colorScheme, scheme)
    }

    public func withItemId(_ id: String) -> OpenPeachEvalContext {
        clone(currentItemId: .some(id), structuralPath: "\(structuralPath)[item:\(id)]")
    }

    public func withChildPath(_ segment: String) -> OpenPeachEvalContext {
        clone(structuralPath: "\(structuralPath)/\(segment)", explicitFrameSize: .some(nil))
    }

    public func withExplicitId(_ id: String) -> OpenPeachEvalContext {
        clone(structuralPath: "\(structuralPath)#id:\(id)")
    }

    public func withNavigation(
        path: Binding<NavigationPath>,
        destinations: OpenPeachNavigationDestinationRegistry
    ) -> OpenPeachEvalContext {
        clone(navigationPathBinding: .some(path), navigationDestinations: destinations)
    }

    public func withProposedSize(_ size: CGSize, explicit: CGSize? = nil) -> OpenPeachEvalContext {
        clone(proposedSize: size, explicitFrameSize: .some(explicit))
    }

    public func withNamedCoordinateSpace(_ name: String, frame: CGRect) -> OpenPeachEvalContext {
        var next = namedCoordinateSpaces
        next[name] = frame
        return clone(namedCoordinateSpaces: next)
    }

    public func withAnimation(_ animation: Animation?) -> OpenPeachEvalContext {
        clone(activeAnimation: .some(animation))
    }

    public func object<T: AnyObject>(of type: T.Type) -> T? {
        objects[ObjectIdentifier(type)] as? T
    }
}

private final class EnvironmentStack {
    nonisolated(unsafe) static var current: OpenPeachEvalContext = OpenPeachEvalContext()
}

public protocol OpenPeachSceneEmit {
    func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode
}

public func evaluateOpenPeachView(_ view: Any, context: OpenPeachEvalContext) -> OpenPeachSceneNode {
    let previous = EnvironmentStack.current
    EnvironmentStack.current = context
    defer { EnvironmentStack.current = previous }

    if let emitter = view as? OpenPeachSceneEmit {
        return emitter.emitOpenPeachNode(context: context)
    }
    if let anyView = view as? any View {
        return evaluateCompositeView(anyView, context: context)
    }
    return OpenPeachSceneNode(type: "EmptyView")
}

private func evaluateCompositeView<V: View>(_ view: V, context: OpenPeachEvalContext) -> OpenPeachSceneNode {
    if V.Body.self == Never.self {
        return OpenPeachSceneNode(type: String(describing: V.self))
    }
    let viewContext = context.withChildPath(String(describing: V.self))
    openPeachBindStateProperties(of: view, store: viewContext.stateStore, prefix: viewContext.structuralPath)
    let previous = EnvironmentStack.current
    EnvironmentStack.current = viewContext
    defer { EnvironmentStack.current = previous }
    let counter = viewContext.stateStore.observationCounter
    let body = withObservationTracking {
        view.body
    } onChange: {
        counter.markInvalidated()
    }
    return evaluateOpenPeachView(body, context: viewContext)
}

// MARK: - Core Protocols: View, Scene, App

public protocol View {
    associatedtype Body: View
    @ViewBuilder var body: Self.Body { get }
}

public protocol Scene {
    associatedtype Body: Scene
    @SceneBuilder var body: Self.Body { get }
}

extension Never: View, Scene {
    public typealias Body = Never
    public var body: Never { return fatalError("Never has no body") }
}

public protocol OpenPeachSceneRoot {
    func emitRootNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode
}

public protocol App {
    associatedtype Body: Scene
    @SceneBuilder var body: Self.Body { get }
    init()
}

private func openPeachEscapeJSONString(_ s: String) -> String {
    var out = "\""
    for scalar in s.unicodeScalars {
        switch scalar {
        case "\"": out += "\\\""
        case "\\": out += "\\\\"
        case "\n": out += "\\n"
        case "\r": out += "\\r"
        case "\t": out += "\\t"
        default:
            if scalar.value < 0x20 {
                let hex = String(scalar.value, radix: 16)
                out += "\\u" + String(repeating: "0", count: max(0, 4 - hex.count)) + hex
            } else {
                out.unicodeScalars.append(scalar)
            }
        }
    }
    out += "\""
    return out
}

public func openPeachSerializeJSON(_ value: Any) -> String {
    if let b = value as? Bool {
        return b ? "true" : "false"
    }
    if let i = value as? Int {
        return String(i)
    }
    if let d = value as? Double {
        return d.isFinite ? String(d) : "0"
    }
    if let s = value as? String {
        return openPeachEscapeJSONString(s)
    }
    if let arr = value as? [Any] {
        return "[" + arr.map { openPeachSerializeJSON($0) }.joined(separator: ",") + "]"
    }
    if let dict = value as? [String: Any] {
        let keys = dict.keys.sorted()
        let pairs = keys.map { k in
            openPeachEscapeJSONString(k) + ":" + openPeachSerializeJSON(dict[k]!)
        }
        return "{" + pairs.joined(separator: ",") + "}"
    }
    return "null"
}

public enum OpenPeachJSONValue: Decodable, Sendable, Equatable {
    case null
    case bool(Bool)
    case int(Int)
    case double(Double)
    case string(String)
    case array([OpenPeachJSONValue])
    case object([String: OpenPeachJSONValue])

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let i = try? container.decode(Int.self) {
            self = .int(i)
        } else if let d = try? container.decode(Double.self) {
            self = .double(d)
        } else if let s = try? container.decode(String.self) {
            self = .string(s)
        } else if let arr = try? container.decode([OpenPeachJSONValue].self) {
            self = .array(arr)
        } else if let obj = try? container.decode([String: OpenPeachJSONValue].self) {
            self = .object(obj)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
        }
    }

    public var stringValue: String? {
        if case .string(let s) = self { return s }
        return nil
    }

    public var intValue: Int? {
        switch self {
        case .int(let i): return i
        case .double(let d) where d.isFinite: return Int(d)
        default: return nil
        }
    }

    public var doubleValue: Double? {
        switch self {
        case .double(let d): return d
        case .int(let i): return Double(i)
        default: return nil
        }
    }

    public var boolValue: Bool? {
        if case .bool(let b) = self { return b }
        return nil
    }

    public var objectValue: [String: OpenPeachJSONValue]? {
        if case .object(let o) = self { return o }
        return nil
    }
}

public struct OpenPeachViewport: Sendable, Equatable {
    public var width: Double
    public var height: Double
    public var scale: Double

    public init(width: Double = 393.0, height: Double = 852.0, scale: Double = 3.0) {
        self.width = width.isFinite && width > 0 ? width : 393.0
        self.height = height.isFinite && height > 0 ? height : 852.0
        self.scale = scale.isFinite && scale > 0 ? scale : 3.0
    }
}

public enum OpenPeachRuntimeEvent {
    public nonisolated(unsafe) static var eventCount: Int = 0
    public nonisolated(unsafe) static var lastEventType: String? = nil
    public nonisolated(unsafe) static var lastPayloadText: String? = nil
    public nonisolated(unsafe) static var lastEvent: [String: OpenPeachJSONValue]? = nil

    public static func reset() {
        eventCount = 0
        lastEventType = nil
        lastPayloadText = nil
        lastEvent = nil
    }
}

/// Long-lived runtime state holder that instantiates `App()` ONCE during `op_app_init()`
/// and retains the instance across all `op_app_render` and `op_app_dispatch_event` cycles.
public final class OpenPeachRuntimeRoot<RootApp: App> {
    public private(set) var app: RootApp
    public var viewport: OpenPeachViewport
    public let stateStore: OpenPeachStateStore
    public let actionRegistry: OpenPeachActionRegistry
    public private(set) var initCount: Int
    public private(set) var renderCount: Int
    public private(set) var eventCount: Int
    public private(set) var lastEventType: String?
    public private(set) var lastEventJSON: String?
    public var eventHandler: ((OpenPeachRuntimeRoot<RootApp>, [String: OpenPeachJSONValue]) -> Void)?

    public init(viewport: OpenPeachViewport = OpenPeachViewport()) {
        self.stateStore = OpenPeachStateStore()
        self.actionRegistry = OpenPeachActionRegistry()
        self.app = RootApp()
        openPeachBindStateProperties(of: self.app, store: self.stateStore, prefix: "app/\(String(describing: RootApp.self))")
        self.viewport = viewport
        self.initCount = 1
        self.renderCount = 0
        self.eventCount = 0
        self.lastEventType = nil
        self.lastEventJSON = nil
    }

    public func renderSceneJSON(
        width: Double? = nil,
        height: Double? = nil,
        scale: Double? = nil
    ) -> String {
        if let width, let height, let scale {
            self.viewport = OpenPeachViewport(width: width, height: height, scale: scale)
        }
        renderCount += 1
        actionRegistry.reset()
        var runtimeMeta: [String: Any] = [
            "initCount": initCount,
            "renderCount": renderCount,
            "eventCount": eventCount
        ]
        if let lastEventType {
            runtimeMeta["lastEventType"] = lastEventType
        }
        let pendingAnimation = stateStore.activeAnimation
        if let pendingAnimation {
            runtimeMeta["activeAnimation"] = pendingAnimation.toDictionary()
        }
        let ctx = OpenPeachEvalContext(
            stateStore: stateStore,
            actionRegistry: actionRegistry,
            structuralPath: "root",
            proposedSize: CGSize(width: viewport.width, height: viewport.height),
            activeAnimation: pendingAnimation
        )
        let json = app.renderOpenPeachSceneJSON(viewport: viewport, runtimeMeta: runtimeMeta, evalContext: ctx)
        stateStore.activeAnimation = nil
        return json
    }

    public func recordEvent(_ event: [String: OpenPeachJSONValue], rawJSON: String) {
        eventCount += 1
        let eventType = event["type"]?.stringValue
        lastEventType = eventType
        lastEventJSON = rawJSON

        OpenPeachRuntimeEvent.eventCount = eventCount
        OpenPeachRuntimeEvent.lastEventType = eventType
        OpenPeachRuntimeEvent.lastPayloadText = event["text"]?.stringValue
            ?? event["payload"]?.stringValue
            ?? event["message"]?.stringValue
        OpenPeachRuntimeEvent.lastEvent = event

        // Bind the live runtime stateStore/actionRegistry to EnvironmentStack during event dispatch
        // so withAnimation(_:_:) and environment lookups inside button closures target this runtime.
        let previousEnv = EnvironmentStack.current
        EnvironmentStack.current = OpenPeachEvalContext(
            stateStore: stateStore,
            actionRegistry: actionRegistry,
            structuralPath: "root",
            proposedSize: CGSize(width: viewport.width, height: viewport.height)
        )
        defer { EnvironmentStack.current = previousEnv }

        // Dispatch interactive SwiftUI actions registered during the previous render pass
        if let eventType {
            switch eventType {
            case "tap", "action", "press":
                let actionId = event["actionId"]?.stringValue ?? event["id"]?.stringValue
                let label = event["label"]?.stringValue ?? event["target"]?.stringValue ?? event["text"]?.stringValue
                _ = actionRegistry.invoke(actionId: actionId, label: label)
            case "dismiss_sheet":
                _ = actionRegistry.invoke(actionId: event["actionId"]?.stringValue ?? "sheet:dismiss")
            case "dismiss_full_screen_cover":
                _ = actionRegistry.invoke(actionId: event["actionId"]?.stringValue ?? "fullScreenCover:dismiss")
            case "dismiss_alert":
                _ = actionRegistry.invoke(actionId: event["actionId"]?.stringValue ?? "alert:dismiss")
            case "dismiss_confirmation_dialog":
                _ = actionRegistry.invoke(actionId: event["actionId"]?.stringValue ?? "confirmationDialog:dismiss")
            case "nav_back", "navigate_back", "pop":
                _ = actionRegistry.invoke(actionId: "nav:back")
            default:
                break
            }
        }

        eventHandler?(self, event)
    }
}

extension App {
    public func renderOpenPeachSceneJSON(
        viewport: OpenPeachViewport? = nil,
        runtimeMeta: [String: Any]? = nil,
        evalContext: OpenPeachEvalContext? = nil
    ) -> String {
        let ctx = evalContext ?? OpenPeachEvalContext()
        let previous = EnvironmentStack.current
        EnvironmentStack.current = ctx
        let rootScene = self.body
        let rootNode: OpenPeachSceneNode
        if let rootEmitter = rootScene as? OpenPeachSceneRoot {
            rootNode = rootEmitter.emitRootNode(context: ctx)
        } else {
            rootNode = OpenPeachSceneNode(type: "WindowGroup")
        }
        EnvironmentStack.current = previous

        var payload: [String: Any] = [
            "sdk": "OpenPeachSwiftUI",
            "app": String(describing: Self.self),
            "screen": OpenPeachScreenMode.rawScreen,
            "root": rootNode.toDictionary()
        ]
        if let viewport {
            payload["viewport"] = [
                "width": viewport.width,
                "height": viewport.height,
                "scale": viewport.scale
            ]
        }
        if let runtimeMeta {
            payload["runtime"] = runtimeMeta
        }

        #if os(WASI)
        return openPeachSerializeJSON(payload)
        #else
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]),
           let jsonStr = String(data: data, encoding: .utf8) {
            return jsonStr
        }
        return openPeachSerializeJSON(payload)
        #endif
    }

    public static func renderOpenPeachSceneJSON() -> String {
        Self().renderOpenPeachSceneJSON()
    }

    public static func main() {
        let jsonStr = Self.renderOpenPeachSceneJSON()

        if let outPath = ProcessInfo.processInfo.environment["OPENPEACH_SCENE_OUT"], !outPath.isEmpty {
            do {
                try jsonStr.write(toFile: outPath, atomically: true, encoding: .utf8)
            } catch {
                fputs("OpenPeachSwiftUI: failed to write \(outPath): \(error)\n", stderr)
                exit(1)
            }
        } else {
            print(jsonStr)
        }
    }
}

public struct WindowGroup<Content: View>: Scene, OpenPeachSceneRoot {
    public typealias Body = Never
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitRootNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let child = evaluateOpenPeachView(content, context: context)
        return OpenPeachSceneNode(type: "WindowGroup", children: [child])
    }
}

// MARK: - Result Builders

@resultBuilder
public struct SceneBuilder {
    public static func buildBlock<S: Scene>(_ content: S) -> S { content }
}

public struct EmptyView: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public init() {}
    public var body: Never { fatalError() }
    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(type: "EmptyView")
    }
}

public struct TupleView<T>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public var value: T
    private let childrenClosure: (OpenPeachEvalContext) -> [OpenPeachSceneNode]

    public init(_ value: T, children: @escaping (OpenPeachEvalContext) -> [OpenPeachSceneNode]) {
        self.value = value
        self.childrenClosure = children
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(type: "TupleView", children: childrenClosure(context))
    }
}

public struct ConditionalView<TrueContent: View, FalseContent: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    enum Storage {
        case first(TrueContent)
        case second(FalseContent)
    }
    let storage: Storage

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        switch storage {
        case .first(let v): return evaluateOpenPeachView(v, context: context.withChildPath("true"))
        case .second(let v): return evaluateOpenPeachView(v, context: context.withChildPath("false"))
        }
    }
}

public struct OptionalView<Wrapped: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    let wrapped: Wrapped?
    public var body: Never { fatalError() }
    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        if let wrapped {
            return evaluateOpenPeachView(wrapped, context: context.withChildPath("some"))
        }
        return OpenPeachSceneNode(type: "EmptyView")
    }
}

public struct ArrayView<Element: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    let elements: [Element]
    public var body: Never { fatalError() }
    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(
            type: "TupleView",
            children: elements.enumerated().map { idx, elem in
                evaluateOpenPeachView(elem, context: context.withChildPath("a\(idx)"))
            }
        )
    }
}

@resultBuilder
public struct ViewBuilder {
    public static func buildBlock() -> EmptyView { EmptyView() }

    public static func buildBlock<C0: View>(_ c0: C0) -> C0 { c0 }

    public static func buildBlock<C0: View, C1: View>(_ c0: C0, _ c1: C1) -> TupleView<(C0, C1)> {
        TupleView((c0, c1)) { ctx in
            [
                evaluateOpenPeachView(c0, context: ctx.withChildPath("c0")),
                evaluateOpenPeachView(c1, context: ctx.withChildPath("c1"))
            ]
        }
    }

    public static func buildBlock<C0: View, C1: View, C2: View>(_ c0: C0, _ c1: C1, _ c2: C2) -> TupleView<(C0, C1, C2)> {
        TupleView((c0, c1, c2)) { ctx in
            [
                evaluateOpenPeachView(c0, context: ctx.withChildPath("c0")),
                evaluateOpenPeachView(c1, context: ctx.withChildPath("c1")),
                evaluateOpenPeachView(c2, context: ctx.withChildPath("c2"))
            ]
        }
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3
    ) -> TupleView<(C0, C1, C2, C3)> {
        TupleView((c0, c1, c2, c3)) { ctx in
            [
                evaluateOpenPeachView(c0, context: ctx.withChildPath("c0")),
                evaluateOpenPeachView(c1, context: ctx.withChildPath("c1")),
                evaluateOpenPeachView(c2, context: ctx.withChildPath("c2")),
                evaluateOpenPeachView(c3, context: ctx.withChildPath("c3"))
            ]
        }
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4
    ) -> TupleView<(C0, C1, C2, C3, C4)> {
        TupleView((c0, c1, c2, c3, c4)) { ctx in
            [
                evaluateOpenPeachView(c0, context: ctx.withChildPath("c0")),
                evaluateOpenPeachView(c1, context: ctx.withChildPath("c1")),
                evaluateOpenPeachView(c2, context: ctx.withChildPath("c2")),
                evaluateOpenPeachView(c3, context: ctx.withChildPath("c3")),
                evaluateOpenPeachView(c4, context: ctx.withChildPath("c4"))
            ]
        }
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5
    ) -> TupleView<(C0, C1, C2, C3, C4, C5)> {
        TupleView((c0, c1, c2, c3, c4, c5)) { ctx in
            [
                evaluateOpenPeachView(c0, context: ctx.withChildPath("c0")),
                evaluateOpenPeachView(c1, context: ctx.withChildPath("c1")),
                evaluateOpenPeachView(c2, context: ctx.withChildPath("c2")),
                evaluateOpenPeachView(c3, context: ctx.withChildPath("c3")),
                evaluateOpenPeachView(c4, context: ctx.withChildPath("c4")),
                evaluateOpenPeachView(c5, context: ctx.withChildPath("c5"))
            ]
        }
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6
    ) -> TupleView<(C0, C1, C2, C3, C4, C5, C6)> {
        TupleView((c0, c1, c2, c3, c4, c5, c6)) { ctx in
            [
                evaluateOpenPeachView(c0, context: ctx.withChildPath("c0")),
                evaluateOpenPeachView(c1, context: ctx.withChildPath("c1")),
                evaluateOpenPeachView(c2, context: ctx.withChildPath("c2")),
                evaluateOpenPeachView(c3, context: ctx.withChildPath("c3")),
                evaluateOpenPeachView(c4, context: ctx.withChildPath("c4")),
                evaluateOpenPeachView(c5, context: ctx.withChildPath("c5")),
                evaluateOpenPeachView(c6, context: ctx.withChildPath("c6"))
            ]
        }
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View, C7: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6, _ c7: C7
    ) -> TupleView<(C0, C1, C2, C3, C4, C5, C6, C7)> {
        TupleView((c0, c1, c2, c3, c4, c5, c6, c7)) { ctx in
            [
                evaluateOpenPeachView(c0, context: ctx.withChildPath("c0")),
                evaluateOpenPeachView(c1, context: ctx.withChildPath("c1")),
                evaluateOpenPeachView(c2, context: ctx.withChildPath("c2")),
                evaluateOpenPeachView(c3, context: ctx.withChildPath("c3")),
                evaluateOpenPeachView(c4, context: ctx.withChildPath("c4")),
                evaluateOpenPeachView(c5, context: ctx.withChildPath("c5")),
                evaluateOpenPeachView(c6, context: ctx.withChildPath("c6")),
                evaluateOpenPeachView(c7, context: ctx.withChildPath("c7"))
            ]
        }
    }

    public static func buildOptional<Content: View>(_ component: Content?) -> OptionalView<Content> {
        OptionalView(wrapped: component)
    }

    public static func buildEither<First: View, Second: View>(first component: First) -> ConditionalView<First, Second> {
        ConditionalView(storage: .first(component))
    }

    public static func buildEither<First: View, Second: View>(second component: Second) -> ConditionalView<First, Second> {
        ConditionalView(storage: .second(component))
    }

    public static func buildArray<Content: View>(_ components: [Content]) -> ArrayView<Content> {
        ArrayView(elements: components)
    }
}

// MARK: - Property Wrappers: @State, @StateObject, @Binding, @Bindable, @Environment

private final class StateBoxHandle<Value> {
    private let initialThunk: () -> Value
    private var localBox: StateStorageBox<Value>? = nil
    private var boundBox: StateStorageBox<Value>? = nil

    init(_ initialThunk: @escaping () -> Value) {
        self.initialThunk = initialThunk
    }

    func bind(to store: OpenPeachStateStore, key: String) {
        self.boundBox = store.box(forKey: key, initial: initialThunk)
    }

    var activeBox: StateStorageBox<Value> {
        if let boundBox {
            return boundBox
        }
        if let localBox {
            return localBox
        }
        let created = StateStorageBox(initialThunk())
        self.localBox = created
        return created
    }
}

@propertyWrapper
public struct State<Value>: OpenPeachStateBacked {
    private let handle: StateBoxHandle<Value>

    public init(wrappedValue: Value) {
        let initialValue: Value
        if OpenPeachScreenMode.isFavorites, Value.self == Bool.self, let flag = wrappedValue as? Bool, flag == false {
            initialValue = true as! Value
        } else {
            initialValue = wrappedValue
        }
        self.handle = StateBoxHandle { initialValue }
    }

    public init(initialValue: Value) {
        self.init(wrappedValue: initialValue)
    }

    public func bindToStateStore(_ store: OpenPeachStateStore, key: String) {
        handle.bind(to: store, key: key)
    }

    public var wrappedValue: Value {
        get { handle.activeBox.value }
        nonmutating set { handle.activeBox.value = newValue }
    }

    public var projectedValue: Binding<Value> {
        let h = handle
        return Binding(get: { h.activeBox.value }, set: { h.activeBox.value = $0 })
    }
}

public protocol ObservableObject: AnyObject {}

@propertyWrapper
public struct Published<Value> {
    public var wrappedValue: Value
    public init(wrappedValue: Value) {
        self.wrappedValue = wrappedValue
    }
    public var projectedValue: Binding<Value> {
        Binding.constant(wrappedValue)
    }
}

@propertyWrapper
public struct StateObject<ObjectType: AnyObject>: OpenPeachStateBacked {
    private let handle: StateBoxHandle<ObjectType>

    public init(wrappedValue thunk: @autoclosure @escaping () -> ObjectType) {
        self.handle = StateBoxHandle(thunk)
    }

    public func bindToStateStore(_ store: OpenPeachStateStore, key: String) {
        handle.bind(to: store, key: key)
    }

    public var wrappedValue: ObjectType {
        handle.activeBox.value
    }

    public var projectedValue: Binding<ObjectType> {
        let h = handle
        return Binding(get: { h.activeBox.value }, set: { h.activeBox.value = $0 })
    }
}

@propertyWrapper
public struct ObservedObject<ObjectType: AnyObject> {
    public var wrappedValue: ObjectType
    public init(wrappedValue: ObjectType) {
        self.wrappedValue = wrappedValue
    }
    public var projectedValue: Binding<ObjectType> {
        Binding.constant(wrappedValue)
    }
}

@propertyWrapper
@dynamicMemberLookup
public struct Binding<Value> {
    private let getter: () -> Value
    private let setter: (Value) -> Void

    public init(get: @escaping () -> Value, set: @escaping (Value) -> Void) {
        self.getter = get
        self.setter = set
    }

    public var wrappedValue: Value {
        get { getter() }
        nonmutating set { setter(newValue) }
    }

    public var projectedValue: Binding<Value> { self }

    public static func constant(_ value: Value) -> Binding<Value> {
        Binding(get: { value }, set: { _ in })
    }

    public subscript<Subject>(dynamicMember keyPath: WritableKeyPath<Value, Subject>) -> Binding<Subject> {
        Binding<Subject>(
            get: { self.wrappedValue[keyPath: keyPath] },
            set: { newValue in
                var current = self.wrappedValue
                current[keyPath: keyPath] = newValue
                self.wrappedValue = current
            }
        )
    }
}

extension Binding where Value: MutableCollection {
    public subscript(index: Value.Index) -> Binding<Value.Element> {
        Binding<Value.Element>(
            get: { self.wrappedValue[index] },
            set: { newValue in
                var copy = self.wrappedValue
                copy[index] = newValue
                self.wrappedValue = copy
            }
        )
    }
}

@propertyWrapper
@dynamicMemberLookup
public struct Bindable<Value: AnyObject & Observable> {
    public var wrappedValue: Value

    public init(wrappedValue: Value) {
        self.wrappedValue = wrappedValue
    }

    public init(_ wrappedValue: Value) {
        self.wrappedValue = wrappedValue
    }

    public var projectedValue: Bindable<Value> { self }

    public subscript<Subject>(dynamicMember keyPath: ReferenceWritableKeyPath<Value, Subject>) -> Binding<Subject> {
        Binding<Subject>(
            get: { self.wrappedValue[keyPath: keyPath] },
            set: { self.wrappedValue[keyPath: keyPath] = $0 }
        )
    }
}

@propertyWrapper
public struct Environment<Value> {
    private let resolver: () -> Value

    public init(_ keyPath: KeyPath<EnvironmentValues, Value>) {
        self.resolver = {
            EnvironmentStack.current.environmentValues[keyPath: keyPath]
        }
    }

    public init(_ objectType: Value.Type) where Value: AnyObject & Observable {
        self.resolver = {
            guard let found = EnvironmentStack.current.object(of: Value.self) else {
                fatalError("OpenPeachSwiftUI: No Observable object of type \(Value.self) found in environment.")
            }
            return found
        }
    }

    public var wrappedValue: Value {
        resolver()
    }
}

// MARK: - Styling Types: Color, ShapeStyle, Font, Edge, Alignment, Animation

public protocol ShapeStyle {}

public struct Color: ShapeStyle, View, Equatable, Sendable, OpenPeachSceneEmit {
    public typealias Body = Never
    public let hex: String

    public init(hex: String) {
        self.hex = hex
    }

    public init(red: Double, green: Double, blue: Double, opacity: Double = 1.0) {
        let r = max(0, min(255, Int((red * 255.0).rounded())))
        let g = max(0, min(255, Int((green * 255.0).rounded())))
        let b = max(0, min(255, Int((blue * 255.0).rounded())))
        let a = max(0, min(255, Int((opacity * 255.0).rounded())))
        let hexDigits = Array("0123456789ABCDEF")
        func byteHex(_ v: Int) -> String {
            String([hexDigits[(v >> 4) & 0xF], hexDigits[v & 0xF]])
        }
        if a >= 255 {
            self.hex = "#\(byteHex(r))\(byteHex(g))\(byteHex(b))"
        } else {
            self.hex = "#\(byteHex(r))\(byteHex(g))\(byteHex(b))\(byteHex(a))"
        }
    }

    public func opacity(_ opacity: Double) -> Color {
        let clamped = max(0.0, min(1.0, opacity.isFinite ? opacity : 1.0))
        let a = max(0, min(255, Int((clamped * 255.0).rounded())))
        let hexDigits = Array("0123456789ABCDEF")
        let aHex = String([hexDigits[(a >> 4) & 0xF], hexDigits[a & 0xF]])
        let clean = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        if clean.count == 6 {
            return Color(hex: "#\(clean)\(aHex)")
        } else if clean.count == 8 {
            return Color(hex: "#\(clean.prefix(6))\(aHex)")
        }
        return self
    }

    public static let yellow = Color(hex: "#FFCC00")
    public static let gray = Color(hex: "#8E8E93")
    public static let white = Color(hex: "#FFFFFF")
    public static let black = Color(hex: "#000000")
    public static let blue = Color(hex: "#0088FF")
    public static let red = Color(hex: "#FF3B30")
    public static let green = Color(hex: "#34C759")
    public static let primary = Color(hex: "#000000")
    public static let secondary = Color(hex: "#8E8E93")

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(type: "Color", style: OpenPeachStyle(backgroundColor: hex))
    }
}

extension ShapeStyle where Self == Color {
    public static var yellow: Color { .yellow }
    public static var gray: Color { .gray }
    public static var white: Color { .white }
    public static var black: Color { .black }
    public static var blue: Color { .blue }
    public static var red: Color { .red }
    public static var green: Color { .green }
    public static var primary: Color { .primary }
    public static var secondary: Color { .secondary }
}

public struct Font: Equatable, Sendable {
    public let size: Double
    public let weight: String

    public init(size: Double, weight: String = "400") {
        self.size = size
        self.weight = weight
    }

    public static let largeTitle = Font(size: 34, weight: "700")
    public static let title = Font(size: 28, weight: "400")
    public static let title2 = Font(size: 22, weight: "400")
    public static let headline = Font(size: 17, weight: "600")
    public static let body = Font(size: 17, weight: "400")
    public static let subheadline = Font(size: 15, weight: "400")
    public static let caption = Font(size: 12, weight: "400")

    public enum Weight: String, Hashable, Sendable {
        case ultraLight = "100"
        case thin = "200"
        case light = "300"
        case regular = "400"
        case medium = "500"
        case semibold = "600"
        case bold = "700"
        case heavy = "800"
        case black = "900"
    }

    public func bold() -> Font {
        Font(size: size, weight: "700")
    }

    public func weight(_ weight: Font.Weight) -> Font {
        Font(size: size, weight: weight.rawValue)
    }
}

public enum TextAlignment: String, Hashable, Sendable {
    case leading
    case center
    case trailing
}

public enum Axis: Int8, CaseIterable, Hashable, Sendable {
    case horizontal
    case vertical

    public struct Set: OptionSet, Hashable, Sendable {
        public let rawValue: Int8
        public init(rawValue: Int8) { self.rawValue = rawValue }
        public static let horizontal = Axis.Set(rawValue: 1 << 0)
        public static let vertical = Axis.Set(rawValue: 1 << 1)
    }
}

public struct HorizontalAlignment: Equatable, Sendable {
    public let rawValue: String
    public static let leading = HorizontalAlignment(rawValue: "leading")
    public static let center = HorizontalAlignment(rawValue: "center")
    public static let trailing = HorizontalAlignment(rawValue: "trailing")
}

public struct VerticalAlignment: Equatable, Sendable {
    public let rawValue: String
    public static let top = VerticalAlignment(rawValue: "top")
    public static let center = VerticalAlignment(rawValue: "center")
    public static let bottom = VerticalAlignment(rawValue: "bottom")
}

public struct Alignment: Equatable, Sendable {
    public let rawValue: String
    public static let center = Alignment(rawValue: "center")
    public static let leading = Alignment(rawValue: "leading")
    public static let trailing = Alignment(rawValue: "trailing")
    public static let top = Alignment(rawValue: "top")
    public static let bottom = Alignment(rawValue: "bottom")
    public static let topLeading = Alignment(rawValue: "topLeading")
    public static let topTrailing = Alignment(rawValue: "topTrailing")
    public static let bottomLeading = Alignment(rawValue: "bottomLeading")
    public static let bottomTrailing = Alignment(rawValue: "bottomTrailing")
}

public struct ButtonRole: Equatable, Sendable {
    public let rawValue: String
    public static let destructive = ButtonRole(rawValue: "destructive")
    public static let cancel = ButtonRole(rawValue: "cancel")
}

public enum Visibility: String, Equatable, Sendable {
    case automatic
    case visible
    case hidden
}

public struct Edge: Sendable {
    public struct Set: OptionSet, Sendable {
        public let rawValue: Int
        public init(rawValue: Int) { self.rawValue = rawValue }
        public static let top = Set(rawValue: 1 << 0)
        public static let leading = Set(rawValue: 1 << 1)
        public static let bottom = Set(rawValue: 1 << 2)
        public static let trailing = Set(rawValue: 1 << 3)
        public static let horizontal: Set = [.leading, .trailing]
        public static let vertical: Set = [.top, .bottom]
        public static let all: Set = [.top, .leading, .bottom, .trailing]
    }
}

public struct EdgeInsets: Equatable, Hashable, Sendable {
    public var top: CGFloat
    public var leading: CGFloat
    public var bottom: CGFloat
    public var trailing: CGFloat

    public init(top: CGFloat = 0, leading: CGFloat = 0, bottom: CGFloat = 0, trailing: CGFloat = 0) {
        self.top = top
        self.leading = leading
        self.bottom = bottom
        self.trailing = trailing
    }
}

public struct Animation: Equatable, Sendable {
    public enum Kind: String, Equatable, Sendable {
        case spring
        case timing
    }

    public let kind: Kind
    public let durationMs: Double
    public let easing: String
    public let stiffness: Double
    public let damping: Double
    public let mass: Double
    public let delayMs: Double

    public init(
        kind: Kind = .spring,
        durationMs: Double = 300,
        easing: String = "easeInOut",
        stiffness: Double = 220,
        damping: Double = 22,
        mass: Double = 1.0,
        delayMs: Double = 0
    ) {
        self.kind = kind
        self.durationMs = max(0, durationMs)
        self.easing = easing
        self.stiffness = max(1, stiffness)
        self.damping = max(1, damping)
        self.mass = max(0.01, mass)
        self.delayMs = max(0, delayMs)
    }

    public static let `default` = Animation(kind: .timing, durationMs: 300, easing: "easeInOut")
    public static let linear = Animation(kind: .timing, durationMs: 300, easing: "linear")
    public static let easeIn = Animation(kind: .timing, durationMs: 300, easing: "easeIn")
    public static let easeOut = Animation(kind: .timing, durationMs: 300, easing: "easeOut")
    public static let easeInOut = Animation(kind: .timing, durationMs: 300, easing: "easeInOut")
    public static let spring = Animation.spring()
    public static let bouncy = Animation.spring(response: 0.45, dampingFraction: 0.65)
    public static let smooth = Animation.spring(response: 0.45, dampingFraction: 1.0)
    public static let snappy = Animation.spring(response: 0.3, dampingFraction: 0.85)

    public static func linear(duration: Double) -> Animation {
        Animation(kind: .timing, durationMs: max(0, duration) * 1000.0, easing: "linear")
    }

    public static func easeIn(duration: Double) -> Animation {
        Animation(kind: .timing, durationMs: max(0, duration) * 1000.0, easing: "easeIn")
    }

    public static func easeOut(duration: Double) -> Animation {
        Animation(kind: .timing, durationMs: max(0, duration) * 1000.0, easing: "easeOut")
    }

    public static func easeInOut(duration: Double) -> Animation {
        Animation(kind: .timing, durationMs: max(0, duration) * 1000.0, easing: "easeInOut")
    }

    public static func spring(
        response: Double = 0.55,
        dampingFraction: Double = 0.825,
        blendDuration: Double = 0
    ) -> Animation {
        let safeResponse = max(0.05, response)
        let safeDampingFrac = max(0.05, dampingFraction)
        let omega = (2.0 * Double.pi) / safeResponse
        let stiffness = omega * omega
        let damping = 2.0 * safeDampingFrac * omega
        return Animation(
            kind: .spring,
            durationMs: safeResponse * 1000.0,
            easing: "spring",
            stiffness: stiffness,
            damping: damping,
            mass: 1.0,
            delayMs: max(0, blendDuration) * 1000.0
        )
    }

    public func delay(_ delay: Double) -> Animation {
        Animation(
            kind: kind,
            durationMs: durationMs,
            easing: easing,
            stiffness: stiffness,
            damping: damping,
            mass: mass,
            delayMs: delayMs + max(0, delay) * 1000.0
        )
    }

    public func speed(_ speed: Double) -> Animation {
        let factor = max(0.01, speed)
        return Animation(
            kind: kind,
            durationMs: durationMs / factor,
            easing: easing,
            stiffness: stiffness * factor * factor,
            damping: damping * factor,
            mass: mass,
            delayMs: delayMs
        )
    }

    internal func toDictionary() -> [String: Any] {
        var dict: [String: Any] = [
            "kind": kind.rawValue,
            "durationMs": durationMs,
            "easing": easing
        ]
        if kind == .spring {
            dict["stiffness"] = stiffness
            dict["damping"] = damping
            dict["mass"] = mass
        }
        if delayMs > 0 {
            dict["delayMs"] = delayMs
        }
        return dict
    }
}

public func withAnimation<Result>(_ animation: Animation? = .default, _ body: () throws -> Result) rethrows -> Result {
    let store = EnvironmentStack.current.stateStore
    let prev = store.activeAnimation
    if let animation {
        store.activeAnimation = animation
    }
    let result = try body()
    if animation == nil {
        store.activeAnimation = prev
    }
    return result
}

public struct AnyTransition: @unchecked Sendable {
    internal let descriptor: [String: Any]

    private init(descriptor: [String: Any]) {
        self.descriptor = descriptor
    }

    public static let identity = AnyTransition(descriptor: ["kind": "identity"])
    public static let opacity = AnyTransition(descriptor: ["kind": "opacity", "fromOpacity": 0.0])
    public static let slide = AnyTransition(descriptor: ["kind": "slide", "edge": "leading"])
    public static let scale = AnyTransition.scale(scale: 0.01, anchor: .center)

    public static func scale(scale: CGFloat, anchor: UnitPoint = .center) -> AnyTransition {
        AnyTransition(descriptor: [
            "kind": "scale",
            "scale": Double(scale),
            "anchorX": Double(anchor.x),
            "anchorY": Double(anchor.y)
        ])
    }

    public static func move(edge: Edge) -> AnyTransition {
        AnyTransition(descriptor: [
            "kind": "move",
            "edge": String(describing: edge)
        ])
    }

    public static func offset(x: CGFloat = 0, y: CGFloat = 0) -> AnyTransition {
        AnyTransition(descriptor: [
            "kind": "offset",
            "x": Double(x),
            "y": Double(y)
        ])
    }

    public func combined(with other: AnyTransition) -> AnyTransition {
        AnyTransition(descriptor: [
            "kind": "combined",
            "first": descriptor,
            "second": other.descriptor
        ])
    }

    public static func asymmetric(insertion: AnyTransition, removal: AnyTransition) -> AnyTransition {
        AnyTransition(descriptor: [
            "kind": "asymmetric",
            "insertion": insertion.descriptor,
            "removal": removal.descriptor
        ])
    }
}

public struct MatchedGeometryProperties: OptionSet, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let position = MatchedGeometryProperties(rawValue: 1 << 0)
    public static let size = MatchedGeometryProperties(rawValue: 1 << 1)
    public static let frame: MatchedGeometryProperties = [.position, .size]
}

@propertyWrapper
public struct Namespace {
    public struct ID: Hashable, Sendable {
        public let rawId: String
        internal init(_ rawId: String) { self.rawId = rawId }
    }

    public let wrappedValue: ID

    public init() {
        self.wrappedValue = ID("ns-\(UUID().uuidString)")
    }
}

public struct GeometryProxy {
    public let size: CGSize
    public let safeAreaInsets: EdgeInsets
    private let globalFrame: CGRect
    private let namedFrames: [String: CGRect]

    public init(
        size: CGSize,
        safeAreaInsets: EdgeInsets = EdgeInsets(),
        globalFrame: CGRect? = nil,
        namedFrames: [String: CGRect] = [:]
    ) {
        self.size = size
        self.safeAreaInsets = safeAreaInsets
        self.globalFrame = globalFrame ?? CGRect(origin: .zero, size: size)
        self.namedFrames = namedFrames
    }

    public func frame(in coordinateSpace: CoordinateSpace) -> CGRect {
        switch coordinateSpace {
        case .local:
            return CGRect(origin: .zero, size: size)
        case .global:
            return globalFrame
        case .named(let name):
            let key = String(describing: name.base)
            if let spaceRect = namedFrames[key] {
                return CGRect(
                    x: globalFrame.origin.x - spaceRect.origin.x,
                    y: globalFrame.origin.y - spaceRect.origin.y,
                    width: size.width,
                    height: size.height
                )
            }
            return CGRect(origin: .zero, size: size)
        }
    }
}

public struct GeometryReader<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let content: (GeometryProxy) -> Content

    public init(@ViewBuilder content: @escaping (GeometryProxy) -> Content) {
        self.content = content
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        // 2-pass proposed-size evaluation: resolve proposed size from parent/frame first,
        // then evaluate content closure with exact GeometryProxy measurements.
        let resolvedSize = context.explicitFrameSize ?? context.proposedSize
        let safeW = max(0.0, Double(resolvedSize.width))
        let safeH = max(0.0, Double(resolvedSize.height))
        let finalSize = CGSize(width: safeW, height: safeH)
        let globalRect = CGRect(origin: context.globalOrigin, size: finalSize)
        let proxy = GeometryProxy(
            size: finalSize,
            safeAreaInsets: context.safeAreaInsets,
            globalFrame: globalRect,
            namedFrames: context.namedCoordinateSpaces
        )
        let childCtx = context
            .withChildPath("GeometryReader")
            .withProposedSize(finalSize, explicit: nil)
        let built = content(proxy)
        let childNode = evaluateOpenPeachView(built, context: childCtx)
        return OpenPeachSceneNode(
            type: "GeometryReader",
            style: OpenPeachStyle(
                width: safeW > 0 ? safeW : nil,
                height: safeH > 0 ? safeH : nil
            ),
            children: flattenTupleChildren(childNode),
            meta: [
                "proposedWidth": safeW,
                "proposedHeight": safeH
            ]
        )
    }
}

public enum NavigationBarItem {
    public enum TitleDisplayMode: String, Sendable {
        case automatic
        case inline
        case large
    }
}

public protocol LabelStyle {}
public struct IconOnlyLabelStyle: LabelStyle {
    public init() {}
}
extension LabelStyle where Self == IconOnlyLabelStyle {
    public static var iconOnly: IconOnlyLabelStyle { IconOnlyLabelStyle() }
}

// MARK: - Primitive Views

public struct Text: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let content: String

    public init(_ content: String) {
        self.content = content
    }

    public init<S: StringProtocol>(_ content: S) {
        self.content = String(content)
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(type: "Text", text: content)
    }
}

public final class UIImage: @unchecked Sendable {
    public let data: Data
    public let size: CGSize
    public let mimeType: String

    public init?(data: Data) {
        guard !data.isEmpty else { return nil }
        self.data = data
        self.mimeType = UIImage.detectMimeType(data)
        self.size = UIImage.detectDimensions(data)
    }

    public func pngData() -> Data? {
        return data
    }

    public var base64DataURI: String {
        return "data:\(mimeType);base64,\(data.base64EncodedString())"
    }

    private static func detectMimeType(_ data: Data) -> String {
        let bytes = [UInt8](data.prefix(12))
        if bytes.count >= 8,
           bytes[0] == 0x89, bytes[1] == 0x50, bytes[2] == 0x4E, bytes[3] == 0x47 {
            return "image/png"
        }
        if bytes.count >= 3, bytes[0] == 0xFF, bytes[1] == 0xD8, bytes[2] == 0xFF {
            return "image/jpeg"
        }
        if bytes.count >= 12,
           bytes[0] == 0x52, bytes[1] == 0x49, bytes[2] == 0x46, bytes[3] == 0x46,
           bytes[8] == 0x57, bytes[9] == 0x45, bytes[10] == 0x42, bytes[11] == 0x50 {
            return "image/webp"
        }
        return "image/png"
    }

    private static func detectDimensions(_ data: Data) -> CGSize {
        let bytes = [UInt8](data.prefix(24))
        // PNG IHDR width (bytes 16..19) & height (bytes 20..23) big-endian
        if bytes.count >= 24,
           bytes[0] == 0x89, bytes[1] == 0x50, bytes[2] == 0x4E, bytes[3] == 0x47 {
            let w = (Int(bytes[16]) << 24) | (Int(bytes[17]) << 16) | (Int(bytes[18]) << 8) | Int(bytes[19])
            let h = (Int(bytes[20]) << 24) | (Int(bytes[21]) << 16) | (Int(bytes[22]) << 8) | Int(bytes[23])
            if w > 0 && h > 0 {
                return CGSize(width: Double(w), height: Double(h))
            }
        }
        return CGSize(width: 120, height: 120)
    }
}

public struct Image: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let name: String?
    public let systemName: String?
    public let uiImage: UIImage?
    public var isResizable: Bool = false

    public init(_ name: String) {
        self.name = name
        self.systemName = nil
        self.uiImage = nil
    }

    public init(decorative name: String) {
        self.name = name
        self.systemName = nil
        self.uiImage = nil
    }

    public init(systemName: String) {
        self.name = nil
        self.systemName = systemName
        self.uiImage = nil
    }

    public init(uiImage: UIImage) {
        self.name = nil
        self.systemName = nil
        self.uiImage = uiImage
    }

    public func resizable() -> Image {
        var copy = self
        copy.isResizable = true
        return copy
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        var meta: [String: Any] = isResizable ? ["resizable": true] : [:]
        if let uiImage {
            meta["imageBase64"] = uiImage.data.base64EncodedString()
            meta["mimeType"] = uiImage.mimeType
            meta["intrinsicWidth"] = Double(uiImage.size.width)
            meta["intrinsicHeight"] = Double(uiImage.size.height)
        }
        return OpenPeachSceneNode(
            type: "Image",
            imageName: name,
            systemImage: systemName,
            meta: meta
        )
    }
}

public struct Spacer: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public init() {}
    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(type: "Spacer")
    }
}

public struct Divider: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public init() {}
    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(type: "Divider")
    }
}

public struct Label<Title: View, Icon: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let titleText: String?
    private let systemImageName: String?

    public init(_ title: String, systemImage: String) where Title == Text, Icon == Image {
        self.titleText = title
        self.systemImageName = systemImage
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(type: "Label", text: titleText, systemImage: systemImageName)
    }
}

public struct Button<LabelView: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let role: ButtonRole?
    public let action: () -> Void
    private let label: LabelView

    public init(action: @escaping () -> Void, @ViewBuilder label: () -> LabelView) {
        self.role = nil
        self.action = action
        self.label = label()
    }

    public init(role: ButtonRole?, action: @escaping () -> Void, @ViewBuilder label: () -> LabelView) {
        self.role = role
        self.action = action
        self.label = label()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let labelNode = evaluateOpenPeachView(label, context: context.withChildPath("label"))
        let labelText = labelNode.text ?? labelNode.children.compactMap(\.text).first
        let actionId = "btn:\(context.structuralPath)"
        context.actionRegistry.register(id: actionId, label: labelText, action: action)
        var meta: [String: Any] = ["actionId": actionId]
        if let role {
            meta["role"] = role.rawValue
        }
        return OpenPeachSceneNode(
            type: "Button",
            text: labelText,
            children: [labelNode],
            meta: meta
        )
    }
}

public struct Toggle<LabelView: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let isOn: Binding<Bool>
    private let label: LabelView

    public init(isOn: Binding<Bool>, @ViewBuilder label: () -> LabelView) {
        self.isOn = isOn
        self.label = label()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let labelNode = evaluateOpenPeachView(label, context: context)
        return OpenPeachSceneNode(
            type: "Toggle",
            text: labelNode.text,
            isOn: isOn.wrappedValue,
            children: [labelNode]
        )
    }
}

internal func flattenTupleChildren(_ node: OpenPeachSceneNode) -> [OpenPeachSceneNode] {
    if node.type == "TupleView" || node.type == "ForEach" || node.type == "Group" {
        return node.children.flatMap { flattenTupleChildren($0) }
    }
    if node.type == "EmptyView" {
        return []
    }
    return [node]
}

public struct HStack<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let alignment: VerticalAlignment
    private let spacing: CGFloat?
    private let content: Content

    public init(alignment: VerticalAlignment = .center, spacing: CGFloat? = nil, @ViewBuilder content: () -> Content) {
        self.alignment = alignment
        self.spacing = spacing
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context)
        var meta: [String: Any] = ["alignment": alignment.rawValue]
        if let spacing { meta["spacing"] = Double(spacing) }
        return OpenPeachSceneNode(type: "HStack", children: flattenTupleChildren(raw), meta: meta)
    }
}

public struct VStack<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let alignment: HorizontalAlignment
    private let spacing: CGFloat?
    private let content: Content

    public init(alignment: HorizontalAlignment = .center, spacing: CGFloat? = nil, @ViewBuilder content: () -> Content) {
        self.alignment = alignment
        self.spacing = spacing
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context.withChildPath("VStack"))
        var meta: [String: Any] = ["alignment": alignment.rawValue]
        if let spacing { meta["spacing"] = Double(spacing) }
        return OpenPeachSceneNode(type: "VStack", children: flattenTupleChildren(raw), meta: meta)
    }
}

public struct ZStack<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let alignment: Alignment
    private let content: Content

    public init(alignment: Alignment = .center, @ViewBuilder content: () -> Content) {
        self.alignment = alignment
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context.withChildPath("ZStack"))
        return OpenPeachSceneNode(
            type: "ZStack",
            style: OpenPeachStyle(alignment: alignment.rawValue),
            children: flattenTupleChildren(raw),
            meta: ["alignment": alignment.rawValue]
        )
    }
}

public struct Group<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context)
        return OpenPeachSceneNode(type: "Group", children: flattenTupleChildren(raw))
    }
}

public struct ScrollView<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let axes: Axis.Set
    private let showsIndicators: Bool
    private let content: Content

    public init(_ axes: Axis.Set = .vertical, showsIndicators: Bool = true, @ViewBuilder content: () -> Content) {
        self.axes = axes
        self.showsIndicators = showsIndicators
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context)
        var meta: [String: Any] = [:]
        if axes.contains(.horizontal) && !axes.contains(.vertical) {
            meta["axis"] = "horizontal"
        }
        if !showsIndicators {
            meta["showsIndicators"] = false
        }
        return OpenPeachSceneNode(type: "ScrollView", children: flattenTupleChildren(raw), meta: meta)
    }
}

public struct List<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context)
        return OpenPeachSceneNode(type: "List", children: flattenTupleChildren(raw))
    }
}

public struct ForEach<Data: RandomAccessCollection, ID: Hashable, Content> {
    public let data: Data
    public let idExtractor: (Data.Element) -> String
    public let content: (Data.Element) -> Content

    public init(_ data: Data, _openPeachIdExtractor: @escaping (Data.Element) -> String, _openPeachContent: @escaping (Data.Element) -> Content) {
        self.data = data
        self.idExtractor = _openPeachIdExtractor
        self.content = _openPeachContent
    }
}

extension ForEach: View, OpenPeachSceneEmit where Content: View {
    public typealias Body = Never

    public init(_ data: Data, @ViewBuilder content: @escaping (Data.Element) -> Content) where Data.Element: Identifiable, ID == Data.Element.ID {
        self.init(data, _openPeachIdExtractor: { String(describing: $0.id) }, _openPeachContent: content)
    }

    public init(_ data: Data, id: KeyPath<Data.Element, ID>, @ViewBuilder content: @escaping (Data.Element) -> Content) {
        self.init(data, _openPeachIdExtractor: { String(describing: $0[keyPath: id]) }, _openPeachContent: content)
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let nodes = data.map { element -> OpenPeachSceneNode in
            let itemCtx = context.withItemId(idExtractor(element))
            let itemView = content(element)
            return evaluateOpenPeachView(itemView, context: itemCtx)
        }
        return OpenPeachSceneNode(type: "ForEach", children: nodes)
    }
}

public struct NavigationLink<LabelView: View, Destination: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let destination: (() -> Destination)?
    private let navValue: AnyHashable?
    private let label: LabelView

    public init(@ViewBuilder destination: @escaping () -> Destination, @ViewBuilder label: @escaping () -> LabelView) {
        self.destination = destination
        self.navValue = nil
        self.label = label()
    }

    public init<P: Hashable>(value: P?, @ViewBuilder label: () -> LabelView) where Destination == EmptyView {
        self.destination = nil
        self.navValue = value.map { AnyHashable($0) }
        self.label = label()
    }

    public init<P: Hashable>(_ title: String, value: P?) where LabelView == Text, Destination == EmptyView {
        self.destination = nil
        self.navValue = value.map { AnyHashable($0) }
        self.label = Text(title)
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let labelNode = evaluateOpenPeachView(label, context: context.withChildPath("navLinkLabel"))
        let labelText = labelNode.text ?? labelNode.children.compactMap(\.text).first
        var meta: [String: Any] = [:]
        if let itemId = context.currentItemId {
            meta["itemId"] = itemId
        }
        if let navValue {
            let actionId = "navlink:\(context.structuralPath):\(String(describing: navValue.base))"
            meta["actionId"] = actionId
            meta["navigationValue"] = String(describing: navValue.base)
            meta["navigationValueType"] = String(describing: type(of: navValue.base))
            if let pathBinding = context.navigationPathBinding {
                let valueToPush = navValue
                context.actionRegistry.register(id: actionId, label: labelText) {
                    var next = pathBinding.wrappedValue
                    next.append(anyHashable: valueToPush)
                    pathBinding.wrappedValue = next
                }
            }
        } else if let destination, let targetDetailId = OpenPeachScreenMode.detailTargetId {
            let matched = (targetDetailId.isEmpty && context.selectedDestination.node == nil)
                || (context.currentItemId == targetDetailId)
            if matched {
                let destNode = evaluateOpenPeachView(destination(), context: context.withChildPath("navDest"))
                context.selectedDestination.node = destNode
                meta["selected"] = true
            }
        }
        return OpenPeachSceneNode(
            type: "NavigationLink",
            text: labelText,
            children: [labelNode],
            meta: meta
        )
    }
}

public struct NavigationSplitView<Sidebar: View, Detail: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let sidebar: Sidebar
    private let detail: Detail

    public init(@ViewBuilder sidebar: () -> Sidebar, @ViewBuilder detail: () -> Detail) {
        self.sidebar = sidebar()
        self.detail = detail()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let sidebarNode = evaluateOpenPeachView(sidebar, context: context)
        if let destNode = context.selectedDestination.node {
            return OpenPeachSceneNode(
                type: "NavigationSplitView",
                navigationTitle: destNode.navigationTitle ?? sidebarNode.navigationTitle,
                children: [destNode],
                meta: [
                    "activeScreen": "detail",
                    "backTitle": sidebarNode.navigationTitle ?? "Back",
                    "targetId": OpenPeachScreenMode.detailTargetId ?? ""
                ]
            )
        }
        let detailNode = evaluateOpenPeachView(detail, context: context)
        return OpenPeachSceneNode(
            type: "NavigationSplitView",
            navigationTitle: sidebarNode.navigationTitle,
            children: [sidebarNode],
            meta: [
                "activeScreen": OpenPeachScreenMode.isFavorites ? "favorites" : "list",
                "detailPlaceholder": detailNode.text ?? ""
            ]
        )
    }
}

// MARK: - Modifier Wrappers & View Extensions

public struct EnvironmentObjectModifier<Content: View, T: AnyObject & Observable>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    let content: Content
    let object: T
    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let nextCtx = context.withObject(object)
        return evaluateOpenPeachView(content, context: nextCtx)
    }
}

public struct EnvironmentValueModifier<Content: View, V>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    let content: Content
    let keyPath: WritableKeyPath<EnvironmentValues, V>
    let value: V
    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let nextCtx = context.withEnvironmentValue(keyPath, value)
        return evaluateOpenPeachView(content, context: nextCtx)
    }
}

public struct ModifiedView<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    let content: Content
    let contextTransform: ((OpenPeachEvalContext) -> OpenPeachEvalContext)?
    let transform: (inout OpenPeachSceneNode) -> Void
    public var body: Never { fatalError() }

    public init(
        content: Content,
        contextTransform: ((OpenPeachEvalContext) -> OpenPeachEvalContext)? = nil,
        transform: @escaping (inout OpenPeachSceneNode) -> Void
    ) {
        self.content = content
        self.contextTransform = contextTransform
        self.transform = transform
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let evalCtx = contextTransform?(context) ?? context
        var node = evaluateOpenPeachView(content, context: evalCtx)
        transform(&node)
        if let activeAnim = evalCtx.activeAnimation, node.meta["animation"] == nil {
            if node.style.opacity != nil || node.style.scale != nil || node.style.rotate != nil
                || node.style.offsetX != nil || node.style.offsetY != nil
                || node.meta["transition"] != nil || node.meta["matchedGeometry"] != nil {
                node.meta["animation"] = activeAnim.toDictionary()
            }
        }
        return node
    }
}

extension View {
    public func environment<T: AnyObject & Observable>(_ object: T) -> EnvironmentObjectModifier<Self, T> {
        EnvironmentObjectModifier(content: self, object: object)
    }

    public func environment<V>(
        _ keyPath: WritableKeyPath<EnvironmentValues, V>,
        _ value: V
    ) -> EnvironmentValueModifier<Self, V> {
        EnvironmentValueModifier(content: self, keyPath: keyPath, value: value)
    }

    public func preferredColorScheme(_ colorScheme: ColorScheme?) -> EnvironmentValueModifier<Self, ColorScheme> {
        EnvironmentValueModifier(
            content: self,
            keyPath: \.colorScheme,
            value: colorScheme ?? EnvironmentValues.defaultColorScheme
        )
    }

    public func frame(width: CGFloat? = nil, height: CGFloat? = nil, alignment: Alignment = .center) -> ModifiedView<Self> {
        ModifiedView(
            content: self,
            contextTransform: { ctx in
                let nextW = width ?? ctx.proposedSize.width
                let nextH = height ?? ctx.proposedSize.height
                let nextSize = CGSize(width: max(0, nextW), height: max(0, nextH))
                let explicit: CGSize? = (width != nil || height != nil) ? nextSize : ctx.explicitFrameSize
                return ctx.withProposedSize(nextSize, explicit: explicit)
            }
        ) { node in
            if let width { node.style.width = Double(width) }
            if let height { node.style.height = Double(height) }
            node.style.alignment = alignment.rawValue
        }
    }

    public func frame(
        minWidth: CGFloat? = nil,
        idealWidth: CGFloat? = nil,
        maxWidth: CGFloat? = nil,
        minHeight: CGFloat? = nil,
        idealHeight: CGFloat? = nil,
        maxHeight: CGFloat? = nil,
        alignment: Alignment = .center
    ) -> ModifiedView<Self> {
        ModifiedView(
            content: self,
            contextTransform: { ctx in
                let nextW: CGFloat
                if let maxWidth, maxWidth.isFinite {
                    nextW = min(ctx.proposedSize.width, maxWidth)
                } else if let idealWidth, idealWidth.isFinite {
                    nextW = idealWidth
                } else if let minWidth, minWidth.isFinite {
                    nextW = max(ctx.proposedSize.width, minWidth)
                } else {
                    nextW = ctx.proposedSize.width
                }
                let nextH: CGFloat
                if let maxHeight, maxHeight.isFinite {
                    nextH = min(ctx.proposedSize.height, maxHeight)
                } else if let idealHeight, idealHeight.isFinite {
                    nextH = idealHeight
                } else if let minHeight, minHeight.isFinite {
                    nextH = max(ctx.proposedSize.height, minHeight)
                } else {
                    nextH = ctx.proposedSize.height
                }
                return ctx.withProposedSize(CGSize(width: max(0, nextW), height: max(0, nextH)))
            }
        ) { node in
            if let maxWidth, maxWidth == .infinity {
                node.style.width = nil
                node.meta["maxWidth"] = "infinity"
            } else if let maxWidth, maxWidth.isFinite {
                node.style.width = Double(maxWidth)
            }
            if let maxHeight, maxHeight == .infinity {
                node.style.height = nil
                node.meta["maxHeight"] = "infinity"
            } else if let maxHeight, maxHeight.isFinite {
                node.style.height = Double(maxHeight)
            }
            node.style.alignment = alignment.rawValue
        }
    }

    public func opacity(_ opacity: Double) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.style.opacity = max(0.0, min(1.0, opacity))
        }
    }

    public func scaleEffect(_ s: CGFloat, anchor: UnitPoint = .center) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.style.scale = Double(s)
            node.meta["anchorX"] = Double(anchor.x)
            node.meta["anchorY"] = Double(anchor.y)
        }
    }

    public func rotationEffect(_ angle: Angle, anchor: UnitPoint = .center) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.style.rotate = angle.radians
            node.meta["anchorX"] = Double(anchor.x)
            node.meta["anchorY"] = Double(anchor.y)
        }
    }

    public func animation<V: Equatable>(_ animation: Animation?, value: V) -> ModifiedView<Self> {
        ModifiedView(
            content: self,
            contextTransform: { ctx in
                ctx.withAnimation(animation)
            }
        ) { node in
            if let animation {
                node.meta["animation"] = animation.toDictionary()
            } else {
                node.meta.removeValue(forKey: "animation")
            }
        }
    }

    public func transition(_ t: AnyTransition) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["transition"] = t.descriptor
        }
    }

    public func matchedGeometryEffect<ID: Hashable>(
        id: ID,
        in namespace: Namespace.ID,
        properties: MatchedGeometryProperties = .frame,
        anchor: UnitPoint = .center,
        isSource: Bool = true
    ) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["matchedGeometry"] = [
                "id": String(describing: id),
                "namespace": namespace.rawId,
                "isSource": isSource,
                "properties": properties.rawValue,
                "anchorX": Double(anchor.x),
                "anchorY": Double(anchor.y)
            ]
        }
    }

    public func coordinateSpace<T: Hashable>(name: T) -> ModifiedView<Self> {
        let key = String(describing: name)
        return ModifiedView(
            content: self,
            contextTransform: { ctx in
                let rect = CGRect(origin: ctx.globalOrigin, size: ctx.explicitFrameSize ?? ctx.proposedSize)
                return ctx.withNamedCoordinateSpace(key, frame: rect)
            }
        ) { node in
            node.meta["coordinateSpace"] = key
        }
    }

    public func foregroundStyle<S: ShapeStyle>(_ style: S) -> ModifiedView<Self> {
        let hex = (style as? Color)?.hex ?? "#000000"
        return ModifiedView(content: self) { node in
            node.style.color = hex
        }
    }

    public func foregroundStyle(_ color: Color) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.style.color = color.hex
        }
    }

    public func font(_ font: Font?) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            if let font {
                node.style.fontSize = font.size
                node.style.fontWeight = font.weight
            }
        }
    }

    public func padding(_ edges: Edge.Set = .all, _ length: CGFloat? = nil) -> ModifiedView<Self> {
        let val = Double(length ?? 16)
        return ModifiedView(content: self) { node in
            if edges.contains(.top) { node.style.paddingTop = val }
            if edges.contains(.bottom) { node.style.paddingBottom = val }
            if edges.contains(.leading) { node.style.paddingLeft = val }
            if edges.contains(.trailing) { node.style.paddingRight = val }
        }
    }

    public func padding(_ length: CGFloat) -> ModifiedView<Self> {
        padding(.all, length)
    }

    public func offset(x: CGFloat = 0, y: CGFloat = 0) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.style.offsetX = Double(x)
            node.style.offsetY = Double(y)
        }
    }

    public func clipShape<S: Shape>(_ shape: S) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["clipShape"] = shape.shapeName
        }
    }

    public func overlay<V: View>(alignment: Alignment = .center, @ViewBuilder content: () -> V) -> ModifiedView<Self> {
        let overlayView = content()
        return ModifiedView(content: self) { node in
            let overlayNode = evaluateOpenPeachView(overlayView, context: EnvironmentStack.current)
            node.meta["overlay"] = overlayNode.toDictionary()
        }
    }

    public func shadow(radius: CGFloat) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.style.shadowRadius = Double(radius)
        }
    }

    public func listRowInsets(_ insets: EdgeInsets?) -> ModifiedView<Self> {
        ModifiedView(content: self) { _ in }
    }

    public func navigationTitle(_ title: String) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.navigationTitle = title
        }
    }

    public func navigationBarTitleDisplayMode(_ displayMode: NavigationBarItem.TitleDisplayMode) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["navigationBarTitleDisplayMode"] = displayMode.rawValue
        }
    }

    public func labelStyle<S: LabelStyle>(_ style: S) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["labelStyle"] = String(describing: S.self)
        }
    }

    public func tabItem<V: View>(@ViewBuilder _ label: () -> V) -> ModifiedView<Self> {
        let labelView = label()
        return ModifiedView(content: self) { node in
            let labelNode = evaluateOpenPeachView(labelView, context: EnvironmentStack.current)
            if let text = labelNode.text {
                node.meta["tabTitle"] = text
            }
            if let sysImg = labelNode.systemImage {
                node.meta["tabSystemImage"] = sysImg
            }
            for child in labelNode.children {
                if let text = child.text, node.meta["tabTitle"] == nil {
                    node.meta["tabTitle"] = text
                }
                if let sysImg = child.systemImage, node.meta["tabSystemImage"] == nil {
                    node.meta["tabSystemImage"] = sysImg
                }
            }
        }
    }

    public func tag(_ value: Int) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["tabTag"] = value
            node.meta["tabId"] = "tab-\(value)"
        }
    }

    public func tag(_ value: String) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["tabId"] = value
        }
    }

    public func sheet<Content: View>(
        isPresented: Binding<Bool>,
        onDismiss: (() -> Void)? = nil,
        @ViewBuilder content: () -> Content
    ) -> ModifiedView<Self> {
        let presented = isPresented.wrappedValue
        let sheetView = presented ? content() : nil
        return ModifiedView(content: self) { node in
            if presented, let sheetView {
                let ctx = EnvironmentStack.current
                let dismissId = "sheet:dismiss"
                let scopedDismissId = "sheet:dismiss:\(ctx.structuralPath)"
                let dismissAction: () -> Void = {
                    isPresented.wrappedValue = false
                    onDismiss?()
                }
                ctx.actionRegistry.register(id: dismissId, action: dismissAction)
                ctx.actionRegistry.register(id: scopedDismissId, action: dismissAction)
                let sheetNode = evaluateOpenPeachView(sheetView, context: ctx.withChildPath("sheet"))
                node.meta["sheet"] = [
                    "isPresented": true,
                    "presentationStyle": "sheet",
                    "dismissActionId": dismissId,
                    "content": sheetNode.toDictionary()
                ]
            }
        }
    }

    public func fullScreenCover<Content: View>(
        isPresented: Binding<Bool>,
        @ViewBuilder content: () -> Content
    ) -> ModifiedView<Self> {
        let presented = isPresented.wrappedValue
        let coverView = presented ? content() : nil
        return ModifiedView(content: self) { node in
            if presented, let coverView {
                let ctx = EnvironmentStack.current
                let dismissId = "fullScreenCover:dismiss"
                let scopedDismissId = "fullScreenCover:dismiss:\(ctx.structuralPath)"
                let dismissAction: () -> Void = { isPresented.wrappedValue = false }
                ctx.actionRegistry.register(id: dismissId, action: dismissAction)
                ctx.actionRegistry.register(id: scopedDismissId, action: dismissAction)
                let coverNode = evaluateOpenPeachView(coverView, context: ctx.withChildPath("fullScreenCover"))
                node.meta["sheet"] = [
                    "isPresented": true,
                    "presentationStyle": "fullScreenCover",
                    "dismissActionId": dismissId,
                    "content": coverNode.toDictionary()
                ]
            }
        }
    }

    public func alert(
        _ title: String,
        isPresented: Binding<Bool>,
        message: String? = nil,
        buttons: [OpenPeachAlertButton] = [OpenPeachAlertButton(text: "OK", style: "default")]
    ) -> ModifiedView<Self> {
        let presented = isPresented.wrappedValue
        return ModifiedView(content: self) { node in
            if presented {
                let ctx = EnvironmentStack.current
                let dismissId = "alert:dismiss"
                let dismissAction: () -> Void = { isPresented.wrappedValue = false }
                ctx.actionRegistry.register(id: dismissId, action: dismissAction)
                var buttonDicts: [[String: Any]] = []
                for (idx, btn) in buttons.enumerated() {
                    let btnActionId = "alert:btn:\(idx):\(btn.text)"
                    ctx.actionRegistry.register(id: btnActionId, label: btn.text, action: dismissAction)
                    buttonDicts.append([
                        "text": btn.text,
                        "style": btn.style,
                        "actionId": btnActionId
                    ])
                }
                var alertDict: [String: Any] = [
                    "isPresented": true,
                    "presentationStyle": "alert",
                    "title": title,
                    "dismissActionId": dismissId,
                    "buttons": buttonDicts
                ]
                if let message {
                    alertDict["message"] = message
                }
                node.meta["alert"] = alertDict
            }
        }
    }

    public func onLongPressGesture(
        minimumDuration: Double = 0.5,
        perform action: @escaping () -> Void = {}
    ) -> ModifiedView<Self> {
        _ = action
        return ModifiedView(content: self) { node in
            node.meta["onLongPressGesture"] = [
                "minimumDuration": minimumDuration
            ]
        }
    }

    public func gesture(_ gesture: DragGesture) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["dragGesture"] = [
                "minimumDistance": Double(gesture.minimumDistance)
            ]
        }
    }

    public func gesture(_ gesture: LongPressGesture) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["onLongPressGesture"] = [
                "minimumDuration": gesture.minimumDuration
            ]
        }
    }
}

// MARK: - Gesture Recognizers (LongPressGesture & DragGesture)

public struct LongPressGesture {
    public var minimumDuration: Double

    public init(minimumDuration: Double = 0.5) {
        self.minimumDuration = minimumDuration
    }
}

public struct DragGesture {
    public struct Value {
        public var location: (x: Double, y: Double)
        public var startLocation: (x: Double, y: Double)
        public var translation: CGSize

        public init(
            location: (x: Double, y: Double) = (0, 0),
            startLocation: (x: Double, y: Double) = (0, 0),
            translation: CGSize = .zero
        ) {
            self.location = location
            self.startLocation = startLocation
            self.translation = translation
        }

        public init(
            location: (x: Double, y: Double) = (0, 0),
            startLocation: (x: Double, y: Double) = (0, 0),
            translation: (width: Double, height: Double)
        ) {
            self.location = location
            self.startLocation = startLocation
            self.translation = CGSize(width: translation.width, height: translation.height)
        }
    }

    public var minimumDistance: CGFloat
    private var changedHandler: ((Value) -> Void)?
    private var endedHandler: ((Value) -> Void)?

    public init(minimumDistance: CGFloat = 10) {
        self.minimumDistance = minimumDistance
    }

    public func onChanged(_ action: @escaping (Value) -> Void) -> DragGesture {
        var copy = self
        copy.changedHandler = action
        return copy
    }

    public func onEnded(_ action: @escaping (Value) -> Void) -> DragGesture {
        var copy = self
        copy.endedHandler = action
        return copy
    }
}

// MARK: - Multi-Level NavigationStack, TabView & Alert Button Support

public struct OpenPeachAlertButton {
    public let text: String
    public let style: String

    public init(text: String, style: String = "default") {
        self.text = text
        self.style = style
    }
}

public struct NavigationPath: Equatable {
    public private(set) var elements: [AnyHashable] = []

    public init() {}

    public init<S: Sequence>(_ elements: S) where S.Element: Hashable {
        self.elements = elements.map { AnyHashable($0) }
    }

    public var count: Int { elements.count }
    public var isEmpty: Bool { elements.isEmpty }

    public mutating func append<V: Hashable>(_ value: V) {
        elements.append(AnyHashable(value))
    }

    public mutating func append(anyHashable value: AnyHashable) {
        elements.append(value)
    }

    public mutating func removeLast(_ k: Int = 1) {
        guard k > 0 else { return }
        if k >= elements.count {
            elements.removeAll()
        } else {
            elements.removeLast(k)
        }
    }

    public var descriptionElements: [String] {
        elements.map { String(describing: $0.base) }
    }
}

public struct NavigationStack<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let path: Binding<NavigationPath>?
    private let root: Content

    public init(@ViewBuilder root: () -> Content) {
        self.path = nil
        self.root = root()
    }

    public init(path: Binding<NavigationPath>, @ViewBuilder root: () -> Content) {
        self.path = path
        self.root = root()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let stackKey = "\(context.structuralPath)/NavigationStack.internalPath"
        let effectivePathBinding: Binding<NavigationPath>
        if let path {
            effectivePathBinding = path
        } else {
            let box = context.stateStore.box(forKey: stackKey, initial: { NavigationPath() })
            effectivePathBinding = Binding(
                get: { box.value },
                set: { box.value = $0 }
            )
        }

        let destinations = OpenPeachNavigationDestinationRegistry()
        let navCtx = context
            .withChildPath("NavigationStack")
            .withNavigation(path: effectivePathBinding, destinations: destinations)

        navCtx.actionRegistry.register(id: "nav:back", label: "Back") {
            var next = effectivePathBinding.wrappedValue
            next.removeLast(1)
            effectivePathBinding.wrappedValue = next
        }

        let rootNode = evaluateOpenPeachView(root, context: navCtx)
        let currentPath = effectivePathBinding.wrappedValue
        let routeStrings = currentPath.descriptionElements

        var meta: [String: Any] = [
            "depth": currentPath.count,
            "path": routeStrings
        ]

        // Type-erased NavigationPath destination resolution via .navigationDestination(for:)
        if let topValue = currentPath.elements.last {
            meta["activeScreen"] = "detail"
            meta["backTitle"] = rootNode.navigationTitle ?? "Back"
            if let resolvedDest = destinations.resolve(topValue, context: navCtx) {
                return OpenPeachSceneNode(
                    type: "NavigationStack",
                    navigationTitle: resolvedDest.navigationTitle ?? String(describing: topValue.base),
                    children: [resolvedDest],
                    meta: meta
                )
            } else {
                let typeName = String(describing: type(of: topValue.base))
                let fallbackNode = OpenPeachSceneNode(
                    type: "VStack",
                    children: [
                        OpenPeachSceneNode(
                            type: "Text",
                            text: "No navigationDestination registered for \(typeName)"
                        )
                    ],
                    meta: [
                        "unregisteredDestination": true,
                        "destinationType": typeName,
                        "destinationValue": String(describing: topValue.base)
                    ]
                )
                meta["unregisteredDestination"] = true
                meta["destinationType"] = typeName
                return OpenPeachSceneNode(
                    type: "NavigationStack",
                    navigationTitle: typeName,
                    children: [fallbackNode],
                    meta: meta
                )
            }
        }

        if let destNode = navCtx.selectedDestination.node {
            meta["depth"] = max(1, currentPath.count)
            meta["activeScreen"] = "detail"
            return OpenPeachSceneNode(
                type: "NavigationStack",
                navigationTitle: destNode.navigationTitle ?? rootNode.navigationTitle,
                children: [destNode],
                meta: meta
            )
        }
        return OpenPeachSceneNode(
            type: "NavigationStack",
            navigationTitle: routeStrings.last ?? rootNode.navigationTitle,
            children: [rootNode],
            meta: meta
        )
    }
}

public struct TabView<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let selection: Binding<Int>?
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.selection = nil
        self.content = content()
    }

    public init(selection: Binding<Int>, @ViewBuilder content: () -> Content) {
        self.selection = selection
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context)
        let tabs = flattenTupleChildren(raw)
        let selectedIndex = selection?.wrappedValue ?? 0
        return OpenPeachSceneNode(
            type: "TabView",
            children: tabs,
            meta: ["selectedIndex": selectedIndex]
        )
    }
}

// MARK: - Generic SwiftUI Forms, Controls, Formatters & Modifiers

public enum CoordinateSpace {
    case global
    case local
    case named(AnyHashable)
}

@propertyWrapper
public struct FocusState<Value: Hashable> {
    public struct Binding {
        private let get: () -> Value
        private let set: (Value) -> Void

        public init(get: @escaping () -> Value, set: @escaping (Value) -> Void) {
            self.get = get
            self.set = set
        }

        public var wrappedValue: Value {
            get { get() }
            nonmutating set { set(newValue) }
        }
    }

    private final class Box {
        var value: Value
        init(_ value: Value) { self.value = value }
    }

    private let box: Box

    public init() where Value == Bool {
        self.box = Box(false)
    }

    public init<T: Hashable>() where Value == T? {
        self.box = Box(nil)
    }

    public var wrappedValue: Value {
        get { box.value }
        nonmutating set { box.value = newValue }
    }

    public var projectedValue: Binding {
        Binding(get: { self.box.value }, set: { self.box.value = $0 })
    }
}

extension Shape where Self == Circle {
    public static var circle: Circle { Circle() }
}

extension Shape where Self == Capsule {
    public static var capsule: Capsule { Capsule() }
}

public enum UIKeyboardType: Int, Sendable {
    case `default` = 0
    case numberPad = 4
    case decimalPad = 8
    case emailAddress = 7
}

public protocol PickerStyle {}
public struct AutomaticPickerStyle: PickerStyle { public init() {} }
public struct SegmentedPickerStyle: PickerStyle { public init() {} }
public struct MenuPickerStyle: PickerStyle { public init() {} }
public struct WheelPickerStyle: PickerStyle { public init() {} }
public struct NavigationLinkPickerStyle: PickerStyle { public init() {} }

extension PickerStyle where Self == AutomaticPickerStyle {
    public static var automatic: AutomaticPickerStyle { AutomaticPickerStyle() }
}
extension PickerStyle where Self == SegmentedPickerStyle {
    public static var segmented: SegmentedPickerStyle { SegmentedPickerStyle() }
}
extension PickerStyle where Self == MenuPickerStyle {
    public static var menu: MenuPickerStyle { MenuPickerStyle() }
}
extension PickerStyle where Self == WheelPickerStyle {
    public static var wheel: WheelPickerStyle { WheelPickerStyle() }
}
extension PickerStyle where Self == NavigationLinkPickerStyle {
    public static var navigationLink: NavigationLinkPickerStyle { NavigationLinkPickerStyle() }
}

public struct ScrollBounceBehavior: Sendable {
    public let name: String
    public static let automatic = ScrollBounceBehavior(name: "automatic")
    public static let always = ScrollBounceBehavior(name: "always")
    public static let basedOnSize = ScrollBounceBehavior(name: "basedOnSize")
}

// MARK: - Format Styles (.currency, .percent)

public struct OpenPeachCurrencyFormatStyle<V>: Sendable {
    public let code: String
    public init(code: String) { self.code = code }
}

public struct OpenPeachPercentFormatStyle<V>: Sendable {
    public init() {}
}

public protocol OpenPeachFormatStyle {
    associatedtype FormatInput
    func openPeachFormat(_ value: FormatInput) -> String
}

private func formatCurrencyValue(_ amount: Double, code: String) -> String {
    let symbol: String
    switch code.uppercased() {
    case "USD": symbol = "$"
    case "EUR": symbol = "€"
    case "GBP": symbol = "£"
    case "JPY": symbol = "¥"
    case "KRW": symbol = "₩"
    default: symbol = "$"
    }
    let rounded = (amount * 100.0).rounded() / 100.0
    let isNeg = rounded < 0
    let absVal = abs(rounded)
    let whole = Int(absVal)
    let cents = Int(((absVal - Double(whole)) * 100.0).rounded())
    let centsStr = cents < 10 ? "0\(cents)" : "\(cents)"
    return "\(isNeg ? "-" : "")\(symbol)\(whole).\(centsStr)"
}

extension OpenPeachCurrencyFormatStyle: OpenPeachFormatStyle where V == Double {
    public typealias FormatInput = Double
    public func openPeachFormat(_ value: Double) -> String {
        formatCurrencyValue(value, code: code)
    }
}

public struct OpenPeachDecimalCurrencyFormatStyle: OpenPeachFormatStyle, Sendable {
    public typealias FormatInput = Decimal
    public let code: String
    public init(code: String) { self.code = code }
    public func openPeachFormat(_ value: Decimal) -> String {
        let dbl = Double(value.description) ?? 0.0
        return formatCurrencyValue(dbl, code: code)
    }
}

extension OpenPeachPercentFormatStyle: OpenPeachFormatStyle where V == Int {
    public typealias FormatInput = Int
    public func openPeachFormat(_ value: Int) -> String {
        "\(value)%"
    }
}

extension OpenPeachFormatStyle where Self == OpenPeachCurrencyFormatStyle<Double> {
    public static func currency(code: String) -> OpenPeachCurrencyFormatStyle<Double> {
        OpenPeachCurrencyFormatStyle<Double>(code: code)
    }
}

extension OpenPeachFormatStyle where Self == OpenPeachDecimalCurrencyFormatStyle {
    public static func currency(code: String) -> OpenPeachDecimalCurrencyFormatStyle {
        OpenPeachDecimalCurrencyFormatStyle(code: code)
    }
}

extension OpenPeachFormatStyle where Self == OpenPeachPercentFormatStyle<Int> {
    public static var percent: OpenPeachPercentFormatStyle<Int> {
        OpenPeachPercentFormatStyle<Int>()
    }
}

extension Text {
    public init<F: OpenPeachFormatStyle>(_ input: F.FormatInput, format: F) {
        self.init(format.openPeachFormat(input))
    }

    public func italic() -> Text {
        self
    }

    public func font(_ font: Font) -> Text {
        _ = font
        return self
    }

    public static func + (lhs: Text, rhs: Text) -> Text {
        let l = lhs.emitOpenPeachNode(context: OpenPeachEvalContext()).text ?? ""
        let r = rhs.emitOpenPeachNode(context: OpenPeachEvalContext()).text ?? ""
        return Text(l + r)
    }
}

extension String.StringInterpolation {
    public mutating func appendInterpolation<F: OpenPeachFormatStyle>(_ value: F.FormatInput, format: F) {
        appendLiteral(format.openPeachFormat(value))
    }
}

// MARK: - Form, Section, TextField, Picker, Stepper, AsyncImage, ProgressView

public struct Form<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context)
        return OpenPeachSceneNode(type: "Form", children: flattenTupleChildren(raw))
    }
}

public struct Section<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let headerTitle: String?
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.headerTitle = nil
        self.content = content()
    }

    public init(_ title: String, @ViewBuilder content: () -> Content) {
        self.headerTitle = title
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context)
        var meta: [String: Any] = [:]
        if let headerTitle {
            meta["header"] = headerTitle
        }
        return OpenPeachSceneNode(
            type: "Section",
            text: headerTitle,
            children: flattenTupleChildren(raw),
            meta: meta
        )
    }
}

public struct TextField: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let title: String
    public let formattedValue: String

    public init(_ title: String, text: Binding<String>) {
        self.title = title
        self.formattedValue = text.wrappedValue
    }

    public init<F: OpenPeachFormatStyle>(_ title: String, value: Binding<F.FormatInput>, format: F) {
        self.title = title
        self.formattedValue = format.openPeachFormat(value.wrappedValue)
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(
            type: "TextField",
            text: formattedValue.isEmpty ? title : formattedValue,
            meta: [
                "placeholder": title,
                "value": formattedValue
            ]
        )
    }
}

public struct TextEditor: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let text: String

    public init(text: Binding<String>) {
        self.text = text.wrappedValue
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(
            type: "TextField",
            text: text,
            meta: [
                "multiline": "true",
                "value": text
            ]
        )
    }
}

public struct Menu<Label: View, Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let label: Label
    private let content: Content

    public init(@ViewBuilder content: () -> Content, @ViewBuilder label: () -> Label) {
        self.content = content()
        self.label = label()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let labelNode = evaluateOpenPeachView(label, context: context)
        let contentNode = evaluateOpenPeachView(content, context: context)
        var node = labelNode
        node.meta["role"] = "menu"
        node.meta["menuChildCount"] = String(flattenTupleChildren(contentNode).count)
        return node
    }
}

extension Menu where Label == Text {
    public init(_ title: String, @ViewBuilder content: () -> Content) {
        self.init(content: content, label: { Text(title) })
    }
}

extension Menu where Label == SwiftUI.Label<Text, Image> {
    public init(_ title: String, systemImage: String, @ViewBuilder content: () -> Content) {
        self.init(content: content, label: { SwiftUI.Label(title, systemImage: systemImage) })
    }
}

public struct Picker<SelectionValue: Hashable, Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let title: String
    public let selection: Binding<SelectionValue>
    private let content: Content

    public init(_ title: String, selection: Binding<SelectionValue>, @ViewBuilder content: () -> Content) {
        self.title = title
        self.selection = selection
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context)
        let children = flattenTupleChildren(raw)
        var optionLabels: [String] = []
        var optionIds: [String] = []
        func collect(_ nodes: [OpenPeachSceneNode]) {
            for n in nodes {
                if n.type == "ForEach" || n.type == "TupleView" {
                    collect(n.children)
                } else if let txt = n.text {
                    optionLabels.append(txt)
                    optionIds.append((n.meta["itemId"] as? String) ?? txt)
                }
            }
        }
        collect(children)
        let selStr = String(describing: selection.wrappedValue)
        var selectedLabel = optionLabels.first ?? selStr
        var selectedIndex = 0
        if let idx = optionIds.firstIndex(of: selStr) {
            selectedIndex = idx
            selectedLabel = optionLabels[idx]
        } else if let idx = optionLabels.firstIndex(where: { $0 == selStr || $0 == "\(selStr)%" }) {
            selectedIndex = idx
            selectedLabel = optionLabels[idx]
        } else if let intVal = selection.wrappedValue as? Int, intVal >= 0, intVal < optionLabels.count {
            selectedIndex = intVal
            selectedLabel = optionLabels[intVal]
        }
        return OpenPeachSceneNode(
            type: "Picker",
            text: title,
            children: [],
            meta: [
                "selectedLabel": selectedLabel,
                "selectedIndex": selectedIndex,
                "selectedValue": selStr,
                "options": optionLabels
            ]
        )
    }
}

public struct Stepper: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let title: String
    public let value: Binding<Int>

    public init(_ title: String, value: Binding<Int>, in bounds: ClosedRange<Int>) {
        self.title = title
        self.value = value
        _ = bounds
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(
            type: "Stepper",
            text: title,
            meta: ["value": value.wrappedValue]
        )
    }
}

public struct ProgressView: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public init() {}
    public var body: Never { fatalError() }
    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(type: "ProgressView")
    }
}

public struct AsyncImage<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let url: URL?
    private let contentNode: Content

    public init<I: View>(
        url: URL?,
        scale: Double = 1,
        @ViewBuilder content: @escaping (Image) -> I,
        @ViewBuilder placeholder: @escaping () -> Content
    ) {
        self.url = url
        _ = scale
        _ = content
        self.contentNode = placeholder()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        var meta: [String: Any] = [:]
        if let url { meta["url"] = url.absoluteString }
        return OpenPeachSceneNode(
            type: "AsyncImage",
            children: [evaluateOpenPeachView(contentNode, context: context)],
            meta: meta
        )
    }
}

extension ForEach where Data == Range<Int>, ID == Int, Content: View {
    public init(_ data: Range<Int>, @ViewBuilder content: @escaping (Int) -> Content) {
        self.init(data, id: \.self, content: content)
    }

    public func onDelete(perform action: ((IndexSet) -> Void)?) -> ModifiedView<Self> {
        _ = action
        return ModifiedView(content: self) { node in
            node.meta["onDelete"] = true
        }
    }
}

extension ForEach where Content: View {
    public func onDelete(perform action: ((IndexSet) -> Void)?) -> ModifiedView<Self> {
        _ = action
        return ModifiedView(content: self) { node in
            node.meta["onDelete"] = true
        }
    }
}

extension NavigationLink where LabelView == Text {
    public init(_ title: String, @ViewBuilder destination: @escaping () -> Destination) {
        self.init(destination: destination, label: { Text(title) })
    }
}

extension Button where LabelView == Text {
    public init(_ title: String, action: @escaping () -> Void) {
        self.init(action: action, label: { Text(title) })
    }

    public init(_ title: String, role: ButtonRole?, action: @escaping () -> Void) {
        self.init(role: role, action: action, label: { Text(title) })
    }
}

extension Button where LabelView == Label<Text, Image> {
    public init(_ title: String, systemImage: String, action: @escaping () -> Void) {
        self.init(action: action, label: { Label(title, systemImage: systemImage) })
    }
}

extension Toggle where LabelView == Text {
    public init(_ title: String, isOn: Binding<Bool>) {
        self.init(isOn: isOn, label: { Text(title) })
    }
}

extension Image {
    public func scaledToFit() -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["contentMode"] = "contain"
        }
    }
}

extension View {
    public func keyboardType(_ type: UIKeyboardType) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["keyboardType"] = type.rawValue
        }
    }

    public func focused<V: Hashable>(_ binding: FocusState<V>.Binding) -> ModifiedView<Self> {
        _ = binding
        return ModifiedView(content: self) { _ in }
    }

    public func pickerStyle<S: PickerStyle>(_ style: S) -> ModifiedView<Self> {
        let styleName: String
        if style is SegmentedPickerStyle {
            styleName = "segmented"
        } else if style is WheelPickerStyle {
            styleName = "wheel"
        } else if style is MenuPickerStyle {
            styleName = "menu"
        } else if style is NavigationLinkPickerStyle {
            styleName = "navigationLink"
        } else {
            styleName = "automatic"
        }
        return ModifiedView(content: self) { node in
            node.meta["pickerStyle"] = styleName
        }
    }

    public func toolbar<Content: View>(@ViewBuilder content: () -> Content) -> ModifiedView<Self> {
        let built = content()
        return ModifiedView(content: self) { node in
            let evaluated = evaluateOpenPeachView(built, context: EnvironmentStack.current)
            let items = flattenTupleChildren(evaluated).filter { $0.type != "EmptyView" }
            if !items.isEmpty {
                node.meta["toolbarItems"] = items.map { $0.toDictionary() }
            }
        }
    }

    public func disabled(_ disabled: Bool) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["disabled"] = disabled
        }
    }

    public func scrollBounceBehavior(_ behavior: ScrollBounceBehavior) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["scrollBounceBehavior"] = behavior.name
        }
    }

    public func task(_ action: @escaping () async -> Void) -> ModifiedView<Self> {
        _ = action
        return ModifiedView(content: self) { _ in }
    }
}

public struct IdentifiedView<Content: View, ID: Hashable>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    let content: Content
    let idValue: ID

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let idStr = String(describing: idValue)
        var node = evaluateOpenPeachView(content, context: context.withExplicitId(idStr))
        node.meta["explicitId"] = idStr
        return node
    }
}

public struct NavigationDestinationModifier<Content: View, D: Hashable, Destination: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    let content: Content
    let dataType: D.Type
    let destination: (D) -> Destination

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        context.navigationDestinations.register(for: dataType, destination: destination)
        return evaluateOpenPeachView(content, context: context)
    }
}

private func openPeachExtractAlertButtons(
    from node: OpenPeachSceneNode,
    tempActions: OpenPeachActionRegistry,
    targetRegistry: OpenPeachActionRegistry,
    dismissAction: @escaping () -> Void,
    prefix: String
) -> [[String: Any]] {
    var result: [[String: Any]] = []
    func walk(_ n: OpenPeachSceneNode) {
        if n.type == "Button" {
            let text = n.text ?? n.children.compactMap(\.text).first ?? "OK"
            let role = (n.meta["role"] as? String) ?? "default"
            let origActionId = n.meta["actionId"] as? String
            let wrappedId = "\(prefix):btn:\(result.count):\(text)"
            let wrappedAction: () -> Void = {
                if let origActionId {
                    _ = tempActions.invoke(actionId: origActionId)
                }
                dismissAction()
            }
            targetRegistry.register(id: wrappedId, label: text, action: wrappedAction)
            result.append([
                "text": text,
                "style": role,
                "actionId": wrappedId
            ])
            return
        }
        for child in n.children {
            walk(child)
        }
    }
    walk(node)
    if result.isEmpty {
        let defaultId = "\(prefix):btn:0:OK"
        targetRegistry.register(id: defaultId, label: "OK", action: dismissAction)
        result.append([
            "text": "OK",
            "style": "default",
            "actionId": defaultId
        ])
    }
    return result
}

private func openPeachExtractFirstText(from node: OpenPeachSceneNode) -> String? {
    if let text = node.text, !text.isEmpty {
        return text
    }
    for child in node.children {
        if let found = openPeachExtractFirstText(from: child) {
            return found
        }
    }
    return nil
}

extension View {
    public func id<ID: Hashable>(_ id: ID) -> IdentifiedView<Self, ID> {
        IdentifiedView(content: self, idValue: id)
    }

    public func navigationDestination<D: Hashable, C: View>(
        for data: D.Type,
        @ViewBuilder destination: @escaping (D) -> C
    ) -> NavigationDestinationModifier<Self, D, C> {
        NavigationDestinationModifier(content: self, dataType: data, destination: destination)
    }

    public func accessibilityIdentifier(_ identifier: String) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["accessibilityIdentifier"] = identifier
            if let existingActionId = node.meta["actionId"] as? String {
                let ctx = EnvironmentStack.current
                ctx.actionRegistry.register(id: identifier) {
                    _ = ctx.actionRegistry.invoke(actionId: existingActionId)
                }
            }
        }
    }
}

extension View {
    public func sheet<Item: Identifiable, Content: View>(
        item: Binding<Item?>,
        @ViewBuilder content: @escaping (Item) -> Content
    ) -> ModifiedView<Self> {
        let current = item.wrappedValue
        return ModifiedView(content: self) { node in
            if let current {
                let ctx = EnvironmentStack.current
                let dismissId = "sheet:dismiss"
                let scopedDismissId = "sheet:dismiss:\(ctx.structuralPath)"
                let dismissAction: () -> Void = { item.wrappedValue = nil }
                ctx.actionRegistry.register(id: dismissId, action: dismissAction)
                ctx.actionRegistry.register(id: scopedDismissId, action: dismissAction)
                let sheetNode = evaluateOpenPeachView(
                    content(current),
                    context: ctx.withChildPath("sheetItem:\(String(describing: current.id))")
                )
                node.meta["sheet"] = [
                    "isPresented": true,
                    "presentationStyle": "sheet",
                    "itemId": String(describing: current.id),
                    "dismissActionId": dismissId,
                    "content": sheetNode.toDictionary()
                ]
            }
        }
    }

    public func fullScreenCover<Item: Identifiable, Content: View>(
        item: Binding<Item?>,
        @ViewBuilder content: @escaping (Item) -> Content
    ) -> ModifiedView<Self> {
        let current = item.wrappedValue
        return ModifiedView(content: self) { node in
            if let current {
                let ctx = EnvironmentStack.current
                let dismissId = "fullScreenCover:dismiss"
                let scopedDismissId = "fullScreenCover:dismiss:\(ctx.structuralPath)"
                let dismissAction: () -> Void = { item.wrappedValue = nil }
                ctx.actionRegistry.register(id: dismissId, action: dismissAction)
                ctx.actionRegistry.register(id: scopedDismissId, action: dismissAction)
                let coverNode = evaluateOpenPeachView(
                    content(current),
                    context: ctx.withChildPath("fullScreenCoverItem:\(String(describing: current.id))")
                )
                node.meta["sheet"] = [
                    "isPresented": true,
                    "presentationStyle": "fullScreenCover",
                    "itemId": String(describing: current.id),
                    "dismissActionId": dismissId,
                    "content": coverNode.toDictionary()
                ]
            }
        }
    }

    public func alert<A: View, M: View>(
        _ title: String,
        isPresented: Binding<Bool>,
        @ViewBuilder actions: () -> A,
        @ViewBuilder message: () -> M
    ) -> ModifiedView<Self> {
        let presented = isPresented.wrappedValue
        let actionsView = presented ? actions() : nil
        let messageView = presented ? message() : nil
        return ModifiedView(content: self) { node in
            if presented, let actionsView, let messageView {
                let ctx = EnvironmentStack.current
                let dismissId = "alert:dismiss"
                let dismissAction: () -> Void = { isPresented.wrappedValue = false }
                ctx.actionRegistry.register(id: dismissId, action: dismissAction)

                let tempActions = OpenPeachActionRegistry()
                let actionsCtx = OpenPeachEvalContext(
                    objects: ctx.objects,
                    environmentValues: ctx.environmentValues,
                    stateStore: ctx.stateStore,
                    actionRegistry: tempActions,
                    structuralPath: "\(ctx.structuralPath)/alertActions"
                )
                let actionsNode = evaluateOpenPeachView(actionsView, context: actionsCtx)
                let buttons = openPeachExtractAlertButtons(
                    from: actionsNode,
                    tempActions: tempActions,
                    targetRegistry: ctx.actionRegistry,
                    dismissAction: dismissAction,
                    prefix: "alert"
                )
                let msgNode = evaluateOpenPeachView(messageView, context: ctx.withChildPath("alertMessage"))
                var alertDict: [String: Any] = [
                    "isPresented": true,
                    "presentationStyle": "alert",
                    "title": title,
                    "dismissActionId": dismissId,
                    "buttons": buttons
                ]
                if let msgText = openPeachExtractFirstText(from: msgNode) {
                    alertDict["message"] = msgText
                }
                node.meta["alert"] = alertDict
            }
        }
    }

    public func alert<A: View>(
        _ title: String,
        isPresented: Binding<Bool>,
        @ViewBuilder actions: () -> A
    ) -> ModifiedView<Self> {
        self.alert(title, isPresented: isPresented, actions: actions, message: { EmptyView() })
    }

    public func confirmationDialog<A: View, M: View>(
        _ title: String,
        isPresented: Binding<Bool>,
        titleVisibility: Visibility = .automatic,
        @ViewBuilder actions: () -> A,
        @ViewBuilder message: () -> M
    ) -> ModifiedView<Self> {
        let presented = isPresented.wrappedValue
        let actionsView = presented ? actions() : nil
        let messageView = presented ? message() : nil
        return ModifiedView(content: self) { node in
            if presented, let actionsView, let messageView {
                let ctx = EnvironmentStack.current
                let dismissId = "confirmationDialog:dismiss"
                let dismissAction: () -> Void = { isPresented.wrappedValue = false }
                ctx.actionRegistry.register(id: dismissId, action: dismissAction)

                let tempActions = OpenPeachActionRegistry()
                let actionsCtx = OpenPeachEvalContext(
                    objects: ctx.objects,
                    environmentValues: ctx.environmentValues,
                    stateStore: ctx.stateStore,
                    actionRegistry: tempActions,
                    structuralPath: "\(ctx.structuralPath)/confirmationDialogActions"
                )
                let actionsNode = evaluateOpenPeachView(actionsView, context: actionsCtx)
                let buttons = openPeachExtractAlertButtons(
                    from: actionsNode,
                    tempActions: tempActions,
                    targetRegistry: ctx.actionRegistry,
                    dismissAction: dismissAction,
                    prefix: "confirmationDialog"
                )
                let msgNode = evaluateOpenPeachView(messageView, context: ctx.withChildPath("confirmationDialogMessage"))
                var dialogDict: [String: Any] = [
                    "isPresented": true,
                    "presentationStyle": "confirmationDialog",
                    "title": title,
                    "titleVisibility": titleVisibility.rawValue,
                    "dismissActionId": dismissId,
                    "buttons": buttons
                ]
                if let msgText = openPeachExtractFirstText(from: msgNode) {
                    dialogDict["message"] = msgText
                }
                node.meta["alert"] = dialogDict
            }
        }
    }

    public func confirmationDialog<A: View>(
        _ title: String,
        isPresented: Binding<Bool>,
        titleVisibility: Visibility = .automatic,
        @ViewBuilder actions: () -> A
    ) -> ModifiedView<Self> {
        self.confirmationDialog(
            title,
            isPresented: isPresented,
            titleVisibility: titleVisibility,
            actions: actions,
            message: { EmptyView() }
        )
    }

    public func onTapGesture(count: Int = 1, perform action: @escaping () -> Void) -> ModifiedView<Self> {
        let tapAction = action
        return ModifiedView(content: self) { node in
            let ctx = EnvironmentStack.current
            let actionId = "tap:\(ctx.structuralPath)"
            ctx.actionRegistry.register(id: actionId, action: tapAction)
            node.meta["onTapGesture"] = true
            node.meta["tapCount"] = count
            node.meta["actionId"] = actionId
        }
    }

    public func onTapGesture(perform action: @escaping (CGPoint) -> Void) -> ModifiedView<Self> {
        _ = action
        return ModifiedView(content: self) { node in
            node.meta["onTapGesture"] = true
        }
    }

    public func background(_ style: Color) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.style.backgroundColor = style.hex
        }
    }

    public func background<V: View>(_ background: V?, alignment: Alignment = .center) -> ModifiedView<Self> {
        _ = alignment
        let bgNode = background.map { evaluateOpenPeachView($0, context: EnvironmentStack.current) }
        return ModifiedView(content: self) { node in
            if let bgColor = bgNode?.style.backgroundColor, node.style.backgroundColor == nil {
                node.style.backgroundColor = bgColor
            }
            if bgNode != nil {
                node.meta["hasBackgroundView"] = true
            }
        }
    }

    public func allowsHitTesting(_ enabled: Bool) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["allowsHitTesting"] = enabled
        }
    }

    public func accessibilityHidden(_ hidden: Bool) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["accessibilityHidden"] = hidden
        }
    }

    public func accessibilityAddTraits(_ traits: AccessibilityTraits) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["accessibilityTraits"] = traits.rawValue
        }
    }

    public func accessibilityLabel(_ label: String) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["accessibilityLabel"] = label
        }
    }

    public func accessibilityHint(_ hint: String) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["accessibilityHint"] = hint
        }
    }

    public func onReceive<P: OpenPeachPublisher>(
        _ publisher: P,
        perform action: @escaping (P.Output) -> Void
    ) -> ModifiedView<Self> {
        _ = publisher
        _ = action
        return ModifiedView(content: self) { node in
            node.meta["onReceive"] = true
        }
    }

    public func onChange<V: Equatable>(
        of value: V,
        _ action: @escaping () -> Void
    ) -> ModifiedView<Self> {
        _ = value
        _ = action
        return ModifiedView(content: self) { _ in }
    }

    public func onAppear(perform action: (() -> Void)? = nil) -> ModifiedView<Self> {
        return ModifiedView(content: self) { node in
            if let action {
                let ctx = EnvironmentStack.current
                let appearKey = "onAppear:\(ctx.structuralPath)"
                let box = ctx.stateStore.box(forKey: appearKey, initial: { false })
                if !box.value {
                    box.value = true
                    action()
                }
            }
            node.meta["onAppear"] = true
        }
    }

    public func fontWeight(_ weight: Font.Weight?) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            if let weight {
                node.style.fontWeight = weight.rawValue
            }
        }
    }

    public func multilineTextAlignment(_ alignment: TextAlignment) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["multilineTextAlignment"] = alignment.rawValue
        }
    }

    public func overlay<Overlay: View>(_ overlay: Overlay, alignment: Alignment = .center) -> ModifiedView<Self> {
        self.overlay(alignment: alignment) { overlay }
    }

    public func containerRelativeFrame(
        _ axes: Axis.Set,
        _ length: @escaping (CGFloat, Axis) -> CGFloat
    ) -> ModifiedView<Self> {
        ModifiedView(
            content: self,
            contextTransform: { ctx in
                var nextW = ctx.proposedSize.width
                var nextH = ctx.proposedSize.height
                if axes.contains(.horizontal) {
                    nextW = max(0, length(ctx.proposedSize.width, .horizontal))
                }
                if axes.contains(.vertical) {
                    nextH = max(0, length(ctx.proposedSize.height, .vertical))
                }
                let nextSize = CGSize(width: nextW, height: nextH)
                return ctx.withProposedSize(nextSize, explicit: nextSize)
            }
        ) { node in
            let ctx = EnvironmentStack.current
            if axes.contains(.horizontal) {
                node.style.width = Double(max(0, length(ctx.proposedSize.width, .horizontal)))
            }
            if axes.contains(.vertical) {
                node.style.height = Double(max(0, length(ctx.proposedSize.height, .vertical)))
            }
        }
    }
}

extension Shape {
    public func strokeBorder(_ content: Color, lineWidth: CGFloat = 1) -> StrokedShape<Self> {
        self.stroke(content, lineWidth: lineWidth)
    }
}

public protocol OpenPeachButtonStyle {
    var buttonStyleName: String { get }
}

public struct PlainButtonStyle: OpenPeachButtonStyle, Sendable {
    public let buttonStyleName = "plain"
    public init() {}
}

public struct BorderedButtonStyle: OpenPeachButtonStyle, Sendable {
    public let buttonStyleName = "bordered"
    public init() {}
}

public struct BorderedProminentButtonStyle: OpenPeachButtonStyle, Sendable {
    public let buttonStyleName = "borderedProminent"
    public init() {}
}

extension OpenPeachButtonStyle where Self == PlainButtonStyle {
    public static var plain: PlainButtonStyle { PlainButtonStyle() }
}

extension OpenPeachButtonStyle where Self == BorderedButtonStyle {
    public static var bordered: BorderedButtonStyle { BorderedButtonStyle() }
}

extension OpenPeachButtonStyle where Self == BorderedProminentButtonStyle {
    public static var borderedProminent: BorderedProminentButtonStyle { BorderedProminentButtonStyle() }
}

extension View {
    public func buttonStyle<S: OpenPeachButtonStyle>(_ style: S) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["buttonStyle"] = style.buttonStyleName
        }
    }

    public func ignoresSafeArea(_ regions: SafeAreaRegions = .all, edges: Edge.Set = .all) -> ModifiedView<Self> {
        _ = regions
        _ = edges
        return ModifiedView(content: self) { node in
            node.meta["ignoresSafeArea"] = true
        }
    }
}

public struct SafeAreaRegions: OptionSet, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let container = SafeAreaRegions(rawValue: 1 << 0)
    public static let keyboard = SafeAreaRegions(rawValue: 1 << 1)
    public static let all: SafeAreaRegions = [.container, .keyboard]
}

public struct AccessibilityTraits: OptionSet, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let isButton = AccessibilityTraits(rawValue: 1 << 0)
    public static let isHeader = AccessibilityTraits(rawValue: 1 << 1)
    public static let isSelected = AccessibilityTraits(rawValue: 1 << 2)
    public static let isImage = AccessibilityTraits(rawValue: 1 << 3)
    public static let isStaticText = AccessibilityTraits(rawValue: 1 << 4)
}

public enum ToolbarItemPlacement: String, Sendable {
    case automatic
    case topBarLeading
    case topBarTrailing
    case bottomBar
    case navigationBarLeading
    case navigationBarTrailing
    case confirmationAction
    case cancellationAction
    case primaryAction
    case principal
}

public struct ToolbarItem<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let placement: ToolbarItemPlacement
    private let content: Content

    public init(placement: ToolbarItemPlacement = .automatic, @ViewBuilder content: () -> Content) {
        self.placement = placement
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        var node = evaluateOpenPeachView(content, context: context)
        node.meta["toolbarPlacement"] = placement.rawValue
        return node
    }
}

public struct EditButton: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public init() {}
    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(type: "Button", text: "Edit", meta: ["role": "editButton"])
    }
}

public protocol OpenPeachPublisher {
    associatedtype Output
}

public struct OpenPeachTimerPublisher: OpenPeachPublisher {
    public typealias Output = Date
    public let interval: TimeInterval
    public init(interval: TimeInterval) { self.interval = interval }
    public func autoconnect() -> OpenPeachTimerPublisher { self }
}

public struct OpenPeachRunLoop: Sendable {
    public static let main = OpenPeachRunLoop()
    public static let current = OpenPeachRunLoop()
    public init() {}
}

public struct OpenPeachRunLoopMode: Sendable {
    public static let common = OpenPeachRunLoopMode()
    public static let `default` = OpenPeachRunLoopMode()
    public init() {}
}

extension Timer {
    public static func publish(
        every interval: TimeInterval,
        on runLoop: OpenPeachRunLoop,
        in mode: OpenPeachRunLoopMode
    ) -> OpenPeachTimerPublisher {
        _ = runLoop
        _ = mode
        return OpenPeachTimerPublisher(interval: interval)
    }
}

extension Shape where Self == RoundedRectangle {
    public static func rect(cornerRadius: CGFloat) -> RoundedRectangle {
        RoundedRectangle(cornerRadius: cornerRadius)
    }
}

extension Array {
    public mutating func remove(atOffsets offsets: IndexSet) {
        for idx in offsets.sorted(by: >) {
            if idx >= 0 && idx < self.count {
                self.remove(at: idx)
            }
        }
    }
}

#if os(WASI)
extension URL {
    public static var documentsDirectory: URL {
        URL(fileURLWithPath: "/tmp")
    }

    public func appending(path: String) -> URL {
        self.appendingPathComponent(path)
    }
}

extension Data.WritingOptions {
    public static var completeFileProtection: Data.WritingOptions { [] }
}

public struct URLRequest: Sendable {
    public var url: URL?
    public var httpMethod: String?
    public var httpBody: Data?
    private var headers: [String: String] = [:]

    public init(url: URL) {
        self.url = url
    }

    public mutating func setValue(_ value: String?, forHTTPHeaderField field: String) {
        if let value {
            headers[field] = value
        } else {
            headers.removeValue(forKey: field)
        }
    }
}

public struct URLResponse: Sendable {
    public init() {}
}

public final class OpenPeachURLSession: @unchecked Sendable {
    public static let shared = OpenPeachURLSession()
    public init() {}

    public func data(from url: URL) async throws -> (Data, URLResponse) {
        _ = url
        return (Data(), URLResponse())
    }

    public func upload(for request: URLRequest, from bodyData: Data) async throws -> (Data, URLResponse) {
        _ = request
        return (bodyData, URLResponse())
    }
}

public typealias URLSession = OpenPeachURLSession
#endif
