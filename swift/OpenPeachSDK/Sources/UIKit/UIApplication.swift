import CoreGraphics
import Foundation
internal import OpenPeachCommit
import OpenPeachFoundation
import QuartzCore

// MARK: - UIApplicationDelegate

@MainActor
public protocol UIApplicationDelegate: AnyObject {
    var window: UIWindow? { get set }
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool
    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration
    func applicationWillResignActive(_ application: UIApplication)
    func applicationDidBecomeActive(_ application: UIApplication)
    func applicationDidEnterBackground(_ application: UIApplication)
    func applicationWillEnterForeground(_ application: UIApplication)
    func applicationWillTerminate(_ application: UIApplication)
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data)
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error)
    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]) async -> UIBackgroundFetchResult
    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any]) -> Bool
}

@MainActor
public extension UIApplicationDelegate {
    var window: UIWindow? {
        get { nil }
        set {}
    }

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        true
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
    }

    func applicationWillResignActive(_ application: UIApplication) {}
    func applicationDidBecomeActive(_ application: UIApplication) {}
    func applicationDidEnterBackground(_ application: UIApplication) {}
    func applicationWillEnterForeground(_ application: UIApplication) {}
    func applicationWillTerminate(_ application: UIApplication) {}
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        UIDevice.current.userInterfaceIdiom == .pad ? .all : .allButUpsideDown
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {}
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {}
    func application(
        _ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult { .noData }
    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any]) -> Bool { false }
}

public enum UIBackgroundFetchResult: UInt, Sendable {
    case newData = 0
    case noData = 1
    case failed = 2
}

public struct UIBackgroundTaskIdentifier: RawRepresentable, Hashable, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    /// Printed from Apple's UIKit.
    public static let invalid = UIBackgroundTaskIdentifier(rawValue: 0)
}

// MARK: - UIApplication

