// Clean-room AuthenticationServices shim for OpenPeachSDK (host + wasm32).
// Provides ASAuthorization, ASAuthorizationAppleIDProvider, ASAuthorizationAppleIDCredential,
// ASAuthorizationController (+ Delegate & PresentationContextProviding),
// ASWebAuthenticationSession, and SignInWithAppleButton.

import Foundation
import SwiftUI
#if canImport(UIKit)
import UIKit

// MARK: - Presentation Anchor

public typealias ASPresentationAnchor = UIWindow
#else
// MARK: - Presentation Anchor

public final class ASPresentationAnchor: @unchecked Sendable {
    public init() {}
}
#endif

// MARK: - Errors & Scopes

public struct ASAuthorizationError: Error, Equatable, Hashable, Sendable {
    public enum Code: Int, Equatable, Hashable, Sendable {
        case unknown = 1000
        case canceled = 1001
        case invalidResponse = 1002
        case notHandled = 1003
        case failed = 1004
        case notInteractive = 1005
    }

    public let code: Code

    public init(_ code: Code) {
        self.code = code
    }

    public static let unknown = ASAuthorizationError(.unknown)
    public static let canceled = ASAuthorizationError(.canceled)
    public static let invalidResponse = ASAuthorizationError(.invalidResponse)
    public static let notHandled = ASAuthorizationError(.notHandled)
    public static let failed = ASAuthorizationError(.failed)
    public static let notInteractive = ASAuthorizationError(.notInteractive)
}

public struct ASWebAuthenticationSessionError: Error, Equatable, Hashable, Sendable {
    public enum Code: Int, Equatable, Hashable, Sendable {
        case canceledLogin = 1
        case presentationContextNotProvided = 2
        case presentationContextInvalid = 3
    }

    public let code: Code

    public init(_ code: Code) {
        self.code = code
    }

    public static let canceledLogin = ASWebAuthenticationSessionError(.canceledLogin)
    public static let presentationContextNotProvided = ASWebAuthenticationSessionError(.presentationContextNotProvided)
    public static let presentationContextInvalid = ASWebAuthenticationSessionError(.presentationContextInvalid)
}

public struct ASAuthorizationScope: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: String

    public init(rawValue: String) {
        self.rawValue = rawValue
    }

    public static let fullName = ASAuthorizationScope(rawValue: "name")
    public static let email = ASAuthorizationScope(rawValue: "email")
}

public enum ASUserDetectionStatus: Int, Equatable, Hashable, Sendable {
    case unsupported = 0
    case unknown = 1
    case likelyReal = 2
}

// MARK: - Provider / Request / Credential Base Protocols & Classes

public protocol ASAuthorizationProvider: AnyObject {}

public protocol ASAuthorizationCredential: AnyObject {}

open class ASAuthorizationRequest: @unchecked Sendable {
    public let provider: ASAuthorizationProvider

    public init(provider: ASAuthorizationProvider) {
        self.provider = provider
    }
}

public final class ASAuthorization: @unchecked Sendable {
    public struct OpenIDOperation: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }

        public static let operationImplicit = OpenIDOperation(rawValue: "implicit")
        public static let operationLogin = OpenIDOperation(rawValue: "login")
        public static let operationRefresh = OpenIDOperation(rawValue: "refresh")
        public static let operationLogout = OpenIDOperation(rawValue: "logout")
    }

    public let provider: ASAuthorizationProvider
    public let credential: ASAuthorizationCredential

    public init(provider: ASAuthorizationProvider, credential: ASAuthorizationCredential) {
        self.provider = provider
        self.credential = credential
    }
}

// MARK: - Apple ID Provider, Request, Credential

public final class ASAuthorizationAppleIDRequest: ASAuthorizationRequest, @unchecked Sendable {
    public var requestedScopes: [ASAuthorizationScope]?
    public var requestedOperation: ASAuthorization.OpenIDOperation = .operationImplicit
    public var user: String?
    public var state: String?
    public var nonce: String?
}

public final class ASAuthorizationAppleIDCredential: ASAuthorizationCredential, @unchecked Sendable {
    public let user: String
    public let email: String?
    public let fullName: PersonNameComponents?
    public let identityToken: Data?
    public let authorizationCode: Data?
    public let state: String?
    public let authorizedScopes: [ASAuthorizationScope]
    public let realUserStatus: ASUserDetectionStatus

