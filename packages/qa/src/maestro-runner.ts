/**
 * OpenPeach Clean-Room Maestro YAML Engine
 *
 * Zero-dependency Maestro YAML parser, workspace discovery (`config.yaml` globs, tags,
 * `executionOrder`), strict `${VAR}` / `${output.key}` / JS interpolation, full Maestro
 * verb execution against any `MaestroTargetDriver` (local `FrameLoop`/`QARunner` or remote
 * sim-bridge), failure bundle writer, JUnit XML formatter, flow validator, starter
 * scaffolding, and persistent live flow drafting (`MaestroDraftSession`).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  buildAccessibilityTree,
  getVisualRectInScene,
  type AccessibilityNode,
  type LayoutNode,
  type Rect,
} from '../../core/src/scene.ts';
import type { QARunnerLike, SceneNode } from '../../detox/src/index.ts';
import { createMulberry32 } from './deterministic-runtime.ts';
import type { NetworkReplayTape } from './network-replay.ts';

// ---------------------------------------------------------------------------
// Compatibility Matrix
// ---------------------------------------------------------------------------

export type MaestroCompatStatus = 'supported' | 'partial' | 'unsupported';

export interface MaestroCompatEntry {
  verb: string;
  status: MaestroCompatStatus;
  notes: string;
}

export const MAESTRO_COMPAT_MATRIX: readonly MaestroCompatEntry[] = [
  { verb: 'launchApp', status: 'supported', notes: 'Supports appId, clearState, clearKeychain, permissions, arguments' },
  { verb: 'stopApp', status: 'supported', notes: 'Stops active application session' },
  { verb: 'killApp', status: 'supported', notes: 'Force-terminates active application session' },
  { verb: 'tapOn', status: 'supported', notes: 'Supports text/id regex, point, index, optional, retryTapIfNoChange, spatial & state filters' },
  { verb: 'doubleTapOn', status: 'supported', notes: 'Double-taps matched element or point' },
  { verb: 'longPressOn', status: 'supported', notes: 'Long-presses matched element or point (configurable duration)' },
  { verb: 'inputText', status: 'supported', notes: 'Types text into currently focused input' },
  { verb: 'eraseText', status: 'supported', notes: 'Erases N characters (default 50) from focused input' },
  { verb: 'inputRandomEmail', status: 'supported', notes: 'Generates and inputs a random email address' },
  { verb: 'inputRandomNumber', status: 'supported', notes: 'Generates and inputs a random numeric string' },
  { verb: 'inputRandomPersonName', status: 'supported', notes: 'Generates and inputs a random person name' },
  { verb: 'inputRandomText', status: 'supported', notes: 'Generates and inputs random alphanumeric text' },
  { verb: 'pressKey', status: 'supported', notes: 'Dispatches hardware/keyboard keys (Enter, Backspace, Back, Home, Tab, etc.)' },
  { verb: 'hideKeyboard', status: 'supported', notes: 'Dismisses virtual keyboard / blurs active input' },
  { verb: 'assertVisible', status: 'supported', notes: 'Asserts element is visible in viewport' },
  { verb: 'assertNotVisible', status: 'supported', notes: 'Asserts element is absent or not visible' },
  { verb: 'assertTrue', status: 'supported', notes: 'Evaluates JS/interpolated truthy condition' },
  { verb: 'waitForAnimationToEnd', status: 'supported', notes: 'Steps frames until consecutive scene hashes settle or timeout' },
  { verb: 'extendedWaitUntil', status: 'supported', notes: 'Polls visible/notVisible condition with timeout' },
  { verb: 'scroll', status: 'supported', notes: 'Scrolls down once on active viewport/ScrollView' },
  { verb: 'scrollUntilVisible', status: 'supported', notes: 'Repeatedly scrolls in direction until element is visible' },
  { verb: 'swipe', status: 'supported', notes: 'Swipes by direction, start/end coordinates/percentages, or from element' },
  { verb: 'back', status: 'supported', notes: 'Triggers back navigation event' },
  { verb: 'openLink', status: 'supported', notes: 'Dispatches deep link / URL open to app' },
  { verb: 'setLocation', status: 'supported', notes: 'Sets simulated GPS latitude/longitude' },
  { verb: 'travel', status: 'supported', notes: 'Interpolates waypoints along a GPS route' },
  { verb: 'takeScreenshot', status: 'supported', notes: 'Captures screenshot via target driver' },
  { verb: 'copyTextFrom', status: 'supported', notes: 'Reads element text into maestro.copiedText' },
  { verb: 'pasteText', status: 'supported', notes: 'Inputs maestro.copiedText into focused input' },
  { verb: 'evalScript', status: 'supported', notes: 'Executes inline JS with output, maestro, json, and env bindings' },
  { verb: 'runScript', status: 'supported', notes: 'Executes external JS file with output, maestro, json, and env bindings' },
  { verb: 'runFlow', status: 'supported', notes: 'Runs subflow file or inline commands with when: and env:' },
  { verb: 'repeat', status: 'supported', notes: 'Loops commands via times or while condition' },
  { verb: 'clearState', status: 'supported', notes: 'Clears app state via driver hook' },
  { verb: 'clearKeychain', status: 'supported', notes: 'Clears simulated keychain via driver hook' },
  { verb: 'addMedia', status: 'supported', notes: 'Registers media assets with target driver' },
  { verb: 'setPermissions', status: 'supported', notes: 'Configures app permissions via target driver' },
  { verb: 'setOrientation', status: 'supported', notes: 'Updates simulated device orientation (portrait/landscape)' },
  { verb: 'setAirplaneMode', status: 'partial', notes: 'Dispatches to driver hook when available; otherwise logs caveat and continues' },
  { verb: 'toggleAirplaneMode', status: 'partial', notes: 'Dispatches to driver hook when available; otherwise logs caveat and continues' },
  { verb: 'startRecording', status: 'partial', notes: 'Use OpenPeach .oprec recording instead of MP4 capture' },
  { verb: 'stopRecording', status: 'partial', notes: 'No-op in headless FrameLoop mode' },
  { verb: 'assertWithAI', status: 'unsupported', notes: 'Requires external vision LLM; use assertVisible or assertTrue' },
  { verb: 'assertNoDefectsWithAI', status: 'unsupported', notes: 'Requires external vision LLM; use OpenPeach report-card pixel diff' },
] as const;

const COMPAT_BY_VERB = new Map<string, MaestroCompatEntry>(
  MAESTRO_COMPAT_MATRIX.map((entry) => [entry.verb, entry])
);

export function formatMaestroCompatMatrix(): string {
  const verbWidth = Math.max(
    'Verb'.length,
    ...MAESTRO_COMPAT_MATRIX.map((e) => e.verb.length)
  );
  const statusWidth = Math.max(
    'Status'.length,
    ...MAESTRO_COMPAT_MATRIX.map((e) => e.status.length)
  );
  const lines: string[] = [
    `${'Verb'.padEnd(verbWidth)}  ${'Status'.padEnd(statusWidth)}  Notes`,
    `${'-'.repeat(verbWidth)}  ${'-'.repeat(statusWidth)}  ${'-'.repeat(48)}`,
  ];
  let supported = 0;
  let partial = 0;
  let unsupported = 0;
  for (const entry of MAESTRO_COMPAT_MATRIX) {
    if (entry.status === 'supported') supported++;
    else if (entry.status === 'partial') partial++;
    else unsupported++;
    lines.push(
      `${entry.verb.padEnd(verbWidth)}  ${entry.status.padEnd(statusWidth)}  ${entry.notes}`
    );
  }
  lines.push('');
  lines.push(
    `Total: ${MAESTRO_COMPAT_MATRIX.length} verbs (${supported} supported, ${partial} partial, ${unsupported} unsupported)`
  );
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Zero-Dependency YAML Subset Parser (Maestro-Complete)
// ---------------------------------------------------------------------------

export class MaestroYamlParseError extends Error {
  readonly line: number;
  constructor(message: string, line: number) {
    super(`YAML parse error at line ${line}: ${message}`);
    this.name = 'MaestroYamlParseError';
    this.line = line;
  }
}

interface YamlLine {
  lineNumber: number;
  indent: number;
  raw: string;
  text: string;
}

function stripYamlInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === '\\') {
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      if (inSingle && line[i + 1] === "'") {
        i++;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === '#') {
      if (i === 0 || /\s/.test(line[i - 1]!)) {
        return line.slice(0, i).trimEnd();
      }
    }
  }
  return line.trimEnd();
}

function unescapeDoubleQuoted(raw: string, lineNumber: number): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    if (i + 1 >= raw.length) {
      throw new MaestroYamlParseError('Unterminated escape sequence in double-quoted string', lineNumber);
    }
    const next = raw[++i]!;
    switch (next) {
      case 'n':
        out += '\n';
        break;
      case 'r':
        out += '\r';
        break;
      case 't':
        out += '\t';
        break;
      case '"':
        out += '"';
        break;
      case '\\':
        out += '\\';
        break;
      case '/':
        out += '/';
        break;
      case '0':
        out += '\0';
        break;
      case 'u': {
        const hex = raw.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          throw new MaestroYamlParseError(`Invalid unicode escape \\u${hex}`, lineNumber);
        }
        out += String.fromCharCode(Number.parseInt(hex, 16));
        i += 4;
        break;
      }
      default:
        out += next;
        break;
    }
  }
  return out;
}

function splitFlowTopLevel(content: string, delimiter: string, lineNumber: number): string[] {
  const parts: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let depthBracket = 0;
  let depthBrace = 0;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (inDouble && ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      if (inSingle && content[i + 1] === "'") {
        current += "''";
        i++;
        continue;
      }
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '[') depthBracket++;
      else if (ch === ']') depthBracket--;
      else if (ch === '{') depthBrace++;
      else if (ch === '}') depthBrace--;
      else if (ch === delimiter && depthBracket === 0 && depthBrace === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }

  if (inSingle || inDouble || depthBracket !== 0 || depthBrace !== 0) {
    throw new MaestroYamlParseError('Unterminated flow collection or quoted string', lineNumber);
  }
  if (current.trim().length > 0 || parts.length > 0) {
    parts.push(current.trim());
  }
  return parts;
}

/**
 * Finds the index of the first YAML mapping colon (`:` followed by whitespace or EOL)
 * outside quotes and flow collections. Returns -1 if not a mapping entry.
 */
function findMappingColonIndex(text: string): number {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let depthBracket = 0;
  let depthBrace = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === '\\') {
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      if (inSingle && text[i + 1] === "'") {
        i++;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '[') depthBracket++;
      else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
      else if (ch === '{') depthBrace++;
      else if (ch === '}') depthBrace = Math.max(0, depthBrace - 1);
      else if (ch === ':' && depthBracket === 0 && depthBrace === 0) {
        const next = text[i + 1];
        if (next === undefined || next === ' ' || next === '\t') {
          return i;
        }
      }
    }
  }
  return -1;
}

function parseYamlKey(rawKey: string, lineNumber: number): string {
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) {
    throw new MaestroYamlParseError('Empty mapping key', lineNumber);
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return unescapeDoubleQuoted(trimmed.slice(1, -1), lineNumber);
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseYamlScalar(raw: string, lineNumber: number): unknown {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return '';

  if (trimmed.startsWith('"')) {
    if (!trimmed.endsWith('"') || trimmed.length < 2) {
      throw new MaestroYamlParseError(`Unterminated double-quoted string: ${trimmed}`, lineNumber);
    }
    return unescapeDoubleQuoted(trimmed.slice(1, -1), lineNumber);
  }
  if (trimmed.startsWith("'")) {
    if (!trimmed.endsWith("'") || trimmed.length < 2) {
      throw new MaestroYamlParseError(`Unterminated single-quoted string: ${trimmed}`, lineNumber);
    }
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }

  // Flow array [...]
  if (trimmed.startsWith('[')) {
    if (!trimmed.endsWith(']')) {
      throw new MaestroYamlParseError(`Unterminated inline array: ${trimmed}`, lineNumber);
    }
    const inner = trimmed.slice(1, -1).trim();
    if (inner.length === 0) return [];
    return splitFlowTopLevel(inner, ',', lineNumber)
      .filter((part) => part.length > 0)
      .map((part) => parseYamlScalar(part, lineNumber));
  }

  // Flow object {...}
  if (trimmed.startsWith('{')) {
    if (!trimmed.endsWith('}')) {
      throw new MaestroYamlParseError(`Unterminated inline object: ${trimmed}`, lineNumber);
    }
    const inner = trimmed.slice(1, -1).trim();
    if (inner.length === 0) return {};
    const obj: Record<string, unknown> = {};
    for (const part of splitFlowTopLevel(inner, ',', lineNumber)) {
      if (part.length === 0) continue;
      const colonIdx = findMappingColonIndex(part);
      if (colonIdx === -1) {
        throw new MaestroYamlParseError(`Invalid inline object entry "${part}"`, lineNumber);
      }
      const k = parseYamlKey(part.slice(0, colonIdx), lineNumber);
      const v = part.slice(colonIdx + 1).trim();
      obj[k] = v.length > 0 ? parseYamlScalar(v, lineNumber) : null;
    }
    return obj;
  }

  if (trimmed === 'true' || trimmed === 'True' || trimmed === 'TRUE') return true;
  if (trimmed === 'false' || trimmed === 'False' || trimmed === 'FALSE') return false;
  if (trimmed === 'null' || trimmed === 'Null' || trimmed === 'NULL' || trimmed === '~') {
    return null;
  }

  // Numbers (preserve leading-zero strings like "007" except "0" and "0.5")
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }

  return trimmed;
}

interface RawLineEntry {
  lineNumber: number;
  raw: string;
}

function splitYamlDocuments(source: string): RawLineEntry[][] {
  const rawLines = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const docs: RawLineEntry[][] = [];
  let current: RawLineEntry[] = [];
  let sawSeparator = false;

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i]!;
    if (/^---(?:\s|$)/.test(raw)) {
      if (sawSeparator || current.some((l) => stripYamlInlineComment(l.raw).trim().length > 0)) {
        docs.push(current);
      } else {
        // Explicit leading `---` with empty header doc
        docs.push([]);
      }
      current = [];
      sawSeparator = true;
      continue;
    }
    if (/^\.\.\.(?:\s|$)/.test(raw)) {
      docs.push(current);
      current = [];
      continue;
    }
    current.push({ lineNumber: i + 1, raw });
  }
  docs.push(current);
  return docs;
}

function isSequenceItemText(text: string): boolean {
  return text === '-' || text.startsWith('- ') || text.startsWith('-\t');
}

function parseBlockScalar(
  rawLines: RawLineEntry[],
  startRawIndex: number,
  parentIndent: number,
  indicator: string
): { value: string; nextRawIndex: number } {
  const folded = indicator.startsWith('>');
  const chomp = indicator.endsWith('-') ? 'strip' : indicator.endsWith('+') ? 'keep' : 'clip';

  let idx = startRawIndex;
  let blockIndent: number | null = null;
  const collected: Array<{ indent: number; raw: string; blank: boolean }> = [];

  while (idx < rawLines.length) {
    const raw = rawLines[idx]!.raw;
    const stripped = raw.trim();
    if (stripped.length === 0) {
      collected.push({ indent: 0, raw: '', blank: true });
      idx++;
      continue;
    }
    const indent = raw.length - raw.trimStart().length;
    if (indent <= parentIndent) {
      break;
    }
    if (blockIndent === null) {
      blockIndent = indent;
    }
    if (indent < blockIndent) {
      break;
    }
    collected.push({ indent, raw: raw.slice(blockIndent), blank: false });
    idx++;
  }

  // Trim trailing blank lines for strip/clip tracking
  let trailingBlanks = 0;
  while (collected.length > 0 && collected[collected.length - 1]!.blank) {
    collected.pop();
    trailingBlanks++;
  }

  let body = '';
  if (!folded) {
    body = collected.map((c) => (c.blank ? '' : c.raw)).join('\n');
  } else {
    const outParts: string[] = [];
    for (let i = 0; i < collected.length; i++) {
      const cur = collected[i]!;
      if (cur.blank) {
        outParts.push('\n');
      } else {
        if (outParts.length > 0 && outParts[outParts.length - 1] !== '\n') {
          outParts.push(' ');
        }
        outParts.push(cur.raw);
      }
    }
    body = outParts.join('');
  }

  if (chomp === 'clip' && collected.length > 0) {
    body += '\n';
  } else if (chomp === 'keep') {
    if (collected.length > 0) body += '\n';
    body += '\n'.repeat(trailingBlanks);
  }

  return { value: body, nextRawIndex: idx };
}

/**
 * Parses a single YAML document into plain JS values (objects, arrays, primitives).
 */
export function parseYamlDocument(source: string): unknown {
  const docs = splitYamlDocuments(source);
  const target = docs.find((d) => d.some((l) => stripYamlInlineComment(l.raw).trim().length > 0));
  if (!target) return null;
  return parseRawLineDocument(target);
}

function parseRawLineDocument(rawLines: RawLineEntry[]): unknown {
  let cursor = 0;

  function peekNextSignificant(from = cursor): { rawIndex: number; line: YamlLine } | null {
    for (let i = from; i < rawLines.length; i++) {
      const entry = rawLines[i]!;
      const cleaned = stripYamlInlineComment(entry.raw);
      const trimmed = cleaned.trim();
      if (trimmed.length === 0) continue;
      const indent = cleaned.length - cleaned.trimStart().length;
      return {
        rawIndex: i,
        line: {
          lineNumber: entry.lineNumber,
          indent,
          raw: entry.raw,
          text: trimmed,
        },
      };
    }
    return null;
  }

  function parseBlock(minIndent: number): unknown {
    const next = peekNextSignificant();
    if (!next || next.line.indent < minIndent) return null;
    if (isSequenceItemText(next.line.text)) {
      return parseSequence(next.line.indent);
    }
    if (findMappingColonIndex(next.line.text) !== -1) {
      return parseMapping(next.line.indent);
    }
    cursor = next.rawIndex + 1;
    return parseYamlScalar(next.line.text, next.line.lineNumber);
  }

  function parseSequence(seqIndent: number): unknown[] {
    const items: unknown[] = [];

    while (true) {
      const next = peekNextSignificant();
      if (!next || next.line.indent < seqIndent) break;
      if (next.line.indent > seqIndent) {
        throw new MaestroYamlParseError(
          `Unexpected indentation (${next.line.indent}) in sequence at indent ${seqIndent}`,
          next.line.lineNumber
        );
      }
      if (!isSequenceItemText(next.line.text)) break;

      cursor = next.rawIndex + 1;
      const afterDashRaw = next.line.text.slice(1);
      const afterDash = afterDashRaw.trim();

      if (afterDash.length === 0) {
        // Nested value on following indented lines
        const child = peekNextSignificant();
        if (!child || child.line.indent <= seqIndent) {
          items.push(null);
        } else {
          items.push(parseBlock(child.line.indent));
        }
        continue;
      }

      // Check if inline `- key: value` or `- key:` inside sequence item
      const colonIdx = findMappingColonIndex(afterDash);
      if (colonIdx !== -1) {
        // Compute effective column of key after `- `
        const dashOffset = afterDashRaw.length - afterDashRaw.trimStart().length;
        const itemMapIndent = seqIndent + 1 + dashOffset;
        const obj: Record<string, unknown> = {};
        const key = parseYamlKey(afterDash.slice(0, colonIdx), next.line.lineNumber);
        const valText = afterDash.slice(colonIdx + 1).trim();

        obj[key] = parseMappingValue(valText, itemMapIndent, next.line.lineNumber);

        // Parse any sibling keys belonging to this same list item object
        while (true) {
          const sibling = peekNextSignificant();
          if (!sibling || sibling.line.indent < itemMapIndent) break;
          if (sibling.line.indent > itemMapIndent) {
            throw new MaestroYamlParseError(
              `Unexpected indentation (${sibling.line.indent}) inside sequence mapping item`,
              sibling.line.lineNumber
            );
          }
          if (isSequenceItemText(sibling.line.text)) break;
          const sibColon = findMappingColonIndex(sibling.line.text);
          if (sibColon === -1) {
            throw new MaestroYamlParseError(
              `Expected key: value pair, got "${sibling.line.text}"`,
              sibling.line.lineNumber
            );
          }
          cursor = sibling.rawIndex + 1;
          const sibKey = parseYamlKey(sibling.line.text.slice(0, sibColon), sibling.line.lineNumber);
          const sibValText = sibling.line.text.slice(sibColon + 1).trim();
          obj[sibKey] = parseMappingValue(sibValText, itemMapIndent, sibling.line.lineNumber);
        }

        items.push(obj);
        continue;
      }

      // Block scalar directly after `- |` or `- >`
      if (/^[|>][+-]?$/.test(afterDash)) {
        const block = parseBlockScalar(rawLines, cursor, seqIndent, afterDash);
        cursor = block.nextRawIndex;
        items.push(block.value);
        continue;
      }

      items.push(parseYamlScalar(afterDash, next.line.lineNumber));
    }

    return items;
  }

  function parseMappingValue(
    valText: string,
    parentIndent: number,
    lineNumber: number
  ): unknown {
    if (/^[|>][+-]?$/.test(valText)) {
      const block = parseBlockScalar(rawLines, cursor, parentIndent, valText);
      cursor = block.nextRawIndex;
      return block.value;
    }

    if (valText.length > 0) {
      return parseYamlScalar(valText, lineNumber);
    }

    // Nested block on following lines
    const child = peekNextSignificant();
    if (!child) return null;
    if (child.line.indent > parentIndent) {
      return parseBlock(child.line.indent);
    }
    // YAML allows sequences directly aligned with their parent mapping key!
    if (child.line.indent === parentIndent && isSequenceItemText(child.line.text)) {
      return parseSequence(child.line.indent);
    }
    return null;
  }

  function parseMapping(mapIndent: number): Record<string, unknown> {
    const obj: Record<string, unknown> = {};

    while (true) {
      const next = peekNextSignificant();
      if (!next || next.line.indent < mapIndent) break;
      if (next.line.indent > mapIndent) {
        throw new MaestroYamlParseError(
          `Unexpected indentation (${next.line.indent}) in mapping at indent ${mapIndent}`,
          next.line.lineNumber
        );
      }
      if (isSequenceItemText(next.line.text)) break;

      const colonIdx = findMappingColonIndex(next.line.text);
      if (colonIdx === -1) {
        throw new MaestroYamlParseError(
          `Expected "key: value", got "${next.line.text}"`,
          next.line.lineNumber
        );
      }

      cursor = next.rawIndex + 1;
      const key = parseYamlKey(next.line.text.slice(0, colonIdx), next.line.lineNumber);
      const valText = next.line.text.slice(colonIdx + 1).trim();
      obj[key] = parseMappingValue(valText, mapIndent, next.line.lineNumber);
    }

    return obj;
  }

  return parseBlock(0);
}

