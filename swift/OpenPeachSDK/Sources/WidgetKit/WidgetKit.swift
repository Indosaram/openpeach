// Clean-room WidgetKit shim for OpenPeachSDK (host + wasm32).
// Provides Widget, WidgetConfiguration, StaticConfiguration, AppIntentConfiguration,
// TimelineEntry, Timeline, TimelineProvider, AppIntentTimelineProvider,
// TimelineReloadPolicy, WidgetFamily, WidgetCenter, ActivityConfiguration,
// DynamicIsland, and WidgetKit SwiftUI environment/view modifiers.

import ActivityKit
import AppIntents
#if canImport(CoreGraphics)
import CoreGraphics
#endif
import Foundation
import SwiftUI

// MARK: - WidgetFamily & WidgetRenderingMode

public enum WidgetFamily: String, CaseIterable, Equatable, Hashable, Sendable {
    case systemSmall
    case systemMedium
    case systemLarge
    case systemExtraLarge
    case accessoryCircular
    case accessoryRectangular
    case accessoryInline
}

public struct WidgetRenderingMode: Equatable, Hashable, Sendable {
    internal let rawValue: String
    private init(_ rawValue: String) { self.rawValue = rawValue }

    public static let fullColor = WidgetRenderingMode("fullColor")
    public static let accented = WidgetRenderingMode("accented")
    public static let vibrant = WidgetRenderingMode("vibrant")
}

// MARK: - TimelineEntry, Timeline, TimelineReloadPolicy, TimelineProvider

public struct TimelineEntryRelevance: Equatable, Hashable, Sendable {
    public let score: Float
    public let duration: TimeInterval

    public init(score: Float, duration: TimeInterval = 0) {
        self.score = score
        self.duration = duration
    }
}

public protocol TimelineEntry {
    var date: Date { get }
    var relevance: TimelineEntryRelevance? { get }
}

public extension TimelineEntry {
    var relevance: TimelineEntryRelevance? { nil }
}

public struct TimelineReloadPolicy: Equatable, Hashable, Sendable {
    internal enum Kind: Equatable, Hashable, Sendable {
        case atEnd
        case after(Date)
        case never
    }

    internal let kind: Kind
    private init(kind: Kind) { self.kind = kind }

    public static let atEnd = TimelineReloadPolicy(kind: .atEnd)
    public static let never = TimelineReloadPolicy(kind: .never)

    public static func after(_ date: Date) -> TimelineReloadPolicy {
        TimelineReloadPolicy(kind: .after(date))
    }
}

public struct Timeline<EntryType: TimelineEntry> {
    public let entries: [EntryType]
    public let policy: TimelineReloadPolicy

    public init(entries: [EntryType], policy: TimelineReloadPolicy) {
        self.entries = entries
        self.policy = policy
    }
}

public struct TimelineProviderContext: Sendable {
    public let family: WidgetFamily
    public let isPreview: Bool
    public let displaySize: CGSize

    public init(
        family: WidgetFamily = .systemMedium,
        isPreview: Bool = false,
        displaySize: CGSize = CGSize(width: 320, height: 158)
    ) {
        self.family = family
        self.isPreview = isPreview
        self.displaySize = displaySize
    }
}

public protocol TimelineProvider {
    associatedtype Entry: TimelineEntry
    typealias Context = TimelineProviderContext

    func placeholder(in context: Context) -> Entry
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void)
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void)
}

public protocol AppIntentTimelineProvider {
    associatedtype Entry: TimelineEntry
    associatedtype Intent: WidgetConfigurationIntent
    typealias Context = TimelineProviderContext

    func placeholder(in context: Context) -> Entry
    func snapshot(for configuration: Intent, in context: Context) async -> Entry
    func timeline(for configuration: Intent, in context: Context) async -> Timeline<Entry>
}

// MARK: - WidgetConfiguration & Concrete Configurations

public protocol WidgetConfiguration {}

public struct EmptyWidgetConfiguration: WidgetConfiguration {
    public init() {}
}

public struct ModifiedWidgetConfiguration<Base: WidgetConfiguration>: WidgetConfiguration {
    public let base: Base
    public let displayName: String?
    public let descriptionText: String?
    public let families: [WidgetFamily]?

