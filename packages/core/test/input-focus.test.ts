import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FocusManager,
  FrameLoop,
  buildAccessibilityTree,
  computeCaretXWithSkia,
  findByTestId,
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  type SceneNodeInput,
} from '../src/index.ts';

function createTextInputApp() {
  let value = '';
  const submittedValues: string[] = [];
  let focusCount = 0;
  let blurCount = 0;

  const renderRoot = (): SceneNodeInput => ({
    type: 'View',
    testID: 'root',
    style: {
      width: 393,
      height: 852,
      padding: 24,
      paddingTop: 72,
      gap: 16,
      backgroundColor: '#F2F2F7',
    },
    children: [
      {
        type: 'View',
        testID: 'header-card',
        style: {
          width: 345,
          padding: 16,
          borderRadius: 16,
          backgroundColor: '#FFFFFF',
          gap: 6,
        },
        children: [
          {
            type: 'Text',
            testID: 'header-title',
            text: 'Quick Note',
            style: {
              fontSize: 22,
              fontWeight: '700',
              color: '#1C1C1E',
            },
          },
          {
            type: 'Text',
            testID: 'header-subtitle',
            text: 'Tap below to edit with keyboard or IME',
            style: {
              fontSize: 14,
              color: '#6E6E73',
            },
          },
        ],
      },
      {
        type: 'TextInput',
        testID: 'note-input',
        text: value,
        placeholder: 'Enter note...',
        onChangeText: (next: string) => {
          value = next;
        },
        onSubmitEditing: (submitted: string) => {
          submittedValues.push(submitted);
        },
        onFocus: () => {
          focusCount += 1;
        },
        onBlur: () => {
          blurCount += 1;
        },
        style: {
          width: 345,
          height: 48,
          paddingHorizontal: 14,
          paddingVertical: 12,
          borderRadius: 12,
          backgroundColor: '#FFFFFF',
          borderColor: '#C7C7CC',
          borderWidth: 1,
          fontSize: 16,
          color: '#1C1C1E',
        },
      },
      {
        type: 'View',
        testID: 'outside-area',
        style: {
          width: 345,
          height: 120,
          borderRadius: 16,
          backgroundColor: '#E5E5EA',
          padding: 16,
        },
        children: [
          {
            type: 'Text',
            testID: 'submitted-status',
            text:
              submittedValues.length > 0
                ? `Submitted: ${submittedValues[submittedValues.length - 1]}`
                : 'Not submitted yet',
            style: {
              fontSize: 14,
              color: '#3A3A3C',
            },
          },
        ],
      },
    ],
  });

  const loop = new FrameLoop({ renderRoot, profile: 'iphone-17-pro', deterministic: true });
  return {
    loop,
    getValue: () => value,
    setValue: (v: string) => {
      value = v;
    },
    getSubmittedValues: () => submittedValues,
    getFocusCount: () => focusCount,
    getBlurCount: () => blurCount,
  };
}

