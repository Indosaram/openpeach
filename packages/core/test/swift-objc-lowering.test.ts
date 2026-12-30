import { describe, expect, test } from 'bun:test';
import { lowerBlocks, lowerDarwin, lowerSelectors, usesDarwin } from '../src/swift-objc-lowering.ts';

/** What `#selector(<reference>)` becomes inside `final class Page { ... }`. */
function lowered(reference: string): string {
  const source = (value: string): string => `final class Page: UIView {\n  func go() { use(${value}, 1) }\n}`;
  const [before, after] = source('|').split('|') as [string, string];
  const result = lowerSelectors(source(`#selector(${reference})`));
  expect(result.startsWith(before) && result.endsWith(after)).toBe(true);
  return result.slice(before.length, result.length - after.length);
}

describe('#selector without the Objective-C runtime', () => {
  test('keeps the method, with and without arguments', () => {
    expect(lowered('go')).toBe('OpenPeachSelector("go", method: Page.go)');
    expect(lowered('self.paste(_:)')).toBe('OpenPeachSelector("paste(_:)", method: Page.paste(_:))');
    expect(lowered('UIResponder.move(_:with:)')).toBe(
      'OpenPeachSelector("move(_:with:)", method: UIResponder.move(_:with:))'
    );
  });

  test('tells overloads apart by their cast', () => {
    expect(lowered('go as () -> Void')).toBe(
      'OpenPeachSelector("go", method: Page.go as @MainActor @Sendable (Page) -> @MainActor @Sendable () -> Void)'
    );
    expect(lowered('Page.go(_:) as (Page) -> (Int) -> Void')).toBe(
      'OpenPeachSelector("go(_:)", method: Page.go(_:) as @MainActor @Sendable (Page) -> @MainActor @Sendable (Int) -> Void)'
    );
  });

  test('reads getters and names setters', () => {
    expect(lowered('getter: Named.title')).toBe('OpenPeachSelector("title", getter: { (target: Named) in target.title })');
    expect(lowered('setter: title')).toBe('OpenPeachSelector("setTitle:")');
  });

  test('names the type that declares the method, not a nested or a finished one', () => {
    const source = `class Done { func tap() {} }
extension Outer.Middle {
  func tap() {} // }
  final class Inner { let text = "}"; class func make() { use(#selector(tap)) } }
}`;
    expect(lowerSelectors(source)).toContain('OpenPeachSelector("tap", method: Outer.Middle.tap)');
  });

  test('leaves comments and strings alone, and only names the method of a value', () => {
    expect(lowerSelectors('// #selector(a(_:))\nlet s = "#selector(b)"')).toBe('// #selector(a(_:))\nlet s = "#selector(b)"');
    expect(lowered('button.tapped')).toBe('OpenPeachSelector("tapped")');
  });
});

test('blocks become closures, and a cast to one becomes a checked cast', () => {
  const source = `typealias Handler = @convention(block) (Int) -> Void
let a = boxed.map { unsafeBitCast($0 as AnyObject, to: Handler.self) }
let b = unsafeBitCast(1.0, to: UInt64.self)
func run(_ block: @escaping @convention(block) () -> Void, c: @convention(c) () -> Void) {}`;
  expect(lowerBlocks(source)).toBe(`typealias Handler = (Int) -> Void
let a = boxed.map { ($0 as Any as! Handler) }
let b = unsafeBitCast(1.0, to: UInt64.self)
func run(_ block: @escaping  () -> Void, c: @convention(c) () -> Void) {}`);
});

describe('Darwin', () => {
  test('becomes the module that stands in for it, in imports, conditions and full names', () => {
    const source = `#if canImport(Darwin)
@preconcurrency import Darwin.POSIX.net
import func Darwin.sqrt
#endif
let root = Darwin.sqrt(2) // Darwin.sqrt
let name = "Darwin.sqrt", mine = Mine.Darwin.name`;
    expect(lowerDarwin(source)).toBe(`#if canImport(OpenPeachWasiDarwin)
@preconcurrency import OpenPeachWasiDarwin
import OpenPeachWasiDarwin
#endif
let root = OpenPeachWasiDarwin.sqrt(2) // Darwin.sqrt
let name = "Darwin.sqrt", mine = Mine.Darwin.name`);
  });

  test('is imported where Foundation made it visible', () => {
    const source = 'import Foundation\nlet root = Darwin.sqrt(2)';
    expect(usesDarwin(source)).toBe(true);
    expect(lowerDarwin(source)).toBe('import OpenPeachWasiDarwin\nimport Foundation\nlet root = OpenPeachWasiDarwin.sqrt(2)');
    expect(usesDarwin('// Darwin.sqrt\nlet Darwin = 1')).toBe(false);
  });
});
