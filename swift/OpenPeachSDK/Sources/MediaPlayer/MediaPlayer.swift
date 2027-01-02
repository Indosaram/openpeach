// Clean-room MediaPlayer for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: media. Coverage rationale: music/podcast playback and Now Playing
// Key surface: MPMusicPlayerController -> no library; MPMediaQuery items -> [].

import Foundation

/// Availability is honest: "MPMusicPlayerController -> no library; MPMediaQuery items -> []".
public enum MediaPlayerAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MediaPlayerService: @unchecked Sendable {
    public static let shared = MediaPlayerService()
    private init() {}
    public var availability: MediaPlayerAvailability { .unavailable(reason: "media backing service not present in the runtime") }
}
