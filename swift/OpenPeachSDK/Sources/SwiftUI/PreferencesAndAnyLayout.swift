import CoreGraphics
import Foundation
import QuartzCore
import UIKit

// MARK: - PreferenceKey

public protocol _OpenPeachPreferenceKey {
    associatedtype Value
    static var defaultValue: Self.Value { get }
    static func reduce(value: inout Self.Value, nextValue: () -> Self.Value)
}

public extension PreferenceKey where Value: ExpressibleByNilLiteral {
    static var defaultValue: Self.Value { nil }
}

// MARK: - Preference Propagation Sink

@MainActor
internal struct _PreferenceEntry {
    let keyID: ObjectIdentifier
    var value: Any
    let reduce: (inout Any, Any) -> Void
}

@MainActor
internal final class _PreferenceRenderSink {
    internal private(set) var reports = 0
    internal var entries: [ObjectIdentifier: _PreferenceEntry] = [:] { didSet { reports += 1 } }

    internal init() {}

    internal func setOrReduce<K: PreferenceKey>(key: K.Type, value: K.Value) {
        let id = ObjectIdentifier(K.self)
        if var existing = entries[id] {
            existing.reduce(&existing.value, value)
            entries[id] = existing
        } else {
            entries[id] = _PreferenceEntry(
                keyID: id,
                value: value,
                reduce: { acc, next in
                    guard var typedAcc = acc as? K.Value, let typedNext = next as? K.Value else { return }
                    K.reduce(value: &typedAcc, nextValue: { typedNext })
                    acc = typedAcc
                }
            )
        }
    }

    internal func merge(from other: _PreferenceRenderSink, excluding excludedKey: ObjectIdentifier? = nil) {
        for (id, entry) in other.entries {
            if let excludedKey, id == excludedKey { continue }
            if var existing = entries[id] {
                existing.reduce(&existing.value, entry.value)
                entries[id] = existing
            } else {
                entries[id] = entry
            }
        }
    }

    internal func value<K: PreferenceKey>(for key: K.Type) -> K.Value {
        if let entry = entries[ObjectIdentifier(K.self)], let typed = entry.value as? K.Value {
            return typed
        }
        return K.defaultValue
    }

    internal func transform<K: PreferenceKey>(key: K.Type, _ body: (inout K.Value) -> Void) {
        var current = value(for: K.self)
        body(&current)
        let id = ObjectIdentifier(K.self)
        entries[id] = _PreferenceEntry(
            keyID: id,
            value: current,
            reduce: { acc, next in
                guard var typedAcc = acc as? K.Value, let typedNext = next as? K.Value else { return }
                K.reduce(value: &typedAcc, nextValue: { typedNext })
                acc = typedAcc
            }
        )
    }
}

// MARK: - Anchor<Value> & Anchor<Value>.Source

internal final class _WeakUIViewBox: @unchecked Sendable {
    weak var view: UIView?
    init(_ view: UIView?) {
        self.view = view
    }
}

@MainActor
internal enum _OpenPeachGeometryProxyContext {
    static var coordinateViewStack: [UIView] = []

    static var currentCoordinateView: UIView? {
        coordinateViewStack.last
    }

    static func withCoordinateView<T>(_ view: UIView?, _ body: () -> T) -> T {
        guard let view else { return body() }
        coordinateViewStack.append(view)
        defer { _ = coordinateViewStack.popLast() }
        return body()
    }
}

@MainActor
internal func _frameOfView(_ view: UIView, in ancestorOrNil: UIView?) -> CGRect {
    var origin = view.frame.origin
    var current = view.superview
    if let target = ancestorOrNil {
        if view === target {
            return CGRect(origin: .zero, size: view.bounds.size)
        }
        // Check if `target` is an ancestor of `view`
        var probe: UIView? = view.superview
        var foundTarget = false
        while let p = probe {
            if p === target {
                foundTarget = true
                break
            }
            probe = p.superview
        }
        if foundTarget {
            while let parent = current, parent !== target {
                origin.x += parent.frame.origin.x
                origin.y += parent.frame.origin.y
                current = parent.superview
            }
            return CGRect(origin: origin, size: view.bounds.size)
        }
        // Otherwise convert both to common root and subtract target's root origin
        let viewInRoot = _frameOfView(view, in: nil)
        let targetInRoot = _frameOfView(target, in: nil)
        return CGRect(
            x: viewInRoot.origin.x - targetInRoot.origin.x,
            y: viewInRoot.origin.y - targetInRoot.origin.y,
            width: viewInRoot.size.width,
            height: viewInRoot.size.height
        )
    }

    while let parent = current {
        origin.x += parent.frame.origin.x
        origin.y += parent.frame.origin.y
        current = parent.superview
    }
    return CGRect(origin: origin, size: view.bounds.size)
}

