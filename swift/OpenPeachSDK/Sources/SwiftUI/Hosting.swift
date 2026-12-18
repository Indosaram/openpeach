import CoreGraphics
import Foundation
import QuartzCore
import UIKit

// MARK: - UIViewRepresentable

public struct UIViewRepresentableContext<Representable: UIViewRepresentable> {
    public let coordinator: Representable.Coordinator
    public let environment: EnvironmentValues

    internal init(coordinator: Representable.Coordinator, environment: EnvironmentValues) {
        self.coordinator = coordinator
        self.environment = environment
    }
}

public protocol UIViewRepresentable: View where Body == Never {
    associatedtype UIViewType: UIView
    associatedtype Coordinator = Void

    @MainActor func makeUIView(context: Context) -> UIViewType
    @MainActor func updateUIView(_ uiView: UIViewType, context: Context)
    @MainActor func makeCoordinator() -> Coordinator
}

public extension UIViewRepresentable {
    typealias Context = UIViewRepresentableContext<Self>
    var body: Never { fatalError("UIViewRepresentable is a primitive view") }
}

public extension UIViewRepresentable where Coordinator == Void {
    @MainActor func makeCoordinator() -> Void { () }
}

// MARK: - UIViewControllerRepresentable

public struct UIViewControllerRepresentableContext<Representable: UIViewControllerRepresentable> {
    public let coordinator: Representable.Coordinator
    public let environment: EnvironmentValues

    internal init(coordinator: Representable.Coordinator, environment: EnvironmentValues) {
        self.coordinator = coordinator
        self.environment = environment
    }
}

public protocol UIViewControllerRepresentable: View where Body == Never {
    associatedtype UIViewControllerType: UIViewController
    associatedtype Coordinator = Void

    @MainActor func makeUIViewController(context: Context) -> UIViewControllerType
    @MainActor func updateUIViewController(_ uiViewController: UIViewControllerType, context: Context)
    @MainActor func makeCoordinator() -> Coordinator
}

public extension UIViewControllerRepresentable {
    typealias Context = UIViewControllerRepresentableContext<Self>
    var body: Never { fatalError("UIViewControllerRepresentable is a primitive view") }
}

public extension UIViewControllerRepresentable where Coordinator == Void {
    @MainActor func makeCoordinator() -> Void { () }
}

// MARK: - Interactive View & Navigation Metadata Sink

@MainActor
public final class _OpenPeachInteractiveView: UIView {
    public var onTapAction: (() -> Void)?

    public func triggerTap() {
        onTapAction?()
    }
}

@MainActor
internal final class _NavigationMetadataSink {
    var title: String?
    var displayMode: NavigationBarItem.TitleDisplayMode?
    var toolbarItems: [ToolbarItem] = []

    func apply(to controller: UIViewController) {
        if let title {
            controller.title = title
            controller.navigationItem.title = title
        }
        if let displayMode {
            switch displayMode {
            case .automatic:
                controller.navigationItem.largeTitleDisplayMode = .automatic
            case .inline:
                controller.navigationItem.largeTitleDisplayMode = .never
            case .large:
                controller.navigationItem.largeTitleDisplayMode = .always
            }
        }
        if !toolbarItems.isEmpty {
            var left: [UIBarButtonItem] = []
            var right: [UIBarButtonItem] = []
            for item in toolbarItems {
                let barItem = UIBarButtonItem(
                    title: item.titleText ?? "Action",
                    style: item.placement == .confirmationAction ? .done : .plain,
                    action: item.action
                )
                switch item.placement {
                case .navigationBarLeading, .topBarLeading, .cancellationAction:
                    left.append(barItem)
                default:
                    right.append(barItem)
                }
            }
            if !left.isEmpty {
                controller.navigationItem.leftBarButtonItems = left
            }
            if !right.isEmpty {
                controller.navigationItem.rightBarButtonItems = right
            }
        }
    }
}

// MARK: - Structural Reconciliation Engine

/// Per-render reconciliation telemetry exposed by `_UIHostingView`.
public struct _ReconciliationMetrics: Equatable, Sendable {
    public var totalNodeCount: Int = 0
    public var reusedViewCount: Int = 0
    public var recreatedViewCount: Int = 0
    public var reusedLayerCount: Int = 0
    public var recreatedLayerCount: Int = 0
    public var evictedNodeCount: Int = 0
    public var evictedStateBoxCount: Int = 0
    public var cancelledSubscriptionCount: Int = 0
    public var cancelledObservationCount: Int = 0

    public var layerReuseRatio: Double {
        let total = reusedLayerCount + recreatedLayerCount
        guard total > 0 else { return 1.0 }
        return Double(reusedLayerCount) / Double(total)
    }
}

@MainActor
internal final class _MountedViewNode {
    let id: StructuralID
    let view: UIView

    init(id: StructuralID, view: UIView) {
        self.id = id
        self.view = view
    }
}

@MainActor
internal final class _MountedRepresentableRecord {
    let id: StructuralID
    let typeID: ObjectIdentifier
    let coordinator: Any
    let view: UIView

    init(id: StructuralID, typeID: ObjectIdentifier, coordinator: Any, view: UIView) {
        self.id = id
        self.typeID = typeID
        self.coordinator = coordinator
        self.view = view
    }
}

@MainActor
internal final class _ViewReconciler {
    private var mountedNodes: [StructuralID: _MountedViewNode] = [:]
    private var mountedRepresentables: [StructuralID: _MountedRepresentableRecord] = [:]
    private var visitedIDs: Set<StructuralID> = []
    private var currentMetrics = _ReconciliationMetrics()

    internal var mountedNodeCount: Int { mountedNodes.count }
    internal var mountedIDs: Set<StructuralID> { Set(mountedNodes.keys) }

    internal func mountedView(for id: StructuralID) -> UIView? {
        mountedNodes[id]?.view
    }

    func beginPass() {
        visitedIDs.removeAll(keepingCapacity: true)
        currentMetrics = _ReconciliationMetrics()
    }

    func reuseOrCreateView<V: UIView>(
        for id: StructuralID,
        as type: V.Type,
        create: () -> V
    ) -> (view: V, reused: Bool) {
        visitedIDs.insert(id)
        if let existing = mountedNodes[id],
           Swift.type(of: existing.view) == V.self,
           let typed = existing.view as? V
        {
            currentMetrics.totalNodeCount += 1
            currentMetrics.reusedViewCount += 1
            currentMetrics.reusedLayerCount += 1
            return (typed, true)
        }
        if let stale = mountedNodes.removeValue(forKey: id) {
            stale.view.layer.removeAllAnimations()
            stale.view.removeFromSuperview()
            stale.view.layer.openPeachDestroy()
            currentMetrics.evictedNodeCount += 1
        }
        let created = create()
        mountedNodes[id] = _MountedViewNode(id: id, view: created)
        currentMetrics.totalNodeCount += 1
        currentMetrics.recreatedViewCount += 1
        currentMetrics.recreatedLayerCount += 1
        return (created, false)
    }

    func reuseOrCreateRepresentable<R: UIViewRepresentable>(
        for id: StructuralID,
        representable: R,
        environment: EnvironmentValues
    ) -> (view: R.UIViewType, coordinator: R.Coordinator, reused: Bool) {
        visitedIDs.insert(id)
        let typeID = ObjectIdentifier(R.self)
        if let existing = mountedRepresentables[id],
           existing.typeID == typeID,
           let typedView = existing.view as? R.UIViewType,
           let typedCoord = existing.coordinator as? R.Coordinator
        {
            currentMetrics.totalNodeCount += 1
            currentMetrics.reusedViewCount += 1
            currentMetrics.reusedLayerCount += 1
            return (typedView, typedCoord, true)
        }
        if let stale = mountedRepresentables.removeValue(forKey: id) {
            stale.view.layer.removeAllAnimations()
            stale.view.removeFromSuperview()
            stale.view.layer.openPeachDestroy()
            currentMetrics.evictedNodeCount += 1
        }
        let coordinator = representable.makeCoordinator()
        let repCtx = UIViewRepresentableContext<R>(coordinator: coordinator, environment: environment)
        let view = representable.makeUIView(context: repCtx)
        mountedRepresentables[id] = _MountedRepresentableRecord(
            id: id,
            typeID: typeID,
            coordinator: coordinator,
            view: view
        )
        mountedNodes[id] = _MountedViewNode(id: id, view: view)
        currentMetrics.totalNodeCount += 1
        currentMetrics.recreatedViewCount += 1
        currentMetrics.recreatedLayerCount += 1
        return (view, coordinator, false)
    }

    func markSubtreeActive(under rootID: StructuralID) {
        for id in mountedNodes.keys where rootID.isPrefix(of: id) {
            if visitedIDs.insert(id).inserted {
                currentMetrics.totalNodeCount += 1
                currentMetrics.reusedViewCount += 1
                currentMetrics.reusedLayerCount += 1
            }
        }
        for id in mountedRepresentables.keys where rootID.isPrefix(of: id) {
            visitedIDs.insert(id)
        }
    }

    @discardableResult
    func endPass(preservingViews: Set<ObjectIdentifier> = []) -> _ReconciliationMetrics {
        let staleNodeIDs = mountedNodes.keys.filter { !visitedIDs.contains($0) }
        for id in staleNodeIDs {
            if let stale = mountedNodes.removeValue(forKey: id) {
                if !preservingViews.contains(ObjectIdentifier(stale.view)) {
                    stale.view.layer.removeAllAnimations()
                    stale.view.removeFromSuperview()
                    stale.view.layer.openPeachDestroy()
                }
                currentMetrics.evictedNodeCount += 1
            }
        }

        let staleRepIDs = mountedRepresentables.keys.filter { !visitedIDs.contains($0) }
        for id in staleRepIDs {
            mountedRepresentables.removeValue(forKey: id)
        }

        return currentMetrics
    }

    func clear() {
        for (_, node) in mountedNodes {
            node.view.layer.removeAllAnimations()
            node.view.removeFromSuperview()
            node.view.layer.openPeachDestroy()
        }
        mountedNodes.removeAll()
        mountedRepresentables.removeAll()
        visitedIDs.removeAll()
        currentMetrics = _ReconciliationMetrics()
    }
}

@MainActor
internal func _collectViewSubtreeIDs(_ view: UIView, into set: inout Set<ObjectIdentifier>) {
    set.insert(ObjectIdentifier(view))
    for sub in view.subviews {
        _collectViewSubtreeIDs(sub, into: &set)
    }
}

@MainActor
internal func _destroyViewSubtree(_ view: UIView) {
    for sub in view.subviews {
        _destroyViewSubtree(sub)
    }
    view.layer.removeAllAnimations()
    view.removeFromSuperview()
    view.layer.openPeachDestroy()
}

@MainActor
internal func _setFrameIfChanged(_ view: UIView, to newFrame: CGRect) {
    let cur = view.frame
    if abs(cur.origin.x - newFrame.origin.x) > 1e-4
        || abs(cur.origin.y - newFrame.origin.y) > 1e-4
        || abs(cur.size.width - newFrame.size.width) > 1e-4
        || abs(cur.size.height - newFrame.size.height) > 1e-4
    {
        view.frame = newFrame
    }
}

@MainActor
internal func _reconcileSubviews(
    of container: UIView,
    desired: [UIView],
    preserve: Set<ObjectIdentifier> = []
) {
    let desiredSet = Set(desired.map { ObjectIdentifier($0) })
    for existing in container.subviews {
        let oid = ObjectIdentifier(existing)
        if !desiredSet.contains(oid) && !preserve.contains(oid) {
            existing.removeFromSuperview()
        }
    }

    let currentManaged = container.subviews.filter { !preserve.contains(ObjectIdentifier($0)) }
    if currentManaged.count == desired.count && zip(currentManaged, desired).allSatisfy({ $0 === $1 }) {
        return
    }

    for (targetIndex, child) in desired.enumerated() {
        if targetIndex < container.subviews.count && container.subviews[targetIndex] === child {
            continue
        }
        container.insertSubview(child, at: targetIndex)
    }
}

// MARK: - Render Context & Rendered Node

@MainActor
internal final class _TransitionRenderSink {
    var mounted: [String: _MountedTransitionRecord] = [:]
}

@MainActor
internal struct _OpenPeachRenderContext {
    let stateStore: _OpenPeachStateStore
    var environment: EnvironmentValues
    var structuralID: StructuralID
    var proposedSize: CGSize
    var proposedViewSize: ProposedViewSize? = nil
    var font: Font
    var foregroundColor: UIColor
    var tintColor: UIColor
    var multilineTextAlignment: NSTextAlignment
    var lineLimit: Int?
    let onInvalidate: @MainActor () -> Void
    var onSubtreeInvalidate: (@MainActor (StructuralID) -> Void)? = nil
    var isFullRender: Bool = true
    var dirtyObservationIDs: Set<StructuralID> = []
    weak var navigationController: UINavigationController?
    weak var navigationSink: _NavigationMetadataSink?
    var activeAnimation: Animation? = nil
    var isInitialRender: Bool = false
    weak var transitionSink: _TransitionRenderSink? = nil
    weak var preferenceSink: _PreferenceRenderSink? = nil
    weak var matchedGeometrySink: _MatchedGeometryRenderSink? = nil
    weak var anchorCoordinateView: UIView? = nil
    weak var reconciler: _ViewReconciler? = nil
    var keyboardInsetBottom: CGFloat = 0
    var keyboardSafeAreaHeight: CGFloat = 0
    var ignoresKeyboardSafeArea: Bool = false

    var structuralPath: String {
        get { structuralID.pathKey }
        set { structuralID = structuralID.explicit(newValue) }
    }

