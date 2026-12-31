import CoreGraphics
import Foundation
import UIKit

// MARK: - ProposedViewSize & Custom Layout Protocol

public struct _OpenPeachProposedViewSize: Equatable, Hashable, Sendable {
    public var width: CGFloat?
    public var height: CGFloat?

    public static let zero = _OpenPeachProposedViewSize(width: 0, height: 0)
    public static let unspecified = _OpenPeachProposedViewSize(width: nil, height: nil)
    public static let infinity = _OpenPeachProposedViewSize(width: .infinity, height: .infinity)

    public init(width: CGFloat?, height: CGFloat?) {
        self.width = width
        self.height = height
    }

    public init(_ size: CGSize) {
        self.width = size.width
        self.height = size.height
    }

    public func replacingUnspecifiedDimensions(by size: CGSize = CGSize(width: 10, height: 10)) -> CGSize {
        CGSize(width: width ?? size.width, height: height ?? size.height)
    }
}

public typealias ProposedViewSize = _OpenPeachProposedViewSize

public protocol LayoutValueKey {
    associatedtype Value
    static var defaultValue: Self.Value { get }
}

public struct ViewSpacing: Equatable, Hashable, Sendable {
    internal var top: CGFloat
    internal var leading: CGFloat
    internal var bottom: CGFloat
    internal var trailing: CGFloat

    public static let zero = ViewSpacing(top: 0, leading: 0, bottom: 0, trailing: 0)

    public init() {
        self.top = 8
        self.leading = 8
        self.bottom = 8
        self.trailing = 8
    }

    internal init(top: CGFloat, leading: CGFloat, bottom: CGFloat, trailing: CGFloat) {
        self.top = top
        self.leading = leading
        self.bottom = bottom
        self.trailing = trailing
    }

    public mutating func formUnion(_ other: ViewSpacing, edges: Edge.Set = .all) {
        if edges.contains(.top) { top = max(top, other.top) }
        if edges.contains(.leading) { leading = max(leading, other.leading) }
        if edges.contains(.bottom) { bottom = max(bottom, other.bottom) }
        if edges.contains(.trailing) { trailing = max(trailing, other.trailing) }
    }

    public func distance(to next: ViewSpacing, along axis: Axis) -> CGFloat {
        switch axis {
        case .horizontal:
            return max(trailing, next.leading)
        case .vertical:
            return max(bottom, next.top)
        }
    }
}

public struct ViewDimensions: Equatable, Sendable {
    public let width: CGFloat
    public let height: CGFloat
    internal var guides = _AlignmentGuides()

    public init(width: CGFloat, height: CGFloat) {
        self.width = width
        self.height = height
    }

    /// The position a view set for the guide itself, or nil if it has the guide's default.
    public subscript(explicit guide: HorizontalAlignment) -> CGFloat? { guides.horizontal[guide] }
    public subscript(explicit guide: VerticalAlignment) -> CGFloat? { guides.vertical[guide] }

    public subscript(guide: HorizontalAlignment) -> CGFloat {
        if let explicit = guides.horizontal[guide] { return explicit }
        switch guide {
        case .leading: return 0
        case .center: return width / 2
        case .trailing: return width
        }
    }

    public subscript(guide: VerticalAlignment) -> CGFloat {
        if let explicit = guides.vertical[guide] { return explicit }
        switch guide {
        case .top: return 0
        case .center: return height / 2
        case .bottom, .firstTextBaseline, .lastTextBaseline: return height
        }
    }
}

private enum _ProposalDimensionKey: Hashable {
    case unspecified
    case nan
    case value(CGFloat)

    init(_ raw: CGFloat?) {
        guard let raw else {
            self = .unspecified
            return
        }
        if raw.isNaN {
            self = .nan
        } else if raw == 0 {
            self = .value(0)
        } else {
            self = .value(raw)
        }
    }
}

private struct _ProposalCacheKey: Hashable {
    let width: _ProposalDimensionKey
    let height: _ProposalDimensionKey

    init(_ proposal: ProposedViewSize) {
        self.width = _ProposalDimensionKey(proposal.width)
        self.height = _ProposalDimensionKey(proposal.height)
    }
}

@MainActor
internal final class _LayoutSizingPass {
    var didSkipPlacement: Bool = false
}

@MainActor
internal final class _LayoutSubviewProxy {
    private struct _CachedEntry {
        let node: _RenderedNode
        let wasMeasuring: Bool
        let didSkipPlacement: Bool
        let preferenceSink: _PreferenceRenderSink?
    }

