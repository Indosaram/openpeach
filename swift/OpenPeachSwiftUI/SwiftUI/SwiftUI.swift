@_exported import Foundation
@_exported import Observation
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
        alignment: String? = nil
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

public struct EnvironmentValues: Sendable {
    public var colorScheme: ColorScheme
    public var dynamicTypeScale: Double
    public var dismiss: DismissAction { DismissAction() }

    public init(
        colorScheme: ColorScheme = EnvironmentValues.defaultColorScheme,
        dynamicTypeScale: Double = EnvironmentValues.defaultDynamicTypeScale
    ) {
        self.colorScheme = colorScheme
        self.dynamicTypeScale = max(0.85, min(1.5, dynamicTypeScale.isFinite ? dynamicTypeScale : 1.0))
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

public final class OpenPeachEvalContext {
    public var objects: [ObjectIdentifier: AnyObject] = [:]
    public var environmentValues: EnvironmentValues
    public var currentItemId: String?
    public let selectedDestination: OpenPeachDestinationHolder

    public init(
        objects: [ObjectIdentifier: AnyObject] = [:],
        environmentValues: EnvironmentValues = EnvironmentValues(),
        currentItemId: String? = nil,
        selectedDestination: OpenPeachDestinationHolder = OpenPeachDestinationHolder()
    ) {
        self.objects = objects
        self.environmentValues = environmentValues
        self.currentItemId = currentItemId
        self.selectedDestination = selectedDestination
    }

    public func withObject<T: AnyObject>(_ obj: T) -> OpenPeachEvalContext {
        var copy = objects
        copy[ObjectIdentifier(T.self)] = obj
        return OpenPeachEvalContext(
            objects: copy,
            environmentValues: environmentValues,
            currentItemId: currentItemId,
            selectedDestination: selectedDestination
        )
    }

    public func withEnvironmentValue<V>(
        _ keyPath: WritableKeyPath<EnvironmentValues, V>,
        _ value: V
    ) -> OpenPeachEvalContext {
        var nextValues = environmentValues
        nextValues[keyPath: keyPath] = value
        return OpenPeachEvalContext(
            objects: objects,
            environmentValues: nextValues,
            currentItemId: currentItemId,
            selectedDestination: selectedDestination
        )
    }

    public func withColorScheme(_ scheme: ColorScheme) -> OpenPeachEvalContext {
        withEnvironmentValue(\.colorScheme, scheme)
    }

    public func withItemId(_ id: String) -> OpenPeachEvalContext {
        OpenPeachEvalContext(
            objects: objects,
            environmentValues: environmentValues,
            currentItemId: id,
            selectedDestination: selectedDestination
        )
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
    let body = view.body
    return evaluateOpenPeachView(body, context: context)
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
    public private(set) var initCount: Int
    public private(set) var renderCount: Int
    public private(set) var eventCount: Int
    public private(set) var lastEventType: String?
    public private(set) var lastEventJSON: String?
    public var eventHandler: ((OpenPeachRuntimeRoot<RootApp>, [String: OpenPeachJSONValue]) -> Void)?

    public init(viewport: OpenPeachViewport = OpenPeachViewport()) {
        self.app = RootApp()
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
        var runtimeMeta: [String: Any] = [
            "initCount": initCount,
            "renderCount": renderCount,
            "eventCount": eventCount
        ]
        if let lastEventType {
            runtimeMeta["lastEventType"] = lastEventType
        }
        return app.renderOpenPeachSceneJSON(viewport: viewport, runtimeMeta: runtimeMeta)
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

        eventHandler?(self, event)
    }
}

extension App {
    public func renderOpenPeachSceneJSON(
        viewport: OpenPeachViewport? = nil,
        runtimeMeta: [String: Any]? = nil
    ) -> String {
        let rootScene = self.body
        let ctx = OpenPeachEvalContext()
        let rootNode: OpenPeachSceneNode
        if let rootEmitter = rootScene as? OpenPeachSceneRoot {
            rootNode = rootEmitter.emitRootNode(context: ctx)
        } else {
            rootNode = OpenPeachSceneNode(type: "WindowGroup")
        }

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
        case .first(let v): return evaluateOpenPeachView(v, context: context)
        case .second(let v): return evaluateOpenPeachView(v, context: context)
        }
    }
}

public struct OptionalView<Wrapped: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    let wrapped: Wrapped?
    public var body: Never { fatalError() }
    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        if let wrapped {
            return evaluateOpenPeachView(wrapped, context: context)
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
            children: elements.map { evaluateOpenPeachView($0, context: context) }
        )
    }
}

@resultBuilder
public struct ViewBuilder {
    public static func buildBlock() -> EmptyView { EmptyView() }

    public static func buildBlock<C0: View>(_ c0: C0) -> C0 { c0 }

    public static func buildBlock<C0: View, C1: View>(_ c0: C0, _ c1: C1) -> TupleView<(C0, C1)> {
        TupleView((c0, c1)) { ctx in
            [evaluateOpenPeachView(c0, context: ctx), evaluateOpenPeachView(c1, context: ctx)]
        }
    }