// ---------------------------------------------------------------------------
// Maestro Flow AST & Parser
// ---------------------------------------------------------------------------

export type MaestroCommand = string | Record<string, unknown>;

export interface ParsedMaestroFlow {
  filePath?: string;
  appId?: string;
  app?: string;
  name?: string;
  tags: string[];
  env: Record<string, string>;
  onFlowStart: MaestroCommand[];
  onFlowComplete: MaestroCommand[];
  commands: MaestroCommand[];
}

function normalizeCommandList(raw: unknown): MaestroCommand[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is MaestroCommand => {
    if (typeof item === 'string') return item.trim().length > 0;
    return item !== null && typeof item === 'object' && !Array.isArray(item);
  });
}

function normalizeStringRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v !== undefined && v !== null) {
      out[k] = String(v);
    }
  }
  return out;
}

function hasMeaningfulYamlLines(lines: RawLineEntry[]): boolean {
  return lines.some((l) => stripYamlInlineComment(l.raw).trim().length > 0);
}

/**
 * Parses a Maestro flow YAML string (frontmatter `---` + command sequence).
 */
export function parseMaestroYaml(source: string, filePath?: string): ParsedMaestroFlow {
  const docs = splitYamlDocuments(source);

  // Strip leading empty document when flow starts with an explicit `---` before frontmatter
  // (e.g. `---\nappId: ...\n---\n- tapOn: ...`).
  if (docs.length >= 3 && !hasMeaningfulYamlLines(docs[0]!)) {
    docs.shift();
  }
  while (docs.length > 2 && !hasMeaningfulYamlLines(docs[docs.length - 1]!)) {
    docs.pop();
  }

  let headerObj: Record<string, unknown> = {};
  let commandsRaw: unknown = [];

  if (docs.length >= 2) {
    const parsedHeader = parseRawLineDocument(docs[0]!);
    if (parsedHeader && typeof parsedHeader === 'object' && !Array.isArray(parsedHeader)) {
      headerObj = parsedHeader as Record<string, unknown>;
    } else if (Array.isArray(parsedHeader)) {
      commandsRaw = parsedHeader;
    }
    const parsedBody = parseRawLineDocument(docs[1]!);
    if (Array.isArray(parsedBody)) {
      commandsRaw = parsedBody;
    } else if (parsedBody !== null && parsedBody !== undefined) {
      throw new MaestroYamlParseError(
        'Maestro flow body after "---" must be a YAML sequence of commands',
        docs[1]![0]?.lineNumber ?? 1
      );
    }
  } else if (docs.length === 1) {
    const parsed = parseRawLineDocument(docs[0]!);
    if (Array.isArray(parsed)) {
      commandsRaw = parsed;
    } else if (parsed && typeof parsed === 'object') {
      headerObj = parsed as Record<string, unknown>;
    }
  }

  const tagsRaw = headerObj.tags;
  const tags = Array.isArray(tagsRaw)
    ? tagsRaw.map((t) => String(t))
    : typeof tagsRaw === 'string'
      ? [tagsRaw]
      : [];

  return {
    ...(filePath ? { filePath } : {}),
    ...(typeof headerObj.appId === 'string' ? { appId: headerObj.appId } : {}),
    ...(typeof headerObj.app === 'string' ? { app: headerObj.app } : {}),
    ...(typeof headerObj.name === 'string' ? { name: headerObj.name } : {}),
    tags,
    env: normalizeStringRecord(headerObj.env),
    onFlowStart: normalizeCommandList(headerObj.onFlowStart),
    onFlowComplete: normalizeCommandList(headerObj.onFlowComplete),
    commands: normalizeCommandList(commandsRaw),
  };
}

// ---------------------------------------------------------------------------
// Workspace Discovery (`config.yaml`, globs, tags, executionOrder)
// ---------------------------------------------------------------------------

export interface MaestroWorkspaceConfig {
  flows?: string[];
  includeTags?: string[];
  excludeTags?: string[];
  executionOrder?: {
    flowsOrder?: string[];
    continueOnFailure?: boolean;
  };
  env?: Record<string, string>;
}

export interface DiscoveredMaestroWorkspace {
  rootDir: string;
  configPath: string | null;
  config: MaestroWorkspaceConfig;
  flows: string[];
  continueOnFailure: boolean;
}

export interface DiscoverMaestroWorkspaceOptions {
  includeTags?: string[];
  excludeTags?: string[];
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let regex = '^';
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.*/)?';
          i += 3;
        } else {
          regex += '.*';
          i += 2;
        }
      } else {
        regex += '[^/]*';
        i++;
      }
    } else if (ch === '?') {
      regex += '[^/]';
      i++;
    } else if (ch === '{') {
      const close = normalized.indexOf('}', i);
      if (close !== -1) {
        const alts = normalized
          .slice(i + 1, close)
          .split(',')
          .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        regex += `(?:${alts.join('|')})`;
        i = close + 1;
      } else {
        regex += '\\{';
        i++;
      }
    } else {
      regex += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i++;
    }
  }
  regex += '$';
  return new RegExp(regex);
}

function isYamlFile(fileName: string): boolean {
  return /\.ya?ml$/i.test(fileName);
}

function isConfigYamlFile(fileName: string): boolean {
  return /^config\.ya?ml$/i.test(fileName);
}

function listAllYamlFilesRecursive(dir: string, baseDir = dir, out: string[] = []): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listAllYamlFilesRecursive(full, baseDir, out);
    } else if (entry.isFile() && isYamlFile(entry.name)) {
      const rel = path.relative(baseDir, full).replace(/\\/g, '/');
      if (rel === 'config.yaml' || rel === 'config.yml') continue;
      out.push(full);
    }
  }
  return out;
}

/**
 * Discovers Maestro flows from a single YAML file or workspace directory.
 *
 * - Single YAML file: returns that file directly.
 * - Directory without `config.yaml`: top-level `.yaml`/`.yml` files only (excluding `config.yaml`).
 * - Directory with `config.yaml`: applies `flows` globs, `includeTags`/`excludeTags`,
 *   and `executionOrder.flowsOrder` / `executionOrder.continueOnFailure`.
 */
