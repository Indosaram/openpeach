import UIKit

final class LabelsLineBreakViewController: UIViewController {
    private let headerLabel = UILabel()
    private var cards: [(container: UIView, caption: UILabel, sample: UILabel, height: CGFloat)] = []

    override func viewDidLoad() {
        super.viewDidLoad()
        view.accessibilityIdentifier = "conformance-screen-01-labels-linebreak"
        view.backgroundColor = .systemBackground

        headerLabel.text = "01 · UILabel Line Break Modes"
        headerLabel.font = UIFont.systemFont(ofSize: 22, weight: .bold)
        headerLabel.textColor = .label
        view.addSubview(headerLabel)

        let longText = "OpenPeach renders UIKit labels with exact line wrapping, truncation, and clipping behavior across single-line and multi-line layouts."

        addCard(
            caption: "numberOfLines = 0 · byWordWrapping",
            text: longText,
            numberOfLines: 0,
            lineBreakMode: .byWordWrapping,
            alignment: .left,
            font: UIFont.systemFont(ofSize: 15, weight: .regular),
            height: 112
        )
        addCard(
            caption: "numberOfLines = 1 · byTruncatingTail",
            text: longText,
            numberOfLines: 1,
            lineBreakMode: .byTruncatingTail,
            alignment: .left,
            font: UIFont.systemFont(ofSize: 15, weight: .medium),
            height: 76
        )
        addCard(
            caption: "numberOfLines = 2 · byTruncatingTail",
            text: longText,
            numberOfLines: 2,
            lineBreakMode: .byTruncatingTail,
            alignment: .left,
            font: UIFont.systemFont(ofSize: 15, weight: .regular),
            height: 94
        )
        addCard(
            caption: "numberOfLines = 1 · byClipping",
            text: longText,
            numberOfLines: 1,
            lineBreakMode: .byClipping,
            alignment: .left,
            font: UIFont.systemFont(ofSize: 15, weight: .semibold),
            height: 76
        )
        addCard(
            caption: "numberOfLines = 2 · byWordWrapping · centered",
            text: "Centered multi-line text wraps cleanly on word boundaries inside its box.",
            numberOfLines: 2,
            lineBreakMode: .byWordWrapping,
            alignment: .center,
            font: UIFont.systemFont(ofSize: 15, weight: .regular),
            height: 94
        )
        addCard(
            caption: "numberOfLines = 1 · right aligned",
            text: "Right-aligned label",
            numberOfLines: 1,
            lineBreakMode: .byTruncatingTail,
            alignment: .right,
            font: UIFont.systemFont(ofSize: 16, weight: .bold),
            height: 76
        )
    }

    private func addCard(
        caption: String,
        text: String,
        numberOfLines: Int,
        lineBreakMode: NSLineBreakMode,
        alignment: NSTextAlignment,
        font: UIFont,
        height: CGFloat
    ) {
        let container = UIView()
        container.backgroundColor = .secondarySystemBackground
        container.layer.cornerRadius = 12
        container.layer.cornerCurve = .continuous

        let captionLabel = UILabel()
        captionLabel.text = caption
        captionLabel.font = UIFont.systemFont(ofSize: 12, weight: .semibold)
        captionLabel.textColor = .secondaryLabel
        captionLabel.numberOfLines = 1
        container.addSubview(captionLabel)

        let sampleLabel = UILabel()
        sampleLabel.text = text
        sampleLabel.font = font
        sampleLabel.textColor = .label
        sampleLabel.numberOfLines = numberOfLines
        sampleLabel.lineBreakMode = lineBreakMode
        sampleLabel.textAlignment = alignment
        container.addSubview(sampleLabel)

        view.addSubview(container)
        cards.append((container, captionLabel, sampleLabel, height))
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let safe = view.safeAreaInsets
        let margin: CGFloat = 20
        let contentWidth = view.bounds.width - margin * 2
        var y = safe.top + 16

        headerLabel.frame = CGRect(x: margin, y: y, width: contentWidth, height: 30)
        y += 44

        for card in cards {
            card.container.frame = CGRect(x: margin, y: y, width: contentWidth, height: card.height)
            card.caption.frame = CGRect(x: 14, y: 10, width: contentWidth - 28, height: 16)
            card.sample.frame = CGRect(x: 14, y: 30, width: contentWidth - 28, height: card.height - 40)
            y += card.height + 12
        }
    }
}
