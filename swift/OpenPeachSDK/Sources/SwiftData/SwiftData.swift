@_exported import OpenPeachFoundation
import SwiftUI
#if os(WASI)
import WASILibc
#endif

// MARK: - Schema Options & SwiftData Macros

public protocol VersionedSchema {
    static var versionIdentifier: Schema.Version { get }
    static var models: [any PersistentModel.Type] { get }
}

public protocol SchemaMigrationPlan {
    static var schemas: [any VersionedSchema.Type] { get }
}

public final class Schema: @unchecked Sendable {
    public struct Version: Comparable, Equatable, Hashable, Codable, Sendable {
        public let major: Int
        public let minor: Int
        public let patch: Int

        public init(_ major: Int, _ minor: Int, _ patch: Int) {
            self.major = major
            self.minor = minor
            self.patch = patch
        }

        public static func < (lhs: Version, rhs: Version) -> Bool {
            if lhs.major != rhs.major { return lhs.major < rhs.major }
            if lhs.minor != rhs.minor { return lhs.minor < rhs.minor }
            return lhs.patch < rhs.patch
        }
    }

    public let entities: [any PersistentModel.Type]
    public let version: Version

    public init(
        _ types: [any PersistentModel.Type] = [],
        version: Version = Version(1, 0, 0)
    ) {
        self.entities = types
        self.version = version
    }

    public convenience init(versionedSchema: any VersionedSchema.Type) {
        self.init(versionedSchema.models, version: versionedSchema.versionIdentifier)
    }

    public enum Attribute {
        public struct Option: Equatable, Hashable, Sendable {
            public let rawValue: String

            public init(rawValue: String) {
                self.rawValue = rawValue
            }

            public static let unique = Option(rawValue: "unique")
            public static let externalStorage = Option(rawValue: "externalStorage")
            public static let allowsCloudEncryption = Option(rawValue: "allowsCloudEncryption")
            public static let spotlight = Option(rawValue: "spotlight")
            public static let ephemeral = Option(rawValue: "ephemeral")
            public static let preserveValueOnDeletion = Option(rawValue: "preserveValueOnDeletion")

            public static func transformable(by transformerName: String) -> Option {
                Option(rawValue: "transformable:\(transformerName)")
            }
        }
    }

    public enum Relationship {
        public enum DeleteRule: String, Equatable, Hashable, Sendable {
            case nullify
            case cascade
            case deny
            case noAction
        }

        public struct Option: Equatable, Hashable, Sendable {
            public let rawValue: String

            public init(rawValue: String) {
                self.rawValue = rawValue
            }

            public static let unique = Option(rawValue: "unique")
        }
    }
}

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

@attached(peer)
public macro Attribute(
    _ options: Schema.Attribute.Option...,
    originalName: String? = nil,
    hashModifier: String? = nil
) = #externalMacro(
    module: "OpenPeachSwiftDataMacros",
    type: "AttributeMacro"
)

@attached(peer)
public macro Relationship(
    _ options: Schema.Relationship.Option...,
    deleteRule: Schema.Relationship.DeleteRule = .nullify,
    minimumModelCount: Int? = 0,
    maximumModelCount: Int? = 0,
    originalName: String? = nil,
    inverse: AnyKeyPath? = nil,
    hashModifier: String? = nil
) = #externalMacro(
    module: "OpenPeachSwiftDataMacros",
    type: "RelationshipMacro"
)

@attached(peer)
public macro Transient() = #externalMacro(
    module: "OpenPeachSwiftDataMacros",
    type: "TransientMacro"
)