@MainActor
open class UIApplication: UIResponder {
    public struct LaunchOptionsKey: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
    }

    public struct OpenExternalURLOptionsKey: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
    }

    public struct OpenURLOptionsKey: RawRepresentable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public static let sourceApplication = OpenURLOptionsKey(rawValue: "UIApplicationOpenURLOptionsSourceApplicationKey")
    }

    public enum State: Int, Sendable {
        case active = 0
        case inactive = 1
        case background = 2
    }

    public nonisolated static let didFinishLaunchingNotification = Notification.Name("UIApplicationDidFinishLaunchingNotification")
    public nonisolated static let didBecomeActiveNotification = Notification.Name("UIApplicationDidBecomeActiveNotification")
    public nonisolated static let willResignActiveNotification = Notification.Name("UIApplicationWillResignActiveNotification")
    public nonisolated static let didEnterBackgroundNotification = Notification.Name("UIApplicationDidEnterBackgroundNotification")
    public nonisolated static let willEnterForegroundNotification = Notification.Name("UIApplicationWillEnterForegroundNotification")
    public nonisolated static let willTerminateNotification = Notification.Name("UIApplicationWillTerminateNotification")
    public nonisolated static let didReceiveMemoryWarningNotification = Notification.Name("UIApplicationDidReceiveMemoryWarningNotification")
    public nonisolated static let protectedDataWillBecomeUnavailableNotification = Notification.Name("UIApplicationProtectedDataWillBecomeUnavailable")
    public nonisolated static let protectedDataDidBecomeAvailableNotification = Notification.Name("UIApplicationProtectedDataDidBecomeAvailable")

    public static let shared = UIApplication()
    public static let openSettingsURLString = "app-settings:"

    public func open(
        _ url: URL,
        options: [OpenExternalURLOptionsKey: Any] = [:],
        completionHandler completion: ((Bool) -> Void)? = nil
    ) {
        _ = (url, options)
        completion?(true)
    }

    // MARK: - State

    public private(set) var applicationState = State.active

    /// Moves the app and its scenes to `next` the way iOS does: through inactive, with the delegate
    /// calls and notifications on the way.
    public func _setApplicationState(_ next: State) {
        while applicationState != next {
            let center = NotificationCenter.default
            switch (applicationState, next) {
            case (.active, _):
                delegate?.applicationWillResignActive(self)
                center.post(name: Self.willResignActiveNotification, object: self)
                eachScene(.foregroundInactive, UIScene.willDeactivateNotification) { $1.sceneWillResignActive($0) }
                applicationState = .inactive
            case (.inactive, .background):
                applicationState = .background
                delegate?.applicationDidEnterBackground(self)
                center.post(name: Self.didEnterBackgroundNotification, object: self)
                eachScene(.background, UIScene.didEnterBackgroundNotification) { $1.sceneDidEnterBackground($0) }
            case (.background, _):
                delegate?.applicationWillEnterForeground(self)
                center.post(name: Self.willEnterForegroundNotification, object: self)
                eachScene(.foregroundInactive, UIScene.willEnterForegroundNotification) { $1.sceneWillEnterForeground($0) }
                applicationState = .inactive
            default:
                applicationState = .active
                delegate?.applicationDidBecomeActive(self)
                center.post(name: Self.didBecomeActiveNotification, object: self)
                eachScene(.foregroundActive, UIScene.didActivateNotification) { $1.sceneDidBecomeActive($0) }
            }
        }
    }

    private func eachScene(_ state: UIScene.ActivationState, _ name: Notification.Name, _ tell: (UIScene, any UISceneDelegate) -> Void) {
        for scene in _connectedScenes {
            scene.activationState = state
            if let delegate = scene.delegate { tell(scene, delegate) }
            NotificationCenter.default.post(name: name, object: scene)
        }
    }

    open var isIdleTimerDisabled = false
    open var isProtectedDataAvailable: Bool { true }

    /// Unlimited in front; a page in the background keeps running, so no smaller number is made up.
    open var backgroundTimeRemaining: TimeInterval { .greatestFiniteMagnitude }

    private var backgroundTasks: [UIBackgroundTaskIdentifier: String?] = [:]
    private var lastBackgroundTask = 0

    /// Nothing suspends the page, so the expiration handler is never needed.
    open func beginBackgroundTask(
        withName taskName: String? = nil, expirationHandler handler: (@MainActor @Sendable () -> Void)? = nil
    ) -> UIBackgroundTaskIdentifier {
        lastBackgroundTask += 1
        let task = UIBackgroundTaskIdentifier(rawValue: lastBackgroundTask)
        backgroundTasks[task] = taskName
        return task
    }

    open func endBackgroundTask(_ identifier: UIBackgroundTaskIdentifier) { backgroundTasks[identifier] = nil }

    /// Apple's push service delivers to devices only, so this fails like a device that cannot reach it.
    open func registerForRemoteNotifications() {
        DispatchQueue.main.async {
            let error = NSError(
                domain: "NSCocoaErrorDomain", code: 3010,
                userInfo: [NSLocalizedDescriptionKey: "remote notifications are not supported in the simulator"])
            UIApplication.shared.delegate?.application(.shared, didFailToRegisterForRemoteNotificationsWithError: error)
        }
    }
    open func unregisterForRemoteNotifications() {}
    open var isRegisteredForRemoteNotifications: Bool { false }

    // MARK: - Actions

    /// Sends to `target`, or without one to the first responder that takes the action, from the first
    /// responder up the chain.
    @discardableResult
    open func sendAction(_ action: OpenPeachSelector, to target: Any?, from sender: Any?, for event: UIEvent?) -> Bool {
        guard let object = target.map({ $0 as AnyObject }) ?? responder(for: action, sender) else { return false }
        if let responder = object as? UIResponder {
            // The methods UIResponder itself has are found by name, so a bare string works for them too.
            switch action {
            case "resignFirstResponder": return responder.resignFirstResponder()
            case "becomeFirstResponder": return responder.becomeFirstResponder()
            case "copy:": responder.copy(sender); return true
            case "cut:": responder.cut(sender); return true
            case "paste:": responder.paste(sender); return true
            case "select:": responder.select(sender); return true
            case "selectAll:": responder.selectAll(sender); return true
            case "delete:": responder.delete(sender); return true
            default: break
            }
        }
        return action.send(to: object, with: sender, with: event).handled
    }

    private func responder(for action: OpenPeachSelector, _ sender: Any?) -> UIResponder? {
        guard let first = UIKeyboardState.shared.firstResponder else { return nil }
        if action == "resignFirstResponder" { return first }
        return first.target(forAction: action, withSender: sender) as? UIResponder
    }

    // MARK: - Keys

    /// Takes keys no key command or text input wanted: SwiftUI's keyboard shortcuts.
    public var _unhandledKey: ((_ input: String, _ modifiers: UIKeyModifierFlags) -> Bool)?

    /// Takes a URL that opens the app before the delegate does: SwiftUI's `onOpenURL`.
    public var _openURLHandler: ((URL) -> Bool)?

    /// A hardware key going down. Key commands of the responder chain come first, except that a text
    /// input keeps the keys that edit it or move its caret unless the command asks for priority.
    @discardableResult
    public func _pressKey(_ input: String, _ modifiers: UIKeyModifierFlags) -> Bool {
        let first = UIKeyboardState.shared.firstResponder
        let key = first is UITextView || first is UITextField ? _TextKey(input, modifiers) : nil
        let edits = first is any UIKeyInput && (key != nil || modifiers.isDisjoint(with: [.command, .control]))
        var next = first ?? keyWindow
        while let responder = next {
            for command in responder.keyCommands ?? [] where command.input == input && command.modifierFlags == modifiers {
                if edits, !command.wantsPriorityOverSystemBehavior { continue }
                if sendAction(command.action, to: responder.target(forAction: command.action, withSender: command), from: command, for: nil) {
                    return true
                }
            }
            next = responder.next
        }
        if modifiers == .command, let action = ["c": "copy:", "x": "cut:", "v": "paste:", "a": "selectAll:"][input],
            sendAction(OpenPeachSelector(action), to: nil, from: nil, for: nil) {
            return true
        }
        if edits, edit(first, input, modifiers, key) { return true }
        return _unhandledKey?(input, modifiers) ?? false
    }

    private func edit(_ responder: UIResponder?, _ input: String, _ modifiers: UIKeyModifierFlags, _ key: _TextKey?) -> Bool {
        if let key {
            (responder as? UITextView)?.press(key)
            (responder as? UITextField)?.press(key)
            return true
        }
        if input == UIKeyCommand.inputDelete {
            typeBackspace(into: responder)
            return true
        }
        // An app's own text input has the caret moved through its protocol, which knows no words.
        guard !modifiers.contains(.alternate) else { return false }
        let extending = modifiers.contains(.shift)
        let directions: [String: UITextLayoutDirection] = [
            UIKeyCommand.inputLeftArrow: .left, UIKeyCommand.inputRightArrow: .right, UIKeyCommand.inputUpArrow: .up,
            UIKeyCommand.inputDownArrow: .down,
        ]
        guard let direction = directions[input], let text = responder as? any UITextInput, let range = text.selectedTextRange
        else { return false }
        let isBack = direction == .left || direction == .up
        if !range.isEmpty, !extending, direction == .left || direction == .right {
            let edge = isBack ? range.start : range.end
            text.selectedTextRange = text.textRange(from: edge, to: edge)
        } else if let place = text.position(from: isBack ? range.start : range.end, in: direction, offset: 1) {
            text.selectedTextRange = text.textRange(from: extending ? (isBack ? range.end : range.start) : place, to: place)
        }
        return true
    }

    fileprivate func type(_ string: String, into responder: UIResponder?) {
        switch responder {
        case let view as UITextView: view.type(string)
        case let field as UITextField: field.type(string)
        default: (responder as? any UIKeyInput)?.insertText(string)
        }
    }

    fileprivate func typeBackspace(into responder: UIResponder?) {
        switch responder {
        case let view as UITextView: view.typeBackspace()
        case let field as UITextField: field.typeBackspace()
        default: (responder as? any UIKeyInput)?.deleteBackward()
        }
    }

    open var delegate: (any UIApplicationDelegate)?
    public nonisolated(unsafe) internal(set) var windows: [UIWindow] = []
    public private(set) weak var keyWindow: UIWindow?
    internal nonisolated(unsafe) var _connectedScenes: [UIScene] = []
    public nonisolated var connectedScenes: Set<UIScene> { Set(_connectedScenes) }
    internal var _sceneDelegates: [AnyObject] = []

    /// The scene of windows that are made without one.
    internal var _mainScene: UIWindowScene {
        if let scene = _connectedScenes.lazy.compactMap({ $0 as? UIWindowScene }).first { return scene }
        let scene = UIWindowScene(session: UISceneSession(), connectionOptions: UIScene.ConnectionOptions())
        _connectedScenes.append(scene)
        return scene
    }

    private var layoutObserver: OpenPeachRunLoop.Observer?
    private var commitObserver: OpenPeachRunLoop.Observer?

    open var statusBarFrame: CGRect {
        let screen = UIScreen.main
        return CGRect(x: 0, y: 0, width: screen.bounds.width, height: screen.statusBarHeight)
    }

    private override init() {
        super.init()
        _installRunLoopObservers()
    }

    internal func _registerWindow(_ window: UIWindow) {
        if !windows.contains(where: { $0 === window }) {
            windows.append(window)
        }
    }

    internal func _registerScene(_ scene: UIScene, delegate: any UISceneDelegate) {
        if !_connectedScenes.contains(where: { $0 === scene }) {
            _connectedScenes.append(scene)
        }
        _sceneDelegates.append(delegate)
    }

    internal func _setKeyWindow(_ window: UIWindow) {
        if let previous = keyWindow, previous !== window {
            previous._resignKey()
        }
        keyWindow = window
        _registerWindow(window)
    }

    internal func _screenMetricsDidChange() {
        for window in windows {
            window._screenMetricsDidChange()
        }
    }

    /// Runs the top-down UIKit layout pass across all registered windows.
    public func _performLayoutPass() {
        for window in windows {
            window._layoutSubtreeIfNeeded()
        }
    }

    /// Installs the before-waiting observers on `OpenPeachRunLoop.main` that run UIKit layout
    /// (order 1,000,000) followed by `CATransaction.flush()` (order 2,000,000).
    private func _installRunLoopObservers() {
        if let existing = layoutObserver {
            OpenPeachRunLoop.main.remove(existing)
        }
        if let existing = commitObserver {
            OpenPeachRunLoop.main.remove(existing)
        }

        let layout = OpenPeachRunLoop.Observer(
            activities: .beforeWaiting,
            repeats: true,
            order: 1_000_000
        ) { _, _ in
            MainActor.assumeIsolated {
                UIApplication.shared._performLayoutPass()
            }
        }
        let commit = OpenPeachRunLoop.Observer(
            activities: .beforeWaiting,
            repeats: true,
            order: 2_000_000
        ) { _, _ in
            CATransaction.flush()
        }

        layoutObserver = layout
        commitObserver = commit
        OpenPeachRunLoop.main.add(layout)
        OpenPeachRunLoop.main.add(commit)
    }

    /// Advances the main run loop by one turn, executing due timers, queued blocks, UIKit layout,
    /// and `CATransaction.flush()`, returning `OP_TICK_*` status bits.
    @discardableResult
    public func _runLoopTick(now: Double? = nil) -> UInt32 {
        let resolvedNow: Double
        if let now {
            resolvedNow = now
        } else {
            var frameClock = op_frame_clock_t()
            if op_frame_clock(&frameClock) == Int32(OP_STATUS_OK) {
                resolvedNow = frameClock.timestamp
            } else {
                resolvedNow = op_clock_now()
            }
        }

        let sequenceBefore = CATransaction.lastCommitSequence
        _ = OpenPeachRunLoop.main.runTurn(now: resolvedNow)
        let sequenceAfter = CATransaction.lastCommitSequence

        var bits: UInt32 = 0
        if sequenceAfter != sequenceBefore {
            bits |= UInt32(OP_TICK_COMMITTED)
        }
        if OpenPeachRunLoop.main.hasPendingBlocks
            || OpenPeachRunLoop.main.nextTimerFireTime != nil
            || CATransaction.hasPendingCommit
            || CADisplayLink._hasActiveLinks
        {
            bits |= UInt32(OP_TICK_NEEDS_FRAME)
        }
        return bits
    }

    /// Resets application windows, delegate, and main run loop observers for deterministic unit tests.
    public func _resetForTesting() {
        delegate = nil
        windows.removeAll()
        keyWindow = nil
        _connectedScenes.removeAll()
        applicationState = .active
        backgroundTasks = [:]
        _unhandledKey = nil
        _openURLHandler = nil
        OpenPeachRunLoop.main._resetForTesting()
        _installRunLoopObservers()
    }
}

