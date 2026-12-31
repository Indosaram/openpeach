import Foundation
import LocalAuthentication

private func generateRandomBytes(count: Int) -> [UInt8] {
    var rng = SystemRandomNumberGenerator()
    var out = [UInt8](repeating: 0, count: count)
    for i in 0..<count {
        out[i] = UInt8.random(in: .min ... .max, using: &rng)
    }
    return out
}

extension P256.Signing.PublicKey: Equatable {
    public static func == (lhs: P256.Signing.PublicKey, rhs: P256.Signing.PublicKey) -> Bool {
        lhs.x963Representation == rhs.x963Representation
    }
}

extension P256.KeyAgreement.PublicKey: Equatable {
    public static func == (lhs: P256.KeyAgreement.PublicKey, rhs: P256.KeyAgreement.PublicKey) -> Bool {
        lhs.x963Representation == rhs.x963Representation
    }
}

// MARK: - Shared Access Control Representation (Used by CryptoKit & OpenPeachSecurity)

public struct OpenPeachAccessControlFlags: OptionSet, Sendable {
    public let rawValue: UInt

    public init(rawValue: UInt) {
        self.rawValue = rawValue
    }

    public static let userPresence = OpenPeachAccessControlFlags(rawValue: 1 << 0)
    public static let biometryAny = OpenPeachAccessControlFlags(rawValue: 1 << 1)
    public static let biometryCurrentSet = OpenPeachAccessControlFlags(rawValue: 1 << 3)
    public static let devicePasscode = OpenPeachAccessControlFlags(rawValue: 1 << 4)
    public static let or = OpenPeachAccessControlFlags(rawValue: 1 << 14)
    public static let and = OpenPeachAccessControlFlags(rawValue: 1 << 15)
    public static let privateKeyUsage = OpenPeachAccessControlFlags(rawValue: 1 << 30)
    public static let applicationPassword = OpenPeachAccessControlFlags(rawValue: 1 << 31)

    public var requiresUserAuthentication: Bool {
        contains(.userPresence)
            || contains(.biometryAny)
            || contains(.biometryCurrentSet)
            || contains(.devicePasscode)
    }
}

public final class OpenPeachAccessControl: @unchecked Sendable {
    public let protection: String
    public let flags: OpenPeachAccessControlFlags

    public var requiresAuthentication: Bool {
        flags.requiresUserAuthentication
    }

    public init(protection: String, flags: OpenPeachAccessControlFlags) {
        self.protection = protection
        self.flags = flags
    }

    public static let defaultPrivateKeyUsage = OpenPeachAccessControl(
        protection: "kSecAttrAccessibleWhenUnlockedThisDeviceOnly",
        flags: [.privateKeyUsage]
    )
}

// MARK: - Simulated Secure Enclave Runtime Configuration

private final class SecureEnclaveRuntimeBox: @unchecked Sendable {
    let lock = NSLock()
    var isAvailable: Bool = {
        let raw = ProcessInfo.processInfo.environment["OPENPEACH_SECURE_ENCLAVE"]?.lowercased()
        return raw == "1" || raw == "true" || raw == "on"
    }()
    var appId: String = "com.openpeach.app"
    var simulatorId: String = "openpeach-simulator-default"
    var masterKeysBySimulator: [String: SymmetricKey] = [:]

    func masterKeyLocked(for simulatorId: String) -> SymmetricKey {
        if let existing = masterKeysBySimulator[simulatorId] {
            return existing
        }
        let key = SymmetricKey(data: generateRandomBytes(count: 32))
        masterKeysBySimulator[simulatorId] = key
        return key
    }
}

/// C-ABI host bridge hook so the simulator settings layer (`device-settings.ts` `secureEnclave`)
/// can toggle Secure Enclave P-256 simulation live across SwiftWasm and native hosts.
@_cdecl("openpeach_set_secure_enclave")
public func openpeach_set_secure_enclave(_ enabled: Int32) {
    OpenPeachSecureEnclaveRuntime.isAvailable = (enabled != 0)
}

public enum OpenPeachSecureEnclaveRuntime {
    private static let state = SecureEnclaveRuntimeBox()

    public typealias Snapshot = (
        isAvailable: Bool,
        appId: String,
        simulatorId: String,
        masterKey: SymmetricKey
    )

    /// Atomically reads `(isAvailable, appId, simulatorId, masterKey)` under a single lock.
    public static func snapshot() -> Snapshot {
        state.lock.lock()
        defer { state.lock.unlock() }
        let masterKey = state.masterKeyLocked(for: state.simulatorId)
        return (state.isAvailable, state.appId, state.simulatorId, masterKey)
    }