    @MainActor private static var sizingPassPool: [_LayoutSizingPass] = []
    @MainActor private static var preferenceSinkPool: [_PreferenceRenderSink] = []

    let index: Int
    private var _priority: Double = 0
    private var _spacing: ViewSpacing = ViewSpacing()
    private var _layoutValues: [ObjectIdentifier: Any] = [:]
    private var hasMetadata: Bool = false

    private let renderForProposal: @MainActor (ProposedViewSize, _LayoutSizingPass?, _PreferenceRenderSink?) -> _RenderedNode
    private let stateStore: _OpenPeachStateStore?
    private let capturesPreferences: Bool

    /// What the modifiers around the child do each time it is drawn.
    var beforeRender: [@MainActor () -> Void] = []
    private var didRunBeforeRender: Bool = false

    // Fast single-slot inline cache; spills to overflowCache only on a 2nd distinct proposal.
    private var singleKey: _ProposalCacheKey?
    private var singleEntry: _CachedEntry?
    private var overflowCache: [_ProposalCacheKey: _CachedEntry]?
    private var lastNode: _RenderedNode?
    private var lastKey: _ProposalCacheKey?
    internal private(set) var lastPreferenceSink: _PreferenceRenderSink?
    internal private(set) var wasPlaced: Bool = false
    internal private(set) var placedFrame: CGRect = .zero

    init(
        index: Int,
        stateStore: _OpenPeachStateStore? = nil,
        capturesPreferences: Bool = false,
        renderForProposal: @escaping @MainActor (ProposedViewSize, _LayoutSizingPass?, _PreferenceRenderSink?) -> _RenderedNode
    ) {
        self.index = index
        self.stateStore = stateStore
        self.capturesPreferences = capturesPreferences
        self.renderForProposal = renderForProposal
    }

    private var isMeasuringNow: Bool {
        stateStore?.isMeasuring ?? false
    }

    private func lookupCache(_ key: _ProposalCacheKey) -> _CachedEntry? {
        if let sk = singleKey, sk == key {
            return singleEntry
        }
        return overflowCache?[key]
    }

    private static func isExistingBetter(_ existing: _CachedEntry, than candidate: _CachedEntry) -> Bool {
        (!existing.wasMeasuring && candidate.wasMeasuring)
            || (!existing.wasMeasuring && !existing.didSkipPlacement && candidate.didSkipPlacement)
    }

    private func storeCache(_ key: _ProposalCacheKey, entry: _CachedEntry) {
        if let sk = singleKey {
            if sk == key {
                if let existing = singleEntry, Self.isExistingBetter(existing, than: entry) {
                    return
                }
                singleEntry = entry
                return
            }
            var overflow = overflowCache ?? [:]
            if let existing = overflow[key], Self.isExistingBetter(existing, than: entry) {
                return
            }
            overflow[key] = entry
            overflowCache = overflow
        } else {
            singleKey = key
            singleEntry = entry
        }
    }

    private func ensureMetadata() {
        guard !hasMetadata else { return }
        _ = sizeThatFits(.unspecified)
    }

    var priority: Double {
        ensureMetadata()
        return _priority
    }

    var spacing: ViewSpacing {
        ensureMetadata()
        return _spacing
    }

    var layoutValues: [ObjectIdentifier: Any] {
        ensureMetadata()
        return _layoutValues
    }

    var liveView: UIView {
        if let node = lastNode {
            return node.view
        }
        return executeRender(.unspecified, sizingOnly: false).node.view
    }

    private static func sanitizeSize(_ size: CGSize) -> CGSize {
        let w = size.width.isFinite ? max(0, size.width) : 0
        let h = size.height.isFinite ? max(0, size.height) : 0
        return CGSize(width: w, height: h)
    }

