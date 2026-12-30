/**
 * Derives a `CModuleInterface` from C headers.
 *
 * clang parses the headers for wasm32 and prints its syntax tree; this file only decides what each
 * parameter means. C has no way to say how long a buffer is or who owns a pointer, so the rules
 * below follow how C APIs spell those things, and a function that leaves it open is reported as
 * unsupported instead of being guessed at.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  C_SCALAR_WASM_SIZE,
  WASM_POINTER_SIZE,
  type CCallback,
  type CFunction,
  type CModuleInterface,
  type CRecord,
  type CResult,
  type CScalar,
  type CValue,
} from './c-module-interface.ts';

interface ClangLocation {
  file?: string;
  /** In bytes. Missing when the location is inside a macro. */
  offset?: number;
  tokLen?: number;
  expansionLoc?: ClangLocation;
  spellingLoc?: ClangLocation;
}

interface ClangNode {
  id?: string;
  kind?: string;
  name?: string;
  loc?: ClangLocation;
  range?: { begin?: ClangLocation; end?: ClangLocation };
  type?: { qualType: string };
  /** The type an enum is declared with, as in `enum Kind : uint8_t`. */
  fixedUnderlyingType?: { qualType: string; desugaredQualType?: string };
  storageClass?: string;
  tagUsed?: string;
  completeDefinition?: boolean;
  isBitfield?: boolean;
  variadic?: boolean;
  ownedTagDecl?: { id: string };
  decl?: { id: string };
  inner?: ClangNode[];
}

type CType =
  | { tag: 'void' }
  | { tag: 'scalar'; scalar: CScalar }
  | { tag: 'record'; name: string; node: ClangNode | null }
  | { tag: 'function'; result: CType; params: CType[] }
  | { tag: 'pointer'; to: CType; isConst: boolean }
  | { tag: 'other'; spelling: string };

/** One parameter or field, with the C spelling the generated host program declares it with. */
interface Slot {
  /** For messages. */
  name: string;
  /** Its name in the header, unless the header leaves it out. */
  identifier: string | null;
  spelling: string;
  type: CType;
  /** Set when it's declared as an array: its length, or the parameter that has it. */
  declaredLength?: { length: number } | { countIndex: number };
}

/** What the generated host program needs beyond the interface: the C spellings. */
export interface CHostSpellings {
  functions: Array<{ name: string; params: string[]; result: string } | null>;
  callbacks: Array<{ params: string[]; result: string }>;
  /** Spelling of each record type and the names of its fields. */
  records: Array<{ type: string; fields: string[] }>;
}

export interface CHeaderInterface {
  module: CModuleInterface;
  spellings: CHostSpellings;
}

class Unsupported extends Error {}

/** clang's own spelling of the builtin types, as they are on wasm32. */
const BUILTIN_SCALARS: Readonly<Record<string, CScalar>> = {
  _Bool: 'bool',
  bool: 'bool',
  char: 'char',
  'signed char': 'i8',
  'unsigned char': 'u8',
  short: 'i16',
  'unsigned short': 'u16',
  int: 'i32',
  'unsigned int': 'u32',
  long: 'long',
  'unsigned long': 'ulong',
  'long long': 'i64',
  'unsigned long long': 'u64',
  float: 'f32',
  double: 'f64',
};

/** Names of a count by themselves. */
const COUNT_NAME_RE = /^(?:(?:n|num)(?:_.*|[A-Z].*)?|[Cc]ount|[Ll]en(?:gth)?|[Ss]ize|[Cc]ap(?:acity)?)$/;
/** Endings of a count's name after what it counts. */
const COUNT_SUFFIX_RE = /_?(?:count|len|length|size|capacity|cap)$/i;
/** Name of the typedef in `arrayLengthProbe` that has the length of an array parameter. */
const LENGTH_PROBE_PREFIX = 'openpeach_length_';
const QUALIFIER_RE = /\b(?:_Nonnull|_Nullable|_Null_unspecified|__restrict|restrict|volatile)\b/g;

/**
 * C to append to the headers so that clang works out how long their array parameters are, or an
 * empty string if no parameter needs it. clang's tree has `uint8_t key[KEY_BYTES]` as a plain
 * pointer, but lengths of ordinary types are in it.
 */
