/**
 * @openpeach/web — iOS WKWebView Floating Edit Menu (Cut / Copy / Paste / Select All)
 *
 * Pure DOM implementation with zero external dependencies, matching iOS 27.2
 * UIEditMenuInteraction capsule styling and behavior for editable and non-editable
 * selections inside simulated WKWebView pages.
 */

export type EditMenuActionId = 'cut' | 'copy' | 'paste' | 'selectAll';

export interface EditMenuState {
  visible: boolean;
  actions: EditMenuActionId[];
  selectedText: string;
  isEditable: boolean;
  anchorRect: { x: number; y: number; width: number; height: number } | null;
}

export interface EditMenuClipboard {
  readText(): Promise<string> | string;
  writeText(text: string): Promise<void> | void;
}

export interface WebViewEditMenuController {
  getState(): EditMenuState;
  showForSelection(anchorRect?: { x: number; y: number; width: number; height: number }): EditMenuState;
  hide(): void;
  performAction(action: EditMenuActionId): Promise<{ ok: boolean; text?: string }>;
  dispose(): void;
}

function isEditableElement(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement | HTMLElement {
  if (!el) return false;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA') {
    const ta = el as HTMLTextAreaElement;
    return !ta.readOnly && !ta.disabled;
  }
  if (tag === 'INPUT') {
    const inp = el as HTMLInputElement;
    const type = (inp.type || 'text').toLowerCase();
    const textTypes = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number']);
    return textTypes.has(type) && !inp.readOnly && !inp.disabled;
  }
  const htmlEl = el as HTMLElement;
  return htmlEl.isContentEditable === true || htmlEl.getAttribute?.('contenteditable') === 'true';
}

function getSelectedTextForElement(doc: Document, activeEl: Element | null): { text: string; isEditable: boolean } {
  if (activeEl && (activeEl.tagName?.toUpperCase() === 'INPUT' || activeEl.tagName?.toUpperCase() === 'TEXTAREA')) {
    const field = activeEl as HTMLInputElement | HTMLTextAreaElement;
    const start = field.selectionStart ?? 0;
    const end = field.selectionEnd ?? start;
    const text = end > start ? field.value.slice(start, end) : '';
    return { text, isEditable: isEditableElement(activeEl) };
  }
  const sel = doc.getSelection?.();
  const text = sel ? sel.toString() : '';
  const editable = isEditableElement(activeEl);
  return { text, isEditable: editable };
}

export function computeEditMenuActions(params: {
  selectedText: string;
  isEditable: boolean;
  hasPasteboardText: boolean;
  hasSelectableContent: boolean;
}): EditMenuActionId[] {
  const actions: EditMenuActionId[] = [];
  if (params.selectedText.length > 0) {
    if (params.isEditable) actions.push('cut');
    actions.push('copy');
  }
  if (params.isEditable && params.hasPasteboardText) {
    actions.push('paste');
  }
  if (params.hasSelectableContent) {
    actions.push('selectAll');
  }
  return actions;
}

const EDIT_MENU_LABELS: Record<EditMenuActionId, string> = {
  cut: 'Cut',
  copy: 'Copy',
  paste: 'Paste',
  selectAll: 'Select All',
};

/**
 * Creates a live iOS-styled floating Cut/Copy/Paste/Select All edit menu attached to `doc`.
 */
