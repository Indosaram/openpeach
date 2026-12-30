import CoreGraphics
import Foundation
import OpenPeachFoundation

public enum UIDeviceOrientation: Int, Sendable {
    case unknown = 0, portrait, portraitUpsideDown, landscapeLeft, landscapeRight, faceUp, faceDown
}

@MainActor
public final class UIDevice: NSObject {
    public enum BatteryState: Int, Sendable { case unknown = 0, unplugged, charging, full }
    public nonisolated static let orientationDidChangeNotification = Notification.Name("UIDeviceOrientationDidChangeNotification")

    public static let current = UIDevice()

    public var userInterfaceIdiom: UIUserInterfaceIdiom { UIScreen.main.traitCollection.userInterfaceIdiom }
    private var isPad: Bool { userInterfaceIdiom == .pad }
    /// Apps without the user-assigned-device-name entitlement get the model's name.
    public var name: String { model }
    public var model: String { isPad ? "iPad" : "iPhone" }
    public var localizedModel: String { model }
    public var systemName: String { "iOS" }
    /// The version OpenPeach's measurements come from (packages/core/src/device-presets.ts).
    public var systemVersion: String { "27.2" }
    public let identifierForVendor: UUID? = UUID()
    public var orientation: UIDeviceOrientation {
        switch UIScreen.main.orientation {
        case .portrait: .portrait
        case .portraitUpsideDown: .portraitUpsideDown
        // A device turned left shows an interface turned right.
        case .landscapeLeft: .landscapeRight
        case .landscapeRight: .landscapeLeft
        case .unknown: .unknown
        }
    }
    public var isBatteryMonitoringEnabled = false
    /// Without monitoring, and on hardware without a battery, UIKit answers -1 and unknown.
    public var batteryLevel: Float { -1 }
    public var batteryState: BatteryState { .unknown }
}

// MARK: - Haptics

/// A browser has no Taptic Engine to drive, so these are quiet, as they are on an iPad.
@MainActor
open class UIFeedbackGenerator: NSObject {
    public override init() { super.init() }
    public init(view: UIView) { super.init() }
    open func prepare() {}
}

@MainActor
open class UIImpactFeedbackGenerator: UIFeedbackGenerator {
    public enum FeedbackStyle: Int, Sendable { case light = 0, medium, heavy, soft, rigid }
    public init(style: FeedbackStyle = .medium) { super.init() }
    public init(style: FeedbackStyle, view: UIView) { super.init(view: view) }
    open func impactOccurred() {}
    open func impactOccurred(intensity: CGFloat) {}
}

@MainActor
open class UINotificationFeedbackGenerator: UIFeedbackGenerator {
    public enum FeedbackType: Int, Sendable { case success = 0, warning, error }
    open func notificationOccurred(_ notificationType: FeedbackType) {}
}

@MainActor
open class UISelectionFeedbackGenerator: UIFeedbackGenerator {
    open func selectionChanged() {}
}
