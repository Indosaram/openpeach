import CoreGraphics
#if canImport(Dispatch)
import Dispatch
#endif
import Foundation
import QuartzCore
import UIKit

// MARK: - UIViewRepresentable

public struct UIViewRepresentableContext<Representable: UIViewRepresentable> {
    public let coordinator: Representable.Coordinator
    public internal(set) var transaction = Transaction()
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
    @MainActor static func dismantleUIView(_ uiView: UIViewType, coordinator: Coordinator)
    @MainActor func makeCoordinator() -> Coordinator
    /// The size for a proposal, or nil to take the size that is offered.
    @MainActor func sizeThatFits(_ proposal: ProposedViewSize, uiView: UIViewType, context: Context) -> CGSize?
}

public extension UIViewRepresentable {
    typealias Context = UIViewRepresentableContext<Self>
    var body: Never { fatalError("UIViewRepresentable is a primitive view") }
    @MainActor static func dismantleUIView(_ uiView: UIViewType, coordinator: Coordinator) {}
    @MainActor func sizeThatFits(_ proposal: ProposedViewSize, uiView: UIViewType, context: Context) -> CGSize? { nil }
}

public extension UIViewRepresentable where Coordinator == Void {
    @MainActor func makeCoordinator() -> Void { () }
}

// MARK: - UIViewControllerRepresentable

public struct UIViewControllerRepresentableContext<Representable: UIViewControllerRepresentable> {
    public let coordinator: Representable.Coordinator
    public internal(set) var transaction = Transaction()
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
    @MainActor static func dismantleUIViewController(_ uiViewController: UIViewControllerType, coordinator: Coordinator)
    @MainActor func sizeThatFits(
        _ proposal: ProposedViewSize, uiViewController: UIViewControllerType, context: Context
    ) -> CGSize?
    @MainActor func makeCoordinator() -> Coordinator
}

public extension UIViewControllerRepresentable {
    typealias Context = UIViewControllerRepresentableContext<Self>
    var body: Never { fatalError("UIViewControllerRepresentable is a primitive view") }
    @MainActor static func dismantleUIViewController(
        _ uiViewController: UIViewControllerType, coordinator: Coordinator
    ) {}
    @MainActor func sizeThatFits(
        _ proposal: ProposedViewSize, uiViewController: UIViewControllerType, context: Context
    ) -> CGSize? { nil }
}

public extension UIViewControllerRepresentable where Coordinator == Void {
    @MainActor func makeCoordinator() -> Void { () }
}

/// Draws a view controller through its view, as a child of the controller that hosts the SwiftUI tree.
private struct _HostedController<Base: UIViewControllerRepresentable>: UIViewRepresentable {
    @MainActor
    final class Coordinator {
        let base: Base.Coordinator
        var controller: Base.UIViewControllerType?
        init(_ base: Base.Coordinator) { self.base = base }
    }

    let base: Base
    weak var host: UIViewController?

    func makeCoordinator() -> Coordinator { Coordinator(base.makeCoordinator()) }

    private func baseContext(_ context: Context) -> Base.Context {
        var own = Base.Context(coordinator: context.coordinator.base, environment: context.environment)
        own.transaction = context.transaction
        return own
    }

    func makeUIView(context: Context) -> UIView {
        let controller = base.makeUIViewController(context: baseContext(context))
        context.coordinator.controller = controller
        host?.addChild(controller)
        controller.didMove(toParent: host)
        return controller.view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        guard let controller = context.coordinator.controller else { return }
        base.updateUIViewController(controller, context: baseContext(context))
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UIView, context: Context) -> CGSize? {
        context.coordinator.controller.flatMap {
            base.sizeThatFits(proposal, uiViewController: $0, context: baseContext(context))
        }
    }

    static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
        guard let controller = coordinator.controller else { return }
        Base.dismantleUIViewController(controller, coordinator: coordinator.base)
        controller.removeFromParent()
    }
}

/// A proposal at least this wide stands for "no limit".
internal let _unboundedProposal: CGFloat = 9000

/// Whether a proposed length asks for a size, rather than for the size the view would like.
internal func _isSpecified(_ length: CGFloat) -> Bool { length > 0 && length < _unboundedProposal }

/// What a view takes that fills any space: SwiftUI's ideal length is 10 points (`Color` in a `ScrollView`).
internal func _filledLength(_ proposed: CGFloat) -> CGFloat { _isSpecified(proposed) ? proposed : 10 }

// MARK: - Interactive View & Navigation Metadata Sink

@MainActor
public final class _OpenPeachInteractiveView: UIView {
    public var onTapAction: (() -> Void)?
    public var highlightColor: UIColor?
    public var normalBackgroundColor: UIColor?
    internal var onPressedChange: ((Bool) -> Void)?
    internal var keyboardShortcut: KeyboardShortcut?
    public private(set) var isPressed: Bool = false
    /// Where the last tap was.
    internal var tapLocation = CGPoint.zero

    public func triggerTap() {
        onTapAction?()
    }

    /// Touches count where the content is, which a content shape inside decides.
    public override func point(inside point: CGPoint, with event: Any? = nil) -> Bool {
        var view: UIView = self
        while view.subviews.count == 1, let only = view.subviews.first, only.bounds.size == bounds.size {
            if only is _ContentShapeView { return only.point(inside: convert(point, to: only), with: event) }
            view = only
        }
        return super.point(inside: point, with: event) || _overflowContains(point)
    }

    public func setPressed(_ pressed: Bool) {
        let changed = pressed != isPressed
        isPressed = pressed
        if changed { onPressedChange?(pressed) }
        guard let highlightColor else { return }
        if pressed {
            backgroundColor = highlightColor
        } else {
            backgroundColor = normalBackgroundColor ?? .clear
        }
    }
}

/// Interactive backing view for SwiftUI `Slider` supporting active/inactive tracks,
/// a 28pt circular thumb with shadow, drag/tap gestures, and bounds clamping.
@MainActor
public final class _OpenPeachSliderView: UIView {
    public static let thumbDiameter: CGFloat = 28
    public static let thumbWidth: CGFloat = 37
    public static let thumbHeight: CGFloat = 24
    public static let controlHeight: CGFloat = 31.0
    public static let trackHeight: CGFloat = 6

    public let inactiveTrackView = UIView(frame: .zero)
    public let activeTrackView = UIView(frame: .zero)
    public let thumbView = UIView(frame: .zero)

    internal private(set) var fraction: Double = 0
    internal var trackOriginX: CGFloat = 0
    internal var trackWidth: CGFloat = 0
    internal var lowerBound: Double = 0
    internal var upperBound: Double = 1
    internal var step: Double? = nil
    internal var onValueChanged: ((Double) -> Void)?
    internal var onEditingChanged: ((Bool) -> Void)?

    public override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear

        inactiveTrackView.layer.cornerRadius = Self.trackHeight / 2
        inactiveTrackView.clipsToBounds = true
        addSubview(inactiveTrackView)

        activeTrackView.layer.cornerRadius = Self.trackHeight / 2
        activeTrackView.clipsToBounds = true
        addSubview(activeTrackView)

        thumbView.backgroundColor = .white
        thumbView.layer.cornerRadius = Self.thumbHeight / 2
        thumbView.layer.cornerCurve = .continuous
        thumbView.layer.shadowColor = UIColor.black.cgColor
        thumbView.layer.shadowOpacity = 0.14
        thumbView.layer.shadowRadius = 4
        thumbView.layer.shadowOffset = CGSize(width: 0, height: 1.5)
        addSubview(thumbView)

        let pan = UIPanGestureRecognizer { [weak self] recognizer in
            guard let self, self.isUserInteractionEnabled else { return }
            let loc = recognizer.location(in: self)
            switch recognizer.state {
            case .began:
                self.onEditingChanged?(true)
                self.updateValue(forLocationX: loc.x)
            case .changed:
                self.updateValue(forLocationX: loc.x)
            case .ended, .cancelled:
                self.updateValue(forLocationX: loc.x)
                self.onEditingChanged?(false)
            default:
                break
            }
        }
        pan.minimumMovement = 0
        addGestureRecognizer(pan)

        let tap = UITapGestureRecognizer { [weak self] recognizer in
            guard let self, self.isUserInteractionEnabled else { return }
            let loc = recognizer.location(in: self)
            self.onEditingChanged?(true)
            self.updateValue(forLocationX: loc.x)
            self.onEditingChanged?(false)
        }
        addGestureRecognizer(tap)
    }

    public func updateValue(forLocationX x: CGFloat) {
        guard isUserInteractionEnabled else { return }
        guard x.isFinite else { return }
        let thumbHalfW = Self.thumbWidth / 2
        let usable = max(1, trackWidth - Self.thumbWidth)
        let rawFraction = (x - trackOriginX - thumbHalfW) / usable
        let clampedFraction = min(max(rawFraction, 0), 1)
        setValue(forNormalizedFraction: clampedFraction)
    }

    public func setValue(forNormalizedFraction fraction: CGFloat) {
        guard isUserInteractionEnabled else { return }
        let safeFraction = fraction.isFinite ? min(max(Double(fraction), 0), 1) : 0
        let span = upperBound - lowerBound
        var newValue = span > 0 ? (lowerBound + safeFraction * span) : lowerBound
        if let step, step.isFinite, step > 0, span > 0 {
            newValue = lowerBound + (round((newValue - lowerBound) / step) * step)
        }
        newValue = min(max(newValue, lowerBound), upperBound)
        updateTrackLayout(fraction: span > 0 ? CGFloat((newValue - lowerBound) / span) : 0)
        onValueChanged?(newValue)
    }

    internal func updateTrackLayout(fraction: CGFloat) {
        let clampedFraction = fraction.isFinite ? min(max(fraction, 0), 1) : 0
        self.fraction = Double(clampedFraction)
        let h = bounds.height
        let trackY = ceil(((h - Self.trackHeight) / 2) * 3) / 3
        let safeTrackW = max(0, trackWidth.isFinite ? trackWidth : 0)
        let safeTrackX = trackOriginX.isFinite ? trackOriginX : 0

        _setFrameIfChanged(inactiveTrackView, to: CGRect(x: safeTrackX, y: trackY, width: safeTrackW, height: Self.trackHeight))

        let travel = max(0, safeTrackW - Self.thumbWidth)
        let thumbX = safeTrackX + travel * clampedFraction
        let thumbY = ceil(((h - Self.thumbHeight) / 2) * 3) / 3
        _setFrameIfChanged(thumbView, to: CGRect(x: thumbX, y: thumbY, width: Self.thumbWidth, height: Self.thumbHeight))

        let activeW = min(safeTrackW, max(0, (thumbX + Self.thumbWidth / 2) - safeTrackX))
        _setFrameIfChanged(activeTrackView, to: CGRect(x: safeTrackX, y: trackY, width: activeW, height: Self.trackHeight))
    }
}

/// Collects presented sheets during a render pass so the hosting view can draw them above all of
/// its content, as UIKit presents a sheet, rather than inside the view that declared them.
@MainActor
internal final class _SheetPresentationSink {
    private(set) var reports = 0
    private(set) var presenters: [(_ screenSize: CGSize) -> UIView] = [] { didSet { reports += 1 } }
    private var paths: [String] = []

    /// A view that is drawn twice in a pass presents once.
    func present(for path: String, _ presenter: @escaping (_ screenSize: CGSize) -> UIView) {
        if let index = paths.firstIndex(of: path) {
            presenters[index] = presenter
        } else {
            presenters.append(presenter)
            paths.append(path)
        }
    }

    func removePresenters(from index: Int) {
        guard index < presenters.count else { return }
        presenters.removeSubrange(index...)
        paths.removeSubrange(index...)
    }
}

@MainActor
internal final class _NavigationMetadataSink {
    private(set) var reports = 0
    var title: String? { didSet { reports += 1 } }
    var displayMode: NavigationBarItem.TitleDisplayMode? { didSet { reports += 1 } }
    private var toolbars: [(path: String, items: [ToolbarItem])] = [] { didSet { reports += 1 } }
    var toolbarItems: [ToolbarItem] { toolbars.flatMap(\.items) }

    /// A view that is drawn twice in a pass adds its items once.
    func setToolbarItems(_ items: [ToolbarItem], for path: String) {
        toolbars.removeAll { $0.path == path }
        toolbars.append((path, items))
    }

    var hidesNavigationBar = false { didSet { reports += 1 } }
    var preferredColorScheme: ColorScheme? { didSet { reports += 1 } }
    var contentBackgroundColor: UIColor? { didSet { reports += 1 } }
    var destinationFactories: [ObjectIdentifier: (AnyHashable) -> AnyView] = [:] { didSet { reports += 1 } }
    var presentedDestinations: [(isPresented: Binding<Bool>, destination: () -> AnyView)] = [] { didSet { reports += 1 } }
    var itemDestinations: [(id: AnyHashable, clear: () -> Void, destination: () -> AnyView)] = [] { didSet { reports += 1 } }
    var searchable: _SearchableConfig? { didSet { reports += 1 } }

