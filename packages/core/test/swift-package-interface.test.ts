import { describe, expect, test } from 'bun:test';
import { generatePackageFromInterface } from '../src/swift-package-interface.ts';

function generate(interfaceText: string): string[] {
  const { source } = generatePackageFromInterface(interfaceText, 'Voice', {
    reason: 'it needs CoreML',
    canImport: (module) => module === 'Foundation',
  });
  return source.split('\n').map((line) => line.trim());
}

describe('source from a package\'s compiled interface', () => {
  test('fails the way each signature allows', () => {
    const lines = generate(`// swift-interface-format-version: 1.0
import CoreML
import Foundation
public actor Reader {
  final public let mode: Voice::Mode
  public init(mode: Voice::Mode = .fast, name: Swift::String
              = "a)")
  convenience public init(file: Foundation::URL)
  public func load(from folder: Foundation::URL) async throws
  public func words() -> [Swift::String]
  public func best() -> Voice::Word?
  public func mode(of word: Voice::Word) -> Voice::Mode
  public var isReady: Swift::Bool {
    get async
  }
  @objc deinit
}
`);
    expect(lines).toContain('import Foundation');
    expect(lines).not.toContain('import CoreML');
    expect(lines).toContain('public init(mode: Mode = .fast, name: Swift.String = "a)") { self.mode = mode }');
    expect(lines).toContain('public init(file: URL) { OpenPeachPackageUnavailable.trap("init") }');
    expect(lines).toContain('public func load(from folder: URL) async throws { throw OpenPeachPackageUnavailable() }');
    expect(lines).toContain('public func words() -> [Swift.String] { return [] }');
    expect(lines).toContain('public func best() -> Word? { return nil }');
    expect(lines).toContain('public func mode(of word: Word) -> Mode { OpenPeachPackageUnavailable.trap("mode") }');
    expect(lines).toContain('public var isReady: Swift.Bool { get async { return false } }');
    expect(lines.join()).not.toContain('deinit');
  });

  test('leaves protocols and enum cases as they are, and lets the compiler synthesize conformances', () => {
    const lines = generate(`public protocol Reading : Swift::Sendable {
  var name: Swift::String { get }
  func read() throws
}
public enum Mode : Swift::String, Swift::Codable {
  case fast
  public init?(rawValue: Swift::String)
  public var rawValue: Swift::String {
    get
  }
}
extension Voice::Mode {
  public static let \`default\`: Voice::Mode
  public static var limit: Swift::Int {
    get
    set
  }
}
`);
    expect(lines).toContain('func read() throws');
    expect(lines).toContain('case fast');
    expect(lines.join()).not.toContain('rawValue');
    expect(lines).toContain('public static var \`default\`: Mode { OpenPeachPackageUnavailable.trap("\`default\`") }');
    expect(lines).toContain('public static var limit: Swift.Int { get { return 0 } set {} }');
  });
});
