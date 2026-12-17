import XCTest

final class UIKitConformanceCaptureTests: XCTestCase {
    private static let screens: [String] = [
        "01-labels-linebreak",
        "02-image-contentmodes",
        "03-scrollview-rest",
        "04-scrollview-scrolled",
        "05-corners-continuous",
        "06-shadows-clipping",
        "07-light-mode",
        "08-dark-mode",
    ]

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func testCaptureAllConformanceScreens() throws {
        let outDir = ProcessInfo.processInfo.environment["CONFORMANCE_OUT_DIR"]
            ?? "/tmp/oparch-t6/captures"
        let outURL = URL(fileURLWithPath: outDir, isDirectory: true)
        try FileManager.default.createDirectory(at: outURL, withIntermediateDirectories: true)

        for screenId in Self.screens {
            let app = XCUIApplication()
            app.launchArguments = ["--screen", screenId]
            app.launch()

            let root = app.otherElements["conformance-screen-\(screenId)"]
            let exists = root.waitForExistence(timeout: 10.0)
            XCTAssertTrue(exists, "Expected root element conformance-screen-\(screenId) to exist")

            // Allow layout, trait overrides, and frame compositing to settle
            Thread.sleep(forTimeInterval: 0.75)

            let screenshot = XCUIScreen.main.screenshot()
            let pngData = screenshot.pngRepresentation
            XCTAssertFalse(pngData.isEmpty, "Captured PNG data for \(screenId) must not be empty")

            let fileURL = outURL.appendingPathComponent("\(screenId).png")
            try pngData.write(to: fileURL, options: .atomic)

            app.terminate()
        }
    }
}
