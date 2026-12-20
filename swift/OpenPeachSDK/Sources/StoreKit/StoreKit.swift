// Clean-room StoreKit shim for OpenPeachSDK (host + wasm32).
// Provides StoreKit 2 types (Product, Transaction, VerificationResult, AppStore,
// StoreKitError, Message, Storefront) and SwiftUI StoreKit views/modifiers.

import Foundation
import SwiftUI

// MARK: - StoreKitError

public enum StoreKitError: Error, Equatable, Sendable {
    case unknown
    case userCancelled
    case networkError(String)
    case systemError(String)
    case notAvailableInStorefront
    case notEntitled
}

// MARK: - VerificationResult

public enum VerificationResult<SignedType>: @unchecked Sendable {
    public enum VerificationError: Error, Equatable, Sendable {
        case revokedCertificate
        case invalidCertificateChain
        case invalidDeviceVerification
        case invalidEncoding
        case invalidSignature
        case missingRequiredProperties
        case otherError
    }

    case unverified(SignedType, VerificationError)
    case verified(SignedType)

    public var payloadValue: SignedType {
        get throws {
            switch self {
            case .verified(let value):
                return value
            case .unverified(_, let error):
                throw error
            }
        }
    }

    public var unsafePayloadValue: SignedType {
        switch self {
        case .verified(let value), .unverified(let value, _):
            return value
        }
    }

    public var jwsRepresentation: String { "" }
}

extension VerificationResult: Equatable where SignedType: Equatable {}
extension VerificationResult: Hashable where SignedType: Hashable {}

// MARK: - AppStore

public enum AppStore {
    public struct Environment: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: String

        public init(rawValue: String) {
            self.rawValue = rawValue
        }

        public static let production = Environment(rawValue: "Production")
        public static let sandbox = Environment(rawValue: "Sandbox")
        public static let xcode = Environment(rawValue: "Xcode")
    }

    public static var canMakePayments: Bool { true }

    public static func sync() async throws {}

    public static func showManageSubscriptions(in scene: Any? = nil) async throws {}

    public static func showManageSubscriptions(in scene: Any? = nil, subscriptionGroupID: String) async throws {}

    public static func presentOfferCodeRedeemSheet(in scene: Any? = nil) async throws {}

    public static func requestReview(in scene: Any? = nil) {}
}

// MARK: - Storefront

public struct Storefront: Identifiable, Equatable, Hashable, Sendable {
    public struct Storefronts: AsyncSequence, Sendable {
        public typealias Element = Storefront
        public struct AsyncIterator: AsyncIteratorProtocol {
            public mutating func next() async -> Storefront? { nil }
        }
        public func makeAsyncIterator() -> AsyncIterator { AsyncIterator() }
    }

    public let id: String
    public let countryCode: String

    public init(id: String = "USA", countryCode: String = "USA") {
        self.id = id
        self.countryCode = countryCode
    }

    public static var current: Storefront? {
        get async { Storefront() }
    }

    public static var updates: Storefronts {
        Storefronts()
    }
}

// MARK: - In-Memory StoreKit Registry (for deterministic runtime & unit tests)

public enum OpenPeachStoreKitRegistry {
    private final class Box: @unchecked Sendable {
        let lock = NSLock()
        var products: [String: Product] = [:]
        var entitlements: [Transaction] = []
        var nextTransactionID: UInt64 = 1000
    }

    private static let box = Box()

    public static func register(_ product: Product) {
        box.lock.lock()
        defer { box.lock.unlock() }
        box.products[product.id] = product
    }

    public static func registerEntitlement(_ transaction: Transaction) {
        box.lock.lock()
        defer { box.lock.unlock() }
        box.entitlements.removeAll { $0.id == transaction.id }
        box.entitlements.append(transaction)
    }

    public static func reset() {
        box.lock.lock()
        defer { box.lock.unlock() }
        box.products.removeAll()
        box.entitlements.removeAll()
        box.nextTransactionID = 1000
    }

