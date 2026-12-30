/**
 * Zero-Recompile SwiftUI Literal Hot-Patching & Structural `@State` / Navigation
 * State Preservation Store.
 *
 * 1. `computeSwiftLiteralPatch(beforeSwift, afterSwift)`:
 *    Token-by-token Swift lexer (comments, multiline strings, raw strings, string
 *    interpolation `\(...)`, numbers, bools) that detects when ONLY plain
 *    (non-interpolated) string, numeric, or boolean literals inside a SwiftUI
 *    `var body: some View` changed.
 * 2. `applyLiteralPatchToScene(sceneTree, changes)`:
 *    Instantaneously (<1ms, zero recompile) patches matching live SceneTree
 *    nodes while preserving 100% of app state.
 * 3. `SwiftStatePreservationStore`:
 *    Captures and deterministically restores `@State` values, navigation stacks,
 *    active tabs, and presented sheet IDs keyed by structural view-tree paths
 *    across `swiftwasm_reload`.
 */

import crypto from 'node:crypto';

// ---------------------------------------------------------------------------
// 1. Swift Lexer & Literal Hot-Patch Diffing
// ---------------------------------------------------------------------------

export type SwiftLiteralKind = 'string' | 'number' | 'bool';

export interface SwiftLiteralChange {
  kind: SwiftLiteralKind;
  before: string | number | boolean;
  after: string | number | boolean;
  line: number;
  column: number;
  /** Optional SwiftUI context hint (e.g. 'Text', 'padding', 'fontSize', 'disabled', 'Toggle'). */
  contextHint?: string;
}

export type SwiftLiteralPatchResult =
  | {
      eligible: true;
      changes: SwiftLiteralChange[];
    }
  | {
      eligible: false;
      reason: string;
    };

type SwiftTokenKind =
  | 'string'
  | 'interpolated-string'
  | 'number'
  | 'bool'
  | 'ident'
  | 'punct'
  | 'operator';

interface SwiftToken {
  kind: SwiftTokenKind;
  raw: string;
  value?: string | number | boolean;
  line: number;
  column: number;
}

const VALUE_PRECEDING_PUNCT = new Set(['(', '[', '{', ',', ':', '=', ';', '?']);
const VALUE_PRECEDING_KEYWORDS = new Set(['return', 'case', 'in', 'where', 'if', 'while', 'guard']);
const CONTROL_FLOW_KEYWORDS = new Set(['if', 'while', 'guard', 'case', 'repeat', 'switch']);

function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function decodeSwiftEscapes(
  raw: string,
  hashCount: number,
): { ok: true; value: string } | { ok: false; reason: string } {
  const escPrefix = '\\' + '#'.repeat(hashCount);
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.startsWith(escPrefix, i)) {
      const nextIdx = i + escPrefix.length;
      if (nextIdx >= raw.length) {
        out += raw[i]!;
        continue;
      }
      const esc = raw[nextIdx]!;
      switch (esc) {
        case 'n':
          out += '\n';
          i = nextIdx;
          break;
        case 'r':
          out += '\r';
          i = nextIdx;
          break;
        case 't':
          out += '\t';
          i = nextIdx;
          break;
        case '0':
          out += '\0';
          i = nextIdx;
          break;
        case '\\':
          out += '\\';
          i = nextIdx;
          break;
        case '"':
          out += '"';
          i = nextIdx;
          break;
        case "'":
          out += "'";
          i = nextIdx;
          break;
        case 'u': {
          const braceMatch = /^\{([0-9a-fA-F]+)\}/.exec(raw.slice(nextIdx + 1));
          if (braceMatch) {
            const cp = Number.parseInt(braceMatch[1]!, 16);
            if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
              return {
                ok: false,
                reason: `Invalid Unicode scalar escape \\u{${braceMatch[1]}}`,
              };
            }
            out += String.fromCodePoint(cp);
            i = nextIdx + braceMatch[0].length;
          } else {
            out += esc;
            i = nextIdx;
          }
          break;
        }
        default:
          out += esc;
          i = nextIdx;
          break;
      }
    } else {
      out += raw[i]!;
    }
  }
  return { ok: true, value: out };
}

function stripMultilineSwiftStringIndentation(body: string): string {
  const normalized = body.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length === 0) return '';
  // Leading newline right after opening """ is ignored by Swift
  if (lines[0] === '') lines.shift();
  if (lines.length === 0) return '';
  // Last line holds the indentation before closing """
  const closingIndent = lines.pop() ?? '';
  const stripped = lines.map((line) => {
    if (closingIndent.length > 0 && line.startsWith(closingIndent)) {
      return line.slice(closingIndent.length);
    }
    return line;
  });
  return stripped.join('\n');
}

function parseSwiftNumericLiteral(raw: string): number {
  const cleaned = raw.replace(/_/g, '');
  const sign = cleaned.startsWith('-') ? -1 : 1;
  const unsigned = cleaned.startsWith('-') ? cleaned.slice(1) : cleaned;
  if (unsigned.startsWith('0x') || unsigned.startsWith('0X')) {
    return sign * Number.parseInt(unsigned.slice(2), 16);
  }
  if (unsigned.startsWith('0b') || unsigned.startsWith('0B')) {
    return sign * Number.parseInt(unsigned.slice(2), 2);
  }
  if (unsigned.startsWith('0o') || unsigned.startsWith('0O')) {
    return sign * Number.parseInt(unsigned.slice(2), 8);
  }
  return sign * Number(unsigned);
}

