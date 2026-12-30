/**
 * OpenPeach Focus Tree, Caret/Selection & Keyboard/IME Input Manager
 *
 * Manages:
 * - Active focused node key (`focusedNodeKey`, `focusedTestID`)
 * - Caret & selection range (`selectionStart`, `selectionEnd`, safe clamping)
 * - Deterministic caret blink state (`caretVisible`, `blinkIntervalMs`)
 * - Keyboard editing (`Backspace`, `Delete`, `ArrowLeft`, `ArrowRight`, `Home`, `End`,
 *   `Enter` -> `onSubmitEditing`, `Escape` -> blur, printable ASCII/Unicode characters)
 * - IME composition (`compositionupdate`, `compositionend` for Korean/CJK/dead-key input)
 * - Tree synchronization (`syncNodeFocusProps`) so Skia & CanvasKit renderers paint
 *   the active focus ring, composing text, selection highlight, and caret.
 */

import type { LayoutNode } from './scene.ts';

export interface FocusState {
  focusedNodeKey: string | null;
  focusedTestID: string | null;
  selectionStart: number;
  selectionEnd: number;
  caretVisible: boolean;
  composingText: string;
  lastCaretResetMs: number;
}

export interface KeyInputPayload {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

export interface KeyHandleResult {
  handled: boolean;
  changed: boolean;
  submitted: boolean;
  blurred: boolean;
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

export function getFocusNodeKey(node: LayoutNode, path = 'root'): string {
  return node.testID ? `id:${node.testID}` : path;
}

export function isFocusableNode(node: LayoutNode | null | undefined): node is LayoutNode {
  if (!node) return false;
  if (node.type === 'TextInput') {
    return node.editable !== false;
  }
  return false;
}

export function findNodeKeyInTree(
  root: LayoutNode | null,
  target: LayoutNode | null,
  path = 'root'
): string | null {
  if (!root || !target) return null;
  if (root === target) {
    return getFocusNodeKey(root, path);
  }
  const children = root.children ?? [];
  for (let i = 0; i < children.length; i++) {
    const found = findNodeKeyInTree(children[i]!, target, `${path}.${i}`);
    if (found) return found;
  }
  return null;
}

export function findNodeByFocusKey(
  root: LayoutNode | null,
  focusKey: string | null,
  path = 'root'
): LayoutNode | null {
  if (!root || !focusKey) return null;
  if (getFocusNodeKey(root, path) === focusKey) {
    return root;
  }
  const children = root.children ?? [];
  for (let i = 0; i < children.length; i++) {
    const found = findNodeByFocusKey(children[i]!, focusKey, `${path}.${i}`);
    if (found) return found;
  }
  return null;
}

function clampIndex(value: unknown, maxLen: number): number {
  const safeMax = Number.isFinite(maxLen) && maxLen > 0 ? Math.floor(maxLen) : 0;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(safeMax, Math.floor(value)));
}

const graphemeSegmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
const INITIAL_LOCAL_WINDOW = 64;

/**
 * True for BMP code units that can never act as Extend, ZWJ, SpacingMark, Prepend,
 * Hangul Jamo L/V/T, Indic conjunct, Extended_Pictographic, Regional Indicator, or
 * surrogate: ASCII (0x00..0x7F), CJK Unified Ideographs (0x4E00..0x9FFF), and
 * precomposed Hangul Syllables (0xAC00..0xD7A3).
 */
function isSimpleBmpCodeUnit(code: number): boolean {
  return (
    code < 0x80 ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7a3)
  );
}

/**
 * True when `pos` is a guaranteed, context-free grapheme cluster boundary in `text`
 * (either string start/end, or between two simple BMP code units excluding `\r\n`).
 * No UAX #29 state (RI parity, ZWJ, Indic conjuncts, Hangul Jamo, Prepend/Extend)
 * can cross such a boundary.
 */
function isSafeSimpleBoundary(text: string, pos: number): boolean {
  if (pos <= 0 || pos >= text.length) return true;
  const prev = text.charCodeAt(pos - 1);
  const curr = text.charCodeAt(pos);
  if (!isSimpleBmpCodeUnit(prev) || !isSimpleBmpCodeUnit(curr)) return false;
  return !(prev === 0x0d && curr === 0x0a);
}