public struct _OpenPeachAnchor<Value>: @unchecked Sendable {
    public struct Source: @unchecked Sendable {
        internal let _extract: @Sendable (CGRect) -> Value

        internal init(_ extract: @escaping @Sendable (CGRect) -> Value) {
            self._extract = extract
        }
    }

    internal let _viewBox: _WeakUIViewBox
    internal let _fallbackBounds: CGRect
    internal let _extract: @Sendable (CGRect) -> Value

    internal init(view: UIView?, fallbackBounds: CGRect, extract: @escaping @Sendable (CGRect) -> Value) {
        self._viewBox = _WeakUIViewBox(view)
        self._fallbackBounds = fallbackBounds
        self._extract = extract
    }

    @MainActor
    internal func _resolve(in coordinateView: UIView?) -> Value {
        if let sourceView = _viewBox.view {
            let rect = _frameOfView(sourceView, in: coordinateView)
            return _extract(rect)
        }
        return _extract(_fallbackBounds)
    }
}

public extension _OpenPeachAnchor.Source where Value == CGRect {
    static var bounds: Anchor<CGRect>.Source {
        Anchor<CGRect>.Source { rect in rect }
    }

    static func rect(_ r: CGRect) -> Anchor<CGRect>.Source {
        Anchor<CGRect>.Source { rect in
            CGRect(
                x: rect.origin.x + r.origin.x,
                y: rect.origin.y + r.origin.y,
                width: r.size.width,
                height: r.size.height
            )
        }
    }
}

public extension _OpenPeachAnchor.Source where Value == CGPoint {
    static var topLeading: Anchor<CGPoint>.Source { unitPoint(.topLeading) }
    static var top: Anchor<CGPoint>.Source { unitPoint(.top) }
    static var topTrailing: Anchor<CGPoint>.Source { unitPoint(.topTrailing) }
    static var leading: Anchor<CGPoint>.Source { unitPoint(.leading) }
    static var center: Anchor<CGPoint>.Source { unitPoint(.center) }
    static var trailing: Anchor<CGPoint>.Source { unitPoint(.trailing) }
    static var bottomLeading: Anchor<CGPoint>.Source { unitPoint(.bottomLeading) }
    static var bottom: Anchor<CGPoint>.Source { unitPoint(.bottom) }
    static var bottomTrailing: Anchor<CGPoint>.Source { unitPoint(.bottomTrailing) }

    static func point(_ p: CGPoint) -> Anchor<CGPoint>.Source {
        Anchor<CGPoint>.Source { rect in
            CGPoint(x: rect.origin.x + p.x, y: rect.origin.y + p.y)
        }
    }

    static func unitPoint(_ p: UnitPoint) -> Anchor<CGPoint>.Source {
        Anchor<CGPoint>.Source { rect in
            CGPoint(
                x: rect.origin.x + rect.size.width * p.x,
                y: rect.origin.y + rect.size.height * p.y
            )
        }
    }
}

public extension GeometryProxy {
    private struct _UncheckedAnchorResultBox<T>: @unchecked Sendable {
        let value: T
    }

    subscript<T>(anchor: Anchor<T>) -> T {
        MainActor.assumeIsolated {
            _UncheckedAnchorResultBox(
                value: anchor._resolve(in: _OpenPeachGeometryProxyContext.currentCoordinateView)
            )
        }.value
    }
}

// MARK: - Preference Modifier Views

/// Internal factory used by macOS XCTest targets to construct `GeometryReader`
/// without triggering Xcode's `MandatorySILLinker` collision against Apple's
/// `SwiftUICore` serialized `GeometryReader.init(content:)`.
@MainActor
internal func _makeGeometryReader<Content: View>(
    @ViewBuilder content: @escaping (GeometryProxy) -> Content
) -> GeometryReader<Content> {
    GeometryReader(content: content)
}

public struct _PreferenceModifierView<Content: View, Key: PreferenceKey>: View {
    public typealias Body = Never
    public let content: Content
    public let value: Key.Value
    public var body: Never { fatalError("_PreferenceModifierView is a primitive view") }
}

