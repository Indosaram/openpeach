import ActivityKit
import AppIntents
import AuthenticationServices
import AVFoundation
import Combine
import CoreLocation
import Foundation
import Network
import OSLog
import StoreKit
@testable import SwiftData
import SwiftUI
import Testing
import UniformTypeIdentifiers
import UserNotifications
import WeatherKit
import WebKit
import WidgetKit

@Suite("Apple Shims", .serialized)
struct AppleShimTests {
    // MARK: - UniformTypeIdentifiers

    @Test("UTType standard constants and transitive conformance")
    func utTypeStandardConstantsAndConformance() {
        #expect(UTType.plainText.identifier == "public.plain-text")
        #expect(UTType.utf8PlainText.identifier == "public.utf8-plain-text")
        #expect(UTType.json.identifier == "public.json")
        #expect(UTType.png.identifier == "public.png")
        #expect(UTType.jpeg.identifier == "public.jpeg")
        #expect(UTType.pdf.identifier == "com.adobe.pdf")
        #expect(UTType.html.identifier == "public.html")
        #expect(UTType.commaSeparatedText.identifier == "public.comma-separated-values-text")
        #expect(UTType.fileURL.identifier == "public.file-url")

        #expect(UTType.png.conforms(to: .image))
        #expect(UTType.png.conforms(to: .data))
        #expect(UTType.png.conforms(to: .content))
        #expect(UTType.png.conforms(to: .item))
        #expect(!UTType.png.conforms(to: .plainText))

        #expect(UTType.utf8PlainText.conforms(to: .plainText))
        #expect(UTType.commaSeparatedText.conforms(to: .plainText))
        #expect(UTType.fileURL.conforms(to: .url))
        #expect(UTType.fileURL.conforms(to: .data))
    }

    @Test("UTType filename extension, MIME type lookups, and preferred tags")
    func utTypeLookupsAndPreferredTags() {
        #expect(UTType(filenameExtension: "png") == .png)
        #expect(UTType(filenameExtension: ".JPG") == .jpeg)
        #expect(UTType(filenameExtension: "json") == .json)
        #expect(UTType(filenameExtension: "csv") == .commaSeparatedText)
        #expect(UTType(filenameExtension: "pdf") == .pdf)
        #expect(UTType(filenameExtension: "html") == .html)
        #expect(UTType(filenameExtension: "png", conformingTo: .plainText) == nil)

        #expect(UTType(mimeType: "image/png") == .png)
        #expect(UTType(mimeType: "application/json") == .json)
        #expect(UTType(mimeType: "text/csv") == .commaSeparatedText)
        #expect(UTType(mimeType: "application/pdf") == .pdf)

        #expect(UTType.png.preferredFilenameExtension == "png")
        #expect(UTType.png.preferredMIMEType == "image/png")
        #expect(UTType.json.preferredFilenameExtension == "json")
        #expect(UTType.json.preferredMIMEType == "application/json")
    }

    @Test("UTType exportedAs, importedAs, Hashable, and Codable")
    func utTypeExportedImportedHashableAndCodable() throws {
        let donut = UTType(exportedAs: "com.example.apple-samplecode.donut", conformingTo: .data)
        #expect(donut.identifier == "com.example.apple-samplecode.donut")
        #expect(donut.conforms(to: .data))
        #expect(donut.conforms(to: .item))

        let imported = UTType(importedAs: "com.example.apple-samplecode.donut")
        #expect(donut == imported)

        let set: Set<UTType> = [donut, imported, .json]
        #expect(set.count == 2)

        let encoded = try JSONEncoder().encode(donut)
        let decoded = try JSONDecoder().decode(UTType.self, from: encoded)
        #expect(decoded == donut)
    }

    // MARK: - OSLog

    @Test("OSLog Logger levels, privacy redaction, and disabled log")
    func osLogLoggerLevelsAndPrivacyInterpolation() {
        OSLogStore.clear()
        let logger = Logger(subsystem: "com.openpeach.test", category: "Shims")
        let count = 42
        let secret = "token-123"

        logger.log("Default log \(count)")
        logger.trace("Trace \(count, privacy: .public)")
        logger.debug("Debug \(secret, privacy: .private)")
        logger.info("Info \(count, privacy: .auto)")
        logger.notice("Notice")
        logger.warning("Warning")
        logger.error("Error")
        logger.critical("Critical")
        logger.fault("Fault")

        let records = OSLogStore.recentRecords()
        #expect(records.count == 9)
        #expect(records[0].subsystem == "com.openpeach.test")
        #expect(records[0].category == "Shims")
        #expect(records[0].message == "Default log 42")
        #expect(records[1].message == "Trace 42")
        #expect(records[2].message == "Debug <private>")
        #expect(records[3].level == .info)
        #expect(records[3].message == "Info 42")
        #expect(records[8].level == .fault)

        let osLog = OSLog(subsystem: "sub", category: "cat")
        let fromOSLog = Logger(osLog)
        fromOSLog.info("From OSLog")
        #expect(OSLogStore.recentRecords().last?.subsystem == "sub")
        #expect(OSLogStore.recentRecords().last?.category == "cat")

        let disabled = Logger(OSLog.disabled)
        let beforeCount = OSLogStore.recentRecords().count
        disabled.error("Should not record")
        #expect(OSLogStore.recentRecords().count == beforeCount)
    }

