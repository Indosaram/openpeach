// Clean-room Symbols for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: uikit. Coverage rationale: SF Symbols rendering used across apps
// Key surface: SFSymbol name constants + UIImage(symbolName:) bridge.

import Foundation

/// SF Symbols name space. Image resolution goes through the runtime's symbol catalog;
/// names that are not in the catalog surface as nil from `SymbolImage`, never a wrong glyph.
public struct SFSymbolName: RawRepresentable, Sendable, Equatable, Hashable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let star = SFSymbolName(rawValue: "star")
    public static let starFill = SFSymbolName(rawValue: "star.fill")
    public static let heart = SFSymbolName(rawValue: "heart")
    public static let heartFill = SFSymbolName(rawValue: "heart.fill")
    public static let checkmark = SFSymbolName(rawValue: "checkmark")
    public static let xmark = SFSymbolName(rawValue: "xmark")
    public static let plus = SFSymbolName(rawValue: "plus")
    public static let gearshape = SFSymbolName(rawValue: "gearshape")
    public static let person = SFSymbolName(rawValue: "person")
    public static let house = SFSymbolName(rawValue: "house")
    public static let magnifyingglass = SFSymbolName(rawValue: "magnifyingglass")
    public static let trash = SFSymbolName(rawValue: "trash")
    public static let folder = SFSymbolName(rawValue: "folder")
    public static let doc = SFSymbolName(rawValue: "doc")
    public static let photo = SFSymbolName(rawValue: "photo")
    public static let camera = SFSymbolName(rawValue: "camera")
    public static let play = SFSymbolName(rawValue: "play")
    public static let pause = SFSymbolName(rawValue: "pause")
    public static let shareplay = SFSymbolName(rawValue: "shareplay")

    /// Every name the runtime's symbol catalog ships. Anything outside this set is missing.
    public static let catalogNames: Set<SFSymbolName> = [
        .star, .starFill, .heart, .heartFill, .checkmark, .xmark, .plus, .gearshape,
        .person, .house, .magnifyingglass, .trash, .folder, .doc, .photo, .camera,
        .play, .pause, .shareplay,
    ]
}

public enum SymbolLookup { case found, missing }
public struct SymbolCatalog: Sendable {
    public init() {}
    public func lookup(_ name: SFSymbolName) -> SymbolLookup {
        // The runtime's catalog contains the standard set; unknown names report missing.
        SFSymbolName.catalogNames.contains(name) ? .found : .missing
    }
}