function tokenizeSwiftSource(source: string): { ok: true; tokens: SwiftToken[] } | { ok: false; reason: string } {
  const tokens: SwiftToken[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const len = source.length;

  const advance = (count = 1): void => {
    for (let k = 0; k < count && i < len; k += 1) {
      if (source[i] === '\n') {
        line += 1;
        col = 1;
      } else {
        col += 1;
      }
      i += 1;
    }
  };

  const canPrecedeUnaryMinus = (): boolean => {
    if (tokens.length === 0) return true;
    const prev = tokens[tokens.length - 1]!;
    if (prev.kind === 'operator') return true;
    if (prev.kind === 'punct' && VALUE_PRECEDING_PUNCT.has(prev.raw)) return true;
    if (prev.kind === 'ident' && VALUE_PRECEDING_KEYWORDS.has(prev.raw)) return true;
    return false;
  };

  const scanString = (hashCount: number): { ok: true; token: SwiftToken } | { ok: false; reason: string } => {
    const startLine = line;
    const startCol = col;
    const startIdx = i;

    advance(hashCount); // consume leading '#'s
    const isMultiline = source.startsWith('"""', i);
    advance(isMultiline ? 3 : 1);

    const contentStart = i;
    const closeDelim = (isMultiline ? '"""' : '"') + '#'.repeat(hashCount);
    const interpPrefix = '\\' + '#'.repeat(hashCount) + '(';
    const escapePrefix = '\\' + '#'.repeat(hashCount);
    let hasInterpolation = false;

    while (i < len) {
      if (source.startsWith(closeDelim, i)) {
        const contentEnd = i;
        advance(closeDelim.length);
        const raw = source.slice(startIdx, i);
        if (hasInterpolation) {
          return {
            ok: true,
            token: {
              kind: 'interpolated-string',
              raw,
              line: startLine,
              column: startCol,
            },
          };
        }
        const rawBody = source.slice(contentStart, contentEnd);
        const normalizedBody = isMultiline ? stripMultilineSwiftStringIndentation(rawBody) : rawBody;
        const decoded = decodeSwiftEscapes(normalizedBody, hashCount);
        if (!decoded.ok) {
          return { ok: false, reason: `${decoded.reason} at line ${startLine}` };
        }
        return {
          ok: true,
          token: {
            kind: 'string',
            raw,
            value: decoded.value,
            line: startLine,
            column: startCol,
          },
        };
      }

      if (source.startsWith(interpPrefix, i)) {
        hasInterpolation = true;
        advance(interpPrefix.length);
        let parenDepth = 1;
        while (i < len && parenDepth > 0) {
          const ch = source[i]!;
          // Single-line comment inside interpolation
          if (ch === '/' && source[i + 1] === '/') {
            while (i < len && source[i] !== '\n') advance(1);
            continue;
          }
          // Nested block comment inside interpolation
          if (ch === '/' && source[i + 1] === '*') {
            const commentStartLine = line;
            advance(2);
            let depth = 1;
            while (i < len && depth > 0) {
              if (source[i] === '/' && source[i + 1] === '*') {
                depth += 1;
                advance(2);
              } else if (source[i] === '*' && source[i + 1] === '/') {
                depth -= 1;
                advance(2);
              } else {
                advance(1);
              }
            }
            if (depth !== 0) {
              return { ok: false, reason: `Unterminated block comment in interpolation at line ${commentStartLine}` };
            }
            continue;
          }
          // Nested raw string #"..."# inside interpolation
          if (ch === '#') {
            let nestedHashes = 0;
            while (i + nestedHashes < len && source[i + nestedHashes] === '#') {
              nestedHashes += 1;
            }
            if (source[i + nestedHashes] === '"') {
              const nested = scanString(nestedHashes);
              if (!nested.ok) return nested;
              continue;
            }
            advance(nestedHashes);
            continue;
          }
          if (ch === '"') {
            // Nested standard/multiline string inside interpolation
            const nested = scanString(0);
            if (!nested.ok) return nested;
            continue;
          }
          if (ch === '(') {
            parenDepth += 1;
            advance(1);
          } else if (ch === ')') {
            parenDepth -= 1;
            advance(1);
          } else {
            advance(1);
          }
        }
        if (parenDepth !== 0) {
          return { ok: false, reason: `Unterminated string interpolation at line ${startLine}` };
        }
        continue;
      }

      if (source.startsWith(escapePrefix, i) && i + escapePrefix.length < len) {
        advance(escapePrefix.length + 1);
        continue;
      }

      if (!isMultiline && source[i] === '\n') {
        return { ok: false, reason: `Unterminated string literal at line ${startLine}` };
      }

      advance(1);
    }

    return { ok: false, reason: `Unterminated string literal at line ${startLine}` };
  };

  while (i < len) {
    const ch = source[i]!;

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance(1);
      continue;
    }

    // Single-line comment
    if (ch === '/' && source[i + 1] === '/') {
      while (i < len && source[i] !== '\n') advance(1);
      continue;
    }

    // Nested block comment /* ... /* ... */ ... */
    if (ch === '/' && source[i + 1] === '*') {
      const commentStartLine = line;
      advance(2);
      let depth = 1;
      while (i < len && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth += 1;
          advance(2);
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth -= 1;
          advance(2);
        } else {
          advance(1);
        }
      }
      if (depth !== 0) {
        return { ok: false, reason: `Unterminated block comment at line ${commentStartLine}` };
      }
      continue;
    }

    // Raw string #"..."# or standard string "..." / """..."""
    if (ch === '"') {
      const res = scanString(0);
      if (!res.ok) return res;
      tokens.push(res.token);
      continue;
    }
    if (ch === '#') {
      let hashCount = 0;
      while (i + hashCount < len && source[i + hashCount] === '#') {
        hashCount += 1;
      }
      if (source[i + hashCount] === '"') {
        const res = scanString(hashCount);
        if (!res.ok) return res;
        tokens.push(res.token);
        continue;
      }
      // Compiler directive like #if, #Preview, etc.
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      advance(hashCount);
      while (i < len && isIdentPart(source[i]!)) advance(1);
      tokens.push({
        kind: 'ident',
        raw: source.slice(startIdx, i),
        line: startLine,
        column: startCol,
      });
      continue;
    }

    // Numeric literal (including unary minus in value position)
    const isSignedNumber =
      ch === '-' &&
      i + 1 < len &&
      isDigit(source[i + 1]!) &&
      canPrecedeUnaryMinus();

    if (isDigit(ch) || isSignedNumber) {
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      if (isSignedNumber) advance(1);

      if (source[i] === '0' && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
        advance(2);
        while (i < len && /[0-9a-fA-F_]/.test(source[i]!)) advance(1);
      } else if (source[i] === '0' && (source[i + 1] === 'b' || source[i + 1] === 'B')) {
        advance(2);
        while (i < len && /[01_]/.test(source[i]!)) advance(1);
      } else if (source[i] === '0' && (source[i + 1] === 'o' || source[i + 1] === 'O')) {
        advance(2);
        while (i < len && /[0-7_]/.test(source[i]!)) advance(1);
      } else {
        while (i < len && /[0-9_]/.test(source[i]!)) advance(1);
        if (source[i] === '.' && i + 1 < len && isDigit(source[i + 1]!)) {
          advance(1);
          while (i < len && /[0-9_]/.test(source[i]!)) advance(1);
        }
        if ((source[i] === 'e' || source[i] === 'E') && i + 1 < len) {
          let expLook = i + 1;
          if (source[expLook] === '+' || source[expLook] === '-') expLook += 1;
          if (expLook < len && isDigit(source[expLook]!)) {
            advance(expLook - i);
            while (i < len && /[0-9_]/.test(source[i]!)) advance(1);
          }
        }
      }

      const raw = source.slice(startIdx, i);
      tokens.push({
        kind: 'number',
        raw,
        value: parseSwiftNumericLiteral(raw),
        line: startLine,
        column: startCol,
      });
      continue;
    }

    // Backtick-escaped identifier
    if (ch === '`') {
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      advance(1);
      while (i < len && source[i] !== '`' && source[i] !== '\n') advance(1);
      if (source[i] === '`') advance(1);
      tokens.push({
        kind: 'ident',
        raw: source.slice(startIdx, i),
        line: startLine,
        column: startCol,
      });
      continue;
    }

    // Identifiers, keywords, booleans, attributes (@State, @MainActor)
    if (isIdentStart(ch) || (ch === '@' && i + 1 < len && isIdentStart(source[i + 1]!))) {
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      advance(1);
      while (i < len && isIdentPart(source[i]!)) advance(1);
      const raw = source.slice(startIdx, i);
      if (raw === 'true' || raw === 'false') {
        tokens.push({
          kind: 'bool',
          raw,
          value: raw === 'true',
          line: startLine,
          column: startCol,
        });
      } else {
        tokens.push({
          kind: 'ident',
          raw,
          line: startLine,
          column: startCol,
        });
      }
      continue;
    }

    // Multi-char operators & arrows
    const twoChar = source.slice(i, i + 2);
    const threeChar = source.slice(i, i + 3);
    if (threeChar === '...' || threeChar === '..<' || threeChar === '===' || threeChar === '!==') {
      tokens.push({ kind: 'operator', raw: threeChar, line, column: col });
      advance(3);
      continue;
    }
    if (
      twoChar === '->' ||
      twoChar === '==' ||
      twoChar === '!=' ||
      twoChar === '<=' ||
      twoChar === '>=' ||
      twoChar === '&&' ||
      twoChar === '||' ||
      twoChar === '??' ||
      twoChar === '+=' ||
      twoChar === '-=' ||
      twoChar === '*=' ||
      twoChar === '/='
    ) {
      tokens.push({ kind: 'operator', raw: twoChar, line, column: col });
      advance(2);
      continue;
    }

    // Single-char punctuation vs operator
    if ('(){}[].,:;?'.includes(ch)) {
      tokens.push({ kind: 'punct', raw: ch, line, column: col });
      advance(1);
      continue;
    }

    tokens.push({ kind: 'operator', raw: ch, line, column: col });
    advance(1);
  }

  return { ok: true, tokens };
}

