import XCTest
@testable import SwiftUI
@testable import UIKit

/// Expected colors were read from the screen of an iOS 27.2 simulator over black and white.
@MainActor
final class SystemGlassTests: XCTestCase {
    private func layers(_ view: UIView) -> [CALayer] { [view.layer] + view.subviews.flatMap(layers) }

    private func isGlass(_ layer: CALayer, _ glass: Glass, dark: Bool) -> Bool {
        let tint = glass.resolvedBackdropTintColor?.resolvedColor(with: UITraitCollection(userInterfaceStyle: dark ? .dark : .light))
        return layer.backdropTint == tint?.cgColor
            && layer.backdropBlurSigma == glass.backdropBlurSigma
            && layer.glassSpecularOpacity == glass.glassSpecularOpacity
    }

    private func glassCount(_ view: some View, _ glass: Glass = .regular, dark: Bool) -> Int {
        layers(hosted(view.environment(\.colorScheme, dark ? .dark : .light))).filter { isGlass($0, glass, dark: dark) }.count
    }

    /// What `color` makes of a grey ground, 0 to 255.
    private func over(_ ground: CGFloat, _ color: UIColor?) -> CGFloat {
        var (white, alpha): (CGFloat, CGFloat) = (0, 0)
        color?.getWhite(&white, alpha: &alpha)
        return ground * (1 - alpha) + white * 255 * alpha
    }

    func testGlassButtonsAreGlassAlsoWhenDisabled() {
        for dark in [false, true] {
            let buttons = VStack {
                Button("One") {}.buttonStyle(.glass)
                Button("Two") {}.buttonStyle(.glass).disabled(true)
                Button("Three") {}.buttonStyle(.glassProminent).tint(.blue)
            }
            XCTAssertEqual(glassCount(buttons, dark: dark), 2)
            XCTAssertEqual(glassCount(buttons, .regular.tint(.blue), dark: dark), 1)
        }
    }

    func testAButtonThatStopsBeingGlassLosesIt() {
        struct Screen: View {
            var style: Bool
            var body: some View {
                Button("One") {}.disabled(!style).buttonStyle(.glassProminent).tint(.blue)
            }
        }
        let host = hosted(Screen(style: true))
        XCTAssertEqual(layers(host).filter { $0.backdropBlurSigma > 0 }.count, 1)
        host.rootView = Screen(style: false)
        host.renderNow()
        XCTAssertEqual(layers(host).filter { $0.backdropBlurSigma > 0 || $0.backdropTint != nil }.count, 0)
    }

    func testTheScreenBehindASheetIsAsDarkAsOnThePhone() {
        XCTAssertEqual(over(255, _presentationDimming(isDark: false)), 204, accuracy: 1)
        XCTAssertEqual(over(255, _presentationDimming(isDark: true)), 133, accuracy: 1)
    }

    func testTheTabBarIsGlassWithADarkerSelection() throws {
        for (dark, bar, selection) in [(false, 253.0, 235.0), (true, 134.0, 99.0)] {
            let tabs = TabView { Text("A").tabItem { Text("One") }; Text("B").tabItem { Text("Two") } }
            let host = hosted(tabs.environment(\.colorScheme, dark ? .dark : .light))
            let view = try XCTUnwrap(views(_OpenPeachFloatingTabBarView.self, in: host).first)
            XCTAssertTrue(isGlass(view.platterView.layer, .regular, dark: dark))
            XCTAssertEqual(over(bar, UIColor(cgColor: try XCTUnwrap(view.selectionCapsuleView.layer.backdropTint))), selection, accuracy: 1)
        }
    }

    func testPageDotsAreWhiteAndTheOthersFainter() throws {
        let host = hosted(TabView { Text("A"); Text("B") }.tabViewStyle(.page(indexDisplayMode: .always)))
        let dots = try XCTUnwrap(views(_OpenPeachPageIndicatorView.self, in: host).first).dots
        XCTAssertEqual(dots.map { over(0, $0.backgroundColor) }.first ?? 0, 255, accuracy: 1)
        XCTAssertEqual(over(0, dots[1].backgroundColor), 115, accuracy: 1)
        XCTAssertEqual(over(128, dots[1].backgroundColor), 185, accuracy: 1)
    }
}