    func child(_ segment: StructuralID.Segment, proposedSize: CGSize? = nil) -> _OpenPeachRenderContext {
        var copy = self
        copy.structuralID = structuralID.appending(segment)
        if let proposedSize {
            copy.proposedSize = proposedSize
            copy.proposedViewSize = nil
        }
        return copy
    }

    func child(_ segment: String, proposedSize: CGSize? = nil) -> _OpenPeachRenderContext {
        child(.tag(segment), proposedSize: proposedSize)
    }

    func reuseOrCreateView<V: UIView>(
        for id: StructuralID? = nil,
        as type: V.Type,
        create: () -> V
    ) -> (view: V, reused: Bool) {
        if let reconciler {
            return reconciler.reuseOrCreateView(for: id ?? structuralID, as: type, create: create)
        }
        return (create(), false)
    }
}

@MainActor
internal struct _RenderedNode {
    var view: UIView
    var size: CGSize
    var isSpacer: Bool = false
    var spacerMinLength: CGFloat = 0
    var expandsWidth: Bool = false
    var expandsHeight: Bool = false
    var accumulatedTransform: CGAffineTransform? = nil
    var layoutPriority: Double = 0
    var layoutValues: [ObjectIdentifier: Any] = [:]
    var viewSpacing: ViewSpacing = ViewSpacing()
    var ignoresKeyboardSafeArea: Bool = false
}

// MARK: - Dynamic Property Binding

@MainActor
internal func _bindDynamicProperties(of value: Any, context: _OpenPeachRenderContext) {
    let mirror = Mirror(reflecting: value)
    let basePath = context.structuralID.pathKey
    for (idx, child) in mirror.children.enumerated() {
        if let prop = child.value as? _OpenPeachDynamicProperty {
            let label = child.label ?? "p\(idx)"
            prop._bind(
                store: context.stateStore,
                key: "\(basePath).\(label)",
                environment: context.environment,
                onInvalidate: context.onInvalidate
            )
        }
    }
}

// MARK: - Primitive Render Protocol

internal protocol _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode
}

internal protocol _OpenPeachMultiChildRenderable {
    @MainActor func _renderChildren(context: _OpenPeachRenderContext) -> [_RenderedNode]
}

// MARK: - Alignment Position Helper

private func _alignedOrigin(
    childSize: CGSize,
    containerSize: CGSize,
    alignment: Alignment
) -> CGPoint {
    let x: CGFloat
    switch alignment.horizontal {
    case .leading: x = 0
    case .center: x = (containerSize.width - childSize.width) / 2
    case .trailing: x = containerSize.width - childSize.width
    }
    let y: CGFloat
    switch alignment.vertical {
    case .top: y = 0
    case .center, .firstTextBaseline, .lastTextBaseline: y = (containerSize.height - childSize.height) / 2
    case .bottom: y = containerSize.height - childSize.height
    }
    return CGPoint(x: x, y: y)
}

// MARK: - Core View Dispatcher

@MainActor
internal func _renderAnyView<V: View>(_ view: V, context: _OpenPeachRenderContext) -> _RenderedNode {
    if let primitive = view as? _OpenPeachPrimitiveRenderable {
        return primitive._renderNode(context: context)
    }
    if let representable = view as? any UIViewRepresentable {
        return _renderRepresentable(representable, context: context)
    }
    if let shape = view as? any Shape {
        return _renderShape(
            shape,
            fillColor: context.foregroundColor,
            fillStyle: FillStyle(),
            strokeColor: nil,
            strokeStyle: nil,
            context: context
        )
    }
    if V.Body.self == Never.self {
        let (empty, _) = context.reuseOrCreateView(as: UIView.self) { UIView(frame: .zero) }
        return _RenderedNode(view: empty, size: .zero)
    }

    let nodeID = context.structuralID
    let canTrackSubtree = (context.reconciler != nil)
    if canTrackSubtree,
       !context.isFullRender,
       !context.dirtyObservationIDs.contains(where: { dirtyID in
           nodeID.isPrefix(of: dirtyID) || dirtyID.isPrefix(of: nodeID)
       }),
       let cached = context.stateStore.cachedSubtree(for: nodeID),
       cached.viewType == ObjectIdentifier(V.self),
       abs(cached.proposedSize.width - context.proposedSize.width) < 1e-4,
       abs(cached.proposedSize.height - context.proposedSize.height) < 1e-4
    {
        context.reconciler?.markSubtreeActive(under: nodeID)
        context.stateStore.markSubtreeActive(footprint: cached.footprint, rootID: nodeID)
        return cached.node
    }

    if canTrackSubtree {
        context.stateStore.beginSubtreeScope()
    }
    _bindDynamicProperties(of: view, context: context)
    let typeName = String(describing: V.self)
    let bodyValue: V.Body
    if canTrackSubtree {
        let onSubtreeInvalidate = context.onSubtreeInvalidate
        let onInvalidate = context.onInvalidate
        let token = context.stateStore.replaceObservationToken(for: nodeID) {
            MainActor.assumeIsolated {
                if let onSubtreeInvalidate {
                    onSubtreeInvalidate(nodeID)
                } else {
                    onInvalidate()
                }
            }
        }
        bodyValue = withCancellableObservationTracking(token: token) {
            view.body
        }
    } else {
        bodyValue = view.body
    }
    let rendered = _renderAnyView(bodyValue, context: context.child(.type(typeName)))
    if canTrackSubtree {
        let footprint = context.stateStore.endSubtreeScope()
        context.stateStore.cacheSubtree(
            _CachedSubtreeEntry(
                viewType: ObjectIdentifier(V.self),
                proposedSize: context.proposedSize,
                node: rendered,
                footprint: footprint
            ),
            for: nodeID
        )
    }
    return rendered
}

@MainActor
private func _renderRepresentable<R: UIViewRepresentable>(
    _ rep: R,
    context: _OpenPeachRenderContext
) -> _RenderedNode {
    let view: R.UIViewType
    let coordinator: R.Coordinator
    if let reconciler = context.reconciler {
        let res = reconciler.reuseOrCreateRepresentable(
            for: context.structuralID,
            representable: rep,
            environment: context.environment
        )
        view = res.view
        coordinator = res.coordinator
    } else {
        coordinator = rep.makeCoordinator()
        let repCtx = UIViewRepresentableContext<R>(coordinator: coordinator, environment: context.environment)
        view = rep.makeUIView(context: repCtx)
    }
    let repCtx = UIViewRepresentableContext<R>(coordinator: coordinator, environment: context.environment)
    let size = CGSize(
        width: context.proposedSize.width > 0 ? context.proposedSize.width : 200,
        height: context.proposedSize.height > 0 ? context.proposedSize.height : 120
    )
    _setFrameIfChanged(view, to: CGRect(origin: .zero, size: size))
    rep.updateUIView(view, context: repCtx)
    return _RenderedNode(view: view, size: size)
}

@MainActor
private func _flattenNodes<V: View>(_ view: V, context: _OpenPeachRenderContext) -> [_RenderedNode] {
    if view is EmptyView {
        return []
    }
    if let multi = view as? _OpenPeachMultiChildRenderable {
        return multi._renderChildren(context: context)
    }
    return [_renderAnyView(view, context: context)]
}

// MARK: - Primitive Render Conformances

extension EmptyView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let (empty, _) = context.reuseOrCreateView(as: UIView.self) { UIView(frame: .zero) }
        return _RenderedNode(view: empty, size: .zero)
    }
}

extension AnyView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        _render(context)
    }
}

extension Group: _OpenPeachMultiChildRenderable, _OpenPeachPrimitiveRenderable {
    @MainActor func _renderChildren(context: _OpenPeachRenderContext) -> [_RenderedNode] {
        _flattenNodes(content, context: context.child("Group"))
    }

    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let children = _renderChildren(context: context)
        if children.count == 1 { return children[0] }
        return _layoutVStack(children: children, alignment: .center, spacing: 0, proposed: context.proposedSize, context: context)
    }
}

extension _ConditionalContent: _OpenPeachMultiChildRenderable, _OpenPeachPrimitiveRenderable {
    @MainActor func _renderChildren(context: _OpenPeachRenderContext) -> [_RenderedNode] {
        switch storage {
        case .trueContent(let t): return _flattenNodes(t, context: context.child(.branch(true)))
        case .falseContent(let f): return _flattenNodes(f, context: context.child(.branch(false)))
        }
    }

    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        switch storage {
        case .trueContent(let t): return _renderAnyView(t, context: context.child(.branch(true)))
        case .falseContent(let f): return _renderAnyView(f, context: context.child(.branch(false)))
        }
    }
}

extension _ViewArray: _OpenPeachMultiChildRenderable, _OpenPeachPrimitiveRenderable {
    @MainActor func _renderChildren(context: _OpenPeachRenderContext) -> [_RenderedNode] {
        views.enumerated().flatMap { idx, v in
            _flattenNodes(v, context: context.child("arr_\(idx)"))
        }
    }

    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let children = _renderChildren(context: context)
        return _layoutVStack(children: children, alignment: .center, spacing: 0, proposed: context.proposedSize, context: context)
    }
}

extension TupleView: _OpenPeachMultiChildRenderable, _OpenPeachPrimitiveRenderable {
    @MainActor func _renderChildren(context: _OpenPeachRenderContext) -> [_RenderedNode] {
        let mirror = Mirror(reflecting: value)
        var result: [_RenderedNode] = []
        for (idx, child) in mirror.children.enumerated() {
            if let v = child.value as? any View {
                result.append(contentsOf: _flattenExistentialView(v, context: context.child(.index(idx))))
            }
        }
        return result
    }

    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let children = _renderChildren(context: context)
        return _layoutVStack(children: children, alignment: .center, spacing: 0, proposed: context.proposedSize, context: context)
    }
}

@MainActor
private func _flattenExistentialView<V: View>(_ v: V, context: _OpenPeachRenderContext) -> [_RenderedNode] {
    _flattenNodes(v, context: context)
}

extension ForEach: _OpenPeachMultiChildRenderable, _OpenPeachPrimitiveRenderable where Content: View {
    @MainActor func _renderChildren(context: _OpenPeachRenderContext) -> [_RenderedNode] {
        var nodes: [_RenderedNode] = []
        var seenKeys: [String: Int] = [:]
        for element in data {
            let rawKey = String(describing: element[keyPath: idKeyPath])
            let occurrence = seenKeys[rawKey, default: 0]
            seenKeys[rawKey] = occurrence + 1
            let explicitToken = occurrence == 0 ? "fe:\(rawKey)" : "fe:\(rawKey)#dup\(occurrence)"
            let childCtx = context.child(.explicitID(explicitToken))
            nodes.append(contentsOf: _flattenNodes(content(element), context: childCtx))
        }
        return nodes
    }

    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let children = _renderChildren(context: context)
        return _layoutVStack(children: children, alignment: .center, spacing: 0, proposed: context.proposedSize, context: context)
    }
}

// MARK: - Text, Image, Color, Spacer, Divider

extension Text: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let (label, reused) = context.reuseOrCreateView(as: UILabel.self) { UILabel() }
        var resolvedFont = fontOverride ?? context.font
        if isBold { resolvedFont = resolvedFont.bold() }
        if isItalic { resolvedFont = resolvedFont.italic() }
        let targetUIFont = resolvedFont.uiFont
        let targetColor = foregroundColorOverride ?? context.foregroundColor
        let targetAlignment = context.multilineTextAlignment
        let targetLines = context.lineLimit ?? 0

        if !reused || label.font != targetUIFont {
            label.font = targetUIFont
        }
        if !reused || label.textColor != targetColor {
            label.textColor = targetColor
        }
        if !reused || label.textAlignment != targetAlignment {
            label.textAlignment = targetAlignment
        }
        if !reused || label.numberOfLines != targetLines {
            label.numberOfLines = targetLines
        }
        if !reused || label.text != content {
            label.text = content
        }

        let fitLimit = CGSize(
            width: context.proposedSize.width > 0 ? context.proposedSize.width : 10000,
            height: context.proposedSize.height > 0 ? context.proposedSize.height : 10000
        )
        let measured = label.sizeThatFits(fitLimit)
        let w = measured.width > 0 ? min(fitLimit.width, measured.width) : CGFloat(content.count) * (resolvedFont.size * 0.55)
        let h = measured.height > 0 ? measured.height : resolvedFont.size * 1.25
        let size = CGSize(width: w, height: h)
        if !reused {
            label.frame = CGRect(origin: .zero, size: size)
        } else if abs(label.bounds.size.width - size.width) > 1e-4 || abs(label.bounds.size.height - size.height) > 1e-4 {
            label.frame = CGRect(origin: label.frame.origin, size: size)
        }
        return _RenderedNode(view: label, size: size)
    }
}