@freestanding(expression)
public macro Predicate<T>(
    _ body: (T) -> Bool
) -> Predicate<T> = #externalMacro(
    module: "OpenPeachSwiftDataMacros",
    type: "PredicateMacro"
)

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
    if let direct = raw as? T {
        return direct
    }
    if T.self == String.self {
        return (raw.map { String(describing: $0) } ?? "") as! T
    }
    if T.self == Int.self {
        if let d = raw as? Double { return Int(d) as! T }
        if let s = raw as? String, let parsed = Int(s) { return parsed as! T }
        return 0 as! T
    }
    if T.self == Int64.self {
        if let i = raw as? Int { return Int64(i) as! T }
        return Int64(0) as! T
    }
    if T.self == Double.self {
        if let i = raw as? Int { return Double(i) as! T }
        if let s = raw as? String, let parsed = Double(s) { return parsed as! T }
        return 0.0 as! T
    }
    if T.self == Float.self {
        if let d = raw as? Double { return Float(d) as! T }
        return Float(0.0) as! T
    }
    if T.self == Bool.self {
        if let i = raw as? Int { return (i != 0) as! T }
        if let s = raw as? String { return (s.lowercased() == "true" || s == "1") as! T }
        return false as! T
    }
    if T.self == Date.self {
        if let d = raw as? Double { return Date(timeIntervalSince1970: d) as! T }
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
    if T.self == [String].self { return [String]() as! T }
    if T.self == [Int].self { return [Int]() as! T }
    if T.self == [Double].self { return [Double]() as! T }
    fatalError("OpenPeachSwiftData: Unsupported property type \(T.self) for value \(String(describing: raw))")
}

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

public extension PersistentModel {
    var id: PersistentIdentifier { persistentModelID }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.persistentModelID == rhs.persistentModelID
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(persistentModelID)
    }

    static var entityName: String {
        String(describing: Self.self)
    }
}

// MARK: - Errors, Predicate, SortDescriptor & FetchDescriptor

public enum SwiftDataError: Error, Equatable, Sendable {
    case invalidFilter(String)
    case persistenceFailure(String)
    case modelNotFound(String)
}

public struct Predicate<T>: @unchecked Sendable {
    private let evaluator: (T) -> Bool
    public let sourceExpression: String?
    public let rawFilterJSON: String?

    public init(_ evaluator: @escaping (T) -> Bool) {
        self.evaluator = evaluator
        self.sourceExpression = nil
        self.rawFilterJSON = nil
    }

    public init(
        evaluate: @escaping (T) -> Bool,
        sourceExpression: String? = nil,
        rawFilterJSON: String? = nil
    ) {
        self.evaluator = evaluate
        self.sourceExpression = sourceExpression
        self.rawFilterJSON = rawFilterJSON
    }

    public init(rawFilterJSON: String) {
        self.evaluator = { _ in true }
        self.sourceExpression = nil
        self.rawFilterJSON = rawFilterJSON
    }

    public func evaluate(_ value: T) -> Bool {
        evaluator(value)
    }
}

public enum SortOrder: String, Equatable, Hashable, Sendable {
    case forward = "asc"
    case reverse = "desc"
}

public struct SortDescriptor<Compared>: @unchecked Sendable {
    public let propertyName: String?
    public let order: SortOrder
    private let comparator: (Compared, Compared) -> ComparisonResult

    public init<Value: Comparable>(
        _ keyPath: KeyPath<Compared, Value>,
        order: SortOrder = .forward
    ) {
        self.propertyName = nil
        self.order = order
        self.comparator = { lhs, rhs in
            let lv = lhs[keyPath: keyPath]
            let rv = rhs[keyPath: keyPath]
            if lv == rv { return .orderedSame }
            let asc = lv < rv
            if order == .forward {
                return asc ? .orderedAscending : .orderedDescending
            } else {
                return asc ? .orderedDescending : .orderedAscending
            }
        }
    }

    public init(property: String, order: SortOrder = .forward) {
        self.propertyName = property
        self.order = order
        self.comparator = { _, _ in .orderedSame }
    }

    public init(
        _ keyPath: KeyPath<Compared, String>,
        comparator: String.StandardComparator,
        order: SortOrder = .forward
    ) {
        _ = comparator
        self.init(keyPath, order: order)
    }

