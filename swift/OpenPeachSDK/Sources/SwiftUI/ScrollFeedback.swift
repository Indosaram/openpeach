import CoreGraphics
import Foundation
import OpenPeachFoundation
import QuartzCore
import UIKit

// MARK: - Indicators

/// The bars that show where a scroll view is. Shown while it scrolls or when asked for, then faded out.
@MainActor
internal final class _ScrollIndicators {
    // Flutter's CupertinoScrollbar (packages/flutter/lib/src/cupertino/scrollbar.dart), which took them
    // from iOS with the view hierarchy debugger.
    private static let thickness: CGFloat = 3
    private static let margin: CGFloat = 3
    private static let minimumLength: CGFloat = 36
    private static let timeToFade = 1.2
    private static let fadeDuration = 0.25
    private static let lightColor = CGColor(red: 0, green: 0, blue: 0, alpha: 0x59 / 255.0)
    private static let darkColor = CGColor(red: 1, green: 1, blue: 1, alpha: 0x80 / 255.0)

    let vertical = CALayer()
    let horizontal = CALayer()
    private(set) var isShown = false
    private var timer: OpenPeachRunLoop.Timer?

    init(in view: UIView) {
        for bar in [vertical, horizontal] {
            bar.cornerRadius = Self.thickness / 2
            // Above everything the scroll view shows.
            bar.zPosition = 1000
            bar.opacity = 0
            view.layer.addSublayer(bar)
        }
    }

    func show(in view: _HostedScrollView) {
        place(in: view)
        guard !(vertical.isHidden && horizontal.isHidden) else { return }
        isShown = true
        for bar in [vertical, horizontal] {
            bar.removeAnimation(forKey: "fade")
            bar.opacity = 1
        }
        timer?.invalidate()
        let timer = OpenPeachRunLoop.Timer(fireTime: CACurrentMediaTime() + Self.timeToFade, interval: 0) { [weak self] _ in
            MainActor.assumeIsolated { self?.fade() }
        }
        self.timer = timer
        OpenPeachRunLoop.main.add(timer)
    }

    private func fade() {
        isShown = false
        for bar in [vertical, horizontal] {
            let fade = CABasicAnimation(keyPath: "opacity")
            (fade.fromValue, fade.toValue, fade.duration) = (1, 0, Self.fadeDuration)
            bar.opacity = 0
            bar.add(fade, forKey: "fade")
        }
    }

    func place(in view: _HostedScrollView) {
        let color = view.traitCollection.userInterfaceStyle == .dark ? Self.darkColor : Self.lightColor
        let (offset, room, content, safe) = (view.contentOffset, view.bounds.size, view.contentSize, view.safeAreaContentInsets)
        func bar(_ length: CGFloat, _ total: CGFloat, _ position: CGFloat) -> (start: CGFloat, length: CGFloat)? {
            guard length > 0, total > length + 0.5 else { return nil }
            let size = max(min(Self.minimumLength, length), length * length / total)
            return (min(max(position / (total - length), 0), 1) * (length - size), size)
        }
        let trackHeight = room.height - safe.top - safe.bottom - 2 * Self.margin
        let trackWidth = room.width - 2 * Self.margin
        let up = view.showsVerticalScrollIndicator ? bar(room.height, content.height, offset.y) : nil
        let across = view.showsHorizontalScrollIndicator ? bar(room.width, content.width, offset.x) : nil
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        vertical.isHidden = up == nil
        horizontal.isHidden = across == nil
        if let up {
            let scale = trackHeight / room.height
            vertical.frame = CGRect(
                x: offset.x + room.width - Self.margin - Self.thickness, y: offset.y + safe.top + Self.margin + up.start * scale,
                width: Self.thickness, height: up.length * scale)
            vertical.backgroundColor = color
        }
        if let across {
            let scale = trackWidth / room.width
            horizontal.frame = CGRect(
                x: offset.x + Self.margin + across.start * scale,
                y: offset.y + room.height - safe.bottom - Self.margin - Self.thickness,
                width: across.length * scale, height: Self.thickness)
            horizontal.backgroundColor = color
        }
        CATransaction.commit()
    }
}

/// When the scroll views inside should show their indicators unasked.
internal struct _ScrollIndicatorFlash {
    var onAppear = false
    /// The value whose changes trigger a flash, and whether another one equals it.
    var trigger: (value: Any, equals: (Any) -> Bool)?
}

public extension View {
    nonisolated func scrollIndicatorsFlash(onAppear: Bool) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.scrollIndicatorFlash.onAppear = onAppear }
    }

    nonisolated func scrollIndicatorsFlash<T: Equatable>(trigger value: T) -> _ContextModifierView<Self> {
        nonisolated(unsafe) let value = value
        return _ContextModifierView(content: self) {
            $0.scrollIndicatorFlash.trigger = (value, { ($0 as? T) == value })
        }
    }
}

// MARK: - Bouncing

public struct ScrollBounceBehavior: Equatable, Sendable {
    private enum Kind { case automatic, always, basedOnSize }
    private let kind: Kind
    public static let automatic = ScrollBounceBehavior(kind: .automatic)
    public static let always = ScrollBounceBehavior(kind: .always)
    public static let basedOnSize = ScrollBounceBehavior(kind: .basedOnSize)

    /// Apple's scroll views bounce along their own axes even when everything fits (read from the
    /// `UIScrollView` behind each, Mac Catalyst 27).
    internal func bouncesAlways(scrolls: Bool) -> Bool { scrolls && self != .basedOnSize }
}

