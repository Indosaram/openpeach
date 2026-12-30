import Foundation
import OpenPeachCommit
@testable import SwiftUI
@testable import UIKit

/// Stands in for the compositor's text measurer: every character is half an em wide, a line is 1.2 em
/// high, and lines break at newlines and at the maximum width without regard for words.
@MainActor
enum HostText {
    private static var imports = op_host_imports_t()

    static func install() {
        imports = op_host_imports_t()
        imports.text_measure = measure
        withUnsafePointer(to: &imports) { op_host_set_imports($0) }
    }

    static func remove() { op_host_set_imports(nil) }
}

/// Reads the text encoding of op_commit.h.
private struct Reader {
    let bytes: UnsafeRawBufferPointer
    var cursor = 0

    mutating func u32() -> UInt32 {
        defer { cursor += 4 }
        return bytes.loadUnaligned(fromByteOffset: cursor, as: UInt32.self)
    }
    mutating func f64() -> Double {
        defer { cursor += 8 }
        return bytes.loadUnaligned(fromByteOffset: cursor, as: Double.self)
    }
    mutating func string() -> String {
        let length = Int(u32())
        defer { cursor += (length + 3) & ~3 }
        return String(decoding: bytes[cursor..<(cursor + length)], as: UTF8.self)
    }
}

private func measure(
    _ text: UnsafePointer<UInt8>?, _ length: UInt32, _ maxWidth: Double, _ out: UnsafeMutablePointer<op_text_metrics_t>?
) -> Int32 {
    guard let text, let out else { return Int32(OP_STATUS_INVALID) }
    var reader = Reader(bytes: UnsafeRawBufferPointer(start: text, count: Int(length)))
    _ = (reader.u32(), reader.u32())
    let lineLimit = Int(reader.u32()), runCount = reader.u32()
    let spacing = reader.f64(), minimum = reader.f64(), maximum = reader.f64(), multiple = reader.f64()
    var widths = [0.0], size = 0.0
    for _ in 0..<runCount {
        let text = reader.string()
        _ = reader.string()
        let fontSize = reader.f64()
        _ = (reader.f64(), reader.u32(), reader.f64(), reader.f64(), reader.f64(), reader.f64())
        let kern = reader.f64()
        _ = (reader.u32(), reader.u32(), reader.f64())
        for (index, line) in text.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
            if index > 0 { widths.append(0) }
            widths[widths.count - 1] += Double(line.count) * (fontSize * 0.5 + kern)
        }
        size = max(size, fontSize)
    }
    var lineHeight = max(size * 1.2 * (multiple > 0 ? multiple : 1), minimum)
    if maximum > 0 { lineHeight = min(lineHeight, maximum) }
    let needed = widths.reduce(0) { $0 + (maxWidth > 0 ? max(1, Int(($1 / maxWidth).rounded(.up))) : 1) }
    let width = widths.max() ?? 0
    let lines = lineLimit > 0 ? min(needed, lineLimit) : needed
    out.pointee = op_text_metrics_t(
        width: maxWidth > 0 ? min(width, maxWidth) : width,
        height: Double(lines) * lineHeight + Double(lines - 1) * spacing,
        first_baseline: size, last_baseline: size + Double(lines - 1) * (lineHeight + spacing),
        line_count: UInt32(lines), truncated: lines < needed ? 1 : 0
    )
    return Int32(OP_STATUS_OK)
}

// MARK: - Hosting

@MainActor
func hosted<V: View>(_ view: V, width: CGFloat = 390, height: CGFloat = 844) -> _UIHostingView<V> {
    let host = _UIHostingView(rootView: view)
    host.frame = CGRect(x: 0, y: 0, width: width, height: height)
    host.renderNow()
    return host
}

@MainActor
func views<T: UIView>(_ type: T.Type, in root: UIView) -> [T] {
    ((root as? T).map { [$0] } ?? []) + root.subviews.flatMap { views(type, in: $0) }
}

@MainActor
func label(_ text: String, in root: UIView) -> UILabel? {
    views(UILabel.self, in: root).first { $0.text == text || $0.attributedText?.string == text }
}
