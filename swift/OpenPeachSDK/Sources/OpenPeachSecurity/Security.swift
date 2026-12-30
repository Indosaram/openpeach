// Clean-room Swift 6 implementation of Apple Security / Keychain & SecKey APIs
// with per-app Keychain persistence, LAContext authentication enforcement, and
// simulated Secure Enclave integration backed by OpenPeach CryptoKit.
//
// Module naming note: This target is named `OpenPeachSecurity` (mirroring
// `OpenPeachFoundation` and `OpenPeachObservation`) because on macOS Darwin hosts,
// `Foundation` transitively imports Apple's system `Security` Clang framework.
// Naming a SwiftPM target `Security` shadows Darwin's system `Security` module
// during `swift test` and introduces a dependency cycle with `LocalAuthentication`.

import CryptoKit
import Foundation
import LocalAuthentication

#if !canImport(Darwin)
public typealias OSStatus = Int32
#endif

// MARK: - OSStatus Error Codes

public let errSecSuccess: OSStatus = 0
public let errSecUnimplemented: OSStatus = -4
public let errSecParam: OSStatus = -50
public let errSecAllocate: OSStatus = -108
public let errSecUserCanceled: OSStatus = -128
public let errSecNotAvailable: OSStatus = -25291
public let errSecAuthFailed: OSStatus = -25293
public let errSecDuplicateItem: OSStatus = -25299
public let errSecItemNotFound: OSStatus = -25300
public let errSecInteractionNotAllowed: OSStatus = -25308
public let errSecDecode: OSStatus = -26275

// MARK: - Keychain Constants

public let kSecClass: String = "class"
public let kSecClassGenericPassword: String = "genp"
public let kSecClassInternetPassword: String = "inet"
public let kSecClassKey: String = "keys"
public let kSecClassCertificate: String = "cert"
public let kSecClassIdentity: String = "idnt"

public let kSecAttrService: String = "svce"
public let kSecAttrAccount: String = "acct"
public let kSecAttrLabel: String = "labl"
public let kSecAttrServer: String = "srvr"
public let kSecAttrAccessGroup: String = "agrp"
public let kSecAttrAccessible: String = "pdmn"
public let kSecAttrAccessibleWhenUnlocked: String = "ak"
public let kSecAttrAccessibleAfterFirstUnlock: String = "ck"
public let kSecAttrAccessibleWhenUnlockedThisDeviceOnly: String = "aku"
public let kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly: String = "cku"
public let kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly: String = "akpu"
public let kSecAttrSynchronizable: String = "sync"
public let kSecAttrAccessControl: String = "accc"

public let kSecAttrTokenID: String = "tkid"
public let kSecAttrTokenIDSecureEnclave: String = "com.apple.setoken"

public let kSecAttrKeyType: String = "type"
public let kSecAttrKeyTypeECSECPrimeRandom: String = "73"
public let kSecAttrKeyTypeEC: String = "73"
public let kSecAttrKeyTypeRSA: String = "42"
public let kSecAttrKeySizeInBits: String = "bsiz"
public let kSecAttrKeyClass: String = "kcls"
public let kSecAttrKeyClassPublic: String = "0"
public let kSecAttrKeyClassPrivate: String = "1"
public let kSecAttrIsPermanent: String = "perm"
public let kSecAttrApplicationTag: String = "atag"

public let kSecPrivateKeyAttrs: String = "private"
public let kSecPublicKeyAttrs: String = "public"

public let kSecValueData: String = "v_Data"
public let kSecValueRef: String = "v_Ref"

public let kSecReturnData: String = "r_Data"
public let kSecReturnAttributes: String = "r_Attributes"
public let kSecReturnRef: String = "r_Ref"

public let kSecMatchLimit: String = "m_Limit"
public let kSecMatchLimitOne: String = "m_LimitOne"
public let kSecMatchLimitAll: String = "m_LimitAll"

public let kSecUseAuthenticationContext: String = "u_AuthCtx"
public let kSecUseOperationPrompt: String = "u_OpPrompt"

// MARK: - SecAccessControl

public typealias SecAccessControlCreateFlags = OpenPeachAccessControlFlags
public typealias SecAccessControl = OpenPeachAccessControl

public func SecAccessControlCreateWithFlags(
    _ allocator: Any?,
    _ protection: String,
    _ flags: SecAccessControlCreateFlags,
    _ error: UnsafeMutablePointer<NSError?>?
) -> SecAccessControl? {
    _ = allocator
    guard !protection.isEmpty else {
        error?.pointee = NSError(
            domain: "NSOSStatusErrorDomain",
            code: Int(errSecParam),
            userInfo: [NSLocalizedDescriptionKey: "Invalid SecAccessControl protection attribute."]
        )
        return nil
    }
    return OpenPeachAccessControl(protection: protection, flags: flags)
}

// MARK: - SecKey & SecKeyAlgorithm

public struct SecKeyAlgorithm: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: String

    public init(rawValue: String) {
        self.rawValue = rawValue
    }

    public static let ecdsaSignatureMessageX962SHA256 = SecKeyAlgorithm(rawValue: "algid:sign:ECDSA:message-X962:SHA256")
    public static let ecdsaSignatureDigestX962 = SecKeyAlgorithm(rawValue: "algid:sign:ECDSA:digest-X962")
    public static let ecdsaSignatureDigestX962SHA256 = SecKeyAlgorithm(rawValue: "algid:sign:ECDSA:digest-X962:SHA256")
    public static let ecdsaSignatureDigestX962SHA384 = SecKeyAlgorithm(rawValue: "algid:sign:ECDSA:digest-X962:SHA384")
    public static let ecdsaSignatureDigestX962SHA512 = SecKeyAlgorithm(rawValue: "algid:sign:ECDSA:digest-X962:SHA512")
    public static let ecdsaSignatureMessageX962SHA384 = SecKeyAlgorithm(rawValue: "algid:sign:ECDSA:message-X962:SHA384")
    public static let ecdsaSignatureMessageX962SHA512 = SecKeyAlgorithm(rawValue: "algid:sign:ECDSA:message-X962:SHA512")
    public static let ecdsaSignatureRFC4754 = SecKeyAlgorithm(rawValue: "algid:sign:ECDSA:digest-RFC4754")
    public static let ecdhKeyExchangeStandard = SecKeyAlgorithm(rawValue: "algid:keyexchange:ECDH:standard")
}

internal enum SecKeyStorage: Sendable {
    case softwarePrivateP256(P256.Signing.PrivateKey)
    case secureEnclavePrivateP256(SecureEnclave.P256.Signing.PrivateKey)
    case publicP256(P256.Signing.PublicKey)
}

public final class SecKey: @unchecked Sendable {
    internal let storage: SecKeyStorage
    public let keyType: String
    public let keySizeInBits: Int
    public let isSecureEnclave: Bool
    public let isPrivate: Bool
    public let applicationTag: Data?
    public let label: String?
    public let accessControl: SecAccessControl?
    internal let boundAuthContext: LAContext?
    public let appId: String
    public let simulatorId: String

