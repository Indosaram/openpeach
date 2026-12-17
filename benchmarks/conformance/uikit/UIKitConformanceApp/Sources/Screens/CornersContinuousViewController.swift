import UIKit

final class CornersContinuousViewController: UIViewController {
    private let headerLabel = UILabel()
    private let circularBox = UIView()
    private let circularLabel = UILabel()
    private let continuousBox = UIView()
    private let continuousLabel = UILabel()
    private var maskedCards: [(box: UIView, label: UILabel)] = []
    private let pillBox = UIView()
    private let pillLabel = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.accessibilityIdentifier = "conformance-screen-05-corners-continuous"
        view.backgroundColor = .systemBackground

        headerLabel.text = "05 · Corner Curves & Masked Corners"
        headerLabel.font = UIFont.systemFont(ofSize: 20, weight: .bold)
        headerLabel.textColor = .label
        view.addSubview(headerLabel)

        circularBox.backgroundColor = UIColor(red: 0.16, green: 0.48, blue: 0.96, alpha: 1.0)
        circularBox.layer.cornerRadius = 40
        circularBox.layer.cornerCurve = .circular
        circularLabel.text = ".circular\nr = 40"
        circularLabel.numberOfLines = 2
        circularLabel.textAlignment = .center
        circularLabel.font = UIFont.systemFont(ofSize: 15, weight: .bold)
        circularLabel.textColor = .white
        circularBox.addSubview(circularLabel)
        view.addSubview(circularBox)

        continuousBox.backgroundColor = UIColor(red: 0.48, green: 0.28, blue: 0.92, alpha: 1.0)
        continuousBox.layer.cornerRadius = 40
        continuousBox.layer.cornerCurve = .continuous
        continuousLabel.text = ".continuous\nr = 40"
        continuousLabel.numberOfLines = 2
        continuousLabel.textAlignment = .center
        continuousLabel.font = UIFont.systemFont(ofSize: 15, weight: .bold)
        continuousLabel.textColor = .white
        continuousBox.addSubview(continuousLabel)
        view.addSubview(continuousBox)

        let maskedSpecs: [(String, CACornerMask, UIColor)] = [
            (
                "Top Corners Only",
                [.layerMinXMinYCorner, .layerMaxXMinYCorner],
                UIColor(red: 0.14, green: 0.68, blue: 0.48, alpha: 1.0)
            ),
            (
                "Bottom Corners Only",
                [.layerMinXMaxYCorner, .layerMaxXMaxYCorner],
                UIColor(red: 0.92, green: 0.50, blue: 0.16, alpha: 1.0)
            ),
            (
                "Diagonal Corners (TL + BR)",
                [.layerMinXMinYCorner, .layerMaxXMaxYCorner],
                UIColor(red: 0.86, green: 0.24, blue: 0.42, alpha: 1.0)
            ),
        ]

        for (title, mask, color) in maskedSpecs {
            let box = UIView()
            box.backgroundColor = color
            box.layer.cornerRadius = 28
            box.layer.cornerCurve = .continuous
            box.layer.maskedCorners = mask

            let label = UILabel()
            label.text = title
            label.font = UIFont.systemFont(ofSize: 15, weight: .semibold)
            label.textColor = .white
            label.textAlignment = .center
            box.addSubview(label)

            view.addSubview(box)
            maskedCards.append((box, label))
        }

        pillBox.backgroundColor = .secondarySystemBackground
        pillBox.layer.cornerRadius = 32
        pillBox.layer.cornerCurve = .continuous
        pillBox.layer.borderWidth = 3
        pillBox.layer.borderColor = UIColor.systemBlue.cgColor
        pillLabel.text = "Bordered Capsule (r = 32, border = 3)"
        pillLabel.font = UIFont.systemFont(ofSize: 15, weight: .semibold)
        pillLabel.textColor = .label
        pillLabel.textAlignment = .center
        pillBox.addSubview(pillLabel)
        view.addSubview(pillBox)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let safe = view.safeAreaInsets
        let margin: CGFloat = 20
        let contentWidth = view.bounds.width - margin * 2
        var y = safe.top + 16

        headerLabel.frame = CGRect(x: margin, y: y, width: contentWidth, height: 28)
        y += 44

        let gap: CGFloat = 16
        let squareSide = (contentWidth - gap) / 2
        circularBox.frame = CGRect(x: margin, y: y, width: squareSide, height: squareSide)
        circularLabel.frame = CGRect(x: 12, y: (squareSide - 44) / 2, width: squareSide - 24, height: 44)

        continuousBox.frame = CGRect(x: margin + squareSide + gap, y: y, width: squareSide, height: squareSide)
        continuousLabel.frame = CGRect(x: 12, y: (squareSide - 44) / 2, width: squareSide - 24, height: 44)

        y += squareSide + 22

        let cardHeight: CGFloat = 84
        for entry in maskedCards {
            entry.box.frame = CGRect(x: margin, y: y, width: contentWidth, height: cardHeight)
            entry.label.frame = CGRect(x: 16, y: (cardHeight - 24) / 2, width: contentWidth - 32, height: 24)
            y += cardHeight + 16
        }

        pillBox.frame = CGRect(x: margin, y: y + 4, width: contentWidth, height: 64)
        pillLabel.frame = CGRect(x: 16, y: 20, width: contentWidth - 32, height: 24)
    }
}
