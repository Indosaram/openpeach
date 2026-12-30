import CoreGraphics
import Foundation
internal import OpenPeachCommit
import QuartzCore

/// Clean-room UIWindow backed by an `OP_KIND_ROOT` layer.
@MainActor
open class UIWindow: UIView {
    open override class var openPeachLayerKind: UInt32 { UInt32(OP_KIND_ROOT) }

    open var screen: UIScreen = .main {
        didSet {
            layer.contentsScale = screen.scale
            _screenMetricsDidChange()
        }
    }

    public nonisolated static let didBecomeKeyNotification = Notification.Name("UIWindowDidBecomeKeyNotification")
    public nonisolated static let didResignKeyNotification = Notification.Name("UIWindowDidResignKeyNotification")
    public nonisolated static let didBecomeVisibleNotification = Notification.Name("UIWindowDidBecomeVisibleNotification")
    public nonisolated static let didBecomeHiddenNotification = Notification.Name("UIWindowDidBecomeHiddenNotification")

    /// The raw values were printed from Apple's UIKit.
    public struct Level: RawRepresentable, Hashable, Comparable, Sendable, ExpressibleByFloatLiteral, ExpressibleByIntegerLiteral {
        public let rawValue: CGFloat
        public init(rawValue: CGFloat) { self.rawValue = rawValue }
        public init(_ rawValue: CGFloat) { self.rawValue = rawValue }
        public init(floatLiteral value: Double) { rawValue = CGFloat(value) }
        public init(integerLiteral value: Int) { rawValue = CGFloat(value) }
        public static let normal = Level(0)
        public static let statusBar = Level(1000)
        public static let alert = Level(2000)
        public static func < (lhs: Level, rhs: Level) -> Bool { lhs.rawValue < rhs.rawValue }
        public static func + (lhs: Level, rhs: CGFloat) -> Level { Level(lhs.rawValue + rhs) }
        public static func - (lhs: Level, rhs: CGFloat) -> Level { Level(lhs.rawValue - rhs) }
    }

    open weak var windowScene: UIWindowScene?

    public nonisolated(unsafe) internal(set) var isKeyWindow: Bool = false
    /// Higher windows are drawn over lower ones, whatever order they were made in.
    open var windowLevel: Level = .normal { didSet { layer.zPosition = windowLevel.rawValue } }

    open override var window: UIWindow? { self }

    open override var safeAreaInsets: UIEdgeInsets {
        screen.safeAreaInsets
    }

    internal override func _computeSafeAreaInsets(parentSafe: UIEdgeInsets, parentBounds: CGRect) -> UIEdgeInsets {
        _ = parentSafe
        _ = parentBounds
        return screen.safeAreaInsets
    }

    open override var traitCollection: UITraitCollection {
        let base = screen.traitCollection
        if overrideUserInterfaceStyle != .unspecified && base.userInterfaceStyle != overrideUserInterfaceStyle {
            return UITraitCollection(traitsFrom: [base, UITraitCollection(userInterfaceStyle: overrideUserInterfaceStyle)])
        }
        return base
    }

    open override func _openPeachResolveTraitCollection(from parentTraits: UITraitCollection) -> UITraitCollection {
        _ = parentTraits
        let base = screen.traitCollection
        if overrideUserInterfaceStyle != .unspecified && base.userInterfaceStyle != overrideUserInterfaceStyle {
            return UITraitCollection(traitsFrom: [base, UITraitCollection(userInterfaceStyle: overrideUserInterfaceStyle)])
        }
        return base
    }

    open var rootViewController: UIViewController? {
        didSet {
            guard rootViewController !== oldValue else { return }
            if let oldVC = oldValue {
                let wasVisible = !isHidden && oldVC._isAppeared
                if wasVisible {
                    oldVC._notifyWillDisappear(false)
                }
                oldVC.viewIfLoaded?.removeFromSuperview()
                if wasVisible {
                    oldVC._notifyDidDisappear(false)
                }
            }
            if let newVC = rootViewController {
                _attachRootViewController(newVC, triggerAppearance: !isHidden)
            }
        }
    }

    public override init(frame: CGRect) {
        super.init(frame: frame)
        _lastSafeAreaInsets = safeAreaInsets
        isHidden = true
        UIApplication.shared._registerWindow(self)
        windowScene = UIApplication.shared._mainScene
    }

    public convenience init() {
        self.init(frame: UIScreen.main.bounds)
    }

    public convenience init(windowScene: UIWindowScene) {
        self.init(frame: windowScene.screen.bounds)
        self.windowScene = windowScene
        self.screen = windowScene.screen
    }

    open func makeKey() {
        guard !isKeyWindow else { return }
        isKeyWindow = true
        UIApplication.shared._setKeyWindow(self)
        becomeKey()
        NotificationCenter.default.post(name: Self.didBecomeKeyNotification, object: self)
    }

    internal func _resignKey() {
        isKeyWindow = false
        resignKey()
        NotificationCenter.default.post(name: Self.didResignKeyNotification, object: self)
    }

    open func becomeKey() {}
    open func resignKey() {}

    open func makeKeyAndVisible() {
        makeKey()
        let wasHidden = isHidden
        isHidden = false
        if let rootVC = rootViewController {
            let needsAttach = rootVC.viewIfLoaded?.superview !== self
            if needsAttach {
                _attachRootViewController(rootVC, triggerAppearance: true)
            } else if wasHidden && !rootVC._isAppeared {
                rootVC._notifyWillAppear(false)
                rootVC._notifyDidAppear(false)
            }
        }
        setNeedsLayout()
    }

    private func _attachRootViewController(_ vc: UIViewController, triggerAppearance: Bool) {
        let rootView = vc.view!
        rootView.frame = bounds
        rootView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        if triggerAppearance && !vc._isAppeared {
            vc._notifyWillAppear(false)
        }
        addSubview(rootView)
        if triggerAppearance && !vc._isAppeared {
            vc._notifyDidAppear(false)
        }
        setNeedsLayout()
    }

    internal func _screenMetricsDidChange() {
        if frame.size != screen.bounds.size {
            frame = screen.bounds
        }
        layer.contentsScale = screen.scale
        // The screen has its new traits already, so only the ones kept from before tell what changed.
        _propagateTraitCollectionChange(previous: _cachedTraitCollection)
        _updateSafeAreaInsetsIfNeeded()
    }
}