    private func executeRender(_ proposal: ProposedViewSize, sizingOnly: Bool) -> _CachedEntry {
        let measuringNow = isMeasuringNow
        if !measuringNow {
            if !didRunBeforeRender {
                for action in beforeRender { action() }
                didRunBeforeRender = true
            }
        } else {
            for action in beforeRender { action() }
        }
        let sizingPass: _LayoutSizingPass?
        if sizingOnly {
            let pass = Self.sizingPassPool.popLast() ?? _LayoutSizingPass()
            pass.didSkipPlacement = false
            sizingPass = pass
        } else {
            sizingPass = nil
        }
        defer {
            if let sizingPass {
                sizingPass.didSkipPlacement = false
                if Self.sizingPassPool.count < 64 {
                    Self.sizingPassPool.append(sizingPass)
                }
            }
        }

        let borrowSink: _PreferenceRenderSink?
        if capturesPreferences && !measuringNow {
            borrowSink = Self.preferenceSinkPool.popLast() ?? _PreferenceRenderSink()
        } else {
            borrowSink = nil
        }

        let node = renderForProposal(proposal, sizingPass, borrowSink)
        let key = _ProposalCacheKey(proposal)
        let skippedPlacement = sizingPass?.didSkipPlacement ?? false

        let retainedSink: _PreferenceRenderSink?
        if let borrowSink {
            if borrowSink.entries.isEmpty {
                if Self.preferenceSinkPool.count < 64 {
                    Self.preferenceSinkPool.append(borrowSink)
                }
                retainedSink = nil
            } else {
                retainedSink = borrowSink
            }
        } else {
            retainedSink = nil
        }

        _priority = node.layoutPriority
        _spacing = node.viewSpacing
        _layoutValues = node.layoutValues
        hasMetadata = true

        let entry = _CachedEntry(
            node: node,
            wasMeasuring: measuringNow,
            didSkipPlacement: skippedPlacement,
            preferenceSink: retainedSink
        )
        storeCache(key, entry: entry)
        lastNode = node
        lastKey = key
        lastPreferenceSink = retainedSink
        return entry
    }

    func renderNode(_ proposal: ProposedViewSize) -> _RenderedNode {
        let key = _ProposalCacheKey(proposal)
        let measuringNow = isMeasuringNow
        if let cached = lookupCache(key),
           lastKey == key,
           (measuringNow || !cached.wasMeasuring),
           (measuringNow || !cached.didSkipPlacement)
        {
            lastPreferenceSink = cached.preferenceSink
            return cached.node
        }
        return executeRender(proposal, sizingOnly: measuringNow).node
    }

    func sizeThatFits(_ proposal: ProposedViewSize) -> CGSize {
        let key = _ProposalCacheKey(proposal)
        let measuringNow = isMeasuringNow
        if let cached = lookupCache(key), (measuringNow || !cached.wasMeasuring) {
            return Self.sanitizeSize(cached.node.size)
        }
        let entry = executeRender(proposal, sizingOnly: true)
        return Self.sanitizeSize(entry.node.size)
    }

    func renderNode(for proposal: ProposedViewSize) -> _RenderedNode {
        renderNode(proposal)
    }

    func place(at position: CGPoint, anchor: UnitPoint, proposal: ProposedViewSize) {
        let key = _ProposalCacheKey(proposal)
        let measuringNow = isMeasuringNow
        let node: _RenderedNode
        if let cached = lookupCache(key),
           lastKey == key,
           (measuringNow || !cached.wasMeasuring),
           !cached.didSkipPlacement
        {
            node = cached.node
            lastPreferenceSink = cached.preferenceSink
        } else {
            node = executeRender(proposal, sizingOnly: false).node
        }
        let size = Self.sanitizeSize(node.size)
        let px = position.x.isFinite ? position.x : 0
        let py = position.y.isFinite ? position.y : 0
        let ax = anchor.x.isFinite ? anchor.x : 0
        let ay = anchor.y.isFinite ? anchor.y : 0
        let origin = CGPoint(x: px - size.width * ax, y: py - size.height * ay)
        let frame = CGRect(origin: origin, size: size)
        placedFrame = frame
        wasPlaced = true
        _setFrameIfChanged(node.view, to: frame)
    }
}

public struct LayoutSubview: Equatable, @unchecked Sendable {
    private let staticPriority: Double
    private let staticSpacing: ViewSpacing
    private let intrinsicSize: CGSize
    internal let _proxy: _LayoutSubviewProxy?
    internal let _index: Int

    public var priority: Double {
        if let proxy = _proxy {
            return MainActor.assumeIsolated { proxy.priority }
        }
        return staticPriority
    }

    public var spacing: ViewSpacing {
        if let proxy = _proxy {
            return MainActor.assumeIsolated { proxy.spacing }
        }
        return staticSpacing
    }

    public init(
        intrinsicSize: CGSize = CGSize(width: 44, height: 44),
        priority: Double = 0,
        spacing: ViewSpacing = ViewSpacing()
    ) {
        self.intrinsicSize = intrinsicSize
        self.staticPriority = priority
        self.staticSpacing = spacing
        self._proxy = nil
        self._index = -1
    }