    public init(
        _ keyPath: KeyPath<Compared, String?>,
        comparator: String.StandardComparator,
        order: SortOrder = .forward
    ) {
        _ = comparator
        self.propertyName = nil
        self.order = order
        self.comparator = { lhs, rhs in
            let lv = lhs[keyPath: keyPath] ?? ""
            let rv = rhs[keyPath: keyPath] ?? ""
            if lv == rv { return .orderedSame }
            let asc = lv < rv
            if order == .forward {
                return asc ? .orderedAscending : .orderedDescending
            } else {
                return asc ? .orderedDescending : .orderedAscending
            }
        }
    }

    public func compare(_ lhs: Compared, _ rhs: Compared) -> ComparisonResult {
        comparator(lhs, rhs)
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
    private static func callHost(isQuery: Bool, payload: [String: Any]) -> (response: [String: Any], handledByHost: Bool) {
        #if os(WASI)
        guard let reqData = try? JSONSerialization.data(withJSONObject: payload, options: []) else {
            return (["ok": false, "code": "ENCODE_ERROR", "error": "Failed to serialize SwiftData request"], true)
        }
        let hostPath = isQuery ? "/.openpeach_host/db_query" : "/.openpeach_host/db_exec"
        let fd = hostPath.withCString { cPath in
            WASILibc.open(cPath, WASILibc.O_RDWR)
        }
        guard fd >= 0 else {
            let fallback = isQuery
                ? NativeInMemorySwiftDataFallback.shared.query(payload)
                : NativeInMemorySwiftDataFallback.shared.exec(payload)
            return (fallback, false)
        }
        defer { _ = WASILibc.close(fd) }

        let reqBytes = Array(reqData)
        let written: Int = reqBytes.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return -1 }
            return WASILibc.write(fd, base, reqBytes.count)
        }
        if written < 0 {
            return (["ok": false, "code": "HOST_WRITE_ERROR", "error": "Failed to write to openpeach_host"], true)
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
            let fallback = isQuery
                ? NativeInMemorySwiftDataFallback.shared.query(payload)
                : NativeInMemorySwiftDataFallback.shared.exec(payload)
            return (fallback, false)
        }

        if let decoded = (try? JSONSerialization.jsonObject(with: responseData)) as? [String: Any] {
            return (decoded, true)
        }
        return (["ok": false, "code": "DECODE_ERROR", "error": "Invalid JSON returned by openpeach_host"], true)
        #else
        let fallback = isQuery
            ? NativeInMemorySwiftDataFallback.shared.query(payload)
            : NativeInMemorySwiftDataFallback.shared.exec(payload)
        return (fallback, false)
        #endif
    }

    static func exec(_ payload: [String: Any]) -> [String: Any] {
        callHost(isQuery: false, payload: payload).response
    }

    static func query(_ payload: [String: Any]) -> [String: Any] {
        callHost(isQuery: true, payload: payload).response
    }

    static func queryWithHostStatus(_ payload: [String: Any]) -> (response: [String: Any], handledByHost: Bool) {
        callHost(isQuery: true, payload: payload)
    }
}

// MARK: - ModelConfiguration, ModelContainer & ModelContext

public struct ModelConfiguration: @unchecked Sendable {
    public struct GroupContainer: Equatable, Hashable, Sendable {
        public let identifier: String?
        public static let automatic = GroupContainer(identifier: nil)
        public static let none = GroupContainer(identifier: "")
        public static func identifier(_ id: String) -> GroupContainer {
            GroupContainer(identifier: id)
        }
    }

    public struct CloudKitDatabase: Equatable, Hashable, Sendable {
        public let identifier: String?
        public static let automatic = CloudKitDatabase(identifier: nil)
        public static let none = CloudKitDatabase(identifier: "")
        public static func `private`(_ id: String) -> CloudKitDatabase {
            CloudKitDatabase(identifier: id)
        }
    }

    public let name: String
    public let schema: Schema?
    public let isStoredInMemoryOnly: Bool
    public let allowsSave: Bool
    public let groupContainer: GroupContainer
    public let cloudKitDatabase: CloudKitDatabase
    public let url: URL?