interface TokenRange {
  start: number;
  end: number;
}

/**
 * Finds token index ranges `[openBraceIdx, closeBraceIdx]` for every SwiftUI
 * `var body: some View { ... }` (also allowing `SwiftUI.View` or `some SwiftUI.View`).
 */
function findSwiftUIBodyRanges(tokens: readonly SwiftToken[]): TokenRange[] {
  const ranges: TokenRange[] = [];

  for (let i = 0; i + 4 < tokens.length; i += 1) {
    if (tokens[i]!.kind !== 'ident' || tokens[i]!.raw !== 'var') continue;
    if (tokens[i + 1]!.kind !== 'ident' || tokens[i + 1]!.raw !== 'body') continue;
    if (tokens[i + 2]!.raw !== ':') continue;

    let cursor = i + 3;
    if (tokens[cursor]?.kind === 'ident' && (tokens[cursor]!.raw === 'some' || tokens[cursor]!.raw === 'any')) {
      cursor += 1;
    }
    // Accept `View` or `SwiftUI.View`
    if (
      tokens[cursor]?.kind === 'ident' &&
      tokens[cursor]!.raw === 'SwiftUI' &&
      tokens[cursor + 1]?.raw === '.' &&
      tokens[cursor + 2]?.kind === 'ident' &&
      tokens[cursor + 2]!.raw === 'View'
    ) {
      cursor += 3;
    } else if (tokens[cursor]?.kind === 'ident' && tokens[cursor]!.raw === 'View') {
      cursor += 1;
    } else {
      continue;
    }

    if (tokens[cursor]?.raw !== '{') continue;

    const openIdx = cursor;
    let depth = 0;
    let closeIdx = -1;
    for (let j = openIdx; j < tokens.length; j += 1) {
      if (tokens[j]!.raw === '{') depth += 1;
      else if (tokens[j]!.raw === '}') {
        depth -= 1;
        if (depth === 0) {
          closeIdx = j;
          break;
        }
      }
    }
    if (closeIdx !== -1) {
      ranges.push({ start: openIdx, end: closeIdx });
    }
  }

  return ranges;
}

function findEnclosingBodyRange(idx: number, ranges: readonly TokenRange[]): TokenRange | null {
  for (const r of ranges) {
    if (idx > r.start && idx < r.end) return r;
  }
  return null;
}

const IMPERATIVE_CLOSURE_CALLEES = new Set([
  'onAppear',
  'onDisappear',
  'onTapGesture',
  'onLongPressGesture',
  'task',
  'onChange',
  'onReceive',
  'onSubmit',
  'refreshable',
  'withAnimation',
  'async',
  'asyncAfter',
  'dispatch',
  'sink',
  'map',
  'filter',
  'forEach',
]);

const IMPERATIVE_CLOSURE_LABELS = new Set([
  'action',
  'perform',
  'completion',
  'onDismiss',
  'onEditingChanged',
  'onCommit',
  'onInsert',
  'onDelete',
  'onMove',
]);

const UNSAFE_LITERAL_CALL_NAMES = new Set([
  'ForEach',
  'Range',
  'ClosedRange',
  'stride',
  'onTapGesture',
  'onLongPressGesture',
  'onChange',
  'onReceive',
  'task',
  'assert',
  'precondition',
  'fatalError',
  'print',
  'debugPrint',
  'NSLog',
]);

function normalizeSwiftIntegerBigInt(raw: string): bigint | null {
  const cleaned = raw.replace(/_/g, '');
  const negative = cleaned.startsWith('-');
  const unsigned = negative ? cleaned.slice(1) : cleaned;
  let parsed: bigint;
  if (/^0[xX][0-9a-fA-F]+$/.test(unsigned)) {
    parsed = BigInt(unsigned);
  } else if (/^0[bB][01]+$/.test(unsigned)) {
    parsed = BigInt(unsigned);
  } else if (/^0[oO][0-7]+$/.test(unsigned)) {
    parsed = BigInt(unsigned);
  } else if (/^[0-9]+$/.test(unsigned)) {
    parsed = BigInt(unsigned);
  } else {
    return null;
  }
  return negative ? -parsed : parsed;
}

/**
 * Validates that the literal at `targetIdx` inside `bodyRange` sits directly in a safe
 * SwiftUI view constructor or view modifier argument position — rejecting control-flow
 * conditions (`if`/`guard`/`while`/`switch`/`case`), `ForEach`/range expressions,
 * imperative action/event closures, and local `let`/`var` assignments.
 */
