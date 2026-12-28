import XCTest

final class SwiftUIConformanceCaptureTests: XCTestCase {
    private static let screens: [String] = [
        "01-tabview-liquid-glass",
        "02-navigation-stack-toolbar",
        "03-list-form-styles",
        "04-buttons-styles-sizes",
        "05-toggle-stepper",
        "06-slider-progress",
        "07-picker-variants",
        "08-sheet-alert-presentations",
        "09-scrollview-safearea",
        "10-liquid-glass-materials",
        "11-typography-weights-tracking",
        "12-cjk-korean-japanese",
        "13-sf-symbols-multicolor",
        "14-weather-composite",
    ]

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func testCaptureAllConformanceScreens() throws {
        let outDir = ProcessInfo.processInfo.environment["CONFORMANCE_OUT_DIR"]
            ?? NSTemporaryDirectory().appending("swiftui-conformance-captures")
        let outURL = URL(fileURLWithPath: outDir, isDirectory: true)
        try FileManager.default.createDirectory(at: outURL, withIntermediateDirectories: true)

        let weatherSource = ProcessInfo.processInfo.environment["CONFORMANCE_WEATHER_SOURCE"] ?? "fixture"

        for screenId in Self.screens {
            try captureScreen(screenId: screenId, weatherSource: weatherSource, outURL: outURL)
        }
    }

    func testInvalidScreenFailsFast() throws {
        let invalidId = "unknown-id"
        let app = XCUIApplication()
        app.launchArguments = ["--screen", invalidId]
        app.launch()
        defer { app.terminate() }

        let errorContainer = app.descendants(matching: .any)["conformance-screen-error"]
        let errorAppeared = errorContainer.waitForExistence(timeout: 5.0)
        XCTAssertTrue(
            errorAppeared,
            "Expected explicit error screen conformance-screen-error when launching with invalid --screen \(invalidId)"
        )

        let errorMessage = app.staticTexts["conformance-screen-error-message"]
        XCTAssertTrue(errorMessage.exists, "Expected explicit error message text element")
        XCTAssertTrue(
            errorMessage.label.contains(invalidId),
            "Expected error message to name invalid screen '\(invalidId)', got: \(errorMessage.label)"
        )

        let missingRoot = app.descendants(matching: .any)["conformance-screen-\(invalidId)"]
        XCTAssertFalse(missingRoot.exists, "Invalid screen ID must not silently render a valid conformance screen")
    }

    private func captureScreen(screenId: String, weatherSource: String, outURL: URL) throws {
        let app = XCUIApplication()
        var args = ["--screen", screenId]
        if screenId == "14-weather-composite" {
            args.append(contentsOf: [
                "--weather-source", weatherSource,
                "-AppleLanguages", "(ja)",
                "-AppleLocale", "ja_JP",
            ])
        }
        app.launchArguments = args
        app.launch()
        defer { app.terminate() }

        let errorContainer = app.descendants(matching: .any)["conformance-screen-error"]
        if errorContainer.waitForExistence(timeout: 0.5) {
            let detail = app.staticTexts["conformance-screen-error-message"].label
            XCTFail("Invalid conformance screen '\(screenId)': \(detail)")
            return
        }

        let root = app.descendants(matching: .any)["conformance-screen-\(screenId)"]
        let exists = root.waitForExistence(timeout: 10.0)
        XCTAssertTrue(exists, "Expected root element conformance-screen-\(screenId) to exist")

        // Allow layout, Liquid Glass backdrop compositing, and presentations to settle
        Thread.sleep(forTimeInterval: 0.75)

        let screenshot = XCUIScreen.main.screenshot()
        let pngData = screenshot.pngRepresentation
        XCTAssertFalse(pngData.isEmpty, "Captured PNG data for \(screenId) must not be empty")

        let fileURL = outURL.appendingPathComponent("\(screenId).png")
        try pngData.write(to: fileURL, options: .atomic)
    }
}
