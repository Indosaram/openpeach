import Foundation
import SwiftUI
#if os(WASI)
import WASILibc
#endif

// MARK: - @Model and #Predicate Macro Declarations

@attached(
    member,
    names:
        named(persistentModelID),
        named(modelContext),
        named(schemaMetadata),
        named(encodeModelProperties),
        named(notifyModelPropertyChanged),
        named(init)
)
@attached(extension, conformances: PersistentModel)
public macro Model() = #externalMacro(
    module: "OpenPeachSwiftDataMacros",
    type: "ModelMacro"
)

@freestanding(expression)
public macro Predicate<T>(
    _ body: (T) -> Bool
) -> Predicate<T> = #externalMacro(
    module: "OpenPeachSwiftDataMacros",
    type: "PredicateMacro"
)

// MARK: - Schema & PersistentIdentifier

public struct SchemaPropertyMetadata: Equatable, Hashable, Sendable {
    public let name: String
    public let typeName: String
    public let isOptional: Bool

    public init(name: String, typeName: String, isOptional: Bool = false) {
        self.name = name
        self.typeName = typeName
        self.isOptional = isOptional
    }
}

public struct PersistentIdentifier: Equatable, Hashable, Codable, Sendable {
    public let entityName: String
    public let id: String

    public init(entityName: String, id: String = UUID().uuidString) {
        self.entityName = entityName
        self.id = id
    }
}

// MARK: - PersistentModel Protocol

public protocol PersistentModel: AnyObject, Identifiable, Hashable {
    var persistentModelID: PersistentIdentifier { get set }
    var modelContext: ModelContext? { get set }
    static var schemaMetadata: [SchemaPropertyMetadata] { get }
    func encodeModelProperties() -> [String: Any]
    func notifyModelPropertyChanged(_ propertyName: String)
    init(openPeachPersistentID: PersistentIdentifier, openPeachProperties dict: [String: Any])
}

extension PersistentModel {
    public var id: PersistentIdentifier { persistentModelID }

    public static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.persistentModelID == rhs.persistentModelID
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(persistentModelID)
    }

    public static var entityName: String {
        String(describing: Self.self)
    }
}

// MARK: - Value Encoding / Decoding Helpers for @Model Macro

public protocol _OpenPeachOptionalProtocol {
    static var _wrappedNilValue: Self { get }
    static func _decodeWrapped(_ raw: Any?) -> Self
    func _unwrapForEncoding() -> Any?
}

extension Optional: _OpenPeachOptionalProtocol {
    public static var _wrappedNilValue: Optional<Wrapped> { nil }

    public static func _decodeWrapped(_ raw: Any?) -> Optional<Wrapped> {
        if raw == nil || raw is NSNull {
            return nil
        }
        return decodeSwiftDataValue(raw, as: Wrapped.self)
    }

    public func _unwrapForEncoding() -> Any? {
        switch self {
        case .none: return nil
        case .some(let wrapped): return encodeSwiftDataValue(wrapped)
        }
    }
}

public func encodeSwiftDataValue(_ value: Any) -> Any {
    if let opt = value as? _OpenPeachOptionalProtocol {
        return opt._unwrapForEncoding() ?? NSNull()
    }
    if let s = value as? String { return s }
    if let i = value as? Int { return i }
    if let i64 = value as? Int64 { return i64 }
    if let d = value as? Double { return d.isFinite ? d : 0.0 }
    if let f = value as? Float { return f.isFinite ? Double(f) : 0.0 }
    if let b = value as? Bool { return b }
    if let date = value as? Date { return date.timeIntervalSince1970 }
    if let uuid = value as? UUID { return uuid.uuidString }
    if let data = value as? Data { return data.base64EncodedString() }
    if let arr = value as? [String] { return arr }
    if let arr = value as? [Int] { return arr }
    if let arr = value as? [Double] { return arr }
    return String(describing: value)
}

