// Clean-room CoreServices for OpenPeachSDK (wasm32 only).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: core. Coverage rationale: launch/metadata services underlying file handling
// Key surface: CFStringRef typealiases; LaunchServices unavailable.

// This target compiles only off macOS (Package.swift conditionalizes it out there). On macOS a
// Swift source target named `CoreServices` collides with the Darwin SDK's Clang `CoreServices`
// module package-wide - the same mechanism as the `CoreFoundation`/`CFNetwork` shadowing solved
// with OpenPeach-prefixed targets - so dependent modules (VideoSubscriberAccount, simd,
// VisualIntelligence, UniformTypeIdentifiers, TouchController) fail dependency scanning with
// "unable to resolve Swift module dependency to a compatible module: 'CoreServices'". On macOS the
// system CoreServices resolves directly, as it does for CoreFoundation/CFNetwork/Security; an
// `@_exported import CoreServices` here would also be the module importing itself.
#if !os(macOS)
import Foundation

public typealias CFStringRef = NSString
public typealias CFURLRef = NSURL

public enum CoreServicesAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
}

public final class CoreServicesService: @unchecked Sendable {
    public static let shared = CoreServicesService()
    private init() {}
    public var availability: CoreServicesAvailability { .unavailable(reason: "core backing service not present in the runtime") }
}
#endif