function checkSafeSwiftUILiteralContext(
  tokens: readonly SwiftToken[],
  bodyRange: TokenRange,
  targetIdx: number,
): { safe: true } | { safe: false; reason: string } {
  interface ParenFrame {
    calleeName: string | null;
    hasActionLabel: boolean;
  }
  interface BraceFrame {
    isImperative: boolean;
    inControlFlowHeader: string | null;
    inLocalBinding: boolean;
    parenStack: ParenFrame[];
    lastClosedCall: { calleeName: string | null; hasActionLabel: boolean; closeIdx: number } | null;
  }

  const frameStack: BraceFrame[] = [
    {
      isImperative: false,
      inControlFlowHeader: null,
      inLocalBinding: false,
      parenStack: [],
      lastClosedCall: null,
    },
  ];

  const currentFrame = (): BraceFrame => frameStack[frameStack.length - 1]!;

  for (let k = bodyRange.start + 1; k < targetIdx; k += 1) {
    const tok = tokens[k]!;
    const prevTok = tokens[k - 1];
    const frame = currentFrame();

    // End single-statement local `let`/`var` binding at newline (when not continuing an expression)
    if (
      frame.inLocalBinding &&
      frame.parenStack.length === 0 &&
      prevTok &&
      tok.line > prevTok.line &&
      prevTok.kind !== 'operator' &&
      prevTok.raw !== ',' &&
      prevTok.raw !== ':' &&
      prevTok.raw !== '.' &&
      prevTok.raw !== '('
    ) {
      frame.inLocalBinding = false;
    }

    if (tok.raw === ';' && frame.parenStack.length === 0) {
      frame.inLocalBinding = false;
      continue;
    }

    if (tok.raw === '(') {
      const calleeName = prevTok && prevTok.kind === 'ident' ? prevTok.raw : null;
      frame.parenStack.push({ calleeName, hasActionLabel: false });
      continue;
    }

    if (tok.raw === ')') {
      const popped = frame.parenStack.pop();
      if (popped) {
        frame.lastClosedCall = {
          calleeName: popped.calleeName,
          hasActionLabel: popped.hasActionLabel,
          closeIdx: k,
        };
      }
      continue;
    }

    // Track `action:` labeled arguments inside a call (e.g. `Button(action: { ... }) { Text(...) }`)
    if (
      tok.kind === 'ident' &&
      tok.raw === 'action' &&
      tokens[k + 1]?.raw === ':' &&
      frame.parenStack.length > 0
    ) {
      frame.parenStack[frame.parenStack.length - 1]!.hasActionLabel = true;
    }

    if (tok.raw === '{') {
      let isImperative = frame.isImperative;
      if (frame.inControlFlowHeader === 'guard') {
        isImperative = true;
      }
      if (frame.inControlFlowHeader !== null && frame.inControlFlowHeader !== 'case') {
        frame.inControlFlowHeader = null;
      }

      // Labeled imperative closure like `action: { ... }` or `perform: { ... }`
      if (
        prevTok?.raw === ':' &&
        k >= 2 &&
        tokens[k - 2]!.kind === 'ident' &&
        IMPERATIVE_CLOSURE_LABELS.has(tokens[k - 2]!.raw)
      ) {
        isImperative = true;
      } else if (frame.lastClosedCall && frame.lastClosedCall.closeIdx === k - 1) {
        // Trailing closure after `callee(...) {`
        const callee = frame.lastClosedCall.calleeName;
        if (callee && IMPERATIVE_CLOSURE_CALLEES.has(callee)) {
          isImperative = true;
        } else if (callee === 'Button' && !frame.lastClosedCall.hasActionLabel) {
          isImperative = true;
        }
      } else if (prevTok && prevTok.kind === 'ident') {
        // Bare trailing closure after `callee {`
        if (prevTok.raw === 'Button' || IMPERATIVE_CLOSURE_CALLEES.has(prevTok.raw)) {
          isImperative = true;
        }
      }

      frameStack.push({
        isImperative,
        inControlFlowHeader: null,
        inLocalBinding: false,
        parenStack: [],
        lastClosedCall: null,
      });
      continue;
    }

    if (tok.raw === '}') {
      if (frameStack.length > 1) {
        frameStack.pop();
      }
      continue;
    }

    if (frame.parenStack.length === 0) {
      if (tok.kind === 'ident' && (tok.raw === 'if' || tok.raw === 'guard' || tok.raw === 'while' || tok.raw === 'switch')) {
        frame.inControlFlowHeader = tok.raw;
        continue;
      }
      if (tok.kind === 'ident' && tok.raw === 'case') {
        frame.inControlFlowHeader = 'case';
        continue;
      }
      if (tok.raw === ':' && frame.inControlFlowHeader === 'case') {
        frame.inControlFlowHeader = null;
        continue;
      }
      if (tok.kind === 'ident' && (tok.raw === 'let' || tok.raw === 'var') && frame.inControlFlowHeader === null) {
        frame.inLocalBinding = true;
        continue;
      }
    }
  }

  const targetTok = tokens[targetIdx]!;
  const frame = currentFrame();

  // Handle newline right before targetIdx clearing a previous `let`/`var` line
  const prev = targetIdx > 0 ? tokens[targetIdx - 1] : undefined;
  const next = targetIdx + 1 < tokens.length ? tokens[targetIdx + 1] : undefined;
  let inLocalBinding = frame.inLocalBinding;
  if (
    inLocalBinding &&
    frame.parenStack.length === 0 &&
    prev &&
    targetTok.line > prev.line &&
    prev.kind !== 'operator' &&
    prev.raw !== ',' &&
    prev.raw !== ':' &&
    prev.raw !== '.' &&
    prev.raw !== '('
  ) {
    inLocalBinding = false;
  }

  if (frameStack.some((f) => f.isImperative)) {
    return {
      safe: false,
      reason: `Literal change inside imperative action/event closure at line ${targetTok.line}:${targetTok.column} requires SwiftWasm rebuild.`,
    };
  }
  if (frame.inControlFlowHeader !== null) {
    return {
      safe: false,
      reason: `Control-flow condition literal change (${frame.inControlFlowHeader}) at line ${targetTok.line}:${targetTok.column} requires SwiftWasm rebuild.`,
    };
  }
  if (inLocalBinding) {
    return {
      safe: false,
      reason: `Local let/var assignment literal change at line ${targetTok.line}:${targetTok.column} requires SwiftWasm rebuild.`,
    };
  }
  if (prev && prev.kind === 'ident' && CONTROL_FLOW_KEYWORDS.has(prev.raw)) {
    return {
      safe: false,
      reason: `Control-flow literal change after "${prev.raw}" at line ${targetTok.line}:${targetTok.column} requires SwiftWasm rebuild.`,
    };
  }
  if (prev?.kind === 'operator' || next?.kind === 'operator') {
    return {
      safe: false,
      reason: `Expression/operator literal change at line ${targetTok.line}:${targetTok.column} requires SwiftWasm rebuild.`,
    };
  }
  if (frame.parenStack.length === 0) {
    return {
      safe: false,
      reason: `Literal change outside a UI view constructor or modifier argument at line ${targetTok.line}:${targetTok.column} requires SwiftWasm rebuild.`,
    };
  }
  for (const pf of frame.parenStack) {
    if (!pf.calleeName || UNSAFE_LITERAL_CALL_NAMES.has(pf.calleeName)) {
      return {
        safe: false,
        reason: `Literal change inside unsafe call "${pf.calleeName ?? '<expr>'}" at line ${targetTok.line}:${targetTok.column} requires SwiftWasm rebuild.`,
      };
    }
  }
  // Ensure the literal is a direct call argument: preceded by `(`, `,`, or a real labeled arg `ident:`,
  // and followed by `,` or `)`.
  const isValidBefore =
    prev?.raw === '(' ||
    prev?.raw === ',' ||
    (prev?.raw === ':' &&
      targetIdx >= 3 &&
      tokens[targetIdx - 2]!.kind === 'ident' &&
      (tokens[targetIdx - 3]!.raw === '(' || tokens[targetIdx - 3]!.raw === ','));
  const isValidAfter = next?.raw === ')' || next?.raw === ',';
  if (!isValidBefore || !isValidAfter) {
    return {
      safe: false,
      reason: `Literal change in non-direct expression argument at line ${targetTok.line}:${targetTok.column} requires SwiftWasm rebuild.`,
    };
  }

  return { safe: true };
}

