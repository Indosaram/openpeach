import Foundation

/// Trick definitions and scoring constants for Powderline.
/// Edit this file (or ask OpenPeach Studio AI) to tweak trick points,
/// rotation speeds, or add new snowboarding tricks!
public enum TrickKind: String, Equatable, Sendable {
    case backflip
    case spin360
    case indieGrab
}

public struct TrickConfig: Sendable {
    public static let backflipPoints: Int = 500
    public static let backflipLabel: String = "BACKFLIP!"
    public static let backflipRotationRadians: Double = -.pi * 2.0
    public static let backflipDuration: Double = 0.58

    public static let spin360Points: Int = 750
    public static let spin360Label: String = "360 SPIN!"
    public static let spin360Duration: Double = 0.52

    public static let grabPoints: Int = 300
    public static let grabLabel: String = "INDIE GRAB!"
    public static let grabDuration: Double = 0.42
}

public struct ActiveTrick: Sendable {
    public let kind: TrickKind
    public var elapsed: Double = 0
    public let duration: Double
    public let points: Int
    public let label: String
    public var completed: Bool = false

    public var progress: Double {
        guard duration > 0 else { return 1 }
        return min(1.0, max(0.0, elapsed / duration))
    }

    public var rotationRadians: Double {
        switch kind {
        case .backflip:
            return TrickConfig.backflipRotationRadians * progress
        case .spin360:
            return sin(progress * .pi * 2.0) * 0.45
        case .indieGrab:
            return -0.35 * sin(progress * .pi)
        }
    }

    public var scaleX: Double {
        switch kind {
        case .spin360:
            let c = cos(progress * .pi * 2.0)
            return c >= 0 ? max(0.22, c) : min(-0.22, c)
        default:
            return 1.0
        }
    }

    public static func make(_ kind: TrickKind) -> ActiveTrick {
        switch kind {
        case .backflip:
            return ActiveTrick(
                kind: .backflip,
                duration: TrickConfig.backflipDuration,
                points: TrickConfig.backflipPoints,
                label: TrickConfig.backflipLabel
            )
        case .spin360:
            return ActiveTrick(
                kind: .spin360,
                duration: TrickConfig.spin360Duration,
                points: TrickConfig.spin360Points,
                label: TrickConfig.spin360Label
            )
        case .indieGrab:
            return ActiveTrick(
                kind: .indieGrab,
                duration: TrickConfig.grabDuration,
                points: TrickConfig.grabPoints,
                label: TrickConfig.grabLabel
            )
        }
    }
}
