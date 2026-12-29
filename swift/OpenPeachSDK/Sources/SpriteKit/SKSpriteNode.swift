import CoreGraphics
import Foundation
import UIKit

/// Clean-room SpriteKit textured or solid-color 2D sprite node.
@MainActor
open class SKSpriteNode: SKNode {
    open var color: UIColor
    open var colorBlendFactor: CGFloat = 0.0
    open var size: CGSize
    open var anchorPoint: CGPoint = CGPoint(x: 0.5, y: 0.5)
    open var texture: SKTexture?
    open var blendMode: SKBlendMode = .alpha
    open var centerRect: CGRect = CGRect(x: 0, y: 0, width: 1, height: 1)

    public init(texture: SKTexture?, color: UIColor, size: CGSize) {
        self.texture = texture
        self.color = color
        self.size = size
        super.init()
    }

    public convenience init(texture: SKTexture?) {
        let resolvedSize = texture?.size() ?? .zero
        self.init(texture: texture, color: .white, size: resolvedSize)
    }

    public convenience init(texture: SKTexture?, normalMap: SKTexture?) {
        _ = normalMap
        self.init(texture: texture)
    }

    public convenience init(imageNamed name: String) {
        let tex = SKTexture(imageNamed: name)
        self.init(texture: tex, color: .white, size: tex.size())
    }

    public convenience init(color: UIColor, size: CGSize) {
        self.init(texture: nil, color: color, size: size)
        self.colorBlendFactor = 1.0
    }

    public convenience override init() {
        self.init(texture: nil, color: .white, size: .zero)
    }

    internal override func localContentFrameInParentSpace() -> CGRect {
        let w = size.width * abs(xScale)
        let h = size.height * abs(yScale)
        let originX = position.x - w * anchorPoint.x
        let originY = position.y - h * anchorPoint.y
        return CGRect(x: originX, y: originY, width: w, height: h)
    }
}
