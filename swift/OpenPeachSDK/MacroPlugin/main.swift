import Foundation
#if os(Windows)
import CRT
#endif

/// Clean-room Swift compiler macro plugin executable for OpenPeach.
/// Implements Swift's length-prefixed JSON macro plugin protocol (protocolVersion 1) for:
///   - `OpenPeachPreviewMacros.PreviewMacro` (`#Preview`)
///   - `OpenPeachSwiftDataMacros.ModelMacro` (`@Model` attached member + extension macro)
///   - `OpenPeachSwiftDataMacros.AttributeMacro` (`@Attribute` attached peer macro)
///   - `OpenPeachSwiftDataMacros.RelationshipMacro` (`@Relationship` attached peer macro)
///   - `OpenPeachSwiftDataMacros.TransientMacro` (`@Transient` attached peer macro)
///   - `OpenPeachSwiftDataMacros.PredicateMacro` (`#Predicate` freestanding expression macro)

#if os(Windows)
private func configureBinaryStdio() {
    _ = _setmode(_fileno(stdin), _O_BINARY)
    _ = _setmode(_fileno(stdout), _O_BINARY)
}
#else
private func configureBinaryStdio() {}
#endif

private func readExact(_ count: Int) -> Data? {
    var buffer = Data()
    buffer.reserveCapacity(count)
    while buffer.count < count {
        let chunk = FileHandle.standardInput.readData(ofLength: count - buffer.count)
        if chunk.isEmpty {
            return nil
        }
        buffer.append(chunk)
    }
    return buffer
}

private func writeMessage(_ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []) else {
        return
    }
    var length = UInt64(data.count).littleEndian
    let header = Data(bytes: &length, count: MemoryLayout<UInt64>.size)
    FileHandle.standardOutput.write(header)
    FileHandle.standardOutput.write(data)
}

private struct ParsedModelProperty {
    let name: String
    let typeName: String
    let hasDefault: Bool
}

private struct ParsedModelDecl {
    let typeName: String
    let isFinal: Bool
    let hasExplicitInit: Bool
    let properties: [ParsedModelProperty]
}

private func stripSwiftComments(_ source: String) -> String {
    var out = ""
    out.reserveCapacity(source.count)
    let chars = Array(source)
    let n = chars.count
    var i = 0
    var inString = false
    var blockDepth = 0

    while i < n {
        let ch = chars[i]
        let next: Character = i + 1 < n ? chars[i + 1] : "\0"

        if blockDepth > 0 {
            if ch == "/" && next == "*" {
                blockDepth += 1
                i += 2
            } else if ch == "*" && next == "/" {
                blockDepth -= 1
                i += 2
            } else {
                if ch == "\n" { out.append("\n") }
                i += 1
            }
            continue
        }

        if inString {
            out.append(ch)
            if ch == "\\" && i + 1 < n {
                out.append(chars[i + 1])
                i += 2
                continue
            }
            if ch == "\"" {
                inString = false
            }
            i += 1
            continue
        }

        if ch == "\"" {
            inString = true
            out.append(ch)
            i += 1
            continue
        }

        if ch == "/" && next == "/" {
            i += 2
            while i < n && chars[i] != "\n" {
                i += 1
            }
            continue
        }

        if ch == "/" && next == "*" {
            blockDepth = 1
            i += 2
            continue
        }

        out.append(ch)
        i += 1
    }
    return out
}

private func escapeSwiftStringLiteral(_ raw: String) -> String {
    var out = ""
    out.reserveCapacity(raw.count + 8)
    for ch in raw {
        switch ch {
        case "\\": out.append("\\\\")
        case "\"": out.append("\\\"")
        case "\n": out.append("\\n")
        case "\r": out.append("\\r")
        case "\t": out.append("\\t")
        default: out.append(ch)
        }
    }
    return out
}

private func inferTypeFromInitializer(_ expr: String) -> String {
    let trimmed = expr.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.hasPrefix("\"") { return "String" }
    if trimmed == "true" || trimmed == "false" { return "Bool" }
    if Int(trimmed) != nil { return "Int" }
    if Double(trimmed) != nil { return "Double" }
    if trimmed.hasPrefix("Date(") { return "Date" }
    if trimmed.hasPrefix("UUID(") { return "UUID" }
    if trimmed.hasPrefix("Data(") { return "Data" }
    return "String"
}