extension Image: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let uiImg: UIImage?
        switch source {
        case .named(let name):
            uiImg = UIImage(named: name)
        case .system(let name):
            uiImg = UIImage(systemName: name)
        case .uiImage(let img):
            uiImg = img
        }
        let (iv, reused) = context.reuseOrCreateView(as: UIImageView.self) { UIImageView(frame: .zero) }
        let resolvedImg: UIImage?
        if let uiImg {
            if let mode = renderingMode {
                resolvedImg = uiImg.withRenderingMode(mode)
            } else {
                resolvedImg = uiImg
            }
        } else {
            resolvedImg = nil
        }
        if !reused || iv.image !== resolvedImg {
            iv.image = resolvedImg
        }
        if !reused || iv.tintColor != context.foregroundColor {
            iv.tintColor = context.foregroundColor
        }
        let targetMode: UIView.ContentMode = isResizable ? .scaleAspectFit : .center
        if !reused || iv.contentMode != targetMode {
            iv.contentMode = targetMode
        }

        let defaultSize: CGSize
        if isResizable && context.proposedSize.width > 0 && context.proposedSize.height > 0 {
            defaultSize = context.proposedSize
        } else if let s = uiImg?.size, s.width > 0 && s.height > 0 {
            defaultSize = s
        } else {
            defaultSize = CGSize(width: 24, height: 24)
        }
        if !reused {
            iv.frame = CGRect(origin: .zero, size: defaultSize)
        } else if abs(iv.bounds.size.width - defaultSize.width) > 1e-4 || abs(iv.bounds.size.height - defaultSize.height) > 1e-4 {
            iv.frame = CGRect(origin: iv.frame.origin, size: defaultSize)
        }
        return _RenderedNode(
            view: iv,
            size: defaultSize,
            expandsWidth: isResizable,
            expandsHeight: isResizable
        )
    }
}

extension Color: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let (v, reused) = context.reuseOrCreateView(as: UIView.self) { UIView() }
        if !reused || v.backgroundColor != uiColor {
            v.backgroundColor = uiColor
        }
        let width: CGFloat
        let height: CGFloat
        if let pvs = context.proposedViewSize {
            if let pw = pvs.width {
                width = pw.isFinite ? max(0, pw) : (context.proposedSize.width > 0 ? context.proposedSize.width : 10000)
            } else {
                width = 10
            }
            if let ph = pvs.height {
                height = ph.isFinite ? max(0, ph) : (context.proposedSize.height > 0 ? context.proposedSize.height : 10000)
            } else {
                height = 10
            }
        } else {
            width = context.proposedSize.width > 0 ? context.proposedSize.width : 10
            height = context.proposedSize.height > 0 ? context.proposedSize.height : 10
        }
        let size = CGSize(width: width, height: height)
        if !reused {
            v.frame = CGRect(origin: .zero, size: size)
        } else if abs(v.bounds.size.width - size.width) > 1e-4 || abs(v.bounds.size.height - size.height) > 1e-4 {
            v.frame = CGRect(origin: v.frame.origin, size: size)
        }
        return _RenderedNode(view: v, size: size, expandsWidth: true, expandsHeight: true)
    }
}

extension Spacer: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let minLen = minLength ?? 0
        let (v, reused) = context.reuseOrCreateView(as: UIView.self) {
            let spacerView = UIView(frame: .zero)
            spacerView.isUserInteractionEnabled = false
            spacerView.backgroundColor = .clear
            return spacerView
        }
        _ = reused
        return _RenderedNode(
            view: v,
            size: CGSize(width: minLen, height: minLen),
            isSpacer: true,
            spacerMinLength: minLen,
            expandsWidth: true,
            expandsHeight: true
        )
    }
}

extension Divider: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let w = context.proposedSize.width > 0 ? context.proposedSize.width : 100
        let (v, reused) = context.reuseOrCreateView(as: UIView.self) {
            let div = UIView(frame: CGRect(x: 0, y: 0, width: w, height: 1))
            div.backgroundColor = .separator
            return div
        }
        if reused && (abs(v.bounds.size.width - w) > 1e-4 || abs(v.bounds.size.height - 1) > 1e-4) {
            v.frame = CGRect(origin: v.frame.origin, size: CGSize(width: w, height: 1))
        }
        return _RenderedNode(view: v, size: CGSize(width: w, height: 1), expandsWidth: true)
    }
}

// MARK: - Shapes

@MainActor
internal func _renderShape<S: Shape>(
    _ shape: S,
    fillColor: UIColor?,
    fillStyle: FillStyle,
    strokeColor: UIColor?,
    strokeStyle: StrokeStyle?,
    context: _OpenPeachRenderContext
) -> _RenderedNode {
    let size = CGSize(
        width: context.proposedSize.width > 0 ? context.proposedSize.width : 40,
        height: context.proposedSize.height > 0 ? context.proposedSize.height : 40
    )
    let (shapeView, reused) = context.reuseOrCreateView(as: _OpenPeachShapeView.self) {
        _OpenPeachShapeView(frame: CGRect(origin: .zero, size: size))
    }
    if reused && (abs(shapeView.bounds.size.width - size.width) > 1e-4 || abs(shapeView.bounds.size.height - size.height) > 1e-4) {
        shapeView.frame = CGRect(origin: shapeView.frame.origin, size: size)
    }
    shapeView.configure(
        pathProvider: { rect in shape.path(in: rect).cgPath },
        fillColor: fillColor,
        fillRule: fillStyle.isEOFilled ? .evenOdd : .nonZero,
        strokeColor: strokeColor,
        strokeStyle: strokeStyle
    )
    return _RenderedNode(view: shapeView, size: size, expandsWidth: true, expandsHeight: true)
}

extension _StyledShapeView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        _renderShape(
            shape,
            fillColor: fillColor,
            fillStyle: fillStyle,
            strokeColor: strokeColor,
            strokeStyle: strokeStyle,
            context: context
        )
    }
}

// MARK: - Stack Layout Engines

@MainActor
private func _layoutVStack(
    children: [_RenderedNode],
    alignment: HorizontalAlignment,
    spacing: CGFloat,
    proposed: CGSize,
    context: _OpenPeachRenderContext
) -> _RenderedNode {
    let (container, reused) = context.reuseOrCreateView(as: UIView.self) {
        let v = UIView()
        v.backgroundColor = .clear
        return v
    }
    guard !children.isEmpty else {
        _reconcileSubviews(of: container, desired: [])
        if !reused {
            container.frame = .zero
        } else if container.bounds.size != .zero {
            container.frame = CGRect(origin: container.frame.origin, size: .zero)
        }
        return _RenderedNode(view: container, size: .zero)
    }

    let totalSpacing = spacing * CGFloat(max(0, children.count - 1))
    let spacerCount = children.filter(\.isSpacer).count
    let fixedHeight = children.reduce(CGFloat(0)) { acc, child in
        acc + (child.isSpacer ? child.spacerMinLength : child.size.height)
    }
    let remainingH = max(0, proposed.height - fixedHeight - totalSpacing)
    let extraPerSpacer = (spacerCount > 0 && proposed.height > 0) ? remainingH / CGFloat(spacerCount) : 0

    let maxChildWidth = children.reduce(CGFloat(0)) { max($0, $1.isSpacer ? 0 : $1.size.width) }
    let containerW = max(maxChildWidth, spacerCount > 0 && proposed.width > 0 ? proposed.width : maxChildWidth)

    var cursorY: CGFloat = 0
    for (idx, child) in children.enumerated() {
        let childH = child.isSpacer ? (child.spacerMinLength + extraPerSpacer) : child.size.height
        let childW = child.expandsWidth && !child.isSpacer && containerW > 0 ? min(containerW, child.size.width) : child.size.width
        let x: CGFloat
        switch alignment {
        case .leading: x = 0
        case .center: x = (containerW - childW) / 2
        case .trailing: x = containerW - childW
        }
        _setFrameIfChanged(child.view, to: CGRect(x: x, y: cursorY, width: childW, height: childH))
        cursorY += childH
        if idx < children.count - 1 {
            cursorY += spacing
        }
    }

    _reconcileSubviews(of: container, desired: children.map(\.view))

    let size = CGSize(width: containerW, height: cursorY)
    if !reused {
        container.frame = CGRect(origin: .zero, size: size)
    } else if abs(container.bounds.size.width - size.width) > 1e-4 || abs(container.bounds.size.height - size.height) > 1e-4 {
        container.frame = CGRect(origin: container.frame.origin, size: size)
    }
    return _RenderedNode(view: container, size: size, expandsHeight: spacerCount > 0)
}

@MainActor
private func _layoutHStack(
    children: [_RenderedNode],
    alignment: VerticalAlignment,
    spacing: CGFloat,
    proposed: CGSize,
    context: _OpenPeachRenderContext
) -> _RenderedNode {
    let (container, reused) = context.reuseOrCreateView(as: UIView.self) {
        let v = UIView()
        v.backgroundColor = .clear
        return v
    }
    guard !children.isEmpty else {
        _reconcileSubviews(of: container, desired: [])
        if !reused {
            container.frame = .zero
        } else if container.bounds.size != .zero {
            container.frame = CGRect(origin: container.frame.origin, size: .zero)
        }
        return _RenderedNode(view: container, size: .zero)
    }

    let totalSpacing = spacing * CGFloat(max(0, children.count - 1))
    let spacerCount = children.filter(\.isSpacer).count
    let fixedWidth = children.reduce(CGFloat(0)) { acc, child in
        acc + (child.isSpacer ? child.spacerMinLength : child.size.width)
    }
    let remainingW = max(0, proposed.width - fixedWidth - totalSpacing)
    let extraPerSpacer = (spacerCount > 0 && proposed.width > 0) ? remainingW / CGFloat(spacerCount) : 0

    let maxChildHeight = children.reduce(CGFloat(0)) { max($0, $1.isSpacer ? 0 : $1.size.height) }
    let containerH = maxChildHeight

    var cursorX: CGFloat = 0
    for (idx, child) in children.enumerated() {
        let childW = child.isSpacer ? (child.spacerMinLength + extraPerSpacer) : child.size.width
        let childH = child.size.height
        let y: CGFloat
        switch alignment {
        case .top: y = 0
        case .center, .firstTextBaseline, .lastTextBaseline: y = (containerH - childH) / 2
        case .bottom: y = containerH - childH
        }
        _setFrameIfChanged(child.view, to: CGRect(x: cursorX, y: y, width: childW, height: childH))
        cursorX += childW
        if idx < children.count - 1 {
            cursorX += spacing
        }
    }

    _reconcileSubviews(of: container, desired: children.map(\.view))

    let size = CGSize(width: cursorX, height: containerH)
    if !reused {
        container.frame = CGRect(origin: .zero, size: size)
    } else if abs(container.bounds.size.width - size.width) > 1e-4 || abs(container.bounds.size.height - size.height) > 1e-4 {
        container.frame = CGRect(origin: container.frame.origin, size: size)
    }
    return _RenderedNode(view: container, size: size, expandsWidth: spacerCount > 0)
}

extension VStack: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let children = _flattenNodes(content, context: context.child("VStack"))
        return _layoutVStack(children: children, alignment: alignment, spacing: spacing ?? 8, proposed: context.proposedSize, context: context)
    }
}

extension LazyVStack: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let children = _flattenNodes(content, context: context.child("LazyVStack"))
        return _layoutVStack(children: children, alignment: alignment, spacing: spacing ?? 8, proposed: context.proposedSize, context: context)
    }
}

extension HStack: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let children = _flattenNodes(content, context: context.child("HStack"))
        return _layoutHStack(children: children, alignment: alignment, spacing: spacing ?? 8, proposed: context.proposedSize, context: context)
    }
}

extension LazyHStack: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let children = _flattenNodes(content, context: context.child("LazyHStack"))
        return _layoutHStack(children: children, alignment: alignment, spacing: spacing ?? 8, proposed: context.proposedSize, context: context)
    }
}

extension ZStack: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let children = _flattenNodes(content, context: context.child("ZStack"))
        let (container, reused) = context.reuseOrCreateView(as: UIView.self) {
            let v = UIView()
            v.backgroundColor = .clear
            return v
        }
        guard !children.isEmpty else {
            _reconcileSubviews(of: container, desired: [])
            return _RenderedNode(view: container, size: .zero)
        }

        let maxW = children.reduce(CGFloat(0)) { max($0, $1.size.width) }
        let maxH = children.reduce(CGFloat(0)) { max($0, $1.size.height) }
        let size = CGSize(width: maxW, height: maxH)

        for child in children {
            let origin = _alignedOrigin(childSize: child.size, containerSize: size, alignment: alignment)
            _setFrameIfChanged(child.view, to: CGRect(origin: origin, size: child.size))
        }
        _reconcileSubviews(of: container, desired: children.map(\.view))
        if !reused {
            container.frame = CGRect(origin: .zero, size: size)
        } else if abs(container.bounds.size.width - size.width) > 1e-4 || abs(container.bounds.size.height - size.height) > 1e-4 {
            container.frame = CGRect(origin: container.frame.origin, size: size)
        }
        return _RenderedNode(view: container, size: size)
    }
}

// MARK: - 2-Pass SwiftUI Layout Protocol Engine

internal protocol _OpenPeachLayoutChildProvidable {
    @MainActor func _collectLayoutChildren(
        context: _OpenPeachRenderContext,
        into out: inout [_LayoutSubviewProxy]
    )
}

@MainActor
private func _makeProposalContext(
    base: _OpenPeachRenderContext,
    proposal: ProposedViewSize
) -> _OpenPeachRenderContext {
    var ctx = base
    ctx.proposedViewSize = proposal
    let w: CGFloat
    if let pw = proposal.width {
        w = pw.isFinite ? max(0, pw) : (base.proposedSize.width > 0 ? base.proposedSize.width : 10000)
    } else {
        w = 0
    }
    let h: CGFloat
    if let ph = proposal.height {
        h = ph.isFinite ? max(0, ph) : (base.proposedSize.height > 0 ? base.proposedSize.height : 10000)
    } else {
        h = 0
    }
    ctx.proposedSize = CGSize(width: w, height: h)
    return ctx
}

