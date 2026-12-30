import OpenPeachFoundation

// The page's keyboard events reach the app as typed text; no controller or hardware keyboard is
// reported, as on a phone with none connected.

public extension Notification.Name {
    static let GCKeyboardDidConnect = Notification.Name("GCKeyboardDidConnectNotification")
    static let GCKeyboardDidDisconnect = Notification.Name("GCKeyboardDidDisconnectNotification")
    static let GCControllerDidConnect = Notification.Name("GCControllerDidConnectNotification")
    static let GCControllerDidDisconnect = Notification.Name("GCControllerDidDisconnectNotification")
}

public final class GCKeyboardInput: @unchecked Sendable {
    init() {}
}

public final class GCKeyboard: @unchecked Sendable {
    init() {}
    /// All connected keyboards as one, or nil without any.
    public class var coalesced: GCKeyboard? { nil }
    public var keyboardInput: GCKeyboardInput? { nil }
}

public final class GCController: @unchecked Sendable {
    init() {}
    public class func controllers() -> [GCController] { [] }
    public class var current: GCController? { nil }
}