function isRegionalIndicatorAt(text: string, pos: number): boolean {
  if (pos < 0 || pos + 1 >= text.length) return false;
  if (text.charCodeAt(pos) !== 0xd83c) return false;
  const low = text.charCodeAt(pos + 1);
  return low >= 0xdde6 && low <= 0xddff;
}

/**
 * Aligns a candidate window start so it never splits a UTF-16 surrogate pair and
 * preserves Regional Indicator (U+1F1E6..U+1F1FF) pair parity from the start of
 * any contiguous RI run.
 */
function alignWindowStart(text: string, pos: number): number {
  let start = pos;
  if (start <= 0) return 0;
  const c = text.charCodeAt(start);
  if (c >= 0xdc00 && c <= 0xdfff) {
    const prev = text.charCodeAt(start - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) {
      start -= 1;
    }
  }
  if (start <= 0) return 0;

  if (isRegionalIndicatorAt(text, start) && isRegionalIndicatorAt(text, start - 2)) {
    let riBefore = 0;
    let cursor = start - 2;
    while (cursor >= 0 && isRegionalIndicatorAt(text, cursor)) {
      riBefore += 1;
      cursor -= 2;
    }
    if ((riBefore & 1) === 1) {
      start -= 2;
    }
  }
  return start;
}

function alignWindowEnd(text: string, pos: number): number {
  let end = pos;
  if (end >= text.length) return text.length;
  const prev = text.charCodeAt(end - 1);
  const curr = text.charCodeAt(end);
  if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
    end += 1;
  }
  return end;
}

/**
 * Segments a bounded local window around `anchor` using `Intl.Segmenter` (iterating
 * segments rather than using `Segments#containing`, which returns wrong clusters in
 * Bun for ZWJ sequences). Returns ascending UTF-16 boundaries in full-text coordinates
 * along with whether each window edge landed on a guaranteed safe boundary.
 */
function localGraphemeBoundaries(
  text: string,
  anchor: number,
  radius: number
): { boundaries: number[]; start: number; end: number; startIsSafe: boolean; endIsSafe: boolean } {
  const len = text.length;
  const minStart = Math.max(0, anchor - radius);
  let start = minStart;
  let startIsSafe = start === 0;
  for (let p = Math.min(anchor - 1, len - 1); p >= minStart; p--) {
    if (isSafeSimpleBoundary(text, p)) {
      start = p;
      startIsSafe = true;
      break;
    }
  }
  if (!startIsSafe) {
    start = alignWindowStart(text, start);
    startIsSafe = start === 0 || isSafeSimpleBoundary(text, start);
  }

  const maxEnd = Math.min(len, anchor + radius);
  let end = maxEnd;
  let endIsSafe = end === len;
  for (let p = Math.max(anchor + 1, 1); p <= maxEnd; p++) {
    if (isSafeSimpleBoundary(text, p)) {
      end = p;
      endIsSafe = true;
      break;
    }
  }
  if (!endIsSafe) {
    end = alignWindowEnd(text, end);
    endIsSafe = end === len || isSafeSimpleBoundary(text, end);
  }

  const slice = start === 0 && end === len ? text : text.slice(start, end);
  const boundaries: number[] = [];
  for (const { index: segIdx } of graphemeSegmenter.segment(slice)) {
    boundaries.push(start + segIdx);
  }
  boundaries.push(end);
  return { boundaries, start, end, startIsSafe, endIsSafe };
}

/** UTF-16 index of the grapheme boundary before `index` (0 at the start). */
export function prevGraphemeBoundary(text: string, index: number): number {
  const len = text.length;
  if (index <= 0 || len === 0) return 0;
  if (index > len) return len;
  if (Number.isInteger(index) && isSafeSimpleBoundary(text, index - 1)) {
    return index - 1;
  }

  const anchor = Math.floor(index);
  let radius = INITIAL_LOCAL_WINDOW;
  while (true) {
    const { boundaries, start, end, startIsSafe, endIsSafe } = localGraphemeBoundaries(
      text,
      anchor,
      radius
    );
    let matchIdx = -1;
    for (let i = boundaries.length - 1; i >= 0; i--) {
      if (boundaries[i]! < index) {
        matchIdx = i;
        break;
      }
    }

    const leftOk = startIsSafe || matchIdx >= 2;
    const rightOk = endIsSafe || (matchIdx >= 0 && matchIdx < boundaries.length - 2);
    if ((leftOk && rightOk) || (start === 0 && end === len)) {
      return matchIdx >= 0 ? boundaries[matchIdx]! : 0;
    }
    radius = Math.min(len, radius * 4);
  }
}

