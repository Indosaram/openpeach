import CoreGraphics
import Foundation
import UIKit

// Geometry that is only known once a pass has laid out its views. Each modifier registers a check
// with the state store; the store runs the checks after every pass and whenever a scroll view moves.

// MARK: - Coordinate spaces

@MainActor
internal final class _CoordinateSpaceView: UIView {
    var name: AnyHashable?

    override var _takesTouchesItself: Bool { _isTouchable }
}

@MainActor
private func _enclosing<V: UIView>(_ view: UIView, as _: V.Type, where matches: (V) -> Bool = { _ in true }) -> V? {
    var current: UIView? = view
    while let candidate = current {
        if let typed = candidate as? V, matches(typed) { return typed }
        current = candidate.superview
    }
    return nil
}

extension CoordinateSpace {
    /// Converts a rectangle in `view`'s bounds. An unknown name resolves to the global space.
    @MainActor
    internal func _convert(_ rect: CGRect, from view: UIView) -> CGRect {
        switch self {
        case .local:
            return CGRect(
                x: rect.minX - view.bounds.minX, y: rect.minY - view.bounds.minY, width: rect.width, height: rect.height
            )
        case .global:
            return view.convert(rect, to: view.window)
        case .named(let name):
            if self == .scrollView, let superview = view.superview,
               let scroll = _enclosing(superview, as: UIScrollView.self) {
                return view.convert(rect, to: scroll).offsetBy(dx: -scroll.bounds.minX, dy: -scroll.bounds.minY)
            }
            if let space = _enclosing(view, as: _CoordinateSpaceView.self, where: { $0.name == name }) {
                return view.convert(rect, to: space)
            }
            return view.convert(rect, to: view.window)
        }
    }

    /// This space's own bounds in `view`'s coordinates, or nil if `view` is not inside it.
    @MainActor
    internal func _bounds(from view: UIView) -> CGRect? {
        let space: UIView?
        switch self {
        case .local: space = view
        case .global: space = view.window
        case .named(let name):
            space = self == .scrollView
                ? view.superview.flatMap { _enclosing($0, as: UIScrollView.self) }
                : _enclosing(view, as: _CoordinateSpaceView.self) { $0.name == name }
        }
        return space.map { $0.convert($0.bounds, to: view) }
    }

    @MainActor
    internal func _convert(_ point: CGPoint, from view: UIView) -> CGPoint {
        _convert(CGRect(origin: point, size: .zero), from: view).origin
    }
}

nonisolated public struct _CoordinateSpaceModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let name: AnyHashable
    public var body: Never { fatalError("_CoordinateSpaceModifierView is a primitive view") }
}

extension _CoordinateSpaceModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("coordinateSpace"))
        let (space, _) = context.reuseOrCreateView(as: _CoordinateSpaceView.self) { _CoordinateSpaceView() }
        space.name = name
        return child._wrapped(in: space)
    }
}

extension _RenderedNode {
    /// The same node drawn inside `container`, which takes its size and layout traits.
    @MainActor
    internal func _wrapped(in container: UIView) -> _RenderedNode {
        _setFrameIfChanged(container, to: CGRect(origin: container.frame.origin, size: size))
        _setFrameIfChanged(view, to: CGRect(origin: .zero, size: size))
        _reconcileSubviews(of: container, desired: [view])
        var node = self
        node.view = container
        node.accumulatedTransform = nil
        node.reRenderWithProposedWidth = nil
        node.reRenderWithProposedHeight = nil
        return node
    }
}

// MARK: - Geometry checks

extension _OpenPeachRenderContext {
    /// Runs `check` with the modifier's record after each layout for as long as the view is drawn.
    @MainActor
    internal func afterEachLayout(of view: UIView, _ check: @escaping @MainActor (_LifecycleRecord, UIView) -> Void) {
        guard reconciler != nil else { return }
        stateStore.recordLifecycle(forKey: structuralPath) { record, _ in
            record.afterLayout = { [weak record, weak view] in
                guard let record, let view else { return }
                check(record, view)
            }
            return nil
        }
    }
}

nonisolated public struct _LayoutObserverModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let check: @MainActor (_LifecycleRecord, UIView, EdgeInsets) -> Void
    public var body: Never { fatalError("_LayoutObserverModifierView is a primitive view") }
}

