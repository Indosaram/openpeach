import CoreGraphics
import Foundation

/// Presentation styles mirroring UIKit `UIModalPresentationStyle`.
public enum UIModalPresentationStyle: Int, Equatable, Hashable, Sendable {
    case fullScreen = 0
    case pageSheet = 1
    case formSheet = 2
    case currentContext = 3
    case custom = 4
    case overFullScreen = 5
    case overCurrentContext = 6
    case automatic = -2
}

/// Clean-room UIViewController with lazy view loading, lifecycle callbacks, and child containment.
@MainActor
open class UIViewController: UIResponder, UITraitEnvironment {
    private var _view: UIView?
    internal var _isAppeared: Bool = false

    public private(set) weak var parent: UIViewController?
    public private(set) var children: [UIViewController] = []

    open var title: String?
    open var modalPresentationStyle: UIModalPresentationStyle = .automatic

    open var additionalSafeAreaInsets: UIEdgeInsets = .zero {
        didSet {
            guard additionalSafeAreaInsets != oldValue else { return }
            _view?._updateSafeAreaInsetsIfNeeded()
        }
    }

    open var overrideUserInterfaceStyle: UIUserInterfaceStyle = .unspecified {
        didSet {
            guard overrideUserInterfaceStyle != oldValue else { return }
            _view?.overrideUserInterfaceStyle = overrideUserInterfaceStyle
        }
    }

    public required override init() {
        super.init()
    }

    public init(nibName nibNameOrNil: String?, bundle nibBundleOrNil: Bundle?) {
        _ = nibNameOrNil
        _ = nibBundleOrNil
        super.init()
    }

    // MARK: - View Loading

    open var isViewLoaded: Bool { _view != nil }
    open var viewIfLoaded: UIView? { _view }

    open var view: UIView! {
        get {
            if _view == nil {
                loadView()
                if _view == nil {
                    _view = UIView(frame: UIScreen.main.bounds)
                }
                _view?._viewController = self
                if overrideUserInterfaceStyle != .unspecified {
                    _view?.overrideUserInterfaceStyle = overrideUserInterfaceStyle
                }
                viewDidLoad()
            }
            return _view
        }
        set {
            _view?._viewController = nil
            _view = newValue
            _view?._viewController = self
        }
    }

    open func loadView() {
        view = UIView(frame: UIScreen.main.bounds)
    }

    open func loadViewIfNeeded() {
        _ = view
    }

    open func viewDidLoad() {}

    // MARK: - Appearance & Layout Lifecycle

    open func viewWillAppear(_ animated: Bool) {}
    open func viewDidAppear(_ animated: Bool) {}
    open func viewWillDisappear(_ animated: Bool) {}
    open func viewDidDisappear(_ animated: Bool) {}
    open func viewWillLayoutSubviews() {}
    open func viewDidLayoutSubviews() {}
    open func viewSafeAreaInsetsDidChange() {}

    internal func _notifyWillAppear(_ animated: Bool) {
        viewWillAppear(animated)
        for child in children {
            child._notifyWillAppear(animated)
        }
    }

    internal func _notifyDidAppear(_ animated: Bool) {
        _isAppeared = true
        viewDidAppear(animated)
        for child in children {
            child._notifyDidAppear(animated)
        }
    }

    internal func _notifyWillDisappear(_ animated: Bool) {
        viewWillDisappear(animated)
        for child in children {
            child._notifyWillDisappear(animated)
        }
    }

    internal func _notifyDidDisappear(_ animated: Bool) {
        _isAppeared = false
        viewDidDisappear(animated)
        for child in children {
            child._notifyDidDisappear(animated)
        }
    }

    // MARK: - Child Containment

    open func addChild(_ childController: UIViewController) {
        if childController.parent != nil {
            childController.removeFromParent()
        }
        childController.willMove(toParent: self)
        children.append(childController)
        childController.parent = self
    }

    open func removeFromParent() {
        guard let currentParent = parent else { return }
        currentParent.children.removeAll { $0 === self }
        parent = nil
        didMove(toParent: nil)
    }

    open func willMove(toParent parent: UIViewController?) {}
    open func didMove(toParent parent: UIViewController?) {}

    open var presentedViewController: UIViewController?
    open weak var presentingViewController: UIViewController?

    open func present(
        _ viewControllerToPresent: UIViewController,
        animated flag: Bool,
        completion: (() -> Void)? = nil
    ) {
        _ = flag
        presentedViewController = viewControllerToPresent
        viewControllerToPresent.presentingViewController = self
        completion?()
    }

    open func dismiss(animated flag: Bool, completion: (() -> Void)? = nil) {
        _ = flag
        presentedViewController?.presentingViewController = nil
        presentedViewController = nil
        completion?()
    }

    // MARK: - Responder & Traits

    open override var next: UIResponder? {
        _view?.superview ?? parent
    }

    open var traitCollection: UITraitCollection {
        let base = _view?.traitCollection ?? parent?.traitCollection ?? UIScreen.main.traitCollection
        if overrideUserInterfaceStyle != .unspecified {
            return UITraitCollection(traitsFrom: [base, UITraitCollection(userInterfaceStyle: overrideUserInterfaceStyle)])
        }
        return base
    }

    open func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {}
}