    internal init(
        storage: SecKeyStorage,
        keyType: String,
        keySizeInBits: Int,
        isSecureEnclave: Bool,
        isPrivate: Bool,
        applicationTag: Data? = nil,
        label: String? = nil,
        accessControl: SecAccessControl? = nil,
        boundAuthContext: LAContext? = nil,
        appId: String? = nil,
        simulatorId: String? = nil
    ) {
        let resolvedAppId: String
        let resolvedSimId: String
        if let appId, let simulatorId {
            resolvedAppId = appId
            resolvedSimId = simulatorId
        } else {
            let snap = OpenPeachSecureEnclaveRuntime.snapshot()
            resolvedAppId = appId ?? snap.appId
            resolvedSimId = simulatorId ?? snap.simulatorId
        }
        self.storage = storage
        self.keyType = keyType
        self.keySizeInBits = keySizeInBits
        self.isSecureEnclave = isSecureEnclave
        self.isPrivate = isPrivate
        self.applicationTag = applicationTag
        self.label = label
        self.accessControl = accessControl
        self.boundAuthContext = boundAuthContext
        self.appId = resolvedAppId
        self.simulatorId = resolvedSimId
    }
}

private func makeSecError(_ status: OSStatus, _ message: String) -> NSError {
    NSError(
        domain: "NSOSStatusErrorDomain",
        code: Int(status),
        userInfo: [NSLocalizedDescriptionKey: message]
    )
}

private func extractApplicationTag(_ raw: Any?) -> Data? {
    if let data = raw as? Data { return data }
    if let str = raw as? String { return Data(str.utf8) }
    return nil
}

public func SecKeyCreateRandomKey(
    _ parameters: [String: Any],
    _ error: UnsafeMutablePointer<NSError?>?
) -> SecKey? {
    let privateAttrs = (parameters[kSecPrivateKeyAttrs] as? [String: Any]) ?? [:]
    let tokenID = (parameters[kSecAttrTokenID] as? String) ?? (privateAttrs[kSecAttrTokenID] as? String)
    let isSE = (tokenID == kSecAttrTokenIDSecureEnclave)

    guard let keyType = parameters[kSecAttrKeyType] as? String else {
        error?.pointee = makeSecError(errSecParam, "Missing kSecAttrKeyType.")
        return nil
    }
    guard let keySize = parameters[kSecAttrKeySizeInBits] as? Int else {
        error?.pointee = makeSecError(errSecParam, "Missing kSecAttrKeySizeInBits.")
        return nil
    }

    let accessControl = (privateAttrs[kSecAttrAccessControl] as? SecAccessControl)
        ?? (parameters[kSecAttrAccessControl] as? SecAccessControl)
    let authContext = (privateAttrs[kSecUseAuthenticationContext] as? LAContext)
        ?? (parameters[kSecUseAuthenticationContext] as? LAContext)
    let isPermanent = (privateAttrs[kSecAttrIsPermanent] as? Bool)
        ?? (parameters[kSecAttrIsPermanent] as? Bool)
        ?? false
    let appTag = extractApplicationTag(privateAttrs[kSecAttrApplicationTag] ?? parameters[kSecAttrApplicationTag])
    let label = (privateAttrs[kSecAttrLabel] as? String) ?? (parameters[kSecAttrLabel] as? String)
    let accessGroup = (privateAttrs[kSecAttrAccessGroup] as? String) ?? (parameters[kSecAttrAccessGroup] as? String)
    let accessible = (privateAttrs[kSecAttrAccessible] as? String) ?? (parameters[kSecAttrAccessible] as? String)

    if isSE {
        guard OpenPeachSecureEnclaveRuntime.snapshot().isAvailable else {
            error?.pointee = makeSecError(
                errSecNotAvailable,
                "Secure Enclave is not available in this simulator configuration."
            )
            return nil
        }
        guard keyType == kSecAttrKeyTypeECSECPrimeRandom else {
            error?.pointee = makeSecError(
                errSecParam,
                "Secure Enclave only supports kSecAttrKeyTypeECSECPrimeRandom (P-256); RSA and other key types are rejected."
            )
            return nil
        }
        guard keySize == 256 else {
            error?.pointee = makeSecError(
                errSecParam,
                "Secure Enclave only supports 256-bit P-256 keys (got \(keySize)-bit)."
            )
            return nil
        }

        let effectiveAC = accessControl ?? .defaultPrivateKeyUsage
        do {
            let seKey = try SecureEnclave.P256.Signing.PrivateKey(
                compactRepresentable: true,
                accessControl: effectiveAC,
                authenticationContext: authContext
            )
            let secKey = SecKey(
                storage: .secureEnclavePrivateP256(seKey),
                keyType: keyType,
                keySizeInBits: 256,
                isSecureEnclave: true,
                isPrivate: true,
                applicationTag: appTag,
                label: label,
                accessControl: effectiveAC,
                boundAuthContext: authContext,
                appId: seKey.boundAppId,
                simulatorId: seKey.boundSimulatorId
            )
            if isPermanent {
                var itemAttrs: [String: Any] = [
                    kSecClass: kSecClassKey,
                    kSecAttrKeyType: keyType,
                    kSecAttrKeySizeInBits: 256,
                    kSecAttrKeyClass: kSecAttrKeyClassPrivate,
                    kSecAttrTokenID: kSecAttrTokenIDSecureEnclave,
                    kSecAttrAccessControl: effectiveAC,
                    kSecValueRef: secKey,
                ]
                if let appTag { itemAttrs[kSecAttrApplicationTag] = appTag }
                if let label { itemAttrs[kSecAttrLabel] = label }
                if let accessGroup { itemAttrs[kSecAttrAccessGroup] = accessGroup }
                if let accessible { itemAttrs[kSecAttrAccessible] = accessible }
                if let authContext { itemAttrs[kSecUseAuthenticationContext] = authContext }
                let status = SecItemAdd(itemAttrs, nil)
                if status != errSecSuccess {
                    error?.pointee = makeSecError(status, "Failed to persist Secure Enclave key in Keychain (status \(status)).")
                    return nil
                }
            }
            return secKey
        } catch let ckErr as CryptoKitError {
            let code: OSStatus = (ckErr == .secureEnclaveUnavailable) ? errSecNotAvailable : errSecAuthFailed
            error?.pointee = makeSecError(code, "Secure Enclave key creation failed: \(ckErr)")
            return nil
        } catch let caughtErr {
            error?.pointee = makeSecError(errSecAuthFailed, "Secure Enclave key creation failed: \(caughtErr)")
            return nil
        }
    }

    // Software key generation (EC P-256)
    guard keyType == kSecAttrKeyTypeECSECPrimeRandom, keySize == 256 else {
        error?.pointee = makeSecError(
            errSecParam,
            "Unsupported software key parameters (keyType=\(keyType), keySize=\(keySize)); expected EC P-256."
        )
        return nil
    }

    let snap = OpenPeachSecureEnclaveRuntime.snapshot()
    let swKey = P256.Signing.PrivateKey(compactRepresentable: true)
    let secKey = SecKey(
        storage: .softwarePrivateP256(swKey),
        keyType: keyType,
        keySizeInBits: 256,
        isSecureEnclave: false,
        isPrivate: true,
        applicationTag: appTag,
        label: label,
        accessControl: accessControl,
        boundAuthContext: authContext,
        appId: snap.appId,
        simulatorId: snap.simulatorId
    )
    if isPermanent {
        var itemAttrs: [String: Any] = [
            kSecClass: kSecClassKey,
            kSecAttrKeyType: keyType,
            kSecAttrKeySizeInBits: 256,
            kSecAttrKeyClass: kSecAttrKeyClassPrivate,
            kSecValueRef: secKey,
        ]
        if let appTag { itemAttrs[kSecAttrApplicationTag] = appTag }
        if let label { itemAttrs[kSecAttrLabel] = label }
        if let accessGroup { itemAttrs[kSecAttrAccessGroup] = accessGroup }
        if let accessible { itemAttrs[kSecAttrAccessible] = accessible }
        if let accessControl { itemAttrs[kSecAttrAccessControl] = accessControl }
        if let authContext { itemAttrs[kSecUseAuthenticationContext] = authContext }
        let status = SecItemAdd(itemAttrs, nil)
        if status != errSecSuccess {
            error?.pointee = makeSecError(status, "Failed to persist software key in Keychain (status \(status)).")
            return nil
        }
    }
    return secKey
}

