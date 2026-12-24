import CoreGraphics
import CoreText
import Foundation
import OpenPeachCommit
import UIKit
import XCTest
@testable import ExpoModulesCore

// MARK: - Host Import Mock Harness for op_font_register & op_clock_now

private final class FontHostMockState: @unchecked Sendable {
    static let shared = FontHostMockState()

    var registeredPayloads: [[UInt8]] = []
    var familyNameToReturn: String = "PeachSans"
    var statusOverride: Int32? = nil
    var clockSeconds: Double = 42.5

    func reset() {
        registeredPayloads.removeAll()
        familyNameToReturn = "PeachSans"
        statusOverride = nil
        clockSeconds = 42.5
    }
}

@MainActor
private var _fontHostImports = op_host_imports_t(
    commit: nil,
    screen_metrics: nil,
    text_measure: nil,
    image_info: nil,
    font_register: { dataPtr, length, familyOut, familyCapacity in
        let state = FontHostMockState.shared
        if let dataPtr, length > 0 {
            let bytes = Array(UnsafeBufferPointer(start: dataPtr, count: Int(length)))
            state.registeredPayloads.append(bytes)
        }
        if let override = state.statusOverride {
            return override
        }
        let utf8 = Array(state.familyNameToReturn.utf8)
        if utf8.count > Int(familyCapacity) {
            return Int32(OP_STATUS_BUFFER_TOO_SMALL)
        }
        if let familyOut, !utf8.isEmpty {
            for i in 0..<utf8.count {
                familyOut[i] = utf8[i]
            }
        }
        return Int32(utf8.count)
    },
    clock_now: {
        FontHostMockState.shared.clockSeconds
    },
    frame_clock: nil,
    presentation_value: nil
)

// MARK: - Test Fixtures

@MainActor
private final class SampleBadgeView: ExpoView {
    var title: String = ""
    var cornerRadiusValue: CGFloat = 0
}

@MainActor
private final class SampleDemoModule: Module {
    var createdCount = 0
    var destroyedCount = 0
    var dynamicCounter = 10

    override func definition() -> ModuleDefinition {
        ModuleDefinition {
            Name("SampleDemo")

            Constants([
                "platform": "wasm32",
                "version": 4,
            ])

            Constants {
                ["counter": self.dynamicCounter]
            }

            Events("onTick", "onStateChange")

            OnCreate {
                self.createdCount += 1
            }

            OnDestroy {
                self.destroyedCount += 1
            }

            Function("add") { (a: Int, b: Int) -> Int in
                a + b
            }

            Function("scale") { (value: Double, factor: Double) -> Double in
                value * factor
            }

            Function("emitTick") { (step: Int) -> Bool in
                self.sendEvent("onTick", ["step": step])
            }

            AsyncFunction("fetchGreeting") { (name: String) async throws -> String in
                "Hello, \(name)!"
            }

            AsyncFunction("resolveWithPromise") { (value: Int, promise: Promise) in
                if value >= 0 {
                    promise.resolve(value * 2)
                } else {
                    promise.reject("ERR_NEGATIVE", "Value must be non-negative")
                }
            }

            AsyncFunction("rejectAlways") { (promise: Promise) in
                promise.reject("ERR_BOOM", "Intentional failure")
            }

            View(SampleBadgeView.self) {
                Prop("title") { (view: SampleBadgeView, value: String) in
                    view.title = value
                    view.accessibilityLabel = value
                }

                Prop("opacity") { (view: SampleBadgeView, value: CGFloat) in
                    view.alpha = value
                }

                Prop("cornerRadius") { (view: SampleBadgeView, value: CGFloat) in
                    view.cornerRadiusValue = value
                    view.layer.cornerRadius = value
                }
            }
        }
    }
}

private final class TrackedNativeHandle: NSObject {}

// MARK: - Test Suite

@MainActor
final class ExpoModulesCoreTests: XCTestCase {
    override func setUp() {
        super.setUp()
        MainActor.assumeIsolated {
            FontHostMockState.shared.reset()
            withUnsafePointer(to: &_fontHostImports) { ptr in
                op_host_set_imports(ptr)
            }
        }
    }

    override func tearDown() {
        MainActor.assumeIsolated {
            op_host_set_imports(nil)
            OpenPeachHapticsRecorder.shared.reset()
        }
        super.tearDown()
    }

    // MARK: 1. Sync Function & Constants

