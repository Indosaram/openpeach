import Foundation
import OpenPeachFoundation

public enum CNEntityType: Int, Sendable {
    case contacts = 0
}

public enum CNAuthorizationStatus: Int, Sendable {
    case notDetermined = 0
    case restricted = 1
    case denied = 2
    case authorized = 3
    case limited = 4
}

public final class CNPhoneNumber: Equatable, @unchecked Sendable {
    public let stringValue: String
    public init(stringValue: String) {
        self.stringValue = stringValue
    }
    public static func == (lhs: CNPhoneNumber, rhs: CNPhoneNumber) -> Bool {
        lhs.stringValue == rhs.stringValue
    }
}

public final class CNPostalAddress: Equatable, @unchecked Sendable {
    public var street: String
    public var city: String
    public var state: String
    public var postalCode: String
    public var country: String

    public init(street: String = "", city: String = "", state: String = "", postalCode: String = "", country: String = "") {
        self.street = street
        self.city = city
        self.state = state
        self.postalCode = postalCode
        self.country = country
    }

    public static func == (lhs: CNPostalAddress, rhs: CNPostalAddress) -> Bool {
        lhs.street == rhs.street && lhs.city == rhs.city && lhs.state == rhs.state
            && lhs.postalCode == rhs.postalCode && lhs.country == rhs.country
    }
}

public final class CNLabeledValue<ValueType>: @unchecked Sendable {
    public let identifier: String
    public let label: String?
    public let value: ValueType

    public init(label: String?, value: ValueType, identifier: String = UUID().uuidString) {
        self.identifier = identifier
        self.label = label
        self.value = value
    }
}

public let CNLabelHome = "_$!<Home>!$_"
public let CNLabelWork = "_$!<Work>!$_"
public let CNLabelPhoneNumberMobile = "_$!<Mobile>!$_"

public let CNContactGivenNameKey = "givenName"
public let CNContactFamilyNameKey = "familyName"
public let CNContactOrganizationNameKey = "organizationName"
public let CNContactPhoneNumbersKey = "phoneNumbers"
public let CNContactEmailAddressesKey = "emailAddresses"
public let CNContactPostalAddressesKey = "postalAddresses"

open class CNContact: @unchecked Sendable {
    public var identifier: String
    public var givenName: String
    public var familyName: String
    public var organizationName: String
    public var phoneNumbers: [CNLabeledValue<CNPhoneNumber>]
    public var emailAddresses: [CNLabeledValue<String>]
    public var postalAddresses: [CNLabeledValue<CNPostalAddress>]

    public init(
        identifier: String = UUID().uuidString,
        givenName: String = "",
        familyName: String = "",
        organizationName: String = "",
        phoneNumbers: [CNLabeledValue<CNPhoneNumber>] = [],
        emailAddresses: [CNLabeledValue<String>] = [],
        postalAddresses: [CNLabeledValue<CNPostalAddress>] = []
    ) {
        self.identifier = identifier
        self.givenName = givenName
        self.familyName = familyName
        self.organizationName = organizationName
        self.phoneNumbers = phoneNumbers
        self.emailAddresses = emailAddresses
        self.postalAddresses = postalAddresses
    }

    public func mutableCopyContact() -> CNMutableContact {
        CNMutableContact(
            identifier: identifier,
            givenName: givenName,
            familyName: familyName,
            organizationName: organizationName,
            phoneNumbers: phoneNumbers,
            emailAddresses: emailAddresses,
            postalAddresses: postalAddresses
        )
    }
}

public final class CNMutableContact: CNContact, @unchecked Sendable {}

public struct CNContactPredicate: @unchecked Sendable {
    public let matches: (CNContact) -> Bool
    public init(_ matches: @escaping (CNContact) -> Bool) { self.matches = matches }

    public static func predicateForContacts(matchingName name: String) -> CNContactPredicate {
        CNContactPredicate { c in
            let full = "\(c.givenName) \(c.familyName) \(c.organizationName)"
            return full.localizedCaseInsensitiveContains(name)
        }
    }

    public static func predicateForContacts(withIdentifiers ids: [String]) -> CNContactPredicate {
        let set = Set(ids)
        return CNContactPredicate { set.contains($0.identifier) }
    }
}

public final class CNContactFetchRequest: @unchecked Sendable {
    public var keysToFetch: [String]
    public var predicate: CNContactPredicate?

