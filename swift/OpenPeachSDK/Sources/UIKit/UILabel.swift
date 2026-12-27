import CoreGraphics
import CoreText
import Foundation
internal import OpenPeachCommit
import QuartzCore

/// Clean-room UILabel backed by an `OP_KIND_TEXT` layer and `OPCommitContent.text`.
@MainActor
open class UILabel: UIView {
    open override class var openPeachLayerKind: UInt32 { UInt32(OP_KIND_TEXT) }

    // MARK: - Stored Backing State

    private var _text: String?
    private var _attributedText: NSAttributedString?
    public var _hasExplicitAttributedText: Bool { _attributedText != nil }
    private var _font: UIFont = .systemFont(ofSize: UIFont.labelFontSize)
    private var _textColor: UIColor = .label
    /// Extra inter-line spacing from semantic Dynamic Type TextStyles (e.g. `.caption`, `.subheadline`).
    public var _defaultLineSpacing: CGFloat = 0 {
        didSet {
            guard abs(_defaultLineSpacing - oldValue) > 1e-4 else { return }
            invalidateIntrinsicContentSize()
            updateTextContent()
        }
    }

    // MARK: - Text Content Properties

    open var text: String? {
        get { _attributedText?.string ?? _text }
        set {
            _attributedText = nil
            _text = newValue
            invalidateIntrinsicContentSize()
            updateTextContent()
        }
    }

    open var attributedText: NSAttributedString? {
        get {
            if let attributed = _attributedText {
                return attributed
            }
            guard let plain = _text else { return nil }
            let paragraphStyle = NSMutableParagraphStyle()
            paragraphStyle.alignment = textAlignment
            paragraphStyle.lineBreakMode = lineBreakMode
            return NSAttributedString(
                string: plain,
                attributes: [
                    .font: _font,
                    .foregroundColor: _textColor,
                    .paragraphStyle: paragraphStyle,
                ]
            )
        }
        set {
            _attributedText = newValue?.copy() as? NSAttributedString
            _text = newValue?.string
            invalidateIntrinsicContentSize()
            updateTextContent()
        }
    }

    open var font: UIFont! {
        get { _font }
        set {
            _font = newValue ?? .systemFont(ofSize: UIFont.labelFontSize)
            invalidateIntrinsicContentSize()
            updateTextContent()
        }
    }

    open var textColor: UIColor! {
        get { _textColor }
        set {
            _textColor = newValue ?? .label
            updateTextContent()
        }
    }

    open var textAlignment: NSTextAlignment = .natural {
        didSet {
            guard textAlignment != oldValue else { return }
            updateTextContent()
        }
    }

    open var numberOfLines: Int = 1 {
        didSet {
            guard numberOfLines != oldValue else { return }
            invalidateIntrinsicContentSize()
            updateTextContent()
        }
    }

    open var lineBreakMode: NSLineBreakMode = .byTruncatingTail {
        didSet {
            guard lineBreakMode != oldValue else { return }
            invalidateIntrinsicContentSize()
            updateTextContent()
        }
    }

    open var adjustsFontSizeToFitWidth: Bool = false {
        didSet {
            guard adjustsFontSizeToFitWidth != oldValue else { return }
            updateTextContent()
        }
    }

    open var minimumScaleFactor: CGFloat = 0 {
        didSet {
            guard minimumScaleFactor != oldValue else { return }
            if adjustsFontSizeToFitWidth {
                updateTextContent()
            }
        }
    }

    open var preferredMaxLayoutWidth: CGFloat = 0 {
        didSet {
            guard preferredMaxLayoutWidth != oldValue else { return }
            invalidateIntrinsicContentSize()
        }
    }

    open var isEnabled: Bool = true
    open var isHighlighted: Bool = false {
        didSet {
            guard isHighlighted != oldValue else { return }
            updateTextContent()
        }
    }
    open var highlightedTextColor: UIColor? {
        didSet {
            if isHighlighted {
                updateTextContent()
            }
        }
    }

    // MARK: - Initialization

