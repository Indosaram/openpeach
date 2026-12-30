import { describe, expect, test } from 'bun:test';
import { buildAccessibilityTree } from '../../core/src/scene.ts';
import {
  createA11yDomMirror,
  installGlobalA11yMirrorHandle,
  type A11yMirrorAction,
  type MirrorDocumentLike,
  type MirrorElementLike,
} from '../src/a11y-dom-mirror.ts';
import {
  createTestBridge,
  installOpenPeachTestBridge,
  type OpenPeachInspectHit,
} from '../src/test-bridge.ts';

class MockElement implements MirrorElementLike {
  tagName: string;
  style: Record<string, string> = {};
  textContent: string | null = null;
  value = '';
  type = '';
  disabled = false;
  protected _scrollLeft = 0;
  protected _scrollTop = 0;
  tabIndex = -1;
  ownerDocument: MockDocument;
  attributes = new Map<string, string>();
  childrenList: MockElement[] = [];
  listeners = new Map<string, Set<(ev: any) => void>>();

  constructor(tagName: string, doc: MockDocument) {
    this.tagName = tagName.toLowerCase();
    this.ownerDocument = doc;
  }

  get scrollLeft(): number {
    return this._scrollLeft;
  }

  set scrollLeft(v: number) {
    this._scrollLeft = v;
  }

  get scrollTop(): number {
    return this._scrollTop;
  }

  set scrollTop(v: number) {
    this._scrollTop = v;
  }

  get children(): ArrayLike<MirrorElementLike> {
    return this.childrenList;
  }

  get firstChild(): MirrorElementLike | null {
    return this.childrenList[0] ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  appendChild(child: MirrorElementLike): MirrorElementLike {
    this.childrenList.push(child as MockElement);
    return child;
  }

  removeChild(child: MirrorElementLike): MirrorElementLike {
    const idx = this.childrenList.indexOf(child as MockElement);
    if (idx >= 0) this.childrenList.splice(idx, 1);
    return child;
  }

  addEventListener(type: string, listener: (ev: any) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: (ev: any) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: Record<string, any> = {}): Record<string, any> {
    if (!('target' in event)) event.target = this;
    if (typeof event.preventDefault !== 'function') {
      event.preventDefaultCalled = false;
      event.preventDefault = () => {
        event.preventDefaultCalled = true;
      };
    }
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event);
    }
    return event;
  }

  findAll(predicate: (el: MockElement) => boolean): MockElement[] {
    const out: MockElement[] = [];
    const visit = (el: MockElement) => {
      if (predicate(el)) out.push(el);
      for (const child of el.childrenList) visit(child);
    };
    visit(this);
    return out;
  }
}

class MockDocument implements MirrorDocumentLike {
  createElement(tagName: string): MockElement {
    return new MockElement(tagName, this);
  }
}

function makeRichSampleScene(onPressMap: Record<string, () => void> = {}) {
  return {
    type: 'View',
    id: 'screen-root',
    testID: 'root-screen',
    modelRect: { x: 0, y: 0, width: 393, height: 852 },
    presentationRect: { x: 0, y: 0, width: 393, height: 852 },
    style: { backgroundColor: '#0f172a' },
    children: [
      {
        type: 'Heading',
        id: 'hdr-1',
        testID: 'page-heading',
        text: 'Settings',
        accessibilityRole: 'heading',
        accessibilityLabel: 'Settings Title',
        modelRect: { x: 20, y: 56, width: 200, height: 32 },
        style: { color: '#ffffff', fontSize: 28, fontWeight: '700' },
      },
      {
        type: 'Image',
        testID: 'avatar-img',
        accessibilityRole: 'image',
        accessibilityLabel: 'User Avatar',
        modelRect: { x: 320, y: 52, width: 44, height: 44 },
        style: { borderRadius: 22 },
      },
      {
        type: 'ScrollView',
        id: 'main-scroll',
        testID: 'settings-scroll',
        scrollOffsetY: 20,
        scrollMetrics: {
          contentWidth: 393,
          contentHeight: 1400,
          viewportWidth: 393,
          viewportHeight: 620,
          maxScrollX: 0,
          maxScrollY: 780,
        },
        modelRect: { x: 0, y: 110, width: 393, height: 620 },
        style: { overflow: 'scroll' },
        children: [
          {
            type: 'TextInput',
            id: 'email-input',
            testID: 'email-field',
            text: 'ada@openpeach.dev',
            placeholder: 'Email address',
            focused: true,
            selectionStart: 3,
            selectionEnd: 3,
            accessibilityRole: 'textbox',
            accessibilityLabel: 'Email input',
            accessibilityHint: 'Enter your account email',
            modelRect: { x: 20, y: 130, width: 353, height: 44 },
            style: { backgroundColor: '#1e293b', color: '#f8fafc' },
          },
          {
            type: 'TextInput',
            id: 'bio-input',
            testID: 'bio-textarea',
            multiline: true,
            text: 'Line 1\nLine 2',
            placeholder: 'Bio',
            accessibilityRole: 'textbox',
            accessibilityLabel: 'Biography',
            modelRect: { x: 20, y: 190, width: 353, height: 96 },
            style: { backgroundColor: '#1e293b' },
          },
          {
            type: 'Slider',
            id: 'volume-slider',
            testID: 'volume-slider',
            accessibilityRole: 'slider',
            accessibilityLabel: 'Master Volume',
            accessibilityValue: { now: 65, min: 0, max: 100, text: '65%' },
            modelRect: { x: 20, y: 300, width: 353, height: 32 },
            style: {},
          },
          {
            type: 'Switch',
            id: 'dark-toggle',
            testID: 'dark-mode-switch',
            accessibilityRole: 'switch',
            accessibilityLabel: 'Dark Mode',
            accessibilityState: { checked: true, disabled: false },
            modelRect: { x: 310, y: 348, width: 51, height: 31 },
            onPress: onPressMap.darkToggle,
            style: {},
          },
          {
            type: 'Link',
            id: 'docs-link',
            testID: 'docs-link',
            text: 'Documentation',
            accessibilityRole: 'link',
            accessibilityLabel: 'Open documentation',
            modelRect: { x: 20, y: 396, width: 160, height: 28 },
            onPress: onPressMap.docsLink,
            style: { color: '#38bdf8' },
          },
          {
            type: 'Pressable',
            id: 'save-btn',
            testID: 'save-button',
            accessibilityRole: 'button',
            accessibilityLabel: 'Save Changes',
            accessibilityHint: 'Persists updated preferences',
            accessibilityState: { disabled: false },
            modelRect: { x: 20, y: 440, width: 353, height: 50 },
            onPress: onPressMap.saveBtn,
            style: { backgroundColor: '#2563eb', borderRadius: 12 },
            children: [
              {
                type: 'Text',
                id: 'save-btn-label',
                text: 'Save Preferences',
                modelRect: { x: 110, y: 454, width: 170, height: 22 },
                style: { color: '#ffffff', fontSize: 16 },
              },
            ],
          },
          {
            type: 'Button',
            id: 'disabled-btn',
            testID: 'delete-button',
            text: 'Delete Account',
            accessibilityRole: 'button',
            accessibilityLabel: 'Delete Account',
            accessibilityState: { disabled: true },
            modelRect: { x: 20, y: 506, width: 353, height: 48 },
            style: { backgroundColor: '#7f1d1d' },
          },
          {
            type: 'View',
            id: 'hidden-node',
            testID: 'hidden-box',
            modelRect: { x: 20, y: 570, width: 100, height: 40 },
            style: { opacity: 0 },
          },
          {
            type: 'View',
            id: 'offscreen-node',
            testID: 'offscreen-box',
            modelRect: { x: 20, y: 1200, width: 200, height: 60 },
            style: { backgroundColor: '#334155' },
          },
        ],
      },
    ],
  };
}