    func apply(to controller: UIViewController) {
        if let navigation = controller.navigationController, navigation.topViewController === controller,
           navigation.isNavigationBarHidden != hidesNavigationBar {
            navigation.setNavigationBarHidden(hidesNavigationBar, animated: false)
        }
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
        let isDark = preferredColorScheme == .dark
        let scheme: ColorScheme = isDark ? .dark : .light
        if !toolbarItems.isEmpty {
            var left: [UIBarButtonItem] = []
            var right: [UIBarButtonItem] = []
            for item in toolbarItems {
                let barItem: UIBarButtonItem
                if let sysImg = item.systemImage, !sysImg.isEmpty {
                    let pill = _OpenPeachLiquidGlassView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
                    pill.applyGlass(.regular, colorScheme: scheme, cornerRadius: 22)
                    let iv = UIImageView(image: UIImage(systemName: sysImg))
                    iv.tintColor = isDark ? .white : .label
                    iv.contentMode = .scaleAspectFit
                    iv.frame = CGRect(x: 9.5, y: 9.5, width: 25, height: 25)
                    pill.addSubview(iv)
                    let action = item.action
                    let tap = UITapGestureRecognizer { _ in action?() }
                    pill.addGestureRecognizer(tap)
                    barItem = UIBarButtonItem(customView: pill)
                    barItem.title = item.titleText
                    barItem.image = UIImage(systemName: sysImg)
                    barItem.actionHandler = action
                } else if let text = item.titleText, !text.isEmpty {
                    let lbl = UILabel()
                    lbl.text = text
                    lbl.font = item.placement == .confirmationAction
                        ? .systemFont(ofSize: 17, weight: .semibold)
                        : .systemFont(ofSize: 17, weight: .regular)
                    lbl.textColor = isDark ? .white : .label
                    lbl.textAlignment = .center
                    let fitted = lbl.sizeThatFits(CGSize(width: 160, height: 44))
                    let pillW = max(56, ceil(fitted.width) + 24)
                    let pill = _OpenPeachLiquidGlassView(frame: CGRect(x: 0, y: 0, width: pillW, height: 44))
                    pill.applyGlass(.regular, colorScheme: scheme, cornerRadius: 22)
                    lbl.frame = CGRect(x: 12, y: (44 - fitted.height) / 2, width: pillW - 24, height: fitted.height)
                    pill.addSubview(lbl)
                    let action = item.action
                    let tap = UITapGestureRecognizer { _ in action?() }
                    pill.addGestureRecognizer(tap)
                    barItem = UIBarButtonItem(customView: pill)
                    barItem.title = text
                    barItem.actionHandler = action
                } else {
                    continue
                }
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
            if right.count >= 2 && right.allSatisfy({ $0.image != nil }) {
                let slotW: CGFloat = 55
                let capW: CGFloat = right.count == 2 ? 103 : CGFloat(right.count) * slotW
                let capsule = _OpenPeachLiquidGlassView(frame: CGRect(x: 0, y: 0, width: capW, height: 44))
                capsule.applyGlass(.regular, colorScheme: scheme, cornerRadius: 22)
                for (idx, rItem) in right.enumerated() {
                    let slotX: CGFloat = right.count == 2 ? (idx == 0 ? 0 : 49) : CGFloat(idx) * slotW
                    let slot = UIView(frame: CGRect(x: slotX, y: 0, width: slotW, height: 44))
                    slot.backgroundColor = .clear
                    let iv = UIImageView(image: rItem.image)
                    iv.tintColor = isDark ? .white : .label
                    iv.contentMode = .scaleAspectFit
                    let iconX: CGFloat = right.count == 2 ? (idx == 0 ? 11.5 : 18) : (slotW - 25) / 2
                    iv.frame = CGRect(x: iconX, y: 9.5, width: 25, height: 25)
                    slot.addSubview(iv)
                    let action = rItem.actionHandler
                    slot.addGestureRecognizer(UITapGestureRecognizer { _ in action?() })
                    capsule.addSubview(slot)
                }
                let grouped = UIBarButtonItem(customView: capsule)
                controller.navigationItem.rightBarButtonItems = [grouped]
            } else if !right.isEmpty {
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
    let dismantle: @MainActor () -> Void

    init(
        id: StructuralID, typeID: ObjectIdentifier, coordinator: Any, view: UIView,
        dismantle: @escaping @MainActor () -> Void
    ) {
        self.dismantle = dismantle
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
            retire(stale.view, at: id)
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
        if let stale = mountedRepresentables[id] {
            stale.dismantle()
            mountedNodes[id] = nil
            retire(stale.view, at: id)
            mountedRepresentables[id] = nil
            currentMetrics.evictedNodeCount += 1
        }
        let coordinator = representable.makeCoordinator()
        let repCtx = UIViewRepresentableContext<R>(coordinator: coordinator, environment: environment)
        let view = representable.makeUIView(context: repCtx)
        mountedRepresentables[id] = _MountedRepresentableRecord(
            id: id,
            typeID: typeID,
            coordinator: coordinator,
            view: view,
            dismantle: { R.dismantleUIView(view, coordinator: coordinator) }
        )
        mountedNodes[id] = _MountedViewNode(id: id, view: view)
        currentMetrics.totalNodeCount += 1
        currentMetrics.recreatedViewCount += 1
        currentMetrics.recreatedLayerCount += 1
        return (view, coordinator, false)
    }

    func markSubtreeActive(footprint: _SubtreeFootprint) {
        for id in footprint.mountedNodeIDs where mountedNodes[id] != nil {
            if visitedIDs.insert(id).inserted {
                currentMetrics.totalNodeCount += 1
                currentMetrics.reusedViewCount += 1
                currentMetrics.reusedLayerCount += 1
            }
        }
        for id in footprint.mountedRepresentableIDs where mountedRepresentables[id] != nil {
            visitedIDs.insert(id)
        }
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

    /// Takes away a view that is no longer mounted at `id`. The app may keep the view of a representable and show it
    /// again, so that one is destroyed only with its last owner, and stays if it is at another place already.
    private func retire(_ view: UIView, at id: StructuralID) {
        let isOfTheApp = mountedRepresentables[id]?.view === view
        if isOfTheApp, mountedNodes.values.contains(where: { $0.view === view }) { return }
        view.layer.removeAllAnimations()
        view.removeFromSuperview()
        if !isOfTheApp { view.layer.openPeachDestroy() }
    }

    @discardableResult
    func endPass(preservingViews: Set<ObjectIdentifier> = []) -> _ReconciliationMetrics {
        let staleNodeIDs = mountedNodes.keys.filter { !visitedIDs.contains($0) }
        for id in staleNodeIDs {
            if let stale = mountedNodes.removeValue(forKey: id) {
                if !preservingViews.contains(ObjectIdentifier(stale.view)) { retire(stale.view, at: id) }
                currentMetrics.evictedNodeCount += 1
            }
        }

        let staleRepIDs = mountedRepresentables.keys.filter { !visitedIDs.contains($0) }
        for id in staleRepIDs {
            mountedRepresentables.removeValue(forKey: id)?.dismantle()
        }

        return currentMetrics
    }

    func clear() {
        for record in mountedRepresentables.values { record.dismantle() }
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
    private(set) var reports = 0
    var mounted: [String: _MountedTransitionRecord] = [:] { didSet { reports += 1 } }
}

@MainActor
internal final class _SplitSidebarSelectionSink {
    var selectionAdapter: _ListSelectionAdapter? = nil
}

@MainActor
internal struct _OpenPeachRenderContext {
    let stateStore: _OpenPeachStateStore
    var environment: EnvironmentValues
    var structuralID: StructuralID
    var proposedSize: CGSize
    var proposedViewSize: ProposedViewSize? = nil
    var layoutSizingPass: _LayoutSizingPass? = nil
    var deferLayoutChildPreferences: Bool = false
    var font: Font
    var foregroundColor: UIColor
    var foregroundPalette: [UIColor]? = nil
    var symbolRenderingMode: SymbolRenderingMode? = nil
    var tintColor: UIColor
    var multilineTextAlignment: NSTextAlignment
    var lineLimit: Int?
    /// The lines a text makes room for even when it is shorter.
    var minimumLines = 0
    var hasExplicitForegroundColor: Bool = false
    /// The color set around the view, which hierarchical styles take a share of. Nil without one.
    var foregroundBase: UIColor?
    var hasExplicitTintColor: Bool = false
    var inListOrForm: Bool = false
    var listStyleKind: _ListStyleKind = .automatic
    var listCardWidth: CGFloat = 0
    var pickerStyleKind: _PickerStyleKind = .automatic
    var tabViewStyleKind: _TabViewStyleKind = .automatic
    var tabBarBottomInset: CGFloat = 0
    var buttonStyleKind: _ButtonStyleKind = .automatic
    var controlSize: ControlSize = .regular
    var buttonBorderShape: ButtonBorderShape = .automatic
    var progressViewStyleKind: _ProgressViewStyleKind = .automatic
    /// The safe area this view is laid out in. The insets below are those that lie within the view.
    var safeRegion: _SafeRegion?
    var safeAreaInsets: EdgeInsets = EdgeInsets()
    var scrollSafeAreaInset: EdgeInsets = EdgeInsets()
    var backgroundSafeAreaBleed: EdgeInsets = EdgeInsets()
    var hasRoundedBorderTextFields: Bool = false
    var isInGlassEffect: Bool = false
    var isInPresentedSheet: Bool = false
    let onInvalidate: @MainActor () -> Void
    var onSubtreeInvalidate: (@MainActor (StructuralID) -> Void)? = nil
    var isFullRender: Bool = true
    var dirtyObservationIDs: Set<StructuralID> = []
    weak var navigationController: UINavigationController?
    weak var hostingController: UIViewController? = nil
    weak var navigationSink: _NavigationMetadataSink?
    var navigationPathAdapter: _NavigationPathAdapter? = nil
    weak var splitSidebarSelectionSink: _SplitSidebarSelectionSink? = nil
    var listSelectionAdapter: _ListSelectionAdapter? = nil
    var isCompactSplitDetail: Bool = false
    weak var sheetPresentationSink: _SheetPresentationSink? = nil
    var activeAnimation: Animation? = nil
    var isInitialRender: Bool = false
    weak var transitionSink: _TransitionRenderSink? = nil
    weak var preferenceSink: _PreferenceRenderSink? = nil

    /// How often views have told the containers above them something in this pass.
    @MainActor var reports: Int {
        (navigationSink?.reports ?? 0) + (sheetPresentationSink?.reports ?? 0) + (preferenceSink?.reports ?? 0)
            + (transitionSink?.reports ?? 0) + (matchedGeometrySink?.entries.count ?? 0)
    }

    weak var matchedGeometrySink: _MatchedGeometryRenderSink? = nil
    weak var anchorCoordinateView: UIView? = nil
    weak var reconciler: _ViewReconciler? = nil
    var scrollTargets: _ScrollTargets? = nil
    var scrollKeyboardDismissal: ScrollDismissesKeyboardMode = .automatic
    var defaultScrollAnchor: UnitPoint? = nil
    var hiddenScrollIndicators: Axis.Set = []
    var scrollIndicatorFlash = _ScrollIndicatorFlash()
    var verticalBounce: ScrollBounceBehavior = .automatic
    var horizontalBounce: ScrollBounceBehavior = .automatic
    /// Whether a long press on a text offers to copy it.
    var allowsTextSelection = false
    var customButtonStyle: (@MainActor (ButtonStyleConfiguration) -> AnyView)? = nil
    var focusLink: _FocusLink? = nil
    /// Sheets are drawn above the screen's own level, which gives system colors other values in dark mode.
    var interfaceLevel: UIUserInterfaceLevel = .base
    var submitActions: [(triggers: SubmitTriggers, action: () -> Void)] = []
    var submitLabel: SubmitLabel? = nil
    var keyboardType: UIKeyboardType = .default
    var autocapitalizationType: UITextAutocapitalizationType = .sentences
    var keyboardShortcut: KeyboardShortcut? = nil
    var contextMenuPreviewShape: (@MainActor (CGSize) -> Path)? = nil
    /// Closes the menu that the button is in.
    var menuDismiss: (@MainActor () -> Void)? = nil
    var hidesListBackground = false

    var structuralPath: String {
        get { structuralID.pathKey }
        set { structuralID = structuralID.explicit(newValue) }
    }

    /// Runs what builds views and draws this part again when an observable property that it read changes.
    func observing<Result>(_ build: () -> Result) -> Result {
        let (id, invalidateSubtree, invalidate) = (structuralID, onSubtreeInvalidate, onInvalidate)
        let token = stateStore.replaceObservationToken(for: id) {
            MainActor.assumeIsolated {
                if let invalidateSubtree { invalidateSubtree(id) } else { invalidate() }
            }
        }
        return withCancellableObservationTracking(token: token, build)
    }

    /// The same for a closure that a container keeps and calls while it is drawn, after the body it was written in
    /// has been read. The place has an ID of its own, since what the closure returns may be a view with a body.
    func observingContent<Result>(_ build: () -> Result) -> Result {
        guard reconciler != nil else { return build() }
        return child("content").observing(build)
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
        let resolvedID = id ?? structuralID
        let (view, reused): (V, Bool)
        if let reconciler {
            (view, reused) = reconciler.reuseOrCreateView(for: resolvedID, as: type, create: create)
            stateStore.recordMountedNode(resolvedID)
        } else {
            (view, reused) = (create(), false)
        }
        // A color scheme set in the environment holds for the colors and images UIKit resolves by itself too.
        view.overrideUserInterfaceStyle = environment.colorScheme == .dark ? .dark : .light
        return (view, reused)
    }
}

@MainActor
internal struct _RenderedNode {
    var view: UIView
    var size: CGSize
    /// The views of a view written as several, for the container that lays them out.
    var members: [_RenderedNode]?
    var isSpacer: Bool = false
    var spacerMinLength: CGFloat = 0
    var expandsWidth: Bool = false
    var expandsHeight: Bool = false
    /// What the accessibility modifiers inside added up to.
    var accessibilityTraits: AccessibilityTraits = []
    /// The view keeps its width whatever it is offered, so a stack gives it that width first.
    var hasRigidWidth: Bool = false
    var accumulatedTransform: CGAffineTransform? = nil
    var layoutPriority: Double = 0
    var layoutValues: [ObjectIdentifier: Any] = [:]
    var viewSpacing: ViewSpacing = ViewSpacing()
    var tagValue: AnyHashable? = nil
    /// The view inside `view` that grows beyond the safe area.
    var roomFillingView: UIView?
    /// The scroll view, list or other view that this node shows, without what holds it.
    var contentView: UIView { roomFillingView ?? view }
    var listRowInsets: EdgeInsets? = nil
    var listRowBackground: UIView? = nil
    var listRowSeparator: Visibility = .automatic
    /// Positions that the view sets for its own alignment guides.
    var alignmentGuides = _AlignmentGuides()
    /// The view took the room it was offered, up to a maximum of its own, and would do with less.
    var yieldsWidth: Bool = false
    var yieldsHeight: Bool = false
    var reRenderWithProposedWidth: (@MainActor (CGFloat) -> _RenderedNode)? = nil
    var reRenderWithProposedHeight: (@MainActor (CGFloat) -> _RenderedNode)? = nil

    /// For a view that draws `child` at the child's own size.
    mutating func _yield(like child: _RenderedNode) {
        yieldsWidth = child.expandsWidth || child.yieldsWidth
        yieldsHeight = child.expandsHeight || child.yieldsHeight
    }
}

/// Shares `room` among the views of a stack that take what they are offered. As in SwiftUI, the view
/// that wants the least is asked first and gets an equal share of what is left, so what one view does
/// not need goes to the next.
@MainActor
private func _shareRoom(
    _ room: CGFloat, among indices: [Int], of children: inout [_RenderedNode],
    length: WritableKeyPath<CGSize, CGFloat>, reRender: KeyPath<_RenderedNode, (@MainActor (CGFloat) -> _RenderedNode)?>
) {
    var room = max(0, room)
    let order = indices.sorted { children[$0].size[keyPath: length] < children[$1].size[keyPath: length] }
    for (place, index) in order.enumerated() {
        let offer = room / CGFloat(order.count - place)
        if children[index].size[keyPath: length] > offer {
            if let reRender = children[index][keyPath: reRender] {
                children[index] = reRender(offer)
            } else {
                children[index].size[keyPath: length] = offer
            }
        }
        room = max(0, room - children[index].size[keyPath: length])
    }
}

// MARK: - Dynamic Property Binding

@MainActor
internal func _bindDynamicProperties(
    of value: Any,
    context: _OpenPeachRenderContext,
    keyPrefix: String? = nil,
    depth: Int = 0
) {
    guard depth < 4 else { return }
    let mirror = Mirror(reflecting: value)
    let basePath = keyPrefix ?? context.structuralID.pathKey
    for (idx, child) in mirror.children.enumerated() {
        let label = child.label ?? "p\(idx)"
        let childKey = "\(basePath).\(label)"
        if let prop = child.value as? _OpenPeachDynamicProperty {
            prop._bind(
                store: context.stateStore,
                key: childKey,
                environment: context.environment,
                onInvalidate: context.onInvalidate
            )
        } else if child.value is any DynamicProperty {
            _bindDynamicProperties(of: child.value, context: context, keyPrefix: childKey, depth: depth + 1)
        } else if label.hasPrefix("_"), Mirror(reflecting: child.value).displayStyle == .struct {
            // Custom `@propertyWrapper` structs (such as `@DataStore`) may wrap `@State`/`@Environment`
            // without explicitly declaring `DynamicProperty` conformance.
            _bindDynamicProperties(of: child.value, context: context, keyPrefix: childKey, depth: depth + 1)
        }
    }
}

/// A view that evaluates the body of something that is not a view, such as a modifier or a style.
@MainActor
internal protocol _OpenPeachBodyHost {
    /// The value whose `@State`, `@Environment` and similar properties the body reads.
    var _dynamicPropertyOwner: Any { get }
}

private struct _ModifierBody<Modifier: ViewModifier>: View, _OpenPeachBodyHost {
    let modifier: Modifier
    let content: _ViewModifier_Content<Modifier>
    var _dynamicPropertyOwner: Any { modifier }
    var body: Modifier.Body { modifier.body(content: content) }
}

// MARK: - Primitive Render Protocol

internal protocol _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode
}

internal protocol _OpenPeachMultiChildRenderable {
    @MainActor func _renderChildren(context: _OpenPeachRenderContext) -> [_RenderedNode]
}

// MARK: - Alignment Position Helper

internal func _alignedOrigin(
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
/// `flattening` is set by a container that lays out each view of a view written as several (`_RenderedNode.members`).
internal func _renderAnyView<V: View>(
    _ view: V, context: _OpenPeachRenderContext, flattening: Bool = false
) -> _RenderedNode {
    var node = _renderOnce(view, context: context, flattening: flattening)
    if node.isSpacer { return node }
    if node.expandsWidth || node.yieldsWidth, node.reRenderWithProposedWidth == nil {
        node.reRenderWithProposedWidth = { width in
            var next = context
            next.proposedSize.width = width
            return _renderAnyView(view, context: next)
        }
    }
    if node.expandsHeight || node.yieldsHeight, node.reRenderWithProposedHeight == nil {
        node.reRenderWithProposedHeight = { height in
            var next = context
            next.proposedSize.height = height
            return _renderAnyView(view, context: next)
        }
    }
    return node
}

@MainActor
private func _renderOnce<V: View>(_ view: V, context: _OpenPeachRenderContext, flattening: Bool) -> _RenderedNode {
    if let primitive = view as? _OpenPeachPrimitiveRenderable {
        return context.renderFillingRoom(primitive) ?? primitive._renderNode(context: context)
    }
    if let representable = view as? any UIViewRepresentable {
        return _renderRepresentable(representable, context: context)
    }
    if let representable = view as? any UIViewControllerRepresentable {
        func hosted<R: UIViewControllerRepresentable>(_ base: R) -> _RenderedNode {
            _renderRepresentable(_HostedController(base: base, host: context.hostingController), context: context)
        }
        return hosted(representable)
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
        let (empty, _) = context.reuseOrCreateView(as: _LayoutView.self) { _LayoutView(frame: .zero) }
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
       cached.isFlattened == flattening,
       abs(cached.proposedSize.width - context.proposedSize.width) < 1e-4,
       abs(cached.proposedSize.height - context.proposedSize.height) < 1e-4
    {
        context.reconciler?.markSubtreeActive(footprint: cached.footprint)
        context.stateStore.markSubtreeActive(footprint: cached.footprint, rootID: nodeID)
        return cached.node
    }

    if canTrackSubtree {
        context.stateStore.beginSubtreeScope()
    }
    let reports = context.reports
    _bindDynamicProperties(of: (view as? _OpenPeachBodyHost)?._dynamicPropertyOwner ?? view, context: context)
    let typeName = String(describing: V.self)
    let bodyValue: V.Body
    if canTrackSubtree {
        bodyValue = context.observing { view.body }
    } else {
        bodyValue = view.body
    }
    let bodyContext = context.child(.type(typeName))
    let rendered: _RenderedNode
    if flattening {
        // A view that is written as several views gives its container each of them.
        let members = _flattenNodes(bodyValue, context: bodyContext)
        rendered = members.count == 1 ? members[0] : _RenderedNode(view: members.first?.view ?? UIView(), size: .zero, members: members)
    } else {
        rendered = _renderAnyView(bodyValue, context: bodyContext)
    }
    if canTrackSubtree {
        let footprint = context.stateStore.endSubtreeScope()
        // What a view tells the containers above it is collected anew in each pass, so such a view has to be drawn again.
        context.stateStore.cacheSubtree(
            context.reports != reports ? nil :
            _CachedSubtreeEntry(
                viewType: ObjectIdentifier(V.self),
                proposedSize: context.proposedSize,
                isFlattened: flattening,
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
        context.stateStore.recordMountedRepresentable(context.structuralID)
        view = res.view
        coordinator = res.coordinator
    } else {
        coordinator = rep.makeCoordinator()
        let repCtx = UIViewRepresentableContext<R>(coordinator: coordinator, environment: context.environment)
        view = rep.makeUIView(context: repCtx)
    }
    var repCtx = UIViewRepresentableContext<R>(coordinator: coordinator, environment: context.environment)
    repCtx.transaction.animation = context.activeAnimation
    var size = CGSize(
        width: context.proposedSize.width > 0 ? context.proposedSize.width : 200,
        height: context.proposedSize.height > 0 ? context.proposedSize.height : 120
    )
    _setFrameIfChanged(view, to: CGRect(origin: .zero, size: size))
    rep.updateUIView(view, context: repCtx)
    let proposal = ProposedViewSize(
        width: context.proposedSize.width > 0 ? context.proposedSize.width : nil,
        height: context.proposedSize.height > 0 ? context.proposedSize.height : nil
    )
    if let fitted = rep.sizeThatFits(proposal, uiView: view, context: repCtx) {
        size = fitted
        _setFrameIfChanged(view, to: CGRect(origin: view.frame.origin, size: size))
        return _RenderedNode(view: view, size: size)
    }
    // A view without a size of its own takes the room that the others in a stack leave.
    let own = view.intrinsicContentSize
    return _RenderedNode(
        view: view, size: size,
        expandsWidth: own.width == UIView.noIntrinsicMetric, expandsHeight: own.height == UIView.noIntrinsicMetric)
}

@MainActor
internal func _flattenNodes<V: View>(_ view: V, context: _OpenPeachRenderContext) -> [_RenderedNode] {
    if view is EmptyView {
        return []
    }
    if let multi = view as? _OpenPeachMultiChildRenderable {
        return multi._renderChildren(context: context)
    }
    let node = _renderAnyView(view, context: context, flattening: true)
    return node.members ?? [node]
}

// MARK: - Primitive Render Conformances

extension EmptyView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let (empty, _) = context.reuseOrCreateView(as: _LayoutView.self) { _LayoutView(frame: .zero) }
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
        return _layoutVStack(children: children, alignment: .center, spacing: 8, proposed: context.proposedSize, context: context)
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
        return _layoutVStack(children: children, alignment: .center, spacing: 8, proposed: context.proposedSize, context: context)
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
        // A list row may be written as several views of which one is there, and keeps that one's row settings.
        if children.count == 1 { return children[0] }
        // Several views without a container are stacked with the default spacing.
        return _layoutVStack(children: children, alignment: .center, spacing: 8, proposed: context.proposedSize, context: context)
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
            let children = _flattenNodes(childCtx.observingContent { content(element) }, context: childCtx)
            if let targets = context.scrollTargets, let first = children.first {
                targets.record(first.view, for: AnyHashable(element[keyPath: idKeyPath]))
            }
            nodes.append(contentsOf: children)
        }
        return nodes
    }

    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let children = _renderChildren(context: context)
        return _layoutVStack(children: children, alignment: .center, spacing: 8, proposed: context.proposedSize, context: context)
    }
}

// MARK: - Text, Image, Color, Spacer, Divider

extension Text: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        if context.allowsTextSelection {
            var context = context.child("selectable")
            context.allowsTextSelection = false
            let content = content
            return _renderAnyView(contextMenu { Button("Copy") { UIPasteboard.general.string = content } }, context: context)
        }
        let (label, reused) = context.reuseOrCreateView(as: UILabel.self) { UILabel() }
        var resolvedFont = fontOverride ?? context.font
        if let weight { resolvedFont = resolvedFont.weight(weight) }
        if isItalic { resolvedFont = resolvedFont.italic() }
        if isMonospacedDigit || context.environment._usesMonospacedDigits {
            resolvedFont = resolvedFont.monospacedDigit()
        }
        resolvedFont = resolvedFont._scaled(for: context.environment.dynamicTypeSize)
        let targetUIFont = resolvedFont.uiFont
        let colorTraits = context.colorTraits
        var targetColor = context.foreground(foregroundColorOverride ?? context.foregroundColor, isText: true)
            .resolvedColor(with: colorTraits)
        if context.isInGlassEffect && context.environment.colorScheme == .dark {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            if targetColor.getRed(&r, green: &g, blue: &b, alpha: &a) {
                let chroma = max(r, max(g, b)) - min(r, min(g, b))
                if chroma > 0.2 {
                    targetColor = UIColor(
                        red: min(1.0, r + 0.22),
                        green: min(1.0, g + 0.17),
                        blue: min(1.0, b + 0.01),
                        alpha: a
                    )
                }
            }
        }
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
        let targetLineBreakMode = context.environment.truncationMode._lineBreakMode
        if label.lineBreakMode != targetLineBreakMode {
            label.lineBreakMode = targetLineBreakMode
        }
        let minimumScale = context.environment.minimumScaleFactor
        if label.minimumScaleFactor != minimumScale {
            label.minimumScaleFactor = minimumScale
            label.adjustsFontSizeToFitWidth = minimumScale < 1
        }
        let hasCjkScalar = content.unicodeScalars.contains { s in
            let v = s.value
            return (v >= 0x3000 && v <= 0x9FFF) || (v >= 0xAC00 && v <= 0xD7AF) || (v >= 0x3130 && v <= 0x318F)
        }
        let effectiveDefaultLineSpacing: CGFloat = (targetLines == 1 || hasCjkScalar) ? 0 : resolvedFont.defaultLineSpacing
        if !reused || abs(label._defaultLineSpacing - effectiveDefaultLineSpacing) > 1e-4 {
            label._defaultLineSpacing = effectiveDefaultLineSpacing
        }

        let environmentKerning = context.environment._kerning
        let extraLineSpacing = context.environment.lineSpacing
        let lineHeight = context.environment.lineHeight
        var paragraphStyle: NSMutableParagraphStyle?
        if extraLineSpacing > 0 || lineHeight != nil {
            // An explicit paragraph style replaces the label's own paragraph attributes.
            let style = NSMutableParagraphStyle()
            style.alignment = targetAlignment
            style.lineBreakMode = targetLineBreakMode
            style.lineSpacing = effectiveDefaultLineSpacing + extraLineSpacing
            lineHeight?.apply(to: style, pointSize: targetUIFont.pointSize)
            paragraphStyle = style
        }

        let hasRichRuns = (runs != nil && (runs?.count ?? 0) > 1)
            || (trackingValue ?? environmentKerning) != 0
            || paragraphStyle != nil
        if hasRichRuns {
            let resolvedRuns = _resolvedRuns()
            let attributed = NSMutableAttributedString(string: "")
            for run in resolvedRuns {
                var runFont = run.fontOverride ?? context.font
                if let weight = run.weight { runFont = runFont.weight(weight) }
                if run.isItalic { runFont = runFont.italic() }
                if run.isMonospacedDigit || context.environment._usesMonospacedDigits {
                    runFont = runFont.monospacedDigit()
                }
                let runColor = context.foreground(run.foregroundColorOverride ?? context.foregroundColor, isText: true)
                var attrs: [NSAttributedString.Key: Any] = [
                    .font: runFont._scaled(for: context.environment.dynamicTypeSize).uiFont,
                    .foregroundColor: runColor,
                ]
                let kerning = run.tracking ?? environmentKerning
                if kerning != 0 {
                    attrs[.kern] = Double(kerning)
                }
                if run.isUnderlined { attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue }
                if run.isStruckThrough { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
                if let paragraphStyle {
                    attrs[.paragraphStyle] = paragraphStyle
                }
                attributed.append(NSAttributedString(string: run.content, attributes: attrs))
            }
            if !reused || label.attributedText != attributed {
                label.attributedText = attributed
            }
        } else {
            if label._hasExplicitAttributedText {
                label.attributedText = nil
            }
            if !reused || label.text != content {
                label.text = content
            }
        }
        if !reused || abs(label._openPeachLineSpacing) > 1e-4 {
            label._openPeachLineSpacing = 0
        }

        let fitLimit = CGSize(
            width: context.proposedSize.width > 0 ? context.proposedSize.width : 10000,
            height: context.proposedSize.height > 0 ? context.proposedSize.height : 10000
        )
        var measured = label.sizeThatFits(fitLimit)
        if targetLines == 1, minimumScale < 1 {
            // Text that can shrink takes the width it is offered before it truncates.
            measured.width = label.sizeThatFits(CGSize(width: 10000, height: fitLimit.height)).width
        }
        let w = measured.width > 0 ? min(fitLimit.width, measured.width) : CGFloat(content.count) * (resolvedFont.size * 0.55)
        let h = measured.height > 0 ? measured.height : resolvedFont.size * 1.25
        let size = CGSize(width: w, height: h)
        if !reused {
            label.frame = CGRect(origin: .zero, size: size)
        } else if abs(label.bounds.size.width - size.width) > 1e-4 || abs(label.bounds.size.height - size.height) > 1e-4 {
            label.frame = CGRect(origin: label.frame.origin, size: size)
        }
        guard context.minimumLines > 1 else { return _RenderedNode(view: label, size: size) }
        // The text stays at the top of the lines it makes room for.
        let reserved = _heightOfLines(context.minimumLines, like: label)
        let (room, _) = context.reuseOrCreateView(for: context.structuralID.child("reservedLines"), as: _LayoutView.self) { _LayoutView() }
        label.frame.origin = .zero
        _setFrameIfChanged(room, to: CGRect(origin: room.frame.origin, size: CGSize(width: w, height: max(h, reserved))))
        _reconcileSubviews(of: room, desired: [label])
        return _RenderedNode(view: room, size: room.bounds.size)
    }
}

/// The height of `count` lines in the font, and with the line spacing, of `label`.
@MainActor
private func _heightOfLines(_ count: Int, like label: UILabel) -> CGFloat {
    let lines = UILabel()
    lines.font = label.font
    lines.numberOfLines = 0
    lines._defaultLineSpacing = label._defaultLineSpacing
    let text = Array(repeating: "A", count: count).joined(separator: "\n")
    if label._hasExplicitAttributedText, let attributed = label.attributedText, attributed.length > 0 {
        lines.attributedText = NSAttributedString(string: text, attributes: attributed.attributes(at: 0, effectiveRange: nil))
    } else {
        lines.text = text
    }
    return lines.sizeThatFits(CGSize(width: 10000, height: 10000)).height
}

extension Image: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let colorTraits = context.colorTraits
        let uiImg: UIImage?
        let isSystemSymbol: Bool
        switch source {
        case .named(let name):
            uiImg = UIImage(named: name, in: nil, compatibleWith: colorTraits)
            isSystemSymbol = false
        case .system(let name):
            uiImg = UIImage(systemName: name)
            isSystemSymbol = true
        case .uiImage(let img):
            uiImg = img
            isSystemSymbol = false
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
        let resolvedTint = context.foregroundColor.resolvedColor(with: colorTraits)
        if !reused || iv.tintColor != resolvedTint {
            iv.tintColor = resolvedTint
        }
        if isSystemSymbol {
            let resolvedMode = symbolRenderingModeOverride ?? context.symbolRenderingMode
            // Matches OP_IMAGE_RENDERING_* in op_commit.h:
            // 0 = original/auto, 1 = template/monochrome, 2 = hierarchical, 3 = palette, 4 = multicolor
            let modeCode: UInt32
            if resolvedMode == .multicolor {
                modeCode = 4
            } else if resolvedMode == .hierarchical {
                modeCode = 2
            } else if resolvedMode == .palette {
                modeCode = 3
            } else if resolvedMode == .monochrome {
                modeCode = 1
            } else {
                modeCode = 0
            }
            if iv.layer.symbolRenderingMode != modeCode {
                iv.layer.symbolRenderingMode = modeCode
            }
            let paletteCGColors = (context.foregroundPalette ?? []).map { $0.resolvedColor(with: colorTraits).cgColor }
            if iv.layer.foregroundPalette != paletteCGColors {
                iv.layer.foregroundPalette = paletteCGColors
            }
        }
        let targetMode: UIView.ContentMode
        if isResizable, !isSystemSymbol {
            targetMode = .scaleToFill
        } else {
            targetMode = isSystemSymbol ? .scaleAspectFit : .center
        }
        if !reused || iv.contentMode != targetMode {
            iv.contentMode = targetMode
        }

        var defaultSize: CGSize
        if isSystemSymbol {
            let pt = context.uiFont.pointSize
            if let s = uiImg?.size, s.width > 0 && s.height > 0 {
                let sf: CGFloat = pt / 17.0
                // SF Pro Display (>= 24pt) has a slightly taller capHeight ratio than SF Pro Text (17pt).
                let displayHeightScale: CGFloat = pt >= 24.0 ? 1.008 : 1.0
                let captionWidthScale: CGFloat = pt <= 12.0 ? 0.97 : 1.0
                let weightScale: CGFloat = context.uiFont._weight >= UIFont.Weight.semibold.rawValue ? 1.05 : 1.0
                defaultSize = CGSize(width: s.width * sf * captionWidthScale * weightScale, height: s.height * sf * displayHeightScale * weightScale)
            } else {
                let widthMult: CGFloat
                let heightMult: CGFloat
                var minSide: CGFloat = 16
                if case .system(let name) = source, name.hasPrefix("cloud.") {
                    widthMult = 1.422
                    heightMult = 1.355
                } else if case .system(let name) = source, name == "drop" || name.hasPrefix("drop.") {
                    widthMult = 1.035
                    heightMult = 1.222
                    minSide = 12
                } else if case .system(let name) = source, name.contains("triangle") {
                    widthMult = 1.236
                    heightMult = 1.14
                } else if pt >= 20 {
                    widthMult = 1.118
                    heightMult = 1.13
                } else if pt >= 16.5 {
                    widthMult = 1.158
                    heightMult = 1.14
                } else {
                    widthMult = 1.05
                    heightMult = 1.05
                }
                defaultSize = CGSize(width: max(minSide, pt * widthMult), height: max(minSide, pt * heightMult))
            }
        } else if let s = uiImg?.size, s.width > 0 && s.height > 0 {
            defaultSize = s
        } else {
            defaultSize = CGSize(width: 24, height: 24)
        }
        if isResizable {
            // Along an axis without a proposal the image keeps its own length.
            if _isSpecified(context.proposedSize.width) { defaultSize.width = context.proposedSize.width }
            if _isSpecified(context.proposedSize.height) { defaultSize.height = context.proposedSize.height }
        }
        if !reused {
            iv.frame = CGRect(origin: .zero, size: defaultSize)
        } else if abs(iv.bounds.size.width - defaultSize.width) > 1e-4 || abs(iv.bounds.size.height - defaultSize.height) > 1e-4 {
            iv.frame = CGRect(origin: iv.frame.origin, size: defaultSize)
        }
        switch source {
        case .named(let name):
            iv.layer.semantics = OPCommitSemantics(role: OPCommitRole.image, imageName: name)
        case .system(let name):
            iv.layer.semantics = OPCommitSemantics(role: OPCommitRole.image, systemImage: name)
        case .uiImage:
            iv.layer.semantics = OPCommitSemantics(role: OPCommitRole.image)
        }
        var node = _RenderedNode(
            view: iv,
            size: defaultSize,
            expandsWidth: isResizable,
            expandsHeight: isResizable
        )
        if isSystemSymbol {
            // Symbols are drawn around the middle of the capital letters beside them.
            let baseline = (node.size.height + context.uiFont.capHeight) / 2
            node.alignmentGuides.vertical[.firstTextBaseline] = baseline
            node.alignmentGuides.vertical[.lastTextBaseline] = baseline
        }
        return node
    }
}

extension Color: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let (v, reused) = context.reuseOrCreateView(as: _LayoutView.self) { _LayoutView() }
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
            width = _filledLength(context.proposedSize.width)
            height = _filledLength(context.proposedSize.height)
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

extension Label: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var iconCtx = context.child("LabelIcon")
        if context.inListOrForm {
            if !context.hasExplicitForegroundColor {
                iconCtx.foregroundColor = context.tintColor
            }
            if context.font == .body {
                iconCtx.font = .system(size: 23, weight: .regular)
            }
        }
        let iconNode = _renderAnyView(icon, context: iconCtx)
        let titleCtx = context.child("LabelTitle")
        let titleNode = _renderAnyView(title, context: titleCtx)

        let slotW: CGFloat = context.inListOrForm ? 28 : iconNode.size.width
        let gap: CGFloat = context.inListOrForm ? 12 : 8.0
        let totalW = slotW + gap + titleNode.size.width
        let totalH = context.inListOrForm ? titleNode.size.height : max(iconNode.size.height, titleNode.size.height)
        let size = CGSize(width: totalW, height: totalH)

        let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: size))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - size.width) > 1e-4 || abs(container.bounds.size.height - size.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: size)
        }
        let iconX = (slotW - iconNode.size.width) / 2 - (context.inListOrForm ? 1.0 : 0)
        let iconY = (totalH - iconNode.size.height) / 2
        let titleY = (totalH - titleNode.size.height) / 2 - (context.inListOrForm ? 0 : 1.0 / max(1.0, UIScreen.main.scale))
        _setFrameIfChanged(iconNode.view, to: CGRect(x: iconX, y: iconY, width: iconNode.size.width, height: iconNode.size.height))
        _setFrameIfChanged(titleNode.view, to: CGRect(x: slotW + gap, y: titleY, width: titleNode.size.width, height: titleNode.size.height))
        _reconcileSubviews(of: container, desired: [iconNode.view, titleNode.view])
        return _RenderedNode(view: container, size: size)
    }
}

extension _OpenPeachLinearGradient: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let (v, reused) = context.reuseOrCreateView(as: _LayoutView.self) { _LayoutView() }
        let stops = gradient.stops
        if stops.count >= 2 {
            let colors = stops.map { $0.color.uiColor.cgColor }
            let locations = stops.map { $0.location }
            let payload = CALayer.LinearGradientPayload(
                startPoint: CGPoint(x: startPoint.x, y: startPoint.y),
                endPoint: CGPoint(x: endPoint.x, y: endPoint.y),
                colors: colors,
                locations: locations
            )
            if v.layer.linearGradient != payload {
                v.layer.linearGradient = payload
            }
            if v.backgroundColor != .clear {
                v.backgroundColor = .clear
            }
        } else {
            v.layer.linearGradient = nil
            let c = gradient.primaryColor.uiColor
            if !reused || v.backgroundColor != c {
                v.backgroundColor = c
            }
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
            width = _filledLength(context.proposedSize.width)
            height = _filledLength(context.proposedSize.height)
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
        let (v, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let spacerView = _LayoutView(frame: .zero)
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

/// What a sheet, an alert or a context menu lays over the screen behind it. In an iOS 27.2 simulator it turns 128 and 255 into 102 and
/// 204 in light mode and into 67 and 133 in dark mode.
internal func _presentationDimming(isDark: Bool) -> UIColor {
    UIColor(white: 0, alpha: isDark ? 0.478 : 0.2)
}

extension Divider: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let w = context.proposedSize.width > 0 ? context.proposedSize.width : 100
        let hairH: CGFloat = 1.0 / max(1.0, UIScreen.main.scale)
        let isDark = context.environment.colorScheme == .dark
        let divColor: UIColor
        if context.isInGlassEffect || context.isInPresentedSheet {
            // On glass the line is not blended but takes 25 off a light ground and adds 41 to a dark one: measured in
            // an iOS 27.2 simulator and equal in the conformance captures 08 and 14. These are the colors that do so
            // on a ground of 242, and of 32 (a sheet) and 68 (a card).
            divColor = isDark
                ? UIColor(white: 1, alpha: context.isInGlassEffect ? 41.0 / (255 - 68) : 41.0 / (255 - 32))
                : UIColor(red: 60 / 255, green: 60 / 255, blue: 67 / 255, alpha: 25.0 / (242 - 60))
        } else {
            divColor = ._separatorStyle
        }
        let (v, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let div = _LayoutView(frame: CGRect(x: 0, y: 0, width: w, height: hairH))
            div.backgroundColor = divColor
            return div
        }
        if reused {
            if v.backgroundColor != divColor {
                v.backgroundColor = divColor
            }
            if abs(v.bounds.size.width - w) > 1e-4 || abs(v.bounds.size.height - hairH) > 1e-4 {
                v.frame = CGRect(origin: v.frame.origin, size: CGSize(width: w, height: hairH))
            }
        }
        return _RenderedNode(view: v, size: CGSize(width: w, height: hairH), expandsWidth: true)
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
        fillColor: fillColor.map { context.foreground($0) },
        fillRule: fillStyle.isEOFilled ? .evenOdd : .nonZero,
        strokeColor: strokeColor.map { context.foreground($0) },
        strokeStyle: strokeStyle
    )
    return _RenderedNode(view: shapeView, size: size, expandsWidth: true, expandsHeight: true)
}

@MainActor
internal func _applyBackdropShape<S: Shape>(_ shape: S, to view: UIView, size: CGSize) {
    let minDim = min(max(0, size.width), max(0, size.height))
    if let rr = shape as? RoundedRectangle {
        let r = min(max(0, rr.cornerSize.width), minDim * 0.5)
        if abs(view.layer.cornerRadius - r) > 1e-6 {
            view.layer.cornerRadius = r
        }
        let curve: CALayerCornerCurve = (rr.style == .continuous) ? .continuous : .circular
        if view.layer.cornerCurve != curve {
            view.layer.cornerCurve = curve
        }
        if view.layer.mask != nil {
            view.layer.mask = nil
        }
        if !view.clipsToBounds {
            view.clipsToBounds = true
        }
        return
    }
    if shape is Capsule {
        let r = minDim * 0.5
        if abs(view.layer.cornerRadius - r) > 1e-6 {
            view.layer.cornerRadius = r
        }
        if view.layer.cornerCurve != .continuous {
            view.layer.cornerCurve = .continuous
        }
        if view.layer.mask != nil {
            view.layer.mask = nil
        }
        if !view.clipsToBounds {
            view.clipsToBounds = true
        }
        return
    }
    if shape is Circle {
        let r = minDim * 0.5
        if abs(view.layer.cornerRadius - r) > 1e-6 {
            view.layer.cornerRadius = r
        }
        if view.layer.cornerCurve != .circular {
            view.layer.cornerCurve = .circular
        }
        if view.layer.mask != nil {
            view.layer.mask = nil
        }
        if !view.clipsToBounds {
            view.clipsToBounds = true
        }
        return
    }
    if shape is Rectangle {
        if abs(view.layer.cornerRadius) > 1e-6 {
            view.layer.cornerRadius = 0
        }
        if view.layer.mask != nil {
            view.layer.mask = nil
        }
        if !view.clipsToBounds {
            view.clipsToBounds = true
        }
        return
    }
    let rect = CGRect(origin: .zero, size: size)
    let maskLayer: CAShapeLayer
    if let existing = view.layer.mask as? CAShapeLayer {
        maskLayer = existing
    } else {
        maskLayer = CAShapeLayer()
        view.layer.mask = maskLayer
    }
    if maskLayer.frame != rect {
        maskLayer.frame = rect
    }
    maskLayer.path = shape.path(in: rect).cgPath
    if !view.clipsToBounds {
        view.clipsToBounds = true
    }
}

private func _makeLayerLinearGradient(_ grad: LinearGradient, traits: UITraitCollection) -> CALayer.LinearGradientPayload? {
    guard grad.gradient.stops.count >= 2 else { return nil }
    return CALayer.LinearGradientPayload(
        startPoint: CGPoint(x: grad.startPoint.x, y: grad.startPoint.y),
        endPoint: CGPoint(x: grad.endPoint.x, y: grad.endPoint.y),
        colors: grad.gradient.stops.map { $0.color.uiColor.resolvedColor(with: traits).cgColor },
        locations: grad.gradient.stops.map { $0.location }
    )
}

