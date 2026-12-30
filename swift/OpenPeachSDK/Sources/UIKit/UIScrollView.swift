import CoreGraphics
import Foundation
internal import OpenPeachCommit
import OpenPeachFoundation
import QuartzCore

// MARK: - Scroll Physics Constants & Pure Engine
//
// Ported verbatim from `packages/core/src/scroll-physics.ts`
// (plan: `.omo/plans/architecture-switch.md`, Track T5).
// All constants, rounding (`round3`), rubber-band formula (`applyRubberBand`,
// `applyRubberBandDrag`), and fixed sub-step inertial momentum / bounce spring
// (`stepScrollMomentum`) preserve the exact TypeScript semantics and provenance comments.

/// Configuration parameters for deterministic `UIScrollView` momentum and bounce-back physics.
/// Provenance: `ScrollPhysicsConfig` / `DEFAULT_SCROLL_PHYSICS` in `packages/core/src/scroll-physics.ts`.
public struct OpenPeachScrollPhysicsConfig: Equatable, Sendable {
    /// Exponential deceleration rate per millisecond (iOS normal = 0.998, fast = 0.99).
    public var decelerationRate: Double
    /// iOS rubber-band resistance constant (default 0.55).
    public var rubberBandFactor: Double
    /// Spring stiffness for rubber-band bounce-back (default 220).
    public var bounceStiffness: Double
    /// Spring damping for rubber-band bounce-back (default 30, critically damped for stiffness=220).
    public var bounceDamping: Double
    /// Mass for bounce-back spring (default 1).
    public var bounceMass: Double
    /// Velocity threshold (px/s) below which momentum settles to 0 (default 5).
    public var restVelocityThreshold: Double
    /// Overscroll displacement threshold (px) below which bounce snaps to boundary (default 0.25).
    public var restDisplacementThreshold: Double
    /// Maximum velocity clamp (px/s) to guard against extreme/malformed flicks (default 12000).
    public var maxVelocity: Double
    /// Fixed sub-step ceiling in seconds for numerical stability (default 1/120).
    public var maxSubStepSec: Double

    /// Exact defaults from `DEFAULT_SCROLL_PHYSICS` in `packages/core/src/scroll-physics.ts`.
    public static let `default` = OpenPeachScrollPhysicsConfig(
        decelerationRate: 0.998,
        rubberBandFactor: 0.55,
        bounceStiffness: 220,
        bounceDamping: 30,
        bounceMass: 1,
        restVelocityThreshold: 5,
        restDisplacementThreshold: 0.25,
        maxVelocity: 12000,
        maxSubStepSec: 1.0 / 120.0
    )

    public init(
        decelerationRate: Double = 0.998,
        rubberBandFactor: Double = 0.55,
        bounceStiffness: Double = 220,
        bounceDamping: Double = 30,
        bounceMass: Double = 1,
        restVelocityThreshold: Double = 5,
        restDisplacementThreshold: Double = 0.25,
        maxVelocity: Double = 12000,
        maxSubStepSec: Double = 1.0 / 120.0
    ) {
        self.decelerationRate = decelerationRate
        self.rubberBandFactor = rubberBandFactor
        self.bounceStiffness = bounceStiffness
        self.bounceDamping = bounceDamping
        self.bounceMass = bounceMass
        self.restVelocityThreshold = restVelocityThreshold
        self.restDisplacementThreshold = restDisplacementThreshold
        self.maxVelocity = maxVelocity
        self.maxSubStepSec = maxSubStepSec
    }
}

/// 1-D scroll axis momentum state matching `ScrollMomentumState` in `packages/core/src/scroll-physics.ts`.
public struct OpenPeachScrollMomentumState: Equatable, Sendable {
    /// Current scroll offset in logical points (may be < minScroll or > maxScroll during overscroll).
    public var offset: Double
    /// Current scroll velocity in logical points per second.
    public var velocity: Double
    /// Minimum valid scroll offset (typically `-adjustedContentInset.top` or `.left`).
    public var minScroll: Double
    /// Maximum valid scroll offset (>= minScroll).
    public var maxScroll: Double
    /// Viewport dimension along the scroll axis (used for rubber-band resistance).
    public var viewportSize: Double
    /// True when velocity and overscroll have deterministically settled.
    public var settled: Bool
    /// True while user pointer/touch is actively dragging.
    public var dragging: Bool

    public init(
        offset: Double,
        velocity: Double,
        minScroll: Double,
        maxScroll: Double,
        viewportSize: Double,
        settled: Bool = false,
        dragging: Bool = false
    ) {
        self.offset = offset
        self.velocity = velocity
        self.minScroll = minScroll
        self.maxScroll = maxScroll
        self.viewportSize = viewportSize
        self.settled = settled
        self.dragging = dragging
    }
}

/// Pure deterministic scroll physics functions ported from `packages/core/src/scroll-physics.ts`.
public enum OpenPeachScrollPhysics {
    private static func sanitizeNumber(_ value: Double, fallback: Double = 0) -> Double {
        value.isFinite ? value : fallback
    }

    private static func cleanZero(_ value: Double) -> Double {
        abs(value) < 1e-9 ? 0 : value
    }

    /// Matches JavaScript `Math.round(value * 1000) / 1000` with `cleanZero`.
    private static func round3(_ value: Double) -> Double {
        cleanZero(floor(value * 1000.0 + 0.5) / 1000.0)
    }