describe('Todo 3: Keyboard Input, Focus Tree, Caret/Selection & TextInput Bridge', () => {
  test('tap-to-focus on TextInput updates focusedNodeKey, focus state, and damage rects', () => {
    const app = createTextInputApp();
    expect(app.loop.focusManager).toBeInstanceOf(FocusManager);
    expect(app.loop.focusManager.focusedNodeKey).toBeNull();

    const inputNode = findByTestId(app.loop.scene, 'note-input');
    expect(inputNode).not.toBeNull();
    expect(inputNode!.focused).toBeFalsy();

    const rect = inputNode!.presentationRect;
    app.loop.enqueueInput({
      type: 'tap',
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
    });
    const snap = app.loop.step();

    expect(app.loop.focusManager.focusedNodeKey).toBe('id:note-input');
    expect(app.loop.focusedTestId).toBe('note-input');
    expect(app.getFocusCount()).toBe(1);

    const focusedNode = findByTestId(snap.scene, 'note-input');
    expect(focusedNode?.focused).toBe(true);
    expect(focusedNode?.caretVisible).toBe(true);
    expect(focusedNode?.selectionStart).toBe(0);
    expect(focusedNode?.selectionEnd).toBe(0);
    expect(snap.damageRects.some((d) => d.nodeKey === 'id:note-input' && d.reason === 'focus')).toBe(
      true
    );

    const a11y = buildAccessibilityTree(snap.scene);
    const a11yInput = a11y?.children.find((c) => c.testID === 'note-input');
    expect(a11yInput?.focused).toBe(true);
  });

  test('typing ASCII ("Hello", Backspace, "!" -> "Hell!") and Korean IME compositionend', () => {
    const app = createTextInputApp();
    const inputRect = findByTestId(app.loop.scene, 'note-input')!.presentationRect;

    // Focus TextInput
    app.loop.enqueueInput({ type: 'tap', x: inputRect.x + 20, y: inputRect.y + 20 });
    app.loop.step();

    // Type "Hello"
    for (const ch of ['H', 'e', 'l', 'l', 'o']) {
      app.loop.enqueueInput({ type: 'key', key: ch });
      app.loop.step();
    }
    expect(app.getValue()).toBe('Hello');
    expect(app.loop.focusManager.selectionStart).toBe(5);
    expect(app.loop.focusManager.selectionEnd).toBe(5);

    // Backspace -> "Hell"
    app.loop.enqueueInput({ type: 'key', key: 'Backspace' });
    app.loop.step();
    expect(app.getValue()).toBe('Hell');
    expect(app.loop.focusManager.selectionStart).toBe(4);

    // Type "!" -> "Hell!"
    app.loop.enqueueInput({ type: 'key', key: '!' });
    app.loop.step();
    expect(app.getValue()).toBe('Hell!');
    expect(app.loop.focusManager.selectionStart).toBe(5);

    // Korean IME composition: compositionupdate then compositionend
    app.loop.enqueueInput({ type: 'compositionupdate', value: '안' });
    const composingSnap = app.loop.step();
    expect(findByTestId(composingSnap.scene, 'note-input')?.composingText).toBe('안');

    app.loop.enqueueInput({ type: 'compositionend', value: ' 안녕' });
    const committedSnap = app.loop.step();
    expect(app.getValue()).toBe('Hell! 안녕');
    expect(app.loop.focusManager.selectionStart).toBe(8);
    expect(app.loop.focusManager.selectionEnd).toBe(8);
    expect(findByTestId(committedSnap.scene, 'note-input')?.composingText).toBe('');
  });

  test('caret position (ArrowLeft/ArrowRight, mid-string edit) and caret X matches Skia glyph advance', async () => {
    const restore = await installSkiaTextMeasurer();
    try {
      const app = createTextInputApp();
      const inputRect = findByTestId(app.loop.scene, 'note-input')!.presentationRect;

      app.loop.enqueueInput({ type: 'tap', x: inputRect.x + 20, y: inputRect.y + 20 });
      app.loop.step();

      for (const ch of ['H', 'e', 'l', 'l', 'o']) {
        app.loop.enqueueInput({ type: 'key', key: ch });
        app.loop.step();
      }
      expect(app.loop.focusManager.selectionStart).toBe(5);

      // Move left twice -> index 3 (between "Hel" and "lo")
      app.loop.enqueueInput({ type: 'key', key: 'ArrowLeft' });
      app.loop.step();
      app.loop.enqueueInput({ type: 'key', key: 'ArrowLeft' });
      app.loop.step();
      expect(app.loop.focusManager.selectionStart).toBe(3);
      expect(app.loop.focusManager.selectionEnd).toBe(3);

      // Move right once -> index 4 (between "Hell" and "o")
      app.loop.enqueueInput({ type: 'key', key: 'ArrowRight' });
      app.loop.step();
      expect(app.loop.focusManager.selectionStart).toBe(4);

      // Insert '-' at index 4 -> "Hell-o"
      app.loop.enqueueInput({ type: 'key', key: '-' });
      app.loop.step();
      expect(app.getValue()).toBe('Hell-o');
      expect(app.loop.focusManager.selectionStart).toBe(5);

      // Verify Skia caret X advances monotonically with glyph widths
      const style = findByTestId(app.loop.scene, 'note-input')!.style!;
      const x0 = await computeCaretXWithSkia('Hell-o', 0, style, 317);
      const x3 = await computeCaretXWithSkia('Hell-o', 3, style, 317);
      const x5 = await computeCaretXWithSkia('Hell-o', 5, style, 317);
      const x6 = await computeCaretXWithSkia('Hell-o', 6, style, 317);

      expect(x0).toBe(0);
      expect(x3).toBeGreaterThan(0);
      expect(x5).toBeGreaterThan(x3);
      expect(x6).toBeGreaterThan(x5);
    } finally {
      restore();
    }
  });

  test('Enter invokes onSubmitEditing and tapping non-editable View blurs focus & ignores keystrokes', () => {
    const app = createTextInputApp();
    const inputRect = findByTestId(app.loop.scene, 'note-input')!.presentationRect;
    const outsideRect = findByTestId(app.loop.scene, 'outside-area')!.presentationRect;

    // Focus and type "Ship 1.0"
    app.loop.enqueueInput({ type: 'tap', x: inputRect.x + 20, y: inputRect.y + 20 });
    app.loop.step();
    for (const ch of 'Ship 1.0') {
      app.loop.enqueueInput({ type: 'key', key: ch });
      app.loop.step();
    }

    // Press Enter -> onSubmitEditing called with "Ship 1.0"
    app.loop.enqueueInput({ type: 'key', key: 'Enter' });
    app.loop.step();
    expect(app.getSubmittedValues()).toEqual(['Ship 1.0']);

    // Tap non-editable View -> blurs focus
    app.loop.enqueueInput({
      type: 'tap',
      x: outsideRect.x + outsideRect.width / 2,
      y: outsideRect.y + outsideRect.height / 2,
    });
    const blurredSnap = app.loop.step();
    expect(app.loop.focusManager.focusedNodeKey).toBeNull();
    expect(app.loop.focusedTestId).toBeNull();
    expect(app.getBlurCount()).toBe(1);
    expect(findByTestId(blurredSnap.scene, 'note-input')?.focused).toBe(false);

    // Subsequent keystrokes & composition are ignored while blurred
    app.loop.enqueueInput({ type: 'key', key: 'X' });
    app.loop.enqueueInput({ type: 'key', key: 'Backspace' });
    app.loop.enqueueInput({ type: 'compositionend', value: '무시됨' });
    app.loop.enqueueInput({ type: 'key', key: 'Enter' });
    app.loop.step();

    expect(app.getValue()).toBe('Ship 1.0');
    expect(app.getSubmittedValues()).toEqual(['Ship 1.0']);
  });

  test('adversarial malformed_input: clamps out-of-bounds selection and ignores non-string/empty inputs', () => {
    const app = createTextInputApp();
    const inputRect = findByTestId(app.loop.scene, 'note-input')!.presentationRect;

    app.loop.enqueueInput({ type: 'tap', x: inputRect.x + 20, y: inputRect.y + 20 });
    app.loop.step();

    app.loop.enqueueInput({ type: 'text', testID: 'note-input', value: 'abc' });
    app.loop.step();

    // Out-of-bounds selection values
    app.loop.enqueueInput({ type: 'selection', selectionStart: -50, selectionEnd: 999 });
    app.loop.step();
    expect(app.loop.focusManager.selectionStart).toBe(0);
    expect(app.loop.focusManager.selectionEnd).toBe(3);

    // Reversed / NaN selection values
    app.loop.focusManager.setSelection(Number.NaN, -10, 3);
    expect(app.loop.focusManager.selectionStart).toBe(0);
    expect(app.loop.focusManager.selectionEnd).toBe(0);

    // Non-string / empty key and compositionend payloads are safely ignored
    app.loop.enqueueInput({ type: 'key', key: '' });
    app.loop.enqueueInput({ type: 'key', key: null as unknown as string });
    app.loop.enqueueInput({ type: 'compositionend', value: '' });
    app.loop.enqueueInput({ type: 'compositionend', value: undefined as unknown as string });
    app.loop.step();
    expect(app.getValue()).toBe('abc');
  });

  test('edits by grapheme cluster: emoji, ZWJ families, and combining marks never leave partial clusters', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    const eAcute = 'e\u0301';
    const hasLoneSurrogate = (text: string) =>
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
    const edit = (text: string) => {
      const fm = new FocusManager();
      const node: any = { type: 'TextInput', text, children: [] };
      fm.focus(node, 'id:t', 0);
      return { fm, node, key: (key: string, shiftKey = false) => fm.handleKeyDown(node, { key, shiftKey }, 0) };
    };

    const emoji = edit('hi\u{1F600}');
    expect(emoji.key('Backspace').text).toBe('hi');

    const zwj = edit(`a${family}`);
    const afterZwj = zwj.key('Backspace');
    expect(afterZwj.text).toBe('a');
    expect(afterZwj.selectionStart).toBe(1);

    const combining = edit(`caf${eAcute}`);
    expect(combining.key('Backspace').text).toBe('caf');

    // Caret movement steps over whole clusters; indices stay in UTF-16 units.
    const nav = edit(`x${family}y`);
    expect(nav.key('ArrowLeft').selectionStart).toBe(1 + family.length);
    expect(nav.key('ArrowLeft').selectionStart).toBe(1);
    const fwd = nav.key('Delete');
    expect(fwd.text).toBe('xy');
    expect(hasLoneSurrogate(fwd.text)).toBe(false);

    const sel = edit(`${eAcute}\u{1F600}`);
    sel.key('Home');
    const extended = sel.key('ArrowRight', true);
    expect(extended.selectionEnd).toBe(eAcute.length);

    // A selection placed inside a cluster is snapped outward before editing.
    const split = edit(`a\u{1F600}b`);
    split.fm.setSelection(2, 2, 4);
    const snapped = split.key('Backspace');
    expect(snapped.text).toBe('ab');
    expect(hasLoneSurrogate(snapped.text)).toBe(false);

    // Single-grapheme key payloads outside the BMP are inserted; named keys are not.
    const typed = edit('ab');
    expect(typed.key('\u{1F600}').text).toBe('ab\u{1F600}');
    expect(typed.key('Tab').handled).toBe(false);
  });

  test('renders focused TextInput with visible focus ring, text, and Skia caret to PNG', async () => {
    const restore = await installSkiaTextMeasurer();
    try {
      const app = createTextInputApp();
      const inputRect = findByTestId(app.loop.scene, 'note-input')!.presentationRect;

      // Render unfocused baseline first
      const unfocusedPng = await renderSceneWithSkia(app.loop.scene!, {
        width: 393,
        height: 320,
        scale: 2,
        backgroundColor: '#F2F2F7',
      });

      // Focus TextInput and type "Hello OpenPeach"
      app.loop.enqueueInput({ type: 'tap', x: inputRect.x + 20, y: inputRect.y + 20 });
      app.loop.step();
      for (const ch of 'Hello OpenPeach') {
        app.loop.enqueueInput({ type: 'key', key: ch });
        app.loop.step();
      }

      const focusedScene = app.loop.scene!;
      const focusedPng = await renderSceneWithSkia(focusedScene, {
        width: 393,
        height: 320,
        scale: 2,
        backgroundColor: '#F2F2F7',
      });

      expect(focusedPng.png.byteLength).toBeGreaterThan(2000);
      expect(focusedPng.backend).toBe('Skia-CanvasKit-Wasm');

      // Verify focused frame visually differs from unfocused frame (focus ring + text + caret)
      let diffPixels = 0;
      for (let i = 0; i < focusedPng.rgba.length; i += 4) {
        if (
          focusedPng.rgba[i] !== unfocusedPng.rgba[i] ||
          focusedPng.rgba[i + 1] !== unfocusedPng.rgba[i + 1] ||
          focusedPng.rgba[i + 2] !== unfocusedPng.rgba[i + 2]
        ) {
          diffPixels += 1;
        }
      }
      expect(diffPixels).toBeGreaterThan(500);

      // Write artifact to OS temp dir for visual inspection
      const outPath = path.join(os.tmpdir(), 'openpeach-t3-textinput.png');
      fs.writeFileSync(outPath, focusedPng.png);
      expect(fs.existsSync(outPath)).toBe(true);
      expect(fs.statSync(outPath).size).toBe(focusedPng.png.byteLength);
    } finally {
      restore();
    }
  });

  test('browser keyboard/IME bridge is wired in index.html and bundled into openpeach-browser-runtime.js (stale_state check)', () => {
    const repoRoot = path.resolve(import.meta.dir, '../../..');
    const html = fs.readFileSync(path.join(repoRoot, 'packages/web/public/index.html'), 'utf8');
    const bundle = fs.readFileSync(
      path.join(repoRoot, 'packages/web/public/openpeach-browser-runtime.js'),
      'utf8'
    );

    expect(html).toContain('id="openpeach-ime-input"');
    expect(html).toContain('createBrowserKeyboardBridge');
    expect(bundle).toContain('createBrowserKeyboardBridge');
    expect(bundle).toContain('compositionend');
  });
});
