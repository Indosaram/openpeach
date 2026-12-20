import CoreGraphics
import Foundation

#if !canImport(Darwin)
/// Clean-room NSCoder placeholder for non-Darwin targets (e.g. WASI) so
/// `required init?(coder: NSCoder)` compiles unmodified in UIKit view controllers.
open class NSCoder {
    public init() {}
}
#endif

// MARK: - UISceneSession

@MainActor
open class UISceneSession: Hashable {
    public struct Role: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }

        public static let windowApplication = Role(rawValue: "UIWindowSceneSessionRoleApplication")
    }

    public let role: Role

    public init(role: Role = .windowApplication) {
        self.role = role
    }

    nonisolated public static func == (lhs: UISceneSession, rhs: UISceneSession) -> Bool {
        lhs === rhs
    }

    nonisolated public func hash(into hasher: inout Hasher) {
        hasher.combine(ObjectIdentifier(self))
    }
}

// MARK: - UISceneConfiguration

@MainActor
open class UISceneConfiguration {
    open var name: String?
    open var role: UISceneSession.Role
    open var delegateClass: AnyClass?

    public init(name: String?, sessionRole: UISceneSession.Role) {
        self.name = name
        self.role = sessionRole
    }
}

// MARK: - UIScene & UIWindowScene

@MainActor
open class UIScene: UIResponder {
    public final class ConnectionOptions {
        public init() {}
    }

    public let session: UISceneSession
    open var delegate: (any UISceneDelegate)?

    public init(session: UISceneSession, connectionOptions: ConnectionOptions) {
        self.session = session
        super.init()
    }
}

@MainActor
open class UIWindowScene: UIScene {
    open var screen: UIScreen = .main
    open var windows: [UIWindow] {
        UIApplication.shared.windows.filter { $0.windowScene === self }
    }

    public override init(session: UISceneSession, connectionOptions: ConnectionOptions) {
        super.init(session: session, connectionOptions: connectionOptions)
    }
}

// MARK: - UISceneDelegate & UIWindowSceneDelegate

@MainActor
public protocol UISceneDelegate: AnyObject {
    init()
    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    )
    func sceneDidDisconnect(_ scene: UIScene)
    func sceneDidBecomeActive(_ scene: UIScene)
    func sceneWillResignActive(_ scene: UIScene)
    func sceneWillEnterForeground(_ scene: UIScene)
    func sceneDidEnterBackground(_ scene: UIScene)
}

@MainActor
public extension UISceneDelegate {
    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {}
    func sceneDidDisconnect(_ scene: UIScene) {}
    func sceneDidBecomeActive(_ scene: UIScene) {}
    func sceneWillResignActive(_ scene: UIScene) {}
    func sceneWillEnterForeground(_ scene: UIScene) {}
    func sceneDidEnterBackground(_ scene: UIScene) {}
}

@MainActor
public protocol UIWindowSceneDelegate: UISceneDelegate {
    var window: UIWindow? { get set }
}

@MainActor
public extension UIWindowSceneDelegate {
    var window: UIWindow? {
        get { nil }
        set {}
    }
}
