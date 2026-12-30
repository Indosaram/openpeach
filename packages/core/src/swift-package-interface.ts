/**
 * Turns the interface that the Swift compiler writes for a package (`-emit-module-interface`) into
 * source that compiles without the package's own code, for packages that can't compile for wasm.
 *
 * Types, cases, stored properties and signatures stay as they are. Nothing behind them is there, so
 * a throwing function throws, an optional is `nil`, and a value that only the package can make traps
 * with a message that names it.
 */

const UNAVAILABLE = 'OpenPeachPackageUnavailable';

/** Value for a result type that says "nothing there", or `null` when only the package can make one. */
function emptyValue(type: string): string | null {
  const plain = type.replace(/^Swift\./, '').trim();
  if (plain === 'Void' || plain === '()') return '()';
  if (/[?]$/.test(plain) && closesAtEnd(plain.slice(0, -1))) return 'nil';
  if (/^\[.*\]$/.test(plain) && closesAtEnd(plain)) return topLevelIndex(plain.slice(1, -1), ':') >= 0 ? '[:]' : '[]';
  if (plain === 'Bool') return 'false';
  if (plain === 'String') return '""';
  if (/^(U?Int(8|16|32|64)?|Float|Double)$/.test(plain)) return '0';
  return null;
}

/** Whether `text` is one type, not the end of a function type such as `(A) -> B`. */
function closesAtEnd(text: string): boolean {
  return topLevelIndex(text, '->') < 0 && !/^(any|some) .* & /.test(text);
}

/** Offset of `needle` in `text` outside every bracket and string, or -1. */
function topLevelIndex(text: string, needle: string, from = 0): number {
  let depth = 0;
  let isString = false;
  for (let at = from; at < text.length; at++) {
    const char = text[at]!;
    if (char === '"' && text[at - 1] !== '\\') isString = !isString;
    if (isString) continue;
    if (depth === 0 && text.startsWith(needle, at)) return at;
    if ('([{<'.includes(char)) depth += 1;
    else if (')]}'.includes(char) || (char === '>' && text[at - 1] !== '-')) depth -= 1;
  }
  return -1;
}

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let from = 0;
  for (let comma = topLevelIndex(text, ','); comma >= 0; comma = topLevelIndex(text, ',', from)) {
    parts.push(text.slice(from, comma));
    from = comma + 1;
  }
  return [...parts, text.slice(from)].filter((part) => part.trim() !== '');
}

/** `return`, `throw` or trap that stands in for a body with this result and these effects. */
function missingBody(effects: string, result: string, what: string): string {
  if (/\bthrows\b(?!\s*\()/.test(effects)) return `throw ${UNAVAILABLE}()`;
  const value = emptyValue(result);
  if (value === '()') return '';
  return value === null ? `${UNAVAILABLE}.trap("${what}")` : `return ${value}`;
}

/** Default values are written the way the source has them, which can take several lines. */
function joinSignatures(lines: string[]): string[] {
  const joined: string[] = [];
  let open = 0;
  for (const line of lines) {
    if (open > 0) joined.push(`${joined.pop()} ${line.trim().replace(/^\/\/.*/, '')}`);
    else joined.push(line);
    const code = line.replace(/^\s*\/\/.*/, '').replace(/"(?:[^"\\]|\\.)*"/g, '');
    open += code.split('(').length - code.split(')').length;
  }
  return joined;
}

interface Container {
  kind: 'protocol' | 'enum' | 'struct' | 'class' | 'actor' | 'extension' | 'other';
  hasRawType: boolean;
  /** Stored instance properties: name, type and whether they already have a value. */
  stored: Array<{ name: string; type: string; isOptionalVar: boolean }>;
  hasInit: boolean;
}