export function discoverMaestroWorkspace(
  dirOrFile: string,
  options: DiscoverMaestroWorkspaceOptions = {}
): DiscoveredMaestroWorkspace {
  const resolved = path.resolve(dirOrFile);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Maestro workspace path not found: ${resolved}`);
  }

  const stat = fs.statSync(resolved);
  if (stat.isFile()) {
    return {
      rootDir: path.dirname(resolved),
      configPath: null,
      config: {},
      flows: [resolved],
      continueOnFailure: true,
    };
  }

  const configCandidateYaml = path.join(resolved, 'config.yaml');
  const configCandidateYml = path.join(resolved, 'config.yml');
  const configPath = fs.existsSync(configCandidateYaml)
    ? configCandidateYaml
    : fs.existsSync(configCandidateYml)
      ? configCandidateYml
      : null;

  let config: MaestroWorkspaceConfig = {};
  if (configPath) {
    const parsed = parseYamlDocument(fs.readFileSync(configPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const raw = parsed as Record<string, unknown>;
      const execOrder =
        raw.executionOrder && typeof raw.executionOrder === 'object' && !Array.isArray(raw.executionOrder)
          ? (raw.executionOrder as Record<string, unknown>)
          : undefined;
      config = {
        flows: Array.isArray(raw.flows) ? raw.flows.map(String) : undefined,
        includeTags: Array.isArray(raw.includeTags) ? raw.includeTags.map(String) : undefined,
        excludeTags: Array.isArray(raw.excludeTags) ? raw.excludeTags.map(String) : undefined,
        executionOrder: execOrder
          ? {
              flowsOrder: Array.isArray(execOrder.flowsOrder)
                ? execOrder.flowsOrder.map(String)
                : undefined,
              continueOnFailure:
                typeof execOrder.continueOnFailure === 'boolean'
                  ? execOrder.continueOnFailure
                  : undefined,
            }
          : undefined,
        env: normalizeStringRecord(raw.env),
      };
    }
  }

  let candidateFlows: string[];
  if (!configPath) {
    // No config.yaml -> top-level .yaml/.yml only, excluding config.yaml
    candidateFlows = fs
      .readdirSync(resolved, { withFileTypes: true })
      .filter((e) => e.isFile() && isYamlFile(e.name) && !isConfigYamlFile(e.name))
      .map((e) => path.join(resolved, e.name))
      .sort((a, b) => a.localeCompare(b));
  } else if (config.flows && config.flows.length > 0) {
    const allYaml = listAllYamlFilesRecursive(resolved);
    const matchers = config.flows.map((pattern) => {
      // Support directory patterns like "flows/*" or "subflows/**" or bare "smoke"
      const normalized = pattern.replace(/\\/g, '/').replace(/\/+$/, '');
      if (!/[*?{}]/.test(normalized) && !isYamlFile(normalized)) {
        return globToRegExp(`${normalized}/**`);
      }
      return globToRegExp(normalized);
    });
    candidateFlows = allYaml.filter((filePath) => {
      const rel = path.relative(resolved, filePath).replace(/\\/g, '/');
      return matchers.some((rx) => rx.test(rel));
    });
  } else {
    candidateFlows = fs
      .readdirSync(resolved, { withFileTypes: true })
      .filter((e) => e.isFile() && isYamlFile(e.name) && !isConfigYamlFile(e.name))
      .map((e) => path.join(resolved, e.name))
      .sort((a, b) => a.localeCompare(b));
  }

  // Parse headers for tag filtering and flow name ordering
  const flowMeta = candidateFlows.map((filePath) => {
    let parsed: ParsedMaestroFlow | null = null;
    try {
      parsed = parseMaestroYaml(fs.readFileSync(filePath, 'utf8'), filePath);
    } catch {
      parsed = null;
    }
    const rel = path.relative(resolved, filePath).replace(/\\/g, '/');
    const baseNoExt = path.basename(filePath).replace(/\.ya?ml$/i, '');
    const relNoExt = rel.replace(/\.ya?ml$/i, '');
    return {
      filePath,
      rel,
      baseNoExt,
      relNoExt,
      name: parsed?.name,
      tags: parsed?.tags ?? [],
    };
  });

  const includeTags = options.includeTags ?? config.includeTags ?? [];
  const excludeTags = options.excludeTags ?? config.excludeTags ?? [];

  let filtered = flowMeta;
  if (includeTags.length > 0) {
    const incSet = new Set(includeTags);
    filtered = filtered.filter((f) => f.tags.some((t) => incSet.has(t)));
  }
  if (excludeTags.length > 0) {
    const excSet = new Set(excludeTags);
    filtered = filtered.filter((f) => !f.tags.some((t) => excSet.has(t)));
  }

  // Apply executionOrder.flowsOrder
  const flowsOrder = config.executionOrder?.flowsOrder;
  let orderedFlows: string[];
  if (flowsOrder && flowsOrder.length > 0) {
    const used = new Set<string>();
    orderedFlows = [];
    for (const orderKey of flowsOrder) {
      const cleanKey = orderKey.replace(/\\/g, '/').replace(/\.ya?ml$/i, '');
      const hit = filtered.find(
        (f) =>
          !used.has(f.filePath) &&
          (f.baseNoExt === cleanKey ||
            f.relNoExt === cleanKey ||
            f.rel === orderKey ||
            f.name === orderKey)
      );
      if (hit) {
        used.add(hit.filePath);
        orderedFlows.push(hit.filePath);
      }
    }
    for (const rest of filtered) {
      if (!used.has(rest.filePath)) {
        orderedFlows.push(rest.filePath);
      }
    }
  } else {
    orderedFlows = filtered.map((f) => f.filePath);
  }

  return {
    rootDir: resolved,
    configPath,
    config,
    flows: orderedFlows,
    continueOnFailure: config.executionOrder?.continueOnFailure ?? true,
  };
}

// ---------------------------------------------------------------------------
// Strict Interpolation (`${VAR}`, `${output.key}`, safe JS expressions)
// ---------------------------------------------------------------------------

export class MaestroInterpolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MaestroInterpolationError';
  }
}

export interface MaestroRuntimeContext {
  copiedText: string;
  platform: 'ios' | 'android';
}

const VALID_JS_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const RESERVED_JS_WORDS = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super',
  'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while',
  'with', 'yield', 'let', 'static', 'await', 'arguments', 'eval',
]);

const MAESTRO_VM_TIMEOUT_MS = 2000;
const BLOCKED_SANDBOX_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'globalThis',
  'eval',
  'Function',
  'process',
  'require',
  'Bun',
  'fetch',
  'ShadowRealm',
  'WebAssembly',
  'output',
  'maestro',
  'json',
  'env',
  'http',
]);

function resolveRealPathPreservingMissing(absPath: string, depth = 0): string {
  if (depth > 40) {
    throw new Error(`MaestroRunner: too many symlink levels resolving "${absPath}"`);
  }
  const normalized = path.resolve(absPath);
  const trailingSegments: string[] = [];
  let current = normalized;

  while (true) {
    if (fs.existsSync(current)) {
      const realAncestor = fs.realpathSync(current);
      return trailingSegments.length > 0
        ? path.join(realAncestor, ...trailingSegments)
        : realAncestor;
    }
    try {
      const st = fs.lstatSync(current);
      if (st.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(current);
        const resolvedTarget = path.resolve(path.dirname(current), linkTarget);
        const nextPath =
          trailingSegments.length > 0
            ? path.join(resolvedTarget, ...trailingSegments)
            : resolvedTarget;
        return resolveRealPathPreservingMissing(nextPath, depth + 1);
      }
    } catch {
      // Path segment does not exist on disk yet
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return normalized;
    }
    trailingSegments.unshift(path.basename(current));
    current = parent;
  }
}

function resolveConfinedPath(
  rootDir: string,
  targetPath: string,
  options: { baseDir?: string; label?: string; rejectAbsolute?: boolean } = {}
): string {
  const label = options.label ?? 'Maestro path';
  const trimmed = targetPath.trim();
  if (!trimmed) {
    throw new Error(`${label}: path must be non-empty`);
  }
  if (
    options.rejectAbsolute &&
    (path.isAbsolute(trimmed) ||
      trimmed.startsWith('/') ||
      trimmed.startsWith('\\') ||
      /^[A-Za-z]:[\\/]/.test(trimmed))
  ) {
    throw new Error(`${label}: absolute path "${targetPath}" is not allowed`);
  }

  const rootResolved = path.resolve(rootDir);
  const rootReal = fs.existsSync(rootResolved)
    ? fs.realpathSync(rootResolved)
    : resolveRealPathPreservingMissing(rootResolved);
  const baseDir = options.baseDir ? path.resolve(options.baseDir) : rootReal;
  const candidateResolved = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(baseDir, trimmed);
  const candidateReal = resolveRealPathPreservingMissing(candidateResolved);
  const rel = path.relative(rootReal, candidateReal);

  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(
      `${label}: path "${targetPath}" escapes allowed root "${rootDir}"`
    );
  }
  return candidateReal;
}

const MAX_SANDBOX_VALUE_DEPTH = 32;
const MAX_SANDBOX_NODES = 10_000;
const HOST_HTTP_FALLBACK_ERR = Object.freeze(
  Object.assign(Object.create(null), { ok: false, error: 'HTTP bridge error' })
);

function toSandboxSafeValue(
  val: unknown,
  makeVmArray: () => unknown[],
  seen = new WeakMap<object, unknown>(),
  depth = 0,
  maxDepth = MAX_SANDBOX_VALUE_DEPTH,
  budget: { remaining: number } = { remaining: MAX_SANDBOX_NODES }
): unknown {
  if (depth > maxDepth) {
    throw new Error(`Maestro sandbox value exceeded maximum nesting depth (${maxDepth})`);
  }
  if (budget.remaining <= 0) {
    throw new Error(`Maestro sandbox value exceeded maximum node count (${MAX_SANDBOX_NODES})`);
  }
  budget.remaining -= 1;
  if (val === null || typeof val !== 'object') {
    return typeof val === 'function' ? undefined : val;
  }
  if (seen.has(val as object)) return seen.get(val as object);
  if (Array.isArray(val)) {
    const len = val.length;
    if (len > budget.remaining) {
      throw new Error(`Maestro sandbox value exceeded maximum node count (${MAX_SANDBOX_NODES})`);
    }
    const arr = makeVmArray();
    seen.set(val as object, arr);
    for (let i = 0; i < len; i++) {
      arr.push(toSandboxSafeValue(val[i], makeVmArray, seen, depth + 1, maxDepth, budget));
    }
    return arr;
  }
  const keys = Object.keys(val as Record<string, unknown>);
  if (keys.length > budget.remaining) {
    throw new Error(`Maestro sandbox value exceeded maximum node count (${MAX_SANDBOX_NODES})`);
  }
  const safeObj = Object.create(null) as Record<string, unknown>;
  seen.set(val as object, safeObj);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    safeObj[k] = toSandboxSafeValue(
      (val as Record<string, unknown>)[k],
      makeVmArray,
      seen,
      depth + 1,
      maxDepth,
      budget
    );
  }
  return safeObj;
}

function fromSandboxValue(
  val: unknown,
  seen = new WeakMap<object, unknown>(),
  depth = 0,
  maxDepth = MAX_SANDBOX_VALUE_DEPTH,
  budget: { remaining: number } = { remaining: MAX_SANDBOX_NODES }
): unknown {
  if (depth > maxDepth) {
    throw new Error(`Maestro sandbox value exceeded maximum nesting depth (${maxDepth})`);
  }
  if (budget.remaining <= 0) {
    throw new Error(`Maestro sandbox value exceeded maximum node count (${MAX_SANDBOX_NODES})`);
  }
  budget.remaining -= 1;
  if (val === null || typeof val !== 'object') {
    return typeof val === 'function' ? undefined : val;
  }
  if (seen.has(val as object)) return seen.get(val as object);
  if (Array.isArray(val)) {
    const len = val.length;
    if (len > budget.remaining) {
      throw new Error(`Maestro sandbox value exceeded maximum node count (${MAX_SANDBOX_NODES})`);
    }
    const arr: unknown[] = [];
    seen.set(val as object, arr);
    for (let i = 0; i < len; i++) {
      const desc = Object.getOwnPropertyDescriptor(val, i);
      if (!desc || !('value' in desc)) {
        arr.push(undefined);
      } else {
        arr.push(fromSandboxValue(desc.value, seen, depth + 1, maxDepth, budget));
      }
    }
    return arr;
  }
  const keys = Object.keys(val as Record<string, unknown>);
  if (keys.length > budget.remaining) {
    throw new Error(`Maestro sandbox value exceeded maximum node count (${MAX_SANDBOX_NODES})`);
  }
  const plain: Record<string, unknown> = {};
  seen.set(val as object, plain);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const desc = Object.getOwnPropertyDescriptor(val, k);
    if (!desc || !('value' in desc)) continue;
    plain[k] = fromSandboxValue(desc.value, seen, depth + 1, maxDepth, budget);
  }
  return plain;
}

export interface MaestroSandboxHttpResponse {
  ok: boolean;
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface MaestroSandboxHttpHandler {
  request(
    method: string,
    url: string,
    options?: { headers?: Record<string, string>; body?: string }
  ): MaestroSandboxHttpResponse;
}

function safeHostErrorMessage(err: unknown, fallback: string): string {
  try {
    if (err instanceof Error && typeof err.message === 'string') {
      return err.message;
    }
    return String(err);
  } catch {
    return fallback;
  }
}

interface MaestroSandboxBootstrapHandle {
  makeVmArray: () => unknown[];
  setRefs: (outRef: unknown, maestroRef: unknown) => void;
  setResult: (val: unknown) => void;
}

function runInMaestroSandbox(
  code: string,
  env: Record<string, unknown>,
  output: Record<string, unknown>,
  maestroCtx?: MaestroRuntimeContext,
  syncMutations = false,
  httpHandler?: MaestroSandboxHttpHandler,
  networkTape?: NetworkReplayTape
): unknown {
  const sandbox = Object.create(null) as Record<string, unknown>;
  sandbox.ShadowRealm = undefined;

  const ctx = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  const internalIdent = `__op_m_${crypto.randomBytes(12).toString('hex')}__`;

  // Choose HTTP transport mode:
  // 1. Custom host httpHandler -> hardened bridge with VM-side arg coercion + stack headroom probe
  // 2. NetworkReplayTape only -> 100% pure VM-realm JSON lookup (ZERO host callback!)
  // 3. Neither -> 100% pure VM-realm Error throw (ZERO host callback!)
  const httpMode = httpHandler ? 'bridge' : networkTape ? 'tape' : 'none';
  const tapeJsonLiteral =
    httpMode === 'tape' ? JSON.stringify(JSON.stringify(networkTape!.toObject().entries)) : '""';

  if (httpMode === 'bridge') {
    const dispatchHttp = (
      rawMethod: string,
      rawUrl: string,
      rawHeadersJson: string,
      hasBody: boolean,
      rawBody: string
    ): unknown => {
      try {
        const method = String(rawMethod);
        const url = String(rawUrl);
        const headers = Object.create(null) as Record<string, string>;
        if (rawHeadersJson) {
          const parsedHeaders = JSON.parse(rawHeadersJson) as Record<string, unknown>;
          if (parsedHeaders && typeof parsedHeaders === 'object') {
            for (const k of Object.keys(parsedHeaders)) {
              if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
              const v = parsedHeaders[k];
              if (v !== undefined) headers[k] = String(v);
            }
          }
        }
        const res = httpHandler!.request(method, url, {
          headers,
          body: hasBody ? String(rawBody) : undefined,
        });
        const safeHeaders = Object.create(null) as Record<string, string>;
        if (res.headers && typeof res.headers === 'object') {
          for (const k of Object.keys(res.headers)) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
            const v = res.headers[k];
            if (v !== undefined) safeHeaders[k] = String(v);
          }
        }
        const responseJson = JSON.stringify({
          ok: Boolean(res.ok),
          status: Number(res.status),
          headers: safeHeaders,
          body: typeof res.body === 'string' ? res.body : String(res.body ?? ''),
        });
        return Object.assign(Object.create(null), { ok: true, responseJson });
      } catch (err) {
        try {
          return Object.assign(Object.create(null), {
            ok: false,
            error: safeHostErrorMessage(err, 'HTTP request failed'),
          });
        } catch {
          return HOST_HTTP_FALLBACK_ERR;
        }
      }
    };
    Object.setPrototypeOf(dispatchHttp, null);
    sandbox.__opHttpBridge = dispatchHttp;
  }

  const bootstrapHandle = vm.runInContext(
    `function json(text) { return JSON.parse(String(text)); }
    const ${internalIdent} = (function(bridge) {
      const VmError = Error;
      const VmRangeError = RangeError;
      const VmString = String;
      const VmObject = Object;
      const VmArray = Array;
      const VmJSON = JSON;
      const VmNumber = Number;
      const VmMath = Math;
      const objCreate = VmObject.create;
      const objKeys = VmObject.keys;
      const objFreeze = VmObject.freeze;
      const getOwnDesc = VmObject.getOwnPropertyDescriptor;
      const isArr = VmArray.isArray;
      const jsonParse = VmJSON.parse;
      const jsonStringify = VmJSON.stringify;
      const MAX_DEPTH = ${MAX_SANDBOX_VALUE_DEPTH};
      const MAX_NODES = ${MAX_SANDBOX_NODES};

      // Non-tail-recursive stack headroom probe so stack exhaustion ALWAYS throws VM-realm RangeError
      function probeStack(n) {
        if (n <= 0) return 0;
        return (probeStack(n - 1) + 1) | 0;
      }

      function sanitizeValue(val, depth, budget, ancestors, ancLen) {
        if (depth > MAX_DEPTH) {
          throw new VmError('Maestro sandbox value exceeded maximum nesting depth (' + MAX_DEPTH + ')');
        }
        if (budget.remaining <= 0) {
          throw new VmError('Maestro sandbox value exceeded maximum node count (' + MAX_NODES + ')');
        }
        budget.remaining -= 1;
        if (val === null || val === undefined) return val;
        const t = typeof val;
        if (t === 'boolean' || t === 'number' || t === 'string') return val;
        if (t === 'bigint') return VmString(val);
        if (t !== 'object') return undefined;

        for (let ai = 0; ai < ancLen; ai++) {
          if (ancestors[ai] === val) return undefined;
        }

        if (isArr(val)) {
          const len = val.length;
          if (len > budget.remaining) {
            throw new VmError('Maestro sandbox value exceeded maximum node count (' + MAX_NODES + ')');
          }
          ancestors[ancLen] = val;
          const outArr = new VmArray(len);
          for (let i = 0; i < len; i++) {
            const desc = getOwnDesc(val, i);
            if (!desc || !('value' in desc)) {
              outArr[i] = null;
            } else {
              const v = sanitizeValue(desc.value, depth + 1, budget, ancestors, ancLen + 1);
              outArr[i] = v === undefined ? null : v;
            }
          }
          ancestors[ancLen] = undefined;
          return outArr;
        }

        const keys = objKeys(val);
        const kLen = keys.length;
        if (kLen > budget.remaining) {
          throw new VmError('Maestro sandbox value exceeded maximum node count (' + MAX_NODES + ')');
        }
        ancestors[ancLen] = val;
        const outObj = objCreate(null);
        for (let i = 0; i < kLen; i++) {
          const k = keys[i];
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          const desc = getOwnDesc(val, k);
          if (!desc || !('value' in desc)) continue;
          const v = sanitizeValue(desc.value, depth + 1, budget, ancestors, ancLen + 1);
          if (v !== undefined) {
            outObj[k] = v;
          }
        }
        ancestors[ancLen] = undefined;
        return outObj;
      }

      function coerceRequestArgs(rawMethod, rawUrl, rawOpts) {
        const method = VmString(rawMethod === undefined || rawMethod === null ? 'GET' : rawMethod);
        const url = VmString(rawUrl === undefined || rawUrl === null ? '' : rawUrl);
        const headersObj = objCreate(null);
        let hasBody = false;
        let bodyStr = '';
        if (rawOpts && typeof rawOpts === 'object' && !isArr(rawOpts)) {
          const hdrDesc = getOwnDesc(rawOpts, 'headers');
          const rawHeaders = hdrDesc && 'value' in hdrDesc ? hdrDesc.value : undefined;
          if (rawHeaders && typeof rawHeaders === 'object' && !isArr(rawHeaders)) {
            const hKeys = objKeys(rawHeaders);
            if (hKeys.length > MAX_NODES) {
              throw new VmError('Maestro sandbox value exceeded maximum node count (' + MAX_NODES + ')');
            }
            for (let i = 0; i < hKeys.length; i++) {
              const hk = hKeys[i];
              if (hk === '__proto__' || hk === 'constructor' || hk === 'prototype') continue;
              const vDesc = getOwnDesc(rawHeaders, hk);
              if (!vDesc || !('value' in vDesc) || vDesc.value === undefined) continue;
              headersObj[hk] = VmString(vDesc.value);
            }
          }
          const bodyDesc = getOwnDesc(rawOpts, 'body');
          const rawBody = bodyDesc && 'value' in bodyDesc ? bodyDesc.value : undefined;
          if (rawBody !== undefined && rawBody !== null) {
            hasBody = true;
            if (typeof rawBody === 'string') {
              bodyStr = rawBody;
            } else {
              const cleanBody = sanitizeValue(rawBody, 0, { remaining: MAX_NODES }, [], 0);
              bodyStr = jsonStringify(cleanBody);
              if (typeof bodyStr !== 'string') bodyStr = '';
            }
          }
        }
        return { method, url, headersObj, headersJson: jsonStringify(headersObj), hasBody, bodyStr };
      }

      const mode = ${JSON.stringify(httpMode)};
      const tapeEntries = mode === 'tape' ? jsonParse(${tapeJsonLiteral}) : null;

      // Pure VM-realm NetworkReplayTape lookup helpers (SHA-256, URL normalization, GraphQL op extraction)
      const SHA_K = [
        0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
        0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
        0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
        0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
        0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
        0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
        0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
        0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
      ];
      function sha256Hex16(str) {
        const bytes = [];
        for (let i = 0; i < str.length; i++) {
          let cp = str.charCodeAt(i);
          if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
            const lo = str.charCodeAt(i + 1);
            if (lo >= 0xdc00 && lo <= 0xdfff) {
              cp = ((cp - 0xd800) << 10) + (lo - 0xdc00) + 0x10000;
              i++;
            }
          }
          if (cp < 0x80) bytes.push(cp);
          else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
          else if (cp < 0x10000) bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
          else bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        }
        const bitLenHi = VmMath.floor((bytes.length * 8) / 0x100000000);
        const bitLenLo = (bytes.length * 8) >>> 0;
        bytes.push(0x80);
        while ((bytes.length % 64) !== 56) bytes.push(0);
        bytes.push(
          (bitLenHi >>> 24) & 0xff, (bitLenHi >>> 16) & 0xff, (bitLenHi >>> 8) & 0xff, bitLenHi & 0xff,
          (bitLenLo >>> 24) & 0xff, (bitLenLo >>> 16) & 0xff, (bitLenLo >>> 8) & 0xff, bitLenLo & 0xff
        );
        let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
        let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
        const w = new VmArray(64);
        for (let off = 0; off < bytes.length; off += 64) {
          for (let i = 0; i < 16; i++) {
            const j = off + i * 4;
            w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
          }
          for (let i = 16; i < 64; i++) {
            const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
            const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
          }
          let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
          for (let i = 0; i < 64; i++) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
            const ch = (e & f) ^ ((~e) & g);
            const temp1 = (h + S1 + ch + SHA_K[i] + w[i]) >>> 0;
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + maj) >>> 0;
            h = g; g = f; f = e; e = (d + temp1) >>> 0;
            d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
          }
          h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
          h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
        }
        const hex8 = function(n) { return ('00000000' + (n >>> 0).toString(16)).slice(-8); };
        return hex8(h0) + hex8(h1);
      }

      function cmpCodePoints(a, b) {
        let i = 0;
        while (i < a.length && i < b.length) {
          const ca = a.codePointAt(i);
          const cb = b.codePointAt(i);
          if (ca !== cb) return ca - cb;
          i += ca > 0xffff ? 2 : 1;
        }
        return a.length - b.length;
      }

      function decodeQueryPart(s) {
        try { return decodeURIComponent(s.replace(/\\+/g, ' ')); } catch { return s; }
      }
      function encodeQueryPart(s) {
        return encodeURIComponent(s).replace(/%20/g, '+').replace(/[!'()*]/g, function(c) {
          return '%' + c.charCodeAt(0).toString(16).toUpperCase();
        });
      }

      function normalizeUrlVm(raw) {
        const trimmed = raw.trim();
        const hashIdx = trimmed.indexOf('#');
        const noHash = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx);
        const qIdx = noHash.indexOf('?');
        const basePart = qIdx === -1 ? noHash : noHash.slice(0, qIdx);
        const queryPart = qIdx === -1 ? '' : noHash.slice(qIdx + 1);
        let sortedSearch = '';
        if (queryPart.length > 0) {
          const pairs = [];
          const segs = queryPart.split('&');
          for (let i = 0; i < segs.length; i++) {
            if (segs[i].length === 0) continue;
            const eq = segs[i].indexOf('=');
            const k = eq === -1 ? decodeQueryPart(segs[i]) : decodeQueryPart(segs[i].slice(0, eq));
            const v = eq === -1 ? '' : decodeQueryPart(segs[i].slice(eq + 1));
            pairs.push([k, v]);
          }
          pairs.sort(function(a, b) {
            const kc = cmpCodePoints(a[0], b[0]);
            return kc !== 0 ? kc : cmpCodePoints(a[1], b[1]);
          });
          if (pairs.length > 0) {
            const enc = [];
            for (let i = 0; i < pairs.length; i++) {
              enc.push(encodeQueryPart(pairs[i][0]) + '=' + encodeQueryPart(pairs[i][1]));
            }
            sortedSearch = '?' + enc.join('&');
          }
        }
        const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\\/\\/([^/]*)(.*)$/.exec(basePart);
        if (!m) {
          const relPath = basePart.startsWith('/') ? basePart : '/' + basePart;
          return relPath + sortedSearch;
        }
        const proto = m[1].toLowerCase() + ':';
        const auth = m[2];
        const pathPart = m[3] && m[3].length > 0 ? m[3] : '/';
        const colonIdx = auth.lastIndexOf(':');
        let host = auth.toLowerCase();
        let port = '';
        if (colonIdx !== -1 && auth.indexOf(']') < colonIdx) {
          const maybePort = auth.slice(colonIdx + 1);
          if (/^\\d+$/.test(maybePort)) {
            host = auth.slice(0, colonIdx).toLowerCase();
            port = maybePort;
          }
        }
        const isDefPort = (proto === 'http:' && port === '80') || (proto === 'https:' && port === '443');
        const portStr = port && !isDefPort ? ':' + port : '';
        return proto + '//' + host + portStr + pathPart + sortedSearch;
      }

      function extractGqlOpVm(bodyText) {
        if (!bodyText) return undefined;
        const t = bodyText.trim();
        if (!t.startsWith('{')) return undefined;
        try {
          const p = jsonParse(t);
          if (p && typeof p.operationName === 'string' && p.operationName.trim().length > 0) {
            return p.operationName.trim();
          }
          if (p && typeof p.query === 'string') {
            const gm = /\\b(?:query|mutation|subscription)\\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(p.query);
            if (gm && gm[1]) return gm[1];
          }
        } catch {}
        return undefined;
      }

      function headersSubsetVm(required, actual) {
        if (!required) return true;
        const rKeys = objKeys(required);
        if (rKeys.length === 0) return true;
        if (!actual) return false;
        for (let i = 0; i < rKeys.length; i++) {
          const k = rKeys[i];
          if (actual[k.toLowerCase()] !== required[k]) return false;
        }
        return true;
      }

      function replayFromTapeVm(method, url, headersObj, hasBody, bodyStr) {
        const normMethod = method.trim().toUpperCase();
        const normUrl = normalizeUrlVm(url);
        const bodyHash =
          hasBody && bodyStr.length > 0 && normMethod !== 'GET' && normMethod !== 'HEAD'
            ? sha256Hex16(bodyStr)
            : undefined;
        const normHeaders = objCreate(null);
        const hKeys = objKeys(headersObj);
        for (let i = 0; i < hKeys.length; i++) {
          const hk = hKeys[i];
          normHeaders[hk.trim().toLowerCase()] = VmString(headersObj[hk]).trim();
        }
        const incomingGql = hasBody ? extractGqlOpVm(bodyStr) : undefined;
        const candidates = [];
        for (let i = 0; i < tapeEntries.length; i++) {
          const entry = tapeEntries[i];
          if (entry && entry.method === normMethod && entry.url === normUrl) {
            candidates.push(entry);
          }
        }
        let matched = null;
        // 1-2. Specialized entries (matchHeaders / graphqlOperation)
        let bestScore = -1;
        for (let i = 0; i < candidates.length; i++) {
          const c = candidates[i];
          if (!c.matchHeaders && !c.graphqlOperation) continue;
          if (c.graphqlOperation && c.graphqlOperation !== incomingGql) continue;
          if (!headersSubsetVm(c.matchHeaders, normHeaders)) continue;
          if (c.requestBodyHash !== undefined && c.requestBodyHash !== bodyHash) continue;
          let score = 0;
          if (c.requestBodyHash !== undefined) score += 4;
          if (c.graphqlOperation) score += 2;
          if (c.matchHeaders) score += objKeys(c.matchHeaders).length;
          if (score > bestScore) {
            bestScore = score;
            matched = c;
          }
        }
        // 3. Exact body match (non-specialized)
        if (!matched && bodyHash !== undefined) {
          for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i];
            if (!c.matchHeaders && !c.graphqlOperation && c.requestBodyHash === bodyHash) {
              matched = c;
              break;
            }
          }
        }
        // 4. Bodyless entry (non-specialized)
        if (!matched) {
          for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i];
            if (!c.matchHeaders && !c.graphqlOperation && c.requestBodyHash === undefined) {
              matched = c;
              break;
            }
          }
        }
        // 5. Single entry when caller supplied no body
        if (!matched && bodyHash === undefined && candidates.length === 1) {
          const single = candidates[0];
          if (!single.graphqlOperation && headersSubsetVm(single.matchHeaders, normHeaders)) {
            matched = single;
          }
        }
        if (!matched || !matched.response) {
          throw new VmError(
            'Maestro http.' + method.toLowerCase() + ' miss: unrecorded request ' + normMethod + ' ' + url
          );
        }
        const rec = matched.response;
        const outHeaders = objCreate(null);
        if (rec.headers && typeof rec.headers === 'object') {
          const rk = objKeys(rec.headers);
          for (let i = 0; i < rk.length; i++) {
            const k = rk[i];
            if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
            if (rec.headers[k] !== undefined) outHeaders[k] = VmString(rec.headers[k]);
          }
        }
        const status = VmNumber(rec.status);
        return {
          ok: status >= 200 && status < 300,
          status: status,
          headers: outHeaders,
          body: typeof rec.body === 'string' ? rec.body : VmString(rec.body == null ? '' : rec.body),
        };
      }

      function invokeHttp(rawMethod, rawUrl, rawOpts) {
        const coerced = coerceRequestArgs(rawMethod, rawUrl, rawOpts);
        if (mode === 'none') {
          throw new VmError(
            'Maestro http.' +
              coerced.method.toLowerCase() +
              '("' +
              coerced.url +
              '") requires a NetworkReplayTape (pass --network-tape or MaestroRunnerOptions.networkTape)'
          );
        }
        if (mode === 'tape') {
          return replayFromTapeVm(
            coerced.method,
            coerced.url,
            coerced.headersObj,
            coerced.hasBody,
            coerced.bodyStr
          );
        }
        // Custom host bridge: verify VM-realm stack headroom before crossing to host
        probeStack(256);
        const res = bridge(
          coerced.method,
          coerced.url,
          coerced.headersJson,
          coerced.hasBody,
          coerced.bodyStr
        );
        if (!res || !res.ok) {
          throw new VmError(
            res && typeof res.error === 'string' ? res.error : 'HTTP request failed'
          );
        }
        return jsonParse(res.responseJson);
      }

      const httpApi = objFreeze({
        get: function(url, opts) { return invokeHttp('GET', url, opts); },
        post: function(url, opts) { return invokeHttp('POST', url, opts); },
        put: function(url, opts) { return invokeHttp('PUT', url, opts); },
        delete: function(url, opts) { return invokeHttp('DELETE', url, opts); },
        request: function(url, opts) {
          var m = 'GET';
          if (opts && typeof opts === 'object') {
            var md = getOwnDesc(opts, 'method');
            if (md && 'value' in md && md.value) m = VmString(md.value);
          }
          return invokeHttp(m, url, opts);
        }
      });

      let outRef = null;
      let maeRef = null;
      let pendingResult = undefined;

      return {
        httpApi: httpApi,
        makeVmArray: function() { return new VmArray(); },
        setRefs: function(o, m) { outRef = o; maeRef = m; },
        setResult: function(r) { pendingResult = r; },
        extract: function(doSync, includeResult) {
          const budget = { remaining: MAX_NODES };
          const envelope = objCreate(null);
          if (doSync && outRef && typeof outRef === 'object') {
            envelope.output = sanitizeValue(outRef, 0, budget, [], 0);
          }
          if (doSync && maeRef && typeof maeRef === 'object') {
            const cDesc = getOwnDesc(maeRef, 'copiedText');
            if (cDesc && 'value' in cDesc && typeof cDesc.value === 'string') {
              envelope.hasCopiedText = true;
              envelope.copiedText = cDesc.value;
            }
          }
          if (includeResult) {
            const r = pendingResult;
            pendingResult = undefined;
            const clean = sanitizeValue(r, 0, budget, [], 0);
            if (clean !== undefined) {
              envelope.resultDefined = true;
              envelope.result = clean;
            } else {
              envelope.resultDefined = false;
            }
          }
          return jsonStringify(envelope);
        }
      };
    })(typeof __opHttpBridge === 'function' ? __opHttpBridge : null);
    const http = ${internalIdent}.httpApi;
    ({ makeVmArray: ${internalIdent}.makeVmArray, setRefs: ${internalIdent}.setRefs, setResult: ${internalIdent}.setResult });`,
    ctx,
    { timeout: MAESTRO_VM_TIMEOUT_MS }
  ) as MaestroSandboxBootstrapHandle;
  delete sandbox.__opHttpBridge;

  const makeVmArray = bootstrapHandle.makeVmArray;
  const safeOutput = toSandboxSafeValue(output, makeVmArray) as Record<string, unknown>;
  const safeMaestro = toSandboxSafeValue(
    maestroCtx ?? { copiedText: '', platform: 'ios' },
    makeVmArray
  ) as Record<string, unknown>;
  const safeEnv = toSandboxSafeValue(env, makeVmArray) as Record<string, unknown>;

  sandbox.output = safeOutput;
  sandbox.maestro = safeMaestro;
  sandbox.env = safeEnv;
  bootstrapHandle.setRefs(safeOutput, safeMaestro);

  for (const [k, v] of Object.entries(env)) {
    if (!VALID_JS_IDENT.test(k) || RESERVED_JS_WORDS.has(k) || BLOCKED_SANDBOX_KEYS.has(k)) {
      continue;
    }
    sandbox[k] = toSandboxSafeValue(v, makeVmArray);
  }

  const rawResult = vm.runInContext(code, ctx, { timeout: MAESTRO_VM_TIMEOUT_MS });
  const rawIsObject = rawResult !== null && typeof rawResult === 'object';

  if (syncMutations || rawIsObject) {
    if (rawIsObject) {
      bootstrapHandle.setResult(rawResult);
    }
    const extractedJson = vm.runInContext(
      `${internalIdent}.extract(${syncMutations ? 'true' : 'false'}, ${rawIsObject ? 'true' : 'false'})`,
      ctx,
      { timeout: MAESTRO_VM_TIMEOUT_MS }
    ) as string;
    const extracted = JSON.parse(extractedJson) as {
      output?: Record<string, unknown>;
      hasCopiedText?: boolean;
      copiedText?: string;
      resultDefined?: boolean;
      result?: unknown;
    };

    if (syncMutations && extracted.output && typeof extracted.output === 'object') {
      const nextKeys = new Set(Object.keys(extracted.output));
      for (const existingKey of Object.keys(output)) {
        if (!nextKeys.has(existingKey)) {
          delete output[existingKey];
        }
      }
      for (const k of nextKeys) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        output[k] = extracted.output[k];
      }
      if (maestroCtx && extracted.hasCopiedText && typeof extracted.copiedText === 'string') {
        maestroCtx.copiedText = extracted.copiedText;
      }
    }

    if (rawIsObject) {
      return extracted.resultDefined ? extracted.result : undefined;
    }
  }

  return typeof rawResult === 'function' ? undefined : rawResult;
}

/**
 * Extracts the inner expression ONLY if the entire trimmed string is wrapped in a single
 * outer `${...}` pair whose opening `${` matches the very last `}` using balanced-brace depth.
 * Returns `null` for compound templates like `${a} == ${b}`.
 */
function extractSingleWrappedExpression(trimmed: string): string | null {
  if (!trimmed.startsWith('${') || !trimmed.endsWith('}')) {
    return null;
  }
  let j = 2;
  let depth = 1;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;

  while (j < trimmed.length && depth > 0) {
    const ch = trimmed[j]!;
    if (escaped) {
      escaped = false;
      j++;
      continue;
    }
    if ((inDouble || inSingle || inTemplate) && ch === '\\') {
      escaped = true;
      j++;
      continue;
    }
    if (!inDouble && !inTemplate && ch === "'") inSingle = !inSingle;
    else if (!inSingle && !inTemplate && ch === '"') inDouble = !inDouble;
    else if (!inSingle && !inDouble && ch === '`') inTemplate = !inTemplate;
    else if (!inSingle && !inDouble && !inTemplate) {
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    if (depth > 0) j++;
  }

  if (depth === 0 && j === trimmed.length - 1) {
    return trimmed.slice(2, -1).trim();
  }
  return null;
}

function evaluateMaestroExpression(
  expr: string,
  env: Record<string, unknown>,
  output: Record<string, unknown>,
  maestroCtx?: MaestroRuntimeContext
): unknown {
  const trimmed = expr.trim();
  if (trimmed.length === 0) {
    throw new MaestroInterpolationError('Empty Maestro interpolation expression "${}"');
  }

  // Bare variable lookup: strictly reject undefined (never produce "undefined")
  if (VALID_JS_IDENT.test(trimmed) && !RESERVED_JS_WORDS.has(trimmed)) {
    if (trimmed === 'output') return output;
    if (trimmed === 'maestro') return maestroCtx ?? { copiedText: '', platform: 'ios' };
    if (trimmed === 'env') return env;
    if (Object.prototype.hasOwnProperty.call(env, trimmed)) {
      const val = env[trimmed];
      if (val === undefined) {
        throw new MaestroInterpolationError(`Undefined Maestro variable "${trimmed}"`);
      }
      return val;
    }
    throw new MaestroInterpolationError(`Undefined Maestro variable "${trimmed}"`);
  }

  try {
    const result = runInMaestroSandbox(
      `"use strict"; (${trimmed})`,
      env,
      output,
      maestroCtx,
      false
    );
    if (result === undefined) {
      throw new MaestroInterpolationError(
        `Maestro expression "\${${trimmed}}" evaluated to undefined`
      );
    }
    return result;
  } catch (err) {
    if (err instanceof MaestroInterpolationError) throw err;
    throw new MaestroInterpolationError(
      `Failed to evaluate Maestro expression "\${${trimmed}}": ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

function interpolateString(
  input: string,
  env: Record<string, unknown>,
  output: Record<string, unknown>,
  maestroCtx?: MaestroRuntimeContext
): string {
  if (!input.includes('${')) return input;

  let out = '';
  let i = 0;
  while (i < input.length) {
    if (input[i] === '$' && input[i + 1] === '{') {
      // Scan matching closing brace respecting quotes & nested braces
      let j = i + 2;
      let depth = 1;
      let inSingle = false;
      let inDouble = false;
      let inTemplate = false;
      let escaped = false;

      while (j < input.length && depth > 0) {
        const ch = input[j]!;
        if (escaped) {
          escaped = false;
          j++;
          continue;
        }
        if ((inDouble || inSingle || inTemplate) && ch === '\\') {
          escaped = true;
          j++;
          continue;
        }
        if (!inDouble && !inTemplate && ch === "'") inSingle = !inSingle;
        else if (!inSingle && !inTemplate && ch === '"') inDouble = !inDouble;
        else if (!inSingle && !inDouble && ch === '`') inTemplate = !inTemplate;
        else if (!inSingle && !inDouble && !inTemplate) {
          if (ch === '{') depth++;
          else if (ch === '}') depth--;
        }
        if (depth > 0) j++;
      }

      if (depth !== 0) {
        throw new MaestroInterpolationError(`Unterminated interpolation in "${input}"`);
      }

      const expr = input.slice(i + 2, j);
      const value = evaluateMaestroExpression(expr, env, output, maestroCtx);
      out += String(value);
      i = j + 1;
    } else {
      out += input[i]!;
      i++;
    }
  }
  return out;
}

/**
 * Recursively interpolates `${VAR}`, `${output.key}`, and safe JS expressions across
 * strings, arrays, and plain objects. Strictly rejects undefined bare variables.
 */
export function interpolateMaestroValue<T>(
  val: T,
  env: Record<string, unknown>,
  output: Record<string, unknown>,
  maestroCtx?: MaestroRuntimeContext
): T {
  if (typeof val === 'string') {
    return interpolateString(val, env, output, maestroCtx) as unknown as T;
  }
  if (Array.isArray(val)) {
    return val.map((item) =>
      interpolateMaestroValue(item, env, output, maestroCtx)
    ) as unknown as T;
  }
  if (val !== null && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = interpolateMaestroValue(v, env, output, maestroCtx);
    }
    return out as T;
  }
  return val;
}

