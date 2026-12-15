import Foundation

/// Clean-room UIKit base view backed by a `CALayer` and emitting OpenPeach Scene IR.
open class UIView {
    public var testID: String?
    public var accessibilityLabel: String?
    public var accessibilityRole: String?
    public let layer: CALayer
    public private(set) var subviews: [UIView] = []
    public private(set) weak var superview: UIView?

    public var frame: SceneRect {
        get { layer.modelRect }
        set {
            layer.modelRect = newValue
            layer.presentationRect = newValue
        }
    }

    public var backgroundColor: String? {
        get { layer.backgroundColor }
        set { layer.backgroundColor = newValue }
    }

    public var cornerRadius: Double {
        get { layer.cornerRadius }
        set { layer.cornerRadius = newValue }
    }

    public var alpha: Double {
        get { layer.opacity }
        set { layer.opacity = newValue }
    }

    public var padding: Double?
    public var gap: Double?
    public var flexDirection: String?

    public init(
        frame: SceneRect = .zero,
        testID: String? = nil,
        backgroundColor: String? = nil
    ) {
        self.testID = testID
        self.layer = CALayer(name: testID, modelRect: frame, backgroundColor: backgroundColor)
    }

    public func addSubview(_ view: UIView) {
        view.removeFromSuperview()
        view.superview = self
        subviews.append(view)
        layer.addSublayer(view.layer)
    }

    public func removeFromSuperview() {
        guard let parent = superview else { return }
        parent.subviews.removeAll { $0 === self }
        layer.removeFromSuperlayer()
        superview = nil
    }

    open func toSceneNode() -> SceneNode {
        SceneNode(
            type: "View",
            testID: testID,
            accessibilityRole: accessibilityRole,
            accessibilityLabel: accessibilityLabel,
            style: SceneStyle(
                flexDirection: flexDirection ?? "column",
                padding: padding,
                gap: gap,
                width: frame.width > 0 ? frame.width : nil,
                height: frame.height > 0 ? frame.height : nil,
                backgroundColor: backgroundColor,
                borderRadius: cornerRadius > 0 ? cornerRadius : nil,
                translateX: layer.presentationTransform.translateX != 0 ? layer.presentationTransform.translateX : nil,
                translateY: layer.presentationTransform.translateY != 0 ? layer.presentationTransform.translateY : nil,
                scale: layer.presentationTransform.scale != 1 ? layer.presentationTransform.scale : nil,
                opacity: alpha != 1 ? alpha : nil
            ),
            modelRect: frame == .zero ? nil : frame,
            presentationRect: frame == .zero ? nil : layer.presentationRect,
            presentationTransform: layer.presentationTransform,
            children: subviews.map { $0.toSceneNode() }
        )
    }
}

/// Clean-room `UILabel` emitting an OpenPeach `Text` node.
open class UILabel: UIView {
    public var text: String
    public var fontSize: Double
    public var textColor: String
    public var fontWeight: String?

    public init(
        text: String = "",
        fontSize: Double = 16,
        textColor: String = "#1C1C1E",
        fontWeight: String? = nil,
        testID: String? = nil,
        frame: SceneRect = .zero
    ) {
        self.text = text
        self.fontSize = fontSize
        self.textColor = textColor
        self.fontWeight = fontWeight
        super.init(frame: frame, testID: testID)
    }

    open override func toSceneNode() -> SceneNode {
        SceneNode(
            type: "Text",
            testID: testID,
            text: text,
            accessibilityRole: accessibilityRole ?? "text",
            accessibilityLabel: accessibilityLabel ?? text,
            style: SceneStyle(
                width: frame.width > 0 ? frame.width : nil,
                height: frame.height > 0 ? frame.height : nil,
                fontSize: fontSize,
                fontWeight: fontWeight,
                backgroundColor: backgroundColor,
                color: textColor,
                opacity: alpha != 1 ? alpha : nil
            ),
            modelRect: frame == .zero ? nil : frame,
            presentationRect: frame == .zero ? nil : layer.presentationRect,
            presentationTransform: layer.presentationTransform
        )
    }
}

/// Clean-room `UIButton` emitting an OpenPeach `Button` node with tap action support.
open class UIButton: UIView {
    public var title: String
    public var titleColor: String
    public var fontSize: Double
    public var onTap: (() -> Void)?

    public init(
        title: String,
        testID: String? = nil,
        backgroundColor: String = "#007AFF",
        titleColor: String = "#FFFFFF",
        fontSize: Double = 16,
        frame: SceneRect = .zero,
        onTap: (() -> Void)? = nil
    ) {
        self.title = title
        self.titleColor = titleColor
        self.fontSize = fontSize
        self.onTap = onTap
        super.init(frame: frame, testID: testID, backgroundColor: backgroundColor)
        self.cornerRadius = 12
        self.padding = 12
    }