extension _LayoutObserverModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let node = _renderAnyView(content, context: context.child("layoutObserver"))
        let (region, inner) = (context.safeRegion, context.safeAreaInsets)
        context.afterEachLayout(of: node.view) { record, view in check(record, view, region?.room(around: view) ?? inner) }
        return node
    }
}

/// Stores the new value and reports the change; the first value counts as a change from itself.
@MainActor
private func _report<T: Equatable>(_ value: T, to record: _LifecycleRecord, _ action: (T, T) -> Void) {
    let previous = record.value as? T
    guard previous != value else { return }
    record.value = value
    action(previous ?? value, value)
}

public extension View {
    nonisolated func onGeometryChange<T: Equatable & Sendable>(
        for type: T.Type,
        of transform: @escaping @Sendable (GeometryProxy) -> T,
        action: @escaping (_ newValue: T) -> Void
    ) -> _LayoutObserverModifierView<Self> {
        onGeometryChange(for: type, of: transform) { _, new in action(new) }
    }

    nonisolated func onGeometryChange<T: Equatable & Sendable>(
        for type: T.Type,
        of transform: @escaping @Sendable (GeometryProxy) -> T,
        action: @escaping (_ oldValue: T, _ newValue: T) -> Void
    ) -> _LayoutObserverModifierView<Self> {
        nonisolated(unsafe) let action = action
        return _LayoutObserverModifierView(content: self) { record, view, safeArea in
            let proxy = GeometryProxy(size: view.bounds.size, safeAreaInsets: safeArea, view: view)
            _report(transform(proxy), to: record, action)
        }
    }

    /// Reports geometry of the scroll view inside this view, or of the one around it.
    nonisolated func onScrollGeometryChange<T: Equatable>(
        for type: T.Type,
        of transform: @escaping (ScrollGeometry) -> T,
        action: @escaping (_ oldValue: T, _ newValue: T) -> Void
    ) -> _LayoutObserverModifierView<Self> {
        nonisolated(unsafe) let (transform, action) = (transform, action)
        return _LayoutObserverModifierView(content: self) { record, view, _ in
            guard let scroll = _findPrimaryScrollView(in: view) ?? _enclosing(view, as: UIScrollView.self) else { return }
            _report(transform(ScrollGeometry(scroll)), to: record, action)
        }
    }

    nonisolated func onScrollVisibilityChange(
        threshold: Double = 0.5, _ action: @escaping (Bool) -> Void
    ) -> _LayoutObserverModifierView<Self> {
        nonisolated(unsafe) let action = action
        return _LayoutObserverModifierView(content: self) { record, view, _ in
            guard let superview = view.superview, let scroll = _enclosing(superview, as: UIScrollView.self) else { return }
            let frame = view.convert(view.bounds, to: scroll)
            let area = frame.width * frame.height
            guard area > 0 else { return }
            let shown = frame.intersection(scroll.bounds)
            let share = shown.isNull ? 0 : Double(shown.width * shown.height / area)
            let isVisible = share > 0 && share >= threshold
            // A view that starts out of sight has nothing to report yet.
            if record.value == nil, !isVisible {
                record.value = false
                return
            }
            _report(isVisible, to: record) { _, visible in action(visible) }
        }
    }

    /// Resolves the content's position as one unit: its children move with the group's own layer.
    nonisolated func geometryGroup() -> _GeometryGroupView<Self> {
        _GeometryGroupView(content: self)
    }

    nonisolated func coordinateSpace(_ space: CoordinateSpace) -> _CoordinateSpaceModifierView<Self> {
        var name = AnyHashable("")
        if case .named(let own) = space { name = own }
        nonisolated(unsafe) let resolved = name
        return _CoordinateSpaceModifierView(content: self, name: resolved)
    }

    nonisolated func coordinateSpace<T: Hashable>(name: T) -> _CoordinateSpaceModifierView<Self> {
        nonisolated(unsafe) let name = AnyHashable(name)
        return _CoordinateSpaceModifierView(content: self, name: name)
    }

    nonisolated func position(_ position: CGPoint) -> _PositionModifierView<Self> {
        _PositionModifierView(content: self, position: position)
    }

    nonisolated func position(x: CGFloat = 0, y: CGFloat = 0) -> _PositionModifierView<Self> {
        _PositionModifierView(content: self, position: CGPoint(x: x, y: y))
    }

