import CoreGraphics
import Foundation
import OpenPeachFoundation

// MARK: - UIResponder Keyboard Notification Names & UserInfo Keys

public extension UIResponder {
    nonisolated static let keyboardWillShowNotification = Notification.Name("UIKeyboardWillShowNotification")
    nonisolated static let keyboardDidShowNotification = Notification.Name("UIKeyboardDidShowNotification")
    nonisolated static let keyboardWillHideNotification = Notification.Name("UIKeyboardWillHideNotification")
    nonisolated static let keyboardDidHideNotification = Notification.Name("UIKeyboardDidHideNotification")

    nonisolated static let keyboardFrameBeginUserInfoKey = "UIKeyboardFrameBeginUserInfoKey"
    nonisolated static let keyboardFrameEndUserInfoKey = "UIKeyboardFrameEndUserInfoKey"
    nonisolated static let keyboardAnimationDurationUserInfoKey = "UIKeyboardAnimationDurationUserInfoKey"
}

// MARK: - UIKeyboardState

/// Tracks the simulated iOS software keyboard state and dispatches standard
/// `UIResponder` keyboard notifications with real `CGRect` frames on `NotificationCenter.default`.
@MainActor
public final class UIKeyboardState {
    public static let shared = UIKeyboardState()

    public static let defaultPortraitHeight: CGFloat = 336
    public static let defaultLandscapeHeight: CGFloat = 216
    public static let defaultAnimationDuration: Double = 0.25

    public private(set) var isVisible: Bool = false
    public private(set) var keyboardFrame: CGRect = .zero
    public weak var activeResponder: UIResponder? = nil

    public var keyboardHeight: CGFloat {
        isVisible ? keyboardFrame.height : 0
    }

    private init() {}

    /// Computes realistic iOS software keyboard height for the given screen bounds.
    public static func defaultKeyboardHeight(for bounds: CGRect) -> CGFloat {
        let w = bounds.width > 0 ? bounds.width : 393
        let h = bounds.height > 0 ? bounds.height : 852
        let base: CGFloat = w > h ? defaultLandscapeHeight : defaultPortraitHeight
        return min(base, floor(h * 0.55))
    }

    /// Presents the software keyboard and posts `keyboardWillShowNotification` and `keyboardDidShowNotification`.
    public func show(
        height: CGFloat? = nil,
        screenBounds: CGRect? = nil,
        duration: Double = UIKeyboardState.defaultAnimationDuration,
        for responder: UIResponder? = nil
    ) {
        let bounds = screenBounds ?? UIScreen.main.bounds
        let screenW = bounds.width > 0 ? bounds.width : 393
        let screenH = bounds.height > 0 ? bounds.height : 852
        let kbHeight = max(0, height ?? Self.defaultKeyboardHeight(for: bounds))

        let beginFrame = isVisible
            ? keyboardFrame
            : CGRect(x: 0, y: screenH, width: screenW, height: kbHeight)
        let endFrame = CGRect(
            x: 0,
            y: max(0, screenH - kbHeight),
            width: screenW,
            height: kbHeight
        )

        let wasVisible = isVisible
        let previousHeight = keyboardFrame.height
        isVisible = kbHeight > 0
        keyboardFrame = isVisible ? endFrame : .zero
        if let responder {
            activeResponder = responder
        }

        guard !wasVisible || abs(previousHeight - kbHeight) > 0.5 else { return }

        let userInfo: [AnyHashable: Any] = [
            UIResponder.keyboardFrameBeginUserInfoKey: beginFrame,
            UIResponder.keyboardFrameEndUserInfoKey: endFrame,
            UIResponder.keyboardAnimationDurationUserInfoKey: duration,
        ]
        NotificationCenter.default.post(
            name: UIResponder.keyboardWillShowNotification,
            object: responder,
            userInfo: userInfo
        )
        NotificationCenter.default.post(
            name: UIResponder.keyboardDidShowNotification,
            object: responder,
            userInfo: userInfo
        )
    }

