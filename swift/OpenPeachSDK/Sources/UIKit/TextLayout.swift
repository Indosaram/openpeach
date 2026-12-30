import CoreGraphics
import CoreText
import Foundation
internal import OpenPeachCommit
import QuartzCore

extension OPCommitText {
    init(_ paragraph: _CTParagraph) {
        let runs = paragraph.runs.map { run in
            func color(_ index: Int, _ missing: Double) -> Double { index < run.color.count ? run.color[index] : missing }
            return OPCommitTextRun(
                text: run.text,
                fontFamily: run.fontFamily,
                fontSize: run.fontSize,
                fontWeight: run.fontWeight,
                fontTraits: run.fontTraits,
                color: (color(0, 0), color(1, 0), color(2, 0), color(3, 1)),
                kern: run.kern,
                underlineStyle: run.underlineStyle,
                strikethroughStyle: run.strikethroughStyle,
                baselineOffset: run.baselineOffset
            )
        }
        self.init(
            alignment: UInt32(paragraph.alignment.rawValue),
            lineBreakMode: UInt32(paragraph.lineBreakMode.rawValue),
            numberOfLines: UInt32(max(0, paragraph.numberOfLines)),
            lineSpacing: paragraph.lineSpacing,
            minimumLineHeight: paragraph.minimumLineHeight,
            maximumLineHeight: paragraph.maximumLineHeight,
            lineHeightMultiple: paragraph.lineHeightMultiple,
            runs: runs
        )
    }
}

/// Lines of an attributed string in which every paragraph keeps its own style, indents included.
/// The commit's text content carries one paragraph style and no indents, so the lines are broken
/// here with the engine's own measuring and drawn as one text layer each.
@MainActor
struct _TextLayout {
    struct Line {
        /// UTF-16 range without the line break.
        var range: NSRange
        /// Where the next line's text starts.
        var next: Int
        var origin: CGPoint
        var width: CGFloat
        var height: CGFloat
    }

    private(set) var lines: [Line] = []
    /// The widest line's end and the last line's bottom.
    private(set) var size = CGSize.zero
    let text: NSAttributedString
    let width: CGFloat
    let maximumLines: Int
    private let emptyFont: UIFont

    /// `width` <= 0 or infinite does not wrap. `emptyFont` gives lines without characters their height.
    init(_ text: NSAttributedString, width: CGFloat, emptyFont: UIFont, emptyStyle: NSParagraphStyle? = nil, maximumLines: Int = 0) {
        self.text = text
        self.width = width > 0 && width < CGFloat.greatestFiniteMagnitude ? width : .infinity
        self.emptyFont = emptyFont
        self.maximumLines = maximumLines
        let string = text.string as NSString
        var (start, top, spacingAfter) = (0, CGFloat(0), CGFloat(0))
        repeat {
            var (paragraphEnd, contentsEnd) = (string.length, string.length)
            if start < string.length {
                string.getParagraphStart(
                    nil, end: &paragraphEnd, contentsEnd: &contentsEnd, for: NSRange(location: start, length: 0))
            }
            let style = start < string.length
                ? text.attribute(.paragraphStyle, at: start, effectiveRange: nil) as? NSParagraphStyle ?? .default
                : emptyStyle ?? .default
            if start > 0 { top += spacingAfter + style.paragraphSpacingBefore }
            addParagraph(NSRange(location: start, length: contentsEnd - start), next: paragraphEnd, style, &top)
            spacingAfter = style.paragraphSpacing
            let endsWithBreak = paragraphEnd > contentsEnd
            start = paragraphEnd
            if start >= string.length, !endsWithBreak { break }
        } while maximumLines == 0 || lines.count < maximumLines
        size = CGSize(
            width: lines.map { $0.origin.x + $0.width }.max() ?? 0, height: lines.last.map { $0.origin.y + $0.height } ?? 0)
    }