    /// Controls `SecureEnclave.isAvailable`. Defaults to `false`.
    public static var isAvailable: Bool {
        get {
            state.lock.lock()
            defer { state.lock.unlock() }
            return state.isAvailable
        }
        set {
            state.lock.lock()
            defer { state.lock.unlock() }
            state.isAvailable = newValue
        }
    }

    /// Active application bundle identifier used to isolate Secure Enclave keys & Keychain items.
    public static var appId: String {
        get {
            state.lock.lock()
            defer { state.lock.unlock() }
            return state.appId
        }
        set {
            state.lock.lock()
            defer { state.lock.unlock() }
            state.appId = newValue
        }
    }

    /// Active simulator instance identifier used to bind Secure Enclave `dataRepresentation`.
    public static var simulatorId: String {
        get {
            state.lock.lock()
            defer { state.lock.unlock() }
            return state.simulatorId
        }
        set {
            state.lock.lock()
            defer { state.lock.unlock() }
            state.simulatorId = newValue
        }
    }

    public static func configure(
        isAvailable: Bool,
        appId: String = "com.openpeach.app",
        simulatorId: String = "openpeach-simulator-default",
        rotateMasterKey: Bool = false
    ) {
        state.lock.lock()
        state.isAvailable = isAvailable
        state.appId = appId
        state.simulatorId = simulatorId
        if rotateMasterKey {
            state.masterKeysBySimulator.removeValue(forKey: simulatorId)
        }
        _ = state.masterKeyLocked(for: simulatorId)
        state.lock.unlock()
    }

    public static func reset(rotateMasterKeys: Bool = false) {
        state.lock.lock()
        state.isAvailable = false
        state.appId = "com.openpeach.app"
        state.simulatorId = "openpeach-simulator-default"
        if rotateMasterKeys {
            state.masterKeysBySimulator.removeAll()
        }
        state.lock.unlock()
    }
}

// MARK: - SecureEnclave

public enum SecureEnclave {
    /// Returns `true` only when the simulator runtime explicitly enables Secure Enclave simulation.
    /// Defaults to `false`.
    public static var isAvailable: Bool {
        OpenPeachSecureEnclaveRuntime.snapshot().isAvailable
    }

    private static let blobMagic: [UInt8] = Array("OPSE1".utf8)
    private static let keyTypeSigning: UInt8 = 0x01
    private static let keyTypeKeyAgreement: UInt8 = 0x02

    private static func appendLengthPrefixed(_ bytes: [UInt8], to out: inout [UInt8]) {
        let len = UInt32(bytes.count)
        out.append(UInt8((len >> 24) & 0xff))
        out.append(UInt8((len >> 16) & 0xff))
        out.append(UInt8((len >> 8) & 0xff))
        out.append(UInt8(len & 0xff))
        out.append(contentsOf: bytes)
    }

    private static func appendLengthPrefixed(_ string: String, to out: inout [UInt8]) {
        appendLengthPrefixed(Array(string.utf8), to: &out)
    }

    private static func deriveWrappingKey(
        appId: String,
        simulatorId: String,
        keyType: UInt8,
        masterKey: SymmetricKey
    ) -> SymmetricKey {
        var input: [UInt8] = []
        appendLengthPrefixed("OpenPeach.SecureEnclave.WrapKey.v2", to: &input)
        appendLengthPrefixed(appId, to: &input)
        appendLengthPrefixed(simulatorId, to: &input)
        appendLengthPrefixed([keyType], to: &input)
        let mac = HMAC<SHA256>.authenticationCode(for: Data(input), using: masterKey)
        return SymmetricKey(data: mac)
    }

    private static func buildAAD(appId: String, simulatorId: String, keyType: UInt8, requiresAuth: Bool) -> Data {
        var out: [UInt8] = []
        appendLengthPrefixed("OpenPeach.SE.AAD.v2", to: &out)
        appendLengthPrefixed(appId, to: &out)
        appendLengthPrefixed(simulatorId, to: &out)
        appendLengthPrefixed([keyType], to: &out)
        appendLengthPrefixed([requiresAuth ? 1 : 0], to: &out)
        return Data(out)
    }

    private static func sealKeyRepresentation(
        scalarBytes: [UInt8],
        keyType: UInt8,
        requiresAuth: Bool,
        snapshot: OpenPeachSecureEnclaveRuntime.Snapshot
    ) throws -> Data {
        let wrapKey = deriveWrappingKey(
            appId: snapshot.appId,
            simulatorId: snapshot.simulatorId,
            keyType: keyType,
            masterKey: snapshot.masterKey
        )
        let aad = buildAAD(
            appId: snapshot.appId,
            simulatorId: snapshot.simulatorId,
            keyType: keyType,
            requiresAuth: requiresAuth
        )
        let sealed = try AES.GCM.seal(Data(scalarBytes), using: wrapKey, authenticating: aad)
        guard let combined = sealed.combined else {
            throw CryptoKitError.invalidDataRepresentation
        }
        var out = Data()
        out.append(contentsOf: blobMagic)
        out.append(keyType)
        out.append(requiresAuth ? 1 : 0)
        out.append(combined)
        return out
    }