public func decodeSwiftDataValue<T>(_ raw: Any?, as type: T.Type) -> T {
    if let optType = T.self as? _OpenPeachOptionalProtocol.Type {
        return optType._decodeWrapped(raw) as! T
    }

    if T.self == String.self {
        if let s = raw as? String { return s as! T }
        if let n = raw as? NSNumber { return n.stringValue as! T }
        return "" as! T
    }
    if T.self == Int.self {
        if let i = raw as? Int { return i as! T }
        if let d = raw as? Double { return Int(d) as! T }
        if let n = raw as? NSNumber { return n.intValue as! T }
        if let s = raw as? String, let parsed = Int(s) { return parsed as! T }
        return 0 as! T
    }
    if T.self == Int64.self {
        if let i = raw as? Int64 { return i as! T }
        if let i = raw as? Int { return Int64(i) as! T }
        if let n = raw as? NSNumber { return n.int64Value as! T }
        return Int64(0) as! T
    }
    if T.self == Double.self {
        if let d = raw as? Double { return d as! T }
        if let i = raw as? Int { return Double(i) as! T }
        if let n = raw as? NSNumber { return n.doubleValue as! T }
        if let s = raw as? String, let parsed = Double(s) { return parsed as! T }
        return 0.0 as! T
    }
    if T.self == Float.self {
        if let f = raw as? Float { return f as! T }
        if let d = raw as? Double { return Float(d) as! T }
        if let n = raw as? NSNumber { return n.floatValue as! T }
        return Float(0.0) as! T
    }
    if T.self == Bool.self {
        if let b = raw as? Bool { return b as! T }
        if let i = raw as? Int { return (i != 0) as! T }
        if let n = raw as? NSNumber { return n.boolValue as! T }
        if let s = raw as? String { return (s.lowercased() == "true" || s == "1") as! T }
        return false as! T
    }
    if T.self == Date.self {
        if let d = raw as? Double { return Date(timeIntervalSince1970: d) as! T }
        if let n = raw as? NSNumber { return Date(timeIntervalSince1970: n.doubleValue) as! T }
        return Date(timeIntervalSince1970: 0) as! T
    }
    if T.self == UUID.self {
        if let s = raw as? String, let uuid = UUID(uuidString: s) { return uuid as! T }
        return UUID() as! T
    }
    if T.self == Data.self {
        if let s = raw as? String, let data = Data(base64Encoded: s) { return data as! T }
        return Data() as! T
    }
    if T.self == [String].self {
        if let arr = raw as? [String] { return arr as! T }
        if let arr = raw as? [Any] { return arr.map { String(describing: $0) } as! T }
        return [String]() as! T
    }
    if T.self == [Int].self {
        if let arr = raw as? [Int] { return arr as! T }
        if let arr = raw as? [NSNumber] { return arr.map { $0.intValue } as! T }
        return [Int]() as! T
    }
    if T.self == [Double].self {
        if let arr = raw as? [Double] { return arr as! T }
        if let arr = raw as? [NSNumber] { return arr.map { $0.doubleValue } as! T }
        return [Double]() as! T
    }

    if let direct = raw as? T {
        return direct
    }
    fatalError("OpenPeachSwiftData: Unsupported property type \(T.self) for value \(String(describing: raw))")
}

// MARK: - Errors, Predicate, SortDescriptor, FetchDescriptor

public enum SwiftDataError: Error, Equatable, Sendable {
    case invalidFilter(String)
    case persistenceFailure(String)
    case modelNotFound(String)
}

public struct Predicate<T> {
    public let evaluate: (T) -> Bool
    public let sourceExpression: String?
    public let rawFilterJSON: String?

    public init(
        evaluate: @escaping (T) -> Bool,
        sourceExpression: String? = nil,
        rawFilterJSON: String? = nil
    ) {
        self.evaluate = evaluate
        self.sourceExpression = sourceExpression
        self.rawFilterJSON = rawFilterJSON
    }

    public init(rawFilterJSON: String) {
        self.evaluate = { _ in true }
        self.sourceExpression = nil
        self.rawFilterJSON = rawFilterJSON
    }
}

public enum SortOrder: String, Equatable, Hashable, Sendable {
    case forward = "asc"
    case reverse = "desc"
}

public struct SortDescriptor<T> {
    public let propertyName: String?
    public let order: SortOrder
    internal let comparator: (T, T) -> Bool

    public init<V: Comparable>(_ keyPath: KeyPath<T, V>, order: SortOrder = .forward) {
        self.propertyName = nil
        self.order = order
        self.comparator = { lhs, rhs in
            let l = lhs[keyPath: keyPath]
            let r = rhs[keyPath: keyPath]
            return order == .forward ? (l < r) : (l > r)
        }
    }

