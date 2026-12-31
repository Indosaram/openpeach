import Foundation
import OpenPeachFoundation

public enum NSAttributeType: UInt, Sendable, Codable {
    case undefinedAttributeType = 0
    case integer16AttributeType = 100
    case integer32AttributeType = 200
    case integer64AttributeType = 300
    case decimalAttributeType = 400
    case doubleAttributeType = 500
    case floatAttributeType = 600
    case stringAttributeType = 700
    case booleanAttributeType = 800
    case dateAttributeType = 900
    case binaryDataAttributeType = 1000
    case UUIDAttributeType = 1100
    case URIAttributeType = 1200
    case transformableAttributeType = 1800
}

public final class NSAttributeDescription: @unchecked Sendable {
    public var name: String
    public var attributeType: NSAttributeType
    public var isOptional: Bool
    public var defaultValue: Any?

    public init(
        name: String,
        attributeType: NSAttributeType = .stringAttributeType,
        isOptional: Bool = true,
        defaultValue: Any? = nil
    ) {
        self.name = name
        self.attributeType = attributeType
        self.isOptional = isOptional
        self.defaultValue = defaultValue
    }
}

public final class NSRelationshipDescription: @unchecked Sendable {
    public var name: String
    public var destinationEntityName: String?
    public var isToMany: Bool
    public var isOptional: Bool

    public init(
        name: String,
        destinationEntityName: String? = nil,
        isToMany: Bool = false,
        isOptional: Bool = true
    ) {
        self.name = name
        self.destinationEntityName = destinationEntityName
        self.isToMany = isToMany
        self.isOptional = isOptional
    }
}

public final class NSEntityDescription: @unchecked Sendable {
    public var name: String
    public var managedObjectClassName: String
    public var attributesByName: [String: NSAttributeDescription] = [:]
    public var relationshipsByName: [String: NSRelationshipDescription] = [:]

    public init(name: String, managedObjectClassName: String? = nil) {
        self.name = name
        self.managedObjectClassName = managedObjectClassName ?? name
    }

    public static func entity(forEntityName name: String, in context: NSManagedObjectContext) -> NSEntityDescription? {
        context.persistentStoreCoordinator?.managedObjectModel.entitiesByName[name]
    }

    @discardableResult
    public static func insertNewObject(forEntityName entityName: String, into context: NSManagedObjectContext) -> NSManagedObject {
        let entity = entity(forEntityName: entityName, in: context) ?? NSEntityDescription(name: entityName)
        let obj = NSManagedObject(entity: entity, insertInto: context)
        return obj
    }
}

public final class NSManagedObjectModel: @unchecked Sendable {
    public var entities: [NSEntityDescription]
    public var entitiesByName: [String: NSEntityDescription] {
        var map: [String: NSEntityDescription] = [:]
        for e in entities { map[e.name] = e }
        return map
    }

    public init(entities: [NSEntityDescription] = []) {
        self.entities = entities
    }

