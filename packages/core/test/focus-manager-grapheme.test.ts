import { describe, expect, test } from 'bun:test';
import {
  FocusManager,
  ceilGraphemeBoundary,
  floorGraphemeBoundary,
  nextGraphemeBoundary,
  prevGraphemeBoundary,
} from '../src/focus-manager.ts';
import type { LayoutNode } from '../src/scene.ts';

const refSegmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

function refBoundaries(text: string): number[] {
  const out: number[] = [];
  for (const { index } of refSegmenter.segment(text)) out.push(index);
  out.push(text.length);
  return out;
}

function refPrev(text: string, index: number): number {
  const b = refBoundaries(text);
  for (let i = b.length - 1; i >= 0; i--) {
    if (b[i]! < index) return b[i]!;
  }
  return 0;
}

function refNext(text: string, index: number): number {
  for (const boundary of refBoundaries(text)) {
    if (boundary > index) return boundary;
  }
  return text.length;
}

function refFloor(text: string, index: number): number {
  return index <= 0 ? 0 : refPrev(text, index + 1);
}

function refCeil(text: string, index: number): number {
  return index >= text.length ? text.length : refNext(text, index - 1);
}

function assertExactParityAtAllIndices(text: string, label: string): void {
  const b = refBoundaries(text);
  const fastRefPrev = (idx: number): number => {
    for (let i = b.length - 1; i >= 0; i--) {
      if (b[i]! < idx) return b[i]!;
    }
    return 0;
  };
  const fastRefNext = (idx: number): number => {
    for (let i = 0; i < b.length; i++) {
      if (b[i]! > idx) return b[i]!;
    }
    return text.length;
  };

  for (let i = -1; i <= text.length + 1; i++) {
    const expPrev = fastRefPrev(i);
    const expNext = fastRefNext(i);
    const expFloor = i <= 0 ? 0 : fastRefPrev(i + 1);
    const expCeil = i >= text.length ? text.length : fastRefNext(i - 1);

    if (prevGraphemeBoundary(text, i) !== expPrev) {
      throw new Error(`${label}: prevGraphemeBoundary mismatch at ${i} (got ${prevGraphemeBoundary(text, i)}, expected ${expPrev})`);
    }
    if (nextGraphemeBoundary(text, i) !== expNext) {
      throw new Error(`${label}: nextGraphemeBoundary mismatch at ${i} (got ${nextGraphemeBoundary(text, i)}, expected ${expNext})`);
    }
    if (floorGraphemeBoundary(text, i) !== expFloor) {
      throw new Error(`${label}: floorGraphemeBoundary mismatch at ${i} (got ${floorGraphemeBoundary(text, i)}, expected ${expFloor})`);
    }
    if (ceilGraphemeBoundary(text, i) !== expCeil) {
      throw new Error(`${label}: ceilGraphemeBoundary mismatch at ${i} (got ${ceilGraphemeBoundary(text, i)}, expected ${expCeil})`);
    }
  }
}