    public init(keysToFetch: [String]) {
        self.keysToFetch = keysToFetch
    }
}

public final class CNSaveRequest: @unchecked Sendable {
    internal var additions: [CNMutableContact] = []
    internal var updates: [CNMutableContact] = []
    internal var deletions: [CNMutableContact] = []

    public init() {}

    public func add(_ contact: CNMutableContact, toContainerWithIdentifier containerIdentifier: String?) {
        additions.append(contact)
    }

    public func update(_ contact: CNMutableContact) {
        updates.append(contact)
    }

    public func delete(_ contact: CNMutableContact) {
        deletions.append(contact)
    }
}

public enum CNContactsError: Error, Sendable {
    case authorizationDenied
}

public final class OpenPeachContactsRegistry: @unchecked Sendable {
    public static let shared = OpenPeachContactsRegistry()
    private let lock = NSLock()
    private var authStatus: CNAuthorizationStatus = .authorized
    private var contacts: [String: CNContact] = [:]

    private init() {}

    public func setAuthorizationStatus(_ status: CNAuthorizationStatus) {
        lock.lock(); defer { lock.unlock() }
        authStatus = status
    }

    public func authorizationStatus() -> CNAuthorizationStatus {
        lock.lock(); defer { lock.unlock() }
        return authStatus
    }

    private func cloneContact(_ c: CNContact) -> CNContact {
        CNContact(
            identifier: c.identifier,
            givenName: c.givenName,
            familyName: c.familyName,
            organizationName: c.organizationName,
            phoneNumbers: c.phoneNumbers,
            emailAddresses: c.emailAddresses
        )
    }

    public func reset(seed: [CNContact] = []) {
        lock.lock(); defer { lock.unlock() }
        contacts.removeAll()
        for c in seed { contacts[c.identifier] = cloneContact(c) }
        authStatus = .authorized
    }

    internal func allContacts() -> [CNContact] {
        lock.lock(); defer { lock.unlock() }
        return contacts.values.map { cloneContact($0) }
    }

    internal func apply(_ req: CNSaveRequest) {
        lock.lock(); defer { lock.unlock() }
        for c in req.additions { contacts[c.identifier] = cloneContact(c) }
        for c in req.updates { contacts[c.identifier] = cloneContact(c) }
        for c in req.deletions { contacts.removeValue(forKey: c.identifier) }
    }
}

public final class CNContactStore: @unchecked Sendable {
    public init() {}

    public static func authorizationStatus(for entityType: CNEntityType) -> CNAuthorizationStatus {
        OpenPeachContactsRegistry.shared.authorizationStatus()
    }

    public func requestAccess(for entityType: CNEntityType) async throws -> Bool {
        let status = OpenPeachContactsRegistry.shared.authorizationStatus()
        if status == .notDetermined {
            OpenPeachContactsRegistry.shared.setAuthorizationStatus(.authorized)
            return true
        }
        return status == .authorized || status == .limited
    }

    public func unifiedContacts(matching predicate: CNContactPredicate, keysToFetch keys: [String]) throws -> [CNContact] {
        let status = OpenPeachContactsRegistry.shared.authorizationStatus()
        guard status == .authorized || status == .limited else {
            throw CNContactsError.authorizationDenied
        }
        return OpenPeachContactsRegistry.shared.allContacts().filter(predicate.matches)
    }

    public func enumerateContacts(with fetchRequest: CNContactFetchRequest, usingBlock block: (CNContact, UnsafeMutablePointer<Bool>) -> Void) throws {
        let status = OpenPeachContactsRegistry.shared.authorizationStatus()
        guard status == .authorized || status == .limited else {
            throw CNContactsError.authorizationDenied
        }
        var stop = false
        for contact in OpenPeachContactsRegistry.shared.allContacts() {
            if let pred = fetchRequest.predicate, !pred.matches(contact) { continue }
            block(contact, &stop)
            if stop { break }
        }
    }

    public func execute(_ saveRequest: CNSaveRequest) throws {
        let status = OpenPeachContactsRegistry.shared.authorizationStatus()
        guard status == .authorized || status == .limited else {
            throw CNContactsError.authorizationDenied
        }
        OpenPeachContactsRegistry.shared.apply(saveRequest)
    }
}
