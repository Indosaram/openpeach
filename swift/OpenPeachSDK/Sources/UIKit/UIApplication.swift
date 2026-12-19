import CoreGraphics
import Foundation
import OpenPeachCommit
import OpenPeachFoundation
import QuartzCore

// MARK: - UIApplicationDelegate

@MainActor
public protocol UIApplicationDelegate: AnyObject {
    init()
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

    static func main() {
        let delegate = Self()
        let app = UIApplication.shared
        app.delegate = delegate
        _ = delegate.application(app, didFinishLaunchingWithOptions: nil)
        if app.windows.isEmpty {
            let session = UISceneSession(role: .windowApplication)
            let options = UIScene.ConnectionOptions()
            let config = delegate.application(
                app,
                configurationForConnecting: session,
                options: options
            )
            if let sceneDelegateType = config.delegateClass as? (any UISceneDelegate.Type) {
                let sceneDelegate = sceneDelegateType.init()
                let windowScene = UIWindowScene(session: session, connectionOptions: options)
                windowScene.delegate = sceneDelegate
                app._registerScene(windowScene, delegate: sceneDelegate)
                sceneDelegate.scene(windowScene, willConnectTo: session, options: options)
            }
        }
        _ = app._runLoopTick()
    }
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

    open var delegate: (any UIApplicationDelegate)?
    public private(set) var windows: [UIWindow] = []
    public private(set) weak var keyWindow: UIWindow?
    internal var _connectedScenes: [UIScene] = []
    internal var _sceneDelegates: [AnyObject] = []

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
public func UIApplicationMain<Delegate: UIApplicationDelegate>(_ delegate: Delegate) -> Int32 {
    let app = UIApplication.shared
    app.delegate = delegate
    _ = delegate.application(app, didFinishLaunchingWithOptions: nil)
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