function inferLiteralContextHint(tokens: readonly SwiftToken[], idx: number): string | undefined {
  // Check labeled argument like `size: 18` or `cornerRadius: 12` or `isOn: true`
  if (idx >= 2 && tokens[idx - 1]!.raw === ':' && tokens[idx - 2]!.kind === 'ident') {
    return tokens[idx - 2]!.raw;
  }
  // Walk back to enclosing call name like `Text("Hi")`, `.padding(16)`, `.disabled(true)`
  let parenDepth = 0;
  for (let j = idx - 1; j >= 0 && j >= idx - 12; j -= 1) {
    const raw = tokens[j]!.raw;
    if (raw === ')') {
      parenDepth += 1;
    } else if (raw === '(') {
      if (parenDepth === 0) {
        if (j > 0 && tokens[j - 1]!.kind === 'ident') {
          return tokens[j - 1]!.raw;
        }
        break;
      }
      parenDepth -= 1;
    }
  }
  return undefined;
}

/**
 * Compares `beforeSwift` and `afterSwift` token-by-token to determine if ONLY
 * plain (non-interpolated) string, numeric, or boolean literals inside a SwiftUI
 * `var body: some View` changed.
 */
export function computeSwiftLiteralPatch(
  beforeSwift: string,
  afterSwift: string,
): SwiftLiteralPatchResult {
  const beforeLex = tokenizeSwiftSource(beforeSwift);
  if (!beforeLex.ok) {
    return { eligible: false, reason: `Before source lexing failed: ${beforeLex.reason}` };
  }
  const afterLex = tokenizeSwiftSource(afterSwift);
  if (!afterLex.ok) {
    return { eligible: false, reason: `After source lexing failed: ${afterLex.reason}` };
  }

  const beforeTokens = beforeLex.tokens;
  const afterTokens = afterLex.tokens;

  if (beforeTokens.length !== afterTokens.length) {
    return {
      eligible: false,
      reason: `Structural change detected (token count changed from ${beforeTokens.length} to ${afterTokens.length}).`,
    };
  }

  const bodyRanges = findSwiftUIBodyRanges(beforeTokens);
  const changes: SwiftLiteralChange[] = [];

  for (let i = 0; i < beforeTokens.length; i += 1) {
    const b = beforeTokens[i]!;
    const a = afterTokens[i]!;

    if (b.kind === a.kind && b.raw === a.raw) {
      continue;
    }

    if (b.kind === 'interpolated-string' || a.kind === 'interpolated-string') {
      return {
        eligible: false,
        reason: `Interpolated string change at line ${a.line}:${a.column} requires SwiftWasm rebuild.`,
      };
    }

    const isPlainLiteral =
      (b.kind === 'string' || b.kind === 'number' || b.kind === 'bool') &&
      b.kind === a.kind;

    if (!isPlainLiteral) {
      return {
        eligible: false,
        reason: `Non-literal or type-changing edit at line ${a.line}:${a.column} ("${b.raw}" -> "${a.raw}").`,
      };
    }

    const enclosingBody = findEnclosingBodyRange(i, bodyRanges);
    if (!enclosingBody) {
      return {
        eligible: false,
        reason: `Literal change at line ${a.line}:${a.column} is outside SwiftUI \`var body: some View\`.`,
      };
    }

    const ctxCheck = checkSafeSwiftUILiteralContext(beforeTokens, enclosingBody, i);
    if (!ctxCheck.safe) {
      return {
        eligible: false,
        reason: ctxCheck.reason,
      };
    }

    // Skip if decoded literal values are identical (e.g. `1000` vs `1_000` or multiline formatting),
    // comparing raw normalized integer values accurately when exceeding Number.MAX_SAFE_INTEGER.
    if (b.kind === 'number') {
      const bInt = normalizeSwiftIntegerBigInt(b.raw);
      const aInt = normalizeSwiftIntegerBigInt(a.raw);
      if (bInt !== null && aInt !== null) {
        if (bInt === aInt) {
          continue;
        }
        const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
        if (bInt > maxSafe || bInt < -maxSafe || aInt > maxSafe || aInt < -maxSafe) {
          return {
            eligible: false,
            reason: `Integer literal change at line ${a.line}:${a.column} exceeds JS safe integer precision and requires SwiftWasm rebuild.`,
          };
        }
      } else if (b.value === a.value) {
        continue;
      }
    } else if (b.value === a.value) {
      continue;
    }

    changes.push({
      kind: b.kind as SwiftLiteralKind,
      before: b.value!,
      after: a.value!,
      line: a.line,
      column: a.column,
      contextHint: inferLiteralContextHint(afterTokens, i),
    });
  }

  return {
    eligible: true,
    changes,
  };
}

// ---------------------------------------------------------------------------
// 2. Live SceneTree Literal Patching (<1ms, zero recompile)
// ---------------------------------------------------------------------------

export interface ApplyLiteralPatchResult<T> {
  applied: boolean;
  fallbackRequired: boolean;
  reason?: string;
  scene: T;
  patchedNodeCount: number;
  appliedChanges: SwiftLiteralChange[];
  unappliedChanges: SwiftLiteralChange[];
  durationMs: number;
}

