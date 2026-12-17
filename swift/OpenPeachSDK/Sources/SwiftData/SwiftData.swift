@_exported import Foundation
import SwiftUI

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

// MARK: - Predicate, SortDescriptor & FetchDescriptor

public struct Predicate<T>: @unchecked Sendable {
    private let evaluator: (T) -> Bool
    public let sourceExpression: String?

    public init(_ evaluator: @escaping (T) -> Bool) {
        self.evaluator = evaluator
        self.sourceExpression = nil
    }

    public init(evaluate: @escaping (T) -> Bool, sourceExpression: String? = nil) {
        self.evaluator = evaluate
        self.sourceExpression = sourceExpression
    }

    public func evaluate(_ value: T) -> Bool {
        evaluator(value)
    }
}

public enum SortOrder: Equatable, Hashable, Sendable {
    case forward
    case reverse
}

public struct SortDescriptor<Compared>: @unchecked Sendable {
    private let comparator: (Compared, Compared) -> ComparisonResult

    public init<Value: Comparable>(
        _ keyPath: KeyPath<Compared, Value>,
        order: SortOrder = .forward
    ) {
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

    public func compare(_ lhs: Compared, _ rhs: Compared) -> ComparisonResult {
        comparator(lhs, rhs)
    }
}

public struct FetchDescriptor<T: PersistentModel> {
    public var predicate: Predicate<T>?
    public var sortBy: [SortDescriptor<T>]
    public var fetchLimit: Int?
    public var fetchOffset: Int?

    public init(
        predicate: Predicate<T>? = nil,
        sortBy: [SortDescriptor<T>] = []
    ) {
        self.predicate = predicate
        self.sortBy = sortBy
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
    private var recordsByEntity: [String: [PersistentIdentifier: any PersistentModel]] = [:]
    private var insertionOrderByEntity: [String: [PersistentIdentifier]] = [:]

    public init(_ container: ModelContainer) {
        self.container = container
    }

    public func insert<T: PersistentModel>(_ model: T) {
        let entity = T.entityName
        model.modelContext = self
        if recordsByEntity[entity]?[model.persistentModelID] == nil {
            insertionOrderByEntity[entity, default: []].append(model.persistentModelID)
        }
        recordsByEntity[entity, default: [:]][model.persistentModelID] = model
    }

    public func delete<T: PersistentModel>(_ model: T) {
        let entity = T.entityName
        recordsByEntity[entity]?.removeValue(forKey: model.persistentModelID)
        insertionOrderByEntity[entity]?.removeAll { $0 == model.persistentModelID }
        model.modelContext = nil
    }

    public func save() throws {}

    public func notifyModelMutated(_ model: any PersistentModel, propertyName: String) {}

    public func fetch<T: PersistentModel>(_ descriptor: FetchDescriptor<T> = FetchDescriptor<T>()) throws -> [T] {
        let entity = T.entityName
        let order = insertionOrderByEntity[entity] ?? []
        let map = recordsByEntity[entity] ?? [:]
        var results: [T] = order.compactMap { map[$0] as? T }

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
        if let offset = descriptor.fetchOffset, offset > 0 {
            results = offset < results.count ? Array(results.dropFirst(offset)) : []
        }
        if let limit = descriptor.fetchLimit, limit >= 0 {
            results = Array(results.prefix(limit))
        }
        return results
    }

    public func fetchCount<T: PersistentModel>(_ descriptor: FetchDescriptor<T> = FetchDescriptor<T>()) throws -> Int {
        try fetch(descriptor).count
    }
}

public final class ModelContainer: @unchecked Sendable {
    public nonisolated(unsafe) static var activeMainContext: ModelContext?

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
