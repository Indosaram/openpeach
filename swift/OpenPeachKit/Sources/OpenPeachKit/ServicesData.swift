import Foundation

// MARK: - CoreData (Clean-Room In-Memory Entity Store)

/// Clean-room managed entity record modeled after `CoreData.NSManagedObject`.
public struct OPManagedObject: Codable, Equatable, Sendable {
    public let objectID: String
    public let entityName: String
    public var attributes: [String: String]

    public init(
        objectID: String = UUID().uuidString,
        entityName: String,
        attributes: [String: String] = [:]
    ) {
        self.objectID = objectID
        self.entityName = entityName
        self.attributes = attributes
    }
}

/// Clean-room in-memory object graph context modeled after `CoreData.NSManagedObjectContext`.
public final class OPManagedObjectContext: @unchecked Sendable {
    private let lock = NSLock()
    private var committed: [String: OPManagedObject] = [:]
    private var staged: [String: OPManagedObject] = [:]
    private var hasUnsavedChangesFlag: Bool = false

    public init() {}

    public var hasChanges: Bool {
        lock.lock(); defer { lock.unlock() }
        return hasUnsavedChangesFlag
    }

    @discardableResult
    public func insert(entityName: String, objectID: String = UUID().uuidString, attributes: [String: String]) -> OPManagedObject {
        lock.lock(); defer { lock.unlock() }
        let object = OPManagedObject(objectID: objectID, entityName: entityName, attributes: attributes)
        staged[object.objectID] = object
        hasUnsavedChangesFlag = true
        return object
    }

    public func delete(objectID: String) {
        lock.lock(); defer { lock.unlock() }
        if staged.removeValue(forKey: objectID) != nil {
            hasUnsavedChangesFlag = true
        }
    }

    public func fetch(
        entityName: String,
        where predicate: ((OPManagedObject) -> Bool)? = nil
    ) -> [OPManagedObject] {
        lock.lock()
        let matches = staged.values.filter { object in
            guard object.entityName == entityName else { return false }
            return predicate?(object) ?? true
        }
        lock.unlock()
        return matches.sorted { $0.objectID < $1.objectID }
    }

    public func save() {
        lock.lock(); defer { lock.unlock() }
        committed = staged
        hasUnsavedChangesFlag = false
    }

    public func rollback() {
        lock.lock(); defer { lock.unlock() }
        staged = committed
        hasUnsavedChangesFlag = false
    }
}

// MARK: - SwiftData (Clean-Room Typed Model Container)

public protocol OPPersistentModel: Codable, Equatable, Sendable {
    var persistentID: String { get }
}

/// Clean-room typed persistence container modeled after `SwiftData.ModelContainer`.
public final class OPModelContainer: @unchecked Sendable {
    private let lock = NSLock()
    public let schemaNames: [String]
    private var buckets: [String: [String: Data]] = [:]

    public init(schemaNames: [String] = []) {
        self.schemaNames = schemaNames
    }

    public func insert<T: OPPersistentModel>(_ model: T) throws {
        let key = String(describing: T.self)
        let data = try JSONEncoder().encode(model)
        lock.lock(); defer { lock.unlock() }
        var bucket = buckets[key, default: [:]]
        bucket[model.persistentID] = data
        buckets[key] = bucket
    }

    public func fetch<T: OPPersistentModel>(_ type: T.Type) throws -> [T] {
        let key = String(describing: T.self)
        lock.lock()
        let rawValues = Array(buckets[key, default: [:]].values)
        lock.unlock()
        let decoder = JSONDecoder()
        return try rawValues
            .map { try decoder.decode(T.self, from: $0) }
            .sorted { $0.persistentID < $1.persistentID }
    }

    public func delete<T: OPPersistentModel>(_ type: T.Type, id: String) {
        let key = String(describing: T.self)
        lock.lock(); defer { lock.unlock() }
        buckets[key]?.removeValue(forKey: id)
    }
}

// MARK: - StoreKit (Clean-Room Sandbox Purchase Flow)

public enum OPStoreTransactionState: String, Codable, Equatable, Sendable {
    case purchased
    case pending
    case cancelled
    case refunded
}