// MARK: - UIApplicationMain

@MainActor
@discardableResult
public func UIApplicationMain(
    _ argc: Int32,
    _ argv: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?,
    _ principalClassName: String?,
    _ delegateClassName: String?
) -> Int32 {
    _ = argc
    _ = argv
    _ = principalClassName
    _ = delegateClassName
    if let delegate = UIApplication.shared.delegate {
        _ = delegate.application(UIApplication.shared, didFinishLaunchingWithOptions: nil)
    }
    _ = UIApplication.shared._runLoopTick()
    return 0
}

@MainActor
@discardableResult
public func UIApplicationMain<Delegate: UIApplicationDelegate>(
    _ delegate: Delegate,
    sceneDelegate: (any UISceneDelegate)? = nil
) -> Int32 {
    let app = UIApplication.shared
    app.delegate = delegate
    _ = delegate.application(app, didFinishLaunchingWithOptions: nil)
    if app.windows.isEmpty, let sceneDelegate {
        let session = UISceneSession(role: .windowApplication)
        let options = UIScene.ConnectionOptions()
        _ = delegate.application(
            app,
            configurationForConnecting: session,
            options: options
        )
        let windowScene = UIWindowScene(session: session, connectionOptions: options)
        windowScene.delegate = sceneDelegate
        app._registerScene(windowScene, delegate: sceneDelegate)
        sceneDelegate.scene(windowScene, willConnectTo: session, options: options)
    }
    _ = app._runLoopTick()
    return 0
}

