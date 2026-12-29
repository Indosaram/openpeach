import CoreGraphics
import Foundation
import QuartzCore

// MARK: - UIBarButtonItem

/// Clean-room `UIBarButtonItem` for `UINavigationBar` left/right/back actions.
@MainActor
open class UIBarButtonItem {
    public enum Style: Int, Equatable, Hashable, Sendable {
        case plain = 0
        case done = 2
    }

    public enum SystemItem: Int, Equatable, Hashable, Sendable {
        case done = 0
        case cancel = 1
        case edit = 2
        case save = 3
        case add = 4
        case flexibleSpace = 5
        case fixedSpace = 6
        case compose = 7
        case reply = 8
        case action = 9
        case organize = 10
        case bookmarks = 11
        case search = 12
        case refresh = 13
        case stop = 14
        case camera = 15
        case trash = 16
        case play = 17
        case pause = 18
        case rewind = 19
        case fastForward = 20
        case undo = 21
        case redo = 22
        case close = 24

        public var openPeachDefaultTitle: String {
            switch self {
            case .done: return "Done"
            case .cancel: return "Cancel"
            case .edit: return "Edit"
            case .save: return "Save"
            case .add: return "+"
            case .compose: return "Compose"
            case .reply: return "Reply"
            case .action: return "Share"
            case .search: return "Search"
            case .refresh: return "Refresh"
            case .trash: return "Trash"
            case .close: return "Close"
            default: return ""
            }
        }
    }

    open var title: String? {
        didSet { _onChange?() }
    }

    open var image: UIImage? {
        didSet { _onChange?() }
    }

    open var style: Style = .plain {
        didSet { _onChange?() }
    }

    open var isEnabled: Bool = true {
        didSet { _onChange?() }
    }

    open var tintColor: UIColor? {
        didSet { _onChange?() }
    }

    open var customView: UIView? {
        didSet { _onChange?() }
    }

    open var width: CGFloat = 0 {
        didSet { _onChange?() }
    }

    open var actionHandler: (() -> Void)?

    internal var _onChange: (() -> Void)?

    public init() {}

    public init(
        title: String?,
        style: Style = .plain,
        action: (() -> Void)? = nil
    ) {
        self.title = title
        self.style = style
        self.actionHandler = action
    }

    public init(
        image: UIImage?,
        style: Style = .plain,
        action: (() -> Void)? = nil
    ) {
        self.image = image
        self.style = style
        self.actionHandler = action
    }

    public init(
        barButtonSystemItem systemItem: SystemItem,
        action: (() -> Void)? = nil
    ) {
        self.title = systemItem.openPeachDefaultTitle
        self.style = (systemItem == .done || systemItem == .save) ? .done : .plain
        self.actionHandler = action
    }

    public init(customView: UIView) {
        self.customView = customView
    }

    /// Programmatically invokes the button's action handler when enabled.
    public func performAction() {
        guard isEnabled else { return }
        actionHandler?()
    }
}

// MARK: - UINavigationItem

/// Clean-room `UINavigationItem` describing title, back button, and bar button items for a view controller.
@MainActor
open class UINavigationItem {
    public enum LargeTitleDisplayMode: Int, Equatable, Hashable, Sendable {
        case automatic = 0
        case always = 1
        case never = 2
    }

    open var title: String? {
        didSet { _navigationBar?._itemDidChange(self) }
    }

    open var prompt: String? {
        didSet { _navigationBar?._itemDidChange(self) }
    }

    open var titleView: UIView? {
        didSet { _navigationBar?._itemDidChange(self) }
    }

    open var backBarButtonItem: UIBarButtonItem? {
        didSet { _navigationBar?._itemDidChange(self) }
    }

    open var backButtonTitle: String? {
        didSet { _navigationBar?._itemDidChange(self) }
    }

    open var hidesBackButton: Bool = false {
        didSet { _navigationBar?._itemDidChange(self) }
    }

    open var largeTitleDisplayMode: LargeTitleDisplayMode = .automatic {
        didSet { _navigationBar?._itemDidChange(self) }
    }

