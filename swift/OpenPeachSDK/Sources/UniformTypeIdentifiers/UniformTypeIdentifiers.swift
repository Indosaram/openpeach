// Clean-room UniformTypeIdentifiers module for OpenPeachSDK (host + wasm32).
// Implements UTType, UTTagClass, standard type constants, conformance hierarchy,
// filename extension / MIME type lookup, and Codable/Hashable/Sendable support.

import Foundation
#if os(macOS)
@_exported import UniformTypeIdentifiersHostBridge
#endif

public struct UTTagClass: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: String

    public init(rawValue: String) {
        self.rawValue = rawValue
    }

    public static let filenameExtension = UTTagClass(rawValue: "public.filename-extension")
    public static let mimeType = UTTagClass(rawValue: "public.mime-type")
}

public struct UTType: Hashable, Equatable, Codable, Sendable, CustomStringConvertible {
    public let identifier: String
    private let explicitParentIdentifier: String?
    public let isDeclared: Bool
    public let isDynamic: Bool

    public var isPublic: Bool {
        identifier.hasPrefix("public.")
    }

    public var description: String {
        identifier
    }

    public var localizedDescription: String? {
        UTTypeRegistry.metadata(for: identifier)?.localizedDescription ?? identifier
    }

    public var preferredFilenameExtension: String? {
        UTTypeRegistry.metadata(for: identifier)?.filenameExtensions.first
    }

    public var preferredMIMEType: String? {
        UTTypeRegistry.metadata(for: identifier)?.mimeTypes.first
    }

    public var supertypes: Set<UTType> {
        var result = Set<UTType>()
        var queue: [String] = directSupertypeIdentifiers(for: identifier, explicitParent: explicitParentIdentifier)
        var visited = Set<String>([identifier])
        while let current = queue.popLast() {
            guard visited.insert(current).inserted else { continue }
            result.insert(UTType(uncheckedIdentifier: current))
            for next in directSupertypeIdentifiers(for: current, explicitParent: nil) {
                if !visited.contains(next) {
                    queue.append(next)
                }
            }
        }
        return result
    }

    private init(
        uncheckedIdentifier: String,
        explicitParentIdentifier: String? = nil,
        isDeclared: Bool = true,
        isDynamic: Bool = false
    ) {
        self.identifier = uncheckedIdentifier
        self.explicitParentIdentifier = explicitParentIdentifier
        self.isDeclared = isDeclared
        self.isDynamic = isDynamic
    }

    public init?(_ identifier: String) {
        let trimmed = identifier.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let known = UTTypeRegistry.metadata(for: trimmed) != nil
        self.identifier = trimmed
        self.explicitParentIdentifier = nil
        self.isDeclared = known
        self.isDynamic = !known && trimmed.hasPrefix("dyn.")
    }

    public init(exportedAs identifier: String, conformingTo parentType: UTType? = nil) {
        self.identifier = identifier
        self.explicitParentIdentifier = parentType?.identifier
        self.isDeclared = true
        self.isDynamic = false
    }

    public init(importedAs identifier: String, conformingTo parentType: UTType? = nil) {
        self.identifier = identifier
        self.explicitParentIdentifier = parentType?.identifier
        self.isDeclared = true
        self.isDynamic = false
    }

    public init?(filenameExtension: String, conformingTo supertype: UTType = .data) {
        let ext = filenameExtension
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .trimmingCharacters(in: CharacterSet(charactersIn: "."))
        guard !ext.isEmpty else { return nil }
        if let match = UTTypeRegistry.lookup(filenameExtension: ext, conformingTo: supertype) {
            self = match
            return
        }
        return nil
    }

    public init?(mimeType: String, conformingTo supertype: UTType = .data) {
        let mime = mimeType
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        guard !mime.isEmpty else { return nil }
        if let match = UTTypeRegistry.lookup(mimeType: mime, conformingTo: supertype) {
            self = match
            return
        }
        return nil
    }

