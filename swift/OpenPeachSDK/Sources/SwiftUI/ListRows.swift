import CoreGraphics
import UIKit

// MARK: - Row appearance

nonisolated public struct _ListRowModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let change: @MainActor (inout _RenderedNode, _OpenPeachRenderContext) -> Void
    public var body: Never { fatalError("_ListRowModifierView is a primitive view") }
}

extension _ListRowModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var node = _renderAnyView(content, context: context.child("listRow"))
        if context.inListOrForm { change(&node, context) }
        return node
    }
}

public extension View {
    nonisolated func listRowBackground<V: View>(_ view: V?) -> _ListRowModifierView<Self> {
        nonisolated(unsafe) let background = view
        return _ListRowModifierView(content: self) { node, context in
            guard let background else { return }
            // The table stretches the background over the whole row once it knows the row's size.
            let size = CGSize(width: context.listCardWidth, height: node.size.height)
            node.listRowBackground = _renderAnyView(
                background, context: context.child("listRowBackground", proposedSize: size)
            ).view
        }
    }

    nonisolated func listRowSeparator(_ visibility: Visibility, edges: VerticalEdge.Set = .all) -> _ListRowModifierView<Self> {
        _ListRowModifierView(content: self) { node, _ in
            // Our lists draw one separator per row, below it.
            if edges.contains(.bottom) { node.listRowSeparator = visibility }
        }
    }

    /// Shows or hides the background that a list or form draws behind its rows.
    nonisolated func scrollContentBackground(_ visibility: Visibility) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.hidesListBackground = visibility == .hidden }
    }
}

private struct _MinListRowHeightKey: EnvironmentKey {
    static let defaultValue: CGFloat? = nil
}

public extension EnvironmentValues {
    /// UIKit's default row height, 44 points, until an app sets its own.
    var defaultMinListRowHeight: CGFloat {
        get { explicitMinListRowHeight ?? 44 }
        set { self[_MinListRowHeightKey.self] = newValue }
    }

    internal var explicitMinListRowHeight: CGFloat? { self[_MinListRowHeightKey.self] }
}

// MARK: - Swipe actions

nonisolated public struct _SwipeActionsModifierView<Content: View, Actions: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let edge: HorizontalEdge
    internal let allowsFullSwipe: Bool
    internal let actions: Actions
    public var body: Never { fatalError("_SwipeActionsModifierView is a primitive view") }
}

public extension View {
    nonisolated func swipeActions<T: View>(
        edge: HorizontalEdge = .trailing, allowsFullSwipe: Bool = true, @ViewBuilder content: () -> T
    ) -> _SwipeActionsModifierView<Self, T> {
        _SwipeActionsModifierView(content: self, edge: edge, allowsFullSwipe: allowsFullSwipe, actions: content())
    }
}

/// Slides a row's content aside to show the buttons beneath its edge.
@MainActor
internal final class _SwipeActionsView: UIView {
    var content: UIView?
    var buttons: UIView?
    let filler = UIView()
    /// -1 when the buttons are at the trailing edge, 1 at the leading edge.
    var direction: CGFloat = -1
    /// Whether a long swipe performs the first action.
    var allowsFullSwipe = false
    /// How much of the row a swipe must cover for that: `SwipeExpansionStyle.selection` of SwipeCellKit,
    /// which rebuilds the behaviour of UIKit's rows.
    private static let fullSwipeFraction: CGFloat = 0.5
    private var offset: CGFloat = 0
    private var dragStart: CGFloat = 0

    override init(frame: CGRect = .zero) {
        super.init(frame: frame)
        clipsToBounds = true
        addGestureRecognizer(UIPanGestureRecognizer { [weak self] in self?.pan($0) })
    }

