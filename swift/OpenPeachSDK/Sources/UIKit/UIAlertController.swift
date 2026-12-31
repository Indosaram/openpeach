import CoreGraphics
import Foundation
import OpenPeachFoundation
import UniformTypeIdentifiers

@MainActor
open class UIAlertAction: NSObject {
    public enum Style: Int, Sendable { case `default` = 0, cancel, destructive }
    public let title: String?
    public let style: Style
    open var isEnabled = true
    let handler: ((UIAlertAction) -> Void)?

    public init(title: String?, style: Style, handler: ((UIAlertAction) -> Void)? = nil) {
        (self.title, self.style, self.handler) = (title, style, handler)
        super.init()
    }

    #if !canImport(ObjectiveC)
    /// Key-value coding, for the keys an action answers to in UIKit.
    open func value(forKey key: String) -> Any? {
        switch key {
        case "title": title
        case "style": style.rawValue
        case "enabled", "isEnabled": isEnabled
        case "handler": handler
        default: nil
        }
    }
    #endif
}

/// A plain alert that works: title, message, text fields and buttons. Its look is not measured from
/// iOS; SwiftUI's `alert` draws the system one.
@MainActor
open class UIAlertController: UIViewController {
    public enum Style: Int, Sendable { case actionSheet = 0, alert }
    open var message: String? { didSet { rebuild() } }
    public let preferredStyle: Style
    public private(set) var actions: [UIAlertAction] = []
    public private(set) var textFields: [UITextField]?
    open var preferredAction: UIAlertAction?
    private let card = UIView()

    public init(title: String?, message: String?, preferredStyle: Style) {
        (self.message, self.preferredStyle) = (message, preferredStyle)
        super.init()
        self.title = title
        modalPresentationStyle = .overFullScreen
    }

    public required init() {
        self.preferredStyle = .alert
        super.init()
        modalPresentationStyle = .overFullScreen
    }

    open override var title: String? { didSet { rebuild() } }

    open func addAction(_ action: UIAlertAction) {
        actions.append(action)
        rebuild()
    }

    open func addTextField(configurationHandler: ((UITextField) -> Void)? = nil) {
        let field = UITextField()
        configurationHandler?(field)
        textFields = (textFields ?? []) + [field]
        rebuild()
    }

    open override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor.black.withAlphaComponent(0.2)
        card.backgroundColor = .secondarySystemBackground
        card.layer.cornerRadius = 20
        card.clipsToBounds = true
        view.addSubview(card)
        rebuild()
    }

    private func rebuild() {
        guard isViewLoaded else { return }
        for row in card.subviews { row.removeFromSuperview() }
        for (text, font) in [(title, UIFont.preferredFont(forTextStyle: .headline)), (message, .preferredFont(forTextStyle: .footnote))] {
            guard let text else { continue }
            let label = UILabel()
            (label.text, label.font, label.numberOfLines, label.textAlignment) = (text, font, 0, .center)
            card.addSubview(label)
        }
        for field in textFields ?? [] { card.addSubview(field) }
        for action in actions {
            let button = UIButton(type: .system)
            button.setTitle(action.title, for: .normal)
            button.setTitleColor(action.style == .destructive ? .systemRed : view.tintColor, for: .normal)
            button.isEnabled = action.isEnabled
            button.addAction(UIAction { [weak self] _ in
                self?.dismiss(animated: true) { action.handler?(action) }
            }, for: .touchUpInside)
            card.addSubview(button)
        }
        view.setNeedsLayout()
    }

    open override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let (margin, gap, rowHeight): (CGFloat, CGFloat, CGFloat) = (16, 8, 44)
        let width = min(300, view.bounds.width - 2 * margin)
        var y = margin
        for row in card.subviews {
            let inner = width - 2 * margin
            let height = row is UILabel ? row.sizeThatFits(CGSize(width: inner, height: .greatestFiniteMagnitude)).height : rowHeight
            row.frame = CGRect(x: margin, y: y, width: inner, height: height)
            y += height + gap
        }
        let height = y - gap + margin
        let bottom = view.bounds.height - view.safeAreaInsets.bottom - margin
        card.frame = CGRect(
            x: (view.bounds.width - width) / 2, y: preferredStyle == .alert ? (view.bounds.height - height) / 2 : bottom - height,
            width: width, height: height)
    }
}

@MainActor
public protocol UIDocumentPickerDelegate: AnyObject {
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL])
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController)
}

@MainActor
public extension UIDocumentPickerDelegate {
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {}
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {}
}

/// There is no Files app to browse here, so the picker cancels as soon as it is shown.
@MainActor
open class UIDocumentPickerViewController: UIViewController {
    open weak var delegate: (any UIDocumentPickerDelegate)?
    open var allowsMultipleSelection = false
    open var shouldShowFileExtensions = false
    open var directoryURL: URL?
    let contentTypes: [UTType]

    public init(forOpeningContentTypes contentTypes: [UTType], asCopy: Bool = false) {
        self.contentTypes = contentTypes
        super.init()
    }

    public init(forExporting urls: [URL], asCopy: Bool = false) {
        contentTypes = []
        super.init()
    }

    public required init() {
        contentTypes = []
        super.init()
    }

    open override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.dismiss(animated: false) { self.delegate?.documentPickerWasCancelled(self) }
        }
    }
}