public struct OPStoreProduct: Codable, Equatable, Sendable {
    public let id: String
    public let displayName: String
    public let priceUSD: Double

    public init(id: String, displayName: String, priceUSD: Double) {
        self.id = id
        self.displayName = displayName
        self.priceUSD = priceUSD
    }
}

public struct OPStoreTransaction: Codable, Equatable, Sendable {
    public let transactionID: String
    public let productID: String
    public let state: OPStoreTransactionState
    public let isVerified: Bool
    public let isFinished: Bool

    public init(
        transactionID: String,
        productID: String,
        state: OPStoreTransactionState,
        isVerified: Bool = true,
        isFinished: Bool = false
    ) {
        self.transactionID = transactionID
        self.productID = productID
        self.state = state
        self.isVerified = isVerified
        self.isFinished = isFinished
    }
}

public enum OPStoreKitError: Error, Equatable, Sendable {
    case unknownProduct(String)
    case transactionNotFound(String)
}

/// Clean-room deterministic sandbox store modeled after `StoreKit` v2.
public final class OPStoreKitSandbox: @unchecked Sendable {
    private let lock = NSLock()
    private var catalog: [String: OPStoreProduct] = [:]
    private var transactions: [String: OPStoreTransaction] = [:]
    private var sequence: Int = 1

    public init(products: [OPStoreProduct] = []) {
        for product in products {
            catalog[product.id] = product
        }
    }

    public func registerProduct(_ product: OPStoreProduct) {
        lock.lock(); defer { lock.unlock() }
        catalog[product.id] = product
    }

    public func purchase(productID: String) throws -> OPStoreTransaction {
        lock.lock(); defer { lock.unlock() }
        guard catalog[productID] != nil else {
            throw OPStoreKitError.unknownProduct(productID)
        }
        let txID = "tx-\(sequence)"
        sequence += 1
        let tx = OPStoreTransaction(
            transactionID: txID,
            productID: productID,
            state: .purchased,
            isVerified: true,
            isFinished: false
        )
        transactions[txID] = tx
        return tx
    }

    @discardableResult
    public func finish(transactionID: String) throws -> OPStoreTransaction {
        lock.lock(); defer { lock.unlock() }
        guard let existing = transactions[transactionID] else {
            throw OPStoreKitError.transactionNotFound(transactionID)
        }
        let updated = OPStoreTransaction(
            transactionID: existing.transactionID,
            productID: existing.productID,
            state: existing.state,
            isVerified: existing.isVerified,
            isFinished: true
        )
        transactions[transactionID] = updated
        return updated
    }

    public func currentEntitlements() -> [OPStoreTransaction] {
        lock.lock(); defer { lock.unlock() }
        return transactions.values
            .filter { $0.state == .purchased && $0.isVerified }
            .sorted { $0.transactionID < $1.transactionID }
    }
}

// MARK: - MapKit (Clean-Room Coordinate Region -> Scene IR)

public struct OPCLLocationCoordinate2D: Codable, Equatable, Sendable {
    public let latitude: Double
    public let longitude: Double

    public init(latitude: Double, longitude: Double) {
        self.latitude = latitude
        self.longitude = longitude
    }
}

public struct OPMKCoordinateSpan: Codable, Equatable, Sendable {
    public let latitudeDelta: Double
    public let longitudeDelta: Double

    public init(latitudeDelta: Double, longitudeDelta: Double) {
        self.latitudeDelta = latitudeDelta
        self.longitudeDelta = longitudeDelta
    }
}

public struct OPMKCoordinateRegion: Codable, Equatable, Sendable {
    public let center: OPCLLocationCoordinate2D
    public let span: OPMKCoordinateSpan

    public init(center: OPCLLocationCoordinate2D, span: OPMKCoordinateSpan) {
        self.center = center
        self.span = span
    }
}

public struct OPMKPointAnnotation: Codable, Equatable, Sendable {
    public let title: String
    public let coordinate: OPCLLocationCoordinate2D

    public init(title: String, coordinate: OPCLLocationCoordinate2D) {
        self.title = title
        self.coordinate = coordinate
    }
}