extension _StyledShapeView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        if let linearGradient, let payload = _makeLayerLinearGradient(linearGradient, traits: context.colorTraits) {
            let size = CGSize(
                width: context.proposedSize.width > 0 ? context.proposedSize.width : 40,
                height: context.proposedSize.height > 0 ? context.proposedSize.height : 40
            )
            let (v, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
                let view = _LayoutView(frame: CGRect(origin: .zero, size: size))
                view.backgroundColor = .clear
                return view
            }
            if reused && (abs(v.bounds.size.width - size.width) > 1e-4 || abs(v.bounds.size.height - size.height) > 1e-4) {
                v.frame = CGRect(origin: v.frame.origin, size: size)
            }
            if v.layer.linearGradient != payload {
                v.layer.linearGradient = payload
            }
            _applyBackdropShape(shape, to: v, size: size)
            return _RenderedNode(view: v, size: size, expandsWidth: true, expandsHeight: true)
        }
        if let material {
            let size = CGSize(
                width: context.proposedSize.width > 0 ? context.proposedSize.width : 40,
                height: context.proposedSize.height > 0 ? context.proposedSize.height : 40
            )
            let (v, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
                let view = _LayoutView(frame: CGRect(origin: .zero, size: size))
                view.backgroundColor = .clear
                return view
            }
            if reused && (abs(v.bounds.size.width - size.width) > 1e-4 || abs(v.bounds.size.height - size.height) > 1e-4) {
                v.frame = CGRect(origin: v.frame.origin, size: size)
            }
            let sigma = material.backdropBlurSigma
            if abs(v.layer.backdropBlurSigma - sigma) > 1e-6 {
                v.layer.backdropBlurSigma = sigma
            }
            let tint = material.backdropTintColor.cgColor
            if v.layer.backdropTint != tint {
                v.layer.backdropTint = tint
            }
            let spec = material.glassSpecularOpacity
            if abs(v.layer.glassSpecularOpacity - spec) > 1e-6 {
                v.layer.glassSpecularOpacity = spec
            }
            _applyBackdropShape(shape, to: v, size: size)
            return _RenderedNode(view: v, size: size, expandsWidth: true, expandsHeight: true)
        }
        if let anyGradient {
            let size = CGSize(
                width: context.proposedSize.width > 0 ? context.proposedSize.width : 40,
                height: context.proposedSize.height > 0 ? context.proposedSize.height : 40
            )
            let (v, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
                let view = _LayoutView(frame: CGRect(origin: .zero, size: size))
                view.backgroundColor = .clear
                view.clipsToBounds = true
                return view
            }
            if reused && (abs(v.bounds.size.width - size.width) > 1e-4 || abs(v.bounds.size.height - size.height) > 1e-4) {
                v.frame = CGRect(origin: v.frame.origin, size: size)
            }
            v.clipsToBounds = true
            _applyBackdropShape(shape, to: v, size: size)
            let base = anyGradient.color.uiColor.resolvedColor(with: v.traitCollection).cgColor.extendedSRGBComponents
            let steps = 16
            let stripH = size.height / CGFloat(steps)
            var shapes: [OPShape] = []
            shapes.reserveCapacity(steps)
            for i in 0..<steps {
                let t = CGFloat(i) / CGFloat(max(1, steps - 1))
                let k = 0.20 * max(0.0, 1.0 - t / 0.72)
                let r = base[0] + (1.0 - base[0]) * k
                let g = base[1] + (1.0 - base[1]) * k
                let b = base[2] + (1.0 - base[2]) * k
                let cgColor = CGColor(red: r, green: g, blue: b, alpha: base[3])
                let p = CGMutablePath()
                p.addRect(CGRect(x: 0, y: CGFloat(i) * stripH, width: size.width, height: stripH + 0.5))
                shapes.append(OPShape(
                    path: p,
                    fillColor: cgColor,
                    strokeColor: nil,
                    lineWidth: 0,
                    fillRule: .winding,
                    lineCap: .butt,
                    lineJoin: .miter,
                    miterLimit: 10,
                    strokeStart: 0,
                    strokeEnd: 1,
                    lineDashPhase: 0,
                    lineDashPattern: []
                ))
            }
            v.layer.openPeachContent = .vector(shapes)
            return _RenderedNode(view: v, size: size, expandsWidth: true, expandsHeight: true)
        }
        return _renderShape(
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
    omitSpacerSpacing: Bool = false,
    fillProposedWidth: Bool = false,
    proposed: CGSize,
    context: _OpenPeachRenderContext
) -> _RenderedNode {
    let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
        let v = _LayoutView()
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

    let isEmptyContainer: (_RenderedNode) -> Bool = { node in
        !node.isSpacer
            && node.size == .zero
            && node.view.subviews.isEmpty
            && (node.view.backgroundColor == nil || node.view.backgroundColor == .clear)
    }
    let gapAfter: (Int) -> CGFloat = { idx in
        guard idx < children.count - 1 else { return 0 }
        if omitSpacerSpacing {
            if children[idx].isSpacer || children[idx + 1].isSpacer {
                return 0
            }
            if isEmptyContainer(children[idx]) || isEmptyContainer(children[idx + 1]) {
                return 0
            }
            if children[idx].contentView is UILabel && children[idx + 1].contentView is UILabel {
                return 2
            }
        }
        return spacing
    }
    let totalSpacing = children.indices.reduce(CGFloat(0)) { $0 + gapAfter($1) }
    let hasHeightLimit = proposed.height > 0 && proposed.height < _unboundedProposal
    let flexible = children.indices.filter { children[$0].reRenderWithProposedHeight != nil }
    let wanted = children.reduce(totalSpacing) { $0 + ($1.isSpacer ? $1.spacerMinLength : $1.size.height) }
    var children = children
    if hasHeightLimit, !flexible.isEmpty, wanted > proposed.height + 0.5 {
        let taken = flexible.reduce(wanted) { $0 - children[$1].size.height }
        _shareRoom(proposed.height - taken, among: flexible, of: &children, length: \.height, reRender: \.reRenderWithProposedHeight)
    }
    let spacerCount = children.filter(\.isSpacer).count
    let fixedHeight = children.reduce(CGFloat(0)) { acc, child in
        acc + (child.isSpacer ? child.spacerMinLength : child.size.height)
    }
    let remainingH = max(0, proposed.height - fixedHeight - totalSpacing)
    let extraPerSpacer = (spacerCount > 0 && proposed.height > 0) ? remainingH / CGFloat(spacerCount) : 0

    let maxChildWidth = children.reduce(CGFloat(0)) { max($0, $1.isSpacer ? 0 : $1.size.width) }
    let guides = children.map { $0.alignmentGuides.horizontal[alignment] }
    let hasGuides = guides.contains { $0 != nil }
    // The guides line up on the line that leaves room for the view reaching furthest before it.
    let guideLine = hasGuides ? zip(children, guides).reduce(CGFloat(0)) { line, pair in
        pair.0.isSpacer ? line : max(line, pair.1 ?? ViewDimensions(pair.0)[alignment])
    } : 0
    var containerW = hasGuides ? zip(children, guides).reduce(maxChildWidth) { width, pair in
        max(width, guideLine - (pair.1 ?? ViewDimensions(pair.0)[alignment]) + pair.0.size.width)
    } : maxChildWidth
    if fillProposedWidth && proposed.width > 0 && proposed.width < _unboundedProposal {
        containerW = max(containerW, proposed.width)
    }

    let scale = max(1.0, UIScreen.main.scale)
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
        let alignedY = round(cursorY * scale) / scale
        let alignedX = hasGuides ? guideLine - (guides[idx] ?? ViewDimensions(child)[alignment]) : x
        _setFrameIfChanged(child.view, to: CGRect(x: alignedX, y: alignedY, width: childW, height: childH))
        cursorY += childH
        cursorY += gapAfter(idx)
    }

    _reconcileSubviews(of: container, desired: children.map(\.view))

    let size = CGSize(width: containerW, height: cursorY)
    if !reused {
        container.frame = CGRect(origin: .zero, size: size)
    } else if abs(container.bounds.size.width - size.width) > 1e-4 || abs(container.bounds.size.height - size.height) > 1e-4 {
        container.frame = CGRect(origin: container.frame.origin, size: size)
    }
    var node = _RenderedNode(view: container, size: size, expandsHeight: spacerCount > 0)
    node.yieldsHeight = !flexible.isEmpty
    return node
}

@MainActor
private func _layoutHStack(
    children initialChildren: [_RenderedNode],
    alignment: VerticalAlignment,
    spacing: CGFloat,
    proposed: CGSize,
    context: _OpenPeachRenderContext
) -> _RenderedNode {
    var children = initialChildren
    let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
        let v = _LayoutView()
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
    // A frame that has reached its maximum width does not grow, but it still gives way.
    let givesWay = { (child: _RenderedNode) in !child.isSpacer && (child.expandsWidth || child.reRenderWithProposedWidth != nil) }
    let flexIndices = children.indices.filter { givesWay(children[$0]) }
    if !flexIndices.isEmpty && proposed.width > 0 && proposed.width < _unboundedProposal {
        let nonFlexWidth = children.enumerated().reduce(CGFloat(0)) { acc, pair in
            if givesWay(pair.element) { return acc }
            return acc + (pair.element.isSpacer ? pair.element.spacerMinLength : pair.element.size.width)
        }
        let currentTotalWidth = children.reduce(CGFloat(0)) { acc, child in
            acc + (child.isSpacer ? child.spacerMinLength : child.size.width)
        } + totalSpacing
        if currentTotalWidth > proposed.width + 0.5 {
            _shareRoom(
                proposed.width - nonFlexWidth - totalSpacing, among: flexIndices, of: &children,
                length: \.width, reRender: \.reRenderWithProposedWidth)
        }
    }

    let spacerCount = children.filter(\.isSpacer).count
    let expandingCount = children.filter { !$0.isSpacer && $0.expandsWidth }.count
    let fixedWidth = children.reduce(CGFloat(0)) { acc, child in
        acc + (child.isSpacer ? child.spacerMinLength : child.size.width)
    }
    let remainingW = max(0, proposed.width - fixedWidth - totalSpacing)
    let extraPerSpacer = (spacerCount > 0 && proposed.width > 0) ? remainingW / CGFloat(spacerCount) : 0
    let splitExpanding = (spacerCount == 0 && expandingCount > 1 && proposed.width > 0 && fixedWidth + totalSpacing > proposed.width + 0.5)
    let nonExpandingWidth = splitExpanding
        ? children.reduce(CGFloat(0)) { acc, child in acc + (child.expandsWidth ? 0 : child.size.width) }
        : 0
    let widthPerExpanding = splitExpanding
        ? max(0, (proposed.width - nonExpandingWidth - totalSpacing) / CGFloat(expandingCount))
        : 0

    let maxChildHeight = children.reduce(CGFloat(0)) { max($0, $1.isSpacer ? 0 : $1.size.height) }
    let usesGuides = alignment == .firstTextBaseline || alignment == .lastTextBaseline
        || children.contains { $0.alignmentGuides.vertical[alignment] != nil }
    let guides = usesGuides ? children.map { $0.isSpacer ? 0 : $0.guide(alignment) } : []
    let guideLine = guides.max() ?? 0
    let containerH = usesGuides ? zip(children, guides).reduce(CGFloat(0)) { height, pair in
        pair.0.isSpacer ? height : max(height, guideLine - pair.1 + pair.0.size.height)
    } : maxChildHeight

    let displayScale = max(1.0, UIScreen.main.scale)
    var cursorX: CGFloat = 0
    for (idx, child) in children.enumerated() {
        let childW: CGFloat
        if child.isSpacer {
            childW = child.spacerMinLength + extraPerSpacer
        } else if splitExpanding && child.expandsWidth {
            childW = widthPerExpanding
            if child.view.subviews.count == 1, let inner = child.view.subviews.first {
                let innerSize = inner.bounds.size
                if innerSize.width < childW {
                    let newOriginX = (childW - innerSize.width) / 2
                    _setFrameIfChanged(inner, to: CGRect(x: newOriginX, y: inner.frame.origin.y, width: innerSize.width, height: innerSize.height))
                }
            }
        } else {
            var w = child.size.width
            if proposed.width > 0 && !splitExpanding && !child.hasRigidWidth && cursorX + w > proposed.width + 0.5 {
                w = max(0, proposed.width - cursorX)
            }
            childW = w
        }
        let childH = child.size.height
        let y: CGFloat
        if usesGuides {
            y = child.isSpacer ? 0 : round((guideLine - guides[idx]) * displayScale + 1e-6) / displayScale
        } else if alignment == .center {
            y = ceil(((containerH - childH) / 2) * displayScale) / displayScale
        } else {
            y = alignment == .bottom ? containerH - childH : 0
        }
        _setFrameIfChanged(child.view, to: CGRect(x: cursorX, y: y, width: childW, height: childH))
        cursorX += childW
        if idx < children.count - 1 {
            cursorX += spacing
        }
    }

    _reconcileSubviews(of: container, desired: children.map(\.view))

    // Views that can't give way make a row that can't.
    let isRigid = children.allSatisfy(\.hasRigidWidth)
    let finalW = (!isRigid && proposed.width > 0 && cursorX > proposed.width + 0.5) ? proposed.width : cursorX
    let size = CGSize(width: finalW, height: containerH)
    if !reused {
        container.frame = CGRect(origin: .zero, size: size)
    } else if abs(container.bounds.size.width - size.width) > 1e-4 || abs(container.bounds.size.height - size.height) > 1e-4 {
        container.frame = CGRect(origin: container.frame.origin, size: size)
    }
    var node = _RenderedNode(view: container, size: size, expandsWidth: spacerCount > 0 || expandingCount > 0)
    node.hasRigidWidth = isRigid
    node.yieldsWidth = !flexIndices.isEmpty
    node.yieldsHeight = children.contains { $0.reRenderWithProposedHeight != nil }
    return node
}

extension VStack: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let children = _flattenNodes(content, context: context.child("VStack"))
        let node = _layoutVStack(
            children: children,
            alignment: alignment,
            spacing: spacing ?? 8,
            omitSpacerSpacing: spacing == nil,
            proposed: context.proposedSize,
            context: context
        )
        node.view.layer.semantics = OPCommitSemantics(role: OPCommitRole.vStack)
        return node
    }
}

extension LazyVStack: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let children = _flattenNodes(content, context: context.child("LazyVStack"))
        let node = _layoutVStack(
            children: children,
            alignment: alignment,
            spacing: spacing ?? 8,
            omitSpacerSpacing: spacing == nil,
            fillProposedWidth: true,
            proposed: context.proposedSize,
            context: context
        )
        node.view.layer.semantics = OPCommitSemantics(role: OPCommitRole.vStack)
        return node
    }
}

extension HStack: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let gap = spacing ?? 8
        let hCtx = context.child("HStack")
        var children = _flattenNodes(content, context: hCtx)
        let proposedW = context.proposedSize.width
        if proposedW > 0 && proposedW < 9000 && children.count > 1 {
            let totalSpacing = gap * CGFloat(children.count - 1)
            let fixedWidth = children.reduce(CGFloat(0)) { acc, child in
                acc + (child.isSpacer ? child.spacerMinLength : child.size.width)
            }
            if fixedWidth + totalSpacing > proposedW + 0.5 {
                var proxies: [_LayoutSubviewProxy] = []
                _collectLayoutChildrenOf(content, context: hCtx, into: &proxies)
                if proxies.count == children.count {
                    let height = context.proposedSize.height > 0 ? context.proposedSize.height : nil
                    let spacerMinTotal = children.reduce(CGFloat(0)) { $0 + ($1.isSpacer ? $1.spacerMinLength : 0) }
                    var remainingW = max(0, proposedW - totalSpacing - spacerMinTotal)
                    // Collecting the proxies laid their views out again without a width.
                    for idx in children.indices where !children[idx].isSpacer {
                        children[idx] = proxies[idx].renderNode(for: ProposedViewSize(width: proposedW, height: height))
                    }
                    // Views that cannot give way take their width first, then each layout priority
                    // shares what is left: views narrower than an equal share keep their width.
                    var flexible: [Int] = []
                    for idx in children.indices where !children[idx].isSpacer {
                        if children[idx].hasRigidWidth {
                            remainingW = max(0, remainingW - children[idx].size.width)
                        } else {
                            flexible.append(idx)
                        }
                    }
                    for priority in Set(flexible.map { children[$0].layoutPriority }).sorted(by: >) {
                        var unallocated = flexible.filter { children[$0].layoutPriority == priority }
                        var changed = true
                        while changed && !unallocated.isEmpty {
                            let share = remainingW / CGFloat(unallocated.count)
                            let fitting = unallocated.filter { children[$0].size.width <= share + 0.5 }
                            changed = !fitting.isEmpty
                            for idx in fitting { remainingW = max(0, remainingW - children[idx].size.width) }
                            unallocated.removeAll { fitting.contains($0) }
                        }
                        for (position, idx) in unallocated.enumerated() {
                            // A width of zero would mean "no width proposed".
                            let share = max(1, remainingW / CGFloat(unallocated.count - position))
                            children[idx] = proxies[idx].renderNode(for: ProposedViewSize(width: share, height: height))
                            remainingW = max(0, remainingW - children[idx].size.width)
                        }
                    }
                }
            }
        }
        let node = _layoutHStack(children: children, alignment: alignment, spacing: gap, proposed: context.proposedSize, context: context)
        node.view.layer.semantics = OPCommitSemantics(role: OPCommitRole.hStack)
        return node
    }
}

extension LazyHStack: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let children = _flattenNodes(content, context: context.child("LazyHStack"))
        let node = _layoutHStack(children: children, alignment: alignment, spacing: spacing ?? 8, proposed: context.proposedSize, context: context)
        node.view.layer.semantics = OPCommitSemantics(role: OPCommitRole.hStack)
        return node
    }
}

extension ZStack: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var children = _flattenNodes(content, context: context.child("ZStack"))
        let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let v = _LayoutView()
            v.backgroundColor = .clear
            return v
        }
        guard !children.isEmpty else {
            _reconcileSubviews(of: container, desired: [])
            return _RenderedNode(view: container, size: .zero)
        }

        func union() -> CGSize {
            children.reduce(.zero) { CGSize(width: max($0.width, $1.size.width), height: max($0.height, $1.size.height)) }
        }
        var size = union()
        // Along an axis without a proposal the largest child decides, and what stretches follows it.
        let isTall = !_isSpecified(context.proposedSize.height) && children.contains { $0.expandsHeight && $0.size.height < size.height }
        let isWide = !_isSpecified(context.proposedSize.width) && children.contains { $0.expandsWidth && $0.size.width < size.width }
        if isTall || isWide {
            let proposal = CGSize(
                width: isWide ? size.width : context.proposedSize.width, height: isTall ? size.height : context.proposedSize.height)
            children = _flattenNodes(content, context: context.child("ZStack", proposedSize: proposal))
            size = union()
        }
        let expandsW = children.contains { $0.expandsWidth }
        let expandsH = children.contains { $0.expandsHeight }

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
        container.layer.semantics = OPCommitSemantics(role: OPCommitRole.zStack)
        return _RenderedNode(view: container, size: size, expandsWidth: expandsW, expandsHeight: expandsH)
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
internal func _collectLayoutChildrenOf<V: View>(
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
    let capturesPreferences = childBase.deferLayoutChildPreferences && childBase.preferenceSink != nil
    let proxy = _LayoutSubviewProxy(
        index: idx,
        stateStore: childBase.stateStore,
        capturesPreferences: capturesPreferences
    ) { proposal, sizingPass, prefSink in
        var propCtx = _makeProposalContext(base: childBase, proposal: proposal)
        propCtx.layoutSizingPass = sizingPass
        propCtx.deferLayoutChildPreferences = false
        if capturesPreferences {
            propCtx.preferenceSink = prefSink
        }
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
            _collectLayoutChildrenOf(childCtx.observingContent { content(element) }, context: childCtx, into: &out)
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

    override var _takesTouchesItself: Bool { _isTouchable }
}

extension _LayoutContainerView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let (container, reused) = context.reuseOrCreateView(as: _LayoutHostContainerView.self) {
            let v = _LayoutHostContainerView()
            v.backgroundColor = .clear
            return v
        }

        var proxies: [_LayoutSubviewProxy] = []
        var collectCtx = context.child("Layout")
        collectCtx.deferLayoutChildPreferences = (context.preferenceSink != nil)
        _collectLayoutChildrenOf(content, context: collectCtx, into: &proxies)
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

        container.layoutCache = cache
        container.hasLayoutCache = true

        if let sizingPass = context.layoutSizingPass {
            sizingPass.didSkipPlacement = true
            return _RenderedNode(view: container, size: finalSize)
        }

        let bounds = CGRect(origin: .zero, size: finalSize)
        layout.placeSubviews(in: bounds, proposal: proposal, subviews: subviews, cache: &cache)

        container.layoutCache = cache
        container.hasLayoutCache = true

        // Ensure any unplaced child still has a valid finite frame at bounds.origin
        for proxy in proxies where !proxy.wasPlaced {
            proxy.place(at: bounds.origin, anchor: .topLeading, proposal: .unspecified)
        }

        if let parentSink = context.preferenceSink {
            for proxy in proxies {
                if let childSink = proxy.lastPreferenceSink {
                    parentSink.merge(from: childSink)
                }
            }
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
        let (scrollView, reused) = context.reuseOrCreateView(as: _HostedScrollView.self) {
            _HostedScrollView(frame: CGRect(origin: .zero, size: viewport))
        }
        scrollView.stateStore = context.stateStore
        scrollView.keyboardDismissal = context.scrollKeyboardDismissal
        if reused && (abs(scrollView.bounds.size.width - viewport.width) > 1e-4 || abs(scrollView.bounds.size.height - viewport.height) > 1e-4) {
            scrollView.frame = CGRect(origin: scrollView.frame.origin, size: viewport)
        }
        let shownIndicators = axes.subtracting(context.hiddenScrollIndicators)
        let showV = showsIndicators && shownIndicators.contains(.vertical)
        let showH = showsIndicators && shownIndicators.contains(.horizontal)
        if !reused || scrollView.showsVerticalScrollIndicator != showV {
            scrollView.showsVerticalScrollIndicator = showV
        }
        if !reused || scrollView.showsHorizontalScrollIndicator != showH {
            scrollView.showsHorizontalScrollIndicator = showH
        }

        let isVertical = axes.contains(.vertical)
        let (asked, safe) = (context.scrollSafeAreaInset, context.safeAreaInsets)
        let scrollSafe = EdgeInsets(
            top: isVertical ? max(asked.top, safe.top) : asked.top, leading: max(asked.leading, safe.leading),
            bottom: isVertical ? max(asked.bottom, safe.bottom) : asked.bottom, trailing: max(asked.trailing, safe.trailing))
        let childProposal = CGSize(
            width: axes.contains(.horizontal) ? 10000 : max(0, viewport.width - scrollSafe.leading - scrollSafe.trailing),
            height: axes.contains(.vertical) ? 10000 : max(0, viewport.height - scrollSafe.top - scrollSafe.bottom)
        )
        var childCtx = context.child("ScrollView", proposedSize: childProposal)
        childCtx.scrollSafeAreaInset = EdgeInsets()
        childCtx.defaultScrollAnchor = nil
        if axes.contains(.vertical) {
            childCtx.safeAreaInsets.top = 0
            childCtx.safeAreaInsets.bottom = 0
        }
        let refresh = axes.contains(.vertical) ? context.environment._refresh : nil
        // The action belongs to this scroll view, not to those inside it.
        childCtx.environment._refresh = nil
        childCtx.scrollIndicatorFlash = _ScrollIndicatorFlash()
        let childNode = _renderAnyView(content, context: childCtx)
        let contentOrigin = CGPoint(x: scrollSafe.leading, y: scrollSafe.top)
        _setFrameIfChanged(childNode.view, to: CGRect(origin: contentOrigin, size: childNode.size))
        scrollView.refresh.action = refresh
        scrollView.refresh.spinner = refresh == nil
            ? nil : _renderAnyView(ProgressView().accessibilityHidden(true), context: context.child("refresh")).view
        _reconcileSubviews(of: scrollView, desired: [scrollView.refresh.spinner, childNode.view].compactMap { $0 })
        // A refreshable scroll view can always be pulled.
        scrollView.alwaysBounceVertical = refresh != nil || context.verticalBounce.bouncesAlways(scrolls: axes.contains(.vertical))
        scrollView.alwaysBounceHorizontal = context.horizontalBounce.bouncesAlways(scrolls: axes.contains(.horizontal))
        let totalContentSize = CGSize(
            width: childNode.size.width + scrollSafe.leading + scrollSafe.trailing,
            height: childNode.size.height + scrollSafe.top + scrollSafe.bottom
        )
        if !reused || scrollView.contentSize != totalContentSize {
            scrollView.contentSize = totalContentSize
        }
        scrollView.safeAreaContentInsets = scrollSafe
        if let anchor = context.defaultScrollAnchor {
            scrollView.follow(anchor)
        }
        // Across its scrolling direction a scroll view is as large as its content.
        var size = viewport
        if !axes.contains(.horizontal) { size.width = min(viewport.width, totalContentSize.width) }
        if !axes.contains(.vertical) { size.height = min(viewport.height, totalContentSize.height) }
        if context.navigationController != nil {
            // A page of a navigation stack scrolls wherever it is touched, with the content in the middle.
            childNode.view.frame.origin.x += (viewport.width - size.width) / 2
            size = viewport
        }
        _setFrameIfChanged(scrollView, to: CGRect(origin: scrollView.frame.origin, size: size))
        scrollView.refresh.place(in: scrollView)
        scrollView.flashIfAsked(context.scrollIndicatorFlash)
        var node = _RenderedNode(
            view: scrollView, size: size, expandsWidth: size.width >= viewport.width, expandsHeight: size.height >= viewport.height)
        node.yieldsWidth = true
        node.yieldsHeight = true
        return node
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
    let minRowHeight: CGFloat
    let rowHorizontalInset: CGFloat
    let tallRowVerticalPadding: CGFloat
    let cardWidth: CGFloat

    init(
        sections: [_SwiftUIListSectionData],
        minRowHeight: CGFloat = 52,
        rowHorizontalInset: CGFloat = 20,
        tallRowVerticalPadding: CGFloat = 30,
        cardWidth: CGFloat = 0
    ) {
        self.sections = sections
        self.minRowHeight = minRowHeight
        self.rowHorizontalInset = rowHorizontalInset
        self.tallRowVerticalPadding = tallRowVerticalPadding
        self.cardWidth = cardWidth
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

    private func _rowHeight(for row: _RenderedNode) -> CGFloat {
        if let insets = row.listRowInsets {
            return max(minRowHeight, round((row.size.height + insets.top + insets.bottom) * 3) / 3)
        }
        if row.size.height <= 36 {
            return minRowHeight
        }
        if row.expandsWidth && row.size.height >= minRowHeight && row.size.height <= 64 {
            return row.size.height
        }
        return max(minRowHeight, round((row.size.height + tallRowVerticalPadding) * 3) / 3)
    }

    func tableView(_ tableView: UITableView, heightForRowAt indexPath: IndexPath) -> CGFloat {
        guard indexPath.section < sections.count,
              indexPath.row < sections[indexPath.section].rows.count
        else { return minRowHeight }
        let row = sections[indexPath.section].rows[indexPath.row]
        // The table adds a separator's thickness after every row of a plain list, drawn or not.
        let missingSeparator = row.listRowSeparator == .hidden && tableView.style == .plain
            ? tableView.separatorFlowHeight : 0
        return _rowHeight(for: row) - missingSeparator
    }

    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "SwiftUIRow", for: indexPath)
        let row = sections[indexPath.section].rows[indexPath.row]
        cell.textLabel?.isHidden = true
        for sub in cell.contentView.subviews where sub !== cell.textLabel && sub !== cell.detailTextLabel && sub !== cell.imageView {
            sub.removeFromSuperview()
        }
        if let insets = row.listRowInsets {
            let effectiveCardWidth = cardWidth > 0
                ? cardWidth
                : max(0, tableView.bounds.width - (tableView.style == .insetGrouped ? 32 : 0))
            let availableW = max(0, effectiveCardWidth - insets.leading - insets.trailing)
            let rowW = row.expandsWidth ? availableW : min(row.size.width, availableW)
            let h = _rowHeight(for: row)
            let rowY: CGFloat = (insets.top + insets.bottom < 25)
                ? max(0, ceil((h - row.size.height) / 2) - 0.33)
                : (insets.top - 0.33)
            row.view.frame = CGRect(
                x: insets.leading,
                y: rowY,
                width: rowW,
                height: row.size.height
            )
            cell.separatorInset = nil
        } else {
            let h = _rowHeight(for: row)
            let hasLeadingIcon = tableView.style == .insetGrouped && _viewHasLeadingIcon(row.view, originX: 0)
            row.view.frame = CGRect(
                x: rowHorizontalInset,
                y: max(0, ceil((h - row.size.height) / 2) - ((hasLeadingIcon && row.size.height <= 36) ? 0.33 : 0)),
                width: row.size.width,
                height: row.size.height
            )
            if hasLeadingIcon {
                cell.separatorInset = UIEdgeInsets(top: 0, left: 60, bottom: 0, right: 20)
            } else {
                cell.separatorInset = nil
            }
        }
        if let background = row.listRowBackground {
            background.frame = cell.bounds
            background.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            cell.backgroundColor = .clear
            cell.contentView.insertSubview(background, at: 0)
        }
        if row.listRowSeparator == .hidden {
            // UIKit's way to leave out one row's separator: an inset wider than the row.
            cell.separatorInset = UIEdgeInsets(top: 0, left: tableView.bounds.width, bottom: 0, right: 0)
        }
        cell.contentView.addSubview(row.view)
        return cell
    }

    private func _viewHasLeadingIcon(_ view: UIView, originX: CGFloat) -> Bool {
        if view is UIImageView {
            return originX < 32
        }
        for sub in view.subviews {
            let subX = originX + sub.frame.origin.x
            if subX < 32 && _viewHasLeadingIcon(sub, originX: subX) {
                return true
            }
        }
        return false
    }
}

extension _ListRowInsetsModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var childCtx = context.child("listRowInsets")
        if let insets, context.inListOrForm, context.listCardWidth > 0 {
            let availW = max(0, context.listCardWidth - insets.leading - insets.trailing)
            childCtx.proposedSize = CGSize(width: availW, height: context.proposedSize.height)
        }
        var node = _renderAnyView(content, context: childCtx)
        node.listRowInsets = insets
        return node
    }
}

@MainActor
private final class _HostedTableView: UITableView {
    var retainedDataSource: _SwiftUIListDataSource?
}

internal protocol _SectionExtractable {
    @MainActor func _extractListSection(context: _OpenPeachRenderContext) -> _SwiftUIListSectionData
}

extension Section: _SectionExtractable, _OpenPeachMultiChildRenderable, _OpenPeachPrimitiveRenderable where Parent: View, Content: View, Footer: View {
    @MainActor func _extractListSection(context: _OpenPeachRenderContext) -> _SwiftUIListSectionData {
        let headerTitle = (header as? Text)?.content
        let footerTitle = (footer as? Text)?.content
        let rows = _flattenNodes(content, context: context.child("Section"))
        return _SwiftUIListSectionData(headerTitle: headerTitle, footerTitle: footerTitle, rows: rows)
    }

    @MainActor func _renderChildren(context: _OpenPeachRenderContext) -> [_RenderedNode] {
        var nodes: [_RenderedNode] = []
        if !(header is EmptyView) {
            nodes.append(contentsOf: _flattenNodes(header, context: context.child("header")))
        }
        nodes.append(contentsOf: _flattenNodes(content, context: context.child("content")))
        if !(footer is EmptyView) {
            nodes.append(contentsOf: _flattenNodes(footer, context: context.child("footer")))
        }
        return nodes
    }

    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let nodes = _renderChildren(context: context)
        return _layoutVStack(children: nodes, alignment: .leading, spacing: 6, proposed: context.proposedSize, context: context)
    }
}

