@_exported import CoreTransferable
import OpenPeachFoundation
import SwiftUI
import UIKit
import UniformTypeIdentifiers
#if os(WASI)
import WASILibc
#endif

// MARK: - PHPickerFilter

public struct PHPickerFilter: Equatable, Hashable, Sendable {
    public let rawKind: String

    private init(rawKind: String) {
        self.rawKind = rawKind
    }

    public static let images = PHPickerFilter(rawKind: "images")
    public static let videos = PHPickerFilter(rawKind: "videos")
    public static let livePhotos = PHPickerFilter(rawKind: "livePhotos")
    public static let screenshots = PHPickerFilter(rawKind: "screenshots")
    public static let panoramas = PHPickerFilter(rawKind: "panoramas")
    public static let bursts = PHPickerFilter(rawKind: "bursts")
    public static let cinematicVideos = PHPickerFilter(rawKind: "cinematicVideos")
    public static let slomoVideos = PHPickerFilter(rawKind: "slomoVideos")
    public static let depthEffectPhotos = PHPickerFilter(rawKind: "depthEffectPhotos")

    public static func any(of subfilters: [PHPickerFilter]) -> PHPickerFilter {
        let joined = subfilters.map(\.rawKind).joined(separator: ",")
        return PHPickerFilter(rawKind: joined.isEmpty ? "images" : "any(\(joined))")
    }

    public static func not(_ subfilter: PHPickerFilter) -> PHPickerFilter {
        PHPickerFilter(rawKind: "not(\(subfilter.rawKind))")
    }
}

// MARK: - PhotosPickerItem

public struct PhotosPickerItem: Equatable, Hashable, Sendable, Identifiable {
    public let itemIdentifier: String?
    public let uri: String?
    public let fileName: String?
    public let mimeType: String
    public let width: Int
    public let height: Int
    /// The item's own type first, then the types it conforms to that were named.
    public let supportedContentTypes: [UTType]
    private let rawBytes: Data?

    public var id: String {
        itemIdentifier ?? uri ?? fileName ?? "openpeach-photo-item"
    }

    public init(
        itemIdentifier: String? = nil,
        uri: String? = nil,
        fileName: String? = nil,
        mimeType: String = "image/png",
        width: Int = 0,
        height: Int = 0,
        data: Data? = nil,
        supportedContentTypes: [String]? = nil
    ) {
        self.itemIdentifier = itemIdentifier
        self.uri = uri
        self.fileName = fileName
        self.mimeType = mimeType
        self.width = width
        self.height = height
        self.rawBytes = data
        if let supportedContentTypes {
            self.supportedContentTypes = supportedContentTypes.compactMap { UTType($0) }
        } else {
            self.supportedContentTypes = UTType(mimeType: mimeType).map { [$0] } ?? [mimeType.hasPrefix("video/") ? .movie : .image]
        }
    }

    public func loadTransferableDataSync() -> Data? {
        rawBytes
    }

    public func loadTransferable<T>(type: T.Type) async throws -> T? {
        if T.self == Data.self {
            return rawBytes as? T
        }
        if T.self == String.self {
            return (uri ?? fileName) as? T
        }
        guard let type = T.self as? any Transferable.Type, let rawBytes else { return nil }
        return try await read(type, rawBytes) as? T
    }

    private func read<Item: Transferable>(_ type: Item.Type, _ data: Data) async throws -> Item? {
        try await Item._read(data, types: supportedContentTypes, fileName: fileName)
    }
}

// MARK: - WASI openpeach_host.media_pick Bridge

public struct PhotosPickerHostResponse: Sendable {
    public let canceled: Bool
    public let items: [PhotosPickerItem]

    public init(canceled: Bool, items: [PhotosPickerItem]) {
        self.canceled = canceled
        self.items = items
    }
}

public enum PhotosPickerHostBridge {
    public nonisolated(unsafe) static var nativePickHandler: ((PHPickerFilter?, Int?) -> PhotosPickerHostResponse)? = nil