    open var leftBarButtonItems: [UIBarButtonItem]? {
        didSet {
            bindItems(leftBarButtonItems)
            _navigationBar?._itemDidChange(self)
        }
    }

    open var leftBarButtonItem: UIBarButtonItem? {
        get { leftBarButtonItems?.first }
        set { leftBarButtonItems = newValue.map { [$0] } }
    }

    open var rightBarButtonItems: [UIBarButtonItem]? {
        didSet {
            bindItems(rightBarButtonItems)
            _navigationBar?._itemDidChange(self)
        }
    }

    open var rightBarButtonItem: UIBarButtonItem? {
        get { rightBarButtonItems?.first }
        set { rightBarButtonItems = newValue.map { [$0] } }
    }

    internal weak var _navigationBar: UINavigationBar?

    public init(title: String = "") {
        self.title = title.isEmpty ? nil : title
    }

    open func setHidesBackButton(_ hidesBackButton: Bool, animated: Bool) {
        _ = animated
        self.hidesBackButton = hidesBackButton
    }

    open func setLeftBarButton(_ item: UIBarButtonItem?, animated: Bool) {
        _ = animated
        self.leftBarButtonItem = item
    }

    open func setLeftBarButtonItems(_ items: [UIBarButtonItem]?, animated: Bool) {
        _ = animated
        self.leftBarButtonItems = items
    }

    open func setRightBarButton(_ item: UIBarButtonItem?, animated: Bool) {
        _ = animated
        self.rightBarButtonItem = item
    }

    open func setRightBarButtonItems(_ items: [UIBarButtonItem]?, animated: Bool) {
        _ = animated
        self.rightBarButtonItems = items
    }

    private func bindItems(_ items: [UIBarButtonItem]?) {
        guard let items else { return }
        for item in items {
            item._onChange = { [weak self] in
                guard let self else { return }
                self._navigationBar?._itemDidChange(self)
            }
        }
    }
}

// MARK: - UINavigationBarDelegate

@MainActor
public protocol UINavigationBarDelegate: AnyObject {
    func navigationBar(_ navigationBar: UINavigationBar, shouldPush item: UINavigationItem) -> Bool
    func navigationBar(_ navigationBar: UINavigationBar, didPush item: UINavigationItem)
    func navigationBar(_ navigationBar: UINavigationBar, shouldPop item: UINavigationItem) -> Bool
    func navigationBar(_ navigationBar: UINavigationBar, didPop item: UINavigationItem)
}

@MainActor
public extension UINavigationBarDelegate {
    func navigationBar(_ navigationBar: UINavigationBar, shouldPush item: UINavigationItem) -> Bool { true }
    func navigationBar(_ navigationBar: UINavigationBar, didPush item: UINavigationItem) {}
    func navigationBar(_ navigationBar: UINavigationBar, shouldPop item: UINavigationItem) -> Bool { true }
    func navigationBar(_ navigationBar: UINavigationBar, didPop item: UINavigationItem) {}
}

// MARK: - UINavigationBar

/// Clean-room `UINavigationBar` backed by `UIView`, `UILabel`, and `CALayer`.
/// Supports inline and large title bars, back button navigation, and left/right bar button items.
@MainActor
open class UINavigationBar: UIView {
    /// iOS 27.2 compact `UINavigationBar` height on modern iPhones (e.g. iPhone 17 Pro: 54pt + 62pt safeArea.top = 116pt).
    /// Explicitly distinct from JS `@react-navigation/elements` `ElementsHeader` (44pt).
    public static let standardHeight: CGFloat = 54
    /// Classic non-Dynamic-Island iPhone (e.g. iPhone SE) compact `UINavigationBar` height.
    public static let classicCompactHeight: CGFloat = 44
    /// iPadOS compact `UINavigationBar` height (portrait and landscape).
    public static let padStandardHeight: CGFloat = 50
    /// iPhone landscape compact vertical size class `UINavigationBar` height.
    public static let landscapeCompactHeight: CGFloat = 32
    /// Modal sheet (`pageSheet` / `formSheet`) `UINavigationBar` height (top safe area = 0).
    public static let modalSheetHeight: CGFloat = 56
    /// Large-title expansion height above `standardHeight` (`54 + 42 = 96pt`).
    public static let largeTitleExtraHeight: CGFloat = 42
    /// Total iOS 27.2 large-title `UINavigationBar` height below top safe area (`96pt`).
    public static let largeTitleTotalHeight: CGFloat = standardHeight + largeTitleExtraHeight