@MainActor
private func _collectLayoutChildrenOf<V: View>(
    _ view: V,
    context: _OpenPeachRenderContext,
    into out: inout [_LayoutSubviewProxy]
) {
    if view is EmptyView {
        return
    }
    if let provider = view as? _OpenPeachLayoutChildProvidable {
        provider._collectLayoutChildren(context: context, into: &out)
        return
    }
    let idx = out.count
    let childBase = context
    let initialCtx = _makeProposalContext(base: childBase, proposal: .unspecified)
    let initialNode = _renderAnyView(view, context: initialCtx)
    let proxy = _LayoutSubviewProxy(index: idx, initialNode: initialNode) { proposal in
        let propCtx = _makeProposalContext(base: childBase, proposal: proposal)
        return _renderAnyView(view, context: propCtx)
    }
    out.append(proxy)
}

@MainActor
private func _collectExistentialLayoutChildren(
    _ v: any View,
    context: _OpenPeachRenderContext,
    into out: inout [_LayoutSubviewProxy]
) {
    func open<T: View>(_ concrete: T) {
        _collectLayoutChildrenOf(concrete, context: context, into: &out)
    }
    open(v)
}

extension Group: _OpenPeachLayoutChildProvidable {
    @MainActor func _collectLayoutChildren(context: _OpenPeachRenderContext, into out: inout [_LayoutSubviewProxy]) {
        _collectLayoutChildrenOf(content, context: context.child("Group"), into: &out)
    }
}

extension _ConditionalContent: _OpenPeachLayoutChildProvidable {
    @MainActor func _collectLayoutChildren(context: _OpenPeachRenderContext, into out: inout [_LayoutSubviewProxy]) {
        switch storage {
        case .trueContent(let t):
            _collectLayoutChildrenOf(t, context: context.child(.branch(true)), into: &out)
        case .falseContent(let f):
            _collectLayoutChildrenOf(f, context: context.child(.branch(false)), into: &out)
        }
    }
}

extension _ViewArray: _OpenPeachLayoutChildProvidable {
    @MainActor func _collectLayoutChildren(context: _OpenPeachRenderContext, into out: inout [_LayoutSubviewProxy]) {
        for (idx, v) in views.enumerated() {
            _collectLayoutChildrenOf(v, context: context.child("arr_\(idx)"), into: &out)
        }
    }
}

extension TupleView: _OpenPeachLayoutChildProvidable {
    @MainActor func _collectLayoutChildren(context: _OpenPeachRenderContext, into out: inout [_LayoutSubviewProxy]) {
        let mirror = Mirror(reflecting: value)
        for (idx, child) in mirror.children.enumerated() {
            if let v = child.value as? any View {
                _collectExistentialLayoutChildren(v, context: context.child(.index(idx)), into: &out)
            }
        }
    }
}

extension ForEach: _OpenPeachLayoutChildProvidable where Content: View {
    @MainActor func _collectLayoutChildren(context: _OpenPeachRenderContext, into out: inout [_LayoutSubviewProxy]) {
        var seenKeys: [String: Int] = [:]
        for element in data {
            let rawKey = String(describing: element[keyPath: idKeyPath])
            let occurrence = seenKeys[rawKey, default: 0]
            seenKeys[rawKey] = occurrence + 1
            let explicitToken = occurrence == 0 ? "fe:\(rawKey)" : "fe:\(rawKey)#dup\(occurrence)"
            let childCtx = context.child(.explicitID(explicitToken))
            _collectLayoutChildrenOf(content(element), context: childCtx, into: &out)
        }
    }
}

extension _LayoutPriorityView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var node = _renderAnyView(content, context: context.child("layoutPriority"))
        node.layoutPriority = priority
        return node
    }
}

extension _LayoutValueView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var node = _renderAnyView(content, context: context.child("layoutValue"))
        node.layoutValues[ObjectIdentifier(Key.self)] = value
        return node
    }
}

@MainActor
internal final class _LayoutHostContainerView: UIView {
    var layoutCache: Any? = nil
    var hasLayoutCache: Bool = false
}

extension _LayoutContainerView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let (container, reused) = context.reuseOrCreateView(as: _LayoutHostContainerView.self) {
            let v = _LayoutHostContainerView()
            v.backgroundColor = .clear
            return v
        }

        var proxies: [_LayoutSubviewProxy] = []
        _collectLayoutChildrenOf(content, context: context.child("Layout"), into: &proxies)
        let subviews = LayoutSubviews(proxies.map { LayoutSubview(proxy: $0) })

        let proposal: ProposedViewSize
        if let explicitProposal = context.proposedViewSize {
            proposal = explicitProposal
        } else if context.proposedSize.width > 0 || context.proposedSize.height > 0 {
            proposal = ProposedViewSize(context.proposedSize)
        } else {
            proposal = .unspecified
        }

        // 2-pass Layout protocol: makeCache / updateCache -> sizeThatFits -> placeSubviews
        var cache: L.Cache
        if reused, container.hasLayoutCache, let existing = container.layoutCache as? L.Cache {
            cache = existing
            layout.updateCache(&cache, subviews: subviews)
        } else {
            cache = layout.makeCache(subviews: subviews)
        }

        let rawSize = layout.sizeThatFits(proposal: proposal, subviews: subviews, cache: &cache)
        let safeW = rawSize.width.isFinite ? max(0, rawSize.width) : 0
        let safeH = rawSize.height.isFinite ? max(0, rawSize.height) : 0
        let finalSize = CGSize(width: safeW, height: safeH)

        let bounds = CGRect(origin: .zero, size: finalSize)
        layout.placeSubviews(in: bounds, proposal: proposal, subviews: subviews, cache: &cache)

        container.layoutCache = cache
        container.hasLayoutCache = true

        // Ensure any unplaced child still has a valid finite frame at bounds.origin
        for proxy in proxies where !proxy.wasPlaced {
            proxy.place(at: bounds.origin, anchor: .topLeading, proposal: .unspecified)
        }

        _reconcileSubviews(of: container, desired: proxies.map(\.liveView))

        if !reused {
            container.frame = CGRect(origin: .zero, size: finalSize)
        } else if abs(container.bounds.size.width - finalSize.width) > 1e-4
            || abs(container.bounds.size.height - finalSize.height) > 1e-4
        {
            container.frame = CGRect(origin: container.frame.origin, size: finalSize)
        }

        return _RenderedNode(view: container, size: finalSize)
    }
}

// MARK: - ScrollView, List, Section

extension ScrollView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let viewport = CGSize(
            width: context.proposedSize.width > 0 ? context.proposedSize.width : UIScreen.main.bounds.width,
            height: context.proposedSize.height > 0 ? context.proposedSize.height : UIScreen.main.bounds.height
        )
        let (scrollView, reused) = context.reuseOrCreateView(as: UIScrollView.self) {
            UIScrollView(frame: CGRect(origin: .zero, size: viewport))
        }
        if reused && (abs(scrollView.bounds.size.width - viewport.width) > 1e-4 || abs(scrollView.bounds.size.height - viewport.height) > 1e-4) {
            scrollView.frame = CGRect(origin: scrollView.frame.origin, size: viewport)
        }
        let showV = showsIndicators && axes.contains(.vertical)
        let showH = showsIndicators && axes.contains(.horizontal)
        if !reused || scrollView.showsVerticalScrollIndicator != showV {
            scrollView.showsVerticalScrollIndicator = showV
        }
        if !reused || scrollView.showsHorizontalScrollIndicator != showH {
            scrollView.showsHorizontalScrollIndicator = showH
        }

        let childProposal = CGSize(
            width: axes.contains(.horizontal) ? 10000 : viewport.width,
            height: axes.contains(.vertical) ? 10000 : viewport.height
        )
        let childNode = _renderAnyView(content, context: context.child("ScrollView", proposedSize: childProposal))
        _setFrameIfChanged(childNode.view, to: CGRect(origin: .zero, size: childNode.size))
        _reconcileSubviews(of: scrollView, desired: [childNode.view])
        if !reused || scrollView.contentSize != childNode.size {
            scrollView.contentSize = childNode.size
        }
        return _RenderedNode(view: scrollView, size: viewport, expandsWidth: true, expandsHeight: true)
    }
}

@MainActor
internal struct _SwiftUIListSectionData {
    var headerTitle: String?
    var footerTitle: String?
    var rows: [_RenderedNode]
}

@MainActor
internal final class _SwiftUIListDataSource: UITableViewDataSource, UITableViewDelegate {
    let sections: [_SwiftUIListSectionData]

    init(sections: [_SwiftUIListSectionData]) {
        self.sections = sections
    }

    func numberOfSections(in tableView: UITableView) -> Int {
        _ = tableView
        return sections.count
    }

    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        _ = tableView
        guard section >= 0 && section < sections.count else { return 0 }
        return sections[section].rows.count
    }

    func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        _ = tableView
        guard section >= 0 && section < sections.count else { return nil }
        return sections[section].headerTitle
    }

    func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
        _ = tableView
        guard section >= 0 && section < sections.count else { return nil }
        return sections[section].footerTitle
    }

    func tableView(_ tableView: UITableView, heightForRowAt indexPath: IndexPath) -> CGFloat {
        _ = tableView
        guard indexPath.section < sections.count,
              indexPath.row < sections[indexPath.section].rows.count
        else { return 44 }
        return max(44, sections[indexPath.section].rows[indexPath.row].size.height + 16)
    }

    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "SwiftUIRow", for: indexPath)
        let row = sections[indexPath.section].rows[indexPath.row]
        cell.textLabel?.isHidden = true
        for sub in cell.contentView.subviews where sub !== cell.textLabel && sub !== cell.detailTextLabel && sub !== cell.imageView {
            sub.removeFromSuperview()
        }
        let h = max(44, row.size.height + 16)
        row.view.frame = CGRect(
            x: 16,
            y: max(0, (h - row.size.height) / 2),
            width: row.size.width,
            height: row.size.height
        )
        cell.contentView.addSubview(row.view)
        return cell
    }
}

@MainActor
private final class _HostedTableView: UITableView {
    var retainedDataSource: _SwiftUIListDataSource?
}

internal protocol _SectionExtractable {
    @MainActor func _extractListSection(context: _OpenPeachRenderContext) -> _SwiftUIListSectionData
}

extension Section: _SectionExtractable, _OpenPeachPrimitiveRenderable where Parent: View, Content: View, Footer: View {
    @MainActor func _extractListSection(context: _OpenPeachRenderContext) -> _SwiftUIListSectionData {
        let headerTitle = (header as? Text)?.content
        let footerTitle = (footer as? Text)?.content
        let rows = _flattenNodes(content, context: context.child("Section"))
        return _SwiftUIListSectionData(headerTitle: headerTitle, footerTitle: footerTitle, rows: rows)
    }

    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var nodes: [_RenderedNode] = []
        if !(header is EmptyView) {
            nodes.append(_renderAnyView(header, context: context.child("header")))
        }
        nodes.append(contentsOf: _flattenNodes(content, context: context.child("content")))
        if !(footer is EmptyView) {
            nodes.append(_renderAnyView(footer, context: context.child("footer")))
        }
        return _layoutVStack(children: nodes, alignment: .leading, spacing: 6, proposed: context.proposedSize, context: context)
    }
}

extension List: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let viewport = CGSize(
            width: context.proposedSize.width > 0 ? context.proposedSize.width : UIScreen.main.bounds.width,
            height: context.proposedSize.height > 0 ? context.proposedSize.height : UIScreen.main.bounds.height
        )
        let rowCtx = context.child("List", proposedSize: CGSize(width: max(0, viewport.width - 64), height: 44))
        var sections: [_SwiftUIListSectionData] = []

        if let sec = content as? _SectionExtractable {
            sections.append(sec._extractListSection(context: rowCtx))
        } else {
            let mirror = Mirror(reflecting: content)
            var looseRows: [_RenderedNode] = []
            if String(describing: type(of: content)).hasPrefix("TupleView<") {
                if let tupleVal = mirror.children.first?.value {
                    let tupleMirror = Mirror(reflecting: tupleVal)
                    for (idx, item) in tupleMirror.children.enumerated() {
                        if let sec = item.value as? _SectionExtractable {
                            if !looseRows.isEmpty {
                                sections.append(_SwiftUIListSectionData(headerTitle: nil, footerTitle: nil, rows: looseRows))
                                looseRows.removeAll()
                            }
                            sections.append(sec._extractListSection(context: rowCtx.child("s\(idx)")))
                        } else if let v = item.value as? any View {
                            looseRows.append(contentsOf: _flattenExistentialView(v, context: rowCtx.child("r\(idx)")))
                        }
                    }
                }
                if !looseRows.isEmpty {
                    sections.append(_SwiftUIListSectionData(headerTitle: nil, footerTitle: nil, rows: looseRows))
                }
            } else {
                let rows = _flattenNodes(content, context: rowCtx)
                sections.append(_SwiftUIListSectionData(headerTitle: nil, footerTitle: nil, rows: rows))
            }
        }

        let (table, reused) = context.reuseOrCreateView(as: _HostedTableView.self) {
            let tv = _HostedTableView(frame: CGRect(origin: .zero, size: viewport), style: .insetGrouped)
            tv.register(UITableViewCell.self, forCellReuseIdentifier: "SwiftUIRow")
            return tv
        }
        if reused && (abs(table.bounds.size.width - viewport.width) > 1e-4 || abs(table.bounds.size.height - viewport.height) > 1e-4) {
            table.frame = CGRect(origin: table.frame.origin, size: viewport)
        }
        let ds = _SwiftUIListDataSource(sections: sections)
        table.retainedDataSource = ds
        table.dataSource = ds
        table.tableDelegate = ds
        table.reloadData()
        table.layoutIfNeeded()
        return _RenderedNode(view: table, size: viewport, expandsWidth: true, expandsHeight: true)
    }
}

