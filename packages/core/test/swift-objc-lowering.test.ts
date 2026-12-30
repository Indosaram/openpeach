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

describe('masking, nested scopes, and edge-case parity', () => {
  test('ignores #selector inside line comments, nested block comments, raw strings, and multiline strings', () => {
    const source = `final class ViewController: UIViewController {
  // #selector(ignoredLine)
  /* outer /* inner #selector(ignoredNested) } */ still comment #selector(ignoredOuter) */
  let raw1 = #"#selector(ignoredRaw1) \\#" still raw #selector(ignoredRaw2) }"#
  let raw2 = ##"has "# inside #selector(ignoredRaw3) } "##
  let rawMulti = #"""
    #selector(ignoredRawMulti)
    """
    }
  """#
  let multi = """
    line 1 \\" #selector(ignoredMulti1)
    }
    #selector(ignoredMulti2)
  """
  let escaped = "quote \\" #selector(ignoredEscaped) }"
  func realTap() {
    use(#selector(realTap))
  }
}`;
    const result = lowerSelectors(source);
    expect(result).toContain('// #selector(ignoredLine)');
    expect(result).toContain('#selector(ignoredNested)');
    expect(result).toContain('#selector(ignoredOuter)');
    expect(result).toContain('#selector(ignoredRaw1)');
    expect(result).toContain('#selector(ignoredRaw2)');
    expect(result).toContain('#selector(ignoredRaw3)');
    expect(result).toContain('#selector(ignoredRawMulti)');
    expect(result).toContain('#selector(ignoredMulti1)');
    expect(result).toContain('#selector(ignoredMulti2)');
    expect(result).toContain('#selector(ignoredEscaped)');
    expect(result).toContain('use(OpenPeachSelector("realTap", method: ViewController.realTap))');
  });

  test('resolves innermost declaring scope across nested classes, structs, enums, actors, and extensions', () => {
    const source = `class Finished {
  func shared() {}
}
actor OuterActor {
  func outerOnly() {}
  struct MiddleStruct {
    func shared() {}
    enum InnerEnum {
      case a
      func innerOnly() {}
      func bind() {
        use(#selector(innerOnly))
        use(#selector(shared))
        use(#selector(outerOnly))
        use(#selector(undeclaredFallback))
      }
    }
  }
}
extension OuterActor.MiddleStruct {
  var title: String { "" }
  func extAction() {
    use(#selector(getter: title))
    use(#selector(extAction))
  }
}`;
    const result = lowerSelectors(source);
    expect(result).toContain('use(OpenPeachSelector("innerOnly", method: InnerEnum.innerOnly))');
    expect(result).toContain('use(OpenPeachSelector("shared", method: MiddleStruct.shared))');
    expect(result).toContain('use(OpenPeachSelector("outerOnly", method: OuterActor.outerOnly))');
    expect(result).toContain('use(OpenPeachSelector("undeclaredFallback", method: InnerEnum.undeclaredFallback))');
    expect(result).toContain(
      'use(OpenPeachSelector("title", getter: { (target: OuterActor.MiddleStruct) in target.title }))'
    );
    expect(result).toContain('use(OpenPeachSelector("extAction", method: OuterActor.MiddleStruct.extAction))');
  });

  test('handles @convention(block) with nested generics, closures, inline unsafeBitCast, and comments/strings', () => {
    const source = `// typealias Fake = @convention(block) () -> Void
/* /* @convention(block) */ */
let note = #"@convention(block) unsafeBitCast(x, to: BlockAlias.self)"#
typealias BlockAlias = @convention(block) (Dictionary<String, Array<Int>>, (Int) -> Bool) -> Void
func invoke(raw: AnyObject, direct: AnyObject) {
  let fn = unsafeBitCast(raw as AnyObject, to: BlockAlias.self)
  let inlineFn = unsafeBitCast(direct, to: (@convention(block) (Array<Dictionary<String, Int>>) -> Void).self)
  let keepC = unsafeBitCast(raw, to: (@convention(c) (Int) -> Void).self)
  _ = (fn, inlineFn, keepC)
}`;
    const result = lowerBlocks(source);
    expect(result).toContain('// typealias Fake = @convention(block) () -> Void');
    expect(result).toContain('/* /* @convention(block) */ */');
    expect(result).toContain('let note = #"@convention(block) unsafeBitCast(x, to: BlockAlias.self)"#');
    expect(result).toContain('typealias BlockAlias = (Dictionary<String, Array<Int>>, (Int) -> Bool) -> Void');
    expect(result).toContain('let fn = (raw as Any as! BlockAlias)');
    expect(result).toContain('let inlineFn = (direct as Any as! ( (Array<Dictionary<String, Int>>) -> Void))');
    expect(result).toContain('let keepC = unsafeBitCast(raw, to: (@convention(c) (Int) -> Void).self)');
  });

  test('fast-path and scale: 100 SwiftUI files and 60-class / 240-selector UIKit file', () => {
    const swiftUIFiles = Array.from({ length: 100 }, (_, i) => {
      return `import SwiftUI
// View ${i}
struct ScreenView${i}: View {
  @State private var count = ${i}
  var body: some View {
    VStack {
      Text("Screen ${i}: \\(count)")
      Button("Increment") { count += 1 }
    }
  }
}`;
    });
    const t0 = performance.now();
    for (const file of swiftUIFiles) {
      expect(lowerSelectors(file)).toBe(file);
      expect(lowerBlocks(file)).toBe(file);
      expect(lowerDarwin(file)).toBe(file);
    }
    const swiftUIMs = performance.now() - t0;
    expect(swiftUIMs).toBeLessThan(100);

    const classes = Array.from({ length: 60 }, (_, c) => {
      return `final class PanelController${c}: UIViewController {
  var label${c}: String = "panel ${c}"
  /* nested /* comment } */ */
  @objc func tapA${c}() {}
  @objc func tapB${c}(_ sender: Any) {}
  @objc func tapC${c}() {}
  func bind${c}() {
    b1.addTarget(self, action: #selector(tapA${c}), for: .touchUpInside)
    b2.addTarget(self, action: #selector(self.tapB${c}(_:)), for: .touchUpInside)
    b3.addTarget(self, action: #selector(getter: label${c}), for: .touchUpInside)
    b4.addTarget(self, action: #selector(tapC${c} as () -> Void), for: .touchUpInside)
  }
}`;
    }).join('\n\n');

    const t1 = performance.now();
    const loweredUIKit = lowerSelectors(classes);
    const uikitMs = performance.now() - t1;
    expect(uikitMs).toBeLessThan(100);
    expect(loweredUIKit).not.toContain('#selector(');
    for (let c = 0; c < 60; c++) {
      expect(loweredUIKit).toContain(`OpenPeachSelector("tapA${c}", method: PanelController${c}.tapA${c})`);
      expect(loweredUIKit).toContain(`OpenPeachSelector("tapB${c}(_:)", method: PanelController${c}.tapB${c}(_:))`);
      expect(loweredUIKit).toContain(
        `OpenPeachSelector("label${c}", getter: { (target: PanelController${c}) in target.label${c} })`
      );
      expect(loweredUIKit).toContain(
        `OpenPeachSelector("tapC${c}", method: PanelController${c}.tapC${c} as @MainActor @Sendable (PanelController${c}) -> @MainActor @Sendable () -> Void)`
      );
    }
  });
});