    nonisolated func safeAreaPadding(_ insets: EdgeInsets) -> _SafeAreaPaddingModifierView<Self> {
        _SafeAreaPaddingModifierView(content: self, insets: insets)
    }

    nonisolated func safeAreaPadding(_ edges: Edge.Set = .all, _ length: CGFloat? = nil) -> _SafeAreaPaddingModifierView<Self> {
        // The same default length as `padding(_:_:)`.
        let length = length ?? 16
        return _SafeAreaPaddingModifierView(
            content: self,
            insets: EdgeInsets(
                top: edges.contains(.top) ? length : 0,
                leading: edges.contains(.leading) ? length : 0,
                bottom: edges.contains(.bottom) ? length : 0,
                trailing: edges.contains(.trailing) ? length : 0
            )
        )
    }

    nonisolated func safeAreaPadding(_ length: CGFloat) -> _SafeAreaPaddingModifierView<Self> {
        safeAreaPadding(.all, length)
    }
}

nonisolated public struct _GeometryGroupView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    public var body: Never { fatalError("_GeometryGroupView is a primitive view") }
}

extension _GeometryGroupView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("geometryGroup"))
        let (group, _) = context.reuseOrCreateView(as: _LayoutView.self) { _LayoutView() }
        return child._wrapped(in: group)
    }
}

/// Takes all the space it is offered and centers its content on a point in it.
nonisolated public struct _PositionModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let position: CGPoint
    public var body: Never { fatalError("_PositionModifierView is a primitive view") }
}

extension _PositionModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("position"))
        let size = CGSize(
            width: context.proposedSize.width > 0 ? context.proposedSize.width : child.size.width,
            height: context.proposedSize.height > 0 ? context.proposedSize.height : child.size.height
        )
        let (container, _) = context.reuseOrCreateView(as: _LayoutView.self) { _LayoutView() }
        _setFrameIfChanged(container, to: CGRect(origin: container.frame.origin, size: size))
        let origin = CGPoint(x: position.x - child.size.width / 2, y: position.y - child.size.height / 2)
        _setFrameIfChanged(child.view, to: CGRect(origin: origin, size: child.size))
        _reconcileSubviews(of: container, desired: [child.view])
        return _RenderedNode(view: container, size: size, expandsWidth: true, expandsHeight: true)
    }
}

/// Insets a scroll view's content without shrinking its viewport; pads any other content.
nonisolated public struct _SafeAreaPaddingModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let insets: EdgeInsets
    public var body: Never { fatalError("_SafeAreaPaddingModifierView is a primitive view") }
}

extension _SafeAreaPaddingModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        if let region = context.safeRegion {
            let (content, insets) = (content, insets)
            return context.renderGrowing(.container, .all, in: region, name: "safeAreaPadding") { grown, room in
                var inner = grown.child("content")
                inner.safeAreaInsets = room._adding(insets)
                return inner.renderInSafeArea(content, fills: false)
            }
        }
        var inset = context.child("safeAreaPadding")
        for path in [\_OpenPeachRenderContext.safeAreaInsets, \.scrollSafeAreaInset] {
            inset[keyPath: path].top += insets.top
            inset[keyPath: path].leading += insets.leading
            inset[keyPath: path].bottom += insets.bottom
            inset[keyPath: path].trailing += insets.trailing
        }
        let node = _renderAnyView(content, context: inset)
        if node.view is UIScrollView { return node }
        return _renderAnyView(_PaddingModifierView(content: content, insets: insets), context: context.child("safeAreaPadding"))
    }
}

// MARK: - Scroll views