    func testSyncFunctionAndConstants() throws {
        let context = AppContext()
        let module = SampleDemoModule()
        context.moduleRegistry.register(module)

        let sum = try context.moduleRegistry.callFunction("SampleDemo", method: "add", args: [19, 23]) as? Int
        XCTAssertEqual(sum, 42)

        // Int -> Double widening conversion
        let scaled = try context.moduleRegistry.callFunction("SampleDemo", method: "scale", args: [5, 2.5]) as? Double
        XCTAssertEqual(scaled ?? -1, 12.5, accuracy: 1e-9)

        let constants = try context.moduleRegistry.constants(for: "SampleDemo")
        XCTAssertEqual(constants["platform"] as? String, "wasm32")
        XCTAssertEqual(constants["version"] as? Int, 4)
        XCTAssertEqual(constants["counter"] as? Int, 10)

        module.dynamicCounter = 99
        let updatedConstants = try context.moduleRegistry.constants(for: "SampleDemo")
        XCTAssertEqual(updatedConstants["counter"] as? Int, 99)

        XCTAssertThrowsError(try context.moduleRegistry.callFunction("SampleDemo", method: "missing", args: [])) { err in
            XCTAssertEqual((err as? ExpoModuleError)?.code, "ERR_FUNCTION_NOT_FOUND")
        }
    }

    // MARK: 2. AsyncFunction & Promise

    func testAsyncFunctionAndPromise() async throws {
        let context = AppContext()
        context.moduleRegistry.register(SampleDemoModule())

        // Swift async/throws overload
        let greeting = try await context.moduleRegistry.callAsyncFunction(
            "SampleDemo",
            method: "fetchGreeting",
            args: ["OpenPeach"]
        ) as? String
        XCTAssertEqual(greeting, "Hello, OpenPeach!")

        // Promise-based resolution via explicit Promise
        var resolvedVal: Any?
        let explicitPromise = Promise(resolver: { resolvedVal = $0 })
        await context.moduleRegistry.callAsyncFunction(
            "SampleDemo",
            method: "resolveWithPromise",
            args: [21],
            promise: explicitPromise
        )
        XCTAssertTrue(explicitPromise.isSettled)
        XCTAssertEqual(resolvedVal as? Int, 42)
        // Double-settle is ignored
        explicitPromise.resolve(999)
        if case .resolved(let v) = explicitPromise.state {
            XCTAssertEqual(v as? Int, 42)
        } else {
            XCTFail("Expected resolved state")
        }

        // Promise-based rejection via callAsyncFunction throwing
        do {
            _ = try await context.moduleRegistry.callAsyncFunction(
                "SampleDemo",
                method: "resolveWithPromise",
                args: [-3]
            )
            XCTFail("Expected ERR_NEGATIVE")
        } catch let error as ExpoModuleError {
            XCTAssertEqual(error.code, "ERR_NEGATIVE")
        }

        // Zero-arg Promise rejection
        var rejectedCode: String?
        let rejectPromise = Promise(rejecter: { code, _ in rejectedCode = code })
        await context.moduleRegistry.callAsyncFunction(
            "SampleDemo",
            method: "rejectAlways",
            args: [],
            promise: rejectPromise
        )
        XCTAssertEqual(rejectedCode, "ERR_BOOM")
    }

    // MARK: 3. Events & Callbacks

    func testEventsDispatchAndUnsubscribe() throws {
        let context = AppContext()
        let module = SampleDemoModule()
        context.moduleRegistry.register(module)

        var receivedSteps: [Int] = []
        let token = context.moduleRegistry.addEventListener(moduleName: "SampleDemo", eventName: "onTick") { body in
            if let step = body["step"] as? Int {
                receivedSteps.append(step)
            }
        }

        let dispatched1 = try context.moduleRegistry.callFunction("SampleDemo", method: "emitTick", args: [1]) as? Bool
        let dispatched2 = module.sendEvent("onTick", ["step": 2])
        XCTAssertEqual(dispatched1, true)
        XCTAssertEqual(dispatched2, true)
        XCTAssertEqual(receivedSteps, [1, 2])

        // Undeclared event returns false and is not dispatched
        XCTAssertFalse(module.sendEvent("onUndeclared", ["x": 1]))

        // Unsubscribe stops delivery
        context.moduleRegistry.removeEventListener(token: token)
        XCTAssertTrue(module.sendEvent("onTick", ["step": 3]))
        XCTAssertEqual(receivedSteps, [1, 2])
    }

    // MARK: 4. ExpoView + Prop on UIView