function executeMaestroScript(
  scriptBody: string,
  env: Record<string, unknown>,
  output: Record<string, unknown>,
  maestroCtx: MaestroRuntimeContext,
  httpHandler?: MaestroSandboxHttpHandler,
  networkTape?: NetworkReplayTape
): unknown {
  let code = scriptBody.trim();
  const singleExpr = extractSingleWrappedExpression(code);
  if (singleExpr !== null) {
    code = singleExpr;
  }
  return runInMaestroSandbox(
    `"use strict"; (function() {\n${code}\n})()`,
    env,
    output,
    maestroCtx,
    true,
    httpHandler,
    networkTape
  );
}

function evaluateMaestroBooleanExpr(
  rawExpr: unknown,
  env: Record<string, unknown>,
  output: Record<string, unknown>,
  maestroCtx: MaestroRuntimeContext
): boolean {
  if (typeof rawExpr === 'boolean') return rawExpr;
  if (typeof rawExpr === 'number') return rawExpr !== 0;
  if (typeof rawExpr !== 'string') return Boolean(rawExpr);

  let trimmed = rawExpr.trim();
  const singleExpr = extractSingleWrappedExpression(trimmed);
  if (singleExpr !== null) {
    if (singleExpr.length === 0) {
      throw new MaestroInterpolationError('Empty Maestro boolean expression "${}"');
    }
    try {
      return Boolean(
        runInMaestroSandbox(
          `"use strict"; Boolean(${singleExpr})`,
          env,
          output,
          maestroCtx,
          false
        )
      );
    } catch (err) {
      if (err instanceof MaestroInterpolationError) throw err;
      throw new MaestroInterpolationError(
        `Failed to evaluate Maestro boolean expression "${rawExpr}": ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  // If rawExpr contains embedded ${...} (e.g. "${a} == ${b}"), interpolate first
  if (trimmed.includes('${')) {
    trimmed = interpolateString(trimmed, env, output, maestroCtx).trim();
  }

  if (trimmed === 'true') return true;
  if (
    trimmed === 'false' ||
    trimmed === '' ||
    trimmed === '0' ||
    trimmed === 'null' ||
    trimmed === 'undefined'
  ) {
    return false;
  }

  // Evaluate as JS expression in sandboxed VM; surface syntax/reference errors cleanly
  try {
    return Boolean(
      runInMaestroSandbox(
        `"use strict"; Boolean(${trimmed})`,
        env,
        output,
        maestroCtx,
        false
      )
    );
  } catch (err) {
    if (err instanceof MaestroInterpolationError) throw err;
    throw new MaestroInterpolationError(
      `Failed to evaluate Maestro boolean expression "${rawExpr}": ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

// ---------------------------------------------------------------------------
// Target Driver Interface & Local FrameLoop/QARunner Adapter
// ---------------------------------------------------------------------------

export interface MaestroLaunchAppOptions {
  appId?: string;
  clearState?: boolean;
  clearKeychain?: boolean;
  stopApp?: boolean;
  permissions?: Record<string, string>;
  arguments?: Record<string, unknown>;
}

export type MaestroOrientation =
  | 'portrait'
  | 'landscape'
  | 'portrait-upside-down'
  | 'landscape-left'
  | 'landscape-right';

export interface MaestroTargetDriver {
  platform: 'ios' | 'android';
  getScene(): Promise<SceneNode | null>;
  getAccessibilityTree(): Promise<AccessibilityNode | null>;
  getViewport(): Promise<{ width: number; height: number }>;
  stepFrame?(dtMs?: number): Promise<void>;
  getSceneHash?(): Promise<string>;
  getFrameNumber?(): Promise<number>;
  getConsoleLogs?(): Promise<string[]>;
  getRuntimeErrors?(): Promise<string[]>;
  tapPoint(x: number, y: number): Promise<void>;
  doubleTapPoint(x: number, y: number): Promise<void>;
  longPressPoint(x: number, y: number, durationMs?: number): Promise<void>;
  inputText(text: string, targetTestID?: string): Promise<void>;
  eraseText(charactersToErase: number): Promise<void>;
  pressKey(key: string): Promise<void>;
  hideKeyboard(): Promise<void>;
  scroll(direction: 'up' | 'down' | 'left' | 'right', distancePx?: number): Promise<void>;
  swipe(opts: {
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    durationMs?: number;
  }): Promise<void>;
  back(): Promise<void>;
  launchApp(opts?: MaestroLaunchAppOptions): Promise<void>;
  stopApp(appId?: string): Promise<void>;
  killApp(appId?: string): Promise<void>;
  openLink(url: string): Promise<void>;
  setLocation(latitude: number, longitude: number): Promise<void>;
  travel?(waypoints: Array<{ lat: number; lon: number }>, speed?: number): Promise<void>;
  setPermissions?(permissions: Record<string, string>): Promise<void>;
  setOrientation?(orientation: MaestroOrientation): Promise<void>;
  setAirplaneMode?(enabled: boolean): Promise<void>;
  clearState(appId?: string): Promise<void>;
  clearKeychain(): Promise<void>;
  addMedia(files: string[]): Promise<void>;
  takeScreenshot?(name: string): Promise<Uint8Array | string | null>;
}

export interface LocalMaestroDriverOptions {
  platform?: 'ios' | 'android';
  consoleLogs?: string[];
  getRuntimeErrors?: () => Promise<string[]> | string[];
  onLaunchApp?: (opts?: MaestroLaunchAppOptions) => Promise<void> | void;
  onStopApp?: (appId?: string) => Promise<void> | void;
  onKillApp?: (appId?: string) => Promise<void> | void;
  onOpenLink?: (url: string) => Promise<void> | void;
  onSetLocation?: (lat: number, lon: number) => Promise<void> | void;
  onTravel?: (waypoints: Array<{ lat: number; lon: number }>, speed?: number) => Promise<void> | void;
  onClearState?: (appId?: string) => Promise<void> | void;
  onClearKeychain?: () => Promise<void> | void;
  onAddMedia?: (files: string[]) => Promise<void> | void;
  onBack?: () => Promise<void> | void;
  onSetPermissions?: (permissions: Record<string, string>) => Promise<void> | void;
  onSetOrientation?: (orientation: MaestroOrientation) => Promise<void> | void;
  onSetAirplaneMode?: (enabled: boolean) => Promise<void> | void;
  onScreenshot?: (name: string, scene: SceneNode | null) => Promise<Uint8Array | string | null> | Uint8Array | string | null;
}

function findScrollableNode(root: SceneNode | null): SceneNode | null {
  if (!root) return null;
  if (root.type === 'ScrollView' || typeof root.onScroll === 'function') return root;
  for (const child of root.children ?? []) {
    const found = findScrollableNode(child);
    if (found) return found;
  }
  return null;
}

function findFocusedOrFirstInput(root: SceneNode | null, focusedTestId?: string | null): SceneNode | null {
  if (!root) return null;
  if (focusedTestId) {
    const byId = findNodeDFS(root, (n) => n.testID === focusedTestId);
    if (byId) return byId;
  }
  const focused = findNodeDFS(root, (n) => n.focused === true);
  if (focused) return focused;
  return findNodeDFS(
    root,
    (n) => n.type === 'TextInput' || n.type === 'TextField' || typeof n.onChangeText === 'function'
  );
}

function findNodeDFS(root: SceneNode | null, predicate: (node: SceneNode) => boolean): SceneNode | null {
  if (!root) return null;
  if (predicate(root)) return root;
  for (const child of root.children ?? []) {
    const found = findNodeDFS(child, predicate);
    if (found) return found;
  }
  return null;
}

/**
 * Adapts a local OpenPeach `QARunner` / `FrameLoop` to `MaestroTargetDriver`.
 */
export function createLocalMaestroDriver(
  qaRunner: QARunnerLike,
  options: LocalMaestroDriverOptions = {}
): MaestroTargetDriver {
  const platform: 'ios' | 'android' =
    options.platform ?? (qaRunner.loop.profile?.os === 'android' ? 'android' : 'ios');
  const consoleLogs = options.consoleLogs ?? [];

  return {
    platform,

    async getScene(): Promise<SceneNode | null> {
      return qaRunner.loop.scene;
    },

    async getAccessibilityTree(): Promise<AccessibilityNode | null> {
      return buildAccessibilityTree(qaRunner.loop.scene as unknown as LayoutNode | null);
    },

    async getViewport(): Promise<{ width: number; height: number }> {
      return {
        width: qaRunner.loop.profile?.width ?? 402,
        height: qaRunner.loop.profile?.height ?? 874,
      };
    },

    async stepFrame(dtMs?: number): Promise<void> {
      qaRunner.loop.step(dtMs);
    },

    async getSceneHash(): Promise<string> {
      return qaRunner.loop.computeSceneHash?.() ?? String(qaRunner.loop.frameNumber ?? 0);
    },

    async getFrameNumber(): Promise<number> {
      return qaRunner.loop.frameNumber ?? 0;
    },

    async getConsoleLogs(): Promise<string[]> {
      return [...consoleLogs];
    },

    async getRuntimeErrors(): Promise<string[]> {
      if (options.getRuntimeErrors) {
        return [...(await options.getRuntimeErrors())];
      }
      return [];
    },

    async tapPoint(x: number, y: number): Promise<void> {
      qaRunner.tap({ x, y });
    },

    async doubleTapPoint(x: number, y: number): Promise<void> {
      qaRunner.tap({ x, y });
      qaRunner.tap({ x, y });
    },

    async longPressPoint(x: number, y: number, durationMs = 600): Promise<void> {
      const startTs = qaRunner.loop.displayTimestampMs ?? 0;
      const holdMs = Math.max(500, durationMs);
      qaRunner.loop.enqueueInput({ type: 'pointerDown', x, y, timestampMs: startTs });
      qaRunner.loop.step(0);
      const steps = Math.max(2, Math.ceil(holdMs / 100));
      for (let i = 0; i < steps; i++) {
        qaRunner.loop.step(holdMs / steps);
      }
      qaRunner.loop.enqueueInput({
        type: 'pointerUp',
        x,
        y,
        timestampMs: qaRunner.loop.displayTimestampMs ?? startTs + holdMs,
      });
      qaRunner.loop.step(16);
    },

    async inputText(text: string, targetTestID?: string): Promise<void> {
      const node = findFocusedOrFirstInput(
        qaRunner.loop.scene,
        targetTestID ?? qaRunner.loop.focusedTestId
      );
      if (!node) {
        qaRunner.loop.enqueueInput({ type: 'text', value: text });
        qaRunner.loop.step();
        return;
      }
      const isPlaceholderOnly = Boolean(
        (node.style as Record<string, unknown> | undefined)?.__preferPlaceholder
      );
      const existing = !isPlaceholderOnly && typeof node.text === 'string' ? node.text : '';
      const nextText = `${existing}${text}`;
      if (node.testID) {
        qaRunner.typeText(node.testID, nextText);
      } else {
        node.text = nextText;
        node.onChangeText?.(nextText);
        qaRunner.loop.step();
      }
    },

    async eraseText(charactersToErase: number): Promise<void> {
      const count = Math.max(0, Math.floor(charactersToErase));
      const node = findFocusedOrFirstInput(qaRunner.loop.scene, qaRunner.loop.focusedTestId);
      if (!node) {
        for (let i = 0; i < Math.min(count, 50); i++) {
          qaRunner.loop.enqueueInput({ type: 'key', key: 'Backspace' });
        }
        qaRunner.loop.step();
        return;
      }
      const existing = typeof node.text === 'string' ? node.text : '';
      const nextText = count >= existing.length ? '' : existing.slice(0, existing.length - count);
      if (node.testID) {
        qaRunner.typeText(node.testID, nextText);
      } else {
        node.text = nextText;
        node.onChangeText?.(nextText);
        qaRunner.loop.step();
      }
    },

    async pressKey(key: string): Promise<void> {
      const normalized = key.trim();
      if (normalized.toLowerCase() === 'back') {
        await this.back();
        return;
      }
      qaRunner.loop.enqueueInput({ type: 'key', key: normalized });
      qaRunner.loop.step();
    },

    async hideKeyboard(): Promise<void> {
      if (typeof qaRunner.loop.dismissKeyboard === 'function') {
        qaRunner.loop.dismissKeyboard();
      } else {
        qaRunner.loop.enqueueInput({ type: 'blur' });
      }
      qaRunner.loop.step();
    },

    async scroll(
      direction: 'up' | 'down' | 'left' | 'right',
      distancePx = 240
    ): Promise<void> {
      const deltaY = direction === 'down' ? distancePx : direction === 'up' ? -distancePx : 0;
      const deltaX = direction === 'right' ? distancePx : direction === 'left' ? -distancePx : 0;
      const scrollNode = findScrollableNode(qaRunner.loop.scene);
      if (scrollNode) {
        if (deltaX !== 0) {
          scrollNode.onScroll?.(deltaY, deltaX);
          qaRunner.loop.step();
          return;
        }
        if (scrollNode.testID) {
          qaRunner.scroll(scrollNode.testID, deltaY);
          return;
        }
      }
      const vp = await this.getViewport();
      qaRunner.loop.enqueueInput({
        type: 'scroll',
        x: vp.width / 2,
        y: vp.height / 2,
        deltaY,
        deltaX,
      });
      qaRunner.loop.step();
    },

    async swipe(opts): Promise<void> {
      const durationMs = opts.durationMs ?? 200;
      const steps = 6;
      const dt = durationMs / steps;
      const startTs = qaRunner.loop.displayTimestampMs ?? 0;

      qaRunner.loop.enqueueInput({
        type: 'pointerDown',
        x: opts.startX,
        y: opts.startY,
        timestampMs: startTs,
      });
      qaRunner.loop.step(0);

      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        qaRunner.loop.enqueueInput({
          type: 'pointerMove',
          x: opts.startX + (opts.endX - opts.startX) * t,
          y: opts.startY + (opts.endY - opts.startY) * t,
          timestampMs: (qaRunner.loop.displayTimestampMs ?? startTs) + dt,
        });
        qaRunner.loop.step(dt);
      }

      qaRunner.loop.enqueueInput({
        type: 'pointerUp',
        x: opts.endX,
        y: opts.endY,
        timestampMs: (qaRunner.loop.displayTimestampMs ?? startTs) + dt,
      });
      qaRunner.loop.step(dt);

      const dy = opts.startY - opts.endY;
      const dx = opts.startX - opts.endX;
      const scrollNode = findScrollableNode(qaRunner.loop.scene);
      if (scrollNode && Math.abs(dy) >= Math.abs(dx) && Math.abs(dy) > 10) {
        if (scrollNode.testID) {
          qaRunner.scroll(scrollNode.testID, Math.round(dy));
        } else {
          scrollNode.onScroll?.(Math.round(dy));
          qaRunner.loop.step();
        }
      }
    },

    async back(): Promise<void> {
      if (options.onBack) {
        await options.onBack();
      } else {
        qaRunner.loop.enqueueInput({ type: 'key', key: 'Escape' });
      }
      qaRunner.loop.step();
    },

    async launchApp(opts?: MaestroLaunchAppOptions): Promise<void> {
      if (opts?.clearState) {
        await options.onClearState?.(opts.appId);
      }
      if (opts?.clearKeychain) {
        await options.onClearKeychain?.();
      }
      await options.onLaunchApp?.(opts);
      qaRunner.loop.step(0);
    },

    async stopApp(appId?: string): Promise<void> {
      await options.onStopApp?.(appId);
    },

    async killApp(appId?: string): Promise<void> {
      await options.onKillApp?.(appId);
    },

    async openLink(url: string): Promise<void> {
      await options.onOpenLink?.(url);
      qaRunner.loop.step(0);
    },

    async setLocation(latitude: number, longitude: number): Promise<void> {
      await options.onSetLocation?.(latitude, longitude);
    },

    ...(options.onTravel
      ? {
          async travel(waypoints: Array<{ lat: number; lon: number }>, speed?: number): Promise<void> {
            await options.onTravel!(waypoints, speed);
          },
        }
      : {}),

    async setPermissions(permissions: Record<string, string>): Promise<void> {
      await options.onSetPermissions?.(permissions);
    },

    async setOrientation(orientation: MaestroOrientation): Promise<void> {
      const profile = qaRunner.loop.profile;
      if (profile) {
        const isLandscape =
          orientation === 'landscape' ||
          orientation === 'landscape-left' ||
          orientation === 'landscape-right';
        if (isLandscape && profile.width < profile.height) {
          qaRunner.loop.profile = { ...profile, width: profile.height, height: profile.width };
        } else if (!isLandscape && profile.width > profile.height) {
          qaRunner.loop.profile = { ...profile, width: profile.height, height: profile.width };
        }
      }
      await options.onSetOrientation?.(orientation);
      qaRunner.loop.step(0);
    },

    ...(options.onSetAirplaneMode
      ? {
          async setAirplaneMode(enabled: boolean): Promise<void> {
            await options.onSetAirplaneMode!(enabled);
          },
        }
      : {}),

    async clearState(appId?: string): Promise<void> {
      await options.onClearState?.(appId);
    },

    async clearKeychain(): Promise<void> {
      await options.onClearKeychain?.();
    },

    async addMedia(files: string[]): Promise<void> {
      await options.onAddMedia?.(files);
    },

    async takeScreenshot(name: string): Promise<Uint8Array | string | null> {
      if (options.onScreenshot) {
        return options.onScreenshot(name, qaRunner.loop.scene);
      }
      return null;
    },
  };
}

// ---------------------------------------------------------------------------
// Scene Matching for Maestro Selectors
// ---------------------------------------------------------------------------

interface MaestroSelector {
  text?: string;
  id?: string;
  point?: string;
  index?: number;
  optional?: boolean;
  retryTapIfNoChange?: boolean;
  enabled?: boolean;
  selected?: boolean;
  checked?: boolean;
  focused?: boolean;
  childOf?: MaestroSelector;
  containsChild?: MaestroSelector;
  below?: MaestroSelector;
  above?: MaestroSelector;
  leftOf?: MaestroSelector;
  rightOf?: MaestroSelector;
}

interface MatchedSceneEntry {
  node: SceneNode;
  ancestors: SceneNode[];
  rect: Rect;
  visiblePercent: number;
}

function coerceNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function coerceBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
  }
  return undefined;
}

function normalizeSelector(raw: unknown): MaestroSelector {
  if (typeof raw === 'string' || typeof raw === 'number') {
    return { text: String(raw) };
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    return {
      text: obj.text !== undefined && obj.text !== null ? String(obj.text) : undefined,
      id: obj.id !== undefined && obj.id !== null ? String(obj.id) : undefined,
      point: obj.point !== undefined && obj.point !== null ? String(obj.point) : undefined,
      index: coerceNumber(obj.index),
      optional: coerceBoolean(obj.optional),
      retryTapIfNoChange: coerceBoolean(obj.retryTapIfNoChange),
      enabled: coerceBoolean(obj.enabled),
      selected: coerceBoolean(obj.selected),
      checked: coerceBoolean(obj.checked),
      focused: coerceBoolean(obj.focused),
      childOf: obj.childOf !== undefined ? normalizeSelector(obj.childOf) : undefined,
      containsChild:
        obj.containsChild !== undefined ? normalizeSelector(obj.containsChild) : undefined,
      below: obj.below !== undefined ? normalizeSelector(obj.below) : undefined,
      above: obj.above !== undefined ? normalizeSelector(obj.above) : undefined,
      leftOf: obj.leftOf !== undefined ? normalizeSelector(obj.leftOf) : undefined,
      rightOf: obj.rightOf !== undefined ? normalizeSelector(obj.rightOf) : undefined,
    };
  }
  return {};
}

function matchesMaestroPattern(candidate: string | undefined, pattern: string): boolean {
  if (typeof candidate !== 'string') return false;
  if (candidate === pattern) return true;
  try {
    const rx = new RegExp(`^(?:${pattern})$`, 's');
    return rx.test(candidate);
  } catch {
    return false;
  }
}

function getMaestroNodeTexts(node: SceneNode): string[] {
  const texts: string[] = [];
  if (typeof node.text === 'string') texts.push(node.text);
  if (typeof node.accessibilityLabel === 'string') texts.push(node.accessibilityLabel);
  if (typeof node.placeholder === 'string') texts.push(node.placeholder);
  if (typeof node.semantics?.title === 'string') texts.push(node.semantics.title);
  if (typeof node.semantics?.textValue === 'string') texts.push(node.semantics.textValue);
  return texts;
}

function getPrimaryNodeText(node: SceneNode): string {
  if (typeof node.text === 'string') return node.text;
  if (typeof node.semantics?.textValue === 'string') return node.semantics.textValue;
  if (typeof node.accessibilityLabel === 'string') return node.accessibilityLabel;
  for (const child of node.children ?? []) {
    const nested = getPrimaryNodeText(child);
    if (nested.length > 0) return nested;
  }
  return '';
}

function intersectRects(a: Rect, b: Rect): Rect {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function computeVisiblePercentInScene(
  root: SceneNode,
  node: SceneNode,
  ancestors: readonly SceneNode[],
  viewport: { width: number; height: number }
): { rect: Rect; visiblePercent: number } {
  const chain = [...ancestors, node];
  for (const n of chain) {
    if (n.style?.hidden === true) {
      const fallback = n.presentationRect ?? n.modelRect ?? { x: 0, y: 0, width: 0, height: 0 };
      return { rect: fallback, visiblePercent: 0 };
    }
    const opacity = n.presentationTransform?.opacity ?? n.style?.opacity ?? 1;
    if (typeof opacity === 'number' && opacity <= 0.01) {
      const fallback = n.presentationRect ?? n.modelRect ?? { x: 0, y: 0, width: 0, height: 0 };
      return { rect: fallback, visiblePercent: 0 };
    }
  }

  const rawRect = node.presentationRect ?? node.modelRect;
  if (!rawRect) {
    return { rect: { x: 0, y: 0, width: 0, height: 0 }, visiblePercent: 100 };
  }
  const rect = getVisualRectInScene(root as any, node as any) ?? rawRect;
  const area = rect.width * rect.height;
  if (area <= 0) {
    return { rect, visiblePercent: 0 };
  }

  let clipRect: Rect = { x: 0, y: 0, width: viewport.width, height: viewport.height };
  for (const anc of ancestors) {
    if (anc.type === 'ScrollView' || anc.style?.overflow === 'hidden' || anc.style?.overflow === 'scroll') {
      const ancRect = getVisualRectInScene(root as any, anc as any) ?? anc.presentationRect ?? anc.modelRect;
      if (ancRect && ancRect.width > 0 && ancRect.height > 0) {
        clipRect = intersectRects(clipRect, ancRect);
      }
    }
  }

  const visible = intersectRects(rect, clipRect);
  const pct = ((visible.width * visible.height) / area) * 100;
  return { rect, visiblePercent: pct };
}

function collectAllSceneEntries(
  root: SceneNode | null,
  viewport: { width: number; height: number }
): MatchedSceneEntry[] {
  if (!root) return [];
  const entries: MatchedSceneEntry[] = [];
  const visit = (node: SceneNode, ancestors: SceneNode[]): void => {
    const { rect, visiblePercent } = computeVisiblePercentInScene(root, node, ancestors, viewport);
    entries.push({ node, ancestors: [...ancestors], rect, visiblePercent });
    if (node.children && node.children.length > 0) {
      ancestors.push(node);
      for (const child of node.children) {
        visit(child, ancestors);
      }
      ancestors.pop();
    }
  };
  visit(root, []);
  return entries;
}

function matchesBasicSelector(entry: MatchedSceneEntry, selector: MaestroSelector): boolean {
  const { node } = entry;
  if (selector.id !== undefined) {
    if (!matchesMaestroPattern(node.testID, selector.id)) return false;
  }
  if (selector.text !== undefined) {
    const texts = getMaestroNodeTexts(node);
    if (!texts.some((t) => matchesMaestroPattern(t, selector.text!))) return false;
  }
  if (selector.enabled !== undefined) {
    const isEnabled =
      node.enabled !== false &&
      node.disabled !== true &&
      node.accessibilityState?.disabled !== true &&
      node.semantics?.disabled !== true;
    if (isEnabled !== selector.enabled) return false;
  }
  if (selector.selected !== undefined) {
    const isSel = node.selected === true || node.accessibilityState?.selected === true;
    if (isSel !== selector.selected) return false;
  }
  if (selector.checked !== undefined) {
    const isChk =
      node.checked === true ||
      node.isOn === true ||
      node.accessibilityState?.checked === true ||
      node.semantics?.boolValue === true;
    if (isChk !== selector.checked) return false;
  }
  if (selector.focused !== undefined) {
    if (Boolean(node.focused) !== selector.focused) return false;
  }
  return true;
}

function resolveMaestroSelectorMatches(
  root: SceneNode | null,
  viewport: { width: number; height: number },
  selector: MaestroSelector,
  minVisiblePercent = 1
): MatchedSceneEntry[] {
  const all = collectAllSceneEntries(root, viewport);

  const matchEntries = (sel: MaestroSelector, requireVisible: boolean): MatchedSceneEntry[] => {
    let candidates = all.filter(
      (e) =>
        (!requireVisible || e.visiblePercent >= minVisiblePercent) &&
        matchesBasicSelector(e, sel)
    );

    if (sel.childOf) {
      const parents = new Set(matchEntries(sel.childOf, false).map((e) => e.node));
      candidates = candidates.filter((e) => e.ancestors.some((a) => parents.has(a)));
    }
    if (sel.containsChild) {
      const children = matchEntries(sel.containsChild, false);
      candidates = candidates.filter((e) =>
        children.some((c) => c.ancestors.includes(e.node))
      );
    }
    if (sel.below) {
      const anchors = matchEntries(sel.below, false);
      candidates = candidates.filter((e) =>
        anchors.some((a) => e.rect.y >= a.rect.y + a.rect.height - 1)
      );
    }
    if (sel.above) {
      const anchors = matchEntries(sel.above, false);
      candidates = candidates.filter((e) =>
        anchors.some((a) => e.rect.y + e.rect.height <= a.rect.y + 1)
      );
    }
    if (sel.leftOf) {
      const anchors = matchEntries(sel.leftOf, false);
      candidates = candidates.filter((e) =>
        anchors.some((a) => e.rect.x + e.rect.width <= a.rect.x + 1)
      );
    }
    if (sel.rightOf) {
      const anchors = matchEntries(sel.rightOf, false);
      candidates = candidates.filter((e) =>
        anchors.some((a) => e.rect.x >= a.rect.x + a.rect.width - 1)
      );
    }

    return candidates;
  };

  return matchEntries(selector, minVisiblePercent > 0);
}

function parsePointCoordinate(
  spec: string,
  viewport: { width: number; height: number }
): { x: number; y: number } {
  const parts = spec.split(',').map((p) => p.trim());
  if (parts.length !== 2) {
    throw new Error(`Invalid Maestro point coordinate "${spec}" (expected "x, y" or "x%, y%")`);
  }
  const parseAxis = (raw: string, size: number): number => {
    if (raw.endsWith('%')) {
      const pct = Number.parseFloat(raw.slice(0, -1));
      if (!Number.isFinite(pct)) {
        throw new Error(`Invalid percentage coordinate "${raw}"`);
      }
      return (size * pct) / 100;
    }
    const px = Number.parseFloat(raw);
    if (!Number.isFinite(px)) {
      throw new Error(`Invalid coordinate "${raw}"`);
    }
    return px;
  };
  return {
    x: parseAxis(parts[0]!, viewport.width),
    y: parseAxis(parts[1]!, viewport.height),
  };
}

function parseLatLonPoint(raw: string): { lat: number; lon: number } {
  const parts = raw.split(',').map((p) => Number.parseFloat(p.trim()));
  if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    throw new Error(`Invalid travel waypoint "${raw}" (expected "latitude, longitude")`);
  }
  return { lat: parts[0]!, lon: parts[1]! };
}

// ---------------------------------------------------------------------------
// Failure Bundle Writer
// ---------------------------------------------------------------------------

export interface FailureBundleOptions {
  flowName: string;
  stepIndex: number;
  verb: string;
  args: unknown;
  error: Error | string;
  scene: SceneNode | null;
  a11yTree: AccessibilityNode | null;
  consoleLogs?: string[];
  screenshotPng?: Uint8Array | null;
  trace?: MaestroStepResult[];
  outDir?: string;
}

export interface FailureBundleInfo {
  dir: string;
  files: {
    screenshot?: string;
    sceneTree: string;
    a11yTree: string;
    consoleLog: string;
    errorJson: string;
  };
}

function sanitizeForJson(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (typeof value !== 'object') return value;
  if (value instanceof Uint8Array) {
    return { __bytes: value.byteLength };
  }
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForJson(item, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'function' || typeof v === 'symbol') continue;
    out[k] = sanitizeForJson(v, seen);
  }
  return out;
}