/// Clean-room map view modeled after `MapKit.MKMapView` emitting OpenPeach Scene IR.
public struct OPMapView: OpenPeachView, Sendable {
    public let region: OPMKCoordinateRegion
    public let annotations: [OPMKPointAnnotation]
    public let height: Double
    public let testID: String?

    public init(
        region: OPMKCoordinateRegion,
        annotations: [OPMKPointAnnotation] = [],
        height: Double = 180,
        testID: String? = "map-view"
    ) {
        self.region = region
        self.annotations = annotations
        self.height = height
        self.testID = testID
    }

    public func toSceneNode() -> SceneNode {
        let coordText = String(
            format: "%.4f, %.4f (Δ%.3f, %.3f)",
            region.center.latitude,
            region.center.longitude,
            region.span.latitudeDelta,
            region.span.longitudeDelta
        )
        var children: [SceneNode] = [
            SceneNode(
                type: "Text",
                testID: "\(testID ?? "map-view")-region",
                text: coordText,
                style: SceneStyle(fontSize: 12, fontWeight: "600", color: "#1C1C1E")
            ),
        ]
        for (idx, pin) in annotations.enumerated() {
            children.append(
                SceneNode(
                    type: "View",
                    testID: "\(testID ?? "map-view")-pin-\(idx)",
                    accessibilityRole: "map-pin",
                    accessibilityLabel: pin.title,
                    style: SceneStyle(
                        padding: 6,
                        backgroundColor: "#FF3B30",
                        borderRadius: 8
                    ),
                    children: [
                        SceneNode(
                            type: "Text",
                            text: pin.title,
                            style: SceneStyle(fontSize: 11, fontWeight: "600", color: "#FFFFFF")
                        ),
                    ]
                )
            )
        }
        return SceneNode(
            type: "MapView",
            testID: testID,
            accessibilityRole: "map",
            accessibilityLabel: "Map at \(coordText)",
            style: SceneStyle(
                flexDirection: "column",
                padding: 12,
                gap: 8,
                height: height,
                backgroundColor: "#E5F2FF",
                borderRadius: 14
            ),
            children: children
        )
    }
}

// MARK: - WebKit (Clean-Room WKWebView URL/HTML Model -> Scene IR)

/// Clean-room web container modeled after `WebKit.WKWebView` emitting OpenPeach Scene IR.
public final class OPWKWebView: OpenPeachView, @unchecked Sendable {
    private let lock = NSLock()
    public let testID: String?
    private var _url: String?
    private var _html: String?
    private var _title: String?
    private var _history: [String] = []
    private var _historyIndex: Int = -1

    public init(testID: String? = "web-view") {
        self.testID = testID
    }

    public var url: String? { lock.lock(); defer { lock.unlock() }; return _url }
    public var html: String? { lock.lock(); defer { lock.unlock() }; return _html }
    public var title: String? { lock.lock(); defer { lock.unlock() }; return _title }

    public var canGoBack: Bool {
        lock.lock(); defer { lock.unlock() }
        return _historyIndex > 0
    }

    public func loadURL(_ urlString: String, title: String? = nil) {
        lock.lock(); defer { lock.unlock() }
        if _historyIndex >= 0 && _historyIndex < _history.count - 1 {
            _history.removeSubrange((_historyIndex + 1)..<_history.count)
        }
        _history.append(urlString)
        _historyIndex = _history.count - 1
        _url = urlString
        _html = nil
        _title = title ?? urlString
    }

    public func loadHTMLString(_ html: String, baseURL: String? = nil, title: String? = nil) {
        lock.lock(); defer { lock.unlock() }
        _html = html
        _url = baseURL
        _title = title ?? "HTML Document"
    }

    public func goBack() {
        lock.lock(); defer { lock.unlock() }
        guard _historyIndex > 0 else { return }
        _historyIndex -= 1
        _url = _history[_historyIndex]
        _title = _url
    }

