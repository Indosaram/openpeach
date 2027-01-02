// Clean-room MetricKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: metrics. Coverage rationale: on-device performance metrics for quality dashboards
// Key surface: MXMetricManager -> no payloads.

import Foundation

/// Availability is honest: "MXMetricManager -> no payloads".
public enum MetricKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MetricKitService: @unchecked Sendable {
    public static let shared = MetricKitService()
    private init() {}
    public var availability: MetricKitAvailability { .unavailable(reason: "metrics backing service not present in the runtime") }
}
