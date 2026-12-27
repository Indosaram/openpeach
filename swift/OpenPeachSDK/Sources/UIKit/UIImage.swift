import CoreGraphics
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
        recordedShapes: [OPShape]? = nil
    ) {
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
        self.init(
            imageId: 0,
            size: CGSize(width: 1, height: 1),
            scale: scale > 0 ? scale : 1,
            cgImage: nil,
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
        guard let resolved = Self.resolveHostImage(named: name) else { return nil }
        self.init(
            imageId: resolved.imageId,
            size: resolved.size,
            scale: resolved.scale,
            cgImage: resolved.cgImage,
            renderingMode: .automatic,
            name: name,
            tintColor: nil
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
            recordedShapes: openPeachRecordedShapes
        )
    }

    public func withTintColor(_ color: UIColor, renderingMode: RenderingMode = .alwaysOriginal) -> UIImage {
        UIImage(
            imageId: openPeachImageId,
            size: size,
            scale: scale,
            cgImage: cgImage,
            renderingMode: renderingMode,
            name: openPeachName,
            tintColor: color,
            recordedShapes: openPeachRecordedShapes
        )
    }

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
