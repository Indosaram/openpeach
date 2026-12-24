import Foundation
import CoreGraphics
internal import OpenPeachCommit

#if !canImport(Darwin)
public struct CFRange: Equatable, Hashable, Sendable {
    public var location: Int
    public var length: Int
    public init(location: Int = 0, length: Int = 0) {
        self.location = location
        self.length = length
    }
}

public func CFRangeMake(_ loc: Int, _ len: Int) -> CFRange {
    CFRange(location: loc, length: len)
}
#endif

/// One run of the commit `text` encoding (op_commit.h, "text").
public struct _CTTextRun: Equatable, Sendable {
    public var text: String
    public var fontFamily: String
    public var fontSize: Double
    public var fontWeight: Double
    public var fontTraits: UInt32
    public var color: [Double]
    public var kern: Double
    public var underlineStyle: UInt32
    public var strikethroughStyle: UInt32
    public var baselineOffset: Double

    public init(
        text: String, fontFamily: String, fontSize: Double, fontWeight: Double, fontTraits: UInt32,
        color: [Double], kern: Double, underlineStyle: UInt32, strikethroughStyle: UInt32, baselineOffset: Double
    ) {
        self.text = text
        self.fontFamily = fontFamily
        self.fontSize = fontSize
        self.fontWeight = fontWeight
        self.fontTraits = fontTraits
        self.color = color
        self.kern = kern
        self.underlineStyle = underlineStyle
        self.strikethroughStyle = strikethroughStyle
        self.baselineOffset = baselineOffset
    }
}

/// op_text_metrics_t: the engine paragraph's size, baselines, line count and truncation.
public struct _CTTextMetrics: Equatable, Sendable {
    public var width: Double
    public var height: Double
    public var firstBaseline: Double
    public var lastBaseline: Double
    public var lineCount: Int
    public var truncated: Bool

    public static let zero = _CTTextMetrics(width: 0, height: 0, firstBaseline: 0, lastBaseline: 0, lineCount: 0, truncated: false)

    public init(width: Double, height: Double, firstBaseline: Double, lastBaseline: Double, lineCount: Int, truncated: Bool) {
        self.width = width
        self.height = height
        self.firstBaseline = firstBaseline
        self.lastBaseline = lastBaseline
        self.lineCount = lineCount
        self.truncated = truncated
    }
}

/// The commit `text` encoding: the TEXT content of a layer and the op_text_measure input.
public struct _CTParagraph: Equatable, Sendable {
    public var alignment: NSTextAlignment
    public var lineBreakMode: NSLineBreakMode
    public var numberOfLines: Int
    public var lineSpacing: Double
    public var minimumLineHeight: Double
    public var maximumLineHeight: Double
    public var lineHeightMultiple: Double
    public var runs: [_CTTextRun]

    public init(
        alignment: NSTextAlignment, lineBreakMode: NSLineBreakMode, numberOfLines: Int, lineSpacing: Double,
        minimumLineHeight: Double, maximumLineHeight: Double, lineHeightMultiple: Double, runs: [_CTTextRun]
    ) {
        self.alignment = alignment
        self.lineBreakMode = lineBreakMode
        self.numberOfLines = numberOfLines
        self.lineSpacing = lineSpacing
        self.minimumLineHeight = minimumLineHeight
        self.maximumLineHeight = maximumLineHeight
        self.lineHeightMultiple = lineHeightMultiple
        self.runs = runs
    }

    /// CoreText's attribute defaults when a range carries none (NSAttributedString.Key.font and
    /// .foregroundColor documentation: Helvetica 12 pt, black).
    public static let defaultFont = CTFont(_family: "Helvetica", size: 12, weight: 0, traits: 0)
    public static let defaultColor: [Double] = [0, 0, 0, 1]