    /// Returns the measured iOS 27.2 compact bar height for the given screen and presentation.
    public static func compactHeight(
        for screen: UIScreen = .main,
        isModalSheet: Bool = false
    ) -> CGFloat {
        if isModalSheet {
            return modalSheetHeight
        }
        if screen.traitCollection.userInterfaceIdiom == .pad {
            return padStandardHeight
        }
        if screen.orientation.isLandscape || screen.traitCollection.verticalSizeClass == .compact {
            return landscapeCompactHeight
        }
        if screen.safeAreaInsets.top <= 20 {
            return classicCompactHeight
        }
        return standardHeight
    }

    /// Returns the measured iOS 27.2 bar height accounting for large titles, orientation, idiom, and modal sheets.
    public static func barHeight(
        for screen: UIScreen = .main,
        isDisplayingLargeTitle: Bool,
        isModalSheet: Bool = false
    ) -> CGFloat {
        if isModalSheet {
            return modalSheetHeight
        }
        if isDisplayingLargeTitle {
            if screen.traitCollection.userInterfaceIdiom == .phone &&
                (screen.orientation.isLandscape || screen.traitCollection.verticalSizeClass == .compact) {
                return landscapeCompactHeight
            }
            return largeTitleTotalHeight
        }
        return compactHeight(for: screen, isModalSheet: false)
    }

    open weak var delegate: (any UINavigationBarDelegate)?

    /// Set by `UINavigationController` when presented as `.pageSheet` or `.formSheet`.
    open var isModalSheet: Bool = false {
        didSet {
            guard isModalSheet != oldValue else { return }
            invalidateIntrinsicContentSize()
            setNeedsLayout()
        }
    }

    open var prefersLargeTitles: Bool = false {
        didSet {
            guard prefersLargeTitles != oldValue else { return }
            _rebuildBarContents()
            invalidateIntrinsicContentSize()
            setNeedsLayout()
        }
    }

    open var isTranslucent: Bool = true {
        didSet { _updateBarAppearance() }
    }

    open var barTintColor: UIColor? {
        didSet { _updateBarAppearance() }
    }

    open var titleTextAttributes: [NSAttributedString.Key: Any]? {
        didSet { _rebuildBarContents() }
    }

    open var largeTitleTextAttributes: [NSAttributedString.Key: Any]? {
        didSet { _rebuildBarContents() }
    }

    private var _items: [UINavigationItem] = []

    open var items: [UINavigationItem]? {
        get { _items }
        set { setItems(newValue, animated: false) }
    }

    open var topItem: UINavigationItem? { _items.last }

    open var backItem: UINavigationItem? {
        guard _items.count >= 2 else { return nil }
        return _items[_items.count - 2]
    }

    /// Callback invoked by the owning `UINavigationController` when the user taps the back button.
    internal var _onBackAction: (() -> Void)?

    // MARK: - Internal Backing Subviews

    public let titleLabel = UILabel()
    public let largeTitleLabel = UILabel()
    public let backButtonView = UIView()
    public let backButtonLabel = UILabel()
    public let separatorView = UIView()

    private var _leftItemViews: [UIView] = []
    private var _rightItemViews: [UIView] = []
    private var _activeTitleView: UIView?

    // MARK: - Initialization

    public override init(frame: CGRect) {
        super.init(frame: frame)
        _setupSubviews()
    }

