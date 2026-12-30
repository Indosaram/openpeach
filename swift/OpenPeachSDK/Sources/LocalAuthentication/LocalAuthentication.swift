import Foundation

public enum LAPolicy: Int, Sendable {
    case deviceOwnerAuthenticationWithBiometrics = 1
    case deviceOwnerAuthentication = 2
}

public enum LABiometryType: Int, Sendable { case none = 0, touchID, faceID, opticID }

/// The codes are LAError.h's.
public struct LAError: Error, Hashable, Sendable, CustomNSError {
    public enum Code: Int, Sendable {
        case authenticationFailed = -1
        case userCancel = -2
        case userFallback = -3
        case systemCancel = -4
        case passcodeNotSet = -5
        case biometryNotAvailable = -6
        case biometryNotEnrolled = -7
        case biometryLockout = -8
        case appCancel = -9
        case invalidContext = -10
        case notInteractive = -1004
    }
    public let code: Code
    public init(_ code: Code) { self.code = code }
    public static var errorDomain: String { "com.apple.LocalAuthentication" }
    public var errorCode: Int { code.rawValue }

    public static var authenticationFailed: Code { .authenticationFailed }
    public static var userCancel: Code { .userCancel }
    public static var userFallback: Code { .userFallback }
    public static var systemCancel: Code { .systemCancel }
    public static var passcodeNotSet: Code { .passcodeNotSet }
    public static var biometryNotAvailable: Code { .biometryNotAvailable }
    public static var biometryNotEnrolled: Code { .biometryNotEnrolled }
    public static var biometryLockout: Code { .biometryLockout }
    public static var appCancel: Code { .appCancel }
    public static var invalidContext: Code { .invalidContext }
    public static var notInteractive: Code { .notInteractive }
}

public func ~= (code: LAError.Code, error: any Error) -> Bool { (error as? LAError)?.code == code }

public enum LAErrorCode: Int, Sendable {
    case authenticationFailed = -1
    case userCancel = -2
    case userFallback = -3
    case systemCancel = -4
    case passcodeNotSet = -5
    case biometryNotAvailable = -6
    case biometryNotEnrolled = -7
    case biometryLockout = -8
    case appCancel = -9
    case invalidContext = -10
    case notInteractive = -1004
}

private final class LASimulationStateBox: @unchecked Sendable {
    let lock = NSLock()
    var simulatedBiometryAvailable: Bool = false
    var simulatedAuthOutcome: Bool = false
}

/// By default the browser has no passcode and no biometric sensor to ask, so every policy answers as
/// on a device without them. Simulator tests may explicitly toggle `openPeachSimulatedBiometryAvailable`.
public final class LAContext: @unchecked Sendable {
    private static let globalState = LASimulationStateBox()

    /// Controls whether simulated biometry/passcode authentication is available in OpenPeach.
    /// Defaults to `false` to match headless simulator defaults.
    public static var openPeachSimulatedBiometryAvailable: Bool {
        get {
            globalState.lock.lock()
            defer { globalState.lock.unlock() }
            return globalState.simulatedBiometryAvailable
        }
        set {
            globalState.lock.lock()
            defer { globalState.lock.unlock() }
            globalState.simulatedBiometryAvailable = newValue
        }
    }

    /// Controls whether interactive policy evaluation succeeds when simulated biometry is available.
    /// Defaults to `false`.
    public static var openPeachSimulatedAuthOutcome: Bool {
        get {
            globalState.lock.lock()
            defer { globalState.lock.unlock() }
            return globalState.simulatedAuthOutcome
        }
        set {
            globalState.lock.lock()
            defer { globalState.lock.unlock() }
            globalState.simulatedAuthOutcome = newValue
        }
    }

    public static func openPeachResetSimulation() {
        globalState.lock.lock()
        defer { globalState.lock.unlock() }
        globalState.simulatedBiometryAvailable = false
        globalState.simulatedAuthOutcome = false
    }

    private let lock = NSLock()
    private var _interactionNotAllowed: Bool = false
    private var _localizedReason: String = ""
    private var _localizedFallbackTitle: String? = nil
    private var _localizedCancelTitle: String? = nil
    private var _touchIDAuthenticationAllowableReuseDuration: TimeInterval = 0
    private var _isInvalidated: Bool = false
    private var _isAuthenticated: Bool = false

    public var biometryType: LABiometryType {
        LAContext.openPeachSimulatedBiometryAvailable ? .faceID : .none
    }

    public var interactionNotAllowed: Bool {
        get {
            lock.lock()
            defer { lock.unlock() }
            return _interactionNotAllowed
        }
        set {
            lock.lock()
            defer { lock.unlock() }
            _interactionNotAllowed = newValue
        }
    }

    public var localizedReason: String {
        get {
            lock.lock()
            defer { lock.unlock() }
            return _localizedReason
        }
        set {
            lock.lock()
            defer { lock.unlock() }
            _localizedReason = newValue
        }
    }