// MARK: - NavigationStack, NavigationView, NavigationLink

@MainActor
private final class _HostedNavContainerView: UIView {
    let navController: UINavigationController
    init(navController: UINavigationController, frame: CGRect) {
        self.navController = navController
        super.init(frame: frame)
        addSubview(navController.view)
        navController.view.frame = bounds
        navController.view.layoutIfNeeded()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        _setFrameIfChanged(navController.view, to: bounds)
        navController.view.layoutIfNeeded()
    }
}

extension NavigationStack: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        _renderNavigationContainer(rootView: root, pathKey: "NavigationStack", context: context)
    }
}

extension NavigationView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        _renderNavigationContainer(rootView: content, pathKey: "NavigationView", context: context)
    }
}

@MainActor
private func _renderNavigationContainer<Root: View>(
    rootView: Root,
    pathKey: String,
    context: _OpenPeachRenderContext
) -> _RenderedNode {
    let viewport = CGSize(
        width: context.proposedSize.width > 0 ? context.proposedSize.width : UIScreen.main.bounds.width,
        height: context.proposedSize.height > 0 ? context.proposedSize.height : UIScreen.main.bounds.height
    )
    let navBox = context.stateStore.stateBox(
        forKey: "\(context.structuralID.pathKey)/\(pathKey).navController",
        initialValue: UINavigationController(),
        onInvalidate: context.onInvalidate
    )
    let nav = navBox.value

    let rootVC: UIViewController
    if let existingRoot = nav.viewControllers.first {
        rootVC = existingRoot
    } else {
        rootVC = UIViewController()
        nav.setViewControllers([rootVC], animated: false)
    }

    let sink = _NavigationMetadataSink()
    var innerCtx = context.child(pathKey, proposedSize: CGSize(width: viewport.width, height: max(0, viewport.height - UINavigationBar.standardHeight)))
    innerCtx.navigationController = nav
    innerCtx.navigationSink = sink

    let renderedRoot = _renderAnyView(rootView, context: innerCtx)
    sink.apply(to: rootVC)

    // Reconcile rendered root view into rootVC.view in place
    _setFrameIfChanged(renderedRoot.view, to: CGRect(origin: .zero, size: renderedRoot.size))
    _reconcileSubviews(of: rootVC.view, desired: [renderedRoot.view])

    let (container, reused) = context.reuseOrCreateView(as: _HostedNavContainerView.self) {
        _HostedNavContainerView(navController: nav, frame: CGRect(origin: .zero, size: viewport))
    }
    if reused && (abs(container.bounds.size.width - viewport.width) > 1e-4 || abs(container.bounds.size.height - viewport.height) > 1e-4) {
        container.frame = CGRect(origin: container.frame.origin, size: viewport)
    }
    return _RenderedNode(view: container, size: viewport, expandsWidth: true, expandsHeight: true)
}

extension NavigationLink: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var labelCtx = context.child("NavLinkLabel")
        labelCtx.foregroundColor = context.tintColor
        let labelNode = _renderAnyView(label, context: labelCtx)

        let (interactive, reused) = context.reuseOrCreateView(as: _OpenPeachInteractiveView.self) {
            let v = _OpenPeachInteractiveView(frame: CGRect(origin: .zero, size: labelNode.size))
            v.backgroundColor = .clear
            let tap = UITapGestureRecognizer { [weak v] _ in
                v?.triggerTap()
            }
            v.addGestureRecognizer(tap)
            return v
        }
        if reused && (abs(interactive.bounds.size.width - labelNode.size.width) > 1e-4 || abs(interactive.bounds.size.height - labelNode.size.height) > 1e-4) {
            interactive.frame = CGRect(origin: interactive.frame.origin, size: labelNode.size)
        }
        _setFrameIfChanged(labelNode.view, to: CGRect(origin: .zero, size: labelNode.size))
        _reconcileSubviews(of: interactive, desired: [labelNode.view])

        let nav = context.navigationController
        let destBuilder = destination
        let capturedEnvironment = context.environment
        interactive.onTapAction = {
            MainActor.assumeIsolated {
                guard let nav else { return }
                let hostVC = UIHostingController(rootView: destBuilder())
                hostVC.hostingView._inheritedEnvironment = capturedEnvironment
                nav.pushViewController(hostVC, animated: true)
            }
        }

        return _RenderedNode(view: interactive, size: labelNode.size)
    }
}

// MARK: - Controls: Button, Toggle, TextField, SecureField, ProgressView

extension Button: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var labelCtx = context.child("ButtonLabel")
        labelCtx.foregroundColor = context.tintColor
        let labelNode = _renderAnyView(label, context: labelCtx)

        let hitW = max(44, labelNode.size.width + 16)
        let hitH = max(36, labelNode.size.height + 12)
        let size = CGSize(width: hitW, height: hitH)

        let (btnView, reused) = context.reuseOrCreateView(as: _OpenPeachInteractiveView.self) {
            let v = _OpenPeachInteractiveView(frame: CGRect(origin: .zero, size: size))
            v.backgroundColor = .clear
            let tap = UITapGestureRecognizer { [weak v] _ in
                v?.triggerTap()
            }
            v.addGestureRecognizer(tap)
            return v
        }
        if reused && (abs(btnView.bounds.size.width - size.width) > 1e-4 || abs(btnView.bounds.size.height - size.height) > 1e-4) {
            btnView.frame = CGRect(origin: btnView.frame.origin, size: size)
        }
        let isEnabled = context.environment.isEnabled
        if !reused || btnView.isUserInteractionEnabled != isEnabled {
            btnView.isUserInteractionEnabled = isEnabled
        }
        let targetAlpha: CGFloat = isEnabled ? 1.0 : 0.4
        if !reused || abs(btnView.alpha - targetAlpha) > 1e-5 {
            btnView.alpha = targetAlpha
        }

        _setFrameIfChanged(labelNode.view, to: CGRect(
            x: (hitW - labelNode.size.width) / 2,
            y: (hitH - labelNode.size.height) / 2,
            width: labelNode.size.width,
            height: labelNode.size.height
        ))
        _reconcileSubviews(of: btnView, desired: [labelNode.view])

        let handler = action
        btnView.onTapAction = {
            guard isEnabled else { return }
            handler()
        }
        return _RenderedNode(view: btnView, size: size)
    }
}

extension Toggle: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let labelNode = _renderAnyView(label, context: context.child("ToggleLabel"))
        let (uiSwitch, switchReused) = context.reuseOrCreateView(
            for: context.structuralID.child("ToggleSwitch"),
            as: UISwitch.self
        ) {
            UISwitch(frame: CGRect(origin: .zero, size: UISwitch.defaultSize))
        }
        if !switchReused || uiSwitch.isOn != isOn.wrappedValue {
            uiSwitch.setOn(isOn.wrappedValue, animated: false)
        }
        if !switchReused || uiSwitch.onTintColor != context.tintColor {
            uiSwitch.onTintColor = context.tintColor
        }
        if !switchReused || uiSwitch.isEnabled != context.environment.isEnabled {
            uiSwitch.isEnabled = context.environment.isEnabled
        }
        let binding = isOn
        uiSwitch.onValueChanged = { sw in
            binding.wrappedValue = sw.isOn
        }

        let spacing: CGFloat = 12
        let w = max(labelNode.size.width + spacing + UISwitch.defaultSize.width, min(context.proposedSize.width, 320))
        let h = max(labelNode.size.height, UISwitch.defaultSize.height)
        let size = CGSize(width: w, height: h)
        let (container, reused) = context.reuseOrCreateView(as: UIView.self) {
            let v = UIView(frame: CGRect(origin: .zero, size: size))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - w) > 1e-4 || abs(container.bounds.size.height - h) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: size)
        }

        _setFrameIfChanged(labelNode.view, to: CGRect(
            x: 0,
            y: (h - labelNode.size.height) / 2,
            width: labelNode.size.width,
            height: labelNode.size.height
        ))
        _setFrameIfChanged(uiSwitch, to: CGRect(
            x: w - UISwitch.defaultSize.width,
            y: (h - UISwitch.defaultSize.height) / 2,
            width: UISwitch.defaultSize.width,
            height: UISwitch.defaultSize.height
        ))
        _reconcileSubviews(of: container, desired: [labelNode.view, uiSwitch])
        return _RenderedNode(view: container, size: size)
    }
}

extension TextField: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let w = context.proposedSize.width > 0 ? min(context.proposedSize.width, 320) : 220
        let h: CGFloat = 36
        let size = CGSize(width: w, height: h)
        let (box, reused) = context.reuseOrCreateView(as: UIView.self) {
            let v = UIView(frame: CGRect(origin: .zero, size: size))
            v.backgroundColor = .secondarySystemBackground
            v.layer.cornerRadius = 8
            v.layer.borderWidth = 0.5
            v.layer.borderColor = UIColor.separator.cgColor
            return v
        }
        if reused && (abs(box.bounds.size.width - w) > 1e-4 || abs(box.bounds.size.height - h) > 1e-4) {
            box.frame = CGRect(origin: box.frame.origin, size: size)
        }

        let (label, labelReused) = context.reuseOrCreateView(
            for: context.structuralID.child("TextFieldLabel"),
            as: UILabel.self
        ) {
            UILabel(frame: CGRect(x: 10, y: 0, width: max(0, w - 20), height: h))
        }
        _setFrameIfChanged(label, to: CGRect(x: 10, y: 0, width: max(0, w - 20), height: h))
        let current = text.wrappedValue
        let targetText = current.isEmpty ? placeholder : current
        let targetColor: UIColor = current.isEmpty ? .placeholderText : context.foregroundColor
        if !labelReused || label.text != targetText {
            label.text = targetText
        }
        if !labelReused || label.textColor != targetColor {
            label.textColor = targetColor
        }
        if !labelReused || label.font != context.font.uiFont {
            label.font = context.font.uiFont
        }
        _reconcileSubviews(of: box, desired: [label])
        return _RenderedNode(view: box, size: size)
    }
}

extension SecureField: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let w = context.proposedSize.width > 0 ? min(context.proposedSize.width, 320) : 220
        let h: CGFloat = 36
        let size = CGSize(width: w, height: h)
        let (box, reused) = context.reuseOrCreateView(as: UIView.self) {
            let v = UIView(frame: CGRect(origin: .zero, size: size))
            v.backgroundColor = .secondarySystemBackground
            v.layer.cornerRadius = 8
            v.layer.borderWidth = 0.5
            v.layer.borderColor = UIColor.separator.cgColor
            return v
        }
        if reused && (abs(box.bounds.size.width - w) > 1e-4 || abs(box.bounds.size.height - h) > 1e-4) {
            box.frame = CGRect(origin: box.frame.origin, size: size)
        }

        let (label, labelReused) = context.reuseOrCreateView(
            for: context.structuralID.child("SecureFieldLabel"),
            as: UILabel.self
        ) {
            UILabel(frame: CGRect(x: 10, y: 0, width: max(0, w - 20), height: h))
        }
        _setFrameIfChanged(label, to: CGRect(x: 10, y: 0, width: max(0, w - 20), height: h))
        let current = text.wrappedValue
        let targetText = current.isEmpty ? placeholder : String(repeating: "•", count: current.count)
        let targetColor: UIColor = current.isEmpty ? .placeholderText : context.foregroundColor
        if !labelReused || label.text != targetText {
            label.text = targetText
        }
        if !labelReused || label.textColor != targetColor {
            label.textColor = targetColor
        }
        if !labelReused || label.font != context.font.uiFont {
            label.font = context.font.uiFont
        }
        _reconcileSubviews(of: box, desired: [label])
        return _RenderedNode(view: box, size: size)
    }
}

extension ProgressView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let w = context.proposedSize.width > 0 ? min(context.proposedSize.width, 240) : 160
        let h: CGFloat = 6
        let size = CGSize(width: w, height: h)
        let (track, reused) = context.reuseOrCreateView(as: UIView.self) {
            let v = UIView(frame: CGRect(origin: .zero, size: size))
            v.backgroundColor = .systemFill
            v.layer.cornerRadius = h / 2
            v.clipsToBounds = true
            return v
        }
        if reused && (abs(track.bounds.size.width - w) > 1e-4 || abs(track.bounds.size.height - h) > 1e-4) {
            track.frame = CGRect(origin: track.frame.origin, size: size)
        }
        let ratio = value.map { max(0, min(1, $0 / max(0.0001, total))) } ?? 0.5
        let fillRect = CGRect(x: 0, y: 0, width: w * CGFloat(ratio), height: h)
        let (fill, fillReused) = context.reuseOrCreateView(
            for: context.structuralID.child("ProgressFill"),
            as: UIView.self
        ) {
            let v = UIView(frame: fillRect)
            v.backgroundColor = context.tintColor
            return v
        }
        _setFrameIfChanged(fill, to: fillRect)
        if !fillReused || fill.backgroundColor != context.tintColor {
            fill.backgroundColor = context.tintColor
        }
        _reconcileSubviews(of: track, desired: [fill])
        return _RenderedNode(view: track, size: size)
    }
}

extension GeometryReader: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let size = CGSize(
            width: context.proposedSize.width > 0 ? context.proposedSize.width : UIScreen.main.bounds.width,
            height: context.proposedSize.height > 0 ? context.proposedSize.height : UIScreen.main.bounds.height
        )
        let (container, reused) = context.reuseOrCreateView(as: UIView.self) {
            let v = UIView(frame: CGRect(origin: .zero, size: size))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - size.width) > 1e-4 || abs(container.bounds.size.height - size.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: size)
        }
        let proxy = GeometryProxy(size: size)
        let coordView = context.anchorCoordinateView ?? container
        let child = _OpenPeachGeometryProxyContext.withCoordinateView(coordView) {
            _renderAnyView(content(proxy), context: context.child("GeometryReader", proposedSize: size))
        }
        _setFrameIfChanged(child.view, to: CGRect(origin: .zero, size: child.size))
        _reconcileSubviews(of: container, desired: [child.view])
        return _RenderedNode(view: container, size: size, expandsWidth: true, expandsHeight: true)
    }
}