const NUMERIC_STYLE_HINT_MAP: Record<string, string[]> = {
  size: ['fontSize'],
  fontSize: ['fontSize'],
  padding: ['padding', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight'],
  spacing: ['gap'],
  cornerRadius: ['borderRadius'],
  radius: ['borderRadius', 'shadowRadius'],
  opacity: ['opacity'],
  width: ['width'],
  height: ['height'],
  lineWidth: ['borderWidth'],
};

const NUMERIC_VALUE_HINTS = new Set(['value', 'ProgressView', 'Slider', 'Stepper']);

const STRING_CONTEXT_HINT_MAP: Record<string, { fields: string[]; propFields?: string[]; checkTextRuns?: boolean; preferredNodeTypes?: string[] }> = {
  Text: { fields: ['text'], propFields: ['text'], checkTextRuns: true, preferredNodeTypes: ['Text'] },
  Button: { fields: ['text', 'title', 'label'], propFields: ['text', 'title', 'label'], preferredNodeTypes: ['Button'] },
  Label: { fields: ['label', 'title', 'text'], propFields: ['label', 'title', 'text'], preferredNodeTypes: ['Label'] },
  Toggle: { fields: ['label', 'title', 'text'], propFields: ['label', 'title', 'text'], preferredNodeTypes: ['Toggle'] },
  TextField: { fields: ['placeholder', 'label'], propFields: ['placeholder', 'label'], preferredNodeTypes: ['TextField'] },
  SecureField: { fields: ['placeholder', 'label'], propFields: ['placeholder', 'label'], preferredNodeTypes: ['SecureField'] },
  placeholder: { fields: ['placeholder'], propFields: ['placeholder'] },
  prompt: { fields: ['placeholder'], propFields: ['placeholder'] },
  navigationTitle: { fields: ['navigationTitle'], propFields: ['navigationTitle'] },
  accessibilityLabel: { fields: ['accessibilityLabel'], propFields: ['accessibilityLabel'] },
  title: { fields: ['title', 'text'], propFields: ['title', 'text'] },
  label: { fields: ['label', 'text'], propFields: ['label', 'text'] },
  systemImage: { fields: ['systemImage', 'systemName', 'icon'], propFields: ['systemImage', 'systemName', 'icon'] },
  systemName: { fields: ['systemName', 'systemImage', 'icon'], propFields: ['systemName', 'systemImage', 'icon'] },
};

function deepCloneSceneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Uint8Array) return new Uint8Array(value) as unknown as T;
  if (Array.isArray(value)) {
    return value.map((item) => deepCloneSceneValue(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = typeof v === 'function' ? v : deepCloneSceneValue(v);
  }
  return out as T;
}

interface FieldMutation {
  node: Record<string, unknown>;
  fieldId: string;
  apply: () => void;
}

interface NodeMatchPlan {
  node: Record<string, unknown>;
  mutations: FieldMutation[];
  typeMatchesHint: boolean;
}

function collectNodeMatchesForChange(
  node: Record<string, unknown>,
  change: SwiftLiteralChange,
): NodeMatchPlan | null {
  const mutations: FieldMutation[] = [];
  const style = node.style as Record<string, unknown> | undefined;
  const props = node.props as Record<string, unknown> | undefined;
  let typeMatchesHint = false;

  if (change.kind === 'string') {
    const beforeStr = String(change.before);
    const afterStr = String(change.after);
    const hint = change.contextHint;

    if (hint) {
      const mapping = STRING_CONTEXT_HINT_MAP[hint];
      if (mapping) {
        if (mapping.preferredNodeTypes && typeof node.type === 'string') {
          typeMatchesHint = mapping.preferredNodeTypes.includes(node.type);
        }
        for (const field of mapping.fields) {
          if (node[field] === beforeStr) {
            mutations.push({
              node,
              fieldId: field,
              apply: () => {
                node[field] = afterStr;
              },
            });
          }
        }
        if (mapping.checkTextRuns && style && Array.isArray(style.textRuns)) {
          const runs = style.textRuns as Array<Record<string, unknown>>;
          for (let rIdx = 0; rIdx < runs.length; rIdx += 1) {
            const run = runs[rIdx];
            if (run && run.text === beforeStr) {
              mutations.push({
                node,
                fieldId: `style.textRuns[${rIdx}].text`,
                apply: () => {
                  run.text = afterStr;
                },
              });
            }
          }
        }
        if (props && mapping.propFields) {
          for (const field of mapping.propFields) {
            if (props[field] === beforeStr) {
              mutations.push({
                node,
                fieldId: `props.${field}`,
                apply: () => {
                  props[field] = afterStr;
                },
              });
            }
          }
        }
      } else {
        // Strict unknown string contextHint: only match an exact named property
        if (node[hint] === beforeStr) {
          mutations.push({
            node,
            fieldId: hint,
            apply: () => {
              node[hint] = afterStr;
            },
          });
        }
        if (props && props[hint] === beforeStr) {
          mutations.push({
            node,
            fieldId: `props.${hint}`,
            apply: () => {
              props[hint] = afterStr;
            },
          });
        }
      }
    } else {
      for (const field of ['text', 'placeholder', 'navigationTitle', 'accessibilityLabel', 'title', 'label']) {
        if (node[field] === beforeStr) {
          mutations.push({
            node,
            fieldId: field,
            apply: () => {
              node[field] = afterStr;
            },
          });
        }
      }
      if (style && Array.isArray(style.textRuns)) {
        const runs = style.textRuns as Array<Record<string, unknown>>;
        for (let rIdx = 0; rIdx < runs.length; rIdx += 1) {
          const run = runs[rIdx];
          if (run && run.text === beforeStr) {
            mutations.push({
              node,
              fieldId: `style.textRuns[${rIdx}].text`,
              apply: () => {
                run.text = afterStr;
              },
            });
          }
        }
      }
      if (props) {
        for (const field of ['text', 'title', 'label', 'placeholder']) {
          if (props[field] === beforeStr) {
            mutations.push({
              node,
              fieldId: `props.${field}`,
              apply: () => {
                props[field] = afterStr;
              },
            });
          }
        }
      }
    }
  } else if (change.kind === 'number') {
    const beforeNum = Number(change.before);
    const afterNum = Number(change.after);
    const hint = change.contextHint;

    if (hint && NUMERIC_STYLE_HINT_MAP[hint]) {
      // Style hint: strictly mutate mapped style keys only — NEVER touch node.value
      if (style) {
        for (const styleKey of NUMERIC_STYLE_HINT_MAP[hint]!) {
          if (typeof style[styleKey] === 'number' && style[styleKey] === beforeNum) {
            mutations.push({
              node,
              fieldId: `style.${styleKey}`,
              apply: () => {
                style[styleKey] = afterNum;
              },
            });
          }
        }
      }
    } else if (hint && NUMERIC_VALUE_HINTS.has(hint)) {
      if (typeof node.value === 'number' && node.value === beforeNum) {
        mutations.push({
          node,
          fieldId: 'value',
          apply: () => {
            node.value = afterNum;
          },
        });
      }
      if (props && typeof props.value === 'number' && props.value === beforeNum) {
        mutations.push({
          node,
          fieldId: 'props.value',
          apply: () => {
            props.value = afterNum;
          },
        });
      }
    } else if (hint) {
      // Unknown numeric hint: strictly match exact hinted key if present, never mutate unrelated style keys
      if (typeof node[hint] === 'number' && node[hint] === beforeNum) {
        mutations.push({
          node,
          fieldId: hint,
          apply: () => {
            node[hint] = afterNum;
          },
        });
      }
      if (style && typeof style[hint] === 'number' && style[hint] === beforeNum) {
        mutations.push({
          node,
          fieldId: `style.${hint}`,
          apply: () => {
            style[hint] = afterNum;
          },
        });
      }
      if (props && typeof props[hint] === 'number' && props[hint] === beforeNum) {
        mutations.push({
          node,
          fieldId: `props.${hint}`,
          apply: () => {
            props[hint] = afterNum;
          },
        });
      }
    } else {
      if (typeof node.value === 'number' && node.value === beforeNum) {
        mutations.push({
          node,
          fieldId: 'value',
          apply: () => {
            node.value = afterNum;
          },
        });
      }
      if (props && typeof props.value === 'number' && props.value === beforeNum) {
        mutations.push({
          node,
          fieldId: 'props.value',
          apply: () => {
            props.value = afterNum;
          },
        });
      }
    }
  } else if (change.kind === 'bool') {
    const beforeBool = Boolean(change.before);
    const afterBool = Boolean(change.after);
    const hint = change.contextHint;

    if (hint === 'disabled') {
      if (node.disabled === beforeBool) {
        mutations.push({
          node,
          fieldId: 'disabled',
          apply: () => {
            node.disabled = afterBool;
          },
        });
      }
    } else if (hint === 'isOn' || hint === 'Toggle') {
      if (node.isOn === beforeBool) {
        mutations.push({
          node,
          fieldId: 'isOn',
          apply: () => {
            node.isOn = afterBool;
          },
        });
      }
    } else if (hint === 'hidden') {
      if (style && style.hidden === beforeBool) {
        mutations.push({
          node,
          fieldId: 'style.hidden',
          apply: () => {
            style.hidden = afterBool;
          },
        });
      }
    } else if (hint) {
      if (typeof node[hint] === 'boolean' && node[hint] === beforeBool) {
        mutations.push({
          node,
          fieldId: hint,
          apply: () => {
            node[hint] = afterBool;
          },
        });
      }
      if (style && typeof style[hint] === 'boolean' && style[hint] === beforeBool) {
        mutations.push({
          node,
          fieldId: `style.${hint}`,
          apply: () => {
            style[hint] = afterBool;
          },
        });
      }
    } else {
      if (typeof node.isOn === 'boolean' && node.isOn === beforeBool) {
        mutations.push({
          node,
          fieldId: 'isOn',
          apply: () => {
            node.isOn = afterBool;
          },
        });
      }
      if (typeof node.disabled === 'boolean' && node.disabled === beforeBool) {
        mutations.push({
          node,
          fieldId: 'disabled',
          apply: () => {
            node.disabled = afterBool;
          },
        });
      }
    }
  }

  if (mutations.length === 0) return null;
  return { node, mutations, typeMatchesHint };
}

/**
 * Applies literal hot-patch changes directly to a live SceneTree (`SceneNodeInput`,
 * `SwiftUISceneNode`, or `{ root: SwiftUISceneNode }` payload) in <1ms without
 * recompiling SwiftWasm, returning a new patched tree while preserving app state.
 * Requires unambiguous target matching; if any change matches 0 or multiple ambiguous
 * nodes, returns `{ applied: false, fallbackRequired: true }` without mutating the scene.
 */
export function applyLiteralPatchToScene<T extends Record<string, unknown>>(
  sceneTree: T,
  changes: readonly SwiftLiteralChange[],
): ApplyLiteralPatchResult<T> {
  const startedAt = performance.now();

  if (changes.length === 0) {
    return {
      applied: true,
      fallbackRequired: false,
      scene: deepCloneSceneValue(sceneTree),
      patchedNodeCount: 0,
      appliedChanges: [],
      unappliedChanges: [],
      durationMs: performance.now() - startedAt,
    };
  }

  const readRootNode: Record<string, unknown> =
    sceneTree && typeof sceneTree === 'object' && sceneTree.root && typeof sceneTree.root === 'object'
      ? (sceneTree.root as Record<string, unknown>)
      : sceneTree;

  const readNodes: Record<string, unknown>[] = [];
  const collectNodes = (node: unknown, out: Record<string, unknown>[]): void => {
    if (!node || typeof node !== 'object') return;
    const rec = node as Record<string, unknown>;
    out.push(rec);
    if (Array.isArray(rec.children)) {
      for (let i = 0; i < rec.children.length; i++) {
        collectNodes(rec.children[i], out);
      }
    }
  };
  collectNodes(readRootNode, readNodes);

  // Validate all changes against the read-only scene snapshot BEFORE deep-cloning,
  // tracking claimed (node, field) pairs so swapped/chained edits never double-mutate
  // and rejected/ambiguous patches pay zero cloning cost.
  const plannedTargets: Array<{ nodeIndex: number; change: SwiftLiteralChange; claimedIds: Set<string> }> = [];
  const claimedFields = new WeakMap<object, Set<string>>();

  const isClaimed = (node: object, fieldId: string): boolean =>
    claimedFields.get(node)?.has(fieldId) ?? false;

  const claimField = (node: object, fieldId: string): void => {
    let set = claimedFields.get(node);
    if (!set) {
      set = new Set<string>();
      claimedFields.set(node, set);
    }
    set.add(fieldId);
  };

  for (const change of changes) {
    let matches: Array<{ nodeIndex: number; plan: NodeMatchPlan }> = [];
    for (let idx = 0; idx < readNodes.length; idx++) {
      const node = readNodes[idx]!;
      const plan = collectNodeMatchesForChange(node, change);
      if (!plan) continue;
      const unclaimedMutations = plan.mutations.filter((m) => !isClaimed(m.node, m.fieldId));
      if (unclaimedMutations.length === 0) continue;
      const textRunHits = unclaimedMutations.filter((m) => m.fieldId.startsWith('style.textRuns['));
      if (textRunHits.length > 1) {
        return {
          applied: false,
          fallbackRequired: true,
          reason: `Ambiguous literal patch for ${change.kind} "${String(change.before)}" matched multiple text runs on one node.`,
          scene: sceneTree,
          patchedNodeCount: 0,
          appliedChanges: [],
          unappliedChanges: [...changes],
          durationMs: performance.now() - startedAt,
        };
      }
      matches.push({ nodeIndex: idx, plan: { ...plan, mutations: unclaimedMutations } });
    }

    if (matches.length > 1) {
      const typedMatches = matches.filter((m) => m.plan.typeMatchesHint);
      if (typedMatches.length === 1) {
        matches = typedMatches;
      }
    }

    if (matches.length !== 1) {
      const reason =
        matches.length === 0
          ? `Literal patch target not found for ${change.kind} "${String(change.before)}" (hint=${change.contextHint ?? 'none'}).`
          : `Ambiguous literal patch target for ${change.kind} "${String(change.before)}" matched ${matches.length} nodes (hint=${change.contextHint ?? 'none'}).`;
      return {
        applied: false,
        fallbackRequired: true,
        reason,
        scene: sceneTree,
        patchedNodeCount: 0,
        appliedChanges: [],
        unappliedChanges: [...changes],
        durationMs: performance.now() - startedAt,
      };
    }

    const chosen = matches[0]!;
    const claimedIds = new Set<string>();
    for (const mut of chosen.plan.mutations) {
      claimField(mut.node, mut.fieldId);
      claimedIds.add(mut.fieldId);
    }
    plannedTargets.push({ nodeIndex: chosen.nodeIndex, change, claimedIds });
  }

  // All changes validated unambiguously — clone once and apply planned mutations atomically.
  const cloned = deepCloneSceneValue(sceneTree);
  const clonedRootNode: Record<string, unknown> =
    cloned && typeof cloned === 'object' && cloned.root && typeof cloned.root === 'object'
      ? (cloned.root as Record<string, unknown>)
      : cloned;
  const clonedNodes: Record<string, unknown>[] = [];
  collectNodes(clonedRootNode, clonedNodes);

  // Build mutation closures on the pre-patch cloned tree BEFORE executing any of them,
  // so chained swaps ("A" -> "B", "B" -> "A") read pre-patch values identically.
  const clonedMutations: NodeMatchPlan['mutations'] = [];
  for (const target of plannedTargets) {
    const clonedNode = clonedNodes[target.nodeIndex]!;
    const plan = collectNodeMatchesForChange(clonedNode, target.change);
    if (!plan) continue;
    for (const mut of plan.mutations) {
      if (target.claimedIds.has(mut.fieldId)) {
        clonedMutations.push(mut);
      }
    }
  }

  const patchedNodes = new Set<object>();
  for (const mut of clonedMutations) {
    mut.apply();
    patchedNodes.add(mut.node);
  }

  return {
    applied: true,
    fallbackRequired: false,
    scene: cloned,
    patchedNodeCount: patchedNodes.size,
    appliedChanges: [...changes],
    unappliedChanges: [],
    durationMs: performance.now() - startedAt,
  };
}

// ---------------------------------------------------------------------------
// 3. Structural View-Tree @State & Navigation State Preservation Store
// ---------------------------------------------------------------------------

export interface SwiftViewNodeStateSnapshot {
  /** Structural view path, e.g. `Root/TabView[0]/NavigationStack[0]/CounterView[0]`. */
  path: string;
  /** `@State` storage values keyed by property name or slot index. */
  state: Record<string, unknown>;
  /** NavigationStack route history (serializable route identifiers / payloads). */
  navigationStack?: unknown[];
  /** Active TabView selection index or tag. */
  activeTabIndex?: number | string;
  /** Currently presented sheet / fullScreenCover / popover identifiers. */
  presentedSheetIds?: string[];
  /** Optional scroll offset preservation. */
  scrollOffset?: { x: number; y: number };
}

export interface SwiftStateRestorePayload {
  version: 1;
  generation: number;
  entries: SwiftViewNodeStateSnapshot[];
  matchedPaths: string[];
  droppedPaths: string[];
  checksum: string;
}

export interface SwiftStateApplyResult {
  restoredPaths: string[];
  skippedPaths: string[];
  stateByPath: Record<string, SwiftViewNodeStateSnapshot>;
}

function canonicalizeForJson(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => canonicalizeForJson(item));
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort((a, b) => a.localeCompare(b))) {
    const val = (value as Record<string, unknown>)[key];
    if (val !== undefined) {
      sorted[key] = canonicalizeForJson(val);
    }
  }
  return sorted;
}