    public override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        isOpaque = false
    }

    // MARK: - Geometry & Trait Updates

    open override var frame: CGRect {
        didSet {
            if adjustsFontSizeToFitWidth && frame.size != oldValue.size {
                updateTextContent()
            }
        }
    }

    open override var bounds: CGRect {
        didSet {
            if adjustsFontSizeToFitWidth && bounds.size != oldValue.size {
                updateTextContent()
            }
        }
    }

    open override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        updateTextContent()
    }

    // MARK: - Sizing

    open override var intrinsicContentSize: CGSize {
        let paragraph = makeParagraph(applyScaleToFit: false)
        guard !paragraph.isEmpty else { return .zero }
        let maxWidth: Double = (numberOfLines != 1 && preferredMaxLayoutWidth > 0)
            ? Double(preferredMaxLayoutWidth)
            : 0
        guard let metrics = paragraph.measure(maxWidth: maxWidth) else {
            return .zero
        }
        return CGSize(width: CGFloat(metrics.width), height: CGFloat(metrics.height))
    }

    public var _openPeachLineSpacing: CGFloat = 0 {
        didSet {
            if abs(_openPeachLineSpacing - oldValue) > 1e-6 {
                updateTextContent()
            }
        }
    }

    open override func sizeThatFits(_ size: CGSize) -> CGSize {
        let paragraph = makeParagraph(applyScaleToFit: false)
        guard !paragraph.isEmpty else { return .zero }
        let maxWidth: Double
        if size.width > 0 && size.width.isFinite && size.width < CGFloat.greatestFiniteMagnitude {
            maxWidth = Double(size.width)
        } else {
            maxWidth = 0
        }
        guard let metrics = paragraph.measure(maxWidth: maxWidth) else {
            return .zero
        }
        return CGSize(width: CGFloat(metrics.width), height: CGFloat(metrics.height))
    }

    // MARK: - Paragraph & Commit Sync

    private var effectiveTextColor: UIColor {
        if isHighlighted, let highlightedTextColor {
            return highlightedTextColor
        }
        return _textColor
    }

    private func makeParagraph(applyScaleToFit: Bool) -> _CTParagraph {
        let resolvedColor = effectiveTextColor.resolvedColor(with: traitCollection)
        let colorComponents = resolvedColor.cgColor.extendedSRGBComponents
        let lines = max(0, numberOfLines)

        var paragraph: _CTParagraph
        if let attributed = _attributedText {
            var built: _CTParagraph!
            traitCollection.performAsCurrent {
                built = _CTParagraph(
                    attributed,
                    font: _font,
                    color: colorComponents,
                    alignment: textAlignment,
                    lineBreakMode: lineBreakMode,
                    numberOfLines: lines
                )
            }
            paragraph = built
        } else if let plain = _text, !plain.isEmpty {
            let run = _CTTextRun(
                text: plain,
                fontFamily: _font._family,
                fontSize: Double(_font._size),
                fontWeight: Double(_font._weight),
                fontTraits: _font._traits,
                color: colorComponents,
                kern: 0,
                underlineStyle: 0,
                strikethroughStyle: 0,
                baselineOffset: 0
            )
            paragraph = _CTParagraph(
                alignment: textAlignment,
                lineBreakMode: lineBreakMode,
                numberOfLines: lines,
                lineSpacing: Double(_openPeachLineSpacing > 0 ? _openPeachLineSpacing : _defaultLineSpacing),
                minimumLineHeight: 0,
                maximumLineHeight: 0,
                lineHeightMultiple: 0,
                runs: [run]
            )
        } else {
            return _CTParagraph(
                alignment: textAlignment,
                lineBreakMode: lineBreakMode,
                numberOfLines: lines,
                lineSpacing: 0,
                minimumLineHeight: 0,
                maximumLineHeight: 0,
                lineHeightMultiple: 0,
                runs: []
            )
        }

        if applyScaleToFit,
           adjustsFontSizeToFitWidth,
           lines == 1,
           minimumScaleFactor > 0,
           minimumScaleFactor < 1,
           bounds.width > 0,
           !paragraph.isEmpty,
           let unconstrained = paragraph.measure(maxWidth: 0),
           unconstrained.width > Double(bounds.width),
           unconstrained.width > 0
        {
            let scale = max(Double(minimumScaleFactor), min(1.0, Double(bounds.width) / unconstrained.width))
            for idx in paragraph.runs.indices {
                paragraph.runs[idx].fontSize *= scale
            }
        }

        return paragraph
    }

    private func updateTextContent() {
        let paragraph = makeParagraph(applyScaleToFit: true)
        guard !paragraph.isEmpty else {
            layer.openPeachContent = .none
            return
        }
        let commitRuns = paragraph.runs.map { run in
            OPCommitTextRun(
                text: run.text,
                fontFamily: run.fontFamily,
                fontSize: run.fontSize,
                fontWeight: run.fontWeight,
                fontTraits: run.fontTraits,
                color: (
                    run.color.count > 0 ? run.color[0] : 0,
                    run.color.count > 1 ? run.color[1] : 0,
                    run.color.count > 2 ? run.color[2] : 0,
                    run.color.count > 3 ? run.color[3] : 1
                ),
                kern: run.kern,
                underlineStyle: run.underlineStyle,
                strikethroughStyle: run.strikethroughStyle,
                baselineOffset: run.baselineOffset
            )
        }
        layer.openPeachContent = .text(OPCommitText(
            alignment: UInt32(paragraph.alignment.rawValue),
            lineBreakMode: UInt32(paragraph.lineBreakMode.rawValue),
            numberOfLines: UInt32(max(0, paragraph.numberOfLines)),
            lineSpacing: paragraph.lineSpacing,
            minimumLineHeight: paragraph.minimumLineHeight,
            maximumLineHeight: paragraph.maximumLineHeight,
            lineHeightMultiple: paragraph.lineHeightMultiple,
            runs: commitRuns
        ))
    }
}