public extension View {
    nonisolated func scrollBounceBehavior(_ behavior: ScrollBounceBehavior, axes: Axis.Set = [.vertical]) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { context in
            if axes.contains(.vertical) { context.verticalBounce = behavior }
            if axes.contains(.horizontal) { context.horizontalBounce = behavior }
        }
    }
}

// MARK: - Pull to refresh

public struct RefreshAction: Sendable {
    internal let action: @Sendable () async -> Void
    public func callAsFunction() async { await action() }
}

private struct RefreshKey: EnvironmentKey { static let defaultValue: RefreshAction? = nil }

public extension EnvironmentValues {
    /// What `refreshable` around this view runs.
    var refresh: RefreshAction? { self[RefreshKey.self] }
    internal var _refresh: RefreshAction? {
        get { self[RefreshKey.self] }
        set { self[RefreshKey.self] = newValue }
    }
}

public extension View {
    nonisolated func refreshable(action: @escaping @Sendable () async -> Void) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.environment._refresh = RefreshAction(action: action) }
    }
}

/// Runs a scroll view's refresh action once the content has been pulled down far enough.
@MainActor
internal final class _PullToRefresh {
    /// `UIRefreshControl().frame.height` of Apple's UIKit.
    static let height: CGFloat = 60

    var action: RefreshAction?
    var spinner: UIView?
    private(set) var isRefreshing = false
    private(set) var running: Task<Void, Never>?
    /// One pull refreshes once.
    private var isArmed = true

    func scrolled(_ view: _HostedScrollView) {
        let pulled = -view.contentOffset.y
        if !view.isDragging { isArmed = true }
        if action != nil, view.isDragging, isArmed, !isRefreshing, pulled >= Self.height { start(view) }
        place(in: view)
    }

    private func start(_ view: _HostedScrollView) {
        guard let action else { return }
        (isRefreshing, isArmed) = (true, false)
        view.contentInset.top += Self.height
        running = Task { @MainActor [weak self, weak view] in
            await action()
            guard let self else { return }
            isRefreshing = false
            guard let view else { return }
            view.contentInset.top -= Self.height
            if !view.isDragging, view.contentOffset.y < 0 { view.setContentOffset(.zero, animated: true) }
            place(in: view)
        }
    }

    /// The spinner sits right above the content and comes into view with the pull.
    func place(in view: _HostedScrollView) {
        guard let spinner else { return }
        let size = spinner.bounds.size
        let top = view.safeAreaContentInsets.top - Self.height
        spinner.center = CGPoint(x: view.contentOffset.x + view.bounds.width / 2, y: top + Self.height / 2)
        spinner.bounds.size = size
        spinner.alpha = isRefreshing ? 1 : min(max(-view.contentOffset.y / Self.height, 0), 1)
    }
}

// MARK: - Sheets

public struct _InteractiveDismissDisabledKey: PreferenceKey {
    public static var defaultValue: Bool { false }
    public static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

public extension View {
    /// Keeps a swipe down, or a tap beside it, from closing the sheet that shows this view.
    func interactiveDismissDisabled(_ isDisabled: Bool = true) -> _PreferenceModifierView<Self, _InteractiveDismissDisabledKey> {
        _PreferenceModifierView(content: self, value: isDisabled)
    }
}

/// Lets a finger pull a sheet down and close it.
@MainActor
internal final class _SheetPan: UIPanGestureRecognizer, UIGestureRecognizerDelegate {
    private var isDismissable = true
    private var dismiss: () -> Void = {}
    /// The sheet and its shadows, which move together.
    private var moving: [UIView] = []
    private var height: CGFloat = 0

    /// How far a scroll view still runs per point per second at `UIScrollView.DecelerationRate.normal`,
    /// 0.998 per millisecond (WWDC 2018, "Designing Fluid Interfaces").
    private static let projection: CGFloat = 0.998 / (1 - 0.998) / 1000
    /// The resistance of a scroll view past its end; `UIScrollView` here uses the same.
    private static let resistance: CGFloat = 0.55

    static func install(on view: UIView) -> _SheetPan {
        if let existing = view.gestureRecognizers?.lazy.compactMap({ $0 as? _SheetPan }).first { return existing }
        let pan = _SheetPan()
        pan.addTarget { ($0 as? _SheetPan)?.moved() }
        pan.delegate = pan
        view.addGestureRecognizer(pan)
        return pan
    }

    func update(moving: [UIView], height: CGFloat, isDismissable: Bool, dismiss: @escaping () -> Void) {
        (self.moving, self.height, self.isDismissable, self.dismiss) = (moving, height, isDismissable, dismiss)
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        let moved = translation(in: view?.superview)
        guard moved.y > abs(moved.x), let view else { return false }
        // Content that is scrolled away from its top scrolls back first.
        var inner = view.hitTest(location(in: view))
        while let current = inner, current !== view {
            if let scroll = current as? UIScrollView, scroll.contentOffset.y > 0 { return false }
            inner = current.superview
        }
        return true
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool { otherGestureRecognizer is UIPanGestureRecognizer && otherGestureRecognizer.view is UIScrollView }

    private func moved() {
        let pulled = max(0, translation(in: view?.superview).y)
        switch state {
        case .began, .changed: shift(isDismissable ? pulled : (1 - 1 / (pulled * Self.resistance / max(height, 1) + 1)) * height)
        case .ended:
            let end = pulled + velocity(in: view?.superview).y * Self.projection
            shift(0)
            if isDismissable, end > height / 2 { dismiss() }
        case .cancelled, .failed: shift(0)
        default: break
        }
    }

    private func shift(_ distance: CGFloat) {
        for view in moving { view.transform = CGAffineTransform(translationX: 0, y: distance) }
    }
}