    // MARK: - Combine

    private enum SampleError: Error, Equatable {
        case boom
    }

    private final class CounterModel: ObservableObject {
        @Published var count: Int = 0
        var assignedLabel: String = ""
    }

    @Test("Combine subjects, cancellables, and ObservableObject/@Published")
    func combineSubjectsCancellablesAndPublished() {
        var bag = Set<AnyCancellable>()
        var listBag: [AnyCancellable] = []

        let passthrough = PassthroughSubject<Int, Never>()
        var seen: [Int] = []
        passthrough.sink { seen.append($0) }.store(in: &bag)
        passthrough.send(1)
        passthrough.send(2)
        bag.removeAll()
        passthrough.send(3)
        #expect(seen == [1, 2])

        let current = CurrentValueSubject<String, Never>("init")
        var values: [String] = []
        current.sink { values.append($0) }.store(in: &listBag)
        current.value = "next"
        #expect(values == ["init", "next"])

        let model = CounterModel()
        var willChangeCount = 0
        var publishedValues: [Int] = []
        model.objectWillChange.sink { willChangeCount += 1 }.store(in: &bag)
        model.$count.sink { publishedValues.append($0) }.store(in: &bag)
        model.count = 10
        model.count = 20
        #expect(willChangeCount == 2)
        #expect(publishedValues == [0, 10, 20])

        Just("assigned").assign(to: \.assignedLabel, on: model).store(in: &bag)
        #expect(model.assignedLabel == "assigned")

        Just(99).assign(to: &model.$count)
        #expect(model.count == 99)
    }

    @Test("Combine publishers (Just, Empty, Fail, Future, Deferred) and operators")
    func combinePublishersAndOperators() {
        var bag = Set<AnyCancellable>()

        // Empty & Fail
        var emptyFinished = false
        Empty<Int, Never>().sink(
            receiveCompletion: { if case .finished = $0 { emptyFinished = true } },
            receiveValue: { _ in }
        ).store(in: &bag)
        #expect(emptyFinished)

        var failedError: SampleError?
        Fail<Int, SampleError>(error: .boom).sink(
            receiveCompletion: { if case .failure(let e) = $0 { failedError = e } },
            receiveValue: { _ in }
        ).store(in: &bag)
        #expect(failedError == .boom)

        // Future & Deferred
        var futureValue: Int?
        Future<Int, Never> { promise in promise(.success(42)) }
            .sink { futureValue = $0 }
            .store(in: &bag)
        #expect(futureValue == 42)

        var deferredCalls = 0
        let deferred = Deferred { () -> Just<Int> in
            deferredCalls += 1
            return Just(7)
        }
        #expect(deferredCalls == 0)
        var deferredOut: Int?
        deferred.sink { deferredOut = $0 }.store(in: &bag)
        #expect(deferredCalls == 1)
        #expect(deferredOut == 7)

        // map, compactMap, filter, removeDuplicates, dropFirst, prefix, eraseToAnyPublisher
        let input = PassthroughSubject<String, Never>()
        var transformed: [Int] = []
        let erased: AnyPublisher<Int, Never> = input
            .compactMap { Int($0) }
            .filter { $0 > 0 }
            .removeDuplicates()
            .dropFirst(1)
            .prefix(2)
            .map { $0 * 10 }
            .receive(on: ImmediateScheduler.shared)
            .subscribe(on: ImmediateScheduler.shared)
            .eraseToAnyPublisher()
        erased.sink { transformed.append($0) }.store(in: &bag)
        for item in ["bad", "-1", "1", "1", "2", "2", "3", "4"] {
            input.send(item)
        }
        #expect(transformed == [20, 30])

        // flatMap, combineLatest, merge, zip, debounce, delay
        let flatIn = PassthroughSubject<Int, Never>()
        var flatOut: [Int] = []
        flatIn.flatMap { Just($0 + 1) }.sink { flatOut.append($0) }.store(in: &bag)
        flatIn.send(5)
        flatIn.send(6)
        #expect(flatOut == [6, 7])

        let a = PassthroughSubject<Int, Never>()
        let b = PassthroughSubject<String, Never>()
        var combined: [String] = []
        a.combineLatest(b).sink { combined.append("\($0.0)-\($0.1)") }.store(in: &bag)
        a.send(1)
        b.send("x")
        a.send(2)
        #expect(combined == ["1-x", "2-x"])

        let m1 = PassthroughSubject<Int, Never>()
        let m2 = PassthroughSubject<Int, Never>()
        var merged: [Int] = []
        m1.merge(with: m2).sink { merged.append($0) }.store(in: &bag)
        m1.send(10)
        m2.send(20)
        #expect(merged == [10, 20])

        let z1 = PassthroughSubject<Int, Never>()
        let z2 = PassthroughSubject<String, Never>()
        var zipped: [String] = []
        z1.zip(z2).sink { zipped.append("\($0.0):\($0.1)") }.store(in: &bag)
        z1.send(1)
        z1.send(2)
        z2.send("a")
        z2.send("b")
        #expect(zipped == ["1:a", "2:b"])

        var debounced: [Int] = []
        Just(123)
            .debounce(for: .milliseconds(10), scheduler: ImmediateScheduler.shared)
            .delay(for: .milliseconds(5), scheduler: ImmediateScheduler.shared)
            .sink { debounced.append($0) }
            .store(in: &bag)
        #expect(debounced == [123])
    }

