import CoreGraphics
import CoreText
import Foundation
internal import OpenPeachCommit

/// Clean-room wasm32-native `ExpoFontLoader` module implementing `loadAsync` and `getLoadedFonts`.
/// Calls `op_font_register` so loaded font bytes register into the host CoreText/Skia font table.
@MainActor
public final class FontModule: Module {
    /// Maps the requested font family alias to the family name returned by `op_font_register`.
    private var loadedFonts: [String: String] = [:]
    private var loadOrder: [String] = []

    public required init() {
        super.init()
    }

    public required init(appContext: AppContext) {
        super.init(appContext: appContext)
    }

    public override func definition() -> ModuleDefinition {
        ModuleDefinition {
            Name("ExpoFontLoader")

            Function("getLoadedFonts") { () -> [String] in
                self.getLoadedFonts()
            }

            AsyncFunction("loadAsync") { (fontFamilyAlias: String, source: Any) async throws -> String in
                try await self.loadAsync(fontFamilyAlias: fontFamilyAlias, source: source)
            }

            OnDestroy {
                self.loadedFonts.removeAll()
                self.loadOrder.removeAll()
            }
        }
    }

    /// Returns the list of loaded font family aliases in load order.
    public func getLoadedFonts() -> [String] {
        loadOrder
    }

    /// Returns the registered CoreText/Skia family name for a previously loaded alias.
    public func resolvedFamily(for alias: String) -> String? {
        loadedFonts[alias]
    }

    /// Constructs a `CoreText.CTFont` for a loaded font alias, or `nil` if not loaded.
    public func makeCTFont(for alias: String, size: CGFloat) -> CTFont? {
        guard let registeredFamily = loadedFonts[alias] else { return nil }
        return CTFontCreateWithName(registeredFamily, size, nil)
    }

    /// Loads font bytes (provided as `Data`, `[UInt8]`, or a file path / `file://` URI string)
    /// and registers them with the engine via `op_font_register`.
    @discardableResult
    public func loadAsync(fontFamilyAlias: String, source: Any) async throws -> String {
        guard !fontFamilyAlias.isEmpty else {
            throw ExpoModuleError(
                code: "ERR_FONT_INVALID_ALIAS",
                message: "Font family alias must not be empty"
            )
        }

        let bytes: [UInt8]
        if let rawBytes = source as? [UInt8] {
            bytes = rawBytes
        } else if let data = source as? Data {
            bytes = Array(data)
        } else if let uriString = source as? String {
            bytes = try Self._readFontBytes(from: uriString)
        } else {
            throw ExpoModuleError(
                code: "ERR_FONT_INVALID_SOURCE",
                message: "Unsupported font source type: \(type(of: source))"
            )
        }

        return try await loadAsync(fontFamilyAlias: fontFamilyAlias, fontBytes: bytes)
    }

    /// Registers raw font bytes via `op_font_register` and records the alias -> family mapping.
    @discardableResult
    public func loadAsync(fontFamilyAlias: String, fontData: Data) async throws -> String {
        try await loadAsync(fontFamilyAlias: fontFamilyAlias, fontBytes: Array(fontData))
    }

    /// Registers raw font bytes via `op_font_register` and records the alias -> family mapping.
    @discardableResult
    public func loadAsync(fontFamilyAlias: String, fontBytes: [UInt8]) async throws -> String {
        guard !fontFamilyAlias.isEmpty else {
            throw ExpoModuleError(
                code: "ERR_FONT_INVALID_ALIAS",
                message: "Font family alias must not be empty"
            )
        }
        guard !fontBytes.isEmpty else {
            throw ExpoModuleError(
                code: "ERR_FONT_EMPTY_DATA",
                message: "Font data for '\(fontFamilyAlias)' must not be empty"
            )
        }

        let registeredFamily = try Self._registerFontBytes(fontBytes, alias: fontFamilyAlias)

        if loadedFonts[fontFamilyAlias] == nil {
            loadOrder.append(fontFamilyAlias)
        }
        loadedFonts[fontFamilyAlias] = registeredFamily
        return registeredFamily
    }

    // MARK: - op_font_register Bridge

    private static func _registerFontBytes(_ bytes: [UInt8], alias: String) throws -> String {
        var capacity = 256
        while capacity <= 4096 {
            var familyBuffer = [UInt8](repeating: 0, count: capacity)
            let status: Int32 = bytes.withUnsafeBufferPointer { dataPtr in
                familyBuffer.withUnsafeMutableBufferPointer { outPtr in
                    guard let base = dataPtr.baseAddress, let outBase = outPtr.baseAddress else {
                        return Int32(OP_STATUS_INVALID)
                    }
                    return op_font_register(
                        base,
                        UInt32(dataPtr.count),
                        outBase,
                        UInt32(outPtr.count)
                    )
                }
            }

            if status == Int32(OP_STATUS_BUFFER_TOO_SMALL) {
                capacity *= 2
                continue
            }

            if status < 0 {
                throw ExpoModuleError(
                    code: "ERR_FONT_REGISTER_FAILED",
                    message: "op_font_register failed for '\(alias)' with status \(status)"
                )
            }

            if status == 0 {
                return alias
            }

            let count = min(Int(status), familyBuffer.count)
            let family = String(decoding: familyBuffer[0..<count], as: UTF8.self)
            return family.isEmpty ? alias : family
        }

        throw ExpoModuleError(
            code: "ERR_FONT_REGISTER_FAILED",
            message: "op_font_register family name exceeded maximum buffer size for '\(alias)'"
        )
    }

    private static func _readFontBytes(from uriString: String) throws -> [UInt8] {
        let path: String
        if uriString.hasPrefix("file://") {
            path = String(uriString.dropFirst("file://".count))
        } else {
            path = uriString
        }
        guard !path.isEmpty else {
            throw ExpoModuleError(
                code: "ERR_FONT_INVALID_URI",
                message: "Font file URI must not be empty"
            )
        }
        do {
            let data = try Data(contentsOf: URL(fileURLWithPath: path))
            return Array(data)
        } catch {
            throw ExpoModuleError(
                code: "ERR_FONT_LOAD_FILE",
                message: "Failed to read font file '\(path)': \(error)"
            )
        }
    }
}