// MARK: - Modifier Render Conformances

extension _ViewModifier_Content: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        _renderContent(context)
    }
}

extension ModifiedContent: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let baseContent = content
        let placeholder = _ViewModifier_Content<Modifier> { ctx in
            _renderAnyView(baseContent, context: ctx)
        }
        return _renderAnyView(modifier.body(content: placeholder), context: context.child("Mod"))
    }
}

extension _FrameModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var childProposal = context.proposedSize
        if let width { childProposal.width = width }
        else if let maxWidth, maxWidth.isFinite { childProposal.width = min(childProposal.width, maxWidth) }
        if let height { childProposal.height = height }
        else if let maxHeight, maxHeight.isFinite { childProposal.height = min(childProposal.height, maxHeight) }

        let child = _renderAnyView(content, context: context.child("frame", proposedSize: childProposal))

        var finalW = width ?? child.size.width
        if let minWidth { finalW = max(finalW, minWidth) }
        if let maxWidth {
            if maxWidth == .infinity {
                finalW = max(finalW, context.proposedSize.width)
            } else {
                finalW = min(finalW, maxWidth)
            }
        }

        var finalH = height ?? child.size.height
        if let minHeight { finalH = max(finalH, minHeight) }
        if let maxHeight {
            if maxHeight == .infinity {
                finalH = max(finalH, context.proposedSize.height)
            } else {
                finalH = min(finalH, maxHeight)
            }
        }

        let finalSize = CGSize(width: finalW, height: finalH)
        let (container, reused) = context.reuseOrCreateView(as: UIView.self) {
            let v = UIView(frame: CGRect(origin: .zero, size: finalSize))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - finalSize.width) > 1e-4 || abs(container.bounds.size.height - finalSize.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: finalSize)
        }
        let childSize = CGSize(
            width: child.expandsWidth ? finalW : child.size.width,
            height: child.expandsHeight ? finalH : child.size.height
        )
        let origin = _alignedOrigin(childSize: childSize, containerSize: finalSize, alignment: alignment)
        _setFrameIfChanged(child.view, to: CGRect(origin: origin, size: childSize))
        child.view.layoutIfNeeded()
        _reconcileSubviews(of: container, desired: [child.view])
        var node = _RenderedNode(view: container, size: finalSize)
        node.layoutPriority = child.layoutPriority
        node.layoutValues = child.layoutValues
        node.viewSpacing = child.viewSpacing
        return node
    }
}

extension _PaddingModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let innerProposal = CGSize(
            width: max(0, context.proposedSize.width - insets.leading - insets.trailing),
            height: max(0, context.proposedSize.height - insets.top - insets.bottom)
        )
        let child = _renderAnyView(content, context: context.child("pad", proposedSize: innerProposal))
        let finalSize = CGSize(
            width: child.size.width + insets.leading + insets.trailing,
            height: child.size.height + insets.top + insets.bottom
        )
        let (container, reused) = context.reuseOrCreateView(as: UIView.self) {
            let v = UIView(frame: CGRect(origin: .zero, size: finalSize))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - finalSize.width) > 1e-4 || abs(container.bounds.size.height - finalSize.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: finalSize)
        }
        _setFrameIfChanged(child.view, to: CGRect(origin: CGPoint(x: insets.leading, y: insets.top), size: child.size))
        _reconcileSubviews(of: container, desired: [child.view])
        var node = _RenderedNode(view: container, size: finalSize)
        node.layoutPriority = child.layoutPriority
        node.layoutValues = child.layoutValues
        node.viewSpacing = child.viewSpacing
        return node
    }
}

extension _BackgroundModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("bgContent"))
        let bg = _renderAnyView(_background, context: context.child("bg", proposedSize: child.size))
        let (container, reused) = context.reuseOrCreateView(as: UIView.self) {
            let v = UIView(frame: CGRect(origin: .zero, size: child.size))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - child.size.width) > 1e-4 || abs(container.bounds.size.height - child.size.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: child.size)
        }
        let bgSize = CGSize(
            width: bg.expandsWidth ? child.size.width : bg.size.width,
            height: bg.expandsHeight ? child.size.height : bg.size.height
        )
        let bgOrigin = _alignedOrigin(childSize: bgSize, containerSize: child.size, alignment: alignment)
        _setFrameIfChanged(bg.view, to: CGRect(origin: bgOrigin, size: bgSize))
        bg.view.layoutIfNeeded()
        _setFrameIfChanged(child.view, to: CGRect(origin: .zero, size: child.size))
        _reconcileSubviews(of: container, desired: [bg.view, child.view])
        var node = _RenderedNode(view: container, size: child.size)
        node.layoutPriority = child.layoutPriority
        node.layoutValues = child.layoutValues
        node.viewSpacing = child.viewSpacing
        return node
    }
}

extension _OverlayModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("ovContent"))
        let ov = _renderAnyView(overlay, context: context.child("ov", proposedSize: child.size))
        let (container, reused) = context.reuseOrCreateView(as: UIView.self) {
            let v = UIView(frame: CGRect(origin: .zero, size: child.size))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - child.size.width) > 1e-4 || abs(container.bounds.size.height - child.size.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: child.size)
        }
        _setFrameIfChanged(child.view, to: CGRect(origin: .zero, size: child.size))
        let ovSize = CGSize(
            width: ov.expandsWidth ? child.size.width : ov.size.width,
            height: ov.expandsHeight ? child.size.height : ov.size.height
        )
        let ovOrigin = _alignedOrigin(childSize: ovSize, containerSize: child.size, alignment: alignment)
        _setFrameIfChanged(ov.view, to: CGRect(origin: ovOrigin, size: ovSize))
        ov.view.layoutIfNeeded()
        _reconcileSubviews(of: container, desired: [child.view, ov.view])
        var node = _RenderedNode(view: container, size: child.size)
        node.layoutPriority = child.layoutPriority
        node.layoutValues = child.layoutValues
        node.viewSpacing = child.viewSpacing
        return node
    }
}

extension _ContextModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var next = context
        mutateContext(&next)
        return _renderAnyView(content, context: next)
    }
}

private func _transformsDiffer(_ a: CATransform3D, _ b: CATransform3D) -> Bool {
    let eps: CGFloat = 1e-6
    return abs(a.m11 - b.m11) > eps || abs(a.m12 - b.m12) > eps || abs(a.m13 - b.m13) > eps || abs(a.m14 - b.m14) > eps
        || abs(a.m21 - b.m21) > eps || abs(a.m22 - b.m22) > eps || abs(a.m23 - b.m23) > eps || abs(a.m24 - b.m24) > eps
        || abs(a.m31 - b.m31) > eps || abs(a.m32 - b.m32) > eps || abs(a.m33 - b.m33) > eps || abs(a.m34 - b.m34) > eps
        || abs(a.m41 - b.m41) > eps || abs(a.m42 - b.m42) > eps || abs(a.m43 - b.m43) > eps || abs(a.m44 - b.m44) > eps
}

private func _isTransformFinite(_ t: CATransform3D) -> Bool {
    t.m11.isFinite && t.m12.isFinite && t.m13.isFinite && t.m14.isFinite
        && t.m21.isFinite && t.m22.isFinite && t.m23.isFinite && t.m24.isFinite
        && t.m31.isFinite && t.m32.isFinite && t.m33.isFinite && t.m34.isFinite
        && t.m41.isFinite && t.m42.isFinite && t.m43.isFinite && t.m44.isFinite
}

@MainActor
private func _attachTransitionAnimations(
    effects: [_OpenPeachAnyTransition._Effect],
    isRemoval: Bool,
    animation: Animation,
    layer: CALayer,
    size: CGSize,
    containerSize: CGSize,
    sampledPresentation: CALayer?
) -> [String] {
    let spanW = max(1.0, containerSize.width > 0 ? containerSize.width : (size.width > 0 ? size.width : 320.0))
    let spanH = max(1.0, containerSize.height > 0 ? containerSize.height : (size.height > 0 ? size.height : 200.0))
    var keys: [String] = []

    let presOpacity = sampledPresentation?.opacity
    let presTx = sampledPresentation?.transform.m41
    let presTy = sampledPresentation?.transform.m42
    let presScale = sampledPresentation?.transform.m11

    for effect in effects {
        switch effect {
        case .identity:
            break
        case .opacity:
            let key = "swiftui.transition.opacity"
            let modelOpacity = Double(layer.opacity)
            let fromVal: Double = isRemoval ? Double(presOpacity ?? layer.opacity) : Double(presOpacity ?? 0.0)
            let toVal: Double = isRemoval ? 0.0 : modelOpacity
            let caAnim = animation.makeCAAnimation(keyPath: "opacity", from: fromVal, to: toVal)
            if isRemoval {
                caAnim.fillMode = .forwards
                caAnim.isRemovedOnCompletion = false
            }
            layer.add(caAnim, forKey: key)
            keys.append(key)
        case let .scale(scaleFactor, _):
            let key = "swiftui.transition.scale"
            let safeScale = scaleFactor.isFinite ? max(0.001, Double(scaleFactor)) : 0.01
            let currentScale = (presScale != nil && presScale!.isFinite && presScale! > 0) ? Double(presScale!) : (isRemoval ? 1.0 : safeScale)
            let fromVal: Double = currentScale
            let toVal: Double = isRemoval ? safeScale : 1.0
            let caAnim = animation.makeCAAnimation(keyPath: "transform.scale", from: fromVal, to: toVal)
            if isRemoval {
                caAnim.fillMode = .forwards
                caAnim.isRemovedOnCompletion = false
            }
            layer.add(caAnim, forKey: key)
            keys.append(key)
        case .slide:
            let key = "swiftui.transition.translation.x"
            let fromVal: Double
            let toVal: Double
            if isRemoval {
                fromVal = (presTx != nil && presTx!.isFinite) ? Double(presTx!) : 0.0
                toVal = Double(spanW)
            } else {
                fromVal = (presTx != nil && presTx!.isFinite) ? Double(presTx!) : Double(-spanW)
                toVal = 0.0
            }
            let caAnim = animation.makeCAAnimation(keyPath: "transform.translation.x", from: fromVal, to: toVal)
            if isRemoval {
                caAnim.fillMode = .forwards
                caAnim.isRemovedOnCompletion = false
            }
            layer.add(caAnim, forKey: key)
            keys.append(key)
        case let .move(edge):
            switch edge {
            case .leading, .trailing:
                let key = "swiftui.transition.translation.x"
                let edgeX: Double = (edge == .leading) ? Double(-spanW) : Double(spanW)
                let fromVal: Double = isRemoval
                    ? ((presTx != nil && presTx!.isFinite) ? Double(presTx!) : 0.0)
                    : ((presTx != nil && presTx!.isFinite) ? Double(presTx!) : edgeX)
                let toVal: Double = isRemoval ? edgeX : 0.0
                let caAnim = animation.makeCAAnimation(keyPath: "transform.translation.x", from: fromVal, to: toVal)
                if isRemoval {
                    caAnim.fillMode = .forwards
                    caAnim.isRemovedOnCompletion = false
                }
                layer.add(caAnim, forKey: key)
                keys.append(key)
            case .top, .bottom:
                let key = "swiftui.transition.translation.y"
                let edgeY: Double = (edge == .top) ? Double(-spanH) : Double(spanH)
                let fromVal: Double = isRemoval
                    ? ((presTy != nil && presTy!.isFinite) ? Double(presTy!) : 0.0)
                    : ((presTy != nil && presTy!.isFinite) ? Double(presTy!) : edgeY)
                let toVal: Double = isRemoval ? edgeY : 0.0
                let caAnim = animation.makeCAAnimation(keyPath: "transform.translation.y", from: fromVal, to: toVal)
                if isRemoval {
                    caAnim.fillMode = .forwards
                    caAnim.isRemovedOnCompletion = false
                }
                layer.add(caAnim, forKey: key)
                keys.append(key)
            }
        case let .offset(dx, dy):
            if abs(dx) > 1e-6 || (presTx != nil && abs(presTx!) > 1e-6) {
                let key = "swiftui.transition.translation.x"
                let fromVal: Double = isRemoval
                    ? ((presTx != nil && presTx!.isFinite) ? Double(presTx!) : 0.0)
                    : ((presTx != nil && presTx!.isFinite) ? Double(presTx!) : Double(dx))
                let toVal: Double = isRemoval ? Double(dx) : 0.0
                let caAnim = animation.makeCAAnimation(keyPath: "transform.translation.x", from: fromVal, to: toVal)
                if isRemoval {
                    caAnim.fillMode = .forwards
                    caAnim.isRemovedOnCompletion = false
                }
                layer.add(caAnim, forKey: key)
                keys.append(key)
            }
            if abs(dy) > 1e-6 || (presTy != nil && abs(presTy!) > 1e-6) {
                let key = "swiftui.transition.translation.y"
                let fromVal: Double = isRemoval
                    ? ((presTy != nil && presTy!.isFinite) ? Double(presTy!) : 0.0)
                    : ((presTy != nil && presTy!.isFinite) ? Double(presTy!) : Double(dy))
                let toVal: Double = isRemoval ? Double(dy) : 0.0
                let caAnim = animation.makeCAAnimation(keyPath: "transform.translation.y", from: fromVal, to: toVal)
                if isRemoval {
                    caAnim.fillMode = .forwards
                    caAnim.isRemovedOnCompletion = false
                }
                layer.add(caAnim, forKey: key)
                keys.append(key)
            }
        }
    }
    return keys
}

