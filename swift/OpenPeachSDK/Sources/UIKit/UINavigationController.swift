import CoreGraphics
import Foundation
import QuartzCore

// MARK: - Side-table storage for UIViewController navigation properties
// (Keeps Phase 1 UIViewController.swift untouched.)

@MainActor
private final class _NavigationItemStore {
    static let shared = _NavigationItemStore()
    private var itemsByController: [ObjectIdentifier: UINavigationItem] = [:]

    func navigationItem(for controller: UIViewController) -> UINavigationItem {
        let key = ObjectIdentifier(controller)
        if let existing = itemsByController[key] {
            if existing.title == nil, let controllerTitle = controller.title {
                existing.title = controllerTitle
            }
            return existing
        }
        let item = UINavigationItem(title: controller.title ?? "")
        itemsByController[key] = item
        return item
    }
}

@MainActor
public extension UIViewController {
    var navigationItem: UINavigationItem {
        _NavigationItemStore.shared.navigationItem(for: self)
    }

    var navigationController: UINavigationController? {
        var cursor: UIViewController? = parent
        while let current = cursor {
            if let nav = current as? UINavigationController {
                return nav
            }
            cursor = current.parent
        }
        return nil
    }
}

// MARK: - UINavigationControllerDelegate

@MainActor
public protocol UINavigationControllerDelegate: AnyObject {
    func navigationController(
        _ navigationController: UINavigationController,
        willShow viewController: UIViewController,
        animated: Bool
    )
    func navigationController(
        _ navigationController: UINavigationController,
        didShow viewController: UIViewController,
        animated: Bool
    )
}

@MainActor
public extension UINavigationControllerDelegate {
    func navigationController(
        _ navigationController: UINavigationController,
        willShow viewController: UIViewController,
        animated: Bool
    ) {}
    func navigationController(
        _ navigationController: UINavigationController,
        didShow viewController: UIViewController,
        animated: Bool
    ) {}
}

// MARK: - UINavigationController

/// Clean-room `UINavigationController` managing a stack of view controllers and a `UINavigationBar`.
@MainActor
open class UINavigationController: UIViewController {
    public let navigationBar: UINavigationBar = UINavigationBar()

    open weak var delegate: (any UINavigationControllerDelegate)?

    private let edgePan = UIScreenEdgePanGestureRecognizer()
    /// Goes back when a drag from the left edge ends past the middle or still moving that way.
    open var interactivePopGestureRecognizer: UIGestureRecognizer? { edgePan }

    private var _viewControllers: [UIViewController] = []
    private let _contentContainerView = UIView()

    open var isNavigationBarHidden: Bool = false {
        didSet {
            guard isNavigationBarHidden != oldValue else { return }
            navigationBar.isHidden = isNavigationBarHidden
            viewIfLoaded?.setNeedsLayout()
        }
    }

    /// When true, the navigation bar overlays the top of the content container without pushing content down
    /// (mirroring `headerTransparent: true` / transparent `UINavigationBarAppearance`).
    open var isNavigationBarTransparent: Bool = false {
        didSet {
            guard isNavigationBarTransparent != oldValue else { return }
            viewIfLoaded?.setNeedsLayout()
        }
    }

    open var viewControllers: [UIViewController] {
        get { _viewControllers }
        set { setViewControllers(newValue, animated: false) }
    }

    open var topViewController: UIViewController? { _viewControllers.last }
    open var visibleViewController: UIViewController? { _viewControllers.last }

    // MARK: - Initialization

    public override init() {
        super.init()
        _configureNavigationBar()
    }

    public convenience init(rootViewController: UIViewController) {
        self.init()
        setViewControllers([rootViewController], animated: false)
    }

    private func _configureNavigationBar() {
        navigationBar._onBackAction = { [weak self] in
            _ = self?.popViewController(animated: true)
        }
    }

    // MARK: - View Lifecycle