export function arrayLengthProbe(
  astJson: string,
  headerDirs: readonly string[],
  fileContents?: Map<string, Buffer>
): string {
  const { lengthExpressions } = new HeaderReader(
    JSON.parse(astJson) as ClangNode,
    headerDirs,
    () => true,
    fileContents
  );
  return lengthExpressions
    .map((expression, index) => `typedef char ${LENGTH_PROBE_PREFIX}${index}[(${expression})];\n`)
    .join('');
}

/**
 * @param astJson Output of `clang -fsyntax-only -Xclang -ast-dump=json` for wasm32.
 * @param headerDirs Functions declared elsewhere, such as in the sysroot, are left out.
 * @param isDefined Whether the library has the function; a header may declare more than it has.
 */
export function parseCHeaderInterface(
  astJson: string,
  headerDirs: readonly string[],
  isDefined: (name: string) => boolean = () => true,
  fileContents?: Map<string, Buffer>
): CHeaderInterface {
  const root = JSON.parse(astJson) as ClangNode;
  return new HeaderReader(root, headerDirs, isDefined, fileContents).read();
}

class HeaderReader {
  private readonly nodesById = new Map<string, ClangNode>();
  private readonly tags = new Map<string, ClangNode>();
  private readonly typedefs = new Map<string, ClangNode>();
  private readonly functions: ClangNode[] = [];
  private readonly recordIndexes = new Map<ClangNode, number>();
  private readonly recordFailures = new Map<ClangNode, string>();
  private readonly callbackIndexes = new Map<string, number>();
  private readonly parsedTypes = new Map<string, CType>();
  private readonly parsedTypeFailures = new Map<string, string>();
  private readonly fileContents: Map<string, Buffer>;
  private readonly module: CModuleInterface = { functions: [], callbacks: [], records: [] };
  private readonly spellings: CHostSpellings = { functions: [], callbacks: [], records: [] };
  /** What stands between the brackets of each parameter declared as an array. */
  private readonly brackets = new Map<ClangNode, string>();
  /** Those that aren't the name of another parameter. */
  readonly lengthExpressions: string[] = [];
  /** clang prints a location's file only when it differs from the one printed before it. */
  private currentFile = '';

  constructor(
    root: ClangNode,
    headerDirs: readonly string[],
    private readonly isDefined: (name: string) => boolean,
    fileContents?: Map<string, Buffer>
  ) {
    this.fileContents = fileContents ?? new Map();
    const inHeaderDirsCache = new Map<string, boolean>();
    const isInHeaderDirs = (file: string): boolean => {
      let inside = inHeaderDirsCache.get(file);
      if (inside === undefined) {
        inside = headerDirs.some((dir) => !path.relative(dir, file).startsWith('..'));
        inHeaderDirsCache.set(file, inside);
      }
      return inside;
    };
    for (const node of root.inner ?? []) {
      this.enter(node.loc);
      const declaredIn = this.currentFile;
      this.visitRest(node);
      if (node.id) this.nodesById.set(node.id, node);
      if (node.kind === 'TypedefDecl' && node.name) this.typedefs.set(node.name, node);
      if ((node.kind === 'RecordDecl' || node.kind === 'EnumDecl') && node.name) {
        const known = this.tags.get(node.name);
        if (!known?.completeDefinition) this.tags.set(node.name, node);
      }
      if (node.kind === 'FunctionDecl' && isInHeaderDirs(declaredIn)) {
        this.functions.push(node);
        this.readBrackets(node, declaredIn);
      }
    }
  }

  private readBrackets(fn: ClangNode, file: string): void {
    const params = (fn.inner ?? []).filter((child) => child.kind === 'ParmVarDecl');
    const names = new Set(params.map((param) => param.name));
    let source: Buffer | undefined;
    for (const param of params) {
      const begin = param.range?.begin?.offset;
      const end = param.range?.end;
      if (begin === undefined || end?.offset === undefined) continue;
      if (source === undefined) {
        source = this.fileContents.get(file);
        if (source === undefined) {
          source = fs.readFileSync(file);
          this.fileContents.set(file, source);
        }
      }
      const declaration = source.toString('utf8', begin, end.offset + (end.tokLen ?? 0));
      const inside = /\[\s*(?:(?:static|const|restrict|volatile)\s+)*([^[\]]+?)\s*\]$/.exec(declaration)?.[1];
      if (!inside) continue;
      this.brackets.set(param, inside);
      const usesParameter = (inside.match(/\w+/g) ?? []).some((word) => names.has(word));
      if (!usesParameter && !this.lengthExpressions.includes(inside)) this.lengthExpressions.push(inside);
    }
  }

