import XCTest
import OpenPeachCommit

final class OpenPeachCommitTests: XCTestCase {
    func testStructLayoutsMatchContract() {
        XCTAssertEqual(MemoryLayout<op_screen_metrics_t>.size, Int(OP_SCREEN_METRICS_SIZE))
        XCTAssertEqual(MemoryLayout<op_text_metrics_t>.size, Int(OP_TEXT_METRICS_SIZE))
        XCTAssertEqual(MemoryLayout<op_image_info_t>.size, Int(OP_IMAGE_INFO_SIZE))
        XCTAssertEqual(MemoryLayout<op_frame_clock_t>.size, Int(OP_FRAME_CLOCK_SIZE))
    }

    func testImportsReportUnavailableWithoutHostTable() {
        op_host_set_imports(nil)
        var metrics = op_screen_metrics_t()
        XCTAssertEqual(op_screen_metrics(&metrics), Int32(OP_STATUS_UNAVAILABLE))
    }

    func testImportsForwardToInstalledHostTable() {
        var table = op_host_imports_t()
        table.commit = { _, length in Int32(bitPattern: length) }
        withUnsafePointer(to: &table) { pointer in
            op_host_set_imports(pointer)
            let bytes: [UInt8] = [1, 2, 3]
            XCTAssertEqual(bytes.withUnsafeBufferPointer { op_commit($0.baseAddress, 3) }, 3)
            op_host_set_imports(nil)
        }
    }
}