    @MainActor
    internal init(proxy: _LayoutSubviewProxy) {
        self.intrinsicSize = .zero
        self.staticPriority = 0
        self.staticSpacing = ViewSpacing()
        self._proxy = proxy
        self._index = proxy.index
    }

    public static func == (lhs: LayoutSubview, rhs: LayoutSubview) -> Bool {
        if let lp = lhs._proxy, let rp = rhs._proxy {
            return lp === rp
        }
        return lhs._proxy == nil && rhs._proxy == nil
            && lhs.intrinsicSize == rhs.intrinsicSize
            && lhs.staticPriority == rhs.staticPriority
            && lhs.staticSpacing == rhs.staticSpacing
    }

    public func sizeThatFits(_ proposal: ProposedViewSize) -> CGSize {
        if let proxy = _proxy {
            return MainActor.assumeIsolated {
                proxy.sizeThatFits(proposal)
            }
        }
        let rawW = proposal.width ?? intrinsicSize.width
        let rawH = proposal.height ?? intrinsicSize.height
        return CGSize(
            width: rawW.isFinite ? max(0, rawW) : intrinsicSize.width,
            height: rawH.isFinite ? max(0, rawH) : intrinsicSize.height
        )
    }

    public func dimensions(in proposal: ProposedViewSize) -> ViewDimensions {
        let size = sizeThatFits(proposal)
        return ViewDimensions(width: size.width, height: size.height)
    }

    public func place(
        at position: CGPoint,
        anchor: UnitPoint = .topLeading,
        proposal: ProposedViewSize
    ) {
        if let proxy = _proxy {
            MainActor.assumeIsolated {
                proxy.place(at: position, anchor: anchor, proposal: proposal)
            }
        }
    }

    private struct _UncheckedLayoutValueBox<Value>: @unchecked Sendable {
        let value: Value
    }

    public subscript<K: LayoutValueKey>(key: K.Type) -> K.Value {
        if let proxy = _proxy {
            return MainActor.assumeIsolated {
                _UncheckedLayoutValueBox(
                    value: (proxy.layoutValues[ObjectIdentifier(K.self)] as? K.Value) ?? K.defaultValue
                )
            }.value
        }
        return K.defaultValue
    }
}

public struct _LayoutPriorityView<Content: View>: View {
    public let content: Content
    public let priority: Double

    public init(content: Content, priority: Double) {
        self.content = content
        self.priority = priority
    }

    public var body: some View { content }
}

public struct _LayoutValueView<Content: View, Key: LayoutValueKey>: View {
    public let content: Content
    public let value: Key.Value

    public init(content: Content, value: Key.Value) {
        self.content = content
        self.value = value
    }

    public var body: some View { content }
}

public extension View {
    func layoutValue<K: LayoutValueKey>(key: K.Type, value: K.Value) -> _LayoutValueView<Self, K> {
        _LayoutValueView(content: self, value: value)
    }
}

public struct LayoutSubviews: RandomAccessCollection, Equatable, Sendable {
    private let elements: [LayoutSubview]

    public init(_ elements: [LayoutSubview] = []) {
        self.elements = elements
    }

    public var startIndex: Int { elements.startIndex }
    public var endIndex: Int { elements.endIndex }

    public subscript(index: Int) -> LayoutSubview {
        elements[index]
    }
}

public protocol _OpenPeachLayout {
    associatedtype Cache = Void
    typealias Subviews = LayoutSubviews

    func makeCache(subviews: Self.Subviews) -> Self.Cache
    func updateCache(_ cache: inout Self.Cache, subviews: Self.Subviews)
    func sizeThatFits(proposal: ProposedViewSize, subviews: Self.Subviews, cache: inout Self.Cache) -> CGSize
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Self.Subviews, cache: inout Self.Cache)
}

public typealias Layout = _OpenPeachLayout

public extension _OpenPeachLayout where Cache == Void {
    func makeCache(subviews: Self.Subviews) -> Void {
        _ = subviews
    }
}

public extension _OpenPeachLayout {
    func updateCache(_ cache: inout Self.Cache, subviews: Self.Subviews) {
        _ = subviews
        cache = makeCache(subviews: subviews)
    }

    @MainActor @preconcurrency
    func callAsFunction<V: View>(@ViewBuilder _ content: () -> V) -> _LayoutContainerView<Self, V> {
        _LayoutContainerView(layout: self, content: content())
    }
}

public struct _LayoutContainerView<L: Layout, Content: View>: View {
    public let layout: L
    public let content: Content

    public init(layout: L, content: Content) {
        self.layout = layout
        self.content = content
    }