/** UTF-16 index of the grapheme boundary after `index` (`text.length` at the end). */
export function nextGraphemeBoundary(text: string, index: number): number {
  const len = text.length;
  if (index < 0) return 0;
  if (index >= len) return len;
  if (Number.isInteger(index) && isSafeSimpleBoundary(text, index + 1)) {
    return index + 1;
  }

  const anchor = Math.floor(index);
  let radius = INITIAL_LOCAL_WINDOW;
  while (true) {
    const { boundaries, start, end, startIsSafe, endIsSafe } = localGraphemeBoundaries(
      text,
      anchor,
      radius
    );
    let matchIdx = -1;
    for (let i = 0; i < boundaries.length; i++) {
      if (boundaries[i]! > index) {
        matchIdx = i;
        break;
      }
    }

    const leftOk = startIsSafe || matchIdx >= 2;
    const rightOk = endIsSafe || (matchIdx >= 0 && matchIdx < boundaries.length - 2);
    if ((leftOk && rightOk) || (start === 0 && end === len)) {
      return matchIdx >= 0 ? boundaries[matchIdx]! : len;
    }
    radius = Math.min(len, radius * 4);
  }
}

/** Snaps `index` down to the start of the grapheme cluster that contains it. */
export function floorGraphemeBoundary(text: string, index: number): number {
  if (index <= 0 || text.length === 0) return 0;
  if (index >= text.length) return text.length;
  if (Number.isInteger(index) && isSafeSimpleBoundary(text, index)) return index;
  return prevGraphemeBoundary(text, index + 1);
}

/** Snaps `index` up to the end of the grapheme cluster it falls inside. */
export function ceilGraphemeBoundary(text: string, index: number): number {
  if (index >= text.length) return text.length;
  if (index <= 0) return 0;
  if (Number.isInteger(index) && isSafeSimpleBoundary(text, index)) return index;
  return nextGraphemeBoundary(text, index - 1);
}

function isSingleGrapheme(text: string): boolean {
  return text.length > 0 && nextGraphemeBoundary(text, 0) === text.length;
}

export class FocusManager {
  focusedNodeKey: string | null = null;
  focusedTestID: string | null = null;
  selectionStart = 0;
  selectionEnd = 0;
  caretVisible = false;
  composingText = '';
  lastCaretResetMs = 0;
  blinkIntervalMs: number;

  constructor(options?: { blinkIntervalMs?: number }) {
    this.blinkIntervalMs = options?.blinkIntervalMs ?? 530;
  }

  getState(): FocusState {
    return {
      focusedNodeKey: this.focusedNodeKey,
      focusedTestID: this.focusedTestID,
      selectionStart: this.selectionStart,
      selectionEnd: this.selectionEnd,
      caretVisible: this.caretVisible,
      composingText: this.composingText,
      lastCaretResetMs: this.lastCaretResetMs,
    };
  }

  focus(
    node: LayoutNode,
    nodeKey?: string,
    nowMs = 0,
    prevFocusedNode?: LayoutNode | null
  ): FocusState {
    if (!isFocusableNode(node)) {
      return this.blur(prevFocusedNode);
    }
    const nextKey = nodeKey ?? getFocusNodeKey(node);
    const wasFocused = this.focusedNodeKey === nextKey;
    if (!wasFocused && prevFocusedNode && prevFocusedNode !== node) {
      if (typeof prevFocusedNode.onBlur === 'function') {
        prevFocusedNode.onBlur();
      }
    }

    const textLen = typeof node.text === 'string' ? node.text.length : 0;
    this.focusedNodeKey = nextKey;
    this.focusedTestID = node.testID ?? null;
    if (!wasFocused) {
      this.selectionStart = textLen;
      this.selectionEnd = textLen;
      this.composingText = '';
    } else {
      this.clampSelection(textLen);
    }
    this.caretVisible = true;
    this.lastCaretResetMs = nowMs;

    if (!wasFocused && typeof node.onFocus === 'function') {
      node.onFocus();
    }
    return this.getState();
  }

