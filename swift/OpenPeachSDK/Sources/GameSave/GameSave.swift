// Clean-room GameSave for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: game. Coverage rationale: iCloud game-save sync
// Key surface: GameSave sync -> unavailable.

import Foundation

/// Availability is honest: "GameSave sync -> unavailable".
public enum GameSaveAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class GameSaveService: @unchecked Sendable {
    public static let shared = GameSaveService()
    private init() {}
    public var availability: GameSaveAvailability { .unavailable(reason: "game backing service not present in the runtime") }
}