// MARK: - Wasm C-ABI Exports (op_commit.h)

@_cdecl("op_alloc")
public func op_alloc(_ size: UInt32) -> UnsafeMutablePointer<UInt8>? {
    let byteCount = max(1, Int(size))
    return UnsafeMutablePointer<UInt8>.allocate(capacity: byteCount)
}

@_cdecl("op_free")
public func op_free(_ ptr: UnsafeMutablePointer<UInt8>?) {
    ptr?.deallocate()
}

/// Text from the engine's keyboard goes to the first responder.
@_cdecl("op_insert_text")
public func op_insert_text(_ utf8: UnsafePointer<UInt8>?, _ length: UInt32) {
    guard let utf8, length > 0 else { return }
    let text = String(decoding: UnsafeBufferPointer(start: utf8, count: Int(length)), as: UTF8.self)
    MainActor.assumeIsolated { UIApplication.shared.type(text, into: UIKeyboardState.shared.firstResponder) }
}

/// Opens a URL in the app, as the system does with a link to it. Returns 1 when the app took it.
@_cdecl("op_open_url")
public func op_open_url(_ utf8: UnsafePointer<UInt8>?, _ length: UInt32) -> UInt32 {
    guard let utf8, let url = URL(string: String(decoding: UnsafeBufferPointer(start: utf8, count: Int(length)), as: UTF8.self))
    else { return 0 }
    return MainActor.assumeIsolated {
        let app = UIApplication.shared
        if app._openURLHandler?(url) == true { return 1 }
        return app.delegate?.application(app, open: url, options: [:]) == true ? 1 : 0
    }
}

