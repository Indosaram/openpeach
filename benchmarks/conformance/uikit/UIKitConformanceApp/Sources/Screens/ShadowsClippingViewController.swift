import UIKit

final class ShadowsClippingViewController: UIViewController {
    private let headerLabel = UILabel()

    private let softShadowCard = UIView()
    private let softShadowLabel = UILabel()

    private let coloredShadowCard = UIView()
    private let coloredShadowLabel = UILabel()

    private let clippedCard = UIView()
    private let clippedBadge = UIView()
    private let clippedLabel = UILabel()

    private let comboShadowWrapper = UIView()
    private let comboClippedInner = UIView()
    private let comboStripe = UIView()
    private let comboLabel = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.accessibilityIdentifier = "conformance-screen-06-shadows-clipping"
        view.backgroundColor = UIColor(red: 0.95, green: 0.96, blue: 0.98, alpha: 1.0)

        headerLabel.text = "06 · Drop Shadows & Clipping"
        headerLabel.font = UIFont.systemFont(ofSize: 22, weight: .bold)
        headerLabel.textColor = .label
        view.addSubview(headerLabel)

        softShadowCard.backgroundColor = .white
        softShadowCard.layer.cornerRadius = 18
        softShadowCard.layer.cornerCurve = .continuous
        softShadowCard.layer.shadowColor = UIColor.black.cgColor
        softShadowCard.layer.shadowOpacity = 0.24
        softShadowCard.layer.shadowRadius = 14
        softShadowCard.layer.shadowOffset = CGSize(width: 0, height: 8)
        softShadowCard.layer.masksToBounds = false
        softShadowLabel.text = "Soft Drop Shadow (r=14, dy=8, opacity=0.24)"
        softShadowLabel.font = UIFont.systemFont(ofSize: 14, weight: .semibold)
        softShadowLabel.textColor = .label
        softShadowCard.addSubview(softShadowLabel)
        view.addSubview(softShadowCard)

        coloredShadowCard.backgroundColor = .white
        coloredShadowCard.layer.cornerRadius = 18
        coloredShadowCard.layer.cornerCurve = .continuous
        coloredShadowCard.layer.shadowColor = UIColor.systemBlue.cgColor
        coloredShadowCard.layer.shadowOpacity = 0.45
        coloredShadowCard.layer.shadowRadius = 6
        coloredShadowCard.layer.shadowOffset = CGSize(width: 8, height: 10)
        coloredShadowCard.layer.masksToBounds = false
        coloredShadowLabel.text = "Offset Blue Shadow (r=6, dx=8, dy=10)"
        coloredShadowLabel.font = UIFont.systemFont(ofSize: 14, weight: .semibold)
        coloredShadowLabel.textColor = .systemBlue
        coloredShadowCard.addSubview(coloredShadowLabel)
        view.addSubview(coloredShadowCard)

        clippedCard.backgroundColor = .white
        clippedCard.layer.cornerRadius = 24
        clippedCard.layer.cornerCurve = .continuous
        clippedCard.layer.masksToBounds = true
        clippedCard.layer.borderWidth = 1.5
        clippedCard.layer.borderColor = UIColor.systemGray4.cgColor

        clippedBadge.backgroundColor = UIColor.systemOrange
        clippedBadge.layer.cornerRadius = 55
        clippedCard.addSubview(clippedBadge)

        clippedLabel.text = "masksToBounds = true\nOverflowing orange circle clipped cleanly"
        clippedLabel.numberOfLines = 2
        clippedLabel.font = UIFont.systemFont(ofSize: 14, weight: .semibold)
        clippedLabel.textColor = .label
        clippedCard.addSubview(clippedLabel)
        view.addSubview(clippedCard)

        comboShadowWrapper.backgroundColor = .clear
        comboShadowWrapper.layer.shadowColor = UIColor.black.cgColor
        comboShadowWrapper.layer.shadowOpacity = 0.30
        comboShadowWrapper.layer.shadowRadius = 12
        comboShadowWrapper.layer.shadowOffset = CGSize(width: 0, height: 6)
        comboShadowWrapper.layer.masksToBounds = false

        comboClippedInner.backgroundColor = .white
        comboClippedInner.layer.cornerRadius = 20
        comboClippedInner.layer.cornerCurve = .continuous
        comboClippedInner.layer.masksToBounds = true

        comboStripe.backgroundColor = UIColor.systemPurple
        comboClippedInner.addSubview(comboStripe)

        comboLabel.text = "Shadow Wrapper + Clipped Inner Container"
        comboLabel.font = UIFont.systemFont(ofSize: 14, weight: .semibold)
        comboLabel.textColor = .label
        comboClippedInner.addSubview(comboLabel)

        comboShadowWrapper.addSubview(comboClippedInner)
        view.addSubview(comboShadowWrapper)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let safe = view.safeAreaInsets
        let margin: CGFloat = 24
        let contentWidth = view.bounds.width - margin * 2
        var y = safe.top + 16

        headerLabel.frame = CGRect(x: margin, y: y, width: contentWidth, height: 30)
        y += 50

        softShadowCard.frame = CGRect(x: margin, y: y, width: contentWidth, height: 100)
        softShadowLabel.frame = CGRect(x: 18, y: 38, width: contentWidth - 36, height: 24)
        y += 126

        coloredShadowCard.frame = CGRect(x: margin, y: y, width: contentWidth, height: 100)
        coloredShadowLabel.frame = CGRect(x: 18, y: 38, width: contentWidth - 36, height: 24)
        y += 130

        clippedCard.frame = CGRect(x: margin, y: y, width: contentWidth, height: 120)
        clippedBadge.frame = CGRect(x: contentWidth - 70, y: -25, width: 110, height: 110)
        clippedLabel.frame = CGRect(x: 18, y: 36, width: contentWidth - 96, height: 48)
        y += 146

        comboShadowWrapper.frame = CGRect(x: margin, y: y, width: contentWidth, height: 120)
        comboClippedInner.frame = comboShadowWrapper.bounds
        comboStripe.frame = CGRect(x: 0, y: 0, width: 18, height: 120)
        comboLabel.frame = CGRect(x: 32, y: 48, width: contentWidth - 48, height: 24)
    }
}
