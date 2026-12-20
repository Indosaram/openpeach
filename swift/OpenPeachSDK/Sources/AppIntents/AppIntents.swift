// Clean-room AppIntents shim for OpenPeachSDK (host + wasm32).
// Provides AppIntent, AppEntity, AppEnum, AppShortcut, AppShortcutsProvider,
// IntentResult, ReturnsValue, ProvidesDialog, ShowsSnippetView, IntentDialog,
// Parameter, TypeDisplayRepresentation, DisplayRepresentation, EntityQuery,
// LocalizedStringResource, WidgetConfigurationIntent, SiriTipView, and ShortcutsLink.

import Foundation
import SwiftUI
#if os(WASI)
import OpenPeachFoundation
#endif

// MARK: - LocalizedStringResource

#if os(WASI)
public typealias LocalizedStringResource = OpenPeachFoundation.LocalizedStringResource
#else
public struct LocalizedStringResource: ExpressibleByStringLiteral, ExpressibleByStringInterpolation, Equatable, Hashable, CustomStringConvertible, Sendable {
    public enum BundleDescription: Equatable, Hashable, Sendable {
        case main
        case atURL(URL)
    }

    public var key: String
    public var defaultValue: String
    public var table: String?
    public var bundle: BundleDescription

    public var description: String {
        defaultValue.isEmpty ? key : defaultValue
    }

    public init(
        _ keyAndValue: String,
        table: String? = nil,
        bundle: BundleDescription = .main
    ) {
        self.key = keyAndValue
        self.defaultValue = keyAndValue
        self.table = table
        self.bundle = bundle
    }

    public init(
        _ key: String,
        defaultValue: String,
        table: String? = nil,
        bundle: BundleDescription = .main
    ) {
        self.key = key
        self.defaultValue = defaultValue
        self.table = table
        self.bundle = bundle
    }

    public init(stringLiteral value: String) {
        self.key = value
        self.defaultValue = value
        self.table = nil
        self.bundle = .main
    }

    public init(stringInterpolation: DefaultStringInterpolation) {
        let str = String(stringInterpolation: stringInterpolation)
        self.key = str
        self.defaultValue = str
        self.table = nil
        self.bundle = .main
    }
}
#endif

// MARK: - Display Representations & Dialog

public struct TypeDisplayRepresentation: ExpressibleByStringLiteral, Equatable, Hashable, Sendable {
    public let name: LocalizedStringResource
    public let numericFormat: LocalizedStringResource?

    public init(
        name: LocalizedStringResource,
        numericFormat: LocalizedStringResource? = nil
    ) {
        self.name = name
        self.numericFormat = numericFormat
    }

    public init(stringLiteral value: String) {
        self.name = LocalizedStringResource(stringLiteral: value)
        self.numericFormat = nil
    }
}

public struct DisplayRepresentation: ExpressibleByStringLiteral, Equatable, Hashable, Sendable {
    public struct Image: Equatable, Hashable, Sendable {
        public let systemName: String?
        public let named: String?
        public let data: Data?

        public init(systemName: String) {
            self.systemName = systemName
            self.named = nil
            self.data = nil
        }

        public init(named name: String) {
            self.systemName = nil
            self.named = name
            self.data = nil
        }

        public init(data: Data) {
            self.systemName = nil
            self.named = nil
            self.data = data
        }
    }

    public let title: LocalizedStringResource
    public let subtitle: LocalizedStringResource?
    public let image: Image?
    public let synonyms: [LocalizedStringResource]

    public init(
        title: LocalizedStringResource,
        subtitle: LocalizedStringResource? = nil,
        image: Image? = nil,
        synonyms: [LocalizedStringResource] = []
    ) {
        self.title = title
        self.subtitle = subtitle
        self.image = image
        self.synonyms = synonyms
    }

    public init(stringLiteral value: String) {
        self.title = LocalizedStringResource(stringLiteral: value)
        self.subtitle = nil
        self.image = nil
        self.synonyms = []
    }
}

public struct IntentDialog: ExpressibleByStringLiteral, ExpressibleByStringInterpolation, Equatable, Hashable, Sendable {
    public let full: LocalizedStringResource
    public let supporting: LocalizedStringResource?

    public init(_ full: LocalizedStringResource, supporting: LocalizedStringResource? = nil) {
        self.full = full
        self.supporting = supporting
    }