    /// Parses an Apple `.xcdatamodeld` / `.xcdatamodel/contents` XML string into entities & attributes.
    public static func parseXCDataModelXML(_ xml: String) -> NSManagedObjectModel {
        var parsedEntities: [NSEntityDescription] = []
        let lines = xml.components(separatedBy: .newlines)
        var currentEntity: NSEntityDescription?

        func extractAttr(_ key: String, from line: String) -> String? {
            let needle = "\(key)=\""
            guard let start = line.range(of: needle) else { return nil }
            let rest = line[start.upperBound...]
            guard let end = rest.firstIndex(of: "\"") else { return nil }
            return String(rest[..<end])
        }

        for rawLine in lines {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("<entity ") {
                let name = extractAttr("name", from: line) ?? "Entity"
                let className = extractAttr("representedClassName", from: line) ?? name
                currentEntity = NSEntityDescription(name: name, managedObjectClassName: className)
            } else if line.hasPrefix("</entity>") {
                if let entity = currentEntity {
                    parsedEntities.append(entity)
                    currentEntity = nil
                }
            } else if line.hasPrefix("<attribute "), let entity = currentEntity {
                let name = extractAttr("name", from: line) ?? ""
                let typeStr = extractAttr("attributeType", from: line) ?? "String"
                let optional = (extractAttr("optional", from: line) ?? "YES").uppercased() != "NO"
                let attrType: NSAttributeType
                switch typeStr {
                case "Integer 16": attrType = .integer16AttributeType
                case "Integer 32": attrType = .integer32AttributeType
                case "Integer 64": attrType = .integer64AttributeType
                case "Double": attrType = .doubleAttributeType
                case "Float": attrType = .floatAttributeType
                case "Boolean": attrType = .booleanAttributeType
                case "Date": attrType = .dateAttributeType
                case "Binary": attrType = .binaryDataAttributeType
                case "UUID": attrType = .UUIDAttributeType
                case "URI": attrType = .URIAttributeType
                default: attrType = .stringAttributeType
                }
                if !name.isEmpty {
                    entity.attributesByName[name] = NSAttributeDescription(
                        name: name,
                        attributeType: attrType,
                        isOptional: optional
                    )
                }
            } else if line.hasPrefix("<relationship "), let entity = currentEntity {
                let name = extractAttr("name", from: line) ?? ""
                let dest = extractAttr("destinationEntity", from: line)
                let toMany = (extractAttr("toMany", from: line) ?? "NO").uppercased() == "YES"
                if !name.isEmpty {
                    entity.relationshipsByName[name] = NSRelationshipDescription(
                        name: name,
                        destinationEntityName: dest,
                        isToMany: toMany
                    )
                }
            }
        }
        return NSManagedObjectModel(entities: parsedEntities)
    }

    public convenience init?(contentsOf url: URL) {
        guard let data = try? Data(contentsOf: url), let xml = String(data: data, encoding: .utf8) else {
            return nil
        }
        let parsed = NSManagedObjectModel.parseXCDataModelXML(xml)
        self.init(entities: parsed.entities)
    }
}

public final class NSManagedObjectID: Hashable, @unchecked Sendable {
    public let entityName: String
    public let identifier: String
    public let isTemporaryID: Bool

    public init(entityName: String, identifier: String = UUID().uuidString, isTemporaryID: Bool = false) {
        self.entityName = entityName
        self.identifier = identifier
        self.isTemporaryID = isTemporaryID
    }

    public func uriRepresentation() -> URL {
        let encEntity = entityName.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? "Entity"
        let encId = identifier.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? "unknown"
        return URL(string: "x-coredata://openpeach/\(encEntity)/\(encId)")
            ?? URL(string: "x-coredata://openpeach/Entity/unknown")!
    }

    public static func == (lhs: NSManagedObjectID, rhs: NSManagedObjectID) -> Bool {
        lhs.entityName == rhs.entityName && lhs.identifier == rhs.identifier
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(entityName)
        hasher.combine(identifier)
    }
}

open class NSManagedObject: @unchecked Sendable {
    public let entity: NSEntityDescription
    public var objectID: NSManagedObjectID
    public weak var managedObjectContext: NSManagedObjectContext?
    public private(set) var isInserted: Bool = false
    public private(set) var isUpdated: Bool = false
    public private(set) var isDeleted: Bool = false
    internal var storage: [String: Any] = [:]

    public required init(entity: NSEntityDescription, insertInto context: NSManagedObjectContext?) {
        self.entity = entity
        self.objectID = NSManagedObjectID(entityName: entity.name, isTemporaryID: true)
        for (k, attr) in entity.attributesByName {
            if let def = attr.defaultValue {
                storage[k] = def
            }
        }
        if let context {
            context.insert(self)
        }
    }

    public convenience init(context: NSManagedObjectContext) {
        let entityName = String(describing: type(of: self))
        let entity = context.persistentStoreCoordinator?.managedObjectModel.entitiesByName[entityName]
            ?? NSEntityDescription(name: entityName)
        self.init(entity: entity, insertInto: context)
    }

    open func value(forKey key: String) -> Any? {
        storage[key]
    }

    open func setValue(_ value: Any?, forKey key: String) {
        if let value {
            storage[key] = value
        } else {
            storage.removeValue(forKey: key)
        }
        if !isInserted {
            isUpdated = true
        }
        managedObjectContext?.markUpdated(self)
    }

    internal func markSaved(permanentID: NSManagedObjectID) {
        self.objectID = permanentID
        self.isInserted = false
        self.isUpdated = false
    }