@MainActor
private func _renderTableContainer<Content: View>(
    content: Content,
    isForm: Bool,
    pathKey: String,
    context: _OpenPeachRenderContext
) -> _RenderedNode {
    let viewport = CGSize(
        width: context.proposedSize.width > 0 ? context.proposedSize.width : UIScreen.main.bounds.width,
        height: context.proposedSize.height > 0 ? context.proposedSize.height : UIScreen.main.bounds.height
    )
    let styleKind = isForm ? (context.listStyleKind == .automatic ? .insetGrouped : context.listStyleKind) : context.listStyleKind

    let isInsetGroupedGeometry = (styleKind == .automatic || styleKind == .insetGrouped || styleKind == .sidebar)
    let cardWidth = isInsetGroupedGeometry ? max(0, viewport.width - 32) : viewport.width
    let defaultRowHorizontalInset: CGFloat = {
        switch styleKind {
        case .plain, .grouped, .sidebar: return 16
        case .inset, .insetGrouped, .automatic: return 20
        }
    }()
    let rowContentWidth = max(0, cardWidth - defaultRowHorizontalInset * 2)
    var rowCtx = context.child(pathKey, proposedSize: CGSize(width: rowContentWidth, height: 52))
    rowCtx.inListOrForm = true
    rowCtx.listCardWidth = cardWidth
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
            if !rows.isEmpty {
                sections.append(_SwiftUIListSectionData(headerTitle: nil, footerTitle: nil, rows: rows))
            }
        }
    }

    let totalRows = sections.reduce(0) { $0 + $1.rows.count }
    let hasHeadersOrFooters = sections.contains { $0.headerTitle != nil || $0.footerTitle != nil }
    let effectiveStyleKind: _ListStyleKind
    if styleKind == .automatic {
        let usePlainEmpty = !isForm && totalRows == 0 && !hasHeadersOrFooters
        effectiveStyleKind = usePlainEmpty ? .plain : .insetGrouped
    } else {
        effectiveStyleKind = styleKind
    }

    let tableStyle: UITableView.Style
    let bgColor: UIColor
    let cardCornerRadius: CGFloat
    let sectionSpacingVal: CGFloat
    let headedTopSpacing: CGFloat?
    let firstTopInset: CGFloat
    let uppercasesHeaders: Bool
    let headerHeight: CGFloat
    let headerFont: UIFont
    let sepStyle: UITableView.SeparatorStyle
    let sepInset: UIEdgeInsets

    switch effectiveStyleKind {
    case .plain:
        tableStyle = .plain
        bgColor = .systemBackground
        cardCornerRadius = 0
        sectionSpacingVal = 0
        headedTopSpacing = nil
        firstTopInset = 0
        uppercasesHeaders = false
        headerHeight = 28
        headerFont = .systemFont(ofSize: 15, weight: .semibold)
        sepStyle = .singleLine
        sepInset = UIEdgeInsets(top: 0, left: 16, bottom: 0, right: 0)
    case .inset:
        tableStyle = .plain
        bgColor = .systemBackground
        cardCornerRadius = 0
        sectionSpacingVal = 0
        headedTopSpacing = nil
        firstTopInset = 0
        uppercasesHeaders = false
        headerHeight = 28
        headerFont = .systemFont(ofSize: 15, weight: .semibold)
        sepStyle = .singleLine
        sepInset = UIEdgeInsets(top: 0, left: 20, bottom: 0, right: 20)
    case .grouped:
        tableStyle = .grouped
        bgColor = .systemGroupedBackground
        cardCornerRadius = 0
        sectionSpacingVal = 20
        headedTopSpacing = 22
        firstTopInset = 10
        uppercasesHeaders = true
        headerHeight = 32
        headerFont = .systemFont(ofSize: 13, weight: .regular)
        sepStyle = .singleLine
        sepInset = UIEdgeInsets(top: 0, left: 16, bottom: 0, right: 0)
    case .sidebar:
        tableStyle = .insetGrouped
        bgColor = .secondarySystemBackground
        cardCornerRadius = 12
        sectionSpacingVal = 14
        headedTopSpacing = 18
        firstTopInset = 8
        uppercasesHeaders = false
        headerHeight = 32
        headerFont = .systemFont(ofSize: 15, weight: .semibold)
        sepStyle = .none
        sepInset = .zero
    case .insetGrouped, .automatic:
        tableStyle = .insetGrouped
        bgColor = .systemGroupedBackground
        cardCornerRadius = 26
        sectionSpacingVal = isForm ? 35 : 18
        headedTopSpacing = 22
        let firstSectionHasHeader = !(sections.first?.headerTitle?.isEmpty ?? true)
        firstTopInset = (context.navigationSink?.displayMode == .inline)
            ? 6.0
            : (firstSectionHasHeader ? (43.0 / 3.0) : (isForm ? 10.0 : (31.0 / 3.0)))
        uppercasesHeaders = false
        headerHeight = 36
        headerFont = .systemFont(ofSize: 17, weight: .semibold)
        sepStyle = .singleLine
        sepInset = UIEdgeInsets(top: 0, left: 20, bottom: 0, right: 20)
    }

    if !context.hidesListBackground { context.navigationSink?.contentBackgroundColor = bgColor }

    let tableID = context.structuralID.child("table_\(tableStyle.rawValue)")
    let (table, reused) = context.reuseOrCreateView(for: tableID, as: _HostedTableView.self) {
        let tv = _HostedTableView(frame: CGRect(origin: .zero, size: viewport), style: tableStyle)
        tv.register(UITableViewCell.self, forCellReuseIdentifier: "SwiftUIRow")
        return tv
    }
    if reused && (abs(table.bounds.size.width - viewport.width) > 1e-4 || abs(table.bounds.size.height - viewport.height) > 1e-4) {
        table.frame = CGRect(origin: table.frame.origin, size: viewport)
    }
    table.backgroundColor = context.hidesListBackground ? .clear : bgColor
    table.sectionCardCornerRadius = cardCornerRadius
    table.sectionSpacing = sectionSpacingVal
    table.headedSectionTopSpacing = headedTopSpacing
    table.firstSectionTopInset = firstTopInset
    table.uppercasesSectionHeaders = uppercasesHeaders
    table.sectionHeaderHeight = headerHeight
    table.sectionHeaderFont = headerFont
    table.sectionHeaderTitleBottomOffset = (isForm || context.navigationSink?.displayMode == .inline) ? 30.66 : 30.33
    table.separatorStyle = sepStyle
    table.separatorInset = sepInset
    table.separatorColor = .separator
    table.separatorFlowHeight = isForm ? 0.67 : 1.0

    let ds = _SwiftUIListDataSource(
        sections: sections,
        minRowHeight: context.environment.explicitMinListRowHeight ?? (isForm ? 52 : 51.0),
        rowHorizontalInset: defaultRowHorizontalInset,
        tallRowVerticalPadding: isForm ? 30 : 28.9,
        cardWidth: cardWidth
    )
    table.retainedDataSource = ds
    table.dataSource = ds
    table.tableDelegate = ds
    table.reloadData()
    table.layoutIfNeeded()
    // A card whose rows all bring their own background has nothing left to show of its own.
    if tableStyle == .insetGrouped {
        for (index, section) in sections.enumerated()
        where !section.rows.isEmpty && section.rows.allSatisfy({ $0.listRowBackground != nil }) {
            table.cellForRow(at: IndexPath(row: 0, section: index))?.superview?.backgroundColor = .clear
        }
    }
    table.layer.semantics = OPCommitSemantics(role: isForm ? OPCommitRole.form : OPCommitRole.list)
    return _RenderedNode(view: table, size: viewport, expandsWidth: true, expandsHeight: true)
}

extension List: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        if let adapter = _selectionAdapter {
            context.splitSidebarSelectionSink?.selectionAdapter = adapter
        }
        var listCtx = context
        if let adapter = _selectionAdapter {
            listCtx.listSelectionAdapter = adapter
        }
        return _renderTableContainer(content: content, isForm: false, pathKey: "List", context: listCtx)
    }
}

extension Form: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        _renderTableContainer(content: content, isForm: true, pathKey: "Form", context: context)
    }
}

// MARK: - NavigationStack, NavigationView, NavigationLink

@MainActor
internal final class _NavigationPathSyncState: UINavigationControllerDelegate {
    var syncedEntries: [(element: AnyHashable, controller: UIViewController)] = []
    var isSyncingFromModel: Bool = false
    var presentedController: UIViewController? = nil
    var presentedItemID: AnyHashable? = nil
    var splitDetailController: UIViewController? = nil
    var onSplitDetailPopped: (@MainActor () -> Void)? = nil
    var onInteractivePop: (@MainActor (Int) -> Void)? = nil

    func navigationController(
        _ navigationController: UINavigationController,
        didShow viewController: UIViewController,
        animated: Bool
    ) {
        guard !isSyncingFromModel else { return }
        if let detailVC = splitDetailController,
           !navigationController.viewControllers.contains(where: { $0 === detailVC }) {
            splitDetailController = nil
            onSplitDetailPopped?()
            return
        }
        let pushedCount = max(0, navigationController.viewControllers.count - 1)
        if pushedCount < syncedEntries.count {
            let removed = syncedEntries.count - pushedCount
            syncedEntries.removeLast(removed)
            onInteractivePop?(removed)
        }
    }
}

@MainActor
public final class _HostedNavContainerView: UIView {
    public let navController: UINavigationController
    public let scrollEdgeBackdropView = UIView()
    public private(set) var scrollEdgeBlurProgress: CGFloat = 0
    public private(set) var searchBarView: _OpenPeachSearchBarView?

    init(navController: UINavigationController, frame: CGRect) {
        self.navController = navController
        super.init(frame: frame)
        scrollEdgeBackdropView.accessibilityIdentifier = "openpeach.navigation.scrollEdgeBackdrop"
        scrollEdgeBackdropView.isUserInteractionEnabled = false
        scrollEdgeBackdropView.alpha = 0
        addSubview(navController.view)
        navController.view.frame = bounds
        navController.view.layoutIfNeeded()
    }

    public func updateScrollEdgeTransition(
        for scrollView: UIScrollView?,
        barHeight: CGFloat,
        topSafe: CGFloat = UIScreen.main.safeAreaInsets.top,
        colorScheme: ColorScheme
    ) {
        let offsetY = scrollView?.contentOffset.y ?? 0
        let progress = min(1.0, max(0.0, offsetY / 24.0))
        scrollEdgeBlurProgress = progress
        let backdropFrame = CGRect(x: 0, y: 0, width: bounds.width, height: topSafe + barHeight)
        _setFrameIfChanged(scrollEdgeBackdropView, to: backdropFrame)
        let bar = progress > 0.01 ? Material.bar : nil
        scrollEdgeBackdropView.layer.backdropBlurSigma = bar?.backdropBlurSigma ?? 0
        scrollEdgeBackdropView.layer.backdropTint = bar?.backdropTintColor
            .resolvedColor(with: UITraitCollection(userInterfaceStyle: colorScheme == .dark ? .dark : .light)).cgColor
        scrollEdgeBackdropView.alpha = progress
        if scrollEdgeBackdropView.superview !== navController.view {
            navController.view.insertSubview(scrollEdgeBackdropView, belowSubview: navController.navigationBar)
        }
    }

    internal func updateSearchBar(_ searchBar: _OpenPeachSearchBarView?) {
        if let existing = searchBarView, existing !== searchBar {
            existing.removeFromSuperview()
        }
        searchBarView = searchBar
        if let searchBar, searchBar.superview !== self {
            addSubview(searchBar)
        }
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        _setFrameIfChanged(navController.view, to: bounds)
        navController.view.layoutIfNeeded()
    }
}

@MainActor
private func _firstLabelText(in view: UIView) -> String? {
    if let label = view as? UILabel, let text = label.text, !text.isEmpty {
        return text
    }
    for sub in view.subviews {
        if let found = _firstLabelText(in: sub) {
            return found
        }
    }
    return nil
}

extension NavigationStack: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        if context.isCompactSplitDetail {
            // Collapse detail NavigationStack directly into the enclosing compact NavigationSplitView
            // navigation controller so the back button to the sidebar and detail title share one bar.
            var collapsed = context.child("NavigationStack")
            collapsed.isCompactSplitDetail = false
            collapsed.navigationPathAdapter = _pathAdapter
            return _renderAnyView(root, context: collapsed)
        }
        return _renderNavigationContainer(
            rootView: root,
            pathKey: "NavigationStack",
            pathAdapter: _pathAdapter,
            semanticRole: OPCommitRole.navigationStack,
            context: context
        )
    }
}

extension NavigationView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        _renderNavigationContainer(
            rootView: content,
            pathKey: "NavigationView",
            pathAdapter: nil,
            semanticRole: OPCommitRole.navigationView,
            context: context
        )
    }
}

extension _OpenPeachNavigationSplitView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let effectiveWidth = context.proposedSize.width > 0 ? context.proposedSize.width : UIScreen.main.bounds.width
        let isCompact: Bool
        if let hsc = context.environment.horizontalSizeClass {
            isCompact = (hsc == .compact)
        } else {
            isCompact = effectiveWidth < 600
        }
        if isCompact {
            let detailBuilder: () -> AnyView = { [detail] in AnyView(detail) }
            return _renderNavigationContainer(
                rootView: sidebar,
                pathKey: "NavigationSplitView",
                pathAdapter: nil,
                semanticRole: OPCommitRole.navigationSplitView,
                splitDetailBuilder: detailBuilder,
                preferredCompactColumn: preferredCompactColumn,
                context: context
            )
        } else {
            return _renderNavigationContainer(
                rootView: HStack(alignment: .top, spacing: 0) {
                    sidebar
                    content
                    detail
                },
                pathKey: "NavigationSplitView",
                pathAdapter: nil,
                semanticRole: OPCommitRole.navigationSplitView,
                context: context
            )
        }
    }
}

@MainActor
internal func _findPrimaryScrollView(in view: UIView) -> UIScrollView? {
    // The text view of a field scrolls its text, not the page.
    if view is _TextEntryView { return nil }
    if let scroll = view as? UIScrollView {
        return scroll
    }
    for sub in view.subviews {
        if let scroll = _findPrimaryScrollView(in: sub) {
            return scroll
        }
    }
    return nil
}

@MainActor
private func _renderNavigationContainer<Root: View>(
    rootView: Root,
    pathKey: String,
    pathAdapter: _NavigationPathAdapter?,
    semanticRole: UInt32 = OPCommitRole.navigationStack,
    splitDetailBuilder: (() -> AnyView)? = nil,
    preferredCompactColumn: Binding<NavigationSplitViewColumn>? = nil,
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
    let syncBox = context.stateStore.stateBox(
        forKey: "\(context.structuralID.pathKey)/\(pathKey).pathSync",
        initialValue: _NavigationPathSyncState(),
        onInvalidate: context.onInvalidate
    )
    let nav = navBox.value
    let syncState = syncBox.value
    nav.navigationBar.prefersLargeTitles = true
    nav.navigationBar.backgroundColor = .clear
    nav.navigationBar.separatorView.isHidden = true

    if pathAdapter != nil || splitDetailBuilder != nil {
        nav.delegate = syncState
        let onInvalidate = context.onInvalidate
        if pathAdapter != nil {
            syncState.onInteractivePop = { removedCount in
                pathAdapter?.removeLast(removedCount)
                onInvalidate()
            }
        }
    }

    let rootVC: UIViewController
    if let existingRoot = nav.viewControllers.first {
        rootVC = existingRoot
    } else {
        rootVC = UIViewController()
        nav.setViewControllers([rootVC], animated: false)
    }

    let sink = _NavigationMetadataSink()
    let splitSelectionSink = splitDetailBuilder != nil ? _SplitSidebarSelectionSink() : nil
    let topSafe = context.isInPresentedSheet ? 0 : UIScreen.main.safeAreaInsets.top
    let estimatedBarH = UINavigationBar.largeTitleTotalHeight
    var innerCtx = context.child(pathKey, proposedSize: CGSize(width: viewport.width, height: max(0, viewport.height - topSafe - estimatedBarH)))
    innerCtx.safeAreaInsets.top = 0
    innerCtx.scrollSafeAreaInset.top = 0
    innerCtx.navigationController = nav
    innerCtx.navigationSink = sink
    innerCtx.navigationPathAdapter = pathAdapter
    innerCtx.splitSidebarSelectionSink = splitSelectionSink

    // The bar decides how high the page is, and the page says which bar it has; start from the last answer.
    if let height = context.stateStore.pageHeights[context.structuralPath] { innerCtx.proposedSize.height = height }
    /// The page reaches behind the bar, which is a part of its safe area.
    func renderPage() -> _RenderedNode {
        let barHeight = viewport.height - innerCtx.proposedSize.height
        var page = innerCtx
        page.proposedSize.height = viewport.height
        page.safeAreaInsets.top = barHeight
        return page.renderInSafeArea(rootView, belowNavigationBar: true)
    }
    var renderedRoot = renderPage()
    sink.apply(to: rootVC)

    let effectiveScheme = sink.preferredColorScheme ?? context.environment.colorScheme
    if let scheme = sink.preferredColorScheme {
        context.navigationSink?.preferredColorScheme = scheme
        let uiStyle: UIUserInterfaceStyle = (scheme == .dark) ? .dark : .light
        nav.view.overrideUserInterfaceStyle = uiStyle
        nav.navigationBar.overrideUserInterfaceStyle = uiStyle
        rootVC.view.overrideUserInterfaceStyle = uiStyle
        if scheme == .dark {
            nav.navigationBar.titleLabel.textColor = .white
            nav.navigationBar.largeTitleLabel.textColor = .white
        }
    }
    if let contentBg = sink.contentBackgroundColor {
        nav.view.backgroundColor = contentBg
        rootVC.view.backgroundColor = contentBg
    } else if let rootBg = renderedRoot.contentView.backgroundColor, rootBg != .clear {
        nav.view.backgroundColor = rootBg
        rootVC.view.backgroundColor = rootBg
    }

    // Reconcile rendered root view into rootVC.view in place
    let isInlineBar = (rootVC.navigationItem.largeTitleDisplayMode == .never)
    let hidesBar = sink.hidesNavigationBar
    let actualBarH: CGFloat = hidesBar ? 0 : isInlineBar
        ? UINavigationBar.standardHeight
        : UINavigationBar.largeTitleTotalHeight
    let isTopDrawerSearch = (sink.searchable?.placement == .navigationBarDrawer)
    let searchDrawerOffset: CGFloat = isTopDrawerSearch ? 48 : 0
    let isLargeTitleScroll = !hidesBar && !isInlineBar
        && (renderedRoot.contentView is UIScrollView)
        && !(renderedRoot.contentView is UITableView)
    let isTableRoot = (renderedRoot.contentView is UITableView)
    let navTopAdjustment: CGFloat
    if isLargeTitleScroll {
        navTopAdjustment = 10
    } else if isTableRoot {
        navTopAdjustment = isInlineBar && !hidesBar ? -1.5 : 0
    } else {
        navTopAdjustment = 0
    }
    let topContentOffset = searchDrawerOffset + navTopAdjustment
    let pageHeight = max(0, viewport.height - topSafe - actualBarH - topContentOffset)
    if abs(pageHeight - innerCtx.proposedSize.height) > 0.5 {
        innerCtx.proposedSize.height = pageHeight
        renderedRoot = renderPage()
    }
    context.stateStore.pageHeights[context.structuralPath] = pageHeight
    _setFrameIfChanged(renderedRoot.view, to: CGRect(
        // Without a bar the controller's view starts at the top of the screen, not below the bar.
        x: 0, y: topContentOffset + pageHeight - viewport.height + (hidesBar ? topSafe : 0), width: viewport.width, height: viewport.height))
    _reconcileSubviews(of: rootVC.view, desired: [renderedRoot.view])

    /// The page at a depth. What it reads while it is made is observed like the body of the view that has the stack.
    func destination(_ depth: Int, _ make: () -> AnyView) -> AnyView { context.child("destination.\(depth)").observing(make) }
    /// A pushed page is made anew when the view that has the stack is, since it may hold values of that view.
    func refresh(_ controller: UIHostingController<AnyView>, _ depth: Int, _ make: () -> AnyView) {
        let id = context.child("destination.\(depth)").structuralID
        guard context.isFullRender || context.dirtyObservationIDs.contains(where: { $0.isPrefix(of: id) }) else { return }
        controller.hostingView._inheritedEnvironment = context.environment
        controller.rootView = destination(depth, make)
    }

    // Sync NavigationPath / Binding<Data> programmatic push/pop
    if let pathAdapter {
        let desiredElements = pathAdapter.getElements()
        syncState.isSyncingFromModel = true
        defer { syncState.isSyncingFromModel = false }

        var prefixLen = 0
        while prefixLen < syncState.syncedEntries.count && prefixLen < desiredElements.count {
            if syncState.syncedEntries[prefixLen].element == desiredElements[prefixLen],
               prefixLen + 1 < nav.viewControllers.count,
               nav.viewControllers[prefixLen + 1] === syncState.syncedEntries[prefixLen].controller {
                prefixLen += 1
            } else {
                break
            }
        }

        if syncState.syncedEntries.count > prefixLen || nav.viewControllers.count > prefixLen + 1 {
            syncState.syncedEntries.removeSubrange(prefixLen...)
            let keptControllers = [rootVC] + syncState.syncedEntries.map(\.controller)
            nav.setViewControllers(keptControllers, animated: false)
        }

        func page(for element: AnyHashable) -> AnyView {
            let factory = sink.destinationFactories[ObjectIdentifier(type(of: element.base))]
                ?? sink.destinationFactories[ObjectIdentifier(type(of: element))]
            return factory?(element) ?? AnyView(EmptyView())
        }
        for (depth, kept) in syncState.syncedEntries.enumerated() {
            guard let controller = kept.controller as? UIHostingController<AnyView> else { continue }
            refresh(controller, depth) { page(for: kept.element) }
        }

        if desiredElements.count > prefixLen {
            for idx in prefixLen..<desiredElements.count {
                let element = desiredElements[idx]
                let hostVC = UIHostingController(rootView: destination(idx) { page(for: element) })
                hostVC.hostingView._inheritedEnvironment = context.environment
                nav.pushViewController(hostVC, animated: false)
                hostVC.hostingView.renderNow(flush: false)
                syncState.syncedEntries.append((element: element, controller: hostVC))
            }
        }
    } else if let activePresented = sink.presentedDestinations.first(where: { $0.isPresented.wrappedValue }) {
        if syncState.presentedController == nil {
            let hostVC = UIHostingController(rootView: destination(0, activePresented.destination))
            hostVC.hostingView._inheritedEnvironment = context.environment
            syncState.presentedController = hostVC
            nav.pushViewController(hostVC, animated: false)
            hostVC.hostingView.renderNow(flush: false)
        } else if let shown = syncState.presentedController as? UIHostingController<AnyView> {
            refresh(shown, 0, activePresented.destination)
        }
    } else if let existingPresented = syncState.presentedController {
        syncState.presentedController = nil
        if nav.viewControllers.contains(where: { $0 === existingPresented }) {
            nav.setViewControllers([rootVC], animated: false)
        }
    } else if let activeItem = sink.itemDestinations.first {
        if syncState.presentedItemID != activeItem.id {
            let hostVC = UIHostingController(rootView: destination(0, activeItem.destination))
            hostVC.hostingView._inheritedEnvironment = context.environment
            syncState.presentedItemID = activeItem.id
            syncState.presentedController = hostVC
            nav.setViewControllers([rootVC, hostVC], animated: false)
            hostVC.hostingView.renderNow(flush: false)
        } else if let shown = syncState.presentedController as? UIHostingController<AnyView> {
            refresh(shown, 0, activeItem.destination)
        }
    } else if syncState.presentedItemID != nil {
        syncState.presentedItemID = nil
        syncState.presentedController = nil
        if nav.viewControllers.count > 1 {
            nav.setViewControllers([rootVC], animated: false)
        }
    }

    // Compact NavigationSplitView detail push:
    // Push detail when preferredCompactColumn == .detail OR the sidebar's List(selection:)
    // holds an active non-nil selection (e.g. Food Truck's `selection = Panel.truck`).
    // Sidebars without a List(selection:) binding (e.g. Landmarks) keep showing the sidebar list.
    if let splitDetailBuilder {
        let wantsDetail: Bool
        if let preferred = preferredCompactColumn?.wrappedValue {
            wantsDetail = (preferred == .detail)
        } else if let adapter = splitSelectionSink?.selectionAdapter {
            wantsDetail = adapter.hasActiveSelection()
        } else {
            wantsDetail = false
        }
        let onInvalidate = context.onInvalidate
        let selectionAdapter = splitSelectionSink?.selectionAdapter
        syncState.onSplitDetailPopped = {
            preferredCompactColumn?.wrappedValue = .sidebar
            selectionAdapter?.setSelection(nil)
            onInvalidate()
        }
        if wantsDetail {
            if syncState.splitDetailController == nil {
                let hostVC = UIHostingController(rootView: destination(0, splitDetailBuilder))
                hostVC.hostingView._inheritedEnvironment = context.environment
                hostVC.hostingView._isCompactSplitDetail = true
                syncState.splitDetailController = hostVC
                syncState.isSyncingFromModel = true
                nav.pushViewController(hostVC, animated: false)
                syncState.isSyncingFromModel = false
                hostVC.hostingView.renderNow(flush: false)
            } else if let shown = syncState.splitDetailController as? UIHostingController<AnyView> {
                shown.hostingView._isCompactSplitDetail = true
                refresh(shown, 0, splitDetailBuilder)
            }
        } else if let existingDetail = syncState.splitDetailController {
            syncState.splitDetailController = nil
            if nav.viewControllers.contains(where: { $0 === existingDetail }) {
                syncState.isSyncingFromModel = true
                nav.setViewControllers([rootVC], animated: false)
                syncState.isSyncingFromModel = false
            }
        }
    }

    let (container, reused) = context.reuseOrCreateView(as: _HostedNavContainerView.self) {
        _HostedNavContainerView(navController: nav, frame: CGRect(origin: .zero, size: viewport))
    }
    if reused && (abs(container.bounds.size.width - viewport.width) > 1e-4 || abs(container.bounds.size.height - viewport.height) > 1e-4) {
        container.frame = CGRect(origin: container.frame.origin, size: viewport)
    }
    container.setNeedsLayout()
    container.layoutIfNeeded()

    // Update iOS 27.2 scroll-edge Liquid Glass blur transition
    let primaryScroll = _findPrimaryScrollView(in: renderedRoot.view)
    container.updateScrollEdgeTransition(
        for: primaryScroll,
        barHeight: actualBarH,
        topSafe: topSafe,
        colorScheme: effectiveScheme
    )

    // Render iOS 27.2 Liquid Glass .searchable bar when declared
    if let searchable = sink.searchable, nav.viewControllers.count <= 1 {
        let (searchBar, _) = context.reuseOrCreateView(
            for: context.structuralID.child("\(pathKey).searchable"),
            as: _OpenPeachSearchBarView.self
        ) {
            _OpenPeachSearchBarView()
        }
        let searchFrame: CGRect
        if searchable.placement == .navigationBarDrawer {
            searchFrame = CGRect(
                x: 16,
                y: topSafe + actualBarH + 4,
                width: max(0, viewport.width - 32),
                height: 40
            )
        } else {
            let bottomGap = max(28, context.tabBarBottomInset > 0 ? context.tabBarBottomInset + 8 : 28)
            searchFrame = CGRect(
                x: 27,
                y: max(0, viewport.height - bottomGap - 48),
                width: max(0, viewport.width - 54),
                height: 48
            )
        }
        searchBar.configure(
            config: searchable,
            frame: searchFrame,
            colorScheme: effectiveScheme,
            onInvalidate: context.onInvalidate
        )
        container.updateSearchBar(searchBar)
    } else {
        container.updateSearchBar(nil)
    }

    container.layer.semantics = OPCommitSemantics(
        role: semanticRole,
        title: sink.title
    )
    return _RenderedNode(view: container, size: viewport, expandsWidth: true, expandsHeight: true)
}

extension NavigationLink: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var labelCtx = context.child("NavLinkLabel")
        if !context.inListOrForm && !context.hasExplicitForegroundColor {
            labelCtx.foregroundColor = context.tintColor
        }
        let inRow = context.inListOrForm
        if inRow && context.proposedSize.width > 22 {
            labelCtx.proposedSize = CGSize(width: context.proposedSize.width - 22, height: context.proposedSize.height)
        }
        let labelNode = _renderAnyView(label, context: labelCtx)

        let finalW = inRow && context.proposedSize.width > 0 ? context.proposedSize.width : labelNode.size.width
        let finalH = labelNode.size.height
        let finalSize = CGSize(width: finalW, height: finalH)

        let (interactive, reused) = context.reuseOrCreateView(as: _OpenPeachInteractiveView.self) {
            let v = _OpenPeachInteractiveView(frame: CGRect(origin: .zero, size: finalSize))
            v.backgroundColor = .clear
            let tap = UITapGestureRecognizer { [weak v] _ in
                v?.triggerTap()
            }
            v.addGestureRecognizer(tap)
            return v
        }
        if reused && (abs(interactive.bounds.size.width - finalSize.width) > 1e-4 || abs(interactive.bounds.size.height - finalSize.height) > 1e-4) {
            interactive.frame = CGRect(origin: interactive.frame.origin, size: finalSize)
        }
        _setFrameIfChanged(labelNode.view, to: CGRect(x: 0, y: (finalH - labelNode.size.height) / 2, width: labelNode.size.width, height: labelNode.size.height))

        var desired: [UIView] = [labelNode.view]
        if inRow {
            let (chev, _) = context.reuseOrCreateView(for: context.structuralID.child("NavChevron"), as: UIImageView.self) {
                let iv = UIImageView(image: UIImage(systemName: "chevron.right"))
                iv.contentMode = .scaleAspectFit
                return iv
            }
            chev.tintColor = .tertiaryLabel
            _setFrameIfChanged(chev, to: CGRect(x: max(0, finalW - 12.63), y: (finalH - 14.67) / 2, width: 10.67, height: 14.67))
            desired.append(chev)
        }
        _reconcileSubviews(of: interactive, desired: desired)
        interactive.layer.semantics = OPCommitSemantics(
            role: OPCommitRole.navigationLink,
            title: _firstLabelText(in: labelNode.view),
            actionTarget: "navigate"
        )

        let nav = context.navigationController
        let navSink = context.navigationSink
        let pathAdapter = context.navigationPathAdapter
        let listSelectionAdapter = context.listSelectionAdapter
        let onInvalidate = context.onInvalidate
        let destBuilder = destination
        let linkValue = _value
        let capturedEnvironment = context.environment
        interactive.onTapAction = {
            MainActor.assumeIsolated {
                if Destination.self == Never.self {
                    guard let linkValue else { return }
                    if let listSelectionAdapter {
                        listSelectionAdapter.setSelection(linkValue)
                        onInvalidate()
                    } else if let pathAdapter {
                        pathAdapter.append(linkValue)
                        onInvalidate()
                    } else if let nav,
                              let factory = navSink?.destinationFactories[ObjectIdentifier(type(of: linkValue.base))]
                                ?? navSink?.destinationFactories[ObjectIdentifier(type(of: linkValue))] {
                        let hostVC = UIHostingController(rootView: factory(linkValue))
                        hostVC.hostingView._inheritedEnvironment = capturedEnvironment
                        nav.pushViewController(hostVC, animated: true)
                    }
                    return
                }
                guard let nav else { return }
                let hostVC = UIHostingController(rootView: destBuilder())
                hostVC.hostingView._inheritedEnvironment = capturedEnvironment
                nav.pushViewController(hostVC, animated: true)
            }
        }

        return _RenderedNode(view: interactive, size: finalSize)
    }
}

// MARK: - Controls: Button, Toggle, TextField, SecureField, ProgressView

@MainActor
private func _buttonControlSizeMetrics(_ size: ControlSize) -> (fontSize: CGFloat, padH: CGFloat, padV: CGFloat) {
    // Measured iOS 27.2 SwiftUI Button metrics from packages/core/src/device-presets.ts
    switch size {
    case .mini:
        return (15, 10, 5)
    case .small:
        return (15, 10, 5)
    case .regular:
        return (17, 12, 7)
    case .large:
        return (17, 20, 15)
    case .extraLarge:
        return (17, 20, 15)
    }
}

