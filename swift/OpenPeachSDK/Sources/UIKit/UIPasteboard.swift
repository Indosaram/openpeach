import Foundation
import OpenPeachFoundation
import UniformTypeIdentifiers

/// Holds what the app copies. The browser lets a page read the system clipboard only after the person
/// allows it, so text copied elsewhere does not show up here.
public final class UIPasteboard: NSObject, @unchecked Sendable {
    public static let changedNotification = Notification.Name("UIPasteboardChangedNotification")
    public static let general = UIPasteboard()
    /// One of the app's own, which other code does not see.
    public static func withUniqueName() -> UIPasteboard { UIPasteboard() }

    public private(set) var changeCount = 0
    public var items: [[String: Any]] = [] {
        didSet {
            changeCount += 1
            NotificationCenter.default.post(name: Self.changedNotification, object: self)
        }
    }

    private static let text = UTType.utf8PlainText.identifier
    private static let address = UTType.url.identifier
    private static let imageTypes = [UTType.png, .jpeg, .heic, .gif, .webP, .image].map(\.identifier)

    public var strings: [String]? {
        get {
            let all = items.compactMap { item -> String? in
                for type in [Self.text, UTType.plainText.identifier, UTType.text.identifier] {
                    if let string = item[type] as? String { return string }
                    if let data = item[type] as? Data { return String(data: data, encoding: .utf8) }
                }
                return (item[Self.address] as? URL)?.absoluteString
            }
            return all.isEmpty ? nil : all
        }
        set { items = (newValue ?? []).map { [Self.text: $0] } }
    }
    public var string: String? {
        get { strings?.first }
        set { strings = newValue.map { [$0] } }
    }

    public var urls: [URL]? {
        get {
            let all = items.compactMap { $0[Self.address] as? URL }
            return all.isEmpty ? nil : all
        }
        set { items = (newValue ?? []).map { [Self.address: $0] } }
    }
    public var url: URL? {
        get { urls?.first }
        set { urls = newValue.map { [$0] } }
    }

    public var images: [UIImage]? {
        get {
            let all = items.compactMap { item -> UIImage? in
                for type in Self.imageTypes {
                    if let image = item[type] as? UIImage { return image }
                    if let image = (item[type] as? Data).flatMap({ UIImage(data: $0) }) { return image }
                }
                return nil
            }
            return all.isEmpty ? nil : all
        }
        set { items = (newValue ?? []).map { [UTType.image.identifier: $0] } }
    }
    public var image: UIImage? {
        get { images?.first }
        set { images = newValue.map { [$0] } }
    }

    public var hasStrings: Bool { strings != nil }
    public var hasURLs: Bool { urls != nil }
    public var hasImages: Bool { items.contains { item in Self.imageTypes.contains { item[$0] != nil } } }
    public var numberOfItems: Int { items.count }

    public var types: [String] { items.first.map { Array($0.keys) } ?? [] }
    public func contains(pasteboardTypes: [String]) -> Bool { !Set(types).isDisjoint(with: pasteboardTypes) }

    public func setData(_ data: Data, forPasteboardType pasteboardType: String) { items = [[pasteboardType: data]] }
    public func data(forPasteboardType pasteboardType: String) -> Data? {
        let value = items.first?[pasteboardType]
        return value as? Data ?? (value as? String).map { Data($0.utf8) }
    }
    public func setValue(_ value: Any, forPasteboardType pasteboardType: String) { items = [[pasteboardType: value]] }
    public func value(forPasteboardType pasteboardType: String) -> Any? { items.first?[pasteboardType] }
    public func setItems(_ items: [[String: Any]]) { self.items = items }
    public func addItems(_ items: [[String: Any]]) { self.items += items }
}