    private mutating func addParagraph(_ range: NSRange, next: Int, _ style: NSParagraphStyle, _ top: inout CGFloat) {
        var start = range.location
        var isFirst = true
        repeat {
            let indent = isFirst ? style.firstLineHeadIndent : style.headIndent
            // A positive tail indent is measured from the leading edge, any other from the trailing one.
            let end = style.tailIndent > 0 ? min(style.tailIndent, width) : width + style.tailIndent
            let room = max(0, end - indent)
            let rest = NSRange(location: start, length: range.upperBound - start)
            let isLast = maximumLines > 0 && lines.count == maximumLines - 1
            let stop = isLast ? range.upperBound : lineEnd(of: rest, in: room, byCharacter: style.lineBreakMode == .byCharWrapping)
            let line = NSRange(location: start, length: stop - start)
            let lineWidth = min(measure(trimmed(line)), room)
            let slack = room.isFinite ? room - lineWidth : 0
            let shift: CGFloat = style.alignment == .center ? slack / 2 : style.alignment == .right ? slack : 0
            let height = lineHeight(of: line, style)
            if !isFirst { top += style.lineSpacing }
            lines.append(Line(
                range: line, next: stop == range.upperBound ? next : stop, origin: CGPoint(x: indent + shift, y: top),
                width: lineWidth, height: height))
            top += height
            start = stop
            isFirst = false
        } while start < range.upperBound && (maximumLines == 0 || lines.count < maximumLines)
        // Space between lines also separates paragraphs.
        top += style.lineSpacing
    }

    private func lineHeight(of range: NSRange, _ style: NSParagraphStyle) -> CGFloat {
        var height = range.length == 0 ? emptyFont.lineHeight : 0
        if range.length == 0, range.location < text.length,
            let font = text.attribute(.font, at: range.location, effectiveRange: nil) as? UIFont {
            height = font.lineHeight
        }
        text.enumerateAttribute(.font, in: range, options: []) { value, _, _ in
            height = max(height, (value as? UIFont ?? emptyFont).lineHeight)
        }
        if style.lineHeightMultiple > 0 { height *= style.lineHeightMultiple }
        height = max(height, style.minimumLineHeight)
        return style.maximumLineHeight > 0 ? min(height, style.maximumLineHeight) : height
    }

    /// Space at the end of a line hangs over its edge.
    private func trimmed(_ range: NSRange) -> NSRange {
        let string = text.string as NSString
        var length = range.length
        while length > 0, Self.isSpace(string.character(at: range.location + length - 1)) { length -= 1 }
        return NSRange(location: range.location, length: length)
    }

    private static func isSpace(_ unit: unichar) -> Bool { unit == 0x20 || unit == 0x09 }

    /// Scripts that wrap between any two characters: Hangul breaks at spaces like Latin.
    private static func breaksAnywhere(_ unit: unichar) -> Bool {
        (0x2E80...0x9FFF).contains(unit) || (0xF900...0xFAFF).contains(unit) || (0xFF00...0xFFEF).contains(unit)
    }

    private func lineEnd(of range: NSRange, in room: CGFloat, byCharacter: Bool) -> Int {
        guard room.isFinite, range.length > 0, measure(trimmed(range)) > room else { return range.upperBound }
        let string = text.string as NSString
        var words: [Int] = []
        if !byCharacter {
            for index in range.location + 1..<range.upperBound {
                let (before, after) = (string.character(at: index - 1), string.character(at: index))
                let ends = Self.isSpace(before) || before == 0x2D || Self.breaksAnywhere(before) || Self.breaksAnywhere(after)
                if ends, !Self.isSpace(after) { words.append(index) }
            }
        }
        func last(of stops: [Int]) -> Int? {
            var (low, high) = (0, stops.count)
            while low < high {
                let middle = (low + high) / 2
                let candidate = NSRange(location: range.location, length: stops[middle] - range.location)
                if measure(trimmed(candidate)) <= room { low = middle + 1 } else { high = middle }
            }
            return low > 0 ? stops[low - 1] : nil
        }
        if let stop = last(of: words) { return stop }
        var characters: [Int] = []
        var index = range.location
        while index < range.upperBound {
            index = string.rangeOfComposedCharacterSequence(at: index).upperBound
            characters.append(index)
        }
        return last(of: characters) ?? characters[0]
    }

