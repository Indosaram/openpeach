import CoreGraphics
import Foundation
internal import OpenPeachCommit
import QuartzCore

/// Clean-room UIView backed by a `QuartzCore.CALayer`.
@MainActor
open class UIView: UIResponder, UITraitEnvironment, CALayerDelegate {
    // MARK: - Supporting Types

    public enum ContentMode: Int, Equatable, Hashable, Sendable {
        case scaleToFill = 0
        case scaleAspectFit = 1
        case scaleAspectFill = 2
        case redraw = 3
        case center = 4
        case top = 5
        case bottom = 6
        case left = 7
        case right = 8
        case topLeft = 9
        case topRight = 10
        case bottomLeft = 11
        case bottomRight = 12

        public var openPeachContentsGravity: CALayerContentsGravity {
            switch self {
            case .scaleToFill, .redraw: return .resize
            case .scaleAspectFit: return .resizeAspect
            case .scaleAspectFill: return .resizeAspectFill
            case .center: return .center
            case .top: return .top
            case .bottom: return .bottom
            case .left: return .left
            case .right: return .right
            case .topLeft: return .topLeft
            case .topRight: return .topRight
            case .bottomLeft: return .bottomLeft
            case .bottomRight: return .bottomRight
            }
        }
    }

    public struct AutoresizingMask: OptionSet, Equatable, Hashable, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }

        public static let flexibleLeftMargin = AutoresizingMask(rawValue: 1 << 0)
        public static let flexibleWidth = AutoresizingMask(rawValue: 1 << 1)
        public static let flexibleRightMargin = AutoresizingMask(rawValue: 1 << 2)
        public static let flexibleTopMargin = AutoresizingMask(rawValue: 1 << 3)
        public static let flexibleHeight = AutoresizingMask(rawValue: 1 << 4)
        public static let flexibleBottomMargin = AutoresizingMask(rawValue: 1 << 5)
    }

    public enum TintAdjustmentMode: Int, Equatable, Hashable, Sendable {
        case automatic = 0
        case normal = 1
        case dimmed = 2
    }

    public static let noIntrinsicMetric: CGFloat = -1

    // MARK: - Layer

    open class var openPeachLayerKind: UInt32 { UInt32(OP_KIND_LAYER) }
    open class var layerClass: CALayer.Type { CALayer.self }

    public let layer: CALayer

    // MARK: - Hierarchy State

    public private(set) weak var superview: UIView?
    public private(set) var subviews: [UIView] = []
    internal weak var _viewController: UIViewController?

    open var window: UIWindow? {
        superview?.window
    }

    open override var next: UIResponder? {
        _viewController ?? superview
    }

    // MARK: - Stored UI Properties

    private var _backgroundColor: UIColor?
    private var _tintColor: UIColor?
    internal var _lastSafeAreaInsets: UIEdgeInsets = .zero

    open var isUserInteractionEnabled: Bool = true
    open var isOpaque: Bool = true
    open var tag: Int = 0
    open var isExclusiveTouch = false
    open var isMultipleTouchEnabled = false
    open var semanticContentAttribute: UISemanticContentAttribute = .unspecified
    open var layoutMargins = UIEdgeInsets(top: 8, left: 8, bottom: 8, right: 8)

    open var autoresizesSubviews: Bool = true
    open var autoresizingMask: AutoresizingMask = []
    open var translatesAutoresizingMaskIntoConstraints: Bool = true {
        didSet { if translatesAutoresizingMaskIntoConstraints != oldValue { superview?.setNeedsLayout() } }
    }
    open var tintAdjustmentMode: TintAdjustmentMode = .automatic

    open var contentMode: ContentMode = .scaleToFill {
        didSet {
            layer.contentsGravity = contentMode.openPeachContentsGravity
            if contentMode == .redraw {
                setNeedsDisplay()
            }
        }
    }

    open var overrideUserInterfaceStyle: UIUserInterfaceStyle = .unspecified {
        didSet {
            guard overrideUserInterfaceStyle != oldValue else { return }
            let previous = _cachedTraitCollection
            _propagateTraitCollectionChange(previous: previous)
        }
    }

    private(set) var _cachedTraitCollection: UITraitCollection = UIScreen.main.traitCollection
    /// Set once `draw(_:)` was run for the layer.
    private var hasDrawn = false

    // MARK: - Initialization

    public init(frame: CGRect) {
        self.layer = CALayer(openPeachKind: Self.openPeachLayerKind)
        super.init()
        self.layer.delegate = self
        self.layer.contentsScale = UIScreen.main.scale
        self._cachedTraitCollection = traitCollection
        if frame != .zero {
            self.layer.frame = frame
        }
    }

    public convenience override init() {
        self.init(frame: .zero)
    }

    // MARK: - Constraints

    private var hugging: [NSLayoutConstraint.Axis: UILayoutPriority] = [:]
    private var resistance: [NSLayoutConstraint.Axis: UILayoutPriority] = [:]

    /// The defaults, printed from Apple's UIKit for a plain view, a label and an image view, are the same.
    open func contentHuggingPriority(for axis: NSLayoutConstraint.Axis) -> UILayoutPriority { hugging[axis] ?? .defaultLow }
    open func setContentHuggingPriority(_ priority: UILayoutPriority, for axis: NSLayoutConstraint.Axis) {
        hugging[axis] = priority
        _constraintsChanged()
    }
    open func contentCompressionResistancePriority(for axis: NSLayoutConstraint.Axis) -> UILayoutPriority {
        resistance[axis] ?? .defaultHigh
    }
    open func setContentCompressionResistancePriority(_ priority: UILayoutPriority, for axis: NSLayoutConstraint.Axis) {
        resistance[axis] = priority
        _constraintsChanged()
    }

    /// Constraints are solved by the closest view above that is placed without them.
    func _constraintsChanged() {
        var view: UIView? = self
        while let current = view {
            current.setNeedsLayout()
            if current.superview == nil || current.translatesAutoresizingMaskIntoConstraints && current !== self { return }
            view = current.superview
        }
    }

    open func setNeedsUpdateConstraints() { _constraintsChanged() }
    open func updateConstraints() {}
    open func updateConstraintsIfNeeded() {}

    open func addConstraint(_ constraint: NSLayoutConstraint) { constraint.isActive = true }
    open func addConstraints(_ constraints: [NSLayoutConstraint]) { NSLayoutConstraint.activate(constraints) }
    open func removeConstraint(_ constraint: NSLayoutConstraint) { constraint.isActive = false }
    open func removeConstraints(_ constraints: [NSLayoutConstraint]) { NSLayoutConstraint.deactivate(constraints) }

    public static let layoutFittingCompressedSize = CGSize.zero
    public static let layoutFittingExpandedSize = CGSize(width: 10_000, height: 10_000)

    // MARK: - Geometry

    open var frame: CGRect {
        get { layer.frame }
        set {
            let oldSize = layer.bounds.size
            let oldFrame = layer.frame
            layer.frame = newValue
            let newSize = layer.bounds.size
            let sizeChanged = (newSize != oldSize)
            if sizeChanged {
                if autoresizesSubviews {
                    resizeSubviews(withOldSize: oldSize)
                }
                setNeedsLayout()
            }
            if newValue != oldFrame {
                _updateSafeAreaInsetsIfNeeded(boundsChanged: sizeChanged)
            }
        }
    }

    open var bounds: CGRect {
        get { layer.bounds }
        set {
            let oldSize = layer.bounds.size
            layer.bounds = newValue
            if newValue.size != oldSize {
                if autoresizesSubviews {
                    resizeSubviews(withOldSize: oldSize)
                }
                setNeedsLayout()
                _updateSafeAreaInsetsIfNeeded(boundsChanged: true)
            }
        }
    }

    open var center: CGPoint {
        get { layer.position }
        set {
            let old = layer.position
            layer.position = newValue
            if newValue != old {
                _updateSafeAreaInsetsIfNeeded()
            }
        }
    }

    open var transform: CGAffineTransform {
        get { layer.affineTransform() }
        set { layer.setAffineTransform(newValue) }
    }

    // MARK: - Appearance

    open var alpha: CGFloat {
        get { CGFloat(layer.opacity) }
        set { layer.opacity = Float(newValue) }
    }

    open var isHidden: Bool {
        get { layer.isHidden }
        set { layer.isHidden = newValue }
    }

    open var clipsToBounds: Bool {
        get { layer.masksToBounds }
        set { layer.masksToBounds = newValue }
    }

    open var backgroundColor: UIColor? {
        get { _backgroundColor }
        set {
            _backgroundColor = newValue
            _applyResolvedBackgroundColor()
        }
    }

    open var tintColor: UIColor! {
        get { _tintColor ?? superview?.tintColor ?? .systemBlue }
        set {
            _tintColor = newValue
            _propagateTintColorChange()
        }
    }

    open func tintColorDidChange() {}

    private func _applyResolvedBackgroundColor() {
        layer.backgroundColor = _backgroundColor?.resolvedColor(with: traitCollection).cgColor
    }

    private func _propagateTintColorChange() {
        tintColorDidChange()
        for child in subviews where child._tintColor == nil {
            child._propagateTintColorChange()
        }
    }

    // MARK: - View Hierarchy

    open func addSubview(_ view: UIView) {
        insertSubview(view, at: subviews.count)
    }

    open func insertSubview(_ view: UIView, at index: Int) {
        let movingWithinSameSuperview = (view.superview === self)
        let oldWindow = view.window
        let newWindow = self.window
        let oldTintColor: UIColor? = (!movingWithinSameSuperview && view._tintColor == nil) ? view.tintColor : nil

        if movingWithinSameSuperview {
            if let existing = subviews.firstIndex(where: { $0 === view }) {
                subviews.remove(at: existing)
            }
        } else {
            if view.superview != nil {
                view.removeFromSuperview()
            }
            view.willMove(toSuperview: self)
            if oldWindow !== newWindow {
                view._notifyWillMove(toWindow: newWindow)
            }
        }

        let clampedIndex = max(0, min(index, subviews.count))
        subviews.insert(view, at: clampedIndex)
        view.superview = self
        layer.insertSublayer(view.layer, at: UInt32(clampedIndex))

        if !movingWithinSameSuperview {
            view.didMoveToSuperview()
            if oldWindow !== newWindow {
                view._notifyDidMoveToWindow()
            }
            didAddSubview(view)
            if view.superview === self {
                view._propagateTraitCollectionChange(parentTraits: traitCollection)
                view._updateSafeAreaInsetsFromParent(parentSafe: safeAreaInsets, parentBounds: bounds)
            } else {
                view._propagateTraitCollectionChange(previous: view._cachedTraitCollection)
                view._updateSafeAreaInsetsIfNeeded()
            }
            if view._tintColor == nil {
                let newTintColor = self.tintColor
                if oldTintColor !== newTintColor && oldTintColor != newTintColor {
                    view._propagateTintColorChange()
                }
            }
        }
        setNeedsLayout()
    }

    open func insertSubview(_ view: UIView, belowSubview siblingSubview: UIView) {
        guard let idx = subviews.firstIndex(where: { $0 === siblingSubview }) else {
            insertSubview(view, at: 0)
            return
        }
        insertSubview(view, at: idx)
    }

    open func insertSubview(_ view: UIView, aboveSubview siblingSubview: UIView) {
        guard let idx = subviews.firstIndex(where: { $0 === siblingSubview }) else {
            addSubview(view)
            return
        }
        insertSubview(view, at: idx + 1)
    }

    open func bringSubviewToFront(_ view: UIView) {
        guard view.superview === self else { return }
        insertSubview(view, at: subviews.count)
    }

    open func sendSubviewToBack(_ view: UIView) {
        guard view.superview === self else { return }
        insertSubview(view, at: 0)
    }

    open func removeFromSuperview() {
        guard let parent = superview else { return }
        let hadWindow = (window != nil)
        parent.willRemoveSubview(self)
        willMove(toSuperview: nil)
        if hadWindow {
            _notifyWillMove(toWindow: nil)
        }
        parent.subviews.removeAll { $0 === self }
        layer.removeFromSuperlayer()
        superview = nil
        didMoveToSuperview()
        if hadWindow {
            _notifyDidMoveToWindow()
        }
        _updateSafeAreaInsetsIfNeeded()
    }

    open func isDescendant(of view: UIView) -> Bool {
        var cursor: UIView? = self
        while let current = cursor {
            if current === view { return true }
            cursor = current.superview
        }
        return false
    }

    open func viewWithTag(_ tag: Int) -> UIView? {
        if self.tag == tag { return self }
        for child in subviews {
            if let match = child.viewWithTag(tag) {
                return match
            }
        }
        return nil
    }

    open func willMove(toSuperview newSuperview: UIView?) {}
    open func didMoveToSuperview() {}
    open func willMove(toWindow newWindow: UIWindow?) {}
    open func didMoveToWindow() {}
    open func didAddSubview(_ subview: UIView) {}
    open func willRemoveSubview(_ subview: UIView) {}

    internal func _notifyWillMove(toWindow newWindow: UIWindow?) {
        willMove(toWindow: newWindow)
        for child in subviews {
            child._notifyWillMove(toWindow: newWindow)
        }
    }

    internal func _notifyDidMoveToWindow() {
        didMoveToWindow()
        for child in subviews {
            child._notifyDidMoveToWindow()
        }
    }

    // MARK: - Layout & Autoresizing

    open func setNeedsLayout() {
        layer.setNeedsLayout()
    }

    open func layoutIfNeeded() {
        _layoutSubtreeIfNeeded()
    }

    internal func _layoutSubtreeIfNeeded() {
        if layer.needsLayout() {
            layer.layoutIfNeeded()
        }
        for child in subviews {
            child._layoutSubtreeIfNeeded()
        }
    }

    internal func _performLayoutFromLayer() {
        traitCollection.performAsCurrent {
            _viewController?.viewWillLayoutSubviews()
            _LayoutSolver.layOut(self)
            layoutSubviews()
            _viewController?.viewDidLayoutSubviews()
        }
    }

    /// Constraints are solved just before this runs.
    open func layoutSubviews() {}

    open func resizeSubviews(withOldSize oldSize: CGSize) {
        let newSize = bounds.size
        guard newSize != oldSize else { return }
        for child in subviews {
            child.resize(withOldSuperviewSize: oldSize, newSuperviewSize: newSize)
        }
    }

    private func resize(withOldSuperviewSize oldSuper: CGSize, newSuperviewSize newSuper: CGSize) {
        guard !autoresizingMask.isEmpty else { return }
        let dx = newSuper.width - oldSuper.width
        let dy = newSuper.height - oldSuper.height
        var rect = frame

        if dx != 0 {
            let (newX, newW) = Self.resizeAxis(
                origin: rect.origin.x,
                length: rect.size.width,
                oldParent: oldSuper.width,
                delta: dx,
                flexMin: autoresizingMask.contains(.flexibleLeftMargin),
                flexLength: autoresizingMask.contains(.flexibleWidth),
                flexMax: autoresizingMask.contains(.flexibleRightMargin)
            )
            rect.origin.x = newX
            rect.size.width = newW
        }

        if dy != 0 {
            let (newY, newH) = Self.resizeAxis(
                origin: rect.origin.y,
                length: rect.size.height,
                oldParent: oldSuper.height,
                delta: dy,
                flexMin: autoresizingMask.contains(.flexibleTopMargin),
                flexLength: autoresizingMask.contains(.flexibleHeight),
                flexMax: autoresizingMask.contains(.flexibleBottomMargin)
            )
            rect.origin.y = newY
            rect.size.height = newH
        }

        if rect != frame {
            frame = rect
        }
    }

    private static func resizeAxis(
        origin: CGFloat,
        length: CGFloat,
        oldParent: CGFloat,
        delta: CGFloat,
        flexMin: Bool,
        flexLength: Bool,
        flexMax: Bool
    ) -> (CGFloat, CGFloat) {
        let minMargin = origin
        let maxMargin = oldParent - (origin + length)

        var totalFlex: CGFloat = 0
        var flexCount: CGFloat = 0
        if flexMin { totalFlex += minMargin; flexCount += 1 }
        if flexLength { totalFlex += length; flexCount += 1 }
        if flexMax { totalFlex += maxMargin; flexCount += 1 }

        guard flexCount > 0 else { return (origin, length) }

        var newOrigin = origin
        var newLength = length

        if totalFlex > 0 {
            if flexMin {
                newOrigin += delta * (minMargin / totalFlex)
            }
            if flexLength {
                newLength += delta * (length / totalFlex)
            }
        } else {
            let share = delta / flexCount
            if flexMin { newOrigin += share }
            if flexLength { newLength += share }
        }

        return (newOrigin, max(0, newLength))
    }

    // MARK: - Safe Area

    open var safeAreaInsets: UIEdgeInsets {
        guard let parent = superview else {
            return _viewController?.additionalSafeAreaInsets ?? .zero
        }
        return _computeSafeAreaInsets(parentSafe: parent.safeAreaInsets, parentBounds: parent.bounds)
    }

    internal func _computeSafeAreaInsets(parentSafe: UIEdgeInsets, parentBounds: CGRect) -> UIEdgeInsets {
        let f = frame

        var top = max(0, min(f.height, (parentBounds.minY + parentSafe.top) - f.minY))
        var left = max(0, min(f.width, (parentBounds.minX + parentSafe.left) - f.minX))
        var bottom = max(0, min(f.height, f.maxY - (parentBounds.maxY - parentSafe.bottom)))
        var right = max(0, min(f.width, f.maxX - (parentBounds.maxX - parentSafe.right)))

        if let additional = _viewController?.additionalSafeAreaInsets {
            top += additional.top
            left += additional.left
            bottom += additional.bottom
            right += additional.right
        }
        return UIEdgeInsets(top: top, left: left, bottom: bottom, right: right)
    }

    open func safeAreaInsetsDidChange() {}

    internal func _updateSafeAreaInsetsIfNeeded(boundsChanged: Bool = false) {
        let current = safeAreaInsets
        let changed = (current != _lastSafeAreaInsets)
        if changed {
            _lastSafeAreaInsets = current
            safeAreaInsetsDidChange()
            _viewController?.viewSafeAreaInsetsDidChange()
            setNeedsLayout()
        }
        guard changed || boundsChanged else { return }
        let myBounds = bounds
        for child in subviews {
            child._updateSafeAreaInsetsFromParent(parentSafe: current, parentBounds: myBounds)
        }
    }

    internal func _updateSafeAreaInsetsFromParent(parentSafe: UIEdgeInsets, parentBounds: CGRect) {
        let current = _computeSafeAreaInsets(parentSafe: parentSafe, parentBounds: parentBounds)
        guard current != _lastSafeAreaInsets else { return }
        _lastSafeAreaInsets = current
        safeAreaInsetsDidChange()
        _viewController?.viewSafeAreaInsetsDidChange()
        setNeedsLayout()
        let myBounds = bounds
        for child in subviews {
            child._updateSafeAreaInsetsFromParent(parentSafe: current, parentBounds: myBounds)
        }
    }

    // MARK: - Traits

    open var traitCollection: UITraitCollection {
        let base = superview?.traitCollection ?? UIScreen.main.traitCollection
        if overrideUserInterfaceStyle != .unspecified && base.userInterfaceStyle != overrideUserInterfaceStyle {
            return UITraitCollection(traitsFrom: [base, UITraitCollection(userInterfaceStyle: overrideUserInterfaceStyle)])
        }
        return base
    }

    /// Resolves this view's effective trait collection from its parent's traits without walking up `superview`.
    open func _openPeachResolveTraitCollection(from parentTraits: UITraitCollection) -> UITraitCollection {
        if overrideUserInterfaceStyle != .unspecified && parentTraits.userInterfaceStyle != overrideUserInterfaceStyle {
            return UITraitCollection(traitsFrom: [parentTraits, UITraitCollection(userInterfaceStyle: overrideUserInterfaceStyle)])
        }
        return parentTraits
    }

    open func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        _applyResolvedBackgroundColor()
    }

    internal func _propagateTraitCollectionChange(previous: UITraitCollection?) {
        let current = traitCollection
        _cachedTraitCollection = current
        guard current != previous else { return }
        current.performAsCurrent {
            traitCollectionDidChange(previous)
            _viewController?.traitCollectionDidChange(previous)
        }
        // UIKit notes which traits these read and runs them again when one changes.
        setNeedsLayout()
        if hasDrawn { setNeedsDisplay() }
        for child in subviews {
            child._propagateTraitCollectionChange(parentTraits: current)
        }
    }

    internal func _propagateTraitCollectionChange(parentTraits: UITraitCollection) {
        let previous = _cachedTraitCollection
        let current = _openPeachResolveTraitCollection(from: parentTraits)
        guard current != previous else { return }
        _cachedTraitCollection = current
        current.performAsCurrent {
            traitCollectionDidChange(previous)
            _viewController?.traitCollectionDidChange(previous)
        }
        // UIKit notes which traits these read and runs them again when one changes.
        setNeedsLayout()
        if hasDrawn { setNeedsDisplay() }
        for child in subviews {
            child._propagateTraitCollectionChange(parentTraits: current)
        }
    }

    // MARK: - Sizing

    open var intrinsicContentSize: CGSize {
        CGSize(width: UIView.noIntrinsicMetric, height: UIView.noIntrinsicMetric)
    }

    /// Makes this view or one inside it give up being first responder.
    @discardableResult
    open func endEditing(_ force: Bool) -> Bool {
        guard let first = UIKeyboardState.shared.firstResponder as? UIView, first.isDescendant(of: self) else { return true }
        return first.resignFirstResponder() || force
    }

    open func invalidateIntrinsicContentSize() {
        if !translatesAutoresizingMaskIntoConstraints { _constraintsChanged() }
    }

    /// Asked before a recognizer of this view begins.
    open func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool { true }

    /// A copy of what the view shows now, or nil when part of it is drawn outside the layers, as a web page is.
    open func snapshotView(afterScreenUpdates afterUpdates: Bool) -> UIView? {
        if afterUpdates { layoutIfNeeded() }
        guard !_containsForeignContent else { return nil }
        let copy = layer._openPeachStillCopy()
        let view = UIView(frame: bounds)
        view.layer.addSublayer(copy)
        copy.frame = view.bounds
        return view
    }

    /// False for a view that only holds others, which leaves touches between them to what is behind it.
    open var _takesTouchesItself: Bool { true }

    /// True for a view that something other than the layers draws.
    open var _drawsOutsideLayers: Bool { false }
    private var _containsForeignContent: Bool { _drawsOutsideLayers || subviews.contains(where: \._containsForeignContent) }

    /// Pixels are made by the engine and cannot be read back here, so this reports that it drew nothing.
    @discardableResult
    open func drawHierarchy(in rect: CGRect, afterScreenUpdates afterUpdates: Bool) -> Bool { false }

    // MARK: - Accessibility

    open override var accessibilityFrame: CGRect {
        get { _accessibility?.frame ?? UIAccessibility.convertToScreenCoordinates(bounds, in: self) }
        set { super.accessibilityFrame = newValue }
    }

    open func sizeThatFits(_ size: CGSize) -> CGSize {
        bounds.size
    }

    open func sizeToFit() {
        let fitting = sizeThatFits(bounds.size)
        frame = CGRect(origin: frame.origin, size: fitting)
    }

    // MARK: - Coordinate Conversion

    // Without a view these convert to and from the window.

    open func convert(_ point: CGPoint, to view: UIView?) -> CGPoint {
        layer.convert(point, to: (view ?? window)?.layer)
    }

    open func convert(_ point: CGPoint, from view: UIView?) -> CGPoint {
        layer.convert(point, from: (view ?? window)?.layer)
    }

    open func convert(_ rect: CGRect, to view: UIView?) -> CGRect {
        layer.convert(rect, to: (view ?? window)?.layer)
    }

    open func convert(_ rect: CGRect, from view: UIView?) -> CGRect {
        layer.convert(rect, from: (view ?? window)?.layer)
    }

    // MARK: - Hit Testing (hooks for T5; `event` is `Any?` until T5 adds `UIEvent`)

    open func point(inside point: CGPoint, with event: Any? = nil) -> Bool {
        bounds.contains(point)
    }

    open func hitTest(_ point: CGPoint, with event: Any? = nil) -> UIView? {
        guard isUserInteractionEnabled, !isHidden, alpha > 0.01 else { return nil }
        guard self.point(inside: point, with: event) else { return nil }
        for child in subviews.reversed() {
            let converted = convert(point, to: child)
            if let hit = child.hitTest(converted, with: event) {
                return hit
            }
        }
        return _takesTouchesItself ? self : nil
    }

    // MARK: - Drawing & CALayerDelegate

    open func setNeedsDisplay() {
        layer.setNeedsDisplay()
    }

    open func draw(_ rect: CGRect) {}

    nonisolated public func draw(_ layer: CALayer, in ctx: CGContext) {
        nonisolated(unsafe) let unsafeCtx = ctx
        let drawBounds = layer.bounds
        MainActor.assumeIsolated {
            UIGraphicsPushContext(unsafeCtx)
            defer { UIGraphicsPopContext() }
            self.hasDrawn = true
            self.traitCollection.performAsCurrent {
                self.draw(drawBounds)
            }
        }
    }

    nonisolated public func layoutSublayers(of layer: CALayer) {
        MainActor.assumeIsolated {
            self._performLayoutFromLayer()
        }
    }

    nonisolated public func action(for layer: CALayer, forKey event: String) -> (any CAAction)? {
        _ = layer
        _ = event
        return UIView._isInsideAnimationBlock ? nil : NSNull()
    }

    // MARK: - Block Animation Convenience

    nonisolated(unsafe) private static var _animationBlockDepth: Int = 0
    nonisolated private static var _isInsideAnimationBlock: Bool { _animationBlockDepth > 0 }

    public class func animate(
        withDuration duration: TimeInterval,
        animations: () -> Void,
        completion: ((Bool) -> Void)? = nil
    ) {
        CATransaction.begin()
        CATransaction.setAnimationDuration(duration)
        if let completion {
            CATransaction.setCompletionBlock { completion(true) }
        }
        _animationBlockDepth += 1
        defer { _animationBlockDepth -= 1 }
        animations()
        CATransaction.commit()
    }

    // MARK: - OpenPeach Semantics Bridge

    /// Attaches OpenPeach commit semantics metadata to this view's backing `CALayer`
    /// so higher-level frameworks (e.g. `MapKit`, `SceneKit`) do not need to import `QuartzCore` directly.
    public func _openpeachSetLayerSemantics(
        role: UInt32 = OPCommitRole.none,
        textValue: String? = nil,
        title: String? = nil,
        actionTarget: String? = nil
    ) {
        layer.semantics = OPCommitSemantics(
            role: role,
            textValue: textValue,
            title: title,
            actionTarget: actionTarget
        )
    }
}
