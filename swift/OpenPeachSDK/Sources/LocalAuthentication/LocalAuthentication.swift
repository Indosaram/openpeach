import Foundation

public enum LAPolicy: Int, Sendable {
    case deviceOwnerAuthenticationWithBiometrics = 1
    case deviceOwnerAuthentication = 2
}

public enum LAErrorCode: Int, Sendable {
    case authenticationFailed = -1
    case userCancel = -2
    case userFallback = -3
    case systemCancel = -4
    case passcodeNotSet = -5
    case biometryNotAvailable = -6
    case biometryNotEnrolled = -7
    case biometryLockout = -8
    case invalidContext = -10
    case notInteractive = -1004
}

private final class LASimulationStateBox: @unchecked Sendable {
    let lock = NSLock()
    var simulatedBiometryAvailable: Bool = false
    var simulatedAuthOutcome: Bool = false
}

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
    private var _isInvalidated: Bool = false
    private var _isAuthenticated: Bool = false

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

    public func canEvaluatePolicy(_ policy: LAPolicy, error: UnsafeMutablePointer<NSError?>?) -> Bool {
        _ = policy
        if openPeachIsInvalidated {
            error?.pointee = NSError(
                domain: "com.apple.LocalAuthentication",
                code: LAErrorCode.invalidContext.rawValue,
                userInfo: [NSLocalizedDescriptionKey: "LAContext has been invalidated."]
            )
            return false
        }
        if !LAContext.openPeachSimulatedBiometryAvailable {
            error?.pointee = NSError(
                domain: "com.apple.LocalAuthentication",
                code: LAErrorCode.biometryNotAvailable.rawValue,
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
        _ = policy
        self.localizedReason = localizedReason

        if openPeachIsInvalidated {
            let err = NSError(
                domain: "com.apple.LocalAuthentication",
                code: LAErrorCode.invalidContext.rawValue,
                userInfo: [NSLocalizedDescriptionKey: "LAContext has been invalidated."]
            )
            reply(false, err)
            return
        }

        if interactionNotAllowed {
            let err = NSError(
                domain: "com.apple.LocalAuthentication",
                code: LAErrorCode.notInteractive.rawValue,
                userInfo: [NSLocalizedDescriptionKey: "User interaction is not allowed."]
            )
            reply(false, err)
            return
        }

        if !LAContext.openPeachSimulatedBiometryAvailable {
            reply(false, nil)
            return
        }

        if LAContext.openPeachSimulatedAuthOutcome {
            openPeachSetAuthenticated(true)
            reply(true, nil)
        } else {
            openPeachSetAuthenticated(false)
            let err = NSError(
                domain: "com.apple.LocalAuthentication",
                code: LAErrorCode.authenticationFailed.rawValue,
                userInfo: [NSLocalizedDescriptionKey: "Simulated authentication failed."]
            )
            reply(false, err)
        }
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
