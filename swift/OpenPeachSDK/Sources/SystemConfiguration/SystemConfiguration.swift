// Clean-room SystemConfiguration for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: network. Coverage rationale: reachability used by every network app
// Key surface: SCNetworkReachability flags + reachability() -> offline.

import Foundation

public struct SCNetworkReachabilityFlags: OptionSet, Sendable {
    public let rawValue: UInt32
    public init(rawValue: UInt32) { self.rawValue = rawValue }
    public static let reachable = SCNetworkReachabilityFlags(rawValue: 1 << 1)
    public static let connectionRequired = SCNetworkReachabilityFlags(rawValue: 1 << 2)
    public static let isWWAN = SCNetworkReachabilityFlags(rawValue: 1 << 18)
}

/// The runtime reports its single documented state: it is offline from the app's point of
/// view (networking goes through `Network`/`URLSession`, not reachability callbacks).
public final class SCNetworkReachability: Sendable {
    public init() {}
    public func flags() -> SCNetworkReachabilityFlags { [.connectionRequired] }
    public var isReachable: Bool { false }
}