/**
 * Writes a self-contained failure bundle directory (`screenshot.png`, `scene-tree.json`,
 * `a11y-tree.json`, `console.log`, `error.json`).
 */
export function writeFailureBundle(opts: FailureBundleOptions): FailureBundleInfo {
  const slug = opts.flowName.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'flow';
  const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const parentDir = opts.outDir
    ? path.resolve(opts.outDir)
    : path.join(os.tmpdir(), 'openpeach-flow');
  const bundleDir = path.join(parentDir, `${slug}-${uniqueSuffix}`);
  fs.mkdirSync(bundleDir, { recursive: true });

  const sceneTreePath = path.join(bundleDir, 'scene-tree.json');
  const a11yTreePath = path.join(bundleDir, 'a11y-tree.json');
  const consoleLogPath = path.join(bundleDir, 'console.log');
  const errorJsonPath = path.join(bundleDir, 'error.json');

  fs.writeFileSync(
    sceneTreePath,
    JSON.stringify(sanitizeForJson(opts.scene), null, 2),
    'utf8'
  );
  fs.writeFileSync(
    a11yTreePath,
    JSON.stringify(opts.a11yTree ?? null, null, 2),
    'utf8'
  );
  fs.writeFileSync(consoleLogPath, (opts.consoleLogs ?? []).join('\n'), 'utf8');

  const errObj = opts.error instanceof Error ? opts.error : new Error(String(opts.error));
  fs.writeFileSync(
    errorJsonPath,
    JSON.stringify(
      {
        flow: opts.flowName,
        stepIndex: opts.stepIndex,
        verb: opts.verb,
        args: sanitizeForJson(opts.args),
        message: errObj.message,
        stack: errObj.stack,
        timestamp: new Date().toISOString(),
        trace: opts.trace ?? [],
      },
      null,
      2
    ),
    'utf8'
  );

  let screenshotPath: string | undefined;
  if (opts.screenshotPng && opts.screenshotPng.byteLength > 0) {
    screenshotPath = path.join(bundleDir, 'screenshot.png');
    fs.writeFileSync(screenshotPath, opts.screenshotPng);
  }

  return {
    dir: bundleDir,
    files: {
      ...(screenshotPath ? { screenshot: screenshotPath } : {}),
      sceneTree: sceneTreePath,
      a11yTree: a11yTreePath,
      consoleLog: consoleLogPath,
      errorJson: errorJsonPath,
    },
  };
}

// ---------------------------------------------------------------------------
// MaestroRunner Execution Engine
// ---------------------------------------------------------------------------

export interface MaestroStepResult {
  index: number;
  verb: string;
  args: unknown;
  status: 'passed' | 'failed' | 'skipped';
  durationMs: number;
  frameNumber?: number;
  frameTimingMs?: number;
  runtimeErrors?: string[];
  warning?: string;
  error?: string;
  details?: Record<string, unknown>;
  children?: MaestroStepResult[];
}

export interface MaestroFlowTelemetry {
  totalSteps: number;
  avgStepMs: number;
  maxStepMs: number;
  totalRuntimeErrors: number;
}

export interface MaestroPassAtK {
  attempts: number;
  passedAttempts: number;
  passRate: number;
}

export interface MaestroFlowResult {
  name: string;
  filePath?: string;
  passed: boolean;
  durationMs: number;
  steps: MaestroStepResult[];
  output: Record<string, unknown>;
  warnings: string[];
  error?: string;
  failureBundle?: FailureBundleInfo;
  attempts?: number;
  flaky?: boolean;
  passAtK?: MaestroPassAtK;
  runtimeErrors?: string[];
  telemetry?: MaestroFlowTelemetry;
}

export interface MaestroSuiteResult {
  passed: boolean;
  durationMs: number;
  totalFlows: number;
  passedFlows: number;
  failedFlows: number;
  skippedFlows: number;
  flakyFlows?: number;
  retriesConfigured?: number;
  flows: MaestroFlowResult[];
}

export interface MaestroRunnerOptions {
  driver: MaestroTargetDriver;
  env?: Record<string, string>;
  workspaceRoot?: string;
  screenshotsDir?: string;
  failureOutDir?: string;
  writeFailureBundleOnError?: boolean;
  maxRepeatIterations?: number;
  maxScrollIterations?: number;
  defaultWaitTimeoutMs?: number;
  deterministicWait?: boolean;
  /** Optional Mulberry32 seed for deterministic `inputRandom*` verbs. */
  seed?: number;
  /** Optional NetworkReplayTape backing synchronous `http.get`/`http.post` in `evalScript`/`runScript`. */
  networkTape?: NetworkReplayTape;
  /** Optional custom synchronous HTTP handler for `evalScript`/`runScript`. */
  httpHandler?: MaestroSandboxHttpHandler;
  /** Number of retry attempts after an initial flow failure (default 0). Tracks `flaky` and `passAtK`. */
  retries?: number;
  renderScreenshot?: (scene: SceneNode | null) => Promise<Uint8Array | null> | Uint8Array | null;
}

function extractCommandVerbAndArgs(cmd: MaestroCommand): { verb: string; rawArgs: unknown } {
  if (typeof cmd === 'string') {
    return { verb: cmd.trim(), rawArgs: undefined };
  }
  const keys = Object.keys(cmd);
  if (keys.length === 0) {
    throw new Error('Empty Maestro command object');
  }
  const verb = keys[0]!;
  return { verb, rawArgs: cmd[verb] };
}