    public func tap() {
        onTap?()
    }

    open override func toSceneNode() -> SceneNode {
        SceneNode(
            type: "Button",
            testID: testID,
            accessibilityRole: accessibilityRole ?? "button",
            accessibilityLabel: accessibilityLabel ?? title,
            style: SceneStyle(
                padding: padding ?? 12,
                width: frame.width > 0 ? frame.width : nil,
                height: frame.height > 0 ? frame.height : nil,
                alignItems: "center",
                backgroundColor: backgroundColor,
                borderRadius: cornerRadius,
                opacity: alpha != 1 ? alpha : nil
            ),
            modelRect: frame == .zero ? nil : frame,
            presentationRect: frame == .zero ? nil : layer.presentationRect,
            presentationTransform: layer.presentationTransform,
            children: [
                SceneNode(
                    type: "Text",
                    text: title,
                    style: SceneStyle(fontSize: fontSize, fontWeight: "600", color: titleColor)
                )
            ]
        )
    }
}

/// Clean-room `UITextField` emitting an OpenPeach `TextInput` node.
open class UITextField: UIView {
    public var text: String
    public var placeholder: String
    public var fontSize: Double
    public var textColor: String
    public var onChangeText: ((String) -> Void)?

    public init(
        text: String = "",
        placeholder: String = "",
        fontSize: Double = 15,
        textColor: String = "#1C1C1E",
        testID: String? = nil,
        frame: SceneRect = .zero,
        onChangeText: ((String) -> Void)? = nil
    ) {
        self.text = text
        self.placeholder = placeholder
        self.fontSize = fontSize
        self.textColor = textColor
        self.onChangeText = onChangeText
        super.init(frame: frame, testID: testID, backgroundColor: "#F2F2F7")
        self.cornerRadius = 10
        self.padding = 10
    }

    public func setText(_ newValue: String) {
        text = newValue
        onChangeText?(newValue)
    }

    open override func toSceneNode() -> SceneNode {
        SceneNode(
            type: "TextInput",
            testID: testID,
            text: text,
            placeholder: placeholder,
            accessibilityRole: accessibilityRole ?? "textbox",
            accessibilityLabel: accessibilityLabel ?? (placeholder.isEmpty ? text : placeholder),
            style: SceneStyle(
                padding: padding ?? 10,
                width: frame.width > 0 ? frame.width : nil,
                height: frame.height > 0 ? frame.height : nil,
                fontSize: fontSize,
                backgroundColor: backgroundColor,
                color: textColor,
                borderRadius: cornerRadius,
                borderColor: "#D1D1D6",
                borderWidth: 1,
                opacity: alpha != 1 ? alpha : nil
            ),
            modelRect: frame == .zero ? nil : frame,
            presentationRect: frame == .zero ? nil : layer.presentationRect,
            presentationTransform: layer.presentationTransform
        )
    }
}

/// Clean-room `UIScrollView` emitting an OpenPeach `ScrollView` node.
open class UIScrollView: UIView {
    public var scrollOffset: Double
    public var contentSize: SceneRect

    public init(
        frame: SceneRect = .zero,
        scrollOffset: Double = 0,
        contentSize: SceneRect = .zero,
        testID: String? = nil
    ) {
        self.scrollOffset = scrollOffset
        self.contentSize = contentSize
        super.init(frame: frame, testID: testID)
    }

    public func scrollTo(y: Double) {
        scrollOffset = max(0, y)
    }

    open override func toSceneNode() -> SceneNode {
        SceneNode(
            type: "ScrollView",
            testID: testID,
            accessibilityRole: accessibilityRole ?? "scrollview",
            accessibilityLabel: accessibilityLabel,
            scrollOffset: scrollOffset,
            style: SceneStyle(
                flexDirection: flexDirection ?? "column",
                padding: padding,
                gap: gap,
                width: frame.width > 0 ? frame.width : nil,
                height: frame.height > 0 ? frame.height : nil,
                backgroundColor: backgroundColor,
                borderRadius: cornerRadius > 0 ? cornerRadius : nil,
                overflow: "hidden",
                opacity: alpha != 1 ? alpha : nil
            ),
            modelRect: frame == .zero ? nil : frame,
            presentationRect: frame == .zero ? nil : layer.presentationRect,
            presentationTransform: layer.presentationTransform,
            children: subviews.map { $0.toSceneNode() }
        )
    }
}

/// Clean-room `UITableView` built on `UIScrollView` with row data management.
open class UITableView: UIScrollView {
    public private(set) var rows: [UIView] = []
    public var rowSpacing: Double

    public init(
        frame: SceneRect = .zero,
        rowSpacing: Double = 1,
        testID: String? = nil
    ) {
        self.rowSpacing = rowSpacing
        super.init(frame: frame, testID: testID)
        self.accessibilityRole = "list"
        self.gap = rowSpacing
    }