const MODIFIERS = '(?:(?:@[\\w.]+(?:\\([^)]*\\))?|[a-z]+(?:\\([a-z]+\\))?)\\s+)*';
const TYPE_LINE = new RegExp(`^${MODIFIERS}(protocol|enum|struct|class|actor|extension)\\s+([^\\s:<{]+)(.*)\\{\\s*(\\})?$`);
const FUNCTION_LINE = new RegExp(`^${MODIFIERS}(func|init[?!]?|subscript)\\b`);
const PROPERTY_LINE = new RegExp(`^(${MODIFIERS})(let|var)\\s+(\\w+|\`\\w+\`)\\s*:\\s*(.+)$`);
/** Written by the compiler for conformances, which it writes again for the generated source. */
const SYNTHESIZED =
  /\bfunc (==|hash|encode) ?[(<]|\bvar (hashValue|allCases|rawValue)\s*:|\binit(\(from decoder:|\?\(rawValue:)|\btypealias (RawValue|AllCases)\b/;

export interface PackageInterfaceSource {
  source: string;
  imports: string[];
}

export function generatePackageFromInterface(
  interfaceText: string,
  moduleName: string,
  options: { reason: string; canImport: (module: string) => boolean }
): PackageInterfaceSource {
  const lines = joinSignatures(interfaceText.split('\n')).map((line) =>
    line
      .replace(/([.]?)\b(\w+)::/g, (_, dot: string, module: string) =>
        dot || !/^(Swift|_Concurrency)$/.test(module) ? dot : `${module}.`
      )
      .replace(/@(?:objc(?:\([^)]*\))?|_(?!Concurrency)\w+(?:\([^)]*\))?|usableFromInline|inlinable|frozen)\s+/g, '')
  );
  const imports: string[] = [];
  const output: string[] = [];
  const containers: Container[] = [];
  const top = (): Container | undefined => containers.at(-1);

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const text = line.trim();
    const indent = line.slice(0, line.length - line.trimStart().length);
    if (text === '' || text.startsWith('//')) continue;
    const imported = /^(?:@\w+\s+|public\s+)*import\s+(?:(?:struct|class|enum|protocol|func|var|let|typealias)\s+)?(\w+)/.exec(text);
    if (imported) {
      const module = imported[1]!;
      if (module !== 'Swift' && !module.startsWith('_') && options.canImport(module)) {
        imports.push(module);
        output.push(text);
      }
      continue;
    }

    const type = TYPE_LINE.exec(text);
    if (type) {
      output.push(line);
      if (type[2] === undefined || type[4]) continue;
      const [, kind, , rest = ''] = type;
      containers.push({
        kind: kind as Container['kind'],
        hasRawType: kind === 'enum' && /^\s*:\s*Swift\.(String|U?Int\d*|Character|Float|Double)\b/.test(rest),
        stored: [],
        hasInit: false,
      });
      continue;
    }
    if (text === '}') {
      const ended = containers.pop();
      if (ended && (ended.kind === 'class' || ended.kind === 'actor') && ended.stored.length > 0 && !ended.hasInit) {
        output.push(`${indent}  private init() { ${UNAVAILABLE}.trap("init") }`);
      }
      output.push(line);
      continue;
    }
    if (top()?.kind === 'other' || top()?.kind === 'protocol') {
      if (text.endsWith('{')) containers.push({ kind: 'other', hasRawType: false, stored: [], hasInit: false });
      output.push(line);
      continue;
    }

    /** Lines of the `{ ... }` that this line opens. */
    let block: string[] | null = null;
    if (text.endsWith('{')) {
      block = [];
      for (let depth = 1; depth > 0; ) {
        const inner = lines[++index]!;
        depth += /\{\s*$/.test(inner) ? 1 : inner.trim() === '}' ? -1 : 0;
        if (depth > 0) block.push(inner.trim());
      }
    }
    const container = top();
    const isValueType = container?.kind === 'enum' || container?.kind === 'struct' || container?.kind === 'extension';
    if (/\bdeinit\b/.test(text) || /\bvar unownedExecutor\b/.test(text)) continue;
    if (isValueType && SYNTHESIZED.test(text) && (container.kind !== 'struct' || !/rawValue|RawValue/i.test(text))) continue;

    if (FUNCTION_LINE.test(text)) {
      const signature = block ? text.slice(0, -1).trim() : text;
      // The compiler marks delegating initializers of actors, where Swift doesn't allow the word.
      const head = container?.kind === 'actor' ? signature.replace(/\bconvenience\s+/, '') : signature;
      output.push(`${indent}${head} {${functionBody(head, block, container)}}`);
      if (/\binit\b/.test(head) && container) container.hasInit = true;
      continue;
    }
    const property = PROPERTY_LINE.exec(block ? text.slice(0, -1).trim() : text);
    if (property) {
      const [, modifiers = '', keyword, name = '', declared = ''] = property;
      const equals = topLevelIndex(declared, ' = ');
      const type = (equals < 0 ? declared : declared.slice(0, equals)).trim();
      const isShared = !container || container.kind === 'extension' || /\b(static|class)\b/.test(modifiers);
      if (block) {
        output.push(`${indent}${modifiers}var ${name}: ${type} { ${accessors(block, type, name)} }`);
      } else if (isShared && equals < 0) {
        const plain = modifiers.replace(/\bnonisolated\(unsafe\)\s+/, '');
        output.push(`${indent}${plain}var ${name}: ${type} { ${missingBody('', type, name)} }`);
      } else {
        output.push(line);
        if (equals < 0) container?.stored.push({ name, type, isOptionalVar: keyword === 'var' && /[?]$/.test(type) });
      }
      continue;
    }
    output.push(line);
    if (block) output.push(...block, `${indent}}`);
  }

  const reason = JSON.stringify(`${moduleName} isn't available: ${options.reason}`);
  output.push(
    `private struct ${UNAVAILABLE}: Swift.Error, Swift.CustomStringConvertible {`,
    `  var description: Swift.String { ${reason} }`,
    `  static func trap(_ member: Swift.String) -> Swift.Never { Swift.fatalError("\\(member): \\(Self())") }`,
    '}',
    ''
  );
  return { source: output.join('\n'), imports };
}

function accessors(block: string[], type: string, name: string): string {
  return block
    .filter((line) => /\b(get|set|_read|_modify)\b/.test(line))
    .map((line) => {
      if (/\bset\b/.test(line)) return 'set {}';
      return `${line} { ${missingBody(line, type, name)} }`;
    })
    .join(' ');
}

function functionBody(head: string, block: string[] | null, container: Container | undefined): string {
  const open = head.search(/\(/);
  let close = open;
  for (let depth = 0; close < head.length; close++) {
    if (head[close] === '(') depth += 1;
    else if (head[close] === ')' && --depth === 0) break;
  }
  const after = head.slice(close + 1);
  const name = /\b(?:func\s+(\S+?)[(<]|(init|subscript))/.exec(head)?.slice(1).find(Boolean) ?? '';
  const arrow = topLevelIndex(after, '->');
  const effects = arrow < 0 ? after : after.slice(0, arrow);
  const where = topLevelIndex(after, ' where ');
  const result = arrow < 0 ? 'Void' : after.slice(arrow + 2, where < arrow ? undefined : where).trim();
  if (name === 'subscript') return ` ${accessors(block ?? ['get'], result, name)} `;
  if (name !== 'init') return ` ${missingBody(effects, result, name)} `;
  if (/\bthrows\b(?!\s*\()/.test(effects)) return ` ${missingBody(effects, 'Void', name)} `;
  if (/\binit\?/.test(head)) return ' return nil ';

  const parameters = new Map(
    splitTopLevel(head.slice(open + 1, close)).map((parameter) => {
      const colon = topLevelIndex(parameter, ':');
      const equals = topLevelIndex(parameter, ' = ');
      const type = parameter.slice(colon + 1, equals < 0 ? undefined : equals).replace(/@\w+\s+/g, '').trim();
      return [parameter.slice(0, colon).trim().split(/\s+/).at(-1)!, type] as const;
    })
  );
  const trap = ` ${UNAVAILABLE}.trap("init") `;
  if (!container || container.kind === 'extension' || /\bconvenience\b/.test(head)) return trap;
  const assignments: string[] = [];
  for (const { name: property, type, isOptionalVar } of container.stored) {
    const given = parameters.get(property);
    const isGiven = given !== undefined && given.replace(/\?$/, '') === type.replace(/^@\w+\s+/, '').replace(/\?$/, '');
    const value = isGiven && (given === type || !given.endsWith('?') || type.endsWith('?')) ? property : emptyValue(type);
    if (value === null) return trap;
    if (!(isOptionalVar && value === 'nil')) assignments.push(`self.${property} = ${value}`);
  }
  return ` ${assignments.join('; ')} `;
}
