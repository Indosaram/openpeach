import CoreGraphics
import Foundation
import UIKit

public enum SKSceneScaleMode: Int, Equatable, Hashable, Sendable {
    case fill = 0
    case aspectFill = 1
    case aspectFit = 2
    case resizeFill = 3
}

@MainActor
public protocol SKSceneDelegate: AnyObject {
    func update(_ currentTime: TimeInterval, for scene: SKScene)
    func didEvaluateActions(for scene: SKScene)
    func didSimulatePhysics(for scene: SKScene)
    func didApplyConstraints(for scene: SKScene)
    func didFinishUpdate(for scene: SKScene)
}

public extension SKSceneDelegate {
    func update(_ currentTime: TimeInterval, for scene: SKScene) {}
    func didEvaluateActions(for scene: SKScene) {}
    func didSimulatePhysics(for scene: SKScene) {}
    func didApplyConstraints(for scene: SKScene) {}
    func didFinishUpdate(for scene: SKScene) {}
}

/// Root node for SpriteKit content presented by an `SKView`.
@MainActor
open class SKScene: SKNode {
    open var size: CGSize {
        didSet {
            if oldValue != size {
                didChangeSize(oldValue)
            }
        }
    }

    open var scaleMode: SKSceneScaleMode = .fill
    open var backgroundColor: UIColor = UIColor(red: 0.15, green: 0.15, blue: 0.15, alpha: 1.0)
    open var anchorPoint: CGPoint = .zero
    public let physicsWorld: SKPhysicsWorld = SKPhysicsWorld()
    open internal(set) weak var view: SKView?
    open weak var delegate: (any SKSceneDelegate)?
    open weak var camera: SKCameraNode?

    open override var scene: SKScene? {
        self
    }

    public init(size: CGSize) {
        self.size = size
        super.init()
        sceneDidLoad()
    }

    public convenience override init() {
        self.init(size: CGSize(width: 1, height: 1))
    }

    // MARK: - Lifecycle & Per-Frame Hooks

    open func sceneDidLoad() {}
    open func didMove(to view: SKView) {}
    open func willMove(from view: SKView) {}
    open func didChangeSize(_ oldSize: CGSize) {}

    open func update(_ currentTime: TimeInterval) {}
    open func didEvaluateActions() {}
    open func didSimulatePhysics() {}
    open func didApplyConstraints() {}
    open func didFinishUpdate() {}

    // MARK: - Frame

    internal override func localContentFrameInParentSpace() -> CGRect {
        CGRect(
            x: -size.width * anchorPoint.x,
            y: -size.height * anchorPoint.y,
            width: size.width,
            height: size.height
        )
    }

    // MARK: - View <-> Scene Coordinate Conversion

    internal struct ViewportMapping {
        let scaleX: CGFloat
        let scaleY: CGFloat
        let offsetX: CGFloat
        let offsetY: CGFloat
        let sceneWidth: CGFloat
        let sceneHeight: CGFloat
    }

    internal func computeViewportMapping(viewSize: CGSize) -> ViewportMapping {
        let sceneW = max(1e-6, size.width)
        let sceneH = max(1e-6, size.height)
        let viewW = viewSize.width > 0 ? viewSize.width : sceneW
        let viewH = viewSize.height > 0 ? viewSize.height : sceneH

        switch scaleMode {
        case .fill, .resizeFill:
            return ViewportMapping(
                scaleX: viewW / sceneW,
                scaleY: viewH / sceneH,
                offsetX: 0,
                offsetY: 0,
                sceneWidth: sceneW,
                sceneHeight: sceneH
            )
        case .aspectFit:
            let s = min(viewW / sceneW, viewH / sceneH)
            return ViewportMapping(
                scaleX: s,
                scaleY: s,
                offsetX: (viewW - sceneW * s) * 0.5,
                offsetY: (viewH - sceneH * s) * 0.5,
                sceneWidth: sceneW,
                sceneHeight: sceneH
            )
        case .aspectFill:
            let s = max(viewW / sceneW, viewH / sceneH)
            return ViewportMapping(
                scaleX: s,
                scaleY: s,
                offsetX: (viewW - sceneW * s) * 0.5,
                offsetY: (viewH - sceneH * s) * 0.5,
                sceneWidth: sceneW,
                sceneHeight: sceneH
            )
        }
    }

    /// Converts a point in `SKView` coordinates (top-left origin, Y-down) into
    /// `SKScene` coordinates (bottom-left Y-up, offset by `anchorPoint` and `camera`).
    open func convertPoint(fromView point: CGPoint) -> CGPoint {
        let viewSize = view?.bounds.size ?? size
        let map = computeViewportMapping(viewSize: viewSize)
        let normX = (point.x - map.offsetX) / map.scaleX
        let normYFromTop = (point.y - map.offsetY) / map.scaleY
        let normYFromBottom = map.sceneHeight - normYFromTop
        if let cam = camera {
            let centeredX = normX - map.sceneWidth * 0.5
            let centeredY = normYFromBottom - map.sceneHeight * 0.5
            let scaledX = centeredX * cam.xScale
            let scaledY = centeredY * cam.yScale
            let cosR = CGFloat(cos(Double(cam.zRotation)))
            let sinR = CGFloat(sin(Double(cam.zRotation)))
            let rx = scaledX * cosR - scaledY * sinR
            let ry = scaledX * sinR + scaledY * cosR
            return CGPoint(x: cam.position.x + rx, y: cam.position.y + ry)
        }
        let sx = normX - anchorPoint.x * map.sceneWidth
        let sy = normYFromBottom - anchorPoint.y * map.sceneHeight
        return CGPoint(x: sx, y: sy)
    }

    /// Converts a point in `SKScene` coordinates (bottom-left Y-up) into
    /// `SKView` coordinates (top-left origin, Y-down).
    open func convertPoint(toView point: CGPoint) -> CGPoint {
        let viewSize = view?.bounds.size ?? size
        let map = computeViewportMapping(viewSize: viewSize)
        let normX: CGFloat
        let normYFromBottom: CGFloat
        if let cam = camera {
            let dx = point.x - cam.position.x
            let dy = point.y - cam.position.y
            let cosR = CGFloat(cos(Double(-cam.zRotation)))
            let sinR = CGFloat(sin(Double(-cam.zRotation)))
            let rx = dx * cosR - dy * sinR
            let ry = dx * sinR + dy * cosR
            let vx = cam.xScale != 0 ? rx / cam.xScale : rx
            let vy = cam.yScale != 0 ? ry / cam.yScale : ry
            normX = vx + map.sceneWidth * 0.5
            normYFromBottom = vy + map.sceneHeight * 0.5
        } else {
            normX = point.x + anchorPoint.x * map.sceneWidth
            normYFromBottom = point.y + anchorPoint.y * map.sceneHeight
        }
        let normYFromTop = map.sceneHeight - normYFromBottom
        return CGPoint(
            x: map.offsetX + normX * map.scaleX,
            y: map.offsetY + normYFromTop * map.scaleY
        )
    }
}
