import CoreGraphics
import Foundation
internal import OpenPeachCommit
import QuartzCore

/// Clean-room UIImageView backed by an `OP_KIND_IMAGE` layer and `OPCommitContent.image`
/// (or `OPCommitContent.vector` for `UIGraphicsImageRenderer`-recorded vector images).
@MainActor
open class UIImageView: UIView {
    open override class var openPeachLayerKind: UInt32 { UInt32(OP_KIND_IMAGE) }

    open var image: UIImage? {
        didSet { updateImageContent() }
    }

    open var highlightedImage: UIImage? {
        didSet { updateImageContent() }
    }

    open var isHighlighted: Bool = false {
        didSet { updateImageContent() }
    }

    open override var contentMode: UIView.ContentMode {
        didSet {
            if activeImage?.openPeachRecordedShapes != nil {
                updateImageContent()
            }
        }
    }

    open override var frame: CGRect {
        didSet {
            if activeImage?.openPeachRecordedShapes != nil && frame.size != oldValue.size {
                updateImageContent()
            }
        }
    }

    open override var bounds: CGRect {
        didSet {
            if activeImage?.openPeachRecordedShapes != nil && bounds.size != oldValue.size {
                updateImageContent()
            }
        }
    }

    public override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
    }

    public convenience init(image: UIImage?) {
        self.init(frame: CGRect(origin: .zero, size: image?.size ?? .zero))
        self.image = image
        updateImageContent()
    }

    public convenience init(image: UIImage?, highlightedImage: UIImage?) {
        self.init(frame: CGRect(origin: .zero, size: image?.size ?? .zero))
        self.image = image
        self.highlightedImage = highlightedImage
        updateImageContent()
    }

    private var activeImage: UIImage? {
        ((isHighlighted ? highlightedImage : nil) ?? image)?.openPeachVariant(for: traitCollection)
    }

    private func updateImageContent() {
        guard let active = activeImage else {
            layer.openPeachContent = .none
            return
        }
        if let shapes = active.openPeachRecordedShapes {
            let isTemplate = active.renderingMode == .alwaysTemplate || active.openPeachTintColor != nil
            let tintCG: CGColor? = isTemplate
                ? (active.openPeachTintColor ?? tintColor ?? .systemBlue).resolvedColor(with: traitCollection).cgColor
                : nil
            layer.openPeachContent = .vector(transformRecordedShapes(shapes, imageSize: active.size, tintColor: tintCG))
            return
        }
        let isTemplate = active.renderingMode == .alwaysTemplate || active.openPeachTintColor != nil
        let mode: UInt32 = isTemplate ? UInt32(OP_IMAGE_RENDERING_TEMPLATE) : UInt32(OP_IMAGE_RENDERING_ORIGINAL)
        let tint: (Double, Double, Double, Double)
        if isTemplate {
            let color = (active.openPeachTintColor ?? tintColor ?? .systemBlue).resolvedColor(with: traitCollection)
            let comps = color.cgColor.extendedSRGBComponents
            tint = (comps[0], comps[1], comps[2], comps[3])
        } else {
            tint = (0, 0, 0, 0)
        }
        layer.openPeachContent = .image(imageId: active.openPeachImageId, renderingMode: mode, tint: tint)
    }

    private func transformRecordedShapes(_ shapes: [OPShape], imageSize: CGSize, tintColor: CGColor? = nil) -> [OPShape] {
        let bw = bounds.width
        let bh = bounds.height
        let iw = imageSize.width
        let ih = imageSize.height
        guard bw > 0, bh > 0, iw > 0, ih > 0 else { return [] }

        let sx: CGFloat
        let sy: CGFloat
        let tx: CGFloat
        let ty: CGFloat

        switch contentMode {
        case .scaleToFill, .redraw:
            sx = bw / iw
            sy = bh / ih
            tx = 0
            ty = 0
        case .scaleAspectFit:
            let s = min(bw / iw, bh / ih)
            sx = s
            sy = s
            tx = (bw - iw * s) * 0.5
            ty = (bh - ih * s) * 0.5
        case .scaleAspectFill:
            let s = max(bw / iw, bh / ih)
            sx = s
            sy = s
            tx = (bw - iw * s) * 0.5
            ty = (bh - ih * s) * 0.5
        case .center:
            sx = 1; sy = 1
            tx = (bw - iw) * 0.5
            ty = (bh - ih) * 0.5
        case .top:
            sx = 1; sy = 1
            tx = (bw - iw) * 0.5; ty = 0
        case .bottom:
            sx = 1; sy = 1
            tx = (bw - iw) * 0.5; ty = bh - ih
        case .left:
            sx = 1; sy = 1
            tx = 0; ty = (bh - ih) * 0.5
        case .right:
            sx = 1; sy = 1
            tx = bw - iw; ty = (bh - ih) * 0.5
        case .topLeft:
            sx = 1; sy = 1; tx = 0; ty = 0
        case .topRight:
            sx = 1; sy = 1; tx = bw - iw; ty = 0
        case .bottomLeft:
            sx = 1; sy = 1; tx = 0; ty = bh - ih
        case .bottomRight:
            sx = 1; sy = 1; tx = bw - iw; ty = bh - ih
        }

        var transform = CGAffineTransform(a: sx, b: 0, c: 0, d: sy, tx: tx, ty: ty)
        let nonUniform = abs(sx - sy) > 1e-4
        let uniformScale = CGFloat((abs(Double(sx * sy))).squareRoot())

        return shapes.map { shape in
            // Convert axis-aligned stroked rectangles to even-odd filled frames under non-uniform
            // scaling so horizontal and vertical stroke widths stretch identically to a bitmap.
            if nonUniform,
               shape.fillColor == nil,
               let strokeColor = shape.strokeColor,
               shape.lineWidth > 0,
               shape.lineDashPattern.isEmpty,
               let rect = Self.extractAxisAlignedRect(from: shape.path)
            {
                let half = shape.lineWidth * 0.5
                let outer = CGRect(
                    x: rect.minX - half,
                    y: rect.minY - half,
                    width: rect.width + shape.lineWidth,
                    height: rect.height + shape.lineWidth
                )
                let inner = CGRect(
                    x: rect.minX + half,
                    y: rect.minY + half,
                    width: max(0, rect.width - shape.lineWidth),
                    height: max(0, rect.height - shape.lineWidth)
                )
                let framePath = CGMutablePath()
                framePath.addRect(outer, transform: transform)
                if inner.width > 0 && inner.height > 0 {
                    framePath.addRect(inner, transform: transform)
                }
                return OPShape(
                    path: framePath,
                    fillColor: strokeColor,
                    strokeColor: nil,
                    lineWidth: 0,
                    fillRule: .evenOdd,
                    lineCap: shape.lineCap,
                    lineJoin: shape.lineJoin,
                    miterLimit: shape.miterLimit,
                    strokeStart: shape.strokeStart,
                    strokeEnd: shape.strokeEnd,
                    lineDashPhase: 0,
                    lineDashPattern: []
                )
            }

            let mappedPath = shape.path.copy(using: &transform) ?? shape.path
            let resolvedFill = shape.fillColor != nil ? (tintColor ?? shape.fillColor) : nil
            let resolvedStroke = shape.strokeColor != nil ? (tintColor ?? shape.strokeColor) : nil
            return OPShape(
                path: mappedPath,
                fillColor: resolvedFill,
                strokeColor: resolvedStroke,
                lineWidth: shape.lineWidth * uniformScale,
                fillRule: shape.fillRule,
                lineCap: shape.lineCap,
                lineJoin: shape.lineJoin,
                miterLimit: shape.miterLimit,
                strokeStart: shape.strokeStart,
                strokeEnd: shape.strokeEnd,
                lineDashPhase: shape.lineDashPhase * uniformScale,
                lineDashPattern: shape.lineDashPattern.map { $0 * uniformScale }
            )
        }
    }

    private static func extractAxisAlignedRect(from path: CGPath) -> CGRect? {
        let els = path.elements
        guard els.count == 5,
              els[0].type == .moveToPoint,
              els[1].type == .addLineToPoint,
              els[2].type == .addLineToPoint,
              els[3].type == .addLineToPoint,
              els[4].type == .closeSubpath
        else {
            return nil
        }
        let pts = [els[0].points[0], els[1].points[0], els[2].points[0], els[3].points[0]]
        let xs = Set(pts.map { Double($0.x) })
        let ys = Set(pts.map { Double($0.y) })
        guard xs.count == 2, ys.count == 2,
              let minX = xs.min(), let maxX = xs.max(),
              let minY = ys.min(), let maxY = ys.max()
        else {
            return nil
        }
        return CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }

    open override func tintColorDidChange() {
        super.tintColorDidChange()
        updateImageContent()
    }

    open override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        updateImageContent()
    }

    open override var intrinsicContentSize: CGSize {
        if let active = activeImage {
            return active.size
        }
        return CGSize(width: UIView.noIntrinsicMetric, height: UIView.noIntrinsicMetric)
    }

    open override func sizeThatFits(_ size: CGSize) -> CGSize {
        activeImage?.size ?? .zero
    }
}