    public init(property: String, order: SortOrder = .forward) {
        self.propertyName = property
        self.order = order
        self.comparator = { _, _ in false }
    }
}

public struct FetchDescriptor<T: PersistentModel> {
    public var predicate: Predicate<T>?
    public var sortBy: [SortDescriptor<T>]
    public var fetchLimit: Int?
    public var fetchOffset: Int?
    public var rawFilterJSON: String?

    public init(
        predicate: Predicate<T>? = nil,
        sortBy: [SortDescriptor<T>] = [],
        fetchLimit: Int? = nil,
        fetchOffset: Int? = nil,
        rawFilterJSON: String? = nil
    ) {
        self.predicate = predicate
        self.sortBy = sortBy
        self.fetchLimit = fetchLimit
        self.fetchOffset = fetchOffset
        self.rawFilterJSON = rawFilterJSON ?? predicate?.rawFilterJSON
    }
}

// MARK: - WASI openpeach_host Bridge (db_exec / db_query)

private final class NativeInMemorySwiftDataFallback: @unchecked Sendable {
    static let shared = NativeInMemorySwiftDataFallback()
    private var tables: [String: [String: [String: Any]]] = [:]

    func exec(_ payload: [String: Any]) -> [String: Any] {
        let op = payload["op"] as? String ?? ""
        let entity = payload["entity"] as? String ?? ""
        switch op {
        case "upsert":
            guard let id = payload["id"] as? String, !entity.isEmpty else {
                return ["ok": false, "code": "INVALID_UPSERT", "error": "Missing entity or id"]
            }
            let props = payload["properties"] as? [String: Any] ?? [:]
            var table = tables[entity] ?? [:]
            table[id] = props
            tables[entity] = table
            return ["ok": true, "affected": 1]
        case "delete":
            guard let id = payload["id"] as? String, !entity.isEmpty else {
                return ["ok": true, "affected": 0]
            }
            let existed = tables[entity]?.removeValue(forKey: id) != nil
            return ["ok": true, "affected": existed ? 1 : 0]
        case "clear":
            if entity.isEmpty {
                tables.removeAll()
            } else {
                tables[entity]?.removeAll()
            }
            return ["ok": true, "affected": 1]
        default:
            return ["ok": true, "affected": 0]
        }
    }

    func query(_ payload: [String: Any]) -> [String: Any] {
        if let rawFilter = payload["rawFilterJSON"] as? String, !rawFilter.isEmpty {
            guard let filterData = rawFilter.data(using: .utf8),
                  (try? JSONSerialization.jsonObject(with: filterData)) is [String: Any] else {
                return [
                    "ok": false,
                    "code": "INVALID_FILTER",
                    "error": "Corrupted or invalid filter JSON payload"
                ]
            }
        }
        let entity = payload["entity"] as? String ?? ""
        let table = tables[entity] ?? [:]
        let rows: [[String: Any]] = table.keys.sorted().map { id in
            [
                "id": id,
                "entity": entity,
                "properties": table[id] ?? [:]
            ]
        }
        return ["ok": true, "rows": rows]
    }
}