    private static func openKeyRepresentation(
        dataRepresentation: Data,
        expectedKeyType: UInt8,
        snapshot: OpenPeachSecureEnclaveRuntime.Snapshot
    ) throws -> (scalarBytes: [UInt8], requiresAuth: Bool) {
        let bytes = Array(dataRepresentation)
        // magic(5) + keyType(1) + requiresAuth(1) + nonce(12) + ciphertext(32) + tag(16) = 67 bytes
        guard bytes.count == 5 + 1 + 1 + 12 + 32 + 16 else {
            throw CryptoKitError.invalidDataRepresentation
        }
        guard Array(bytes[0..<5]) == blobMagic else {
            throw CryptoKitError.invalidDataRepresentation
        }
        let encodedKeyType = bytes[5]
        guard encodedKeyType == expectedKeyType else {
            throw CryptoKitError.invalidDataRepresentation
        }
        let requiresAuth = bytes[6] != 0
        let combined = Data(bytes[7..<bytes.count])
        let box = try AES.GCM.SealedBox(combined: combined)

        let wrapKey = deriveWrappingKey(
            appId: snapshot.appId,
            simulatorId: snapshot.simulatorId,
            keyType: expectedKeyType,
            masterKey: snapshot.masterKey
        )
        let aad = buildAAD(
            appId: snapshot.appId,
            simulatorId: snapshot.simulatorId,
            keyType: expectedKeyType,
            requiresAuth: requiresAuth
        )

        let plaintext: Data
        do {
            plaintext = try AES.GCM.open(box, using: wrapKey, authenticating: aad)
        } catch {
            throw CryptoKitError.invalidDataRepresentation
        }
        guard plaintext.count == 32 else {
            throw CryptoKitError.invalidDataRepresentation
        }
        return (Array(plaintext), requiresAuth)
    }

    private static func checkAuthentication(
        requiresAuth: Bool,
        authenticationContext: LAContext?
    ) throws {
        if let ctx = authenticationContext {
            guard ctx.openPeachAuthorize(requiresAuthentication: requiresAuth) else {
                throw CryptoKitError.authenticationRequired
            }
            return
        }
        if requiresAuth {
            // No explicit context provided; check default interactive simulated auth
            let defaultCtx = LAContext()
            guard defaultCtx.openPeachAuthorize(requiresAuthentication: true) else {
                throw CryptoKitError.authenticationRequired
            }
        }
    }

    public enum P256 {
        public enum Signing {
            public struct PrivateKey: Sendable {
                private let innerKey: CryptoKit.P256.Signing.PrivateKey
                private let requiresAuth: Bool
                private let authenticationContext: LAContext?
                public let boundAppId: String
                public let boundSimulatorId: String

                public let dataRepresentation: Data
                public var publicKey: CryptoKit.P256.Signing.PublicKey { innerKey.publicKey }

                public init(
                    compactRepresentable: Bool = true,
                    accessControl: OpenPeachAccessControl = .defaultPrivateKeyUsage,
                    authenticationContext: LAContext? = nil
                ) throws {
                    let snap = OpenPeachSecureEnclaveRuntime.snapshot()
                    guard snap.isAvailable else {
                        throw CryptoKitError.secureEnclaveUnavailable
                    }
                    let key = CryptoKit.P256.Signing.PrivateKey(compactRepresentable: compactRepresentable)
                    let reqAuth = accessControl.requiresAuthentication
                    let blob = try SecureEnclave.sealKeyRepresentation(
                        scalarBytes: Array(key.rawRepresentation),
                        keyType: SecureEnclave.keyTypeSigning,
                        requiresAuth: reqAuth,
                        snapshot: snap
                    )
                    self.innerKey = key
                    self.requiresAuth = reqAuth
                    self.authenticationContext = authenticationContext
                    self.boundAppId = snap.appId
                    self.boundSimulatorId = snap.simulatorId
                    self.dataRepresentation = blob
                }