    public init(
        user: String,
        email: String? = nil,
        fullName: PersonNameComponents? = nil,
        identityToken: Data? = nil,
        authorizationCode: Data? = nil,
        state: String? = nil,
        authorizedScopes: [ASAuthorizationScope] = [],
        realUserStatus: ASUserDetectionStatus = .likelyReal
    ) {
        self.user = user
        self.email = email
        self.fullName = fullName
        self.identityToken = identityToken
        self.authorizationCode = authorizationCode
        self.state = state
        self.authorizedScopes = authorizedScopes
        self.realUserStatus = realUserStatus
    }
}

public final class ASAuthorizationAppleIDProvider: ASAuthorizationProvider, @unchecked Sendable {
    public enum CredentialState: Int, Equatable, Hashable, Sendable {
        case revoked = 0
        case authorized = 1
        case notFound = 2
        case transferred = 3
    }

    public init() {}

    public func createRequest() -> ASAuthorizationAppleIDRequest {
        ASAuthorizationAppleIDRequest(provider: self)
    }

    public func getCredentialState(
        forUserID userID: String,
        completion: @escaping @Sendable (CredentialState, Error?) -> Void
    ) {
        completion(userID.isEmpty ? .notFound : .authorized, nil)
    }

    public func credentialState(forUserID userID: String) async throws -> CredentialState {
        userID.isEmpty ? .notFound : .authorized
    }
}

// MARK: - Password Provider / Credential

public final class ASAuthorizationPasswordRequest: ASAuthorizationRequest, @unchecked Sendable {}

public final class ASAuthorizationPasswordProvider: ASAuthorizationProvider, @unchecked Sendable {
    public init() {}

    public func createRequest() -> ASAuthorizationPasswordRequest {
        ASAuthorizationPasswordRequest(provider: self)
    }
}

public final class ASPasswordCredential: ASAuthorizationCredential, @unchecked Sendable {
    public let user: String
    public let password: String

    public init(user: String, password: String) {
        self.user = user
        self.password = password
    }
}

// MARK: - Authorization Controller

public protocol ASAuthorizationControllerDelegate: AnyObject {
    func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithAuthorization authorization: ASAuthorization
    )
    func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithError error: Error
    )
}

public extension ASAuthorizationControllerDelegate {
    func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithAuthorization authorization: ASAuthorization
    ) {}

    func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithError error: Error
    ) {}
}

public protocol ASAuthorizationControllerPresentationContextProviding: AnyObject {
    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor
}

public final class ASAuthorizationController: @unchecked Sendable {
    public struct RequestOptions: OptionSet, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }
        public static let preferImmediatelyAvailableCredentials = RequestOptions(rawValue: 1 << 0)
    }

    public let authorizationRequests: [ASAuthorizationRequest]
    public weak var delegate: ASAuthorizationControllerDelegate?
    public weak var presentationContextProvider: ASAuthorizationControllerPresentationContextProviding?

    public init(authorizationRequests: [ASAuthorizationRequest]) {
        self.authorizationRequests = authorizationRequests
    }

    public func performRequests() {
        guard let first = authorizationRequests.first else {
            delegate?.authorizationController(controller: self, didCompleteWithError: ASAuthorizationError.notHandled)
            return
        }
        if let appleReq = first as? ASAuthorizationAppleIDRequest {
            let credential = ASAuthorizationAppleIDCredential(
                user: appleReq.user ?? "openpeach-apple-user",
                email: "user@example.com",
                fullName: PersonNameComponents(givenName: "OpenPeach", familyName: "User"),
                state: appleReq.state,
                authorizedScopes: appleReq.requestedScopes ?? []
            )
            let auth = ASAuthorization(provider: appleReq.provider, credential: credential)
            delegate?.authorizationController(controller: self, didCompleteWithAuthorization: auth)
        } else {
            delegate?.authorizationController(controller: self, didCompleteWithError: ASAuthorizationError.notHandled)
        }
    }

    public func performAutoFillAssistedRequests() {
        performRequests()
    }

    public func cancel() {
        delegate?.authorizationController(controller: self, didCompleteWithError: ASAuthorizationError.canceled)
    }
}

// MARK: - ASWebAuthenticationSession

public protocol ASWebAuthenticationPresentationContextProviding: AnyObject {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor
}

public final class ASWebAuthenticationSession: @unchecked Sendable {
    public typealias CompletionHandler = (URL?, Error?) -> Void

    public let url: URL
    public let callbackURLScheme: String?
    public var prefersEphemeralWebBrowserSession: Bool = false
    public weak var presentationContextProvider: ASWebAuthenticationPresentationContextProviding?
    private let completionHandler: CompletionHandler
    private var isStarted = false