  private enter(location: ClangLocation | undefined): void {
    if (!location) return;
    this.enter(location.spellingLoc);
    this.enter(location.expansionLoc);
    if (location.file) this.currentFile = location.file;
  }

  private visitRest(node: ClangNode): void {
    this.enter(node.range?.begin);
    this.enter(node.range?.end);
    for (const child of node.inner ?? []) {
      this.enter(child.loc);
      this.visitRest(child);
    }
  }

  read(): CHeaderInterface {
    const seen = new Set<string>();
    for (const node of this.functions) {
      const name = node.name ?? '';
      const hasBody = node.inner?.some((child) => child.kind === 'CompoundStmt') ?? false;
      if (hasBody || node.storageClass === 'static' || seen.has(name) || !this.isDefined(name)) continue;
      seen.add(name);
      try {
        const { fn, spelling } = this.readFunction(name, node);
        this.module.functions.push(fn);
        this.spellings.functions.push(spelling);
      } catch (error) {
        if (!(error instanceof Unsupported)) throw error;
        this.module.functions.push({ name, unsupported: error.message });
        this.spellings.functions.push(null);
      }
    }
    return { module: this.module, spellings: this.spellings };
  }

  private readFunction(
    name: string,
    node: ClangNode
  ): { fn: CFunction; spelling: CHostSpellings['functions'][number] } {
    if (node.variadic) throw new Unsupported('takes a variable number of arguments');
    const type = this.parseType(node.type?.qualType ?? '');
    if (type.tag !== 'function') throw new Unsupported(`has an unreadable type "${node.type?.qualType}"`);
    const nodes = (node.inner ?? []).filter((child) => child.kind === 'ParmVarDecl');
    const slots = nodes.map((child, index): Slot => ({
      ...this.slot(child.name ?? `parameter ${index + 1}`, child),
      declaredLength: this.declaredLength(child, nodes),
    }));
    const hasCallback = slots.some((slot) => isCallback(slot.type));
    const params = slots.map((_, index) => this.classify(slots, index, hasCallback));
    if (params.filter((value) => value.kind === 'context').length > 1) {
      throw new Unsupported('takes a callback and more than one "void *", and any of them may be its context');
    }
    return {
      fn: {
        name,
        params,
        result: this.classifyResult(type.result),
      },
      spelling: {
        name,
        params: slots.map((slot) => slot.spelling),
        result: resultSpelling(node.type?.qualType ?? ''),
      },
    };
  }

  private slot(name: string, node: ClangNode): Slot {
    const spelling = node.type?.qualType ?? '';
    return { name, identifier: node.name ?? null, spelling, type: this.parseType(spelling) };
  }

  private declaredLength(param: ClangNode, params: readonly ClangNode[]): Slot['declaredLength'] {
    const inside = this.brackets.get(param);
    if (inside === undefined) return undefined;
    const countIndex = params.findIndex((other) => other.name === inside);
    if (countIndex >= 0) return { countIndex };
    const probe = this.typedefs.get(`${LENGTH_PROBE_PREFIX}${this.lengthExpressions.indexOf(inside)}`);
    const length = /\[(\d+)\]$/.exec(probe?.type?.qualType ?? '')?.[1];
    return length === undefined ? undefined : { length: Number(length) };
  }

