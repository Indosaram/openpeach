import SwiftUI

struct SwiftUIConformanceScreenEntry {
    let id: String
    let title: String
    let colorScheme: ColorScheme
    let makeView: (ConformanceLaunchConfig) -> AnyView
}

enum SwiftUIConformanceRegistry {
    static let entries: [SwiftUIConformanceScreenEntry] = [
        SwiftUIConformanceScreenEntry(
            id: "01-tabview-liquid-glass",
            title: "TabView Liquid Glass Pill",
            colorScheme: .light,
            makeView: { _ in AnyView(TabViewLiquidGlassScreen()) }
        ),
        SwiftUIConformanceScreenEntry(
            id: "02-navigation-stack-toolbar",
            title: "NavigationStack & Toolbar",
            colorScheme: .light,
            makeView: { _ in AnyView(NavigationStackToolbarScreen()) }
        ),
        SwiftUIConformanceScreenEntry(
            id: "03-list-form-styles",
            title: "List & Form Styles",
            colorScheme: .light,
            makeView: { _ in AnyView(ListFormStylesScreen()) }
        ),
        SwiftUIConformanceScreenEntry(
            id: "04-buttons-styles-sizes",
            title: "Button Styles & Control Sizes",
            colorScheme: .light,
            makeView: { _ in AnyView(ButtonsStylesSizesScreen()) }
        ),
        SwiftUIConformanceScreenEntry(
            id: "05-toggle-stepper",
            title: "Toggle & Stepper Controls",
            colorScheme: .light,
            makeView: { _ in AnyView(ToggleStepperScreen()) }
        ),
        SwiftUIConformanceScreenEntry(
            id: "06-slider-progress",
            title: "Slider & ProgressView",
            colorScheme: .light,
            makeView: { _ in AnyView(SliderProgressScreen()) }
        ),
        SwiftUIConformanceScreenEntry(
            id: "07-picker-variants",
            title: "Picker Variants",
            colorScheme: .light,
            makeView: { _ in AnyView(PickerVariantsScreen()) }
        ),
        SwiftUIConformanceScreenEntry(
            id: "08-sheet-alert-presentations",
            title: "Sheet & Alert Presentations",
            colorScheme: .light,
            makeView: { _ in AnyView(SheetAlertPresentationsScreen()) }
        ),
        SwiftUIConformanceScreenEntry(
            id: "09-scrollview-safearea",
            title: "ScrollView & SafeArea Insets",
            colorScheme: .light,
            makeView: { _ in AnyView(ScrollViewSafeAreaScreen()) }
        ),
        SwiftUIConformanceScreenEntry(
            id: "10-liquid-glass-materials",
            title: "Liquid Glass & Materials",
            colorScheme: .dark,
            makeView: { _ in AnyView(LiquidGlassMaterialsScreen()) }
        ),
        SwiftUIConformanceScreenEntry(
            id: "11-typography-weights-tracking",
            title: "Typography Weights & Tracking",
            colorScheme: .light,
            makeView: { _ in AnyView(TypographyWeightsTrackingScreen()) }
        ),
        SwiftUIConformanceScreenEntry(
            id: "12-cjk-korean-japanese",
            title: "CJK Korean & Japanese Typography",
            colorScheme: .light,
            makeView: { _ in AnyView(CJKKoreanJapaneseScreen()) }
        ),
        SwiftUIConformanceScreenEntry(
            id: "13-sf-symbols-multicolor",
            title: "SF Symbols Multicolor & Rendering Modes",
            colorScheme: .dark,
            makeView: { _ in AnyView(SFSymbolsMulticolorScreen()) }
        ),
        SwiftUIConformanceScreenEntry(
            id: "14-weather-composite",
            title: "Weather Composite (Chiyoda-ku)",
            colorScheme: .dark,
            makeView: { config in
                let dataSource: any WeatherScreenDataSource = {
                    switch config.weatherSource {
                    case .fixture:
                        return FixtureWeatherScreenDataSource()
                    case .liveSDK:
                        return LiveSDKWeatherScreenDataSource()
                    }
                }()
                return AnyView(WeatherCompositeScreen(dataSource: dataSource))
            }
        ),
    ]

    static var allScreenIds: [String] {
        entries.map(\.id)
    }

    static func entry(for id: String) -> SwiftUIConformanceScreenEntry? {
        entries.first(where: { $0.id == id })
    }
}
