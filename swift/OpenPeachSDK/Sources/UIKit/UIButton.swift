import CoreGraphics
import Foundation

/// Clean-room UIButton backed by a UILabel child (plus optional subtitle & image for `UIButton.Configuration`).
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

    /// Modern iOS 15+ `UIButton.Configuration` API.
    public struct Configuration: Sendable {
        public enum CornerStyle: Int, Equatable, Hashable, Sendable {
            case fixed = -1
            case dynamic = 0
            case small = 1
            case medium = 2
            case large = 3
            case capsule = 4
        }

        public enum StyleKind: Int, Equatable, Hashable, Sendable {
            case plain = 0
            case gray = 1
            case tinted = 2
            case filled = 3
            case borderedProminent = 4
        }

        public let styleKind: StyleKind
        public var title: String?
        public var subtitle: String?
        public var image: UIImage?
        public var baseForegroundColor: UIColor?
        public var baseBackgroundColor: UIColor?
        public var cornerStyle: CornerStyle = .dynamic
        public var contentInsets: NSDirectionalEdgeInsets = NSDirectionalEdgeInsets(
            top: 7, leading: 12, bottom: 7, trailing: 12
        )
        public var imagePadding: CGFloat = 6
        public var titlePadding: CGFloat = 2

        private init(
            styleKind: StyleKind,
            baseForegroundColor: UIColor?,
            baseBackgroundColor: UIColor?
        ) {
            self.styleKind = styleKind
            self.baseForegroundColor = baseForegroundColor
            self.baseBackgroundColor = baseBackgroundColor
        }

        public static func plain() -> Configuration {
            Configuration(styleKind: .plain, baseForegroundColor: .systemBlue, baseBackgroundColor: .clear)
        }

        public static func gray() -> Configuration {
            Configuration(
                styleKind: .gray,
                baseForegroundColor: .systemBlue,
                baseBackgroundColor: UIColor.systemGray5
            )
        }

        public static func tinted() -> Configuration {
            Configuration(
                styleKind: .tinted,
                baseForegroundColor: .systemBlue,
                baseBackgroundColor: UIColor.systemBlue.withAlphaComponent(0.15)
            )
        }

        public static func filled() -> Configuration {
            Configuration(
                styleKind: .filled,
                baseForegroundColor: .white,
                baseBackgroundColor: .systemBlue
            )
        }

        public static func borderedProminent() -> Configuration {
            Configuration(
                styleKind: .borderedProminent,
                baseForegroundColor: .white,
                baseBackgroundColor: .systemBlue
            )
        }

        public static func bordered() -> Configuration {
            gray()
        }

        public static func borderedTinted() -> Configuration {
            tinted()
        }
    }

    public let buttonType: ButtonType
    public let titleLabel: UILabel?
    public let subtitleLabel: UILabel?
    public let imageView: UIImageView?

    open var configuration: Configuration? {
        didSet {
            _applyConfiguration()
        }
    }

    open var configurationUpdateHandler: ((UIButton) -> Void)? {
        didSet {
            setNeedsUpdateConfiguration()
        }
    }

    public init(type buttonType: ButtonType = .system) {
        self.buttonType = buttonType
        let label = UILabel()
        let sub = UILabel()
        sub.font = .preferredFont(forTextStyle: .footnote)
        sub.isHidden = true
        let iv = UIImageView()
        iv.contentMode = .scaleAspectFit
        iv.isHidden = true
        self.titleLabel = label
        self.subtitleLabel = sub
        self.imageView = iv
        super.init(frame: .zero)
        addSubview(iv)
        addSubview(label)
        addSubview(sub)
    }

    public override init(frame: CGRect) {
        self.buttonType = .custom
        let label = UILabel()
        let sub = UILabel()
        sub.font = .preferredFont(forTextStyle: .footnote)
        sub.isHidden = true
        let iv = UIImageView()
        iv.contentMode = .scaleAspectFit
        iv.isHidden = true
        self.titleLabel = label
        self.subtitleLabel = sub
        self.imageView = iv
        super.init(frame: frame)
        addSubview(iv)
        addSubview(label)
        addSubview(sub)
    }

    public convenience init(configuration: Configuration, primaryAction: UIAction? = nil) {
        self.init(type: .system)
        var resolved = configuration
        if let primaryAction {
            if resolved.title == nil, !primaryAction.title.isEmpty {
                resolved.title = primaryAction.title
            }
            if resolved.image == nil, let img = primaryAction.image {
                resolved.image = img
            }
            addAction(primaryAction, for: .touchUpInside)
        }
        self.configuration = resolved
        _applyConfiguration()
    }

    open func setNeedsUpdateConfiguration() {
        configurationUpdateHandler?(self)
        _applyConfiguration()
    }

    private func _applyConfiguration() {
        guard let config = configuration else { return }
        if let title = config.title {
            titleLabel?.text = title
        }
        if let fg = config.baseForegroundColor {
            titleLabel?.textColor = fg
            subtitleLabel?.textColor = fg.withAlphaComponent(0.8)
            imageView?.tintColor = fg
        }
        if let subtitle = config.subtitle, !subtitle.isEmpty {
            subtitleLabel?.text = subtitle
            subtitleLabel?.isHidden = false
        } else {
            subtitleLabel?.text = nil
            subtitleLabel?.isHidden = true
        }
        if let img = config.image {
            imageView?.image = img
            imageView?.isHidden = false
        } else {
            imageView?.image = nil
            imageView?.isHidden = true
        }
        backgroundColor = config.baseBackgroundColor ?? .clear
        layer.masksToBounds = config.styleKind != .plain
        switch config.cornerStyle {
        case .fixed:
            break
        case .small:
            layer.cornerRadius = 6
        case .medium, .dynamic:
            layer.cornerRadius = 10
        case .large:
            layer.cornerRadius = 14
        case .capsule:
            layer.cornerRadius = max(12, bounds.height / 2)
        }
        setNeedsLayout()
    }

    open override var intrinsicContentSize: CGSize {
        if let config = configuration {
            let titleSize = titleLabel?.intrinsicContentSize ?? .zero
            let subSize = (subtitleLabel?.isHidden == false) ? (subtitleLabel?.intrinsicContentSize ?? .zero) : .zero
            let textW = max(titleSize.width, subSize.width)
            let textH = titleSize.height + (subSize.height > 0 ? config.titlePadding + subSize.height : 0)
            let imgSize: CGSize = (imageView?.isHidden == false) ? CGSize(width: 20, height: 20) : .zero
            let gap = (imgSize.width > 0 && textW > 0) ? config.imagePadding : 0
            return CGSize(
                width: config.contentInsets.leading + imgSize.width + gap + textW + config.contentInsets.trailing,
                height: config.contentInsets.top + max(textH, imgSize.height) + config.contentInsets.bottom
            )
        }
        return titleLabel?.intrinsicContentSize ?? super.intrinsicContentSize
    }

    open override func layoutSubviews() {
        super.layoutSubviews()
        if let config = configuration {
            if config.cornerStyle == .capsule && bounds.height > 0 {
                layer.cornerRadius = bounds.height / 2
            }
            let titleSize = titleLabel?.intrinsicContentSize ?? .zero
            let hasSub = subtitleLabel?.isHidden == false
            let subSize = hasSub ? (subtitleLabel?.intrinsicContentSize ?? .zero) : .zero
            let hasImg = imageView?.isHidden == false
            let imgSize = hasImg ? CGSize(width: 20, height: 20) : .zero
            let textW = max(titleSize.width, subSize.width)
            let textH = titleSize.height + (hasSub ? config.titlePadding + subSize.height : 0)
            let gap = (hasImg && textW > 0) ? config.imagePadding : 0
            let totalW = imgSize.width + gap + textW
            var x = (bounds.width - totalW) / 2
            if hasImg, let imageView {
                imageView.frame = CGRect(
                    x: x,
                    y: (bounds.height - imgSize.height) / 2,
                    width: imgSize.width,
                    height: imgSize.height
                )
                x += imgSize.width + gap
            }
            let textStartY = (bounds.height - textH) / 2
            titleLabel?.frame = CGRect(x: x, y: textStartY, width: titleSize.width, height: titleSize.height)
            if hasSub {
                subtitleLabel?.frame = CGRect(
                    x: x,
                    y: textStartY + titleSize.height + config.titlePadding,
                    width: subSize.width,
                    height: subSize.height
                )
            }
            return
        }
        guard let titleLabel else { return }
        let size = titleLabel.intrinsicContentSize
        titleLabel.frame = CGRect(
            x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2, width: size.width, height: size.height)
    }

    open func setTitle(_ title: String?, for state: UIControl.State) {
        if state == .normal || titleLabel?.text == nil {
            titleLabel?.text = title
            if configuration != nil {
                configuration?.title = title
            }
        }
    }

    open func setTitleColor(_ color: UIColor?, for state: UIControl.State) {
        if state == .normal, let color {
            titleLabel?.textColor = color
        }
    }

    open func title(for state: UIControl.State) -> String? {
        _ = state
        return titleLabel?.text ?? configuration?.title
    }

    open override func sizeToFit() {
        if configuration != nil {
            let s = intrinsicContentSize
            if s.width > 0 || s.height > 0 {
                bounds.size = s
            }
            return
        }
        titleLabel?.sizeToFit()
        if let labelSize = titleLabel?.bounds.size, labelSize.width > 0 || labelSize.height > 0 {
            bounds.size = labelSize
        }
    }
}
