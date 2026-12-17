import XCTest
@testable import QuartzCore

final class QuartzCoreTests: XCTestCase {
    func testCommitFormatVersion() {
        XCTAssertEqual(_OpenPeachQuartzCore.commitFormatVersion.0, 1)
    }
}
