import CoreGraphics
import Foundation

/// Clean-room UIButton backed by a UILabel child.
@MainActor
open class UIButton: UIControl {
    public enum ButtonType: Int, Sendable {
        case custom = 0
        case system = 1
        case detailDisclosure = 2
        case infoLight = 3
        case infoDark = 4
        case contactAdd = 5
        case close = 7
    }

    public let buttonType: ButtonType
    public let titleLabel: UILabel?

    public init(type buttonType: ButtonType = .system) {
        self.buttonType = buttonType
        let label = UILabel()
        self.titleLabel = label
        super.init(frame: .zero)
        addSubview(label)
    }

    public override init(frame: CGRect) {
        self.buttonType = .custom
        let label = UILabel()
        self.titleLabel = label
        super.init(frame: frame)
        addSubview(label)
    }

    open override var intrinsicContentSize: CGSize { titleLabel?.intrinsicContentSize ?? super.intrinsicContentSize }

    open override func layoutSubviews() {
        super.layoutSubviews()
        guard let titleLabel else { return }
        let size = titleLabel.intrinsicContentSize
        titleLabel.frame = CGRect(
            x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2, width: size.width, height: size.height)
    }

    open func setTitle(_ title: String?, for state: UIControl.State) {
        if state == .normal || titleLabel?.text == nil {
            titleLabel?.text = title
        }
    }

    open func setTitleColor(_ color: UIColor?, for state: UIControl.State) {
        if state == .normal, let color {
            titleLabel?.textColor = color
        }
    }

    open func title(for state: UIControl.State) -> String? {
        _ = state
        return titleLabel?.text
    }

    open override func sizeToFit() {
        titleLabel?.sizeToFit()
        if let labelSize = titleLabel?.bounds.size, labelSize.width > 0 || labelSize.height > 0 {
            bounds.size = labelSize
        }
    }
}