function cloneJsonValue<T>(value: T): T {
  if (value === undefined) return undefined as T;
  const serialized = JSON.stringify(value);
  if (serialized === undefined) return undefined as T;
  return JSON.parse(serialized) as T;
}

/**
 * Captures live SwiftUI view state snapshots keyed by structural view-tree paths
 * (`Root/TabView[0]/NavigationStack[0]/CounterView[0]`) and produces deterministic
 * restore payloads for `swiftwasm_reload`.
 */
export class SwiftStatePreservationStore {
  private readonly nodes = new Map<string, SwiftViewNodeStateSnapshot>();
  private generation = 0;

  captureNode(path: string, partial: Omit<SwiftViewNodeStateSnapshot, 'path'>): SwiftViewNodeStateSnapshot {
    const existing = this.nodes.get(path);
    const merged: SwiftViewNodeStateSnapshot = {
      path,
      state: {
        ...(existing ? cloneJsonValue(existing.state) : {}),
        ...cloneJsonValue(partial.state ?? {}),
      },
    };

    const nav = partial.navigationStack ?? existing?.navigationStack;
    if (nav !== undefined) merged.navigationStack = cloneJsonValue(nav);

    const tab = partial.activeTabIndex ?? existing?.activeTabIndex;
    if (tab !== undefined) merged.activeTabIndex = tab;

    const sheets = partial.presentedSheetIds ?? existing?.presentedSheetIds;
    if (sheets !== undefined) merged.presentedSheetIds = [...sheets];

    const scroll = partial.scrollOffset ?? existing?.scrollOffset;
    if (scroll !== undefined) merged.scrollOffset = { x: scroll.x, y: scroll.y };

    this.nodes.set(path, merged);
    this.generation += 1;
    return cloneJsonValue(merged);
  }