    internal static func products(for ids: [String]) -> [Product] {
        box.lock.lock()
        defer { box.lock.unlock() }
        return ids.compactMap { box.products[$0] }
    }

    internal static func allEntitlements() -> [Transaction] {
        box.lock.lock()
        defer { box.lock.unlock() }
        return box.entitlements
    }

    internal static func recordPurchase(for product: Product) -> Transaction {
        box.lock.lock()
        defer { box.lock.unlock() }
        let txID = box.nextTransactionID
        box.nextTransactionID += 1
        let tx = Transaction(
            id: txID,
            originalID: txID,
            productID: product.id,
            productType: product.type,
            subscriptionGroupID: product.subscription?.subscriptionGroupID,
            price: product.price
        )
        box.entitlements.append(tx)
        return tx
    }
}

// MARK: - Product

public struct Product: Identifiable, Equatable, Hashable, Sendable {
    public struct ProductType: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: String

        public init(rawValue: String) {
            self.rawValue = rawValue
        }

        public static let consumable = ProductType(rawValue: "Consumable")
        public static let nonConsumable = ProductType(rawValue: "Non-Consumable")
        public static let nonRenewable = ProductType(rawValue: "Non-Renewable Subscription")
        public static let autoRenewable = ProductType(rawValue: "Auto-Renewable Subscription")
    }

    public struct PurchaseOption: Equatable, Hashable, Sendable {
        internal let key: String
        internal let value: String

        public static func appAccountToken(_ token: UUID) -> PurchaseOption {
            PurchaseOption(key: "appAccountToken", value: token.uuidString)
        }

        public static func quantity(_ quantity: Int) -> PurchaseOption {
            PurchaseOption(key: "quantity", value: String(quantity))
        }

        public static func simulatesAskToBuyInSandbox(_ simulate: Bool) -> PurchaseOption {
            PurchaseOption(key: "simulatesAskToBuyInSandbox", value: String(simulate))
        }

        public static func custom(key: String, value: String) -> PurchaseOption {
            PurchaseOption(key: key, value: value)
        }
    }

    public enum PurchaseResult: Sendable {
        case success(VerificationResult<Transaction>)
        case userCancelled
        case pending
    }

    public enum PurchaseError: Error, Equatable, Sendable {
        case invalidQuantity
        case productUnavailable
        case purchaseNotAllowed
        case ineligibleForOffer
        case invalidOfferIdentifier
        case invalidOfferPrice
        case invalidOfferSignature
        case missingOfferParameters
    }

    public struct SubscriptionPeriod: Equatable, Hashable, Sendable {
        public enum Unit: String, Equatable, Hashable, Codable, Sendable {
            case day
            case week
            case month
            case year

            public struct FormatStyle: Foundation.FormatStyle, Equatable, Hashable, Codable, Sendable {
                public typealias FormatInput = Product.SubscriptionPeriod.Unit
                public typealias FormatOutput = String

                public var locale: Locale

                public init(locale: Locale = .current) {
                    self.locale = locale
                }

                public func format(_ value: Product.SubscriptionPeriod.Unit) -> String {
                    value.localizedDescription
                }

                public func locale(_ locale: Locale) -> Product.SubscriptionPeriod.Unit.FormatStyle {
                    FormatStyle(locale: locale)
                }
            }

            public var localizedDescription: String {
                rawValue
            }

            public func formatted() -> String {
                formatted(FormatStyle())
            }

            public func formatted(_ style: FormatStyle) -> String {
                style.format(self)
            }

            public func formatted<S: Foundation.FormatStyle>(
                _ style: S
            ) -> S.FormatOutput where S.FormatInput == Product.SubscriptionPeriod.Unit {
                style.format(self)
            }
        }

        public struct FormatStyle: Foundation.FormatStyle, Equatable, Hashable, Codable, Sendable {
            public typealias FormatInput = Product.SubscriptionPeriod
            public typealias FormatOutput = String

            public var locale: Locale

            public init(locale: Locale = .current) {
                self.locale = locale
            }

            public func format(_ value: Product.SubscriptionPeriod) -> String {
                if value.value == 1 {
                    return "1 \(value.unit.localizedDescription)"
                }
                return "\(value.value) \(value.unit.localizedDescription)s"
            }

            public func locale(_ locale: Locale) -> Product.SubscriptionPeriod.FormatStyle {
                FormatStyle(locale: locale)
            }
        }

        public let unit: Unit
        public let value: Int

        public init(unit: Unit, value: Int) {
            self.unit = unit
            self.value = value
        }

        public func formatted() -> String {
            formatted(FormatStyle())
        }

        public func formatted(_ style: FormatStyle) -> String {
            style.format(self)
        }

        public func formatted<S: Foundation.FormatStyle>(
            _ style: S
        ) -> S.FormatOutput where S.FormatInput == Product.SubscriptionPeriod {
            style.format(self)
        }

        public static let weekly = SubscriptionPeriod(unit: .week, value: 1)
        public static let monthly = SubscriptionPeriod(unit: .month, value: 1)
        public static let yearly = SubscriptionPeriod(unit: .year, value: 1)
    }

    public struct SubscriptionOffer: Equatable, Hashable, Sendable {
        public struct OfferType: RawRepresentable, Equatable, Hashable, Sendable {
            public let rawValue: String
            public init(rawValue: String) { self.rawValue = rawValue }
            public static let introductory = OfferType(rawValue: "introductory")
            public static let promotional = OfferType(rawValue: "promotional")
            public static let winBack = OfferType(rawValue: "winBack")
        }

        public struct PaymentMode: RawRepresentable, Equatable, Hashable, Sendable {
            public let rawValue: String
            public init(rawValue: String) { self.rawValue = rawValue }
            public static let payAsYouGo = PaymentMode(rawValue: "payAsYouGo")
            public static let payUpFront = PaymentMode(rawValue: "payUpFront")
            public static let freeTrial = PaymentMode(rawValue: "freeTrial")
        }

        public let id: String?
        public let type: OfferType
        public let price: Decimal
        public let displayPrice: String
        public let period: SubscriptionPeriod
        public let periodCount: Int
        public let paymentMode: PaymentMode

        public init(
            id: String? = nil,
            type: OfferType = .introductory,
            price: Decimal = 0,
            displayPrice: String = "$0.00",
            period: SubscriptionPeriod = .monthly,
            periodCount: Int = 1,
            paymentMode: PaymentMode = .freeTrial
        ) {
            self.id = id
            self.type = type
            self.price = price
            self.displayPrice = displayPrice
            self.period = period
            self.periodCount = periodCount
            self.paymentMode = paymentMode
        }
    }

    public struct SubscriptionInfo: Equatable, Hashable, Sendable {
        public struct RenewalState: RawRepresentable, Equatable, Hashable, Sendable {
            public let rawValue: Int
            public init(rawValue: Int) { self.rawValue = rawValue }

            public static let subscribed = RenewalState(rawValue: 1)
            public static let expired = RenewalState(rawValue: 2)
            public static let inBillingRetryPeriod = RenewalState(rawValue: 3)
            public static let inGracePeriod = RenewalState(rawValue: 4)
            public static let revoked = RenewalState(rawValue: 5)
        }

        public struct RenewalInfo: Equatable, Hashable, Sendable {
            public enum ExpirationReason: Int, Equatable, Hashable, Sendable {
                case autoRenewDisabled = 1
                case billingError = 2
                case didNotConsentToPriceIncrease = 3
                case productUnavailable = 4
                case unknown = 5
            }

            public enum PriceIncreaseStatus: Int, Equatable, Hashable, Sendable {
                case noIncreasePending = 0
                case pending = 1
                case agreed = 2
            }

            public let originalTransactionID: UInt64
            public let currentProductID: String
            public let willAutoRenew: Bool
            public let autoRenewPreference: String?
            public let expirationReason: ExpirationReason?
            public let isInBillingRetry: Bool
            public let gracePeriodExpirationDate: Date?
            public let priceIncreaseStatus: PriceIncreaseStatus

            public init(
                originalTransactionID: UInt64 = 0,
                currentProductID: String,
                willAutoRenew: Bool = true,
                autoRenewPreference: String? = nil,
                expirationReason: ExpirationReason? = nil,
                isInBillingRetry: Bool = false,
                gracePeriodExpirationDate: Date? = nil,
                priceIncreaseStatus: PriceIncreaseStatus = .noIncreasePending
            ) {
                self.originalTransactionID = originalTransactionID
                self.currentProductID = currentProductID
                self.willAutoRenew = willAutoRenew
                self.autoRenewPreference = autoRenewPreference ?? currentProductID
                self.expirationReason = expirationReason
                self.isInBillingRetry = isInBillingRetry
                self.gracePeriodExpirationDate = gracePeriodExpirationDate
                self.priceIncreaseStatus = priceIncreaseStatus
            }
        }

        public struct Status: Equatable, Hashable, Sendable {
            public struct Statuses: AsyncSequence, Sendable {
                public typealias Element = Status
                public struct AsyncIterator: AsyncIteratorProtocol {
                    public mutating func next() async -> Status? { nil }
                }
                public func makeAsyncIterator() -> AsyncIterator { AsyncIterator() }
            }

            public let state: RenewalState
            public let transaction: VerificationResult<Transaction>
            public let renewalInfo: VerificationResult<RenewalInfo>

            public init(
                state: RenewalState,
                transaction: VerificationResult<Transaction>,
                renewalInfo: VerificationResult<RenewalInfo>
            ) {
                self.state = state
                self.transaction = transaction
                self.renewalInfo = renewalInfo
            }

            public static var updates: Statuses {
                Statuses()
            }
        }

        public let subscriptionGroupID: String
        public let subscriptionPeriod: SubscriptionPeriod
        public let introductoryOffer: SubscriptionOffer?
        public let promotionalOffers: [SubscriptionOffer]
        public let groupLevel: Int

        public init(
            subscriptionGroupID: String,
            subscriptionPeriod: SubscriptionPeriod = .monthly,
            introductoryOffer: SubscriptionOffer? = nil,
            promotionalOffers: [SubscriptionOffer] = [],
            groupLevel: Int = 1
        ) {
            self.subscriptionGroupID = subscriptionGroupID
            self.subscriptionPeriod = subscriptionPeriod
            self.introductoryOffer = introductoryOffer
            self.promotionalOffers = promotionalOffers
            self.groupLevel = groupLevel
        }

        public var status: [Status] {
            get async throws {
                try await Self.status(for: subscriptionGroupID)
            }
        }

        public var isEligibleForIntroOffer: Bool {
            get async {
                await Self.isEligibleForIntroOffer(for: subscriptionGroupID)
            }
        }

        public static func status(for groupID: String) async throws -> [Status] {
            let matching = OpenPeachStoreKitRegistry.allEntitlements().filter {
                $0.subscriptionGroupID == groupID && $0.revocationDate == nil
            }
            return matching.map { tx in
                Status(
                    state: .subscribed,
                    transaction: .verified(tx),
                    renewalInfo: .verified(
                        RenewalInfo(originalTransactionID: tx.originalID, currentProductID: tx.productID)
                    )
                )
            }
        }

        public static func isEligibleForIntroOffer(for groupID: String) async -> Bool {
            let matching = OpenPeachStoreKitRegistry.allEntitlements().filter {
                $0.subscriptionGroupID == groupID
            }
            return matching.isEmpty
        }
    }

    public let id: String
    public let type: ProductType
    public let displayName: String
    public let description: String
    public let price: Decimal
    public let displayPrice: String
    public let isFamilyShareable: Bool
    public let subscription: SubscriptionInfo?

    public init(
        id: String,
        type: ProductType = .nonConsumable,
        displayName: String = "",
        description: String = "",
        price: Decimal = 0,
        displayPrice: String = "$0.00",
        isFamilyShareable: Bool = false,
        subscription: SubscriptionInfo? = nil
    ) {
        self.id = id
        self.type = type
        self.displayName = displayName.isEmpty ? id : displayName
        self.description = description
        self.price = price
        self.displayPrice = displayPrice
        self.isFamilyShareable = isFamilyShareable
        self.subscription = subscription
    }

    public static func products<Identifiers: Collection>(
        for identifiers: Identifiers
    ) async throws -> [Product] where Identifiers.Element == String {
        OpenPeachStoreKitRegistry.products(for: Array(identifiers))
    }

    public func purchase(options: Set<PurchaseOption> = []) async throws -> PurchaseResult {
        let tx = OpenPeachStoreKitRegistry.recordPurchase(for: self)
        return .success(.verified(tx))
    }

    public struct PriceFormatStyle: Foundation.FormatStyle, Equatable, Hashable, Codable, Sendable {
        public typealias FormatInput = Decimal
        public typealias FormatOutput = String

        public let currencyCode: String
        public let locale: Locale

        public init(currencyCode: String = "USD", locale: Locale = .current) {
            self.currencyCode = currencyCode
            self.locale = locale
        }

        public func format(_ value: Decimal) -> String {
            let symbol: String
            switch currencyCode.uppercased() {
            case "USD": symbol = "$"
            case "EUR": symbol = "€"
            case "GBP": symbol = "£"
            case "JPY": symbol = "¥"
            case "KRW": symbol = "₩"
            default: symbol = "\(currencyCode) "
            }
            return "\(symbol)\(value)"
        }

        public func locale(_ locale: Locale) -> Product.PriceFormatStyle {
            PriceFormatStyle(currencyCode: currencyCode, locale: locale)
        }
    }

    public var priceFormatStyle: PriceFormatStyle {
        PriceFormatStyle()
    }

    public var subscriptionPeriodFormatStyle: Product.SubscriptionPeriod.FormatStyle {
        SubscriptionPeriod.FormatStyle()
    }

    public var subscriptionPeriodUnitFormatStyle: Product.SubscriptionPeriod.Unit.FormatStyle {
        SubscriptionPeriod.Unit.FormatStyle()
    }

    public var currentEntitlement: VerificationResult<Transaction>? {
        get async {
            await Transaction.currentEntitlement(for: id)
        }
    }

    public var latestTransaction: VerificationResult<Transaction>? {
        get async {
            await Transaction.latest(for: id)
        }
    }
}