  blur(prevFocusedNode?: LayoutNode | null): FocusState {
    const hadFocus = this.focusedNodeKey !== null;
    this.focusedNodeKey = null;
    this.focusedTestID = null;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.caretVisible = false;
    this.composingText = '';

    if (hadFocus && prevFocusedNode && typeof prevFocusedNode.onBlur === 'function') {
      prevFocusedNode.onBlur();
    }
    return this.getState();
  }

  setSelection(
    start: number,
    end: number = start,
    textLength = Number.MAX_SAFE_INTEGER
  ): { selectionStart: number; selectionEnd: number } {
    const safeMax =
      Number.isFinite(textLength) && textLength >= 0 ? Math.floor(textLength) : 0;
    const rawStart = clampIndex(start, safeMax);
    const rawEnd = clampIndex(end, safeMax);
    this.selectionStart = Math.min(rawStart, rawEnd);
    this.selectionEnd = Math.max(rawStart, rawEnd);
    return {
      selectionStart: this.selectionStart,
      selectionEnd: this.selectionEnd,
    };
  }

  clampSelection(textLength: number): void {
    const safeMax = Math.max(0, Number.isFinite(textLength) ? Math.floor(textLength) : 0);
    const start = clampIndex(this.selectionStart, safeMax);
    const end = clampIndex(this.selectionEnd, safeMax);
    this.selectionStart = Math.min(start, end);
    this.selectionEnd = Math.max(start, end);
  }

  updateBlink(nowMs: number): boolean {
    if (!this.focusedNodeKey) {
      this.caretVisible = false;
      return false;
    }
    if (this.blinkIntervalMs <= 0) {
      this.caretVisible = true;
      return true;
    }
    const elapsed = Math.max(0, nowMs - this.lastCaretResetMs);
    this.caretVisible = Math.floor(elapsed / this.blinkIntervalMs) % 2 === 0;
    return this.caretVisible;
  }