    private func _setupSubviews() {
        backgroundColor = .secondarySystemBackground

        titleLabel.font = .systemFont(ofSize: 17, weight: .semibold)
        titleLabel.textColor = .label
        titleLabel.textAlignment = .center
        titleLabel.numberOfLines = 1
        addSubview(titleLabel)

        largeTitleLabel.font = .systemFont(ofSize: 34, weight: .bold)
        largeTitleLabel.textColor = .label
        largeTitleLabel.textAlignment = .left
        largeTitleLabel.numberOfLines = 1
        largeTitleLabel.isHidden = true
        addSubview(largeTitleLabel)

        backButtonView.backgroundColor = .clear
        backButtonView.isUserInteractionEnabled = true
        backButtonView.isHidden = true
        backButtonLabel.font = .systemFont(ofSize: 17, weight: .regular)
        backButtonLabel.textColor = tintColor
        backButtonLabel.numberOfLines = 1
        backButtonView.addSubview(backButtonLabel)
        let backTap = UITapGestureRecognizer { [weak self] _ in
            self?.triggerBackButton()
        }
        backButtonView.addGestureRecognizer(backTap)
        addSubview(backButtonView)

        separatorView.backgroundColor = .separator
        separatorView.isUserInteractionEnabled = false
        addSubview(separatorView)
    }

    // MARK: - Stack Operations

    open func pushItem(_ item: UINavigationItem, animated: Bool) {
        _ = animated
        if let delegate, !delegate.navigationBar(self, shouldPush: item) {
            return
        }
        item._navigationBar = self
        _items.append(item)
        _rebuildBarContents()
        setNeedsLayout()
        delegate?.navigationBar(self, didPush: item)
    }

    @discardableResult
    open func popItem(animated: Bool) -> UINavigationItem? {
        _ = animated
        guard let top = _items.last else { return nil }
        if let delegate, !delegate.navigationBar(self, shouldPop: top) {
            return nil
        }
        let popped = _items.removeLast()
        popped._navigationBar = nil
        _rebuildBarContents()
        setNeedsLayout()
        delegate?.navigationBar(self, didPop: popped)
        return popped
    }

    open func setItems(_ items: [UINavigationItem]?, animated: Bool) {
        _ = animated
        for old in _items {
            old._navigationBar = nil
        }
        _items = items ?? []
        for item in _items {
            item._navigationBar = self
        }
        _rebuildBarContents()
        setNeedsLayout()
    }

    /// Triggers the back button action (used by tap gesture and unit tests).
    public func triggerBackButton() {
        guard !backButtonView.isHidden else { return }
        if let onBack = _onBackAction {
            onBack()
        } else {
            _ = popItem(animated: true)
        }
    }

    // MARK: - Large Title State & Sizing

    public var isDisplayingLargeTitle: Bool {
        guard let top = topItem else { return false }
        switch top.largeTitleDisplayMode {
        case .always:
            return true
        case .never:
            return false
        case .automatic:
            return prefersLargeTitles
        }
    }

    open override var intrinsicContentSize: CGSize {
        let h = Self.barHeight(
            for: .main,
            isDisplayingLargeTitle: isDisplayingLargeTitle,
            isModalSheet: isModalSheet
        )
        return CGSize(width: UIView.noIntrinsicMetric, height: h)
    }

    open override func sizeThatFits(_ size: CGSize) -> CGSize {
        let h = Self.barHeight(
            for: .main,
            isDisplayingLargeTitle: isDisplayingLargeTitle,
            isModalSheet: isModalSheet
        )
        return CGSize(width: size.width, height: h)
    }

    open override func tintColorDidChange() {
        super.tintColorDidChange()
        backButtonLabel.textColor = tintColor
        _rebuildBarContents()
    }

    // MARK: - Content Sync & Layout

    internal func _itemDidChange(_ item: UINavigationItem) {
        guard item === topItem || item === backItem else { return }
        _rebuildBarContents()
        setNeedsLayout()
    }

    private func _updateBarAppearance() {
        if let barTintColor {
            backgroundColor = isTranslucent ? barTintColor.withAlphaComponent(0.92) : barTintColor
        } else {
            backgroundColor = isTranslucent
                ? UIColor.secondarySystemBackground.withAlphaComponent(0.94)
                : .secondarySystemBackground
        }
    }

