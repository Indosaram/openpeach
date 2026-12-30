import CoreGraphics
import UIKit

// MARK: - Context menus and content shapes

public struct ContentShapeKinds: OptionSet, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let interaction = ContentShapeKinds(rawValue: 1 << 0)
    public static let dragPreview = ContentShapeKinds(rawValue: 1 << 1)
    public static let contextMenuPreview = ContentShapeKinds(rawValue: 1 << 2)
    public static let hoverEffect = ContentShapeKinds(rawValue: 1 << 3)
    public static let accessibility = ContentShapeKinds(rawValue: 1 << 4)
}

nonisolated public struct _ContextMenuModifierView<Content: View, MenuItems: View, Preview: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let items: MenuItems
    internal let preview: Preview?
    public var body: Never { fatalError("_ContextMenuModifierView is a primitive view") }
}

public extension View {
    /// The shape of the part of the view that the given kinds of interaction use.
    nonisolated func contentShape<S: Shape>(_ kind: ContentShapeKinds, _ shape: S, eoFill: Bool = false) -> _ContextModifierView<Self> {
        nonisolated(unsafe) let path: @MainActor (CGSize) -> Path = { shape.path(in: CGRect(origin: .zero, size: $0)) }
        return _ContextModifierView(content: self) { context in
            if kind.contains(.contextMenuPreview) { context.contextMenuPreviewShape = path }
        }
    }

    nonisolated func contextMenu<MenuItems: View>(@ViewBuilder menuItems: () -> MenuItems) -> _ContextMenuModifierView<Self, MenuItems, EmptyView> {
        _ContextMenuModifierView<Self, MenuItems, EmptyView>(content: self, items: menuItems(), preview: nil)
    }

    nonisolated func contextMenu<M: View, P: View>(
        @ViewBuilder menuItems: () -> M, @ViewBuilder preview: () -> P
    ) -> _ContextMenuModifierView<Self, M, P> {
        _ContextMenuModifierView(content: self, items: menuItems(), preview: preview())
    }
}

@MainActor
private final class _ContextMenuHostView: UIView {
    var onLongPress: (() -> Void)?

    override init(frame: CGRect = .zero) {
        super.init(frame: frame)
        let press = UILongPressGestureRecognizer()
        press.addTarget { [weak self] recognizer in
            if recognizer.state == .began { self?.onLongPress?() }
        }
        addGestureRecognizer(press)
    }
}

extension _ContextMenuModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("contextMenu"))
        // A menu without items does not open.
        guard !_flattenNodes(items, context: context.child("contextMenuProbe")).isEmpty else { return child }
        let (host, _) = context.reuseOrCreateView(as: _ContextMenuHostView.self) { _ContextMenuHostView() }
        let node = child._wrapped(in: host)
        let menu = _OpenMenu(context: context)
        host.onLongPress = { menu.open() }
        let shownPreview = preview.map { AnyView($0) }
        if menu.isOpen {
            menu.present(items: AnyView(items), from: host, lifted: shownPreview ?? AnyView(content))
        }
        return node
    }
}

// MARK: - Menu

extension Menu: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let menu = _OpenMenu(context: context)
        // The label is a button in the surrounding button style, as on iOS.
        let open: @MainActor () -> Void = { menu.open() }
        let action = primaryAction ?? { MainActor.assumeIsolated { open() } }
        let node = _renderAnyView(
            Button(action: action) { label }, context: context.child("menuLabel")
        )
        _AccessibilityActions.makeIfNeeded(for: node.view).opensMenu = true
        if menu.isOpen { menu.present(items: AnyView(content), from: node.view, lifted: nil) }
        return node
    }
}

/// Which menu is open is kept with the open picker menus, since only one menu shows at a time.
@MainActor
internal struct _OpenMenu {
    let context: _OpenPeachRenderContext
    private var key: String { context.structuralID.pathKey + ".menuOpen" }

    var isOpen: Bool { context.stateStore.openPickerMenuKeys.contains(key) }

    func open() {
        guard context.environment.isEnabled else { return }
        context.stateStore.openPickerMenuKeys.insert(key)
        context.onInvalidate()
    }

    func close() {
        context.stateStore.openPickerMenuKeys.remove(key)
        context.onInvalidate()
    }