    internal func markInserted() {
        self.isInserted = true
        self.isDeleted = false
    }

    internal func markDeleted() {
        self.isDeleted = true
    }

    internal func resetRollbackFlags() {
        self.isUpdated = false
        self.isDeleted = false
    }
}

public struct CoreDataPredicate: @unchecked Sendable {
    public let evaluate: (NSManagedObject) -> Bool

    public init(_ evaluate: @escaping (NSManagedObject) -> Bool) {
        self.evaluate = evaluate
    }

    public static func equals(_ key: String, _ value: String) -> CoreDataPredicate {
        CoreDataPredicate { ($0.value(forKey: key) as? String) == value }
    }

    public static func equals(_ key: String, _ value: Int) -> CoreDataPredicate {
        CoreDataPredicate { ($0.value(forKey: key) as? Int) == value }
    }

    public static func equals(_ key: String, _ value: Bool) -> CoreDataPredicate {
        CoreDataPredicate { ($0.value(forKey: key) as? Bool) == value }
    }

    public static func contains(_ key: String, _ substring: String) -> CoreDataPredicate {
        CoreDataPredicate {
            guard let s = $0.value(forKey: key) as? String else { return false }
            return s.localizedCaseInsensitiveContains(substring)
        }
    }
}

public struct CoreDataSortDescriptor: Sendable {
    public let key: String
    public let ascending: Bool

    public init(key: String, ascending: Bool = true) {
        self.key = key
        self.ascending = ascending
    }
}

public final class NSFetchRequest<ResultType: NSManagedObject>: @unchecked Sendable {
    public let entityName: String
    public var predicate: CoreDataPredicate?
    public var sortDescriptors: [CoreDataSortDescriptor] = []
    public var fetchLimit: Int = 0
    public var fetchOffset: Int = 0

    public init(entityName: String) {
        self.entityName = entityName
    }
}

public let NSSQLiteStoreType = "SQLite"
public let NSInMemoryStoreType = "InMemory"

public final class NSPersistentStoreDescription: @unchecked Sendable {
    public var type: String = NSSQLiteStoreType
    public var url: URL?
    public var shouldAddStoreAsynchronously: Bool = false

    public init(url: URL? = nil) {
        self.url = url
        if url?.path == "/dev/null" {
            self.type = NSInMemoryStoreType
        }
    }
}

private struct CoreDataPersistedRow: Codable {
    let entityName: String
    let id: String
    let stringValues: [String: String]
    let intValues: [String: Int]
    let doubleValues: [String: Double]
    let boolValues: [String: Bool]
}

public final class NSPersistentStoreCoordinator: @unchecked Sendable {
    public let managedObjectModel: NSManagedObjectModel
    public private(set) var storeDescriptions: [NSPersistentStoreDescription] = []
    private let lock = NSLock()
    private var rowsByEntity: [String: [String: [String: Any]]] = [:]

    public init(managedObjectModel: NSManagedObjectModel) {
        self.managedObjectModel = managedObjectModel
    }

    public func addPersistentStore(description: NSPersistentStoreDescription) throws {
        lock.lock()
        defer { lock.unlock() }
        storeDescriptions.append(description)
        if description.type != NSInMemoryStoreType, let url = description.url,
           FileManager.default.fileExists(atPath: url.path),
           let data = try? Data(contentsOf: url),
           let decoded = try? JSONDecoder().decode([CoreDataPersistedRow].self, from: data)
        {
            for row in decoded {
                var attrs: [String: Any] = [:]
                for (k, v) in row.stringValues { attrs[k] = v }
                for (k, v) in row.intValues { attrs[k] = v }
                for (k, v) in row.doubleValues { attrs[k] = v }
                for (k, v) in row.boolValues { attrs[k] = v }
                rowsByEntity[row.entityName, default: [:]][row.id] = attrs
            }
        }
    }

    internal func commit(
        inserted: [NSManagedObject],
        updated: [NSManagedObject],
        deleted: [NSManagedObject]
    ) throws {
        lock.lock()
        defer { lock.unlock() }
        for obj in deleted {
            rowsByEntity[obj.entity.name]?.removeValue(forKey: obj.objectID.identifier)
        }
        for obj in inserted + updated {
            let permID = NSManagedObjectID(
                entityName: obj.entity.name,
                identifier: obj.objectID.identifier,
                isTemporaryID: false
            )
            rowsByEntity[obj.entity.name, default: [:]][permID.identifier] = obj.storage
            obj.markSaved(permanentID: permID)
        }
        try persistToDiskLocked()
    }

