import Foundation
import OpenPeachCommit
import XCTest
@testable import CoreGraphics
@testable import CoreText
@testable import QuartzCore
@testable import UIKit

// MARK: - Host Import Mock Harness

private struct DecodedTextRun {
    var text: String
    var fontFamily: String
    var fontSize: Double
    var fontWeight: Double
    var fontTraits: UInt32
    var color: (Double, Double, Double, Double)
    var kern: Double
    var underlineStyle: UInt32
    var strikethroughStyle: UInt32
    var baselineOffset: Double
}

private struct DecodedTextPayload {
    var alignment: UInt32
    var lineBreakMode: UInt32
    var numberOfLines: UInt32
    var lineSpacing: Double
    var minimumLineHeight: Double
    var maximumLineHeight: Double
    var lineHeightMultiple: Double
    var runs: [DecodedTextRun]
}

private struct DecodedCommit {
    var created: [(id: UInt32, kind: UInt32)] = []
    var contentKinds: [UInt32: UInt32] = [:]
    var textContents: [UInt32: DecodedTextPayload] = [:]
}

private func readU16(_ bytes: [UInt8], _ off: Int) -> UInt16 {
    UInt16(bytes[off]) | (UInt16(bytes[off + 1]) << 8)
}

private func readU32(_ bytes: [UInt8], _ off: Int) -> UInt32 {
    UInt32(bytes[off])
        | (UInt32(bytes[off + 1]) << 8)
        | (UInt32(bytes[off + 2]) << 16)
        | (UInt32(bytes[off + 3]) << 24)
}

private func readF64(_ bytes: [UInt8], _ off: Int) -> Double {
    let lo = UInt64(readU32(bytes, off))
    let hi = UInt64(readU32(bytes, off + 4))
    return Double(bitPattern: lo | (hi << 32))
}

private func decodeTextPayload(_ bytes: [UInt8], startOffset: Int = 0) -> DecodedTextPayload {
    var cursor = startOffset
    func nextU32() -> UInt32 {
        let v = readU32(bytes, cursor)
        cursor += 4
        return v
    }
    func nextF64() -> Double {
        let v = readF64(bytes, cursor)
        cursor += 8
        return v
    }
    func nextString() -> String {
        let len = Int(nextU32())
        let str = String(decoding: bytes[cursor..<(cursor + len)], as: UTF8.self)
        let padded = (len + 3) & ~3
        cursor += padded
        return str
    }

    let alignment = nextU32()
    let lineBreakMode = nextU32()
    let numberOfLines = nextU32()
    let runCount = Int(nextU32())
    let lineSpacing = nextF64()
    let minimumLineHeight = nextF64()
    let maximumLineHeight = nextF64()
    let lineHeightMultiple = nextF64()

    var runs: [DecodedTextRun] = []
    runs.reserveCapacity(runCount)
    for _ in 0..<runCount {
        let text = nextString()
        let fontFamily = nextString()
        let fontSize = nextF64()
        let fontWeight = nextF64()
        let fontTraits = nextU32()
        let r = nextF64()
        let g = nextF64()
        let b = nextF64()
        let a = nextF64()
        let kern = nextF64()
        let underlineStyle = nextU32()
        let strikethroughStyle = nextU32()
        let baselineOffset = nextF64()
        runs.append(DecodedTextRun(
            text: text,
            fontFamily: fontFamily,
            fontSize: fontSize,
            fontWeight: fontWeight,
            fontTraits: fontTraits,
            color: (r, g, b, a),
            kern: kern,
            underlineStyle: underlineStyle,
            strikethroughStyle: strikethroughStyle,
            baselineOffset: baselineOffset
        ))
    }

    return DecodedTextPayload(
        alignment: alignment,
        lineBreakMode: lineBreakMode,
        numberOfLines: numberOfLines,
        lineSpacing: lineSpacing,
        minimumLineHeight: minimumLineHeight,
        maximumLineHeight: maximumLineHeight,
        lineHeightMultiple: lineHeightMultiple,
        runs: runs
    )
}