    /// Shows the items on a card beside `source`, over everything else on the screen.
    func present(items: AnyView, from source: UIView, lifted: AnyView?) {
        guard let sink = context.sheetPresentationSink else { return }
        let context = context
        sink.present(for: context.structuralPath + "/menu") { [weak source] screenSize in
            let overlay = UIView(frame: CGRect(origin: .zero, size: screenSize))
            let backdrop = _OpenPeachInteractiveView(frame: overlay.bounds)
            // A menu does not dim the screen, a context menu does: read from an iOS 27.2 simulator.
            backdrop.backgroundColor = lifted == nil
                ? .clear
                : _presentationDimming(isDark: context.environment.colorScheme == .dark)
            backdrop.addGestureRecognizer(UITapGestureRecognizer { [weak backdrop] _ in backdrop?.triggerTap() })
            backdrop.onTapAction = { close() }
            overlay.addSubview(backdrop)

            let anchor = source.map { $0.convert($0.bounds, to: $0.window) } ?? .zero
            if let lifted {
                var liftedContext = context.child("menuPreview", proposedSize: anchor.size)
                liftedContext.sheetPresentationSink = nil
                let node = _renderAnyView(lifted, context: liftedContext)
                node.view.frame = CGRect(origin: anchor.origin, size: node.size)
                node.view.isUserInteractionEnabled = false
                if let shape = context.contextMenuPreviewShape {
                    let mask = CAShapeLayer()
                    mask.frame = CGRect(origin: .zero, size: node.size)
                    mask.path = shape(node.size).cgPath
                    node.view.layer.mask = mask
                }
                overlay.addSubview(node.view)
            }

            let isDark = context.environment.colorScheme == .dark
            let margin = _MenuMetrics.screenMargin
            let width = min(_MenuMetrics.width, screenSize.width - margin * 2)
            var itemContext = context.child("menuItems", proposedSize: CGSize(width: width, height: 0))
            itemContext.font = .system(size: _MenuMetrics.fontSize)
            itemContext.foregroundColor = isDark ? .white : .label
            itemContext.sheetPresentationSink = sink
            itemContext.buttonStyleKind = .plain
            itemContext.customButtonStyle = { AnyView(_MenuRow(configuration: $0, width: width)) }
            itemContext.menuDismiss = { close() }
            let rows = _flattenNodes(items, context: itemContext)
            let card = UIView()
            var y: CGFloat = 0
            for (index, row) in rows.enumerated() {
                // Rows that are not buttons, such as a section's title, get the row's insets here.
                let isButton = row.view is _OpenPeachInteractiveView
                let height = isButton ? row.size.height : max(row.size.height, 0)
                row.view.frame = CGRect(
                    x: isButton ? 0 : _MenuMetrics.rowInset, y: y, width: isButton ? width : row.size.width, height: height
                )
                card.addSubview(row.view)
                y += height
                if index < rows.count - 1 {
                    let hairline = 1 / UIScreen.main.scale
                    let separator = UIView(frame: CGRect(x: 0, y: y - hairline, width: width, height: hairline))
                    separator.backgroundColor = UIColor.separator.withAlphaComponent(0.5)
                    card.addSubview(separator)
                }
            }
            _MenuMetrics.style(card, isDark: isDark)
            // Below the source if it fits there, else above it, always on the screen.
            let safe = context.screenSafeAreaInsets
            let below = anchor.maxY + _MenuMetrics.gap
            let fitsBelow = below + y <= screenSize.height - max(safe.bottom, margin)
            let top = fitsBelow ? below : max(max(safe.top, margin), anchor.minY - _MenuMetrics.gap - y)
            let leading = anchor.midX > screenSize.width / 2 ? anchor.maxX - width : anchor.minX
            card.frame = CGRect(
                x: min(max(margin, leading), screenSize.width - width - margin), y: top, width: width, height: y
            )
            overlay.addSubview(card)
            return overlay
        }
    }
}

/// The look of the menu that a menu-style `Picker` opens, so every menu matches it.
@MainActor
internal enum _MenuMetrics {
    static let width: CGFloat = 240
    static let screenMargin: CGFloat = 16
    static let rowHeight: CGFloat = 44
    static let rowInset: CGFloat = 16
    static let fontSize: CGFloat = 16
    static let gap: CGFloat = 8

    static func style(_ card: UIView, isDark: Bool) {
        // The colors of glass in an iOS 27.2 simulator. The painters add its edge and shadow.
        Glass.regular._apply(to: card.layer, colorScheme: isDark ? .dark : .light)
        card.layer.cornerRadius = 14
        card.layer.cornerCurve = .continuous
    }
}

private struct _MenuRow: View {
    let configuration: ButtonStyleConfiguration
    let width: CGFloat

    var body: some View {
        HStack(spacing: 8) {
            configuration.label
            Spacer(minLength: 0)
        }
        .foregroundColor(configuration.role == .destructive ? .red : nil)
        .padding(.horizontal, _MenuMetrics.rowInset)
        .frame(width: width, height: _MenuMetrics.rowHeight)
        .background(configuration.isPressed ? Color.primary.opacity(0.1) : Color.clear)
    }
}
