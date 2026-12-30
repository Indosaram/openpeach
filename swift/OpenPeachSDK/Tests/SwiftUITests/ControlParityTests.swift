import CoreGraphics
import Foundation
import XCTest
@testable import SwiftUI
@testable import UIKit

@MainActor
private func _collectViews<T: UIView>(in root: UIView, as type: T.Type) -> [T] {
    var result: [T] = []
    if let match = root as? T {
        result.append(match)
    }
    for sub in root.subviews {
        result.append(contentsOf: _collectViews(in: sub, as: type))
    }
    return result
}

@MainActor
private func _assertAllFramesFinite(in view: UIView, file: StaticString = #filePath, line: UInt = #line) {
    let f = view.frame
    XCTAssertFalse(f.origin.x.isNaN || f.origin.x.isInfinite, "Non-finite frame.origin.x: \(f)", file: file, line: line)
    XCTAssertFalse(f.origin.y.isNaN || f.origin.y.isInfinite, "Non-finite frame.origin.y: \(f)", file: file, line: line)
    XCTAssertFalse(f.size.width.isNaN || f.size.width.isInfinite, "Non-finite frame.size.width: \(f)", file: file, line: line)
    XCTAssertFalse(f.size.height.isNaN || f.size.height.isInfinite, "Non-finite frame.size.height: \(f)", file: file, line: line)
    for sub in view.subviews {
        _assertAllFramesFinite(in: sub, file: file, line: line)
    }
}

@MainActor
final class ControlParityTests: XCTestCase {

    // MARK: - Button Styles, Control Sizes & Border Shapes

    func testButtonStylesAndControlSizesAndBorderShapes() {
        var tapped = false
        let view = VStack(spacing: 12) {
            Group {
                Button("Automatic") { tapped = true }.buttonStyle(.automatic)
                Button("Plain") {}.buttonStyle(.plain)
                Button("Borderless") {}.buttonStyle(.borderless)
                Button("Bordered") {}.buttonStyle(.bordered)
                Button("Prominent") {}.buttonStyle(.borderedProminent)
                Button("Glass") {}.buttonStyle(.glass)
                Button("GlassProm") {}.buttonStyle(.glassProminent)
            }
            Group {
                Button("Mini") {}.buttonStyle(.borderedProminent).controlSize(.mini)
                Button("Small") {}.buttonStyle(.borderedProminent).controlSize(.small)
                Button("Regular") {}.buttonStyle(.borderedProminent).controlSize(.regular)
                Button("Large") {}.buttonStyle(.borderedProminent).controlSize(.large)
                Button("ExtraLarge") {}.buttonStyle(.borderedProminent).controlSize(.extraLarge)
                Button("Capsule") {}.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                Button("Rounded") {}.buttonStyle(.bordered).buttonBorderShape(.roundedRectangle(radius: 12))
                Button("Circle") {}.buttonStyle(.bordered).buttonBorderShape(.circle)
                Button("Disabled") { tapped = false }.buttonStyle(.borderedProminent).disabled(true)
            }
        }

        let host = _UIHostingView(rootView: view)
        host.frame = CGRect(x: 0, y: 0, width: 390, height: 1200)
        host.renderNow()
        _assertAllFramesFinite(in: host)

        let buttons = _collectViews(in: host, as: _OpenPeachInteractiveView.self)
        XCTAssertEqual(buttons.count, 16)

        // Tap first button
        buttons[0].triggerTap()
        XCTAssertTrue(tapped)

        // Plain/automatic/borderless have clear backgrounds; bordered/prominent have fills, glass shows what is behind it
        XCTAssertEqual(buttons[0].backgroundColor, UIColor.clear)
        XCTAssertEqual(buttons[1].backgroundColor, UIColor.clear)
        XCTAssertEqual(buttons[2].backgroundColor, UIColor.clear)
        XCTAssertNotEqual(buttons[3].backgroundColor, UIColor.clear)
        XCTAssertNotEqual(buttons[4].backgroundColor, UIColor.clear)
        XCTAssertEqual(buttons[5].layer.backdropBlurSigma, Glass.regular.backdropBlurSigma)
        XCTAssertNotNil(buttons[5].layer.backdropTint)
        XCTAssertEqual(buttons[5].layer.glassSpecularOpacity, Glass.regular.glassSpecularOpacity)

        // Control sizes: large/extraLarge taller than regular, regular taller than mini/small
        let miniH = buttons[7].bounds.height
        let regularH = buttons[9].bounds.height
        let largeH = buttons[10].bounds.height
        XCTAssertLessThan(miniH, regularH)
        XCTAssertLessThan(regularH, largeH)

        // Border shapes: roundedRectangle(radius: 12) has cornerRadius 12; circle is square
        XCTAssertEqual(buttons[12].layer.cornerRadius, buttons[12].bounds.height / 2, accuracy: 0.5)
        XCTAssertEqual(buttons[13].layer.cornerRadius, 12, accuracy: 0.5)
        XCTAssertEqual(buttons[14].bounds.width, buttons[14].bounds.height, accuracy: 0.5)

        // Disabled button ignores taps
        XCTAssertFalse(buttons[15].isUserInteractionEnabled)
        buttons[15].triggerTap()
        XCTAssertTrue(tapped)
    }