public struct _TransformPreferenceModifierView<Content: View, Key: PreferenceKey>: View {
    public typealias Body = Never
    public let content: Content
    public let callback: (inout Key.Value) -> Void
    public var body: Never { fatalError("_TransformPreferenceModifierView is a primitive view") }
}

public struct _OnPreferenceChangeModifierView<Content: View, Key: PreferenceKey>: View where Key.Value: Equatable {
    public typealias Body = Never
    public let content: Content
    public let action: @MainActor (Key.Value) -> Void
    public var body: Never { fatalError("_OnPreferenceChangeModifierView is a primitive view") }
}

public struct _AnchorPreferenceModifierView<Content: View, A, Key: PreferenceKey>: View {
    public typealias Body = Never
    public let content: Content
    public let source: Anchor<A>.Source
    public let transform: (Anchor<A>) -> Key.Value
    public var body: Never { fatalError("_AnchorPreferenceModifierView is a primitive view") }
}

public struct _TransformAnchorPreferenceModifierView<Content: View, A, Key: PreferenceKey>: View {
    public typealias Body = Never
    public let content: Content
    public let source: Anchor<A>.Source
    public let transform: (inout Key.Value, Anchor<A>) -> Void
    public var body: Never { fatalError("_TransformAnchorPreferenceModifierView is a primitive view") }
}

public struct _BackgroundPreferenceValueView<Content: View, Key: PreferenceKey, Background: View>: View {
    public typealias Body = Never
    public let content: Content
    public let alignment: Alignment
    public let background: (Key.Value) -> Background
    public var body: Never { fatalError("_BackgroundPreferenceValueView is a primitive view") }
}

public struct _OverlayPreferenceValueView<Content: View, Key: PreferenceKey, Overlay: View>: View {
    public typealias Body = Never
    public let content: Content
    public let alignment: Alignment
    public let overlay: (Key.Value) -> Overlay
    public var body: Never { fatalError("_OverlayPreferenceValueView is a primitive view") }
}

public extension View {
    func preference<K: PreferenceKey>(
        key: K.Type = K.self,
        value: K.Value
    ) -> _PreferenceModifierView<Self, K> {
        _ = key
        return _PreferenceModifierView(content: self, value: value)
    }

    func transformPreference<K: PreferenceKey>(
        _ key: K.Type = K.self,
        _ callback: @escaping (inout K.Value) -> Void
    ) -> _TransformPreferenceModifierView<Self, K> {
        _ = key
        return _TransformPreferenceModifierView(content: self, callback: callback)
    }

    func onPreferenceChange<K: PreferenceKey>(
        _ key: K.Type = K.self,
        perform action: @escaping @MainActor (K.Value) -> Void
    ) -> _OnPreferenceChangeModifierView<Self, K> where K.Value: Equatable {
        _ = key
        return _OnPreferenceChangeModifierView(content: self, action: action)
    }

    func anchorPreference<A, K: PreferenceKey>(
        key: K.Type = K.self,
        value: Anchor<A>.Source,
        transform: @escaping (Anchor<A>) -> K.Value
    ) -> _AnchorPreferenceModifierView<Self, A, K> {
        _ = key
        return _AnchorPreferenceModifierView(content: self, source: value, transform: transform)
    }

    func transformAnchorPreference<A, K: PreferenceKey>(
        key: K.Type = K.self,
        value: Anchor<A>.Source,
        transform: @escaping (inout K.Value, Anchor<A>) -> Void
    ) -> _TransformAnchorPreferenceModifierView<Self, A, K> {
        _ = key
        return _TransformAnchorPreferenceModifierView(content: self, source: value, transform: transform)
    }

    func backgroundPreferenceValue<Key: PreferenceKey, T: View>(
        _ key: Key.Type = Key.self,
        alignment: Alignment = .center,
        @ViewBuilder _ transform: @escaping (Key.Value) -> T
    ) -> _BackgroundPreferenceValueView<Self, Key, T> {
        _ = key
        return _BackgroundPreferenceValueView(content: self, alignment: alignment, background: transform)
    }

    func overlayPreferenceValue<Key: PreferenceKey, T: View>(
        _ key: Key.Type = Key.self,
        alignment: Alignment = .center,
        @ViewBuilder _ transform: @escaping (Key.Value) -> T
    ) -> _OverlayPreferenceValueView<Self, Key, T> {
        _ = key
        return _OverlayPreferenceValueView(content: self, alignment: alignment, overlay: transform)
    }
}