    private static func sign(_ value: Double) -> Double {
        if value > 0 { return 1 }
        if value < 0 { return -1 }
        return 0
    }

    private static func sanitizeRubberBandFactor(_ factor: Double) -> Double {
        factor.isFinite && factor > 0 ? min(factor, 1.0) : 0.55
    }

    /// Unrounded `applyRubberBand` for a sanitized dimension `d` and factor `c`.
    private static func rubberBand(_ overscroll: Double, _ d: Double, _ c: Double) -> Double {
        sign(overscroll) * (1.0 - 1.0 / ((abs(overscroll) * c) / d + 1.0)) * d
    }

    /// Inverse of `rubberBand`: the raw finger overscroll that bands to `banded` (`|banded| < d`).
    private static func inverseRubberBand(_ banded: Double, _ d: Double, _ c: Double) -> Double {
        let magnitude = abs(banded)
        return (sign(banded) * (d / c) * magnitude) / (d - magnitude)
    }

    /// iOS UIScrollView-style rubber-band mapping:
    ///   `f(x) = sign(x) * (1 - 1 / ((|x| * c / d) + 1)) * d`
    /// Strictly monotonic, bounded asymptotically by `dimension`.
    /// Provenance: `applyRubberBand` in `packages/core/src/scroll-physics.ts`.
    public static func applyRubberBand(
        overscroll: Double,
        dimension: Double,
        factor: Double = OpenPeachScrollPhysicsConfig.default.rubberBandFactor
    ) -> Double {
        guard overscroll.isFinite && overscroll != 0 else { return 0 }
        let d = dimension.isFinite && dimension > 0 ? dimension : 100.0
        return round3(rubberBand(overscroll, d, sanitizeRubberBandFactor(factor)))
    }

    /// Path-independent rubber-band drag past `[minScroll, maxScroll]`.
    /// Provenance: `applyRubberBandDrag` in `packages/core/src/scroll-physics.ts`.
    public static func applyRubberBandDrag(
        currentOffset: Double,
        delta: Double,
        minScroll: Double,
        maxScroll: Double,
        viewportSize: Double,
        factor: Double = OpenPeachScrollPhysicsConfig.default.rubberBandFactor
    ) -> Double {
        let safeMin = sanitizeNumber(minScroll, fallback: 0)
        let safeMax = max(safeMin, sanitizeNumber(maxScroll, fallback: safeMin))
        let safeOffset = sanitizeNumber(currentOffset, fallback: safeMin)
        let safeDelta = sanitizeNumber(delta, fallback: 0)
        let safeViewport = viewportSize.isFinite && viewportSize > 0 ? viewportSize : 100.0

        if safeDelta == 0 { return safeOffset }

        let c = sanitizeRubberBandFactor(factor)
        let maxOverscroll = safeViewport * 0.85
        let rawOffset: Double
        if safeOffset < safeMin {
            rawOffset = safeMin + inverseRubberBand(max(safeOffset - safeMin, -maxOverscroll), safeViewport, c)
        } else if safeOffset > safeMax {
            rawOffset = safeMax + inverseRubberBand(min(safeOffset - safeMax, maxOverscroll), safeViewport, c)
        } else {
            rawOffset = safeOffset
        }
        let rawNext = rawOffset + safeDelta

        if rawNext < safeMin {
            return round3(safeMin + max(-maxOverscroll, rubberBand(rawNext - safeMin, safeViewport, c)))
        }
        if rawNext > safeMax {
            return round3(safeMax + min(maxOverscroll, rubberBand(rawNext - safeMax, safeViewport, c)))
        }
        return round3(rawNext)
    }