    // MARK: - Slider Rendering, Drag Interaction & Bounds Clamping

    func testSliderDragInteractionAndClamping() {
        var currentValue: Double = 2.0
        var editingEvents: [Bool] = []

        let binding = Binding<Double>(
            get: { currentValue },
            set: { currentValue = $0 }
        )

        let view = Slider(value: binding, in: 0...10, onEditingChanged: { editingEvents.append($0) })
        let host = _UIHostingView(rootView: view)
        host.frame = CGRect(x: 0, y: 0, width: 300, height: 44)
        host.renderNow()
        _assertAllFramesFinite(in: host)

        let sliders = _collectViews(in: host, as: _OpenPeachSliderView.self)
        XCTAssertEqual(sliders.count, 1)
        let sliderView = sliders[0]

        // iOS 27.2 Liquid Glass 37x24 capsule thumb with shadow
        XCTAssertEqual(sliderView.thumbView.bounds.width, 37, accuracy: 0.1)
        XCTAssertEqual(sliderView.thumbView.bounds.height, 24, accuracy: 0.1)
        XCTAssertEqual(sliderView.thumbView.layer.cornerRadius, 12, accuracy: 0.1)
        XCTAssertGreaterThan(sliderView.thumbView.layer.shadowOpacity, 0)

        // Drag to 50%
        sliderView.setValue(forNormalizedFraction: 0.5)
        XCTAssertEqual(currentValue, 5.0, accuracy: 0.01)

        // Drag beyond upper bound clamps to 10.0
        sliderView.updateValue(forLocationX: 9999)
        XCTAssertEqual(currentValue, 10.0, accuracy: 0.01)

        // Drag below lower bound clamps to 0.0
        sliderView.updateValue(forLocationX: -500)
        XCTAssertEqual(currentValue, 0.0, accuracy: 0.01)

        // Out-of-range initial values (-5, 25, NaN) clamp cleanly with zero NaN frames
        for extreme in [-5.0, 25.0, Double.nan, Double.infinity] {
            let extremeSlider = Slider(value: .constant(extreme), in: 0...10)
            let h = _UIHostingView(rootView: extremeSlider)
            h.frame = CGRect(x: 0, y: 0, width: 240, height: 44)
            h.renderNow()
            _assertAllFramesFinite(in: h)
            let sv = _collectViews(in: h, as: _OpenPeachSliderView.self).first!
            XCTAssertGreaterThanOrEqual(sv.activeTrackView.frame.width, 0)
            XCTAssertLessThanOrEqual(sv.activeTrackView.frame.width, sv.inactiveTrackView.frame.width + 0.1)
        }
    }

    // MARK: - Picker Variants (.segmented, .menu, .inline, .wheel)

    func testSegmentedPickerSwitchesSelectionOnTap() {
        var selection = 0
        let binding = Binding<Int>(get: { selection }, set: { selection = $0 })
        let view = Picker("Mode", selection: binding) {
            Text("Day").tag(0)
            Text("Week").tag(1)
            Text("Month").tag(2)
        }
        .pickerStyle(.segmented)

        let host = _UIHostingView(rootView: view)
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 44)
        host.renderNow()
        _assertAllFramesFinite(in: host)