    internal func snapshotRows(entityName: String) -> [(String, [String: Any])] {
        lock.lock()
        defer { lock.unlock() }
        return Array((rowsByEntity[entityName] ?? [:]).map { ($0.key, $0.value) })
    }

    private func persistToDiskLocked() throws {
        guard let desc = storeDescriptions.first(where: { $0.type != NSInMemoryStoreType && $0.url != nil }),
              let url = desc.url
        else { return }
        var rows: [CoreDataPersistedRow] = []
        for (entityName, byId) in rowsByEntity {
            for (id, storage) in byId {
                var sMap: [String: String] = [:]
                var iMap: [String: Int] = [:]
                var dMap: [String: Double] = [:]
                var bMap: [String: Bool] = [:]
                for (k, v) in storage {
                    if let s = v as? String { sMap[k] = s }
                    else if let b = v as? Bool { bMap[k] = b }
                    else if let i = v as? Int { iMap[k] = i }
                    else if let d = v as? Double { dMap[k] = d }
                }
                rows.append(
                    CoreDataPersistedRow(
                        entityName: entityName,
                        id: id,
                        stringValues: sMap,
                        intValues: iMap,
                        doubleValues: dMap,
                        boolValues: bMap
                    )
                )
            }
        }
        let dir = url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(rows)
        try data.write(to: url)
    }
}

public enum NSManagedObjectContextConcurrencyType: UInt, Sendable {
    case confinementConcurrencyType = 0
    case privateQueueConcurrencyType = 1
    case mainQueueConcurrencyType = 2
}

public final class NSManagedObjectContext: @unchecked Sendable {
    public let concurrencyType: NSManagedObjectContextConcurrencyType
    public var persistentStoreCoordinator: NSPersistentStoreCoordinator?
    private var registeredObjects: [NSManagedObjectID: NSManagedObject] = [:]
    private var insertedSet: [NSManagedObject] = []
    private var updatedSet: [NSManagedObject] = []
    private var deletedSet: [NSManagedObject] = []

    public init(concurrencyType: NSManagedObjectContextConcurrencyType = .mainQueueConcurrencyType) {
        self.concurrencyType = concurrencyType
    }

    public var hasChanges: Bool {
        !insertedSet.isEmpty || !updatedSet.isEmpty || !deletedSet.isEmpty
    }

    public func insert(_ object: NSManagedObject) {
        object.managedObjectContext = self
        object.markInserted()
        registeredObjects[object.objectID] = object
        if !insertedSet.contains(where: { $0 === object }) {
            insertedSet.append(object)
        }
    }

    internal func markUpdated(_ object: NSManagedObject) {
        if !object.isInserted && !updatedSet.contains(where: { $0 === object }) {
            updatedSet.append(object)
        }
    }

    public func delete(_ object: NSManagedObject) {
        object.markDeleted()
        insertedSet.removeAll { $0 === object }
        updatedSet.removeAll { $0 === object }
        if !deletedSet.contains(where: { $0 === object }) {
            deletedSet.append(object)
        }
    }

    public func save() throws {
        guard let coordinator = persistentStoreCoordinator else { return }
        try coordinator.commit(inserted: insertedSet, updated: updatedSet, deleted: deletedSet)
        for del in deletedSet {
            registeredObjects.removeValue(forKey: del.objectID)
        }
        insertedSet.removeAll()
        updatedSet.removeAll()
        deletedSet.removeAll()
    }

    public func rollback() {
        for ins in insertedSet {
            registeredObjects.removeValue(forKey: ins.objectID)
        }
        if let coordinator = persistentStoreCoordinator {
            for obj in updatedSet + deletedSet {
                let rows = coordinator.snapshotRows(entityName: obj.entity.name)
                if let saved = rows.first(where: { $0.0 == obj.objectID.identifier })?.1 {
                    obj.storage = saved
                }
                obj.resetRollbackFlags()
            }
        } else {
            for obj in updatedSet + deletedSet {
                obj.resetRollbackFlags()
            }
        }
        insertedSet.removeAll()
        updatedSet.removeAll()
        deletedSet.removeAll()
    }

