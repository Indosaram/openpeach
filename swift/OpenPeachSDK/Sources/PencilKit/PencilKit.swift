// Clean-room PencilKit for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: uikit. Coverage rationale: drawing canvas for notes apps
// Key surface: PKCanvasView real drawing stroke model (no renderer).

import Foundation
import CoreGraphics
#if canImport(UIKit)
import UIKit
#endif

/// A real stroke model: points with force/azimuth captured from touches. Rendering is
/// handed to the host canvas, so this holds the geometry faithfully.
public struct PKStrokePoint: Sendable, Equatable {
    public var location: CGPoint
    public var timeOffset: TimeInterval
    public var force: CGFloat
    public var azimuth: CGFloat
    public init(location: CGPoint, timeOffset: TimeInterval, force: CGFloat = 1, azimuth: CGFloat = 0) {
        (self.location, self.timeOffset, self.force, self.azimuth) = (location, timeOffset, force, azimuth)
    }
}

public struct PKStroke: Sendable, Equatable {
    public var points: [PKStrokePoint]
    public init(points: [PKStrokePoint] = []) { self.points = points }
}

public final class PKDrawing: @unchecked Sendable {
    public private(set) var strokes: [PKStroke] = []
    public init() {}
    public func append(_ stroke: PKStroke) { strokes.append(stroke) }
    public var bounds: CGRect {
        var r: CGRect?
        for s in strokes { for p in s.points {
            let pt = CGRect(origin: p.location, size: .zero)
            r = r?.union(pt) ?? pt
        } }
        return r ?? .null
    }
}