function randomDigits(len: number, nextRand: () => number): string {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += String(Math.floor(nextRand() * 10));
  }
  return out;
}

function randomAlphaNum(len: number, nextRand: () => number): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(nextRand() * chars.length)]!;
  }
  return out;
}

const SAMPLE_FIRST_NAMES = ['Alex', 'Jordan', 'Taylor', 'Morgan', 'Casey', 'Riley', 'Quinn', 'Avery'];
const SAMPLE_LAST_NAMES = ['Park', 'Kim', 'Chen', 'Patel', 'Garcia', 'Miller', 'Brooks', 'Rivera'];

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class MaestroRunner {
  readonly driver: MaestroTargetDriver;
  private readonly baseEnv: Record<string, string>;
  private readonly workspaceRoot: string | undefined;
  private readonly screenshotsDir: string | undefined;
  private readonly failureOutDir: string | undefined;
  private readonly writeFailureBundleOnError: boolean;
  private readonly maxRepeatIterations: number;
  private readonly maxScrollIterations: number;
  private readonly defaultWaitTimeoutMs: number;
  private readonly deterministicWait: boolean;
  private readonly seed: number | undefined;
  private readonly httpHandler: MaestroSandboxHttpHandler | undefined;
  private readonly networkTape: NetworkReplayTape | undefined;
  private readonly retries: number;
  private readonly renderScreenshot?: (
    scene: SceneNode | null
  ) => Promise<Uint8Array | null> | Uint8Array | null;
  private prngNext: () => number;
  private airplaneModeState = false;

  constructor(options: MaestroRunnerOptions) {
    this.driver = options.driver;
    this.baseEnv = { ...(options.env ?? {}) };
    this.workspaceRoot = options.workspaceRoot ? path.resolve(options.workspaceRoot) : undefined;
    this.screenshotsDir = options.screenshotsDir;
    this.failureOutDir = options.failureOutDir;
    this.writeFailureBundleOnError = options.writeFailureBundleOnError ?? true;
    this.maxRepeatIterations = options.maxRepeatIterations ?? 100;
    this.maxScrollIterations = options.maxScrollIterations ?? 40;
    this.defaultWaitTimeoutMs = options.defaultWaitTimeoutMs ?? 3000;
    this.deterministicWait = options.deterministicWait ?? false;
    this.seed = options.seed;
    this.httpHandler = options.httpHandler;
    this.networkTape = options.networkTape;
    this.retries =
      typeof options.retries === 'number' && Number.isFinite(options.retries) && options.retries > 0
        ? Math.floor(options.retries)
        : 0;
    this.renderScreenshot = options.renderScreenshot;
    this.prngNext =
      this.seed !== undefined ? createMulberry32(this.seed).next : () => Math.random();
  }

  private resetPrngForFlow(attemptOffset = 0): void {
    if (this.seed !== undefined) {
      this.prngNext = createMulberry32((this.seed + attemptOffset) >>> 0).next;
    } else {
      this.prngNext = () => Math.random();
    }
  }

  async runFlowFile(
    filePath: string,
    extraEnv: Record<string, string> = {},
    confinementRoot?: string
  ): Promise<MaestroFlowResult> {
    const resolved = path.resolve(filePath);
    const source = fs.readFileSync(resolved, 'utf8');
    const parsed = parseMaestroYaml(source, resolved);
    return this.runParsedFlow(parsed, extraEnv, confinementRoot);
  }

  async runYaml(
    source: string,
    options: { name?: string; filePath?: string; env?: Record<string, string> } = {}
  ): Promise<MaestroFlowResult> {
    const parsed = parseMaestroYaml(source, options.filePath);
    if (options.name && !parsed.name) {
      parsed.name = options.name;
    }
    return this.runParsedFlow(parsed, options.env ?? {});
  }

  async runWorkspace(
    dirOrFile: string,
    options: DiscoverMaestroWorkspaceOptions & { env?: Record<string, string>; retries?: number } = {}
  ): Promise<MaestroSuiteResult> {
    const startedAt = Date.now();
    const workspace = discoverMaestroWorkspace(dirOrFile, options);
    const flowResults: MaestroFlowResult[] = [];
    let skippedFlows = 0;
    const effectiveRetries =
      typeof options.retries === 'number' && Number.isFinite(options.retries) && options.retries >= 0
        ? Math.floor(options.retries)
        : this.retries;

    for (let i = 0; i < workspace.flows.length; i++) {
      const flowFile = workspace.flows[i]!;
      const mergedEnv = {
        ...(workspace.config.env ?? {}),
        ...(options.env ?? {}),
      };
      const resolved = path.resolve(flowFile);
      const parsed = parseMaestroYaml(fs.readFileSync(resolved, 'utf8'), resolved);
      const res = await this.runParsedFlowWithRetries(
        parsed,
        mergedEnv,
        workspace.rootDir,
        effectiveRetries
      );
      flowResults.push(res);

      if (!res.passed && !workspace.continueOnFailure) {
        skippedFlows = workspace.flows.length - i - 1;
        break;
      }
    }

    const passedFlows = flowResults.filter((f) => f.passed).length;
    const failedFlows = flowResults.filter((f) => !f.passed).length;
    const flakyFlows = flowResults.filter((f) => f.flaky === true).length;

    return {
      passed: failedFlows === 0,
      durationMs: Date.now() - startedAt,
      totalFlows: workspace.flows.length,
      passedFlows,
      failedFlows,
      skippedFlows,
      flakyFlows,
      retriesConfigured: effectiveRetries,
      flows: flowResults,
    };
  }

  async runParsedFlow(
    flow: ParsedMaestroFlow,
    extraEnv: Record<string, string> = {},
    confinementRoot?: string
  ): Promise<MaestroFlowResult> {
    return this.runParsedFlowWithRetries(flow, extraEnv, confinementRoot, this.retries);
  }

  private async runParsedFlowWithRetries(
    flow: ParsedMaestroFlow,
    extraEnv: Record<string, string>,
    confinementRoot: string | undefined,
    retries: number
  ): Promise<MaestroFlowResult> {
    const maxAttempts = Math.max(1, retries + 1);
    let attempts = 0;
    let passedAttempts = 0;
    let lastResult: MaestroFlowResult | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      attempts++;
      this.resetPrngForFlow(attempt);
      if (attempt > 0) {
        await this.driver.launchApp({ appId: flow.appId, clearState: true }).catch(() => {});
      }
      const isFinalAttempt = attempt === maxAttempts - 1;
      const res = await this.runParsedFlowOnce(flow, extraEnv, confinementRoot, isFinalAttempt);
      lastResult = res;
      if (res.passed) {
        passedAttempts++;
        break;
      }
    }

    const finalRes = lastResult!;
    const flaky = finalRes.passed && attempts > 1;
    return {
      ...finalRes,
      attempts,
      flaky,
      passAtK: {
        attempts,
        passedAttempts,
        passRate: attempts > 0 ? Math.round((passedAttempts / attempts) * 10000) / 10000 : 0,
      },
    };
  }

  private async runParsedFlowOnce(
    flow: ParsedMaestroFlow,
    extraEnv: Record<string, string> = {},
    confinementRoot?: string,
    allowFailureBundle = true
  ): Promise<MaestroFlowResult> {
    const startedAt = Date.now();
    const flowName =
      flow.name ??
      (flow.filePath ? path.basename(flow.filePath).replace(/\.ya?ml$/i, '') : 'maestro-flow');
    const output: Record<string, unknown> = {};
    const maestroCtx: MaestroRuntimeContext = {
      copiedText: '',
      platform: this.driver.platform,
    };
    const env: Record<string, unknown> = {
      ...this.baseEnv,
      ...flow.env,
      ...extraEnv,
    };
    const steps: MaestroStepResult[] = [];
    const warnings: string[] = [];
    const allRuntimeErrors: string[] = [];
    let flowError: Error | null = null;
    let failedStep: { index: number; verb: string; args: unknown } | null = null;
    const baseDir = flow.filePath ? path.dirname(path.resolve(flow.filePath)) : process.cwd();
    const rootDir = this.workspaceRoot ?? (confinementRoot ? path.resolve(confinementRoot) : baseDir);

    const readDriverErrors = async (): Promise<string[]> => {
      try {
        return (await this.driver.getRuntimeErrors?.()) ?? [];
      } catch {
        return [];
      }
    };

    const runStepWithTelemetry = async (
      cmd: MaestroCommand,
      stepIdx: number
    ): Promise<MaestroStepResult> => {
      const prevDriverErrCount = (await readDriverErrors()).length;
      const stepRejections: string[] = [];
      const onRejection = (reason: unknown) => {
        stepRejections.push(reason instanceof Error ? reason.message : String(reason));
      };
      if (typeof process !== 'undefined' && typeof process.on === 'function') {
        process.on('unhandledRejection', onRejection);
      }
      const t0 = performance.now();
      try {
        const res = await this.executeCommand(
          cmd,
          stepIdx,
          env,
          output,
          maestroCtx,
          baseDir,
          rootDir,
          warnings,
          0
        );
        const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
        const postDriverErrors = await readDriverErrors();
        const newDriverErrors = postDriverErrors.slice(prevDriverErrCount);
        const stepErrors = [...newDriverErrors, ...stepRejections];
        if (stepErrors.length > 0) {
          allRuntimeErrors.push(...stepErrors);
        }
        const frameNumber = await this.driver.getFrameNumber?.().catch(() => undefined);
        return {
          ...res,
          frameTimingMs: elapsedMs,
          ...(frameNumber !== undefined ? { frameNumber } : {}),
          ...(stepErrors.length > 0 ? { runtimeErrors: stepErrors } : {}),
        };
      } finally {
        if (typeof process !== 'undefined' && typeof process.off === 'function') {
          process.off('unhandledRejection', onRejection);
        }
      }
    };

    try {
      for (let i = 0; i < flow.onFlowStart.length; i++) {
        const res = await runStepWithTelemetry(flow.onFlowStart[i]!, i);
        steps.push(res);
      }

      for (let i = 0; i < flow.commands.length; i++) {
        const cmd = flow.commands[i]!;
        const { verb, rawArgs } = extractCommandVerbAndArgs(cmd);
        const t0 = performance.now();
        try {
          const res = await runStepWithTelemetry(cmd, steps.length);
          steps.push(res);
        } catch (err) {
          const errObj = err instanceof Error ? err : new Error(String(err));
          const stepIndex = steps.length;
          const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
          const frameNumber = await this.driver.getFrameNumber?.().catch(() => undefined);
          steps.push({
            index: stepIndex,
            verb,
            args: rawArgs,
            status: 'failed',
            durationMs: Math.round(elapsedMs),
            frameTimingMs: elapsedMs,
            ...(frameNumber !== undefined ? { frameNumber } : {}),
            error: errObj.message,
          });
          flowError = errObj;
          failedStep = { index: stepIndex, verb, args: rawArgs };
          break;
        }
      }
    } catch (err) {
      flowError = err instanceof Error ? err : new Error(String(err));
      if (!failedStep) {
        failedStep = { index: steps.length, verb: 'onFlowStart', args: undefined };
      }
    } finally {
      for (let i = 0; i < flow.onFlowComplete.length; i++) {
        try {
          const res = await runStepWithTelemetry(flow.onFlowComplete[i]!, steps.length);
          steps.push(res);
        } catch (hookErr) {
          warnings.push(
            `onFlowComplete hook failed: ${
              hookErr instanceof Error ? hookErr.message : String(hookErr)
            }`
          );
        }
      }
    }

    let failureBundle: FailureBundleInfo | undefined;
    if (flowError && this.writeFailureBundleOnError && allowFailureBundle) {
      const scene = await this.driver.getScene().catch(() => null);
      const a11yTree = await this.driver.getAccessibilityTree().catch(() => null);
      const logs = (await this.driver.getConsoleLogs?.().catch(() => [])) ?? [];
      let screenshotPng: Uint8Array | null = null;
      if (this.renderScreenshot) {
        screenshotPng = await this.renderScreenshot(scene);
      } else if (this.driver.takeScreenshot) {
        const shot = await this.driver.takeScreenshot('failure').catch(() => null);
        if (shot instanceof Uint8Array) screenshotPng = shot;
      }
      failureBundle = writeFailureBundle({
        flowName,
        stepIndex: failedStep?.index ?? 0,
        verb: failedStep?.verb ?? 'unknown',
        args: failedStep?.args,
        error: flowError,
        scene,
        a11yTree,
        consoleLogs: logs,
        screenshotPng,
        trace: steps,
        outDir: this.failureOutDir,
      });
    }

    const stepTimings = steps.map((s) => s.frameTimingMs ?? s.durationMs);
    const avgStepMs =
      stepTimings.length > 0
        ? Math.round((stepTimings.reduce((a, b) => a + b, 0) / stepTimings.length) * 100) / 100
        : 0;
    const maxStepMs =
      stepTimings.length > 0 ? Math.round(Math.max(...stepTimings) * 100) / 100 : 0;

    return {
      name: flowName,
      ...(flow.filePath ? { filePath: flow.filePath } : {}),
      passed: flowError === null,
      durationMs: Date.now() - startedAt,
      steps,
      output,
      warnings,
      ...(allRuntimeErrors.length > 0 ? { runtimeErrors: allRuntimeErrors } : {}),
      telemetry: {
        totalSteps: steps.length,
        avgStepMs,
        maxStepMs,
        totalRuntimeErrors: allRuntimeErrors.length,
      },
      ...(flowError ? { error: flowError.message } : {}),
      ...(failureBundle ? { failureBundle } : {}),
    };
  }

  private async evaluateConditionBlock(
    when: Record<string, unknown>,
    env: Record<string, unknown>,
    output: Record<string, unknown>,
    maestroCtx: MaestroRuntimeContext
  ): Promise<boolean> {
    if (when.platform !== undefined) {
      const expectedPlatform = String(
        interpolateMaestroValue(when.platform, env, output, maestroCtx)
      )
        .trim()
        .toLowerCase();
      if (expectedPlatform !== this.driver.platform.toLowerCase()) {
        return false;
      }
    }

    if (when.true !== undefined) {
      if (!evaluateMaestroBooleanExpr(when.true, env, output, maestroCtx)) {
        return false;
      }
    }

    if (when.visible !== undefined) {
      const sel = normalizeSelector(
        interpolateMaestroValue(when.visible, env, output, maestroCtx)
      );
      const scene = await this.driver.getScene();
      const vp = await this.driver.getViewport();
      const matches = resolveMaestroSelectorMatches(scene, vp, sel, 1);
      if (matches.length === 0) return false;
    }

    if (when.notVisible !== undefined) {
      const sel = normalizeSelector(
        interpolateMaestroValue(when.notVisible, env, output, maestroCtx)
      );
      const scene = await this.driver.getScene();
      const vp = await this.driver.getViewport();
      const matches = resolveMaestroSelectorMatches(scene, vp, sel, 1);
      if (matches.length > 0) return false;
    }

    return true;
  }

  private async resolveTapTarget(
    selector: MaestroSelector,
    verb: string
  ): Promise<{ x: number; y: number; entry?: MatchedSceneEntry } | null> {
    const vp = await this.driver.getViewport();
    const hasElementCriteria =
      selector.id !== undefined ||
      selector.text !== undefined ||
      selector.childOf !== undefined ||
      selector.containsChild !== undefined ||
      selector.below !== undefined ||
      selector.above !== undefined ||
      selector.leftOf !== undefined ||
      selector.rightOf !== undefined;

    if (selector.point && !hasElementCriteria) {
      const pt = parsePointCoordinate(selector.point, vp);
      return pt;
    }

    const scene = await this.driver.getScene();
    const matches = resolveMaestroSelectorMatches(scene, vp, selector, 1);
    const idx = selector.index ?? 0;
    const hit = matches[idx];
    if (!hit) {
      if (selector.optional) return null;
      throw new Error(
        `Maestro.${verb}: element matching ${JSON.stringify(selector)} not found`
      );
    }

    // Element-relative point when both element matcher (`id`/`text`/...) and `point` are present
    if (selector.point) {
      const rel = parsePointCoordinate(selector.point, {
        width: hit.rect.width,
        height: hit.rect.height,
      });
      return {
        x: hit.rect.x + rel.x,
        y: hit.rect.y + rel.y,
        entry: hit,
      };
    }

    return {
      x: hit.rect.x + hit.rect.width / 2,
      y: hit.rect.y + hit.rect.height / 2,
      entry: hit,
    };
  }

  private async executeCommand(
    cmd: MaestroCommand,
    stepIndex: number,
    env: Record<string, unknown>,
    output: Record<string, unknown>,
    maestroCtx: MaestroRuntimeContext,
    baseDir: string,
    confinementRoot: string,
    warnings: string[],
    depth: number
  ): Promise<MaestroStepResult> {
    if (depth > 32) {
      throw new Error('MaestroRunner: maximum subflow/repeat nesting depth (32) exceeded');
    }

    const stepStart = Date.now();
    const { verb, rawArgs } = extractCommandVerbAndArgs(cmd);

    // Defer interpolation for verbs that evaluate raw JS or lazily interpolate inner blocks
    const deferInterpolation =
      verb === 'evalScript' ||
      verb === 'assertTrue' ||
      verb === 'runFlow' ||
      verb === 'repeat';

    const args = deferInterpolation
      ? rawArgs
      : interpolateMaestroValue(rawArgs, env, output, maestroCtx);

    const done = (
      extra: Partial<Omit<MaestroStepResult, 'index' | 'verb' | 'args' | 'durationMs'>> = {}
    ): MaestroStepResult => ({
      index: stepIndex,
      verb,
      args,
      status: extra.status ?? 'passed',
      durationMs: Date.now() - stepStart,
      ...(extra.warning ? { warning: extra.warning } : {}),
      ...(extra.error ? { error: extra.error } : {}),
      ...(extra.details ? { details: extra.details } : {}),
      ...(extra.children ? { children: extra.children } : {}),
    });

    switch (verb) {
      case 'launchApp': {
        let opts: MaestroLaunchAppOptions = {};
        if (typeof args === 'string') {
          opts = { appId: args };
        } else if (args && typeof args === 'object' && !Array.isArray(args)) {
          const raw = args as Record<string, unknown>;
          opts = {
            ...(raw as MaestroLaunchAppOptions),
            ...(raw.clearState !== undefined
              ? { clearState: coerceBoolean(raw.clearState) ?? Boolean(raw.clearState) }
              : {}),
            ...(raw.clearKeychain !== undefined
              ? { clearKeychain: coerceBoolean(raw.clearKeychain) ?? Boolean(raw.clearKeychain) }
              : {}),
            ...(raw.stopApp !== undefined
              ? { stopApp: coerceBoolean(raw.stopApp) ?? Boolean(raw.stopApp) }
              : {}),
          };
        }
        await this.driver.launchApp(opts);
        return done();
      }

      case 'stopApp': {
        const appId =
          typeof args === 'string'
            ? args
            : args && typeof args === 'object'
              ? String((args as Record<string, unknown>).appId ?? '') || undefined
              : undefined;
        await this.driver.stopApp(appId);
        return done();
      }

      case 'killApp': {
        const appId =
          typeof args === 'string'
            ? args
            : args && typeof args === 'object'
              ? String((args as Record<string, unknown>).appId ?? '') || undefined
              : undefined;
        await this.driver.killApp(appId);
        return done();
      }

      case 'tapOn': {
        const sel = normalizeSelector(args);
        const target = await this.resolveTapTarget(sel, 'tapOn');
        if (!target) {
          return done({ status: 'skipped', warning: 'Optional tapOn target not found' });
        }
        const beforeHash = await this.driver.getSceneHash?.();
        await this.driver.tapPoint(target.x, target.y);
        if (sel.retryTapIfNoChange === true && beforeHash !== undefined) {
          const afterHash = await this.driver.getSceneHash?.();
          if (afterHash === beforeHash) {
            await this.driver.tapPoint(target.x, target.y);
          }
        }
        return done({ details: { x: target.x, y: target.y } });
      }

      case 'doubleTapOn': {
        const sel = normalizeSelector(args);
        const target = await this.resolveTapTarget(sel, 'doubleTapOn');
        if (!target) {
          return done({ status: 'skipped', warning: 'Optional doubleTapOn target not found' });
        }
        await this.driver.doubleTapPoint(target.x, target.y);
        return done({ details: { x: target.x, y: target.y } });
      }

      case 'longPressOn': {
        const sel = normalizeSelector(args);
        const target = await this.resolveTapTarget(sel, 'longPressOn');
        if (!target) {
          return done({ status: 'skipped', warning: 'Optional longPressOn target not found' });
        }
        const duration =
          (args && typeof args === 'object'
            ? coerceNumber((args as Record<string, unknown>).duration)
            : undefined) ?? 600;
        await this.driver.longPressPoint(target.x, target.y, duration);
        return done({ details: { x: target.x, y: target.y, duration } });
      }

      case 'inputText': {
        const text = args === undefined || args === null ? '' : String(args);
        await this.driver.inputText(text);
        return done({ details: { text } });
      }

      case 'eraseText': {
        const count =
          coerceNumber(args) ??
          (args && typeof args === 'object'
            ? coerceNumber((args as Record<string, unknown>).charactersToErase)
            : undefined) ??
          50;
        await this.driver.eraseText(count);
        return done({ details: { charactersToErase: count } });
      }

      case 'inputRandomEmail': {
        const email = `qa_${randomAlphaNum(8, this.prngNext).toLowerCase()}@example.com`;
        await this.driver.inputText(email);
        return done({ details: { value: email } });
      }

      case 'inputRandomNumber': {
        const len =
          (args && typeof args === 'object'
            ? coerceNumber((args as Record<string, unknown>).length)
            : coerceNumber(args)) ?? 8;
        const val = randomDigits(Math.max(1, len), this.prngNext);
        await this.driver.inputText(val);
        return done({ details: { value: val } });
      }

      case 'inputRandomPersonName': {
        const first = SAMPLE_FIRST_NAMES[Math.floor(this.prngNext() * SAMPLE_FIRST_NAMES.length)]!;
        const last = SAMPLE_LAST_NAMES[Math.floor(this.prngNext() * SAMPLE_LAST_NAMES.length)]!;
        const name = `${first} ${last}`;
        await this.driver.inputText(name);
        return done({ details: { value: name } });
      }

      case 'inputRandomText': {
        const len =
          (args && typeof args === 'object'
            ? coerceNumber((args as Record<string, unknown>).length)
            : coerceNumber(args)) ?? 8;
        const val = randomAlphaNum(Math.max(1, len), this.prngNext);
        await this.driver.inputText(val);
        return done({ details: { value: val } });
      }

      case 'pressKey': {
        const key = String(args ?? '');
        if (!key) throw new Error('Maestro.pressKey: key name is required');
        await this.driver.pressKey(key);
        return done({ details: { key } });
      }

      case 'hideKeyboard': {
        await this.driver.hideKeyboard();
        return done();
      }

      case 'assertVisible': {
        const sel = normalizeSelector(args);
        const scene = await this.driver.getScene();
        const vp = await this.driver.getViewport();
        const matches = resolveMaestroSelectorMatches(scene, vp, sel, 1);
        const idx = sel.index ?? 0;
        if (!matches[idx]) {
          if (sel.optional) {
            return done({ status: 'skipped', warning: 'Optional assertVisible did not match' });
          }
          throw new Error(
            `Maestro.assertVisible failed: element matching ${JSON.stringify(sel)} is not visible`
          );
        }
        return done();
      }

      case 'assertNotVisible': {
        const sel = normalizeSelector(args);
        const scene = await this.driver.getScene();
        const vp = await this.driver.getViewport();
        const matches = resolveMaestroSelectorMatches(scene, vp, sel, 1);
        if (matches.length > 0) {
          if (sel.optional) {
            return done({ status: 'skipped', warning: 'Optional assertNotVisible saw element' });
          }
          throw new Error(
            `Maestro.assertNotVisible failed: element matching ${JSON.stringify(sel)} is visible`
          );
        }
        return done();
      }

      case 'assertTrue': {
        const condition =
          args && typeof args === 'object' && !Array.isArray(args)
            ? (args as Record<string, unknown>).condition
            : args;
        const label =
          args && typeof args === 'object' && !Array.isArray(args)
            ? (args as Record<string, unknown>).label
            : undefined;
        const ok = evaluateMaestroBooleanExpr(condition, env, output, maestroCtx);
        if (!ok) {
          throw new Error(
            `Maestro.assertTrue failed${label ? ` (${String(label)})` : ''}: condition evaluated to false`
          );
        }
        return done();
      }

      case 'waitForAnimationToEnd': {
        const timeoutMs =
          (args && typeof args === 'object'
            ? coerceNumber((args as Record<string, unknown>).timeout)
            : coerceNumber(args)) ?? 2000;
        const maxSteps = Math.max(2, Math.min(120, Math.ceil(timeoutMs / 16)));
        let prevHash = await this.driver.getSceneHash?.();
        let stableFrames = 0;
        for (let i = 0; i < maxSteps; i++) {
          await this.driver.stepFrame?.(16);
          const curHash = await this.driver.getSceneHash?.();
          if (curHash !== undefined && curHash === prevHash) {
            stableFrames += 1;
            if (stableFrames >= 2) break;
          } else {
            stableFrames = 0;
          }
          prevHash = curHash;
        }
        return done();
      }

      case 'extendedWaitUntil': {
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
          throw new Error('Maestro.extendedWaitUntil requires an object with visible or notVisible');
        }
        const cfg = args as Record<string, unknown>;
        const parsedTimeout = coerceNumber(cfg.timeout);
        const timeoutMs =
          parsedTimeout !== undefined ? Math.max(0, parsedTimeout) : this.defaultWaitTimeoutMs;
        const visibleSel = cfg.visible !== undefined ? normalizeSelector(cfg.visible) : undefined;
        const notVisibleSel =
          cfg.notVisible !== undefined ? normalizeSelector(cfg.notVisible) : undefined;
        if (!visibleSel && !notVisibleSel) {
          throw new Error('Maestro.extendedWaitUntil requires visible or notVisible');
        }

        const check = async (): Promise<boolean> => {
          const scene = await this.driver.getScene();
          const vp = await this.driver.getViewport();
          if (visibleSel && resolveMaestroSelectorMatches(scene, vp, visibleSel, 1).length === 0) {
            return false;
          }
          if (
            notVisibleSel &&
            resolveMaestroSelectorMatches(scene, vp, notVisibleSel, 1).length > 0
          ) {
            return false;
          }
          return true;
        };

        if (await check()) return done();
        if (timeoutMs === 0) {
          throw new Error(`Maestro.extendedWaitUntil failed immediately (timeout=0)`);
        }

        if (this.deterministicWait) {
          const steps = Math.max(1, Math.ceil(timeoutMs / 16));
          for (let i = 0; i < steps; i++) {
            await this.driver.stepFrame?.(16);
            if (await check()) return done();
          }
          throw new Error(`Maestro.extendedWaitUntil timed out after ${timeoutMs}ms`);
        }

        const deadline = Date.now() + timeoutMs;
        for (let i = 0; i < Math.min(10, Math.ceil(timeoutMs / 16)); i++) {
          await this.driver.stepFrame?.(16);
          if (await check()) return done();
        }
        while (Date.now() < deadline) {
          const remaining = deadline - Date.now();
          await sleepMs(Math.min(15, Math.max(1, remaining)));
          await this.driver.stepFrame?.(16);
          if (await check()) return done();
        }
        throw new Error(`Maestro.extendedWaitUntil timed out after ${timeoutMs}ms`);
      }

      case 'scroll': {
        await this.driver.scroll('down', 240);
        return done();
      }

      case 'scrollUntilVisible': {
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
          throw new Error('Maestro.scrollUntilVisible requires an object with element');
        }
        const cfg = args as Record<string, unknown>;
        if (cfg.element === undefined) {
          throw new Error('Maestro.scrollUntilVisible requires an "element" selector');
        }
        const sel = normalizeSelector(cfg.element);
        const dirRaw = String(cfg.direction ?? 'DOWN').toLowerCase();
        const direction: 'up' | 'down' | 'left' | 'right' =
          dirRaw === 'up' || dirRaw === 'down' || dirRaw === 'left' || dirRaw === 'right'
            ? dirRaw
            : 'down';
        const minVisPct = coerceNumber(cfg.visibilityPercentage) ?? 1;
        const speed = coerceNumber(cfg.speed) ?? 40;
        const stepPx = Math.max(40, Math.round(speed * 4));

        const isVisibleNow = async (): Promise<boolean> => {
          const scene = await this.driver.getScene();
          const vp = await this.driver.getViewport();
          return resolveMaestroSelectorMatches(scene, vp, sel, minVisPct).length > 0;
        };

        if (await isVisibleNow()) return done({ details: { scrolls: 0 } });

        let scrolls = 0;
        let stagnant = 0;
        let prevHash = await this.driver.getSceneHash?.();

        for (let i = 0; i < this.maxScrollIterations; i++) {
          await this.driver.scroll(direction, stepPx);
          scrolls++;
          if (await isVisibleNow()) {
            return done({ details: { scrolls } });
          }
          const nextHash = await this.driver.getSceneHash?.();
          if (nextHash !== undefined && nextHash === prevHash) {
            stagnant++;
            if (stagnant >= 2) break;
          } else {
            stagnant = 0;
          }
          prevHash = nextHash;
        }

        throw new Error(
          `Maestro.scrollUntilVisible: element ${JSON.stringify(sel)} not visible after ${scrolls} scroll(s)`
        );
      }

      case 'swipe': {
        const vp = await this.driver.getViewport();
        const cfg =
          args && typeof args === 'object' && !Array.isArray(args)
            ? (args as Record<string, unknown>)
            : {};
        const durationMs = coerceNumber(cfg.duration) ?? 200;

        let startX = vp.width * 0.5;
        let startY = vp.height * 0.7;
        let endX = vp.width * 0.5;
        let endY = vp.height * 0.3;

        if (cfg.start && cfg.end) {
          const s = parsePointCoordinate(String(cfg.start), vp);
          const e = parsePointCoordinate(String(cfg.end), vp);
          startX = s.x;
          startY = s.y;
          endX = e.x;
          endY = e.y;
        } else {
          let box: Rect = { x: 0, y: 0, width: vp.width, height: vp.height };
          if (cfg.from) {
            const scene = await this.driver.getScene();
            const hits = resolveMaestroSelectorMatches(
              scene,
              vp,
              normalizeSelector(cfg.from),
              1
            );
            if (hits[0]) box = hits[0].rect;
          }
          const dir = String(cfg.direction ?? 'UP').toLowerCase();
          const cx = box.x + box.width / 2;
          const cy = box.y + box.height / 2;
          if (dir === 'up') {
            startX = cx;
            endX = cx;
            startY = box.y + box.height * 0.75;
            endY = box.y + box.height * 0.25;
          } else if (dir === 'down') {
            startX = cx;
            endX = cx;
            startY = box.y + box.height * 0.25;
            endY = box.y + box.height * 0.75;
          } else if (dir === 'left') {
            startY = cy;
            endY = cy;
            startX = box.x + box.width * 0.8;
            endX = box.x + box.width * 0.2;
          } else if (dir === 'right') {
            startY = cy;
            endY = cy;
            startX = box.x + box.width * 0.2;
            endX = box.x + box.width * 0.8;
          }
        }

        await this.driver.swipe({ startX, startY, endX, endY, durationMs });
        return done({ details: { startX, startY, endX, endY, durationMs } });
      }

      case 'back': {
        await this.driver.back();
        return done();
      }

      case 'openLink': {
        const url =
          typeof args === 'string'
            ? args
            : args && typeof args === 'object'
              ? String((args as Record<string, unknown>).link ?? (args as Record<string, unknown>).url ?? '')
              : '';
        if (!url) throw new Error('Maestro.openLink: URL is required');
        await this.driver.openLink(url);
        return done({ details: { url } });
      }

      case 'setLocation': {
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
          throw new Error('Maestro.setLocation requires { latitude, longitude }');
        }
        const cfg = args as Record<string, unknown>;
        const lat = coerceNumber(cfg.latitude);
        const lon = coerceNumber(cfg.longitude);
        if (lat === undefined || lon === undefined) {
          throw new Error('Maestro.setLocation requires numeric latitude and longitude');
        }
        await this.driver.setLocation(lat, lon);
        return done({ details: { latitude: lat, longitude: lon } });
      }

      case 'travel': {
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
          throw new Error('Maestro.travel requires { points: ["lat, lon", ...] }');
        }
        const cfg = args as Record<string, unknown>;
        const rawPoints = Array.isArray(cfg.points) ? cfg.points.map(String) : [];
        if (rawPoints.length < 2) {
          throw new Error('Maestro.travel requires at least 2 points');
        }
        const waypoints = rawPoints.map(parseLatLonPoint);
        const parsedSpeed = coerceNumber(cfg.speed);
        const speed = parsedSpeed !== undefined && parsedSpeed > 0 ? parsedSpeed : 40;
        const segmentsPerLeg = Math.max(2, Math.min(10, Math.round(120 / speed)));
        const visited: Array<{ lat: number; lon: number }> = [];

        for (let i = 0; i < waypoints.length - 1; i++) {
          const from = waypoints[i]!;
          const to = waypoints[i + 1]!;
          const startStep = i === 0 ? 0 : 1;
          for (let s = startStep; s <= segmentsPerLeg; s++) {
            const t = s / segmentsPerLeg;
            const lat = Math.round((from.lat + (to.lat - from.lat) * t) * 1e6) / 1e6;
            const lon = Math.round((from.lon + (to.lon - from.lon) * t) * 1e6) / 1e6;
            await this.driver.setLocation(lat, lon);
            visited.push({ lat, lon });
          }
        }
        if (this.driver.travel) {
          await this.driver.travel(visited, speed);
        }
        return done({ details: { waypointCount: visited.length, waypoints: visited } });
      }

      case 'takeScreenshot': {
        const rawName =
          typeof args === 'string'
            ? args
            : args && typeof args === 'object'
              ? String((args as Record<string, unknown>).path ?? 'screenshot')
              : 'screenshot';
        const fileName = rawName.endsWith('.png') ? rawName : `${rawName}.png`;
        if (this.screenshotsDir) {
          const preChecked = resolveConfinedPath(this.screenshotsDir, fileName, {
            baseDir: this.screenshotsDir,
            label: 'Maestro.takeScreenshot',
            rejectAbsolute: true,
          });
          const screenshotsReal = resolveRealPathPreservingMissing(this.screenshotsDir);
          if (preChecked === screenshotsReal) {
            throw new Error(`Maestro.takeScreenshot: invalid screenshot path "${rawName}"`);
          }
        }
        const shot = await this.driver.takeScreenshot?.(rawName);
        let savedPath: string | undefined;
        if (shot instanceof Uint8Array && this.screenshotsDir) {
          fs.mkdirSync(this.screenshotsDir, { recursive: true });
          savedPath = resolveConfinedPath(this.screenshotsDir, fileName, {
            baseDir: this.screenshotsDir,
            label: 'Maestro.takeScreenshot',
            rejectAbsolute: true,
          });
          fs.mkdirSync(path.dirname(savedPath), { recursive: true });
          fs.writeFileSync(savedPath, shot);
        } else if (typeof shot === 'string') {
          savedPath = shot;
        }
        return done({ details: { name: rawName, ...(savedPath ? { path: savedPath } : {}) } });
      }

      case 'copyTextFrom': {
        const sel = normalizeSelector(args);
        const scene = await this.driver.getScene();
        const vp = await this.driver.getViewport();
        const matches = resolveMaestroSelectorMatches(scene, vp, sel, 1);
        const hit = matches[sel.index ?? 0];
        if (!hit) {
          if (sel.optional) {
            return done({ status: 'skipped', warning: 'Optional copyTextFrom target not found' });
          }
          throw new Error(
            `Maestro.copyTextFrom: element matching ${JSON.stringify(sel)} not found`
          );
        }
        const copied = getPrimaryNodeText(hit.node);
        maestroCtx.copiedText = copied;
        return done({ details: { copiedText: copied } });
      }

      case 'pasteText': {
        await this.driver.inputText(maestroCtx.copiedText);
        return done({ details: { pastedText: maestroCtx.copiedText } });
      }

      case 'evalScript': {
        const scriptStr = typeof rawArgs === 'string' ? rawArgs : String(rawArgs ?? '');
        executeMaestroScript(scriptStr, env, output, maestroCtx, this.httpHandler, this.networkTape);
        return done();
      }

      case 'runScript': {
        const fileSpec =
          typeof args === 'string'
            ? args
            : args && typeof args === 'object'
              ? String((args as Record<string, unknown>).file ?? '')
              : '';
        if (!fileSpec) throw new Error('Maestro.runScript: script file path is required');
        const scriptPath = resolveConfinedPath(confinementRoot, fileSpec, {
          baseDir,
          label: 'Maestro.runScript',
        });
        if (!fs.existsSync(scriptPath)) {
          throw new Error(`Maestro.runScript: script file not found: ${scriptPath}`);
        }
        const extraEnv =
          args && typeof args === 'object' && !Array.isArray(args)
            ? normalizeStringRecord((args as Record<string, unknown>).env)
            : {};
        const scriptBody = fs.readFileSync(scriptPath, 'utf8');
        executeMaestroScript(
          scriptBody,
          { ...env, ...extraEnv },
          output,
          maestroCtx,
          this.httpHandler,
          this.networkTape
        );
        return done({ details: { file: scriptPath } });
      }

      case 'runFlow': {
        const cfg: Record<string, unknown> =
          typeof rawArgs === 'string'
            ? { file: rawArgs }
            : rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
              ? (rawArgs as Record<string, unknown>)
              : {};

        if (cfg.when && typeof cfg.when === 'object' && !Array.isArray(cfg.when)) {
          const shouldRun = await this.evaluateConditionBlock(
            cfg.when as Record<string, unknown>,
            env,
            output,
            maestroCtx
          );
          if (!shouldRun) {
            return done({ status: 'skipped', details: { reason: 'when condition not met' } });
          }
        }

        const subEnvOverrides = cfg.env
          ? normalizeStringRecord(interpolateMaestroValue(cfg.env, env, output, maestroCtx))
          : {};
        const childEnv: Record<string, unknown> = { ...env, ...subEnvOverrides };
        const children: MaestroStepResult[] = [];

        if (typeof cfg.file === 'string' && cfg.file.length > 0) {
          const interpolatedFile = interpolateMaestroValue(cfg.file, env, output, maestroCtx);
          const subPath = resolveConfinedPath(confinementRoot, interpolatedFile, {
            baseDir,
            label: 'Maestro.runFlow',
          });
          if (!fs.existsSync(subPath)) {
            throw new Error(`Maestro.runFlow: subflow file not found: ${subPath}`);
          }
          const subFlow = parseMaestroYaml(fs.readFileSync(subPath, 'utf8'), subPath);
          const mergedSubEnv = { ...subFlow.env, ...childEnv };
          const subBaseDir = path.dirname(subPath);
          let subError: unknown = null;
          try {
            for (let i = 0; i < subFlow.onFlowStart.length; i++) {
              children.push(
                await this.executeCommand(
                  subFlow.onFlowStart[i]!,
                  children.length,
                  mergedSubEnv,
                  output,
                  maestroCtx,
                  subBaseDir,
                  confinementRoot,
                  warnings,
                  depth + 1
                )
              );
            }
            for (let i = 0; i < subFlow.commands.length; i++) {
              children.push(
                await this.executeCommand(
                  subFlow.commands[i]!,
                  children.length,
                  mergedSubEnv,
                  output,
                  maestroCtx,
                  subBaseDir,
                  confinementRoot,
                  warnings,
                  depth + 1
                )
              );
            }
          } catch (err) {
            subError = err;
            throw err;
          } finally {
            for (let i = 0; i < subFlow.onFlowComplete.length; i++) {
              try {
                children.push(
                  await this.executeCommand(
                    subFlow.onFlowComplete[i]!,
                    children.length,
                    mergedSubEnv,
                    output,
                    maestroCtx,
                    subBaseDir,
                    confinementRoot,
                    warnings,
                    depth + 1
                  )
                );
              } catch (hookErr) {
                if (subError) {
                  warnings.push(
                    `onFlowComplete hook failed: ${
                      hookErr instanceof Error ? hookErr.message : String(hookErr)
                    }`
                  );
                } else {
                  throw hookErr;
                }
              }
            }
          }
        } else if (Array.isArray(cfg.commands)) {
          const inlineCmds = normalizeCommandList(cfg.commands);
          for (let i = 0; i < inlineCmds.length; i++) {
            children.push(
              await this.executeCommand(
                inlineCmds[i]!,
                i,
                childEnv,
                output,
                maestroCtx,
                baseDir,
                confinementRoot,
                warnings,
                depth + 1
              )
            );
          }
        } else {
          throw new Error('Maestro.runFlow requires either "file" or inline "commands"');
        }

        return done({ children });
      }

      case 'repeat': {
        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
          throw new Error('Maestro.repeat requires an object with commands and times or while');
        }
        const cfg = rawArgs as Record<string, unknown>;
        const cmds = normalizeCommandList(cfg.commands);
        const children: MaestroStepResult[] = [];
        let iterations = 0;

        if (cfg.times !== undefined) {
          const rawTimes = interpolateMaestroValue(cfg.times, env, output, maestroCtx);
          const times = coerceNumber(rawTimes);
          if (times === undefined || !Number.isInteger(times) || times < 0) {
            throw new Error(`Maestro.repeat: invalid times value "${String(rawTimes)}"`);
          }
          const bounded = Math.min(times, this.maxRepeatIterations);
          for (let iter = 0; iter < bounded; iter++) {
            iterations++;
            for (let c = 0; c < cmds.length; c++) {
              children.push(
                await this.executeCommand(
                  cmds[c]!,
                  children.length,
                  env,
                  output,
                  maestroCtx,
                  baseDir,
                  confinementRoot,
                  warnings,
                  depth + 1
                )
              );
            }
          }
        } else if (cfg.while && typeof cfg.while === 'object' && !Array.isArray(cfg.while)) {
          const whileCond = cfg.while as Record<string, unknown>;
          while (iterations < this.maxRepeatIterations) {
            const shouldContinue = await this.evaluateConditionBlock(
              whileCond,
              env,
              output,
              maestroCtx
            );
            if (!shouldContinue) break;
            iterations++;
            for (let c = 0; c < cmds.length; c++) {
              children.push(
                await this.executeCommand(
                  cmds[c]!,
                  children.length,
                  env,
                  output,
                  maestroCtx,
                  baseDir,
                  confinementRoot,
                  warnings,
                  depth + 1
                )
              );
            }
          }
          if (iterations >= this.maxRepeatIterations) {
            const stillTrue = await this.evaluateConditionBlock(
              whileCond,
              env,
              output,
              maestroCtx
            );
            if (stillTrue) {
              throw new Error(
                `Maestro.repeat: while condition remained true after maxRepeatIterations (${this.maxRepeatIterations})`
              );
            }
          }
        } else {
          throw new Error('Maestro.repeat requires either "times" or "while"');
        }

        return done({ details: { iterations }, children });
      }

      case 'clearState': {
        const appId = typeof args === 'string' ? args : undefined;
        await this.driver.clearState(appId);
        return done();
      }

      case 'clearKeychain': {
        await this.driver.clearKeychain();
        return done();
      }

      case 'setPermissions': {
        const rawPerms =
          args && typeof args === 'object' && !Array.isArray(args)
            ? ((args as Record<string, unknown>).permissions &&
              typeof (args as Record<string, unknown>).permissions === 'object'
                ? ((args as Record<string, unknown>).permissions as Record<string, unknown>)
                : (args as Record<string, unknown>))
            : null;
        if (!rawPerms) {
          throw new Error('Maestro.setPermissions requires a map of permissions (e.g. { camera: "allow" })');
        }
        const perms = normalizeStringRecord(rawPerms);
        await this.driver.setPermissions?.(perms);
        return done({ details: { permissions: perms } });
      }

      case 'setOrientation': {
        const rawOri =
          typeof args === 'string'
            ? args
            : args && typeof args === 'object'
              ? String((args as Record<string, unknown>).orientation ?? '')
              : '';
        const norm = rawOri.trim().toLowerCase().replace(/_/g, '-');
        const valid: readonly MaestroOrientation[] = [
          'portrait',
          'landscape',
          'portrait-upside-down',
          'landscape-left',
          'landscape-right',
        ];
        if (!valid.includes(norm as MaestroOrientation)) {
          throw new Error(
            `Maestro.setOrientation: invalid orientation "${rawOri}". Expected portrait or landscape.`
          );
        }
        const orientation = norm as MaestroOrientation;
        await this.driver.setOrientation?.(orientation);
        return done({ details: { orientation } });
      }

      case 'setAirplaneMode':
      case 'toggleAirplaneMode': {
        let enabled: boolean;
        if (verb === 'toggleAirplaneMode') {
          enabled = !this.airplaneModeState;
        } else if (typeof args === 'boolean') {
          enabled = args;
        } else if (typeof args === 'string') {
          enabled = args.trim().toLowerCase() === 'enabled' || args.trim().toLowerCase() === 'true';
        } else if (args && typeof args === 'object') {
          const v = (args as Record<string, unknown>).value ?? (args as Record<string, unknown>).enabled;
          enabled = coerceBoolean(v) ?? String(v ?? '').toLowerCase() === 'enabled';
        } else {
          enabled = true;
        }
        this.airplaneModeState = enabled;
        if (this.driver.setAirplaneMode) {
          await this.driver.setAirplaneMode(enabled);
          return done({ details: { enabled } });
        }
        const caveat = `${verb} is not supported on iOS Simulator; continuing without changing network state`;
        warnings.push(caveat);
        return done({ warning: caveat, details: { mode: args ?? 'toggle', enabled } });
      }

      case 'addMedia': {
        const files = Array.isArray(args)
          ? args.map(String)
          : args && typeof args === 'object' && Array.isArray((args as Record<string, unknown>).files)
            ? ((args as Record<string, unknown>).files as unknown[]).map(String)
            : typeof args === 'string'
              ? [args]
              : [];
        await this.driver.addMedia(files);
        return done({ details: { files } });
      }

      case 'startRecording':
      case 'stopRecording': {
        const caveat = `${verb} is a no-op in headless OpenPeach; use .oprec recording for deterministic replay`;
        warnings.push(caveat);
        return done({ warning: caveat });
      }

      default: {
        const compat = COMPAT_BY_VERB.get(verb);
        if (compat && compat.status === 'unsupported') {
          throw new Error(`Maestro verb "${verb}" is unsupported: ${compat.notes}`);
        }
        throw new Error(`Unknown Maestro command verb "${verb}"`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// JUnit XML Formatter (`--format junit`)
// ---------------------------------------------------------------------------

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function formatMaestroJUnitXml(suiteResult: MaestroSuiteResult): string {
  const totalTimeSec = (suiteResult.durationMs / 1000).toFixed(3);
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="OpenPeach Maestro" tests="${suiteResult.totalFlows}" failures="${suiteResult.failedFlows}" skipped="${suiteResult.skippedFlows}" time="${totalTimeSec}">`,
    `  <testsuite name="maestro" tests="${suiteResult.totalFlows}" failures="${suiteResult.failedFlows}" skipped="${suiteResult.skippedFlows}" time="${totalTimeSec}">`,
  ];

  for (const flow of suiteResult.flows) {
    const flowSec = (flow.durationMs / 1000).toFixed(3);
    const className = escapeXml(flow.filePath ? path.basename(flow.filePath) : flow.name);
    const testName = escapeXml(flow.name);
    const telemetryLine = [
      `steps=${flow.steps.length}`,
      `attempts=${flow.attempts ?? 1}`,
      `flaky=${flow.flaky ? 'true' : 'false'}`,
      `avgStepMs=${flow.telemetry?.avgStepMs ?? 0}`,
      `maxStepMs=${flow.telemetry?.maxStepMs ?? 0}`,
      `runtimeErrors=${flow.runtimeErrors?.length ?? 0}`,
    ].join(' ');
    const safeOut = telemetryLine.replace(/\]\]>/g, ']]]]><![CDATA[>');
    const errOut =
      flow.runtimeErrors && flow.runtimeErrors.length > 0
        ? flow.runtimeErrors.join('\n').replace(/\]\]>/g, ']]]]><![CDATA[>')
        : null;

    if (flow.passed) {
      lines.push(`    <testcase classname="${className}" name="${testName}" time="${flowSec}">`);
      lines.push(`      <system-out><![CDATA[${safeOut}]]></system-out>`);
      if (errOut) {
        lines.push(`      <system-err><![CDATA[${errOut}]]></system-err>`);
      }
      lines.push(`    </testcase>`);
    } else {
      const msg = escapeXml(flow.error ?? 'Maestro flow failed');
      const details = (flow.error ?? 'Maestro flow failed').replace(/\]\]>/g, ']]]]><![CDATA[>');
      lines.push(`    <testcase classname="${className}" name="${testName}" time="${flowSec}">`);
      lines.push(`      <failure message="${msg}" type="MaestroFlowError"><![CDATA[${details}]]></failure>`);
      lines.push(`      <system-out><![CDATA[${safeOut}]]></system-out>`);
      if (errOut) {
        lines.push(`      <system-err><![CDATA[${errOut}]]></system-err>`);
      }
      lines.push(`    </testcase>`);
    }
  }

  for (let i = 0; i < suiteResult.skippedFlows; i++) {
    lines.push(`    <testcase classname="maestro" name="skipped-flow-${i + 1}" time="0.000">`);
    lines.push(`      <skipped />`);
    lines.push(`    </testcase>`);
  }

  lines.push('  </testsuite>');
  lines.push('</testsuites>');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Flow Validator (`openpeach test validate <flow>`)
// ---------------------------------------------------------------------------

export interface MaestroValidationResult {
  valid: boolean;
  filePath: string;
  commandCount: number;
  errors: string[];
  warnings: string[];
  flow?: ParsedMaestroFlow;
}

function validateCommandList(
  commands: MaestroCommand[],
  errors: string[],
  warnings: string[],
  prefix = ''
): void {
  for (let i = 0; i < commands.length; i++) {
    const cmd = commands[i]!;
    const loc = `${prefix}step[${i}]`;
    let verb: string;
    let rawArgs: unknown;
    try {
      ({ verb, rawArgs } = extractCommandVerbAndArgs(cmd));
    } catch (err) {
      errors.push(`${loc}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    const compat = COMPAT_BY_VERB.get(verb);
    if (!compat) {
      errors.push(`${loc}: unknown Maestro verb "${verb}"`);
      continue;
    }
    if (compat.status === 'unsupported') {
      errors.push(`${loc}: unsupported Maestro verb "${verb}" (${compat.notes})`);
      continue;
    }
    if (compat.status === 'partial') {
      warnings.push(`${loc}: partial support for "${verb}" (${compat.notes})`);
    }

    if (verb === 'tapOn' && (rawArgs === undefined || rawArgs === null || rawArgs === '')) {
      errors.push(`${loc}: tapOn requires a text/id/point selector`);
    }
    if (verb === 'extendedWaitUntil') {
      const obj = rawArgs as Record<string, unknown> | undefined;
      if (!obj || typeof obj !== 'object' || (obj.visible === undefined && obj.notVisible === undefined)) {
        errors.push(`${loc}: extendedWaitUntil requires "visible" or "notVisible"`);
      }
    }
    if (verb === 'runFlow') {
      const obj =
        typeof rawArgs === 'string'
          ? { file: rawArgs }
          : (rawArgs as Record<string, unknown> | undefined);
      if (!obj || typeof obj !== 'object' || (!obj.file && !Array.isArray(obj.commands))) {
        errors.push(`${loc}: runFlow requires "file" or inline "commands"`);
      } else if (Array.isArray(obj.commands)) {
        validateCommandList(
          normalizeCommandList(obj.commands),
          errors,
          warnings,
          `${loc}.runFlow.`
        );
      }
    }
    if (verb === 'repeat') {
      const obj = rawArgs as Record<string, unknown> | undefined;
      if (!obj || typeof obj !== 'object' || !Array.isArray(obj.commands)) {
        errors.push(`${loc}: repeat requires "commands"`);
      } else {
        if (obj.times === undefined && obj.while === undefined) {
          errors.push(`${loc}: repeat requires "times" or "while"`);
        }
        validateCommandList(
          normalizeCommandList(obj.commands),
          errors,
          warnings,
          `${loc}.repeat.`
        );
      }
    }
    if (verb === 'setLocation') {
      const obj = rawArgs as Record<string, unknown> | undefined;
      if (!obj || typeof obj !== 'object' || obj.latitude === undefined || obj.longitude === undefined) {
        errors.push(`${loc}: setLocation requires "latitude" and "longitude"`);
      }
    }
    if (verb === 'travel') {
      const obj = rawArgs as Record<string, unknown> | undefined;
      if (!obj || typeof obj !== 'object' || !Array.isArray(obj.points) || obj.points.length < 2) {
        errors.push(`${loc}: travel requires "points" with at least 2 coordinates`);
      }
    }
  }
}

export function validateMaestroFlow(filePath: string): MaestroValidationResult {
  const resolved = path.resolve(filePath);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!fs.existsSync(resolved)) {
    return {
      valid: false,
      filePath: resolved,
      commandCount: 0,
      errors: [`Flow file not found: ${resolved}`],
      warnings,
    };
  }

  let flow: ParsedMaestroFlow;
  try {
    flow = parseMaestroYaml(fs.readFileSync(resolved, 'utf8'), resolved);
  } catch (err) {
    return {
      valid: false,
      filePath: resolved,
      commandCount: 0,
      errors: [err instanceof Error ? err.message : String(err)],
      warnings,
    };
  }

  if (flow.commands.length === 0) {
    warnings.push('Flow contains zero commands');
  }

  validateCommandList(flow.onFlowStart, errors, warnings, 'onFlowStart.');
  validateCommandList(flow.commands, errors, warnings, '');
  validateCommandList(flow.onFlowComplete, errors, warnings, 'onFlowComplete.');

  return {
    valid: errors.length === 0,
    filePath: resolved,
    commandCount: flow.commands.length,
    errors,
    warnings,
    flow,
  };
}