    /// Deterministically advances inertial scroll momentum and rubber-band bounce-back
    /// by `dtSec` seconds using fixed sub-stepping.
    /// Provenance: `stepScrollMomentum` in `packages/core/src/scroll-physics.ts`.
    public static func stepScrollMomentum(
        _ state: OpenPeachScrollMomentumState,
        dtSec: Double,
        config: OpenPeachScrollPhysicsConfig = .default
    ) -> OpenPeachScrollMomentumState {
        let minScroll = sanitizeNumber(state.minScroll, fallback: 0)
        let maxScroll = max(minScroll, sanitizeNumber(state.maxScroll, fallback: minScroll))
        let viewportSize = state.viewportSize.isFinite && state.viewportSize > 0 ? state.viewportSize : 100.0

        var offset = sanitizeNumber(state.offset, fallback: minScroll)
        var velocity = sanitizeNumber(state.velocity, fallback: 0)
        if velocity > config.maxVelocity { velocity = config.maxVelocity }
        if velocity < -config.maxVelocity { velocity = -config.maxVelocity }

        let safeDt = sanitizeNumber(dtSec, fallback: 0)
        if safeDt <= 0 || state.dragging {
            let inBounds = offset >= minScroll && offset <= maxScroll
            let settled = !state.dragging && inBounds && abs(velocity) < config.restVelocityThreshold
            return OpenPeachScrollMomentumState(
                offset: round3(offset),
                velocity: settled ? 0 : round3(velocity),
                minScroll: minScroll,
                maxScroll: maxScroll,
                viewportSize: viewportSize,
                settled: settled,
                dragging: state.dragging
            )
        }

        let maxOverscroll = viewportSize * 0.85
        let clampedDt = min(safeDt, 0.25) // Prevent spiral-of-death on huge frame jumps
        let subSteps = max(1, Int(ceil(clampedDt / config.maxSubStepSec)))
        let stepSec = clampedDt / Double(subSteps)
        let stepMs = stepSec * 1000.0
        let decayFactor = pow(config.decelerationRate, stepMs)

        var settled = false

        for _ in 0..<subSteps {
            let belowMin = offset < minScroll
            let aboveMax = offset > maxScroll

            if belowMin || aboveMax {
                let boundary = belowMin ? minScroll : maxScroll
                let displacement = offset - boundary
                // Extra damping when moving further into overscroll so rubber-band turns around rapidly
                let movingOutward = displacement * velocity > 0
                let effectiveDamping = movingOutward ? config.bounceDamping * 2.4 : config.bounceDamping
                let accel = (-config.bounceStiffness * displacement - effectiveDamping * velocity) / config.bounceMass

                velocity += accel * stepSec
                offset += velocity * stepSec

                // Enforce physical rubber-band asymptote
                if offset < minScroll - maxOverscroll {
                    offset = minScroll - maxOverscroll
                    if velocity < 0 { velocity = 0 }
                } else if offset > maxScroll + maxOverscroll {
                    offset = maxScroll + maxOverscroll
                    if velocity > 0 { velocity = 0 }
                }

                if abs(offset - boundary) < config.restDisplacementThreshold
                    && abs(velocity) < config.restVelocityThreshold
                {
                    offset = boundary
                    velocity = 0
                    settled = true
                    break
                }
            } else {
                velocity *= decayFactor
                offset += velocity * stepSec

                if offset >= minScroll
                    && offset <= maxScroll
                    && abs(velocity) < config.restVelocityThreshold
                {
                    velocity = 0
                    settled = true
                    break
                }
            }
        }

        let finalOffset: Double
        if settled {
            if offset == minScroll {
                finalOffset = minScroll
            } else if offset == maxScroll {
                finalOffset = maxScroll
            } else {
                finalOffset = round3(offset)
            }
        } else {
            finalOffset = round3(offset)
        }

        return OpenPeachScrollMomentumState(
            offset: finalOffset,
            velocity: settled ? 0 : round3(velocity),
            minScroll: minScroll,
            maxScroll: maxScroll,
            viewportSize: viewportSize,
            settled: settled,
            dragging: false
        )
    }
}

// MARK: - UIScrollViewDelegate

@MainActor
public protocol UIScrollViewDelegate: AnyObject {
    func scrollViewDidScroll(_ scrollView: UIScrollView)
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView)
    func scrollViewWillEndDragging(
        _ scrollView: UIScrollView,
        withVelocity velocity: CGPoint,
        targetContentOffset: inout CGPoint
    )
    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool)
    func scrollViewWillBeginDecelerating(_ scrollView: UIScrollView)
    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView)
    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView)
    func viewForZooming(in scrollView: UIScrollView) -> UIView?
    func scrollViewWillBeginZooming(_ scrollView: UIScrollView, with view: UIView?)
    func scrollViewDidZoom(_ scrollView: UIScrollView)
    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat)
    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool
    func scrollViewDidScrollToTop(_ scrollView: UIScrollView)
    func scrollViewDidChangeAdjustedContentInset(_ scrollView: UIScrollView)
}

@MainActor
public extension UIScrollViewDelegate {
    func scrollViewDidScroll(_ scrollView: UIScrollView) {}
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {}
    func scrollViewWillEndDragging(
        _ scrollView: UIScrollView,
        withVelocity velocity: CGPoint,
        targetContentOffset: inout CGPoint
    ) {}
    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {}
    func scrollViewWillBeginDecelerating(_ scrollView: UIScrollView) {}
    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {}
    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {}
    func viewForZooming(in scrollView: UIScrollView) -> UIView? { nil }
    func scrollViewWillBeginZooming(_ scrollView: UIScrollView, with view: UIView?) {}
    func scrollViewDidZoom(_ scrollView: UIScrollView) {}
    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {}
    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool { true }
    func scrollViewDidScrollToTop(_ scrollView: UIScrollView) {}
    func scrollViewDidChangeAdjustedContentInset(_ scrollView: UIScrollView) {}
}

// MARK: - UIScrollView

/// Clean-room `UIScrollView` that scrolls child layers natively by updating `bounds.origin`
/// and runs deterministic iOS deceleration, rubber-band, and spring bounce-back physics.
@MainActor
open class UIScrollView: UIView {
    /// Deceleration rate per millisecond (ported from `packages/core/src/scroll-physics.ts`).
    public struct DecelerationRate: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: CGFloat
        public init(rawValue: CGFloat) { self.rawValue = rawValue }