// MARK: - Transaction

public struct Transaction: Identifiable, Equatable, Hashable, Sendable {
    public struct OwnershipType: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public static let purchased = OwnershipType(rawValue: "PURCHASED")
        public static let familyShared = OwnershipType(rawValue: "FAMILY_SHARED")
    }

    public struct RevocationReason: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: Int
        public init(rawValue: Int) { self.rawValue = rawValue }
        public static let developerIssue = RevocationReason(rawValue: 0)
        public static let other = RevocationReason(rawValue: 1)

        public var localizedDescription: String {
            rawValue == 0 ? "Developer Issue" : "Other"
        }
    }

    public struct OfferType: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: Int
        public init(rawValue: Int) { self.rawValue = rawValue }
        public static let introductory = OfferType(rawValue: 1)
        public static let promotional = OfferType(rawValue: 2)
        public static let code = OfferType(rawValue: 3)
        public static let winBack = OfferType(rawValue: 4)
    }

    public enum RefundRequestStatus: Equatable, Hashable, Sendable {
        case success
        case userCancelled
    }

    public enum RefundRequestError: Error, Equatable, Sendable {
        case duplicateRequest
        case failed
    }

    public struct Transactions: AsyncSequence, Sendable {
        public typealias Element = VerificationResult<Transaction>

        private let snapshot: [VerificationResult<Transaction>]

        internal init(snapshot: [VerificationResult<Transaction>]) {
            self.snapshot = snapshot
        }

        public struct AsyncIterator: AsyncIteratorProtocol {
            private var index = 0
            private let snapshot: [VerificationResult<Transaction>]

            internal init(snapshot: [VerificationResult<Transaction>]) {
                self.snapshot = snapshot
            }

            public mutating func next() async -> VerificationResult<Transaction>? {
                guard index < snapshot.count else { return nil }
                let item = snapshot[index]
                index += 1
                return item
            }
        }

        public func makeAsyncIterator() -> AsyncIterator {
            AsyncIterator(snapshot: snapshot)
        }
    }

    public let id: UInt64
    public let originalID: UInt64
    public let productID: String
    public let appBundleID: String
    public let purchaseDate: Date
    public let originalPurchaseDate: Date
    public let expirationDate: Date?
    public let revocationDate: Date?
    public let revocationReason: RevocationReason?
    public let productType: Product.ProductType
    public let purchasedQuantity: Int
    public let isUpgraded: Bool
    public let ownershipType: OwnershipType
    public let subscriptionGroupID: String?
    public let appAccountToken: UUID?
    public let offerID: String?
    public let offerType: OfferType?
    public let price: Decimal?
    public let environment: AppStore.Environment

    public init(
        id: UInt64,
        originalID: UInt64? = nil,
        productID: String,
        appBundleID: String = "com.openpeach.app",
        purchaseDate: Date = Date(),
        originalPurchaseDate: Date? = nil,
        expirationDate: Date? = nil,
        revocationDate: Date? = nil,
        revocationReason: RevocationReason? = nil,
        productType: Product.ProductType = .nonConsumable,
        purchasedQuantity: Int = 1,
        isUpgraded: Bool = false,
        ownershipType: OwnershipType = .purchased,
        subscriptionGroupID: String? = nil,
        appAccountToken: UUID? = nil,
        offerID: String? = nil,
        offerType: OfferType? = nil,
        price: Decimal? = nil,
        environment: AppStore.Environment = .sandbox
    ) {
        self.id = id
        self.originalID = originalID ?? id
        self.productID = productID
        self.appBundleID = appBundleID
        self.purchaseDate = purchaseDate
        self.originalPurchaseDate = originalPurchaseDate ?? purchaseDate
        self.expirationDate = expirationDate
        self.revocationDate = revocationDate
        self.revocationReason = revocationReason
        self.productType = productType
        self.purchasedQuantity = purchasedQuantity
        self.isUpgraded = isUpgraded
        self.ownershipType = ownershipType
        self.subscriptionGroupID = subscriptionGroupID
        self.appAccountToken = appAccountToken
        self.offerID = offerID
        self.offerType = offerType
        self.price = price
        self.environment = environment
    }

    public func finish() async {}

    public func beginRefundRequest(in scene: Any? = nil) async throws -> RefundRequestStatus {
        .success
    }

    public static func beginRefundRequest(
        for transactionID: UInt64,
        in scene: Any? = nil
    ) async throws -> RefundRequestStatus {
        .success
    }

    public static var updates: Transactions {
        Transactions(snapshot: [])
    }

    public static var currentEntitlements: Transactions {
        let active = OpenPeachStoreKitRegistry.allEntitlements().filter { $0.revocationDate == nil }
        return Transactions(snapshot: active.map { .verified($0) })
    }

    public static var all: Transactions {
        Transactions(snapshot: OpenPeachStoreKitRegistry.allEntitlements().map { .verified($0) })
    }

    public static var unfinished: Transactions {
        Transactions(snapshot: [])
    }

    public static func currentEntitlement(for productID: String) async -> VerificationResult<Transaction>? {
        guard let tx = OpenPeachStoreKitRegistry.allEntitlements().last(where: {
            $0.productID == productID && $0.revocationDate == nil
        }) else {
            return nil
        }
        return .verified(tx)
    }

    public static func latest(for productID: String) async -> VerificationResult<Transaction>? {
        guard let tx = OpenPeachStoreKitRegistry.allEntitlements().last(where: { $0.productID == productID }) else {
            return nil
        }
        return .verified(tx)
    }
}