@_cdecl("op_delete_backward")
public func op_delete_backward() {
    MainActor.assumeIsolated { UIApplication.shared.typeBackspace(into: UIKeyboardState.shared.firstResponder) }
}

/// `keyCode` is a UIKeyboardHIDUsage value and `modifiers` UIKeyModifierFlags, as in UIKey.
@_cdecl("op_dispatch_key")
public func op_dispatch_key(_ phase: UInt32, _ keyCode: UInt32, _ modifiers: UInt32, _ timestamp: Double) -> UInt32 {
    guard phase == UInt32(OP_KEY_PHASE_DOWN), let input = _hidInput(keyCode) else { return 0 }
    return MainActor.assumeIsolated {
        UIApplication.shared._pressKey(input, UIKeyModifierFlags(rawValue: Int(modifiers))) ? 1 : 0
    }
}

/// What a key types without modifiers: USB HID usage table 0x07, as in UIKeyConstants.h.
private func _hidInput(_ usage: UInt32) -> String? {
    switch usage {
    case 0x04...0x1D: return UnicodeScalar(0x61 + usage - 0x04).map(String.init)
    case 0x1E...0x26: return String(usage - 0x1E + 1)
    case 0x27: return "0"
    case 0x28, 0x58: return "\r"
    case 0x29: return UIKeyCommand.inputEscape
    case 0x2A: return UIKeyCommand.inputDelete
    case 0x2B: return "\t"
    case 0x2C: return " "
    case 0x2D...0x31: return ["-", "=", "[", "]", "\\"][Int(usage - 0x2D)]
    case 0x33...0x38: return [";", "'", "`", ",", ".", "/"][Int(usage - 0x33)]
    case 0x3A...0x45: return "UIKeyInputF\(usage - 0x3A + 1)"
    case 0x4A: return UIKeyCommand.inputHome
    case 0x4B: return UIKeyCommand.inputPageUp
    case 0x4C: return _TextKey.forwardDelete
    case 0x4D: return UIKeyCommand.inputEnd
    case 0x4E: return UIKeyCommand.inputPageDown
    case 0x4F: return UIKeyCommand.inputRightArrow
    case 0x50: return UIKeyCommand.inputLeftArrow
    case 0x51: return UIKeyCommand.inputDownArrow
    case 0x52: return UIKeyCommand.inputUpArrow
    default: return nil
    }
}

@_cdecl("op_run_loop_tick")
public func op_run_loop_tick() -> UInt32 {
    MainActor.assumeIsolated {
        UIApplication.shared._runLoopTick()
    }
}

@_cdecl("op_screen_did_change")
public func op_screen_did_change() {
    MainActor.assumeIsolated {
        UIScreen.main.reloadMetrics(notifyApplication: true)
    }
}
