// Clean-room GameKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: game. Coverage rationale: Game Center leaderboards/auth for games
// Key surface: GKLocalPlayer.isAuthenticated -> false.

import Foundation

/// Availability is honest: "GKLocalPlayer.isAuthenticated -> false".
public enum GameKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class GameKitService: @unchecked Sendable {
    public static let shared = GameKitService()
    private init() {}
    public var availability: GameKitAvailability { .unavailable(reason: "game backing service not present in the runtime") }
}