private enum SwiftDataHostBridge {
    private static func callHost(isQuery: Bool, payload: [String: Any]) -> [String: Any] {
        #if os(WASI)
        guard let reqData = try? JSONSerialization.data(withJSONObject: payload, options: []) else {
            return ["ok": false, "code": "ENCODE_ERROR", "error": "Failed to serialize SwiftData request"]
        }
        let hostPath = isQuery ? "/.openpeach_host/db_query" : "/.openpeach_host/db_exec"
        let fd = hostPath.withCString { cPath in
            WASILibc.open(cPath, WASILibc.O_RDWR)
        }
        guard fd >= 0 else {
            return isQuery
                ? NativeInMemorySwiftDataFallback.shared.query(payload)
                : NativeInMemorySwiftDataFallback.shared.exec(payload)
        }
        defer { _ = WASILibc.close(fd) }

        let reqBytes = Array(reqData)
        let written: Int = reqBytes.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return -1 }
            return WASILibc.write(fd, base, reqBytes.count)
        }
        if written < 0 {
            return ["ok": false, "code": "HOST_WRITE_ERROR", "error": "Failed to write to openpeach_host"]
        }

        var responseData = Data()
        var chunk = [UInt8](repeating: 0, count: 8192)
        while true {
            let nRead: Int = chunk.withUnsafeMutableBytes { rawBuf in
                guard let base = rawBuf.baseAddress else { return -1 }
                return WASILibc.read(fd, base, 8192)
            }
            if nRead <= 0 {
                break
            }
            responseData.append(contentsOf: chunk.prefix(nRead))
        }

        if responseData.isEmpty {
            // Default no-op host (no swiftDataHost wired); fall back cleanly to in-memory store
            return isQuery
                ? NativeInMemorySwiftDataFallback.shared.query(payload)
                : NativeInMemorySwiftDataFallback.shared.exec(payload)
        }

        if let decoded = (try? JSONSerialization.jsonObject(with: responseData)) as? [String: Any] {
            return decoded
        }
        return ["ok": false, "code": "DECODE_ERROR", "error": "Invalid JSON returned by openpeach_host"]
        #else
        return isQuery
            ? NativeInMemorySwiftDataFallback.shared.query(payload)
            : NativeInMemorySwiftDataFallback.shared.exec(payload)
        #endif
    }

    static func exec(_ payload: [String: Any]) -> [String: Any] {
        callHost(isQuery: false, payload: payload)
    }

    static func query(_ payload: [String: Any]) -> [String: Any] {
        callHost(isQuery: true, payload: payload)
    }
}

// MARK: - ModelConfiguration, ModelContainer, ModelContext

public struct ModelConfiguration: Sendable {
    public let name: String
    public let isStoredInMemoryOnly: Bool
    public let previewId: String?

    public init(
        _ name: String = "default",
        isStoredInMemoryOnly: Bool = false,
        previewId: String? = nil
    ) {
        self.name = name
        self.isStoredInMemoryOnly = isStoredInMemoryOnly
        self.previewId = previewId
    }
}

public final class ModelContainer: @unchecked Sendable {
    public nonisolated(unsafe) static var activeMainContext: ModelContext? = nil
    public nonisolated(unsafe) static var fallbackMainContext: ModelContext = {
        let container = ModelContainer(for: [], configurations: [ModelConfiguration()])
        return container.mainContext
    }()

    public let schemaTypes: [any PersistentModel.Type]
    public let configurations: [ModelConfiguration]
    public lazy var mainContext: ModelContext = ModelContext(self)

    public init(
        for modelTypes: any PersistentModel.Type...,
        configurations: ModelConfiguration...
    ) {
        self.schemaTypes = modelTypes
        self.configurations = configurations.isEmpty ? [ModelConfiguration()] : configurations
        self.registerSchemas()
        ModelContainer.activeMainContext = self.mainContext
    }

    public init(
        for schemaTypes: [any PersistentModel.Type],
        configurations: [ModelConfiguration] = [ModelConfiguration()]
    ) {
        self.schemaTypes = schemaTypes
        self.configurations = configurations.isEmpty ? [ModelConfiguration()] : configurations
        self.registerSchemas()
        ModelContainer.activeMainContext = self.mainContext
    }

    private func registerSchemas() {
        for modelType in schemaTypes {
            let entity = String(describing: modelType)
            let cols: [[String: Any]] = modelType.schemaMetadata.map { meta in
                [
                    "name": meta.name,
                    "typeName": meta.typeName,
                    "isOptional": meta.isOptional
                ]
            }
            _ = SwiftDataHostBridge.exec([
                "op": "init_schema",
                "entity": entity,
                "columns": cols
            ])
        }
    }
}

public final class ModelContext: @unchecked Sendable {
    public let container: ModelContainer
    public var autosaveEnabled: Bool = true
    private var trackedModels: [PersistentIdentifier: any PersistentModel] = [:]

    public init(_ container: ModelContainer) {
        self.container = container
    }

    public func insert<T: PersistentModel>(_ model: T) {
        model.modelContext = self
        trackedModels[model.persistentModelID] = model
        if autosaveEnabled {
            persistModel(model)
        }
        OpenPeachStateStore.shared.observationCounter.markInvalidated()
    }

    public func delete<T: PersistentModel>(_ model: T) {
        delete(id: model.persistentModelID)
        model.modelContext = nil
    }

    public func delete(id persistentID: PersistentIdentifier) {
        trackedModels.removeValue(forKey: persistentID)
        _ = SwiftDataHostBridge.exec([
            "op": "delete",
            "entity": persistentID.entityName,
            "id": persistentID.id
        ])
        OpenPeachStateStore.shared.observationCounter.markInvalidated()
    }