    open override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        _contentContainerView.backgroundColor = .clear
        _contentContainerView.clipsToBounds = true
        view.addSubview(_contentContainerView)
        navigationBar.isHidden = isNavigationBarHidden
        view.addSubview(navigationBar)
        edgePan.edges = .left
        edgePan.addTarget(self) { [weak self] _ in self?._edgePanned() }
        view.addGestureRecognizer(edgePan)
        _mountActiveControllerIfNeeded()
        _layoutNavigationHierarchy()
    }

    private func _edgePanned() {
        guard edgePan.state == .ended, let view = viewIfLoaded else { return }
        let (moved, speed) = (edgePan.translation(in: view).x, edgePan.velocity(in: view).x)
        // Where the finger would come to rest decides, as it does for a scroll view's page.
        let rate = Double(UIScrollView.DecelerationRate.fast.rawValue)
        let projected = Double(moved) + Double(speed) * -1 / (1000 * log(rate))
        if projected > Double(view.bounds.width) / 2 { popViewController(animated: true) }
    }

    open override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        _layoutNavigationHierarchy()
    }

    // MARK: - Navigation Bar Visibility

    open func setNavigationBarHidden(_ hidden: Bool, animated: Bool) {
        _ = animated
        isNavigationBarHidden = hidden
    }

    // MARK: - Stack Operations

    open func pushViewController(_ viewController: UIViewController, animated: Bool) {
        let previous = _viewControllers.last

        if let previous, _isAppeared {
            previous._notifyWillDisappear(animated)
        }
        if let previous, previous.isViewLoaded {
            previous.view.removeFromSuperview()
        }

        addChild(viewController)
        _viewControllers.append(viewController)
        viewController.didMove(toParent: self)

        if viewController.navigationItem.title == nil, let t = viewController.title {
            viewController.navigationItem.title = t
        }
        navigationBar.pushItem(viewController.navigationItem, animated: animated)

        delegate?.navigationController(self, willShow: viewController, animated: animated)

        if isViewLoaded {
            _mountTopViewController(viewController)
            _layoutNavigationHierarchy()
        }

        if _isAppeared {
            viewController._notifyWillAppear(animated)
            previous?._notifyDidDisappear(animated)
            viewController._notifyDidAppear(animated)
        }

        delegate?.navigationController(self, didShow: viewController, animated: animated)
    }

    @discardableResult
    open func popViewController(animated: Bool) -> UIViewController? {
        guard _viewControllers.count > 1 else { return nil }
        let popped = _viewControllers.removeLast()
        let nextTop = _viewControllers.last!

        if _isAppeared {
            popped._notifyWillDisappear(animated)
        }
        if popped.isViewLoaded {
            popped.view.removeFromSuperview()
        }
        popped.willMove(toParent: nil)
        popped.removeFromParent()

        _ = navigationBar.popItem(animated: animated)

        delegate?.navigationController(self, willShow: nextTop, animated: animated)

        if isViewLoaded {
            _mountTopViewController(nextTop)
            _layoutNavigationHierarchy()
        }

        if _isAppeared {
            nextTop._notifyWillAppear(animated)
            popped._notifyDidDisappear(animated)
            nextTop._notifyDidAppear(animated)
        }

        delegate?.navigationController(self, didShow: nextTop, animated: animated)
        return popped
    }

    @discardableResult
    open func popToViewController(_ viewController: UIViewController, animated: Bool) -> [UIViewController]? {
        guard let idx = _viewControllers.firstIndex(where: { $0 === viewController }) else {
            return nil
        }
        guard idx < _viewControllers.count - 1 else { return [] }
        var popped: [UIViewController] = []
        while _viewControllers.count - 1 > idx {
            if let vc = popViewController(animated: animated) {
                popped.append(vc)
            } else {
                break
            }
        }
        return popped
    }

    @discardableResult
    open func popToRootViewController(animated: Bool) -> [UIViewController]? {
        guard let root = _viewControllers.first, _viewControllers.count > 1 else { return nil }
        return popToViewController(root, animated: animated)
    }

    open func setViewControllers(_ viewControllers: [UIViewController], animated: Bool) {
        let oldTop = _viewControllers.last
        if let oldTop, _isAppeared {
            oldTop._notifyWillDisappear(animated)
        }
        for old in _viewControllers {
            if old.isViewLoaded {
                old.view.removeFromSuperview()
            }
            old.willMove(toParent: nil)
            old.removeFromParent()
        }

        _viewControllers = viewControllers
        var navItems: [UINavigationItem] = []
        for vc in _viewControllers {
            addChild(vc)
            vc.didMove(toParent: self)
            if vc.navigationItem.title == nil, let t = vc.title {
                vc.navigationItem.title = t
            }
            navItems.append(vc.navigationItem)
        }
        navigationBar.setItems(navItems, animated: animated)

        if let newTop = _viewControllers.last {
            delegate?.navigationController(self, willShow: newTop, animated: animated)
            if isViewLoaded {
                _mountTopViewController(newTop)
                _layoutNavigationHierarchy()
            }
            if _isAppeared {
                newTop._notifyWillAppear(animated)
                oldTop?._notifyDidDisappear(animated)
                newTop._notifyDidAppear(animated)
            }
            delegate?.navigationController(self, didShow: newTop, animated: animated)
        } else if _isAppeared {
            oldTop?._notifyDidDisappear(animated)
        }
    }

    // MARK: - Internal Layout Helpers

    private func _mountActiveControllerIfNeeded() {
        guard let top = _viewControllers.last else { return }
        _mountTopViewController(top)
    }

    private func _mountTopViewController(_ vc: UIViewController) {
        for sub in _contentContainerView.subviews where sub !== vc.view {
            sub.removeFromSuperview()
        }
        if vc.view.superview !== _contentContainerView {
            _contentContainerView.addSubview(vc.view)
        }
    }

    private func _layoutNavigationHierarchy() {
        guard let rootView = viewIfLoaded else { return }
        let bounds = rootView.bounds
        let isSheet = modalPresentationStyle == .pageSheet || modalPresentationStyle == .formSheet
        let topSafe: CGFloat = isSheet ? 0 : rootView.safeAreaInsets.top
        navigationBar.isModalSheet = isSheet

        let barHeight: CGFloat
        if isNavigationBarHidden {
            barHeight = 0
            navigationBar.frame = CGRect(x: 0, y: topSafe, width: bounds.width, height: 0)
        } else {
            let fitted = navigationBar.sizeThatFits(CGSize(width: bounds.width, height: bounds.height))
            barHeight = fitted.height
            navigationBar.frame = CGRect(x: 0, y: topSafe, width: bounds.width, height: barHeight)
            navigationBar.layoutIfNeeded()
        }

        // Opaque navigation bar consumes top safe area; hidden or transparent bar lets content start at y = 0
        // so UIView.safeAreaInsets propagates topSafe once without double-counting.
        let contentY: CGFloat = (isNavigationBarHidden || isNavigationBarTransparent) ? 0 : (topSafe + barHeight)
        let contentH = max(0, bounds.height - contentY)
        _contentContainerView.frame = CGRect(x: 0, y: contentY, width: bounds.width, height: contentH)

        if let top = _viewControllers.last, top.isViewLoaded {
            top.view.frame = _contentContainerView.bounds
            top.view.layoutIfNeeded()
        }
    }
}