        let segments = _collectViews(in: host, as: _OpenPeachInteractiveView.self)
        XCTAssertEqual(segments.count, 3)

        // Tap "Month" (index 2)
        segments[2].triggerTap()
        XCTAssertEqual(selection, 2)

        // Tap "Week" (index 1)
        segments[1].triggerTap()
        XCTAssertEqual(selection, 1)
    }

    func testMenuPickerOpensInteractiveMenuAndSelectsOption() {
        var choice = "Standard"
        let binding = Binding<String>(get: { choice }, set: { choice = $0 })
        let view = Picker("Map Style", selection: binding) {
            Text("Standard").tag("Standard")
            Text("Hybrid").tag("Hybrid")
            Text("Satellite").tag("Satellite")
        }
        .pickerStyle(.menu)

        let host = _UIHostingView(rootView: view)
        host.frame = CGRect(x: 0, y: 0, width: 360, height: 400)
        host.renderNow()
        _assertAllFramesFinite(in: host)

        // Verify chevron.up.chevron.down icon image view is rendered
        let icons = _collectViews(in: host, as: UIImageView.self)
        XCTAssertEqual(icons.count, 1)

        // Tap trigger to open menu overlay
        let trigger = _collectViews(in: host, as: _OpenPeachInteractiveView.self).first
        XCTAssertNotNil(trigger)
        trigger?.triggerTap()
        host.renderNow()

        // Menu overlay should now contain interactive option rows including "Satellite"
        let interactiveViews = _collectViews(in: host, as: _OpenPeachInteractiveView.self)
        let satelliteRow = interactiveViews.first { row in
            _collectViews(in: row, as: UILabel.self).contains { $0.text == "Satellite" }
        }
        XCTAssertNotNil(satelliteRow, "Expected menu popup to display Satellite option")
        satelliteRow?.triggerTap()
        XCTAssertEqual(choice, "Satellite")
    }

    func testInlineAndWheelPickersRenderAndSelect() {
        var inlineChoice = "Celsius"
        let inlineBinding = Binding<String>(get: { inlineChoice }, set: { inlineChoice = $0 })
        let inlineView = Picker("Unit", selection: inlineBinding) {
            Text("Celsius").tag("Celsius")
            Text("Fahrenheit").tag("Fahrenheit")
            Text("Kelvin").tag("Kelvin")
        }
        .pickerStyle(.inline)

        let inlineHost = _UIHostingView(rootView: inlineView)
        inlineHost.frame = CGRect(x: 0, y: 0, width: 320, height: 200)
        inlineHost.renderNow()
        _assertAllFramesFinite(in: inlineHost)

        let inlineRows = _collectViews(in: inlineHost, as: _OpenPeachInteractiveView.self)
        XCTAssertEqual(inlineRows.count, 3)
        inlineRows[2].triggerTap()
        XCTAssertEqual(inlineChoice, "Kelvin")

        var wheelChoice = 1
        let wheelBinding = Binding<Int>(get: { wheelChoice }, set: { wheelChoice = $0 })
        let wheelView = Picker("Count", selection: wheelBinding) {
            Text("Zero").tag(0)
            Text("One").tag(1)
            Text("Two").tag(2)
        }
        .pickerStyle(.wheel)

        let wheelHost = _UIHostingView(rootView: wheelView)
        wheelHost.frame = CGRect(x: 0, y: 0, width: 320, height: 200)
        wheelHost.renderNow()
        _assertAllFramesFinite(in: wheelHost)

        let wheelRows = _collectViews(in: wheelHost, as: _OpenPeachInteractiveView.self)
        XCTAssertEqual(wheelRows.count, 3)
        wheelRows[2].triggerTap()
        XCTAssertEqual(wheelChoice, 2)
    }

    // MARK: - Stepper SF Symbols & Min/Max Disabled States

    func testStepperSFSymbolsAndBoundedDimming() {
        var val = 0
        let binding = Binding<Int>(get: { val }, set: { val = $0 })
        let view = Stepper("Quantity", value: binding, in: 0...2)

        let host = _UIHostingView(rootView: view)
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 44)
        host.renderNow()
        _assertAllFramesFinite(in: host)

        let icons = _collectViews(in: host, as: UIImageView.self)
        XCTAssertEqual(icons.count, 2)
        // Minus icon is dimmed at minimum bound, plus icon is full opacity
        XCTAssertLessThan(icons[0].tintColor.cgColor.alpha, icons[1].tintColor.cgColor.alpha)

        let buttons = _collectViews(in: host, as: _OpenPeachInteractiveView.self)
        XCTAssertEqual(buttons.count, 2)
        // At minimum (0): minus disabled, plus enabled
        XCTAssertFalse(buttons[0].isUserInteractionEnabled)
        XCTAssertTrue(buttons[1].isUserInteractionEnabled)

        // Increment to 1, then 2
        buttons[1].triggerTap()
        XCTAssertEqual(val, 1)
        host.renderNow()
        XCTAssertTrue(buttons[0].isUserInteractionEnabled)
        XCTAssertTrue(buttons[1].isUserInteractionEnabled)

        buttons[1].triggerTap()
        XCTAssertEqual(val, 2)
        host.renderNow()
        // At maximum (2): minus enabled, plus disabled
        XCTAssertTrue(buttons[0].isUserInteractionEnabled)
        XCTAssertFalse(buttons[1].isUserInteractionEnabled)
    }

    /// Read from the screen of an iOS 27.2 simulator while a touch was on a UIStepper.
    func testStepperIsDarkerUnderATouch() throws {
        func over(_ ground: CGFloat, _ colors: UIColor?...) -> CGFloat {
            colors.reduce(ground) { below, color in
                guard let color = color?.cgColor else { return below }
                return below * (1 - color.alpha) + color.components![0] * 255 * color.alpha
            }
        }
        for (scheme, ground, pillLevel, pressedLevel) in [(ColorScheme.light, 255, 238, 218), (.dark, 28, 44, 24)] as [(ColorScheme, CGFloat, CGFloat, CGFloat)] {
            let host = _UIHostingView(rootView: Stepper("Quantity", value: .constant(1), in: 0...2).environment(\.colorScheme, scheme))
            host.frame = CGRect(x: 0, y: 0, width: 320, height: 44)
            host.renderNow()
            let minus = try XCTUnwrap(_collectViews(in: host, as: _OpenPeachInteractiveView.self).first)
            let pill = try XCTUnwrap(minus.superview)
            XCTAssertEqual(over(ground, pill.backgroundColor, minus.backgroundColor), pillLevel, accuracy: 1)
            minus.setPressed(true)
            XCTAssertEqual(over(ground, pill.backgroundColor, minus.backgroundColor), pressedLevel, accuracy: 1)
            minus.setPressed(false)
            XCTAssertEqual(over(ground, pill.backgroundColor, minus.backgroundColor), pillLevel, accuracy: 1)
        }
    }

    // MARK: - ProgressView Linear, Circular, Label & Value Clamping

    func testProgressViewLinearCircularAndClamping() {
        let view = VStack(spacing: 12) {
            ProgressView(value: 0.5, total: 1.0) {
                Text("Downloading 50%")
            }
            .progressViewStyle(.linear)

            ProgressView(value: 1.5, total: 1.0)
                .progressViewStyle(.linear)

            ProgressView(value: -0.5, total: 1.0)
                .progressViewStyle(.linear)

            ProgressView(value: Double.nan, total: 0.0)
                .progressViewStyle(.linear)

            ProgressView("Loading…")
                .progressViewStyle(.circular)

            ProgressView()
                .progressViewStyle(.circular)
        }

        let host = _UIHostingView(rootView: view)
        host.frame = CGRect(x: 0, y: 0, width: 300, height: 400)
        host.renderNow()
        _assertAllFramesFinite(in: host)

        let labels = _collectViews(in: host, as: UILabel.self).compactMap(\.text)
        XCTAssertTrue(labels.contains("Downloading 50%"))
        XCTAssertTrue(labels.contains("Loading…"))
    }
}
