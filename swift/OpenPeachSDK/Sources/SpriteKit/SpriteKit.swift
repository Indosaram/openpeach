@_exported import CoreGraphics
@_exported import Foundation
@_exported import OpenPeachFoundation
@_exported import QuartzCore
@_exported import UIKit

// MARK: - Platform Compatibility

#if !canImport(ObjectiveC)
/// Cross-platform stand-in for `ObjectiveC.ObjCBool` on WASI/SwiftWasm targets so
/// `enumerateChildNodes(withName:using:)` keeps the exact Apple SpriteKit signature.
public struct ObjCBool: ExpressibleByBooleanLiteral, Equatable, Hashable, Sendable {
    public var boolValue: Bool

    public init(_ value: Bool) {
        self.boolValue = value
    }

    public init(booleanLiteral value: Bool) {
        self.boolValue = value
    }
}
#endif

// MARK: - Color & Blending Types

public typealias SKColor = UIColor

public enum SKBlendMode: Int, Equatable, Hashable, Sendable {
    case alpha = 0
    case add = 1
    case subtract = 2
    case multiply = 3
    case multiplyX2 = 4
    case screen = 5
    case replace = 6
    case multiplyAlpha = 7
}

public enum SKTextureFilteringMode: Int, Equatable, Hashable, Sendable {
    case nearest = 0
    case linear = 1
}

// MARK: - SKTexture

/// Clean-room SpriteKit texture backed by `UIImage` / `CGImage` and normalized texture rect.
open class SKTexture: @unchecked Sendable {
    public let imageName: String?
    public let uiImage: UIImage?
    private let _size: CGSize
    private let _textureRect: CGRect

    public var filteringMode: SKTextureFilteringMode = .linear
    public var usesMipmaps: Bool = false

    public init(imageNamed name: String) {
        self.imageName = name
        let resolved = UIImage(named: name)
        self.uiImage = resolved
        if let resolved, resolved.size.width > 0, resolved.size.height > 0 {
            self._size = resolved.size
        } else {
            self._size = CGSize(width: 64, height: 64)
        }
        self._textureRect = CGRect(x: 0, y: 0, width: 1, height: 1)
    }

    public init(image: UIImage) {
        self.imageName = image.openPeachName
        self.uiImage = image
        self._size = image.size
        self._textureRect = CGRect(x: 0, y: 0, width: 1, height: 1)
    }

    public init(cgImage: CGImage) {
        self.imageName = nil
        let img = UIImage(cgImage: cgImage)
        self.uiImage = img
        self._size = img.size
        self._textureRect = CGRect(x: 0, y: 0, width: 1, height: 1)
    }

    public init(rect: CGRect, in texture: SKTexture) {
        self.imageName = texture.imageName
        self.uiImage = texture.uiImage
        let parentSize = texture.size()
        self._size = CGSize(width: parentSize.width * rect.width, height: parentSize.height * rect.height)
        self._textureRect = rect
    }

    open func size() -> CGSize {
        _size
    }

    open func textureRect() -> CGRect {
        _textureRect
    }

    open func cgImage() -> CGImage? {
        uiImage?.cgImage
    }
}

// MARK: - SKTransition

public enum SKTransitionDirection: Int, Equatable, Hashable, Sendable {
    case up = 0
    case down = 1
    case right = 2
    case left = 3
}

/// Clean-room scene transition descriptor for `SKView.presentScene(_:transition:)`.
open class SKTransition: @unchecked Sendable {
    public let duration: TimeInterval
    public var pausesIncomingScene: Bool = true
    public var pausesOutgoingScene: Bool = true

    internal init(duration: TimeInterval) {
        self.duration = max(0, duration)
    }

    public class func crossFade(withDuration sec: TimeInterval) -> SKTransition {
        SKTransition(duration: sec)
    }

    public class func fade(withDuration sec: TimeInterval) -> SKTransition {
        SKTransition(duration: sec)
    }

    public class func fade(with color: UIColor, duration sec: TimeInterval) -> SKTransition {
        _ = color
        return SKTransition(duration: sec)
    }

    public class func flipHorizontal(withDuration sec: TimeInterval) -> SKTransition {
        SKTransition(duration: sec)
    }

    public class func flipVertical(withDuration sec: TimeInterval) -> SKTransition {
        SKTransition(duration: sec)
    }

    public class func reveal(with direction: SKTransitionDirection, duration sec: TimeInterval) -> SKTransition {
        _ = direction
        return SKTransition(duration: sec)
    }

    public class func moveIn(with direction: SKTransitionDirection, duration sec: TimeInterval) -> SKTransition {
        _ = direction
        return SKTransition(duration: sec)
    }

    public class func push(with direction: SKTransitionDirection, duration sec: TimeInterval) -> SKTransition {
        _ = direction
        return SKTransition(duration: sec)
    }

    public class func doorsOpenHorizontal(withDuration sec: TimeInterval) -> SKTransition {
        SKTransition(duration: sec)
    }

    public class func doorsOpenVertical(withDuration sec: TimeInterval) -> SKTransition {
        SKTransition(duration: sec)
    }

    public class func doorsCloseHorizontal(withDuration sec: TimeInterval) -> SKTransition {
        SKTransition(duration: sec)
    }

    public class func doorsCloseVertical(withDuration sec: TimeInterval) -> SKTransition {
        SKTransition(duration: sec)
    }

    public class func doorway(withDuration sec: TimeInterval) -> SKTransition {
        SKTransition(duration: sec)
    }
}

// MARK: - SKCameraNode

/// Clean-room camera node positioning the viewport within an `SKScene`.
@MainActor
open class SKCameraNode: SKNode {
    public override init() {
        super.init()
    }

    open func contains(_ node: SKNode) -> Bool {
        guard let scene = self.scene else { return false }
        let halfW = scene.size.width * 0.5 * abs(xScale)
        let halfH = scene.size.height * 0.5 * abs(yScale)
        let cameraRect = CGRect(
            x: position.x - halfW,
            y: position.y - halfH,
            width: halfW * 2,
            height: halfH * 2
        )
        return cameraRect.intersects(node.calculateAccumulatedFrame())
    }
}

// MARK: - UITouch SpriteKit Extensions

@MainActor
public extension UITouch {
    /// Returns the current location of the touch in `node`'s coordinate system.
    func location(in node: SKNode) -> CGPoint {
        guard let scene = node.scene else {
            return location(in: nil)
        }
        let viewPoint = location(in: scene.view)
        let scenePoint = scene.convertPoint(fromView: viewPoint)
        if node === scene {
            return scenePoint
        }
        return node.convert(scenePoint, from: scene)
    }

    /// Returns the previous location of the touch in `node`'s coordinate system.
    func previousLocation(in node: SKNode) -> CGPoint {
        guard let scene = node.scene else {
            return previousLocation(in: nil)
        }
        let viewPoint = previousLocation(in: scene.view)
        let scenePoint = scene.convertPoint(fromView: viewPoint)
        if node === scene {
            return scenePoint
        }
        return node.convert(scenePoint, from: scene)
    }
}
