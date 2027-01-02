// Clean-room CFNetwork implementation for OpenPeachSDK (host + wasm32).
// Named `OpenPeachCFNetwork` because a Swift source target named `CFNetwork` shadows the Darwin
// SDK's `CFNetwork` module that `Foundation` re-exports via `CoreServices`, cycling during
// dependency scanning on a macOS host. This target provides the surface; on wasm the `CFNetwork`
// module re-exports it.

import Foundation

public enum CFNetworkAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
}

/// Socket/runloop stream APIs are not wired to the runtime's event loop, so the honest
/// availability is unavailable rather than a stream that never fires.
public final class CFNetworkService: @unchecked Sendable {
    public static let shared = CFNetworkService()
    private init() {}
    public var availability: CFNetworkAvailability { .unavailable(reason: "network stream backing not present in the runtime") }
}