    public func toSceneNode() -> SceneNode {
        lock.lock()
        let currentURL = _url
        let currentHTML = _html
        let currentTitle = _title
        lock.unlock()

        let summaryText = currentURL ?? (currentHTML != nil ? "Inline HTML (\(currentHTML!.count) bytes)" : "about:blank")
        return SceneNode(
            type: "WebView",
            testID: testID,
            text: summaryText,
            accessibilityRole: "webview",
            accessibilityLabel: currentTitle ?? summaryText,
            style: SceneStyle(
                flexDirection: "column",
                padding: 12,
                backgroundColor: "#FFFFFF",
                borderRadius: 12
            )
        )
    }
}

// MARK: - Contacts (Clean-Room CNContactStore)

public struct OPCNContact: Codable, Equatable, Sendable {
    public let identifier: String
    public let givenName: String
    public let familyName: String
    public let emailAddresses: [String]
    public let phoneNumbers: [String]

    public init(
        identifier: String = UUID().uuidString,
        givenName: String,
        familyName: String,
        emailAddresses: [String] = [],
        phoneNumbers: [String] = []
    ) {
        self.identifier = identifier
        self.givenName = givenName
        self.familyName = familyName
        self.emailAddresses = emailAddresses
        self.phoneNumbers = phoneNumbers
    }

    public var fullName: String {
        "\(givenName) \(familyName)".trimmingCharacters(in: .whitespaces)
    }
}

/// Clean-room in-memory address book modeled after `Contacts.CNContactStore`.
public final class OPCNContactStore: @unchecked Sendable {
    private let lock = NSLock()
    private var contacts: [String: OPCNContact] = [:]

    public init(initialContacts: [OPCNContact] = []) {
        for contact in initialContacts {
            contacts[contact.identifier] = contact
        }
    }

    public func add(_ contact: OPCNContact) {
        lock.lock(); defer { lock.unlock() }
        contacts[contact.identifier] = contact
    }

    public func delete(identifier: String) {
        lock.lock(); defer { lock.unlock() }
        contacts.removeValue(forKey: identifier)
    }

    public func unifiedContacts(matchingName query: String) -> [OPCNContact] {
        let needle = query.lowercased()
        lock.lock()
        let results = contacts.values.filter {
            $0.fullName.lowercased().contains(needle)
        }
        lock.unlock()
        return results.sorted { $0.fullName < $1.fullName }
    }

    public func allContacts() -> [OPCNContact] {
        lock.lock(); defer { lock.unlock() }
        return contacts.values.sorted { $0.fullName < $1.fullName }
    }
}

// MARK: - HealthKit (Clean-Room HKHealthStore)

public enum OPHKQuantityType: String, Codable, Equatable, Sendable {
    case stepCount
    case heartRate
    case activeEnergyBurned
    case distanceWalkingRunning
}

public struct OPHKQuantitySample: Codable, Equatable, Sendable {
    public let identifier: String
    public let type: OPHKQuantityType
    public let value: Double
    public let unit: String
    public let timestampSeconds: Double

    public init(
        identifier: String = UUID().uuidString,
        type: OPHKQuantityType,
        value: Double,
        unit: String,
        timestampSeconds: Double
    ) {
        self.identifier = identifier
        self.type = type
        self.value = value
        self.unit = unit
        self.timestampSeconds = timestampSeconds
    }
}

/// Clean-room deterministic health sample store modeled after `HealthKit.HKHealthStore`.
public final class OPHKHealthStore: @unchecked Sendable {
    private let lock = NSLock()
    private var samples: [OPHKQuantitySample] = []

    public init() {}

    public func save(_ sample: OPHKQuantitySample) {
        lock.lock(); defer { lock.unlock() }
        samples.append(sample)
    }

    public func querySamples(of type: OPHKQuantityType) -> [OPHKQuantitySample] {
        lock.lock(); defer { lock.unlock() }
        return samples
            .filter { $0.type == type }
            .sorted { $0.timestampSeconds < $1.timestampSeconds }
    }

    public func sumQuantity(for type: OPHKQuantityType) -> Double {
        querySamples(of: type).reduce(0.0) { $0 + $1.value }
    }

    public func averageQuantity(for type: OPHKQuantityType) -> Double {
        let matched = querySamples(of: type)
        guard !matched.isEmpty else { return 0 }
        return matched.reduce(0.0) { $0 + $1.value } / Double(matched.count)
    }
}
