import Foundation

public struct USDPrim: Equatable, Sendable {
    public let typeName: String
    public let name: String
    public init(typeName: String, name: String) { self.typeName = typeName; self.name = name }
}

public final class USDStage: @unchecked Sendable {
    public let prims: [USDPrim]
    public init(prims: [USDPrim]) { self.prims = prims }

    /// Parses ASCII `.usda` prim declarations (`def Mesh "Cube"`, `def Xform "Root"`).
    public static func parseUSDA(_ usdaText: String) -> USDStage {
        var found: [USDPrim] = []
        for raw in usdaText.components(separatedBy: .newlines) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("def ") {
                let parts = line.split(separator: " ")
                if parts.count >= 3 {
                    let typeName = String(parts[1])
                    let rawName = String(parts[2]).trimmingCharacters(in: CharacterSet(charactersIn: "\"{"))
                    if !rawName.isEmpty {
                        found.append(USDPrim(typeName: typeName, name: rawName))
                    }
                }
            }
        }
        return USDStage(prims: found)
    }
}