private func decodeCommit(_ bytes: [UInt8]) -> DecodedCommit {
    let headerSize = Int(readU32(bytes, Int(OP_COMMIT_HEADER_OFFSET_HEADER_SIZE)))
    let opCount = readU32(bytes, Int(OP_COMMIT_HEADER_OFFSET_OP_COUNT))
    var result = DecodedCommit()
    var cursor = headerSize
    for _ in 0..<opCount {
        let opcode = Int32(readU16(bytes, cursor + Int(OP_COMMIT_RECORD_OFFSET_OPCODE)))
        let recLen = Int(readU32(bytes, cursor + Int(OP_COMMIT_RECORD_OFFSET_LENGTH)))
        let payload = cursor + Int(OP_COMMIT_RECORD_HEADER_SIZE)
        switch opcode {
        case OP_CODE_CREATE:
            result.created.append((id: readU32(bytes, payload), kind: readU32(bytes, payload + 4)))
        case OP_CODE_SET_CONTENT:
            let layerId = readU32(bytes, payload)
            let kind = readU32(bytes, payload + 4)
            result.contentKinds[layerId] = kind
            if kind == UInt32(OP_CONTENT_TEXT) {
                result.textContents[layerId] = decodeTextPayload(bytes, startOffset: payload + 8)
            }
        default:
            break
        }
        cursor += recLen
    }
    return result
}

private final class CoreTextHostState: @unchecked Sendable {
    static let shared = CoreTextHostState()

    var hostTable = op_host_imports_t()
    var commits: [[UInt8]] = []
    var measureCalls: Int = 0
    var lastMeasuredPayload: DecodedTextPayload?
    var lastMeasureMaxWidth: Double?

    func reset() {
        commits.removeAll()
        measureCalls = 0
        lastMeasuredPayload = nil
        lastMeasureMaxWidth = nil
    }
}

private func mockHostCommit(_ bytes: UnsafePointer<UInt8>?, _ length: UInt32) -> Int32 {
    if let bytes, length > 0 {
        CoreTextHostState.shared.commits.append(Array(UnsafeBufferPointer(start: bytes, count: Int(length))))
    }
    return Int32(OP_STATUS_OK)
}

/// Deterministic mock measurer: each character is `0.5 * fontSize` pt wide; line height is
/// `1.2 * fontSize` pt (plus `lineSpacing` between lines); wraps into lines at `maxWidth` (> 0)
/// and clamps to `numberOfLines` (> 0).
private func mockHostTextMeasure(
    _ text: UnsafePointer<UInt8>?,
    _ length: UInt32,
    _ maxWidth: Double,
    _ out: UnsafeMutablePointer<op_text_metrics_t>?
) -> Int32 {
    guard let text, length > 0, let out else { return Int32(OP_STATUS_INVALID) }
    let bytes = Array(UnsafeBufferPointer(start: text, count: Int(length)))
    let decoded = decodeTextPayload(bytes)
    let state = CoreTextHostState.shared
    state.measureCalls += 1
    state.lastMeasuredPayload = decoded
    state.lastMeasureMaxWidth = maxWidth

    let combined = decoded.runs.map(\.text).joined()
    if combined.isEmpty {
        out.pointee = op_text_metrics_t(width: 0, height: 0, first_baseline: 0, last_baseline: 0, line_count: 0, truncated: 0)
        return Int32(OP_STATUS_OK)
    }

    let fontSize = decoded.runs.first?.fontSize ?? 17
    let charWidth = fontSize * 0.5
    let totalWidth = Double(combined.count) * charWidth
    let lineHeight = fontSize * 1.2
    let ascent = fontSize * 0.95

    let naturalLines: Int
    let measuredWidth: Double
    if maxWidth > 0 && totalWidth > maxWidth {
        naturalLines = max(1, Int(ceil(totalWidth / maxWidth)))
        measuredWidth = maxWidth
    } else {
        naturalLines = 1
        measuredWidth = totalWidth
    }

    let maxLines = Int(decoded.numberOfLines)
    let actualLines = maxLines > 0 ? min(naturalLines, maxLines) : naturalLines
    let truncated: UInt32 = (maxLines > 0 && naturalLines > maxLines) ? 1 : 0
    let totalHeight = Double(actualLines) * lineHeight + Double(max(0, actualLines - 1)) * decoded.lineSpacing
    let lastBaseline = Double(actualLines - 1) * (lineHeight + decoded.lineSpacing) + ascent

    out.pointee = op_text_metrics_t(
        width: measuredWidth,
        height: totalHeight,
        first_baseline: ascent,
        last_baseline: lastBaseline,
        line_count: UInt32(actualLines),
        truncated: truncated
    )
    return Int32(OP_STATUS_OK)
}