// MARK: - Preference Render Conformances

private func _prefAlignedOrigin(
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

extension _PreferenceModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let childSink = _PreferenceRenderSink()
        var childCtx = context.child("pref")
        childCtx.preferenceSink = childSink
        let node = _renderAnyView(content, context: childCtx)
        // Propagate other keys from subtree, then apply this key's value
        context.preferenceSink?.merge(from: childSink, excluding: ObjectIdentifier(Key.self))
        context.preferenceSink?.setOrReduce(key: Key.self, value: value)
        return node
    }
}

extension _TransformPreferenceModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let childSink = _PreferenceRenderSink()
        var childCtx = context.child("transformPref")
        childCtx.preferenceSink = childSink
        let node = _renderAnyView(content, context: childCtx)
        childSink.transform(key: Key.self, callback)
        context.preferenceSink?.merge(from: childSink)
        return node
    }
}

extension _OnPreferenceChangeModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let childSink = _PreferenceRenderSink()
        var childCtx = context.child("onPrefChange")
        childCtx.preferenceSink = childSink
        let node = _renderAnyView(content, context: childCtx)
        let resolved = childSink.value(for: Key.self)
        context.preferenceSink?.merge(from: childSink)

        let storeKey = "\(context.structuralID.pathKey)#prefChange.\(ObjectIdentifier(Key.self))"
        let previous = context.stateStore.preferenceLastValues[storeKey] as? Key.Value
        let changed = (previous == nil) || (previous != resolved)
        context.stateStore.recordPreferenceLastValue(resolved, forKey: storeKey)
        if changed {
            action(resolved)
        }
        return node
    }
}

extension _AnchorPreferenceModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let childSink = _PreferenceRenderSink()
        var childCtx = context.child("anchorPref")
        childCtx.preferenceSink = childSink
        let node = _renderAnyView(content, context: childCtx)
        let anchor = Anchor<A>(
            view: node.view,
            fallbackBounds: CGRect(origin: .zero, size: node.size),
            extract: source._extract
        )
        let transformed = transform(anchor)
        context.preferenceSink?.merge(from: childSink, excluding: ObjectIdentifier(Key.self))
        context.preferenceSink?.setOrReduce(key: Key.self, value: transformed)
        return node
    }
}

extension _TransformAnchorPreferenceModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let childSink = _PreferenceRenderSink()
        var childCtx = context.child("transformAnchorPref")
        childCtx.preferenceSink = childSink
        let node = _renderAnyView(content, context: childCtx)
        let anchor = Anchor<A>(
            view: node.view,
            fallbackBounds: CGRect(origin: .zero, size: node.size),
            extract: source._extract
        )
        childSink.transform(key: Key.self) { val in
            transform(&val, anchor)
        }
        context.preferenceSink?.merge(from: childSink)
        return node
    }
}

extension _BackgroundPreferenceValueView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let childSink = _PreferenceRenderSink()
        var childCtx = context.child("bgPrefContent")
        childCtx.preferenceSink = childSink
        let child = _renderAnyView(content, context: childCtx)
        let resolved = childSink.value(for: Key.self)
        context.preferenceSink?.merge(from: childSink)

        let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: child.size))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - child.size.width) > 1e-4 || abs(container.bounds.size.height - child.size.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: child.size)
        }
        _setFrameIfChanged(child.view, to: CGRect(origin: .zero, size: child.size))
        if child.view.superview !== container {
            container.addSubview(child.view)
        }

        var bgCtx = context.child("bgPref", proposedSize: child.size)
        bgCtx.anchorCoordinateView = container
        let bg = _renderAnyView(background(resolved), context: bgCtx)
        let bgSize = CGSize(
            width: bg.expandsWidth ? child.size.width : bg.size.width,
            height: bg.expandsHeight ? child.size.height : bg.size.height
        )
        let bgOrigin = _prefAlignedOrigin(childSize: bgSize, containerSize: child.size, alignment: alignment)
        _setFrameIfChanged(bg.view, to: CGRect(origin: bgOrigin, size: bgSize))
        bg.view.layoutIfNeeded()
        _reconcileSubviews(of: container, desired: [bg.view, child.view])

        var node = _RenderedNode(view: container, size: child.size)
        node.layoutPriority = child.layoutPriority
        node.layoutValues = child.layoutValues
        node.viewSpacing = child.viewSpacing
        return node
    }
}