    public static func pick(
        matching filter: PHPickerFilter? = nil,
        maxSelectionCount: Int? = 1
    ) -> PhotosPickerHostResponse {
        #if os(WASI)
        let payload: [String: Any] = [
            "op": "pick",
            "matching": filter?.rawKind ?? "images",
            "maxSelectionCount": maxSelectionCount ?? 1,
        ]
        guard let reqData = try? JSONSerialization.data(withJSONObject: payload, options: []) else {
            return PhotosPickerHostResponse(canceled: true, items: [])
        }
        let hostPath = "/.openpeach_host/media_pick"
        let fd = hostPath.withCString { cPath in
            WASILibc.open(cPath, WASILibc.O_RDWR)
        }
        guard fd >= 0 else {
            return PhotosPickerHostResponse(canceled: true, items: [])
        }
        defer { _ = WASILibc.close(fd) }

        let wroteAll: Bool = reqData.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return false }
            var total = 0
            while total < reqData.count {
                let n = WASILibc.write(fd, base.advanced(by: total), reqData.count - total)
                if n <= 0 { return false }
                total += n
            }
            return true
        }
        guard wroteAll else {
            return PhotosPickerHostResponse(canceled: true, items: [])
        }

        var responseBytes = Data()
        var chunk = [UInt8](repeating: 0, count: 16384)
        while true {
            let n = chunk.withUnsafeMutableBytes { buf in
                WASILibc.read(fd, buf.baseAddress, buf.count)
            }
            if n <= 0 { break }
            responseBytes.append(contentsOf: chunk[0..<n])
        }
        guard !responseBytes.isEmpty,
              let json = try? JSONSerialization.jsonObject(with: responseBytes) as? [String: Any] else {
            return PhotosPickerHostResponse(canceled: true, items: [])
        }
        return parseHostResponse(json)
        #else
        if let handler = nativePickHandler {
            return handler(filter, maxSelectionCount)
        }
        return PhotosPickerHostResponse(canceled: true, items: [])
        #endif
    }

    private static func parseHostResponse(_ json: [String: Any]) -> PhotosPickerHostResponse {
        let canceled = (json["canceled"] as? Bool) ?? false
        if canceled {
            return PhotosPickerHostResponse(canceled: true, items: [])
        }
        guard let rawAssets = json["assets"] as? [[String: Any]], !rawAssets.isEmpty else {
            return PhotosPickerHostResponse(canceled: true, items: [])
        }
        var items: [PhotosPickerItem] = []
        for (idx, asset) in rawAssets.enumerated() {
            let uri = asset["uri"] as? String
            let fileName = asset["fileName"] as? String
            let mimeType = (asset["mimeType"] as? String) ?? "image/png"
            let width = (asset["width"] as? Int) ?? Int((asset["width"] as? Double) ?? 0)
            let height = (asset["height"] as? Int) ?? Int((asset["height"] as? Double) ?? 0)
            let itemId = (asset["id"] as? String) ?? fileName ?? "mock-photo-\(idx)"

            var decodedData: Data? = nil
            if let b64 = asset["base64"] as? String, !b64.isEmpty {
                let clean = b64.contains(",") ? String(b64.split(separator: ",", maxSplits: 1).last ?? "") : b64
                decodedData = Data(base64Encoded: clean)
            } else if let uri, uri.hasPrefix("data:"), let commaIdx = uri.firstIndex(of: ",") {
                let b64Part = String(uri[uri.index(after: commaIdx)...])
                decodedData = Data(base64Encoded: b64Part)
            }

            items.append(
                PhotosPickerItem(
                    itemIdentifier: itemId,
                    uri: uri,
                    fileName: fileName,
                    mimeType: mimeType,
                    width: width,
                    height: height,
                    data: decodedData
                )
            )
        }
        return PhotosPickerHostResponse(canceled: items.isEmpty, items: items)
    }
}

// MARK: - PhotosPicker View (SwiftUI hosted on UIKit)