    public init(full: LocalizedStringResource, supporting: LocalizedStringResource? = nil) {
        self.full = full
        self.supporting = supporting
    }

    public init(stringLiteral value: String) {
        self.full = LocalizedStringResource(stringLiteral: value)
        self.supporting = nil
    }

    public init(stringInterpolation: DefaultStringInterpolation) {
        let str = String(stringInterpolation: stringInterpolation)
        self.full = LocalizedStringResource(str)
        self.supporting = nil
    }
}

public struct IntentDescription: ExpressibleByStringLiteral, Equatable, Hashable, Sendable {
    public let descriptionText: LocalizedStringResource
    public let categoryName: LocalizedStringResource?
    public let searchKeywords: [LocalizedStringResource]
    public let resultValueName: LocalizedStringResource?

    public init(
        _ descriptionText: LocalizedStringResource,
        categoryName: LocalizedStringResource? = nil,
        searchKeywords: [LocalizedStringResource] = [],
        resultValueName: LocalizedStringResource? = nil
    ) {
        self.descriptionText = descriptionText
        self.categoryName = categoryName
        self.searchKeywords = searchKeywords
        self.resultValueName = resultValueName
    }

    public init(stringLiteral value: String) {
        self.descriptionText = LocalizedStringResource(stringLiteral: value)
        self.categoryName = nil
        self.searchKeywords = []
        self.resultValueName = nil
    }
}

// MARK: - IntentResult Protocols & Containers

public protocol IntentResult {}

public protocol ReturnsValue<Value>: IntentResult {
    associatedtype Value
    var value: Value { get }
}

public protocol ProvidesDialog: IntentResult {
    var dialog: IntentDialog { get }
}

public protocol ShowsSnippetView: IntentResult {
    associatedtype SnippetView: View
    var view: SnippetView { get }
}

public protocol OpensIntent: IntentResult {}

public struct IntentResultContainer<Value, SnippetView: View>: IntentResult, ReturnsValue, ProvidesDialog, ShowsSnippetView {
    public let value: Value
    public let dialog: IntentDialog
    public let view: SnippetView

    public init(value: Value, dialog: IntentDialog = "", view: SnippetView) {
        self.value = value
        self.dialog = dialog
        self.view = view
    }
}

public struct EmptyIntentResult: IntentResult {
    public init() {}
}

public extension IntentResult where Self == EmptyIntentResult {
    static func result() -> EmptyIntentResult {
        EmptyIntentResult()
    }
}

public extension IntentResult {
    static func result<Value>(value: Value) -> IntentResultContainer<Value, EmptyView>
    where Self == IntentResultContainer<Value, EmptyView> {
        IntentResultContainer(value: value, dialog: "", view: EmptyView())
    }

    static func result(dialog: IntentDialog) -> IntentResultContainer<Void, EmptyView>
    where Self == IntentResultContainer<Void, EmptyView> {
        IntentResultContainer(value: (), dialog: dialog, view: EmptyView())
    }

    static func result<Value>(value: Value, dialog: IntentDialog) -> IntentResultContainer<Value, EmptyView>
    where Self == IntentResultContainer<Value, EmptyView> {
        IntentResultContainer(value: value, dialog: dialog, view: EmptyView())
    }

    static func result<V: View>(view: V) -> IntentResultContainer<Void, V>
    where Self == IntentResultContainer<Void, V> {
        IntentResultContainer(value: (), dialog: "", view: view)
    }

    static func result<V: View>(@ViewBuilder view: () -> V) -> IntentResultContainer<Void, V>
    where Self == IntentResultContainer<Void, V> {
        IntentResultContainer(value: (), dialog: "", view: view())
    }

    static func result<V: View>(dialog: IntentDialog, view: V) -> IntentResultContainer<Void, V>
    where Self == IntentResultContainer<Void, V> {
        IntentResultContainer(value: (), dialog: dialog, view: view)
    }

    static func result<V: View>(dialog: IntentDialog, @ViewBuilder view: () -> V) -> IntentResultContainer<Void, V>
    where Self == IntentResultContainer<Void, V> {
        IntentResultContainer(value: (), dialog: dialog, view: view())
    }

    static func result<Value, V: View>(value: Value, dialog: IntentDialog, view: V) -> IntentResultContainer<Value, V>
    where Self == IntentResultContainer<Value, V> {
        IntentResultContainer(value: value, dialog: dialog, view: view)
    }