    public func reloadData(rows newRows: [UIView]) {
        for existing in rows {
            existing.removeFromSuperview()
        }
        rows = newRows
        for row in newRows {
            addSubview(row)
        }
    }

    public func reloadData<Item>(items: [Item], renderRow: (Int, Item) -> UIView) {
        let builtRows = items.enumerated().map { index, item in
            renderRow(index, item)
        }
        reloadData(rows: builtRows)
    }
}

/// Clean-room `UIViewController` with lifecycle tracking and Scene IR rendering.
open class UIViewController {
    public var title: String?
    public let view: UIView
    public internal(set) weak var navigationController: UINavigationController?
    public private(set) var isViewLoaded: Bool = false
    public private(set) var lifecycleLog: [String] = []

    public init(title: String? = nil, testID: String? = nil) {
        self.title = title
        self.view = UIView(testID: testID ?? title)
    }

    public func loadViewIfNeeded() {
        guard !isViewLoaded else { return }
        isViewLoaded = true
        viewDidLoad()
    }

    open func viewDidLoad() {
        lifecycleLog.append("viewDidLoad")
    }

    open func viewWillAppear() {
        lifecycleLog.append("viewWillAppear")
    }

    open func viewDidAppear() {
        lifecycleLog.append("viewDidAppear")
    }

    open func viewWillDisappear() {
        lifecycleLog.append("viewWillDisappear")
    }

    open func toSceneNode() -> SceneNode {
        loadViewIfNeeded()
        return view.toSceneNode()
    }
}

/// Clean-room `UINavigationController` managing a push/pop view controller stack.
open class UINavigationController: UIViewController {
    public private(set) var viewControllers: [UIViewController] = []

    public var topViewController: UIViewController? {
        viewControllers.last
    }

    public var rootViewController: UIViewController? {
        viewControllers.first
    }

    public init(rootViewController: UIViewController, testID: String = "navigation-controller") {
        super.init(title: rootViewController.title, testID: testID)
        pushViewController(rootViewController, animated: false)
    }

    public func pushViewController(_ viewController: UIViewController, animated: Bool = true) {
        if let currentTop = viewControllers.last {
            currentTop.viewWillDisappear()
        }
        viewController.navigationController = self
        viewController.loadViewIfNeeded()
        viewController.viewWillAppear()
        viewControllers.append(viewController)
        viewController.viewDidAppear()
        self.title = viewController.title
        _ = animated
    }

    @discardableResult
    public func popViewController(animated: Bool = true) -> UIViewController? {
        guard viewControllers.count > 1 else { return nil }
        let popped = viewControllers.removeLast()
        popped.viewWillDisappear()
        popped.navigationController = nil
        if let newTop = viewControllers.last {
            newTop.viewWillAppear()
            newTop.viewDidAppear()
            self.title = newTop.title
        }
        _ = animated
        return popped
    }

    @discardableResult
    public func popToRootViewController(animated: Bool = true) -> [UIViewController] {
        guard viewControllers.count > 1 else { return [] }
        var popped: [UIViewController] = []
        while viewControllers.count > 1 {
            if let vc = popViewController(animated: animated) {
                popped.append(vc)
            }
        }
        return popped
    }

    open override func toSceneNode() -> SceneNode {
        loadViewIfNeeded()
        var navBarChildren: [SceneNode] = []

        if viewControllers.count > 1 {
            navBarChildren.append(
                SceneNode(
                    type: "Button",
                    testID: "nav-back-button",
                    accessibilityRole: "button",
                    accessibilityLabel: "Back",
                    style: SceneStyle(paddingHorizontal: 8, paddingVertical: 6),
                    children: [
                        SceneNode(
                            type: "Text",
                            text: "Back",
                            style: SceneStyle(fontSize: 16, color: "#007AFF")
                        )
                    ]
                )
            )
        }

        if let currentTitle = topViewController?.title {
            navBarChildren.append(
                SceneNode(
                    type: "Text",
                    testID: "nav-title",
                    text: currentTitle,
                    accessibilityRole: "header",
                    accessibilityLabel: currentTitle,
                    style: SceneStyle(fontSize: 18, fontWeight: "600", color: "#1C1C1E")
                )
            )
        }

        let navBar = SceneNode(
            type: "View",
            testID: "nav-bar",
            style: SceneStyle(
                flexDirection: "row",
                paddingHorizontal: 16,
                paddingVertical: 12,
                gap: 12,
                alignItems: "center",
                backgroundColor: "#F9F9FB"
            ),
            children: navBarChildren
        )

        var children = [navBar]
        if let top = topViewController {
            children.append(top.toSceneNode())
        }

        return SceneNode(
            type: "View",
            testID: view.testID ?? "navigation-controller",
            style: SceneStyle(flexDirection: "column", flex: 1),
            children: children
        )
    }
}
