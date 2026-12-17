import Foundation
import SwiftUI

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

    public init(_ evaluator: @escaping (T) -> Bool) {
        self.evaluator = evaluator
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

public struct ModelConfiguration: Sendable {
    public let name: String
    public let isStoredInMemoryOnly: Bool

    public init(_ name: String = "default", isStoredInMemoryOnly: Bool = false) {
        self.name = name
        self.isStoredInMemoryOnly = isStoredInMemoryOnly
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

    public let modelTypes: [any PersistentModel.Type]
    public let configurations: [ModelConfiguration]
    public lazy var mainContext: ModelContext = {
        let ctx = ModelContext(self)
        ModelContainer.activeMainContext = ctx
        return ctx
    }()

    public init(
        for modelTypes: [any PersistentModel.Type],
        configurations: [ModelConfiguration] = [ModelConfiguration()]
    ) {
        self.modelTypes = modelTypes
        self.configurations = configurations
    }

    public convenience init(
        for modelType: any PersistentModel.Type,
        configurations: ModelConfiguration...
    ) {
        self.init(
            for: [modelType],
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