    /// Builds the paragraph of an attributed string. Attributes override the defaults per run; the
    /// paragraph style of the first run sets the paragraph fields (the encoding carries one).
    public init(
        _ string: NSAttributedString, font: CTFont = _CTParagraph.defaultFont, color: [Double] = _CTParagraph.defaultColor,
        alignment: NSTextAlignment = .natural, lineBreakMode: NSLineBreakMode = .byWordWrapping, numberOfLines: Int = 0
    ) {
        var paragraph: NSParagraphStyle?
        var runs: [_CTTextRun] = []
        let source = string.string as NSString
        string.enumerateAttributes(in: NSRange(location: 0, length: string.length), options: []) { attributes, range, _ in
            let runFont = attributes[.font] as? CTFont ?? font
            let runColor = (attributes[.foregroundColor] as? _CTTextColor).map { [$0._ctRGBA.red, $0._ctRGBA.green, $0._ctRGBA.blue, $0._ctRGBA.alpha] } ?? color
            if paragraph == nil { paragraph = attributes[.paragraphStyle] as? NSParagraphStyle }
            runs.append(_CTTextRun(
                text: source.substring(with: range),
                fontFamily: runFont._family,
                fontSize: Double(runFont._size),
                fontWeight: Double(runFont._weight),
                fontTraits: runFont._traits,
                color: runColor,
                kern: Self.double(attributes[.kern]),
                underlineStyle: UInt32(truncatingIfNeeded: Self.int(attributes[.underlineStyle])),
                strikethroughStyle: UInt32(truncatingIfNeeded: Self.int(attributes[.strikethroughStyle])),
                baselineOffset: Self.double(attributes[.baselineOffset])
            ))
        }
        self.init(
            alignment: paragraph?.alignment ?? alignment,
            lineBreakMode: paragraph?.lineBreakMode ?? lineBreakMode,
            numberOfLines: numberOfLines,
            lineSpacing: Double(paragraph?.lineSpacing ?? 0),
            minimumLineHeight: Double(paragraph?.minimumLineHeight ?? 0),
            maximumLineHeight: Double(paragraph?.maximumLineHeight ?? 0),
            lineHeightMultiple: Double(paragraph?.lineHeightMultiple ?? 0),
            runs: runs
        )
    }

    private static func double(_ value: Any?) -> Double {
        switch value {
        case let v as Double: return v
        case let v as CGFloat: return Double(v)
        case let v as Float: return Double(v)
        case let v as Int: return Double(v)
        case let v as NSNumber: return v.doubleValue
        default: return 0
        }
    }

    private static func int(_ value: Any?) -> Int {
        switch value {
        case let v as Int: return v
        case let v as NSUnderlineStyle: return v.rawValue
        case let v as NSNumber: return v.intValue
        default: return 0
        }
    }

    public var isEmpty: Bool { runs.allSatisfy { $0.text.isEmpty } }

    /// The little-endian, 4-byte-aligned `text` encoding of op_commit.h.
    public func encoded() -> [UInt8] {
        var bytes: [UInt8] = []
        bytes.reserveCapacity(48 + runs.count * 128)
        func u32(_ value: UInt32) { withUnsafeBytes(of: value.littleEndian) { bytes.append(contentsOf: $0) } }
        func f64(_ value: Double) { withUnsafeBytes(of: value.bitPattern.littleEndian) { bytes.append(contentsOf: $0) } }
        func string(_ value: String) {
            let utf8 = Array(value.utf8)
            u32(UInt32(utf8.count))
            bytes.append(contentsOf: utf8)
            let padding = (Int(OP_COMMIT_ALIGNMENT) - utf8.count % Int(OP_COMMIT_ALIGNMENT)) % Int(OP_COMMIT_ALIGNMENT)
            bytes.append(contentsOf: repeatElement(0, count: padding))
        }
        u32(UInt32(alignment.rawValue))
        u32(UInt32(lineBreakMode.rawValue))
        u32(UInt32(numberOfLines))
        u32(UInt32(runs.count))
        f64(lineSpacing)
        f64(minimumLineHeight)
        f64(maximumLineHeight)
        f64(lineHeightMultiple)
        for run in runs {
            string(run.text)
            string(run.fontFamily)
            f64(run.fontSize)
            f64(run.fontWeight)
            u32(run.fontTraits)
            for index in 0..<4 { f64(index < run.color.count ? run.color[index] : 0) }
            f64(run.kern)
            u32(run.underlineStyle)
            u32(run.strikethroughStyle)
            f64(run.baselineOffset)
        }
        return bytes
    }