extension Button: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let isDark = context.environment.colorScheme == .dark
        let isEnabled = context.environment.isEnabled
        let style = context.buttonStyleKind
        let controlSize = context.controlSize
        let borderShape = context.buttonBorderShape
        let metrics = _buttonControlSizeMetrics(controlSize)
        let effectiveTint: UIColor = (role == .destructive) ? .systemRed : context.tintColor

        let hasChrome: Bool
        switch style {
        case .bordered, .borderedProminent, .glass, .glassProminent:
            hasChrome = true
        case .automatic, .plain, .borderless:
            hasChrome = false
        }

        let padH: CGFloat = hasChrome ? metrics.padH : 0
        let padV: CGFloat = hasChrome ? metrics.padV : 0
        var labelCtx = context.child("ButtonLabel")
        labelCtx.keyboardShortcut = nil
        if hasChrome && context.proposedSize.width > 0 && context.proposedSize.width < 9000 {
            labelCtx.proposedSize.width = max(0, context.proposedSize.width - padH * 2)
            labelCtx.multilineTextAlignment = .center
        }
        if controlSize != .regular || hasChrome {
            if context.font == .body && abs(metrics.fontSize - context.font.size) > 0.1 {
                labelCtx.font = .system(size: metrics.fontSize, weight: .regular)
            }
        }
        if hasChrome {
            labelCtx.multilineTextAlignment = .center
        }
        if !context.hasExplicitForegroundColor && context.customButtonStyle == nil {
            // Measured in an iOS 27.2 simulator on bordered and prominent buttons, light and dark.
            let disabledLabelColor = UIColor.tertiaryLabel._faded(by: 0.75)
            switch style {
            case .plain:
                labelCtx.foregroundColor = isEnabled ? (isDark ? .white : .label) : disabledLabelColor
            case .borderedProminent, .glassProminent:
                labelCtx.foregroundColor = isEnabled ? .white : disabledLabelColor
            case .glass:
                labelCtx.foregroundColor = isEnabled ? (isDark ? .white : .label) : disabledLabelColor
            case .bordered, .automatic, .borderless:
                labelCtx.foregroundColor = isEnabled ? effectiveTint : disabledLabelColor
            }
        }

        let labelNode: _RenderedNode
        if let customStyle = context.customButtonStyle {
            // The style draws the whole button, so what it draws is the label here.
            labelCtx.customButtonStyle = nil
            let isPressed = context.reconciler?.mountedView(for: context.structuralID)
                .flatMap { $0 as? _OpenPeachInteractiveView }?.isPressed ?? false
            var configuration = ButtonStyleConfiguration(role: role, label: .init(label), isPressed: isPressed)
            configuration.tint = context.hasExplicitTintColor ? Color(context.tintColor) : nil
            labelNode = _renderAnyView(customStyle(configuration), context: labelCtx)
        } else {
            labelNode = _renderAnyView(label, context: labelCtx)
        }
        var w = hasChrome ? (labelNode.size.width + padH * 2) : labelNode.size.width
        var h = labelNode.size.height + padV * 2
        if hasChrome && borderShape == .circle {
            let side = max(w, h)
            w = side
            h = side
        }
        let size = CGSize(width: w, height: h)

        let (btnView, reused) = context.reuseOrCreateView(as: _OpenPeachInteractiveView.self) {
            let v = _OpenPeachInteractiveView(frame: CGRect(origin: .zero, size: size))
            v.backgroundColor = .clear
            let tap = UITapGestureRecognizer { [weak v] _ in
                v?.triggerTap()
            }
            v.addGestureRecognizer(tap)
            v.addGestureRecognizer(_OpenPeachPressRecognizer())
            return v
        }
        if reused && (abs(btnView.bounds.size.width - size.width) > 1e-4 || abs(btnView.bounds.size.height - size.height) > 1e-4) {
            btnView.frame = CGRect(origin: btnView.frame.origin, size: size)
        }

        let bgColor: UIColor
        var glass = Glass.identity

        switch style {
        case .automatic, .plain, .borderless:
            bgColor = .clear
        case .bordered:
            if isEnabled {
                if context.hasExplicitTintColor || role == .destructive {
                    // The red of a bordered button over black, grey and white in an iOS 27.2 simulator.
                    bgColor = effectiveTint.withAlphaComponent(isDark ? 0.20 : 0.18)
                } else if context.isInPresentedSheet {
                    // The same in a sheet of half height: 133, 183, 231 become 206, 226, 245 and 32, 87, 120 become
                    // 16, 44, 60.
                    bgColor = isDark ? UIColor(white: 0, alpha: 0.5) : UIColor(white: 1, alpha: 0.6)
                } else {
                    bgColor = .secondarySystemFill
                }
            } else {
                bgColor = .secondarySystemFill
            }
        case .borderedProminent:
            bgColor = isEnabled
                ? effectiveTint
                : .secondarySystemFill
        case .glass:
            // Disabled glass differs in its label only.
            bgColor = .clear
            glass = .regular
        case .glassProminent:
            bgColor = isEnabled ? .clear : .secondarySystemFill
            glass = isEnabled ? .regular.tint(Color(effectiveTint)) : .identity
        }

        let cornerRadius: CGFloat
        if hasChrome {
            switch borderShape.rawValue {
            case "capsule":
                cornerRadius = h / 2
            case "circle":
                cornerRadius = min(w, h) / 2
            case "roundedRectangle":
                cornerRadius = borderShape.cornerRadius ?? 10
            default:
                // iOS 27.2 default bordered/glass button border shape is capsule
                cornerRadius = h / 2
            }
        } else {
            cornerRadius = 0
        }

        btnView.normalBackgroundColor = bgColor
        btnView.highlightColor = hasChrome
            ? bgColor.withAlphaComponent(min(1.0, bgColor.cgColor.alpha * 0.75 + 0.08))
            : nil
        if !btnView.isPressed {
            btnView.backgroundColor = bgColor
        }
        btnView.layer.cornerRadius = cornerRadius
        btnView.layer.cornerCurve = .continuous
        glass._apply(to: btnView.layer, colorScheme: context.environment.colorScheme)

        if !reused || btnView.isUserInteractionEnabled != isEnabled {
            btnView.isUserInteractionEnabled = isEnabled
        }
        let targetAlpha: CGFloat = isEnabled || hasChrome || context.customButtonStyle != nil ? 1.0 : 0.4
        if !reused || abs(btnView.alpha - targetAlpha) > 1e-5 {
            btnView.alpha = targetAlpha
        }

        let labelOrigin = CGPoint(
            x: hasChrome ? round(((w - labelNode.size.width) / 2) * 3) / 3 : 0,
            y: (h - labelNode.size.height) / 2 + ((hasChrome && (controlSize == .mini || controlSize == .small)) ? 0.34 : 0)
        )
        _setFrameIfChanged(labelNode.view, to: CGRect(origin: labelOrigin, size: labelNode.size))
        _reconcileSubviews(of: btnView, desired: [labelNode.view])
        btnView.layer.semantics = OPCommitSemantics(
            role: OPCommitRole.button,
            title: _firstLabelText(in: labelNode.view),
            actionTarget: "press",
            disabled: !isEnabled
        )

        let invalidate = context.onInvalidate
        btnView.keyboardShortcut = context.keyboardShortcut
        let menuDismiss = context.menuDismiss
        btnView.onPressedChange = context.customButtonStyle == nil ? nil : { _ in invalidate() }
        let handler = action
        btnView.onTapAction = {
            guard isEnabled else { return }
            menuDismiss?()
            handler()
        }
        var node = _RenderedNode(view: btnView, size: size)
        node.layoutPriority = labelNode.layoutPriority
        node.hasRigidWidth = labelNode.hasRigidWidth
        return node
    }
}

extension Slider: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let isDark = context.environment.colorScheme == .dark
        let isEnabled = context.environment.isEnabled

        let hasMinLabel = !(minimumValueLabel is EmptyView)
        let hasMaxLabel = !(maximumValueLabel is EmptyView)
        let minLabelNode: _RenderedNode? = hasMinLabel ? _renderAnyView(minimumValueLabel, context: context.child("SliderMinLabel")) : nil
        let maxLabelNode: _RenderedNode? = hasMaxLabel ? _renderAnyView(maximumValueLabel, context: context.child("SliderMaxLabel")) : nil

        let labelGap: CGFloat = 8
        let minLabelW = minLabelNode.map { $0.size.width + labelGap } ?? 0
        let maxLabelW = maxLabelNode.map { $0.size.width + labelGap } ?? 0

        let proposedW = context.proposedSize.width > 0 ? context.proposedSize.width : 280
        let w = max(proposedW, minLabelW + maxLabelW + _OpenPeachSliderView.thumbDiameter)
        let h = max(
            _OpenPeachSliderView.controlHeight,
            max(minLabelNode?.size.height ?? 0, maxLabelNode?.size.height ?? 0)
        )
        let size = CGSize(width: w, height: h)

        let (sliderView, reused) = context.reuseOrCreateView(as: _OpenPeachSliderView.self) {
            _OpenPeachSliderView(frame: CGRect(origin: .zero, size: size))
        }
        if reused && (abs(sliderView.bounds.size.width - w) > 1e-4 || abs(sliderView.bounds.size.height - h) > 1e-4) {
            sliderView.frame = CGRect(origin: sliderView.frame.origin, size: size)
        }

        let lower = bounds.lowerBound.isFinite ? bounds.lowerBound : 0.0
        let upper = bounds.upperBound.isFinite ? bounds.upperBound : 1.0
        let safeUpper = max(lower, upper)
        let span = safeUpper - lower
        let rawVal = value.wrappedValue
        let clampedVal: Double
        if !rawVal.isFinite || span <= 0 {
            clampedVal = lower
        } else {
            clampedVal = min(max(rawVal, lower), safeUpper)
        }
        let fraction: CGFloat = span > 0 ? CGFloat((clampedVal - lower) / span) : 0

        let trackX = minLabelW
        let trackW = max(0, w - minLabelW - maxLabelW)
        sliderView.trackOriginX = trackX
        sliderView.trackWidth = trackW
        sliderView.lowerBound = lower
        sliderView.upperBound = safeUpper
        sliderView.step = step

        sliderView.inactiveTrackView.backgroundColor = .systemFill
        sliderView.activeTrackView.backgroundColor = context.tintColor
        sliderView.isUserInteractionEnabled = isEnabled
        sliderView.alpha = isEnabled ? 1.0 : 0.5

        let binding = value
        let editingHandler = onEditingChanged
        sliderView.onValueChanged = { newVal in
            binding.wrappedValue = newVal
        }
        sliderView.onEditingChanged = editingHandler

        sliderView.updateTrackLayout(fraction: fraction)

        var desired: [UIView] = [sliderView.inactiveTrackView, sliderView.activeTrackView, sliderView.thumbView]
        if let minNode = minLabelNode {
            _setFrameIfChanged(minNode.view, to: CGRect(
                x: 0,
                y: (h - minNode.size.height) / 2,
                width: minNode.size.width,
                height: minNode.size.height
            ))
            desired.insert(minNode.view, at: 0)
        }
        if let maxNode = maxLabelNode {
            _setFrameIfChanged(maxNode.view, to: CGRect(
                x: w - maxNode.size.width,
                y: (h - maxNode.size.height) / 2,
                width: maxNode.size.width,
                height: maxNode.size.height
            ))
            desired.append(maxNode.view)
        }
        _reconcileSubviews(of: sliderView, desired: desired)

        return _RenderedNode(view: sliderView, size: size, expandsWidth: true)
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
        let targetOnTint = context.hasExplicitTintColor ? context.tintColor : UIColor.systemGreen
        if !switchReused || uiSwitch.onTintColor != targetOnTint {
            uiSwitch.onTintColor = targetOnTint
        }
        if !switchReused || uiSwitch.isEnabled != context.environment.isEnabled {
            uiSwitch.isEnabled = context.environment.isEnabled
        }
        let binding = isOn
        uiSwitch.onValueChanged = { sw in
            binding.wrappedValue = sw.isOn
        }

        let spacing: CGFloat = 12
        let targetW = context.proposedSize.width > 0
            ? context.proposedSize.width
            : (labelNode.size.width + spacing + UISwitch.defaultSize.width)
        let w = max(labelNode.size.width + spacing + UISwitch.defaultSize.width, targetW)
        let h = max(labelNode.size.height, UISwitch.defaultSize.height)
        let size = CGSize(width: w, height: h)
        let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: size))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - w) > 1e-4 || abs(container.bounds.size.height - h) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: size)
        }

        _setFrameIfChanged(labelNode.view, to: CGRect(
            x: 0,
            y: ceil(((h - labelNode.size.height) / 2) * 3) / 3,
            width: labelNode.size.width,
            height: labelNode.size.height
        ))
        let switchX = w - UISwitch.defaultSize.width + (context.inListOrForm ? 1.33 : 2)
        _setFrameIfChanged(uiSwitch, to: CGRect(
            x: switchX,
            y: (h - UISwitch.defaultSize.height) / 2 + (context.inListOrForm ? 0.33 : 0),
            width: UISwitch.defaultSize.width,
            height: UISwitch.defaultSize.height
        ))
        _reconcileSubviews(of: container, desired: [labelNode.view, uiSwitch])
        container.layer.semantics = OPCommitSemantics(
            role: OPCommitRole.toggle,
            boolValue: isOn.wrappedValue,
            title: _firstLabelText(in: labelNode.view),
            actionTarget: "toggle",
            disabled: !context.environment.isEnabled
        )
        return _RenderedNode(view: container, size: size)
    }
}

extension TextField: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        // The automatic style is plain on iOS: text only, no box.
        let isPlain = context.inListOrForm || !context.hasRoundedBorderTextFields
        let w = context.proposedSize.width > 0 ? context.proposedSize.width : 220
        let insetX: CGFloat = isPlain ? 0 : 10
        let font = context.uiFont
        let current = text.wrappedValue
        let targetText = current.isEmpty ? placeholder : current
        var h: CGFloat = isPlain ? max(22, font.lineHeight.rounded(.up)) : 36
        /// The text stays at the top of the lines it makes room for.
        var textBoxHeight = h
        if axis == .vertical {
            // Everything that is typed shows, up to the line limit.
            let measure = UILabel()
            measure.font = font
            measure.text = targetText
            measure.numberOfLines = context.lineLimit ?? 0
            let textHeight = measure.sizeThatFits(CGSize(width: max(1, w - insetX * 2), height: 10000)).height
            h = max(h, textHeight.rounded(.up))
            textBoxHeight = h
            h = max(h, _heightOfLines(context.minimumLines, like: measure).rounded(.up))
        }
        let size = CGSize(width: w, height: h)
        let (box, reused) = context.reuseOrCreateView(as: _TextEntryView.self) {
            let v = _TextEntryView(frame: CGRect(origin: .zero, size: size))
            if !isPlain {
                v.backgroundColor = .secondarySystemBackground
                v.layer.cornerRadius = 8
                v.layer.borderWidth = 0.5
                v.layer.borderColor = UIColor.separator.cgColor
            }
            return v
        }
        if reused && (abs(box.bounds.size.width - w) > 1e-4 || abs(box.bounds.size.height - h) > 1e-4) {
            box.frame = CGRect(origin: box.frame.origin, size: size)
        }

        let (label, labelReused) = context.reuseOrCreateView(
            for: context.structuralID.child("TextFieldLabel"),
            as: UILabel.self
        ) {
            UILabel(frame: CGRect(x: insetX, y: 0, width: max(0, w - insetX * 2), height: textBoxHeight))
        }
        _setFrameIfChanged(label, to: CGRect(x: insetX, y: 0, width: max(0, w - insetX * 2), height: textBoxHeight))
        let targetLines = axis == .vertical ? context.lineLimit ?? 0 : 1
        if label.numberOfLines != targetLines {
            label.numberOfLines = targetLines
        }
        let promptColor = prompt?._resolvedRuns().first?.foregroundColorOverride ?? .placeholderText
        let targetColor: UIColor = current.isEmpty ? promptColor : context.foregroundColor
        if !labelReused || label.text != targetText {
            label.text = targetText
        }
        if !labelReused || label.textColor != targetColor {
            label.textColor = targetColor
        }
        if !labelReused || label.font != font {
            label.font = font
        }
        box.layer.semantics = OPCommitSemantics(
            role: OPCommitRole.textField,
            textValue: current,
            title: placeholder,
            disabled: !context.environment.isEnabled
        )
        context.configure(box, showing: label, text: text, isMultiline: axis == .vertical)
        return _RenderedNode(view: box, size: size)
    }
}

extension Stepper: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let isDark = context.environment.colorScheme == .dark
        let isEnabled = context.environment.isEnabled
        let minusEnabled = isEnabled && canDecrement()
        let plusEnabled = isEnabled && canIncrement()

        let labelNode = _renderAnyView(label, context: context.child("StepperLabel"))
        let pillW: CGFloat = 94
        let pillH: CGFloat = 32
        let w = context.proposedSize.width > 0 ? context.proposedSize.width : max(220, labelNode.size.width + 12 + pillW)
        let h = max(labelNode.size.height, pillH)
        let size = CGSize(width: w, height: h)

        let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: size))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - w) > 1e-4 || abs(container.bounds.size.height - h) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: size)
        }
        let stepperLabelY = ceil(((h - labelNode.size.height) / 2) * 3) / 3
        _setFrameIfChanged(labelNode.view, to: CGRect(x: 0, y: stepperLabelY, width: labelNode.size.width, height: labelNode.size.height))

        let (pill, _) = context.reuseOrCreateView(for: context.structuralID.child("StepperPill"), as: _LayoutView.self) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: CGSize(width: pillW, height: pillH)))
            v.layer.cornerRadius = 16
            v.layer.cornerCurve = .continuous
            v.clipsToBounds = true
            return v
        }
        // A touch on a UIStepper in an iOS 27.2 simulator: over white and grey 128 the pill
        // is 238 and 122 in light mode, over black and grey 18 and 136 in dark mode, and the pressed half is 20 levels darker.
        pill.backgroundColor = isDark
            ? UIColor(red: 230 / 255, green: 230 / 255, blue: 243 / 255, alpha: 0.078)
            : UIColor(red: 59 / 255, green: 59 / 255, blue: 70 / 255, alpha: 0.087)
        _setFrameIfChanged(pill, to: CGRect(x: max(0, w - pillW), y: (h - pillH) / 2, width: pillW, height: pillH))

        // Layers cannot subtract, so black takes the 20 levels from the pill on the rows of a grouped list: from 238 on white,
        // and from 44 on secondarySystemGroupedBackground, which is 28.
        let pressedColor = UIColor(white: 0.0, alpha: isDark ? 20.0 / 44 : 20.0 / 238)
        let activeIconColor: UIColor = isDark ? .white : .label
        let disabledIconColor: UIColor = activeIconColor.withAlphaComponent(0.3)

        let (minusBtn, _) = context.reuseOrCreateView(for: context.structuralID.child("StepperMinus"), as: _OpenPeachInteractiveView.self) {
            let v = _OpenPeachInteractiveView(frame: CGRect(x: 0, y: 0, width: 46.5, height: pillH))
            v.backgroundColor = .clear
            v.addGestureRecognizer(UITapGestureRecognizer { [weak v] _ in v?.triggerTap() })
            return v
        }
        _setFrameIfChanged(minusBtn, to: CGRect(x: 0, y: 0, width: 46.5, height: pillH))
        minusBtn.normalBackgroundColor = .clear
        minusBtn.highlightColor = minusEnabled ? pressedColor : nil
        minusBtn.isUserInteractionEnabled = minusEnabled
        if !minusBtn.isPressed { minusBtn.backgroundColor = .clear }

        let (minusIcon, _) = context.reuseOrCreateView(for: context.structuralID.child("StepperMinusIcon"), as: UIImageView.self) {
            let iv = UIImageView(image: UIImage(systemName: "minus"))
            iv.contentMode = .scaleAspectFit
            return iv
        }
        minusIcon.tintColor = minusEnabled ? activeIconColor : disabledIconColor
        _setFrameIfChanged(minusIcon, to: CGRect(x: (46.5 - 15) / 2, y: (pillH - 15) / 2, width: 15, height: 15))
        _reconcileSubviews(of: minusBtn, desired: [minusIcon])

        let dec = onDecrement
        minusBtn.onTapAction = {
            guard minusEnabled else { return }
            dec?()
        }

        let (divider, _) = context.reuseOrCreateView(for: context.structuralID.child("StepperDivider"), as: _LayoutView.self) {
            _LayoutView(frame: CGRect(x: 46.5, y: 7, width: 1, height: 18))
        }
        _setFrameIfChanged(divider, to: CGRect(x: 46.5, y: 7, width: 1, height: 18))
        // Within 2 of 255 of a stepper over black, grey and white in an iOS 27.2 simulator, in both modes.
        divider.backgroundColor = .tertiaryLabel

        let (plusBtn, _) = context.reuseOrCreateView(for: context.structuralID.child("StepperPlus"), as: _OpenPeachInteractiveView.self) {
            let v = _OpenPeachInteractiveView(frame: CGRect(x: 47.5, y: 0, width: 46.5, height: pillH))
            v.backgroundColor = .clear
            v.addGestureRecognizer(UITapGestureRecognizer { [weak v] _ in v?.triggerTap() })
            return v
        }
        _setFrameIfChanged(plusBtn, to: CGRect(x: 47.5, y: 0, width: 46.5, height: pillH))
        plusBtn.normalBackgroundColor = .clear
        plusBtn.highlightColor = plusEnabled ? pressedColor : nil
        plusBtn.isUserInteractionEnabled = plusEnabled
        if !plusBtn.isPressed { plusBtn.backgroundColor = .clear }

        let (plusIcon, _) = context.reuseOrCreateView(for: context.structuralID.child("StepperPlusIcon"), as: UIImageView.self) {
            let iv = UIImageView(image: UIImage(systemName: "plus"))
            iv.contentMode = .scaleAspectFit
            return iv
        }
        plusIcon.tintColor = plusEnabled ? activeIconColor : disabledIconColor
        _setFrameIfChanged(plusIcon, to: CGRect(x: (46.5 - 15) / 2, y: (pillH - 15) / 2, width: 15, height: 15))
        _reconcileSubviews(of: plusBtn, desired: [plusIcon])

        let inc = onIncrement
        plusBtn.onTapAction = {
            guard plusEnabled else { return }
            inc?()
        }

        _reconcileSubviews(of: pill, desired: [minusBtn, divider, plusBtn])
        let title = _extractTextFromView(labelNode.view)
        for (button, name, isOn) in [(minusBtn, "Decrement", minusEnabled), (plusBtn, "Increment", plusEnabled)] {
            context.describe(button) { node in
                var node = node
                node.label = [title, name].compactMap { $0 }.joined(separator: ", ")
                node.traits = isOn ? .button : [.button, .notEnabled]
                return node
            }
        }
        // The buttons already say the title.
        labelNode.view.accessibilityElementsHidden = true
        _reconcileSubviews(of: container, desired: [labelNode.view, pill])
        return _RenderedNode(view: container, size: size)
    }
}

@MainActor
private func _extractTextFromView(_ view: UIView) -> String? {
    if let lbl = view as? UILabel, let t = lbl.text, !t.isEmpty {
        return t
    }
    for sub in view.subviews {
        if let t = _extractTextFromView(sub) {
            return t
        }
    }
    return nil
}