public func SecKeyGeneratePair(
    _ parameters: [String: Any],
    _ publicKey: UnsafeMutablePointer<SecKey?>?,
    _ privateKey: UnsafeMutablePointer<SecKey?>?
) -> OSStatus {
    var cfErr: NSError? = nil
    guard let priv = SecKeyCreateRandomKey(parameters, &cfErr) else {
        if let cfErr {
            return OSStatus(cfErr.code)
        }
        return errSecParam
    }
    guard let pub = SecKeyCopyPublicKey(priv) else {
        return errSecAllocate
    }
    privateKey?.pointee = priv
    publicKey?.pointee = pub
    return errSecSuccess
}

public func SecKeyCopyPublicKey(_ key: SecKey) -> SecKey? {
    let pubKey: P256.Signing.PublicKey
    switch key.storage {
    case .softwarePrivateP256(let priv):
        pubKey = priv.publicKey
    case .secureEnclavePrivateP256(let sePriv):
        pubKey = sePriv.publicKey
    case .publicP256(let pub):
        pubKey = pub
    }
    return SecKey(
        storage: .publicP256(pubKey),
        keyType: key.keyType,
        keySizeInBits: key.keySizeInBits,
        isSecureEnclave: key.isSecureEnclave,
        isPrivate: false,
        applicationTag: key.applicationTag,
        label: key.label,
        accessControl: nil,
        boundAuthContext: nil,
        appId: key.appId,
        simulatorId: key.simulatorId
    )
}

public func SecKeyCopyExternalRepresentation(
    _ key: SecKey,
    _ error: UnsafeMutablePointer<NSError?>?
) -> Data? {
    switch key.storage {
    case .secureEnclavePrivateP256:
        error?.pointee = makeSecError(
            errSecUnimplemented,
            "Private key export is prohibited for Secure Enclave keys."
        )
        return nil
    case .softwarePrivateP256(let priv):
        return priv.x963Representation
    case .publicP256(let pub):
        return pub.x963Representation
    }
}

public func SecKeyCopyAttributes(_ key: SecKey) -> [String: Any] {
    var attrs: [String: Any] = [
        kSecAttrKeyType: key.keyType,
        kSecAttrKeySizeInBits: key.keySizeInBits,
        kSecAttrKeyClass: key.isPrivate ? kSecAttrKeyClassPrivate : kSecAttrKeyClassPublic,
    ]
    if key.isSecureEnclave {
        attrs[kSecAttrTokenID] = kSecAttrTokenIDSecureEnclave
    }
    if let tag = key.applicationTag {
        attrs[kSecAttrApplicationTag] = tag
    }
    if let label = key.label {
        attrs[kSecAttrLabel] = label
    }
    return attrs
}

private enum ResolvedECDSAInput {
    case messageSHA256(Data)
    case digestSHA384(SHA384Digest)
    case digestSHA512(SHA512Digest)
    case rawDigest32(RawDigest32)
}

private func normalizeDigestBytesLeftmost32(_ data: Data) -> [UInt8] {
    if data.count > 32 {
        return Array(data.prefix(32))
    }
    if data.count == 32 {
        return Array(data)
    }
    return [UInt8](repeating: 0, count: 32 - data.count) + Array(data)
}

private func resolveECDSAAlgorithmInput(
    algorithm: SecKeyAlgorithm,
    data: Data,
    error: UnsafeMutablePointer<NSError?>?
) -> (input: ResolvedECDSAInput, isRawRFC4754: Bool)? {
    switch algorithm {
    case .ecdsaSignatureMessageX962SHA256:
        return (.messageSHA256(data), false)
    case .ecdsaSignatureMessageX962SHA384:
        return (.digestSHA384(SHA384.hash(data: data)), false)
    case .ecdsaSignatureMessageX962SHA512:
        return (.digestSHA512(SHA512.hash(data: data)), false)
    case .ecdsaSignatureDigestX962SHA256:
        guard data.count == 32 else {
            error?.pointee = makeSecError(errSecParam, "Expected 32-byte digest for SHA-256 ECDSA digest operation.")
            return nil
        }
        return (.rawDigest32(RawDigest32(bytes: Array(data))), false)
    case .ecdsaSignatureDigestX962SHA384:
        guard data.count == 48 else {
            error?.pointee = makeSecError(errSecParam, "Expected 48-byte digest for SHA-384 ECDSA digest operation.")
            return nil
        }
        return (.rawDigest32(RawDigest32(bytes: Array(data.prefix(32)))), false)
    case .ecdsaSignatureDigestX962SHA512:
        guard data.count == 64 else {
            error?.pointee = makeSecError(errSecParam, "Expected 64-byte digest for SHA-512 ECDSA digest operation.")
            return nil
        }
        return (.rawDigest32(RawDigest32(bytes: Array(data.prefix(32)))), false)
    case .ecdsaSignatureDigestX962:
        guard !data.isEmpty else {
            error?.pointee = makeSecError(errSecParam, "Expected non-empty digest for ECDSA digest operation.")
            return nil
        }
        return (.rawDigest32(RawDigest32(bytes: normalizeDigestBytesLeftmost32(data))), false)
    case .ecdsaSignatureRFC4754:
        guard data.count == 32 else {
            error?.pointee = makeSecError(errSecParam, "Expected 32-byte digest for RFC 4754 ECDSA operation.")
            return nil
        }
        return (.rawDigest32(RawDigest32(bytes: Array(data))), true)
    default:
        error?.pointee = makeSecError(errSecUnimplemented, "Unsupported signature algorithm: \(algorithm.rawValue)")
        return nil
    }
}

