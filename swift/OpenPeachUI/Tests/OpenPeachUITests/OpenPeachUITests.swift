import XCTest
@testable import OpenPeachUI

final class OpenPeachUITests: XCTestCase {
    func testSwiftViewSerializesToOpenPeachSceneIR() throws {
        let screen = VStack(spacing: 12, testID: "swift-root", [
            Text("Hello from Swift", testID: "greeting", fontSize: 24),
            HStack(spacing: 8, testID: "actions", [
                Button("Continue", testID: "btn-continue"),
            ]),
        ])

        let json = try SceneSerializer.encodeJSON(screen)
        XCTAssertTrue(json.contains("\"testID\" : \"swift-root\""))
        XCTAssertTrue(json.contains("\"text\" : \"Hello from Swift\""))
        XCTAssertTrue(json.contains("\"type\" : \"Button\""))
    }
}