  captureStateValue(path: string, key: string, value: unknown): void {
    const existing = this.nodes.get(path) ?? { path, state: {} };
    if (value === undefined) {
      delete existing.state[key];
    } else {
      const cloned = cloneJsonValue(value);
      if (cloned === undefined) {
        delete existing.state[key];
      } else {
        existing.state[key] = cloned;
      }
    }
    this.nodes.set(path, existing);
    this.generation += 1;
  }

  captureNavigationStack(path: string, routes: readonly unknown[]): void {
    this.captureNode(path, { state: {}, navigationStack: [...routes] });
  }

  captureActiveTab(path: string, tabIndex: number | string): void {
    this.captureNode(path, { state: {}, activeTabIndex: tabIndex });
  }

  capturePresentedSheets(path: string, sheetIds: readonly string[]): void {
    this.captureNode(path, { state: {}, presentedSheetIds: [...sheetIds] });
  }

  getNode(path: string): SwiftViewNodeStateSnapshot | null {
    const found = this.nodes.get(path);
    return found ? cloneJsonValue(found) : null;
  }

  getAllPaths(): string[] {
    return Array.from(this.nodes.keys()).sort((a, b) => a.localeCompare(b));
  }

  getGeneration(): number {
    return this.generation;
  }

  removeNode(path: string): boolean {
    const deleted = this.nodes.delete(path);
    if (deleted) this.generation += 1;
    return deleted;
  }

  clear(): void {
    this.nodes.clear();
    this.generation += 1;
  }

  /**
   * Builds a deterministic restore payload for `swiftwasm_reload`.
   * When `nextStructuralPaths` is supplied, only matching structural positions are
   * included in `entries` / `matchedPaths`, and removed paths are recorded in `droppedPaths`.
   */
  buildRestorePayload(nextStructuralPaths?: readonly string[]): SwiftStateRestorePayload {
    const allowedSet = nextStructuralPaths ? new Set(nextStructuralPaths) : null;
    const sortedPaths = this.getAllPaths();

    const entries: SwiftViewNodeStateSnapshot[] = [];
    const matchedPaths: string[] = [];
    const droppedPaths: string[] = [];

    for (const p of sortedPaths) {
      if (allowedSet && !allowedSet.has(p)) {
        droppedPaths.push(p);
        continue;
      }
      const snapshot = this.nodes.get(p)!;
      entries.push(canonicalizeForJson(cloneJsonValue(snapshot)) as SwiftViewNodeStateSnapshot);
      matchedPaths.push(p);
    }

    const canonicalJson = JSON.stringify(entries);
    const checksum = crypto.createHash('sha256').update(canonicalJson).digest('hex');

    return {
      version: 1,
      generation: this.generation,
      entries,
      matchedPaths,
      droppedPaths,
      checksum,
    };
  }

  /**
   * Applies a previously captured restore payload after `swiftwasm_reload`,
   * restoring only nodes whose structural path matches `availablePaths` (when supplied).
   */
  applyRestorePayload(
    payload: SwiftStateRestorePayload,
    availablePaths?: readonly string[],
  ): SwiftStateApplyResult {
    const availableSet = availablePaths ? new Set(availablePaths) : null;
    const restoredPaths: string[] = [];
    const skippedPaths: string[] = [];
    const stateByPath: Record<string, SwiftViewNodeStateSnapshot> = {};

    for (const entry of payload.entries) {
      if (availableSet && !availableSet.has(entry.path)) {
        skippedPaths.push(entry.path);
        continue;
      }
      const cloned = cloneJsonValue(entry);
      this.nodes.set(entry.path, cloned);
      stateByPath[entry.path] = cloneJsonValue(cloned);
      restoredPaths.push(entry.path);
    }

    this.generation += 1;
    return {
      restoredPaths: restoredPaths.sort((a, b) => a.localeCompare(b)),
      skippedPaths: skippedPaths.sort((a, b) => a.localeCompare(b)),
      stateByPath,
    };
  }

  serialize(): string {
    const payload = this.buildRestorePayload();
    return JSON.stringify(payload);
  }

  static deserialize(json: string): SwiftStatePreservationStore {
    const parsed = JSON.parse(json) as SwiftStateRestorePayload;
    const store = new SwiftStatePreservationStore();
    if (parsed && Array.isArray(parsed.entries)) {
      store.applyRestorePayload(parsed);
    }
    return store;
  }
}
