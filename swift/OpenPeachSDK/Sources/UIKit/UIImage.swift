import CoreGraphics
import ImageIO
import Foundation
internal import OpenPeachCommit

/// Clean-room UIImage backed by engine-resolved image ids (`op_image_info`) or `CGImage`.
open class UIImage: @unchecked Sendable {
    public enum RenderingMode: Int, Equatable, Hashable, Sendable {
        case automatic = 0
        case alwaysOriginal = 1
        case alwaysTemplate = 2
    }

    public let size: CGSize
    public let scale: CGFloat
    public let cgImage: CGImage?
    public let renderingMode: RenderingMode
    public let openPeachImageId: UInt32
    public let openPeachName: String?
    public let openPeachTintColor: UIColor?
    public let openPeachRecordedShapes: [OPShape]?
    private var isCatalogImage = false

    public init(
        cgImage: CGImage,
        scale: CGFloat = 1,
        renderingMode: RenderingMode = .automatic
    ) {
        let resolvedScale = scale > 0 ? scale : 1
        self.cgImage = cgImage
        self.scale = resolvedScale
        self.size = CGSize(
            width: CGFloat(cgImage.width) / resolvedScale,
            height: CGFloat(cgImage.height) / resolvedScale
        )
        self.renderingMode = renderingMode
        self.openPeachImageId = cgImage.openPeachImageId
        self.openPeachName = nil
        self.openPeachTintColor = nil
        self.openPeachRecordedShapes = nil
    }

    public init(
        openPeachRecordedShapes: [OPShape],
        size: CGSize,
        scale: CGFloat = 1,
        renderingMode: RenderingMode = .alwaysOriginal
    ) {
        self.openPeachImageId = 0
        self.size = size
        self.scale = scale > 0 ? scale : 1
        self.cgImage = nil
        self.renderingMode = renderingMode
        self.openPeachName = nil
        self.openPeachTintColor = nil
        self.openPeachRecordedShapes = openPeachRecordedShapes
    }

    private init(
        imageId: UInt32,
        size: CGSize,
        scale: CGFloat,
        cgImage: CGImage?,
        renderingMode: RenderingMode,
        name: String?,
        tintColor: UIColor?,
        recordedShapes: [OPShape]? = nil,
        isCatalogImage: Bool = false
    ) {
        self.isCatalogImage = isCatalogImage
        self.openPeachImageId = imageId
        self.size = size
        self.scale = scale
        self.cgImage = cgImage
        self.renderingMode = renderingMode
        self.openPeachName = name
        self.openPeachTintColor = tintColor
        self.openPeachRecordedShapes = recordedShapes
    }

    public convenience init?(named name: String) {
        self.init(named: name, in: nil, compatibleWith: nil)
    }

    public convenience init?(data: Data, scale: CGFloat = 1) {
        guard !data.isEmpty else { return nil }
        // Apple's answers nil for data that is not an image.
        guard let image = CGImageSourceCreateWithData(data as CFData, nil).flatMap({ CGImageSourceCreateImageAtIndex($0, 0, nil) })
        else { return nil }
        let scale = scale > 0 ? scale : 1
        self.init(
            imageId: image.openPeachImageId,
            size: CGSize(width: CGFloat(image.width) / scale, height: CGFloat(image.height) / scale),
            scale: scale,
            cgImage: image,
            renderingMode: .automatic,
            name: nil,
            tintColor: nil
        )
    }

    public convenience init?(
        named name: String,
        in bundle: Bundle?,
        compatibleWith traitCollection: UITraitCollection?
    ) {
        let candidates = Self.catalogNames(name, for: UITraitCollection(traitsFrom: [.current, traitCollection].compactMap { $0 }))
        guard let resolved = candidates.lazy.compactMap({ Self.resolveHostImage(named: $0) }).first else { return nil }
        self.init(
            imageId: resolved.imageId,
            size: resolved.size,
            scale: resolved.scale,
            cgImage: resolved.cgImage,
            renderingMode: Self.catalogTemplateNames.contains(name) ? .alwaysTemplate : .automatic,
            name: name,
            tintColor: nil,
            isCatalogImage: true
        )
    }

    /// The names the host serves a catalog image under for these traits, the most specific first. A set whose
    /// file changes with the appearance, device or scale has names that end in the traits it changes with
    /// (`catalogImageFiles` in packages/core/src/xcassets-codegen.ts); any other set has only its own name.
    private static func catalogNames(_ name: String, for traits: UITraitCollection) -> [String] {
        let style = traits.userInterfaceStyle == .dark ? "dark" : "light"
        let idiom = traits.userInterfaceIdiom == .pad ? "pad" : "phone"
        let scale = traits.displayScale >= 3 ? "3x" : "2x"
        return [style, nil].flatMap { style in
            [idiom, nil].flatMap { idiom in
                [scale, nil].map { scale in
                    ([name] + [style, idiom, scale].compactMap { $0 }).joined(separator: "\u{1f}")
                }
            }
        }
    }

