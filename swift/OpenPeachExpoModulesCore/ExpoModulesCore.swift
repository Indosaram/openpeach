@_exported import Foundation
@_exported import UIKit

// MARK: - Clean-room ExpoModulesCore Macros

/// Attached macro matching upstream `expo/expo` `@ExpoModule("...")` syntax.
@attached(peer)
public macro ExpoModule(_ name: String? = nil) = #externalMacro(
  module: "OpenPeachPreviewMacros",
  type: "ExpoModuleMacro"
)

/// Attached macro matching upstream `expo/expo` `@JS` member annotation.
@attached(peer)
public macro JS() = #externalMacro(
  module: "OpenPeachPreviewMacros",
  type: "JSMacro"
)

// MARK: - Enumerable Protocol

public protocol Enumerable: RawRepresentable {}

// MARK: - ModuleDefinition DSL

public protocol AnyDefinitionComponent {}

public struct Name: AnyDefinitionComponent {
  public let name: String

  public init(_ name: String) {
    self.name = name
  }
}

public struct AsyncFunction: AnyDefinitionComponent {
  public let name: String
  public let body: ([Any]) async throws -> Any?

  public init(_ name: String, _ body: @escaping () async throws -> Any?) {
    self.name = name
    self.body = { _ in try await body() }
  }

  public init<A>(_ name: String, _ body: @escaping (A) async throws -> Any?) {
    self.name = name
    self.body = { args in
      guard let first = args.first as? A else {
        throw NSError(
          domain: "OpenPeachExpoModulesCore",
          code: 1,
          userInfo: [NSLocalizedDescriptionKey: "Invalid argument type for \(name)"]
        )
      }
      return try await body(first)
    }
  }
}

public struct Enum<T: Enumerable>: AnyDefinitionComponent {
  public let type: T.Type

  public init(_ type: T.Type) {
    self.type = type
  }
}

public struct ModuleDefinition {
  public let name: String
  public let components: [AnyDefinitionComponent]

  public init(name: String, components: [AnyDefinitionComponent] = []) {
    self.name = name
    self.components = components
  }
}

@resultBuilder
public struct ModuleDefinitionBuilder {
  public static func buildBlock(_ components: AnyDefinitionComponent...) -> [AnyDefinitionComponent] {
    components
  }

  public static func buildOptional(_ component: [AnyDefinitionComponent]?) -> [AnyDefinitionComponent] {
    component ?? []
  }

  public static func buildEither(first component: [AnyDefinitionComponent]) -> [AnyDefinitionComponent] {
    component
  }

  public static func buildEither(second component: [AnyDefinitionComponent]) -> [AnyDefinitionComponent] {
    component
  }

  public static func buildArray(_ components: [[AnyDefinitionComponent]]) -> [AnyDefinitionComponent] {
    components.flatMap { $0 }
  }
}

// MARK: - Base Module Class

open class Module {
  public required init() {}

  open func definition() -> ModuleDefinition {
    let typeName = String(describing: type(of: self))
    let stripped = typeName.hasSuffix("Module")
      ? String(typeName.dropLast("Module".count))
      : typeName
    let expoName = stripped.hasPrefix("Expo") ? stripped : "Expo\(stripped)"
    return ExpoModulesCore.ModuleDefinition(name: expoName, components: [Name(expoName)])
  }

  public func ModuleDefinition(
    @ModuleDefinitionBuilder _ builder: () -> [AnyDefinitionComponent]
  ) -> ModuleDefinition {
    let components = builder()
    let explicitName = components.compactMap { $0 as? Name }.first?.name
    let fallbackName = String(describing: type(of: self))
    return ExpoModulesCore.ModuleDefinition(
      name: explicitName ?? fallbackName,
      components: components
    )
  }
}