extension _LayerModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var child = _renderAnyView(content, context: context.child("layerMod"))
        let layer = child.view.layer
        let path = context.structuralID.pathKey
        let prev = context.stateStore.layerSnapshots[path]

        // Sample presentation/previous state BEFORE mutating the reused layer's model properties.
        let sampledPres = (prev != nil && context.activeAnimation != nil) ? prev?.lastLayer?.presentation() : nil
        let fromOpacity = sampledPres?.opacity ?? prev?.opacity ?? layer.opacity
        let fromTransform = (sampledPres != nil && _isTransformFinite(sampledPres!.transform))
            ? sampledPres!.transform
            : (prev?.transform ?? layer.transform)
        let fromCornerRadius = sampledPres?.cornerRadius ?? prev?.cornerRadius ?? layer.cornerRadius
        let fromBorderWidth = sampledPres?.borderWidth ?? prev?.borderWidth ?? layer.borderWidth
        let fromZPosition = sampledPres?.zPosition ?? prev?.zPosition ?? layer.zPosition

        if let transformEffect {
            let base = child.accumulatedTransform ?? .identity
            let nextAffine = transformEffect(base)
            child.accumulatedTransform = nextAffine
            let next3D = CATransform3DMakeAffineTransform(nextAffine)
            if _transformsDiffer(layer.transform, next3D) {
                layer.transform = next3D
            }
        }
        applyToView(child.view, child.size)

        var activeKeys: Set<String> = []

        if let prev, let anim = context.activeAnimation {
            if abs(fromOpacity - layer.opacity) > 1e-5 {
                let key = "swiftui.opacity"
                if prev.activeKeys.contains(key) {
                    prev.lastLayer?.removeAnimation(forKey: key)
                }
                let caAnim = anim.makeCAAnimation(
                    keyPath: "opacity",
                    from: Double(fromOpacity),
                    to: Double(layer.opacity)
                )
                layer.add(caAnim, forKey: key)
                activeKeys.insert(key)
            }

            if _transformsDiffer(fromTransform, layer.transform) && _isTransformFinite(layer.transform) {
                let key = "swiftui.transform"
                if prev.activeKeys.contains(key) {
                    prev.lastLayer?.removeAnimation(forKey: key)
                }
                let caAnim = anim.makeCAAnimation(
                    keyPath: "transform",
                    from: fromTransform,
                    to: layer.transform
                )
                layer.add(caAnim, forKey: key)
                activeKeys.insert(key)
            }

            if abs(fromCornerRadius - layer.cornerRadius) > 1e-5 {
                let key = "swiftui.cornerRadius"
                if prev.activeKeys.contains(key) {
                    prev.lastLayer?.removeAnimation(forKey: key)
                }
                let caAnim = anim.makeCAAnimation(
                    keyPath: "cornerRadius",
                    from: Double(fromCornerRadius),
                    to: Double(layer.cornerRadius)
                )
                layer.add(caAnim, forKey: key)
                activeKeys.insert(key)
            }

            if abs(fromBorderWidth - layer.borderWidth) > 1e-5 {
                let key = "swiftui.borderWidth"
                if prev.activeKeys.contains(key) {
                    prev.lastLayer?.removeAnimation(forKey: key)
                }
                let caAnim = anim.makeCAAnimation(
                    keyPath: "borderWidth",
                    from: Double(fromBorderWidth),
                    to: Double(layer.borderWidth)
                )
                layer.add(caAnim, forKey: key)
                activeKeys.insert(key)
            }

            if abs(fromZPosition - layer.zPosition) > 1e-5 {
                let key = "swiftui.zPosition"
                if prev.activeKeys.contains(key) {
                    prev.lastLayer?.removeAnimation(forKey: key)
                }
                let caAnim = anim.makeCAAnimation(
                    keyPath: "zPosition",
                    from: Double(fromZPosition),
                    to: Double(layer.zPosition)
                )
                layer.add(caAnim, forKey: key)
                activeKeys.insert(key)
            }
        }

        context.stateStore.recordLayerSnapshot(
            _LayerAnimSnapshot(
                opacity: layer.opacity,
                transform: layer.transform,
                cornerRadius: layer.cornerRadius,
                borderWidth: layer.borderWidth,
                zPosition: layer.zPosition,
                position: layer.position,
                bounds: layer.bounds,
                lastLayer: layer,
                activeKeys: activeKeys
            ),
            forKey: path
        )
        return child
    }
}

extension _AnimationModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let key = "\(context.structuralID.pathKey)#animValue"
        var next = context.child("animValue")
        if let prev = context.stateStore.animationValues[key] as? Value {
            if prev != value {
                next.activeAnimation = animation
            }
        }
        context.stateStore.recordAnimationValue(value, forKey: key)
        return _renderAnyView(content, context: next)
    }
}

extension _ImplicitAnimationModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var next = context.child("animImplicit")
        next.activeAnimation = animation
        return _renderAnyView(content, context: next)
    }
}

extension _TransitionModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let path = context.structuralPath
        let child = _renderAnyView(content, context: context.child("transition"))
        let record = _MountedTransitionRecord(
            path: path,
            transition: transition,
            view: child.view,
            size: child.size,
            containerSize: context.proposedSize
        )

        let wasMounted = context.stateStore.mountedTransitions[path] != nil
        let exiting = context.stateStore.exitingTransitions.removeValue(forKey: path)

        if let exiting {
            // Interrupted mid-flight removal: sample presentation, cancel removal ops cleanly,
            // remove ghost view (zero orphan layers), and retarget insertion from current state.
            let sampled = exiting.view.layer.presentation()
            for key in exiting.activeKeys {
                exiting.view.layer.removeAnimation(forKey: key)
            }
            exiting.view.layer.removeAllAnimations()
            exiting.view.removeFromSuperview()

            if let anim = transition.associatedAnimation ?? context.activeAnimation {
                record.activeKeys = _attachTransitionAnimations(
                    effects: transition.insertionEffects,
                    isRemoval: false,
                    animation: anim,
                    layer: child.view.layer,
                    size: child.size,
                    containerSize: context.proposedSize,
                    sampledPresentation: sampled
                )
            }
        } else if !wasMounted && !context.isInitialRender {
            if let anim = transition.associatedAnimation ?? context.activeAnimation {
                record.activeKeys = _attachTransitionAnimations(
                    effects: transition.insertionEffects,
                    isRemoval: false,
                    animation: anim,
                    layer: child.view.layer,
                    size: child.size,
                    containerSize: context.proposedSize,
                    sampledPresentation: nil
                )
            }
        } else if let prevMounted = context.stateStore.mountedTransitions[path] {
            record.activeKeys = prevMounted.activeKeys
        }

        context.transitionSink?.mounted[path] = record
        return child
    }
}

extension _OpenPeachTimelineView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let initialDate = schedule.entries(from: Date(), mode: .normal).first(where: { _ in true }) ?? Date()
        let driver = context.stateStore.timelineDriver(forKey: context.structuralPath, initialDate: initialDate)
        driver.configure(schedule: schedule, onInvalidate: context.onInvalidate)
        let tlContext = TimelineViewDefaultContext(date: driver.currentDate, cadence: driver.currentCadence)
        return _renderAnyView(content(tlContext), context: context.child("timeline"))
    }
}

extension _OpenPeachCanvas: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let fallbackW = (context.proposedSize.width.isFinite && context.proposedSize.width > 0)
            ? context.proposedSize.width
            : UIScreen.main.bounds.width
        let fallbackH = (context.proposedSize.height.isFinite && context.proposedSize.height > 0)
            ? context.proposedSize.height
            : UIScreen.main.bounds.height

        let resolvedW: CGFloat
        let resolvedH: CGFloat
        if let prop = context.proposedViewSize {
            if let w = prop.width {
                resolvedW = w.isFinite ? max(0, w) : max(0, fallbackW)
            } else {
                resolvedW = 10
            }
            if let h = prop.height {
                resolvedH = h.isFinite ? max(0, h) : max(0, fallbackH)
            } else {
                resolvedH = 10
            }
        } else {
            resolvedW = context.proposedSize.width.isFinite ? max(0, context.proposedSize.width) : fallbackW
            resolvedH = context.proposedSize.height.isFinite ? max(0, context.proposedSize.height) : fallbackH
        }
        let size = CGSize(
            width: resolvedW.isFinite ? max(0, resolvedW) : 0,
            height: resolvedH.isFinite ? max(0, resolvedH) : 0
        )

        let (view, reused) = context.reuseOrCreateView(as: UIView.self) {
            let v = UIView(frame: CGRect(origin: .zero, size: size))
            v.backgroundColor = .clear
            v.clipsToBounds = true
            return v
        }
        if reused && (abs(view.bounds.size.width - size.width) > 1e-4 || abs(view.bounds.size.height - size.height) > 1e-4) {
            view.frame = CGRect(origin: view.frame.origin, size: size)
        }
        view.isOpaque = opaque

        let buffer = GraphicsContext._GraphicsContextBuffer()
        var ctx = GraphicsContext(clipBoundingRect: CGRect(origin: .zero, size: size), buffer: buffer)
        renderer(&ctx, size)
        view.layer.openPeachContent = buffer.commands.isEmpty ? .none : .canvas(buffer.commands)
        return _RenderedNode(view: view, size: size, expandsWidth: true, expandsHeight: true)
    }
}

extension _ClipShapeModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context)
        let rect = CGRect(origin: .zero, size: child.size)
        let maskLayer: CAShapeLayer
        if let existing = child.view.layer.mask as? CAShapeLayer {
            maskLayer = existing
        } else {
            maskLayer = CAShapeLayer()
            child.view.layer.mask = maskLayer
        }
        if maskLayer.frame != rect {
            maskLayer.frame = rect
        }
        maskLayer.path = shape.path(in: rect).cgPath
        if !child.view.clipsToBounds {
            child.view.clipsToBounds = true
        }
        return child
    }
}

extension _TapGestureModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("tapGesture"))
        let requiredTaps = max(1, count)
        let (wrapper, reused) = context.reuseOrCreateView(as: _OpenPeachInteractiveView.self) {
            let v = _OpenPeachInteractiveView(frame: CGRect(origin: .zero, size: child.size))
            v.backgroundColor = .clear
            let tap = UITapGestureRecognizer { [weak v] _ in
                v?.triggerTap()
            }
            tap.numberOfTapsRequired = requiredTaps
            v.addGestureRecognizer(tap)
            return v
        }
        if reused && (abs(wrapper.bounds.size.width - child.size.width) > 1e-4 || abs(wrapper.bounds.size.height - child.size.height) > 1e-4) {
            wrapper.frame = CGRect(origin: wrapper.frame.origin, size: child.size)
        }
        if let tap = wrapper.gestureRecognizers?.first(where: { $0 is UITapGestureRecognizer }) as? UITapGestureRecognizer,
           tap.numberOfTapsRequired != requiredTaps {
            tap.numberOfTapsRequired = requiredTaps
        }
        _setFrameIfChanged(child.view, to: CGRect(origin: .zero, size: child.size))
        _reconcileSubviews(of: wrapper, desired: [child.view])
        wrapper.onTapAction = action
        return _RenderedNode(view: wrapper, size: child.size)
    }
}

extension _NavigationTitleModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        context.navigationSink?.title = title
        return _renderAnyView(content, context: context)
    }
}

extension _NavigationDisplayModeModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        context.navigationSink?.displayMode = mode
        return _renderAnyView(content, context: context)
    }
}

extension _ToolbarModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        context.navigationSink?.toolbarItems.append(contentsOf: items)
        return _renderAnyView(content, context: context)
    }
}

extension _SheetModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let base = _renderAnyView(content, context: context.child("sheetBase"))
        guard isPresented.wrappedValue else { return base }

        let (container, reused) = context.reuseOrCreateView(as: UIView.self) {
            UIView(frame: CGRect(origin: .zero, size: base.size))
        }
        if reused && (abs(container.bounds.size.width - base.size.width) > 1e-4 || abs(container.bounds.size.height - base.size.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: base.size)
        }
        _setFrameIfChanged(base.view, to: CGRect(origin: .zero, size: base.size))

        var sheetCtx = context.child("sheet", proposedSize: base.size)
        let binding = isPresented
        sheetCtx.environment.dismiss = DismissAction {
            binding.wrappedValue = false
        }
        let sheetNode = _renderAnyView(sheetContent(), context: sheetCtx)
        let (sheetWrapper, wrapperReused) = context.reuseOrCreateView(
            for: context.structuralID.child("sheetWrapper"),
            as: UIView.self
        ) {
            let v = UIView(frame: CGRect(origin: .zero, size: base.size))
            v.backgroundColor = .systemBackground
            v.layer.cornerRadius = 16
            v.clipsToBounds = true
            return v
        }
        if wrapperReused && (abs(sheetWrapper.bounds.size.width - base.size.width) > 1e-4 || abs(sheetWrapper.bounds.size.height - base.size.height) > 1e-4) {
            sheetWrapper.frame = CGRect(origin: sheetWrapper.frame.origin, size: base.size)
        }
        _setFrameIfChanged(sheetNode.view, to: CGRect(origin: .zero, size: sheetNode.size))
        _reconcileSubviews(of: sheetWrapper, desired: [sheetNode.view])
        _reconcileSubviews(of: container, desired: [base.view, sheetWrapper])
        return _RenderedNode(view: container, size: base.size)
    }
}