describe('Workstream F — Accessibility DOM Mirror (a11y-dom-mirror.ts)', () => {
  test('shallow mode mirrors semantic tags, ARIA attributes, and device bounds', () => {
    const doc = new MockDocument();
    const container = doc.createElement('div');
    const actions: A11yMirrorAction[] = [];

    const mirror = createA11yDomMirror(container, (a) => actions.push(a), {
      document: doc,
      mode: 'active',
      depth: 'shallow',
    });

    mirror.sync(makeRichSampleScene());
    expect(mirror.active()).toBe(true);
    expect(mirror.getMirroredCount()).toBeGreaterThanOrEqual(8);

    const byTestId = (id: string) =>
      container.findAll((el) => el.getAttribute('data-testid') === id)[0];

    const heading = byTestId('page-heading')!;
    expect(heading.tagName).toBe('h2');
    expect(heading.getAttribute('role')).toBe('heading');
    expect(heading.getAttribute('aria-label')).toBe('Settings Title');
    expect(heading.style.left).toBe('20px');
    expect(heading.style.top).toBe('56px');

    const avatar = byTestId('avatar-img')!;
    expect(avatar.tagName).toBe('img');
    expect(avatar.getAttribute('role')).toBe('img');
    expect(avatar.getAttribute('alt')).toBe('User Avatar');

    const email = byTestId('email-field')!;
    expect(email.tagName).toBe('input');
    expect(email.getAttribute('role')).toBe('textbox');
    expect(email.getAttribute('aria-hint')).toBe('Enter your account email');
    expect(email.getAttribute('aria-description')).toBe('Enter your account email');
    // Accounted for ScrollView scrollOffsetY = 20 -> 130 - 20 = 110px
    expect(email.style.top).toBe('110px');

    const bio = byTestId('bio-textarea')!;
    expect(bio.tagName).toBe('textarea');
    expect(bio.value).toBe('Line 1\nLine 2');

    const slider = byTestId('volume-slider')!;
    expect(slider.tagName).toBe('input');
    expect(slider.type).toBe('range');
    expect(slider.getAttribute('aria-valuenow')).toBe('65');
    expect(slider.getAttribute('aria-valuemin')).toBe('0');
    expect(slider.getAttribute('aria-valuemax')).toBe('100');

    const sw = byTestId('dark-mode-switch')!;
    expect(sw.tagName).toBe('button');
    expect(sw.getAttribute('role')).toBe('switch');
    expect(sw.getAttribute('aria-checked')).toBe('true');

    const link = byTestId('docs-link')!;
    expect(link.tagName).toBe('a');
    expect(link.getAttribute('role')).toBe('link');

    const delBtn = byTestId('delete-button')!;
    expect(delBtn.tagName).toBe('button');
    expect(delBtn.getAttribute('aria-disabled')).toBe('true');
    expect(delBtn.disabled).toBe(true);

    // Hidden nodes are omitted
    expect(byTestId('hidden-box')).toBeUndefined();
  });

  test('deep mode builds nested scrollable proxies with relative child bounds and spacer', () => {
    const doc = new MockDocument();
    const container = doc.createElement('div');
    const mirror = createA11yDomMirror(container, () => {}, {
      document: doc,
      mode: 'active',
      depth: 'deep',
    });

    mirror.sync(makeRichSampleScene());

    const scrollEl = container.findAll((el) => el.getAttribute('data-testid') === 'settings-scroll')[0]!;
    expect(scrollEl.tagName).toBe('div');
    expect(scrollEl.getAttribute('data-scrollable')).toBe('true');
    expect(scrollEl.style.overflow).toBe('auto');

    // Has scroll spacer matching contentHeight=1400
    const spacer = scrollEl.childrenList.find(
      (c) => c.getAttribute('data-a11y-scroll-spacer') === 'true'
    );
    expect(spacer).toBeDefined();
    expect(spacer!.style.height).toBe('1400px');

    // Nested email input inside scrollEl
    const emailInsideScroll = scrollEl.findAll(
      (el) => el.getAttribute('data-testid') === 'email-field'
    )[0]!;
    expect(emailInsideScroll).toBeDefined();
    expect(emailInsideScroll.tagName).toBe('input');
    // Deep mode preserves hierarchy in snapshot too
    const snap = mirror.getSnapshot();
    expect(snap.depth).toBe('deep');
    const scrollSnap = snap.nodes.find((n) => n.testID === 'settings-scroll');
    expect(scrollSnap).toBeDefined();
    expect(scrollSnap!.children.some((c) => c.testID === 'save-button')).toBe(true);
  });

  test('forwards click, input, keydown, scroll, and focus events into simulator actions', () => {
    const doc = new MockDocument();
    const container = doc.createElement('div');
    const actions: A11yMirrorAction[] = [];

    const mirror = createA11yDomMirror(container, (a) => actions.push(a), {
      document: doc,
      mode: 'active',
      depth: 'deep',
    });

    mirror.sync(makeRichSampleScene());
    const find = (id: string) =>
      container.findAll((el) => el.getAttribute('data-testid') === id)[0]!;

    // Click button -> tap at center
    find('save-button').dispatch('click');
    // Click link -> tap + preventDefault
    const linkEv = {
      preventDefaultCalled: false,
      preventDefault() {
        this.preventDefaultCalled = true;
      },
    };
    find('docs-link').dispatch('click', linkEv);
    expect(linkEv.preventDefaultCalled).toBe(true);

    // Disabled button suppresses click & keydown
    find('delete-button').dispatch('click');
    find('delete-button').dispatch('keydown', { key: 'Enter', code: 'Enter' });

    // Input typing + focus + keydown
    const emailEl = find('email-field');
    emailEl.dispatch('focus');
    emailEl.value = 'grace@openpeach.dev';
    emailEl.dispatch('input', { target: emailEl });
    emailEl.dispatch('keydown', { key: 'Enter', code: 'Enter', shiftKey: false });

    // Scroll container scroll event with delta calculation
    const scrollEl = find('settings-scroll');
    scrollEl.scrollTop = 145;
    scrollEl.dispatch('scroll', { target: scrollEl });

    expect(actions.map((a) => a.type)).toEqual(['tap', 'tap', 'focus', 'type', 'key', 'scroll']);
    expect(actions[0]!.testID).toBe('save-button');
    expect(actions[1]!.testID).toBe('docs-link');
    expect(actions[2]!.testID).toBe('email-field');
    expect(actions[3]!.type === 'type' && actions[3]!.value).toBe('grace@openpeach.dev');
    expect(actions[4]!.type === 'key' && actions[4]!.key).toBe('Enter');
    expect(actions[5]!.type === 'scroll' && actions[5]!.scrollTop).toBe(145);
    expect(actions[5]!.type === 'scroll' && actions[5]!.deltaY).toBe(125); // 145 - initial 20
  });

  test('supports off/delayed(100ms)/active(30ms) throttle modes, AccessibilityNode input, and window.__openpeachA11y', () => {
    const doc = new MockDocument();
    const container = doc.createElement('div');
    let now = 1000;
    const scheduled: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];

    const mirror = createA11yDomMirror(container, () => {}, {
      document: doc,
      mode: 'delayed',
      depth: 'shallow',
      now: () => now,
      setTimer: (fn, ms) => {
        const entry = { fn, ms, cleared: false };
        scheduled.push(entry);
        return entry as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: (id) => {
        (id as unknown as { cleared: boolean }).cleared = true;
      },
    });

    const mockWindow: Record<string, any> = {};
    const globalHandle = installGlobalA11yMirrorHandle(mirror, mockWindow);
    expect(mockWindow.__openpeachA11y).toBe(globalHandle);
    expect(globalHandle.active()).toBe(true);

    // Leading sync runs immediately
    const a11yTree = buildAccessibilityTree({
      type: 'View',
      modelRect: { x: 0, y: 0, width: 393, height: 852 },
      children: [
        {
          type: 'Button',
          testID: 'btn-v1',
          text: 'First',
          modelRect: { x: 10, y: 10, width: 100, height: 40 },
        },
      ],
    });
    mirror.sync(a11yTree);
    expect(globalHandle.getSnapshot().nodes[0]?.testID).toBe('btn-v1');

    // Second sync 20ms later under 'delayed' (100ms) is throttled with 80ms wait
    now += 20;
    mirror.sync({
      type: 'Button',
      testID: 'btn-v2',
      text: 'Second',
      bounds: { x: 10, y: 10, width: 100, height: 40 },
      role: 'button',
      interactive: true,
      children: [],
    });
    expect(globalHandle.getSnapshot().nodes[0]?.testID).toBe('btn-v1');
    expect(scheduled.length).toBe(1);
    expect(scheduled[0]!.ms).toBe(80);

    // Firing timer flushes pending v2
    now += 80;
    scheduled[0]!.fn();
    expect(globalHandle.getSnapshot().nodes[0]?.testID).toBe('btn-v2');

    // Switching to 'active' uses 30ms throttle
    globalHandle.setMode('active');
    now += 10;
    mirror.sync({
      type: 'Button',
      testID: 'btn-v3',
      text: 'Third',
      bounds: { x: 10, y: 10, width: 100, height: 40 },
      role: 'button',
      interactive: true,
      children: [],
    });
    expect(scheduled[scheduled.length - 1]!.ms).toBe(20);

    // Switching to 'off' clears DOM and marks inactive
    globalHandle.setMode('off');
    expect(globalHandle.active()).toBe(false);
    expect(mirror.getMirroredCount()).toBe(0);
    expect(container.childrenList.length).toBe(0);

    mirror.dispose();
    expect(mockWindow.__openpeachA11y).toBeUndefined();
  });

  test('Regression (P1-20, P2-7): applies scroll offsets post-attach with spacer in shallow+deep modes, stops keydown/click bubbling, clamps clock-skew throttle, validates finite bounds, and cleans up global handle', () => {
    // Clamping mock element simulating real browsers clamping scrollTop to 0 until attached with spacer
    class ClampingElement extends MockElement {
      parent: ClampingElement | null = null;

      override appendChild(child: MirrorElementLike): MirrorElementLike {
        const c = child as ClampingElement;
        c.parent = this;
        return super.appendChild(child);
      }

      private get maxScrollY(): number {
        if (!this.parent) return 0;
        const ownH = Number.parseFloat(this.style.height || '0') || 0;
        let maxChildH = 0;
        for (const ch of this.childrenList) {
          const h = Number.parseFloat(ch.style.height || '0') || 0;
          if (h > maxChildH) maxChildH = h;
        }
        return Math.max(0, maxChildH - ownH);
      }

      override get scrollLeft(): number {
        return this._scrollLeft;
      }
      override set scrollLeft(v: number) {
        this._scrollLeft = this.parent ? Math.max(0, v) : 0;
      }

      override get scrollTop(): number {
        return this._scrollTop;
      }
      override set scrollTop(v: number) {
        this._scrollTop = Math.min(this.maxScrollY, Math.max(0, v));
      }

      dispatchBubbling(type: string, event: Record<string, any> = {}): void {
        let stopped = false;
        event.target = event.target ?? this;
        event.stopPropagation = () => {
          stopped = true;
        };
        let cur: ClampingElement | null = this;
        while (cur && !stopped) {
          cur.dispatch(type, event);
          cur = cur.parent;
        }
      }
    }

    class ClampingDocument extends MockDocument {
      override createElement(tagName: string): ClampingElement {
        return new ClampingElement(tagName, this);
      }
    }

    // 1. Shallow mode: spacer exists and scrollTop=20 is preserved post-attach
    const shallowDoc = new ClampingDocument();
    const shallowRoot = shallowDoc.createElement('div');
    const shallowActions: A11yMirrorAction[] = [];
    const shallowMirror = createA11yDomMirror(shallowRoot, (a) => shallowActions.push(a), {
      document: shallowDoc,
      mode: 'active',
      depth: 'shallow',
    });
    shallowMirror.sync(makeRichSampleScene());
    const shallowScroll = shallowRoot.findAll(
      (el) => el.getAttribute('data-testid') === 'settings-scroll'
    )[0]! as ClampingElement;
    expect(
      shallowScroll.childrenList.some((c) => c.getAttribute('data-a11y-scroll-spacer') === 'true')
    ).toBe(true);
    expect(shallowScroll.scrollTop).toBe(20);
    shallowScroll.scrollTop = 70;
    shallowScroll.dispatch('scroll', { target: shallowScroll });
    expect(shallowActions.length).toBe(1);
    expect(shallowActions[0]!.type === 'scroll' && shallowActions[0]!.deltaY).toBe(50);
    shallowMirror.dispose();

    // 2. Deep mode: scrollTop=20 preserved post-attach+spacer+children, and keydown/click do NOT bubble twice
    const deepDoc = new ClampingDocument();
    const deepRoot = deepDoc.createElement('div');
    const deepActions: A11yMirrorAction[] = [];
    const deepMirror = createA11yDomMirror(deepRoot, (a) => deepActions.push(a), {
      document: deepDoc,
      mode: 'active',
      depth: 'deep',
    });
    deepMirror.sync(makeRichSampleScene());

    const deepScroll = deepRoot.findAll(
      (el) => el.getAttribute('data-testid') === 'settings-scroll'
    )[0]! as ClampingElement;
    expect(deepScroll.scrollTop).toBe(20);

    const emailEl = deepScroll.findAll(
      (el) => el.getAttribute('data-testid') === 'email-field'
    )[0]! as ClampingElement;
    emailEl.dispatchBubbling('keydown', { key: 'Enter', code: 'Enter' });

    const saveBtn = deepScroll.findAll(
      (el) => el.getAttribute('data-testid') === 'save-button'
    )[0]! as ClampingElement;
    saveBtn.dispatchBubbling('click');

    expect(deepActions.filter((a) => a.type === 'key').length).toBe(1);
    expect(deepActions.filter((a) => a.type === 'key')[0]!.testID).toBe('email-field');
    expect(deepActions.filter((a) => a.type === 'tap').length).toBe(1);
    expect(deepActions.filter((a) => a.type === 'tap')[0]!.testID).toBe('save-button');
    deepMirror.dispose();

    // 3. Clock skew resets lastSyncAt and clamps waitMs to [1, throttleMs]
    const skewDoc = new MockDocument();
    const skewRoot = skewDoc.createElement('div');
    let clock = 5000;
    const waits: number[] = [];
    const skewMirror = createA11yDomMirror(skewRoot, () => {}, {
      document: skewDoc,
      mode: 'delayed',
      delayedThrottleMs: 100,
      now: () => clock,
      setTimer: (_fn, ms) => {
        waits.push(ms);
        return waits.length as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: () => {},
    });
    skewMirror.sync({ type: 'Button', testID: 'b1', x: 0, y: 0, width: 100, height: 40 });
    // Jump clock backwards by 10 minutes
    clock = 100;
    skewMirror.sync({ type: 'Button', testID: 'b2', x: 0, y: 0, width: 100, height: 40 });
    expect(waits.length).toBe(1);
    expect(waits[0]!).toBeGreaterThanOrEqual(1);
    expect(waits[0]!).toBeLessThanOrEqual(100);

    // Non-finite top-level coordinates are ignored instead of yielding NaN bounds
    clock = 500;
    skewMirror.sync({
      type: 'Button',
      testID: 'nan-btn',
      x: Number.NaN,
      y: 0,
      width: 100,
      height: 40,
    });
    expect(skewMirror.getMirroredCount()).toBe(0);

    // Global handle uninstall() cleanly removes window.__openpeachA11y
    const win: Record<string, any> = {};
    const gh = installGlobalA11yMirrorHandle(skewMirror, win);
    expect(win.__openpeachA11y).toBe(gh);
    gh.uninstall();
    expect(win.__openpeachA11y).toBeUndefined();
    skewMirror.dispose();
  });

  test('reconciles DOM nodes in-place across scroll and incremental updates while preserving identity, focus, and live listener state', () => {
    const doc = new MockDocument();
    const container = doc.createElement('div');
    const actions: A11yMirrorAction[] = [];
    let now = 1000;

    const mirror = createA11yDomMirror(container, (a) => actions.push(a), {
      document: doc,
      mode: 'active',
      depth: 'deep',
      activeThrottleMs: 0,
      now: () => now,
    });

    const scene = makeRichSampleScene();
    mirror.sync(scene);

    const find = (id: string) =>
      container.findAll((el) => el.getAttribute('data-testid') === id)[0]!;

    const scrollBefore = find('settings-scroll');
    const emailBefore = find('email-field');
    const saveBefore = find('save-button');
    const switchBefore = find('dark-mode-switch');
    const deleteBefore = find('delete-button');
    const spacerBefore = scrollBefore.childrenList.find(
      (c) => c.getAttribute('data-a11y-scroll-spacer') === 'true'
    )!;

    // 1. Scroll update preserves exact DOM element identity (===) so focus & virtual cursor survive
    const scrollNode = scene.children[2] as any;
    scrollNode.scrollOffsetY = 180;
    now += 33;
    mirror.sync(scene);

    expect(find('settings-scroll')).toBe(scrollBefore);
    expect(find('email-field')).toBe(emailBefore);
    expect(find('save-button')).toBe(saveBefore);
    expect(find('dark-mode-switch')).toBe(switchBefore);
    expect(
      scrollBefore.childrenList.find((c) => c.getAttribute('data-a11y-scroll-spacer') === 'true')
    ).toBe(spacerBefore);
    expect(scrollBefore.scrollTop).toBe(180);

    // 2. Incremental prop/text/role/bounds/ARIA updates patch in-place and existing listeners read updated actionRef
    const saveNode = scrollNode.children[5] as any;
    saveNode.accessibilityLabel = 'Confirm Save';
    saveNode.accessibilityHint = undefined;
    saveNode.modelRect = { x: 24, y: 450, width: 340, height: 54 };
    const switchNode = scrollNode.children[3] as any;
    switchNode.accessibilityState = { checked: false, disabled: false };
    const deleteNode = scrollNode.children[6] as any;
    deleteNode.accessibilityState = { disabled: false };

    now += 33;
    mirror.sync(scene);

    expect(find('save-button')).toBe(saveBefore);
    expect(saveBefore.getAttribute('aria-label')).toBe('Confirm Save');
    expect(saveBefore.textContent).toBe('Confirm Save');
    expect(saveBefore.getAttribute('aria-hint')).toBeNull();
    expect(saveBefore.getAttribute('aria-description')).toBeNull();
    expect(saveBefore.style.width).toBe('340px');
    expect(saveBefore.style.height).toBe('54px');
    expect(switchBefore.getAttribute('aria-checked')).toBe('false');
    expect(deleteBefore.disabled).toBe(false);
    expect(deleteBefore.getAttribute('aria-disabled')).toBeNull();
    expect(deleteBefore.getAttribute('disabled')).toBeNull();

    // Existing click listener on reused saveBefore reports updated label & bounds
    saveBefore.dispatch('click');
    deleteBefore.dispatch('click');
    expect(actions.length).toBe(2);
    expect(actions[0]!.label).toBe('Confirm Save');
    expect(actions[0]!.bounds.width).toBe(340);
    expect(actions[1]!.testID).toBe('delete-button');

    // 3. TagName change replaces element cleanly and detaches old element's listeners
    const linkNode = scrollNode.children[4] as any;
    const oldLinkEl = find('docs-link');
    expect(oldLinkEl.tagName).toBe('a');
    linkNode.type = 'Button';
    linkNode.accessibilityRole = 'button';
    now += 33;
    mirror.sync(scene);

    const newLinkEl = find('docs-link');
    expect(newLinkEl).not.toBe(oldLinkEl);
    expect(newLinkEl.tagName).toBe('button');
    // Old element's listeners were detached
    const countBeforeOldClick = actions.length;
    oldLinkEl.dispatch('click');
    expect(actions.length).toBe(countBeforeOldClick);
    newLinkEl.dispatch('click');
    expect(actions.length).toBe(countBeforeOldClick + 1);

    // 4. Sibling reorder updates DOM child order while preserving reused element identities
    const firstChild = scrollNode.children[0];
    const secondChild = scrollNode.children[1];
    scrollNode.children[0] = secondChild;
    scrollNode.children[1] = firstChild;
    now += 33;
    mirror.sync(scene);

    const orderedTestIds = scrollBefore.childrenList
      .filter((c) => c.getAttribute('data-a11y-scroll-spacer') !== 'true')
      .map((c) => c.getAttribute('data-testid'));
    expect(orderedTestIds[0]).toBe('bio-textarea');
    expect(orderedTestIds[1]).toBe('email-field');
    expect(find('email-field')).toBe(emailBefore);

    // 5. Removing a node detaches both DOM node and its event listeners
    const removedEl = find('delete-button');
    scrollNode.children.splice(6, 1);
    now += 33;
    mirror.sync(scene);

    expect(container.findAll((el) => el.getAttribute('data-testid') === 'delete-button').length).toBe(0);
    const totalListenersOnRemoved = [...removedEl.listeners.values()].reduce((s, set) => s + set.size, 0);
    expect(totalListenersOnRemoved).toBe(0);

    // 6. Duplicate node IDs are disambiguated cleanly across frames
    scrollNode.children.push(
      {
        type: 'Button',
        id: 'dup-btn',
        testID: 'dup-a',
        accessibilityLabel: 'Dup A',
        modelRect: { x: 20, y: 620, width: 100, height: 40 },
      },
      {
        type: 'Button',
        id: 'dup-btn',
        testID: 'dup-b',
        accessibilityLabel: 'Dup B',
        modelRect: { x: 140, y: 620, width: 100, height: 40 },
      }
    );
    now += 33;
    mirror.sync(scene);
    const dupA1 = find('dup-a');
    const dupB1 = find('dup-b');
    expect(dupA1).toBeDefined();
    expect(dupB1).toBeDefined();
    expect(dupA1).not.toBe(dupB1);

    now += 33;
    mirror.sync(scene);
    expect(find('dup-a')).toBe(dupA1);
    expect(find('dup-b')).toBe(dupB1);

    // 7. dispose() removes all elements and detaches all listeners
    mirror.dispose();
    expect(container.childrenList.length).toBe(0);
    expect(mirror.getMirroredCount()).toBe(0);
    const remainingSaveListeners = [...saveBefore.listeners.values()].reduce((s, set) => s + set.size, 0);
    expect(remainingSaveListeners).toBe(0);
  });

  test('Bad condition: 2,000-node deep & shallow scroll sync executes near-zero DOM mutations', () => {
    class CountingElement extends MockElement {
      private _rawStyle: Record<string, string> = {};
      declare ownerDocument: CountingDocument;

      constructor(tagName: string, doc: CountingDocument) {
        super(tagName, doc);
        this.style = new Proxy(this._rawStyle, {
          set: (target, prop, value) => {
            if (typeof prop === 'string') {
              doc.counts.style += 1;
              target[prop] = value;
            }
            return true;
          },
        });
      }

      override setAttribute(name: string, value: string): void {
        this.ownerDocument.counts.setAttribute += 1;
        super.setAttribute(name, value);
      }

      override appendChild(child: MirrorElementLike): MirrorElementLike {
        this.ownerDocument.counts.appendChild += 1;
        return super.appendChild(child);
      }

      override removeChild(child: MirrorElementLike): MirrorElementLike {
        this.ownerDocument.counts.removeChild += 1;
        return super.removeChild(child);
      }

      override addEventListener(type: string, listener: (ev: any) => void): void {
        this.ownerDocument.counts.addEventListener += 1;
        super.addEventListener(type, listener);
      }
    }

    class CountingDocument extends MockDocument {
      counts = {
        createElement: 0,
        removeChild: 0,
        appendChild: 0,
        setAttribute: 0,
        style: 0,
        addEventListener: 0,
      };

      resetCounts() {
        this.counts = {
          createElement: 0,
          removeChild: 0,
          appendChild: 0,
          setAttribute: 0,
          style: 0,
          addEventListener: 0,
        };
      }

      override createElement(tagName: string): CountingElement {
        this.counts.createElement += 1;
        return new CountingElement(tagName, this);
      }
    }

    const makeLargeScene = (scrollOffsetY: number) => ({
      type: 'View',
      id: 'root',
      modelRect: { x: 0, y: 0, width: 393, height: 852 },
      children: [
        {
          type: 'ScrollView',
          id: 'big-scroll',
          testID: 'big-scroll',
          scrollOffsetY,
          scrollMetrics: {
            contentWidth: 393,
            contentHeight: 30000,
            viewportWidth: 393,
            viewportHeight: 800,
            maxScrollX: 0,
            maxScrollY: 29200,
          },
          modelRect: { x: 0, y: 0, width: 393, height: 800 },
          children: Array.from({ length: 500 }, (_, i) => ({
            type: 'View',
            id: `wrap-${i}`,
            modelRect: { x: 0, y: i * 56, width: 393, height: 56 },
            children: [
              {
                type: 'View',
                id: `inner-${i}`,
                modelRect: { x: 8, y: i * 56 + 4, width: 377, height: 48 },
                children: [
                  {
                    type: 'Pressable',
                    id: `row-${i}`,
                    testID: `row-btn-${i}`,
                    accessibilityRole: 'button',
                    accessibilityLabel: `Row ${i}`,
                    modelRect: { x: 12, y: i * 56 + 6, width: 369, height: 44 },
                    children: [
                      {
                        type: 'Text',
                        id: `row-txt-${i}`,
                        text: `Row ${i}`,
                        modelRect: { x: 20, y: i * 56 + 16, width: 200, height: 20 },
                      },
                    ],
                  },
                ],
              },
            ],
          })),
        },
      ],
    });

    // 1. Deep mode scroll across 2,000 scene nodes: 0 DOM mutations per scroll sync
    const deepDoc = new CountingDocument();
    const deepContainer = deepDoc.createElement('div');
    let now = 1000;
    const deepMirror = createA11yDomMirror(deepContainer, () => {}, {
      document: deepDoc,
      mode: 'active',
      depth: 'deep',
      activeThrottleMs: 0,
      now: () => now,
    });

    const deepScene = makeLargeScene(0);
    deepMirror.sync(deepScene);
    expect(deepMirror.getMirroredCount()).toBe(1001);

    deepDoc.resetCounts();
    for (let f = 1; f <= 5; f++) {
      deepScene.children[0]!.scrollOffsetY = f * 24;
      now += 33;
      deepMirror.sync(deepScene);
    }
    const deepTotalMutations =
      deepDoc.counts.createElement +
      deepDoc.counts.removeChild +
      deepDoc.counts.appendChild +
      deepDoc.counts.setAttribute +
      deepDoc.counts.style +
      deepDoc.counts.addEventListener;
    expect(deepTotalMutations).toBe(0);
    const deepScrollEl = deepContainer.findAll((el) => el.getAttribute('data-testid') === 'big-scroll')[0]!;
    expect(deepScrollEl.scrollTop).toBe(120);
    deepMirror.dispose();

    // 2. Shallow mode scroll across 2,000 scene nodes: 0 structural/attribute/listener mutations
    const shallowDoc = new CountingDocument();
    const shallowContainer = shallowDoc.createElement('div');
    const shallowMirror = createA11yDomMirror(shallowContainer, () => {}, {
      document: shallowDoc,
      mode: 'active',
      depth: 'shallow',
      activeThrottleMs: 0,
      now: () => now,
    });

    const shallowScene = makeLargeScene(0);
    shallowMirror.sync(shallowScene);
    expect(shallowMirror.getMirroredCount()).toBe(501);

    shallowDoc.resetCounts();
    shallowScene.children[0]!.scrollOffsetY = 48;
    now += 33;
    shallowMirror.sync(shallowScene);

    expect(shallowDoc.counts.createElement).toBe(0);
    expect(shallowDoc.counts.removeChild).toBe(0);
    expect(shallowDoc.counts.appendChild).toBe(0);
    expect(shallowDoc.counts.setAttribute).toBe(0);
    expect(shallowDoc.counts.addEventListener).toBe(0);
    // Only style.top updates for the 500 scrolled rows (1 mutation per row)
    expect(shallowDoc.counts.style).toBe(500);
    // Unchanged follow-up sync executes 0 mutations total
    shallowDoc.resetCounts();
    now += 33;
    shallowMirror.sync(shallowScene);
    expect(shallowDoc.counts.style).toBe(0);
    shallowMirror.dispose();
  });
});

describe('Workstream F — window.__openpeachTest Runtime Bridge (test-bridge.ts)', () => {
  test('supports all find, queryAll, inspect, style override, and dump APIs', () => {
    const scene = makeRichSampleScene();
    const observed: { lastHover: OpenPeachInspectHit | null } = { lastHover: null };
    const mockWindow: Record<string, any> = {};

    const bridge = installOpenPeachTestBridge(
      {
        getScene: () => scene,
        getViewport: () => ({ width: 393, height: 852 }),
        onHoverChange: (hit) => {
          observed.lastHover = hit;
        },
      },
      mockWindow
    );

    const api = mockWindow.__openpeachTest;
    expect(api).toBe(bridge.api);

    // Find methods & normalized OpenPeachNodeInfo shape
    const heading = api.findByText('Settings');
    expect(heading).not.toBeNull();
    expect(heading!.nodeId).toBe('hdr-1');
    expect(heading!.type).toBe('Heading');
    expect(heading!.id).toBe('hdr-1');
    expect(heading!.testID).toBe('page-heading');
    expect(heading!.accessibilityRole).toBe('heading');
    expect(heading!.accessibilityLabel).toBe('Settings Title');
    expect(heading!.layout).toEqual({ x: 20, y: 56, width: 200, height: 32 });
    expect(heading!.absolutePosition).toEqual({ x: 20, y: 56, width: 200, height: 32 });
    expect(typeof heading!.childCount).toBe('number');
    expect(typeof heading!.pressed).toBe('boolean');
    expect(typeof heading!.pressable).toBe('boolean');
    expect(typeof heading!.accessible).toBe('boolean');

    expect(api.findById('save-btn')?.testID).toBe('save-button');
    expect(api.findByTestId('bio-textarea')?.id).toBe('bio-input');
    expect(api.findByLabel(/Master Vol/)?.testID).toBe('volume-slider');
    expect(api.findByRole('switch')?.testID).toBe('dark-mode-switch');
    expect(api.findAllByRole('button').length).toBe(2);
    expect(api.findByA11yState('checked', true)?.testID).toBe('dark-mode-switch');
    expect(api.findByA11yState({ disabled: true })?.testID).toBe('delete-button');

    // queryAll with combined predicates
    const hinted = api.queryAll({ hasHint: true });
    expect(hinted.map((n: any) => n.testID)).toEqual(['email-field', 'save-button']);
    const disabledBtns = api.queryAll({ hasRole: 'button', hasState: { disabled: true } });
    expect(disabledBtns.length).toBe(1);
    expect(disabledBtns[0]!.testID).toBe('delete-button');
    expect(api.queryAll({ type: ['Heading', 'Image'] }).length).toBe(2);

    // Inspect APIs
    expect(api.getStyle('save-btn')?.backgroundColor).toBe('#2563eb');
    expect(api.getLayout('save-btn')).toEqual({ x: 20, y: 440, width: 353, height: 50 });
    // ScrollView offsetY=20 -> absolute y = 420
    expect(api.getAbsolutePosition('save-btn')).toEqual({ x: 20, y: 420, width: 353, height: 50 });
    expect(api.isVisible('save-btn')).toBe(true);
    expect(api.isVisible('hidden-node')).toBe(false);
    expect(api.isVisible('offscreen-node')).toBe(false);
    expect(api.getNodeCount()).toBe(14);

    // inspectAt & inspectHoverAt
    const hit = api.inspectAt(150, 445);
    expect(hit).not.toBeNull();
    expect(hit!.node.id).toBe('save-btn-label');
    expect(hit!.ancestorPath).toContain('Pressable#save-btn');
    const hover = api.inspectHoverAt(50, 70);
    expect(hover?.node.id).toBe('hdr-1');
    expect(observed.lastHover?.node.id).toBe('hdr-1');

    // inspectSetStyleOverride apply + clear
    expect(api.inspectSetStyleOverride('save-btn', { backgroundColor: '#16a34a', borderRadius: 20 })).toBe(true);
    expect(api.getStyle('save-btn')?.backgroundColor).toBe('#16a34a');
    expect(api.getStyle('save-btn')?.borderRadius).toBe(20);
    expect(api.inspectSetStyleOverride('save-btn', null)).toBe(true);
    expect(api.getStyle('save-btn')?.backgroundColor).toBe('#2563eb');

    // Tree dumps
    const treeDump = api.dumpTree(2);
    expect(treeDump).toContain('View#screen-root');
    expect(treeDump).toContain('Heading#hdr-1');
    const a11yDump = api.dumpAccessibilityTree();
    expect(a11yDump).toContain('[heading] label="Settings Title"');
    expect(a11yDump).toContain('[switch] label="Dark Mode"');

    bridge.uninstall(mockWindow);
    expect(mockWindow.__openpeachTest).toBeUndefined();
  });

  test('supports waitForTree, waitForScreenTransitions, animations, diagnostics, network, logs, input/scroll/nav, and direct dispatch', async () => {
    let pressedSave = 0;
    let pressedDark = 0;
    const deepLinkedUrls: string[] = [];
    let liveScene: any = null;

    const { api, controller } = createTestBridge({
      getScene: () => liveScene,
      getViewport: () => ({ width: 393, height: 852 }),
      onDeepLink: (url) => {
        deepLinkedUrls.push(url);
      },
    });

    // waitForTree resolves once tree arrives
    const waitPromise = api.waitForTree(1000);
    setTimeout(() => {
      liveScene = makeRichSampleScene({
        saveBtn: () => {
          pressedSave += 1;
        },
        darkToggle: () => {
          pressedDark += 1;
        },
      });
      controller.notifyTreeUpdated();
    }, 10);
    expect(await waitPromise).toBe(true);

    // Animation tracing + waitForScreenTransitions
    api.enableAnimationTrace();
    controller.registerAnimation({
      id: 'nav-push-1',
      nodeId: 'screen-root',
      kind: 'transition',
      property: 'translateX',
      status: 'running',
      progress: 0.2,
      value: 240,
      fromValue: 393,
      toValue: 0,
      durationMs: 250,
    });
    expect(api.listAnimations().length).toBe(1);
    expect(api.getAnimation('nav-push-1')?.progress).toBe(0.2);
    expect(api.isNavigationIdle()).toBe(false);

    const transitionWait = api.waitForScreenTransitions({ timeoutMs: 1000, settleMs: 20, pollIntervalMs: 10 });
    setTimeout(() => {
      controller.updateAnimation('nav-push-1', { progress: 0.7, value: 90 });
      controller.completeAnimation('nav-push-1', 0);
    }, 20);
    expect(await transitionWait).toBe(true);
    expect(api.isNavigationIdle()).toBe(true);

    const trace = api.getAnimationTrace();
    expect(trace.map((e) => e.event)).toEqual(['start', 'frame', 'complete']);
    api.disableAnimationTrace();
    controller.updateAnimation('nav-push-1', { value: 5 });
    expect(api.getAnimationTrace().length).toBe(3);

    // Perf & diagnostics
    const cull = api.getCullStats();
    expect(cull.totalNodes).toBe(14);
    expect(cull.culledNodes).toBeGreaterThanOrEqual(2); // hidden + offscreen
    expect(cull.visibleNodes + cull.culledNodes).toBe(cull.totalNodes);

    controller.setImageLoaderStats({ loaded: 12, cacheHits: 9, totalBytes: 245760 });
    expect(api.getImageLoaderStats().loaded).toBe(12);
    controller.setWorkletSlotStats({ activeSlots: 4, peakSlots: 8, executions: 120 });
    expect(api.getWorkletSlotStats().peakSlots).toBe(8);
    controller.setWorkerDebugState({ mode: 'workers', framesRendered: 42 });
    expect(api.workerDebugState().framesRendered).toBe(42);
    expect(api.workerDebugState().topology).toEqual(['host', 'tenant', 'shell', 'compositor']);

    // Network & logs
    controller.recordRequest({
      method: 'GET',
      url: 'https://api.openpeach.dev/v1/profile',
      status: 200,
      ok: true,
      durationMs: 42,
      error: null,
    });
    controller.recordRequest({
      method: 'POST',
      url: 'https://api.openpeach.dev/v1/save',
      status: 500,
      ok: false,
      durationMs: 91,
      error: 'Internal Server Error',
    });
    expect(api.getRequests({ method: 'GET' }).length).toBe(1);
    expect(api.getFailedRequests().length).toBe(1);
    expect(api.getRequestCounts()).toEqual({
      total: 2,
      pending: 0,
      succeeded: 1,
      failed: 1,
      byMethod: { GET: 1, POST: 1 },
    });
    api.clearRequests();
    expect(api.getRequests().length).toBe(0);

    controller.recordLog('info', 'Boot complete', 'shell');
    controller.recordLog('error', 'Network failure', 'fetch');
    expect(api.getLogs({ level: 'error' }).length).toBe(1);
    api.clearLogs();
    expect(api.getLogs().length).toBe(0);

    // Input, keyboard, scroll, navigation
    controller.setKeyboardState({ keyboardVisible: true, keyboardHeight: 336 });
    expect(api.getFocusedNode()?.testID).toBe('email-field');
    const focusSnap = api.getFocusKeyboardSnapshot();
    expect(focusSnap.keyboardVisible).toBe(true);
    expect(focusSnap.keyboardHeight).toBe(336);
    expect(focusSnap.inputValue).toBe('ada@openpeach.dev');
    expect(focusSnap.selectionStart).toBe(3);
    expect(api.getTextInputValue('email-field')).toBe('ada@openpeach.dev');

    const scrollBefore = api.getScrollState('main-scroll')!;
    expect(scrollBefore.offsetY).toBe(20);
    expect(scrollBefore.maxScrollY).toBe(780);
    expect(api.scrollTo('main-scroll', { y: 240 })).toBe(true);
    expect(api.getScrollState('main-scroll')!.offsetY).toBe(240);

    // Direct dispatch: activatePressByText walks up from child Text to Pressable
    expect(api.activatePressByText('Save Preferences')).toBe(true);
    expect(pressedSave).toBe(1);
    expect(api.activatePressById('dark-mode-switch')).toBe(true);
    expect(pressedDark).toBe(1);
    expect(api.openDeepLink('openpeach://settings/privacy')).toBe(true);
    expect(deepLinkedUrls).toEqual(['openpeach://settings/privacy']);
    expect(api.getNavigationSnapshot().deepLink).toBe('openpeach://settings/privacy');
  });

  test('Regression (P1-21): test-bridge cleans up timers on uninstall/throw, resets /g regex lastIndex, deletes unmounted overrides without clobbering raw styles, and parses custom-scheme deep links', async () => {
    // 1. Stateful /g RegExp matching across repeated calls and queryAll
    let scene: any = makeRichSampleScene();
    const mockWindow: Record<string, any> = {};
    const bridge = installOpenPeachTestBridge(
      {
        getScene: () => scene,
        getViewport: () => ({ width: 393, height: 852 }),
      },
      mockWindow
    );
    const { api, controller } = bridge;

    const globalRe = /Settings/g;
    expect(api.findByText(globalRe)?.testID).toBe('page-heading');
    expect(api.findByText(globalRe)?.testID).toBe('page-heading');
    const labelRe = /Email|Save|Delete/g;
    expect(api.queryAll({ hasLabel: labelRe }).length).toBe(3);

    // 2. Style overrides do not mutate raw.style, preserve app style mutations, and delete when unmounted
    const saveBtnRaw = scene.children[2].children[5];
    expect(api.inspectSetStyleOverride('save-button', { backgroundColor: '#16a34a' })).toBe(true);
    expect(saveBtnRaw.style.backgroundColor).toBe('#2563eb'); // raw.style untouched
    expect(api.getStyle('save-button')?.backgroundColor).toBe('#16a34a');

    // App mutates raw.style while override is active
    saveBtnRaw.style.padding = 12;
    expect(api.inspectSetStyleOverride('save-button', null)).toBe(true);
    expect(api.getStyle('save-button')?.padding).toBe(12);
    expect(api.getStyle('save-button')?.backgroundColor).toBe('#2563eb');

    // Unmounted node override deletion by testID clears map so remount does not revive stale override
    expect(api.inspectSetStyleOverride('save-button', { opacity: 0.25 })).toBe(true);
    const savedScene = scene;
    scene = { type: 'View', id: 'empty-root', modelRect: { x: 0, y: 0, width: 393, height: 852 }, children: [] };
    expect(api.inspectSetStyleOverride('save-button', null)).toBe(true);
    expect(controller.getStyleOverrides()).toEqual({});
    scene = savedScene;
    expect(api.getStyle('save-button')?.opacity).toBeUndefined();

    // 3. Custom-scheme deep-link route reconstruction
    expect(api.openDeepLink('myapp://profile/42?tab=posts')).toBe(true);
    expect(api.getNavigationSnapshot().currentRoute).toBe('/profile/42?tab=posts');
    expect(api.openDeepLink('openpeach://settings/privacy')).toBe(true);
    expect(api.getNavigationSnapshot().currentRoute).toBe('/settings/privacy');
    expect(api.openDeepLink('https://example.com/orders/99?sort=asc')).toBe(true);
    expect(api.getNavigationSnapshot().currentRoute).toBe('/orders/99?sort=asc');

    // 4. uninstall() cancels active waitForTree & waitForScreenTransitions timers cleanly
    scene = null;
    controller.setNavigationState({ transitioning: true });
    const treeWait = api.waitForTree(10_000);
    const navWait = api.waitForScreenTransitions({ timeoutMs: 10_000, settleMs: 100, pollIntervalMs: 10 });
    bridge.uninstall(mockWindow);
    expect(await treeWait).toBe(false);
    expect(await navWait).toBe(false);
    expect(mockWindow.__openpeachTest).toBeUndefined();

    // 5. Throwing predicate inside setInterval rejects cleanly and clears timer
    let pollCount = 0;
    const throwingBridge = createTestBridge({
      getScene: () => {
        pollCount += 1;
        if (pollCount >= 2) throw new Error('boom-scene');
        return null;
      },
      getNavigationSnapshot: () => {
        if (pollCount >= 4) throw new Error('boom-nav');
        return { transitioning: true };
      },
    });
    await expect(throwingBridge.api.waitForTree(500)).rejects.toThrow('boom-scene');

    let navPolls = 0;
    const throwingNavBridge = createTestBridge({
      getScene: () => null,
      getNavigationSnapshot: () => {
        navPolls += 1;
        if (navPolls >= 2) throw new Error('boom-nav-poll');
        return { transitioning: true };
      },
    });
    await expect(
      throwingNavBridge.api.waitForScreenTransitions({ timeoutMs: 500, settleMs: 50, pollIntervalMs: 10 })
    ).rejects.toThrow('boom-nav-poll');
    throwingBridge.uninstall();
    throwingNavBridge.uninstall();
  });
});