    public init?(tag: String, tagClass: UTTagClass, conformingTo supertype: UTType? = nil) {
        switch tagClass {
        case .filenameExtension:
            let ext = tag
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased()
                .trimmingCharacters(in: CharacterSet(charactersIn: "."))
            guard !ext.isEmpty else { return nil }
            if let match = UTTypeRegistry.lookup(filenameExtension: ext, conformingTo: supertype) {
                self = match
                return
            }
            return nil
        case .mimeType:
            let mime = tag.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard !mime.isEmpty else { return nil }
            if let match = UTTypeRegistry.lookup(mimeType: mime, conformingTo: supertype) {
                self = match
                return
            }
            return nil
        default:
            return nil
        }
    }

    public static func types(
        tag: String,
        tagClass: UTTagClass,
        conformingTo supertype: UTType? = nil
    ) -> [UTType] {
        guard let single = UTType(tag: tag, tagClass: tagClass, conformingTo: supertype) else {
            return []
        }
        return [single]
    }

    public func conforms(to type: UTType) -> Bool {
        if self.identifier == type.identifier {
            return true
        }
        return supertypes.contains(type)
    }

    public func isSubtype(of type: UTType) -> Bool {
        self.identifier != type.identifier && conforms(to: type)
    }

    public func isSupertype(of type: UTType) -> Bool {
        type.isSubtype(of: self)
    }

    // MARK: - Equatable & Hashable (identity is the UTI string)

    public static func == (lhs: UTType, rhs: UTType) -> Bool {
        lhs.identifier == rhs.identifier
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(identifier)
    }

    // MARK: - Codable

    private enum CodingKeys: String, CodingKey {
        case identifier
    }

    public init(from decoder: Decoder) throws {
        if let container = try? decoder.container(keyedBy: CodingKeys.self),
           let id = try? container.decode(String.self, forKey: .identifier)
        {
            self.init(exportedAs: id)
            return
        }
        let single = try decoder.singleValueContainer()
        let id = try single.decode(String.self)
        self.init(exportedAs: id)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(identifier, forKey: .identifier)
    }

    private func directSupertypeIdentifiers(for id: String, explicitParent: String?) -> [String] {
        var parents = UTTypeRegistry.metadata(for: id)?.supertypes ?? []
        if let explicitParent, !parents.contains(explicitParent) {
            parents.append(explicitParent)
        }
        return parents
    }
}

// MARK: - Standard UTType Constants

public extension UTType {
    static let item = UTType(exportedAs: "public.item")
    static let content = UTType(exportedAs: "public.content")
    static let compositeContent = UTType(exportedAs: "public.composite-content")
    static let data = UTType(exportedAs: "public.data")
    static let directory = UTType(exportedAs: "public.directory")
    static let folder = UTType(exportedAs: "public.folder")
    static let package = UTType(exportedAs: "com.apple.package")

    static let text = UTType(exportedAs: "public.text")
    static let plainText = UTType(exportedAs: "public.plain-text")
    static let utf8PlainText = UTType(exportedAs: "public.utf8-plain-text")
    static let utf16PlainText = UTType(exportedAs: "public.utf16-plain-text")
    static let rtf = UTType(exportedAs: "public.rtf")
    static let html = UTType(exportedAs: "public.html")
    static let xml = UTType(exportedAs: "public.xml")
    static let yaml = UTType(exportedAs: "public.yaml")
    static let json = UTType(exportedAs: "public.json")
    static let delimitedText = UTType(exportedAs: "public.delimited-values-text")
    static let commaSeparatedText = UTType(exportedAs: "public.comma-separated-values-text")
    static let tabSeparatedText = UTType(exportedAs: "public.tab-separated-values-text")

    static let url = UTType(exportedAs: "public.url")
    static let fileURL = UTType(exportedAs: "public.file-url")

    static let image = UTType(exportedAs: "public.image")
    static let png = UTType(exportedAs: "public.png")
    static let jpeg = UTType(exportedAs: "public.jpeg")
    static let gif = UTType(exportedAs: "com.compuserve.gif")
    static let tiff = UTType(exportedAs: "public.tiff")
    static let heic = UTType(exportedAs: "public.heic")
    static let svg = UTType(exportedAs: "public.svg-image")
    static let webP = UTType(exportedAs: "org.webmproject.webp")
    static let bmp = UTType(exportedAs: "com.microsoft.bmp")
    static let ico = UTType(exportedAs: "com.microsoft.ico")