// MARK: - CoreText, UIFont & UILabel Tests

final class CoreTextTests: XCTestCase {
    override func setUp() {
        super.setUp()
        MainActor.assumeIsolated {
            let state = CoreTextHostState.shared
            state.reset()
            state.hostTable = op_host_imports_t()
            state.hostTable.commit = mockHostCommit
            state.hostTable.text_measure = mockHostTextMeasure
            withUnsafePointer(to: &state.hostTable) { op_host_set_imports($0) }
            CATransaction._resetForTesting()
            UIScreen.main._resetForTesting()
            UIApplication.shared._resetForTesting()
        }
    }

    override func tearDown() {
        MainActor.assumeIsolated {
            UIApplication.shared._resetForTesting()
            CATransaction._resetForTesting()
            op_host_set_imports(nil)
        }
        super.tearDown()
    }

    // MARK: - CTFont

    func testCTFontCreationMetricsAndCopy() {
        let font = CTFontCreateWithName("Helvetica", 17, nil)
        XCTAssertEqual(CTFontCopyFamilyName(font), "Helvetica")
        XCTAssertEqual(CTFontGetSize(font), 17)
        XCTAssertEqual(CTFontGetUnitsPerEm(font), 2048)
        XCTAssertEqual(CTFontGetLeading(font), 0)

        // With host text measurement active, non-system fonts report host-measured ascent/descent.
        XCTAssertEqual(CTFontGetAscent(font), 17 * 0.95, accuracy: 1e-6)
        XCTAssertEqual(CTFontGetDescent(font), 17 * 0.25, accuracy: 1e-6)

        // System fonts and host-less fallback use SFUI system font metrics.
        let sys = UIFont.systemFont(ofSize: 17)
        let scale: CGFloat = 17.0 / 2048.0
        XCTAssertEqual(CTFontGetAscent(sys), 1950 * scale, accuracy: 1e-6)
        XCTAssertEqual(CTFontGetDescent(sys), 494 * scale, accuracy: 1e-6)
        XCTAssertEqual(CTFontGetCapHeight(font), 1443 * scale, accuracy: 1e-6)
        XCTAssertEqual(CTFontGetXHeight(font), 1078 * scale, accuracy: 1e-6)

        let resized = CTFontCreateCopyWithAttributes(font, 24, nil, nil)
        XCTAssertEqual(CTFontCopyFamilyName(resized), "Helvetica")
        XCTAssertEqual(CTFontGetSize(resized), 24)

        let keepSize = CTFontCreateCopyWithAttributes(font, 0, nil, nil)
        XCTAssertEqual(CTFontGetSize(keepSize), 17)
    }

    func testCustomFontLineHeightUsesHostMeasuredMetricsAndCaches() {
        let callsBefore = CoreTextHostState.shared.measureCalls
        let custom = UIFont(name: "CustomSlab", size: 32)!
        XCTAssertEqual(custom.lineHeight, 32 * 1.2, accuracy: 1e-6)
        XCTAssertEqual(custom.ascender, 32 * 0.95, accuracy: 1e-6)
        XCTAssertEqual(custom.descender, -(32 * 0.25), accuracy: 1e-6)
        let callsAfterFirst = CoreTextHostState.shared.measureCalls
        XCTAssertEqual(callsAfterFirst - callsBefore, 1)
        // Repeated queries for the same font reuse the cached measurement.
        _ = custom.lineHeight
        XCTAssertEqual(CoreTextHostState.shared.measureCalls, callsAfterFirst)

        // Without host imports, custom fonts fall back cleanly to system metrics.
        op_host_set_imports(nil)
        let fallback = CTFontCreateWithName("UncachedFace", 20, nil)
        let scale: CGFloat = 20.0 / 2048.0
        XCTAssertEqual(CTFontGetAscent(fallback), 1950 * scale, accuracy: 1e-6)
        XCTAssertEqual(CTFontGetDescent(fallback), 494 * scale, accuracy: 1e-6)
    }

    // MARK: - CTLine