    static func result<Value, V: View>(value: Value, dialog: IntentDialog, @ViewBuilder view: () -> V) -> IntentResultContainer<Value, V>
    where Self == IntentResultContainer<Value, V> {
        IntentResultContainer(value: value, dialog: dialog, view: view())
    }
}

// MARK: - AppIntent & WidgetConfigurationIntent

public protocol AppIntent {
    associatedtype PerformResult: IntentResult = EmptyIntentResult
    static var title: LocalizedStringResource { get }
    static var description: IntentDescription? { get }
    static var openAppWhenRun: Bool { get }
    static var isDiscoverable: Bool { get }
    init()
    func perform() async throws -> PerformResult
}

public extension AppIntent {
    static var description: IntentDescription? { nil }
    static var openAppWhenRun: Bool { false }
    static var isDiscoverable: Bool { true }

    func result() -> EmptyIntentResult {
        EmptyIntentResult()
    }

    func result<Value>(value: Value) -> IntentResultContainer<Value, EmptyView> {
        IntentResultContainer(value: value, dialog: "", view: EmptyView())
    }

    func result(dialog: IntentDialog) -> IntentResultContainer<Void, EmptyView> {
        IntentResultContainer(value: (), dialog: dialog, view: EmptyView())
    }

    func result<Value>(value: Value, dialog: IntentDialog) -> IntentResultContainer<Value, EmptyView> {
        IntentResultContainer(value: value, dialog: dialog, view: EmptyView())
    }

    func result<V: View>(
        dialog: IntentDialog,
        @ViewBuilder view: () -> V
    ) -> IntentResultContainer<Void, V> {
        IntentResultContainer(value: (), dialog: dialog, view: view())
    }

    func result<Value, V: View>(
        value: Value,
        dialog: IntentDialog,
        @ViewBuilder view: () -> V
    ) -> IntentResultContainer<Value, V> {
        IntentResultContainer(value: value, dialog: dialog, view: view())
    }

    func result<V: View>(@ViewBuilder view: () -> V) -> IntentResultContainer<Void, V> {
        IntentResultContainer(value: (), dialog: "", view: view())
    }
}

public protocol WidgetConfigurationIntent: AppIntent {}

// MARK: - AppEntity, EntityQuery, AppEnum

public protocol EntityQuery: Sendable {
    associatedtype Entity: AppEntity
    init()
    func entities(for identifiers: [Entity.ID]) async throws -> [Entity]
    func suggestedEntities() async throws -> [Entity]
    func defaultResult() async -> Entity?
}

public extension EntityQuery {
    func suggestedEntities() async throws -> [Entity] { [] }
    func defaultResult() async -> Entity? { nil }
}

public protocol EntityStringQuery: EntityQuery {
    func entities(matching string: String) async throws -> [Entity]
}

public protocol AppEntity: Identifiable, Sendable {
    associatedtype DefaultQuery: EntityQuery
    static var typeDisplayRepresentation: TypeDisplayRepresentation { get }
    var displayRepresentation: DisplayRepresentation { get }
    static var defaultQuery: DefaultQuery { get }
}

public extension AppEntity {
    static var defaultQuery: DefaultQuery { DefaultQuery() }
}

public protocol AppEnum: RawRepresentable, CaseIterable, Hashable, Sendable {
    static var typeDisplayRepresentation: TypeDisplayRepresentation { get }
    static var caseDisplayRepresentations: [Self: DisplayRepresentation] { get }
}

// MARK: - @Parameter

@propertyWrapper
public struct Parameter<Value>: @unchecked Sendable {
    private var _storage: Value?
    public var wrappedValue: Value {
        get {
            if let value = _storage {
                return value
            }
            if let optionalType = Value.self as? any _OptionalParameterValue.Type,
               let nilValue = optionalType._nilValue as? Value {
                return nilValue
            }
            fatalError("AppIntents.Parameter<\(Value.self)> accessed before initialization")
        }
        set {
            _storage = newValue
        }
    }
    public var projectedValue: Parameter<Value> { self }
    public let title: LocalizedStringResource
    public let description: IntentDescription?
    public let requestValueDialog: IntentDialog?

    public init(
        title: LocalizedStringResource,
        description: IntentDescription? = nil,
        default defaultValue: Value,
        requestValueDialog: IntentDialog? = nil
    ) {
        self._storage = defaultValue
        self.title = title
        self.description = description
        self.requestValueDialog = requestValueDialog
    }