  handleKeyDown(
    node: LayoutNode | null,
    payload: KeyInputPayload,
    nowMs = 0
  ): KeyHandleResult {
    if (!this.focusedNodeKey || !node || !isFocusableNode(node)) {
      return {
        handled: false,
        changed: false,
        submitted: false,
        blurred: false,
        text: '',
        selectionStart: this.selectionStart,
        selectionEnd: this.selectionEnd,
      };
    }

    if (!payload || typeof payload.key !== 'string' || payload.key.length === 0) {
      const current = typeof node.text === 'string' ? node.text : '';
      return {
        handled: false,
        changed: false,
        submitted: false,
        blurred: false,
        text: current,
        selectionStart: this.selectionStart,
        selectionEnd: this.selectionEnd,
      };
    }

    const currentText = typeof node.text === 'string' ? node.text : '';
    this.clampSelection(currentText.length);
    // Selection indices stay in UTF-16 code units (RN semantics) but never split a grapheme.
    this.selectionStart = floorGraphemeBoundary(currentText, this.selectionStart);
    this.selectionEnd = ceilGraphemeBoundary(currentText, this.selectionEnd);
    const { key, shiftKey = false, ctrlKey = false, metaKey = false, altKey = false } = payload;

    const resetCaret = () => {
      this.caretVisible = true;
      this.lastCaretResetMs = nowMs;
    };

    if (key === 'Escape') {
      this.blur(node);
      return {
        handled: true,
        changed: false,
        submitted: false,
        blurred: true,
        text: currentText,
        selectionStart: 0,
        selectionEnd: 0,
      };
    }

    if (key === 'Enter') {
      resetCaret();
      if (typeof node.onSubmitEditing === 'function') {
        node.onSubmitEditing(currentText);
      }
      return {
        handled: true,
        changed: false,
        submitted: true,
        blurred: false,
        text: currentText,
        selectionStart: this.selectionStart,
        selectionEnd: this.selectionEnd,
      };
    }

    if (key === 'ArrowLeft') {
      resetCaret();
      if (shiftKey) {
        this.selectionStart = prevGraphemeBoundary(currentText, this.selectionStart);
      } else if (this.selectionStart !== this.selectionEnd) {
        this.selectionEnd = this.selectionStart;
      } else {
        const next = prevGraphemeBoundary(currentText, this.selectionStart);
        this.selectionStart = next;
        this.selectionEnd = next;
      }
      return {
        handled: true,
        changed: false,
        submitted: false,
        blurred: false,
        text: currentText,
        selectionStart: this.selectionStart,
        selectionEnd: this.selectionEnd,
      };
    }

    if (key === 'ArrowRight') {
      resetCaret();
      if (shiftKey) {
        this.selectionEnd = nextGraphemeBoundary(currentText, this.selectionEnd);
      } else if (this.selectionStart !== this.selectionEnd) {
        this.selectionStart = this.selectionEnd;
      } else {
        const next = nextGraphemeBoundary(currentText, this.selectionEnd);
        this.selectionStart = next;
        this.selectionEnd = next;
      }
      return {
        handled: true,
        changed: false,
        submitted: false,
        blurred: false,
        text: currentText,
        selectionStart: this.selectionStart,
        selectionEnd: this.selectionEnd,
      };
    }

    if (key === 'Home') {
      resetCaret();
      this.selectionStart = 0;
      if (!shiftKey) this.selectionEnd = 0;
      return {
        handled: true,
        changed: false,
        submitted: false,
        blurred: false,
        text: currentText,
        selectionStart: this.selectionStart,
        selectionEnd: this.selectionEnd,
      };
    }

    if (key === 'End') {
      resetCaret();
      this.selectionEnd = currentText.length;
      if (!shiftKey) this.selectionStart = currentText.length;
      return {
        handled: true,
        changed: false,
        submitted: false,
        blurred: false,
        text: currentText,
        selectionStart: this.selectionStart,
        selectionEnd: this.selectionEnd,
      };
    }

    if (key === 'Backspace') {
      resetCaret();
      let nextText = currentText;
      if (this.selectionStart !== this.selectionEnd) {
        nextText =
          currentText.slice(0, this.selectionStart) + currentText.slice(this.selectionEnd);
        this.selectionEnd = this.selectionStart;
      } else if (this.selectionStart > 0) {
        const prev = prevGraphemeBoundary(currentText, this.selectionStart);
        nextText = currentText.slice(0, prev) + currentText.slice(this.selectionStart);
        this.selectionStart = prev;
        this.selectionEnd = prev;
      } else {
        return {
          handled: true,
          changed: false,
          submitted: false,
          blurred: false,
          text: currentText,
          selectionStart: this.selectionStart,
          selectionEnd: this.selectionEnd,
        };
      }
      this.composingText = '';
      node.text = nextText;
      if (typeof node.onChangeText === 'function') {
        node.onChangeText(nextText);
      }
      return {
        handled: true,
        changed: true,
        submitted: false,
        blurred: false,
        text: nextText,
        selectionStart: this.selectionStart,
        selectionEnd: this.selectionEnd,
      };
    }

    if (key === 'Delete') {
      resetCaret();
      let nextText = currentText;
      if (this.selectionStart !== this.selectionEnd) {
        nextText =
          currentText.slice(0, this.selectionStart) + currentText.slice(this.selectionEnd);
        this.selectionEnd = this.selectionStart;
      } else if (this.selectionStart < currentText.length) {
        nextText =
          currentText.slice(0, this.selectionStart) +
          currentText.slice(nextGraphemeBoundary(currentText, this.selectionStart));
      } else {
        return {
          handled: true,
          changed: false,
          submitted: false,
          blurred: false,
          text: currentText,
          selectionStart: this.selectionStart,
          selectionEnd: this.selectionEnd,
        };
      }
      this.composingText = '';
      node.text = nextText;
      if (typeof node.onChangeText === 'function') {
        node.onChangeText(nextText);
      }
      return {
        handled: true,
        changed: true,
        submitted: false,
        blurred: false,
        text: nextText,
        selectionStart: this.selectionStart,
        selectionEnd: this.selectionEnd,
      };
    }

    // Printable character insertion (ignore modifier shortcuts like Cmd+C / Ctrl+A)
    if (!ctrlKey && !metaKey && !altKey && isSingleGrapheme(key)) {
      return this.insertText(node, key, nowMs);
    }

    return {
      handled: false,
      changed: false,
      submitted: false,
      blurred: false,
      text: currentText,
      selectionStart: this.selectionStart,
      selectionEnd: this.selectionEnd,
    };
  }