    public var body: some View {
        ZStack {
            content
        }
    }
}

// MARK: - Grid & GridRow

public struct _OpenPeachGrid<Content: View>: View {
    public let alignment: Alignment
    public let horizontalSpacing: CGFloat?
    public let verticalSpacing: CGFloat?
    public let content: Content

    public init(
        alignment: Alignment = .center,
        horizontalSpacing: CGFloat? = nil,
        verticalSpacing: CGFloat? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.alignment = alignment
        self.horizontalSpacing = horizontalSpacing
        self.verticalSpacing = verticalSpacing
        self.content = content()
    }

    public var body: some View {
        VStack(alignment: alignment.horizontal, spacing: verticalSpacing) {
            content
        }
    }
}

public typealias Grid<Content: View> = _OpenPeachGrid<Content>

public struct _OpenPeachGridRow<Content: View>: View {
    public let alignment: VerticalAlignment?
    public let content: Content

    public init(alignment: VerticalAlignment? = nil, @ViewBuilder content: () -> Content) {
        self.alignment = alignment
        self.content = content()
    }

    public var body: some View {
        HStack(alignment: alignment ?? .center) {
            content
        }
    }
}

public typealias GridRow<Content: View> = _OpenPeachGridRow<Content>

public extension View {
    func gridCellColumns(_ count: Int) -> Self {
        _ = count
        return self
    }

    func gridCellAnchor(_ anchor: UnitPoint) -> Self {
        _ = anchor
        return self
    }

    func gridColumnAlignment(_ guide: HorizontalAlignment) -> Self {
        _ = guide
        return self
    }

    func gridCellUnsizedAxes(_ axes: Axis.Set) -> Self {
        _ = axes
        return self
    }
}

// MARK: - NavigationSplitView

public enum NavigationSplitViewVisibility: Equatable, Hashable, Sendable {
    case automatic
    case all
    case doubleColumn
    case detailOnly
}

public enum NavigationSplitViewColumn: Equatable, Hashable, Sendable {
    case sidebar
    case content
    case detail
}

public protocol NavigationSplitViewStyle: Sendable {}

public struct AutomaticNavigationSplitViewStyle: NavigationSplitViewStyle {
    public init() {}
}

public struct BalancedNavigationSplitViewStyle: NavigationSplitViewStyle {
    public init() {}
}

public struct ProminentDetailNavigationSplitViewStyle: NavigationSplitViewStyle {
    public init() {}
}

public extension NavigationSplitViewStyle where Self == AutomaticNavigationSplitViewStyle {
    static var automatic: AutomaticNavigationSplitViewStyle { AutomaticNavigationSplitViewStyle() }
}

public extension NavigationSplitViewStyle where Self == BalancedNavigationSplitViewStyle {
    static var balanced: BalancedNavigationSplitViewStyle { BalancedNavigationSplitViewStyle() }
}

public extension NavigationSplitViewStyle where Self == ProminentDetailNavigationSplitViewStyle {
    static var prominentDetail: ProminentDetailNavigationSplitViewStyle { ProminentDetailNavigationSplitViewStyle() }
}

public struct _OpenPeachNavigationSplitView<Sidebar: View, Content: View, Detail: View>: View {
    public let sidebar: Sidebar
    public let content: Content
    public let detail: Detail
    internal let preferredCompactColumn: Binding<NavigationSplitViewColumn>?

    public init(
        @ViewBuilder sidebar: () -> Sidebar,
        @ViewBuilder content: () -> Content,
        @ViewBuilder detail: () -> Detail
    ) {
        self.sidebar = sidebar()
        self.content = content()
        self.detail = detail()
        self.preferredCompactColumn = nil
    }

    public init(
        columnVisibility: Binding<NavigationSplitViewVisibility>,
        @ViewBuilder sidebar: () -> Sidebar,
        @ViewBuilder content: () -> Content,
        @ViewBuilder detail: () -> Detail
    ) {
        _ = columnVisibility
        self.sidebar = sidebar()
        self.content = content()
        self.detail = detail()
        self.preferredCompactColumn = nil
    }

    public init(
        columnVisibility: Binding<NavigationSplitViewVisibility>,
        preferredCompactColumn: Binding<NavigationSplitViewColumn>,
        @ViewBuilder sidebar: () -> Sidebar,
        @ViewBuilder content: () -> Content,
        @ViewBuilder detail: () -> Detail
    ) {
        _ = columnVisibility
        self.preferredCompactColumn = preferredCompactColumn
        self.sidebar = sidebar()
        self.content = content()
        self.detail = detail()
    }

