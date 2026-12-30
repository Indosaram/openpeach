/**
 * Rewrites Swift that needs what wasm doesn't have to what OpenPeachSDK offers instead. Without the
 * Objective-C runtime, `#selector` becomes an `OpenPeachSelector` that carries the method itself, and
 * blocks become Swift closures. `Darwin` becomes the module that adds to WASI's libc what Darwin has.
 */

/** The source with comments and string contents blanked out, so offsets stay the same. */
function maskSwift(source: string): string {
  const blank = (text: string): string => text.replace(/[^\n]/g, ' ');
  let masked = '';
  let at = 0;
  while (at < source.length) {
    const rest = source.slice(at, at + 2);
    let end = at + 1;
    if (rest === '//') {
      end = source.indexOf('\n', at);
      if (end < 0) end = source.length;
    } else if (rest === '/*') {
      let depth = 1;
      for (end = at + 2; end < source.length && depth > 0; ) {
        const pair = source.slice(end, end + 2);
        if (pair === '/*') depth += 1;
        else if (pair === '*/') depth -= 1;
        end += pair === '/*' || pair === '*/' ? 2 : 1;
      }
    } else {
      const quote = /^(#*)("""|")/.exec(source.slice(at, at + 16));
      if (quote) {
        const [opening, hashes, quotes] = quote as unknown as [string, string, string];
        const escape = `\\${hashes}`;
        for (end = at + opening.length; end < source.length && !source.startsWith(quotes + hashes, end); ) {
          end += source.startsWith(escape, end) ? escape.length + 1 : 1;
        }
        end = Math.min(end + opening.length, source.length);
      }
    }
    masked += end === at + 1 ? source[at] : blank(source.slice(at, end));
    at = end;
  }
  return masked;
}

/** Offset of the bracket that closes the one at `open`, or -1. */
function closingBracket(masked: string, open: number): number {
  let depth = 0;
  for (let at = open; at < masked.length; at++) {
    if ('([{'.includes(masked[at]!)) depth += 1;
    else if (')]}'.includes(masked[at]!) && --depth === 0) return at;
  }
  return -1;
}

/** Replaces every `<head>(...)` with what `rewrite` makes of the text between its parentheses. */
function replaceCalls(
  source: string,
  head: RegExp,
  rewrite: (body: string, at: number, masked: string) => string | null
): string {
  const masked = maskSwift(source);
  let result = '';
  let copied = 0;
  for (const match of masked.matchAll(head)) {
    const open = match.index + match[0].length - 1;
    const close = closingBracket(masked, open);
    if (close < 0 || match.index < copied) continue;
    const replacement = rewrite(source.slice(open + 1, close), match.index, masked);
    if (replacement === null) continue;
    result += source.slice(copied, match.index) + replacement;
    copied = close + 1;
  }
  return result + source.slice(copied);
}

/** Name of the type whose member an unqualified `method` at `at` is. */
function enclosingType(masked: string, at: number, method: string): string | null {
  const around: Array<{ name: string; body: string }> = [];
  const declaration =
    /\b(?:class|struct|enum|actor|extension)\s+(?!func\b|var\b|let\b|subscript\b)([A-Za-z_][\w.]*)[^{}]*\{/g;
  for (const match of masked.slice(0, at).matchAll(declaration)) {
    const open = match.index + match[0].length - 1;
    const close = closingBracket(masked, open);
    if (close > at) around.unshift({ name: match[1]!, body: masked.slice(open, close) });
  }
  const declares = new RegExp(`\\b(?:func|var|let)\\s+${method}\\b`);
  return (around.find(({ body }) => declares.test(body)) ?? around[0])?.name ?? null;
}

const SELECTOR_REFERENCE =
  /^(?:(getter|setter)\s*:\s*)?((?:[A-Za-z_]\w*\s*\.\s*)*)(`?)([A-Za-z_]\w*)\3\s*(\([^()]*\))?(?:\s+as\s+([\s\S]+))?$/;

export function lowerSelectors(source: string): string {
  return replaceCalls(source, /#selector\s*\(/g, (body, at, masked) => {
    const parsed = SELECTOR_REFERENCE.exec(body.trim());
    if (!parsed) return null;
    const [, accessor, path = '', , name = '', labels = '', cast] = parsed;
    const qualifier = path.replace(/\s/g, '').replace(/\.$/, '');
    const isUnqualified = qualifier === '' || qualifier === 'self' || qualifier === 'Self' || qualifier === 'super';
    const type = isUnqualified ? enclosingType(masked, at, name) : qualifier;
    const selector = labels ? `${name}${labels}` : name;
    if (accessor === 'setter') {
      return `OpenPeachSelector("set${name[0]!.toUpperCase()}${name.slice(1)}:")`;
    }
    // The method of a value, as in `button.tapped`: only the compiler knows the value's type.
    if (type === null || !/^[A-Z_]/.test(type.split('.').at(-1)!)) return `OpenPeachSelector("${selector}")`;
    if (accessor === 'getter') {
      return `OpenPeachSelector("${name}", getter: { (target: ${type}) in target.${name} })`;
    }
    const method = `${type}.${name}${labels}`;
    if (cast === undefined) return `OpenPeachSelector("${selector}", method: ${method})`;
    // Written on a type, the cast names the instance too; written inside it, only the method. A
    // selector keeps the method, so both functions have to stay as isolated and sendable as they are.
    const curried = isUnqualified ? `(${type}) -> ${cast.trim()}` : cast.trim();
    const full = curried.replace(/^(\([^()]*\)\s*->\s*)/, '@MainActor @Sendable $1@MainActor @Sendable ');
    return `OpenPeachSelector("${selector}", method: ${method} as ${full})`;
  });
}

/**
 * A block is one object, which code gets out of `Any` by reinterpreting its reference. A Swift
 * closure is two words and can't be, but the same value can be cast to its type.
 */
export function lowerBlocks(source: string): string {
  if (!/@convention\s*\(\s*block\b/.test(source)) return source;
  const aliases = [...maskSwift(source).matchAll(/\btypealias\s+(\w+)[^=\n]*=\s*@convention\s*\(\s*block\b/g)].map(
    (match) => match[1]!
  );
  const cast = replaceCalls(source, /\bunsafeBitCast\s*\(/g, (body) => {
    const parts = /^([\s\S]*),\s*to:\s*([\s\S]+?)\s*\.\s*self\s*$/.exec(body);
    if (!parts) return null;
    const [, value = '', type = ''] = parts;
    const isBlock = aliases.includes(type) || /@convention\s*\(\s*block\b/.test(type);
    return isBlock ? `(${value.trim().replace(/\s+as\s+AnyObject$/, '')} as Any as! ${type})` : null;
  });
  return replaceCalls(cast, /@convention\s*\(/g, (body) => (/^\s*block\b/.test(body) ? '' : null)).replace(
    /(typealias\s+\w+[^=\n]*=) {2,}/g,
    '$1 '
  );
}

const DARWIN_MODULE = 'OpenPeachWasiDarwin';

/** Whether the file needs `DARWIN_MODULE`. Foundation makes the name visible without an import. */
export function usesDarwin(source: string): boolean {
  return /\bDarwin\b/.test(source) && /\bimport\s+(?:\w+\s+)?Darwin\b|(?<![.\w])Darwin\s*\./.test(maskSwift(source));
}

export function lowerDarwin(source: string): string {
  if (!/\bDarwin\b/.test(source)) return source;
  const masked = maskSwift(source);
  let result = '';
  let copied = 0;
  const references =
    /\bimport\s+(?:(?:struct|class|enum|protocol|func|var|let|typealias)\s+)?Darwin\b(?:\.\w+)*|\bcanImport\(\s*Darwin\b(?:\.\w+)*|(?<![.\w])Darwin(?=\s*\.)/g;
  for (const { 0: text, index } of masked.matchAll(references)) {
    const keyword = /^(?:import\b|canImport\()/.exec(text)?.[0];
    result += source.slice(copied, index) + (keyword === 'import' ? 'import ' : (keyword ?? '')) + DARWIN_MODULE;
    copied = index + text.length;
  }
  result += source.slice(copied);
  // Its functions are only visible by their full name in a file that imports the module itself.
  const needsImport = result.includes(`${DARWIN_MODULE}.`) && !new RegExp(`\\bimport ${DARWIN_MODULE}\\b`).test(result);
  return needsImport ? `import ${DARWIN_MODULE}\n${result}` : result;
}