    func testCTLineTypographicBoundsAndStringRange() {
        let attr = NSAttributedString(
            string: "Hello",
            attributes: [NSAttributedString.Key("NSFont"): UIFont.systemFont(ofSize: 20)]
        )
        let line = CTLineCreateWithAttributedString(attr)
        var ascent: CGFloat = 0
        var descent: CGFloat = 0
        var leading: CGFloat = -1
        let width = CTLineGetTypographicBounds(line, &ascent, &descent, &leading)

        // 5 chars * (20 * 0.5) = 50
        XCTAssertEqual(width, 50, accuracy: 1e-6)
        XCTAssertEqual(ascent, 19, accuracy: 1e-6) // 20 * 0.95
        XCTAssertEqual(descent, 5, accuracy: 1e-6) // 24 - 19
        XCTAssertEqual(leading, 0, accuracy: 1e-6)

        let range = CTLineGetStringRange(line)
        XCTAssertEqual(range.location, 0)
        XCTAssertEqual(range.length, 5)
    }

    func testCTLineEmptyStringSkipsHostMeasure() {
        let empty = NSAttributedString(string: "")
        let line = CTLineCreateWithAttributedString(empty)
        let width = CTLineGetTypographicBounds(line, nil, nil, nil)
        XCTAssertEqual(width, 0)
        XCTAssertEqual(CoreTextHostState.shared.measureCalls, 0)
    }

    // MARK: - CTFramesetter

    func testCTFramesetterSuggestFrameSizeWithConstraints() {
        let attr = NSAttributedString(
            string: "0123456789abcdefghij", // 20 chars
            attributes: [NSAttributedString.Key("NSFont"): UIFont.systemFont(ofSize: 20)] // 10 pt/char -> 200 pt single line, 24 pt line height
        )
        let framesetter = CTFramesetterCreateWithAttributedString(attr)

        var fitRange = CFRange(location: 0, length: 0)
        let wrapped = CTFramesetterSuggestFrameSizeWithConstraints(
            framesetter,
            CFRange(location: 0, length: 0),
            nil,
            CGSize(width: 100, height: 1000),
            &fitRange
        )
        XCTAssertEqual(fitRange.location, 0)
        XCTAssertEqual(fitRange.length, 20)
        XCTAssertEqual(wrapped.width, 100, accuracy: 1e-6)
        XCTAssertEqual(wrapped.height, 48, accuracy: 1e-6) // 2 lines * 24 pt

        // Height clamping & sub-range
        let clamped = CTFramesetterSuggestFrameSizeWithConstraints(
            framesetter,
            CFRange(location: 0, length: 10),
            nil,
            CGSize(width: 50, height: 30),
            &fitRange
        )
        XCTAssertEqual(fitRange.location, 0)
        XCTAssertEqual(fitRange.length, 10)
        XCTAssertEqual(clamped.width, 50, accuracy: 1e-6)
        XCTAssertEqual(clamped.height, 30, accuracy: 1e-6) // 2 lines = 48 clamped to 30
    }

    // MARK: - UIFont