    // MARK: - Measuring

    func paragraph(_ range: NSRange) -> _CTParagraph {
        var paragraph = _CTParagraph(text.attributedSubstring(from: range), font: emptyFont)
        // The line is placed here, so the engine lays it out plainly.
        (paragraph.alignment, paragraph.lineBreakMode, paragraph.numberOfLines) = (.left, .byClipping, 1)
        (paragraph.lineSpacing, paragraph.minimumLineHeight, paragraph.maximumLineHeight, paragraph.lineHeightMultiple) = (0, 0, 0, 0)
        return paragraph
    }

    private func measure(_ range: NSRange) -> CGFloat {
        range.length == 0 ? 0 : CGFloat(paragraph(range).measure(maxWidth: 0)?.width ?? 0)
    }

    /// The width up to `offset`, with space at its end counted: the engine leaves that out, so a
    /// full stop closes the text and its own width is taken off again.
    private func advance(_ line: Line, to offset: Int) -> CGFloat {
        let range = NSRange(location: line.range.location, length: max(0, min(offset, line.range.upperBound) - line.range.location))
        guard range.length > 0, Self.isSpace((text.string as NSString).character(at: range.upperBound - 1)) else { return measure(range) }
        var closed = paragraph(range)
        guard var stop = closed.runs.last else { return 0 }
        (stop.text, stop.kern) = (".", 0)
        closed.runs.append(stop)
        var alone = closed
        alone.runs = [stop]
        return CGFloat((closed.measure(maxWidth: 0)?.width ?? 0) - (alone.measure(maxWidth: 0)?.width ?? 0))
    }

    // MARK: - Places

    func line(at offset: Int) -> Line {
        lines.last { $0.range.location <= offset } ?? lines[0]
    }

    /// Whether a line that ran out of room ends at `offset`, where the next one starts.
    func wraps(at offset: Int) -> Bool {
        lines.contains { $0.range.upperBound == offset && $0.next == offset && offset < text.length }
    }

    func index(at offset: Int, isAtLineEnd: Bool) -> Int {
        let index = lines.lastIndex { $0.range.location <= offset } ?? 0
        return isAtLineEnd && index > 0 && wraps(at: offset) ? index - 1 : index
    }

    func x(of offset: Int, isAtLineEnd: Bool = false) -> CGFloat {
        let line = lines[index(at: offset, isAtLineEnd: isAtLineEnd)]
        return line.origin.x + advance(line, to: offset)
    }

    func offset(at point: CGPoint) -> Int {
        let line = lines.first { point.y < $0.origin.y + $0.height } ?? lines[lines.count - 1]
        let string = text.string as NSString
        var stops = [line.range.location]
        while let last = stops.last, last < line.range.upperBound {
            stops.append(string.rangeOfComposedCharacterSequence(at: last).upperBound)
        }
        // The end of a wrapped line is the start of the next one, which is where it would show.
        if line.next == line.range.upperBound, line.next < string.length, stops.count > 1 { stops.removeLast() }
        let x = point.x - line.origin.x
        var (low, high) = (0, stops.count - 1)
        while low < high {
            let middle = (low + high) / 2
            if (advance(line, to: stops[middle]) + advance(line, to: stops[middle + 1])) / 2 < x { low = middle + 1 } else { high = middle }
        }
        return stops[low]
    }

