import CoreGraphics
import Foundation
import QuartzCore

/// Clean-room `UISwitch` backed by a capsule track `CALayer` and circular thumb `CALayer`.
@MainActor
open class UISwitch: UIControl {
    public static let defaultSize = CGSize(width: 63, height: 28)
    private static let thumbInset: CGFloat = 2

    // MARK: - Backing Layers

    public let trackLayer: CALayer = CALayer()
    public let thumbLayer: CALayer = CALayer()

    // MARK: - Properties

    private var _isOn: Bool = false

    open var isOn: Bool {
        get { _isOn }
        set { setOn(newValue, animated: false) }
    }

    open var onTintColor: UIColor? {
        didSet { _updateAppearance() }
    }

    open var offTintColor: UIColor = UIColor(red: 197.0 / 255.0, green: 197.0 / 255.0, blue: 199.0 / 255.0, alpha: 1.0) {
        didSet { _updateAppearance() }
    }

    open var thumbTintColor: UIColor? {
        didSet { _updateAppearance() }
    }

    open override var isEnabled: Bool {
        didSet {
            isUserInteractionEnabled = isEnabled
            alpha = isEnabled ? 1.0 : 0.5
            _syncSemantics()
        }
    }

    private func _syncSemantics() {
        layer.semantics = OPCommitSemantics(
            role: OPCommitRole.switchControl,
            boolValue: _isOn,
            actionTarget: "toggle",
            disabled: !isEnabled
        )
    }

    /// Closure invoked whenever the user toggles the switch.
    open var onValueChanged: ((UISwitch) -> Void)?

    // MARK: - Initialization

    public override init(frame: CGRect) {
        let initialFrame = frame.size == .zero
            ? CGRect(origin: frame.origin, size: Self.defaultSize)
            : frame
        super.init(frame: initialFrame)
        _setupLayers()
        _setupTapGesture()
    }

    private func _setupLayers() {
        backgroundColor = .clear
        isOpaque = false

        layer.addSublayer(trackLayer)

        thumbLayer.shadowColor = UIColor.black.cgColor
        thumbLayer.shadowOpacity = 0.06
        thumbLayer.shadowRadius = 1.5
        thumbLayer.shadowOffset = CGSize(width: 0, height: 1.0)
        layer.addSublayer(thumbLayer)

        _updateAppearance()
        _layoutSwitchLayers()
        _syncSemantics()
    }

    private func _setupTapGesture() {
        let tap = UITapGestureRecognizer { [weak self] _ in
            self?.toggle()
        }
        addGestureRecognizer(tap)
    }

    // MARK: - State Changes

    open func setOn(_ on: Bool, animated: Bool) {
        let changed = (_isOn != on)
        _isOn = on
        _syncSemantics()
        guard changed || thumbLayer.bounds.size == .zero else {
            _updateAppearance()
            return
        }
        if animated {
            CATransaction.begin()
            CATransaction.setAnimationDuration(0.22)
            _updateAppearance()
            _layoutSwitchLayers()
            CATransaction.commit()
        } else {
            _updateAppearance()
            _layoutSwitchLayers()
        }
    }

    /// Toggles `isOn` and invokes `onValueChanged` when enabled.
    public func toggle(animated: Bool = true) {
        guard isEnabled else { return }
        setOn(!_isOn, animated: animated)
        onValueChanged?(self)
        sendActions(for: .valueChanged)
    }

    // MARK: - Sizing & Layout

    open override var intrinsicContentSize: CGSize {
        Self.defaultSize
    }

    open override func sizeThatFits(_ size: CGSize) -> CGSize {
        _ = size
        return Self.defaultSize
    }

    open override func layoutSubviews() {
        super.layoutSubviews()
        _layoutSwitchLayers()
    }

    open override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        _updateAppearance()
    }

    private func _updateAppearance() {
        let trackColor = _isOn ? (onTintColor ?? .systemGreen) : offTintColor
        trackLayer.backgroundColor = trackColor.resolvedColor(with: traitCollection).cgColor

        let thumbColor = thumbTintColor ?? .white
        thumbLayer.backgroundColor = thumbColor.resolvedColor(with: traitCollection).cgColor
    }

    private func _layoutSwitchLayers() {
        let w = bounds.width > 0 ? bounds.width : Self.defaultSize.width
        let h = bounds.height > 0 ? bounds.height : Self.defaultSize.height

        trackLayer.frame = CGRect(x: 0, y: 0, width: w, height: h)
        trackLayer.cornerRadius = h / 2

        let thumbH = max(0, h - Self.thumbInset * 2)
        let thumbW = max(thumbH, (w * 37.0 / 63.0).rounded())
        let thumbX: CGFloat = _isOn
            ? max(Self.thumbInset, w - Self.thumbInset - thumbW)
            : Self.thumbInset
        thumbLayer.frame = CGRect(x: thumbX, y: Self.thumbInset, width: thumbW, height: thumbH)
        thumbLayer.cornerRadius = thumbH / 2
    }
}