    /// Only a sideways drag is a swipe, so a list still scrolls.
    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard let pan = gestureRecognizer as? UIPanGestureRecognizer else { return true }
        let moved = pan.translation(in: superview)
        return abs(moved.x) > abs(moved.y)
    }

    private var openOffset: CGFloat { (buttons?.bounds.width ?? 0) * direction }

    private func pan(_ recognizer: UIGestureRecognizer) {
        guard let pan = recognizer as? UIPanGestureRecognizer else { return }
        if pan.state == .began { dragStart = offset }
        let wanted = (dragStart + pan.translation(in: superview).x) * direction
        offset = min(max(0, wanted), allowsFullSwipe ? max(bounds.width, abs(openOffset)) : abs(openOffset)) * direction
        if pan.state == .ended, allowsFullSwipe, abs(offset) > max(bounds.width * Self.fullSwipeFraction, abs(openOffset)),
           let first = buttons.flatMap({ Self.outermostButton(in: $0, direction) }) {
            close()
            first.triggerTap()
            return
        }
        // The row settles open or shut, whichever is nearer.
        if pan.state == .ended || pan.state == .cancelled {
            offset = abs(offset) * 2 >= abs(openOffset) ? openOffset : 0
        }
        place()
    }

    private static func outermostButton(in buttons: UIView, _ direction: CGFloat) -> _OpenPeachInteractiveView? {
        var found: [(x: CGFloat, view: _OpenPeachInteractiveView)] = []
        func search(_ view: UIView) {
            if let button = view as? _OpenPeachInteractiveView {
                found.append((button.convert(button.bounds, to: buttons).midX * direction, button))
            } else {
                view.subviews.forEach(search)
            }
        }
        search(buttons)
        return found.min { $0.x < $1.x }?.view
    }

    func close() {
        offset = 0
        place()
    }

    func place() {
        if let content { _setFrameIfChanged(content, to: CGRect(origin: CGPoint(x: offset, y: 0), size: content.bounds.size)) }
        guard let buttons else { return }
        buttons.isHidden = offset == 0
        let x = direction < 0 ? bounds.width - buttons.bounds.width : 0
        _setFrameIfChanged(buttons, to: CGRect(origin: CGPoint(x: x, y: 0), size: buttons.bounds.size))
        // Past the open position the button next to the content widens with the swipe.
        let gap = abs(offset) - buttons.bounds.width
        filler.isHidden = gap <= 0
        guard gap > 0 else { return }
        filler.backgroundColor = Self.color(of: buttons, atX: direction < 0 ? 0 : buttons.bounds.width)
        filler.frame = CGRect(
            x: direction < 0 ? x - gap : buttons.bounds.width, y: 0, width: gap, height: buttons.bounds.height)
    }

    private static func color(of view: UIView, atX x: CGFloat) -> UIColor? {
        for child in view.subviews where child.frame.minX <= x && child.frame.maxX >= x {
            if let color = color(of: child, atX: x - child.frame.minX) { return color }
        }
        return view.backgroundColor.flatMap { $0.cgColor.alpha > 0 ? $0 : nil }
    }
}

private struct _SwipeButton: View {
    let configuration: ButtonStyleConfiguration
    let height: CGFloat

    // iOS draws swipe buttons in gray until they get a tint.
    var body: some View {
        configuration.label
            .foregroundColor(.white)
            // One system spacing on each side, so a button is as wide as its label needs.
            .padding(.horizontal, 16)
            .frame(height: height)
            .background(configuration.role == .destructive ? Color.red : configuration.tint ?? .gray)
    }
}

extension _SwipeActionsModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("swipeContent"))
        let (host, _) = context.reuseOrCreateView(as: _SwipeActionsView.self) { _SwipeActionsView() }
        var node = child._wrapped(in: host)
        // _wrapped puts the content at the origin; the swipe decides where it is.
        host.content = child.view
        host.direction = edge == .trailing ? -1 : 1

        let height = child.size.height
        var actionContext = context.child("swipeActions", proposedSize: CGSize(width: 0, height: height))
        actionContext.buttonStyleKind = .plain
        actionContext.customButtonStyle = { AnyView(_SwipeButton(configuration: $0, height: height)) }
        actionContext.hasExplicitTintColor = false
        actionContext.menuDismiss = { [weak host] in host?.close() }
        let buttons = _renderAnyView(HStack(spacing: 0) { actions }, context: actionContext)
        guard buttons.size.width > 0 else {
            host.buttons = nil
            host.close()
            return node
        }
        host.buttons = buttons.view
        host.allowsFullSwipe = allowsFullSwipe
        buttons.view.frame = CGRect(origin: buttons.view.frame.origin, size: buttons.size)
        // The first action sits at the edge the swipe starts from.
        if edge == .trailing {
            for button in buttons.view.subviews { button.frame.origin.x = buttons.size.width - button.frame.maxX }
        }
        _reconcileSubviews(of: host, desired: [host.filler, buttons.view, child.view])
        host.place()
        node.reRenderWithProposedWidth = nil
        node.reRenderWithProposedHeight = nil
        return node
    }
}
