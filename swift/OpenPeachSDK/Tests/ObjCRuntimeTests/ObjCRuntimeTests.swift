import XCTest
import ObjCRuntimeTestSupport

final class ObjCRuntimeTests: XCTestCase {
    func testSharedClassTableBetweenSwiftAndObjC() {
        XCTAssertEqual(op_fixture_shared_class_table(), 1)
    }

    func testCategoryMethodCallableFromDispatch() {
        XCTAssertEqual(op_fixture_category_callable(), 1)
    }

    func testBlockStoredAndCalled() {
        XCTAssertEqual(op_fixture_block_store_call(), 1)
    }

    func testWeakReferenceNilsOnDealloc() {
        XCTAssertEqual(op_fixture_weak_nils_on_dealloc(), 1)
    }

    func testMethodSwizzleTakesEffect() {
        XCTAssertEqual(op_fixture_swizzle_takes_effect(), 1)
    }

    func testObjCExceptionThrowPropagatesAndIsCaught() {
        XCTAssertEqual(op_fixture_throw_reaches_handler(), 1)
    }

    func testCategoryOnUnregisteredClassFailsCleanly() {
        XCTAssertEqual(op_fixture_category_on_nil_class_clean(), 1)
    }

    func testScaleMixedClassRegistrationSharesOneTable() {
        XCTAssertEqual(op_fixture_scale_mixed_class_registration(), 1)
    }

    func testScaleCategoriesDispatchAcrossAllClasses() {
        XCTAssertEqual(op_fixture_scale_categories(), 1)
    }

    func testScaleBlocksStoreAndInvoke() {
        XCTAssertEqual(op_fixture_scale_blocks(), 1)
    }

    func testScaleWeakReferencesNilOnDealloc() {
        XCTAssertEqual(op_fixture_scale_weak_refs(), 1)
    }
}