    public init(
        base: Base,
        displayName: String? = nil,
        descriptionText: String? = nil,
        families: [WidgetFamily]? = nil
    ) {
        self.base = base
        self.displayName = displayName
        self.descriptionText = descriptionText
        self.families = families
    }
}

public extension WidgetConfiguration {
    func configurationDisplayName(_ displayName: String) -> ModifiedWidgetConfiguration<Self> {
        ModifiedWidgetConfiguration(base: self, displayName: displayName)
    }

    func description(_ description: String) -> ModifiedWidgetConfiguration<Self> {
        ModifiedWidgetConfiguration(base: self, descriptionText: description)
    }

    func supportedFamilies(_ families: [WidgetFamily]) -> ModifiedWidgetConfiguration<Self> {
        ModifiedWidgetConfiguration(base: self, families: families)
    }

    func contentMarginsDisabled() -> Self {
        self
    }

    func containerBackgroundRemovable(_ isRemovable: Bool) -> Self {
        self
    }
}

private struct _WidgetUncheckedSendableBox<Value>: @unchecked Sendable {
    let value: Value
}

public struct StaticConfiguration<Content: View>: WidgetConfiguration {
    public let kind: String
    private let renderEntry: @MainActor () -> Content

    public init<Provider: TimelineProvider>(
        kind: String,
        provider: Provider,
        @ViewBuilder content: @escaping @MainActor (Provider.Entry) -> Content
    ) {
        self.kind = kind
        let boxed = _WidgetUncheckedSendableBox(value: provider)
        self.renderEntry = {
            let entry = boxed.value.placeholder(in: TimelineProviderContext())
            return content(entry)
        }
    }

    @MainActor
    public func makePlaceholderView() -> Content {
        renderEntry()
    }
}

public struct AppIntentConfiguration<Content: View>: WidgetConfiguration {
    public let kind: String
    private let renderEntry: @MainActor () -> Content

    public init<Provider: AppIntentTimelineProvider>(
        kind: String,
        intent: Provider.Intent.Type,
        provider: Provider,
        @ViewBuilder content: @escaping @MainActor (Provider.Entry) -> Content
    ) {
        self.kind = kind
        let boxed = _WidgetUncheckedSendableBox(value: provider)
        self.renderEntry = {
            let entry = boxed.value.placeholder(in: TimelineProviderContext())
            return content(entry)
        }
    }

    public init<Provider: AppIntentTimelineProvider>(
        kind: String,
        provider: Provider,
        @ViewBuilder content: @escaping @MainActor (Provider.Entry) -> Content
    ) {
        self.kind = kind
        let boxed = _WidgetUncheckedSendableBox(value: provider)
        self.renderEntry = {
            let entry = boxed.value.placeholder(in: TimelineProviderContext())
            return content(entry)
        }
    }

    @MainActor
    public func makePlaceholderView() -> Content {
        renderEntry()
    }
}

// MARK: - Widget & WidgetBundle

public protocol Widget {
    associatedtype Body: WidgetConfiguration
    var body: Body { get }
    init()
}

public protocol WidgetBundle {
    associatedtype Body: Widget
    @WidgetBundleBuilder var body: Body { get }
    init()
}

public extension WidgetBundle {
    static func main() {
        _ = Self()
    }
}

public struct EmptyWidget: Widget {
    public var body: EmptyWidgetConfiguration { EmptyWidgetConfiguration() }
    public init() {}
}

@resultBuilder
public struct WidgetBundleBuilder {
    public static func buildBlock<W: Widget>(_ widget: W) -> W {
        widget
    }

    public static func buildBlock<W0: Widget, W1: Widget>(_ w0: W0, _ w1: W1) -> EmptyWidget {
        EmptyWidget()
    }

    public static func buildBlock<W0: Widget, W1: Widget, W2: Widget>(_ w0: W0, _ w1: W1, _ w2: W2) -> EmptyWidget {
        EmptyWidget()
    }

    public static func buildBlock<W0: Widget, W1: Widget, W2: Widget, W3: Widget>(
        _ w0: W0, _ w1: W1, _ w2: W2, _ w3: W3
    ) -> EmptyWidget {
        EmptyWidget()
    }

