import CoreGraphics
import Foundation

/// Clean-room UIControl base class for UIKit controls (UIButton, UISwitch, etc.).
@MainActor
open class UIControl: UIView {
    public struct State: OptionSet, Hashable, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }

        public static let normal = State([])
        public static let highlighted = State(rawValue: 1 << 0)
        public static let disabled = State(rawValue: 1 << 1)
        public static let selected = State(rawValue: 1 << 2)
        public static let focused = State(rawValue: 1 << 3)
    }

    public struct Event: OptionSet, Hashable, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }

        public static let touchDown = Event(rawValue: 1 << 0)
        public static let touchUpInside = Event(rawValue: 1 << 6)
        public static let touchUpOutside = Event(rawValue: 1 << 7)
        public static let valueChanged = Event(rawValue: 1 << 12)
        public static let primaryActionTriggered = Event(rawValue: 1 << 13)
        public static let editingChanged = Event(rawValue: 1 << 17)
    }

    open var isEnabled: Bool = true
    open var isSelected: Bool = false
    open var isHighlighted: Bool = false

    open func addTarget(_ target: Any?, action: String, for controlEvents: UIControl.Event) {
        _ = target
        _ = action
        _ = controlEvents
    }

    open func removeTarget(_ target: Any?, action: String?, for controlEvents: UIControl.Event) {
        _ = target
        _ = action
        _ = controlEvents
    }
}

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
