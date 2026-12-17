import UIKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }

        let screenId = Self.resolveRequestedScreenId()
        let entry = ConformanceRegistry.entry(for: screenId)

        let window = UIWindow(windowScene: windowScene)
        window.overrideUserInterfaceStyle = entry.interfaceStyle
        window.rootViewController = entry.makeViewController()
        window.makeKeyAndVisible()
        self.window = window
    }

    private static func resolveRequestedScreenId() -> String {
        let args = ProcessInfo.processInfo.arguments
        if let idx = args.firstIndex(of: "--screen"), idx + 1 < args.count {
            return args[idx + 1]
        }
        if let envScreen = ProcessInfo.processInfo.environment["CONFORMANCE_SCREEN"],
           !envScreen.isEmpty {
            return envScreen
        }
        return ConformanceRegistry.allScreenIds[0]
    }
}
