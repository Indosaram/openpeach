import UIKit

struct ConformanceScreenEntry {
    let id: String
    let title: String
    let interfaceStyle: UIUserInterfaceStyle
    let makeViewController: () -> UIViewController
}

enum ConformanceRegistry {
    static let entries: [ConformanceScreenEntry] = [
        ConformanceScreenEntry(
            id: "01-labels-linebreak",
            title: "UILabel Line Break & Number of Lines",
            interfaceStyle: .light,
            makeViewController: { LabelsLineBreakViewController() }
        ),
        ConformanceScreenEntry(
            id: "02-image-contentmodes",
            title: "UIImageView Content Modes",
            interfaceStyle: .light,
            makeViewController: { ImageContentModesViewController() }
        ),
        ConformanceScreenEntry(
            id: "03-scrollview-rest",
            title: "Nested UIScrollView at Rest",
            interfaceStyle: .light,
            makeViewController: {
                ScrollViewFixtureViewController(
                    screenId: "03-scrollview-rest",
                    verticalOffset: 0,
                    horizontalOffset: 0
                )
            }
        ),
        ConformanceScreenEntry(
            id: "04-scrollview-scrolled",
            title: "Nested UIScrollView Scrolled",
            interfaceStyle: .light,
            makeViewController: {
                ScrollViewFixtureViewController(
                    screenId: "04-scrollview-scrolled",
                    verticalOffset: 240,
                    horizontalOffset: 140
                )
            }
        ),
        ConformanceScreenEntry(
            id: "05-corners-continuous",
            title: "Corner Curves & Masked Corners",
            interfaceStyle: .light,
            makeViewController: { CornersContinuousViewController() }
        ),
        ConformanceScreenEntry(
            id: "06-shadows-clipping",
            title: "Drop Shadows & MasksToBounds Clipping",
            interfaceStyle: .light,
            makeViewController: { ShadowsClippingViewController() }
        ),
        ConformanceScreenEntry(
            id: "07-light-mode",
            title: "System Semantic Colors (Light Mode)",
            interfaceStyle: .light,
            makeViewController: {
                ThemeColorsViewController(
                    screenId: "07-light-mode",
                    modeTitle: "Light Mode",
                    interfaceStyle: .light
                )
            }
        ),
        ConformanceScreenEntry(
            id: "08-dark-mode",
            title: "System Semantic Colors (Dark Mode)",
            interfaceStyle: .dark,
            makeViewController: {
                ThemeColorsViewController(
                    screenId: "08-dark-mode",
                    modeTitle: "Dark Mode",
                    interfaceStyle: .dark
                )
            }
        ),
    ]

    static var allScreenIds: [String] {
        entries.map(\.id)
    }

    static func entry(for id: String) -> ConformanceScreenEntry {
        entries.first(where: { $0.id == id }) ?? entries[0]
    }
}
