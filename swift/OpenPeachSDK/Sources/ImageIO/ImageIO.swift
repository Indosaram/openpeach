import CoreGraphics
internal import OpenPeachCommit
import OpenPeachFoundation

// Image files. The engine decodes: a file is handed to it as a data: URI through op_image_info, and
// the CGImage carries the id it answers. Type and pixel size are read from the file's own header.
// Key values were printed from Apple's ImageIO.

public var kCGImageSourceShouldCache: CFString { "kCGImageSourceShouldCache" as CFString }
public var kCGImageSourceShouldCacheImmediately: CFString { "kCGImageSourceShouldCacheImmediately" as CFString }
public var kCGImageSourceCreateThumbnailFromImageAlways: CFString { "kCGImageSourceCreateThumbnailFromImageAlways" as CFString }
public var kCGImageSourceCreateThumbnailFromImageIfAbsent: CFString { "kCGImageSourceCreateThumbnailFromImageIfAbsent" as CFString }
public var kCGImageSourceCreateThumbnailWithTransform: CFString { "kCGImageSourceCreateThumbnailWithTransform" as CFString }
public var kCGImageSourceThumbnailMaxPixelSize: CFString { "kCGImageSourceThumbnailMaxPixelSize" as CFString }
public var kCGImageSourceTypeIdentifierHint: CFString { "kCGImageSourceTypeIdentifierHint" as CFString }
public var kCGImageSourceShouldAllowFloat: CFString { "kCGImageSourceShouldAllowFloat" as CFString }
public var kCGImageSourceSubsampleFactor: CFString { "kCGImageSourceSubsampleFactor" as CFString }
public var kCGImagePropertyPixelWidth: CFString { "PixelWidth" as CFString }
public var kCGImagePropertyPixelHeight: CFString { "PixelHeight" as CFString }
public var kCGImagePropertyOrientation: CFString { "Orientation" as CFString }

public final class CGImageSource: @unchecked Sendable {
    fileprivate let bytes: [UInt8]
    fileprivate let header: _ImageHeader?
    fileprivate private(set) lazy var imageId: UInt32 = register()

    fileprivate init(_ data: Data) {
        bytes = [UInt8](data)
        header = _ImageHeader(bytes)
    }

    private func register() -> UInt32 {
        guard let header else { return 0 }
        var info = op_image_info_t()
        let name = Array("data:\(header.mime);base64,\(Data(bytes).base64EncodedString())".utf8)
        return UInt32(max(0, name.withUnsafeBufferPointer { op_image_info($0.baseAddress, UInt32($0.count), &info) }))
    }
}

/// Like Apple's, a source for data that is no image is made too; it then has no images in it.
public func CGImageSourceCreateWithData(_ data: CFData, _ options: CFDictionary?) -> CGImageSource? {
    CGImageSource(data as Data)
}

public func CGImageSourceCreateWithURL(_ url: CFURL, _ options: CFDictionary?) -> CGImageSource? {
    (try? Data(contentsOf: url as URL)).map(CGImageSource.init)
}

public func CGImageSourceGetCount(_ isrc: CGImageSource) -> Int { isrc.header == nil ? 0 : 1 }
public func CGImageSourceGetType(_ isrc: CGImageSource) -> CFString? { isrc.header.map { $0.type as CFString } }

public func CGImageSourceCopyPropertiesAtIndex(
    _ isrc: CGImageSource, _ index: Int, _ options: CFDictionary?
) -> CFDictionary? {
    guard index == 0, let header = isrc.header else { return nil }
    let properties: [String: Any] = [
        kCGImagePropertyPixelWidth as String: header.width,
        kCGImagePropertyPixelHeight as String: header.height,
    ]
    return properties as CFDictionary
}

public func CGImageSourceCreateImageAtIndex(_ isrc: CGImageSource, _ index: Int, _ options: CFDictionary?) -> CGImage? {
    guard index == 0, let header = isrc.header else { return nil }
    return CGImage(openPeachImageId: isrc.imageId, width: header.width, height: header.height, _encoded: isrc.bytes)
}

/// The same picture at a smaller pixel size; the engine scales it when it draws.
public func CGImageSourceCreateThumbnailAtIndex(
    _ isrc: CGImageSource, _ index: Int, _ options: CFDictionary?
) -> CGImage? {
    guard index == 0, let header = isrc.header, let options = options as? [String: Any] else { return nil }
    func isOn(_ key: CFString) -> Bool { options[key as String] as? Bool ?? false }
    // Files made here carry no embedded thumbnail, so one has to be asked for.
    guard isOn(kCGImageSourceCreateThumbnailFromImageAlways) || isOn(kCGImageSourceCreateThumbnailFromImageIfAbsent)
    else { return nil }
    let longest = Double(max(header.width, header.height))
    let most = (options[kCGImageSourceThumbnailMaxPixelSize as String] as? Int).map(Double.init) ?? longest
    let scale = min(1, most / longest)
    return CGImage(
        openPeachImageId: isrc.imageId,
        width: max(1, Int((Double(header.width) * scale).rounded())),
        height: max(1, Int((Double(header.height) * scale).rounded())))
}

/// Type and pixel size from the first bytes of a PNG, JPEG, GIF or WebP file.
struct _ImageHeader {
    let type: String
    let mime: String
    let width: Int
    let height: Int

    init?(_ bytes: [UInt8]) {
        func big(_ at: Int, _ count: Int) -> Int { (0..<count).reduce(0) { $0 << 8 | Int(bytes[at + $1]) } }
        func little(_ at: Int, _ count: Int) -> Int { (0..<count).reduce(0) { $0 | Int(bytes[at + $1]) << (8 * $1) } }
        func has(_ text: String, at: Int) -> Bool { bytes.dropFirst(at).starts(with: text.utf8) }
        var size: (Int, Int)?
        if bytes.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), bytes.count >= 24 {
            (type, mime) = ("public.png", "image/png")
            size = (big(16, 4), big(20, 4))
        } else if bytes.starts(with: [0xFF, 0xD8]) {
            (type, mime) = ("public.jpeg", "image/jpeg")
            var at = 2
            while at + 9 <= bytes.count, bytes[at] == 0xFF {
                let marker = bytes[at + 1]
                if marker == 0xFF { at += 1; continue }
                // Start-of-frame markers, without DHT (C4), JPG (C8) and DAC (CC).
                if (0xC0...0xCF).contains(marker), ![0xC4, 0xC8, 0xCC].contains(marker) {
                    size = (big(at + 7, 2), big(at + 5, 2))
                    break
                }
                at += (0xD0...0xD8).contains(marker) || marker == 0x01 ? 2 : 2 + big(at + 2, 2)
            }
        } else if has("GIF8", at: 0), bytes.count >= 10 {
            (type, mime) = ("com.compuserve.gif", "image/gif")
            size = (little(6, 2), little(8, 2))
        } else if has("RIFF", at: 0), has("WEBP", at: 8), bytes.count >= 30 {
            (type, mime) = ("org.webmproject.webp", "image/webp")
            if has("VP8X", at: 12) {
                size = (little(24, 3) + 1, little(27, 3) + 1)
            } else if has("VP8L", at: 12) {
                let bits = little(21, 4)
                size = (bits & 0x3FFF + 1, bits >> 14 & 0x3FFF + 1)
            } else {
                size = (little(26, 2) & 0x3FFF, little(28, 2) & 0x3FFF)
            }
        } else {
            return nil
        }
        guard let size, size.0 > 0, size.1 > 0 else { return nil }
        (width, height) = size
    }
}