extension _OverlayPreferenceValueView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let childSink = _PreferenceRenderSink()
        var childCtx = context.child("ovPrefContent")
        childCtx.preferenceSink = childSink
        let child = _renderAnyView(content, context: childCtx)
        let resolved = childSink.value(for: Key.self)
        context.preferenceSink?.merge(from: childSink)

        let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: child.size))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - child.size.width) > 1e-4 || abs(container.bounds.size.height - child.size.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: child.size)
        }
        _setFrameIfChanged(child.view, to: CGRect(origin: .zero, size: child.size))
        if child.view.superview !== container {
            container.addSubview(child.view)
        }

        var ovCtx = context.child("ovPref", proposedSize: child.size)
        ovCtx.anchorCoordinateView = container
        let ov = _renderAnyView(overlay(resolved), context: ovCtx)
        let ovSize = CGSize(
            width: ov.expandsWidth ? child.size.width : ov.size.width,
            height: ov.expandsHeight ? child.size.height : ov.size.height
        )
        let ovOrigin = _prefAlignedOrigin(childSize: ovSize, containerSize: child.size, alignment: alignment)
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

// MARK: - VStackLayout & HStackLayout

public struct _OpenPeachVStackLayout: Layout, Equatable, Hashable, Sendable {
    public var alignment: HorizontalAlignment
    public var spacing: CGFloat?

    public init(alignment: HorizontalAlignment = .center, spacing: CGFloat? = nil) {
        self.alignment = alignment
        self.spacing = spacing
    }

    private func gap(between first: LayoutSubview, and second: LayoutSubview) -> CGFloat {
        if let spacing {
            return spacing.isFinite ? max(0, spacing) : 0
        }
        return first.spacing.distance(to: second.spacing, along: .vertical)
    }

    public func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) -> CGSize {
        guard !subviews.isEmpty else { return .zero }
        let childProposal = ProposedViewSize(width: proposal.width, height: nil)
        var maxW: CGFloat = 0
        var totalH: CGFloat = 0
        for idx in subviews.indices {
            let s = subviews[idx].sizeThatFits(childProposal)
            maxW = max(maxW, s.width)
            totalH += s.height
            if idx + 1 < subviews.endIndex {
                totalH += gap(between: subviews[idx], and: subviews[idx + 1])
            }
        }
        return CGSize(width: maxW, height: totalH)
    }

    public func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) {
        guard !subviews.isEmpty else { return }
        let childProposal = ProposedViewSize(width: bounds.width, height: nil)
        var y = bounds.minY
        let anchor: UnitPoint
        let xPos: CGFloat
        switch alignment {
        case .leading:
            anchor = .topLeading
            xPos = bounds.minX
        case .center:
            anchor = .top
            xPos = bounds.midX
        case .trailing:
            anchor = .topTrailing
            xPos = bounds.maxX
        }
        for idx in subviews.indices {
            let s = subviews[idx].sizeThatFits(childProposal)
            subviews[idx].place(
                at: CGPoint(x: xPos, y: y),
                anchor: anchor,
                proposal: ProposedViewSize(width: s.width, height: s.height)
            )
            y += s.height
            if idx + 1 < subviews.endIndex {
                y += gap(between: subviews[idx], and: subviews[idx + 1])
            }
        }
    }
}

public struct _OpenPeachHStackLayout: Layout, Equatable, Hashable, Sendable {
    public var alignment: VerticalAlignment
    public var spacing: CGFloat?

    public init(alignment: VerticalAlignment = .center, spacing: CGFloat? = nil) {
        self.alignment = alignment
        self.spacing = spacing
    }

    private func gap(between first: LayoutSubview, and second: LayoutSubview) -> CGFloat {
        if let spacing {
            return spacing.isFinite ? max(0, spacing) : 0
        }
        return first.spacing.distance(to: second.spacing, along: .horizontal)
    }