@MainActor
internal final class _HostedScrollView: UIScrollView, UIScrollViewDelegate {
    /// The part of `contentSize` that stands for the safe area rather than for content.
    var safeAreaContentInsets = EdgeInsets()
    var keyboardDismissal: ScrollDismissesKeyboardMode = .automatic
    /// Where the content was last put to follow `defaultScrollAnchor`.
    var anchoredOffset: CGPoint?
    weak var stateStore: _OpenPeachStateStore?
    let refresh = _PullToRefresh()
    private(set) lazy var indicators = _ScrollIndicators(in: self)
    private var flashedTrigger: Any?
    private var hasAppeared = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        delegate = self
        // `contentSize` holds the safe area already; UIKit would add it a second time.
        contentInsetAdjustmentBehavior = .never
    }

    func flashScrollIndicators() { indicators.show(in: self) }

    /// Called after each layout, when the sizes that decide on an indicator are known.
    func flashIfAsked(_ flash: _ScrollIndicatorFlash) {
        let changed = flash.trigger.map { trigger in flashedTrigger.map { !trigger.equals($0) } ?? false } ?? false
        flashedTrigger = flash.trigger?.value
        if changed || (flash.onAppear && !hasAppeared) {
            flashScrollIndicators()
        } else if indicators.isShown {
            indicators.place(in: self)
        }
        hasAppeared = true
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if keyboardDismissal == .interactively, isDragging, let window,
           let touch = _panLocation(in: window),
           touch.y >= window.bounds.height - UIKeyboardState.shared.keyboardHeight {
            dismissKeyboard()
        }
        // A program moving the content shows no indicators, a finger does.
        if isDragging || isDecelerating {
            indicators.show(in: self)
        } else if indicators.isShown {
            indicators.place(in: self)
        }
        refresh.scrolled(self)
        stateStore?.runLayoutChecks()
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        if keyboardDismissal == .immediately { dismissKeyboard() }
    }

    private func _panLocation(in window: UIWindow) -> CGPoint? {
        gestureRecognizers?.first { $0 is UIPanGestureRecognizer }?.location(in: window)
    }

    private func dismissKeyboard() {
        guard UIKeyboardState.shared.isVisible else { return }
        _ = UIKeyboardState.shared.activeResponder?.resignFirstResponder()
    }

    /// Keeps the content at `anchor` until the user scrolls away from it.
    func follow(_ anchor: UnitPoint) {
        guard anchoredOffset == nil || contentOffset == anchoredOffset else { return }
        let target = CGPoint(
            x: max(0, contentSize.width - bounds.width) * anchor.x,
            y: max(0, contentSize.height - bounds.height) * anchor.y
        )
        contentOffset = target
        anchoredOffset = target
    }

    func scroll(to target: UIView, anchor: UnitPoint?) {
        let frame = target.convert(target.bounds, to: self)
        let insets = safeAreaContentInsets
        let shown = CGRect(
            x: insets.leading, y: insets.top,
            width: bounds.width - insets.leading - insets.trailing,
            height: bounds.height - insets.top - insets.bottom
        )
        func offset(
            _ start: CGFloat, _ length: CGFloat, _ current: CGFloat, _ inset: CGFloat, _ room: CGFloat,
            _ limit: CGFloat, _ unit: CGFloat?
        ) -> CGFloat {
            let wanted: CGFloat
            if let unit {
                wanted = start + length * unit - (inset + room * unit)
            } else if start - inset < current {
                wanted = start - inset
            } else if start + length > current + inset + room {
                wanted = start + length - inset - room
            } else {
                wanted = current
            }
            return min(max(0, wanted), max(0, limit))
        }
        let next = CGPoint(
            x: offset(
                frame.minX, frame.width, bounds.minX, shown.minX, shown.width, contentSize.width - bounds.width, anchor?.x
            ),
            y: offset(
                frame.minY, frame.height, bounds.minY, shown.minY, shown.height, contentSize.height - bounds.height, anchor?.y
            )
        )
        setContentOffset(next, animated: _OpenPeachAnimationTransactionStack.shared.currentAnimation != nil)
    }
}

public struct ScrollGeometry: Equatable, Sendable {
    public var contentOffset: CGPoint
    public var contentSize: CGSize
    public var contentInsets: EdgeInsets
    public var containerSize: CGSize

    public init(contentOffset: CGPoint, contentSize: CGSize, contentInsets: EdgeInsets, containerSize: CGSize) {
        self.contentOffset = contentOffset
        self.contentSize = contentSize
        self.contentInsets = contentInsets
        self.containerSize = containerSize
    }

    /// The part of the content that the container shows, without what the insets cover.
    public var visibleRect: CGRect {
        CGRect(
            x: contentOffset.x + contentInsets.leading,
            y: contentOffset.y + contentInsets.top,
            width: containerSize.width - contentInsets.leading - contentInsets.trailing,
            height: containerSize.height - contentInsets.top - contentInsets.bottom
        )
    }

    /// The container's bounds in the content's coordinates.
    public var bounds: CGRect { CGRect(origin: contentOffset, size: containerSize) }