    // MARK: - OSAllocatedUnfairLock & os_log

    @Test("OSAllocatedUnfairLock stateful and void locking plus os_log")
    func osAllocatedUnfairLockAndOSLog() {
        let counterLock = OSAllocatedUnfairLock(initialState: 10)
        let updated = counterLock.withLock { state -> Int in
            state += 5
            return state
        }
        #expect(updated == 15)

        let optionalRead = counterLock.withLockIfAvailable { $0 }
        #expect(optionalRead == 15)

        let voidLock = OSAllocatedUnfairLock()
        let ok = voidLock.withLock { true }
        #expect(ok)

        OSLogStore.clear()
        os_log(.info, log: OSLog(subsystem: "com.openpeach.os", category: "Lock"), "lock ok")
        #expect(OSLogStore.recentRecords().last?.message == "lock ok")
    }

    // MARK: - StoreKit

    @Test("StoreKit Product lookup, purchase, VerificationResult, and entitlements")
    func storeKitProductsPurchaseAndEntitlements() async throws {
        OpenPeachStoreKitRegistry.reset()
        let subInfo = Product.SubscriptionInfo(
            subscriptionGroupID: "pro.group",
            subscriptionPeriod: .monthly
        )
        let product = Product(
            id: "com.openpeach.pro.monthly",
            type: .autoRenewable,
            displayName: "Pro Monthly",
            description: "Monthly pro access",
            price: Decimal(string: "4.99")!,
            displayPrice: "$4.99",
            subscription: subInfo
        )
        OpenPeachStoreKitRegistry.register(product)

        let fetched = try await Product.products(for: ["com.openpeach.pro.monthly", "missing"])
        #expect(fetched.count == 1)
        #expect(fetched.first?.displayPrice == "$4.99")
        #expect(AppStore.canMakePayments)

        let purchaseResult = try await product.purchase()
        guard case .success(let verification) = purchaseResult else {
            Issue.record("Expected purchase success")
            return
        }
        let tx = try verification.payloadValue
        #expect(tx.productID == "com.openpeach.pro.monthly")
        await tx.finish()

        var entitlementIDs: [String] = []
        for await item in Transaction.currentEntitlements {
            entitlementIDs.append(item.unsafePayloadValue.productID)
        }
        #expect(entitlementIDs == ["com.openpeach.pro.monthly"])

        let statuses = try await subInfo.status
        #expect(statuses.count == 1)
        #expect(statuses.first?.state == .subscribed)
        OpenPeachStoreKitRegistry.reset()
    }

    @Test("StoreKit Product price and subscription period format styles")
    func storeKitPriceAndSubscriptionPeriodFormatStyles() throws {
        let subInfo = Product.SubscriptionInfo(
            subscriptionGroupID: "pro.group",
            subscriptionPeriod: .monthly
        )
        let product = Product(
            id: "com.openpeach.pro.monthly",
            type: .autoRenewable,
            displayName: "Pro Monthly",
            price: Decimal(string: "9.99")!,
            displayPrice: "$9.99",
            subscription: subInfo
        )

        let price: Decimal = Decimal(string: "4.99")!
        #expect(price.formatted(product.priceFormatStyle) == "$4.99")

        let euroStyle = Product.PriceFormatStyle(currencyCode: "EUR")
        #expect(price.formatted(euroStyle) == "€4.99")
        let localizedStyle = euroStyle.locale(Locale(identifier: "en_US"))
        #expect(localizedStyle.currencyCode == "EUR")

        let unit = Product.SubscriptionPeriod.Unit.month
        #expect(unit.localizedDescription == "month")
        #expect(unit.formatted() == "month")
        #expect(unit.formatted(product.subscriptionPeriodUnitFormatStyle) == "month")

        let period = Product.SubscriptionPeriod(unit: .year, value: 2)
        #expect(period.formatted() == "2 years")
        #expect(period.formatted(product.subscriptionPeriodFormatStyle) == "2 years")
        #expect(Product.SubscriptionPeriod.monthly.formatted() == "1 month")

        let encodedPriceStyle = try JSONEncoder().encode(product.priceFormatStyle)
        let decodedPriceStyle = try JSONDecoder().decode(Product.PriceFormatStyle.self, from: encodedPriceStyle)
        #expect(decodedPriceStyle == product.priceFormatStyle)

        let encodedUnitStyle = try JSONEncoder().encode(product.subscriptionPeriodUnitFormatStyle)
        let decodedUnitStyle = try JSONDecoder().decode(
            Product.SubscriptionPeriod.Unit.FormatStyle.self,
            from: encodedUnitStyle
        )
        #expect(decodedUnitStyle == product.subscriptionPeriodUnitFormatStyle)
    }