    static let pdf = UTType(exportedAs: "com.adobe.pdf")

    static let audio = UTType(exportedAs: "public.audio")
    static let mp3 = UTType(exportedAs: "public.mp3")
    static let wav = UTType(exportedAs: "com.microsoft.waveform-audio")
    static let mpeg4Audio = UTType(exportedAs: "public.mpeg-4-audio")

    static let audiovisualContent = UTType(exportedAs: "public.audiovisual-content")
    static let movie = UTType(exportedAs: "public.movie")
    static let video = UTType(exportedAs: "public.video")
    static let mpeg4Movie = UTType(exportedAs: "public.mpeg-4")
    static let quickTimeMovie = UTType(exportedAs: "com.apple.quicktime-movie")

    static let archive = UTType(exportedAs: "public.archive")
    static let zip = UTType(exportedAs: "public.zip-archive")
    static let gzip = UTType(exportedAs: "org.gnu.gnu-zip-archive")

    static let propertyList = UTType(exportedAs: "com.apple.property-list")
    static let vCard = UTType(exportedAs: "public.vcard")
    static let calendarEvent = UTType(exportedAs: "public.calendar-event")
    static let sourceCode = UTType(exportedAs: "public.source-code")
    static let swiftSource = UTType(exportedAs: "public.swift-source")
}

// MARK: - Internal Static Type Table

private struct UTTypeMetadata: Sendable {
    let identifier: String
    let supertypes: [String]
    let filenameExtensions: [String]
    let mimeTypes: [String]
    let localizedDescription: String
}