public struct PhotosPicker<LabelView: View>: View {
    private let singleSelection: Binding<PhotosPickerItem?>?
    private let multiSelection: Binding<[PhotosPickerItem]>?
    private let maxSelectionCount: Int?
    private let matching: PHPickerFilter?
    private let label: LabelView

    public init(
        selection: Binding<PhotosPickerItem?>,
        matching filter: PHPickerFilter? = nil,
        @ViewBuilder label: () -> LabelView
    ) {
        self.singleSelection = selection
        self.multiSelection = nil
        self.maxSelectionCount = 1
        self.matching = filter
        self.label = label()
    }

    public init(
        _ titleKey: String,
        selection: Binding<PhotosPickerItem?>,
        matching filter: PHPickerFilter? = nil
    ) where LabelView == Text {
        self.singleSelection = selection
        self.multiSelection = nil
        self.maxSelectionCount = 1
        self.matching = filter
        self.label = Text(titleKey)
    }

    public init(
        selection: Binding<[PhotosPickerItem]>,
        maxSelectionCount: Int? = nil,
        matching filter: PHPickerFilter? = nil,
        @ViewBuilder label: () -> LabelView
    ) {
        self.singleSelection = nil
        self.multiSelection = selection
        self.maxSelectionCount = maxSelectionCount
        self.matching = filter
        self.label = label()
    }

    public init(
        _ titleKey: String,
        selection: Binding<[PhotosPickerItem]>,
        maxSelectionCount: Int? = nil,
        matching filter: PHPickerFilter? = nil
    ) where LabelView == Text {
        self.singleSelection = nil
        self.multiSelection = selection
        self.maxSelectionCount = maxSelectionCount
        self.matching = filter
        self.label = Text(titleKey)
    }

    public var body: some View {
        let single = singleSelection
        let multi = multiSelection
        let filter = matching
        let maxCount = maxSelectionCount

        Button {
            let response = PhotosPickerHostBridge.pick(matching: filter, maxSelectionCount: maxCount)
            if let single {
                single.wrappedValue = (response.canceled || response.items.isEmpty) ? nil : response.items.first
            } else if let multi {
                multi.wrappedValue = response.canceled ? [] : response.items
            }
        } label: {
            label
        }
    }
}

// MARK: - View modifiers

public struct PhotosPickerSelectionBehavior: Hashable, Sendable {
    let isOrdered: Bool
    public static let `default` = PhotosPickerSelectionBehavior(isOrdered: false)
    public static let ordered = PhotosPickerSelectionBehavior(isOrdered: true)
}

private struct PhotosPickerPresenter: ViewModifier {
    @Binding var isPresented: Bool
    let limit: Int?
    let filter: PHPickerFilter?
    let picked: ([PhotosPickerItem]) -> Void

    func body(content: Content) -> some View {
        content.onChange(of: isPresented) { _, shows in
            guard shows else { return }
            let answer = PhotosPickerHostBridge.pick(matching: filter, maxSelectionCount: limit)
            isPresented = false
            if !answer.canceled { picked(answer.items) }
        }
    }
}

public extension View {
    /// Opens the host's picker. Cancelling leaves the selection as it was.
    func photosPicker(
        isPresented: Binding<Bool>, selection: Binding<[PhotosPickerItem]>, maxSelectionCount: Int? = nil,
        selectionBehavior: PhotosPickerSelectionBehavior = .default, matching filter: PHPickerFilter? = nil
    ) -> some View {
        modifier(PhotosPickerPresenter(isPresented: isPresented, limit: maxSelectionCount, filter: filter) { selection.wrappedValue = $0 })
    }

    func photosPicker(
        isPresented: Binding<Bool>, selection: Binding<PhotosPickerItem?>, matching filter: PHPickerFilter? = nil
    ) -> some View {
        modifier(PhotosPickerPresenter(isPresented: isPresented, limit: 1, filter: filter) { selection.wrappedValue = $0.first })
    }
}