    // MARK: - SwiftData

    private final class SampleSwiftDataRecord: PersistentModel {
        var persistentModelID: PersistentIdentifier
        var modelContext: ModelContext?
        var name: String
        var createdAt: Date

        static var schemaMetadata: [SchemaPropertyMetadata] {
            [
                SchemaPropertyMetadata(name: "name", typeName: "String"),
                SchemaPropertyMetadata(name: "createdAt", typeName: "Date"),
            ]
        }

        init(name: String, createdAt: Date = Date()) {
            self.persistentModelID = PersistentIdentifier(entityName: "SampleSwiftDataRecord")
            self.name = name
            self.createdAt = createdAt
        }

        required init(openPeachPersistentID: PersistentIdentifier, openPeachProperties dict: [String: Any]) {
            self.persistentModelID = openPeachPersistentID
            self.name = decodeSwiftDataValue(dict["name"], as: String.self)
            self.createdAt = decodeSwiftDataValue(dict["createdAt"], as: Date.self)
        }

        func encodeModelProperties() -> [String: Any] {
            [
                "name": encodeSwiftDataValue(name),
                "createdAt": encodeSwiftDataValue(createdAt),
            ]
        }

        func notifyModelPropertyChanged(_ propertyName: String) {
            modelContext?.notifyModelMutated(self, propertyName: propertyName)
        }
    }

    @Test("SwiftData Schema, ModelConfiguration, ModelContainer, and FetchDescriptor")
    func swiftDataSchemaAndContainerAPIs() throws {
        let schema = Schema([SampleSwiftDataRecord.self], version: Schema.Version(1, 2, 0))
        #expect(schema.entities.count == 1)
        #expect(schema.version == Schema.Version(1, 2, 0))
        #expect(Schema.Version(1, 0, 0) < Schema.Version(1, 2, 0))

        let config = ModelConfiguration(
            "test-store",
            schema: schema,
            isStoredInMemoryOnly: true,
            allowsSave: true
        )
        #expect(config.name == "test-store")
        #expect(config.isStoredInMemoryOnly)

        let container = ModelContainer(for: schema, configurations: config)
        #expect(container.modelTypes.count == 1)

        let older = SampleSwiftDataRecord(name: "Alpha", createdAt: Date(timeIntervalSince1970: 100))
        let newer = SampleSwiftDataRecord(name: "Beta", createdAt: Date(timeIntervalSince1970: 200))
        container.mainContext.insert(older)
        container.mainContext.insert(newer)

        let descriptor = FetchDescriptor<SampleSwiftDataRecord>(
            predicate: Predicate { $0.name != "Gamma" },
            sortBy: [SortDescriptor(\.createdAt, order: .reverse)]
        )
        let fetched = try container.mainContext.fetch(descriptor)
        #expect(fetched.map(\.name) == ["Beta", "Alpha"])
        #expect(try container.mainContext.fetchCount(descriptor) == 2)
    }

