import CoreGraphics
import Foundation
import OpenPeachCommit
import QuartzCore

/// Clean-room UIImageView backed by an `OP_KIND_IMAGE` layer and `OPCommitContent.image`.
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
        (isHighlighted ? highlightedImage : nil) ?? image
    }

    private func updateImageContent() {
        guard let active = activeImage else {
            layer.openPeachContent = .none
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
