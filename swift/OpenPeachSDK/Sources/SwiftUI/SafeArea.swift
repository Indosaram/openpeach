import CoreGraphics
import UIKit

/// The room around the safe area of a container. Its content is laid out inside the safe area; what may
/// go beyond it learns after the layout which of its edges lie on the border, and grows from there.
@MainActor
internal struct _SafeRegion {
    /// Covers the safe area and the room around it.
    let view: UIView
    var container: EdgeInsets
    var keyboard: CGFloat = 0
    /// Scroll views keep to the lower side of a navigation bar, which follows their offset itself.
    var hasNavigationBar = false
    let pass: _SafeAreaPass

    var insets: EdgeInsets {
        var insets = container
        insets.bottom = max(insets.bottom, keyboard)
        return insets
    }

    func ignoring(_ regions: SafeAreaRegions, _ edges: Edge.Set) -> _SafeRegion {
        var next = self
        if regions.contains(.container) { next.container = container._without(edges) }
        if regions.contains(.keyboard), edges.contains(.bottom) { next.keyboard = 0 }
        return next
    }

    /// How far `view` could grow from each edge that lies on the border of the safe area.
    func room(around view: UIView) -> EdgeInsets {
        let (frame, bounds, insets) = (view.convert(view.bounds, to: self.view), self.view.bounds, insets)
        guard frame.width > 0, frame.height > 0 else { return EdgeInsets() }
        let slack: CGFloat = 0.5
        return EdgeInsets(
            top: insets.top > 0 && frame.minY <= insets.top + slack ? max(0, frame.minY) : 0,
            leading: insets.leading > 0 && frame.minX <= insets.leading + slack ? max(0, frame.minX) : 0,
            bottom: insets.bottom > 0 && frame.maxY >= bounds.height - insets.bottom - slack ? max(0, bounds.height - frame.maxY) : 0,
            trailing: insets.trailing > 0 && frame.maxX >= bounds.width - insets.trailing - slack ? max(0, bounds.width - frame.maxX) : 0
        )
    }
}

/// The views of one region that depend on where the layout puts them.
@MainActor
internal final class _SafeAreaPass {
    private var waiting: [String: @MainActor () -> Void] = [:]
    private var order: [String] = []

    /// A view that is drawn twice is checked as it was drawn last.
    func afterLayout(_ key: String, _ check: @escaping @MainActor () -> Void) {
        order.removeAll { $0 == key }
        order.append(key)
        waiting[key] = check
    }

    func settle() {
        while !order.isEmpty { waiting.removeValue(forKey: order.removeFirst())?() }
    }
}

extension EdgeInsets {
    internal func _without(_ edges: Edge.Set) -> EdgeInsets {
        EdgeInsets(
            top: edges.contains(.top) ? 0 : top, leading: edges.contains(.leading) ? 0 : leading,
            bottom: edges.contains(.bottom) ? 0 : bottom, trailing: edges.contains(.trailing) ? 0 : trailing)
    }

    internal func _isClose(to other: EdgeInsets) -> Bool {
        abs(top - other.top) < 0.01 && abs(leading - other.leading) < 0.01
            && abs(bottom - other.bottom) < 0.01 && abs(trailing - other.trailing) < 0.01
    }

    internal func _adding(_ other: EdgeInsets) -> EdgeInsets {
        EdgeInsets(
            top: top + other.top, leading: leading + other.leading, bottom: bottom + other.bottom, trailing: trailing + other.trailing)
    }
}

extension CGSize {
    /// Leaves an axis alone that has no proposal.
    internal func _growing(by insets: EdgeInsets, sign: CGFloat = 1) -> CGSize {
        CGSize(
            width: _isSpecified(width) ? max(0, width + sign * (insets.leading + insets.trailing)) : width,
            height: _isSpecified(height) ? max(0, height + sign * (insets.top + insets.bottom)) : height)
    }
}

/// Views that fill the room around the safe area and keep their own content out of it.
@MainActor
internal protocol _FillsSafeAreaRoom {}

extension ScrollView: _FillsSafeAreaRoom {}
extension List: _FillsSafeAreaRoom {}
extension Form: _FillsSafeAreaRoom {}
extension NavigationStack: _FillsSafeAreaRoom {}
extension _OpenPeachNavigationSplitView: _FillsSafeAreaRoom {}
extension NavigationView: _FillsSafeAreaRoom {}
extension TabView: _FillsSafeAreaRoom {}
extension _SafeAreaInsetModifierView: _FillsSafeAreaRoom {}

extension _OpenPeachRenderContext {
    /// The insets of the screen's safe area, wherever in it this view is.
    @MainActor
    var screenSafeAreaInsets: EdgeInsets { safeRegion?.insets ?? safeAreaInsets }

