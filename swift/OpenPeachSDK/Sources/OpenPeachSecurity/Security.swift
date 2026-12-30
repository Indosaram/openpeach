import OpenPeachFoundation
#if canImport(Darwin)
import Darwin
#endif

// The keychain item API. Items live in this process: a page has no storage that is protected the
// way the keychain is, so nothing is written out and a reload starts empty. The page also has no
// entitlements; as in a signed app, any access group the app names is taken as its own.
// Key values were printed from Apple's Security.

public var kSecAttrAccessControl: CFString { "accc" as CFString }
public var kSecAttrAccessGroup: CFString { "agrp" as CFString }
public var kSecAttrAccessible: CFString { "pdmn" as CFString }
public var kSecAttrAccessibleAfterFirstUnlock: CFString { "ck" as CFString }
public var kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly: CFString { "cku" as CFString }
public var kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly: CFString { "akpu" as CFString }
public var kSecAttrAccessibleWhenUnlocked: CFString { "ak" as CFString }
public var kSecAttrAccessibleWhenUnlockedThisDeviceOnly: CFString { "aku" as CFString }
public var kSecAttrAccount: CFString { "acct" as CFString }
public var kSecAttrApplicationLabel: CFString { "klbl" as CFString }
public var kSecAttrApplicationTag: CFString { "atag" as CFString }
public var kSecAttrComment: CFString { "icmt" as CFString }
public var kSecAttrCreationDate: CFString { "cdat" as CFString }
public var kSecAttrCreator: CFString { "crtr" as CFString }
public var kSecAttrDescription: CFString { "desc" as CFString }
public var kSecAttrGeneric: CFString { "gena" as CFString }
public var kSecAttrIsInvisible: CFString { "invi" as CFString }
public var kSecAttrIsNegative: CFString { "nega" as CFString }
public var kSecAttrKeyClass: CFString { "kcls" as CFString }
public var kSecAttrKeyClassPrivate: CFString { "1" as CFString }
public var kSecAttrKeyClassPublic: CFString { "0" as CFString }
public var kSecAttrKeyClassSymmetric: CFString { "2" as CFString }
public var kSecAttrKeySizeInBits: CFString { "bsiz" as CFString }
public var kSecAttrKeyType: CFString { "type" as CFString }
public var kSecAttrKeyTypeEC: CFString { "73" as CFString }
public var kSecAttrKeyTypeECDSA: CFString { "73" as CFString }
public var kSecAttrKeyTypeECSECPrimeRandom: CFString { "73" as CFString }
public var kSecAttrKeyTypeRSA: CFString { "42" as CFString }
public var kSecAttrLabel: CFString { "labl" as CFString }
public var kSecAttrModificationDate: CFString { "mdat" as CFString }
public var kSecAttrPath: CFString { "path" as CFString }
public var kSecAttrPort: CFString { "port" as CFString }
public var kSecAttrProtocol: CFString { "ptcl" as CFString }
public var kSecAttrServer: CFString { "srvr" as CFString }
public var kSecAttrService: CFString { "svce" as CFString }
public var kSecAttrSynchronizable: CFString { "sync" as CFString }
public var kSecAttrSynchronizableAny: CFString { "syna" as CFString }
public var kSecAttrType: CFString { "type" as CFString }
public var kSecClass: CFString { "class" as CFString }
public var kSecClassCertificate: CFString { "cert" as CFString }
public var kSecClassGenericPassword: CFString { "genp" as CFString }
public var kSecClassIdentity: CFString { "idnt" as CFString }
public var kSecClassInternetPassword: CFString { "inet" as CFString }
public var kSecClassKey: CFString { "keys" as CFString }
public var kSecMatchCaseInsensitive: CFString { "m_CaseInsensitive" as CFString }
public var kSecMatchDiacriticInsensitive: CFString { "m_DiacriticInsensitive" as CFString }
public var kSecMatchEmailAddressIfPresent: CFString { "m_EmailAddressIfPresent" as CFString }
public var kSecMatchHostOrSubdomainOfHost: CFString { "m_HostOrSubdomainOfHost" as CFString }
public var kSecMatchIssuers: CFString { "m_Issuers" as CFString }
public var kSecMatchItemList: CFString { "m_ItemList" as CFString }
public var kSecMatchLimit: CFString { "m_Limit" as CFString }
public var kSecMatchLimitAll: CFString { "m_LimitAll" as CFString }
public var kSecMatchLimitOne: CFString { "m_LimitOne" as CFString }
public var kSecMatchPolicy: CFString { "m_Policy" as CFString }
public var kSecMatchSearchList: CFString { "m_SearchList" as CFString }
public var kSecMatchSubjectContains: CFString { "m_SubjectContains" as CFString }
public var kSecMatchSubjectEndsWith: CFString { "m_SubjectEndsWith" as CFString }
public var kSecMatchSubjectStartsWith: CFString { "m_SubjectStartsWith" as CFString }
public var kSecMatchSubjectWholeString: CFString { "m_SubjectWholeString" as CFString }
public var kSecMatchTrustedOnly: CFString { "m_TrustedOnly" as CFString }
public var kSecMatchValidOnDate: CFString { "m_ValidOnDate" as CFString }
public var kSecMatchWidthInsensitive: CFString { "m_WidthInsensitive" as CFString }
public var kSecReturnAttributes: CFString { "r_Attributes" as CFString }
public var kSecReturnData: CFString { "r_Data" as CFString }
public var kSecReturnPersistentRef: CFString { "r_PersistentRef" as CFString }
public var kSecReturnRef: CFString { "r_Ref" as CFString }
public var kSecUseAuthenticationContext: CFString { "u_AuthCtx" as CFString }
public var kSecUseAuthenticationUI: CFString { "u_AuthUI" as CFString }
public var kSecUseAuthenticationUIAllow: CFString { "u_AuthUIA" as CFString }
public var kSecUseAuthenticationUIFail: CFString { "u_AuthUIF" as CFString }
public var kSecUseAuthenticationUISkip: CFString { "u_AuthUIS" as CFString }
public var kSecUseDataProtectionKeychain: CFString { "nleg" as CFString }
public var kSecValueData: CFString { "v_Data" as CFString }
public var kSecValuePersistentRef: CFString { "v_PersistentRef" as CFString }
public var kSecValueRef: CFString { "v_Ref" as CFString }