    public func fetch<T: NSManagedObject>(_ request: NSFetchRequest<T>) throws -> [T] {
        var combinedById: [String: NSManagedObject] = [:]
        if let coordinator = persistentStoreCoordinator {
            let entity = coordinator.managedObjectModel.entitiesByName[request.entityName]
                ?? NSEntityDescription(name: request.entityName)
            for (id, storage) in coordinator.snapshotRows(entityName: request.entityName) {
                let oid = NSManagedObjectID(entityName: request.entityName, identifier: id, isTemporaryID: false)
                if let existing = registeredObjects[oid] {
                    combinedById[id] = existing
                } else {
                    let obj = T(entity: entity, insertInto: nil)
                    obj.objectID = oid
                    obj.managedObjectContext = self
                    obj.storage = storage
                    registeredObjects[oid] = obj
                    combinedById[id] = obj
                }
            }
        }
        for ins in insertedSet where ins.entity.name == request.entityName {
            combinedById[ins.objectID.identifier] = ins
        }
        for del in deletedSet where del.entity.name == request.entityName {
            combinedById.removeValue(forKey: del.objectID.identifier)
        }

        var results = Array(combinedById.values).compactMap { $0 as? T }
        if let pred = request.predicate {
            results = results.filter(pred.evaluate)
        }
        for descriptor in request.sortDescriptors.reversed() {
            results.sort { lhs, rhs in
                let lv = lhs.value(forKey: descriptor.key)
                let rv = rhs.value(forKey: descriptor.key)
                if let ls = lv as? String, let rs = rv as? String {
                    return descriptor.ascending ? (ls < rs) : (ls > rs)
                } else if let li = lv as? Int, let ri = rv as? Int {
                    return descriptor.ascending ? (li < ri) : (li > ri)
                } else if let ld = lv as? Double, let rd = rv as? Double {
                    return descriptor.ascending ? (ld < rd) : (ld > rd)
                } else if let ldt = lv as? Date, let rdt = rv as? Date {
                    return descriptor.ascending ? (ldt < rdt) : (ldt > rdt)
                }
                return false
            }
        }
        if request.fetchOffset > 0 {
            results = Array(results.dropFirst(request.fetchOffset))
        }
        if request.fetchLimit > 0 {
            results = Array(results.prefix(request.fetchLimit))
        }
        return results
    }

    public func count<T: NSManagedObject>(for request: NSFetchRequest<T>) throws -> Int {
        try fetch(request).count
    }

    public func performAndWait(_ block: () -> Void) {
        block()
    }

    public func perform(_ block: @escaping () -> Void) {
        block()
    }
}

public final class NSPersistentContainer: @unchecked Sendable {
    public let name: String
    public let managedObjectModel: NSManagedObjectModel
    public let persistentStoreCoordinator: NSPersistentStoreCoordinator
    public let viewContext: NSManagedObjectContext
    public var persistentStoreDescriptions: [NSPersistentStoreDescription]

    public init(name: String, managedObjectModel: NSManagedObjectModel = NSManagedObjectModel()) {
        self.name = name
        self.managedObjectModel = managedObjectModel
        self.persistentStoreCoordinator = NSPersistentStoreCoordinator(managedObjectModel: managedObjectModel)
        self.viewContext = NSManagedObjectContext(concurrencyType: .mainQueueConcurrencyType)
        self.viewContext.persistentStoreCoordinator = self.persistentStoreCoordinator
        self.persistentStoreDescriptions = [NSPersistentStoreDescription(url: URL(fileURLWithPath: "/dev/null"))]
    }

    public func loadPersistentStores(completionHandler block: (NSPersistentStoreDescription, Error?) -> Void) {
        for desc in persistentStoreDescriptions {
            do {
                try persistentStoreCoordinator.addPersistentStore(description: desc)
                block(desc, nil)
            } catch {
                block(desc, error)
            }
        }
    }

    public func newBackgroundContext() -> NSManagedObjectContext {
        let ctx = NSManagedObjectContext(concurrencyType: .privateQueueConcurrencyType)
        ctx.persistentStoreCoordinator = persistentStoreCoordinator
        return ctx
    }
}