public func SecKeyCreateSignature(
    _ key: SecKey,
    _ algorithm: SecKeyAlgorithm,
    _ dataToSign: Data,
    _ error: UnsafeMutablePointer<NSError?>?
) -> Data? {
    let requiresAuth = key.accessControl?.requiresAuthentication ?? false

    switch key.storage {
    case .publicP256:
        error?.pointee = makeSecError(errSecParam, "Cannot sign using a public key.")
        return nil
    case .softwarePrivateP256(let priv):
        guard let resolved = resolveECDSAAlgorithmInput(algorithm: algorithm, data: dataToSign, error: error) else {
            return nil
        }
        if requiresAuth {
            let ctx = key.boundAuthContext ?? LAContext()
            guard ctx.openPeachAuthorize(requiresAuthentication: true) else {
                let status: OSStatus = ctx.interactionNotAllowed ? errSecInteractionNotAllowed : errSecAuthFailed
                error?.pointee = makeSecError(status, "Authentication required to use key.")
                return nil
            }
        }
        do {
            let sig: P256.Signing.ECDSASignature
            switch resolved.input {
            case .messageSHA256(let msg):
                sig = try priv.signature(for: msg)
            case .digestSHA384(let digest):
                sig = try priv.signature(for: digest)
            case .digestSHA512(let digest):
                sig = try priv.signature(for: digest)
            case .rawDigest32(let digest):
                sig = try priv.signature(for: digest)
            }
            return resolved.isRawRFC4754 ? sig.rawRepresentation : sig.derRepresentation
        } catch let caughtErr {
            error?.pointee = makeSecError(errSecAuthFailed, "Signing failed: \(caughtErr)")
            return nil
        }
    case .secureEnclavePrivateP256(let sePriv):
        guard let resolved = resolveECDSAAlgorithmInput(algorithm: algorithm, data: dataToSign, error: error) else {
            return nil
        }
        let snap = OpenPeachSecureEnclaveRuntime.snapshot()
        guard snap.isAvailable else {
            error?.pointee = makeSecError(errSecNotAvailable, "Secure Enclave is unavailable.")
            return nil
        }
        guard key.appId == snap.appId && key.simulatorId == snap.simulatorId else {
            error?.pointee = makeSecError(
                errSecAuthFailed,
                "Secure Enclave key handle is bound to another app or simulator."
            )
            return nil
        }
        do {
            let sig: P256.Signing.ECDSASignature
            switch resolved.input {
            case .messageSHA256(let msg):
                sig = try sePriv.signature(for: msg)
            case .digestSHA384(let digest):
                sig = try sePriv.signature(for: digest)
            case .digestSHA512(let digest):
                sig = try sePriv.signature(for: digest)
            case .rawDigest32(let digest):
                sig = try sePriv.signature(for: digest)
            }
            return resolved.isRawRFC4754 ? sig.rawRepresentation : sig.derRepresentation
        } catch let ckErr as CryptoKitError {
            let status: OSStatus
            if ckErr == .secureEnclaveUnavailable {
                status = errSecNotAvailable
            } else if ckErr == .authenticationRequired {
                status = (key.boundAuthContext?.interactionNotAllowed == true)
                    ? errSecInteractionNotAllowed
                    : errSecAuthFailed
            } else {
                status = errSecAuthFailed
            }
            error?.pointee = makeSecError(status, "Secure Enclave signing failed: \(ckErr)")
            return nil
        } catch let caughtErr {
            error?.pointee = makeSecError(errSecAuthFailed, "Secure Enclave signing failed: \(caughtErr)")
            return nil
        }
    }
}

public func SecKeyVerifySignature(
    _ key: SecKey,
    _ algorithm: SecKeyAlgorithm,
    _ signedData: Data,
    _ signature: Data,
    _ error: UnsafeMutablePointer<NSError?>?
) -> Bool {
    guard let resolved = resolveECDSAAlgorithmInput(algorithm: algorithm, data: signedData, error: error) else {
        return false
    }

    let pubKey: P256.Signing.PublicKey
    switch key.storage {
    case .publicP256(let pub):
        pubKey = pub
    case .softwarePrivateP256(let priv):
        pubKey = priv.publicKey
    case .secureEnclavePrivateP256(let sePriv):
        pubKey = sePriv.publicKey
    }

    let parsedSig: P256.Signing.ECDSASignature
    do {
        if resolved.isRawRFC4754 {
            parsedSig = try P256.Signing.ECDSASignature(rawRepresentation: signature)
        } else {
            parsedSig = try P256.Signing.ECDSASignature(derRepresentation: signature)
        }
    } catch _ {
        error?.pointee = makeSecError(errSecDecode, "Invalid ECDSA signature encoding.")
        return false
    }

    switch resolved.input {
    case .messageSHA256(let msg):
        return pubKey.isValidSignature(parsedSig, for: msg)
    case .digestSHA384(let digest):
        return pubKey.isValidSignature(parsedSig, for: digest)
    case .digestSHA512(let digest):
        return pubKey.isValidSignature(parsedSig, for: digest)
    case .rawDigest32(let digest):
        return pubKey.isValidSignature(parsedSig, for: digest)
    }
}

private struct RawDigest32: Digest, Sendable {
    static let byteCount: Int = 32
    let bytes: [UInt8]
    func withUnsafeBytes<R>(_ body: (UnsafeRawBufferPointer) throws -> R) rethrows -> R {
        try bytes.withUnsafeBytes(body)
    }
    func makeIterator() -> IndexingIterator<[UInt8]> { bytes.makeIterator() }
    var description: String {
        bytes.map { String(format: "%02x", $0) }.joined()
    }
}

// MARK: - Per-App Keychain Persistence Store

private struct KeychainRecord {
    var secClass: String
    var attributes: [String: Any]
    var data: Data?
    var secKey: SecKey?
    var seKeyBlob: Data?
    var swKeyRaw: Data?
    var publicKeyX963: Data?
    var keyType: String?
    var keySizeInBits: Int?
    var keyIsPrivate: Bool?
    var keyIsSecureEnclave: Bool?
    var accessControl: SecAccessControl?
}

private struct PersistedKeychainEntry: Codable {
    var secClass: String
    var stringAttrs: [String: String]
    var intAttrs: [String: Int]
    var boolAttrs: [String: Bool]
    var dataAttrsBase64: [String: String]
    var valueDataBase64: String?
    var accessControlProtection: String?
    var accessControlFlags: UInt?
    var seKeyBlobBase64: String?
    var swKeyRawBase64: String?
    var publicKeyX963Base64: String?
    var keyType: String?
    var keySizeInBits: Int?
    var keyIsPrivate: Bool?
    var keyIsSecureEnclave: Bool?
}

private final class KeychainStoreBox: @unchecked Sendable {
    let lock = NSLock()
    var recordsByApp: [String: [KeychainRecord]] = [:]
    var persistenceDirectory: URL? = nil
}

public enum OpenPeachKeychainStore {
    private static let store = KeychainStoreBox()

    public static func setPersistenceDirectory(_ directory: URL?) {
        store.lock.lock()
        store.persistenceDirectory = directory
        store.recordsByApp.removeAll()
        store.lock.unlock()
    }

