import Foundation
import OpenPeachFoundation
#if os(WASI)
import WASILibc
#endif

public enum NSDeleteRule: UInt, Sendable, Codable {
    case noActionDeleteRule = 0
    case nullifyDeleteRule = 1
    case cascadeDeleteRule = 2
    case denyDeleteRule = 3
}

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
    public var inverseName: String?
    public var deleteRule: NSDeleteRule
    public var minCount: Int
    public var maxCount: Int
    public var isToMany: Bool
    public var isOptional: Bool

    public init(
        name: String,
        destinationEntityName: String? = nil,
        isToMany: Bool = false,
        isOptional: Bool = true,
        inverseName: String? = nil,
        deleteRule: NSDeleteRule = .nullifyDeleteRule,
        minCount: Int = 0,
        maxCount: Int = 0
    ) {
        self.name = name
        self.destinationEntityName = destinationEntityName
        self.isToMany = isToMany
        self.isOptional = isOptional
        self.inverseName = inverseName
        self.deleteRule = deleteRule
        self.minCount = minCount
        self.maxCount = maxCount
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

    /// Parses an Apple `.xcdatamodeld` / `.xcdatamodel/contents` XML string into entities,
    /// attributes (including default values), and relationships (including inverse/deleteRule).
    public static func parseXCDataModelXML(_ xml: String) -> NSManagedObjectModel {
        var parsedEntities: [NSEntityDescription] = []
        var currentEntity: NSEntityDescription?

        func unescapeXml(_ s: String) -> String {
            s.replacingOccurrences(of: "&amp;", with: "&")
             .replacingOccurrences(of: "&lt;", with: "<")
             .replacingOccurrences(of: "&gt;", with: ">")
             .replacingOccurrences(of: "&quot;", with: "\"")
             .replacingOccurrences(of: "&apos;", with: "'")
        }

        func extractAttr(_ key: String, from tag: String) -> String? {
            let needle = "\(key)=\""
            guard let start = tag.range(of: needle) else { return nil }
            let rest = tag[start.upperBound...]
            guard let end = rest.firstIndex(of: "\"") else { return nil }
            return unescapeXml(String(rest[..<end]))
        }

        func parseDefaultValue(_ raw: String?, type: NSAttributeType) -> Any? {
            guard let raw else { return nil }
            switch type {
            case .integer16AttributeType, .integer32AttributeType, .integer64AttributeType:
                return Int(raw)
            case .doubleAttributeType, .floatAttributeType, .decimalAttributeType:
                return Double(raw)
            case .booleanAttributeType:
                let lower = raw.lowercased()
                return lower == "yes" || lower == "true" || lower == "1"
            default:
                return raw
            }
        }

        // Scan angle-bracket tags so both single-line and multi-line XML work accurately.
        var cursor = xml.startIndex
        while let openIdx = xml[cursor...].firstIndex(of: "<") {
            guard let closeIdx = xml[openIdx...].firstIndex(of: ">") else { break }
            let tag = String(xml[openIdx...closeIdx]).trimmingCharacters(in: .whitespacesAndNewlines)
            cursor = xml.index(after: closeIdx)

            if tag.hasPrefix("<entity ") || tag == "<entity>" {
                let name = extractAttr("name", from: tag) ?? "Entity"
                let className = extractAttr("representedClassName", from: tag) ?? name
                let entity = NSEntityDescription(name: name, managedObjectClassName: className)
                if tag.hasSuffix("/>") {
                    parsedEntities.append(entity)
                } else {
                    currentEntity = entity
                }
            } else if tag.hasPrefix("</entity>") {
                if let entity = currentEntity {
                    parsedEntities.append(entity)
                    currentEntity = nil
                }
            } else if tag.hasPrefix("<attribute "), let entity = currentEntity {
                let name = extractAttr("name", from: tag) ?? ""
                let typeStr = extractAttr("attributeType", from: tag) ?? "String"
                let optional = (extractAttr("optional", from: tag) ?? "YES").uppercased() != "NO"
                let attrType: NSAttributeType
                switch typeStr {
                case "Integer 16": attrType = .integer16AttributeType
                case "Integer 32": attrType = .integer32AttributeType
                case "Integer 64": attrType = .integer64AttributeType
                case "Decimal": attrType = .decimalAttributeType
                case "Double": attrType = .doubleAttributeType
                case "Float": attrType = .floatAttributeType
                case "Boolean": attrType = .booleanAttributeType
                case "Date": attrType = .dateAttributeType
                case "Binary": attrType = .binaryDataAttributeType
                case "UUID": attrType = .UUIDAttributeType
                case "URI": attrType = .URIAttributeType
                case "Transformable": attrType = .transformableAttributeType
                default: attrType = .stringAttributeType
                }
                let defVal = parseDefaultValue(extractAttr("defaultValueString", from: tag), type: attrType)
                if !name.isEmpty {
                    entity.attributesByName[name] = NSAttributeDescription(
                        name: name,
                        attributeType: attrType,
                        isOptional: optional,
                        defaultValue: defVal
                    )
                }
            } else if tag.hasPrefix("<relationship "), let entity = currentEntity {
                let name = extractAttr("name", from: tag) ?? ""
                let dest = extractAttr("destinationEntity", from: tag)
                let inverse = extractAttr("inverseName", from: tag)
                let toMany = (extractAttr("toMany", from: tag) ?? "NO").uppercased() == "YES"
                let optional = (extractAttr("optional", from: tag) ?? "YES").uppercased() != "NO"
                let minCount = Int(extractAttr("minCount", from: tag) ?? "0") ?? 0
                let maxCount = Int(extractAttr("maxCount", from: tag) ?? (toMany ? "0" : "1")) ?? (toMany ? 0 : 1)
                let delRule: NSDeleteRule
                switch (extractAttr("deletionRule", from: tag) ?? "Nullify").lowercased() {
                case "no action", "noaction": delRule = .noActionDeleteRule
                case "cascade": delRule = .cascadeDeleteRule
                case "deny": delRule = .denyDeleteRule
                default: delRule = .nullifyDeleteRule
                }
                if !name.isEmpty {
                    entity.relationshipsByName[name] = NSRelationshipDescription(
                        name: name,
                        destinationEntityName: dest,
                        isToMany: toMany,
                        isOptional: optional,
                        inverseName: inverse,
                        deleteRule: delRule,
                        minCount: minCount,
                        maxCount: maxCount
                    )
                }
            }
        }
        if let dangling = currentEntity {
            parsedEntities.append(dangling)
        }
        return NSManagedObjectModel(entities: parsedEntities)
    }

    /// Loads either a direct `contents` XML file, a `.xcdatamodel` directory, or a `.xcdatamodeld` versioned bundle.
    public convenience init?(contentsOf url: URL) {
        let fm = FileManager.default
        var targetURL = url
        var isDir: ObjCBool = false
        if fm.fileExists(atPath: url.path, isDirectory: &isDir), isDir.boolValue {
            let directContents = url.appendingPathComponent("contents")
            if fm.fileExists(atPath: directContents.path) {
                targetURL = directContents
            } else {
                // Check `.xccurrentversion` plist inside `.xcdatamodeld`
                let curVerURL = url.appendingPathComponent(".xccurrentversion")
                var resolvedSubmodel: String? = nil
                if let plistData = try? Data(contentsOf: curVerURL),
                   let plistStr = String(data: plistData, encoding: .utf8),
                   let keyRange = plistStr.range(of: "_XCCurrentVersionName"),
                   let strStart = plistStr.range(of: "<string>", range: keyRange.upperBound..<plistStr.endIndex),
                   let strEnd = plistStr.range(of: "</string>", range: strStart.upperBound..<plistStr.endIndex)
                {
                    resolvedSubmodel = String(plistStr[strStart.upperBound..<strEnd.lowerBound])
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                }
                if let sub = resolvedSubmodel {
                    let candidate = url.appendingPathComponent(sub).appendingPathComponent("contents")
                    if fm.fileExists(atPath: candidate.path) {
                        targetURL = candidate
                    }
                } else if let entries = try? fm.contentsOfDirectory(atPath: url.path) {
                    if let firstModel = entries.sorted().first(where: { $0.hasSuffix(".xcdatamodel") }) {
                        targetURL = url.appendingPathComponent(firstModel).appendingPathComponent("contents")
                    }
                }
            }
        }
        guard let data = try? Data(contentsOf: targetURL), let xml = String(data: data, encoding: .utf8) else {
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

// MARK: - SQLite Host Bridge (`/.openpeach_host/db_exec` & `/.openpeach_host/db_query`)

public enum CoreDataHostBridge {
    /// Optional host transport override (used by tests or custom host adapters).
    /// Parameters: `(isQuery, payload)` -> `(response, handledByHost)`.
    nonisolated(unsafe) public static var customTransport: ((Bool, [String: Any]) -> ([String: Any], Bool))? = nil

    internal static func callHost(isQuery: Bool, payload: [String: Any]) -> (response: [String: Any], handledByHost: Bool) {
        if let customTransport {
            return customTransport(isQuery, payload)
        }
        #if os(WASI)
        guard let reqData = try? Foundation.JSONSerialization.data(withJSONObject: payload, options: []) else {
            return (["ok": false, "code": "ENCODE_ERROR"], false)
        }
        let hostPath = isQuery ? "/.openpeach_host/db_query" : "/.openpeach_host/db_exec"
        let fd = hostPath.withCString { cPath in
            WASILibc.open(cPath, WASILibc.O_RDWR)
        }
        guard fd >= 0 else {
            return (["ok": false], false)
        }
        defer { _ = WASILibc.close(fd) }

        let reqBytes = Array(reqData)
        let written: Int = reqBytes.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return -1 }
            return WASILibc.write(fd, base, reqBytes.count)
        }
        guard written >= 0 else { return (["ok": false], false) }

        var responseData = Data()
        var chunk = [UInt8](repeating: 0, count: 8192)
        while true {
            let nRead: Int = chunk.withUnsafeMutableBytes { rawBuf in
                guard let base = rawBuf.baseAddress else { return -1 }
                return WASILibc.read(fd, base, 8192)
            }
            if nRead <= 0 { break }
            responseData.append(contentsOf: chunk.prefix(nRead))
        }
        guard !responseData.isEmpty,
              let decoded = (try? Foundation.JSONSerialization.jsonObject(with: responseData)) as? [String: Any]
        else {
            return (["ok": false], false)
        }
        return (decoded, true)
        #else
        return (["ok": false], false)
        #endif
    }
}

public final class NSPersistentStoreCoordinator: @unchecked Sendable {
    public private(set) var managedObjectModel: NSManagedObjectModel
    public private(set) var storeDescriptions: [NSPersistentStoreDescription] = []
    public private(set) var isUsingHostSQLiteBridge: Bool = false
    private let lock = NSLock()
    private var rowsByEntity: [String: [String: [String: Any]]] = [:]

    public init(managedObjectModel: NSManagedObjectModel) {
        self.managedObjectModel = managedObjectModel
    }

    private func encodePropertiesForBridge(_ storage: [String: Any]) -> [String: Any] {
        var props: [String: Any] = [:]
        for (k, v) in storage {
            if v is String || v is Int || v is Double || v is Bool {
                props[k] = v
            } else if let d = v as? Date {
                props[k] = d.timeIntervalSince1970
            }
        }
        return props
    }

    public func addPersistentStore(description: NSPersistentStoreDescription) throws {
        lock.lock()
        defer { lock.unlock() }
        storeDescriptions.append(description)

        if description.type == NSSQLiteStoreType && description.url?.path != "/dev/null" {
            // Try syncing schema and hydrating existing rows from `/.openpeach_host/db_exec` + `db_query`.
            let entitiesPayload: [[String: Any]] = managedObjectModel.entities.map { entity in
                [
                    "name": entity.name,
                    "attributes": entity.attributesByName.values.map { attr in
                        [
                            "name": attr.name,
                            "type": attr.attributeType.rawValue,
                            "optional": attr.isOptional
                        ] as [String: Any]
                    }
                ]
            }
            let initRes = CoreDataHostBridge.callHost(
                isQuery: false,
                payload: [
                    "op": "init_schema",
                    "store": description.url?.path ?? "coredata.sqlite",
                    "entities": entitiesPayload
                ]
            )
            if initRes.handledByHost && (initRes.response["ok"] as? Bool) == true {
                isUsingHostSQLiteBridge = true
                for entity in managedObjectModel.entities {
                    let qRes = CoreDataHostBridge.callHost(
                        isQuery: true,
                        payload: [
                            "op": "query",
                            "entity": entity.name,
                            "store": description.url?.path ?? "coredata.sqlite"
                        ]
                    )
                    if qRes.handledByHost,
                       let rows = qRes.response["rows"] as? [[String: Any]]
                    {
                        for row in rows {
                            guard let id = row["id"] as? String else { continue }
                            let props = (row["properties"] as? [String: Any]) ?? [:]
                            rowsByEntity[entity.name, default: [:]][id] = props
                        }
                    }
                }
                return
            }
        }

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
        let storePath = storeDescriptions.first?.url?.path ?? "coredata.sqlite"
        for obj in deleted {
            rowsByEntity[obj.entity.name]?.removeValue(forKey: obj.objectID.identifier)
            if isUsingHostSQLiteBridge {
                _ = CoreDataHostBridge.callHost(
                    isQuery: false,
                    payload: [
                        "op": "delete",
                        "store": storePath,
                        "entity": obj.entity.name,
                        "id": obj.objectID.identifier
                    ]
                )
            }
        }
        for obj in inserted + updated {
            let permID = NSManagedObjectID(
                entityName: obj.entity.name,
                identifier: obj.objectID.identifier,
                isTemporaryID: false
            )
            rowsByEntity[obj.entity.name, default: [:]][permID.identifier] = obj.storage
            if isUsingHostSQLiteBridge {
                _ = CoreDataHostBridge.callHost(
                    isQuery: false,
                    payload: [
                        "op": "upsert",
                        "store": storePath,
                        "entity": obj.entity.name,
                        "id": permID.identifier,
                        "properties": encodePropertiesForBridge(obj.storage)
                    ]
                )
            }
            obj.markSaved(permanentID: permID)
        }
        if !isUsingHostSQLiteBridge {
            try persistToDiskLocked()
        }
    }

    internal func snapshotRows(entityName: String) -> [(String, [String: Any])] {
        lock.lock()
        defer { lock.unlock() }
        return Array((rowsByEntity[entityName] ?? [:]).map { ($0.key, $0.value) })
    }

    internal func replaceAllRowsLocked(
        newModel: NSManagedObjectModel,
        transform: (String, [String: [String: Any]]) -> [String: [String: Any]]?
    ) throws -> Int {
        lock.lock()
        defer { lock.unlock() }
        let previousEntities = Set(rowsByEntity.keys).union(managedObjectModel.entities.map(\.name))
        var migrated: [String: [String: [String: Any]]] = [:]
        var rowCount = 0
        for (entityName, byId) in rowsByEntity {
            if let nextRows = transform(entityName, byId) {
                migrated[entityName] = nextRows
                rowCount += nextRows.count
            }
        }
        for entity in newModel.entities where migrated[entity.name] == nil {
            migrated[entity.name] = [:]
        }
        rowsByEntity = migrated
        managedObjectModel = newModel
        if isUsingHostSQLiteBridge {
            let storePath = storeDescriptions.first?.url?.path ?? "coredata.sqlite"
            let affectedEntities = previousEntities.union(migrated.keys).sorted()
            for entityName in affectedEntities {
                _ = CoreDataHostBridge.callHost(
                    isQuery: false,
                    payload: [
                        "op": "clear",
                        "store": storePath,
                        "entity": entityName
                    ]
                )
            }
            for entityName in migrated.keys.sorted() {
                guard let byId = migrated[entityName] else { continue }
                for (rowId, storage) in byId {
                    _ = CoreDataHostBridge.callHost(
                        isQuery: false,
                        payload: [
                            "op": "upsert",
                            "store": storePath,
                            "entity": entityName,
                            "id": rowId,
                            "properties": encodePropertiesForBridge(storage)
                        ]
                    )
                }
            }
        } else {
            try persistToDiskLocked()
        }
        return rowCount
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
    private var saveObservers: [UUID: () -> Void] = [:]

    public init(concurrencyType: NSManagedObjectContextConcurrencyType = .mainQueueConcurrencyType) {
        self.concurrencyType = concurrencyType
    }

    internal func addSaveObserver(_ block: @escaping () -> Void) -> UUID {
        let token = UUID()
        saveObservers[token] = block
        return token
    }

    internal func removeSaveObserver(_ token: UUID) {
        saveObservers.removeValue(forKey: token)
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
        for observer in saveObservers.values {
            observer()
        }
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
        for observer in saveObservers.values {
            observer()
        }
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

// MARK: - NSFetchedResultsController

public enum NSFetchedResultsChangeType: UInt, Sendable {
    case insert = 1
    case delete = 2
    case move = 3
    case update = 4
}

public protocol NSFetchedResultsSectionInfo: AnyObject {
    var name: String { get }
    var indexTitle: String? { get }
    var numberOfObjects: Int { get }
    var objects: [Any]? { get }
}

private final class _OpenPeachFetchedResultsSectionInfo: NSFetchedResultsSectionInfo {
    let name: String
    let indexTitle: String?
    let typedObjects: [NSManagedObject]

    init(name: String, objects: [NSManagedObject]) {
        self.name = name
        self.indexTitle = name.first.map { String($0).uppercased() }
        self.typedObjects = objects
    }

    var numberOfObjects: Int { typedObjects.count }
    var objects: [Any]? { typedObjects }
}

public protocol NSFetchedResultsControllerDelegate: AnyObject {
    func controllerWillChangeContent(_ controller: AnyObject)
    func controller(
        _ controller: AnyObject,
        didChange anObject: Any,
        at indexPath: IndexPath?,
        for type: NSFetchedResultsChangeType,
        newIndexPath: IndexPath?
    )
    func controller(
        _ controller: AnyObject,
        didChange sectionInfo: any NSFetchedResultsSectionInfo,
        atSectionIndex sectionIndex: Int,
        for type: NSFetchedResultsChangeType
    )
    func controllerDidChangeContent(_ controller: AnyObject)
}

public extension NSFetchedResultsControllerDelegate {
    func controllerWillChangeContent(_ controller: AnyObject) {}
    func controller(
        _ controller: AnyObject,
        didChange anObject: Any,
        at indexPath: IndexPath?,
        for type: NSFetchedResultsChangeType,
        newIndexPath: IndexPath?
    ) {}
    func controller(
        _ controller: AnyObject,
        didChange sectionInfo: any NSFetchedResultsSectionInfo,
        atSectionIndex sectionIndex: Int,
        for type: NSFetchedResultsChangeType
    ) {}
    func controllerDidChangeContent(_ controller: AnyObject) {}
}

public final class NSFetchedResultsController<ResultType: NSManagedObject>: @unchecked Sendable {
    public let fetchRequest: NSFetchRequest<ResultType>
    public let managedObjectContext: NSManagedObjectContext
    public let sectionNameKeyPath: String?
    public let cacheName: String?
    public weak var delegate: (any NSFetchedResultsControllerDelegate)?

    public private(set) var fetchedObjects: [ResultType]?
    public private(set) var sections: [any NSFetchedResultsSectionInfo]?

    private var _sectionBuckets: [(name: String, items: [ResultType])] = []
    private var _observerToken: UUID?

    public init(
        fetchRequest: NSFetchRequest<ResultType>,
        managedObjectContext context: NSManagedObjectContext,
        sectionNameKeyPath: String? = nil,
        cacheName: String? = nil
    ) {
        self.fetchRequest = fetchRequest
        self.managedObjectContext = context
        self.sectionNameKeyPath = sectionNameKeyPath
        self.cacheName = cacheName
        self._observerToken = context.addSaveObserver { [weak self] in
            self?._handleContextDidSave()
        }
    }

    deinit {
        if let token = _observerToken {
            managedObjectContext.removeSaveObserver(token)
        }
    }

    public func performFetch() throws {
        let items = try managedObjectContext.fetch(fetchRequest)
        let buckets = _buildSectionBuckets(from: items)
        self.fetchedObjects = items
        self._sectionBuckets = buckets
        self.sections = buckets.map { _OpenPeachFetchedResultsSectionInfo(name: $0.name, objects: $0.items) }
    }

    public func object(at indexPath: IndexPath) -> ResultType {
        let sec = indexPath.count > 0 ? indexPath[0] : 0
        let row = indexPath.count > 1 ? indexPath[1] : 0
        return _sectionBuckets[sec].items[row]
    }

    public func indexPath(forObject object: ResultType) -> IndexPath? {
        for (secIdx, bucket) in _sectionBuckets.enumerated() {
            if let rowIdx = bucket.items.firstIndex(where: { $0.objectID == object.objectID }) {
                return IndexPath(indexes: [secIdx, rowIdx])
            }
        }
        return nil
    }

    private func _buildSectionBuckets(from items: [ResultType]) -> [(name: String, items: [ResultType])] {
        guard let keyPath = sectionNameKeyPath, !keyPath.isEmpty else {
            return items.isEmpty ? [] : [(name: "", items: items)]
        }
        var order: [String] = []
        var grouped: [String: [ResultType]] = [:]
        for item in items {
            let raw = item.value(forKey: keyPath)
            let name = raw.map { String(describing: $0) } ?? ""
            if grouped[name] == nil {
                order.append(name)
            }
            grouped[name, default: []].append(item)
        }
        return order.map { (name: $0, items: grouped[$0] ?? []) }
    }

    private func _handleContextDidSave() {
        let oldBuckets = _sectionBuckets
        var oldIndexByID: [NSManagedObjectID: IndexPath] = [:]
        var oldObjectByID: [NSManagedObjectID: ResultType] = [:]
        for (sIdx, bucket) in oldBuckets.enumerated() {
            for (rIdx, obj) in bucket.items.enumerated() {
                oldIndexByID[obj.objectID] = IndexPath(indexes: [sIdx, rIdx])
                oldObjectByID[obj.objectID] = obj
            }
        }

        guard let newItems = try? managedObjectContext.fetch(fetchRequest) else { return }
        let newBuckets = _buildSectionBuckets(from: newItems)
        var newIndexByID: [NSManagedObjectID: IndexPath] = [:]
        var newObjectByID: [NSManagedObjectID: ResultType] = [:]
        for (sIdx, bucket) in newBuckets.enumerated() {
            for (rIdx, obj) in bucket.items.enumerated() {
                newIndexByID[obj.objectID] = IndexPath(indexes: [sIdx, rIdx])
                newObjectByID[obj.objectID] = obj
            }
        }

        self.fetchedObjects = newItems
        self._sectionBuckets = newBuckets
        let newSectionInfos: [any NSFetchedResultsSectionInfo] = newBuckets.map {
            _OpenPeachFetchedResultsSectionInfo(name: $0.name, objects: $0.items)
        }
        self.sections = newSectionInfos

        guard let delegate else { return }
        delegate.controllerWillChangeContent(self)

        let oldSectionNames = Set(oldBuckets.map(\.name))
        let newSectionNames = Set(newBuckets.map(\.name))
        for (idx, bucket) in oldBuckets.enumerated() where !newSectionNames.contains(bucket.name) {
            delegate.controller(
                self,
                didChange: _OpenPeachFetchedResultsSectionInfo(name: bucket.name, objects: bucket.items),
                atSectionIndex: idx,
                for: .delete
            )
        }
        for (idx, bucket) in newBuckets.enumerated() where !oldSectionNames.contains(bucket.name) {
            delegate.controller(self, didChange: newSectionInfos[idx], atSectionIndex: idx, for: .insert)
        }

        for (oid, oldIP) in oldIndexByID where newIndexByID[oid] == nil {
            if let obj = oldObjectByID[oid] {
                delegate.controller(self, didChange: obj, at: oldIP, for: .delete, newIndexPath: nil)
            }
        }
        for (oid, newIP) in newIndexByID {
            guard let obj = newObjectByID[oid] else { continue }
            if let oldIP = oldIndexByID[oid] {
                if oldIP != newIP {
                    delegate.controller(self, didChange: obj, at: oldIP, for: .move, newIndexPath: newIP)
                } else {
                    delegate.controller(self, didChange: obj, at: oldIP, for: .update, newIndexPath: newIP)
                }
            } else {
                delegate.controller(self, didChange: obj, at: nil, for: .insert, newIndexPath: newIP)
            }
        }

        delegate.controllerDidChangeContent(self)
    }
}

// MARK: - Lightweight Schema Migration

public struct CoreDataMigrationReport: Equatable, Sendable {
    public let addedEntities: [String]
    public let removedEntities: [String]
    public let addedAttributes: [String: [String]]
    public let removedAttributes: [String: [String]]
    public let migratedRowCount: Int
}

public final class NSMappingModel: @unchecked Sendable {
    public let sourceModel: NSManagedObjectModel
    public let destinationModel: NSManagedObjectModel

    public init(sourceModel: NSManagedObjectModel, destinationModel: NSManagedObjectModel) {
        self.sourceModel = sourceModel
        self.destinationModel = destinationModel
    }

    public static func inferredMappingModel(
        forSourceModel sourceModel: NSManagedObjectModel,
        destinationModel: NSManagedObjectModel
    ) throws -> NSMappingModel {
        NSMappingModel(sourceModel: sourceModel, destinationModel: destinationModel)
    }
}

public final class NSMigrationManager: @unchecked Sendable {
    public let sourceModel: NSManagedObjectModel
    public let destinationModel: NSManagedObjectModel

    public init(sourceModel: NSManagedObjectModel, destinationModel: NSManagedObjectModel) {
        self.sourceModel = sourceModel
        self.destinationModel = destinationModel
    }

    @discardableResult
    public func migrateCoordinator(_ coordinator: NSPersistentStoreCoordinator) throws -> CoreDataMigrationReport {
        try CoreDataLightweightMigrator.migrate(
            coordinator: coordinator,
            from: sourceModel,
            to: destinationModel
        )
    }
}

public enum CoreDataLightweightMigrator {
    @discardableResult
    public static func migrate(
        coordinator: NSPersistentStoreCoordinator,
        from sourceModel: NSManagedObjectModel,
        to destinationModel: NSManagedObjectModel
    ) throws -> CoreDataMigrationReport {
        let srcMap = sourceModel.entitiesByName
        let dstMap = destinationModel.entitiesByName

        let addedEntities = dstMap.keys.filter { srcMap[$0] == nil }.sorted()
        let removedEntities = srcMap.keys.filter { dstMap[$0] == nil }.sorted()

        var addedAttributes: [String: [String]] = [:]
        var removedAttributes: [String: [String]] = [:]

        for (name, dstEntity) in dstMap {
            guard let srcEntity = srcMap[name] else { continue }
            let added = dstEntity.attributesByName.keys.filter { srcEntity.attributesByName[$0] == nil }.sorted()
            let removed = srcEntity.attributesByName.keys.filter { dstEntity.attributesByName[$0] == nil }.sorted()
            if !added.isEmpty { addedAttributes[name] = added }
            if !removed.isEmpty { removedAttributes[name] = removed }
        }

        let migratedRows = try coordinator.replaceAllRowsLocked(newModel: destinationModel) { entityName, rows in
            guard let dstEntity = dstMap[entityName] else {
                return nil
            }
            let allowedKeys = Set(dstEntity.attributesByName.keys)
                .union(dstEntity.relationshipsByName.keys)
            var nextRows: [String: [String: Any]] = [:]
            for (rowId, oldStorage) in rows {
                var migratedStorage: [String: Any] = [:]
                for (k, v) in oldStorage where allowedKeys.contains(k) {
                    migratedStorage[k] = v
                }
                for (attrName, attrDesc) in dstEntity.attributesByName {
                    if migratedStorage[attrName] == nil, let defVal = attrDesc.defaultValue {
                        migratedStorage[attrName] = defVal
                    }
                }
                nextRows[rowId] = migratedStorage
            }
            return nextRows
        }

        return CoreDataMigrationReport(
            addedEntities: addedEntities,
            removedEntities: removedEntities,
            addedAttributes: addedAttributes,
            removedAttributes: removedAttributes,
            migratedRowCount: migratedRows
        )
    }
}