// MARK: - Message

public struct Message: Identifiable, Equatable, Hashable, Sendable {
    public struct Reason: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: Int
        public init(rawValue: Int) { self.rawValue = rawValue }
        public static let generic = Reason(rawValue: 0)
        public static let priceIncreaseConsent = Reason(rawValue: 1)
        public static let billingIssue = Reason(rawValue: 2)
        public static let winBackOffer = Reason(rawValue: 3)
    }

    public struct Messages: AsyncSequence, Sendable {
        public typealias Element = Message
        public struct AsyncIterator: AsyncIteratorProtocol {
            public mutating func next() async -> Message? { nil }
        }
        public func makeAsyncIterator() -> AsyncIterator { AsyncIterator() }
    }

    public let id: UUID
    public let reason: Reason

    public init(id: UUID = UUID(), reason: Reason = .generic) {
        self.id = id
        self.reason = reason
    }

    public static var messages: Messages { Messages() }

    public func display(in scene: Any? = nil) throws {}
}

public struct DisplayMessageAction: Sendable {
    public init() {}

    public func callAsFunction(_ message: Message) throws {
        try message.display()
    }
}

private struct DisplayStoreKitMessageKey: EnvironmentKey {
    static let defaultValue = DisplayMessageAction()
}

public extension EnvironmentValues {
    var displayStoreKitMessage: DisplayMessageAction {
        get { self[DisplayStoreKitMessageKey.self] }
        set { self[DisplayStoreKitMessageKey.self] = newValue }
    }
}