    @ViewBuilder
    public var body: some View {
        if UIScreen.main.bounds.width < 600 {
            NavigationStack {
                sidebar
            }
        } else {
            NavigationStack {
                HStack(alignment: .top, spacing: 0) {
                    sidebar
                    content
                    detail
                }
            }
        }
    }
}

public typealias NavigationSplitView<Sidebar: View, Content: View, Detail: View> = _OpenPeachNavigationSplitView<Sidebar, Content, Detail>

public extension _OpenPeachNavigationSplitView where Content == EmptyView {
    init(
        @ViewBuilder sidebar: () -> Sidebar,
        @ViewBuilder detail: () -> Detail
    ) {
        self.sidebar = sidebar()
        self.content = EmptyView()
        self.detail = detail()
        self.preferredCompactColumn = nil
    }

    init(
        columnVisibility: Binding<NavigationSplitViewVisibility>,
        @ViewBuilder sidebar: () -> Sidebar,
        @ViewBuilder detail: () -> Detail
    ) {
        _ = columnVisibility
        self.sidebar = sidebar()
        self.content = EmptyView()
        self.detail = detail()
        self.preferredCompactColumn = nil
    }

    init(
        columnVisibility: Binding<NavigationSplitViewVisibility>,
        preferredCompactColumn: Binding<NavigationSplitViewColumn>,
        @ViewBuilder sidebar: () -> Sidebar,
        @ViewBuilder detail: () -> Detail
    ) {
        _ = columnVisibility
        self.preferredCompactColumn = preferredCompactColumn
        self.sidebar = sidebar()
        self.content = EmptyView()
        self.detail = detail()
    }
}

public extension View {
    func navigationSplitViewStyle<S: NavigationSplitViewStyle>(_ style: S) -> Self {
        _ = style
        return self
    }

    func navigationSplitViewColumnWidth(_ width: CGFloat) -> Self {
        _ = width
        return self
    }

    func navigationSplitViewColumnWidth(min: CGFloat? = nil, ideal: CGFloat, max: CGFloat? = nil) -> Self {
        _ = (min, ideal, max)
        return self
    }
}

// MARK: - LabeledContent

public typealias LabeledContent<Label: View, Content: View> = _OpenPeachLabeledContent<Label, Content>

public struct _OpenPeachLabeledContent<Label: View, Content: View>: View {
    public let label: Label
    public let content: Content

    public init(@ViewBuilder content: () -> Content, @ViewBuilder label: () -> Label) {
        self.content = content()
        self.label = label()
    }

    public var body: some View {
        HStack {
            label
            Spacer()
            content
                .foregroundColor(.secondary)
        }
    }
}

public extension _OpenPeachLabeledContent where Label == Text {
    init<S: StringProtocol>(_ title: S, @ViewBuilder content: () -> Content) {
        self.label = Text(title)
        self.content = content()
    }
}

public extension _OpenPeachLabeledContent where Label == Text, Content == Text {
    init<S1: StringProtocol, S2: StringProtocol>(_ title: S1, value: S2) {
        self.label = Text(title)
        self.content = Text(value)
    }
}

// MARK: - Gauge

public struct GaugeStyleConfiguration {
    public struct Label: View {
        private let content: AnyView
        public var body: AnyView { content }
        public init<V: View>(_ view: V) { self.content = AnyView(view) }
    }
    public struct CurrentValueLabel: View {
        private let content: AnyView
        public var body: AnyView { content }
        public init<V: View>(_ view: V) { self.content = AnyView(view) }
    }
    public struct MinimumValueLabel: View {
        private let content: AnyView
        public var body: AnyView { content }
        public init<V: View>(_ view: V) { self.content = AnyView(view) }
    }
    public struct MaximumValueLabel: View {
        private let content: AnyView
        public var body: AnyView { content }
        public init<V: View>(_ view: V) { self.content = AnyView(view) }
    }
    public struct MarkedValueLabels: View {
        private let content: AnyView
        public var body: AnyView { content }
        public init<V: View>(_ view: V) { self.content = AnyView(view) }
    }

    public var value: Double
    public var label: Label?
    public var currentValueLabel: CurrentValueLabel?
    public var minimumValueLabel: MinimumValueLabel?
    public var maximumValueLabel: MaximumValueLabel?
    public var markedValueLabels: MarkedValueLabels?

