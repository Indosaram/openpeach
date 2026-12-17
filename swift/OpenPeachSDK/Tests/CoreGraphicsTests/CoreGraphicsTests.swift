import XCTest
@testable import CoreGraphics

final class CoreGraphicsTests: XCTestCase {
    func testModuleLinks() {
        XCTAssertNotNil(_OpenPeachCoreGraphics.self)
    }
}