// MARK: - SwiftUI StoreKit Views & Modifiers

public struct StoreView: View {
    public let ids: [String]

    public init<IDs: Collection>(ids: IDs) where IDs.Element == String {
        self.ids = Array(ids)
    }

    public var body: some View {
        VStack {
            ForEach(ids, id: \.self) { id in
                Text(id)
            }
        }
    }
}

public struct ProductView<Icon: View>: View {
    public let id: String
    private let icon: Icon

    public init(id: String, @ViewBuilder icon: () -> Icon) {
        self.id = id
        self.icon = icon()
    }

    public var body: some View {
        VStack {
            icon
            Text(id)
        }
    }
}

public extension ProductView where Icon == EmptyView {
    init(id: String) {
        self.id = id
        self.icon = EmptyView()
    }
}

public enum ProductViewStyle: Sendable {
    case automatic
    case compact
    case regular
    case large
}

public enum EntitlementTaskState<Value> {
    case loading
    case failure(any Error)
    case success(Value)

    public var value: Value? {
        if case .success(let v) = self { return v }
        return nil
    }

    public var error: (any Error)? {
        if case .failure(let e) = self { return e }
        return nil
    }

    public func map<T>(_ transform: (Value) -> T) -> EntitlementTaskState<T> {
        switch self {
        case .loading:
            return .loading
        case .failure(let err):
            return .failure(err)
        case .success(let val):
            return .success(transform(val))
        }
    }

