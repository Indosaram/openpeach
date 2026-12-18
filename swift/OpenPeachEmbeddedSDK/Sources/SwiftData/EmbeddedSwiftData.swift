// OpenPeach Phase B Embedded SwiftData
// Lightweight generic in-memory persistence (EmbeddedPersistentModel, ModelContainer, ModelContext)
// with zero @Model macro reflection and zero existential boxes.

public protocol EmbeddedPersistentModel {
    associatedtype PersistentID: Hashable
    var persistentID: PersistentID { get }
    static var modelSchemaName: String { get }
}

extension EmbeddedPersistentModel {
    public static var modelSchemaName: String { "default" }
}

public struct FetchDescriptor<Model: EmbeddedPersistentModel> {
    public var predicate: ((Model) -> Bool)?
    public var fetchLimit: Int?

    public init(predicate: ((Model) -> Bool)? = nil, fetchLimit: Int? = nil) {
        self.predicate = predicate
        self.fetchLimit = fetchLimit
    }
}

internal final class _TypedModelTable<T: EmbeddedPersistentModel> {
    var items: [T] = []
}

internal final class _OpaqueModelTable {
    let rawPtr: UnsafeMutableRawPointer
    private let releaseFn: (UnsafeMutableRawPointer) -> Void

    init<T: EmbeddedPersistentModel>(_ table: _TypedModelTable<T>) {
        self.rawPtr = Unmanaged.passRetained(table).toOpaque()
        self.releaseFn = { ptr in
            Unmanaged<_TypedModelTable<T>>.fromOpaque(ptr).release()
        }
    }

    deinit {
        releaseFn(rawPtr)
    }

    func typed<T: EmbeddedPersistentModel>(as _: T.Type) -> _TypedModelTable<T> {
        Unmanaged<_TypedModelTable<T>>.fromOpaque(rawPtr).takeUnretainedValue()
    }
}

internal final class _ModelStorage: @unchecked Sendable {
    private struct _TableEntry {
        var key: String
        var table: _OpaqueModelTable
    }

    private var tables: [_TableEntry] = []
    var hasChanges: Bool = false
    var saveCount: Int = 0

    private static func _utf8Equal(_ a: String, _ b: String) -> Bool {
        let au = a.utf8
        let bu = b.utf8
        if au.count != bu.count { return false }
        var ai = au.startIndex
        var bi = bu.startIndex
        while ai < au.endIndex {
            if au[ai] != bu[bi] { return false }
            ai = au.index(after: ai)
            bi = bu.index(after: bi)
        }
        return true
    }

    func table<T: EmbeddedPersistentModel>(for type: T.Type) -> _TypedModelTable<T> {
        let key = T.modelSchemaName
        for i in 0..<tables.count {
            if Self._utf8Equal(tables[i].key, key) {
                return tables[i].table.typed(as: T.self)
            }
        }
        let created = _TypedModelTable<T>()
        tables.append(_TableEntry(key: key, table: _OpaqueModelTable(created)))
        return created
    }
}

public final class ModelContainer: @unchecked Sendable {
    internal let storage: _ModelStorage
    public let mainContext: ModelContext

    public init() {
        let store = _ModelStorage()
        self.storage = store
        self.mainContext = ModelContext(storage: store)
    }
}

public final class ModelContext: @unchecked Sendable {
    private let storage: _ModelStorage

    internal init(storage: _ModelStorage) {
        self.storage = storage
    }

    public init(_ container: ModelContainer) {
        self.storage = container.storage
    }

    public var hasChanges: Bool {
        storage.hasChanges
    }

    public var saveCount: Int {
        storage.saveCount
    }

    public func insert<T: EmbeddedPersistentModel>(_ model: T) {
        let table = storage.table(for: T.self)
        for idx in 0..<table.items.count {
            if table.items[idx].persistentID == model.persistentID {
                table.items[idx] = model
                storage.hasChanges = true
                return
            }
        }
        table.items.append(model)
        storage.hasChanges = true
    }

    public func delete<T: EmbeddedPersistentModel>(_ model: T) {
        let table = storage.table(for: T.self)
        for idx in 0..<table.items.count {
            if table.items[idx].persistentID == model.persistentID {
                table.items.remove(at: idx)
                storage.hasChanges = true
                return
            }
        }
    }

    public func fetch<T: EmbeddedPersistentModel>(_ descriptor: FetchDescriptor<T> = FetchDescriptor<T>()) -> [T] {
        let table = storage.table(for: T.self)
        var result: [T] = []
        result.reserveCapacity(table.items.count)
        for item in table.items {
            if let pred = descriptor.predicate, !pred(item) {
                continue
            }
            result.append(item)
            if let limit = descriptor.fetchLimit, result.count >= limit {
                break
            }
        }
        return result
    }

    public func fetch<T: EmbeddedPersistentModel>(_ type: T.Type) -> [T] {
        fetch(FetchDescriptor<T>())
    }

    public func fetchCount<T: EmbeddedPersistentModel>(_ descriptor: FetchDescriptor<T> = FetchDescriptor<T>()) -> Int {
        fetch(descriptor).count
    }

    public func save() {
        storage.hasChanges = false
        storage.saveCount += 1
    }
}