    public var localizedFallbackTitle: String? {
        get {
            lock.lock()
            defer { lock.unlock() }
            return _localizedFallbackTitle
        }
        set {
            lock.lock()
            defer { lock.unlock() }
            _localizedFallbackTitle = newValue
        }
    }

    public var localizedCancelTitle: String? {
        get {
            lock.lock()
            defer { lock.unlock() }
            return _localizedCancelTitle
        }
        set {
            lock.lock()
            defer { lock.unlock() }
            _localizedCancelTitle = newValue
        }
    }

    public var touchIDAuthenticationAllowableReuseDuration: TimeInterval {
        get {
            lock.lock()
            defer { lock.unlock() }
            return _touchIDAuthenticationAllowableReuseDuration
        }
        set {
            lock.lock()
            defer { lock.unlock() }
            _touchIDAuthenticationAllowableReuseDuration = newValue
        }
    }

    public var openPeachIsInvalidated: Bool {
        lock.lock()
        defer { lock.unlock() }
        return _isInvalidated
    }

    public var openPeachIsAuthenticated: Bool {
        lock.lock()
        defer { lock.unlock() }
        return _isAuthenticated && !_isInvalidated
    }

    public init() {}

    public func invalidate() {
        lock.lock()
        _isInvalidated = true
        _isAuthenticated = false
        lock.unlock()
    }

    /// Marks this context as authenticated (or unauthenticated) for deterministic simulator tests.
    public func openPeachSetAuthenticated(_ authenticated: Bool) {
        lock.lock()
        if !_isInvalidated {
            _isAuthenticated = authenticated
        }
        lock.unlock()
    }

    private func unavailabilityError(for policy: LAPolicy) -> LAError {
        if openPeachIsInvalidated { return LAError(.invalidContext) }
        return LAError(policy == .deviceOwnerAuthentication ? .passcodeNotSet : .biometryNotAvailable)
    }

    public func canEvaluatePolicy(_ policy: LAPolicy, error: UnsafeMutablePointer<NSError?>?) -> Bool {
        if openPeachIsInvalidated {
            let why = LAError(.invalidContext)
            error?.pointee = NSError(
                domain: LAError.errorDomain,
                code: why.errorCode,
                userInfo: [NSLocalizedDescriptionKey: "LAContext has been invalidated."]
            )
            return false
        }
        if !LAContext.openPeachSimulatedBiometryAvailable {
            let why = unavailabilityError(for: policy)
            error?.pointee = NSError(
                domain: LAError.errorDomain,
                code: why.errorCode,
                userInfo: [NSLocalizedDescriptionKey: "Biometry is not available in this simulator."]
            )
            return false
        }
        return true
    }

    public func evaluatePolicy(
        _ policy: LAPolicy,
        localizedReason: String,
        reply: @escaping @Sendable (Bool, Error?) -> Void
    ) {
        self.localizedReason = localizedReason

        if openPeachIsInvalidated {
            reply(false, LAError(.invalidContext))
            return
        }

        if interactionNotAllowed {
            reply(false, LAError(.notInteractive))
            return
        }

        if !LAContext.openPeachSimulatedBiometryAvailable {
            reply(false, unavailabilityError(for: policy))
            return
        }

        if LAContext.openPeachSimulatedAuthOutcome {
            openPeachSetAuthenticated(true)
            reply(true, nil)
        } else {
            openPeachSetAuthenticated(false)
            reply(false, LAError(.authenticationFailed))
        }
    }

    public func evaluatePolicy(_ policy: LAPolicy, localizedReason: String) async throws -> Bool {
        self.localizedReason = localizedReason
        if openPeachIsInvalidated {
            throw LAError(.invalidContext)
        }
        if interactionNotAllowed {
            throw LAError(.notInteractive)
        }
        if !LAContext.openPeachSimulatedBiometryAvailable {
            throw unavailabilityError(for: policy)
        }
        if LAContext.openPeachSimulatedAuthOutcome {
            openPeachSetAuthenticated(true)
            return true
        }
        openPeachSetAuthenticated(false)
        throw LAError(.authenticationFailed)
    }

    /// Evaluates whether an access-controlled Secure Enclave or Keychain operation is authorized
    /// under this `LAContext`.
    public func openPeachAuthorize(requiresAuthentication: Bool) -> Bool {
        if openPeachIsInvalidated {
            return false
        }
        if !requiresAuthentication {
            return true
        }
        if openPeachIsAuthenticated {
            return true
        }
        if interactionNotAllowed {
            return false
        }
        if LAContext.openPeachSimulatedBiometryAvailable && LAContext.openPeachSimulatedAuthOutcome {
            openPeachSetAuthenticated(true)
            return true
        }
        return false
    }
}