    private func _rebuildBarContents() {
        // Clear old dynamic views
        for v in _leftItemViews { v.removeFromSuperview() }
        _leftItemViews.removeAll()
        for v in _rightItemViews { v.removeFromSuperview() }
        _rightItemViews.removeAll()
        _activeTitleView?.removeFromSuperview()
        _activeTitleView = nil

        guard let top = topItem else {
            titleLabel.text = nil
            largeTitleLabel.text = nil
            largeTitleLabel.isHidden = true
            backButtonView.isHidden = true
            return
        }

        let showLarge = isDisplayingLargeTitle

        if let customTitleView = top.titleView {
            _activeTitleView = customTitleView
            addSubview(customTitleView)
            titleLabel.isHidden = true
            largeTitleLabel.isHidden = true
        } else {
            titleLabel.text = top.title
            largeTitleLabel.text = top.title
            if let font = titleTextAttributes?[.font] as? UIFont {
                titleLabel.font = font
            } else {
                titleLabel.font = .systemFont(ofSize: 17, weight: .semibold)
            }
            if let color = titleTextAttributes?[.foregroundColor] as? UIColor {
                titleLabel.textColor = color
            } else {
                titleLabel.textColor = .label
            }
            if let lFont = largeTitleTextAttributes?[.font] as? UIFont {
                largeTitleLabel.font = lFont
            } else {
                largeTitleLabel.font = .systemFont(ofSize: 34, weight: .bold)
            }
            if let lColor = largeTitleTextAttributes?[.foregroundColor] as? UIColor {
                largeTitleLabel.textColor = lColor
            } else {
                largeTitleLabel.textColor = .label
            }
            titleLabel.isHidden = showLarge
            largeTitleLabel.isHidden = !showLarge
        }

        // Left items or Back button
        if let leftItems = top.leftBarButtonItems, !leftItems.isEmpty {
            backButtonView.isHidden = true
            for item in leftItems {
                let v = _makeBarButtonView(for: item)
                _leftItemViews.append(v)
                addSubview(v)
            }
        } else if let prev = backItem, !top.hidesBackButton {
            let backTitle = prev.backBarButtonItem?.title
                ?? prev.backButtonTitle
                ?? prev.title
                ?? "Back"
            backButtonLabel.text = "‹ \(backTitle)"
            backButtonLabel.textColor = tintColor
            backButtonView.isHidden = false
            backButtonView.layer.semantics = OPCommitSemantics(
                role: OPCommitRole.backButton,
                title: backTitle,
                actionTarget: "back"
            )
        } else {
            backButtonView.isHidden = true
            backButtonView.layer.semantics = nil
        }

        // Right items
        if let rightItems = top.rightBarButtonItems, !rightItems.isEmpty {
            for item in rightItems {
                let v = _makeBarButtonView(for: item)
                _rightItemViews.append(v)
                addSubview(v)
            }
        }

        bringSubviewToFront(separatorView)
    }

    private func _makeBarButtonView(for item: UIBarButtonItem) -> UIView {
        if let custom = item.customView {
            return custom
        }
        let container = UIView()
        container.backgroundColor = .clear
        container.isUserInteractionEnabled = item.isEnabled
        container.alpha = item.isEnabled ? 1.0 : 0.4

        if let img = item.image {
            let side: CGFloat = 44
            container.frame = CGRect(x: 0, y: 0, width: side, height: side)
            let iv = UIImageView(image: img)
            iv.tintColor = item.tintColor ?? tintColor
            iv.contentMode = .scaleAspectFit
            let iconSide: CGFloat = 20
            iv.frame = CGRect(x: (side - iconSide) / 2, y: (side - iconSide) / 2, width: iconSide, height: iconSide)
            container.addSubview(iv)
        } else {
            let label = UILabel()
            label.text = item.title ?? ""
            label.font = item.style == .done
                ? .systemFont(ofSize: 17, weight: .semibold)
                : .systemFont(ofSize: 17, weight: .regular)
            label.textColor = item.tintColor ?? tintColor
            label.numberOfLines = 1
            let fitted = label.sizeThatFits(CGSize(width: 200, height: Self.standardHeight))
            let w = item.width > 0 ? item.width : max(28, fitted.width + 8)
            let h = Self.standardHeight
            label.frame = CGRect(x: 4, y: (h - fitted.height) / 2, width: w - 8, height: fitted.height)
            container.frame = CGRect(x: 0, y: 0, width: w, height: h)
            container.addSubview(label)
        }

        let tap = UITapGestureRecognizer { [weak item] _ in
            item?.performAction()
        }
        container.addGestureRecognizer(tap)
        return container
    }