export function createWebViewEditMenuController(
  doc: Document,
  options: {
    clipboard?: EditMenuClipboard;
    initialPasteboard?: string;
    mountContainer?: HTMLElement | null;
  } = {}
): WebViewEditMenuController {
  let pasteboardFallback = options.initialPasteboard ?? '';
  let state: EditMenuState = {
    visible: false,
    actions: [],
    selectedText: '',
    isEditable: false,
    anchorRect: null,
  };

  let menuEl: HTMLElement | null = null;

  const clipboard: EditMenuClipboard = options.clipboard ?? {
    async readText() {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
          const t = await navigator.clipboard.readText();
          if (t) {
            pasteboardFallback = t;
            return t;
          }
        }
      } catch {
        // Fallback to in-session pasteboard when browser denies async clipboard read
      }
      return pasteboardFallback;
    },
    async writeText(text: string) {
      pasteboardFallback = text;
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          return;
        }
      } catch {
        // Fall through to execCommand
      }
      try {
        doc.execCommand?.('copy');
      } catch {
        // Ignore in headless/non-DOM tests
      }
    },
  };

  function ensureMenuEl(): HTMLElement | null {
    if (menuEl) return menuEl;
    const container = options.mountContainer ?? doc.body ?? doc.documentElement;
    if (!container || typeof doc.createElement !== 'function') return null;
    const el = doc.createElement('div');
    el.setAttribute('data-openpeach-edit-menu', 'true');
    el.setAttribute('role', 'menu');
    el.style.cssText = [
      'position:fixed',
      'z-index:2147483647',
      'display:none',
      'align-items:center',
      'gap:1px',
      'padding:2px',
      'border-radius:10px',
      'background:rgba(28,28,30,0.94)',
      'backdrop-filter:blur(16px)',
      'box-shadow:0 8px 24px rgba(0,0,0,0.28)',
      'font-family:-apple-system,BlinkMacSystemFont,Inter,sans-serif',
      'font-size:13px',
      'font-weight:500',
      'user-select:none',
    ].join(';');
    container.appendChild(el);
    menuEl = el;
    return el;
  }

  function renderMenu(): void {
    const el = ensureMenuEl();
    if (!el) return;
    if (!state.visible || state.actions.length === 0) {
      el.style.display = 'none';
      return;
    }
    el.textContent = '';
    for (const action of state.actions) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      btn.setAttribute('data-edit-action', action);
      btn.textContent = EDIT_MENU_LABELS[action];
      btn.style.cssText = [
        'border:none',
        'background:transparent',
        'color:#FFFFFF',
        'padding:7px 12px',
        'cursor:pointer',
        'font:inherit',
        'border-radius:8px',
      ].join(';');
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void performAction(action);
      });
      el.appendChild(btn);
    }
    if (state.anchorRect) {
      const left = Math.max(8, Math.round(state.anchorRect.x + state.anchorRect.width / 2 - 80));
      const top = Math.max(8, Math.round(state.anchorRect.y - 44));
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
    }
    el.style.display = 'inline-flex';
  }

  function hide(): void {
    state = { ...state, visible: false, actions: [] };
    renderMenu();
  }

  function showForSelection(
    anchorRect?: { x: number; y: number; width: number; height: number }
  ): EditMenuState {
    const active = doc.activeElement;
    const { text, isEditable } = getSelectedTextForElement(doc, active);
    const hasSelectableContent = Boolean(
      (active && (active.tagName?.toUpperCase() === 'INPUT' || active.tagName?.toUpperCase() === 'TEXTAREA') && (active as HTMLInputElement).value.length > 0) ||
        (doc.body?.textContent?.trim().length ?? 0) > 0
    );
    const actions = computeEditMenuActions({
      selectedText: text,
      isEditable,
      hasPasteboardText: pasteboardFallback.length > 0 || (typeof navigator !== 'undefined' && Boolean(navigator.clipboard?.readText)),
      hasSelectableContent,
    });

    let resolvedRect = anchorRect ?? null;
    if (!resolvedRect) {
      const sel = doc.getSelection?.();
      if (sel && sel.rangeCount > 0) {
        const box = sel.getRangeAt(0).getBoundingClientRect?.();
        if (box && (box.width > 0 || box.height > 0)) {
          resolvedRect = { x: box.x, y: box.y, width: box.width, height: box.height };
        }
      }
      if (!resolvedRect && active && typeof active.getBoundingClientRect === 'function') {
        const box = active.getBoundingClientRect();
        resolvedRect = { x: box.x, y: box.y, width: box.width, height: box.height };
      }
    }

    state = {
      visible: actions.length > 0 && (text.length > 0 || isEditable),
      actions,
      selectedText: text,
      isEditable,
      anchorRect: resolvedRect,
    };
    renderMenu();
    return { ...state, actions: [...state.actions] };
  }

  async function performAction(action: EditMenuActionId): Promise<{ ok: boolean; text?: string }> {
    const active = doc.activeElement;
    const isInputOrTa = Boolean(
      active && (active.tagName?.toUpperCase() === 'INPUT' || active.tagName?.toUpperCase() === 'TEXTAREA')
    );

    if (action === 'copy') {
      const { text } = getSelectedTextForElement(doc, active);
      if (!text) return { ok: false };
      await clipboard.writeText(text);
      hide();
      return { ok: true, text };
    }

    if (action === 'cut') {
      if (!isEditableElement(active)) return { ok: false };
      const { text } = getSelectedTextForElement(doc, active);
      if (!text) return { ok: false };
      await clipboard.writeText(text);
      if (isInputOrTa) {
        const field = active as HTMLInputElement | HTMLTextAreaElement;
        const start = field.selectionStart ?? 0;
        const end = field.selectionEnd ?? start;
        field.value = field.value.slice(0, start) + field.value.slice(end);
        field.setSelectionRange?.(start, start);
        field.dispatchEvent?.(new Event('input', { bubbles: true }));
      } else {
        const sel = doc.getSelection?.();
        if (sel && sel.rangeCount > 0) {
          sel.getRangeAt(0).deleteContents();
          active.dispatchEvent?.(new Event('input', { bubbles: true }));
        }
      }
      hide();
      return { ok: true, text };
    }

    if (action === 'paste') {
      if (!isEditableElement(active)) return { ok: false };
      const pasted = await clipboard.readText();
      if (!pasted) return { ok: false };
      if (isInputOrTa) {
        const field = active as HTMLInputElement | HTMLTextAreaElement;
        const start = field.selectionStart ?? field.value.length;
        const end = field.selectionEnd ?? start;
        field.value = field.value.slice(0, start) + pasted + field.value.slice(end);
        const caret = start + pasted.length;
        field.setSelectionRange?.(caret, caret);
        field.dispatchEvent?.(new Event('input', { bubbles: true }));
      } else {
        const sel = doc.getSelection?.();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          const textNode = doc.createTextNode(pasted);
          range.insertNode(textNode);
          range.setStartAfter(textNode);
          range.collapse(true);
          active.dispatchEvent?.(new Event('input', { bubbles: true }));
        } else {
          active.textContent = (active.textContent ?? '') + pasted;
          active.dispatchEvent?.(new Event('input', { bubbles: true }));
        }
      }
      hide();
      return { ok: true, text: pasted };
    }

    if (action === 'selectAll') {
      if (isInputOrTa) {
        const field = active as HTMLInputElement | HTMLTextAreaElement;
        field.setSelectionRange?.(0, field.value.length);
      } else {
        const sel = doc.getSelection?.();
        const range = doc.createRange?.();
        if (sel && range && doc.body) {
          range.selectNodeContents(isEditableElement(active) ? active : doc.body);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
      showForSelection();
      return { ok: true };
    }

    return { ok: false };
  }

  const onSelectionChange = () => {
    const active = doc.activeElement;
    const { text } = getSelectedTextForElement(doc, active);
    if (text.length > 0) {
      showForSelection();
    } else if (state.visible) {
      hide();
    }
  };

  const onContextMenu = (event: Event) => {
    const me = event as MouseEvent;
    const active = doc.activeElement;
    const { text, isEditable } = getSelectedTextForElement(doc, active);
    if (text.length > 0 || isEditable) {
      event.preventDefault();
      showForSelection({ x: me.clientX ?? 0, y: me.clientY ?? 0, width: 0, height: 0 });
    }
  };

  const onPointerDown = (event: Event) => {
    if (!state.visible) return;
    const target = event.target as Node | null;
    if (menuEl && target && menuEl.contains(target)) return;
    hide();
  };

  doc.addEventListener?.('selectionchange', onSelectionChange);
  doc.addEventListener?.('contextmenu', onContextMenu);
  doc.addEventListener?.('pointerdown', onPointerDown, true);

  return {
    getState: () => ({ ...state, actions: [...state.actions] }),
    showForSelection,
    hide,
    performAction,
    dispose() {
      doc.removeEventListener?.('selectionchange', onSelectionChange);
      doc.removeEventListener?.('contextmenu', onContextMenu);
      doc.removeEventListener?.('pointerdown', onPointerDown, true);
      menuEl?.remove();
      menuEl = null;
    },
  };
}
