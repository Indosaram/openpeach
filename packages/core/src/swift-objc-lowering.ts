/**
 * Rewrites Swift that needs what wasm doesn't have to what OpenPeachSDK offers instead. Without the
 * Objective-C runtime, `#selector` becomes an `OpenPeachSelector` that carries the method itself, and
 * blocks become Swift closures. `Darwin` becomes the module that adds to WASI's libc what Darwin has.
 */

/** Appends `source.slice(from, to)` with all non-newline characters replaced by spaces. */
function appendBlank(chunks: string[], source: string, from: number, to: number): void {
  let pos = from;
  while (pos < to) {
    const nl = source.indexOf('\n', pos);
    if (nl < 0 || nl >= to) {
      chunks.push(' '.repeat(to - pos));
      return;
    }
    if (nl > pos) chunks.push(' '.repeat(nl - pos));
    chunks.push('\n');
    pos = nl + 1;
  }
}

/** The source with comments and string contents blanked out, so offsets stay the same. */
function maskSwift(source: string): string {
  const len = source.length;
  const chunks: string[] = [];
  let plainStart = 0;
  let at = 0;
  while (at < len) {
    const ch = source.charCodeAt(at);
    if (ch === 47) {
      // '/'
      const next = source.charCodeAt(at + 1);
      if (next === 47) {
        // '//'
        let end = source.indexOf('\n', at + 2);
        if (end < 0) end = len;
        if (at > plainStart) chunks.push(source.slice(plainStart, at));
        chunks.push(' '.repeat(end - at));
        plainStart = end;
        at = end;
        continue;
      }
      if (next === 42) {
        // '/*'
        let depth = 1;
        let end = at + 2;
        while (end < len && depth > 0) {
          const c0 = source.charCodeAt(end);
          if (c0 === 47 && source.charCodeAt(end + 1) === 42) {
            depth += 1;
            end += 2;
          } else if (c0 === 42 && source.charCodeAt(end + 1) === 47) {
            depth -= 1;
            end += 2;
          } else {
            end += 1;
          }
        }
        if (at > plainStart) chunks.push(source.slice(plainStart, at));
        appendBlank(chunks, source, at, end);
        plainStart = end;
        at = end;
        continue;
      }
      at += 1;
    } else if (ch === 34 || ch === 35) {
      // '"' or '#'
      let hashEnd = at;
      while (hashEnd < len && source.charCodeAt(hashEnd) === 35) hashEnd += 1;
      if (hashEnd < len && source.charCodeAt(hashEnd) === 34) {
        const hashCount = hashEnd - at;
        const isTriple =
          hashEnd + 2 < len && source.charCodeAt(hashEnd + 1) === 34 && source.charCodeAt(hashEnd + 2) === 34;
        const openLen = hashCount + (isTriple ? 3 : 1);
        let end = at + openLen;
        if (hashCount === 0 && !isTriple) {
          while (end < len) {
            const c = source.charCodeAt(end);
            if (c === 34) break;
            end += c === 92 ? 2 : 1;
          }
        } else if (hashCount === 0) {
          while (end < len) {
            const c = source.charCodeAt(end);
            if (c === 34 && source.charCodeAt(end + 1) === 34 && source.charCodeAt(end + 2) === 34) break;
            end += c === 92 ? 2 : 1;
          }
        } else {
          const hashes = source.slice(at, hashEnd);
          const closing = (isTriple ? '"""' : '"') + hashes;
          const escape = `\\${hashes}`;
          while (end < len) {
            const c = source.charCodeAt(end);
            if (c === 34 && source.startsWith(closing, end)) break;
            if (c === 92 && source.startsWith(escape, end)) end += escape.length + 1;
            else end += 1;
          }
        }
        end = Math.min(end + openLen, len);
        if (end > at + 1) {
          if (at > plainStart) chunks.push(source.slice(plainStart, at));
          appendBlank(chunks, source, at, end);
          plainStart = end;
        }
        at = end;
        continue;
      }
      at = hashEnd > at ? hashEnd : at + 1;
    } else {
      at += 1;
    }
  }
  if (chunks.length === 0) return source;
  if (plainStart < len) chunks.push(source.slice(plainStart));
  return chunks.join('');
}

/** Offset of the bracket that closes the one at `open`, or -1. */
function closingBracket(masked: string, open: number): number {
  let depth = 0;
  const len = masked.length;
  for (let at = open; at < len; at++) {
    const ch = masked.charCodeAt(at);
    if (ch === 40 || ch === 91 || ch === 123) depth += 1;
    else if ((ch === 41 || ch === 93 || ch === 125) && --depth === 0) return at;
  }
  return -1;
}

/** Replaces every `<head>(...)` with what `rewrite` makes of the text between its parentheses. */
function replaceCalls(
  source: string,
  head: RegExp,
  rewrite: (body: string, at: number, masked: string) => string | null,
  masked = maskSwift(source)
): string {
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
  return copied === 0 ? source : result + source.slice(copied);
}

interface TypeScope {
  name: string;
  open: number;
  close: number;
  body: string;
}

const TYPE_DECLARATION =
  /\b(?:class|struct|enum|actor|extension)\s+(?!func\b|var\b|let\b|subscript\b)([A-Za-z_][\w.]*)[^{}]*\{/g;

function indexTypeScopes(masked: string): TypeScope[] {
  const scopes: TypeScope[] = [];
  for (const match of masked.matchAll(TYPE_DECLARATION)) {
    const open = match.index + match[0].length - 1;
    const close = closingBracket(masked, open);
    if (close >= 0) scopes.push({ name: match[1]!, open, close, body: masked.slice(open, close) });
  }
  return scopes;
}

function isWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function isWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11 || code === 0xa0;
}