private func parseModelDeclaration(_ rawSource: String, fallbackTypeName: String?) -> ParsedModelDecl {
    let cleaned = stripSwiftComments(rawSource)

    // Extract class header before first '{'
    let firstBraceIdx = cleaned.firstIndex(of: "{")
    let header = firstBraceIdx.map { String(cleaned[..<$0]) } ?? cleaned

    let isFinal = header.range(of: #"\bfinal\b"#, options: .regularExpression) != nil
    var typeName = fallbackTypeName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "Model"
    if let classMatch = header.range(of: #"\bclass\s+([A-Za-z_][A-Za-z0-9_]*)"#, options: .regularExpression) {
        let matched = String(header[classMatch])
        let parts = matched.split(whereSeparator: { $0.isWhitespace })
        if parts.count >= 2 {
            typeName = String(parts[1])
        }
    }

    guard let openBrace = firstBraceIdx else {
        return ParsedModelDecl(typeName: typeName, isFinal: isFinal, hasExplicitInit: false, properties: [])
    }

    // Collect top-level statements inside the class body (brace depth == 1)
    var topLevelLines: [String] = []
    var currentLine = ""
    var depth = 0
    var inString = false
    var escaped = false

    for ch in cleaned[openBrace...] {
        if inString {
            if depth == 1 { currentLine.append(ch) }
            if escaped {
                escaped = false
            } else if ch == "\\" {
                escaped = true
            } else if ch == "\"" {
                inString = false
            }
            continue
        }

        if ch == "\"" {
            inString = true
            if depth == 1 { currentLine.append(ch) }
            continue
        }

        if ch == "{" {
            if depth == 1 {
                currentLine.append("{")
                topLevelLines.append(currentLine)
                currentLine = ""
            }
            depth += 1
            continue
        }

        if ch == "}" {
            depth -= 1
            if depth <= 0 { break }
            continue
        }

        if depth == 1 {
            if ch == "\n" || ch == ";" {
                let trimmed = currentLine.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    topLevelLines.append(trimmed)
                }
                currentLine = ""
            } else {
                currentLine.append(ch)
            }
        }
    }
    let trailing = currentLine.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trailing.isEmpty {
        topLevelLines.append(trailing)
    }

    var hasExplicitInit = false
    var properties: [ParsedModelProperty] = []
    var seenNames = Set<String>()

    for rawLine in topLevelLines {
        let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
        if line.isEmpty { continue }

        if line.range(of: #"\binit\s*(\(|<)"#, options: .regularExpression) != nil {
            hasExplicitInit = true
            continue
        }

        // Skip static/class/func/typealias/enum/struct/class nested decls
        if line.range(of: #"\b(static|class|func|typealias|enum|struct|associatedtype)\b"#, options: .regularExpression) != nil {
            continue
        }

        // Match stored `var <name>[: <Type>][= <default>]`
        guard let varRange = line.range(of: #"\bvar\s+([A-Za-z_][A-Za-z0-9_]*)"#, options: .regularExpression) else {
            continue
        }

        let afterVar = String(line[varRange.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
        let varPrefix = String(line[varRange])
        let varTokens = varPrefix.split(whereSeparator: { $0.isWhitespace })
        guard varTokens.count >= 2 else { continue }
        let propName = String(varTokens[1])

        // Skip reserved SwiftData synthesized properties if user redeclared them
        if propName == "persistentModelID" || propName == "modelContext" || propName == "schemaMetadata" {
            continue
        }
        if seenNames.contains(propName) { continue }

        // If `{` appears without `=` before it, this is a computed property (skip it)
        if let bracePos = afterVar.firstIndex(of: "{") {
            let beforeBrace = String(afterVar[..<bracePos])
            if !beforeBrace.contains("=") {
                // Computed property (e.g. `var label: String { ... }`)
                continue
            }
        }

        var propType: String? = nil
        var hasDefault = false

        if afterVar.hasPrefix(":") {
            let afterColon = String(afterVar.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
            if let eqIdx = afterColon.firstIndex(of: "=") {
                propType = String(afterColon[..<eqIdx]).trimmingCharacters(in: .whitespacesAndNewlines)
                hasDefault = true
            } else if let braceIdx = afterColon.firstIndex(of: "{") {
                propType = String(afterColon[..<braceIdx]).trimmingCharacters(in: .whitespacesAndNewlines)
            } else {
                propType = afterColon
            }
        } else if afterVar.hasPrefix("=") {
            hasDefault = true
            let afterEq = String(afterVar.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
            let exprPart = afterEq.firstIndex(of: "{").map { String(afterEq[..<$0]) } ?? afterEq
            propType = inferTypeFromInitializer(exprPart)
        }

        guard let resolvedType = propType, !resolvedType.isEmpty else { continue }
        seenNames.insert(propName)
        properties.append(ParsedModelProperty(name: propName, typeName: resolvedType, hasDefault: hasDefault))
    }

    return ParsedModelDecl(
        typeName: typeName,
        isFinal: isFinal,
        hasExplicitInit: hasExplicitInit,
        properties: properties
    )
}

private func expandModelMemberMacro(_ decl: ParsedModelDecl) -> String {
    let escapedEntity = escapeSwiftStringLiteral(decl.typeName)
    var lines: [String] = []

    lines.append("public var persistentModelID: SwiftData.PersistentIdentifier = SwiftData.PersistentIdentifier(entityName: \"\(escapedEntity)\")")
    lines.append("public weak var modelContext: SwiftData.ModelContext? = nil")

    // schemaMetadata
    if decl.properties.isEmpty {
        lines.append("public static var schemaMetadata: [SwiftData.SchemaPropertyMetadata] { [] }")
    } else {
        let entries = decl.properties.map { prop in
            let isOpt = prop.typeName.hasSuffix("?") || prop.typeName.hasPrefix("Optional<")
            return "SwiftData.SchemaPropertyMetadata(name: \"\(escapeSwiftStringLiteral(prop.name))\", typeName: \"\(escapeSwiftStringLiteral(prop.typeName))\", isOptional: \(isOpt ? "true" : "false"))"
        }.joined(separator: ", ")
        lines.append("public static var schemaMetadata: [SwiftData.SchemaPropertyMetadata] { [\(entries)] }")
    }

    // encodeModelProperties()
    lines.append("public func encodeModelProperties() -> [String: Any] {")
    lines.append("    var dict: [String: Any] = [:]")
    for prop in decl.properties {
        let escapedName = escapeSwiftStringLiteral(prop.name)
        lines.append("    dict[\"\(escapedName)\"] = SwiftData.encodeSwiftDataValue(self.\(prop.name))")
    }
    lines.append("    return dict")
    lines.append("}")

    // notifyModelPropertyChanged(_:)
    lines.append("public func notifyModelPropertyChanged(_ propertyName: String) {")
    lines.append("    self.modelContext?.notifyModelMutated(self, propertyName: propertyName)")
    lines.append("}")

    // Decoding initializer
    let initPrefix = decl.isFinal ? "public init" : "public required init"
    lines.append("\(initPrefix)(openPeachPersistentID: SwiftData.PersistentIdentifier, openPeachProperties dict: [String: Any]) {")
    lines.append("    self.persistentModelID = openPeachPersistentID")
    for prop in decl.properties {
        let escapedName = escapeSwiftStringLiteral(prop.name)
        lines.append("    self.\(prop.name) = SwiftData.decodeSwiftDataValue(dict[\"\(escapedName)\"], as: (\(prop.typeName)).self)")
    }
    lines.append("}")

    // Synthesize parameterless init() if class has no explicit init and all stored properties have defaults
    if !decl.hasExplicitInit && decl.properties.allSatisfy({ $0.hasDefault }) {
        lines.append("public init() {}")
    }

    return lines.joined(separator: "\n")
}

private func expandPredicateMacro(_ rawSource: String) -> String {
    let trimmed = rawSource.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let braceStart = trimmed.firstIndex(of: "{") else {
        return "SwiftData.Predicate(evaluate: { _ in true }, sourceExpression: \"\")"
    }

    let prefix = String(trimmed[..<braceStart])
    var genericClause = ""
    if let ltIdx = prefix.firstIndex(of: "<"), let gtIdx = prefix.lastIndex(of: ">"), ltIdx < gtIdx {
        genericClause = String(prefix[ltIdx...gtIdx])
    }

    let closureBody = String(trimmed[braceStart...])
    let escapedExpr = escapeSwiftStringLiteral(closureBody)
    return "SwiftData.Predicate\(genericClause)(evaluate: \(closureBody), sourceExpression: \"\(escapedExpr)\")"
}

// MARK: - @Entry

/// The name, the type annotation if there is one, and the default value of `@Entry var name: Type = value`.
private func parseEntryDeclaration(_ source: String) -> (name: String, type: String?, value: String)? {
    guard let keyword = source.range(of: #"\bvar\s+"#, options: .regularExpression) else { return nil }
    let declaration = Array(source[keyword.upperBound...])
    var depth = 0
    var inString = false
    var colon: Int?
    var equals: Int?
    for (index, character) in declaration.enumerated() {
        if character == "\"", index == 0 || declaration[index - 1] != "\\" { inString.toggle() }
        if inString { continue }
        switch character {
        case "(", "[", "{", "<": depth += 1
        case ")", "]", "}": depth -= 1
        case ">" where declaration[index - 1] != "-": depth -= 1
        case ":" where depth == 0 && colon == nil: colon = index
        case "=" where depth == 0: equals = index
        default: break
        }
        if equals != nil { break }
    }
    func text(_ range: Range<Int>) -> String {
        String(declaration[range]).trimmingCharacters(in: .whitespacesAndNewlines)
    }
    let end = equals ?? declaration.count
    let type = colon.map { text(($0 + 1)..<end) }
    let name = text(0..<(colon ?? end))
    if let equals { return (name, type, text((equals + 1)..<declaration.count)) }
    // Without a value only an optional has a default.
    return type?.hasSuffix("?") == true ? (name, type, "nil") : nil
}

private func expandEntryMacro(_ source: String, role: String) -> String {
    guard let entry = parseEntryDeclaration(source) else { return "" }
    let key = "__Key_" + entry.name
    if role == "accessor" {
        return """
        {
            get { self[\(key).self] }
            set { self[\(key).self] = newValue }
        }
        """
    }
    let annotation = entry.type.map { ": " + $0 } ?? ""
    return """
    private struct \(key): SwiftUI.EnvironmentKey {
        nonisolated(unsafe) static let defaultValue\(annotation) = \(entry.value)
    }
    """
}

configureBinaryStdio()

while let header = readExact(8) {
    let length = header.withUnsafeBytes { ptr -> UInt64 in
        UInt64(littleEndian: ptr.loadUnaligned(as: UInt64.self))
    }
    guard let payload = readExact(Int(length)) else {
        break
    }
    guard let json = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any] else {
        continue
    }

    if json["getCapability"] != nil {
        writeMessage([
            "getCapabilityResult": [
                "capability": [
                    "protocolVersion": 1
                ]
            ]
        ])
    } else if let freestanding = json["expandFreestandingMacro"] as? [String: Any] {
        let macro = freestanding["macro"] as? [String: Any]
        let moduleName = macro?["moduleName"] as? String ?? ""
        let typeName = macro?["typeName"] as? String ?? ""
        let syntax = freestanding["syntax"] as? [String: Any]
        let source = syntax?["source"] as? String ?? ""

        if moduleName == "OpenPeachSwiftDataMacros" && typeName == "PredicateMacro" {
            writeMessage([
                "expandMacroResult": [
                    "expandedSource": expandPredicateMacro(source),
                    "diagnostics": []
                ]
            ])
        } else {
            writeMessage([
                "expandMacroResult": [
                    "expandedSource": "",
                    "diagnostics": []
                ]
            ])
        }
    } else if let attached = json["expandAttachedMacro"] as? [String: Any] {
        let macro = attached["macro"] as? [String: Any]
        let moduleName = macro?["moduleName"] as? String ?? ""
        let typeName = macro?["typeName"] as? String ?? ""
        let role = attached["macroRole"] as? String ?? ""
        let declSyntax = attached["declSyntax"] as? [String: Any]
        let declSource = declSyntax?["source"] as? String ?? ""
        let extendedTypeSyntax = attached["extendedTypeSyntax"] as? [String: Any]
        let extendedTypeName = extendedTypeSyntax?["source"] as? String

        if moduleName == "OpenPeachSwiftDataMacros" && typeName == "ModelMacro" {
            let parsed = parseModelDeclaration(declSource, fallbackTypeName: extendedTypeName)
            let expanded: String
            switch role {
            case "extension":
                expanded = "extension \(parsed.typeName): SwiftData.PersistentModel {}"
            case "member":
                expanded = expandModelMemberMacro(parsed)
            default:
                expanded = ""
            }
            writeMessage([
                "expandMacroResult": [
                    "expandedSource": expanded,
                    "diagnostics": []
                ]
            ])
        } else if moduleName == "OpenPeachPreviewMacros" && typeName == "EntryMacro" {
            writeMessage([
                "expandMacroResult": [
                    "expandedSource": expandEntryMacro(declSource, role: role),
                    "diagnostics": []
                ]
            ])
        } else if moduleName == "OpenPeachSwiftDataMacros"
            && (typeName == "AttributeMacro" || typeName == "RelationshipMacro" || typeName == "TransientMacro")
        {
            writeMessage([
                "expandMacroResult": [
                    "expandedSource": "",
                    "diagnostics": []
                ]
            ])
        } else {
            writeMessage([
                "expandMacroResult": [
                    "expandedSource": "",
                    "diagnostics": []
                ]
            ])
        }
    } else {
        writeMessage([
            "expandMacroResult": [
                "expandedSource": "",
                "diagnostics": []
            ]
        ])
    }
}