    public init(
        url URL: URL,
        callbackURLScheme: String?,
        completionHandler: @escaping CompletionHandler
    ) {
        self.url = URL
        self.callbackURLScheme = callbackURLScheme
        self.completionHandler = completionHandler
    }

    @discardableResult
    public func start() -> Bool {
        isStarted = true
        return true
    }

    public func cancel() {
        if isStarted {
            isStarted = false
            completionHandler(nil, ASWebAuthenticationSessionError.canceledLogin)
        }
    }
}

public struct WebAuthenticationSession: Sendable {
    public init() {}

    public func authenticate(
        using url: URL,
        callbackURLScheme: String,
        preferredBrowserSession: BrowserSession = .shared
    ) async throws -> URL {
        url
    }

    public enum BrowserSession: Sendable {
        case shared
        case ephemeral
    }
}

private struct WebAuthenticationSessionKey: EnvironmentKey {
    static let defaultValue = WebAuthenticationSession()
}

public extension EnvironmentValues {
    var webAuthenticationSession: WebAuthenticationSession {
        get { self[WebAuthenticationSessionKey.self] }
        set { self[WebAuthenticationSessionKey.self] = newValue }
    }

    var authorizationController: AuthorizationController {
        get { self[AuthorizationControllerKey.self] }
        set { self[AuthorizationControllerKey.self] = newValue }
    }
}

public struct AuthorizationController: Sendable {
    public struct PreferImmediatelyAvailableCredentialsOptions: OptionSet, Sendable {
        public let rawValue: Int
        public init(rawValue: Int) { self.rawValue = rawValue }
        public static let preferImmediatelyAvailableCredentials = Self(rawValue: 1 << 0)
    }

    public init() {}

    public func performRequest(_ request: ASAuthorizationRequest) async throws -> ASAuthorization {
        try await performRequests([request])
    }

    public func performRequests(
        _ requests: [ASAuthorizationRequest],
        options: PreferImmediatelyAvailableCredentialsOptions = []
    ) async throws -> ASAuthorization {
        _ = options
        guard let first = requests.first else {
            throw ASAuthorizationError.notHandled
        }
        if let appleReq = first as? ASAuthorizationAppleIDRequest {
            let credential = ASAuthorizationAppleIDCredential(
                user: appleReq.user ?? "openpeach-apple-user",
                email: "user@example.com",
                fullName: PersonNameComponents(givenName: "OpenPeach", familyName: "User"),
                state: appleReq.state,
                authorizedScopes: appleReq.requestedScopes ?? []
            )
            return ASAuthorization(provider: appleReq.provider, credential: credential)
        }
        throw ASAuthorizationError.notHandled
    }
}

private struct AuthorizationControllerKey: EnvironmentKey {
    static let defaultValue = AuthorizationController()
}

// MARK: - SignInWithAppleButton

public struct SignInWithAppleButton {
    public enum Label: String, Equatable, Hashable, Sendable {
        case signIn = "Sign in with Apple"
        case `continue` = "Continue with Apple"
        case signUp = "Sign up with Apple"
    }

    public enum Style: Equatable, Hashable, Sendable {
        case black
        case white
        case whiteOutline
    }

    public let label: Label
    private let onRequest: (ASAuthorizationAppleIDRequest) -> Void
    private let onCompletion: (Result<ASAuthorization, Error>) -> Void

    public init(
        _ label: Label = .signIn,
        onRequest: @escaping (ASAuthorizationAppleIDRequest) -> Void,
        onCompletion: @escaping (Result<ASAuthorization, Error>) -> Void
    ) {
        self.label = label
        self.onRequest = onRequest
        self.onCompletion = onCompletion
    }

    public func triggerSignIn() {
        let provider = ASAuthorizationAppleIDProvider()
        let request = provider.createRequest()
        onRequest(request)
        let credential = ASAuthorizationAppleIDCredential(
            user: request.user ?? "openpeach-apple-user",
            email: "user@example.com",
            fullName: PersonNameComponents(givenName: "OpenPeach", familyName: "User"),
            state: request.state,
            authorizedScopes: request.requestedScopes ?? []
        )
        onCompletion(.success(ASAuthorization(provider: provider, credential: credential)))
    }
}

extension SignInWithAppleButton: View {
    public var body: some View {
        Button(label.rawValue) {
            triggerSignIn()
        }
    }
}

public extension View {
    func signInWithAppleButtonStyle(_ style: SignInWithAppleButton.Style) -> some View {
        self
    }
}

