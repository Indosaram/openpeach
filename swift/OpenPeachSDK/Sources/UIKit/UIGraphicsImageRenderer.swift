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

    /// Images are drawn by the engine from their files, so a drawing is either one image filling it or
    /// shapes; an image among other things is left out.
    open func image(actions: (UIGraphicsImageRendererContext) -> Void) -> UIImage {
        let cg = CGContext(openPeachRecordingWithBounds: bounds)
        let ctx = UIGraphicsImageRendererContext(cgContext: cg, format: format)
        UIGraphicsPushContext(cg)
        actions(ctx)
        UIGraphicsPopContext()
        if cg.recordedShapes.isEmpty, cg._drawnImages.count == 1, let only = cg._drawnImages.first, only.rect == bounds,
            let image = only.image as? UIImage {
            return image._resized(to: bounds.size)
        }
        let resolvedScale = format.scale > 0 ? format.scale : UIScreen.main.scale
        return UIImage(
            openPeachRecordedShapes: cg.recordedShapes,
            size: bounds.size,
            scale: resolvedScale
        )
    }

    /// Only an image that already is a PNG file has bytes to give: pixels stay on the engine's side.
    open func pngData(actions: (UIGraphicsImageRendererContext) -> Void) -> Data { image(actions: actions).pngData() ?? Data() }
    open func jpegData(withCompressionQuality compressionQuality: CGFloat, actions: (UIGraphicsImageRendererContext) -> Void) -> Data {
        image(actions: actions).jpegData(compressionQuality: compressionQuality) ?? Data()
    }
}