    func testUIFontSystemFactoriesMetricsAndCTFontBridge() {
        let regular = UIFont.systemFont(ofSize: 17)
        XCTAssertEqual(regular.pointSize, 17)
        XCTAssertEqual(regular._family, "")
        XCTAssertEqual(regular._weight, UIFont.Weight.regular.rawValue)
        XCTAssertEqual(regular._traits, 0)
        XCTAssertGreaterThan(regular.ascender, 0)
        XCTAssertLessThan(regular.descender, 0)
        XCTAssertEqual(regular.lineHeight, regular.ascender - regular.descender, accuracy: 1e-6)
        XCTAssertGreaterThan(regular.capHeight, regular.xHeight)

        // Toll-free bridge to CTFont
        let ct: CTFont = regular
        XCTAssertEqual(CTFontGetSize(ct), 17)
        XCTAssertEqual(CTFontGetAscent(ct), regular.ascender, accuracy: 1e-6)
        XCTAssertEqual(CTFontGetDescent(ct), -regular.descender, accuracy: 1e-6)

        let bold = UIFont.boldSystemFont(ofSize: 18)
        XCTAssertEqual(bold._weight, UIFont.Weight.bold.rawValue)
        XCTAssertEqual(bold.pointSize, 18)

        let italic = UIFont.italicSystemFont(ofSize: 16)
        XCTAssertEqual(italic._traits, UInt32(OP_FONT_TRAIT_ITALIC))

        let mono = UIFont.monospacedSystemFont(ofSize: 14, weight: .medium)
        XCTAssertEqual(mono._family, "SF Mono")
        XCTAssertEqual(mono._weight, UIFont.Weight.medium.rawValue)

        let monoDigit = UIFont.monospacedDigitSystemFont(ofSize: 15, weight: .semibold)
        XCTAssertEqual(monoDigit._family, "")
        XCTAssertEqual(monoDigit._weight, UIFont.Weight.semibold.rawValue)
        XCTAssertEqual(monoDigit._traits, UInt32(OP_FONT_TRAIT_MONOSPACED_DIGIT))

        let resized = monoDigit.withSize(22)
        XCTAssertEqual(resized.pointSize, 22)
        XCTAssertEqual(resized._weight, UIFont.Weight.semibold.rawValue)
        XCTAssertEqual(resized._traits, UInt32(OP_FONT_TRAIT_MONOSPACED_DIGIT))

        let named = UIFont(name: "Avenir Next", size: 19)
        XCTAssertNotNil(named)
        XCTAssertEqual(named?.familyName, "Avenir Next")
        XCTAssertEqual(named?.pointSize, 19)
        XCTAssertNil(UIFont(name: "", size: 17))
        XCTAssertNil(UIFont(name: "Helvetica", size: 0))

        // Weight ordering
        XCTAssertLessThan(UIFont.Weight.ultraLight, UIFont.Weight.thin)
        XCTAssertLessThan(UIFont.Weight.thin, UIFont.Weight.light)
        XCTAssertLessThan(UIFont.Weight.light, UIFont.Weight.regular)
        XCTAssertLessThan(UIFont.Weight.regular, UIFont.Weight.medium)
        XCTAssertLessThan(UIFont.Weight.medium, UIFont.Weight.semibold)
        XCTAssertLessThan(UIFont.Weight.semibold, UIFont.Weight.bold)
        XCTAssertLessThan(UIFont.Weight.bold, UIFont.Weight.heavy)
        XCTAssertLessThan(UIFont.Weight.heavy, UIFont.Weight.black)
    }

    func testUIFontDynamicTypeTextStyles() {
        let expected: [(UIFont.TextStyle, CGFloat, UIFont.Weight)] = [
            (.largeTitle, 34, .regular),
            (.title1, 28, .regular),
            (.title2, 22, .regular),
            (.title3, 20, .regular),
            (.headline, 17, .semibold),
            (.body, 17, .regular),
            (.callout, 16, .regular),
            (.subheadline, 15, .regular),
            (.footnote, 13, .regular),
            (.caption1, 12, .regular),
            (.caption2, 11, .regular),
        ]
        let traits = UITraitCollection(userInterfaceStyle: .dark)
        for (style, size, weight) in expected {
            let font = UIFont.preferredFont(forTextStyle: style, compatibleWith: traits)
            XCTAssertEqual(font.pointSize, size, "Unexpected size for \(style.rawValue)")
            XCTAssertEqual(font._weight, weight.rawValue, "Unexpected weight for \(style.rawValue)")
        }
    }

    // MARK: - UILabel

    @MainActor
    func testUILabelDefaultsAndLayerKind() {
        let label = UILabel()
        XCTAssertEqual(label.layer.openPeachLayerKind, UInt32(OP_KIND_TEXT))
        XCTAssertEqual(label.font.pointSize, 17)
        XCTAssertEqual(label.textAlignment, .natural)
        XCTAssertEqual(label.numberOfLines, 1)
        XCTAssertEqual(label.lineBreakMode, .byTruncatingTail)
        XCTAssertFalse(label.isUserInteractionEnabled)
        XCTAssertEqual(label.intrinsicContentSize, .zero)
        XCTAssertEqual(label.sizeThatFits(CGSize(width: 200, height: 100)), .zero)
    }

