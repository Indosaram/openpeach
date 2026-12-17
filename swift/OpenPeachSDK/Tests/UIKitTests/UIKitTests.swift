import XCTest
@testable import UIKit

final class UIKitTests: XCTestCase {
    func testModuleLinks() {
        XCTAssertNotNil(_OpenPeachUIKit.self)
    }
}