    public func map<T>(_ transform: (Value) async -> T) async -> EntitlementTaskState<T> {
        switch self {
        case .loading:
            return .loading
        case .failure(let err):
            return .failure(err)
        case .success(let val):
            return .success(await transform(val))
        }
    }
}

extension EntitlementTaskState: Sendable where Value: Sendable {}

public struct SubscriptionRelationship: OptionSet, Hashable, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }

    public static let none = SubscriptionRelationship([])
    public static let upgrade = SubscriptionRelationship(rawValue: 1 << 0)
    public static let downgrade = SubscriptionRelationship(rawValue: 1 << 1)
    public static let crossgrade = SubscriptionRelationship(rawValue: 1 << 2)
    public static let current = SubscriptionRelationship(rawValue: 1 << 3)
    public static let all: SubscriptionRelationship = [.upgrade, .downgrade, .crossgrade, .current]
}

public enum StoreKitContainerBackgroundPlacement: Sendable {
    case subscriptionStoreFullHeight
    case subscriptionStoreHeader
}

public struct SubscriptionStoreView<Content: View>: View {
    public let groupID: String
    public let visibleRelationships: SubscriptionRelationship
    private let marketingContent: Content

    public init(
        groupID: String,
        visibleRelationships: SubscriptionRelationship = .all,
        @ViewBuilder marketingContent: () -> Content
    ) {
        self.groupID = groupID
        self.visibleRelationships = visibleRelationships
        self.marketingContent = marketingContent()
    }