  private classify(slots: readonly Slot[], index: number, hasCallback: boolean): CValue {
    const slot = slots[index]!;
    const { type } = slot;
    if (type.tag === 'scalar') return { kind: 'scalar', scalar: type.scalar };
    if (isCallback(type)) return { kind: 'callback', callback: this.callbackIndex(slot) };
    if (type.tag !== 'pointer') throw new Unsupported(`${slot.name} has type "${slot.spelling}"`);

    const target = type.to;
    const next = slots[index + 1];
    const isCounted = next !== undefined && (isCount(next, slot) || isCountPointer(next, slot));
    const bounds = slot.declaredLength ?? (isCounted ? { countIndex: index + 1 } : null);
    const writable = !type.isConst;
    if (target.tag === 'void') {
      if (bounds) return { kind: 'array', element: 'u8', ...bounds, writable };
      return hasCallback ? { kind: 'context' } : { kind: 'handle', type: 'void' };
    }
    if (target.tag === 'scalar') {
      if (bounds) {
        if (target.scalar === 'long' || target.scalar === 'ulong') {
          throw new Unsupported(`${slot.name} is an array of "${slot.spelling}", whose elements differ in size`);
        }
        return { kind: 'array', element: target.scalar, ...bounds, writable };
      }
      if (target.scalar === 'char') return { kind: writable ? 'returned-text' : 'text' };
      // The length that goes with a buffer is one number, unlike other pointers to numbers.
      if (slots.slice(0, index).some((buffer) => isBuffer(buffer) && isCountPointer(slot, buffer))) {
        return { kind: 'inout', scalar: target.scalar };
      }
      throw new Unsupported(
        writable
          ? `writes to ${slot.name}, and the header doesn't say how much room it needs ("${slot.spelling}")`
          : `${slot.name} points to "${slot.spelling}" values without saying how many`
      );
    }
    if (target.tag === 'record') {
      if (!target.node?.completeDefinition) return { kind: 'handle', type: target.name };
      if (bounds) throw new Unsupported(`${slot.name} is an array of structs`);
      if (!type.isConst) throw new Unsupported(`${slot.name} is a struct the library may write to`);
      return { kind: 'record', record: this.recordIndex(target.name, target.node, slot.spelling) };
    }
    throw new Unsupported(`${slot.name} has type "${slot.spelling}"`);
  }

  private classifyResult(type: CType): CResult {
    if (type.tag === 'void') return { kind: 'void' };
    if (type.tag === 'scalar') return { kind: 'scalar', scalar: type.scalar };
    if (type.tag === 'pointer') {
      if (type.to.tag === 'scalar' && type.to.scalar === 'char') return { kind: 'text' };
      if (type.to.tag === 'void') return { kind: 'handle', type: 'void' };
      if (type.to.tag === 'record' && !type.to.node?.completeDefinition) return { kind: 'handle', type: type.to.name };
    }
    throw new Unsupported('returns a pointer or struct whose size the header leaves open');
  }

  private callbackIndex(slot: Slot): number {
    const signature = slot.type.tag === 'pointer' ? slot.type.to : slot.type;
    if (signature.tag !== 'function') throw new Unsupported(`${slot.name} isn't a function pointer`);
    const params = splitFunctionSpelling(this.functionSpelling(slot.spelling));
    const key = JSON.stringify(params);
    const known = this.callbackIndexes.get(key);
    if (known !== undefined) return known;

    const slots = signature.params.map((type, index): Slot => ({
      name: `argument ${index + 1} of ${slot.name}`,
      identifier: null,
      spelling: params.params[index] ?? '',
      type,
    }));
    const values = slots.map((_, index) => this.classify(slots, index, true));
    const awkward = values.findIndex(
      (value) =>
        value.kind === 'inout' ||
        value.kind === 'returned-text' ||
        value.kind === 'callback' ||
        (value.kind === 'array' && value.writable)
    );
    if (awkward >= 0) throw new Unsupported(`${slots[awkward]!.name} is something the app would write to`);
    if (values.filter((value) => value.kind === 'context').length > 1) {
      throw new Unsupported(`${slot.name} gets more than one "void *"`);
    }
    const result = this.classifyResult(signature.result);
    if (result.kind === 'text') throw new Unsupported(`${slot.name} returns text`);

    const callback: CCallback = { params: values, result };
    const index = this.module.callbacks.push(callback) - 1;
    this.spellings.callbacks.push(params);
    this.callbackIndexes.set(key, index);
    return index;
  }

  private recordIndex(name: string, node: ClangNode, spelling: string): number {
    const failure = this.recordFailures.get(node);
    if (failure) throw new Unsupported(failure);
    const known = this.recordIndexes.get(node);
    if (known !== undefined) return known;
    const record: CRecord = { size: 0, fields: [] };
    const index = this.module.records.push(record) - 1;
    const spellings: CHostSpellings['records'][number] = { type: pointeeSpelling(spelling), fields: [] };
    this.spellings.records.push(spellings);
    // Known before its fields are read, so a struct can point to its own kind.
    this.recordIndexes.set(node, index);
    try {
      this.readRecord(name, node, record, spellings);
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      this.recordFailures.set(node, error.message);
      record.fields = [];
      spellings.fields = [];
      throw error;
    }
    return index;
  }