/// SecBase.h
public var errSecSuccess: OSStatus { 0 }
public var errSecUnimplemented: OSStatus { -4 }
public var errSecParam: OSStatus { -50 }
public var errSecAllocate: OSStatus { -108 }
public var errSecUserCanceled: OSStatus { -128 }
public var errSecNotAvailable: OSStatus { -25291 }
public var errSecAuthFailed: OSStatus { -25293 }
public var errSecDuplicateItem: OSStatus { -25299 }
public var errSecItemNotFound: OSStatus { -25300 }
public var errSecInteractionNotAllowed: OSStatus { -25308 }
public var errSecDecode: OSStatus { -26275 }
public var errSecMissingEntitlement: OSStatus { -34018 }

private struct Keychain: @unchecked Sendable {
    typealias Item = [String: Any]
    static let shared = Mutexed()

    final class Mutexed: @unchecked Sendable {
        private let lock = NSLock()
        private var items: [Item] = []
        func with<T>(_ body: (inout [Item]) -> T) -> T { lock.withLock { body(&items) } }
    }

    /// Keys that steer a call instead of describing an item.
    static let steering: Set<String> = Set(
        [
            kSecReturnData, kSecReturnAttributes, kSecReturnRef, kSecReturnPersistentRef, kSecMatchLimit,
            kSecUseDataProtectionKeychain, kSecUseAuthenticationUI, kSecUseAuthenticationContext,
        ].map { $0 as String })

    /// What makes an item unique per class (SecItemAdd, errSecDuplicateItem documentation).
    static func primaryKey(of itemClass: String) -> [String] {
        let shared = [kSecAttrAccessGroup, kSecAttrSynchronizable]
        let own: [CFString]
        switch itemClass as CFString {
        case kSecClassGenericPassword: own = [kSecAttrAccount, kSecAttrService]
        case kSecClassInternetPassword:
            own = [kSecAttrAccount, kSecAttrServer, kSecAttrProtocol, kSecAttrPort, kSecAttrPath]
        default: own = [kSecAttrApplicationLabel, kSecAttrApplicationTag, kSecAttrKeyType, kSecAttrLabel]
        }
        return (own + shared).map { $0 as String }
    }

    static func isSame(_ one: Any?, _ other: Any?) -> Bool {
        switch (one, other) {
        case (nil, nil): return true
        case (let one as String, let other as String): return one == other
        case (let one as Data, let other as Data): return one == other
        case (let one as Bool, let other as Bool): return one == other
        case (let one as NSObject, let other as NSObject): return one.isEqual(other)
        default: return false
        }
    }

    static func matches(_ item: Item, _ query: Item) -> Bool {
        query.allSatisfy { key, wanted in
            if steering.contains(key) || key == kSecValueData as String { return true }
            if key == kSecAttrSynchronizable as String {
                if wanted as? String == kSecAttrSynchronizableAny as String { return true }
                return (wanted as? Bool ?? false) == (item[key] as? Bool ?? false)
            }
            return isSame(item[key], wanted)
        }
        // Without the key a search only sees items that do not synchronize.
        && (query[kSecAttrSynchronizable as String] != nil || !(item[kSecAttrSynchronizable as String] as? Bool ?? false))
    }
}