extension Picker: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let isDark = context.environment.colorScheme == .dark
        let isEnabled = context.environment.isEnabled
        let optionNodes = _flattenNodes(content, context: context.child("PickerOptions"))

        let options: [(label: String, value: SelectionValue?, tagHash: AnyHashable?)] = optionNodes.enumerated().map { idx, node in
            let text = _extractTextFromView(node.view) ?? ""
            let typedValue: SelectionValue?
            if let tagged = node.tagValue?.base as? SelectionValue {
                typedValue = tagged
            } else if let intVal = idx as? SelectionValue {
                typedValue = intVal
            } else if let strVal = text as? SelectionValue {
                typedValue = strVal
            } else {
                typedValue = nil
            }
            return (label: text, value: typedValue, tagHash: node.tagValue)
        }

        let selVal = selection.wrappedValue
        let selHash = AnyHashable(selVal)
        let selStr = String(describing: selVal)
        var selectedIndex = 0
        if let tagIdx = options.firstIndex(where: { $0.tagHash == selHash || ($0.value != nil && $0.value == selVal) }) {
            selectedIndex = tagIdx
        } else if let exactIdx = options.firstIndex(where: { $0.label == selStr || $0.label == "\(selStr)%" }) {
            selectedIndex = exactIdx
        } else if let intVal = selVal as? Int, intVal >= 0, intVal < options.count {
            selectedIndex = intVal
        }
        let selectedLabel = selectedIndex < options.count ? options[selectedIndex].label : selStr

        let w = context.proposedSize.width > 0 ? context.proposedSize.width : 330
        let selectionBinding = selection
        let invalidate = context.onInvalidate

        // MARK: Segmented Picker
        if context.pickerStyleKind == .segmented && !options.isEmpty {
            let trackH: CGFloat = 32
            let size = CGSize(width: w, height: 31)
            let (track, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
                let v = _LayoutView(frame: CGRect(origin: .zero, size: CGSize(width: w, height: trackH)))
                v.layer.cornerRadius = 16
                v.layer.cornerCurve = .continuous
                v.clipsToBounds = true
                return v
            }
            if reused && (abs(track.bounds.size.width - w) > 1e-4 || abs(track.bounds.size.height - trackH) > 1e-4) {
                track.frame = CGRect(origin: track.frame.origin, size: CGSize(width: w, height: trackH))
            }
            track.backgroundColor = .tertiarySystemFill
            track.alpha = isEnabled ? 1.0 : 0.5

            let segCount = options.count
            let innerW = max(0, w)
            let segW = innerW / CGFloat(segCount)
            var segViews: [UIView] = []
            for (idx, opt) in options.enumerated() {
                let isSelected = idx == selectedIndex
                let segFrame = CGRect(x: CGFloat(idx) * segW + 2, y: 2, width: max(0, segW - 4), height: trackH - 4)
                let (seg, _) = context.reuseOrCreateView(
                    for: context.structuralID.child("PickerSeg_\(idx)"),
                    as: _OpenPeachInteractiveView.self
                ) {
                    let v = _OpenPeachInteractiveView(frame: segFrame)
                    v.addGestureRecognizer(UITapGestureRecognizer { [weak v] _ in v?.triggerTap() })
                    return v
                }
                _setFrameIfChanged(seg, to: segFrame)
                seg.layer.cornerRadius = 14
                seg.layer.cornerCurve = .continuous
                seg.backgroundColor = isSelected
                    ? (isDark ? .systemGray2 : .white)
                    : .clear
                seg.layer.shadowColor = isSelected ? UIColor.black.cgColor : nil
                seg.layer.shadowOpacity = isSelected ? 0.04 : 0
                seg.layer.shadowRadius = isSelected ? 1 : 0
                seg.layer.shadowOffset = isSelected ? CGSize(width: 0, height: 1) : .zero
                seg.isUserInteractionEnabled = isEnabled

                let (lbl, _) = context.reuseOrCreateView(
                    for: context.structuralID.child("PickerSegLbl_\(idx)"),
                    as: UILabel.self
                ) {
                    UILabel(frame: CGRect(x: 0, y: 0, width: segFrame.size.width, height: segFrame.size.height))
                }
                _setFrameIfChanged(lbl, to: CGRect(x: 0, y: 0, width: segFrame.size.width, height: segFrame.size.height))
                lbl.text = opt.label
                lbl.font = .systemFont(ofSize: 13, weight: isSelected ? .semibold : .regular)
                lbl.textColor = isDark ? .white : .label
                lbl.textAlignment = .center
                _reconcileSubviews(of: seg, desired: [lbl])

                let optionVal = opt.value
                seg.onTapAction = {
                    guard isEnabled, let val = optionVal else { return }
                    selectionBinding.wrappedValue = val
                    invalidate()
                }
                context.describe(seg) { node in
                    var node = node
                    node.label = opt.label
                    node.traits = isSelected ? [.button, .selected] : .button
                    if !isEnabled { node.traits.formUnion(.notEnabled) }
                    return node
                }
                segViews.append(seg)

                if idx < segCount - 1 && !isSelected && (idx + 1) != selectedIndex {
                    let sep = UIView(frame: CGRect(x: 2 + CGFloat(idx + 1) * segW - 0.5, y: 9, width: 1, height: 14))
                    sep.backgroundColor = UIColor.separator.withAlphaComponent(0.4)
                    segViews.append(sep)
                }
            }
            _reconcileSubviews(of: track, desired: segViews)
            if context.inListOrForm {
                let rowH: CGFloat = 61
                let wrapper = UIView(frame: CGRect(x: 0, y: 0, width: w, height: rowH))
                wrapper.backgroundColor = .clear
                track.frame = CGRect(x: 0, y: 15, width: w, height: trackH)
                wrapper.addSubview(track)
                return _RenderedNode(view: wrapper, size: CGSize(width: w, height: rowH), expandsWidth: true)
            }
            let outer = UIView(frame: CGRect(origin: .zero, size: size))
            outer.backgroundColor = .clear
            outer.clipsToBounds = false
            track.frame = CGRect(x: 0, y: 0, width: w, height: trackH)
            outer.addSubview(track)
            return _RenderedNode(view: outer, size: size, expandsWidth: true)
        }

        // MARK: Inline Picker (inside List/Form -> checkmark rows; outside List/Form -> wheel)
        if context.pickerStyleKind == .inline && context.inListOrForm && !options.isEmpty {
            let rowH: CGFloat = 40
            let totalH = CGFloat(options.count) * rowH
            let size = CGSize(width: w, height: totalH)
            let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
                let v = _LayoutView(frame: CGRect(origin: .zero, size: size))
                v.backgroundColor = .clear
                return v
            }
            if reused && (abs(container.bounds.size.width - w) > 1e-4 || abs(container.bounds.size.height - totalH) > 1e-4) {
                container.frame = CGRect(origin: container.frame.origin, size: size)
            }
            var rowViews: [UIView] = []
            for (idx, opt) in options.enumerated() {
                let isSelected = idx == selectedIndex
                let rowFrame = CGRect(x: 0, y: CGFloat(idx) * rowH, width: w, height: rowH)
                let (row, _) = context.reuseOrCreateView(
                    for: context.structuralID.child("PickerInlineRow_\(idx)"),
                    as: _OpenPeachInteractiveView.self
                ) {
                    let v = _OpenPeachInteractiveView(frame: rowFrame)
                    v.backgroundColor = .clear
                    v.addGestureRecognizer(UITapGestureRecognizer { [weak v] _ in v?.triggerTap() })
                    return v
                }
                _setFrameIfChanged(row, to: rowFrame)
                row.isUserInteractionEnabled = isEnabled

                let lbl = UILabel(frame: CGRect(x: 0, y: 0, width: max(0, w - 28), height: rowH))
                lbl.text = opt.label
                lbl.font = .systemFont(ofSize: 17, weight: .regular)
                lbl.textColor = isDark ? .white : .label
                var rowChildren: [UIView] = [lbl]

                if isSelected {
                    let check = UIImageView(image: UIImage(systemName: "checkmark"))
                    check.tintColor = context.tintColor
                    check.contentMode = .scaleAspectFit
                    check.frame = CGRect(x: max(0, w - 18), y: (rowH - 16) / 2, width: 16, height: 16)
                    rowChildren.append(check)
                }
                if idx < options.count - 1 {
                    let sep = UIView(frame: CGRect(x: 0, y: rowH - 0.5, width: w, height: 0.5))
                    sep.backgroundColor = UIColor.separator.withAlphaComponent(0.5)
                    rowChildren.append(sep)
                }
                _reconcileSubviews(of: row, desired: rowChildren)

                let optionVal = opt.value
                row.onTapAction = {
                    guard isEnabled, let val = optionVal else { return }
                    selectionBinding.wrappedValue = val
                    invalidate()
                }
                rowViews.append(row)
            }
            _reconcileSubviews(of: container, desired: rowViews)
            return _RenderedNode(view: container, size: size, expandsWidth: true)
        }

        // MARK: Wheel Picker (and .inline outside List/Form on iOS)
        if (context.pickerStyleKind == .wheel || (context.pickerStyleKind == .inline && !context.inListOrForm)) && !options.isEmpty {
            let wheelH: CGFloat = 216
            let rowH: CGFloat = 32
            let size = CGSize(width: w, height: wheelH)
            let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
                let v = _LayoutView(frame: CGRect(origin: .zero, size: size))
                v.backgroundColor = .clear
                v.clipsToBounds = true
                return v
            }
            if reused && (abs(container.bounds.size.width - w) > 1e-4 || abs(container.bounds.size.height - wheelH) > 1e-4) {
                container.frame = CGRect(origin: container.frame.origin, size: size)
            }
            let centerY = (wheelH - rowH) / 2
            let highlightBand = UIView(frame: CGRect(x: 8, y: centerY + 1, width: max(0, w - 16), height: 30))
            highlightBand.backgroundColor = .quaternarySystemFill
            highlightBand.layer.cornerRadius = 8
            highlightBand.layer.cornerCurve = .continuous

            var children: [UIView] = [highlightBand]
            for offset in -2...2 {
                let idx = selectedIndex + offset
                guard idx >= 0 && idx < options.count else { continue }
                let opt = options[idx]
                let dist = abs(offset)
                let sign: CGFloat = offset < 0 ? -1 : (offset > 0 ? 1 : 0)
                let dy: CGFloat = dist == 0 ? 0 : (dist == 1 ? sign * 29.67 : sign * 56.67)
                let rowY = centerY + dy
                let rowFrame = CGRect(x: 0, y: rowY, width: w, height: rowH)
                let (row, _) = context.reuseOrCreateView(
                    for: context.structuralID.child("PickerWheelRow_\(idx)"),
                    as: _OpenPeachInteractiveView.self
                ) {
                    let v = _OpenPeachInteractiveView(frame: rowFrame)
                    v.backgroundColor = .clear
                    v.addGestureRecognizer(UITapGestureRecognizer { [weak v] _ in v?.triggerTap() })
                    return v
                }
                _setFrameIfChanged(row, to: rowFrame)
                row.isUserInteractionEnabled = isEnabled

                let lbl = UILabel(frame: CGRect(origin: .zero, size: rowFrame.size))
                lbl.text = opt.label
                lbl.textAlignment = .center
                lbl.font = .systemFont(ofSize: dist == 0 ? 21 : (dist == 1 ? 20.5 : 19.5), weight: .regular)
                if dist > 0 {
                    // Approximate UIPickerView cylindrical foreshortening along the Y axis.
                    let cylScaleY: CGFloat = dist == 1 ? 0.94 : 0.80
                    lbl.transform = CGAffineTransform(scaleX: 1.0, y: cylScaleY)
                }
                let baseColor: UIColor = isDark ? .white : .label
                lbl.textColor = baseColor.withAlphaComponent(dist == 0 ? 1.0 : (dist == 1 ? 0.35 : 0.33))
                _reconcileSubviews(of: row, desired: [lbl])

                let optionVal = opt.value
                row.onTapAction = {
                    guard isEnabled, let val = optionVal else { return }
                    selectionBinding.wrappedValue = val
                    invalidate()
                }
                children.append(row)
            }
            _reconcileSubviews(of: container, desired: children)
            return _RenderedNode(view: container, size: size, expandsWidth: true)
        }

        // MARK: Default / Menu Picker
        let menuKey = context.structuralID.pathKey + ".pickerMenuOpen"
        let stateStore = context.stateStore
        let isMenuOpen = stateStore.openPickerMenuKeys.contains(menuKey)

        let valLabel = UILabel()
        valLabel.text = selectedLabel
        valLabel.font = .systemFont(ofSize: 17, weight: .regular)
        let chevW: CGFloat = 10
        let chevGap: CGFloat = 5

        let triggerView: _OpenPeachInteractiveView
        let containerSize: CGSize

        if context.inListOrForm {
            let labelNode = _renderAnyView(label, context: context.child("PickerLabel"))
            let h = max(22, labelNode.size.height)
            containerSize = CGSize(width: w, height: h)
            let (container, reused) = context.reuseOrCreateView(as: _OpenPeachInteractiveView.self) {
                let v = _OpenPeachInteractiveView(frame: CGRect(origin: .zero, size: containerSize))
                v.backgroundColor = .clear
                v.addGestureRecognizer(UITapGestureRecognizer { [weak v] _ in v?.triggerTap() })
                return v
            }
            if reused && (abs(container.bounds.size.width - w) > 1e-4 || abs(container.bounds.size.height - h) > 1e-4) {
                container.frame = CGRect(origin: container.frame.origin, size: containerSize)
            }
            _setFrameIfChanged(labelNode.view, to: CGRect(x: 0, y: (h - labelNode.size.height) / 2, width: labelNode.size.width, height: labelNode.size.height))

            let secondaryTint = UIColor.secondaryLabel
            valLabel.textColor = secondaryTint
            valLabel.textAlignment = .right
            let valFit = valLabel.sizeThatFits(CGSize(width: w * 0.5, height: h))
            valLabel.frame = CGRect(
                x: max(0, w - chevW - chevGap - valFit.width - 1.0),
                y: (h - valFit.height) / 2 + 0.33,
                width: valFit.width,
                height: valFit.height
            )
            let chev = UIImageView(image: UIImage(systemName: "chevron.up.chevron.down"))
            chev.tintColor = secondaryTint
            chev.contentMode = .scaleAspectFit
            chev.frame = CGRect(x: max(0, w - chevW - 1.0), y: (h - 14) / 2 + 0.33, width: chevW, height: 14)

            _reconcileSubviews(of: container, desired: [labelNode.view, valLabel, chev])
            triggerView = container
        } else {
            let accent = isEnabled ? context.tintColor : .tertiaryLabel
            valLabel.textColor = accent
            valLabel.textAlignment = .left
            let valFit = valLabel.sizeThatFits(CGSize(width: max(80, w - chevW - chevGap), height: 28))
            let h = max(34.33, valFit.height + 12)
            let trailingPad: CGFloat = 13.0
            let compactW = valFit.width + chevGap + chevW + trailingPad
            containerSize = CGSize(width: compactW, height: h)
            let (container, reused) = context.reuseOrCreateView(as: _OpenPeachInteractiveView.self) {
                let v = _OpenPeachInteractiveView(frame: CGRect(origin: .zero, size: containerSize))
                v.backgroundColor = .clear
                v.addGestureRecognizer(UITapGestureRecognizer { [weak v] _ in v?.triggerTap() })
                return v
            }
            if reused && (abs(container.bounds.size.width - compactW) > 1e-4 || abs(container.bounds.size.height - h) > 1e-4) {
                container.frame = CGRect(origin: container.frame.origin, size: containerSize)
            }
            valLabel.frame = CGRect(x: 0, y: (h - valFit.height) / 2, width: valFit.width, height: valFit.height)
            let chev = UIImageView(image: UIImage(systemName: "chevron.up.chevron.down"))
            chev.tintColor = accent
            chev.contentMode = .scaleAspectFit
            chev.frame = CGRect(x: valFit.width + chevGap, y: (h - 14) / 2, width: chevW, height: 14)

            _reconcileSubviews(of: container, desired: [valLabel, chev])
            triggerView = container
        }

        triggerView.isUserInteractionEnabled = isEnabled
        triggerView.onTapAction = {
            guard isEnabled, !options.isEmpty else { return }
            if stateStore.openPickerMenuKeys.contains(menuKey) {
                stateStore.openPickerMenuKeys.remove(menuKey)
            } else {
                stateStore.openPickerMenuKeys.insert(menuKey)
            }
            invalidate()
        }

        if isMenuOpen && !options.isEmpty {
            let buildMenuOverlay: @MainActor (CGSize) -> UIView = { screenSize in
                let overlay = UIView(frame: CGRect(origin: .zero, size: screenSize))
                overlay.backgroundColor = .clear

                let backdrop = _OpenPeachInteractiveView(frame: overlay.bounds)
                backdrop.backgroundColor = .clear
                backdrop.addGestureRecognizer(UITapGestureRecognizer { [weak backdrop] _ in backdrop?.triggerTap() })
                backdrop.onTapAction = {
                    stateStore.openPickerMenuKeys.remove(menuKey)
                    invalidate()
                }
                overlay.addSubview(backdrop)

                let menuW: CGFloat = min(240, max(160, screenSize.width - 48))
                let itemH: CGFloat = 44
                let menuH = CGFloat(options.count) * itemH
                let menuX = max(16, screenSize.width - menuW - 16)
                let menuY = max(64, (screenSize.height - menuH) / 2)
                let card = UIView(frame: CGRect(x: menuX, y: menuY, width: menuW, height: menuH))
                _MenuMetrics.style(card, isDark: isDark)

                for (idx, opt) in options.enumerated() {
                    let isSelected = idx == selectedIndex
                    let itemView = _OpenPeachInteractiveView(frame: CGRect(x: 0, y: CGFloat(idx) * itemH, width: menuW, height: itemH))
                    itemView.backgroundColor = .clear
                    itemView.addGestureRecognizer(UITapGestureRecognizer { [weak itemView] _ in itemView?.triggerTap() })

                    if isSelected {
                        let check = UIImageView(image: UIImage(systemName: "checkmark"))
                        check.tintColor = isDark ? .white : .label
                        check.contentMode = .scaleAspectFit
                        check.frame = CGRect(x: 14, y: (itemH - 14) / 2, width: 14, height: 14)
                        itemView.addSubview(check)
                    }

                    let itemLbl = UILabel(frame: CGRect(x: 36, y: 0, width: menuW - 48, height: itemH))
                    itemLbl.text = opt.label
                    itemLbl.font = .systemFont(ofSize: 16, weight: .regular)
                    itemLbl.textColor = isDark ? .white : .label
                    itemView.addSubview(itemLbl)

                    if idx < options.count - 1 {
                        let sep = UIView(frame: CGRect(x: 0, y: itemH - 0.5, width: menuW, height: 0.5))
                        sep.backgroundColor = UIColor.separator.withAlphaComponent(0.5)
                        itemView.addSubview(sep)
                    }

                    let optionVal = opt.value
                    itemView.onTapAction = {
                        if let val = optionVal {
                            selectionBinding.wrappedValue = val
                        }
                        stateStore.openPickerMenuKeys.remove(menuKey)
                        invalidate()
                    }
                    card.addSubview(itemView)
                }

                overlay.addSubview(card)
                return overlay
            }

            if let sink = context.sheetPresentationSink {
                sink.present(for: context.structuralPath, buildMenuOverlay)
            } else {
                let menuOverlay = buildMenuOverlay(CGSize(width: max(w, 260), height: max(220, CGFloat(options.count) * 44 + 80)))
                triggerView.addSubview(menuOverlay)
            }
        }

        return _RenderedNode(view: triggerView, size: containerSize)
    }
}

extension SecureField: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        // The automatic style is plain on iOS: text only, no box.
        let isPlain = context.inListOrForm || !context.hasRoundedBorderTextFields
        let w = context.proposedSize.width > 0 ? context.proposedSize.width : 220
        let h: CGFloat = isPlain ? context.uiFont.lineHeight.rounded(.up) : 36
        let insetX: CGFloat = isPlain ? 0 : 10
        let size = CGSize(width: w, height: h)
        let (box, reused) = context.reuseOrCreateView(as: _TextEntryView.self) {
            let v = _TextEntryView(frame: CGRect(origin: .zero, size: size))
            if !isPlain {
                v.backgroundColor = .secondarySystemBackground
                v.layer.cornerRadius = 8
                v.layer.borderWidth = 0.5
                v.layer.borderColor = UIColor.separator.cgColor
            }
            return v
        }
        if reused && (abs(box.bounds.size.width - w) > 1e-4 || abs(box.bounds.size.height - h) > 1e-4) {
            box.frame = CGRect(origin: box.frame.origin, size: size)
        }

        let (label, labelReused) = context.reuseOrCreateView(
            for: context.structuralID.child("SecureFieldLabel"),
            as: UILabel.self
        ) {
            UILabel(frame: CGRect(x: insetX, y: 0, width: max(0, w - insetX * 2), height: h))
        }
        _setFrameIfChanged(label, to: CGRect(x: insetX, y: 0, width: max(0, w - insetX * 2), height: h))
        let current = text.wrappedValue
        let targetText = current.isEmpty ? placeholder : String(repeating: "•", count: current.count)
        let targetColor: UIColor = current.isEmpty ? .placeholderText : context.foregroundColor
        if !labelReused || label.text != targetText {
            label.text = targetText
        }
        if !labelReused || label.textColor != targetColor {
            label.textColor = targetColor
        }
        if !labelReused || label.font != context.uiFont {
            label.font = context.uiFont
        }
        // Privacy: NEVER put SecureField's secret text into textValue or any semantics field.
        box.layer.semantics = OPCommitSemantics(
            role: OPCommitRole.textField,
            textValue: nil,
            title: placeholder,
            disabled: !context.environment.isEnabled
        )
        context.configure(box, showing: label, text: text, isSecure: true)
        return _RenderedNode(view: box, size: size)
    }
}

extension ProgressView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let isDark = context.environment.colorScheme == .dark
        let effectiveStyle: _ProgressViewStyleKind
        switch context.progressViewStyleKind {
        case .circular:
            effectiveStyle = .circular
        case .linear:
            effectiveStyle = .linear
        case .automatic:
            effectiveStyle = (value == nil) ? .circular : .linear
        }

        let labelNode: _RenderedNode? = labelView.map {
            var lblCtx = context.child("ProgressLabel")
            if !context.hasExplicitForegroundColor {
                lblCtx.foregroundColor = effectiveStyle == .circular
                    ? (isDark ? .secondaryLabel : .secondaryLabel)
                    : (isDark ? .white : .label)
            }
            return _renderAnyView($0, context: lblCtx)
        }

        if effectiveStyle == .circular {
            let spinnerSide: CGFloat = 20
            let (spinner, _) = context.reuseOrCreateView(
                for: context.structuralID.child("ProgressSpinner"),
                as: _LayoutView.self
            ) {
                let v = _LayoutView(frame: CGRect(origin: .zero, size: CGSize(width: spinnerSide, height: spinnerSide)))
                v.backgroundColor = .clear
                return v
            }
            context.describe(spinner) { node in
                var node = node
                (node.value, node.traits) = ("1", .updatesFrequently)
                return node
            }
            _setFrameIfChanged(spinner, to: CGRect(origin: .zero, size: CGSize(width: spinnerSide, height: spinnerSide)))

            let spokeCount = 8
            let spokeColor: UIColor = (context.hasExplicitTintColor || context.hasExplicitForegroundColor)
                ? context.tintColor
                : .secondaryLabel
            let center = CGPoint(x: spinnerSide / 2, y: spinnerSide / 2)
            let radius: CGFloat = 7.0
            let spokeW: CGFloat = 2.0
            let spokeH: CGFloat = 5.5
            var spokes: [UIView] = []
            for i in 0..<spokeCount {
                let angle = (CGFloat(i) / CGFloat(spokeCount)) * (.pi * 2) - (.pi / 2)
                let opacity = CGFloat(i + 1) / CGFloat(spokeCount)
                let (spoke, _) = context.reuseOrCreateView(
                    for: context.structuralID.child("ProgressSpoke_\(i)"),
                    as: _LayoutView.self
                ) {
                    let s = _LayoutView(frame: CGRect(x: 0, y: 0, width: spokeW, height: spokeH))
                    s.layer.cornerRadius = spokeW / 2
                    return s
                }
                spoke.backgroundColor = spokeColor.withAlphaComponent(0.2 + 0.8 * opacity)
                let cx = center.x + cos(angle) * radius
                let cy = center.y + sin(angle) * radius
                spoke.transform = .identity
                _setFrameIfChanged(spoke, to: CGRect(x: cx - spokeW / 2, y: cy - spokeH / 2, width: spokeW, height: spokeH))
                spoke.transform = CGAffineTransform(rotationAngle: angle + .pi / 2)
                spokes.append(spoke)
            }
            _reconcileSubviews(of: spinner, desired: spokes)

            guard let labelNode else {
                return _RenderedNode(view: spinner, size: CGSize(width: spinnerSide, height: spinnerSide))
            }

            let spacing: CGFloat = 6
            let w = max(spinnerSide, labelNode.size.width)
            let h = spinnerSide + spacing + labelNode.size.height
            let size = CGSize(width: w, height: h)
            let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
                let v = _LayoutView(frame: CGRect(origin: .zero, size: size))
                v.backgroundColor = .clear
                return v
            }
            if reused && (abs(container.bounds.size.width - w) > 1e-4 || abs(container.bounds.size.height - h) > 1e-4) {
                container.frame = CGRect(origin: container.frame.origin, size: size)
            }
            _setFrameIfChanged(spinner, to: CGRect(x: (w - spinnerSide) / 2, y: 0, width: spinnerSide, height: spinnerSide))
            _setFrameIfChanged(labelNode.view, to: CGRect(
                x: (w - labelNode.size.width) / 2,
                y: spinnerSide + spacing,
                width: labelNode.size.width,
                height: labelNode.size.height
            ))
            _reconcileSubviews(of: container, desired: [spinner, labelNode.view])
            return _RenderedNode(view: container, size: size)
        }

        // MARK: Linear ProgressView
        let w = context.proposedSize.width > 0 ? context.proposedSize.width : 160
        let trackH: CGFloat = 4
        let safeTotal = (total.isFinite && total > 0) ? total : 1.0
        let ratio: Double
        if let v = value {
            if v.isFinite {
                ratio = max(0.0, min(1.0, v / safeTotal))
            } else if v == .infinity {
                ratio = 1.0
            } else {
                ratio = 0.0
            }
        } else {
            ratio = 0.5
        }

        let (track, trackReused) = context.reuseOrCreateView(
            for: context.structuralID.child("ProgressTrack"),
            as: _LayoutView.self
        ) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: CGSize(width: w, height: trackH)))
            v.backgroundColor = .systemFill
            v.layer.cornerRadius = trackH / 2
            v.clipsToBounds = true
            return v
        }
        if !trackReused {
            track.layer.cornerRadius = trackH / 2
            track.clipsToBounds = true
        }
        track.backgroundColor = .systemFill
        _setFrameIfChanged(track, to: CGRect(origin: .zero, size: CGSize(width: w, height: trackH)))

        let fillW = max(0, min(w, w * CGFloat(ratio)))
        let fillRect = CGRect(x: 0, y: 0, width: fillW, height: trackH)
        let (fill, fillReused) = context.reuseOrCreateView(
            for: context.structuralID.child("ProgressFill"),
            as: _LayoutView.self
        ) {
            let v = _LayoutView(frame: fillRect)
            v.backgroundColor = context.tintColor
            v.layer.cornerRadius = trackH / 2
            return v
        }
        _setFrameIfChanged(fill, to: fillRect)
        fill.layer.cornerRadius = trackH / 2
        if !fillReused || fill.backgroundColor != context.tintColor {
            fill.backgroundColor = context.tintColor
        }
        context.describe(track) { node in
            var node = node
            (node.value, node.traits) = (_AccessibilityTree.percent(Double(ratio)), .updatesFrequently)
            return node
        }
        _reconcileSubviews(of: track, desired: [fill])

        guard let labelNode else {
            return _RenderedNode(view: track, size: CGSize(width: w, height: trackH), expandsWidth: true)
        }

        let spacing: CGFloat = 4
        let totalW = max(w, labelNode.size.width)
        let totalH = labelNode.size.height + spacing + trackH
        let size = CGSize(width: totalW, height: totalH)
        let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: size))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - totalW) > 1e-4 || abs(container.bounds.size.height - totalH) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: size)
        }
        _setFrameIfChanged(labelNode.view, to: CGRect(x: 0, y: 0, width: labelNode.size.width, height: labelNode.size.height))
        _setFrameIfChanged(track, to: CGRect(x: 0, y: labelNode.size.height + spacing, width: totalW, height: trackH))
        let adjustedFillRect = CGRect(x: 0, y: 0, width: max(0, min(totalW, totalW * CGFloat(ratio))), height: trackH)
        _setFrameIfChanged(fill, to: adjustedFillRect)
        _reconcileSubviews(of: container, desired: [labelNode.view, track])
        return _RenderedNode(view: container, size: size, expandsWidth: true)
    }
}

extension GeometryReader: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let size = CGSize(
            width: context.proposedSize.width > 0 ? context.proposedSize.width : UIScreen.main.bounds.width,
            height: context.proposedSize.height > 0 ? context.proposedSize.height : UIScreen.main.bounds.height
        )
        let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: size))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - size.width) > 1e-4 || abs(container.bounds.size.height - size.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: size)
        }
        let roomKey = context.structuralID.child("GeometryReader").pathKey
        let room = context.safeRegion.map { context.stateStore.safeAreaRoom[roomKey] ?? $0.insets } ?? context.safeAreaInsets
        let proxy = GeometryProxy(size: size, safeAreaInsets: room, view: container)
        let source = proxy._source
        let (nodeID, invalidateSubtree, invalidate) = (context.structuralID, context.onSubtreeInvalidate, context.onInvalidate)
        context.afterEachLayout(of: container) { _, _ in
            // The content was built from a position that this layout, or a scroll, has changed.
            guard source.hasMoved() else { return }
            if let invalidateSubtree { invalidateSubtree(nodeID) } else { invalidate() }
        }
        let coordView = context.anchorCoordinateView ?? container
        let child = _OpenPeachGeometryProxyContext.withCoordinateView(coordView) {
            _renderAnyView(context.observingContent { content(proxy) }, context: context.child("GeometryReader", proposedSize: size))
        }
        _setFrameIfChanged(child.view, to: CGRect(origin: .zero, size: child.size))
        _reconcileSubviews(of: container, desired: [child.view])
        if let region = context.safeRegion {
            region.pass.afterLayout(roomKey) {
                // Its content may use the insets, which depend on where it is.
                let actual = region.room(around: container)
                context.stateStore.safeAreaRoom[roomKey] = actual
                if !actual._isClose(to: room) { _ = self._renderNode(context: context) }
            }
        }
        var node = _RenderedNode(view: container, size: size, expandsWidth: true, expandsHeight: true)
        node.reRenderWithProposedWidth = { newWidth in
            var nextCtx = context
            nextCtx.proposedSize.width = newWidth
            return self._renderNode(context: nextCtx)
        }
        return node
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
        return _renderAnyView(_ModifierBody(modifier: modifier, content: placeholder), context: context.child("Mod"))
    }
}

extension _FrameModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        // Without a proposal the ideal length decides.
        let isFree = (width: !_isSpecified(context.proposedSize.width), height: !_isSpecified(context.proposedSize.height))
        let width = self.width ?? (isFree.width ? idealWidth.map { min(max($0, minWidth ?? 0), maxWidth ?? .infinity) } : nil)
        let height = self.height ?? (isFree.height ? idealHeight.map { min(max($0, minHeight ?? 0), maxHeight ?? .infinity) } : nil)
        var childProposal = context.proposedSize
        if let width { childProposal.width = width }
        else if let maxWidth, maxWidth.isFinite { childProposal.width = min(childProposal.width, maxWidth) }
        if let height { childProposal.height = height }
        else if let maxHeight, maxHeight.isFinite { childProposal.height = min(childProposal.height, maxHeight) }

        let childCtx = context.child("frame", proposedSize: childProposal)
        let child = _renderAnyView(content, context: childCtx)

        var finalW = width ?? child.size.width
        let offeredW = _isSpecified(context.proposedSize.width) ? context.proposedSize.width : nil
        if width == nil, let minWidth, let maxWidth, let offeredW {
            finalW = min(max(offeredW, minWidth), maxWidth)
        } else {
            if let minWidth { finalW = max(finalW, minWidth) }
            if let maxWidth {
                // A maximum alone also makes the frame as wide as it is offered, up to that maximum.
                finalW = min(max(finalW, offeredW ?? 0), maxWidth)
            }
        }

        var finalH = height ?? child.size.height
        let offeredH = _isSpecified(context.proposedSize.height) ? context.proposedSize.height : nil
        if height == nil, let minHeight, let maxHeight, let offeredH {
            finalH = min(max(offeredH, minHeight), maxHeight)
        } else {
            if let minHeight { finalH = max(finalH, minHeight) }
            if let maxHeight {
                finalH = min(max(finalH, offeredH ?? 0), maxHeight)
            }
        }

        let finalSize = CGSize(width: finalW, height: finalH)
        let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: finalSize))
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
        // A frame at its maximum has nothing left to grow into.
        let isBelowMaximum = maxWidth.map { finalW < $0 } ?? child.expandsWidth
        let expandsW = self.width == nil && isBelowMaximum
        let expandsH = self.height == nil && (maxHeight.map { finalH < $0 } ?? child.expandsHeight)
        var node = _RenderedNode(view: container, size: finalSize, expandsWidth: expandsW, expandsHeight: expandsH)
        node.hasRigidWidth = self.width != nil || (minWidth == nil && maxWidth == nil && child.hasRigidWidth)
        node.layoutPriority = child.layoutPriority
        node.layoutValues = child.layoutValues
        node.viewSpacing = child.viewSpacing
        node.yieldsWidth = self.width == nil && (maxWidth != nil || child.yieldsWidth)
        node.yieldsHeight = self.height == nil && (maxHeight != nil || child.yieldsHeight)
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
        let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: finalSize))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - finalSize.width) > 1e-4 || abs(container.bounds.size.height - finalSize.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: finalSize)
        }
        _setFrameIfChanged(child.view, to: CGRect(origin: CGPoint(x: insets.leading, y: insets.top), size: child.size))
        _reconcileSubviews(of: container, desired: [child.view])
        var node = _RenderedNode(view: container, size: finalSize, expandsWidth: child.expandsWidth, expandsHeight: child.expandsHeight)
        node._yield(like: child)
        node.hasRigidWidth = child.hasRigidWidth
        node.layoutPriority = child.layoutPriority
        node.layoutValues = child.layoutValues
        node.viewSpacing = child.viewSpacing
        return node
    }
}

extension _BackgroundModifierView: _OpenPeachMultiChildRenderable, _OpenPeachPrimitiveRenderable {
    @MainActor private func contentContext(_ context: _OpenPeachRenderContext) -> _OpenPeachRenderContext {
        var childCtx = context.child("bgContent")
        childCtx.backgroundSafeAreaBleed = EdgeInsets()
        return childCtx
    }

    /// A background of several views goes behind each of them, which the container still lays out itself.
    @MainActor func _renderChildren(context: _OpenPeachRenderContext) -> [_RenderedNode] {
        let children = _flattenNodes(content, context: contentContext(context))
        if children.count == 1 { return [behind(children[0], context: context)] }
        return children.enumerated().map { behind($1, context: context.child("bg\($0)")) }
    }

    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        behind(_renderAnyView(content, context: contentContext(context)), context: context)
    }

    @MainActor private func behind(_ child: _RenderedNode, context: _OpenPeachRenderContext) -> _RenderedNode {
        if child.contentView is UIScrollView && child.contentView.backgroundColor == nil {
            child.contentView.backgroundColor = .clear
        }
        let bleed = context.backgroundSafeAreaBleed
        let bleedProposed = CGSize(
            width: child.size.width + bleed.leading + bleed.trailing,
            height: child.size.height + bleed.top + bleed.bottom
        )
        var bgCtx = context.child("bg", proposedSize: bleedProposed)
        bgCtx.backgroundSafeAreaBleed = EdgeInsets()
        let bg: _RenderedNode
        if let region = context.safeRegion, !ignoredEdges.isEmpty {
            bg = bgCtx.renderGrowing(.all, ignoredEdges, in: region, name: "room") { grown, _ in
                _renderAnyView(_background, context: grown)
            }
        } else {
            bg = _renderAnyView(_background, context: bgCtx)
        }
        let (container, reused) = context.reuseOrCreateView(as: _LayeredView.self) {
            let v = _LayeredView(frame: CGRect(origin: .zero, size: child.size))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - child.size.width) > 1e-4 || abs(container.bounds.size.height - child.size.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: child.size)
        }
        let bgSize = CGSize(
            width: bg.expandsWidth ? bleedProposed.width : bg.size.width,
            height: bg.expandsHeight ? bleedProposed.height : bg.size.height
        )
        let baseOrigin = _alignedOrigin(childSize: bgSize, containerSize: bleedProposed, alignment: alignment)
        let bgOrigin = CGPoint(x: baseOrigin.x - bleed.leading, y: baseOrigin.y - bleed.top)
        _setFrameIfChanged(bg.view, to: CGRect(origin: bgOrigin, size: bgSize))
        bg.view.layoutIfNeeded()
        _setFrameIfChanged(child.view, to: CGRect(origin: .zero, size: child.size))
        _reconcileSubviews(of: container, desired: [bg.view, child.view])
        if child.contentView is UIScrollView {
            func firstOpaqueBg(_ view: UIView) -> UIColor? {
                if let col = view.backgroundColor, col != .clear { return col }
                if view.subviews.count == 1 { return firstOpaqueBg(view.subviews[0]) }
                return nil
            }
            if let bgCol = firstOpaqueBg(bg.view) {
                context.navigationSink?.contentBackgroundColor = bgCol
            }
        }
        var node = _RenderedNode(view: container, size: child.size, expandsWidth: child.expandsWidth, expandsHeight: child.expandsHeight)
        node._yield(like: child)
        node.hasRigidWidth = child.hasRigidWidth
        node.layoutPriority = child.layoutPriority
        node.layoutValues = child.layoutValues
        node.viewSpacing = child.viewSpacing
        if child.contentView is UIScrollView { node.roomFillingView = child.contentView }
        return node
    }
}

extension _OverlayModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("ovContent"))
        let ov = _renderAnyView(overlay, context: context.child("ov", proposedSize: child.size))
        let (container, reused) = context.reuseOrCreateView(as: _LayeredView.self) {
            let v = _LayeredView(frame: CGRect(origin: .zero, size: child.size))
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
        node._yield(like: child)
        node.hasRigidWidth = child.hasRigidWidth
        node.layoutPriority = child.layoutPriority
        node.layoutValues = child.layoutValues
        node.viewSpacing = child.viewSpacing
        return node
    }
}