    @Test("SwiftData pagination pushdown safety: fetchLimit 0, negative bounds, predicate, and custom SortDescriptor")
    func swiftDataPaginationPushdownSafety() throws {
        // 1. Wire-payload & canPushDownPagination guards
        let defaultPaged = FetchDescriptor<SampleSwiftDataRecord>(fetchLimit: 10, fetchOffset: 5)
        let defaultPlan = ModelContext.buildQueryPayload(for: defaultPaged)
        #expect(defaultPlan.canPushDownPagination == true)
        #expect(defaultPlan.payload["offset"] as? Int == 5)
        #expect(defaultPlan.payload["limit"] as? Int == 10)

        let zeroLimit = FetchDescriptor<SampleSwiftDataRecord>(fetchLimit: 0, fetchOffset: 2)
        let zeroPlan = ModelContext.buildQueryPayload(for: zeroLimit)
        #expect(zeroPlan.canPushDownPagination == true)
        #expect(zeroPlan.payload["limit"] as? Int == 0)
        #expect(zeroPlan.payload["offset"] as? Int == 2)

        let negativeBounds = FetchDescriptor<SampleSwiftDataRecord>(fetchLimit: -3, fetchOffset: -7)
        let negativePlan = ModelContext.buildQueryPayload(for: negativeBounds)
        #expect(negativePlan.canPushDownPagination == true)
        #expect(negativePlan.payload["limit"] == nil)
        #expect(negativePlan.payload["offset"] == nil)

        let withPredicate = FetchDescriptor<SampleSwiftDataRecord>(
            predicate: Predicate { $0.name.hasPrefix("P") },
            fetchLimit: 2,
            fetchOffset: 1
        )
        let predicatePlan = ModelContext.buildQueryPayload(for: withPredicate)
        #expect(predicatePlan.canPushDownPagination == false)
        #expect(predicatePlan.payload["limit"] == nil)
        #expect(predicatePlan.payload["offset"] == nil)

        let withKeyPathSort = FetchDescriptor<SampleSwiftDataRecord>(
            sortBy: [SortDescriptor(\.createdAt, order: .reverse)],
            fetchLimit: 2,
            fetchOffset: 1
        )
        let keyPathSortPlan = ModelContext.buildQueryPayload(for: withKeyPathSort)
        #expect(keyPathSortPlan.canPushDownPagination == false)
        #expect(keyPathSortPlan.payload["limit"] == nil)
        #expect(keyPathSortPlan.payload["offset"] == nil)

        let withEmptyPropertySort = FetchDescriptor<SampleSwiftDataRecord>(
            sortBy: [SortDescriptor(property: "", order: .forward)],
            fetchLimit: 2,
            fetchOffset: 1
        )
        let emptyPropPlan = ModelContext.buildQueryPayload(for: withEmptyPropertySort)
        #expect(emptyPropPlan.canPushDownPagination == false)
        #expect(emptyPropPlan.payload["sort"] == nil)
        #expect(emptyPropPlan.payload["limit"] == nil)
        #expect(emptyPropPlan.payload["offset"] == nil)

        let withMixedSort = FetchDescriptor<SampleSwiftDataRecord>(
            sortBy: [SortDescriptor(property: "name", order: .forward), SortDescriptor(\.createdAt, order: .reverse)],
            fetchLimit: 2,
            fetchOffset: 1
        )
        let mixedSortPlan = ModelContext.buildQueryPayload(for: withMixedSort)
        #expect(mixedSortPlan.canPushDownPagination == false)
        #expect(mixedSortPlan.payload["limit"] == nil)
        #expect(mixedSortPlan.payload["offset"] == nil)

        let withWireSort = FetchDescriptor<SampleSwiftDataRecord>(
            sortBy: [SortDescriptor(property: "name", order: .reverse)],
            fetchLimit: 3,
            fetchOffset: 2
        )
        let wireSortPlan = ModelContext.buildQueryPayload(for: withWireSort)
        #expect(wireSortPlan.canPushDownPagination == true)
        #expect(wireSortPlan.payload["limit"] as? Int == 3)
        #expect(wireSortPlan.payload["offset"] as? Int == 2)
        #expect((wireSortPlan.payload["sort"] as? [[String: Any]])?.count == 1)

        // 2. End-to-end ModelContext.fetch() behavior with predicate, custom sort, limit=0, negative bounds
        let schema = Schema([SampleSwiftDataRecord.self])
        let container = ModelContainer(for: schema, configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        let ctx = container.mainContext
        try ctx.delete(model: SampleSwiftDataRecord.self)

        let seeded = [
            SampleSwiftDataRecord(name: "P-One", createdAt: Date(timeIntervalSince1970: 10)),
            SampleSwiftDataRecord(name: "Skip-A", createdAt: Date(timeIntervalSince1970: 20)),
            SampleSwiftDataRecord(name: "P-Two", createdAt: Date(timeIntervalSince1970: 30)),
            SampleSwiftDataRecord(name: "Skip-B", createdAt: Date(timeIntervalSince1970: 40)),
            SampleSwiftDataRecord(name: "P-Three", createdAt: Date(timeIntervalSince1970: 50)),
        ]
        for item in seeded {
            ctx.insert(item)
        }

        #expect(try ctx.fetch(FetchDescriptor<SampleSwiftDataRecord>(fetchLimit: 0)).isEmpty)
        #expect(try ctx.fetch(FetchDescriptor<SampleSwiftDataRecord>(fetchLimit: -5, fetchOffset: -2)).count == 5)
        #expect(try ctx.fetch(FetchDescriptor<SampleSwiftDataRecord>(fetchLimit: 2, fetchOffset: 99)).isEmpty)

        // Predicate + KeyPath sort + offset/limit must filter & sort BEFORE slicing
        let filteredPaged = try ctx.fetch(
            FetchDescriptor<SampleSwiftDataRecord>(
                predicate: Predicate { $0.name.hasPrefix("P-") },
                sortBy: [SortDescriptor(\.createdAt, order: .reverse)],
                fetchLimit: 2,
                fetchOffset: 1
            )
        )
        #expect(filteredPaged.map(\.name) == ["P-Two", "P-One"])

        try ctx.delete(model: SampleSwiftDataRecord.self)
    }

    // MARK: - AuthenticationServices

    private final class AuthDelegateSpy: ASAuthorizationControllerDelegate {
        var authorizedUser: String?
        var lastError: Error?

        func authorizationController(
            controller: ASAuthorizationController,
            didCompleteWithAuthorization authorization: ASAuthorization
        ) {
            if let cred = authorization.credential as? ASAuthorizationAppleIDCredential {
                authorizedUser = cred.user
            }
        }

        func authorizationController(
            controller: ASAuthorizationController,
            didCompleteWithError error: Error
        ) {
            lastError = error
        }
    }

    @Test("AuthenticationServices Apple ID controller, web auth session, and SignInWithAppleButton")
    func authenticationServicesFlow() async throws {
        let provider = ASAuthorizationAppleIDProvider()
        let request = provider.createRequest()
        request.requestedScopes = [.fullName, .email]
        request.user = "apple-user-42"

        let controller = ASAuthorizationController(authorizationRequests: [request])
        let spy = AuthDelegateSpy()
        controller.delegate = spy
        controller.performRequests()
        #expect(spy.authorizedUser == "apple-user-42")
        #expect(spy.lastError == nil)

        let state = try await provider.credentialState(forUserID: "apple-user-42")
        #expect(state == .authorized)

        var canceledError: Error?
        let session = ASWebAuthenticationSession(
            url: URL(string: "https://example.com/auth")!,
            callbackURLScheme: "openpeach"
        ) { _, err in
            canceledError = err
        }
        #expect(session.start())
        session.cancel()
        #expect((canceledError as? ASWebAuthenticationSessionError)?.code == .canceledLogin)

        var buttonCompletedUser: String?
        let button = SignInWithAppleButton(.signIn, onRequest: { req in
            req.requestedScopes = [.email]
            req.user = "btn-user-7"
        }, onCompletion: { result in
            if case .success(let auth) = result,
               let cred = auth.credential as? ASAuthorizationAppleIDCredential
            {
                buttonCompletedUser = cred.user
            }
        })
        button.triggerSignIn()
        #expect(buttonCompletedUser == "btn-user-7")
    }

    // MARK: - WeatherKit

    @Test("WeatherKit WeatherService returns current, hourly, and daily forecasts")
    func weatherKitServiceAndForecasts() async throws {
        let location = CLLocation(latitude: 37.3349, longitude: -122.0090)
        let weather = try await WeatherService.shared.weather(for: location)
        #expect(weather.hourlyForecast.count == 24)
        #expect(weather.dailyForecast.count == 7)
        #expect(weather.currentWeather.condition == .clear)
        #expect(weather.currentWeather.symbolName == "sun.max.fill")

        let currentOnly = try await WeatherService.shared.weather(for: location, including: .current)
        #expect(currentOnly.temperature.unit == .celsius)

        let dailyOnly = try await WeatherService.shared.weather(for: location, including: .daily)
        #expect(dailyOnly.first?.highTemperature.value ?? 0 > dailyOnly.first?.lowTemperature.value ?? 999)
    }

    // MARK: - CoreLocation

    private final class SampleLocationDelegate: CLLocationManagerDelegate {
        var locations: [CLLocation] = []
        var errors: [any Error] = []
        var authChanges: [CLAuthorizationStatus] = []

        func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
            self.locations.append(contentsOf: locations)
        }

        func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error) {
            self.errors.append(error)
        }