    /// One rectangle per line that `range` touches; a line it runs past is covered to the edge.
    func rects(for range: NSRange) -> [CGRect] {
        lines.compactMap { line in
            let (from, to) = (max(range.location, line.range.location), min(range.upperBound, line.next))
            guard from < to else { return nil }
            let start = line.origin.x + advance(line, to: from)
            let end = range.upperBound >= line.next && line.next > line.range.location && line.next < text.length && width.isFinite
                ? width : line.origin.x + advance(line, to: to)
            return CGRect(x: start, y: line.origin.y, width: end - start, height: line.height)
        }
    }
}

/// Draws a `_TextLayout`, one text layer per line.
@MainActor
final class _TextLinesView: UIView {
    private var lineLayers: [CALayer] = []

    func show(_ layout: _TextLayout?) {
        let lines = layout?.lines.filter { $0.range.length > 0 } ?? []
        while lineLayers.count > lines.count { lineLayers.removeLast().removeFromSuperlayer() }
        while lineLayers.count < lines.count {
            let line = CALayer(openPeachKind: UInt32(OP_KIND_TEXT))
            line.contentsScale = layer.contentsScale
            layer.addSublayer(line)
            lineLayers.append(line)
        }
        guard let layout else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        traitCollection.performAsCurrent {
            for (line, target) in zip(lines, lineLayers) {
                let paragraph = layout.paragraph(line.range)
                target.openPeachContent = .text(OPCommitText(paragraph))
                // One point more than measured, so that rounding never clips the last glyph.
                target.frame = CGRect(origin: line.origin, size: CGSize(width: line.width.rounded(.up) + 1, height: line.height))
            }
        }
        CATransaction.commit()
    }
}

// MARK: - Measuring strings

public struct NSStringDrawingOptions: OptionSet, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    /// NSStringDrawing.h
    public static let usesLineFragmentOrigin = NSStringDrawingOptions(rawValue: 1 << 0)
    public static let usesFontLeading = NSStringDrawingOptions(rawValue: 1 << 1)
    public static let usesDeviceMetrics = NSStringDrawingOptions(rawValue: 1 << 3)
    public static let truncatesLastVisibleLine = NSStringDrawingOptions(rawValue: 1 << 5)
}

open class NSStringDrawingContext: NSObject {
    open var minimumScaleFactor: CGFloat = 0
    public internal(set) var actualScaleFactor: CGFloat = 1
    public internal(set) var totalBounds = CGRect.zero
}

public extension NSAttributedString {
    /// The text on as many lines as it has breaks.
    @MainActor
    func size() -> CGSize {
        length == 0 ? .zero : _TextLayout(self, width: 0, emptyFont: .systemFont(ofSize: 12)).size
    }

    @MainActor
    func boundingRect(with size: CGSize, options: NSStringDrawingOptions = [], context: NSStringDrawingContext?) -> CGRect {
        guard length > 0 else { return .zero }
        let wraps = options.contains(.usesLineFragmentOrigin)
        let layout = _TextLayout(self, width: wraps ? size.width : 0, emptyFont: .systemFont(ofSize: 12), maximumLines: wraps ? 0 : 1)
        // Without the line fragment origin the rectangle hangs from the baseline.
        let ascender = (attribute(.font, at: 0, effectiveRange: nil) as? UIFont)?.ascender ?? 0
        let bounds = CGRect(origin: CGPoint(x: 0, y: wraps ? 0 : -ascender), size: layout.size)
        context?.totalBounds = bounds
        return bounds
    }
}

public extension NSString {
    @MainActor
    func size(withAttributes attrs: [NSAttributedString.Key: Any]? = nil) -> CGSize {
        NSAttributedString(string: self as String, attributes: attrs).size()
    }

    @MainActor
    func boundingRect(
        with size: CGSize, options: NSStringDrawingOptions = [], attributes: [NSAttributedString.Key: Any]? = nil,
        context: NSStringDrawingContext?
    ) -> CGRect {
        NSAttributedString(string: self as String, attributes: attributes)
            .boundingRect(with: size, options: options, context: context)
    }
}