/** Equivalent to `new RegExp(\`\\b(?:func|var|let)\\s+${method}\\b\`).test(body)` without per-call RegExp compilation. */
function declaresMember(body: string, method: string): boolean {
  const mLen = method.length;
  const bLen = body.length;
  let pos = 0;
  while ((pos = body.indexOf(method, pos)) >= 0) {
    const after = pos + mLen;
    if (after < bLen && isWordChar(body.charCodeAt(after))) {
      pos += 1;
      continue;
    }
    let wsEnd = pos;
    while (wsEnd > 0 && isWhitespace(body.charCodeAt(wsEnd - 1))) wsEnd -= 1;
    if (wsEnd < pos) {
      if (
        wsEnd >= 4 &&
        body.charCodeAt(wsEnd - 4) === 102 &&
        body.charCodeAt(wsEnd - 3) === 117 &&
        body.charCodeAt(wsEnd - 2) === 110 &&
        body.charCodeAt(wsEnd - 1) === 99 &&
        (wsEnd === 4 || !isWordChar(body.charCodeAt(wsEnd - 5)))
      ) {
        return true;
      }
      if (
        wsEnd >= 3 &&
        ((body.charCodeAt(wsEnd - 3) === 118 && body.charCodeAt(wsEnd - 2) === 97 && body.charCodeAt(wsEnd - 1) === 114) ||
          (body.charCodeAt(wsEnd - 3) === 108 && body.charCodeAt(wsEnd - 2) === 101 && body.charCodeAt(wsEnd - 1) === 116)) &&
        (wsEnd === 3 || !isWordChar(body.charCodeAt(wsEnd - 4)))
      ) {
        return true;
      }
    }
    pos += 1;
  }
  return false;
}

/** Name of the type whose member an unqualified `method` at `at` is. */
function enclosingType(scopes: TypeScope[], at: number, method: string): string | null {
  let lo = 0;
  let hi = scopes.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (scopes[mid]!.open < at) lo = mid + 1;
    else hi = mid;
  }
  let innermost: string | null = null;
  for (let i = lo - 1; i >= 0; i--) {
    const scope = scopes[i]!;
    if (scope.close <= at) continue;
    if (innermost === null) innermost = scope.name;
    if (declaresMember(scope.body, method)) return scope.name;
  }
  return innermost;
}

const SELECTOR_REFERENCE =
  /^(?:(getter|setter)\s*:\s*)?((?:[A-Za-z_]\w*\s*\.\s*)*)(`?)([A-Za-z_]\w*)\3\s*(\([^()]*\))?(?:\s+as\s+([\s\S]+))?$/;

export function lowerSelectors(source: string): string {
  if (!source.includes('#selector')) return source;
  let typeScopes: TypeScope[] | null = null;
  return replaceCalls(source, /#selector\s*\(/g, (body, at, masked) => {
    const parsed = SELECTOR_REFERENCE.exec(body.trim());
    if (!parsed) return null;
    const [, accessor, path = '', , name = '', labels = '', cast] = parsed;
    const selector = labels ? `${name}${labels}` : name;
    if (accessor === 'setter') {
      return `OpenPeachSelector("set${name[0]!.toUpperCase()}${name.slice(1)}:")`;
    }
    const qualifier = path.replace(/\s/g, '').replace(/\.$/, '');
    const isUnqualified = qualifier === '' || qualifier === 'self' || qualifier === 'Self' || qualifier === 'super';
    const type = isUnqualified ? enclosingType((typeScopes ??= indexTypeScopes(masked)), at, name) : qualifier;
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
  const masked = maskSwift(source);
  const aliases = [...masked.matchAll(/\btypealias\s+(\w+)[^=\n]*=\s*@convention\s*\(\s*block\b/g)].map(
    (match) => match[1]!
  );
  let cast = source;
  let maskedCast = masked;
  if (source.includes('unsafeBitCast')) {
    let result = '';
    let maskedResult = '';
    let copied = 0;
    for (const match of masked.matchAll(/\bunsafeBitCast\s*\(/g)) {
      const open = match.index + match[0].length - 1;
      const close = closingBracket(masked, open);
      if (close < 0 || match.index < copied) continue;
      const body = source.slice(open + 1, close);
      const parts = /^([\s\S]*),\s*to:\s*([\s\S]+?)\s*\.\s*self\s*$/.exec(body);
      if (!parts) continue;
      const [, value = '', type = ''] = parts;
      const isBlock = aliases.includes(type) || /@convention\s*\(\s*block\b/.test(type);
      if (!isBlock) continue;
      const replacement = `(${value.trim().replace(/\s+as\s+AnyObject$/, '')} as Any as! ${type})`;
      result += source.slice(copied, match.index) + replacement;
      maskedResult += masked.slice(copied, match.index) + maskSwift(replacement);
      copied = close + 1;
    }
    if (copied > 0) {
      cast = result + source.slice(copied);
      maskedCast = maskedResult + masked.slice(copied);
    }
  }
  return replaceCalls(cast, /@convention\s*\(/g, (body) => (/^\s*block\b/.test(body) ? '' : null), maskedCast).replace(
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