    /// Draws `view` in the part of the proposed size that the safe area insets and the keyboard leave.
    @MainActor
    func renderInSafeArea<V: View>(
        _ view: V, keyboard: CGFloat = 0, belowNavigationBar: Bool = false, fills: Bool = true
    ) -> _RenderedNode {
        let (container, _) = reuseOrCreateView(for: structuralID.child("safeArea"), as: _LayoutView.self) { _LayoutView() }
        let region = _SafeRegion(
            view: container, container: safeAreaInsets, keyboard: keyboard, hasNavigationBar: belowNavigationBar, pass: _SafeAreaPass())
        let insets = region.insets
        var inner = self
        inner.safeRegion = region
        (inner.safeAreaInsets, inner.scrollSafeAreaInset) = (EdgeInsets(), EdgeInsets())
        inner.proposedSize = proposedSize._growing(by: insets, sign: -1)
        var node = _renderAnyView(view, context: inner)
        let content = CGSize(
            width: node.size.width + insets.leading + insets.trailing, height: node.size.height + insets.top + insets.bottom)
        let size = CGSize(
            width: max(content.width, fills && _isSpecified(proposedSize.width) ? proposedSize.width : 0),
            height: max(content.height, fills && _isSpecified(proposedSize.height) ? proposedSize.height : 0))
        _setFrameIfChanged(container, to: CGRect(origin: container.frame.origin, size: size))
        let safe = CGSize(width: size.width - insets.leading - insets.trailing, height: size.height - insets.top - insets.bottom)
        let origin = _alignedOrigin(childSize: node.size, containerSize: safe, alignment: .center)
        _setFrameIfChanged(node.view, to: CGRect(origin: CGPoint(x: insets.leading + origin.x, y: insets.top + origin.y), size: node.size))
        _reconcileSubviews(of: container, desired: [node.view])
        container.layoutIfNeeded()
        region.pass.settle()
        var result = _RenderedNode(view: container, size: size, expandsWidth: fills || node.expandsWidth, expandsHeight: fills || node.expandsHeight)
        if !fills { result._yield(like: node) }
        result.tagValue = node.tagValue
        result.roomFillingView = node.roomFillingView
        return result
    }

    /// Draws a view that grows by the room at `edges` where it touches the border of the safe area. The
    /// layout around it goes on as if it did not grow.
    @MainActor
    func renderGrowing(
        _ regions: SafeAreaRegions, _ edges: Edge.Set, in region: _SafeRegion, name: String,
        _ draw: @escaping @MainActor (_OpenPeachRenderContext, EdgeInsets) -> _RenderedNode
    ) -> _RenderedNode {
        // The keyboard shortens what only fills the container's room.
        let limit = regions.contains(.keyboard) || region.keyboard <= region.container.bottom ? edges : edges.subtracting(.bottom)
        let kept = region.ignoring(regions, edges).insets
        let key = structuralID.child(name).pathKey
        let (container, _) = reuseOrCreateView(for: structuralID.child(name), as: _LayoutView.self) { _LayoutView() }
        let context = self

        func room() -> EdgeInsets {
            let room = region.room(around: container)._without(Edge.Set.all.subtracting(limit))
            return EdgeInsets(
                top: max(0, room.top - kept.top), leading: max(0, room.leading - kept.leading),
                bottom: max(0, room.bottom - kept.bottom), trailing: max(0, room.trailing - kept.trailing))
        }
        /// Nil when the view did not take the additional room, so that growing would change the layout.
        func render(_ room: EdgeInsets, mayFail: Bool) -> _RenderedNode? {
            var next = context
            next.proposedSize = context.proposedSize._growing(by: room)
            var node = draw(next, room)
            if mayFail, node.size.width < next.proposedSize.width - 0.5 && room.leading + room.trailing > 0
                || node.size.height < next.proposedSize.height - 0.5 && room.top + room.bottom > 0 { return nil }
            let size = CGSize(
                width: max(0, node.size.width - room.leading - room.trailing), height: max(0, node.size.height - room.top - room.bottom))
            _setFrameIfChanged(container, to: CGRect(origin: container.frame.origin, size: size))
            _setFrameIfChanged(node.view, to: CGRect(origin: CGPoint(x: -room.leading, y: -room.top), size: node.size))
            _reconcileSubviews(of: container, desired: [node.view])
            node.roomFillingView = node.view
            node.view = container
            node.size = size
            node.accumulatedTransform = nil
            node.reRenderWithProposedWidth = nil
            node.reRenderWithProposedHeight = nil
            return node
        }

        // What it grew by last time, or all around when it is offered the whole safe area.
        let whole = region.view.bounds.size == .zero ? nil : region.view.bounds.size._growing(by: region.insets, sign: -1)
        let all = region.insets._without(Edge.Set.all.subtracting(limit))
        let isOfferedAll = whole.map {
            abs($0.width - proposedSize.width) < 0.5 && abs($0.height - proposedSize.height) < 0.5
        } ?? true
        let guess = stateStore.safeAreaRoom[key] ?? (isOfferedAll ? EdgeInsets(
            top: max(0, all.top - kept.top), leading: max(0, all.leading - kept.leading),
            bottom: max(0, all.bottom - kept.bottom), trailing: max(0, all.trailing - kept.trailing)) : EdgeInsets())
        var drawn = guess
        var node = render(guess, mayFail: true)
        if node == nil {
            drawn = EdgeInsets()
            node = render(drawn, mayFail: false)
        }
        region.pass.afterLayout(key) {
            container.layoutIfNeeded()
            let wanted = room()
            context.stateStore.safeAreaRoom[key] = wanted
            guard !wanted._isClose(to: drawn) else { return }
            let origin = container.frame.origin
            let size = container.bounds.size
            if render(wanted, mayFail: true) == nil { _ = render(wanted, mayFail: false) }
            container.frame = CGRect(origin: origin, size: size)
        }
        return node ?? _RenderedNode(view: container, size: .zero)
    }

