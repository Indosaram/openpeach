import CoreGraphics
import UIKit

// MARK: - Fixed size

/// Offers its content no width or height, so the content takes its ideal size on that axis.
nonisolated public struct _FixedSizeModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let horizontal: Bool
    internal let vertical: Bool
    public var body: Never { fatalError("_FixedSizeModifierView is a primitive view") }
}

extension _FixedSizeModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        // The renderer writes "no size proposed" as zero.
        let proposal = CGSize(
            width: horizontal ? 0 : context.proposedSize.width,
            height: vertical ? 0 : context.proposedSize.height
        )
        var node = _renderAnyView(content, context: context.child("fixedSize", proposedSize: proposal))
        if horizontal {
            node.hasRigidWidth = true
            node.expandsWidth = false
            node.reRenderWithProposedWidth = nil
        }
        if vertical { node.expandsHeight = false }
        return node
    }
}

// MARK: - Aspect ratio

/// Offers its content the largest box of the ratio that fits the offered size, or the smallest one
/// that fills it. Without a ratio only images are affected: they keep their own.
public struct _AspectRatioModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let aspectRatio: CGFloat?
    internal let contentMode: ContentMode
    public var body: Never { fatalError("_AspectRatioModifierView is a primitive view") }
}

extension _AspectRatioModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var childContext = context.child("aspectRatio")
        let aspectRatio: CGFloat
        if let given = self.aspectRatio, given > 0 {
            aspectRatio = given
        } else {
            // The ratio of the size the view would like to have.
            var ideal = childContext
            ideal.proposedSize = .zero
            let size = _renderAnyView(content, context: ideal).size
            guard size.width > 0, size.height > 0 else { return _renderAnyView(content, context: childContext) }
            aspectRatio = size.width / size.height
        }

        // A size of zero, or one without a limit, means the axis is free.
        let offered = [context.proposedSize.width, context.proposedSize.height * aspectRatio]
            .filter { $0 > 0 && $0 < _unboundedProposal }
        let width = (contentMode == .fit ? offered.min() : offered.max()) ?? 0
        let box = CGSize(width: width, height: width / aspectRatio)
        childContext.proposedSize = box
        let child = _renderAnyView(content, context: childContext)
        guard width > 0 else { return child }

        let (container, _) = context.reuseOrCreateView(as: _LayoutView.self) { _LayoutView() }
        var node = child._wrapped(in: container)
        node.size = CGSize(
            width: child.expandsWidth ? box.width : child.size.width,
            height: child.expandsHeight ? box.height : child.size.height
        )
        (node.expandsWidth, node.expandsHeight) = (false, false)
        _setFrameIfChanged(child.view, to: CGRect(origin: .zero, size: node.size))
        _setFrameIfChanged(container, to: CGRect(origin: container.frame.origin, size: node.size))
        child.view.layoutIfNeeded()
        (node.yieldsWidth, node.yieldsHeight) = (true, true)
        return node
    }
}

public extension View {
    func aspectRatio(
        _ aspectRatio: CGFloat? = nil, contentMode: ContentMode
    ) -> _AspectRatioModifierView<Self> {
        _AspectRatioModifierView<Self>(content: self, aspectRatio: aspectRatio, contentMode: contentMode)
    }

    func aspectRatio(_ aspectRatio: CGSize, contentMode: ContentMode) -> _AspectRatioModifierView<Self> {
        self.aspectRatio(aspectRatio.width / aspectRatio.height, contentMode: contentMode)
    }

    /// Leaves the view its place in the layout, but neither shows it nor gives it touches.
    func hidden() -> _LayerModifierView<Self> {
        _LayerModifierView(content: self) { view, _ in view.isHidden = true }
    }
}

// MARK: - Content shape

/// Takes touches only inside its shape.
@MainActor
internal final class _ContentShapeView: UIView {
    var path: (@MainActor (CGRect) -> Path)?
    var rule: CGPathFillRule = .winding

    override func point(inside point: CGPoint, with event: Any? = nil) -> Bool {
        path?(bounds).cgPath.contains(point, using: rule) ?? super.point(inside: point, with: event)
    }

    /// A parent that stretches the view stretches its content too.
    override func layoutSubviews() {
        super.layoutSubviews()
        for view in subviews { _setFrameIfChanged(view, to: bounds) }
    }
}

public struct _ContentShapeModifierView<Content: View, S: Shape>: View {
    public typealias Body = Never
    internal let content: Content
    internal let shape: S
    internal let eoFill: Bool
    public var body: Never { fatalError("_ContentShapeModifierView is a primitive view") }
}

extension _ContentShapeModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("contentShape"))
        let (container, _) = context.reuseOrCreateView(as: _ContentShapeView.self) { _ContentShapeView() }
        let shape = shape
        container.path = { shape.path(in: $0) }
        container.rule = eoFill ? .evenOdd : .winding
        return child._wrapped(in: container)
    }
}

public extension View {
    func contentShape<S: Shape>(_ shape: S, eoFill: Bool = false) -> _ContentShapeModifierView<Self, S> {
        _ContentShapeModifierView<Self, S>(content: self, shape: shape, eoFill: eoFill)
    }
}

// MARK: - Mask

/// Shows its content only where the mask view is opaque.
nonisolated public struct _MaskModifierView<Content: View, Mask: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let mask: Mask
    internal let alignment: Alignment
    public var body: Never { fatalError("_MaskModifierView is a primitive view") }
}

extension _MaskModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("maskContent"))
        let (container, _) = context.reuseOrCreateView(as: _LayoutView.self) { _LayoutView() }
        let node = child._wrapped(in: container)
        let shape = _renderAnyView(mask, context: context.child("mask", proposedSize: child.size))
        let size = CGSize(
            width: shape.expandsWidth ? child.size.width : shape.size.width,
            height: shape.expandsHeight ? child.size.height : shape.size.height
        )
        _setFrameIfChanged(
            shape.view,
            to: CGRect(origin: _alignedOrigin(childSize: size, containerSize: child.size, alignment: alignment), size: size)
        )
        shape.view.layoutIfNeeded()
        if container.layer.mask !== shape.view.layer {
            container.layer.mask = shape.view.layer
        }
        return node
    }
}

// MARK: - Equatable views

/// Draws its content; equality only lets SwiftUI skip work, it never changes what is drawn.
public struct EquatableView<Content: View & Equatable>: View {
    public var content: Content

    public init(content: Content) {
        self.content = content
    }

    public var body: Content { content }
}

public extension View where Self: Equatable {
    func equatable() -> EquatableView<Self> {
        EquatableView(content: self)
    }
}

// MARK: - Modifiers on groups

// A stack proposes a size to each child, so a modifier on a group has to reach each child there too.

extension _ContextModifierView: _OpenPeachLayoutChildProvidable {
    @MainActor func _collectLayoutChildren(context: _OpenPeachRenderContext, into out: inout [_LayoutSubviewProxy]) {
        var next = context
        mutateContext(&next)
        _collectLayoutChildrenOf(content, context: next, into: &out)
    }
}

extension _LifecycleModifierView: _OpenPeachLayoutChildProvidable {
    @MainActor func _collectLayoutChildren(context: _OpenPeachRenderContext, into out: inout [_LayoutSubviewProxy]) {
        record(in: context)
        let start = out.count
        _collectLayoutChildrenOf(content, context: context.child("lifecycle"), into: &out)
        // Collecting may be part of a measurement, which records nothing; then drawing a child does.
        for child in out[start...] { child.beforeRender.append { record(in: context) } }
    }
}