// ---------------------------------------------------------------------------
// Starter Scaffolding (`openpeach test init` -> `.maestro/smoke.yaml`)
// ---------------------------------------------------------------------------

export interface ScaffoldMaestroResult {
  projectDir: string;
  flowPath: string;
  created: string[];
  skipped: string[];
}

export function scaffoldMaestroStarter(
  projectDir: string,
  options: { appId?: string; force?: boolean } = {}
): ScaffoldMaestroResult {
  const resolvedDir = path.resolve(projectDir);
  const maestroDir = path.join(resolvedDir, '.maestro');
  const flowPath = path.join(maestroDir, 'smoke.yaml');
  const appId = options.appId ?? 'com.example.app';

  fs.mkdirSync(maestroDir, { recursive: true });
  const created: string[] = [];
  const skipped: string[] = [];

  const content = `appId: ${appId}
name: Smoke Test
tags:
  - smoke
---
- launchApp
- waitForAnimationToEnd
- assertVisible: ".*"
- takeScreenshot: smoke-home
`;

  if (options.force || !fs.existsSync(flowPath)) {
    fs.writeFileSync(flowPath, content, 'utf8');
    created.push(flowPath);
  } else {
    skipped.push(flowPath);
  }

  return {
    projectDir: resolvedDir,
    flowPath,
    created,
    skipped,
  };
}