private enum UTTypeRegistry {
    static let entries: [UTTypeMetadata] = [
        UTTypeMetadata(identifier: "public.item", supertypes: [], filenameExtensions: [], mimeTypes: [], localizedDescription: "Item"),
        UTTypeMetadata(identifier: "public.content", supertypes: ["public.item"], filenameExtensions: [], mimeTypes: [], localizedDescription: "Content"),
        UTTypeMetadata(identifier: "public.composite-content", supertypes: ["public.content"], filenameExtensions: [], mimeTypes: [], localizedDescription: "Composite Content"),
        UTTypeMetadata(identifier: "public.data", supertypes: ["public.item"], filenameExtensions: [], mimeTypes: ["application/octet-stream"], localizedDescription: "Data"),
        UTTypeMetadata(identifier: "public.directory", supertypes: ["public.item"], filenameExtensions: [], mimeTypes: [], localizedDescription: "Directory"),
        UTTypeMetadata(identifier: "public.folder", supertypes: ["public.directory"], filenameExtensions: [], mimeTypes: [], localizedDescription: "Folder"),
        UTTypeMetadata(identifier: "com.apple.package", supertypes: ["public.directory"], filenameExtensions: [], mimeTypes: [], localizedDescription: "Package"),

        UTTypeMetadata(identifier: "public.text", supertypes: ["public.data", "public.content"], filenameExtensions: [], mimeTypes: ["text/plain"], localizedDescription: "Text"),
        UTTypeMetadata(identifier: "public.plain-text", supertypes: ["public.text"], filenameExtensions: ["txt", "text"], mimeTypes: ["text/plain"], localizedDescription: "Plain Text"),
        UTTypeMetadata(identifier: "public.utf8-plain-text", supertypes: ["public.plain-text"], filenameExtensions: ["txt"], mimeTypes: ["text/plain"], localizedDescription: "UTF-8 Plain Text"),
        UTTypeMetadata(identifier: "public.utf16-plain-text", supertypes: ["public.plain-text"], filenameExtensions: ["txt"], mimeTypes: ["text/plain"], localizedDescription: "UTF-16 Plain Text"),
        UTTypeMetadata(identifier: "public.rtf", supertypes: ["public.text"], filenameExtensions: ["rtf"], mimeTypes: ["text/rtf", "application/rtf"], localizedDescription: "Rich Text Format"),
        UTTypeMetadata(identifier: "public.html", supertypes: ["public.text"], filenameExtensions: ["html", "htm"], mimeTypes: ["text/html"], localizedDescription: "HTML"),
        UTTypeMetadata(identifier: "public.xml", supertypes: ["public.text"], filenameExtensions: ["xml"], mimeTypes: ["application/xml", "text/xml"], localizedDescription: "XML"),
        UTTypeMetadata(identifier: "public.yaml", supertypes: ["public.text"], filenameExtensions: ["yaml", "yml"], mimeTypes: ["application/yaml", "text/yaml"], localizedDescription: "YAML"),
        UTTypeMetadata(identifier: "public.json", supertypes: ["public.text"], filenameExtensions: ["json"], mimeTypes: ["application/json"], localizedDescription: "JSON"),
        UTTypeMetadata(identifier: "public.delimited-values-text", supertypes: ["public.plain-text"], filenameExtensions: [], mimeTypes: [], localizedDescription: "Delimited Text"),
        UTTypeMetadata(identifier: "public.comma-separated-values-text", supertypes: ["public.delimited-values-text"], filenameExtensions: ["csv"], mimeTypes: ["text/csv"], localizedDescription: "CSV"),
        UTTypeMetadata(identifier: "public.tab-separated-values-text", supertypes: ["public.delimited-values-text"], filenameExtensions: ["tsv"], mimeTypes: ["text/tab-separated-values"], localizedDescription: "TSV"),

        UTTypeMetadata(identifier: "public.url", supertypes: ["public.data"], filenameExtensions: [], mimeTypes: [], localizedDescription: "URL"),
        UTTypeMetadata(identifier: "public.file-url", supertypes: ["public.url"], filenameExtensions: [], mimeTypes: [], localizedDescription: "File URL"),

        UTTypeMetadata(identifier: "public.image", supertypes: ["public.data", "public.content"], filenameExtensions: [], mimeTypes: [], localizedDescription: "Image"),
        UTTypeMetadata(identifier: "public.png", supertypes: ["public.image"], filenameExtensions: ["png"], mimeTypes: ["image/png"], localizedDescription: "PNG Image"),
        UTTypeMetadata(identifier: "public.jpeg", supertypes: ["public.image"], filenameExtensions: ["jpg", "jpeg", "jpe"], mimeTypes: ["image/jpeg"], localizedDescription: "JPEG Image"),
        UTTypeMetadata(identifier: "com.compuserve.gif", supertypes: ["public.image"], filenameExtensions: ["gif"], mimeTypes: ["image/gif"], localizedDescription: "GIF Image"),
        UTTypeMetadata(identifier: "public.tiff", supertypes: ["public.image"], filenameExtensions: ["tiff", "tif"], mimeTypes: ["image/tiff"], localizedDescription: "TIFF Image"),
        UTTypeMetadata(identifier: "public.heic", supertypes: ["public.image"], filenameExtensions: ["heic"], mimeTypes: ["image/heic"], localizedDescription: "HEIC Image"),
        UTTypeMetadata(identifier: "public.svg-image", supertypes: ["public.image"], filenameExtensions: ["svg"], mimeTypes: ["image/svg+xml"], localizedDescription: "SVG Image"),
        UTTypeMetadata(identifier: "org.webmproject.webp", supertypes: ["public.image"], filenameExtensions: ["webp"], mimeTypes: ["image/webp"], localizedDescription: "WebP Image"),
        UTTypeMetadata(identifier: "com.microsoft.bmp", supertypes: ["public.image"], filenameExtensions: ["bmp"], mimeTypes: ["image/bmp"], localizedDescription: "BMP Image"),
        UTTypeMetadata(identifier: "com.microsoft.ico", supertypes: ["public.image"], filenameExtensions: ["ico"], mimeTypes: ["image/x-icon"], localizedDescription: "ICO Image"),

        UTTypeMetadata(identifier: "com.adobe.pdf", supertypes: ["public.data", "public.composite-content"], filenameExtensions: ["pdf"], mimeTypes: ["application/pdf"], localizedDescription: "PDF Document"),

        UTTypeMetadata(identifier: "public.audiovisual-content", supertypes: ["public.data", "public.content"], filenameExtensions: [], mimeTypes: [], localizedDescription: "Audiovisual Content"),
        UTTypeMetadata(identifier: "public.video", supertypes: ["public.movie"], filenameExtensions: [], mimeTypes: [], localizedDescription: "video"),
        UTTypeMetadata(identifier: "public.audio", supertypes: ["public.audiovisual-content"], filenameExtensions: [], mimeTypes: [], localizedDescription: "Audio"),
        UTTypeMetadata(identifier: "public.mp3", supertypes: ["public.audio"], filenameExtensions: ["mp3"], mimeTypes: ["audio/mpeg"], localizedDescription: "MP3 Audio"),
        UTTypeMetadata(identifier: "com.microsoft.waveform-audio", supertypes: ["public.audio"], filenameExtensions: ["wav"], mimeTypes: ["audio/wav"], localizedDescription: "WAV Audio"),
        UTTypeMetadata(identifier: "public.mpeg-4-audio", supertypes: ["public.audio"], filenameExtensions: ["m4a"], mimeTypes: ["audio/mp4"], localizedDescription: "MPEG-4 Audio"),

        UTTypeMetadata(identifier: "public.movie", supertypes: ["public.audiovisual-content"], filenameExtensions: [], mimeTypes: [], localizedDescription: "Movie"),
        UTTypeMetadata(identifier: "public.mpeg-4", supertypes: ["public.movie"], filenameExtensions: ["mp4"], mimeTypes: ["video/mp4"], localizedDescription: "MPEG-4 Movie"),
        UTTypeMetadata(identifier: "com.apple.quicktime-movie", supertypes: ["public.movie"], filenameExtensions: ["mov"], mimeTypes: ["video/quicktime"], localizedDescription: "QuickTime Movie"),

        UTTypeMetadata(identifier: "public.archive", supertypes: ["public.data"], filenameExtensions: [], mimeTypes: [], localizedDescription: "Archive"),
        UTTypeMetadata(identifier: "public.zip-archive", supertypes: ["public.archive"], filenameExtensions: ["zip"], mimeTypes: ["application/zip"], localizedDescription: "ZIP Archive"),
        UTTypeMetadata(identifier: "org.gnu.gnu-zip-archive", supertypes: ["public.archive"], filenameExtensions: ["gz"], mimeTypes: ["application/gzip"], localizedDescription: "GZIP Archive"),

        UTTypeMetadata(identifier: "com.apple.property-list", supertypes: ["public.data"], filenameExtensions: ["plist"], mimeTypes: ["application/x-plist"], localizedDescription: "Property List"),
        UTTypeMetadata(identifier: "public.vcard", supertypes: ["public.text"], filenameExtensions: ["vcf"], mimeTypes: ["text/vcard"], localizedDescription: "vCard"),
        UTTypeMetadata(identifier: "public.calendar-event", supertypes: ["public.item"], filenameExtensions: ["ics"], mimeTypes: ["text/calendar"], localizedDescription: "Calendar Event"),
        UTTypeMetadata(identifier: "public.source-code", supertypes: ["public.plain-text"], filenameExtensions: [], mimeTypes: [], localizedDescription: "Source Code"),
        UTTypeMetadata(identifier: "public.swift-source", supertypes: ["public.source-code"], filenameExtensions: ["swift"], mimeTypes: ["text/x-swift"], localizedDescription: "Swift Source"),
    ]

    static let byIdentifier: [String: UTTypeMetadata] = {
        var map: [String: UTTypeMetadata] = [:]
        for entry in entries {
            map[entry.identifier] = entry
        }
        return map
    }()

    static func metadata(for identifier: String) -> UTTypeMetadata? {
        byIdentifier[identifier]
    }

    static func lookup(filenameExtension ext: String, conformingTo supertype: UTType?) -> UTType? {
        for entry in entries where entry.filenameExtensions.contains(ext) {
            let candidate = UTType(exportedAs: entry.identifier)
            if let supertype {
                if candidate.conforms(to: supertype) {
                    return candidate
                }
            } else {
                return candidate
            }
        }
        return nil
    }

    static func lookup(mimeType mime: String, conformingTo supertype: UTType?) -> UTType? {
        for entry in entries where entry.mimeTypes.contains(mime) {
            let candidate = UTType(exportedAs: entry.identifier)
            if let supertype {
                if candidate.conforms(to: supertype) {
                    return candidate
                }
            } else {
                return candidate
            }
        }
        return nil
    }
}