    /// The variant of this catalog image that fits a view's traits, as UIImageView picks one through `imageAsset`.
    func openPeachVariant(for traits: UITraitCollection) -> UIImage {
        guard isCatalogImage, let openPeachName,
            let variant = UIImage(named: openPeachName, in: nil, compatibleWith: traits),
            variant.openPeachImageId != openPeachImageId
        else { return self }
        return UIImage(
            imageId: variant.openPeachImageId,
            size: variant.size,
            scale: variant.scale,
            cgImage: variant.cgImage,
            renderingMode: renderingMode,
            name: openPeachName,
            tintColor: openPeachTintColor,
            isCatalogImage: true
        )
    }

    public convenience init?(systemName: String) {
        if let resolved = Self.resolveHostImage(named: "sf:\(systemName)")
            ?? Self.resolveHostImage(named: systemName)
        {
            self.init(
                imageId: resolved.imageId,
                size: resolved.size,
                scale: resolved.scale,
                cgImage: resolved.cgImage,
                renderingMode: .alwaysTemplate,
                name: systemName,
                tintColor: nil
            )
            return
        }
        if let builtin = _OpenPeachBuiltinSFSymbols.resolve(systemName: systemName) {
            self.init(
                imageId: 0,
                size: builtin.size,
                scale: 1,
                cgImage: nil,
                renderingMode: .alwaysTemplate,
                name: systemName,
                tintColor: nil,
                recordedShapes: builtin.shapes
            )
            return
        }
        return nil
    }

    public func withRenderingMode(_ renderingMode: RenderingMode) -> UIImage {
        UIImage(
            imageId: openPeachImageId,
            size: size,
            scale: scale,
            cgImage: cgImage,
            renderingMode: renderingMode,
            name: openPeachName,
            tintColor: openPeachTintColor,
            recordedShapes: openPeachRecordedShapes,
            isCatalogImage: isCatalogImage
        )
    }

    /// The encoded file the image came from, when it already is one of the wanted type. Pixels stay
    /// on the engine side, so nothing can be encoded anew; like Apple's functions for a bitmap they
    /// cannot encode, these then answer nil.
    public func jpegData(compressionQuality: CGFloat) -> Data? {
        cgImage?._encoded.flatMap { $0.starts(with: [0xFF, 0xD8, 0xFF]) ? Data($0) : nil }
    }

    public func pngData() -> Data? {
        cgImage?._encoded.flatMap { $0.starts(with: [0x89, 0x50, 0x4E, 0x47]) ? Data($0) : nil }
    }

    /// The same image with another size: what a renderer makes of one image drawn over all of it.
    func _resized(to size: CGSize) -> UIImage {
        UIImage(
            imageId: openPeachImageId, size: size, scale: scale, cgImage: cgImage, renderingMode: .automatic, name: openPeachName,
            tintColor: openPeachTintColor, recordedShapes: openPeachRecordedShapes, isCatalogImage: isCatalogImage)
    }

    @MainActor
    public func draw(in rect: CGRect) {
        guard let context = UIGraphicsGetCurrentContext(), size.width > 0, size.height > 0 else { return }
        if let shapes = openPeachRecordedShapes {
            context._replay(shapes, in: CGAffineTransform(
                a: rect.width / size.width, b: 0, c: 0, d: rect.height / size.height, tx: rect.minX, ty: rect.minY))
        } else {
            context._drawImage(self, in: rect)
        }
    }

    @MainActor
    public func draw(at point: CGPoint) { draw(in: CGRect(origin: point, size: size)) }

    public func withTintColor(_ color: UIColor, renderingMode: RenderingMode = .alwaysOriginal) -> UIImage {
        UIImage(
            imageId: openPeachImageId,
            size: size,
            scale: scale,
            cgImage: cgImage,
            renderingMode: renderingMode,
            name: openPeachName,
            tintColor: color,
            recordedShapes: openPeachRecordedShapes,
            isCatalogImage: isCatalogImage
        )
    }

    /// Catalog images set to "Render As: Template Image", listed by the host one name per line.
    nonisolated(unsafe) static var catalogTemplateNames: Set<String> = {
        guard let url = Bundle.main.url(forResource: "OpenPeachTemplateImages", withExtension: "txt"),
            let list = try? String(contentsOf: url, encoding: .utf8)
        else { return [] }
        return Set(list.split(separator: "\n").map(String.init))
    }()

    private struct ResolvedImage {
        let imageId: UInt32
        let size: CGSize
        let scale: CGFloat
        let cgImage: CGImage
    }

    private static func resolveHostImage(named name: String) -> ResolvedImage? {
        guard !name.isEmpty else { return nil }
        var info = op_image_info_t()
        let utf8 = Array(name.utf8)
        let imageId = utf8.withUnsafeBufferPointer { buffer in
            op_image_info(buffer.baseAddress, UInt32(buffer.count), &info)
        }
        guard imageId > 0 else { return nil }
        let resolvedScale = info.scale > 0 ? CGFloat(info.scale) : 1
        let resolvedSize = CGSize(width: CGFloat(info.width), height: CGFloat(info.height))
        let pixelWidth = max(0, Int((info.width * Double(resolvedScale)).rounded()))
        let pixelHeight = max(0, Int((info.height * Double(resolvedScale)).rounded()))
        let cg = CGImage(openPeachImageId: UInt32(imageId), width: pixelWidth, height: pixelHeight)
        return ResolvedImage(imageId: UInt32(imageId), size: resolvedSize, scale: resolvedScale, cgImage: cg)
    }
}