    public func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) -> CGSize {
        guard !subviews.isEmpty else { return .zero }
        let childProposal = ProposedViewSize(width: nil, height: proposal.height)
        var totalW: CGFloat = 0
        var maxH: CGFloat = 0
        for idx in subviews.indices {
            let s = subviews[idx].sizeThatFits(childProposal)
            totalW += s.width
            maxH = max(maxH, s.height)
            if idx + 1 < subviews.endIndex {
                totalW += gap(between: subviews[idx], and: subviews[idx + 1])
            }
        }
        return CGSize(width: totalW, height: maxH)
    }

    public func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) {
        guard !subviews.isEmpty else { return }
        let childProposal = ProposedViewSize(width: nil, height: bounds.height)
        var x = bounds.minX
        let anchor: UnitPoint
        let yPos: CGFloat
        switch alignment {
        case .top:
            anchor = .topLeading
            yPos = bounds.minY
        case .center:
            anchor = .leading
            yPos = bounds.midY
        case .bottom, .firstTextBaseline, .lastTextBaseline:
            anchor = .bottomLeading
            yPos = bounds.maxY
        }
        for idx in subviews.indices {
            let s = subviews[idx].sizeThatFits(childProposal)
            subviews[idx].place(
                at: CGPoint(x: x, y: yPos),
                anchor: anchor,
                proposal: ProposedViewSize(width: s.width, height: s.height)
            )
            x += s.width
            if idx + 1 < subviews.endIndex {
                x += gap(between: subviews[idx], and: subviews[idx + 1])
            }
        }
    }
}

// MARK: - AnyLayout (Type-Erased Layout)

public struct _OpenPeachAnyLayout: Layout, @unchecked Sendable {
    public struct Cache {
        internal var layoutTypeID: ObjectIdentifier
        internal var boxed: Any
    }

    private let _layoutTypeID: ObjectIdentifier
    private let _makeCache: (LayoutSubviews) -> Any
    private let _updateCache: (inout Any, LayoutSubviews) -> Void
    private let _sizeThatFits: (ProposedViewSize, LayoutSubviews, inout Any) -> CGSize
    private let _placeSubviews: (CGRect, ProposedViewSize, LayoutSubviews, inout Any) -> Void

    public init<L: Layout>(_ layout: L) {
        self._layoutTypeID = ObjectIdentifier(L.self)
        self._makeCache = { subviews in
            layout.makeCache(subviews: subviews)
        }
        self._updateCache = { boxed, subviews in
            var typed = (boxed as? L.Cache) ?? layout.makeCache(subviews: subviews)
            layout.updateCache(&typed, subviews: subviews)
            boxed = typed
        }
        self._sizeThatFits = { proposal, subviews, boxed in
            var typed = (boxed as? L.Cache) ?? layout.makeCache(subviews: subviews)
            let size = layout.sizeThatFits(proposal: proposal, subviews: subviews, cache: &typed)
            boxed = typed
            return size
        }
        self._placeSubviews = { bounds, proposal, subviews, boxed in
            var typed = (boxed as? L.Cache) ?? layout.makeCache(subviews: subviews)
            layout.placeSubviews(in: bounds, proposal: proposal, subviews: subviews, cache: &typed)
            boxed = typed
        }
    }

    public func makeCache(subviews: Subviews) -> Cache {
        Cache(layoutTypeID: _layoutTypeID, boxed: _makeCache(subviews))
    }

    public func updateCache(_ cache: inout Cache, subviews: Subviews) {
        if cache.layoutTypeID == _layoutTypeID {
            _updateCache(&cache.boxed, subviews)
        } else {
            cache = Cache(layoutTypeID: _layoutTypeID, boxed: _makeCache(subviews))
        }
    }

    public func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout Cache
    ) -> CGSize {
        if cache.layoutTypeID != _layoutTypeID {
            cache = Cache(layoutTypeID: _layoutTypeID, boxed: _makeCache(subviews))
        }
        return _sizeThatFits(proposal, subviews, &cache.boxed)
    }

    public func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout Cache
    ) {
        if cache.layoutTypeID != _layoutTypeID {
            cache = Cache(layoutTypeID: _layoutTypeID, boxed: _makeCache(subviews))
        }
        _placeSubviews(bounds, proposal, subviews, &cache.boxed)
    }
}


// MARK: - Public Typealiases (avoid macOS SwiftUICore SIL symbol collisions)

public typealias PreferenceKey = _OpenPeachPreferenceKey
public typealias Anchor<Value> = _OpenPeachAnchor<Value>
public typealias VStackLayout = _OpenPeachVStackLayout
public typealias HStackLayout = _OpenPeachHStackLayout
public typealias AnyLayout = _OpenPeachAnyLayout