    @MainActor
    func testUILabelSizeThatFitsNumberOfLinesAndIntrinsicContentSize() {
        let label = UILabel()
        label.font = .systemFont(ofSize: 20) // 10 pt/char, 24 pt/line
        label.text = String(repeating: "A", count: 30) // 300 pt unconstrained

        // Default numberOfLines == 1
        let singleLineFit = label.sizeThatFits(CGSize(width: 100, height: 500))
        XCTAssertEqual(singleLineFit.width, 100, accuracy: 1e-6)
        XCTAssertEqual(singleLineFit.height, 24, accuracy: 1e-6)
        XCTAssertEqual(CoreTextHostState.shared.lastMeasuredPayload?.numberOfLines, 1)

        // Unlimited lines
        label.numberOfLines = 0
        label.lineBreakMode = .byWordWrapping
        let multiLineFit = label.sizeThatFits(CGSize(width: 100, height: 500))
        XCTAssertEqual(multiLineFit.width, 100, accuracy: 1e-6)
        XCTAssertEqual(multiLineFit.height, 72, accuracy: 1e-6) // 3 lines * 24 pt
        XCTAssertEqual(CoreTextHostState.shared.lastMeasuredPayload?.numberOfLines, 0)
        XCTAssertEqual(CoreTextHostState.shared.lastMeasuredPayload?.lineBreakMode, UInt32(CoreText.NSLineBreakMode.byWordWrapping.rawValue))

        // Capped at 2 lines
        label.numberOfLines = 2
        let twoLineFit = label.sizeThatFits(CGSize(width: 100, height: 500))
        XCTAssertEqual(twoLineFit.width, 100, accuracy: 1e-6)
        XCTAssertEqual(twoLineFit.height, 48, accuracy: 1e-6) // 2 lines * 24 pt

        // intrinsicContentSize without preferredMaxLayoutWidth -> unconstrained
        XCTAssertEqual(label.intrinsicContentSize.width, 300, accuracy: 1e-6)
        XCTAssertEqual(label.intrinsicContentSize.height, 24, accuracy: 1e-6)

        // intrinsicContentSize with preferredMaxLayoutWidth -> wraps at preferredMaxLayoutWidth
        label.numberOfLines = 0
        label.preferredMaxLayoutWidth = 150
        let intrinsicWrapped = label.intrinsicContentSize
        XCTAssertEqual(intrinsicWrapped.width, 150, accuracy: 1e-6)
        XCTAssertEqual(intrinsicWrapped.height, 48, accuracy: 1e-6) // 2 lines * 24 pt
    }

    @MainActor
    func testUILabelCommitPayloadAndDynamicColorTraits() {
        let label = UILabel(frame: CGRect(x: 10, y: 20, width: 200, height: 40))
        label.text = "Hello OpenPeach"
        label.font = .boldSystemFont(ofSize: 22)
        label.textColor = .label
        label.textAlignment = .center
        label.numberOfLines = 2
        label.lineBreakMode = .byTruncatingMiddle

        CATransaction.flush()
        guard let firstBytes = CoreTextHostState.shared.commits.last else {
            return XCTFail("Expected a commit buffer")
        }
        let first = decodeCommit(firstBytes)
        XCTAssertTrue(first.created.contains { $0.id == label.layer.openPeachLayerId && $0.kind == UInt32(OP_KIND_TEXT) })
        guard let lightPayload = first.textContents[label.layer.openPeachLayerId] else {
            return XCTFail("Expected OP_CONTENT_TEXT payload")
        }
        XCTAssertEqual(lightPayload.alignment, UInt32(OP_TEXT_ALIGN_CENTER))
        XCTAssertEqual(lightPayload.lineBreakMode, UInt32(OP_LINE_BREAK_TRUNCATE_MIDDLE))
        XCTAssertEqual(lightPayload.numberOfLines, 2)
        XCTAssertEqual(lightPayload.runs.count, 1)
        XCTAssertEqual(lightPayload.runs[0].text, "Hello OpenPeach")
        XCTAssertEqual(lightPayload.runs[0].fontFamily, "")
        XCTAssertEqual(lightPayload.runs[0].fontSize, 22, accuracy: 1e-6)
        XCTAssertEqual(lightPayload.runs[0].fontWeight, Double(UIFont.Weight.bold.rawValue), accuracy: 1e-6)
        // Light mode UIColor.label -> black (0, 0, 0, 1)
        XCTAssertEqual(lightPayload.runs[0].color.0, 0, accuracy: 1e-6)
        XCTAssertEqual(lightPayload.runs[0].color.1, 0, accuracy: 1e-6)
        XCTAssertEqual(lightPayload.runs[0].color.2, 0, accuracy: 1e-6)
        XCTAssertEqual(lightPayload.runs[0].color.3, 1, accuracy: 1e-6)

        // Switch to dark mode -> UIColor.label resolves to white (1, 1, 1, 1)
        label.overrideUserInterfaceStyle = .dark
        CATransaction.flush()
        guard let darkBytes = CoreTextHostState.shared.commits.last else {
            return XCTFail("Expected dark mode commit")
        }
        let dark = decodeCommit(darkBytes)
        guard let darkPayload = dark.textContents[label.layer.openPeachLayerId] else {
            return XCTFail("Expected updated text payload after trait change")
        }
        XCTAssertEqual(darkPayload.runs[0].color.0, 1, accuracy: 1e-6)
        XCTAssertEqual(darkPayload.runs[0].color.1, 1, accuracy: 1e-6)
        XCTAssertEqual(darkPayload.runs[0].color.2, 1, accuracy: 1e-6)
        XCTAssertEqual(darkPayload.runs[0].color.3, 1, accuracy: 1e-6)

        // Clearing text resets content to OP_CONTENT_NONE
        label.text = nil
        CATransaction.flush()
        let cleared = decodeCommit(CoreTextHostState.shared.commits.last!)
        XCTAssertEqual(cleared.contentKinds[label.layer.openPeachLayerId], UInt32(OP_CONTENT_NONE))
    }