// ---------------------------------------------------------------------------
// Live Flow Authoring (`MaestroDraftSession`)
// ---------------------------------------------------------------------------

export interface MaestroDraftState {
  active: boolean;
  startedAt: string;
  appId?: string;
  name?: string;
  tags: string[];
  env: Record<string, string>;
  outFile?: string;
  commands: MaestroCommand[];
  candidates: MaestroCommand[];
}

export interface MaestroDraftStartOptions {
  statePath?: string;
  appId?: string;
  name?: string;
  tags?: string[];
  env?: Record<string, string>;
  outFile?: string;
}

export interface MaestroDraftEndResult {
  yaml: string;
  outPath: string | null;
  commandCount: number;
  commands: MaestroCommand[];
}

export const DEFAULT_MAESTRO_DRAFT_STATE_PATH = path.join(
  os.tmpdir(),
  'openpeach-maestro-draft.json'
);

function formatYamlScalar(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  const str = String(val);
  if (
    str.length === 0 ||
    /^[\s]|[\s]$/.test(str) ||
    /[:#{}[\],&*?|>!'"%@`\\]/.test(str) ||
    /^(?:true|false|null|~|-?\d+(?:\.\d+)?)$/i.test(str) ||
    str.includes('\n')
  ) {
    return JSON.stringify(str);
  }
  return str;
}

function serializeYamlValue(val: unknown, indent: number): string[] {
  const pad = ' '.repeat(indent);
  if (Array.isArray(val)) {
    if (val.length === 0) return [`${pad}[]`];
    const out: string[] = [];
    for (const item of val) {
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        const entries = Object.entries(item as Record<string, unknown>);
        if (entries.length === 0) {
          out.push(`${pad}- {}`);
        } else {
          const [firstKey, firstVal] = entries[0]!;
          if (firstVal !== null && typeof firstVal === 'object') {
            out.push(`${pad}- ${firstKey}:`);
            out.push(...serializeYamlValue(firstVal, indent + 4));
          } else if (firstVal === undefined) {
            out.push(`${pad}- ${firstKey}`);
          } else {
            out.push(`${pad}- ${firstKey}: ${formatYamlScalar(firstVal)}`);
          }
          for (let i = 1; i < entries.length; i++) {
            const [k, v] = entries[i]!;
            if (v !== null && typeof v === 'object') {
              out.push(`${pad}  ${k}:`);
              out.push(...serializeYamlValue(v, indent + 4));
            } else {
              out.push(`${pad}  ${k}: ${formatYamlScalar(v)}`);
            }
          }
        }
      } else if (Array.isArray(item)) {
        out.push(`${pad}-`);
        out.push(...serializeYamlValue(item, indent + 2));
      } else {
        out.push(`${pad}- ${formatYamlScalar(item)}`);
      }
    }
    return out;
  }

  if (val !== null && typeof val === 'object') {
    const out: string[] = [];
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (v !== null && typeof v === 'object') {
        out.push(`${pad}${k}:`);
        out.push(...serializeYamlValue(v, indent + 2));
      } else {
        out.push(`${pad}${k}: ${formatYamlScalar(v)}`);
      }
    }
    return out;
  }

  return [`${pad}${formatYamlScalar(val)}`];
}

export class MaestroDraftSession {
  readonly statePath: string;
  private state: MaestroDraftState;

  private constructor(statePath: string, state: MaestroDraftState) {
    this.statePath = statePath;
    this.state = state;
  }

  static start(options: MaestroDraftStartOptions = {}): MaestroDraftSession {
    const statePath = path.resolve(options.statePath ?? DEFAULT_MAESTRO_DRAFT_STATE_PATH);
    const state: MaestroDraftState = {
      active: true,
      startedAt: new Date().toISOString(),
      ...(options.appId ? { appId: options.appId } : {}),
      ...(options.name ? { name: options.name } : {}),
      tags: options.tags ? [...options.tags] : [],
      env: options.env ? { ...options.env } : {},
      ...(options.outFile ? { outFile: path.resolve(options.outFile) } : {}),
      commands: [],
      candidates: [],
    };
    const session = new MaestroDraftSession(statePath, state);
    session.save();
    return session;
  }

  static load(statePath: string = DEFAULT_MAESTRO_DRAFT_STATE_PATH): MaestroDraftSession {
    const resolved = path.resolve(statePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`No active Maestro draft session found at ${resolved}`);
    }
    const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8')) as MaestroDraftState;
    return new MaestroDraftSession(resolved, parsed);
  }

  getState(): MaestroDraftState {
    return structuredClone(this.state);
  }

  recordCandidate(command: MaestroCommand): MaestroDraftState {
    if (!this.state.active) {
      throw new Error('MaestroDraftSession is not active');
    }
    this.state.candidates.push(structuredClone(command));
    this.save();
    return this.getState();
  }

  keep(countOrCommand?: number | MaestroCommand): MaestroCommand[] {
    if (!this.state.active) {
      throw new Error('MaestroDraftSession is not active');
    }
    let kept: MaestroCommand[];
    if (
      countOrCommand !== undefined &&
      typeof countOrCommand !== 'number'
    ) {
      kept = [structuredClone(countOrCommand)];
    } else {
      const count = countOrCommand ?? 1;
      if (!Number.isInteger(count) || count < 1) {
        throw new RangeError(`MaestroDraftSession.keep: count must be >= 1, got ${count}`);
      }
      if (this.state.candidates.length === 0) {
        throw new Error('MaestroDraftSession.keep: no candidate commands recorded to keep');
      }
      kept = this.state.candidates.slice(-count);
      this.state.candidates = [];
    }
    this.state.commands.push(...kept);
    this.save();
    return structuredClone(kept);
  }

  toYaml(): string {
    const headerLines: string[] = [];
    if (this.state.appId) headerLines.push(`appId: ${formatYamlScalar(this.state.appId)}`);
    if (this.state.name) headerLines.push(`name: ${formatYamlScalar(this.state.name)}`);
    if (this.state.tags.length > 0) {
      headerLines.push('tags:');
      for (const t of this.state.tags) {
        headerLines.push(`  - ${formatYamlScalar(t)}`);
      }
    }
    const envEntries = Object.entries(this.state.env);
    if (envEntries.length > 0) {
      headerLines.push('env:');
      for (const [k, v] of envEntries) {
        headerLines.push(`  ${k}: ${formatYamlScalar(v)}`);
      }
    }

    const bodyLines =
      this.state.commands.length > 0 ? serializeYamlValue(this.state.commands, 0) : [];

    if (headerLines.length > 0) {
      return `${headerLines.join('\n')}\n---\n${bodyLines.join('\n')}${bodyLines.length > 0 ? '\n' : ''}`;
    }
    return `${bodyLines.join('\n')}${bodyLines.length > 0 ? '\n' : ''}`;
  }

  end(outPath?: string): MaestroDraftEndResult {
    const yaml = this.toYaml();
    const targetOut = outPath ? path.resolve(outPath) : this.state.outFile ?? null;
    if (targetOut) {
      fs.mkdirSync(path.dirname(targetOut), { recursive: true });
      fs.writeFileSync(targetOut, yaml, 'utf8');
    }
    this.state.active = false;
    this.state.candidates = [];
    this.save();
    return {
      yaml,
      outPath: targetOut,
      commandCount: this.state.commands.length,
      commands: structuredClone(this.state.commands),
    };
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    fs.writeFileSync(this.statePath, JSON.stringify(this.state, null, 2), 'utf8');
  }
}