        func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
            self.authChanges.append(manager.authorizationStatus)
        }
    }

    @Test("CoreLocation CLGeocoder returns deterministic Tokyo/Seoul/Cupertino placemarks and handles invalid coords")
    func coreLocationGeocoderAndManagerStubs() async throws {
        let geocoder = CLGeocoder()

        let tokyo = try await geocoder.reverseGeocodeLocation(CLLocation(latitude: 35.6940, longitude: 139.7536))
        #expect(tokyo.first?.locality == "千代田区")
        #expect(tokyo.first?.administrativeArea == "東京都")
        #expect(tokyo.first?.isoCountryCode == "JP")

        let seoul = try await geocoder.reverseGeocodeLocation(CLLocation(latitude: 37.5634, longitude: 127.0369))
        #expect(seoul.first?.locality == "성동구")
        #expect(seoul.first?.administrativeArea == "서울특별시")
        #expect(seoul.first?.isoCountryCode == "KR")

        let cupertino = try await geocoder.reverseGeocodeLocation(CLLocation(latitude: 37.3349, longitude: -122.0090))
        #expect(cupertino.first?.locality == "Cupertino")
        #expect(cupertino.first?.isoCountryCode == "US")

        // Out-of-range and NaN coordinates return clean CLError without crash
        do {
            _ = try await geocoder.reverseGeocodeLocation(CLLocation(latitude: 999, longitude: 999))
            Issue.record("Expected CLError for out-of-range coordinates (999, 999)")
        } catch let err as CLError {
            #expect(err.code == .geocodeFoundNoResult)
        }

        do {
            _ = try await geocoder.reverseGeocodeLocation(CLLocation(latitude: Double.nan, longitude: 139.7536))
            Issue.record("Expected CLError for NaN coordinates")
        } catch let err as CLError {
            #expect(err.code == .geocodeFoundNoResult)
        }

        // Completion handler overload compiles and returns deterministic placemark / error
        var handlerLocality: String?
        geocoder.reverseGeocodeLocation(CLLocation(latitude: 35.6940, longitude: 139.7536)) { placemarks, error in
            #expect(error == nil)
            handlerLocality = placemarks?.first?.locality
        }
        #expect(handlerLocality == "千代田区")

        // CLLocationManager & delegate
        let manager = CLLocationManager()
        let delegate = SampleLocationDelegate()
        manager.delegate = delegate
        manager.requestWhenInUseAuthorization()
        manager.requestLocation()
        #expect(delegate.authChanges.count == 1)
        #expect(delegate.locations.count == 1)
        #expect(delegate.errors.isEmpty)

        manager.authorizationStatus = .denied
        manager.requestLocation()
        #expect(delegate.errors.count == 1)
    }

    // MARK: - ActivityKit

    private struct SampleTruckAttributes: ActivityAttributes {
        struct ContentState: Codable, Hashable, Sendable {
            let status: String
            let remainingMinutes: Int
        }

        let orderNumber: String
    }

    @Test("ActivityKit request, update, and end lifecycle")
    func activityKitLifecycle() async throws {
        let authInfo = ActivityAuthorizationInfo()
        #expect(authInfo.areActivitiesEnabled)

        let initial = ActivityContent(
            state: SampleTruckAttributes.ContentState(status: "Baking", remainingMinutes: 10),
            relevanceScore: 1.0
        )
        let activity = try Activity.request(
            attributes: SampleTruckAttributes(orderNumber: "ORD-1"),
            content: initial
        )
        #expect(activity.activityState == .active)
        #expect(Activity<SampleTruckAttributes>.activities.contains(where: { $0.id == activity.id }))

        await activity.update(
            ActivityContent(state: SampleTruckAttributes.ContentState(status: "Ready", remainingMinutes: 0))
        )
        #expect(activity.content.state.status == "Ready")

        await activity.end(nil, dismissalPolicy: .immediate)
        #expect(activity.activityState == .dismissed)
        #expect(!Activity<SampleTruckAttributes>.activities.contains(where: { $0.id == activity.id }))
    }

    // MARK: - AppIntents

    private enum SampleFlavor: String, AppEnum {
        case glazed
        case chocolate

        static var typeDisplayRepresentation: TypeDisplayRepresentation { "Flavor" }
        static var caseDisplayRepresentations: [SampleFlavor: DisplayRepresentation] {
            [.glazed: "Glazed", .chocolate: "Chocolate"]
        }
    }

    private struct SampleDonutEntity: AppEntity {
        struct Query: EntityQuery {
            func entities(for identifiers: [String]) async throws -> [SampleDonutEntity] {
                identifiers.map { SampleDonutEntity(id: $0, name: "Donut \($0)") }
            }
        }

        typealias DefaultQuery = Query
        static var typeDisplayRepresentation: TypeDisplayRepresentation { "Donut" }

        let id: String
        let name: String

        var displayRepresentation: DisplayRepresentation {
            DisplayRepresentation(title: AppIntents.LocalizedStringResource(name))
        }
    }

    private struct OrderDonutIntent: WidgetConfigurationIntent {
        static var title: AppIntents.LocalizedStringResource { "Order Donut" }

        @Parameter(title: "Count", default: 2)
        var count: Int

        init() {}

        func perform() async throws -> some IntentResult & ReturnsValue<Int> & ProvidesDialog {
            result(value: count, dialog: "Ordered \(count) donuts")
        }
    }

    private struct SampleShortcuts: AppShortcutsProvider {
        static var appShortcuts: [AppShortcut] {
            AppShortcut(
                intent: OrderDonutIntent(),
                phrases: ["Order donuts in \(\.applicationName)"],
                shortTitle: "Order Donuts",
                systemImageName: "bag"
            )
        }
    }

    @Test("AppIntents intent execution, entities, enums, and shortcuts")
    func appIntentsExecutionAndEntities() async throws {
        var intent = OrderDonutIntent()
        intent.count = 6
        let output = try await intent.perform()
        #expect(output.value == 6)
        #expect(output.dialog.full.description == "Ordered 6 donuts")

        let entities = try await SampleDonutEntity.defaultQuery.entities(for: ["1", "2"])
        #expect(entities.count == 2)
        #expect(SampleFlavor.caseDisplayRepresentations[.glazed]?.title.description == "Glazed")
        #expect(SampleShortcuts.appShortcuts.count == 1)
        #expect(SampleShortcuts.appShortcuts.first?.phrases.first == "Order donuts in ${applicationName}")
    }

    // MARK: - WidgetKit

    private struct SampleTimelineEntry: TimelineEntry {
        let date: Date
        let title: String
    }

    private struct SampleTimelineProvider: TimelineProvider {
        func placeholder(in context: Context) -> SampleTimelineEntry {
            SampleTimelineEntry(date: Date(), title: "Placeholder")
        }

        func getSnapshot(in context: Context, completion: @escaping (SampleTimelineEntry) -> Void) {
            completion(SampleTimelineEntry(date: Date(), title: "Snapshot"))
        }

        func getTimeline(in context: Context, completion: @escaping (Timeline<SampleTimelineEntry>) -> Void) {
            completion(Timeline(entries: [SampleTimelineEntry(date: Date(), title: "Live")], policy: .atEnd))
        }
    }

    private struct SampleWidget: Widget {
        var body: some WidgetConfiguration {
            StaticConfiguration(kind: "com.openpeach.widget", provider: SampleTimelineProvider()) { entry in
                Text(entry.title)
            }
            .configurationDisplayName("Sample Widget")
            .description("Shows sample data")
            .supportedFamilies([.systemSmall, .systemMedium])
        }
    }

    @Test("WidgetKit StaticConfiguration, Timeline, WidgetCenter, and ActivityConfiguration")
    func widgetKitConfigurationsAndCenter() {
        let widget = SampleWidget()
        let config = widget.body
        #expect(config is ModifiedWidgetConfiguration<ModifiedWidgetConfiguration<ModifiedWidgetConfiguration<StaticConfiguration<Text>>>>)

        WidgetCenter.shared._resetCounters()
        WidgetCenter.shared.reloadTimelines(ofKind: "com.openpeach.widget")
        WidgetCenter.shared.reloadAllTimelines()
        #expect(WidgetCenter.shared._reloadedKinds == ["com.openpeach.widget"])
        #expect(WidgetCenter.shared._reloadedAllCount == 1)

        let activityConfig = ActivityConfiguration(for: SampleTruckAttributes.self) { context in
            Text(context.state.status)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Text(context.attributes.orderNumber)
                }
            } compactLeading: {
                Text("T")
            } compactTrailing: {
                Text("\(context.state.remainingMinutes)m")
            } minimal: {
                Text("T")
            }
        }
        _ = activityConfig.activityBackgroundTint(.black)
    }

    // MARK: - AVFoundation, Network, WebKit, UserNotifications

    @Test("AVFoundation AVAudioSession and AVAudioPlayer clean-room shims")
    func avFoundationAudioShims() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, options: [.mixWithOthers])
        try session.setActive(true)
        let player = try AVAudioPlayer(data: Data([0x52, 0x49, 0x46, 0x46]))
        player.numberOfLoops = -1
        player.volume = 0
        #expect(player.play() == true)
        #expect(player.isPlaying == true)
        player.stop()
        #expect(player.isPlaying == false)
    }

    @Test("Network NWPathMonitor, NWListener, and NWConnection clean-room shims")
    func networkShims() throws {
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { _ in }
        monitor.cancel()
        let port = NWEndpoint.Port(rawValue: 8080)
        #expect(port?.rawValue == 8080)
        let listener = try NWListener(using: .tcp, on: port!)
        listener.cancel()
        let conn = NWConnection(host: NWEndpoint.Host("127.0.0.1"), port: port!, using: .tcp)
        conn.cancel()
    }

    @Test("WebKit WKWebView and WKWebViewConfiguration clean-room shims")
    @MainActor
    func webKitShims() {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        let webView = WKWebView(frame: .zero, configuration: config)
        let url = URL(string: "https://example.com")!
        webView.load(URLRequest(url: url))
        #expect(webView.url == url)
        #expect(webView.canGoBack == false)
    }

    @Test("UserNotifications UNUserNotificationCenter clean-room shims")
    func userNotificationsShims() async throws {
        let center = UNUserNotificationCenter.current()
        let granted = try await center.requestAuthorization(options: [.alert, .sound, .badge])
        #expect(granted == true)
        let content = UNMutableNotificationContent()
        content.title = "Reminder"
        content.body = "Test notification"
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: 5, repeats: false)
        let request = UNNotificationRequest(identifier: "req-1", content: content, trigger: trigger)
        try await center.add(request)
        let pending = await center.pendingNotificationRequests()
        #expect(pending.contains(where: { $0.identifier == "req-1" }))
        center.removeAllPendingNotificationRequests()
        let afterClear = await center.pendingNotificationRequests()
        #expect(afterClear.isEmpty)
    }
}