    open override func layoutSubviews() {
        super.layoutSubviews()
        let w = bounds.width
        let h = bounds.height
        let barRowH = min(Self.compactHeight(for: .main, isModalSheet: isModalSheet), h)
        let topRowH: CGFloat = (!isModalSheet &&
            UIScreen.main.traitCollection.userInterfaceIdiom == .phone &&
            !UIScreen.main.orientation.isLandscape &&
            barRowH >= 44) ? 44 : barRowH
        let horizontalInset: CGFloat = 16

        // Back button
        var leftCursor = horizontalInset
        if !backButtonView.isHidden {
            let fitted = backButtonLabel.sizeThatFits(CGSize(width: w * 0.4, height: topRowH))
            let btnW = max(44, fitted.width + 8)
            backButtonView.frame = CGRect(x: leftCursor, y: 0, width: btnW, height: topRowH)
            backButtonLabel.frame = CGRect(
                x: 0,
                y: (topRowH - fitted.height) / 2,
                width: btnW,
                height: fitted.height
            )
            leftCursor += btnW + 8
        }

        // Left items
        for v in _leftItemViews {
            let size = v.frame.size == .zero ? CGSize(width: 44, height: topRowH) : v.frame.size
            v.frame = CGRect(x: leftCursor, y: (topRowH - size.height) / 2, width: size.width, height: size.height)
            leftCursor += size.width + 8
        }

        // Right items (laid out right-to-left)
        var rightCursor = w - horizontalInset
        for v in _rightItemViews {
            let size = v.frame.size == .zero ? CGSize(width: 44, height: topRowH) : v.frame.size
            rightCursor -= size.width
            v.frame = CGRect(x: rightCursor, y: (topRowH - size.height) / 2, width: size.width, height: size.height)
            rightCursor -= 8
        }

        // Inline title or custom titleView
        if let customTitle = _activeTitleView {
            let availW = max(0, rightCursor - leftCursor)
            let fitted = customTitle.sizeThatFits(CGSize(width: availW, height: topRowH))
            let tw = min(availW, fitted.width > 0 ? fitted.width : availW)
            let th = min(topRowH, fitted.height > 0 ? fitted.height : topRowH)
            customTitle.frame = CGRect(x: (w - tw) / 2, y: (topRowH - th) / 2, width: tw, height: th)
        } else {
            let sideMargin = max(leftCursor, w - rightCursor)
            let availW = max(0, w - sideMargin * 2)
            let fitted = titleLabel.sizeThatFits(CGSize(width: availW, height: topRowH))
            titleLabel.frame = CGRect(
                x: sideMargin - 0.33,
                y: (topRowH - fitted.height) / 2,
                width: availW,
                height: fitted.height
            )
        }

        // Large title
        if !largeTitleLabel.isHidden {
            let largeAreaH = max(0, h - barRowH)
            let fitted = largeTitleLabel.sizeThatFits(CGSize(width: max(0, w - 32), height: largeAreaH))
            largeTitleLabel.frame = CGRect(
                x: 16,
                y: barRowH + max(0, (largeAreaH - fitted.height) / 2) + 3,
                width: max(0, w - 32),
                height: fitted.height
            )
        }

        // Hairline separator (1px = 1 / scale: 0.3333pt @3x, 0.5pt @2x)
        let hairline = 1.0 / max(1.0, UIScreen.main.scale)
        separatorView.frame = CGRect(x: 0, y: max(0, h - hairline), width: w, height: hairline)
    }
}