    public init(
        wrappedValue: Value,
        title: LocalizedStringResource,
        description: IntentDescription? = nil,
        requestValueDialog: IntentDialog? = nil
    ) {
        self._storage = wrappedValue
        self.title = title
        self.description = description
        self.requestValueDialog = requestValueDialog
    }

    public init(
        title: LocalizedStringResource,
        description: IntentDescription? = nil,
        requestValueDialog: IntentDialog? = nil
    ) {
        self._storage = nil
        self.title = title
        self.description = description
        self.requestValueDialog = requestValueDialog
    }
}

private protocol _OptionalParameterValue {
    static var _nilValue: Self { get }
}

extension Optional: _OptionalParameterValue {
    static var _nilValue: Optional<Wrapped> { nil }
}

// MARK: - AppShortcut & AppShortcutsProvider

public struct ApplicationNamePlaceholder: Sendable {
    public init() {}
}

public struct AppShortcutPhrase<Intent: AppIntent>: ExpressibleByStringLiteral, ExpressibleByStringInterpolation, Equatable, Hashable, Sendable {
    public let pattern: String

    public init(_ pattern: String) {
        self.pattern = pattern
    }

    public init(stringLiteral value: String) {
        self.pattern = value
    }

    public init(stringInterpolation: StringInterpolation) {
        self.pattern = stringInterpolation.storage
    }

    public struct StringInterpolation: StringInterpolationProtocol, Sendable {
        fileprivate var storage: String

        public init(literalCapacity: Int, interpolationCount: Int) {
            self.storage = ""
            self.storage.reserveCapacity(literalCapacity + interpolationCount * 12)
        }

        public mutating func appendLiteral(_ literal: String) {
            storage.append(literal)
        }

        public mutating func appendInterpolation(_ token: AppShortcutPhraseToken) {
            _ = token
            storage.append("${applicationName}")
        }

        public mutating func appendInterpolation(_ keyPath: KeyPath<AppShortcutPhraseToken, ApplicationNamePlaceholder>) {
            _ = keyPath
            storage.append("${applicationName}")
        }

        public mutating func appendInterpolation<P>(_ keyPath: KeyPath<Intent, Parameter<P>>) {
            storage.append("${\(String(describing: keyPath))}")
        }

        public mutating func appendInterpolation<T>(_ value: T) {
            storage.append(String(describing: value))
        }
    }
}

public struct AppShortcutPhraseToken: Sendable {
    public static let applicationName = AppShortcutPhraseToken()
    public let applicationName = ApplicationNamePlaceholder()
    public init() {}
}

public struct AppShortcut: Sendable {
    public let intentTypeName: String
    public let phrases: [String]
    public let shortTitle: LocalizedStringResource?
    public let systemImageName: String

    public init<Intent: AppIntent>(
        intent: Intent,
        phrases: [AppShortcutPhrase<Intent>],
        shortTitle: LocalizedStringResource? = nil,
        systemImageName: String = ""
    ) {
        self.intentTypeName = String(describing: Intent.self)
        self.phrases = phrases.map(\.pattern)
        self.shortTitle = shortTitle
        self.systemImageName = systemImageName
    }
}

public enum ShortcutTileColor: String, Equatable, Hashable, Sendable {
    case red, orange, yellow, green, blue, indigo, purple, pink
    case teal, mint, cyan, grayBlue, lime, plum, tangerine, navy, grape
}

@resultBuilder
public struct AppShortcutsBuilder {
    public static func buildBlock(_ components: AppShortcut...) -> [AppShortcut] {
        components
    }
}

public protocol AppShortcutsProvider {
    @AppShortcutsBuilder
    static var appShortcuts: [AppShortcut] { get }
    static var shortcutTileColor: ShortcutTileColor { get }
    static func updateAppShortcutParameters()
}

public extension AppShortcutsProvider {
    static var shortcutTileColor: ShortcutTileColor { .blue }
    static func updateAppShortcutParameters() {}
}

// MARK: - SwiftUI Views (SiriTipView, ShortcutsLink)

public struct SiriTipView: View {
    public let intentTypeName: String

    public init<Intent: AppIntent>(intent: Intent, isVisible: Binding<Bool>? = nil) {
        self.intentTypeName = String(describing: Intent.self)
    }

    public var body: some View {
        EmptyView()
    }
}

public struct ShortcutsLink: View {
    public init() {}

    public var body: some View {
        EmptyView()
    }
}