@discardableResult
public func SecItemAdd(_ attributes: CFDictionary, _ result: UnsafeMutablePointer<CFTypeRef?>?) -> OSStatus {
    guard let given = attributes as? [String: Any], let itemClass = given[kSecClass as String] as? String else {
        return errSecParam
    }
    var item = given.filter { !Keychain.steering.contains($0.key) }
    let now = Date()
    item[kSecAttrCreationDate as String] = now
    item[kSecAttrModificationDate as String] = now
    return Keychain.shared.with { items in
        let key = Keychain.primaryKey(of: itemClass)
        let isThere = items.contains { other in
            other[kSecClass as String] as? String == itemClass
                && key.allSatisfy { Keychain.isSame(other[$0] ?? missing($0), item[$0] ?? missing($0)) }
        }
        guard !isThere else { return errSecDuplicateItem }
        items.append(item)
        result?.pointee = answer([item], to: given)
        return errSecSuccess
    }
}

private func missing(_ key: String) -> Any? { key == kSecAttrSynchronizable as String ? false : nil }

private func answer(_ found: [[String: Any]], to query: [String: Any]) -> CFTypeRef? {
    let wantsData = query[kSecReturnData as String] as? Bool ?? false
    let wantsAttributes = query[kSecReturnAttributes as String] as? Bool ?? false
    let all: [AnyObject] = found.compactMap { item in
        if wantsAttributes {
            let shown = wantsData ? item : item.filter { $0.key != kSecValueData as String }
            return shown as AnyObject
        }
        return wantsData ? item[kSecValueData as String].map { $0 as AnyObject } : nil
    }
    return query[kSecMatchLimit as String] as? String == kSecMatchLimitAll as String ? all as AnyObject : all.first
}

@discardableResult
public func SecItemCopyMatching(_ query: CFDictionary, _ result: UnsafeMutablePointer<CFTypeRef?>?) -> OSStatus {
    guard let query = query as? [String: Any], query[kSecClass as String] != nil else { return errSecParam }
    let found = Keychain.shared.with { items in items.filter { Keychain.matches($0, query) } }
    guard !found.isEmpty else { return errSecItemNotFound }
    result?.pointee = answer(found, to: query)
    return errSecSuccess
}

@discardableResult
public func SecItemUpdate(_ query: CFDictionary, _ attributesToUpdate: CFDictionary) -> OSStatus {
    guard let query = query as? [String: Any], let changes = attributesToUpdate as? [String: Any],
        query[kSecClass as String] != nil
    else { return errSecParam }
    return Keychain.shared.with { items in
        let which = items.indices.filter { Keychain.matches(items[$0], query) }
        for index in which {
            items[index].merge(changes) { $1 }
            items[index][kSecAttrModificationDate as String] = Date()
        }
        return which.isEmpty ? errSecItemNotFound : errSecSuccess
    }
}

@discardableResult
public func SecItemDelete(_ query: CFDictionary) -> OSStatus {
    guard let query = query as? [String: Any], query[kSecClass as String] != nil else { return errSecParam }
    return Keychain.shared.with { items in
        let before = items.count
        items.removeAll { Keychain.matches($0, query) }
        return items.count == before ? errSecItemNotFound : errSecSuccess
    }
}

public func SecCopyErrorMessageString(_ status: OSStatus, _ reserved: UnsafeMutableRawPointer?) -> CFString? {
    switch status {
    case errSecSuccess: "No error." as CFString
    case errSecDuplicateItem: "The specified item already exists in the keychain." as CFString
    case errSecItemNotFound: "The specified item could not be found in the keychain." as CFString
    case errSecParam: "One or more parameters passed to a function were not valid." as CFString
    default: "OSStatus \(status)" as CFString
    }
}

public final class SecRandom: Sendable { fileprivate init() {} }
public typealias SecRandomRef = SecRandom
public let kSecRandomDefault: SecRandomRef? = nil

/// Bytes of the system generator, which is cryptographically secure on every platform Swift supports.
@discardableResult
public func SecRandomCopyBytes(_ rnd: SecRandomRef?, _ count: Int, _ bytes: UnsafeMutableRawPointer) -> Int32 {
    var generator = SystemRandomNumberGenerator()
    for index in 0..<count { bytes.storeBytes(of: UInt8.random(in: .min ... .max, using: &generator), toByteOffset: index, as: UInt8.self) }
    return errSecSuccess
}