    public init(
        value: Double = 0,
        label: Label? = nil,
        currentValueLabel: CurrentValueLabel? = nil,
        minimumValueLabel: MinimumValueLabel? = nil,
        maximumValueLabel: MaximumValueLabel? = nil,
        markedValueLabels: MarkedValueLabels? = nil
    ) {
        self.value = value
        self.label = label
        self.currentValueLabel = currentValueLabel
        self.minimumValueLabel = minimumValueLabel
        self.maximumValueLabel = maximumValueLabel
        self.markedValueLabels = markedValueLabels
    }
}

@MainActor @preconcurrency
public protocol GaugeStyle {
    associatedtype Body: View = EmptyView
    typealias Configuration = GaugeStyleConfiguration
    @MainActor @preconcurrency @ViewBuilder func makeBody(configuration: Self.Configuration) -> Self.Body
}

public extension GaugeStyle where Body == EmptyView {
    @MainActor @preconcurrency func makeBody(configuration: Self.Configuration) -> EmptyView {
        _ = configuration
        return EmptyView()
    }
}

public struct DefaultGaugeStyle: GaugeStyle { public init() {} }
public struct AccessoryCircularGaugeStyle: GaugeStyle { public init() {} }
public struct AccessoryCircularCapacityGaugeStyle: GaugeStyle { public init() {} }
public struct AccessoryLinearGaugeStyle: GaugeStyle { public init() {} }
public struct AccessoryLinearCapacityGaugeStyle: GaugeStyle { public init() {} }
public struct LinearCapacityGaugeStyle: GaugeStyle { public init() {} }

public extension GaugeStyle where Self == DefaultGaugeStyle {
    static var automatic: DefaultGaugeStyle { DefaultGaugeStyle() }
}
public extension GaugeStyle where Self == AccessoryCircularGaugeStyle {
    static var accessoryCircular: AccessoryCircularGaugeStyle { AccessoryCircularGaugeStyle() }
}
public extension GaugeStyle where Self == AccessoryCircularCapacityGaugeStyle {
    static var accessoryCircularCapacity: AccessoryCircularCapacityGaugeStyle { AccessoryCircularCapacityGaugeStyle() }
}
public extension GaugeStyle where Self == AccessoryLinearGaugeStyle {
    static var accessoryLinear: AccessoryLinearGaugeStyle { AccessoryLinearGaugeStyle() }
}
public extension GaugeStyle where Self == AccessoryLinearCapacityGaugeStyle {
    static var accessoryLinearCapacity: AccessoryLinearCapacityGaugeStyle { AccessoryLinearCapacityGaugeStyle() }
}
public extension GaugeStyle where Self == LinearCapacityGaugeStyle {
    static var linearCapacity: LinearCapacityGaugeStyle { LinearCapacityGaugeStyle() }
}

public typealias Gauge<Label: View, CurrentValueLabel: View, BoundsLabel: View, MarkedValueLabels: View> = _OpenPeachGauge<Label, CurrentValueLabel, BoundsLabel, MarkedValueLabels>

public struct _OpenPeachGauge<Label: View, CurrentValueLabel: View, BoundsLabel: View, MarkedValueLabels: View>: View {
    public let value: Double
    public let bounds: ClosedRange<Double>
    public let label: Label
    public let currentValueLabel: CurrentValueLabel
    public let minimumValueLabel: BoundsLabel
    public let maximumValueLabel: BoundsLabel
    public let markedValueLabels: MarkedValueLabels

    public init<V: BinaryFloatingPoint>(
        value: V,
        in bounds: ClosedRange<V> = 0...1,
        @ViewBuilder label: () -> Label,
        @ViewBuilder currentValueLabel: () -> CurrentValueLabel,
        @ViewBuilder minimumValueLabel: () -> BoundsLabel,
        @ViewBuilder maximumValueLabel: () -> BoundsLabel,
        @ViewBuilder markedValueLabels: () -> MarkedValueLabels
    ) {
        self.value = Double(value)
        self.bounds = Double(bounds.lowerBound)...Double(bounds.upperBound)
        self.label = label()
        self.currentValueLabel = currentValueLabel()
        self.minimumValueLabel = minimumValueLabel()
        self.maximumValueLabel = maximumValueLabel()
        self.markedValueLabels = markedValueLabels()
    }

    public var body: some View {
        let span = max(bounds.upperBound - bounds.lowerBound, 0.0001)
        let normalized = min(max((value - bounds.lowerBound) / span, 0), 1)
        return VStack(alignment: .leading, spacing: 4) {
            label
            ProgressView(value: normalized, total: 1.0)
            HStack {
                minimumValueLabel
                Spacer()
                currentValueLabel
                Spacer()
                maximumValueLabel
            }
        }
    }
}