    public func delete<T: PersistentModel>(
        model: T.Type,
        where predicate: Predicate<T>? = nil
    ) throws {
        let matches = try fetch(FetchDescriptor<T>(predicate: predicate))
        for item in matches {
            delete(item)
        }
    }

    public func save() throws {
        for (_, model) in trackedModels {
            let resp = persistModel(model)
            if (resp["ok"] as? Bool) == false {
                let errMsg = resp["error"] as? String ?? "Failed to save model"
                throw SwiftDataError.persistenceFailure(errMsg)
            }
        }
        OpenPeachStateStore.shared.observationCounter.markInvalidated()
    }

    public func notifyModelMutated(_ model: any PersistentModel, propertyName: String) {
        _ = propertyName
        trackedModels[model.persistentModelID] = model
        if autosaveEnabled {
            _ = persistModel(model)
        }
        OpenPeachStateStore.shared.observationCounter.markInvalidated()
    }

    @discardableResult
    private func persistModel(_ model: any PersistentModel) -> [String: Any] {
        return SwiftDataHostBridge.exec([
            "op": "upsert",
            "entity": model.persistentModelID.entityName,
            "id": model.persistentModelID.id,
            "properties": model.encodeModelProperties()
        ])
    }

    public func fetch<T: PersistentModel>(_ descriptor: FetchDescriptor<T>) throws -> [T] {
        let entity = T.entityName
        var payload: [String: Any] = [
            "entity": entity
        ]
        if let rawFilter = descriptor.rawFilterJSON {
            payload["rawFilterJSON"] = rawFilter
        }
        if !descriptor.sortBy.isEmpty {
            let sortSpecs: [[String: Any]] = descriptor.sortBy.compactMap { sd in
                guard let prop = sd.propertyName else { return nil }
                return ["property": prop, "order": sd.order.rawValue]
            }
            if !sortSpecs.isEmpty {
                payload["sort"] = sortSpecs
            }
        }

        let resp = SwiftDataHostBridge.query(payload)
        if (resp["ok"] as? Bool) == false {
            let code = resp["code"] as? String ?? "QUERY_ERROR"
            let message = resp["error"] as? String ?? "SwiftData query failed"
            if code == "INVALID_FILTER" {
                throw SwiftDataError.invalidFilter(message)
            }
            throw SwiftDataError.persistenceFailure(message)
        }

        let rawRows = resp["rows"] as? [[String: Any]] ?? []
        var models: [T] = []
        models.reserveCapacity(rawRows.count)

        for row in rawRows {
            guard let rowId = row["id"] as? String else { continue }
            let rowEntity = (row["entity"] as? String) ?? entity
            let props = row["properties"] as? [String: Any] ?? [:]
            let pid = PersistentIdentifier(entityName: rowEntity, id: rowId)
            let instance = T(openPeachPersistentID: pid, openPeachProperties: props)
            instance.modelContext = self
            trackedModels[pid] = instance
            models.append(instance)
        }

        if let predicate = descriptor.predicate {
            models = models.filter(predicate.evaluate)
        }

        for sortDesc in descriptor.sortBy.reversed() {
            if sortDesc.propertyName == nil {
                models.sort(by: sortDesc.comparator)
            }
        }

        if let offset = descriptor.fetchOffset, offset > 0 {
            if offset >= models.count {
                models = []
            } else {
                models = Array(models.dropFirst(offset))
            }
        }

        if let limit = descriptor.fetchLimit, limit >= 0, models.count > limit {
            models = Array(models.prefix(limit))
        }

        return models
    }

    public func fetchCount<T: PersistentModel>(_ descriptor: FetchDescriptor<T>) throws -> Int {
        return try fetch(descriptor).count
    }
}

// MARK: - @Query Property Wrapper

@propertyWrapper
public struct Query<Element: PersistentModel> {
    private let descriptor: FetchDescriptor<Element>

    public init() {
        self.descriptor = FetchDescriptor<Element>()
    }

    public init(
        filter: Predicate<Element>? = nil,
        sort: [SortDescriptor<Element>] = []
    ) {
        self.descriptor = FetchDescriptor<Element>(predicate: filter, sortBy: sort)
    }

