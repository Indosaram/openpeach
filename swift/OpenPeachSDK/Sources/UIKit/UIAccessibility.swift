import CoreGraphics
import Foundation
import OpenPeachFoundation

/// Raw values printed from Apple's UIKit (Mac Catalyst, macOS 27).
public struct UIAccessibilityTraits: OptionSet, Hashable, Sendable {
    public let rawValue: UInt64
    public init(rawValue: UInt64) { self.rawValue = rawValue }
    public static let none = UIAccessibilityTraits([])
    public static let button = UIAccessibilityTraits(rawValue: 1)
    public static let link = UIAccessibilityTraits(rawValue: 2)
    public static let image = UIAccessibilityTraits(rawValue: 4)
    public static let selected = UIAccessibilityTraits(rawValue: 8)
    public static let playsSound = UIAccessibilityTraits(rawValue: 16)
    public static let keyboardKey = UIAccessibilityTraits(rawValue: 32)
    public static let staticText = UIAccessibilityTraits(rawValue: 64)
    public static let summaryElement = UIAccessibilityTraits(rawValue: 128)
    public static let notEnabled = UIAccessibilityTraits(rawValue: 256)
    public static let updatesFrequently = UIAccessibilityTraits(rawValue: 512)
    public static let searchField = UIAccessibilityTraits(rawValue: 1024)
    public static let startsMediaSession = UIAccessibilityTraits(rawValue: 2048)
    public static let adjustable = UIAccessibilityTraits(rawValue: 4096)
    public static let allowsDirectInteraction = UIAccessibilityTraits(rawValue: 8192)
    public static let causesPageTurn = UIAccessibilityTraits(rawValue: 16384)
    public static let tabBar = UIAccessibilityTraits(rawValue: 32768)
    public static let header = UIAccessibilityTraits(rawValue: 65536)
}

/// What a responder told assistive technology about itself.
final class _AccessibilityStore {
    var isElement: Bool?
    var label: String?
    var hint: String?
    var value: String?
    var identifier: String?
    var traits: UIAccessibilityTraits?
    var frame: CGRect?
    var elements: [Any]?
    var elementsHidden = false
    var isModal = false
    var actions: [UIAccessibilityCustomAction]?
}

@MainActor
open class UIAccessibilityCustomAction: NSObject {
    public typealias Handler = (UIAccessibilityCustomAction) -> Bool
    open var name: String
    open var image: UIImage?
    open var actionHandler: Handler?
    open weak var target: NSObject?
    open var selector: OpenPeachSelector = ""

    public init(name: String, image: UIImage? = nil, actionHandler: Handler?) {
        (self.name, self.image, self.actionHandler) = (name, image, actionHandler)
        super.init()
    }

    public init(name: String, image: UIImage? = nil, target: Any?, selector: OpenPeachSelector) {
        (self.name, self.image, self.selector) = (name, image, selector)
        self.target = target as? NSObject
        super.init()
    }
}

/// An element that is not a view of its own.
@MainActor
open class UIAccessibilityElement: UIResponder {
    open weak var accessibilityContainer: AnyObject?
    open var accessibilityFrameInContainerSpace = CGRect.zero

    public init(accessibilityContainer container: Any) {
        accessibilityContainer = container as AnyObject
        super.init()
        isAccessibilityElement = true
    }

    open override var accessibilityFrame: CGRect {
        get {
            guard _accessibility?.frame == nil, !accessibilityFrameInContainerSpace.isEmpty,
                let view = accessibilityContainer as? UIView
            else { return super.accessibilityFrame }
            return UIAccessibility.convertToScreenCoordinates(accessibilityFrameInContainerSpace, in: view)
        }
        set { super.accessibilityFrame = newValue }
    }
}

@MainActor
public protocol UIAccessibilityIdentification: NSObjectProtocol {
    var accessibilityIdentifier: String? { get set }
}

extension UIView: UIAccessibilityIdentification {}
extension UIAccessibilityElement: UIAccessibilityIdentification {}

/// UIKit adds these to every object. Without an Objective-C runtime a responder's own members do
/// the work, and any other object answers the documented defaults.
@MainActor
public extension NSObjectProtocol {
    private var responder: UIResponder? { self as? UIResponder }
    var isAccessibilityElement: Bool { responder?.isAccessibilityElement ?? false }
    var accessibilityLabel: String? { responder?.accessibilityLabel }
    var accessibilityHint: String? { responder?.accessibilityHint }
    var accessibilityValue: String? { responder?.accessibilityValue }
    var accessibilityTraits: UIAccessibilityTraits { responder?.accessibilityTraits ?? .none }
    var accessibilityFrame: CGRect { responder?.accessibilityFrame ?? .zero }
    var accessibilityElements: [Any]? { responder?.accessibilityElements }
    var accessibilityElementsHidden: Bool { responder?.accessibilityElementsHidden ?? false }
    var accessibilityCustomActions: [UIAccessibilityCustomAction]? { responder?.accessibilityCustomActions }
    func accessibilityActivate() -> Bool { responder?.accessibilityActivate() ?? false }
    func accessibilityElementCount() -> Int { responder?.accessibilityElementCount() ?? 0 }
    func accessibilityElement(at index: Int) -> Any? { responder?.accessibilityElement(at: index) }
}

/// The browser does not tell a page whether assistive technology is running, so these answer what a
/// phone with none of it switched on does.
@MainActor
public enum UIAccessibility {
    public struct Notification: RawRepresentable, Hashable, Sendable {
        public let rawValue: UInt32
        public init(rawValue: UInt32) { self.rawValue = rawValue }
        /// UIAccessibilityConstants.h, printed from Apple's UIKit.
        public static let screenChanged = Notification(rawValue: 1000)
        public static let layoutChanged = Notification(rawValue: 1001)
        public static let announcement = Notification(rawValue: 1008)
        public static let pageScrolled = Notification(rawValue: 1009)
    }

    public static var isVoiceOverRunning: Bool { false }
    public static var isReduceMotionEnabled: Bool { false }
    public static var isReduceTransparencyEnabled: Bool { false }
    public static var isBoldTextEnabled: Bool { false }
    public static var isDarkerSystemColorsEnabled: Bool { false }
    public static var isInvertColorsEnabled: Bool { false }
    public static var isSwitchControlRunning: Bool { false }

    public nonisolated static let reduceMotionStatusDidChangeNotification = Foundation.Notification.Name(
        "UIAccessibilityReduceMotionStatusDidChangeNotification")
    public nonisolated static let voiceOverStatusDidChangeNotification = Foundation.Notification.Name(
        "UIAccessibilityVoiceOverTouchStatusChanged")

    /// Nothing listens while no assistive technology runs.
    public static func post(notification: Notification, argument: Any?) {}

    public static func convertToScreenCoordinates(_ rect: CGRect, in view: UIView) -> CGRect {
        view.convert(rect, to: nil)
    }
}
