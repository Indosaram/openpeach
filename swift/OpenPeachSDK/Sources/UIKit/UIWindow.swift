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

    open weak var windowScene: UIWindowScene?

    public nonisolated(unsafe) internal(set) var isKeyWindow: Bool = false
    open var windowLevel: CGFloat = 0

    open override var window: UIWindow? { self }

    open override var safeAreaInsets: UIEdgeInsets {
        screen.safeAreaInsets
    }

    open override var traitCollection: UITraitCollection {
        let base = screen.traitCollection
        if overrideUserInterfaceStyle != .unspecified {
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
        isHidden = true
        UIApplication.shared._registerWindow(self)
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
        isKeyWindow = true
        UIApplication.shared._setKeyWindow(self)
    }

    internal func _resignKey() {
        isKeyWindow = false
    }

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
        let previousTraits = traitCollection
        if frame.size != screen.bounds.size {
            frame = screen.bounds
        }
        layer.contentsScale = screen.scale
        _propagateTraitCollectionChange(previous: previousTraits)
        _updateSafeAreaInsetsIfNeeded()
    }
}