    public init<V: Comparable>(
        filter: Predicate<Element>? = nil,
        sort keyPath: KeyPath<Element, V>,
        order: SortOrder = .forward
    ) {
        self.descriptor = FetchDescriptor<Element>(
            predicate: filter,
            sortBy: [SortDescriptor<Element>(keyPath, order: order)]
        )
    }

    public init(_ descriptor: FetchDescriptor<Element>) {
        self.descriptor = descriptor
    }

    public var wrappedValue: [Element] {
        let ctx = ModelContainer.activeMainContext ?? ModelContainer.fallbackMainContext
        do {
            return try ctx.fetch(descriptor)
        } catch {
            return []
        }
    }
}

// MARK: - SwiftUI Environment & .modelContainer(for:) Integration

private struct ModelContextEnvironmentKey: EnvironmentKey {
    static var defaultValue: ModelContext {
        ModelContainer.activeMainContext ?? ModelContainer.fallbackMainContext
    }
}

extension EnvironmentValues {
    public var modelContext: ModelContext {
        get { self[ModelContextEnvironmentKey.self] }
        set { self[ModelContextEnvironmentKey.self] = newValue }
    }
}

public struct ModelContainerModifier<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let content: Content
    public let container: ModelContainer

    public init(content: Content, container: ModelContainer) {
        self.content = content
        self.container = container
    }

    public var body: Never {
        fatalError("ModelContainerModifier is a primitive OpenPeachSwiftUI view")
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        ModelContainer.activeMainContext = container.mainContext
        let nextContext = context.withEnvironmentValue(\.modelContext, container.mainContext)
        return evaluateOpenPeachView(content, context: nextContext)
    }
}

extension View {
    public func modelContainer(_ container: ModelContainer) -> ModelContainerModifier<Self> {
        ModelContainer.activeMainContext = container.mainContext
        return ModelContainerModifier(content: self, container: container)
    }

    public func modelContainer(
        for modelType: any PersistentModel.Type,
        inMemory: Bool = false
    ) -> ModelContainerModifier<Self> {
        let container = ModelContainer(
            for: [modelType],
            configurations: [ModelConfiguration(isStoredInMemoryOnly: inMemory)]
        )
        return ModelContainerModifier(content: self, container: container)
    }

    public func modelContainer(
        for modelTypes: [any PersistentModel.Type],
        inMemory: Bool = false
    ) -> ModelContainerModifier<Self> {
        let container = ModelContainer(
            for: modelTypes,
            configurations: [ModelConfiguration(isStoredInMemoryOnly: inMemory)]
        )
        return ModelContainerModifier(content: self, container: container)
    }
}

public struct ModelContainerScene<Content: Scene>: Scene, OpenPeachSceneRoot {
    public typealias Body = Never
    public let content: Content
    public let container: ModelContainer

    public init(content: Content, container: ModelContainer) {
        self.content = content
        self.container = container
    }

    public var body: Never {
        fatalError("ModelContainerScene is a primitive OpenPeachSwiftUI scene")
    }

    public func emitRootNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        ModelContainer.activeMainContext = container.mainContext
        let nextContext = context.withEnvironmentValue(\.modelContext, container.mainContext)
        if let root = content as? OpenPeachSceneRoot {
            return root.emitRootNode(context: nextContext)
        }
        return OpenPeachSceneNode(type: "View")
    }
}

extension Scene {
    public func modelContainer(_ container: ModelContainer) -> ModelContainerScene<Self> {
        ModelContainer.activeMainContext = container.mainContext
        return ModelContainerScene(content: self, container: container)
    }

    public func modelContainer(
        for modelType: any PersistentModel.Type,
        inMemory: Bool = false
    ) -> ModelContainerScene<Self> {
        let container = ModelContainer(
            for: [modelType],
            configurations: [ModelConfiguration(isStoredInMemoryOnly: inMemory)]
        )
        return ModelContainerScene(content: self, container: container)
    }

    public func modelContainer(
        for modelTypes: [any PersistentModel.Type],
        inMemory: Bool = false
    ) -> ModelContainerScene<Self> {
        let container = ModelContainer(
            for: modelTypes,
            configurations: [ModelConfiguration(isStoredInMemoryOnly: inMemory)]
        )
        return ModelContainerScene(content: self, container: container)
    }
}
