import UIKit

final class ImageContentModesViewController: UIViewController {
    private let headerLabel = UILabel()
    private var tiles: [(container: UIView, caption: UILabel, imageView: UIImageView)] = []

    override func viewDidLoad() {
        super.viewDidLoad()
        view.accessibilityIdentifier = "conformance-screen-02-image-contentmodes"
        view.backgroundColor = .systemBackground

        headerLabel.text = "02 · UIImageView Content Modes"
        headerLabel.font = UIFont.systemFont(ofSize: 22, weight: .bold)
        headerLabel.textColor = .label
        view.addSubview(headerLabel)

        let testImage = Self.makePatternImage(size: CGSize(width: 180, height: 90))

        let specs: [(String, UIView.ContentMode, Bool)] = [
            (".scaleToFill", .scaleToFill, true),
            (".scaleAspectFit", .scaleAspectFit, true),
            (".scaleAspectFill (clipsToBounds)", .scaleAspectFill, true),
            (".center (clipsToBounds)", .center, true),
        ]

        for (title, mode, clips) in specs {
            let container = UIView()
            container.backgroundColor = .secondarySystemBackground
            container.layer.cornerRadius = 14
            container.layer.cornerCurve = .continuous

            let caption = UILabel()
            caption.text = title
            caption.font = UIFont.systemFont(ofSize: 13, weight: .semibold)
            caption.textColor = .label
            caption.numberOfLines = 1
            container.addSubview(caption)

            let imageView = UIImageView(image: testImage)
            imageView.contentMode = mode
            imageView.clipsToBounds = clips
            imageView.backgroundColor = UIColor(red: 0.90, green: 0.92, blue: 0.95, alpha: 1.0)
            imageView.layer.borderWidth = 2
            imageView.layer.borderColor = UIColor.systemIndigo.cgColor
            container.addSubview(imageView)

            view.addSubview(container)
            tiles.append((container, caption, imageView))
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let safe = view.safeAreaInsets
        let margin: CGFloat = 20
        let contentWidth = view.bounds.width - margin * 2
        var y = safe.top + 16

        headerLabel.frame = CGRect(x: margin, y: y, width: contentWidth, height: 30)
        y += 44

        let tileHeight: CGFloat = 152
        for tile in tiles {
            tile.container.frame = CGRect(x: margin, y: y, width: contentWidth, height: tileHeight)
            tile.caption.frame = CGRect(x: 14, y: 10, width: contentWidth - 28, height: 18)
            tile.imageView.frame = CGRect(x: 14, y: 34, width: contentWidth - 28, height: tileHeight - 46)
            y += tileHeight + 14
        }
    }

    private static func makePatternImage(size: CGSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2.0
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        return renderer.image { ctx in
            let cg = ctx.cgContext
            let halfW = size.width / 2
            let halfH = size.height / 2

            cg.setFillColor(UIColor(red: 0.94, green: 0.35, blue: 0.30, alpha: 1.0).cgColor)
            cg.fill(CGRect(x: 0, y: 0, width: halfW, height: halfH))

            cg.setFillColor(UIColor(red: 0.22, green: 0.68, blue: 0.45, alpha: 1.0).cgColor)
            cg.fill(CGRect(x: halfW, y: 0, width: halfW, height: halfH))

            cg.setFillColor(UIColor(red: 0.20, green: 0.50, blue: 0.92, alpha: 1.0).cgColor)
            cg.fill(CGRect(x: 0, y: halfH, width: halfW, height: halfH))

            cg.setFillColor(UIColor(red: 0.96, green: 0.72, blue: 0.18, alpha: 1.0).cgColor)
            cg.fill(CGRect(x: halfW, y: halfH, width: halfW, height: halfH))

            let circleDiameter = min(size.width, size.height) * 0.56
            let circleRect = CGRect(
                x: (size.width - circleDiameter) / 2,
                y: (size.height - circleDiameter) / 2,
                width: circleDiameter,
                height: circleDiameter
            )
            cg.setFillColor(UIColor.white.cgColor)
            cg.fillEllipse(in: circleRect)

            cg.setStrokeColor(UIColor(red: 0.12, green: 0.14, blue: 0.18, alpha: 1.0).cgColor)
            cg.setLineWidth(4)
            cg.stroke(CGRect(x: 2, y: 2, width: size.width - 4, height: size.height - 4))
        }
    }
}