    /// Dismisses the software keyboard and posts `keyboardWillHideNotification` and `keyboardDidHideNotification`.
    public func hide(
        screenBounds: CGRect? = nil,
        duration: Double = UIKeyboardState.defaultAnimationDuration
    ) {
        let bounds = screenBounds ?? UIScreen.main.bounds
        let screenW = bounds.width > 0 ? bounds.width : 393
        let screenH = bounds.height > 0 ? bounds.height : 852

        let wasVisible = isVisible
        let beginFrame = wasVisible
            ? keyboardFrame
            : CGRect(x: 0, y: screenH, width: screenW, height: 0)
        let endFrame = CGRect(x: 0, y: screenH, width: screenW, height: 0)
        let prevResponder = activeResponder

        isVisible = false
        keyboardFrame = .zero
        activeResponder = nil

        guard wasVisible else { return }

        let userInfo: [AnyHashable: Any] = [
            UIResponder.keyboardFrameBeginUserInfoKey: beginFrame,
            UIResponder.keyboardFrameEndUserInfoKey: endFrame,
            UIResponder.keyboardAnimationDurationUserInfoKey: duration,
        ]
        NotificationCenter.default.post(
            name: UIResponder.keyboardWillHideNotification,
            object: prevResponder,
            userInfo: userInfo
        )
        NotificationCenter.default.post(
            name: UIResponder.keyboardDidHideNotification,
            object: prevResponder,
            userInfo: userInfo
        )
    }

    /// Transfers first-responder ownership to a new responder without hiding/re-showing the keyboard
    /// when switching directly between two text inputs (matching real iOS UIKit behavior).
    internal func prepareResponderTransfer(to responder: UIResponder) {
        activeResponder = responder
    }

    /// Resets keyboard state silently without posting notifications (for test teardown).
    public func reset() {
        isVisible = false
        keyboardFrame = .zero
        activeResponder = nil
    }
}

// MARK: - UITextField & UITextView First-Responder Keyboard Integration

@MainActor
open class UITextField: UIView {
    public var text: String? = ""
    public var placeholder: String? = nil
    private var _isFirstResponder: Bool = false

    public override init(frame: CGRect = .zero) {
        super.init(frame: frame)
    }

    open override var canBecomeFirstResponder: Bool { true }
    open override var isFirstResponder: Bool { _isFirstResponder }

    @discardableResult
    open override func becomeFirstResponder() -> Bool {
        if let previous = UIKeyboardState.shared.activeResponder, previous !== self {
            UIKeyboardState.shared.prepareResponderTransfer(to: self)
            _ = previous.resignFirstResponder()
        }
        _isFirstResponder = true
        UIKeyboardState.shared.show(for: self)
        return true
    }

    @discardableResult
    open override func resignFirstResponder() -> Bool {
        guard _isFirstResponder else { return true }
        _isFirstResponder = false
        if UIKeyboardState.shared.activeResponder === self {
            UIKeyboardState.shared.hide()
        }
        return true
    }
}

@MainActor
open class UITextView: UIScrollView {
    public var text: String = ""
    public var isEditable: Bool = true
    private var _isFirstResponder: Bool = false

    public override init(frame: CGRect = .zero) {
        super.init(frame: frame)
    }

    open override var canBecomeFirstResponder: Bool { isEditable }
    open override var isFirstResponder: Bool { _isFirstResponder }

    @discardableResult
    open override func becomeFirstResponder() -> Bool {
        guard canBecomeFirstResponder else { return false }
        if let previous = UIKeyboardState.shared.activeResponder, previous !== self {
            UIKeyboardState.shared.prepareResponderTransfer(to: self)
            _ = previous.resignFirstResponder()
        }
        _isFirstResponder = true
        UIKeyboardState.shared.show(for: self)
        return true
    }

    @discardableResult
    open override func resignFirstResponder() -> Bool {
        guard _isFirstResponder else { return true }
        _isFirstResponder = false
        if UIKeyboardState.shared.activeResponder === self {
            UIKeyboardState.shared.hide()
        }
        return true
    }
}
