/** The computer's keyboard, as an app hears it: HID usages for its key events, and text for its text inputs. */

import { OP_KEY_PHASE } from '../../core/src/scene-commit-format.ts';

/** `KeyboardEvent.code` to usages of the Keyboard/Keypad page (0x07) of the USB HID Usage Tables, as `UIKeyboardHIDUsage` has them. */
const HID_USAGES: ReadonlyMap<string, number> = new Map([
  ...[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((letter, index): [string, number] => [`Key${letter}`, 0x04 + index]),
  ...[...'1234567890'].map((digit, index): [string, number] => [`Digit${digit}`, 0x1e + index]),
  ...['Enter', 'Escape', 'Backspace', 'Tab', 'Space', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash']
    .map((code, index): [string, number] => [code, 0x28 + index]),
  ...['Semicolon', 'Quote', 'Backquote', 'Comma', 'Period', 'Slash', 'CapsLock']
    .map((code, index): [string, number] => [code, 0x33 + index]),
  ...Array.from({ length: 12 }, (_, index): [string, number] => [`F${index + 1}`, 0x3a + index]),
  ...['PrintScreen', 'ScrollLock', 'Pause', 'Insert', 'Home', 'PageUp', 'Delete', 'End', 'PageDown', 'ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'NumLock', 'NumpadDivide', 'NumpadMultiply', 'NumpadSubtract', 'NumpadAdd', 'NumpadEnter']
    .map((code, index): [string, number] => [code, 0x46 + index]),
  ...[...'1234567890'].map((digit, index): [string, number] => [`Numpad${digit}`, 0x59 + index]),
  ['NumpadDecimal', 0x63],
  ['IntlBackslash', 0x64],
  ['NumpadEqual', 0x67],
  ...Array.from({ length: 12 }, (_, index): [string, number] => [`F${index + 13}`, 0x68 + index]),
  ['NumpadComma', 0x85],
  ...['IntlRo', 'KanaMode', 'IntlYen', 'Convert', 'NonConvert'].map((code, index): [string, number] => [code, 0x87 + index]),
  ...['Lang1', 'Lang2'].map((code, index): [string, number] => [code, 0x90 + index]),
  ...['ControlLeft', 'ShiftLeft', 'AltLeft', 'MetaLeft', 'ControlRight', 'ShiftRight', 'AltRight', 'MetaRight']
    .map((code, index): [string, number] => [code, 0xe0 + index]),
]);

export function hidUsage(code: string): number | null {
  return HID_USAGES.get(code) ?? null;
}

type Modifiers = Pick<KeyboardEvent, 'code' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey' | 'getModifierState'>;

/** The bits of `UIKeyModifierFlags` (UIKit, UICommand.h). */
export function keyModifiers(event: Modifiers): number {
  return (
    (event.getModifierState('CapsLock') ? 1 << 16 : 0) |
    (event.shiftKey ? 1 << 17 : 0) |
    (event.ctrlKey ? 1 << 18 : 0) |
    (event.altKey ? 1 << 19 : 0) |
    (event.metaKey ? 1 << 20 : 0) |
    (event.code.startsWith('Numpad') ? 1 << 21 : 0)
  );
}

export interface KeySink {
  /** Says whether the app did something with the key, which then types nothing. */
  key(phase: number, usage: number, modifiers: number, timestamp: number): boolean;
  insertText(text: string): void;
  deleteBackward(): void;
}

const characters = (text: string) => [...new Intl.Segmenter().segment(text)].map(({ segment }) => segment);

/** Turns the text an input method is still composing from `before` into `after`. */
export function retype(before: string, after: string, sink: Pick<KeySink, 'insertText' | 'deleteBackward'>): void {
  const [old, next] = [characters(before), characters(after)];
  let same = 0;
  while (same < old.length && old[same] === next[same]) same += 1;
  for (let count = old.length; count > same; count -= 1) sink.deleteBackward();
  const added = next.slice(same).join('');
  if (added) sink.insertText(added);
}

const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable=false])';
/** Keys with which the browser works a focused control. */
const CONTROL_KEYS = new Set(['Enter', 'Space', 'Tab']);

/**
 * Sends the keyboard to the app while nothing else in the page takes text. A hidden field has the
 * focus meanwhile: input methods compose only into a field, and the page's own forwarding of keys
 * (`forwardFrameworkKeyEvent` in index.html, JavaScript key codes) leaves fields alone.
 */
export function attachHardwareKeys(canvas: HTMLElement, sink: KeySink): () => void {
  const field = document.createElement('input');
  field.setAttribute('aria-label', 'App keyboard');
  field.dataset['openpeach'] = 'hardware-keys';
  Object.assign(field, { autocomplete: 'off', spellcheck: false });
  // The app draws its own keyboard, so a phone must not raise one.
  field.inputMode = 'none';
  field.style.cssText = 'position:absolute;left:0;bottom:0;width:1px;height:1px;padding:0;border:0;opacity:0;pointer-events:none';
  canvas.after(field);

  const down = new Map<string, number>();
  let composed = '';
  const focus = () => field.focus({ preventScroll: true });
  /** A touch in a web view reaches the canvas as well, but its page keeps the keyboard. */
  const onTap = () => {
    if (!(document.activeElement instanceof HTMLIFrameElement)) focus();
  };
  const release = (event: Modifiers & Pick<Event, 'timeStamp'>, code: string) => {
    const usage = down.get(code);
    down.delete(code);
    if (usage !== undefined) sink.key(OP_KEY_PHASE.UP, usage, keyModifiers(event), event.timeStamp / 1000);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const { activeElement } = document;
    if (activeElement !== field) {
      if (activeElement?.matches(EDITABLE)) return;
      if (CONTROL_KEYS.has(event.code) && activeElement?.matches('button, a[href], summary, [tabindex]')) {
        return event.stopPropagation();
      }
      focus();
    }
    const usage = hidUsage(event.code);
    if (event.isComposing || usage === null) return;
    down.set(event.code, usage);
    const isHandled = sink.key(OP_KEY_PHASE.DOWN, usage, keyModifiers(event), event.timeStamp / 1000);
    if (isHandled) return event.preventDefault();
    if (event.code === 'Backspace') sink.deleteBackward();
    // The browser would leave the field, or scroll the page.
    if (event.code === 'Tab' || event.code.startsWith('Arrow')) event.preventDefault();
  };
  const onKeyUp = (event: KeyboardEvent) => {
    release(event, event.code);
    // macOS sends no `keyup` for a key let go while Command is down.
    if (event.key === 'Meta') for (const code of [...down.keys()]) release(event, code);
  };
  const onBlur = () => {
    for (const usage of down.values()) sink.key(OP_KEY_PHASE.UP, usage, 0, performance.now() / 1000);
    down.clear();
  };
  const onBeforeInput = (event: InputEvent) => {
    if (event.inputType === 'insertCompositionText') return;
    event.preventDefault();
    if (event.inputType === 'insertLineBreak') return sink.insertText('\n');
    const text = event.data ?? event.dataTransfer?.getData('text/plain');
    if (event.inputType.startsWith('insert') && text) sink.insertText(text);
  };
  const onCompose = (event: CompositionEvent) => {
    retype(composed, event.data, sink);
    composed = event.type === 'compositionend' ? '' : event.data;
    if (event.type === 'compositionend') field.value = '';
  };

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  canvas.addEventListener('pointerup', onTap);
  field.addEventListener('blur', onBlur);
  field.addEventListener('beforeinput', onBeforeInput);
  field.addEventListener('compositionupdate', onCompose);
  field.addEventListener('compositionend', onCompose);
  return () => {
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keyup', onKeyUp, true);
    canvas.removeEventListener('pointerup', onTap);
    field.remove();
  };
}
