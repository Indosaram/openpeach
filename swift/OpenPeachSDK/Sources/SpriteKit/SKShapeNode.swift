import CoreGraphics
import Foundation
import UIKit

/// Clean-room SpriteKit vector shape node backed by `CGPath`.
@MainActor
open class SKShapeNode: SKNode {
    open var path: CGPath?
    open var fillColor: UIColor = .clear
    open var strokeColor: UIColor = .white
    open var lineWidth: CGFloat = 1.0
    open var glowWidth: CGFloat = 0.0
    open var isAntialiased: Bool = true
    open var lineCap: CGLineCap = .butt
    open var lineJoin: CGLineJoin = .miter
    open var miterLimit: CGFloat = 10.0
    open var blendMode: SKBlendMode = .alpha

    public override init() {
        super.init()
    }

    public convenience init(path: CGPath) {
        self.init()
        self.path = path.copy() ?? path
    }

    public convenience init(path: CGPath, centered: Bool) {
        self.init()
        if centered && !path.isEmpty {
            let box = path.boundingBoxOfPath
            var t = CGAffineTransform(translationX: -box.midX, y: -box.midY)
            self.path = path.copy(using: &t) ?? path
        } else {
            self.path = path.copy() ?? path
        }
    }

    public convenience init(rect: CGRect) {
        self.init(path: CGPath(rect: rect, transform: nil))
    }

    public convenience init(rect: CGRect, cornerRadius: CGFloat) {
        let clamped = max(0, min(cornerRadius, min(rect.width, rect.height) * 0.5))
        self.init(path: CGPath(roundedRect: rect, cornerWidth: clamped, cornerHeight: clamped, transform: nil))
    }

    public convenience init(rectOf size: CGSize) {
        let rect = CGRect(x: -size.width * 0.5, y: -size.height * 0.5, width: size.width, height: size.height)
        self.init(rect: rect)
    }

    public convenience init(rectOf size: CGSize, cornerRadius: CGFloat) {
        let rect = CGRect(x: -size.width * 0.5, y: -size.height * 0.5, width: size.width, height: size.height)
        self.init(rect: rect, cornerRadius: cornerRadius)
    }

    public convenience init(circleOfRadius radius: CGFloat) {
        let r = max(0, radius)
        let rect = CGRect(x: -r, y: -r, width: r * 2, height: r * 2)
        self.init(path: CGPath(ellipseIn: rect, transform: nil))
    }

    public convenience init(ellipseIn rect: CGRect) {
        self.init(path: CGPath(ellipseIn: rect, transform: nil))
    }

    public convenience init(ellipseOf size: CGSize) {
        let rect = CGRect(x: -size.width * 0.5, y: -size.height * 0.5, width: size.width, height: size.height)
        self.init(ellipseIn: rect)
    }

    public convenience init(points: UnsafeMutablePointer<CGPoint>, count numPoints: Int) {
        let mutable = CGMutablePath()
        if numPoints > 0 {
            mutable.move(to: points[0])
            for idx in 1 ..< numPoints {
                mutable.addLine(to: points[idx])
            }
        }
        self.init(path: mutable)
    }

    internal override func localContentFrameInParentSpace() -> CGRect {
        guard let path, !path.isEmpty else {
            return CGRect(origin: position, size: .zero)
        }
        let box = path.boundingBoxOfPath
        let minX = position.x + box.minX * xScale
        let maxX = position.x + box.maxX * xScale
        let minY = position.y + box.minY * yScale
        let maxY = position.y + box.maxY * yScale
        let rx = min(minX, maxX)
        let ry = min(minY, maxY)
        return CGRect(x: rx, y: ry, width: abs(maxX - minX), height: abs(maxY - minY))
    }
}