    public init(
        _ name: String? = nil,
        schema: Schema? = nil,
        isStoredInMemoryOnly: Bool = false,
        allowsSave: Bool = true,
        groupContainer: GroupContainer = .automatic,
        cloudKitDatabase: CloudKitDatabase = .automatic
    ) {
        self.name = name ?? "default"
        self.schema = schema
        self.isStoredInMemoryOnly = isStoredInMemoryOnly
        self.allowsSave = allowsSave
        self.groupContainer = groupContainer
        self.cloudKitDatabase = cloudKitDatabase
        self.url = nil
    }

    public init(
        _ name: String? = nil,
        schema: Schema? = nil,
        url: URL,
        allowsSave: Bool = true,
        cloudKitDatabase: CloudKitDatabase = .automatic
    ) {
        self.name = name ?? "default"
        self.schema = schema
        self.isStoredInMemoryOnly = false
        self.allowsSave = allowsSave
        self.groupContainer = .automatic
        self.cloudKitDatabase = cloudKitDatabase
        self.url = url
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
        container.storeTrackedModel(model)
        if autosaveEnabled {
            _ = persistModel(model)
        }
    }

    public func delete<T: PersistentModel>(_ model: T) {
        delete(id: model.persistentModelID)
        model.modelContext = nil
    }

    public func delete(id persistentID: PersistentIdentifier) {
        trackedModels.removeValue(forKey: persistentID)
        container.removeTrackedModel(id: persistentID)
        _ = SwiftDataHostBridge.exec([
            "op": "delete",
            "entity": persistentID.entityName,
            "id": persistentID.id
        ])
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
    }

    public func notifyModelMutated(_ model: any PersistentModel, propertyName: String) {
        _ = propertyName
        trackedModels[model.persistentModelID] = model
        if autosaveEnabled {
            _ = persistModel(model)
        }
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

    internal static func buildQueryPayload<T: PersistentModel>(
        for descriptor: FetchDescriptor<T>
    ) -> (payload: [String: Any], canPushDownPagination: Bool) {
        let entity = T.entityName
        var payload: [String: Any] = [
            "entity": entity
        ]
        if let rawFilter = descriptor.rawFilterJSON {
            payload["rawFilterJSON"] = rawFilter
        }
        let allSortsWireExpressible = descriptor.sortBy.allSatisfy { sd in
            guard let prop = sd.propertyName else { return false }
            return !prop.isEmpty
        }
        if !descriptor.sortBy.isEmpty {
            let sortSpecs: [[String: Any]] = descriptor.sortBy.compactMap { sd in
                guard let prop = sd.propertyName, !prop.isEmpty else { return nil }
                return ["property": prop, "order": sd.order.rawValue]
            }
            if !sortSpecs.isEmpty {
                payload["sort"] = sortSpecs
            }
        }
        let canPushDownPagination = descriptor.predicate == nil && allSortsWireExpressible
        if canPushDownPagination {
            if let offset = descriptor.fetchOffset, offset > 0 {
                payload["offset"] = offset
            }
            if let limit = descriptor.fetchLimit, limit >= 0 {
                payload["limit"] = limit
            }
        }
        return (payload, canPushDownPagination)
    }

    public func fetch<T: PersistentModel>(_ descriptor: FetchDescriptor<T> = FetchDescriptor<T>()) throws -> [T] {
        let entity = T.entityName
        let (payload, canPushDownPagination) = Self.buildQueryPayload(for: descriptor)

        let (resp, handledByHost) = SwiftDataHostBridge.queryWithHostStatus(payload)
        if (resp["ok"] as? Bool) == false {
            let code = resp["code"] as? String ?? "QUERY_ERROR"
            let message = resp["error"] as? String ?? "SwiftData query failed"
            if code == "INVALID_FILTER" {
                throw SwiftDataError.invalidFilter(message)
            }
            throw SwiftDataError.persistenceFailure(message)
        }

        let rawRows = resp["rows"] as? [[String: Any]] ?? []
        var results: [T] = []
        results.reserveCapacity(rawRows.count)

        for row in rawRows {
            guard let rowId = row["id"] as? String else { continue }
            let rowEntity = (row["entity"] as? String) ?? entity
            let props = row["properties"] as? [String: Any] ?? [:]
            let pid = PersistentIdentifier(entityName: rowEntity, id: rowId)
            let instance: T
            if let existing = (trackedModels[pid] as? T) ?? (container.trackedModel(id: pid) as? T) {
                instance = existing
                trackedModels[pid] = existing
            } else {
                instance = T(openPeachPersistentID: pid, openPeachProperties: props)
                instance.modelContext = self
                trackedModels[pid] = instance
                container.storeTrackedModel(instance)
            }
            results.append(instance)
        }

        if let predicate = descriptor.predicate {
            results = results.filter { predicate.evaluate($0) }
        }
        if !descriptor.sortBy.isEmpty {
            results.sort { lhs, rhs in
                for sort in descriptor.sortBy {
                    let cmp = sort.compare(lhs, rhs)
                    if cmp != .orderedSame {
                        return cmp == .orderedAscending
                    }
                }
                return false
            }
        }
        if !(handledByHost && canPushDownPagination) {
            if let offset = descriptor.fetchOffset, offset > 0 {
                results = offset < results.count ? Array(results.dropFirst(offset)) : []
            }
            if let limit = descriptor.fetchLimit, limit >= 0 {
                results = Array(results.prefix(limit))
            }
        }
        return results
    }

    public func fetchCount<T: PersistentModel>(_ descriptor: FetchDescriptor<T> = FetchDescriptor<T>()) throws -> Int {
        try fetch(descriptor).count
    }
}

public final class ModelContainer: @unchecked Sendable {
    public nonisolated(unsafe) static var activeMainContext: ModelContext?