@MainActor
internal func _attachBiDiLocaleSemantics(
    to layer: CALayer,
    layoutDirection: LayoutDirection?,
    localeIdentifier: String?
) {
    guard layoutDirection != nil || (localeIdentifier != nil && !localeIdentifier!.isEmpty) else { return }
    var sem = layer.semantics ?? OPCommitSemantics(role: OPCommitRole.none)
    var baseTarget = ""
    var existingDir: String? = nil
    var existingLoc: String? = nil
    if let existing = sem.actionTarget {
        if let idx = existing.firstIndex(of: "\u{001F}") {
            baseTarget = String(existing[..<idx])
            let metaPart = String(existing[existing.index(after: idx)...])
            for token in metaPart.split(separator: ";") {
                if token.hasPrefix("dir=") {
                    existingDir = String(token.dropFirst(4))
                } else if token.hasPrefix("loc=") {
                    existingLoc = String(token.dropFirst(4))
                }
            }
        } else {
            baseTarget = existing
        }
    }
    let resolvedDir = layoutDirection.map { $0 == .rightToLeft ? "rtl" : "ltr" } ?? existingDir
    let resolvedLoc = (localeIdentifier != nil && !localeIdentifier!.isEmpty) ? localeIdentifier : existingLoc
    var parts: [String] = []
    if let d = resolvedDir { parts.append("dir=\(d)") }
    if let l = resolvedLoc { parts.append("loc=\(l)") }
    guard !parts.isEmpty else { return }
    sem.actionTarget = baseTarget + "\u{001F}\(parts.joined(separator: ";"))"
    layer.semantics = sem
}

public struct _OpenPeachLayerSemanticsModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let role: UInt32
    public let textValue: String?
    public let title: String?
    public let actionTarget: String?

    public init(
        content: Content,
        role: UInt32 = OPCommitRole.none,
        textValue: String? = nil,
        title: String? = nil,
        actionTarget: String? = nil
    ) {
        self.content = content
        self.role = role
        self.textValue = textValue
        self.title = title
        self.actionTarget = actionTarget
    }

    public var body: Never { fatalError("_OpenPeachLayerSemanticsModifierView is a primitive view") }
}

public extension View {
    /// Attaches OpenPeach commit semantics directly to the view's backing `CALayer`.
    func _openpeachLayerSemantics(
        role: UInt32 = 0,
        textValue: String? = nil,
        title: String? = nil,
        actionTarget: String? = nil
    ) -> _OpenPeachLayerSemanticsModifierView<Self> {
        _OpenPeachLayerSemanticsModifierView(
            content: self,
            role: role,
            textValue: textValue,
            title: title,
            actionTarget: actionTarget
        )
    }
}

extension _OpenPeachLayerSemanticsModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let node = _renderAnyView(content, context: context.child("layerSemantics"))
        node.view.layer.semantics = OPCommitSemantics(
            role: role,
            textValue: textValue,
            title: title,
            actionTarget: actionTarget
        )
        return node
    }
}

extension _ContextModifierView: _OpenPeachMultiChildRenderable, _OpenPeachPrimitiveRenderable {
    /// A modifier on a group applies to each child, which the container still lays out itself.
    @MainActor func _renderChildren(context: _OpenPeachRenderContext) -> [_RenderedNode] {
        var next = context
        mutateContext(&next)
        let children = _flattenNodes(content, context: next)
        if let first = children.first { recordScrollTarget(first, context: context) }
        let dirChanged = next.environment.layoutDirection != context.environment.layoutDirection
        let locChanged = next.environment.locale.identifier != context.environment.locale.identifier
        if dirChanged || locChanged {
            for child in children {
                _attachBiDiLocaleSemantics(
                    to: child.view.layer,
                    layoutDirection: dirChanged ? next.environment.layoutDirection : nil,
                    localeIdentifier: locChanged ? next.environment.locale.identifier : nil
                )
            }
        }
        return children
    }

    @MainActor private func recordScrollTarget(_ node: _RenderedNode, context: _OpenPeachRenderContext) {
        if let scrollID { context.scrollTargets?.record(node.view, for: scrollID) }
    }

    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var next = context
        mutateContext(&next)
        let node = _renderAnyView(content, context: next)
        recordScrollTarget(node, context: context)
        let dirChanged = next.environment.layoutDirection != context.environment.layoutDirection
        let locChanged = next.environment.locale.identifier != context.environment.locale.identifier
        if dirChanged || locChanged {
            _attachBiDiLocaleSemantics(
                to: node.view.layer,
                layoutDirection: dirChanged ? next.environment.layoutDirection : nil,
                localeIdentifier: locChanged ? next.environment.locale.identifier : nil
            )
        }
        return node
    }
}

extension _TaggedView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var node = _renderAnyView(content, context: context.child("tag"))
        node.tagValue = AnyHashable(tagValue)
        return node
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
            let nextAffine = base.concatenating(transformEffect(child.size))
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
        return _renderAnyView(context.observingContent { content(tlContext) }, context: context.child("timeline"))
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

        let (view, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: size))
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
        UITraitCollection(traitsFrom: [.current, context.colorTraits]).performAsCurrent { renderer(&ctx, size) }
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

extension _MaterialBackgroundView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let size = CGSize(
            width: context.proposedSize.width > 0 ? context.proposedSize.width : 0,
            height: context.proposedSize.height > 0 ? context.proposedSize.height : 0
        )
        let (v, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let view = _LayoutView(frame: CGRect(origin: .zero, size: size))
            view.backgroundColor = .clear
            return view
        }
        if reused && (abs(v.bounds.size.width - size.width) > 1e-4 || abs(v.bounds.size.height - size.height) > 1e-4) {
            v.frame = CGRect(origin: v.frame.origin, size: size)
        }
        let sigma = material.backdropBlurSigma
        if abs(v.layer.backdropBlurSigma - sigma) > 1e-6 {
            v.layer.backdropBlurSigma = sigma
        }
        let tint = material.backdropTintColor.cgColor
        if v.layer.backdropTint != tint {
            v.layer.backdropTint = tint
        }
        let spec = material.glassSpecularOpacity
        if abs(v.layer.glassSpecularOpacity - spec) > 1e-6 {
            v.layer.glassSpecularOpacity = spec
        }
        return _RenderedNode(view: v, size: size, expandsWidth: true, expandsHeight: true)
    }
}

extension _GlassEffectModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var childCtx = context.child("glassContent")
        if glass.variant != .identity {
            childCtx.isInGlassEffect = true
        }
        let child = _renderAnyView(content, context: childCtx)
        if glass.variant == .identity {
            return child
        }
        let (container, reused) = context.reuseOrCreateView(as: _LayoutView.self) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: child.size))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - child.size.width) > 1e-4 || abs(container.bounds.size.height - child.size.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: child.size)
        }
        glass._apply(to: container.layer, colorScheme: context.environment.colorScheme)
        _applyBackdropShape(shape, to: container, size: child.size)
        _setFrameIfChanged(child.view, to: CGRect(origin: .zero, size: child.size))
        _reconcileSubviews(of: container, desired: [child.view])
        var node = _RenderedNode(
            view: container,
            size: child.size,
            expandsWidth: child.expandsWidth,
            expandsHeight: child.expandsHeight
        )
        node.hasRigidWidth = child.hasRigidWidth
        node.layoutPriority = child.layoutPriority
        node.layoutValues = child.layoutValues
        node.viewSpacing = child.viewSpacing
        return node
    }
}

extension _TapGestureModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("tapGesture"))
        let requiredTaps = max(1, count)
        let (wrapper, reused) = context.reuseOrCreateView(as: _OpenPeachInteractiveView.self) {
            let v = _OpenPeachInteractiveView(frame: CGRect(origin: .zero, size: child.size))
            v.backgroundColor = .clear
            let tap = UITapGestureRecognizer { [weak v] tap in
                v?.tapLocation = tap.location(in: v)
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
        if let located {
            wrapper.onTapAction = { [weak wrapper] in
                guard let wrapper else { return }
                located(wrapper.tapLocation, wrapper)
            }
        } else {
            wrapper.onTapAction = action
        }
        return child._wrapped(in: wrapper)
    }
}

/// Continuous recognizer behind SwiftUI's `DragGesture`: with `minimumDistance == 0` it begins on
/// touch-down, which is how SwiftUI code observes press-and-hold.
@MainActor
internal final class _OpenPeachDragGestureRecognizer: UIGestureRecognizer {
    var drag = _ResolvedDragGesture(minimumDistance: 10)
    private var startLocation: CGPoint = .zero
    private var lastLocation: CGPoint = .zero
    private var lastTimestamp: TimeInterval = 0
    private var velocity: CGSize = .zero

    private func runResets() {
        drag.onReset.forEach { $0() }
    }

    private func value() -> DragGesture.Value {
        let place: (CGPoint) -> CGPoint = { [drag, view] point in
            view.map { drag.coordinateSpace._convert(point, from: $0) } ?? point
        }
        let translation = CGSize(width: lastLocation.x - startLocation.x, height: lastLocation.y - startLocation.y)
        // UIKit's normal deceleration rate (0.998/ms) projects a flick by velocity * 0.998 / (1 - 0.998) / 1000.
        let projection: CGFloat = 0.499
        let projected = CGSize(width: velocity.width * projection, height: velocity.height * projection)
        return DragGesture.Value(
            location: place(lastLocation),
            startLocation: place(startLocation),
            translation: translation,
            velocity: velocity,
            predictedEndLocation: place(
                CGPoint(x: lastLocation.x + projected.width, y: lastLocation.y + projected.height)
            ),
            predictedEndTranslation: CGSize(
                width: translation.width + projected.width,
                height: translation.height + projected.height
            )
        )
    }

    private func beginIfPastMinimumDistance() {
        let distance = hypot(lastLocation.x - startLocation.x, lastLocation.y - startLocation.y)
        guard distance >= drag.minimumDistance else { return }
        state = .began
        drag.onChanged.forEach { $0(value()) }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard state == .possible, numberOfTouches == 1 else { return }
        startLocation = location(in: view)
        lastLocation = startLocation
        lastTimestamp = event.timestamp
        velocity = .zero
        beginIfPastMinimumDistance()
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        let next = location(in: view)
        let dt = event.timestamp - lastTimestamp
        if dt > 0 {
            velocity = CGSize(width: (next.x - lastLocation.x) / dt, height: (next.y - lastLocation.y) / dt)
        }
        lastLocation = next
        lastTimestamp = event.timestamp
        if state == .possible {
            beginIfPastMinimumDistance()
        } else {
            state = .changed
            drag.onChanged.forEach { $0(value()) }
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        guard numberOfTouches == touches.count else { return }
        guard state == .began || state == .changed else {
            state = .failed
            return
        }
        lastLocation = location(in: view)
        state = .ended
        drag.onEnded.forEach { $0(value()) }
        runResets()
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        let wasRunning = state != .possible
        state = wasRunning ? .cancelled : .failed
        if wasRunning { runResets() }
    }
}

extension _DragGestureModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        guard let drag else { return _renderAnyView(content, context: context) }
        let child = _renderAnyView(content, context: context.child("dragGesture"))
        let (wrapper, _) = context.reuseOrCreateView(as: _OpenPeachInteractiveView.self) {
            let v = _OpenPeachInteractiveView(frame: CGRect(origin: .zero, size: child.size))
            v.backgroundColor = .clear
            v.addGestureRecognizer(_OpenPeachDragGestureRecognizer())
            return v
        }
        _setFrameIfChanged(wrapper, to: CGRect(origin: wrapper.frame.origin, size: child.size))
        for case let recognizer as _OpenPeachDragGestureRecognizer in wrapper.gestureRecognizers ?? [] {
            recognizer.drag = drag
        }
        _setFrameIfChanged(child.view, to: CGRect(origin: .zero, size: child.size))
        _reconcileSubviews(of: wrapper, desired: [child.view])
        var node = child
        node.view = wrapper
        node.reRenderWithProposedWidth = nil
        return node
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

extension _ToolbarVisibilityModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        if bars.isEmpty || bars.contains(.navigationBar) || bars.contains(.automatic) {
            context.navigationSink?.hidesNavigationBar = visibility == .hidden
        }
        return _renderAnyView(content, context: context.child("toolbarVisibility"))
    }
}

extension _ToolbarModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        context.navigationSink?.setToolbarItems(items, for: context.structuralPath)
        return _renderAnyView(content, context: context)
    }
}

@MainActor
private func _renderPresentedSheetLayer<SheetContent: View>(
    in size: CGSize,
    context: _OpenPeachRenderContext,
    dismissAction: @escaping @MainActor () -> Void,
    sheetContent: () -> SheetContent
) -> UIView {
    let dismiss = DismissAction {
        dismissAction()
    }
    // The sheet's content declares its detents and grabber through preferences, so render it once at
    // full height to read them, then again at the resting height when that is shorter.
    func renderSheet(height: CGFloat) -> (node: _RenderedNode, preferences: _PreferenceRenderSink) {
        var sheetCtx = context.child("sheet", proposedSize: CGSize(width: size.width, height: height))
        sheetCtx.isInPresentedSheet = true
        sheetCtx.interfaceLevel = .elevated
        sheetCtx.enterSheet(floating: false, inset: 0)
        sheetCtx.environment.dismiss = dismiss
        let preferences = _PreferenceRenderSink()
        sheetCtx.preferenceSink = preferences
        return (sheetCtx.renderInSafeArea(sheetCtx.observingContent(sheetContent)), preferences)
    }
    // A large sheet starts at the top of the safe area and has none at its own top: 47 of 844 points on an iPhone 12 Pro and
    // 62 of 874 on an iPhone 17 Pro, in iOS 27.2 simulators.
    let sheetTop = UIScreen.main.safeAreaInsets.top
    let savedPresenterCount = context.sheetPresentationSink?.presenters.count
    var (sheetNode, preferences) = renderSheet(height: size.height - sheetTop)
    let detents = preferences.value(for: _PresentationDetentsKey.self) ?? [.large]
    let rawSheetHeight = detents
        .map { $0._resolvedHeight(in: size.height) }
        .min() ?? size.height
    let coversScreen = rawSheetHeight >= size.height - 0.5
    let sheetInset: CGFloat = coversScreen ? 0 : 8
    let sheetWidth = max(0, size.width - sheetInset * 2)
    // iOS 26/27.2 floating medium sheet adds +14pt above half-viewport and floats 8pt off the edges.
    let sheetHeight: CGFloat = coversScreen
        ? size.height - sheetTop
        : min(size.height - sheetInset * 2, rawSheetHeight + 14)
    let sheetScale: CGFloat = (!coversScreen && size.width > 0) ? (sheetWidth / size.width) : 1.0
    if !coversScreen {
        if let savedPresenterCount, let sink = context.sheetPresentationSink, sink.presenters.count > savedPresenterCount {
            sink.removePresenters(from: savedPresenterCount)
        }
        let unscaledH = sheetScale > 0 ? (sheetHeight / sheetScale) : sheetHeight
        var sheetCtx = context.child("sheet", proposedSize: CGSize(width: size.width, height: unscaledH))
        sheetCtx.isInPresentedSheet = true
        sheetCtx.interfaceLevel = .elevated
        sheetCtx.enterSheet(floating: true, inset: sheetInset)
        sheetCtx.environment.dismiss = dismiss
        let prefs2 = _PreferenceRenderSink()
        sheetCtx.preferenceSink = prefs2
        (sheetNode, preferences) = (sheetCtx.renderInSafeArea(sheetCtx.observingContent(sheetContent)), prefs2)
    }
    let sheetFrame = CGRect(
        x: sheetInset,
        y: size.height - sheetInset - sheetHeight,
        width: sheetWidth,
        height: sheetHeight
    )

    let isDarkSheet = context.environment.colorScheme == .dark
    // The top edge of a large sheet follows a corner of 38 points in iOS 27.2 simulators of an iPhone 12 Pro and a 17 Pro.
    let sheetTopCornerRadius: CGFloat = coversScreen ? 38 : 34
    let sheetBottomCornerRadius: CGFloat = coversScreen ? 0 : 52
    let sheetCorners: CACornerMask = coversScreen
        ? [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        : [.layerMinXMaxYCorner, .layerMaxXMaxYCorner]
    let (sheetWrapper, _) = context.reuseOrCreateView(
        for: context.structuralID.child("sheetWrapper"),
        as: _ElevatedView.self
    ) {
        let v = _ElevatedView(frame: coversScreen ? sheetFrame : CGRect(origin: .zero, size: sheetFrame.size))
        v.backgroundColor = coversScreen ? .systemBackground : .clear
        v.layer.cornerRadius = coversScreen ? sheetTopCornerRadius : sheetBottomCornerRadius
        v.layer.cornerCurve = .continuous
        v.layer.maskedCorners = sheetCorners
        v.clipsToBounds = true
        return v
    }
    sheetWrapper.backgroundColor = coversScreen ? .systemBackground : .clear
    sheetWrapper.layer.cornerRadius = coversScreen ? sheetTopCornerRadius : sheetBottomCornerRadius
    sheetWrapper.layer.cornerCurve = .continuous
    sheetWrapper.layer.maskedCorners = sheetCorners
    if !coversScreen {
        Glass._applySheet(to: sheetWrapper.layer, colorScheme: isDarkSheet ? .dark : .light)
    } else {
        Glass.identity._apply(to: sheetWrapper.layer, colorScheme: isDarkSheet ? .dark : .light)
    }
    _setFrameIfChanged(sheetWrapper, to: coversScreen ? sheetFrame : CGRect(origin: .zero, size: sheetFrame.size))
    if !coversScreen && abs(sheetScale - 1.0) > 1e-4 {
        sheetNode.view.transform = .identity
        _setFrameIfChanged(sheetNode.view, to: CGRect(origin: .zero, size: sheetNode.size))
        sheetNode.view.center = CGPoint(
            x: sheetNode.size.width * sheetScale * 0.5,
            y: sheetNode.size.height * sheetScale * 0.5
        )
        sheetNode.view.transform = CGAffineTransform(scaleX: sheetScale, y: sheetScale)
    } else {
        sheetNode.view.transform = .identity
        _setFrameIfChanged(sheetNode.view, to: CGRect(origin: .zero, size: sheetNode.size))
    }

    var sheetSubviews: [UIView] = [sheetNode.view]
    let indicator = preferences.value(for: _PresentationDragIndicatorKey.self) ?? .automatic
    if indicator == .visible || (indicator == .automatic && detents.count > 1) {
        let (grabber, _) = context.reuseOrCreateView(
            for: context.structuralID.child("sheetGrabber"),
            as: _LayoutView.self
        ) {
            let v = _LayoutView(frame: .zero)
            v.layer.cornerRadius = 2.0
            return v
        }
        // Takes a sheet over a black screen from 32 to 102, and one over a white screen from 231 to 170, as in an
        // iOS 27.2 simulator.
        grabber.backgroundColor = isDarkSheet ? UIColor(white: 1, alpha: 0.314) : UIColor(white: 0, alpha: 0.264)
        _setFrameIfChanged(grabber, to: CGRect(x: (sheetWidth - 57) / 2, y: 5.67, width: 57, height: 4))
        sheetSubviews.append(grabber)
    }
    _reconcileSubviews(of: sheetWrapper, desired: sheetSubviews)
    let mayDismiss = !(preferences.value(for: _InteractiveDismissDisabledKey.self) ?? false)
    // Like UIKit's sheet presentation, dim what is behind and dismiss on a tap outside the sheet. The
    // dimming is the sheet's sibling, so taps inside the sheet never reach its recognizer.
    func dimmed(under sheet: [UIView]) -> UIView {
        let (dimming, _) = context.reuseOrCreateView(
            for: context.structuralID.child("sheetDimming"),
            as: _OpenPeachInteractiveView.self
        ) {
            let v = _OpenPeachInteractiveView(frame: .zero)
            v.addGestureRecognizer(UITapGestureRecognizer { [weak v] _ in v?.triggerTap() })
            return v
        }
        dimming.backgroundColor = _presentationDimming(isDark: context.environment.colorScheme == .dark)
        dimming.onTapAction = { if mayDismiss { dismiss() } }
        _setFrameIfChanged(dimming, to: CGRect(origin: .zero, size: size))
        let (layer, _) = context.reuseOrCreateView(
            for: context.structuralID.child("sheetLayer"),
            as: _LayoutView.self
        ) {
            _LayoutView(frame: .zero)
        }
        _setFrameIfChanged(layer, to: CGRect(origin: .zero, size: size))
        _reconcileSubviews(of: layer, desired: [dimming] + sheet)
        return layer
    }
    guard !coversScreen else {
        _SheetPan.install(on: sheetWrapper).update(
            moving: [sheetWrapper], height: sheetHeight, isDismissable: mayDismiss, dismiss: { dismiss() })
        return dimmed(under: [sheetWrapper])
    }

    let (sheetTopClip, _) = context.reuseOrCreateView(
        for: context.structuralID.child("sheetTopClip"),
        as: _LayoutView.self
    ) {
        let v = _LayoutView(frame: CGRect(origin: .zero, size: sheetFrame.size))
        v.backgroundColor = .clear
        v.layer.cornerRadius = sheetTopCornerRadius
        v.layer.cornerCurve = .continuous
        v.layer.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        v.clipsToBounds = true
        return v
    }
    sheetTopClip.backgroundColor = .clear
    sheetTopClip.layer.cornerRadius = sheetTopCornerRadius
    sheetTopClip.layer.cornerCurve = .continuous
    sheetTopClip.layer.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
    sheetTopClip.clipsToBounds = true
    _setFrameIfChanged(sheetTopClip, to: sheetFrame)
    _reconcileSubviews(of: sheetTopClip, desired: [sheetWrapper])

    let shadowMargin: CGFloat = 10
    let halfH = sheetFrame.height * 0.5
    let topClipRect = CGRect(
        x: sheetFrame.minX - shadowMargin,
        y: sheetFrame.minY - shadowMargin,
        width: sheetFrame.width + shadowMargin * 2,
        height: halfH + shadowMargin
    )
    let botClipRect = CGRect(
        x: sheetFrame.minX - shadowMargin,
        y: sheetFrame.minY + halfH,
        width: sheetFrame.width + shadowMargin * 2,
        height: sheetFrame.height - halfH + shadowMargin
    )
    let (sheetTopShadow, _) = context.reuseOrCreateView(
        for: context.structuralID.child("sheetTopShadow"),
        as: _LayoutView.self
    ) {
        let v = _LayoutView(frame: CGRect(x: shadowMargin, y: shadowMargin, width: sheetFrame.width, height: sheetFrame.height))
        v.backgroundColor = .clear
        v.clipsToBounds = false
        v.layer.cornerCurve = .continuous
        v.layer.shadowColor = UIColor.black.cgColor
        v.layer.shadowOffset = .zero
        return v
    }
    sheetTopShadow.backgroundColor = .clear
    sheetTopShadow.clipsToBounds = false
    sheetTopShadow.layer.cornerRadius = sheetTopCornerRadius
    sheetTopShadow.layer.cornerCurve = .continuous
    sheetTopShadow.layer.shadowColor = UIColor.black.cgColor
    sheetTopShadow.layer.shadowOpacity = 0.65
    sheetTopShadow.layer.shadowRadius = 0.60
    sheetTopShadow.layer.shadowOffset = .zero
    _setFrameIfChanged(sheetTopShadow, to: CGRect(x: shadowMargin, y: shadowMargin, width: sheetFrame.width, height: sheetFrame.height))

    let (sheetTopShadowClip, _) = context.reuseOrCreateView(
        for: context.structuralID.child("sheetTopShadowClip"),
        as: _LayoutView.self
    ) {
        let v = _LayoutView(frame: topClipRect)
        v.backgroundColor = .clear
        v.clipsToBounds = true
        return v
    }
    sheetTopShadowClip.backgroundColor = .clear
    sheetTopShadowClip.clipsToBounds = true
    _setFrameIfChanged(sheetTopShadowClip, to: topClipRect)
    _reconcileSubviews(of: sheetTopShadowClip, desired: [sheetTopShadow])

    let (sheetBotShadow, _) = context.reuseOrCreateView(
        for: context.structuralID.child("sheetBotShadow"),
        as: _LayoutView.self
    ) {
        let v = _LayoutView(frame: CGRect(x: shadowMargin, y: -halfH, width: sheetFrame.width, height: sheetFrame.height))
        v.backgroundColor = .clear
        v.clipsToBounds = false
        v.layer.cornerCurve = .continuous
        v.layer.shadowColor = UIColor.black.cgColor
        v.layer.shadowOffset = .zero
        return v
    }
    sheetBotShadow.backgroundColor = .clear
    sheetBotShadow.clipsToBounds = false
    sheetBotShadow.layer.cornerRadius = sheetBottomCornerRadius
    sheetBotShadow.layer.cornerCurve = .continuous
    sheetBotShadow.layer.shadowColor = UIColor.black.cgColor
    sheetBotShadow.layer.shadowOpacity = 0.65
    sheetBotShadow.layer.shadowRadius = 0.60
    sheetBotShadow.layer.shadowOffset = .zero
    _setFrameIfChanged(sheetBotShadow, to: CGRect(x: shadowMargin, y: -halfH, width: sheetFrame.width, height: sheetFrame.height))

    let (sheetBotShadowClip, _) = context.reuseOrCreateView(
        for: context.structuralID.child("sheetBotShadowClip"),
        as: _LayoutView.self
    ) {
        let v = _LayoutView(frame: botClipRect)
        v.backgroundColor = .clear
        v.clipsToBounds = true
        return v
    }
    sheetBotShadowClip.backgroundColor = .clear
    sheetBotShadowClip.clipsToBounds = true
    _setFrameIfChanged(sheetBotShadowClip, to: botClipRect)
    _reconcileSubviews(of: sheetBotShadowClip, desired: [sheetBotShadow])
    _SheetPan.install(on: sheetTopClip).update(
        moving: [sheetTopClip, sheetTopShadowClip, sheetBotShadowClip], height: sheetHeight,
        isDismissable: mayDismiss, dismiss: { dismiss() })

    return dimmed(under: [sheetTopShadowClip, sheetBotShadowClip, sheetTopClip])
}

extension _SheetModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let base = _renderAnyView(content, context: context.child("sheetBase"))
        guard isPresented.wrappedValue else { return base }
        let binding = isPresented
        let onDismissCb = onDismiss
        let contentBuilder = sheetContent
        let renderLayer: @MainActor (CGSize) -> UIView = { screenSize in
            _renderPresentedSheetLayer(
                in: screenSize,
                context: context,
                dismissAction: {
                    binding.wrappedValue = false
                    onDismissCb?()
                },
                sheetContent: contentBuilder
            )
        }
        if let sink = context.sheetPresentationSink {
            sink.present(for: context.structuralPath, renderLayer)
            return base
        }
        let (container, _) = context.reuseOrCreateView(as: _LayoutView.self) {
            _LayoutView(frame: CGRect(origin: .zero, size: base.size))
        }
        _setFrameIfChanged(container, to: CGRect(origin: container.frame.origin, size: base.size))
        _setFrameIfChanged(base.view, to: CGRect(origin: .zero, size: base.size))
        _reconcileSubviews(of: container, desired: [base.view, renderLayer(base.size)])
        return _RenderedNode(view: container, size: base.size)
    }
}

extension _ItemSheetModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let base = _renderAnyView(content, context: context.child("itemSheetBase"))
        guard let currentItem = item.wrappedValue else { return base }
        let binding = item
        let onDismissCb = onDismiss
        let contentBuilder = sheetContent
        let renderLayer: @MainActor (CGSize) -> UIView = { screenSize in
            _renderPresentedSheetLayer(
                in: screenSize,
                context: context,
                dismissAction: {
                    binding.wrappedValue = nil
                    onDismissCb?()
                },
                sheetContent: { contentBuilder(currentItem) }
            )
        }
        if let sink = context.sheetPresentationSink {
            sink.present(for: context.structuralPath, renderLayer)
            return base
        }
        let (container, _) = context.reuseOrCreateView(as: _LayoutView.self) {
            _LayoutView(frame: CGRect(origin: .zero, size: base.size))
        }
        _setFrameIfChanged(container, to: CGRect(origin: container.frame.origin, size: base.size))
        _setFrameIfChanged(base.view, to: CGRect(origin: .zero, size: base.size))
        _reconcileSubviews(of: container, desired: [base.view, renderLayer(base.size)])
        return _RenderedNode(view: container, size: base.size)
    }
}

@MainActor
private func _renderFullScreenCoverLayer<CoverContent: View>(
    in size: CGSize,
    context: _OpenPeachRenderContext,
    dismissAction: @escaping @MainActor () -> Void,
    coverContent: () -> CoverContent
) -> UIView {
    let dismiss = DismissAction { dismissAction() }
    var coverCtx = context.child("fullScreenCover", proposedSize: size)
    coverCtx.interfaceLevel = .base
    coverCtx.environment.dismiss = dismiss
    let coverNode = _renderAnyView(coverContent(), context: coverCtx)
    let (wrapper, _) = context.reuseOrCreateView(
        for: context.structuralID.child("fullScreenCoverWrapper"),
        as: _LayoutView.self
    ) {
        let v = _LayoutView(frame: CGRect(origin: .zero, size: size))
        v.backgroundColor = .systemBackground
        v.layer.cornerRadius = 0
        v.clipsToBounds = true
        return v
    }
    _setFrameIfChanged(wrapper, to: CGRect(origin: .zero, size: size))
    let origin = _alignedOrigin(childSize: coverNode.size, containerSize: size, alignment: .center)
    _setFrameIfChanged(coverNode.view, to: CGRect(origin: origin, size: coverNode.size))
    _reconcileSubviews(of: wrapper, desired: [coverNode.view])
    return wrapper
}

extension _FullScreenCoverModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let base = _renderAnyView(content, context: context.child("coverBase"))
        guard isPresented.wrappedValue else { return base }
        let binding = isPresented
        let onDismissCb = onDismiss
        let contentBuilder = coverContent
        let renderLayer: @MainActor (CGSize) -> UIView = { screenSize in
            _renderFullScreenCoverLayer(
                in: screenSize,
                context: context,
                dismissAction: {
                    binding.wrappedValue = false
                    onDismissCb?()
                },
                coverContent: contentBuilder
            )
        }
        if let sink = context.sheetPresentationSink {
            sink.present(for: context.structuralPath, renderLayer)
            return base
        }
        let (container, _) = context.reuseOrCreateView(as: _LayoutView.self) {
            _LayoutView(frame: CGRect(origin: .zero, size: base.size))
        }
        _setFrameIfChanged(container, to: CGRect(origin: container.frame.origin, size: base.size))
        _setFrameIfChanged(base.view, to: CGRect(origin: .zero, size: base.size))
        _reconcileSubviews(of: container, desired: [base.view, renderLayer(base.size)])
        return _RenderedNode(view: container, size: base.size)
    }
}

