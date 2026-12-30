import Foundation
import UniformTypeIdentifiers

/// A type that can be carried between apps, or out of a picker, as data or a file.
public protocol Transferable: Sendable {
    associatedtype Representation: TransferRepresentation
    @TransferRepresentationBuilder<Self>
    static var transferRepresentation: Representation { get }
}

public protocol TransferRepresentation<Item>: Sendable {
    associatedtype Item: Transferable
    /// The ways this representation reads or writes an item, best first.
    var _ways: [_TransferWay<Item>] { get }
}

public struct _TransferWay<Item: Transferable>: Sendable {
    public let type: UTType
    public var exporting: (@Sendable (Item) async throws -> Data)?
    public var importing: (@Sendable (_ data: Data, _ fileName: String?) async throws -> Item)?
}

@resultBuilder
public struct TransferRepresentationBuilder<Item: Transferable> {
    public static func buildExpression<R: TransferRepresentation>(_ content: R) -> R where R.Item == Item { content }
    public static func buildPartialBlock<R: TransferRepresentation>(first: R) -> R where R.Item == Item { first }
    public static func buildPartialBlock<A: TransferRepresentation, B: TransferRepresentation>(
        accumulated: A, next: B
    ) -> TupleTransferRepresentation<Item, (A, B)> where A.Item == Item, B.Item == Item {
        TupleTransferRepresentation(ways: accumulated._ways + next._ways)
    }
}

public struct TupleTransferRepresentation<Item: Transferable, Value>: TransferRepresentation {
    let ways: [_TransferWay<Item>]
    public var _ways: [_TransferWay<Item>] { ways }
}

public struct DataRepresentation<Item: Transferable>: TransferRepresentation {
    public let _ways: [_TransferWay<Item>]

    public init(
        contentType: UTType, exporting: @escaping @Sendable (Item) async throws -> Data,
        importing: @escaping @Sendable (Data) async throws -> Item
    ) {
        _ways = [_TransferWay(type: contentType, exporting: exporting, importing: { data, _ in try await importing(data) })]
    }
    public init(exportedContentType: UTType, exporting: @escaping @Sendable (Item) async throws -> Data) {
        _ways = [_TransferWay(type: exportedContentType, exporting: exporting)]
    }
    public init(importedContentType: UTType, importing: @escaping @Sendable (Data) async throws -> Item) {
        _ways = [_TransferWay(type: importedContentType, importing: { data, _ in try await importing(data) })]
    }
}

public struct SentTransferredFile: Sendable {
    public let file: URL
    public let allowAccessingOriginalFile: Bool
    public init(_ file: URL, allowAccessingOriginalFile: Bool = false) {
        (self.file, self.allowAccessingOriginalFile) = (file, allowAccessingOriginalFile)
    }
}

public struct ReceivedTransferredFile: Sendable {
    public let file: URL
    public let isOriginalFile: Bool
}

public struct FileRepresentation<Item: Transferable>: TransferRepresentation {
    public let _ways: [_TransferWay<Item>]

    public init(
        contentType: UTType, shouldAttemptToOpenInPlace: Bool = false,
        exporting: @escaping @Sendable (Item) async throws -> SentTransferredFile,
        importing: @escaping @Sendable (ReceivedTransferredFile) async throws -> Item
    ) {
        _ways = [_TransferWay(type: contentType, exporting: Self.read(exporting), importing: Self.receive(contentType, importing))]
    }
    public init(
        exportedContentType: UTType, shouldAllowToOpenInPlace: Bool = false,
        exporting: @escaping @Sendable (Item) async throws -> SentTransferredFile
    ) {
        _ways = [_TransferWay(type: exportedContentType, exporting: Self.read(exporting))]
    }
    public init(
        importedContentType: UTType, shouldAttemptToOpenInPlace: Bool = false,
        importing: @escaping @Sendable (ReceivedTransferredFile) async throws -> Item
    ) {
        _ways = [_TransferWay(type: importedContentType, importing: Self.receive(importedContentType, importing))]
    }

    private static func read(
        _ exporting: @escaping @Sendable (Item) async throws -> SentTransferredFile
    ) -> @Sendable (Item) async throws -> Data {
        { try Data(contentsOf: try await exporting($0).file) }
    }

    /// The file is there for the length of the call, as Apple's is.
    private static func receive(
        _ type: UTType, _ importing: @escaping @Sendable (ReceivedTransferredFile) async throws -> Item
    ) -> @Sendable (Data, String?) async throws -> Item {
        { data, name in
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: folder) }
            let ending = type.preferredFilenameExtension.map { "." + $0 } ?? ""
            let file = folder.appendingPathComponent(name.map { ($0 as NSString).lastPathComponent } ?? "file" + ending)
            try data.write(to: file)
            return try await importing(ReceivedTransferredFile(file: file, isOriginalFile: false))
        }
    }
}

public struct CodableRepresentation<Item: Transferable & Codable>: TransferRepresentation {
    public let _ways: [_TransferWay<Item>]
    public init(contentType: UTType) {
        _ways = [_TransferWay(type: contentType, exporting: { try JSONEncoder().encode($0) }, importing: { data, _ in
            try JSONDecoder().decode(Item.self, from: data)
        })]
    }
}

public struct ProxyRepresentation<Item: Transferable, Other: Transferable>: TransferRepresentation {
    public let _ways: [_TransferWay<Item>]

    public init(
        exporting: @escaping @Sendable (Item) async throws -> Other, importing: @escaping @Sendable (Other) async throws -> Item
    ) { _ways = Self.ways(exporting, importing) }
    public init(exporting: @escaping @Sendable (Item) async throws -> Other) { _ways = Self.ways(exporting, nil) }
    public init(importing: @escaping @Sendable (Other) async throws -> Item) { _ways = Self.ways(nil, importing) }

    private static func ways(
        _ exporting: (@Sendable (Item) async throws -> Other)?, _ importing: (@Sendable (Other) async throws -> Item)?
    ) -> [_TransferWay<Item>] {
        // The builder on `transferRepresentation` lets in only representations of the type itself.
        (Other.transferRepresentation._ways as! [_TransferWay<Other>]).map { way in
            var mine = _TransferWay<Item>(type: way.type)
            if let exporting, let write = way.exporting { mine.exporting = { try await write(try await exporting($0)) } }
            if let importing, let read = way.importing { mine.importing = { try await importing(try await read($0, $1)) } }
            return mine
        }
    }
}

public extension Transferable {
    /// Reads an item from data of one of these types; nil when none of the item's representations fits.
    static func _read(_ data: Data, types: [UTType], fileName: String?) async throws -> Self? {
        func way<R: TransferRepresentation>(_ representation: R) -> _TransferWay<Self>? where R.Item == Self {
            representation._ways.first { way in way.importing != nil && types.contains { $0.conforms(to: way.type) } }
        }
        return try await (transferRepresentation as? any TransferRepresentation<Self>).flatMap { way($0) }?.importing?(data, fileName)
    }
}

extension Data: Transferable {
    public static var transferRepresentation: DataRepresentation<Data> {
        DataRepresentation<Data>(contentType: .item, exporting: { $0 }, importing: { $0 })
    }
}

extension String: Transferable {
    public static var transferRepresentation: DataRepresentation<String> {
        DataRepresentation<String>(contentType: .utf8PlainText, exporting: { Data($0.utf8) }, importing: {
            guard let text = String(data: $0, encoding: .utf8) else { throw CocoaError(.fileReadInapplicableStringEncoding) }
            return text
        })
    }
}
