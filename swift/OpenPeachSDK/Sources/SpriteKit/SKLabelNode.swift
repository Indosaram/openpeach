import CoreGraphics
import Foundation
import UIKit

public enum SKLabelHorizontalAlignmentMode: Int, Equatable, Hashable, Sendable {
    case center = 0
    case left = 1
    case right = 2
}

public enum SKLabelVerticalAlignmentMode: Int, Equatable, Hashable, Sendable {
    case baseline = 0
    case center = 1
    case top = 2
    case bottom = 3
}

/// Clean-room SpriteKit text label node.
@MainActor
open class SKLabelNode: SKNode {
    open var text: String?
    open var fontName: String? = "HelveticaNeue"
    open var fontSize: CGFloat = 32
    open var fontColor: UIColor? = .white
    open var horizontalAlignmentMode: SKLabelHorizontalAlignmentMode = .center
    open var verticalAlignmentMode: SKLabelVerticalAlignmentMode = .baseline
    open var numberOfLines: Int = 1
    open var preferredMaxLayoutWidth: CGFloat = 0
    open var lineBreakMode: NSLineBreakMode = .byTruncatingTail
    open var blendMode: SKBlendMode = .alpha

    public override init() {
        super.init()
    }

    public convenience init(text: String?) {
        self.init()
        self.text = text
    }

    public convenience init(fontNamed fontName: String?) {
        self.init()
        self.fontName = fontName
    }

    /// Estimates the rendered text box size for layout, hit-testing, and CALayer sizing.
    internal func estimatedTextSize() -> CGSize {
        guard let text, !text.isEmpty else { return .zero }
        let size = max(1, fontSize)
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        let maxChars = lines.map(\.count).max() ?? text.count
        let estWidth = max(size * 0.6, CGFloat(maxChars) * size * 0.58)
        let width: CGFloat
        let lineCount: Int
        if preferredMaxLayoutWidth > 0 && estWidth > preferredMaxLayoutWidth {
            width = preferredMaxLayoutWidth
            let wrapped = Int(ceil(Double(estWidth / preferredMaxLayoutWidth)))
            lineCount = numberOfLines > 0 ? min(numberOfLines, max(lines.count, wrapped)) : max(lines.count, wrapped)
        } else {
            width = estWidth
            lineCount = numberOfLines > 0 ? min(numberOfLines, max(1, lines.count)) : max(1, lines.count)
        }
        let lineHeight = size * 1.25
        return CGSize(width: width, height: lineHeight * CGFloat(max(1, lineCount)))
    }

    internal override func localContentFrameInParentSpace() -> CGRect {
        let raw = estimatedTextSize()
        let w = raw.width * abs(xScale)
        let h = raw.height * abs(yScale)
        let anchorX: CGFloat
        switch horizontalAlignmentMode {
        case .left: anchorX = 0.0
        case .center: anchorX = 0.5
        case .right: anchorX = 1.0
        }
        let anchorY: CGFloat
        switch verticalAlignmentMode {
        case .bottom, .baseline: anchorY = 0.0
        case .center: anchorY = 0.5
        case .top: anchorY = 1.0
        }
        return CGRect(
            x: position.x - w * anchorX,
            y: position.y - h * anchorY,
            width: w,
            height: h
        )
    }
}