    @MainActor
    internal init(_ scroll: UIScrollView) {
        let insets = (scroll as? _HostedScrollView)?.safeAreaContentInsets ?? EdgeInsets(
            top: scroll.contentInset.top, leading: scroll.contentInset.left,
            bottom: scroll.contentInset.bottom, trailing: scroll.contentInset.right
        )
        // A hosted scroll view lays its insets out inside the content; UIKit keeps them outside it.
        let inside = scroll is _HostedScrollView ? insets : EdgeInsets()
        self.init(
            contentOffset: CGPoint(x: scroll.bounds.minX - inside.leading, y: scroll.bounds.minY - inside.top),
            contentSize: CGSize(
                width: scroll.contentSize.width - inside.leading - inside.trailing,
                height: scroll.contentSize.height - inside.top - inside.bottom
            ),
            contentInsets: insets,
            containerSize: scroll.bounds.size
        )
    }
}

public struct ScrollDismissesKeyboardMode: Equatable, Sendable {
    private enum Kind { case automatic, immediately, interactively, never }
    private let kind: Kind
    public static let automatic = ScrollDismissesKeyboardMode(kind: .automatic)
    public static let immediately = ScrollDismissesKeyboardMode(kind: .immediately)
    public static let interactively = ScrollDismissesKeyboardMode(kind: .interactively)
    public static let never = ScrollDismissesKeyboardMode(kind: .never)
}

public extension View {
    nonisolated func scrollDismissesKeyboard(_ mode: ScrollDismissesKeyboardMode) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.scrollKeyboardDismissal = mode }
    }

    nonisolated func defaultScrollAnchor(_ anchor: UnitPoint?) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.defaultScrollAnchor = anchor }
    }

    nonisolated func scrollIndicators(
        _ visibility: ScrollIndicatorVisibility, axes: Axis.Set = [.vertical, .horizontal]
    ) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { context in
            if visibility == .hidden || visibility == .never {
                context.hiddenScrollIndicators.formUnion(axes)
            } else {
                context.hiddenScrollIndicators.subtract(axes)
            }
        }
    }
}


// MARK: - ScrollViewReader

@MainActor
internal final class _ScrollTargets {
    private struct Entry { weak var view: UIView? }
    private var entries: [AnyHashable: Entry] = [:]
    /// A target asked for before it was drawn; the next layout scrolls to it.
    private var pending: (id: AnyHashable, anchor: UnitPoint?)?

    func record(_ view: UIView, for id: AnyHashable) { entries[id] = Entry(view: view) }

    func scroll(to id: AnyHashable, anchor: UnitPoint?) {
        pending = reveal(id, anchor: anchor) ? nil : (id, anchor)
    }

    func resolvePending() {
        guard let (id, anchor) = pending else { return }
        pending = nil
        _ = reveal(id, anchor: anchor)
    }

    private func reveal(_ id: AnyHashable, anchor: UnitPoint?) -> Bool {
        guard let target = entries[id]?.view, let superview = target.superview,
              let scroll = _enclosing(superview, as: _HostedScrollView.self)
        else { return false }
        scroll.scroll(to: target, anchor: anchor)
        return true
    }
}

public struct ScrollViewProxy {
    internal let targets: _ScrollTargets

    @MainActor
    public func scrollTo<ID: Hashable>(_ id: ID, anchor: UnitPoint? = nil) {
        targets.scroll(to: AnyHashable(id), anchor: anchor)
    }
}

public struct ScrollViewReader<Content: View>: View {
    public typealias Body = Never
    public var content: (ScrollViewProxy) -> Content

    public init(@ViewBuilder content: @escaping (ScrollViewProxy) -> Content) {
        self.content = content
    }

    public var body: Never { fatalError("ScrollViewReader is a primitive view") }
}

extension ScrollViewReader: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let targets = context.stateStore.stateBox(
            forKey: "ScrollTargets:\(context.structuralPath)", initialValue: _ScrollTargets(),
            onInvalidate: context.onInvalidate
        ).value
        var childContext = context.child("ScrollViewReader")
        childContext.scrollTargets = targets
        let node = _renderAnyView(content(ScrollViewProxy(targets: targets)), context: childContext)
        context.afterEachLayout(of: node.view) { _, _ in targets.resolvePending() }
        return node
    }
}