                public init(
                    dataRepresentation: Data,
                    authenticationContext: LAContext? = nil
                ) throws {
                    let snap = OpenPeachSecureEnclaveRuntime.snapshot()
                    guard snap.isAvailable else {
                        throw CryptoKitError.secureEnclaveUnavailable
                    }
                    let (scalarBytes, reqAuth) = try SecureEnclave.openKeyRepresentation(
                        dataRepresentation: dataRepresentation,
                        expectedKeyType: SecureEnclave.keyTypeSigning,
                        snapshot: snap
                    )
                    let key = try CryptoKit.P256.Signing.PrivateKey(rawRepresentation: scalarBytes)
                    self.innerKey = key
                    self.requiresAuth = reqAuth
                    self.authenticationContext = authenticationContext
                    self.boundAppId = snap.appId
                    self.boundSimulatorId = snap.simulatorId
                    self.dataRepresentation = dataRepresentation
                }

                public func signature<D: Digest>(for digest: D) throws -> CryptoKit.P256.Signing.ECDSASignature {
                    let snap = OpenPeachSecureEnclaveRuntime.snapshot()
                    guard snap.isAvailable else {
                        throw CryptoKitError.secureEnclaveUnavailable
                    }
                    guard snap.appId == boundAppId && snap.simulatorId == boundSimulatorId else {
                        throw CryptoKitError.invalidDataRepresentation
                    }
                    try SecureEnclave.checkAuthentication(
                        requiresAuth: requiresAuth,
                        authenticationContext: authenticationContext
                    )
                    return try innerKey.signature(for: digest)
                }

                public func signature<D: DataProtocol>(for data: D) throws -> CryptoKit.P256.Signing.ECDSASignature {
                    let digest = SHA256.hash(data: data)
                    return try signature(for: digest)
                }
            }
        }

        public enum KeyAgreement {
            public struct PrivateKey: Sendable {
                private let innerKey: CryptoKit.P256.KeyAgreement.PrivateKey
                private let requiresAuth: Bool
                private let authenticationContext: LAContext?
                public let boundAppId: String
                public let boundSimulatorId: String

                public let dataRepresentation: Data
                public var publicKey: CryptoKit.P256.KeyAgreement.PublicKey { innerKey.publicKey }

                public init(
                    compactRepresentable: Bool = true,
                    accessControl: OpenPeachAccessControl = .defaultPrivateKeyUsage,
                    authenticationContext: LAContext? = nil
                ) throws {
                    let snap = OpenPeachSecureEnclaveRuntime.snapshot()
                    guard snap.isAvailable else {
                        throw CryptoKitError.secureEnclaveUnavailable
                    }
                    let key = CryptoKit.P256.KeyAgreement.PrivateKey(compactRepresentable: compactRepresentable)
                    let reqAuth = accessControl.requiresAuthentication
                    let blob = try SecureEnclave.sealKeyRepresentation(
                        scalarBytes: Array(key.rawRepresentation),
                        keyType: SecureEnclave.keyTypeKeyAgreement,
                        requiresAuth: reqAuth,
                        snapshot: snap
                    )
                    self.innerKey = key
                    self.requiresAuth = reqAuth
                    self.authenticationContext = authenticationContext
                    self.boundAppId = snap.appId
                    self.boundSimulatorId = snap.simulatorId
                    self.dataRepresentation = blob
                }

                public init(
                    dataRepresentation: Data,
                    authenticationContext: LAContext? = nil
                ) throws {
                    let snap = OpenPeachSecureEnclaveRuntime.snapshot()
                    guard snap.isAvailable else {
                        throw CryptoKitError.secureEnclaveUnavailable
                    }
                    let (scalarBytes, reqAuth) = try SecureEnclave.openKeyRepresentation(
                        dataRepresentation: dataRepresentation,
                        expectedKeyType: SecureEnclave.keyTypeKeyAgreement,
                        snapshot: snap
                    )
                    let key = try CryptoKit.P256.KeyAgreement.PrivateKey(rawRepresentation: scalarBytes)
                    self.innerKey = key
                    self.requiresAuth = reqAuth
                    self.authenticationContext = authenticationContext
                    self.boundAppId = snap.appId
                    self.boundSimulatorId = snap.simulatorId
                    self.dataRepresentation = dataRepresentation
                }

                public func sharedSecretFromKeyAgreement(
                    with publicKeyShare: CryptoKit.P256.KeyAgreement.PublicKey
                ) throws -> SharedSecret {
                    let snap = OpenPeachSecureEnclaveRuntime.snapshot()
                    guard snap.isAvailable else {
                        throw CryptoKitError.secureEnclaveUnavailable
                    }
                    guard snap.appId == boundAppId && snap.simulatorId == boundSimulatorId else {
                        throw CryptoKitError.invalidDataRepresentation
                    }
                    try SecureEnclave.checkAuthentication(
                        requiresAuth: requiresAuth,
                        authenticationContext: authenticationContext
                    )
                    return try innerKey.sharedSecretFromKeyAgreement(with: publicKeyShare)
                }
            }
        }
    }
}
