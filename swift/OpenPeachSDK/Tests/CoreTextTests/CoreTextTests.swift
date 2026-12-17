import XCTest
@testable import CoreText

final class CoreTextTests: XCTestCase {
    func testModuleLinks() {
        XCTAssertNotNil(_OpenPeachCoreText.self)
    }
}