    private let identityLock = NSLock()
    private var identityMap: [PersistentIdentifier: any PersistentModel] = [:]

    internal func storeTrackedModel(_ model: any PersistentModel) {
        identityLock.lock()
        defer { identityLock.unlock() }
        identityMap[model.persistentModelID] = model
    }

    internal func removeTrackedModel(id: PersistentIdentifier) {
        identityLock.lock()
        defer { identityLock.unlock() }
        identityMap.removeValue(forKey: id)
    }

    internal func trackedModel(id: PersistentIdentifier) -> (any PersistentModel)? {
        identityLock.lock()
        defer { identityLock.unlock() }
        return identityMap[id]
    }

    public let schema: Schema
    public let modelTypes: [any PersistentModel.Type]
    public let configurations: [ModelConfiguration]
    public lazy var mainContext: ModelContext = {
        let ctx = ModelContext(self)
        ModelContainer.activeMainContext = ctx
        return ctx
    }()

    public init(
        for schema: Schema,
        migrationPlan: (any SchemaMigrationPlan.Type)? = nil,
        configurations: [ModelConfiguration] = [ModelConfiguration()]
    ) {
        self.schema = schema
        self.modelTypes = schema.entities
        self.configurations = configurations.isEmpty ? [ModelConfiguration()] : configurations
        self.registerSchemas()
        ModelContainer.activeMainContext = self.mainContext
    }