    /// Draws a view that fills the room around the safe area itself, where it is the first to do so.
    @MainActor
    func renderFillingRoom(_ view: any _OpenPeachPrimitiveRenderable) -> _RenderedNode? {
        guard let region = safeRegion, view is _FillsSafeAreaRoom else { return nil }
        let edges: Edge.Set = region.hasNavigationBar ? [.leading, .bottom, .trailing] : .all
        return renderGrowing(.container, edges, in: region, name: "safeAreaRoom") { context, room in
            var inner = context
            inner.safeRegion = nil
            (inner.safeAreaInsets, inner.scrollSafeAreaInset) = (room, room)
            return view._renderNode(context: inner)
        }
    }
}

extension _OpenPeachRenderContext {
    /// The traits by which colors and images are chosen here.
    var colorTraits: UITraitCollection {
        UITraitCollection(traitsFrom: [
            UITraitCollection(userInterfaceStyle: environment.colorScheme == .dark ? .dark : .light),
            UITraitCollection(userInterfaceLevel: interfaceLevel),
        ])
    }

    /// Makes this the context of a sheet's own safe area, which has no inset at its top. One that floats lies `inset` points
    /// into the bottom one.
    @MainActor
    mutating func enterSheet(floating: Bool, inset: CGFloat) {
        var insets = screenSafeAreaInsets
        insets.top = 0
        if floating {
            insets.bottom = max(0, insets.bottom - inset)
        }
        safeRegion = nil
        (safeAreaInsets, scrollSafeAreaInset) = (insets, insets)
    }
}

extension UIView {
    /// As in SwiftUI, a container takes touches only where it draws something or has a gesture of its own.
    /// `Color.clear` draws nothing.
    internal var _isTouchable: Bool {
        !(gestureRecognizers ?? []).isEmpty || (backgroundColor?.cgColor.alpha ?? 0) > 0
    }

    /// Whether a view inside that goes beyond the bounds has `point`.
    internal func _overflowContains(_ point: CGPoint) -> Bool {
        guard !clipsToBounds else { return false }
        return subviews.contains { child in
            child.isUserInteractionEnabled && !child.isHidden && child.point(inside: convert(point, to: child), with: nil)
        }
    }
}

/// Draws what is inside at the level of a sheet.
internal final class _ElevatedView: _LayoutView {
    override var traitCollection: UITraitCollection {
        UITraitCollection(traitsFrom: [super.traitCollection, UITraitCollection(userInterfaceLevel: .elevated)])
    }

    override func _openPeachResolveTraitCollection(from parentTraits: UITraitCollection) -> UITraitCollection {
        let base = super._openPeachResolveTraitCollection(from: parentTraits)
        if base.userInterfaceLevel == .elevated { return base }
        return UITraitCollection(traitsFrom: [base, UITraitCollection(userInterfaceLevel: .elevated)])
    }
}

/// Holds other views where the layout put them. As in SwiftUI, what goes beyond it takes touches there too.
internal class _LayoutView: UIView {
    override func point(inside point: CGPoint, with event: Any? = nil) -> Bool {
        super.point(inside: point, with: event) || _overflowContains(point)
    }

    override var _takesTouchesItself: Bool { _isTouchable }
}