    /// Measures the paragraph with the engine (op_text_measure) wrapped at `maxWidth`
    /// (<= 0 = unbounded). Empty text measures zero without a host call; nil when the host fails.
    public func measure(maxWidth: Double) -> _CTTextMetrics? {
        if isEmpty { return .zero }
        var out = op_text_metrics_t()
        let bytes = encoded()
        let status = bytes.withUnsafeBufferPointer { buffer in
            op_text_measure(buffer.baseAddress, UInt32(buffer.count), maxWidth, &out)
        }
        guard status == Int32(OP_STATUS_OK) else { return nil }
        return _CTTextMetrics(
            width: out.width,
            height: out.height,
            firstBaseline: out.first_baseline,
            lastBaseline: out.last_baseline,
            lineCount: Int(out.line_count),
            truncated: out.truncated != 0
        )
    }
}

// MARK: - CTFramesetter / CTLine (minimal)

public final class CTFramesetter {
    public let _string: NSAttributedString
    init(_ string: NSAttributedString) { _string = string }
}

public func CTFramesetterCreateWithAttributedString(_ string: NSAttributedString) -> CTFramesetter {
    CTFramesetter(string.copy() as! NSAttributedString)
}

/// The frame size the engine's paragraph needs for `stringRange` (length 0 = to the end) within
/// `constraints` (a width of 0 or CGFloat.greatestFiniteMagnitude is unbounded).
public func CTFramesetterSuggestFrameSizeWithConstraints(
    _ framesetter: CTFramesetter, _ stringRange: CFRange, _ frameAttributes: AnyObject?,
    _ constraints: CGSize, _ fitRange: UnsafeMutablePointer<CFRange>?
) -> CGSize {
    let full = framesetter._string
    let location = max(0, stringRange.location)
    let length = stringRange.length > 0 ? min(stringRange.length, full.length - location) : full.length - location
    let range = NSRange(location: location, length: max(0, length))
    let paragraph = _CTParagraph(full.attributedSubstring(from: range))
    let maxWidth = constraints.width.isFinite && constraints.width < CGFloat.greatestFiniteMagnitude ? Double(constraints.width) : 0
    fitRange?.pointee = CFRange(location: range.location, length: range.length)
    guard let metrics = paragraph.measure(maxWidth: maxWidth) else { return .zero }
    return CGSize(width: CGFloat(metrics.width), height: CGFloat(min(metrics.height, Double(constraints.height))))
}

public final class CTLine {
    public let _paragraph: _CTParagraph
    public let _metrics: _CTTextMetrics
    init(_ paragraph: _CTParagraph) {
        _paragraph = paragraph
        _metrics = paragraph.measure(maxWidth: 0) ?? .zero
    }
}

public func CTLineCreateWithAttributedString(_ string: NSAttributedString) -> CTLine {
    CTLine(_CTParagraph(string))
}

/// Width of the unwrapped line, with ascent = the first baseline and descent = the rest of the
/// line box, as the engine's paragraph lays it out.
public func CTLineGetTypographicBounds(
    _ line: CTLine, _ ascent: UnsafeMutablePointer<CGFloat>?, _ descent: UnsafeMutablePointer<CGFloat>?,
    _ leading: UnsafeMutablePointer<CGFloat>?
) -> Double {
    ascent?.pointee = CGFloat(line._metrics.firstBaseline)
    descent?.pointee = CGFloat(line._metrics.height - line._metrics.firstBaseline)
    leading?.pointee = 0
    return line._metrics.width
}

public func CTLineGetStringRange(_ line: CTLine) -> CFRange {
    CFRange(location: 0, length: line._paragraph.runs.reduce(0) { $0 + ($1.text as NSString).length })
}
