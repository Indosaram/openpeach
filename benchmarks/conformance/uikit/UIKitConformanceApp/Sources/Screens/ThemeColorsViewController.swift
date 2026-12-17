import UIKit

final class ThemeColorsViewController: UIViewController {
    private let screenId: String
    private let modeTitle: String
    private let targetStyle: UIUserInterfaceStyle

    private let headerLabel = UILabel()
    private let subtitleLabel = UILabel()
    private let surfaceCard = UIView()
    private let primaryTextLabel = UILabel()
    private let secondaryTextLabel = UILabel()
    private let tertiaryTextLabel = UILabel()
    private let separatorView = UIView()
    private let nestedSurface = UIView()
    private let nestedLabel = UILabel()
    private var swatches: [(tile: UIView, label: UILabel)] = []

    init(screenId: String, modeTitle: String, interfaceStyle: UIUserInterfaceStyle) {
        self.screenId = screenId
        self.modeTitle = modeTitle
        self.targetStyle = interfaceStyle
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = targetStyle
        view.accessibilityIdentifier = "conformance-screen-\(screenId)"
        view.backgroundColor = .systemBackground

        headerLabel.text = "System Semantic Colors · \(modeTitle)"
        headerLabel.font = UIFont.systemFont(ofSize: 20, weight: .bold)
        headerLabel.textColor = .label
        view.addSubview(headerLabel)

        subtitleLabel.text = "Dynamic UIKit trait-collection colors"
        subtitleLabel.font = UIFont.systemFont(ofSize: 14, weight: .regular)
        subtitleLabel.textColor = .secondaryLabel
        view.addSubview(subtitleLabel)

        surfaceCard.backgroundColor = .secondarySystemBackground
        surfaceCard.layer.cornerRadius = 16
        surfaceCard.layer.cornerCurve = .continuous

        primaryTextLabel.text = "UIColor.label (Primary)"
        primaryTextLabel.font = UIFont.systemFont(ofSize: 16, weight: .semibold)
        primaryTextLabel.textColor = .label
        surfaceCard.addSubview(primaryTextLabel)

        secondaryTextLabel.text = "UIColor.secondaryLabel (Secondary)"
        secondaryTextLabel.font = UIFont.systemFont(ofSize: 14, weight: .regular)
        secondaryTextLabel.textColor = .secondaryLabel
        surfaceCard.addSubview(secondaryTextLabel)

        tertiaryTextLabel.text = "UIColor.tertiaryLabel (Tertiary)"
        tertiaryTextLabel.font = UIFont.systemFont(ofSize: 13, weight: .regular)
        tertiaryTextLabel.textColor = .tertiaryLabel
        surfaceCard.addSubview(tertiaryTextLabel)

        separatorView.backgroundColor = .separator
        surfaceCard.addSubview(separatorView)

        nestedSurface.backgroundColor = .tertiarySystemBackground
        nestedSurface.layer.cornerRadius = 10
        nestedSurface.layer.cornerCurve = .continuous
        nestedLabel.text = "tertiarySystemBackground"
        nestedLabel.font = UIFont.systemFont(ofSize: 13, weight: .medium)
        nestedLabel.textColor = .label
        nestedLabel.textAlignment = .center
        nestedSurface.addSubview(nestedLabel)
        surfaceCard.addSubview(nestedSurface)

        view.addSubview(surfaceCard)

        let swatchSpecs: [(String, UIColor)] = [
            ("systemBlue", .systemBlue),
            ("systemGreen", .systemGreen),
            ("systemOrange", .systemOrange),
            ("systemRed", .systemRed),
            ("systemPurple", .systemPurple),
            ("systemIndigo", .systemIndigo),
        ]

        for (name, color) in swatchSpecs {
            let tile = UIView()
            tile.backgroundColor = color
            tile.layer.cornerRadius = 12
            tile.layer.cornerCurve = .continuous

            let label = UILabel()
            label.text = name
            label.font = UIFont.systemFont(ofSize: 13, weight: .bold)
            label.textColor = .white
            label.textAlignment = .center
            tile.addSubview(label)

            view.addSubview(tile)
            swatches.append((tile, label))
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let safe = view.safeAreaInsets
        let margin: CGFloat = 20
        let contentWidth = view.bounds.width - margin * 2
        var y = safe.top + 16

        headerLabel.frame = CGRect(x: margin, y: y, width: contentWidth, height: 28)
        y += 30
        subtitleLabel.frame = CGRect(x: margin, y: y, width: contentWidth, height: 20)
        y += 34

        surfaceCard.frame = CGRect(x: margin, y: y, width: contentWidth, height: 186)
        primaryTextLabel.frame = CGRect(x: 16, y: 16, width: contentWidth - 32, height: 22)
        secondaryTextLabel.frame = CGRect(x: 16, y: 44, width: contentWidth - 32, height: 20)
        tertiaryTextLabel.frame = CGRect(x: 16, y: 68, width: contentWidth - 32, height: 18)
        separatorView.frame = CGRect(x: 16, y: 98, width: contentWidth - 32, height: 1)
        nestedSurface.frame = CGRect(x: 16, y: 112, width: contentWidth - 32, height: 56)
        nestedLabel.frame = CGRect(x: 12, y: 18, width: contentWidth - 56, height: 20)
        y += 206

        let cols = 2
        let gap: CGFloat = 12
        let tileWidth = (contentWidth - gap) / CGFloat(cols)
        let tileHeight: CGFloat = 86

        for (idx, swatch) in swatches.enumerated() {
            let row = idx / cols
            let col = idx % cols
            let tx = margin + CGFloat(col) * (tileWidth + gap)
            let ty = y + CGFloat(row) * (tileHeight + gap)
            swatch.tile.frame = CGRect(x: tx, y: ty, width: tileWidth, height: tileHeight)
            swatch.label.frame = CGRect(x: 8, y: (tileHeight - 20) / 2, width: tileWidth - 16, height: 20)
        }
    }
}