describe('FocusManager grapheme boundaries: exact parity with full-string Intl.Segmenter', () => {
  test('pure ASCII, empty string, single chars, and CRLF combinations', () => {
    const cases: Array<[string, string]> = [
      ['empty', ''],
      ['single ascii', 'a'],
      ['pure ascii', 'Hello, OpenPeach! 0123456789 #*'],
      ['crlf simple', 'a\r\nb'],
      ['crlf clusters', '\r\n\r\n\r\n\n\r\r\n'],
      ['standalone cr and lf', 'x\ry\nz\r\nw\r\r\n\n'],
      ['ascii controls', '\x00\x01\x1f\x7f\r\nabc'],
    ];
    for (const [label, text] of cases) {
      assertExactParityAtAllIndices(text, label);
    }
  });

  test('combining marks, Hangul Jamo, CJK, Hiragana/Katakana, Indic, and Prepend', () => {
    const cases: Array<[string, string]> = [
      ['latin combining', 'cafe\u0301 re\u0301sume\u0301 a\u0300\u0323\u0301z'],
      ['hangul jamo decomposed', '\u1100\u1161\u11A8\u1102\u1165\u11BCabc\u1100\u1161'],
      ['hangul precomposed + jamo', '안녕하세요\u11A8한글テスト漢字'],
      ['cjk + kana voiced', '漢字かなカナか\u3099は\u309A𠮷野家'],
      ['indic conjuncts', 'क\u094Dषत्रिय न\u094Dय\u093Eय'],
      ['prepend + ascii', '\u06001\u0600a\u0600\r\n\u070Fbc'],
      ['long combining cluster (>64 units)', 'x' + 'e' + '\u0301'.repeat(160) + 'y'],
    ];
    for (const [label, text] of cases) {
      assertExactParityAtAllIndices(text, label);
    }
  });

  test('surrogate pairs, ZWJ emoji, skin tones, keycaps, and lone surrogates', () => {
    const cases: Array<[string, string]> = [
      ['surrogate pairs', 'a😀😁😂𠮷𝐀b'],
      ['zwj family & skin tones', 'x👨‍👩‍👧‍👦👍🏽👩🏽‍❤️‍💋‍👨🏿🏴󠁧󠁢󠁳󠁣󠁴󠁿y'],
      ['keycap sequences', '0️⃣1️⃣2️⃣#️⃣*️⃣1\u20E3#a*9'],
      ['lone surrogates', 'a\uD800b\uDC00c\uDC00\uD800d\uD83D\uDE00e'],
      ['giant zwj chain (>64 units)', 'a' + '👨\u200D'.repeat(40) + '👨b'],
      ['pure emoji unbroken (>300 units)', ('😀👨‍👩‍👧‍👦👍🏽👩🏽‍❤️‍💋‍👨🏿🏴󠁧󠁢󠁳󠁣󠁴󠁿').repeat(10)],
      ['pure cjk/hangul unbroken (>300 units)', ('한글漢字日本語').repeat(60)],
    ];
    for (const [label, text] of cases) {
      assertExactParityAtAllIndices(text, label);
    }
  });

  test('long contiguous Regional Indicator flag chains at both even and odd offsets', () => {
    const flags = '🇺🇸🇰🇷🇯🇵🇫🇷🇩🇪🇬🇧🇨🇦🇦🇺🇧🇷🇮🇳';
    const longFlags = flags.repeat(12); // 480 UTF-16 code units = 240 RIs = 120 flags
    const oddFlags = '🇺' + longFlags; // shifted by 1 RI (odd parity throughout!)
    const cases: Array<[string, string]> = [
      ['even RI chain', longFlags],
      ['odd RI chain', oddFlags],
      ['ascii + even RI + ascii', `a${longFlags}b`],
      ['ascii + odd RI + ascii', `ab${oddFlags}cd`],
      ['emoji + odd RI + emoji', `😀${oddFlags}👍🏽`],
      ['prepend + odd RI', `\u0600${oddFlags}`],
    ];
    for (const [label, text] of cases) {
      assertExactParityAtAllIndices(text, label);
    }
  });

  test('FocusManager key editing and mid-surrogate selection parity on complex Unicode', () => {
    const initial = 'a\r\ne\u03011️⃣👨‍👩‍👧‍👦👍🏽🇺🇸🇰🇷🇯🇵한글𠮷b';
    const node: LayoutNode = {
      type: 'TextInput',
      text: initial,
      children: [],
    } as unknown as LayoutNode;
    const fm = new FocusManager();
    fm.focus(node, 'id:unicode-test', 0);

    // Step left across every cluster from end to start, verifying against refPrev.
    let expectedPos = initial.length;
    while (expectedPos > 0) {
      const res = fm.handleKeyDown(node, { key: 'ArrowLeft' }, 0);
      expectedPos = refPrev(initial, expectedPos);
      expect(res.selectionStart).toBe(expectedPos);
      expect(res.selectionEnd).toBe(expectedPos);
    }

    // Step right across every cluster from start to end, verifying against refNext.
    while (expectedPos < initial.length) {
      const res = fm.handleKeyDown(node, { key: 'ArrowRight' }, 0);
      expectedPos = refNext(initial, expectedPos);
      expect(res.selectionStart).toBe(expectedPos);
      expect(res.selectionEnd).toBe(expectedPos);
    }

    // Mid-surrogate / mid-cluster selection snaps identically to refFloor / refCeil.
    for (let pos = 0; pos <= initial.length; pos++) {
      fm.setSelection(pos, pos, initial.length);
      // Enter does not mutate text, only snaps selectionStart/selectionEnd.
      const res = fm.handleKeyDown(node, { key: 'Enter' }, 0);
      expect(res.selectionStart).toBe(refFloor(initial, pos));
      expect(res.selectionEnd).toBe(refCeil(initial, pos));
    }

    // Backspace deletes whole clusters including trailing RI flag and ZWJ family.
    fm.setSelection(initial.length, initial.length, initial.length);
    let expectedText = initial;
    for (let step = 0; step < 6; step++) {
      const cut = refPrev(expectedText, expectedText.length);
      expectedText = expectedText.slice(0, cut);
      const res = fm.handleKeyDown(node, { key: 'Backspace' }, 0);
      expect(res.text).toBe(expectedText);
      expect(res.selectionStart).toBe(expectedText.length);
      expect(res.selectionEnd).toBe(expectedText.length);
    }
  });

  test('23,000-char multilingual/emoji document x 60 keystrokes completes in <5 ms with exact parity', () => {
    const chunk = 'Hello OpenPeach! 한글 漢字 café\u0301 1️⃣ 👨‍👩‍👧‍👦 👍🏽 🇺🇸🇰🇷🇯🇵\r\n';
    const doc = chunk.repeat(Math.ceil(23_000 / chunk.length));
    expect(doc.length).toBeGreaterThanOrEqual(23_000);

    const node: LayoutNode = {
      type: 'TextInput',
      text: doc,
      children: [],
    } as unknown as LayoutNode;
    const fm = new FocusManager();
    fm.focus(node, 'id:large-doc', 0);
    fm.setSelection(Math.floor(doc.length / 2), Math.floor(doc.length / 2), doc.length);

    // Warm up JIT once on a tiny input so measurement reflects steady-state keystrokes.
    const warmNode = { type: 'TextInput', text: 'ab😀', children: [] } as unknown as LayoutNode;
    const warmFm = new FocusManager();
    warmFm.focus(warmNode, 'id:warm', 0);
    warmFm.handleKeyDown(warmNode, { key: 'ArrowLeft' }, 0);
    warmFm.handleKeyDown(warmNode, { key: 'ArrowRight' }, 0);

    const keys = [
      'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowRight', 'a', 'b', 'Backspace', 'Delete',
      'ArrowLeft', 'ArrowLeft', 'ArrowRight', 'ArrowRight',
    ];

    // Compute expected final text/selection using reference full-string segmenter.
    let refText = doc;
    let refStart = Math.floor(doc.length / 2);
    let refEnd = refStart;
    for (let i = 0; i < 60; i++) {
      const k = keys[i % keys.length]!;
      refStart = refFloor(refText, refStart);
      refEnd = refCeil(refText, refEnd);
      if (k === 'ArrowLeft') {
        const next = refPrev(refText, refStart);
        refStart = next;
        refEnd = next;
      } else if (k === 'ArrowRight') {
        const next = refNext(refText, refEnd);
        refStart = next;
        refEnd = next;
      } else if (k === 'Backspace') {
        const prev = refPrev(refText, refStart);
        refText = refText.slice(0, prev) + refText.slice(refStart);
        refStart = prev;
        refEnd = prev;
      } else if (k === 'Delete') {
        const next = refNext(refText, refStart);
        refText = refText.slice(0, refStart) + refText.slice(next);
      } else {
        refText = refText.slice(0, refStart) + k + refText.slice(refEnd);
        refStart += k.length;
        refEnd = refStart;
      }
    }

    const t0 = performance.now();
    for (let i = 0; i < 60; i++) {
      fm.handleKeyDown(node, { key: keys[i % keys.length]! }, i * 16);
    }
    const elapsedMs = performance.now() - t0;

    expect(node.text).toBe(refText);
    expect(fm.selectionStart).toBe(refStart);
    expect(fm.selectionEnd).toBe(refEnd);
    expect(elapsedMs).toBeLessThan(5);
  });
});
