// Clean-room Intents for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: intents. Coverage rationale: Siri shortcuts donated by apps
// Key surface: INIntent/INInteraction donation recorded in-memory.

import Foundation

/// INIntent value model with donations recorded in-memory (the runtime has no Siri, so
/// donations persist only for the process lifetime - the correct behavior with no system store).
open class INIntent: NSObject, NSSecureCoding, @unchecked Sendable {
    public static var supportsSecureCoding: Bool { true }
    public var identifier: String?
    public override init() { super.init() }
    public required init?(coder: NSCoder) { self.identifier = coder.decodeObject(of: NSString.self, forKey: "identifier") as String?; super.init() }
    public func encode(with coder: NSCoder) { coder.encode(identifier as NSString?, forKey: "identifier") }
}

public final class INInteraction: NSObject, NSSecureCoding, @unchecked Sendable {
    public static var supportsSecureCoding: Bool { true }
    public let intent: INIntent
    public let dateInterval: DateInterval?
    public init(intent: INIntent, dateInterval: DateInterval? = nil) {
        self.intent = intent
        self.dateInterval = dateInterval
        super.init()
    }
    public required init?(coder: NSCoder) { return nil }
    public func encode(with coder: NSCoder) {}
    /// Record this interaction. The runtime keeps donations in-memory only.
    public func donate() async throws {
        await INDonationCenter.shared.record(self)
    }
}

public actor INDonationCenter {
    public static let shared = INDonationCenter()
    public private(set) var donations: [INIntent] = []
    func record(_ interaction: INInteraction) { donations.append(interaction.intent) }
}
