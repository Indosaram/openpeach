import CoreGraphics
import Foundation

// MARK: - UIGraphicsImageRendererFormat

@MainActor
open class UIGraphicsImageRendererFormat {
    open var scale: CGFloat
    open var opaque: Bool = false

    public init() {
        self.scale = UIScreen.main.scale
    }

    public static func `default`() -> UIGraphicsImageRendererFormat {
        UIGraphicsImageRendererFormat()
    }
}

// MARK: - UIGraphicsImageRendererContext

@MainActor
public final class UIGraphicsImageRendererContext {
    public let cgContext: CGContext
    public let format: UIGraphicsImageRendererFormat

    public init(cgContext: CGContext, format: UIGraphicsImageRendererFormat) {
        self.cgContext = cgContext
        self.format = format
    }
}

// MARK: - UIGraphicsImageRenderer

@MainActor
open class UIGraphicsImageRenderer {
    public let bounds: CGRect
    public let format: UIGraphicsImageRendererFormat

    public convenience init(size: CGSize) {
        self.init(bounds: CGRect(origin: .zero, size: size), format: UIGraphicsImageRendererFormat())
    }

    public convenience init(size: CGSize, format: UIGraphicsImageRendererFormat) {
        self.init(bounds: CGRect(origin: .zero, size: size), format: format)
    }

    public init(bounds: CGRect, format: UIGraphicsImageRendererFormat = UIGraphicsImageRendererFormat()) {
        self.bounds = bounds
        self.format = format
    }

    open func image(actions: (UIGraphicsImageRendererContext) -> Void) -> UIImage {
        let cg = CGContext(openPeachRecordingWithBounds: bounds)
        let ctx = UIGraphicsImageRendererContext(cgContext: cg, format: format)
        UIGraphicsPushContext(cg)
        actions(ctx)
        UIGraphicsPopContext()
        let resolvedScale = format.scale > 0 ? format.scale : UIScreen.main.scale
        return UIImage(
            openPeachRecordedShapes: cg.recordedShapes,
            size: bounds.size,
            scale: resolvedScale
        )
    }
}