  private readRecord(
    name: string,
    node: ClangNode,
    record: CRecord,
    spellings: CHostSpellings['records'][number]
  ): void {
    if (node.tagUsed !== 'struct') throw new Unsupported(`${name} is a ${node.tagUsed}`);
    if (node.inner?.some((child) => child.kind === 'PackedAttr' || child.kind === 'AlignedAttr' || child.kind === 'MaxFieldAlignmentAttr')) {
      throw new Unsupported(`${name} has its own packing`);
    }
    const fieldNodes = (node.inner ?? []).filter((child) => child.kind === 'FieldDecl');
    if (fieldNodes.some((field) => field.isBitfield)) throw new Unsupported(`${name} has bit-fields`);
    const slots = fieldNodes.map((field) => this.slot(`${name}.${field.name ?? ''}`, field));
    let offset = 0;
    let alignment = 1;
    slots.forEach((slot, position) => {
      const value = this.classify(slots, position, false);
      if (value.kind === 'callback' || value.kind === 'inout' || value.kind === 'returned-text') {
        throw new Unsupported(`${slot.name} has type "${slot.spelling}"`);
      }
      const size = value.kind === 'scalar' ? C_SCALAR_WASM_SIZE[value.scalar] : WASM_POINTER_SIZE;
      offset = Math.ceil(offset / size) * size;
      record.fields.push({ offset, value });
      spellings.fields.push(fieldNodes[position]!.name ?? '');
      offset += size;
      alignment = Math.max(alignment, size);
    });
    record.size = Math.ceil(offset / alignment) * alignment;
  }

  private parseType(spelling: string): CType {
    const failure = this.parsedTypeFailures.get(spelling);
    if (failure !== undefined) throw new Unsupported(failure);
    const cached = this.parsedTypes.get(spelling);
    if (cached !== undefined) return cached;
    try {
      const parsed = this.parseTypeUncached(spelling);
      this.parsedTypes.set(spelling, parsed);
      return parsed;
    } catch (error) {
      if (error instanceof Unsupported) this.parsedTypeFailures.set(spelling, error.message);
      throw error;
    }
  }

  private parseTypeUncached(spelling: string): CType {
    const text = spelling.replace(QUALIFIER_RE, '').replace(/\s+/g, ' ').trim();
    const functionPointer = splitFunctionPointer(text);
    if (functionPointer) {
      return { tag: 'pointer', isConst: false, to: this.functionType(functionPointer) };
    }
    if (text.endsWith(')')) return this.functionType(splitFunctionSpelling(text));
    const pointer = /^(.*)\*\s*(?:const)?$/.exec(text);
    if (pointer) {
      const target = pointer[1]!.trim();
      return {
        tag: 'pointer',
        isConst: /^const\b/.test(target) || /\bconst$/.test(target),
        to: this.parseType(target),
      };
    }

    const base = text.replace(/\bconst\b/g, '').replace(/\s+/g, ' ').trim();
    if (base === 'void') return { tag: 'void' };
    const scalar = BUILTIN_SCALARS[base];
    if (scalar) return { tag: 'scalar', scalar };
    if (/^(?:__)?u?intptr_t$/.test(base)) {
      throw new Unsupported(`uses "${base}", an address with 64 bits in the library and 32 in the app`);
    }
    const alias = this.typedefs.get(base);
    if (alias) {
      const anonymous = alias.inner?.[0]?.ownedTagDecl?.id;
      const record = anonymous ? this.nodesById.get(anonymous) : undefined;
      if (record && !record.name) return tagType(base, record);
      return this.parseType(alias.type?.qualType ?? '');
    }
    const tagName = /^(?:struct|union|enum) (\w+)$/.exec(base)?.[1];
    if (tagName) return tagType(tagName, this.tags.get(tagName) ?? null);
    return { tag: 'other', spelling };
  }

  private functionType(parts: { result: string; params: string[] }): CType {
    return {
      tag: 'function',
      result: this.parseType(parts.result),
      params: parts.params.map((param) => this.parseType(param)),
    };
  }

