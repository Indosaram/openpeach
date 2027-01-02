// Clean-room DeclaredAgeRange for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: privacy. Coverage rationale: age declaration for age-gated apps
// Key surface: AgeRangeService -> undeclared.

import Foundation

public enum DeclaredAgeRangeResult: Sendable, Equatable {
    case undeclared, range(lowerBound: Int, upperBound: Int?)
}

public enum AgeRangeService {
    /// No age has been declared to the runtime; the documented state is `undeclared`.
    public static var declaredAgeRange: DeclaredAgeRangeResult { .undeclared }
}