// MARK: - _UIHostingView<Content: View>

/// Clean-room `_UIHostingView` that renders a SwiftUI view hierarchy directly into UIKit views
/// and `CALayer`s (committed via `CATransaction.flush()`, with zero JSON serialization),
/// reconciling subtrees in place by structural + explicit identity (`StructuralID`).
@MainActor
open class _UIHostingView<Content: View>: UIView {
    public var rootView: Content {
        didSet {
            _invalidateTree()
        }
    }

    internal let _stateStore = _OpenPeachStateStore()
    internal let _reconciler = _ViewReconciler()
    internal weak var _hostingController: UIViewController?
    internal var _inheritedEnvironment: EnvironmentValues? = nil
    private var _needsRender: Bool = true
    private var _needsFullRender: Bool = true
    private var _dirtyObservationIDs: Set<StructuralID> = []
    private var _renderedRootView: UIView?
    private var _renderedRootIgnoresKeyboard: Bool = false
    private var _pendingAnimation: Animation?
    private var _hasPendingAnimation: Bool = false
    nonisolated(unsafe) private var _keyboardObservers: [NSObjectProtocol] = []
    public private(set) var renderCount: Int = 0
    public private(set) var lastReconciliationMetrics = _ReconciliationMetrics()

    public init(rootView: Content) {
        self.rootView = rootView
        super.init(frame: UIScreen.main.bounds)
        backgroundColor = .systemBackground
        let center = NotificationCenter.default
        let handleKeyboardChange: @Sendable (Notification) -> Void = { [weak self] _ in
            if Thread.isMainThread {
                MainActor.assumeIsolated {
                    self?._invalidateTree()
                }
            } else {
                DispatchQueue.main.async {
                    self?._invalidateTree()
                }
            }
        }
        let showObs = center.addObserver(
            forName: UIResponder.keyboardWillShowNotification,
            object: nil,
            queue: nil,
            using: handleKeyboardChange
        )
        let hideObs = center.addObserver(
            forName: UIResponder.keyboardWillHideNotification,
            object: nil,
            queue: nil,
            using: handleKeyboardChange
        )
        _keyboardObservers = [showObs, hideObs]
        setNeedsLayout()
    }

    deinit {
        let center = NotificationCenter.default
        for observer in _keyboardObservers {
            center.removeObserver(observer)
        }
    }

    internal func _invalidateTree() {
        if _OpenPeachAnimationTransactionStack.shared.isActive {
            _pendingAnimation = _OpenPeachAnimationTransactionStack.shared.currentAnimation
            _hasPendingAnimation = true
        }
        _needsFullRender = true
        _needsRender = true
        setNeedsLayout()
    }

    internal func _invalidateSubtree(_ id: StructuralID) {
        if _OpenPeachAnimationTransactionStack.shared.isActive {
            _pendingAnimation = _OpenPeachAnimationTransactionStack.shared.currentAnimation
            _hasPendingAnimation = true
        }
        _dirtyObservationIDs.insert(id)
        _needsRender = true
        setNeedsLayout()
    }

    open override func layoutSubviews() {
        super.layoutSubviews()
        if _needsRender || _renderedRootView == nil {
            _renderTree()
        } else if let rendered = _renderedRootView {
            let kbHeight: CGFloat = UIKeyboardState.shared.isVisible ? UIKeyboardState.shared.keyboardHeight : 0
            let containerSize = (kbHeight > 0 && !_renderedRootIgnoresKeyboard)
                ? CGSize(width: bounds.size.width, height: max(0, bounds.size.height - kbHeight))
                : bounds.size
            let origin = _alignedOrigin(childSize: rendered.frame.size, containerSize: containerSize, alignment: .center)
            _setFrameIfChanged(rendered, to: CGRect(origin: origin, size: rendered.frame.size))
            rendered.layoutIfNeeded()
        }
    }

    open override func sizeThatFits(_ size: CGSize) -> CGSize {
        let context = _makeRenderContext(
            proposedSize: size,
            sink: nil,
            activeAnimation: nil,
            isInitialRender: renderCount == 0,
            transitionSink: nil,
            reconciler: nil,
            isFullRender: true,
            dirtyObservationIDs: []
        )
        let node = _renderAnyView(rootView, context: context)
        return node.size
    }

    /// Forces an immediate render pass (and optional `CATransaction.flush()`).
    public func renderNow(flush: Bool = false) {
        _renderTree()
        if flush {
            CATransaction.flush()
        }
    }

    private func _makeRenderContext(
        proposedSize: CGSize,
        sink: _NavigationMetadataSink?,
        activeAnimation: Animation?,
        isInitialRender: Bool,
        transitionSink: _TransitionRenderSink?,
        preferenceSink: _PreferenceRenderSink? = nil,
        matchedGeometrySink: _MatchedGeometryRenderSink? = nil,
        reconciler: _ViewReconciler?,
        isFullRender: Bool,
        dirtyObservationIDs: Set<StructuralID>
    ) -> _OpenPeachRenderContext {
        var env = _inheritedEnvironment ?? EnvironmentValues()
        if _inheritedEnvironment == nil {
            env.colorScheme = traitCollection.userInterfaceStyle == .dark ? .dark : .light
        }
        return _OpenPeachRenderContext(
            stateStore: _stateStore,
            environment: env,
            structuralID: .root,
            proposedSize: proposedSize,
            font: .body,
            foregroundColor: .label,
            tintColor: tintColor ?? .systemBlue,
            multilineTextAlignment: .left,
            lineLimit: nil,
            onInvalidate: { [weak self] in
                self?._invalidateTree()
            },
            onSubtreeInvalidate: { [weak self] id in
                self?._invalidateSubtree(id)
            },
            isFullRender: isFullRender,
            dirtyObservationIDs: dirtyObservationIDs,
            navigationController: _hostingController?.navigationController,
            navigationSink: sink,
            activeAnimation: activeAnimation,
            isInitialRender: isInitialRender,
            transitionSink: transitionSink,
            preferenceSink: preferenceSink,
            matchedGeometrySink: matchedGeometrySink,
            reconciler: reconciler
        )
    }

    private func _renderTree() {
        _needsRender = false
        let pendingDirtyIDs = _dirtyObservationIDs
        let isFull = _needsFullRender || pendingDirtyIDs.isEmpty || renderCount == 0
        _needsFullRender = false
        _dirtyObservationIDs.removeAll(keepingCapacity: true)

        let renderAnim: Animation?
        if _hasPendingAnimation {
            renderAnim = _pendingAnimation
            _pendingAnimation = nil
            _hasPendingAnimation = false
        } else {
            renderAnim = _OpenPeachAnimationTransactionStack.shared.currentAnimation
        }

        let openedTransaction = (renderAnim != nil)
        if let anim = renderAnim {
            CATransaction.begin()
            CATransaction.setDisableActions(false)
            CATransaction.setAnimationDuration(anim.duration)
            CATransaction.setAnimationTimingFunction(anim.caTimingFunction)
        }
        defer {
            if openedTransaction {
                CATransaction.commit()
            }
        }

        let now = CACurrentMediaTime()
        // Prune any completed exiting transition views so zero orphan layers remain.
        let finishedPaths = _stateStore.exitingTransitions.compactMap { path, rec in
            rec.endTime <= now ? path : nil
        }
        for path in finishedPaths {
            if let rec = _stateStore.exitingTransitions.removeValue(forKey: path) {
                _destroyViewSubtree(rec.view)
            }
        }

        let targetSize = bounds.size == .zero ? UIScreen.main.bounds.size : bounds.size
        let kbHeight: CGFloat = UIKeyboardState.shared.isVisible ? UIKeyboardState.shared.keyboardHeight : 0
        let safeSize = CGSize(width: targetSize.width, height: max(0, targetSize.height - kbHeight))
        let sink = _NavigationMetadataSink()
        let transitionSink = _TransitionRenderSink()
        let preferenceSink = _PreferenceRenderSink()
        let matchedGeometrySink = _MatchedGeometryRenderSink()
        let previousMounted = _stateStore.mountedTransitions
        var context = _makeRenderContext(
            proposedSize: safeSize,
            sink: sink,
            activeAnimation: renderAnim,
            isInitialRender: renderCount == 0,
            transitionSink: transitionSink,
            preferenceSink: preferenceSink,
            matchedGeometrySink: matchedGeometrySink,
            reconciler: _reconciler,
            isFullRender: isFull,
            dirtyObservationIDs: isFull ? [] : pendingDirtyIDs
        )
        context.keyboardInsetBottom = kbHeight
        context.keyboardSafeAreaHeight = safeSize.height

        _reconciler.beginPass()
        _stateStore.beginRenderPass()

        let node = _renderAnyView(rootView, context: context)

        if let vc = _hostingController {
            sink.apply(to: vc)
        }

        // Reconcile removed transitions: cancel any in-flight insertion animations cleanly,
        // and if an animation is active, attach removal animations and track exiting view.
        for (path, prevRec) in previousMounted where transitionSink.mounted[path] == nil {
            let sampled = prevRec.view.layer.presentation()
            for key in prevRec.activeKeys {
                prevRec.view.layer.removeAnimation(forKey: key)
            }
            if let remAnim = prevRec.transition.associatedAnimation ?? renderAnim {
                let remKeys = _attachTransitionAnimations(
                    effects: prevRec.transition.removalEffects,
                    isRemoval: true,
                    animation: remAnim,
                    layer: prevRec.view.layer,
                    size: prevRec.size,
                    containerSize: prevRec.containerSize,
                    sampledPresentation: sampled
                )
                if !remKeys.isEmpty {
                    addSubview(prevRec.view)
                    let endTime = now + remAnim.duration + remAnim.delay
                    _stateStore.exitingTransitions[path] = _ExitingTransitionRecord(
                        path: path,
                        view: prevRec.view,
                        endTime: endTime,
                        activeKeys: remKeys
                    )
                } else {
                    _destroyViewSubtree(prevRec.view)
                }
            } else {
                _destroyViewSubtree(prevRec.view)
            }
        }
        _stateStore.mountedTransitions = transitionSink.mounted

        // Preserve any active exiting transition view subtrees during reconciliation & eviction.
        var exitingViewIDs: Set<ObjectIdentifier> = []
        for (_, rec) in _stateStore.exitingTransitions {
            _collectViewSubtreeIDs(rec.view, into: &exitingViewIDs)
        }

        let alignmentContainer = (kbHeight > 0 && !node.ignoresKeyboardSafeArea) ? safeSize : targetSize
        let origin = _alignedOrigin(childSize: node.size, containerSize: alignmentContainer, alignment: .center)
        _setFrameIfChanged(node.view, to: CGRect(origin: origin, size: node.size))
        _reconcileSubviews(of: self, desired: [node.view], preserve: exitingViewIDs)
        node.view.layoutIfNeeded()
        _reconcileMatchedGeometry(
            sink: matchedGeometrySink,
            store: _stateStore,
            rootView: self,
            renderAnimation: renderAnim
        )
        _renderedRootView = node.view
        _renderedRootIgnoresKeyboard = node.ignoresKeyboardSafeArea

        // Deterministic eviction of unmounted state boxes, Combine subscriptions, and UIViews/CALayers.
        let stateEviction = _stateStore.endRenderPass()
        var metrics = _reconciler.endPass(preservingViews: exitingViewIDs)
        metrics.evictedStateBoxCount = stateEviction.evictedBoxes
        metrics.cancelledSubscriptionCount = stateEviction.cancelledSubscriptions
        metrics.cancelledObservationCount = stateEviction.cancelledObservations
        lastReconciliationMetrics = metrics

        renderCount += 1
    }
}

// MARK: - UIHostingController<Content: View>

/// Clean-room `UIHostingController` embedding `_UIHostingView<Content>` inside a `UIViewController`.
@MainActor
open class UIHostingController<Content: View>: UIViewController {
    public let hostingView: _UIHostingView<Content>

    public var rootView: Content {
        get { hostingView.rootView }
        set { hostingView.rootView = newValue }
    }

    public init(rootView: Content) {
        self.hostingView = _UIHostingView(rootView: rootView)
        super.init()
        self.hostingView._hostingController = self
    }

    open override func loadView() {
        view = hostingView
    }

    open override func viewDidLoad() {
        super.viewDidLoad()
        hostingView.setNeedsLayout()
    }

    open override func viewWillLayoutSubviews() {
        super.viewWillLayoutSubviews()
        hostingView.setNeedsLayout()
    }
}

// MARK: - SwiftUI App / Scene Mounting onto UIWindow -> SceneCommit

@MainActor
internal protocol _OpenPeachSceneMountable {
    func _makeRootViewController() -> UIViewController
}

extension WindowGroup: _OpenPeachSceneMountable {
    @MainActor
    internal func _makeRootViewController() -> UIViewController {
        UIHostingController(rootView: content())
    }
}

@MainActor
internal var _openPeachMountedSwiftUIWindow: UIWindow?

@MainActor
internal func _mountSwiftUIScene<S: Scene>(_ scene: S) {
    if let mountable = scene as? any _OpenPeachSceneMountable {
        let rootVC = mountable._makeRootViewController()
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.rootViewController = rootVC
        window.makeKeyAndVisible()
        _openPeachMountedSwiftUIWindow = window
        _ = UIApplication.shared._runLoopTick()
        return
    }
    if S.Body.self != Never.self {
        _mountSwiftUIScene(scene.body)
    }
}
