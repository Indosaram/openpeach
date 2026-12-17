import UIKit

final class ScrollViewFixtureViewController: UIViewController {
    private let screenId: String
    private let verticalOffset: CGFloat
    private let horizontalOffset: CGFloat

    private let headerLabel = UILabel()
    private let outerScrollView = UIScrollView()
    private let nestedScrollView = UIScrollView()
    private var rowViews: [(card: UIView, title: UILabel, subtitle: UILabel)] = []
    private var chipViews: [(chip: UIView, label: UILabel)] = []
    private var didApplyInitialOffsets = false

    init(screenId: String, verticalOffset: CGFloat, horizontalOffset: CGFloat) {
        self.screenId = screenId
        self.verticalOffset = verticalOffset
        self.horizontalOffset = horizontalOffset
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.accessibilityIdentifier = "conformance-screen-\(screenId)"
        view.backgroundColor = .systemBackground

        headerLabel.text = verticalOffset == 0
            ? "03 · Nested UIScrollView (Rest)"
            : "04 · Nested UIScrollView (Scrolled)"
        headerLabel.font = UIFont.systemFont(ofSize: 20, weight: .bold)
        headerLabel.textColor = .label
        view.addSubview(headerLabel)

        outerScrollView.backgroundColor = .secondarySystemBackground
        outerScrollView.layer.cornerRadius = 16
        outerScrollView.layer.cornerCurve = .continuous
        outerScrollView.showsVerticalScrollIndicator = false
        outerScrollView.showsHorizontalScrollIndicator = false
        outerScrollView.contentInsetAdjustmentBehavior = .never
        view.addSubview(outerScrollView)

        nestedScrollView.backgroundColor = .tertiarySystemBackground
        nestedScrollView.layer.cornerRadius = 12
        nestedScrollView.layer.cornerCurve = .continuous
        nestedScrollView.showsVerticalScrollIndicator = false
        nestedScrollView.showsHorizontalScrollIndicator = false
        nestedScrollView.contentInsetAdjustmentBehavior = .never

        let chipColors: [UIColor] = [
            .systemBlue, .systemGreen, .systemOrange, .systemPurple, .systemPink, .systemTeal,
        ]
        let chipNames = ["Tile A", "Tile B", "Tile C", "Tile D", "Tile E", "Tile F"]
        for (idx, name) in chipNames.enumerated() {
            let chip = UIView()
            chip.backgroundColor = chipColors[idx % chipColors.count]
            chip.layer.cornerRadius = 10
            chip.layer.cornerCurve = .continuous

            let label = UILabel()
            label.text = name
            label.font = UIFont.systemFont(ofSize: 15, weight: .bold)
            label.textColor = .white
            label.textAlignment = .center
            chip.addSubview(label)

            nestedScrollView.addSubview(chip)
            chipViews.append((chip, label))
        }

        let palette: [UIColor] = [
            UIColor(red: 0.90, green: 0.95, blue: 1.00, alpha: 1.0),
            UIColor(red: 0.91, green: 0.98, blue: 0.93, alpha: 1.0),
            UIColor(red: 1.00, green: 0.95, blue: 0.89, alpha: 1.0),
            UIColor(red: 0.96, green: 0.92, blue: 1.00, alpha: 1.0),
        ]

        for i in 1...12 {
            let card = UIView()
            card.backgroundColor = palette[(i - 1) % palette.count]
            card.layer.cornerRadius = 12
            card.layer.cornerCurve = .continuous

            let title = UILabel()
            title.text = "Row \(i) · Vertical Item"
            title.font = UIFont.systemFont(ofSize: 16, weight: .semibold)
            title.textColor = .label
            card.addSubview(title)

            let subtitle = UILabel()
            subtitle.text = "Deterministic scroll content block #\(i)"
            subtitle.font = UIFont.systemFont(ofSize: 13, weight: .regular)
            subtitle.textColor = .secondaryLabel
            card.addSubview(subtitle)

            outerScrollView.addSubview(card)
            rowViews.append((card, title, subtitle))
        }

        outerScrollView.addSubview(nestedScrollView)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let safe = view.safeAreaInsets
        let margin: CGFloat = 20
        let contentWidth = view.bounds.width - margin * 2

        headerLabel.frame = CGRect(x: margin, y: safe.top + 16, width: contentWidth, height: 28)

        let scrollTop = safe.top + 56
        let scrollHeight = view.bounds.height - scrollTop - safe.bottom - 20
        outerScrollView.frame = CGRect(x: margin, y: scrollTop, width: contentWidth, height: scrollHeight)

        let innerMargin: CGFloat = 14
        let itemWidth = contentWidth - innerMargin * 2
        let rowHeight: CGFloat = 74
        let nestedHeight: CGFloat = 104
        var y: CGFloat = innerMargin

        for (index, row) in rowViews.enumerated() {
            if index == 3 {
                nestedScrollView.frame = CGRect(x: innerMargin, y: y, width: itemWidth, height: nestedHeight)
                let chipW: CGFloat = 110
                let chipH: CGFloat = 76
                let chipGap: CGFloat = 12
                var cx: CGFloat = 14
                for chipEntry in chipViews {
                    chipEntry.chip.frame = CGRect(x: cx, y: 14, width: chipW, height: chipH)
                    chipEntry.label.frame = CGRect(x: 8, y: 24, width: chipW - 16, height: 28)
                    cx += chipW + chipGap
                }
                nestedScrollView.contentSize = CGSize(width: cx + 2, height: nestedHeight)
                y += nestedHeight + 12
            }

            row.card.frame = CGRect(x: innerMargin, y: y, width: itemWidth, height: rowHeight)
            row.title.frame = CGRect(x: 14, y: 14, width: itemWidth - 28, height: 22)
            row.subtitle.frame = CGRect(x: 14, y: 40, width: itemWidth - 28, height: 18)
            y += rowHeight + 12
        }

        outerScrollView.contentSize = CGSize(width: contentWidth, height: y + 4)

        if !didApplyInitialOffsets {
            didApplyInitialOffsets = true
            outerScrollView.setContentOffset(CGPoint(x: 0, y: verticalOffset), animated: false)
            nestedScrollView.setContentOffset(CGPoint(x: horizontalOffset, y: 0), animated: false)
        }
    }
}