    public static func buildBlock<W0: Widget, W1: Widget, W2: Widget, W3: Widget, W4: Widget>(
        _ w0: W0, _ w1: W1, _ w2: W2, _ w3: W3, _ w4: W4
    ) -> EmptyWidget {
        EmptyWidget()
    }

    public static func buildBlock<W0: Widget, W1: Widget, W2: Widget, W3: Widget, W4: Widget, W5: Widget>(
        _ w0: W0, _ w1: W1, _ w2: W2, _ w3: W3, _ w4: W4, _ w5: W5
    ) -> EmptyWidget {
        EmptyWidget()
    }
}

// MARK: - ActivityConfiguration & DynamicIsland

public struct ActivityViewContext<Attributes: ActivityAttributes> {
    public let attributes: Attributes
    public let state: Attributes.ContentState
    public let activityID: String
    public let isStale: Bool

    public init(
        attributes: Attributes,
        state: Attributes.ContentState,
        activityID: String = UUID().uuidString,
        isStale: Bool = false
    ) {
        self.attributes = attributes
        self.state = state
        self.activityID = activityID
        self.isStale = isStale
    }
}

public enum DynamicIslandExpandedRegionPosition: Equatable, Hashable, Sendable {
    case leading
    case trailing
    case center
    case bottom
}

public struct DynamicIslandExpandedRegion<Content: View>: View {
    public let position: DynamicIslandExpandedRegionPosition
    public let priority: Double
    private let content: Content

    public init(
        _ position: DynamicIslandExpandedRegionPosition,
        priority: Double = 0,
        @ViewBuilder content: () -> Content
    ) {
        self.position = position
        self.priority = priority
        self.content = content()
    }

    public var body: some View {
        content
    }
}

@MainActor @preconcurrency
@resultBuilder
public struct DynamicIslandExpandedContentBuilder {
    public static func buildBlock<Content: View>(_ content: Content) -> Content {
        content
    }

    public static func buildBlock<C0: View, C1: View>(_ c0: C0, _ c1: C1) -> some View {
        VStack {
            c0
            c1
        }
    }

    public static func buildBlock<C0: View, C1: View, C2: View>(_ c0: C0, _ c1: C1, _ c2: C2) -> some View {
        VStack {
            c0
            c1
            c2
        }
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View>(
        _ c0: C0,
        _ c1: C1,
        _ c2: C2,
        _ c3: C3
    ) -> some View {
        VStack {
            c0
            c1
            c2
            c3
        }
    }
}

public struct DynamicIsland: Sendable {
    @MainActor @preconcurrency
    public init<Expanded: View, CompactLeading: View, CompactTrailing: View, Minimal: View>(
        @DynamicIslandExpandedContentBuilder expanded: () -> Expanded,
        @ViewBuilder compactLeading: () -> CompactLeading,
        @ViewBuilder compactTrailing: () -> CompactTrailing,
        @ViewBuilder minimal: () -> Minimal
    ) {
        _ = expanded()
        _ = compactLeading()
        _ = compactTrailing()
        _ = minimal()
    }

    public func keylineTint(_ color: Color?) -> DynamicIsland { self }
    public func widgetURL(_ url: URL?) -> DynamicIsland { self }
    public func contentMargins(_ edges: Edge.Set = .all, _ length: CGFloat? = nil, for placement: DynamicIslandPlacement = .all) -> DynamicIsland { self }
}

public enum DynamicIslandPlacement: Sendable {
    case all
    case expanded
    case compactLeading
    case compactTrailing
    case minimal
}

public enum DynamicIslandPreviewKind: Sendable {
    case compact
    case minimal
    case expanded
}

public enum ContentPreviewKind: Sendable {
    case content
    case dynamicIsland(DynamicIslandPreviewKind)
}

public struct WidgetPreviewContext: Sendable {
    public let family: WidgetFamily
    public init(family: WidgetFamily) {
        self.family = family
    }
}

public struct ActivityPreviewContext: View, Sendable {
    public typealias Body = EmptyView
    public init() {}
    public var body: EmptyView { EmptyView() }
}

public extension ActivityAttributes {
    @MainActor @preconcurrency
    func previewContext(_ state: ContentState, viewKind: ContentPreviewKind) -> ActivityPreviewContext {
        _ = (state, viewKind)
        return ActivityPreviewContext()
    }
}

public extension View {
    func previewContext(_ context: WidgetPreviewContext) -> Self {
        _ = context
        return self
    }