    @MainActor
    func testUILabelAttributedTextAndAdjustsFontSizeToFitWidth() {
        let label = UILabel(frame: CGRect(x: 0, y: 0, width: 100, height: 30))
        let paragraphStyle = CoreText.NSMutableParagraphStyle()
        paragraphStyle.alignment = .right
        paragraphStyle.lineSpacing = 4

        let attributed = NSMutableAttributedString(
            string: "Bold",
            attributes: [
                NSAttributedString.Key("NSFont"): UIFont.boldSystemFont(ofSize: 20),
                NSAttributedString.Key("NSColor"): UIColor.systemBlue,
                NSAttributedString.Key("NSKern"): 1.5,
                NSAttributedString.Key("NSUnderline"): CoreText.NSUnderlineStyle.single.rawValue,
                NSAttributedString.Key("NSParagraphStyle"): paragraphStyle,
            ]
        )
        attributed.append(NSAttributedString(
            string: "Tail",
            attributes: [
                NSAttributedString.Key("NSFont"): UIFont.italicSystemFont(ofSize: 16),
                NSAttributedString.Key("NSBaselineOffset"): 2.0,
            ]
        ))

        label.attributedText = attributed
        XCTAssertEqual(label.text, "BoldTail")

        CATransaction.flush()
        let commit = decodeCommit(CoreTextHostState.shared.commits.last!)
        guard let payload = commit.textContents[label.layer.openPeachLayerId] else {
            return XCTFail("Expected attributed text commit payload")
        }
        XCTAssertEqual(payload.alignment, UInt32(OP_TEXT_ALIGN_RIGHT))
        XCTAssertEqual(payload.lineSpacing, 4, accuracy: 1e-6)
        XCTAssertEqual(payload.runs.count, 2)
        XCTAssertEqual(payload.runs[0].text, "Bold")
        XCTAssertEqual(payload.runs[0].kern, 1.5, accuracy: 1e-6)
        XCTAssertEqual(payload.runs[0].underlineStyle, UInt32(CoreText.NSUnderlineStyle.single.rawValue))
        XCTAssertEqual(payload.runs[1].text, "Tail")
        XCTAssertEqual(payload.runs[1].fontTraits, UInt32(OP_FONT_TRAIT_ITALIC))
        XCTAssertEqual(payload.runs[1].baselineOffset, 2.0, accuracy: 1e-6)

        // adjustsFontSizeToFitWidth shrinks font size down to minimumScaleFactor
        label.text = String(repeating: "W", count: 20) // 20 * 10 = 200 pt at 20 pt font
        label.font = .systemFont(ofSize: 20)
        label.numberOfLines = 1
        label.adjustsFontSizeToFitWidth = true
        label.minimumScaleFactor = 0.6 // 100/200 = 0.5, clamped to 0.6 -> 12 pt
        CATransaction.flush()
        let scaledCommit = decodeCommit(CoreTextHostState.shared.commits.last!)
        guard let scaledPayload = scaledCommit.textContents[label.layer.openPeachLayerId] else {
            return XCTFail("Expected scaled text commit payload")
        }
        XCTAssertEqual(scaledPayload.runs[0].fontSize, 12, accuracy: 1e-6)
    }
}