extension _ItemFullScreenCoverModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let base = _renderAnyView(content, context: context.child("itemCoverBase"))
        guard let currentItem = item.wrappedValue else { return base }
        let binding = item
        let onDismissCb = onDismiss
        let contentBuilder = coverContent
        let renderLayer: @MainActor (CGSize) -> UIView = { screenSize in
            _renderFullScreenCoverLayer(
                in: screenSize,
                context: context,
                dismissAction: {
                    binding.wrappedValue = nil
                    onDismissCb?()
                },
                coverContent: { contentBuilder(currentItem) }
            )
        }
        if let sink = context.sheetPresentationSink {
            sink.present(for: context.structuralPath, renderLayer)
            return base
        }
        let (container, _) = context.reuseOrCreateView(as: _LayoutView.self) {
            _LayoutView(frame: CGRect(origin: .zero, size: base.size))
        }
        _setFrameIfChanged(container, to: CGRect(origin: container.frame.origin, size: base.size))
        _setFrameIfChanged(base.view, to: CGRect(origin: .zero, size: base.size))
        _reconcileSubviews(of: container, desired: [base.view, renderLayer(base.size)])
        return _RenderedNode(view: container, size: base.size)
    }
}

extension _AlertModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let base = _renderAnyView(content, context: context.child("alertBase"))
        guard isPresented() else { return base }
        let dismissFn = dismiss
        let alertTitle = title
        let alertMessage = message
        let alertButtons = buttons
        let renderAlert: @MainActor (CGSize) -> UIView = { screenSize in
            let isDark = context.environment.colorScheme == .dark
            let cardWidth: CGFloat = 270
            let normalizedButtons: [_AlertButtonSpec] = alertButtons.isEmpty
                ? [_AlertButtonSpec(title: "OK", role: nil, action: nil)]
                : alertButtons

            let overlay = UIView(frame: CGRect(origin: .zero, size: screenSize))
            overlay.backgroundColor = .clear

            let backdrop = UIView(frame: CGRect(origin: .zero, size: screenSize))
            backdrop.backgroundColor = _presentationDimming(isDark: isDark)
            overlay.addSubview(backdrop)

            let card = UIView(frame: .zero)
            Glass.regular._apply(to: card.layer, colorScheme: isDark ? .dark : .light)
            card.layer.cornerRadius = 14
            card.layer.cornerCurve = .continuous
            card.clipsToBounds = true

            var cursorY: CGFloat = 20
            let textWidth = cardWidth - 32

            let titleLabel = UILabel()
            titleLabel.text = alertTitle
            titleLabel.font = .systemFont(ofSize: 17, weight: .semibold)
            titleLabel.textColor = isDark ? .white : .label
            titleLabel.textAlignment = .center
            titleLabel.numberOfLines = 0
            let titleSize = titleLabel.sizeThatFits(CGSize(width: textWidth, height: 200))
            let titleH = max(22, ceil(titleSize.height))
            titleLabel.frame = CGRect(x: 16, y: cursorY, width: textWidth, height: titleH)
            card.addSubview(titleLabel)
            cursorY += titleH

            if let msg = alertMessage, !msg.isEmpty {
                cursorY += 6
                let msgLabel = UILabel()
                msgLabel.text = msg
                msgLabel.font = .systemFont(ofSize: 13, weight: .regular)
                msgLabel.textColor = .secondaryLabel
                msgLabel.textAlignment = .center
                msgLabel.numberOfLines = 0
                let msgSize = msgLabel.sizeThatFits(CGSize(width: textWidth, height: 300))
                let msgH = max(18, ceil(msgSize.height))
                msgLabel.frame = CGRect(x: 16, y: cursorY, width: textWidth, height: msgH)
                card.addSubview(msgLabel)
                cursorY += msgH
            }

            cursorY += 18

            let sepColor: UIColor = .separator
            let headerSep = UIView(frame: CGRect(x: 0, y: cursorY, width: cardWidth, height: 0.5))
            headerSep.backgroundColor = sepColor
            card.addSubview(headerSep)
            cursorY += 0.5

            @MainActor
            func makeAlertButton(_ spec: _AlertButtonSpec, frame: CGRect) -> _OpenPeachInteractiveView {
                let btn = _OpenPeachInteractiveView(frame: frame)
                btn.backgroundColor = .clear
                let lbl = UILabel(frame: CGRect(x: 6, y: (frame.height - 22) / 2, width: max(0, frame.width - 12), height: 22))
                lbl.text = spec.title
                lbl.font = .systemFont(ofSize: 17, weight: spec.role == .cancel ? .semibold : .regular)
                lbl.textColor = spec.role == .destructive ? .systemRed : .systemBlue
                lbl.textAlignment = .center
                btn.addSubview(lbl)
                btn.onTapAction = {
                    spec.action?()
                    dismissFn()
                }
                btn.addGestureRecognizer(UITapGestureRecognizer { [weak btn] _ in btn?.triggerTap() })
                return btn
            }

            if normalizedButtons.count == 2 {
                let halfW = (cardWidth - 0.5) / 2
                let btn0 = makeAlertButton(normalizedButtons[0], frame: CGRect(x: 0, y: cursorY, width: halfW, height: 44))
                let vSep = UIView(frame: CGRect(x: halfW, y: cursorY, width: 0.5, height: 44))
                vSep.backgroundColor = sepColor
                let btn1 = makeAlertButton(normalizedButtons[1], frame: CGRect(x: halfW + 0.5, y: cursorY, width: halfW, height: 44))
                card.addSubview(btn0)
                card.addSubview(vSep)
                card.addSubview(btn1)
                cursorY += 44
            } else {
                for (idx, spec) in normalizedButtons.enumerated() {
                    if idx > 0 {
                        let hSep = UIView(frame: CGRect(x: 0, y: cursorY, width: cardWidth, height: 0.5))
                        hSep.backgroundColor = sepColor
                        card.addSubview(hSep)
                        cursorY += 0.5
                    }
                    let btn = makeAlertButton(spec, frame: CGRect(x: 0, y: cursorY, width: cardWidth, height: 44))
                    card.addSubview(btn)
                    cursorY += 44
                }
            }

            let cardH = cursorY
            card.frame = CGRect(
                x: floor((screenSize.width - cardWidth) / 2),
                y: floor((screenSize.height - cardH) / 2),
                width: cardWidth,
                height: cardH
            )
            overlay.addSubview(card)
            return overlay
        }

        if let sink = context.sheetPresentationSink {
            sink.present(for: context.structuralPath, renderAlert)
            return base
        }
        let (container, _) = context.reuseOrCreateView(as: _LayoutView.self) {
            _LayoutView(frame: CGRect(origin: .zero, size: base.size))
        }
        _setFrameIfChanged(container, to: CGRect(origin: container.frame.origin, size: base.size))
        _setFrameIfChanged(base.view, to: CGRect(origin: .zero, size: base.size))
        _reconcileSubviews(of: container, desired: [base.view, renderAlert(base.size)])
        return _RenderedNode(view: container, size: base.size)
    }
}

extension _ConfirmationDialogModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let base = _renderAnyView(content, context: context.child("dialogBase"))
        guard isPresented() else { return base }
        let dismissFn = dismiss
        let dialogTitle = title
        let dialogTitleVis = titleVisibility
        let dialogMessage = message
        let dialogButtons = buttons
        let safeBottom = context.screenSafeAreaInsets.bottom

        let renderDialog: @MainActor (CGSize) -> UIView = { screenSize in
            let isDark = context.environment.colorScheme == .dark
            let margin: CGFloat = 8
            let cardWidth = max(200, screenSize.width - margin * 2)

            let overlay = UIView(frame: CGRect(origin: .zero, size: screenSize))
            overlay.backgroundColor = .clear

            let backdrop = _OpenPeachInteractiveView(frame: CGRect(origin: .zero, size: screenSize))
            // The simulator does not dim the screen behind a confirmation dialog.
            backdrop.backgroundColor = .clear
            backdrop.onTapAction = { dismissFn() }
            backdrop.addGestureRecognizer(UITapGestureRecognizer { [weak backdrop] _ in backdrop?.triggerTap() })
            overlay.addSubview(backdrop)

            let cancelSpec = dialogButtons.first { $0.role == .cancel }
                ?? _AlertButtonSpec(title: "Cancel", role: .cancel, action: nil)
            let actionSpecs = dialogButtons.filter { $0.role != .cancel }

            @MainActor
            func makeDialogButton(_ spec: _AlertButtonSpec, frame: CGRect, isCancel: Bool) -> _OpenPeachInteractiveView {
                let btn = _OpenPeachInteractiveView(frame: frame)
                btn.backgroundColor = .clear
                let lbl = UILabel(frame: CGRect(x: 12, y: (frame.height - 24) / 2, width: max(0, frame.width - 24), height: 24))
                lbl.text = spec.title
                lbl.font = .systemFont(ofSize: 20, weight: isCancel ? .semibold : .regular)
                lbl.textColor = spec.role == .destructive ? .systemRed : .systemBlue
                lbl.textAlignment = .center
                btn.addSubview(lbl)
                btn.onTapAction = {
                    spec.action?()
                    dismissFn()
                }
                btn.addGestureRecognizer(UITapGestureRecognizer { [weak btn] _ in btn?.triggerTap() })
                return btn
            }

            let cancelCard = UIView(frame: .zero)
            Glass.regular._apply(to: cancelCard.layer, colorScheme: isDark ? .dark : .light)
            cancelCard.layer.cornerRadius = 14
            cancelCard.layer.cornerCurve = .continuous
            cancelCard.clipsToBounds = true
            let cancelBtn = makeDialogButton(cancelSpec, frame: CGRect(x: 0, y: 0, width: cardWidth, height: 56), isCancel: true)
            cancelCard.addSubview(cancelBtn)

            let bottomPad = max(8, safeBottom)
            let cancelY = screenSize.height - bottomPad - 56
            cancelCard.frame = CGRect(x: margin, y: cancelY, width: cardWidth, height: 56)
            overlay.addSubview(cancelCard)

            let showHeader = dialogTitleVis != .hidden && (!dialogTitle.isEmpty || (dialogMessage != nil && !dialogMessage!.isEmpty))
            if showHeader || !actionSpecs.isEmpty {
                let mainCard = UIView(frame: .zero)
                Glass.regular._apply(to: mainCard.layer, colorScheme: isDark ? .dark : .light)
                mainCard.layer.cornerRadius = 14
                mainCard.layer.cornerCurve = .continuous
                mainCard.clipsToBounds = true
                var cursorY: CGFloat = 0

                if showHeader {
                    cursorY += 14
                    if !dialogTitle.isEmpty {
                        let tLbl = UILabel()
                        tLbl.text = dialogTitle
                        tLbl.font = .systemFont(ofSize: 13, weight: .semibold)
                        tLbl.textColor = .secondaryLabel
                        tLbl.textAlignment = .center
                        tLbl.numberOfLines = 0
                        let sz = tLbl.sizeThatFits(CGSize(width: cardWidth - 32, height: 120))
                        let h = max(18, ceil(sz.height))
                        tLbl.frame = CGRect(x: 16, y: cursorY, width: cardWidth - 32, height: h)
                        mainCard.addSubview(tLbl)
                        cursorY += h
                    }
                    if let msg = dialogMessage, !msg.isEmpty {
                        cursorY += 4
                        let mLbl = UILabel()
                        mLbl.text = msg
                        mLbl.font = .systemFont(ofSize: 13, weight: .regular)
                        mLbl.textColor = .secondaryLabel
                        mLbl.textAlignment = .center
                        mLbl.numberOfLines = 0
                        let sz = mLbl.sizeThatFits(CGSize(width: cardWidth - 32, height: 160))
                        let h = max(18, ceil(sz.height))
                        mLbl.frame = CGRect(x: 16, y: cursorY, width: cardWidth - 32, height: h)
                        mainCard.addSubview(mLbl)
                        cursorY += h
                    }
                    cursorY += 14
                }

                for (idx, spec) in actionSpecs.enumerated() {
                    if showHeader || idx > 0 {
                        let sep = UIView(frame: CGRect(x: 0, y: cursorY, width: cardWidth, height: 0.5))
                        sep.backgroundColor = .separator
                        mainCard.addSubview(sep)
                        cursorY += 0.5
                    }
                    let btn = makeDialogButton(spec, frame: CGRect(x: 0, y: cursorY, width: cardWidth, height: 56), isCancel: false)
                    mainCard.addSubview(btn)
                    cursorY += 56
                }

                mainCard.frame = CGRect(x: margin, y: cancelY - 8 - cursorY, width: cardWidth, height: cursorY)
                overlay.addSubview(mainCard)
            }

            return overlay
        }

        if let sink = context.sheetPresentationSink {
            sink.present(for: context.structuralPath, renderDialog)
            return base
        }
        let (container, _) = context.reuseOrCreateView(as: _LayoutView.self) {
            _LayoutView(frame: CGRect(origin: .zero, size: base.size))
        }
        _setFrameIfChanged(container, to: CGRect(origin: container.frame.origin, size: base.size))
        _setFrameIfChanged(base.view, to: CGRect(origin: .zero, size: base.size))
        _reconcileSubviews(of: container, desired: [base.view, renderDialog(base.size)])
        return _RenderedNode(view: container, size: base.size)
    }
}

extension _SafeAreaInsetModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let viewport = CGSize(
            width: context.proposedSize.width > 0 ? context.proposedSize.width : UIScreen.main.bounds.width,
            height: context.proposedSize.height > 0 ? context.proposedSize.height : UIScreen.main.bounds.height
        )
        let gap = spacing ?? 8

        var insetCtx = context.child("safeAreaInsetBar", proposedSize: viewport)
        switch edge {
        case .top: insetCtx.backgroundSafeAreaBleed.top = context.safeAreaInsets.top
        case .bottom: insetCtx.backgroundSafeAreaBleed.bottom = context.safeAreaInsets.bottom
        case .leading: insetCtx.backgroundSafeAreaBleed.leading = context.safeAreaInsets.leading
        case .trailing: insetCtx.backgroundSafeAreaBleed.trailing = context.safeAreaInsets.trailing
        }
        let insetNode = _renderAnyView(insetContent, context: insetCtx)

        var childCtx = context.child("safeAreaInsetContent", proposedSize: viewport)
        let insetOrigin: CGPoint
        let insetSize: CGSize
        switch edge {
        case .top:
            let safeTop = context.safeAreaInsets.top
            let barH = insetNode.size.height
            let barW = insetNode.expandsWidth ? viewport.width : min(viewport.width, insetNode.size.width)
            let barX = _alignedOrigin(childSize: CGSize(width: barW, height: barH), containerSize: viewport, alignment: alignment).x
            insetOrigin = CGPoint(x: barX, y: safeTop)
            insetSize = CGSize(width: barW, height: barH)
            childCtx.safeAreaInsets.top = safeTop + barH + gap
            childCtx.scrollSafeAreaInset.top = max(context.scrollSafeAreaInset.top, safeTop) + barH + gap
        case .bottom:
            let safeBottom = context.safeAreaInsets.bottom
            let barH = insetNode.size.height
            let barW = insetNode.expandsWidth ? viewport.width : min(viewport.width, insetNode.size.width)
            let barX = _alignedOrigin(childSize: CGSize(width: barW, height: barH), containerSize: viewport, alignment: alignment).x
            insetOrigin = CGPoint(x: barX, y: max(0, viewport.height - safeBottom - barH))
            insetSize = CGSize(width: barW, height: barH)
            childCtx.safeAreaInsets.bottom = safeBottom + barH + gap
            childCtx.scrollSafeAreaInset.bottom = max(context.scrollSafeAreaInset.bottom, safeBottom) + barH + gap
        case .leading:
            let safeLeading = context.safeAreaInsets.leading
            let barW = insetNode.size.width
            let barH = insetNode.expandsHeight ? viewport.height : min(viewport.height, insetNode.size.height)
            let barY = _alignedOrigin(childSize: CGSize(width: barW, height: barH), containerSize: viewport, alignment: alignment).y
            insetOrigin = CGPoint(x: safeLeading, y: barY)
            insetSize = CGSize(width: barW, height: barH)
            childCtx.safeAreaInsets.leading = safeLeading + barW + gap
            childCtx.scrollSafeAreaInset.leading = max(context.scrollSafeAreaInset.leading, safeLeading) + barW + gap
        case .trailing:
            let safeTrailing = context.safeAreaInsets.trailing
            let barW = insetNode.size.width
            let barH = insetNode.expandsHeight ? viewport.height : min(viewport.height, insetNode.size.height)
            let barY = _alignedOrigin(childSize: CGSize(width: barW, height: barH), containerSize: viewport, alignment: alignment).y
            insetOrigin = CGPoint(x: max(0, viewport.width - safeTrailing - barW), y: barY)
            insetSize = CGSize(width: barW, height: barH)
            childCtx.safeAreaInsets.trailing = safeTrailing + barW + gap
            childCtx.scrollSafeAreaInset.trailing = max(context.scrollSafeAreaInset.trailing, safeTrailing) + barW + gap
        }

        let baseNode = childCtx.renderInSafeArea(content)
        let containerSize = CGSize(
            width: max(viewport.width, baseNode.size.width),
            height: max(viewport.height, baseNode.size.height)
        )
        let (container, _) = context.reuseOrCreateView(as: _LayoutView.self) {
            let v = _LayoutView(frame: CGRect(origin: .zero, size: containerSize))
            v.backgroundColor = .clear
            return v
        }
        _setFrameIfChanged(container, to: CGRect(origin: container.frame.origin, size: containerSize))
        _setFrameIfChanged(baseNode.view, to: CGRect(origin: .zero, size: baseNode.size))
        _setFrameIfChanged(insetNode.view, to: CGRect(origin: insetOrigin, size: insetSize))
        _reconcileSubviews(of: container, desired: [baseNode.view, insetNode.view])
        return _RenderedNode(
            view: container,
            size: containerSize,
            expandsWidth: baseNode.expandsWidth,
            expandsHeight: baseNode.expandsHeight
        )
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
    internal var _isCompactSplitDetail: Bool = false
    private var _needsRender: Bool = true
    private var _needsFullRender: Bool = true
    private var _dirtyObservationIDs: Set<StructuralID> = []
    private var _renderedRootView: UIView?
    private var _pendingAnimation: Animation?
    private var _hasPendingAnimation: Bool = false
    private var _preferredColorScheme: ColorScheme?
    private var _isRendering: Bool = false
    private var _wasSelfInvalidatedDuringRender: Bool = false
    private var _consecutiveSelfInvalidations: Int = 0
    public var maxConsecutiveRenderPassesPerTick: Int = 64
    public private(set) var didTripRenderBudgetGuard: Bool = false
    nonisolated(unsafe) private var _keyboardObservers: [NSObjectProtocol] = []
    public private(set) var renderCount: Int = 0
    public private(set) var lastReconciliationMetrics = _ReconciliationMetrics()

    public init(rootView: Content) {
        self.rootView = rootView
        super.init(frame: UIScreen.main.bounds)
        backgroundColor = .systemBackground
        let center = NotificationCenter.default
        let handleKeyboardChange: @Sendable (Notification) -> Void = { [weak self] _ in
            #if os(WASI)
            MainActor.assumeIsolated {
                self?._invalidateTree()
            }
            #else
            if Thread.isMainThread {
                MainActor.assumeIsolated {
                    self?._invalidateTree()
                }
            } else {
                DispatchQueue.main.async {
                    self?._invalidateTree()
                }
            }
            #endif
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
        if _isRendering {
            _wasSelfInvalidatedDuringRender = true
        } else {
            _consecutiveSelfInvalidations = 0
            didTripRenderBudgetGuard = false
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
        if _isRendering {
            _wasSelfInvalidatedDuringRender = true
        } else {
            _consecutiveSelfInvalidations = 0
            didTripRenderBudgetGuard = false
        }
        _dirtyObservationIDs.insert(id)
        _needsRender = true
        setNeedsLayout()
    }

    private func _effectiveSafeAreaInsets() -> EdgeInsets {
        let uiSafe = safeAreaInsets
        return EdgeInsets(
            top: uiSafe.top,
            leading: uiSafe.left,
            bottom: uiSafe.bottom,
            trailing: uiSafe.right
        )
    }

    private func _rootAlignedOrigin(childSize: CGSize, containerSize: CGSize) -> CGPoint {
        let base = _alignedOrigin(childSize: childSize, containerSize: containerSize, alignment: .center)
        return CGPoint(
            x: max(0, min(base.x, max(0, containerSize.width - childSize.width))),
            y: max(0, min(base.y, max(0, containerSize.height - childSize.height)))
        )
    }

    open override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        // `colorScheme`, size classes, and `UITraitBridgedEnvironmentKey` values come from these traits.
        if previousTraitCollection?.userInterfaceStyle != traitCollection.userInterfaceStyle
            || previousTraitCollection?.horizontalSizeClass != traitCollection.horizontalSizeClass
            || previousTraitCollection?.verticalSizeClass != traitCollection.verticalSizeClass
            || previousTraitCollection?.userInterfaceIdiom != traitCollection.userInterfaceIdiom
        {
            _invalidateTree()
        }
    }

    open override func layoutSubviews() {
        super.layoutSubviews()
        if _needsRender || _renderedRootView == nil {
            _renderTree()
        } else if let rendered = _renderedRootView {
            let origin = _rootAlignedOrigin(childSize: rendered.frame.size, containerSize: bounds.size)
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
            let effectiveWidth = proposedSize.width > 0 ? proposedSize.width : UIScreen.main.bounds.width
            let derivedHorizontal: UserInterfaceSizeClass = effectiveWidth < 600 ? .compact : .regular
            let derivedVertical: UserInterfaceSizeClass = traitCollection.verticalSizeClass == .compact ? .compact : .regular
            let resolvedTraits = UITraitCollection(traitsFrom: [
                UIScreen.main.traitCollection,
                traitCollection,
                UITraitCollection(horizontalSizeClass: derivedHorizontal == .compact ? .compact : .regular),
                UITraitCollection(verticalSizeClass: derivedVertical == .compact ? .compact : .regular),
            ])
            env._traitCollection = resolvedTraits
            env.colorScheme = resolvedTraits.userInterfaceStyle == .dark ? .dark : .light
            env.horizontalSizeClass = derivedHorizontal
            env.verticalSizeClass = derivedVertical
            env.displayScale = UIScreen.main.scale
            let procEnv = ProcessInfo.processInfo.environment
            if procEnv["OPENPEACH_LAYOUT_DIRECTION"]?.lowercased() == "rtl" {
                env.layoutDirection = .rightToLeft
            }
            if let loc = procEnv["OPENPEACH_LOCALE"], !loc.isEmpty {
                env.locale = Locale(identifier: loc)
            }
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
            isCompactSplitDetail: _isCompactSplitDetail,
            activeAnimation: activeAnimation,
            isInitialRender: isInitialRender,
            transitionSink: transitionSink,
            preferenceSink: preferenceSink,
            matchedGeometrySink: matchedGeometrySink,
            reconciler: reconciler
        )
    }

    private func _renderTree() {
        // Re-entrancy guard: never synchronously recurse into _renderTree().
        if _isRendering {
            _wasSelfInvalidatedDuringRender = true
            _needsRender = true
            return
        }
        // Bounded self-invalidation guard so runaway @Observable/lifecycle loops cannot hang a tick.
        if _wasSelfInvalidatedDuringRender {
            _consecutiveSelfInvalidations += 1
            if _consecutiveSelfInvalidations >= max(1, maxConsecutiveRenderPassesPerTick) {
                didTripRenderBudgetGuard = true
                _needsRender = false
                _needsFullRender = false
                _dirtyObservationIDs.removeAll(keepingCapacity: true)
                return
            }
        } else {
            _consecutiveSelfInvalidations = 0
        }

        _isRendering = true
        _wasSelfInvalidatedDuringRender = false
        defer { _isRendering = false }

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
        let sink = _NavigationMetadataSink()
        let transitionSink = _TransitionRenderSink()
        let preferenceSink = _PreferenceRenderSink()
        let matchedGeometrySink = _MatchedGeometryRenderSink()
        let previousMounted = _stateStore.mountedTransitions
        var context = _makeRenderContext(
            proposedSize: targetSize,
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
        context.safeAreaInsets = _effectiveSafeAreaInsets()
        context.scrollSafeAreaInset = context.safeAreaInsets
        context.hostingController = _hostingController
        let sheetSink = _SheetPresentationSink()
        context.sheetPresentationSink = sheetSink

        _reconciler.beginPass()
        _stateStore.beginRenderPass()

        let isWholeSafe = context.safeAreaInsets._isClose(to: EdgeInsets()) && kbHeight == 0
        let node = isWholeSafe ? _renderAnyView(rootView, context: context) : context.renderInSafeArea(rootView, keyboard: kbHeight)

        // Sheets presented from inside other sheets append to the list while it is drawn.
        // Render sheets before reconciling transitions so transitions inside sheets are tracked.
        var sheetViews: [UIView] = []
        while sheetViews.count < sheetSink.presenters.count {
            sheetViews.append(sheetSink.presenters[sheetViews.count](targetSize))
        }

        if let vc = _hostingController {
            sink.apply(to: vc)
        }
        // A partial render may leave out the view that asks for a scheme, so only a full one can end it.
        if sink.preferredColorScheme != _preferredColorScheme, isFull || sink.preferredColorScheme != nil {
            _preferredColorScheme = sink.preferredColorScheme
            switch sink.preferredColorScheme {
            case .dark: overrideUserInterfaceStyle = .dark
            case .light: overrideUserInterfaceStyle = .light
            default: overrideUserInterfaceStyle = _hostingController?.overrideUserInterfaceStyle ?? .unspecified
            }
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

        let origin = _rootAlignedOrigin(childSize: node.size, containerSize: targetSize)
        _setFrameIfChanged(node.view, to: CGRect(origin: origin, size: node.size))
        _reconcileSubviews(of: self, desired: [node.view] + sheetViews, preserve: exitingViewIDs)
        node.view.layoutIfNeeded()
        if context.environment.layoutDirection == .rightToLeft
            || !(ProcessInfo.processInfo.environment["OPENPEACH_LOCALE"] ?? "").isEmpty
        {
            _attachBiDiLocaleSemantics(
                to: self.layer,
                layoutDirection: context.environment.layoutDirection == .rightToLeft ? .rightToLeft : nil,
                localeIdentifier: ProcessInfo.processInfo.environment["OPENPEACH_LOCALE"]
            )
        }
        _reconcileMatchedGeometry(
            sink: matchedGeometrySink,
            store: _stateStore,
            rootView: self,
            renderAnimation: renderAnim
        )
        _renderedRootView = node.view

        // Deterministic eviction of unmounted state boxes, Combine subscriptions, and UIViews/CALayers.
        let stateEviction = _stateStore.endRenderPass()
        var metrics = _reconciler.endPass(preservingViews: exitingViewIDs)
        metrics.evictedStateBoxCount = stateEviction.evictedBoxes
        metrics.cancelledSubscriptionCount = stateEviction.cancelledSubscriptions
        metrics.cancelledObservationCount = stateEviction.cancelledObservations
        lastReconciliationMetrics = metrics

        renderCount += 1
        _stateStore.runLifecycleActions()
    }

    /// The elements an assistive technology finds here, in the order it visits them.
    open override var accessibilityElements: [Any]? {
        get { _AccessibilityTree.nodes(in: self).map { $0.element(in: self) } }
        set { super.accessibilityElements = newValue }
    }

    open override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            UIApplication.shared._unhandledKey = { input, modifiers in
                guard let shortcut = KeyboardShortcut(input: input, modifiers: modifiers),
                      let window = UIApplication.shared.keyWindow else { return false }
                return _performKeyboardShortcut(shortcut, in: window)
            }
        }
        guard renderCount > 0 else { return }
        if window == nil {
            _stateStore.endAllLifecycles()
        } else {
            // Content that comes back on screen appears again.
            _invalidateTree()
        }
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

    public required init() {
        fatalError("UIHostingController requires init(rootView:)")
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
    func _extractRootView() -> AnyView
}

extension WindowGroup: _OpenPeachSceneMountable {
    @MainActor
    internal func _extractRootView() -> AnyView {
        AnyView(content())
    }

}

@MainActor
internal func _extractSwiftUISceneRootView<S: Scene>(_ scene: S) -> AnyView {
    if let mountable = scene as? any _OpenPeachSceneMountable {
        return mountable._extractRootView()
    }
    if S.Body.self != Never.self {
        return AnyView(_SceneBody(owner: scene) { scene.body })
    }
    return AnyView(EmptyView())
}

/// The window's content. Reading the scenes in a view's body binds the `@State`, `@Environment` and similar
/// properties of the app or scene that declares them, and draws again when one of them changes.
internal struct _SceneBody<Content: Scene>: View, _OpenPeachBodyHost {
    /// The app or scene whose body `scene` reads.
    let owner: Any
    let scene: @MainActor () -> Content
    var _dynamicPropertyOwner: Any { owner }
    var body: AnyView { _extractSwiftUISceneRootView(scene()) }
}

public struct _OpenPeachEnvironmentScene<Base: Scene>: Scene, _OpenPeachSceneMountable {
    public typealias Body = Never
    internal let base: Base
    internal let transform: @MainActor (AnyView) -> AnyView

    public var body: Never { fatalError("_OpenPeachEnvironmentScene is a primitive scene") }

    @MainActor
    internal func _extractRootView() -> AnyView {
        transform(_extractSwiftUISceneRootView(base))
    }

}

public extension Scene {
    func environment<V>(
        _ keyPath: WritableKeyPath<EnvironmentValues, V>,
        _ value: V
    ) -> _OpenPeachEnvironmentScene<Self> {
        _OpenPeachEnvironmentScene(base: self) { view in
            AnyView(view.environment(keyPath, value))
        }
    }

    func environment<T: AnyObject & Observable>(_ object: T?) -> _OpenPeachEnvironmentScene<Self> {
        _OpenPeachEnvironmentScene(base: self) { view in
            AnyView(view.environment(object))
        }
    }

    func environmentObject<T: ObservableObject>(_ object: T) -> _OpenPeachEnvironmentScene<Self> {
        _OpenPeachEnvironmentScene(base: self) { view in
            AnyView(view.environmentObject(object))
        }
    }
}

@MainActor
internal var _openPeachMountedSwiftUIWindow: UIWindow?

@MainActor
internal func _mountSwiftUIApp<A: App>(_ app: A) {
    let window = UIWindow(frame: UIScreen.main.bounds)
    window.rootViewController = UIHostingController(rootView: _SceneBody(owner: app) { app.body })
    UIApplication.shared._openURLHandler = _openPeachOpenURL
    window.makeKeyAndVisible()
    _openPeachMountedSwiftUIWindow = window
    _ = UIApplication.shared._runLoopTick()
}