    public static func reset(appId: String? = nil) {
        store.lock.lock()
        if let appId {
            store.recordsByApp.removeValue(forKey: appId)
            if let dir = store.persistenceDirectory {
                let file = persistenceFileURL(dir: dir, appId: appId)
                try? FileManager.default.removeItem(at: file)
            }
        } else {
            store.recordsByApp.removeAll()
            if let dir = store.persistenceDirectory {
                if let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) {
                    for f in files where f.pathExtension == "json" {
                        try? FileManager.default.removeItem(at: f)
                    }
                }
            }
        }
        store.lock.unlock()
    }

    /// Forces reload from disk for the active app (useful for verifying persistence across app restarts).
    public static func reloadFromDisk(appId: String = OpenPeachSecureEnclaveRuntime.snapshot().appId) {
        store.lock.lock()
        store.recordsByApp.removeValue(forKey: appId)
        _ = loadRecordsLocked(appId: appId)
        store.lock.unlock()
    }

    private static func persistenceFileURL(dir: URL, appId: String) -> URL {
        let digest = SHA256.hash(data: Data(appId.utf8))
        return dir.appendingPathComponent("keychain-\(digest.description).json")
    }

    private struct ExtractedKeyStorage {
        var secKey: SecKey?
        var seKeyBlob: Data?
        var swKeyRaw: Data?
        var publicKeyX963: Data?
        var keyType: String
        var keySizeInBits: Int
        var keyIsPrivate: Bool
        var keyIsSecureEnclave: Bool
    }

    /// Strips any `boundAuthContext` from `key` and extracts opaque key representations
    /// so Keychain persistence never leaks caller LAContexts or discards SE/public keys.
    private static func extractKeyForStorage(_ key: SecKey) -> ExtractedKeyStorage {
        switch key.storage {
        case .secureEnclavePrivateP256(let sePriv):
            return ExtractedKeyStorage(
                secKey: nil,
                seKeyBlob: sePriv.dataRepresentation,
                swKeyRaw: nil,
                publicKeyX963: nil,
                keyType: key.keyType,
                keySizeInBits: key.keySizeInBits,
                keyIsPrivate: true,
                keyIsSecureEnclave: true
            )
        case .softwarePrivateP256(let swPriv):
            let stripped = SecKey(
                storage: .softwarePrivateP256(swPriv),
                keyType: key.keyType,
                keySizeInBits: key.keySizeInBits,
                isSecureEnclave: false,
                isPrivate: true,
                applicationTag: key.applicationTag,
                label: key.label,
                accessControl: key.accessControl,
                boundAuthContext: nil,
                appId: key.appId,
                simulatorId: key.simulatorId
            )
            return ExtractedKeyStorage(
                secKey: stripped,
                seKeyBlob: nil,
                swKeyRaw: swPriv.rawRepresentation,
                publicKeyX963: nil,
                keyType: key.keyType,
                keySizeInBits: key.keySizeInBits,
                keyIsPrivate: true,
                keyIsSecureEnclave: false
            )
        case .publicP256(let pub):
            let stripped = SecKey(
                storage: .publicP256(pub),
                keyType: key.keyType,
                keySizeInBits: key.keySizeInBits,
                isSecureEnclave: key.isSecureEnclave,
                isPrivate: false,
                applicationTag: key.applicationTag,
                label: key.label,
                accessControl: nil,
                boundAuthContext: nil,
                appId: key.appId,
                simulatorId: key.simulatorId
            )
            return ExtractedKeyStorage(
                secKey: stripped,
                seKeyBlob: nil,
                swKeyRaw: nil,
                publicKeyX963: pub.x963Representation,
                keyType: key.keyType,
                keySizeInBits: key.keySizeInBits,
                keyIsPrivate: false,
                keyIsSecureEnclave: key.isSecureEnclave
            )
        }
    }

    private static func loadRecordsLocked(appId: String) -> [KeychainRecord] {
        if let cached = store.recordsByApp[appId] {
            return cached
        }
        guard let dir = store.persistenceDirectory else {
            store.recordsByApp[appId] = []
            return []
        }
        let file = persistenceFileURL(dir: dir, appId: appId)
        guard let raw = try? Data(contentsOf: file),
              let entries = try? JSONDecoder().decode([PersistedKeychainEntry].self, from: raw)
        else {
            store.recordsByApp[appId] = []
            return []
        }

        let snap = OpenPeachSecureEnclaveRuntime.snapshot()
        var loaded: [KeychainRecord] = []
        for entry in entries {
            var attrs: [String: Any] = [kSecClass: entry.secClass]
            for (k, v) in entry.stringAttrs { attrs[k] = v }
            for (k, v) in entry.intAttrs { attrs[k] = v }
            for (k, v) in entry.boolAttrs { attrs[k] = v }
            for (k, b64) in entry.dataAttrsBase64 {
                if let d = Data(base64Encoded: b64) { attrs[k] = d }
            }
            let ac: SecAccessControl?
            if let prot = entry.accessControlProtection, let flagsRaw = entry.accessControlFlags {
                ac = OpenPeachAccessControl(protection: prot, flags: OpenPeachAccessControlFlags(rawValue: flagsRaw))
                attrs[kSecAttrAccessControl] = ac
            } else {
                ac = nil
            }
            let valueData = entry.valueDataBase64.flatMap { Data(base64Encoded: $0) }
            let seBlob = entry.seKeyBlobBase64.flatMap { Data(base64Encoded: $0) }
            let swRaw = entry.swKeyRawBase64.flatMap { Data(base64Encoded: $0) }
            let pubX963 = entry.publicKeyX963Base64.flatMap { Data(base64Encoded: $0) }

            var keyRef: SecKey? = nil
            if seBlob != nil {
                // Keep raw seKeyBlob opaque and unwrap lazily on use so disabling SE or
                // switching simulatorId never discards persisted SE keys.
                keyRef = nil
            } else if let swRaw,
                      let swPriv = try? P256.Signing.PrivateKey(rawRepresentation: swRaw)
            {
                keyRef = SecKey(
                    storage: .softwarePrivateP256(swPriv),
                    keyType: entry.keyType ?? kSecAttrKeyTypeECSECPrimeRandom,
                    keySizeInBits: entry.keySizeInBits ?? 256,
                    isSecureEnclave: false,
                    isPrivate: true,
                    applicationTag: attrs[kSecAttrApplicationTag] as? Data,
                    label: attrs[kSecAttrLabel] as? String,
                    accessControl: ac,
                    boundAuthContext: nil,
                    appId: appId,
                    simulatorId: snap.simulatorId
                )
            } else if let pubX963,
                      let pubKey = try? P256.Signing.PublicKey(x963Representation: pubX963)
            {
                keyRef = SecKey(
                    storage: .publicP256(pubKey),
                    keyType: entry.keyType ?? kSecAttrKeyTypeECSECPrimeRandom,
                    keySizeInBits: entry.keySizeInBits ?? 256,
                    isSecureEnclave: entry.keyIsSecureEnclave ?? false,
                    isPrivate: false,
                    applicationTag: attrs[kSecAttrApplicationTag] as? Data,
                    label: attrs[kSecAttrLabel] as? String,
                    accessControl: nil,
                    boundAuthContext: nil,
                    appId: appId,
                    simulatorId: snap.simulatorId
                )
            }
            loaded.append(KeychainRecord(
                secClass: entry.secClass,
                attributes: attrs,
                data: valueData,
                secKey: keyRef,
                seKeyBlob: seBlob,
                swKeyRaw: swRaw,
                publicKeyX963: pubX963,
                keyType: entry.keyType,
                keySizeInBits: entry.keySizeInBits,
                keyIsPrivate: entry.keyIsPrivate,
                keyIsSecureEnclave: entry.keyIsSecureEnclave ?? (seBlob != nil ? true : nil),
                accessControl: ac
            ))
        }
        store.recordsByApp[appId] = loaded
        return loaded
    }

    private static func persistRecordsLocked(appId: String) {
        guard let dir = store.persistenceDirectory else { return }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let records = store.recordsByApp[appId] ?? []
        var persisted: [PersistedKeychainEntry] = []
        for rec in records {
            var stringAttrs: [String: String] = [:]
            var intAttrs: [String: Int] = [:]
            var boolAttrs: [String: Bool] = [:]
            var dataAttrsBase64: [String: String] = [:]
            for (k, v) in rec.attributes {
                if k == kSecClass || k == kSecValueData || k == kSecValueRef || k == kSecAttrAccessControl || k == kSecUseAuthenticationContext {
                    continue
                }
                if let s = v as? String { stringAttrs[k] = s }
                else if let b = v as? Bool { boolAttrs[k] = b }
                else if let i = v as? Int { intAttrs[k] = i }
                else if let d = v as? Data { dataAttrsBase64[k] = d.base64EncodedString() }
            }
            var seBlobB64 = rec.seKeyBlob?.base64EncodedString()
            var swRawB64 = rec.swKeyRaw?.base64EncodedString()
            var pubX963B64 = rec.publicKeyX963?.base64EncodedString()
            if let key = rec.secKey {
                switch key.storage {
                case .secureEnclavePrivateP256(let sePriv):
                    seBlobB64 = seBlobB64 ?? sePriv.dataRepresentation.base64EncodedString()
                case .softwarePrivateP256(let swPriv):
                    swRawB64 = swRawB64 ?? swPriv.rawRepresentation.base64EncodedString()
                case .publicP256(let pub):
                    pubX963B64 = pubX963B64 ?? pub.x963Representation.base64EncodedString()
                }
            }
            persisted.append(PersistedKeychainEntry(
                secClass: rec.secClass,
                stringAttrs: stringAttrs,
                intAttrs: intAttrs,
                boolAttrs: boolAttrs,
                dataAttrsBase64: dataAttrsBase64,
                valueDataBase64: rec.data?.base64EncodedString(),
                accessControlProtection: rec.accessControl?.protection,
                accessControlFlags: rec.accessControl?.flags.rawValue,
                seKeyBlobBase64: seBlobB64,
                swKeyRawBase64: swRawB64,
                publicKeyX963Base64: pubX963B64,
                keyType: rec.keyType ?? rec.secKey?.keyType,
                keySizeInBits: rec.keySizeInBits ?? rec.secKey?.keySizeInBits,
                keyIsPrivate: rec.keyIsPrivate ?? rec.secKey?.isPrivate,
                keyIsSecureEnclave: rec.keyIsSecureEnclave ?? rec.secKey?.isSecureEnclave
            ))
        }
        if let encoded = try? JSONEncoder().encode(persisted) {
            let file = persistenceFileURL(dir: dir, appId: appId)
            #if os(WASI)
            try? encoded.write(to: file)
            #else
            try? encoded.write(to: file, options: [.atomic])
            #endif
        }
    }

    private static let queryControlKeys: Set<String> = [
        kSecReturnData,
        kSecReturnAttributes,
        kSecReturnRef,
        kSecMatchLimit,
        kSecUseAuthenticationContext,
        kSecUseOperationPrompt,
    ]

    private static func valuesEqual(_ a: Any?, _ b: Any?) -> Bool {
        if let sa = a as? String, let sb = b as? String { return sa == sb }
        if let da = a as? Data, let db = b as? Data { return da == db }
        if let ba = a as? Bool, let bb = b as? Bool { return ba == bb }
        if let ia = a as? Int, let ib = b as? Int { return ia == ib }
        return false
    }

    private static func uniqueKeys(for secClass: String) -> [String] {
        switch secClass {
        case kSecClassGenericPassword:
            return [kSecAttrService, kSecAttrAccount, kSecAttrAccessGroup]
        case kSecClassInternetPassword:
            return [kSecAttrServer, kSecAttrAccount, kSecAttrAccessGroup]
        case kSecClassKey:
            return [kSecAttrApplicationTag, kSecAttrKeyClass, kSecAttrLabel, kSecAttrAccessGroup]
        default:
            return [kSecAttrLabel, kSecAttrAccount, kSecAttrAccessGroup]
        }
    }

    private static func isDuplicate(_ a: KeychainRecord, _ b: KeychainRecord) -> Bool {
        guard a.secClass == b.secClass else { return false }
        for key in uniqueKeys(for: a.secClass) {
            let va = a.attributes[key]
            let vb = b.attributes[key]
            if va == nil && vb == nil { continue }
            if !valuesEqual(va, vb) { return false }
        }
        return true
    }

    private static func recordMatches(_ record: KeychainRecord, query: [String: Any]) -> Bool {
        for (k, v) in query {
            if queryControlKeys.contains(k) { continue }
            if k == kSecClass {
                guard let cls = v as? String, cls == record.secClass else { return false }
                continue
            }
            guard let existing = record.attributes[k] else { return false }
            if !valuesEqual(existing, v) { return false }
        }
        return true
    }

    private static func authorizeRecordAccess(
        _ record: KeychainRecord,
        query: [String: Any]
    ) -> OSStatus {
        guard let ac = record.accessControl, ac.requiresAuthentication else {
            return errSecSuccess
        }
        let ctx = (query[kSecUseAuthenticationContext] as? LAContext) ?? LAContext()
        if ctx.openPeachAuthorize(requiresAuthentication: true) {
            return errSecSuccess
        }
        return ctx.interactionNotAllowed ? errSecInteractionNotAllowed : errSecAuthFailed
    }

    private static func rebindKeyAuth(
        _ rec: KeychainRecord,
        appId: String,
        authCtx: LAContext?,
        needsRef: Bool
    ) -> Result<KeychainRecord, OSStatusError> {
        guard needsRef else {
            return .success(rec)
        }
        var updated = rec

        if let seBlob = rec.seKeyBlob {
            do {
                let rebound = try SecureEnclave.P256.Signing.PrivateKey(
                    dataRepresentation: seBlob,
                    authenticationContext: authCtx
                )
                updated.secKey = SecKey(
                    storage: .secureEnclavePrivateP256(rebound),
                    keyType: rec.keyType ?? kSecAttrKeyTypeECSECPrimeRandom,
                    keySizeInBits: rec.keySizeInBits ?? 256,
                    isSecureEnclave: true,
                    isPrivate: true,
                    applicationTag: rec.attributes[kSecAttrApplicationTag] as? Data,
                    label: rec.attributes[kSecAttrLabel] as? String,
                    accessControl: rec.accessControl,
                    boundAuthContext: authCtx,
                    appId: rebound.boundAppId,
                    simulatorId: rebound.boundSimulatorId
                )
                return .success(updated)
            } catch let ckErr as CryptoKitError {
                let status: OSStatus
                if ckErr == .secureEnclaveUnavailable {
                    status = errSecNotAvailable
                } else if ckErr == .authenticationRequired {
                    status = (authCtx?.interactionNotAllowed == true)
                        ? errSecInteractionNotAllowed
                        : errSecAuthFailed
                } else {
                    status = errSecAuthFailed
                }
                return .failure(OSStatusError(status: status))
            } catch {
                return .failure(OSStatusError(status: errSecAuthFailed))
            }
        }

        if let key = rec.secKey {
            switch key.storage {
            case .secureEnclavePrivateP256(let sePriv):
                do {
                    let rebound = try SecureEnclave.P256.Signing.PrivateKey(
                        dataRepresentation: sePriv.dataRepresentation,
                        authenticationContext: authCtx
                    )
                    updated.secKey = SecKey(
                        storage: .secureEnclavePrivateP256(rebound),
                        keyType: key.keyType,
                        keySizeInBits: key.keySizeInBits,
                        isSecureEnclave: true,
                        isPrivate: true,
                        applicationTag: key.applicationTag,
                        label: key.label,
                        accessControl: key.accessControl,
                        boundAuthContext: authCtx,
                        appId: rebound.boundAppId,
                        simulatorId: rebound.boundSimulatorId
                    )
                } catch let ckErr as CryptoKitError {
                    let status: OSStatus = (ckErr == .secureEnclaveUnavailable) ? errSecNotAvailable : errSecAuthFailed
                    return .failure(OSStatusError(status: status))
                } catch {
                    return .failure(OSStatusError(status: errSecAuthFailed))
                }
            case .softwarePrivateP256(let swPriv):
                updated.secKey = SecKey(
                    storage: .softwarePrivateP256(swPriv),
                    keyType: key.keyType,
                    keySizeInBits: key.keySizeInBits,
                    isSecureEnclave: false,
                    isPrivate: true,
                    applicationTag: key.applicationTag,
                    label: key.label,
                    accessControl: key.accessControl,
                    boundAuthContext: authCtx,
                    appId: key.appId,
                    simulatorId: key.simulatorId
                )
            case .publicP256:
                break
            }
        } else if let swRaw = rec.swKeyRaw,
                  let swPriv = try? P256.Signing.PrivateKey(rawRepresentation: swRaw)
        {
            let snap = OpenPeachSecureEnclaveRuntime.snapshot()
            updated.secKey = SecKey(
                storage: .softwarePrivateP256(swPriv),
                keyType: rec.keyType ?? kSecAttrKeyTypeECSECPrimeRandom,
                keySizeInBits: rec.keySizeInBits ?? 256,
                isSecureEnclave: false,
                isPrivate: true,
                applicationTag: rec.attributes[kSecAttrApplicationTag] as? Data,
                label: rec.attributes[kSecAttrLabel] as? String,
                accessControl: rec.accessControl,
                boundAuthContext: authCtx,
                appId: appId,
                simulatorId: snap.simulatorId
            )
        } else if let pubX963 = rec.publicKeyX963,
                  let pubKey = try? P256.Signing.PublicKey(x963Representation: pubX963)
        {
            let snap = OpenPeachSecureEnclaveRuntime.snapshot()
            updated.secKey = SecKey(
                storage: .publicP256(pubKey),
                keyType: rec.keyType ?? kSecAttrKeyTypeECSECPrimeRandom,
                keySizeInBits: rec.keySizeInBits ?? 256,
                isSecureEnclave: rec.keyIsSecureEnclave ?? false,
                isPrivate: false,
                applicationTag: rec.attributes[kSecAttrApplicationTag] as? Data,
                label: rec.attributes[kSecAttrLabel] as? String,
                accessControl: nil,
                boundAuthContext: nil,
                appId: appId,
                simulatorId: snap.simulatorId
            )
        }

        return .success(updated)
    }

    private struct OSStatusError: Error {
        let status: OSStatus
    }

    internal static func add(_ attributes: [String: Any], result: UnsafeMutablePointer<Any?>?) -> OSStatus {
        guard let secClass = attributes[kSecClass] as? String else {
            return errSecParam
        }
        let appId = OpenPeachSecureEnclaveRuntime.snapshot().appId
        var storedAttrs = attributes
        storedAttrs.removeValue(forKey: kSecValueData)
        storedAttrs.removeValue(forKey: kSecValueRef)
        storedAttrs.removeValue(forKey: kSecUseAuthenticationContext)
        storedAttrs.removeValue(forKey: kSecUseOperationPrompt)
        storedAttrs.removeValue(forKey: kSecReturnData)
        storedAttrs.removeValue(forKey: kSecReturnAttributes)
        storedAttrs.removeValue(forKey: kSecReturnRef)

        let extractedKey = (attributes[kSecValueRef] as? SecKey).map { extractKeyForStorage($0) }
        let record = KeychainRecord(
            secClass: secClass,
            attributes: storedAttrs,
            data: attributes[kSecValueData] as? Data,
            secKey: extractedKey?.secKey,
            seKeyBlob: extractedKey?.seKeyBlob,
            swKeyRaw: extractedKey?.swKeyRaw,
            publicKeyX963: extractedKey?.publicKeyX963,
            keyType: extractedKey?.keyType,
            keySizeInBits: extractedKey?.keySizeInBits,
            keyIsPrivate: extractedKey?.keyIsPrivate,
            keyIsSecureEnclave: extractedKey?.keyIsSecureEnclave,
            accessControl: attributes[kSecAttrAccessControl] as? SecAccessControl
        )

        store.lock.lock()
        var records = loadRecordsLocked(appId: appId)
        if records.contains(where: { isDuplicate($0, record) }) {
            store.lock.unlock()
            return errSecDuplicateItem
        }
        records.append(record)
        store.recordsByApp[appId] = records
        persistRecordsLocked(appId: appId)
        store.lock.unlock()

        if let result {
            let returnRef = (attributes[kSecReturnRef] as? Bool) ?? false
            let returnData = (attributes[kSecReturnData] as? Bool) ?? false
            let returnAttrs = (attributes[kSecReturnAttributes] as? Bool) ?? false
            let needsRef = returnRef || (!returnData && !returnAttrs && record.data == nil && (record.seKeyBlob != nil || record.secKey != nil))
            let authCtx = attributes[kSecUseAuthenticationContext] as? LAContext
            switch rebindKeyAuth(record, appId: appId, authCtx: authCtx, needsRef: needsRef) {
            case .success(let bound):
                result.pointee = formatResult(record: bound, query: attributes)
            case .failure(let err):
                return err.status
            }
        }
        return errSecSuccess
    }

    private static func formatResult(record: KeychainRecord, query: [String: Any]) -> Any? {
        let returnData = (query[kSecReturnData] as? Bool) ?? false
        let returnAttrs = (query[kSecReturnAttributes] as? Bool) ?? false
        let returnRef = (query[kSecReturnRef] as? Bool) ?? false

        if returnAttrs {
            var dict = record.attributes
            if returnData, let data = record.data {
                dict[kSecValueData] = data
            }
            if returnRef, let key = record.secKey {
                dict[kSecValueRef] = key
            }
            return dict
        }
        if returnData {
            return record.data
        }
        if returnRef {
            return record.secKey
        }
        return record.data ?? record.secKey ?? record.attributes
    }

    internal static func copyMatching(_ query: [String: Any], result: UnsafeMutablePointer<Any?>?) -> OSStatus {
        guard query[kSecClass] is String else {
            return errSecParam
        }
        let appId = OpenPeachSecureEnclaveRuntime.snapshot().appId
        let authCtx = query[kSecUseAuthenticationContext] as? LAContext

        store.lock.lock()
        let records = loadRecordsLocked(appId: appId)
        let matches = records.filter { recordMatches($0, query: query) }
        store.lock.unlock()

        guard !matches.isEmpty else {
            return errSecItemNotFound
        }

        let limitAll = (query[kSecMatchLimit] as? String) == kSecMatchLimitAll
        let targetMatches = limitAll ? matches : [matches[0]]

        for rec in targetMatches {
            let authStatus = authorizeRecordAccess(rec, query: query)
            if authStatus != errSecSuccess {
                return authStatus
            }
        }

        let returnData = (query[kSecReturnData] as? Bool) ?? false
        let returnAttrs = (query[kSecReturnAttributes] as? Bool) ?? false
        let returnRef = (query[kSecReturnRef] as? Bool) ?? false

        var reboundMatches: [KeychainRecord] = []
        reboundMatches.reserveCapacity(targetMatches.count)
        for rec in targetMatches {
            let needsRef = returnRef || (!returnData && !returnAttrs && rec.data == nil && (rec.seKeyBlob != nil || rec.secKey != nil || rec.swKeyRaw != nil || rec.publicKeyX963 != nil))
            switch rebindKeyAuth(rec, appId: appId, authCtx: authCtx, needsRef: needsRef) {
            case .success(let bound):
                reboundMatches.append(bound)
            case .failure(let err):
                return err.status
            }
        }

        if let result {
            if limitAll {
                result.pointee = reboundMatches.compactMap { formatResult(record: $0, query: query) }
            } else {
                result.pointee = formatResult(record: reboundMatches[0], query: query)
            }
        }
        return errSecSuccess
    }

    internal static func update(_ query: [String: Any], attributesToUpdate: [String: Any]) -> OSStatus {
        guard query[kSecClass] is String else {
            return errSecParam
        }
        let appId = OpenPeachSecureEnclaveRuntime.snapshot().appId

        store.lock.lock()
        defer { store.lock.unlock() }
        let records = loadRecordsLocked(appId: appId)
        var matchedIndices: [Int] = []
        for idx in records.indices {
            if recordMatches(records[idx], query: query) {
                matchedIndices.append(idx)
            }
        }
        guard !matchedIndices.isEmpty else {
            return errSecItemNotFound
        }
        for idx in matchedIndices {
            let authStatus = authorizeRecordAccess(records[idx], query: query)
            if authStatus != errSecSuccess {
                return authStatus
            }
        }
        var updatedRecords = records
        for idx in matchedIndices {
            var rec = updatedRecords[idx]
            for (k, v) in attributesToUpdate {
                if queryControlKeys.contains(k) {
                    continue
                }
                if k == kSecClass, let newClass = v as? String {
                    rec.secClass = newClass
                    rec.attributes[k] = newClass
                } else if k == kSecValueData {
                    rec.data = v as? Data
                } else if k == kSecValueRef {
                    if let newKey = v as? SecKey {
                        let extracted = extractKeyForStorage(newKey)
                        rec.secKey = extracted.secKey
                        rec.seKeyBlob = extracted.seKeyBlob
                        rec.swKeyRaw = extracted.swKeyRaw
                        rec.publicKeyX963 = extracted.publicKeyX963
                        rec.keyType = extracted.keyType
                        rec.keySizeInBits = extracted.keySizeInBits
                        rec.keyIsPrivate = extracted.keyIsPrivate
                        rec.keyIsSecureEnclave = extracted.keyIsSecureEnclave
                    } else {
                        rec.secKey = nil
                        rec.seKeyBlob = nil
                        rec.swKeyRaw = nil
                        rec.publicKeyX963 = nil
                    }
                } else if k == kSecAttrAccessControl {
                    rec.accessControl = v as? SecAccessControl
                    rec.attributes[k] = v
                } else {
                    rec.attributes[k] = v
                }
            }
            updatedRecords[idx] = rec
        }
        for idx in matchedIndices {
            for otherIdx in updatedRecords.indices where otherIdx != idx {
                if isDuplicate(updatedRecords[idx], updatedRecords[otherIdx]) {
                    return errSecDuplicateItem
                }
            }
        }
        store.recordsByApp[appId] = updatedRecords
        persistRecordsLocked(appId: appId)
        return errSecSuccess
    }

    internal static func delete(_ query: [String: Any]) -> OSStatus {
        guard query[kSecClass] is String else {
            return errSecParam
        }
        let appId = OpenPeachSecureEnclaveRuntime.snapshot().appId

        store.lock.lock()
        defer { store.lock.unlock() }
        var records = loadRecordsLocked(appId: appId)
        let matching = records.filter { recordMatches($0, query: query) }
        guard !matching.isEmpty else {
            return errSecItemNotFound
        }
        records.removeAll { recordMatches($0, query: query) }
        store.recordsByApp[appId] = records
        persistRecordsLocked(appId: appId)
        return errSecSuccess
    }
}

// MARK: - Keychain C-Style Entry Points

public func SecItemAdd(
    _ attributes: [String: Any],
    _ result: UnsafeMutablePointer<Any?>?
) -> OSStatus {
    OpenPeachKeychainStore.add(attributes, result: result)
}

public func SecItemCopyMatching(
    _ query: [String: Any],
    _ result: UnsafeMutablePointer<Any?>?
) -> OSStatus {
    OpenPeachKeychainStore.copyMatching(query, result: result)
}

public func SecItemUpdate(
    _ query: [String: Any],
    _ attributesToUpdate: [String: Any]
) -> OSStatus {
    OpenPeachKeychainStore.update(query, attributesToUpdate: attributesToUpdate)
}

public func SecItemDelete(_ query: [String: Any]) -> OSStatus {
    OpenPeachKeychainStore.delete(query)
}
