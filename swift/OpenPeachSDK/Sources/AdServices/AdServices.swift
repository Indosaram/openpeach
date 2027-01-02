// Clean-room AdServices for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: privacy. Coverage rationale: Apple Search Ads attribution token requested by marketing SDKs
// Key surface: AAAttribution.attributionToken -> throws attributionUnavailable.

import Foundation

public enum AAAttributionError: Error, Sendable, Equatable { case attributionUnavailable }

public enum AAAttribution {
    /// The runtime issues no attribution tokens; this throws rather than returning a fake token.
    public static func attributionToken() throws -> String { throw AAAttributionError.attributionUnavailable }
}