// MARK: - Passkey & SwiftUI AuthorizationController

public final class ASAuthorizationPlatformPublicKeyCredentialAssertion: ASAuthorizationCredential, @unchecked Sendable {
    public let userID: Data
    public let credentialID: Data
    public let signature: Data
    public let rawAuthenticatorData: Data
    public let rawClientDataJSON: Data

    public init(
        userID: Data = Data(),
        credentialID: Data = Data(),
        signature: Data = Data(),
        rawAuthenticatorData: Data = Data(),
        rawClientDataJSON: Data = Data()
    ) {
        self.userID = userID
        self.credentialID = credentialID
        self.signature = signature
        self.rawAuthenticatorData = rawAuthenticatorData
        self.rawClientDataJSON = rawClientDataJSON
    }
}

public final class ASAuthorizationPlatformPublicKeyCredentialRegistration: ASAuthorizationCredential, @unchecked Sendable {
    public let credentialID: Data
    public let rawAttestationObject: Data?
    public let rawClientDataJSON: Data

    public init(
        credentialID: Data = Data(),
        rawAttestationObject: Data? = nil,
        rawClientDataJSON: Data = Data()
    ) {
        self.credentialID = credentialID
        self.rawAttestationObject = rawAttestationObject
        self.rawClientDataJSON = rawClientDataJSON
    }
}

public final class ASAuthorizationPlatformPublicKeyCredentialAssertionRequest: ASAuthorizationRequest, @unchecked Sendable {
    public let challenge: Data
    public let relyingPartyIdentifier: String

    public init(provider: ASAuthorizationProvider, challenge: Data, relyingPartyIdentifier: String) {
        self.challenge = challenge
        self.relyingPartyIdentifier = relyingPartyIdentifier
        super.init(provider: provider)
    }
}

public final class ASAuthorizationPlatformPublicKeyCredentialRegistrationRequest: ASAuthorizationRequest, @unchecked Sendable {
    public let challenge: Data
    public let name: String
    public let userID: Data

    public init(provider: ASAuthorizationProvider, challenge: Data, name: String, userID: Data) {
        self.challenge = challenge
        self.name = name
        self.userID = userID
        super.init(provider: provider)
    }
}

public final class ASAuthorizationPlatformPublicKeyCredentialProvider: ASAuthorizationProvider, @unchecked Sendable {
    public let relyingPartyIdentifier: String

    public init(relyingPartyIdentifier: String) {
        self.relyingPartyIdentifier = relyingPartyIdentifier
    }

    public func createCredentialAssertionRequest(challenge: Data) -> ASAuthorizationPlatformPublicKeyCredentialAssertionRequest {
        ASAuthorizationPlatformPublicKeyCredentialAssertionRequest(
            provider: self,
            challenge: challenge,
            relyingPartyIdentifier: relyingPartyIdentifier
        )
    }

    public func createCredentialRegistrationRequest(
        challenge: Data,
        name: String,
        userID: Data
    ) -> ASAuthorizationPlatformPublicKeyCredentialRegistrationRequest {
        ASAuthorizationPlatformPublicKeyCredentialRegistrationRequest(
            provider: self,
            challenge: challenge,
            name: name,
            userID: userID
        )
    }
}

public enum ASAuthorizationResult: @unchecked Sendable {
    case appleID(ASAuthorizationAppleIDCredential)
    case password(ASPasswordCredential)
    case passkeyAssertion(ASAuthorizationPlatformPublicKeyCredentialAssertion)
    case passkeyRegistration(ASAuthorizationPlatformPublicKeyCredentialRegistration)
}

public extension AuthorizationController {
    func performRequest(
        _ request: ASAuthorizationRequest,
        options: ASAuthorizationController.RequestOptions = []
    ) async throws -> ASAuthorizationResult {
        try await performRequests([request], options: options)
    }

    func performRequests(
        _ requests: [ASAuthorizationRequest],
        options: ASAuthorizationController.RequestOptions = []
    ) async throws -> ASAuthorizationResult {
        _ = options
        if let reg = requests.first(where: { $0 is ASAuthorizationPlatformPublicKeyCredentialRegistrationRequest })
            as? ASAuthorizationPlatformPublicKeyCredentialRegistrationRequest
        {
            return .passkeyRegistration(
                ASAuthorizationPlatformPublicKeyCredentialRegistration(credentialID: reg.userID)
            )
        }
        return .password(ASPasswordCredential(user: "openpeach-user", password: ""))
    }
}