public extension _OpenPeachGauge where CurrentValueLabel == EmptyView, BoundsLabel == EmptyView, MarkedValueLabels == EmptyView {
    init<V: BinaryFloatingPoint>(
        value: V,
        in bounds: ClosedRange<V> = 0...1,
        @ViewBuilder label: () -> Label
    ) {
        self.init(
            value: value,
            in: bounds,
            label: label,
            currentValueLabel: { EmptyView() },
            minimumValueLabel: { EmptyView() },
            maximumValueLabel: { EmptyView() },
            markedValueLabels: { EmptyView() }
        )
    }
}

public extension _OpenPeachGauge where BoundsLabel == EmptyView, MarkedValueLabels == EmptyView {
    init<V: BinaryFloatingPoint>(
        value: V,
        in bounds: ClosedRange<V> = 0...1,
        @ViewBuilder label: () -> Label,
        @ViewBuilder currentValueLabel: () -> CurrentValueLabel
    ) {
        self.init(
            value: value,
            in: bounds,
            label: label,
            currentValueLabel: currentValueLabel,
            minimumValueLabel: { EmptyView() },
            maximumValueLabel: { EmptyView() },
            markedValueLabels: { EmptyView() }
        )
    }
}

public extension _OpenPeachGauge where MarkedValueLabels == EmptyView {
    init<V: BinaryFloatingPoint>(
        value: V,
        in bounds: ClosedRange<V> = 0...1,
        @ViewBuilder label: () -> Label,
        @ViewBuilder currentValueLabel: () -> CurrentValueLabel,
        @ViewBuilder minimumValueLabel: () -> BoundsLabel,
        @ViewBuilder maximumValueLabel: () -> BoundsLabel
    ) {
        self.init(
            value: value,
            in: bounds,
            label: label,
            currentValueLabel: currentValueLabel,
            minimumValueLabel: minimumValueLabel,
            maximumValueLabel: maximumValueLabel,
            markedValueLabels: { EmptyView() }
        )
    }
}

public extension View {
    func gaugeStyle<S: GaugeStyle>(_ style: S) -> Self {
        _ = style
        return self
    }
}

// MARK: - ContentUnavailableView

public typealias ContentUnavailableView<Label: View, Description: View, Actions: View> = _OpenPeachContentUnavailableView<Label, Description, Actions>

public struct _OpenPeachContentUnavailableView<Label: View, Description: View, Actions: View>: View {
    public let label: Label
    public let description: Description
    public let actions: Actions

    public init(
        @ViewBuilder label: () -> Label,
        @ViewBuilder description: () -> Description = { EmptyView() },
        @ViewBuilder actions: () -> Actions = { EmptyView() }
    ) {
        self.label = label()
        self.description = description()
        self.actions = actions()
    }

    public var body: some View {
        VStack(alignment: .center, spacing: 8) {
            label
            description
            actions
        }
    }
}

public extension _OpenPeachContentUnavailableView where Label == SwiftUI.Label<Text, Image>, Description == Text?, Actions == EmptyView {
    init(_ title: String, systemImage name: String, description: Text? = nil) {
        self.label = SwiftUI.Label(title, systemImage: name)
        self.description = description
        self.actions = EmptyView()
    }

    init(_ title: String, image name: String, description: Text? = nil) {
        self.label = SwiftUI.Label(title: { Text(title) }, icon: { Image(name) })
        self.description = description
        self.actions = EmptyView()
    }
}

public extension _OpenPeachContentUnavailableView where Label == SwiftUI.Label<Text, Image>, Description == Text, Actions == EmptyView {
    static var search: ContentUnavailableView<SwiftUI.Label<Text, Image>, Text, EmptyView> {
        ContentUnavailableView(
            label: { SwiftUI.Label("No Results", systemImage: "magnifyingglass") },
            description: { Text("Check the spelling or try a new search.") },
            actions: { EmptyView() }
        )
    }

    static func search(text: String) -> ContentUnavailableView<SwiftUI.Label<Text, Image>, Text, EmptyView> {
        ContentUnavailableView(
            label: { SwiftUI.Label("No Results for \"\(text)\"", systemImage: "magnifyingglass") },
            description: { Text("Check the spelling or try a new search.") },
            actions: { EmptyView() }
        )
    }
}

extension Optional: View where Wrapped: View {
    public var body: some View {
        if let wrapped = self {
            wrapped
        }
    }
}
