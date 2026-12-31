import { describe, expect, test } from 'bun:test';
import {
  computeEditMenuActions,
  createWebViewEditMenuController,
} from '../src/web-view-edit-menu.ts';

function makeFakeInputDoc(initialValue: string, selStart: number, selEnd: number) {
  let value = initialValue;
  let selectionStart = selStart;
  let selectionEnd = selEnd;
  let inputEvents = 0;

  const inputEl: any = {
    tagName: 'INPUT',
    type: 'text',
    readOnly: false,
    disabled: false,
    get value() { return value; },
    set value(v: string) { value = v; },
    get selectionStart() { return selectionStart; },
    get selectionEnd() { return selectionEnd; },
    setSelectionRange(s: number, e: number) {
      selectionStart = s;
      selectionEnd = e;
    },
    dispatchEvent() {
      inputEvents += 1;
      return true;
    },
    getBoundingClientRect() {
      return { x: 40, y: 120, width: 200, height: 32 };
    },
  };

  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const children: any[] = [];
  const doc: any = {
    activeElement: inputEl,
    body: {
      textContent: initialValue,
      appendChild(el: any) { children.push(el); return el; },
    },
    createElement(tag: string) {
      const el: any = {
        tagName: tag.toUpperCase(),
        style: {},
        attrs: {} as Record<string, string>,
        children: [] as any[],
        textContent: '',
        setAttribute(k: string, v: string) { this.attrs[k] = v; },
        appendChild(c: any) { this.children.push(c); return c; },
        addEventListener() {},
        remove() {},
        contains() { return false; },
      };
      return el;
    },
    addEventListener(type: string, fn: (...args: any[]) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (...args: any[]) => void) {
      listeners.get(type)?.delete(fn);
    },
    getSelection() {
      return { toString: () => '', rangeCount: 0 };
    },
  };

  return {
    doc,
    inputEl,
    getInputEvents: () => inputEvents,
  };
}

describe('Epic 1.3: WKWebView Cut/Copy/Paste/Select All Edit Menu', () => {
  test('computeEditMenuActions returns iOS-accurate actions for editable vs static selections', () => {
    expect(
      computeEditMenuActions({
        selectedText: 'Hello',
        isEditable: true,
        hasPasteboardText: true,
        hasSelectableContent: true,
      })
    ).toEqual(['cut', 'copy', 'paste', 'selectAll']);

    expect(
      computeEditMenuActions({
        selectedText: 'Read only',
        isEditable: false,
        hasPasteboardText: true,
        hasSelectableContent: true,
      })
    ).toEqual(['copy', 'selectAll']);
  });

  test('performAction executes copy, cut, paste, and selectAll on editable input fields', async () => {
    const { doc, inputEl, getInputEvents } = makeFakeInputDoc('Hello World', 0, 5);
    let clip = '';
    const controller = createWebViewEditMenuController(doc as unknown as Document, {
      clipboard: {
        readText: () => clip,
        writeText: (t) => { clip = t; },
      },
    });

    const shown = controller.showForSelection();
    expect(shown.visible).toBe(true);
    expect(shown.actions).toEqual(['cut', 'copy', 'selectAll']);

    // Copy "Hello"
    const copyRes = await controller.performAction('copy');
    expect(copyRes).toEqual({ ok: true, text: 'Hello' });
    expect(clip).toBe('Hello');

    // Cut "Hello" -> input becomes " World"
    const cutRes = await controller.performAction('cut');
    expect(cutRes).toEqual({ ok: true, text: 'Hello' });
    expect(inputEl.value).toBe(' World');
    expect(getInputEvents()).toBe(1);

    // Paste "Hello" at start -> "Hello World"
    const pasteRes = await controller.performAction('paste');
    expect(pasteRes).toEqual({ ok: true, text: 'Hello' });
    expect(inputEl.value).toBe('Hello World');
    expect(getInputEvents()).toBe(2);

    // Select All
    const selAll = await controller.performAction('selectAll');
    expect(selAll.ok).toBe(true);
    expect(inputEl.selectionStart).toBe(0);
    expect(inputEl.selectionEnd).toBe('Hello World'.length);

    controller.dispose();
  });
});