    public var body: some View {
        VStack {
            marketingContent
        }
    }
}

public extension SubscriptionStoreView where Content == EmptyView {
    init(groupID: String, visibleRelationships: SubscriptionRelationship = .all) {
        self.groupID = groupID
        self.visibleRelationships = visibleRelationships
        self.marketingContent = EmptyView()
    }
}

public enum StoreButtonKind: Sendable {
    case cancellation
    case policies
    case redeemCode
    case restorePurchases
    case signIn
}

public enum SubscriptionStoreControlStyle: Sendable {
    case automatic
    case buttons
    case compactPicker
    case picker
    case pagedProminentPicker
    case prominentPicker
}

public enum SubscriptionStoreButtonLabel: Sendable {
    case action
    case displayName
    case multiline
    case price
    case singleLine
}

public enum SubscriptionStorePolicyKind: Sendable {
    case privacyPolicy
    case termsOfService
}

public extension View {
    func refundRequestSheet(
        for transactionID: UInt64,
        isPresented: Binding<Bool>,
        onDismiss: ((Result<Transaction.RefundRequestStatus, Transaction.RefundRequestError>) -> Void)? = nil
    ) -> some View {
        self
    }

    func manageSubscriptionsSheet(isPresented: Binding<Bool>) -> some View {
        self
    }