    func previewContext(_ context: ActivityPreviewContext) -> Self {
        _ = context
        return self
    }

    func dynamicIsland(verticalPlacement: DynamicIslandExpandedVerticalPlacement) -> Self {
        _ = verticalPlacement
        return self
    }

    func activityBackgroundTint(_ color: Color?) -> Self {
        _ = color
        return self
    }

    func activitySystemActionForegroundColor(_ color: Color?) -> Self {
        _ = color
        return self
    }
}

public enum DynamicIslandExpandedVerticalPlacement: Sendable {
    case belowIfTooWide
    case above
}

public struct ActivityConfiguration<Attributes: ActivityAttributes>: WidgetConfiguration {
    public init<Content: View>(
        for attributesType: Attributes.Type,
        @ViewBuilder content: @escaping @MainActor (ActivityViewContext<Attributes>) -> Content,
        dynamicIsland: @escaping @MainActor (ActivityViewContext<Attributes>) -> DynamicIsland
    ) {
        _ = attributesType
        _ = content
        _ = dynamicIsland
    }

    public func activityBackgroundTint(_ color: Color?) -> Self { self }
    public func activitySystemActionForegroundColor(_ color: Color?) -> Self { self }
}

// MARK: - WidgetCenter & WidgetInfo

public struct WidgetInfo: Equatable, Hashable, Sendable {
    public let family: WidgetFamily
    public let kind: String

    public init(family: WidgetFamily, kind: String) {
        self.family = family
        self.kind = kind
    }
}

public final class WidgetCenter: @unchecked Sendable {
    public static let shared = WidgetCenter()

    private let lock = NSLock()
    private var reloadedKinds: [String] = []
    private var reloadedAllCount: Int = 0

    private init() {}

    public func reloadAllTimelines() {
        lock.lock()
        reloadedAllCount += 1
        lock.unlock()
    }

    public func reloadTimelines(ofKind kind: String) {
        lock.lock()
        reloadedKinds.append(kind)
        lock.unlock()
    }

    public func getCurrentConfigurations(_ completion: @escaping (Result<[WidgetInfo], Error>) -> Void) {
        completion(.success([]))
    }

    public var _reloadedAllCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return reloadedAllCount
    }

    public var _reloadedKinds: [String] {
        lock.lock()
        defer { lock.unlock() }
        return reloadedKinds
    }

    public func _resetCounters() {
        lock.lock()
        reloadedKinds.removeAll()
        reloadedAllCount = 0
        lock.unlock()
    }
}

// MARK: - SwiftUI Environment & View Extensions

private struct WidgetFamilyKey: EnvironmentKey {
    static let defaultValue: WidgetFamily = .systemMedium
}

private struct WidgetRenderingModeKey: EnvironmentKey {
    static let defaultValue: WidgetRenderingMode = .fullColor
}

private struct ShowsWidgetContainerBackgroundKey: EnvironmentKey {
    static let defaultValue: Bool = true
}

public extension EnvironmentValues {
    var widgetFamily: WidgetFamily {
        get { self[WidgetFamilyKey.self] }
        set { self[WidgetFamilyKey.self] = newValue }
    }

    var widgetRenderingMode: WidgetRenderingMode {
        get { self[WidgetRenderingModeKey.self] }
        set { self[WidgetRenderingModeKey.self] = newValue }
    }

    var showsWidgetContainerBackground: Bool {
        get { self[ShowsWidgetContainerBackgroundKey.self] }
        set { self[ShowsWidgetContainerBackgroundKey.self] = newValue }
    }
}

public enum ContainerBackgroundPlacement: Sendable {
    case widget
}

public extension View {
    func widgetURL(_ url: URL?) -> some View {
        self
    }

    func widgetAccentable(_ accentable: Bool = true) -> some View {
        self
    }

    func containerBackground<V: View>(
        for placement: ContainerBackgroundPlacement,
        alignment: Alignment = .center,
        @ViewBuilder content: () -> V
    ) -> some View {
        self
    }

    func containerBackground(
        _ style: Color,
        for placement: ContainerBackgroundPlacement
    ) -> some View {
        self
    }
}