  insertText(node: LayoutNode | null, input: unknown, nowMs = 0): KeyHandleResult {
    if (!this.focusedNodeKey || !node || !isFocusableNode(node)) {
      return {
        handled: false,
        changed: false,
        submitted: false,
        blurred: false,
        text: '',
        selectionStart: this.selectionStart,
        selectionEnd: this.selectionEnd,
      };
    }
    const currentText = typeof node.text === 'string' ? node.text : '';
    if (typeof input !== 'string' || input.length === 0) {
      return {
        handled: false,
        changed: false,
        submitted: false,
        blurred: false,
        text: currentText,
        selectionStart: this.selectionStart,
        selectionEnd: this.selectionEnd,
      };
    }

    this.clampSelection(currentText.length);
    this.selectionStart = floorGraphemeBoundary(currentText, this.selectionStart);
    this.selectionEnd = ceilGraphemeBoundary(currentText, this.selectionEnd);
    const nextText =
      currentText.slice(0, this.selectionStart) + input + currentText.slice(this.selectionEnd);
    const nextCaret = this.selectionStart + input.length;
    this.selectionStart = nextCaret;
    this.selectionEnd = nextCaret;
    this.composingText = '';
    this.caretVisible = true;
    this.lastCaretResetMs = nowMs;

    node.text = nextText;
    if (typeof node.onChangeText === 'function') {
      node.onChangeText(nextText);
    }
    return {
      handled: true,
      changed: true,
      submitted: false,
      blurred: false,
      text: nextText,
      selectionStart: this.selectionStart,
      selectionEnd: this.selectionEnd,
    };
  }

  handleCompositionUpdate(node: LayoutNode | null, text: unknown, nowMs = 0): void {
    if (!this.focusedNodeKey || !node || !isFocusableNode(node)) return;
    if (typeof text !== 'string') return;
    this.composingText = text;
    this.caretVisible = true;
    this.lastCaretResetMs = nowMs;
  }

  handleCompositionEnd(node: LayoutNode | null, text: unknown, nowMs = 0): KeyHandleResult {
    if (!this.focusedNodeKey || !node || !isFocusableNode(node)) {
      this.composingText = '';
      return {
        handled: false,
        changed: false,
        submitted: false,
        blurred: false,
        text: '',
        selectionStart: this.selectionStart,
        selectionEnd: this.selectionEnd,
      };
    }
    this.composingText = '';
    return this.insertText(node, text, nowMs);
  }

  /**
   * Synchronizes focus, selection, caret visibility, and composing text props
   * onto the laid-out scene tree so Skia and browser CanvasKit renderers can paint
   * the active focus ring, selection highlight, and caret directly from the Scene IR.
   */
  syncNodeFocusProps(root: LayoutNode | null): void {
    if (!root) return;
    let foundFocused = false;

    const walk = (node: LayoutNode, path: string) => {
      const key = getFocusNodeKey(node, path);
      if (this.focusedNodeKey && key === this.focusedNodeKey && isFocusableNode(node)) {
        foundFocused = true;
        const textLen = typeof node.text === 'string' ? node.text.length : 0;
        this.clampSelection(textLen);
        node.focused = true;
        node.selectionStart = this.selectionStart;
        node.selectionEnd = this.selectionEnd;
        node.caretVisible = this.caretVisible;
        node.composingText = this.composingText;
      } else if (node.type === 'TextInput' || node.focused !== undefined) {
        node.focused = false;
        node.caretVisible = false;
        node.composingText = '';
      }

      const children = node.children ?? [];
      for (let i = 0; i < children.length; i++) {
        walk(children[i]!, `${path}.${i}`);
      }
    };

    walk(root, 'root');

    if (this.focusedNodeKey && !foundFocused) {
      this.focusedNodeKey = null;
      this.focusedTestID = null;
      this.selectionStart = 0;
      this.selectionEnd = 0;
      this.caretVisible = false;
      this.composingText = '';
    }
  }
}