    private func registerSchemas() {
        for modelType in modelTypes {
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

    public convenience init(
        for schema: Schema,
        migrationPlan: (any SchemaMigrationPlan.Type)? = nil,
        configurations: ModelConfiguration...
    ) {
        self.init(
            for: schema,
            migrationPlan: migrationPlan,
            configurations: configurations.isEmpty ? [ModelConfiguration()] : configurations
        )
    }

    public convenience init(
        for modelTypes: [any PersistentModel.Type],
        configurations: [ModelConfiguration] = [ModelConfiguration()]
    ) {
        self.init(
            for: Schema(modelTypes),
            configurations: configurations
        )
    }

    public convenience init(
        for modelTypes: any PersistentModel.Type...,
        migrationPlan: (any SchemaMigrationPlan.Type)? = nil,
        configurations: ModelConfiguration...
    ) {
        self.init(
            for: Schema(modelTypes),
            migrationPlan: migrationPlan,
            configurations: configurations.isEmpty ? [ModelConfiguration()] : configurations
        )
    }

    public convenience init(
        for modelType: any PersistentModel.Type,
        configurations: ModelConfiguration...
    ) {
        self.init(
            for: Schema([modelType]),
            configurations: configurations.isEmpty ? [ModelConfiguration()] : configurations
        )
    }
}

// MARK: - @Query

@propertyWrapper
public struct Query<Element: PersistentModel> {
    private let descriptor: FetchDescriptor<Element>

    public init(
        filter: Predicate<Element>? = nil,
        sort: [SortDescriptor<Element>] = []
    ) {
        self.descriptor = FetchDescriptor<Element>(predicate: filter, sortBy: sort)
    }

    public init<Value: Comparable>(
        filter: Predicate<Element>? = nil,
        sort keyPath: KeyPath<Element, Value>,
        order: SortOrder = .forward
    ) {
        self.descriptor = FetchDescriptor<Element>(
            predicate: filter,
            sortBy: [SortDescriptor(keyPath, order: order)]
        )
    }

    public var wrappedValue: [Element] {
        guard let ctx = ModelContainer.activeMainContext else { return [] }
        return (try? ctx.fetch(descriptor)) ?? []
    }
}

// MARK: - SwiftUI Environment Integration

private struct ModelContextEnvironmentKey: EnvironmentKey {
    static var defaultValue: ModelContext {
        if let active = ModelContainer.activeMainContext {
            return active
        }
        let container = ModelContainer(for: [], configurations: [ModelConfiguration(isStoredInMemoryOnly: true)])
        return container.mainContext
    }
}

public extension EnvironmentValues {
    var modelContext: ModelContext {
        get { self[ModelContextEnvironmentKey.self] }
        set { self[ModelContextEnvironmentKey.self] = newValue }
    }
}

public extension View {
    func modelContainer(_ container: ModelContainer) -> some View {
        ModelContainer.activeMainContext = container.mainContext
        return self.environment(\.modelContext, container.mainContext)
    }

    func modelContainer(
        for modelType: any PersistentModel.Type,
        inMemory: Bool = false
    ) -> some View {
        let container = ModelContainer(
            for: [modelType],
            configurations: [ModelConfiguration(isStoredInMemoryOnly: inMemory)]
        )
        return modelContainer(container)
    }

    func modelContainer(
        for modelTypes: [any PersistentModel.Type],
        inMemory: Bool = false
    ) -> some View {
        let container = ModelContainer(
            for: modelTypes,
            configurations: [ModelConfiguration(isStoredInMemoryOnly: inMemory)]
        )
        return modelContainer(container)
    }
}

public struct ModelContainerScene<Content: Scene>: Scene {
    public let content: Content
    public let container: ModelContainer

    public init(content: Content, container: ModelContainer) {
        self.content = content
        self.container = container
        ModelContainer.activeMainContext = container.mainContext
    }

    public var body: Content {
        content
    }
}

public extension Scene {
    func modelContainer(_ container: ModelContainer) -> ModelContainerScene<Self> {
        ModelContainerScene(content: self, container: container)
    }

    func modelContainer(
        for modelType: any PersistentModel.Type,
        inMemory: Bool = false
    ) -> ModelContainerScene<Self> {
        let container = ModelContainer(
            for: [modelType],
            configurations: [ModelConfiguration(isStoredInMemoryOnly: inMemory)]
        )
        return ModelContainerScene(content: self, container: container)
    }

    func modelContainer(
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

public protocol ModelExecutor: AnyObject, Sendable {
    var modelContext: ModelContext { get }
}

public final class DefaultSerialModelExecutor: ModelExecutor, @unchecked Sendable {
    public let modelContext: ModelContext

    public init(modelContext: ModelContext) {
        self.modelContext = modelContext
    }
}

public protocol ModelActor: Actor {
    nonisolated var modelExecutor: any ModelExecutor { get }
    nonisolated var modelContainer: ModelContainer { get }
}

public extension ModelActor {
    var modelContext: ModelContext {
        modelExecutor.modelContext
    }
}
