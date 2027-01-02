import DataDetection
import Foundation
import GameplayKit
import Intents
import MobileCoreServices
import Symbols
import TabularData
import Testing

@Suite("New framework wave", .serialized)
struct NewFrameworkWaveTests {
    // MARK: - MobileCoreServices

    @Test("Legacy kUTType constants match Apple's identifier strings")
    func mobileCoreServicesUTIConstants() {
        #expect(MobileCoreServicesUTI.kUTTypePNG == "public.png")
        #expect(MobileCoreServicesUTI.kUTTypeJPEG == "public.jpeg")
        #expect(MobileCoreServicesUTI.kUTTypePDF == "com.adobe.pdf")
        #expect(MobileCoreServicesUTI.kUTTypeJSON == "public.json")
        #expect(MobileCoreServicesUTI.kUTTypePlainText == "public.plain-text")
        #expect(MobileCoreServicesUTI.kUTTypeFileURL == "public.file-url")
    }

    // MARK: - DataDetection

    @Test("DataDetector finds links, phone numbers and dates with real matches")
    func dataDetectionFindsMatches() {
        let detector = DataDetector()
        let text = "Call +1 (415) 555-0132 or visit https://example.com on 2027-01-15."
        let found = detector.detections(in: text)
        #expect(found.contains { $0.kind == .link && $0.value == "https://example.com" })
        #expect(found.contains { $0.kind == .date && $0.value == "2027-01-15" })
        #expect(found.contains { $0.kind == .phoneNumber })
        #expect(detector.detections(in: "nothing here").isEmpty)
    }

    // MARK: - GameplayKit

    @Test("GKEntity component add/lookup/remove and GKStateMachine transitions")
    func gameplayKitECSAndStateMachine() {
        final class HealthComponent: GKComponent { var hp = 10 }
        final class PositionComponent: GKComponent { var x = 0.0 }
        let entity = GKEntity()
        let health = HealthComponent()
        entity.addComponent(health)
        entity.addComponent(PositionComponent())
        #expect(entity.component(ofType: HealthComponent.self) === health)
        #expect(entity.components.count == 2)
        entity.removeComponent(ofType: PositionComponent.self)
        #expect(entity.component(ofType: PositionComponent.self) == nil)
        #expect(entity.components.count == 1)

        final class IdleState: GKState {}
        final class RunState: GKState {}
        let idle = IdleState()
        let run = RunState()
        let machine = GKStateMachine(states: [idle, run])
        #expect(machine.enter(IdleState.self))
        #expect(machine.currentState === idle)
        #expect(machine.enter(RunState.self))
        #expect(machine.currentState === run)
        #expect(!machine.enter(GKState.self)) // unregistered class cannot be entered
    }

    // MARK: - Intents

    @Test("INInteraction donation records the intent in-memory")
    func intentsDonation() async {
        let intent = INIntent()
        intent.identifier = "com.example.order"
        let interaction = INInteraction(intent: intent)
        try? await interaction.donate()
        let donations = await INDonationCenter.shared.donations
        #expect(donations.contains { $0.identifier == "com.example.order" })
    }

    // MARK: - Symbols

    @Test("SFSymbol names carry Apple's raw symbol strings")
    func symbolNames() {
        #expect(SFSymbolName.starFill.rawValue == "star.fill")
        #expect(SFSymbolName.checkmark.rawValue == "checkmark")
        #expect(SFSymbolName.gearshape.rawValue == "gearshape")
        let catalog = SymbolCatalog()
        #expect(catalog.lookup(.star) == .found)
        #expect(catalog.lookup(SFSymbolName(rawValue: "")) == .missing)
        #expect(catalog.lookup(SFSymbolName(rawValue: "not.a.real.symbol")) == .missing)
    }

    // MARK: - TabularData

    @Test("DataFrame stores and reads back typed column values")
    func tabularDataFrame() {
        var frame = DataFrame()
        frame.append(column: AnyColumn(name: "name", values: [.string("a"), .string("b")]))
        frame.append(column: AnyColumn(name: "score", values: [.int(1), .int(2)]))
        #expect(frame.rows == 2)
        #expect(frame.column(named: "score")?.values[1].intValue == 2)
        let row = frame.row(0)
        #expect(row["name"]?.stringValue == "a")
        #expect(row["score"]?.intValue == 1)
        #expect(frame.column(named: "missing") == nil)
    }
}