  /** Follows typedefs until the spelling itself is a function type. */
  private functionSpelling(spelling: string): string {
    const text = spelling.replace(QUALIFIER_RE, '').replace(/\s+/g, ' ').trim();
    const pointer = splitFunctionPointer(text);
    if (pointer) return `${pointer.result} (${pointer.params.join(', ') || 'void'})`;
    if (text.endsWith(')')) return text;
    const base = text.replace(/\bconst\b|\*/g, '').trim();
    return this.functionSpelling(this.typedefs.get(base)?.type?.qualType ?? `${base} ()`);
  }
}

function tagType(name: string, node: ClangNode | null): CType {
  if (node?.kind === 'EnumDecl') {
    if (node.inner?.some((child) => child.kind === 'PackedAttr')) throw new Unsupported(`${name} has its own packing`);
    const { desugaredQualType, qualType } = node.fixedUnderlyingType ?? { qualType: 'int' };
    const spelling = desugaredQualType ?? qualType;
    const scalar = BUILTIN_SCALARS[spelling];
    return scalar ? { tag: 'scalar', scalar } : { tag: 'other', spelling };
  }
  return { tag: 'record', name, node };
}

function isCallback(type: CType): boolean {
  return type.tag === 'pointer' && type.to.tag === 'function';
}

function isBuffer({ type }: Slot): boolean {
  return type.tag === 'pointer' && (type.to.tag === 'scalar' || type.to.tag === 'void');
}

/** Whether `count` is the number of elements behind `counted`. */
function isCount(count: Slot, counted: Slot): boolean {
  if (count.type.tag !== 'scalar' || ['bool', 'char', 'f32', 'f64'].includes(count.type.scalar)) return false;
  const isSize = /\bsize_t\b/.test(count.spelling);
  // Function pointer types have no parameter names, and some headers leave them out.
  if (count.identifier === null) return isSize;
  if (COUNT_NAME_RE.test(count.identifier)) return true;
  if (!COUNT_SUFFIX_RE.test(count.identifier)) return false;
  // `word_count` goes with `words`, but `font_size` says nothing about `text`.
  const subject = count.identifier.replace(COUNT_SUFFIX_RE, '').toLowerCase();
  const name = counted.identifier?.toLowerCase() ?? '';
  return isSize || name.startsWith(subject) || subject.startsWith(name);
}

/** Whether `pointer` points to the capacity of `buffer`, or to how much of it was used. */
function isCountPointer(pointer: Slot, buffer: Slot): boolean {
  const { type } = pointer;
  return type.tag === 'pointer' && !type.isConst && isCount({ ...pointer, type: type.to }, buffer);
}

function pointeeSpelling(spelling: string): string {
  return spelling.replace(QUALIFIER_RE, '').replace(/\*\s*(?:const)?\s*$/, '').replace(/\bconst\b/g, '').trim();
}

function resultSpelling(functionSpelling: string): string {
  return splitFunctionSpelling(functionSpelling.replace(/\s+/g, ' ').trim()).result;
}

/** Splits `RESULT (*)(A, B)` into its result and parameters. */
function splitFunctionPointer(text: string): { result: string; params: string[] } | null {
  const marker = /\(\* ?(?:const)?\)/.exec(text);
  if (!marker || !text.endsWith(')')) return null;
  const before = text.slice(0, marker.index);
  if (before.includes('(')) return null;
  return splitFunctionSpelling(`${before.trim()} ${text.slice(marker.index + marker[0].length)}`);
}

/** Splits `RESULT (A, B)` into its result and parameters. */
function splitFunctionSpelling(text: string): { result: string; params: string[] } {
  let depth = 0;
  let open = text.length - 1;
  for (; open >= 0; open -= 1) {
    if (text[open] === ')') depth += 1;
    else if (text[open] === '(') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const params: string[] = [];
  let start = open + 1;
  depth = 0;
  for (let at = open + 1; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === '(') depth += 1;
    else if (char === ')' && depth > 0) depth -= 1;
    else if ((char === ',' || char === ')') && depth === 0) {
      const param = text.slice(start, at).trim();
      if (param && param !== 'void') params.push(param);
      start = at + 1;
    }
  }
  return { result: text.slice(0, open).trim(), params };
}