    func testExpoViewAndPropsOnUIView() throws {
        let context = AppContext()
        context.moduleRegistry.register(SampleDemoModule())

        let parent = UIView(frame: CGRect(x: 0, y: 0, width: 320, height: 200))
        let created = try context.moduleRegistry.createView(moduleName: "SampleDemo")
        XCTAssertTrue(created.view is ExpoView)
        guard let badgeView = created.view as? SampleBadgeView else {
            XCTFail("Expected SampleBadgeView subclassing ExpoView/UIView")
            return
        }

        let asUIView: UIView = badgeView
        XCTAssertTrue(asUIView === badgeView)
        XCTAssertTrue(badgeView.appContext === context)
        XCTAssertEqual(context.moduleRegistry.viewId(for: badgeView), created.id)
        XCTAssertTrue(context.moduleRegistry.view(forId: created.id) === badgeView)

        parent.addSubview(badgeView)
        XCTAssertTrue(badgeView.superview === parent)

        try context.moduleRegistry.setViewProp(viewId: created.id, propName: "title", value: "Badge")
        try context.moduleRegistry.setViewProp(viewId: created.id, propName: "opacity", value: 0.75)
        try context.moduleRegistry.setViewProp(viewId: created.id, propName: "cornerRadius", value: 12)

        XCTAssertEqual(badgeView.title, "Badge")
        XCTAssertEqual(badgeView.accessibilityLabel, "Badge")
        XCTAssertEqual(badgeView.alpha, 0.75, accuracy: 1e-6)
        XCTAssertEqual(badgeView.cornerRadiusValue, 12, accuracy: 1e-6)
        XCTAssertEqual(badgeView.layer.cornerRadius, 12, accuracy: 1e-6)

        context.moduleRegistry.destroyView(id: created.id)
        XCTAssertNil(badgeView.superview)
        XCTAssertNil(context.moduleRegistry.view(forId: created.id))
        XCTAssertThrowsError(try context.moduleRegistry.setViewProp(viewId: created.id, propName: "title", value: "After"))
    }

    // MARK: 5. Object Identity & OnDestroy Disposal

    func testObjectIdentityAndExplicitDisposal() throws {
        let context = AppContext()
        let module = SampleDemoModule()

        let handleId = context.moduleRegistry.register(module)
        XCTAssertEqual(module.createdCount, 1)
        XCTAssertEqual(module.destroyedCount, 0)

        // Re-registering the same instance preserves identity and handle without re-firing OnCreate
        let sameHandleId = context.moduleRegistry.register(module)
        XCTAssertEqual(sameHandleId, handleId)
        XCTAssertEqual(module.createdCount, 1)
        XCTAssertTrue(context.moduleRegistry.module(named: "SampleDemo") === module)
        XCTAssertTrue(context.moduleRegistry.module(forObjectId: handleId) === module)
        XCTAssertEqual(context.moduleRegistry.objectId(for: module), handleId)

        // Generic object identity tracking
        let nativeObj = TrackedNativeHandle()
        let objId1 = context.moduleRegistry.trackObject(nativeObj)
        let objId2 = context.moduleRegistry.trackObject(nativeObj)
        XCTAssertEqual(objId1, objId2)
        XCTAssertTrue(context.moduleRegistry.object(forId: objId1) === nativeObj)

        let createdView = try context.moduleRegistry.createView(moduleName: "SampleDemo")
        var eventsAfterDispose = 0
        context.moduleRegistry.addEventListener(moduleName: "SampleDemo", eventName: "onTick") { _ in
            eventsAfterDispose += 1
        }

        // Explicit disposal runs OnDestroy once, detaches context, views, objects, and listeners
        context.dispose()
        XCTAssertEqual(module.destroyedCount, 1)
        XCTAssertNil(module.appContext)
        XCTAssertNil(context.moduleRegistry.module(named: "SampleDemo"))
        XCTAssertNil(context.moduleRegistry.module(forObjectId: handleId))
        XCTAssertNil(context.moduleRegistry.view(forId: createdView.id))
        XCTAssertNil(context.moduleRegistry.object(forId: objId1))
        XCTAssertFalse(module.sendEvent("onTick", ["step": 100]))
        XCTAssertEqual(eventsAfterDispose, 0)

        // Disposal is idempotent
        context.dispose()
        XCTAssertEqual(module.destroyedCount, 1)

        // Calls on disposed registry fail cleanly
        XCTAssertThrowsError(try context.moduleRegistry.callFunction("SampleDemo", method: "add", args: [1, 2])) { err in
            XCTAssertEqual((err as? ExpoModuleError)?.code, "ERR_REGISTRY_DISPOSED")
        }
    }

    // MARK: 6. HapticsModule