    func manageSubscriptionsSheet(isPresented: Binding<Bool>, subscriptionGroupID: String) -> some View {
        self
    }

    func offerCodeRedemption(
        isPresented: Binding<Bool>,
        onCompletion: ((Result<Void, Error>) -> Void)? = nil
    ) -> some View {
        self
    }

    func storeButton(_ visibility: Visibility, for kinds: StoreButtonKind...) -> some View {
        self
    }

    func subscriptionStoreControlStyle(_ style: SubscriptionStoreControlStyle) -> some View {
        self
    }

    func subscriptionStoreButtonLabel(_ label: SubscriptionStoreButtonLabel) -> some View {
        self
    }

    func subscriptionStoreControlIcon<V: View>(
        @ViewBuilder icon: @escaping (Product, Product.SubscriptionInfo) -> V
    ) -> some View {
        _ = icon
        return self
    }

    func subscriptionStorePickerItemBackground<S: ShapeStyle>(_ style: S) -> some View {
        _ = style
        return self
    }

    func containerBackground<V: View>(
        for placement: StoreKitContainerBackgroundPlacement,
        alignment: Alignment = .center,
        @ViewBuilder content: () -> V
    ) -> some View {
        _ = (placement, alignment, content())
        return self
    }

    func containerBackground<S: ShapeStyle>(
        _ style: S,
        for placement: StoreKitContainerBackgroundPlacement
    ) -> some View {
        _ = (style, placement)
        return self
    }

    func subscriptionStorePolicyDestination(url: URL, for kind: SubscriptionStorePolicyKind) -> some View {
        self
    }

    func currentEntitlementTask(
        for productID: String,
        action: @escaping @Sendable (VerificationResult<Transaction>?) async -> Void
    ) -> some View {
        self
    }

    func productViewStyle(_ style: ProductViewStyle) -> some View {
        _ = style
        return self
    }

    func subscriptionStatusTask(
        for groupID: String,
        priority: TaskPriority = .medium,
        action: @escaping @Sendable (EntitlementTaskState<[Product.SubscriptionInfo.Status]>) async -> Void
    ) -> some View {
        _ = (groupID, priority, action)
        return self
    }

    func onInAppPurchaseCompletion(
        perform action: @escaping (Product, Result<Product.PurchaseResult, Error>) async -> Void
    ) -> some View {
        self
    }

    func onInAppPurchaseStart(
        perform action: @escaping (Product) async -> Void
    ) -> some View {
        self
    }
}