    public static func buildBlock<C0: View, C1: View, C2: View>(_ c0: C0, _ c1: C1, _ c2: C2) -> TupleView<(C0, C1, C2)> {
        TupleView((c0, c1, c2)) { ctx in
            [
                evaluateOpenPeachView(c0, context: ctx),
                evaluateOpenPeachView(c1, context: ctx),
                evaluateOpenPeachView(c2, context: ctx)
            ]
        }
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3
    ) -> TupleView<(C0, C1, C2, C3)> {
        TupleView((c0, c1, c2, c3)) { ctx in
            [
                evaluateOpenPeachView(c0, context: ctx),
                evaluateOpenPeachView(c1, context: ctx),
                evaluateOpenPeachView(c2, context: ctx),
                evaluateOpenPeachView(c3, context: ctx)
            ]
        }
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4
    ) -> TupleView<(C0, C1, C2, C3, C4)> {
        TupleView((c0, c1, c2, c3, c4)) { ctx in
            [
                evaluateOpenPeachView(c0, context: ctx),
                evaluateOpenPeachView(c1, context: ctx),
                evaluateOpenPeachView(c2, context: ctx),
                evaluateOpenPeachView(c3, context: ctx),
                evaluateOpenPeachView(c4, context: ctx)
            ]
        }
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5
    ) -> TupleView<(C0, C1, C2, C3, C4, C5)> {
        TupleView((c0, c1, c2, c3, c4, c5)) { ctx in
            [
                evaluateOpenPeachView(c0, context: ctx),
                evaluateOpenPeachView(c1, context: ctx),
                evaluateOpenPeachView(c2, context: ctx),
                evaluateOpenPeachView(c3, context: ctx),
                evaluateOpenPeachView(c4, context: ctx),
                evaluateOpenPeachView(c5, context: ctx)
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

// MARK: - Property Wrappers: @State, @Binding, @Bindable, @Environment

private final class StateBox<Value> {
    var value: Value
    init(_ value: Value) { self.value = value }
}

@propertyWrapper
public struct State<Value> {
    private let box: StateBox<Value>

    public init(wrappedValue: Value) {
        if OpenPeachScreenMode.isFavorites, Value.self == Bool.self, let flag = wrappedValue as? Bool, flag == false {
            self.box = StateBox(true as! Value)
        } else {
            self.box = StateBox(wrappedValue)
        }
    }

    public init(initialValue: Value) {
        self.init(wrappedValue: initialValue)
    }

    public var wrappedValue: Value {
        get { box.value }
        nonmutating set { box.value = newValue }
    }

    public var projectedValue: Binding<Value> {
        Binding(get: { box.value }, set: { box.value = $0 })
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

public struct Animation: Equatable, Sendable {
    public static let `default` = Animation()
    public static let easeInOut = Animation()
    public static let spring = Animation()
    public init() {}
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

// MARK: - Shapes

public protocol Shape: View {
    var shapeName: String { get }
}

public struct Circle: Shape, OpenPeachSceneEmit {
    public typealias Body = Never
    public init() {}
    public var shapeName: String { "Circle" }
    public var body: Never { fatalError() }

    public func stroke<S: ShapeStyle>(_ content: S, lineWidth: CGFloat = 1) -> StrokedShape<Circle> {
        let hex = (content as? Color)?.hex ?? "#FFFFFF"
        return StrokedShape(shape: self, color: hex, lineWidth: Double(lineWidth))
    }

    public func stroke(_ color: Color, lineWidth: CGFloat = 1) -> StrokedShape<Circle> {
        StrokedShape(shape: self, color: color.hex, lineWidth: Double(lineWidth))
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(type: "Circle")
    }
}

public struct StrokedShape<S: Shape>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let shape: S
    public let color: String
    public let lineWidth: Double
    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(
            type: "Stroke",
            style: OpenPeachStyle(borderColor: color, borderWidth: lineWidth),
            meta: ["shape": shape.shapeName]
        )
    }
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

public struct Image: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let name: String?
    public let systemName: String?
    public var isResizable: Bool = false

    public init(_ name: String) {
        self.name = name
        self.systemName = nil
    }

    public init(systemName: String) {
        self.name = nil
        self.systemName = systemName
    }

    public func resizable() -> Image {
        var copy = self
        copy.isResizable = true
        return copy
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(
            type: "Image",
            imageName: name,
            systemImage: systemName,
            meta: isResizable ? ["resizable": true] : [:]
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
    private let action: () -> Void
    private let label: LabelView

    public init(action: @escaping () -> Void, @ViewBuilder label: () -> LabelView) {
        self.action = action
        self.label = label()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(type: "Button", children: [evaluateOpenPeachView(label, context: context)])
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

private func flattenTupleChildren(_ node: OpenPeachSceneNode) -> [OpenPeachSceneNode] {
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
        let raw = evaluateOpenPeachView(content, context: context)
        var meta: [String: Any] = ["alignment": alignment.rawValue]
        if let spacing { meta["spacing"] = Double(spacing) }
        return OpenPeachSceneNode(type: "VStack", children: flattenTupleChildren(raw), meta: meta)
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
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context)
        return OpenPeachSceneNode(type: "ScrollView", children: flattenTupleChildren(raw))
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

public struct ForEach<Data: RandomAccessCollection, ID: Hashable, Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let data: Data
    private let idExtractor: (Data.Element) -> String
    private let content: (Data.Element) -> Content

    public init(_ data: Data, @ViewBuilder content: @escaping (Data.Element) -> Content) where Data.Element: Identifiable, ID == Data.Element.ID {
        self.data = data
        self.idExtractor = { String(describing: $0.id) }
        self.content = content
    }

    public init(_ data: Data, id: KeyPath<Data.Element, ID>, @ViewBuilder content: @escaping (Data.Element) -> Content) {
        self.data = data
        self.idExtractor = { String(describing: $0[keyPath: id]) }
        self.content = content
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
    private let destination: () -> Destination
    private let label: LabelView

    public init(@ViewBuilder destination: @escaping () -> Destination, @ViewBuilder label: @escaping () -> LabelView) {
        self.destination = destination
        self.label = label()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let labelNode = evaluateOpenPeachView(label, context: context)
        var meta: [String: Any] = [:]
        if let itemId = context.currentItemId {
            meta["itemId"] = itemId
        }
        if let targetDetailId = OpenPeachScreenMode.detailTargetId {
            let matched = (targetDetailId.isEmpty && context.selectedDestination.node == nil)
                || (context.currentItemId == targetDetailId)
            if matched {
                let destNode = evaluateOpenPeachView(destination(), context: context)
                context.selectedDestination.node = destNode
                meta["selected"] = true
            }
        }
        return OpenPeachSceneNode(
            type: "NavigationLink",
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
    let transform: (inout OpenPeachSceneNode) -> Void
    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        var node = evaluateOpenPeachView(content, context: context)
        transform(&node)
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
        ModifiedView(content: self) { node in
            if let width { node.style.width = Double(width) }
            if let height { node.style.height = Double(height) }
            node.style.alignment = alignment.rawValue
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

    public func animation<V: Equatable>(_ animation: Animation?, value: V) -> ModifiedView<Self> {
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
        @ViewBuilder content: () -> Content
    ) -> ModifiedView<Self> {
        let presented = isPresented.wrappedValue
        let sheetView = presented ? content() : nil
        return ModifiedView(content: self) { node in
            if presented, let sheetView {
                let sheetNode = evaluateOpenPeachView(sheetView, context: EnvironmentStack.current)
                node.meta["sheet"] = [
                    "isPresented": true,
                    "content": sheetNode.toDictionary()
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
                var alertDict: [String: Any] = [
                    "isPresented": true,
                    "title": title,
                    "buttons": buttons.map { ["text": $0.text, "style": $0.style] }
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
        public var translation: (width: Double, height: Double)

        public init(
            location: (x: Double, y: Double) = (0, 0),
            startLocation: (x: Double, y: Double) = (0, 0),
            translation: (width: Double, height: Double) = (0, 0)
        ) {
            self.location = location
            self.startLocation = startLocation
            self.translation = translation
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

public struct NavigationPath {
    public private(set) var elements: [String] = []

    public init() {}

    public init(_ elements: [String]) {
        self.elements = elements
    }

    public var count: Int { elements.count }
    public var isEmpty: Bool { elements.isEmpty }

    public mutating func append<V: CustomStringConvertible>(_ value: V) {
        elements.append(value.description)
    }

    public mutating func removeLast(_ k: Int = 1) {
        guard k > 0 else { return }
        if k >= elements.count {
            elements.removeAll()
        } else {
            elements.removeLast(k)
        }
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
        let rootNode = evaluateOpenPeachView(root, context: context)
        let routeElements = path?.wrappedValue.elements ?? []
        var meta: [String: Any] = [
            "depth": routeElements.count,
            "path": routeElements
        ]
        if let destNode = context.selectedDestination.node {
            meta["depth"] = max(1, routeElements.count)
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
            navigationTitle: routeElements.last ?? rootNode.navigationTitle,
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

public struct Capsule: Shape, OpenPeachSceneEmit {
    public typealias Body = Never
    public init() {}
    public var shapeName: String { "Capsule" }
    public var body: Never { fatalError() }
    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(type: "Capsule")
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

extension ForEach where Data == Range<Int>, ID == Int {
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

extension ForEach {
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

    public func sheet<Item: Identifiable, Content: View>(
        item: Binding<Item?>,
        @ViewBuilder content: @escaping (Item) -> Content
    ) -> ModifiedView<Self> {
        let current = item.wrappedValue
        return ModifiedView(content: self) { node in
            if let current {
                let sheetNode = evaluateOpenPeachView(content(current), context: EnvironmentStack.current)
                node.meta["sheetPresented"] = true
                node.meta["sheetContent"] = sheetNode.toDictionary()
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
        _ = actions
        _ = message
        return ModifiedView(content: self) { node in
            if presented {
                node.meta["alertPresented"] = true
                node.meta["alertTitle"] = title
            }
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