    func testHapticsModuleAsyncMethodsAndRecorder() async throws {
        let recorder = OpenPeachHapticsRecorder()
        let context = AppContext()
        let haptics = HapticsModule(recorder: recorder)
        context.moduleRegistry.register(haptics)

        XCTAssertTrue(context.moduleRegistry.hasModule(named: "ExpoHaptics"))

        try await context.moduleRegistry.callAsyncFunction("ExpoHaptics", method: "impactAsync", args: ["medium"])
        try await context.moduleRegistry.callAsyncFunction("ExpoHaptics", method: "notificationAsync", args: ["success"])
        try await context.moduleRegistry.callAsyncFunction("ExpoHaptics", method: "selectionAsync", args: [])

        let events = recorder.snapshot()
        XCTAssertEqual(events.count, 3)
        XCTAssertEqual(events[0].kind, "impact")
        XCTAssertEqual(events[0].style, "medium")
        XCTAssertEqual(events[0].timestampMs, 42_500)
        XCTAssertTrue(events[0].prepared)

        XCTAssertEqual(events[1].kind, "notification")
        XCTAssertEqual(events[1].style, "success")

        XCTAssertEqual(events[2].kind, "selection")
        XCTAssertEqual(events[2].style, "selection")

        let json = recorder.eventsJSON()
        XCTAssertTrue(json.contains("\"kind\":\"impact\""))
        XCTAssertTrue(json.contains("\"style\":\"success\""))

        // Invalid enum rawValue rejects cleanly
        do {
            try await context.moduleRegistry.callAsyncFunction("ExpoHaptics", method: "impactAsync", args: ["ultra"])
            XCTFail("Expected ERR_INVALID_ARGUMENT for unknown ImpactStyle")
        } catch let err as ExpoModuleError {
            XCTAssertEqual(err.code, "ERR_INVALID_ARGUMENT")
        }
    }

    // MARK: 7. FontModule calling op_font_register

    func testFontModuleRegistersViaOpFontRegister() async throws {
        let context = AppContext()
        let fontModule = FontModule()
        context.moduleRegistry.register(fontModule)

        XCTAssertTrue(context.moduleRegistry.hasModule(named: "ExpoFontLoader"))
        let initialLoaded = try context.moduleRegistry.callFunction("ExpoFontLoader", method: "getLoadedFonts") as? [String]
        XCTAssertEqual(initialLoaded, [])

        // Fake TTF/OTF payload bytes
        let fontBytes: [UInt8] = [0x00, 0x01, 0x00, 0x00, 0x4F, 0x54, 0x54, 0x4F]
        FontHostMockState.shared.familyNameToReturn = "PeachSans-Bold"

        let registered = try await context.moduleRegistry.callAsyncFunction(
            "ExpoFontLoader",
            method: "loadAsync",
            args: ["PeachBold", Data(fontBytes)]
        ) as? String

        XCTAssertEqual(registered, "PeachSans-Bold")
        XCTAssertEqual(FontHostMockState.shared.registeredPayloads.count, 1)
        XCTAssertEqual(FontHostMockState.shared.registeredPayloads[0], fontBytes)

        let loaded = try context.moduleRegistry.callFunction("ExpoFontLoader", method: "getLoadedFonts") as? [String]
        XCTAssertEqual(loaded, ["PeachBold"])
        XCTAssertEqual(fontModule.resolvedFamily(for: "PeachBold"), "PeachSans-Bold")

        // Verify CoreText CTFont creation uses the registered family
        let ctFont = fontModule.makeCTFont(for: "PeachBold", size: 18)
        XCTAssertNotNil(ctFont)
        XCTAssertEqual(ctFont.map { CTFontCopyFamilyName($0) }, "PeachSans-Bold")
        XCTAssertEqual(ctFont.map { CTFontGetSize($0) }, 18)

        // Verify failure propagation when op_font_register returns negative status
        FontHostMockState.shared.statusOverride = Int32(OP_STATUS_INVALID)
        do {
            _ = try await context.moduleRegistry.callAsyncFunction(
                "ExpoFontLoader",
                method: "loadAsync",
                args: ["BrokenFont", fontBytes]
            )
            XCTFail("Expected ERR_FONT_REGISTER_FAILED")
        } catch let err as ExpoModuleError {
            XCTAssertEqual(err.code, "ERR_FONT_REGISTER_FAILED")
        }

        // Disposal clears loaded fonts
        context.dispose()
        XCTAssertEqual(fontModule.getLoadedFonts(), [])
        XCTAssertNil(fontModule.resolvedFamily(for: "PeachBold"))
    }
}
