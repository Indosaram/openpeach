import Foundation

/// Trick scoring and timing for Powderline.
/// Edit this file (or ask your coding agent to, through OpenPeach Studio) to tweak trick points or rotation speed.
public struct TrickConfig: Sendable {
    /// Hold anywhere in the air: every full rotation scores one backflip.
    public static let backflipPoints: Int = 500
    public static let backflipLabel: String = "BACKFLIP"
    public static let backflipDuration: Double = 0.62

    /// Tap again in the air for a flat spin.
    public static let spin360Points: Int = 350
    public static let spin360Label: String = "360 SPIN"
    public static let spin360Duration: Double = 0.52

    /// How long a press must last in the air before it counts as a hold.
    public static let holdDelay: Double = 0.16
    /// Largest angle (radians) between board and snow that still counts as a clean landing.
    public static let landingTolerance: Double = 1.05

    public static func backflipTitle(count: Int) -> String {
        switch count {
        case 1: return backflipLabel
        case 2: return "DOUBLE " + backflipLabel
        case 3: return "TRIPLE " + backflipLabel
        default: return "\(count)X " + backflipLabel
        }
    }
}