        /// iOS normal deceleration rate per millisecond (`0.998`).
        public static let normal = DecelerationRate(rawValue: 0.998)
        /// iOS fast deceleration rate per millisecond (`0.99`).
        public static let fast = DecelerationRate(rawValue: 0.99)
    }

    public enum ContentInsetAdjustmentBehavior: Int, Equatable, Hashable, Sendable {
        case automatic = 0
        case scrollableAxes = 1
        case never = 2
        case always = 3
    }

    /// UIScrollView.h
    public enum KeyboardDismissMode: Int, Sendable {
        case none = 0
        case onDrag
        case interactive
        case onDragWithAccessory
        case interactiveWithAccessory
    }

    public enum IndicatorStyle: Int, Sendable {
        case `default` = 0
        case black
        case white
    }

    // MARK: - Public Properties

    open weak var delegate: (any UIScrollViewDelegate)?

    open var contentSize: CGSize = .zero

    open var contentInset: UIEdgeInsets = .zero

    open var contentInsetAdjustmentBehavior: ContentInsetAdjustmentBehavior = .automatic

    open var adjustedContentInset: UIEdgeInsets {
        let safe: UIEdgeInsets
        switch contentInsetAdjustmentBehavior {
        case .never:
            safe = .zero
        case .always, .automatic:
            safe = safeAreaInsets
        case .scrollableAxes:
            let s = safeAreaInsets
            let canH = contentSize.width > bounds.width || alwaysBounceHorizontal
            let canV = contentSize.height > bounds.height || alwaysBounceVertical
            safe = UIEdgeInsets(
                top: canV ? s.top : 0,
                left: canH ? s.left : 0,
                bottom: canV ? s.bottom : 0,
                right: canH ? s.right : 0
            )
        }
        return UIEdgeInsets(
            top: contentInset.top + safe.top,
            left: contentInset.left + safe.left,
            bottom: contentInset.bottom + safe.bottom,
            right: contentInset.right + safe.right
        )
    }

    /// Current scroll offset, backed directly by `bounds.origin` so child layers scroll natively.
    open var contentOffset: CGPoint {
        get { bounds.origin }
        set {
            let previous = bounds.origin
            guard newValue != previous else { return }
            bounds = CGRect(origin: newValue, size: bounds.size)
            delegate?.scrollViewDidScroll(self)
        }
    }

    open var isScrollEnabled: Bool = true {
        didSet {
            panGestureRecognizer.isEnabled = isScrollEnabled
        }
    }

    open var bounces: Bool = true
    open var alwaysBounceVertical: Bool = false
    open var alwaysBounceHorizontal: Bool = false
    open var isPagingEnabled: Bool = false
    open var decelerationRate: DecelerationRate = .normal
    open var showsVerticalScrollIndicator: Bool = true
    open var showsHorizontalScrollIndicator: Bool = true
    open var indicatorStyle: IndicatorStyle = .default
    open var keyboardDismissMode: KeyboardDismissMode = .none
    open var isDirectionalLockEnabled = false
    open var scrollsToTop = true
    open var delaysContentTouches = true
    open var canCancelContentTouches = true
    open var verticalScrollIndicatorInsets = UIEdgeInsets.zero
    open var horizontalScrollIndicatorInsets = UIEdgeInsets.zero
    open var scrollIndicatorInsets: UIEdgeInsets {
        get { verticalScrollIndicatorInsets }
        set { (verticalScrollIndicatorInsets, horizontalScrollIndicatorInsets) = (newValue, newValue) }
    }

    // MARK: - Zooming

    open var minimumZoomScale: CGFloat = 1 { didSet { updatePinch() } }
    open var maximumZoomScale: CGFloat = 1 { didSet { updatePinch() } }
    open var bouncesZoom = true
    public private(set) var isZooming = false
    public private(set) var isZoomBouncing = false
    private var _zoomScale: CGFloat = 1
    private var _pinch: UIPinchGestureRecognizer?
    private var pinchStart: CGFloat = 1

    /// Nil until the scales leave room to zoom.
    open var pinchGestureRecognizer: UIPinchGestureRecognizer? { _pinch }

    private func updatePinch() {
        guard minimumZoomScale < maximumZoomScale else {
            if let _pinch { removeGestureRecognizer(_pinch) }
            _pinch = nil
            return
        }
        guard _pinch == nil else { return }
        let pinch = UIPinchGestureRecognizer { [weak self] recognizer in
            if let pinch = recognizer as? UIPinchGestureRecognizer { self?.pinched(pinch) }
        }
        pinch._companion = panGestureRecognizer
        _pinch = pinch
        addGestureRecognizer(pinch)
    }

    open var zoomScale: CGFloat {
        get { _zoomScale }
        set { setZoomScale(newValue, animated: false) }
    }

    open func setZoomScale(_ scale: CGFloat, animated: Bool) {
        let middle = CGPoint(x: bounds.midX, y: bounds.midY)
        let limited = min(max(scale, minimumZoomScale), maximumZoomScale)
        animated ? UIView.animate(withDuration: 0.3) { zoom(to: limited, keeping: middle) } : zoom(to: limited, keeping: middle)
    }

    /// Shows `rect`, given in the zoomed view's coordinates, as large as it fits.
    open func zoom(to rect: CGRect, animated: Bool) {
        guard rect.width > 0, rect.height > 0 else { return }
        let scale = min(max(min(bounds.width / rect.width, bounds.height / rect.height), minimumZoomScale), maximumZoomScale)
        func change() {
            zoom(to: scale, keeping: contentOffset)
            contentOffset = limited(CGPoint(x: rect.midX * scale - bounds.width / 2, y: rect.midY * scale - bounds.height / 2))
        }
        animated ? UIView.animate(withDuration: 0.3) { change() } : change()
    }

    private func limited(_ offset: CGPoint) -> CGPoint {
        let (least, most) = (minimumContentOffset, maximumContentOffset)
        return CGPoint(x: min(max(offset.x, least.x), most.x), y: min(max(offset.y, least.y), most.y))
    }

    /// Scales the delegate's view and the content with it. `point` of the content stays where it shows.
    private func zoom(to scale: CGFloat, keeping point: CGPoint) {
        guard scale > 0, scale != _zoomScale, let view = delegate?.viewForZooming(in: self) else { return }
        let ratio = scale / _zoomScale
        _zoomScale = scale
        let origin = view.frame.origin
        view.transform = CGAffineTransform(scaleX: scale, y: scale)
        let frame = view.frame
        view.center = CGPoint(
            x: view.center.x + origin.x * ratio - frame.origin.x, y: view.center.y + origin.y * ratio - frame.origin.y)
        contentSize = CGSize(width: contentSize.width * ratio, height: contentSize.height * ratio)
        contentOffset = limited(CGPoint(
            x: point.x * ratio - (point.x - contentOffset.x), y: point.y * ratio - (point.y - contentOffset.y)))
        delegate?.scrollViewDidZoom(self)
    }

    private func pinched(_ pinch: UIPinchGestureRecognizer) {
        switch pinch.state {
        case .began:
            pinchStart = _zoomScale
            isZooming = true
            delegate?.scrollViewWillBeginZooming(self, with: delegate?.viewForZooming(in: self))
        case .changed:
            var scale = pinchStart * pinch.scale
            let nearest = min(max(scale, minimumZoomScale), maximumZoomScale)
            if scale != nearest {
                // Past a limit the content follows the way an overscrolled one does.
                let past = Double(scale / nearest - 1)
                scale = bouncesZoom
                    ? nearest * (1 + CGFloat(OpenPeachScrollPhysics.applyRubberBand(overscroll: past, dimension: 1))) : nearest
            }
            zoom(to: scale, keeping: pinch.location(in: self))
        case .ended, .cancelled:
            isZooming = false
            let nearest = min(max(_zoomScale, minimumZoomScale), maximumZoomScale)
            if nearest != _zoomScale {
                isZoomBouncing = true
                setZoomScale(nearest, animated: true)
                isZoomBouncing = false
            }
            delegate?.scrollViewDidEndZooming(self, with: delegate?.viewForZooming(in: self), atScale: _zoomScale)
        default: break
        }
    }

    // MARK: - Layout guides

    /// The content: constraints to it decide `contentSize`.
    public private(set) lazy var contentLayoutGuide = UILayoutGuide(.scrollContent, of: self)
    /// The part that shows, which does not move with the content.
    public private(set) lazy var frameLayoutGuide = UILayoutGuide(.scrollFrame, of: self)

    public private(set) var isTracking: Bool = false
    public private(set) var isDragging: Bool = false
    public private(set) var isDecelerating: Bool = false

    /// Underlying pan gesture recognizer driving interactive scrolling.
    public let panGestureRecognizer: UIPanGestureRecognizer

    // MARK: - Internal Physics State

    private var _velocity: CGPoint = .zero
    private var _lastPhysicsTimestamp: TimeInterval?
    private var _physicsTimer: OpenPeachRunLoop.Timer?

    private struct OffsetAnimation {
        let startOffset: CGPoint
        let targetOffset: CGPoint
        let startTimestamp: TimeInterval
        let duration: TimeInterval
        let isPaging: Bool
    }

    private var _offsetAnimation: OffsetAnimation?

    /// Current scroll velocity in points per second (positive increases `contentOffset`).
    public var currentScrollVelocity: CGPoint { _velocity }

    // MARK: - Initialization

    public override init(frame: CGRect) {
        self.panGestureRecognizer = UIPanGestureRecognizer()
        super.init(frame: frame)
        self.clipsToBounds = true
        self.panGestureRecognizer.addTarget(self) { [weak self] recognizer in
            guard let self, let pan = recognizer as? UIPanGestureRecognizer else { return }
            self._handlePan(pan)
        }
        self.addGestureRecognizer(self.panGestureRecognizer)
    }

    /// A drag along an axis that does not scroll is left to the views around this one.
    open override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard gestureRecognizer === panGestureRecognizer else { return super.gestureRecognizerShouldBegin(gestureRecognizer) }
        let moved = panGestureRecognizer.translation(in: self)
        return abs(moved.x) > abs(moved.y)
            ? _canScrollHorizontally || _canBounceHorizontally : _canScrollVertically || _canBounceVertically
    }

    open func scrollRectToVisible(_ rect: CGRect, animated: Bool) {
        let around = adjustedContentInset
        let seen = bounds.inset(by: around)
        var offset = contentOffset
        if rect.maxX > seen.maxX { offset.x += rect.maxX - seen.maxX }
        if rect.minX < seen.minX { offset.x += rect.minX - seen.minX }
        if rect.maxY > seen.maxY { offset.y += rect.maxY - seen.maxY }
        if rect.minY < seen.minY { offset.y += rect.minY - seen.minY }
        setContentOffset(limited(offset), animated: animated)
    }

    private func dismissesKeyboard(at point: CGPoint?) {
        let keyboard = UIKeyboardState.shared
        guard keyboard.isVisible else { return }
        switch keyboardDismissMode {
        case .none: return
        case .onDrag, .onDragWithAccessory: if point != nil { return }
        // The keyboard goes once the finger reaches it.
        case .interactive, .interactiveWithAccessory: guard let point, point.y >= keyboard.keyboardFrame.minY else { return }
        }
        _ = keyboard.activeResponder?.resignFirstResponder()
    }

    // MARK: - Scroll Bounds

    public var minimumContentOffset: CGPoint {
        let insets = adjustedContentInset
        return CGPoint(x: -insets.left, y: -insets.top)
    }

    public var maximumContentOffset: CGPoint {
        let insets = adjustedContentInset
        let minOffset = minimumContentOffset
        let maxX = max(minOffset.x, contentSize.width - bounds.width + insets.right)
        let maxY = max(minOffset.y, contentSize.height - bounds.height + insets.bottom)
        return CGPoint(x: maxX, y: maxY)
    }

    private var _canScrollHorizontally: Bool {
        let insets = adjustedContentInset
        return contentSize.width + insets.left + insets.right > bounds.width
    }

    private var _canScrollVertically: Bool {
        let insets = adjustedContentInset
        return contentSize.height + insets.top + insets.bottom > bounds.height
    }

    private var _canBounceHorizontally: Bool {
        bounces && (alwaysBounceHorizontal || _canScrollHorizontally)
    }

    private var _canBounceVertically: Bool {
        bounces && (alwaysBounceVertical || _canScrollVertically)
    }

    // MARK: - Programmatic Scrolling

    open func setContentOffset(_ contentOffset: CGPoint, animated: Bool) {
        _stopPhysicsTimer()
        _velocity = .zero

        if !animated {
            _offsetAnimation = nil
            isDecelerating = false
            _lastPhysicsTimestamp = nil
            self.contentOffset = contentOffset
            return
        }

        let start = self.contentOffset
        if start == contentOffset {
            _offsetAnimation = nil
            return
        }
        let now = _currentHostTime()
        _offsetAnimation = OffsetAnimation(
            startOffset: start,
            targetOffset: contentOffset,
            startTimestamp: now,
            duration: 0.3,
            isPaging: false
        )
        _lastPhysicsTimestamp = now
        _ensurePhysicsTimer(startingAt: now)
    }

    /// Starts deterministic deceleration/bounce from the current `contentOffset` with the given
    /// scroll velocity (points/sec, positive increases `contentOffset`) at `timestamp`.
    public func beginDecelerating(velocity: CGPoint, at timestamp: TimeInterval) {
        _offsetAnimation = nil
        _velocity = velocity
        _lastPhysicsTimestamp = timestamp
        isDecelerating = true
        delegate?.scrollViewWillBeginDecelerating(self)
        _ensurePhysicsTimer(startingAt: timestamp)
    }

    /// Immediately arrests active deceleration or offset animation on touch-down,
    /// matching real iOS `UIScrollView` coasting-arrest semantics.
    /// Returns `true` when deceleration was active and has now been stopped.
    @discardableResult
    internal func _arrestDecelerationForTouch() -> Bool {
        guard isDecelerating else { return false }
        _stopPhysicsTimer()
        _offsetAnimation = nil
        _velocity = .zero
        isDecelerating = false
        _lastPhysicsTimestamp = nil
        delegate?.scrollViewDidEndDecelerating(self)
        return true
    }

    // MARK: - Deterministic Physics Step

    /// Deterministically advances scroll momentum, rubber-band bounce-back, or animated
    /// `setContentOffset(_:animated:)` to `timestamp` (seconds).
    /// Returns `true` while motion is still active, or `false` once settled.
    @discardableResult
    public func stepScrollPhysics(at timestamp: TimeInterval) -> Bool {
        if isDragging {
            _lastPhysicsTimestamp = timestamp
            return false
        }

        if let anim = _offsetAnimation {
            let elapsed = max(0, timestamp - anim.startTimestamp)
            let progress = anim.duration > 0 ? min(1.0, elapsed / anim.duration) : 1.0
            // Smooth cubic ease-out: 1 - (1 - t)^3
            let eased = 1.0 - pow(1.0 - progress, 3.0)
            let nextX = anim.startOffset.x + (anim.targetOffset.x - anim.startOffset.x) * CGFloat(eased)
            let nextY = anim.startOffset.y + (anim.targetOffset.y - anim.startOffset.y) * CGFloat(eased)
            _lastPhysicsTimestamp = timestamp
            contentOffset = CGPoint(x: nextX, y: nextY)

            if progress >= 1.0 {
                _offsetAnimation = nil
                isDecelerating = false
                _stopPhysicsTimer()
                if anim.isPaging {
                    delegate?.scrollViewDidEndDecelerating(self)
                } else {
                    delegate?.scrollViewDidEndScrollingAnimation(self)
                }
                return false
            }
            return true
        }

        let minOff = minimumContentOffset
        let maxOff = maximumContentOffset
        let isOverscrolled = contentOffset.x < minOff.x
            || contentOffset.x > maxOff.x
            || contentOffset.y < minOff.y
            || contentOffset.y > maxOff.y

        if !isDecelerating {
            if bounces && isOverscrolled {
                isDecelerating = true
                _lastPhysicsTimestamp = timestamp
                return true
            }
            return false
        }

        let dt: Double
        if let last = _lastPhysicsTimestamp {
            dt = max(0, timestamp - last)
        } else {
            dt = 0
        }
        _lastPhysicsTimestamp = timestamp

        return _stepMomentum(dtSec: dt)
    }

    /// Deterministically advances scroll momentum/bounce-back by `deltaTime` seconds.
    @discardableResult
    public func stepScrollPhysics(deltaTime dt: TimeInterval) -> Bool {
        if let last = _lastPhysicsTimestamp {
            return stepScrollPhysics(at: last + max(0, dt))
        }
        let base: TimeInterval = 0
        _lastPhysicsTimestamp = base
        return stepScrollPhysics(at: base + max(0, dt))
    }

    private func _stepMomentum(dtSec: Double) -> Bool {
        let minOff = minimumContentOffset
        let maxOff = maximumContentOffset
        var config = OpenPeachScrollPhysicsConfig.default
        config.decelerationRate = Double(decelerationRate.rawValue)

        let viewportW = bounds.width > 0 ? Double(bounds.width) : 100.0
        let viewportH = bounds.height > 0 ? Double(bounds.height) : 100.0

        var nextX = OpenPeachScrollPhysics.stepScrollMomentum(
            OpenPeachScrollMomentumState(
                offset: Double(contentOffset.x),
                velocity: Double(_velocity.x),
                minScroll: Double(minOff.x),
                maxScroll: Double(maxOff.x),
                viewportSize: viewportW,
                settled: false,
                dragging: false
            ),
            dtSec: dtSec,
            config: config
        )

        var nextY = OpenPeachScrollPhysics.stepScrollMomentum(
            OpenPeachScrollMomentumState(
                offset: Double(contentOffset.y),
                velocity: Double(_velocity.y),
                minScroll: Double(minOff.y),
                maxScroll: Double(maxOff.y),
                viewportSize: viewportH,
                settled: false,
                dragging: false
            ),
            dtSec: dtSec,
            config: config
        )

        if !_canBounceHorizontally {
            if nextX.offset < Double(minOff.x) {
                nextX.offset = Double(minOff.x)
                nextX.velocity = 0
                nextX.settled = true
            } else if nextX.offset > Double(maxOff.x) {
                nextX.offset = Double(maxOff.x)
                nextX.velocity = 0
                nextX.settled = true
            }
        }

        if !_canBounceVertically {
            if nextY.offset < Double(minOff.y) {
                nextY.offset = Double(minOff.y)
                nextY.velocity = 0
                nextY.settled = true
            } else if nextY.offset > Double(maxOff.y) {
                nextY.offset = Double(maxOff.y)
                nextY.velocity = 0
                nextY.settled = true
            }
        }

        _velocity = CGPoint(x: CGFloat(nextX.velocity), y: CGFloat(nextY.velocity))
        contentOffset = CGPoint(x: CGFloat(nextX.offset), y: CGFloat(nextY.offset))

        if nextX.settled && nextY.settled {
            isDecelerating = false
            _velocity = .zero
            _stopPhysicsTimer()
            delegate?.scrollViewDidEndDecelerating(self)
            return false
        }
        return true
    }

    // MARK: - Interactive Pan Handling

    private func _handlePan(_ pan: UIPanGestureRecognizer) {
        guard isScrollEnabled else { return }

        switch pan.state {
        case .began:
            _stopPhysicsTimer()
            _offsetAnimation = nil
            isDecelerating = false
            _velocity = .zero
            isTracking = true
            isDragging = true
            delegate?.scrollViewWillBeginDragging(self)
            dismissesKeyboard(at: nil)
            _applyPanDelta(pan)

        case .changed:
            dismissesKeyboard(at: pan.location(in: nil))
            _applyPanDelta(pan)

        case .ended, .cancelled:
            _applyPanDelta(pan)
            isTracking = false
            isDragging = false

            let rawPanVel = pan.velocity(in: self)
            var scrollVel = CGPoint(
                x: (_canScrollHorizontally || _canBounceHorizontally) ? -rawPanVel.x : 0,
                y: (_canScrollVertically || _canBounceVertically) ? -rawPanVel.y : 0
            )
            if pan.state == .cancelled {
                scrollVel = .zero
            }

            let minOff = minimumContentOffset
            let maxOff = maximumContentOffset
            var targetOffset = _projectedTargetOffset(from: contentOffset, velocity: scrollVel)

            if isPagingEnabled {
                targetOffset = _snappedPageOffset(from: contentOffset, velocity: scrollVel, minOff: minOff, maxOff: maxOff)
            }

            delegate?.scrollViewWillEndDragging(
                self,
                withVelocity: CGPoint(x: scrollVel.x / 1000.0, y: scrollVel.y / 1000.0),
                targetContentOffset: &targetOffset
            )

            let overscrolled = contentOffset.x < minOff.x
                || contentOffset.x > maxOff.x
                || contentOffset.y < minOff.y
                || contentOffset.y > maxOff.y
            let restThreshold = CGFloat(OpenPeachScrollPhysicsConfig.default.restVelocityThreshold)
            let hasVelocity = abs(scrollVel.x) >= restThreshold || abs(scrollVel.y) >= restThreshold
            let needsPagingMove = isPagingEnabled && targetOffset != contentOffset
            let willDecelerate = hasVelocity || overscrolled || needsPagingMove

            delegate?.scrollViewDidEndDragging(self, willDecelerate: willDecelerate)

            if willDecelerate {
                let timestamp = pan._lastTouchTimestamp
                _lastPhysicsTimestamp = timestamp
                isDecelerating = true
                delegate?.scrollViewWillBeginDecelerating(self)

                if needsPagingMove {
                    _offsetAnimation = OffsetAnimation(
                        startOffset: contentOffset,
                        targetOffset: targetOffset,
                        startTimestamp: timestamp,
                        duration: 0.3,
                        isPaging: true
                    )
                    _velocity = .zero
                } else {
                    _velocity = scrollVel
                }
                _ensurePhysicsTimer(startingAt: timestamp)
            } else {
                _velocity = .zero
            }

        case .possible, .failed:
            break
        }
    }

    private func _applyPanDelta(_ pan: UIPanGestureRecognizer) {
        let translation = pan.translation(in: self)
        pan.setTranslation(.zero, in: self)
        guard translation.x != 0 || translation.y != 0 else { return }

        // Dragging finger down (+y) scrolls toward top (-contentOffset.y).
        let deltaX = Double(-translation.x)
        let deltaY = Double(-translation.y)

        let minOff = minimumContentOffset
        let maxOff = maximumContentOffset
        let viewportW = bounds.width > 0 ? Double(bounds.width) : 100.0
        let viewportH = bounds.height > 0 ? Double(bounds.height) : 100.0

        var nextX = Double(contentOffset.x)
        if _canBounceHorizontally {
            nextX = OpenPeachScrollPhysics.applyRubberBandDrag(
                currentOffset: nextX,
                delta: deltaX,
                minScroll: Double(minOff.x),
                maxScroll: Double(maxOff.x),
                viewportSize: viewportW
            )
        } else if _canScrollHorizontally {
            nextX = max(Double(minOff.x), min(Double(maxOff.x), nextX + deltaX))
        }

        var nextY = Double(contentOffset.y)
        if _canBounceVertically {
            nextY = OpenPeachScrollPhysics.applyRubberBandDrag(
                currentOffset: nextY,
                delta: deltaY,
                minScroll: Double(minOff.y),
                maxScroll: Double(maxOff.y),
                viewportSize: viewportH
            )
        } else if _canScrollVertically {
            nextY = max(Double(minOff.y), min(Double(maxOff.y), nextY + deltaY))
        }

        contentOffset = CGPoint(x: CGFloat(nextX), y: CGFloat(nextY))
    }

    private func _projectedTargetOffset(from offset: CGPoint, velocity: CGPoint) -> CGPoint {
        let d = Double(decelerationRate.rawValue)
        guard d > 0 && d < 1 else { return offset }
        // Integral of v * d^(1000 * t) dt from 0 to infinity = v / (-1000 * ln(d))
        let factor = -1.0 / (1000.0 * log(d))
        let minOff = minimumContentOffset
        let maxOff = maximumContentOffset
        let projX = max(Double(minOff.x), min(Double(maxOff.x), Double(offset.x) + Double(velocity.x) * factor))
        let projY = max(Double(minOff.y), min(Double(maxOff.y), Double(offset.y) + Double(velocity.y) * factor))
        return CGPoint(x: CGFloat(projX), y: CGFloat(projY))
    }

    private func _snappedPageOffset(
        from offset: CGPoint,
        velocity: CGPoint,
        minOff: CGPoint,
        maxOff: CGPoint
    ) -> CGPoint {
        var targetX = offset.x
        if bounds.width > 0 && _canScrollHorizontally {
            let pageW = bounds.width
            var page = round((offset.x - minOff.x) / pageW)
            if velocity.x > 250 { page = ceil((offset.x - minOff.x) / pageW) }
            else if velocity.x < -250 { page = floor((offset.x - minOff.x) / pageW) }
            targetX = max(minOff.x, min(maxOff.x, minOff.x + page * pageW))
        }
        var targetY = offset.y
        if bounds.height > 0 && _canScrollVertically {
            let pageH = bounds.height
            var page = round((offset.y - minOff.y) / pageH)
            if velocity.y > 250 { page = ceil((offset.y - minOff.y) / pageH) }
            else if velocity.y < -250 { page = floor((offset.y - minOff.y) / pageH) }
            targetY = max(minOff.y, min(maxOff.y, minOff.y + page * pageH))
        }
        return CGPoint(x: targetX, y: targetY)
    }

    // MARK: - RunLoop Timer Integration

    private func _ensurePhysicsTimer(startingAt timestamp: TimeInterval) {
        _stopPhysicsTimer()
        let interval = 1.0 / 60.0
        let timer = OpenPeachRunLoop.Timer(fireTime: timestamp + interval, interval: interval) { [weak self] timer in
            MainActor.assumeIsolated {
                guard let self else {
                    timer.invalidate()
                    return
                }
                let now = self._currentHostTime()
                let stepTime = now > (self._lastPhysicsTimestamp ?? -1) ? now : ((self._lastPhysicsTimestamp ?? timestamp) + interval)
                let stillActive = self.stepScrollPhysics(at: stepTime)
                if !stillActive {
                    timer.invalidate()
                    if self._physicsTimer === timer {
                        self._physicsTimer = nil
                    }
                }
            }
        }
        _physicsTimer = timer
        OpenPeachRunLoop.main.add(timer)
    }

    private func _stopPhysicsTimer() {
        if let timer = _physicsTimer {
            timer.invalidate()
            OpenPeachRunLoop.main.remove(timer)
            _physicsTimer = nil
        }
    }

    private func _currentHostTime() -> Double {
        var frameClock = op_frame_clock_t()
        if op_frame_clock(&frameClock) == Int32(OP_STATUS_OK) {
            return frameClock.timestamp
        }
        return op_clock_now()
    }
}
