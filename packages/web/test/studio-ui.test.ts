import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  STUDIO_PROVIDER_STORAGE_KEY,
  StudioUiController,
  buildApiProviderConfig,
  formatEditChipText,
  mountIosStudioPanel,
  type StudioStorageLike,
} from '../src/studio-ui-controller.ts';

const INDEX_HTML_PATH = path.resolve(import.meta.dir, '../public/index.html');

// ============================================================================
// Minimal Strict DOM Stub (forbids `innerHTML` to guarantee XSS-safe rendering)
// ============================================================================

class StubClassList {
  private set = new Set<string>();
  add(...tokens: string[]) {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]) {
    for (const t of tokens) this.set.delete(t);
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.set.add(token);
      return true;
    }
    if (force === false) {
      this.set.delete(token);
      return false;
    }
    if (this.set.has(token)) {
      this.set.delete(token);
      return false;
    }
    this.set.add(token);
    return true;
  }
}

class StubElement {
  tagName: string;
  id = '';
  className = '';
  type = '';
  placeholder = '';
  value = '';
  disabled = false;
  hidden = false;
  selected = false;
  scrollTop = 0;
  scrollHeight = 100;
  classList = new StubClassList();
  attrs = new Map<string, string>();
  children: StubElement[] = [];
  listeners = new Map<string, Set<(ev: any) => void>>();
  private _textContent = '';

  constructor(tagName: string, private ownerDoc: StubDocument) {
    this.tagName = tagName.toUpperCase();
  }

  get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  set textContent(v: string) {
    this._textContent = String(v);
    this.children = [];
  }

  get innerHTML(): string {
    throw new Error('innerHTML getter is forbidden');
  }

  set innerHTML(_v: string) {
    throw new Error('innerHTML setter is forbidden; use createElement + textContent');
  }

  get firstChild(): StubElement | null {
    return this.children[0] ?? null;
  }

  appendChild(child: StubElement): StubElement {
    this.children.push(child);
    if (child.id) this.ownerDoc.registerId(child);
    return child;
  }

  removeChild(child: StubElement): StubElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name === 'id') {
      this.id = String(value);
      this.ownerDoc.registerId(this);
    }
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  addEventListener(event: string, fn: (ev: any) => void): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(fn);
  }

  removeEventListener(event: string, fn: (ev: any) => void): void {
    this.listeners.get(event)?.delete(fn);
  }

  dispatchEvent(ev: { type: string; preventDefault?: () => void; key?: string }): void {
    for (const fn of this.listeners.get(ev.type) ?? []) {
      fn(ev);
    }
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', preventDefault: () => {} });
  }

  findAll(predicate: (el: StubElement) => boolean, out: StubElement[] = []): StubElement[] {
    if (predicate(this)) out.push(this);
    for (const ch of this.children) ch.findAll(predicate, out);
    return out;
  }
}

class StubDocument {
  body: StubElement;
  activeElement: StubElement | null = null;
  private byId = new Map<string, StubElement>();
  private listeners = new Map<string, Set<(ev: any) => void>>();

  constructor() {
    this.body = new StubElement('body', this);
  }

  registerId(el: StubElement): void {
    if (el.id) this.byId.set(el.id, el);
  }

  createElement(tag: string): StubElement {
    return new StubElement(tag, this);
  }

  getElementById(id: string): StubElement | null {
    if (this.byId.has(id)) return this.byId.get(id)!;
    const found = this.body.findAll((el) => el.id === id)[0] ?? null;
    if (found) this.byId.set(id, found);
    return found;
  }

  addEventListener(event: string, fn: (ev: any) => void): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(fn);
  }

  removeEventListener(event: string, fn: (ev: any) => void): void {
    this.listeners.get(event)?.delete(fn);
  }

  dispatchEvent(ev: { type: string; key?: string }): void {
    for (const fn of this.listeners.get(ev.type) ?? []) {
      fn(ev);
    }
  }
}

function createMemoryStorage(): StudioStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// ============================================================================
// Controller Tests
// ============================================================================

describe('StudioUiController API integration & state', () => {
  test('refreshStatus hydrates studioMode, files, quickMods, templates, lanUrl, and undoDepth', async () => {
    const controller = new StudioUiController({
      storage: createMemoryStorage(),
      fetchImpl: async (url) => {
        expect(String(url)).toBe('/api/studio/status');
        return jsonResponse({
          ok: true,
          studioMode: true,
          appName: 'Powderline',
          device: 'iphone-17-pro',
          lanUrl: 'http://192.168.1.42:3000',
          files: ['PowderlineApp.swift', 'Tricks.swift'],
          canUndo: true,
          undoDepth: 2,
          quickMods: [
            { id: 'backflip-1000', label: 'Backflip 1000 pts', description: 'Boost backflip', badge: '+1000' },
          ],
          templates: [
            { id: 'powderline', name: 'Powderline', tagline: 'Snowboard carving arcade' },
            { id: 'neon-dodge', name: 'Neon Dodge', tagline: 'Dodge neon asteroids' },
          ],
          llmConfigured: true,
        });
      },
    });

    const res = await controller.refreshStatus();
    expect(res?.ok).toBe(true);
    const st = controller.getState();
    expect(st.studioMode).toBe(true);
    expect(st.appName).toBe('Powderline');
    expect(st.lanUrl).toBe('http://192.168.1.42:3000');
    expect(st.files).toEqual(['PowderlineApp.swift', 'Tricks.swift']);
    expect(st.selectedFile).toBe('PowderlineApp.swift');
    expect(st.canUndo).toBe(true);
    expect(st.undoDepth).toBe(2);
    expect(st.quickMods).toHaveLength(1);
    expect(st.templates).toHaveLength(2);
    expect(st.llmConfigured).toBe(true);
  });

  test('sendChat sends providerConfig from localStorage, records edited chips & auto-repair badge', async () => {
    const storage = createMemoryStorage();
    let clock = 1000;
    const calls: Array<{ url: string; method: string; body?: any }> = [];

    const controller = new StudioUiController({
      storage,
      now: () => {
        clock += 600;
        return clock;
      },
      fetchImpl: async (url, init) => {
        const u = String(url);
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url: u, method, body });

        if (u === '/api/studio/chat') {
          return jsonResponse({
            ok: true,
            mode: 'chat',
            reply: 'Boosted backflip points to 1000!',
            provider: 'openai',
            edits: ['Tricks.swift'],
            repaired: true,
            repairAttempts: 1,
            canUndo: true,
            undoDepth: 1,
          });
        }
        if (u === '/api/studio/files') {
          return jsonResponse({ ok: true, files: ['PowderlineApp.swift', 'Tricks.swift'], canUndo: true, undoDepth: 1 });
        }
        return jsonResponse({ ok: true });
      },
    });

    controller.updateProviderConfig({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o',
      apiKey: 'sk-test-secret-123',
    });

    // Verify localStorage persistence
    const stored = JSON.parse(storage.getItem(STUDIO_PROVIDER_STORAGE_KEY)!);
    expect(stored.provider).toBe('openai');
    expect(stored.apiKey).toBe('sk-test-secret-123');

    const ok = await controller.sendChat('Make backflip worth 1000 points');
    expect(ok).toBe(true);

    const chatCall = calls.find((c) => c.url === '/api/studio/chat')!;
    expect(chatCall.method).toBe('POST');
    expect(chatCall.body.message).toBe('Make backflip worth 1000 points');
    expect(chatCall.body.providerConfig).toEqual({
      provider: 'openai',
      apiKey: 'sk-test-secret-123',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o',
    });

    const st = controller.getState();
    expect(st.buildStatus).toBe('reloaded');
    expect(st.canUndo).toBe(true);
    expect(st.undoDepth).toBe(1);
    const lastMsg = st.messages[st.messages.length - 1]!;
    expect(lastMsg.role).toBe('assistant');
    expect(lastMsg.edits).toEqual(['Tricks.swift']);
    expect(lastMsg.repaired).toBe(true);
    expect(lastMsg.repairAttempts).toBe(1);
    expect(formatEditChipText(lastMsg.edits!, lastMsg.durationMs)).toContain('Edited Tricks.swift');
  });

  test('applyQuickMod, undo, code load/save (and 422 compile error), and loadGameTemplate', async () => {
    let mockUndoDepth = 0;
    const controller = new StudioUiController({
      storage: createMemoryStorage(),
      fetchImpl: async (url, init) => {
        const u = String(url);
        const method = init?.method ?? 'GET';
        if (u === '/api/studio/quick-mod' && method === 'POST') {
          const body = JSON.parse(String(init?.body));
          if (body.modId === 'bad-mod') {
            return jsonResponse({ ok: false, rolledBack: true, error: 'swiftc error', canUndo: mockUndoDepth > 0, undoDepth: mockUndoDepth }, 422);
          }
          mockUndoDepth += 1;
          return jsonResponse({
            ok: true,
            modId: body.modId,
            label: 'Moon Gravity',
            editedPaths: ['Physics.swift'],
            canUndo: mockUndoDepth > 0,
            undoDepth: mockUndoDepth,
          });
        }
        if (u === '/api/studio/undo' && method === 'POST') {
          mockUndoDepth = 0;
          return jsonResponse({
            ok: true,
            label: 'Moon Gravity',
            restoredPaths: ['Physics.swift'],
            canUndo: false,
            undoDepth: 0,
          });
        }
        if (u.startsWith('/api/studio/file?path=')) {
          return jsonResponse({ ok: true, path: 'Physics.swift', content: 'let gravity = 9.8' });
        }
        if (u === '/api/studio/file' && method === 'PUT') {
          const body = JSON.parse(String(init?.body));
          if (body.content.includes('SYNTAX_ERR')) {
            return jsonResponse({ ok: false, path: body.path, error: 'expected expression', canUndo: mockUndoDepth > 0, undoDepth: mockUndoDepth }, 422);
          }
          mockUndoDepth += 1;
          return jsonResponse({ ok: true, path: body.path, bytes: body.content.length, canUndo: true, undoDepth: mockUndoDepth });
        }
        if (u === '/api/studio/new-game' && method === 'POST') {
          mockUndoDepth += 1;
          return jsonResponse({
            ok: true,
            templateId: 'flappy-peach',
            name: 'Flappy Peach',
            files: ['FlappyPeachApp.swift'],
            canUndo: true,
            undoDepth: mockUndoDepth,
          });
        }
        if (u === '/api/studio/files') {
          return jsonResponse({ ok: true, files: ['Physics.swift'], canUndo: mockUndoDepth > 0, undoDepth: mockUndoDepth });
        }
        return jsonResponse({ ok: true });
      },
    });

    // Quick mod success
    expect(await controller.applyQuickMod('moon-gravity')).toBe(true);
    expect(controller.getState().canUndo).toBe(true);
    expect(controller.getState().buildStatus).toBe('reloaded');

    // Quick mod 422 rollback
    expect(await controller.applyQuickMod('bad-mod')).toBe(false);
    expect(controller.getState().buildStatus).toBe('error');
    expect(controller.getState().messages.at(-1)?.rolledBack).toBe(true);

    // Load file + edit + 422 compile error + fix & save
    expect(await controller.loadFile('Physics.swift')).toBe(true);
    expect(controller.getState().fileContent).toBe('let gravity = 9.8');
    expect(controller.getState().fileDirty).toBe(false);

    controller.setFileContent('let gravity = SYNTAX_ERR');
    expect(controller.getState().fileDirty).toBe(true);
    expect(await controller.saveCurrentFile()).toBe(false);
    expect(controller.getState().error).toBe('expected expression');

    controller.setFileContent('let gravity = 3.7');
    expect(await controller.saveCurrentFile()).toBe(true);
    expect(controller.getState().fileDirty).toBe(false);
    expect(controller.getState().canUndo).toBe(true);

    // Undo
    expect(await controller.undo()).toBe(true);
    expect(controller.getState().canUndo).toBe(false);
    expect(controller.getState().undoDepth).toBe(0);

    // New game template
    expect(await controller.loadGameTemplate('flappy-peach')).toBe(true);
    expect(controller.getState().appName).toBe('Flappy Peach');
    expect(controller.getState().files).toEqual(['FlappyPeachApp.swift']);
  });

  test('buildApiProviderConfig returns undefined for default auto config and strips empty fields', () => {
    expect(buildApiProviderConfig({ provider: 'auto', baseUrl: '', model: '', apiKey: '' })).toBeUndefined();
    expect(
      buildApiProviderConfig({ provider: 'anthropic', baseUrl: '  ', model: 'claude-sonnet-4', apiKey: 'sk-ant-1' })
    ).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      apiKey: 'sk-ant-1',
    });
  });
});

// ============================================================================
// DOM Mounter Tests (Strict No-innerHTML Stub)
// ============================================================================

describe('mountIosStudioPanel DOM & Take Over interactions', () => {
  test('mounts full Studio UI without innerHTML, toggles Take Over mode, tabs, settings, and LAN copy', async () => {
    const doc = new StubDocument();
    const panelEl = doc.createElement('aside');
    panelEl.setAttribute('id', 'ios-studio-panel');
    const toggleBtn = doc.createElement('button');
    toggleBtn.setAttribute('id', 'btn-toggle-studio');
    const takeOverBtn = doc.createElement('button');
    takeOverBtn.setAttribute('id', 'btn-take-over');
    const exitTakeOverBtn = doc.createElement('button');
    exitTakeOverBtn.setAttribute('id', 'btn-exit-take-over');
    const resetBtn = doc.createElement('button');
    resetBtn.setAttribute('id', 'btn-take-over-reset');
    doc.body.appendChild(panelEl);
    doc.body.appendChild(toggleBtn);
    doc.body.appendChild(takeOverBtn);
    doc.body.appendChild(exitTakeOverBtn);
    doc.body.appendChild(resetBtn);

    let resetCount = 0;
    let copiedText = '';
    const storage = createMemoryStorage();

    const mounted = mountIosStudioPanel({
      document: doc as unknown as Document,
      storage,
      clipboard: {
        writeText: async (txt) => {
          copiedText = txt;
        },
      },
      autoRefresh: false,
      fetchImpl: async (url) => {
        const u = String(url);
        if (u === '/api/studio/status') {
          return jsonResponse({
            ok: true,
            studioMode: true,
            appName: 'Powderline',
            lanUrl: 'http://192.168.1.99:4000',
            files: ['PowderlineApp.swift'],
            canUndo: false,
            undoDepth: 0,
            templates: [{ id: 'powderline', name: 'Powderline', tagline: 'Snowboard game' }],
          });
        }
        if (u.startsWith('/api/studio/file')) {
          return jsonResponse({ ok: true, path: 'PowderlineApp.swift', content: 'struct PowderlineApp {}' });
        }
        return jsonResponse({ ok: true });
      },
      onResetApp: () => {
        resetCount += 1;
      },
    });

    await mounted.controller.refreshStatus();

    // Open studio panel via toggle button
    toggleBtn.click();
    expect(doc.body.classList.contains('studio-mode-open')).toBe(true);
    expect(panelEl.classList.contains('open')).toBe(true);
    expect(panelEl.getAttribute('aria-hidden')).toBe('false');

    // Take Over mode toggle + Escape exit + Reset callback
    takeOverBtn.click();
    expect(doc.body.classList.contains('take-over-mode')).toBe(true);
    expect(takeOverBtn.getAttribute('aria-pressed')).toBe('true');

    resetBtn.click();
    expect(resetCount).toBe(1);

    doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    expect(doc.body.classList.contains('take-over-mode')).toBe(false);

    // Re-enter and exit via Edit in Chat pill button (opens drawer on chat tab)
    mounted.controller.setOpen(false);
    takeOverBtn.click();
    expect(doc.body.classList.contains('take-over-mode')).toBe(true);
    exitTakeOverBtn.click();
    expect(doc.body.classList.contains('take-over-mode')).toBe(false);
    expect(mounted.controller.getState().open).toBe(true);
    expect(mounted.controller.getState().activeTab).toBe('chat');

    // Switch tabs: Code & Games
    const codeTab = doc.getElementById('studio-tab-code')!;
    const gamesTab = doc.getElementById('studio-tab-games')!;
    codeTab.click();
    expect(doc.getElementById('studio-pane-code')!.hidden).toBe(false);
    expect(doc.getElementById('studio-pane-chat')!.hidden).toBe(true);

    gamesTab.click();
    expect(doc.getElementById('studio-pane-games')!.hidden).toBe(false);
    expect(doc.getElementById('studio-games-list')!.textContent).toContain('Powderline');

    // Settings drawer + LAN URL copy
    doc.getElementById('studio-btn-settings')!.click();
    expect(doc.getElementById('studio-settings-drawer')!.hidden).toBe(false);
    expect(doc.getElementById('studio-lan-url')!.textContent).toBe('http://192.168.1.99:4000');

    doc.getElementById('studio-lan-copy')!.click();
    await Promise.resolve();
    expect(copiedText).toBe('http://192.168.1.99:4000');

    mounted.unmount();
  });
});

// ============================================================================
// index.html PWA & Mobile Studio Shell Invariants
// ============================================================================

describe('index.html Develop iOS in iOS Studio shell wiring', () => {
  test('includes iOS PWA meta tags, Studio drawer, Take Over controls, and studioMode auto-open', () => {
    const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');

    // iOS PWA meta tags
    expect(html).toContain('viewport-fit=cover');
    expect(html).toContain('apple-mobile-web-app-capable');
    expect(html).toContain('apple-mobile-web-app-status-bar-style');

    // Required Studio & Take Over DOM IDs
    expect(html).toContain('id="btn-toggle-studio"');
    expect(html).toContain('id="ios-studio-panel"');
    expect(html).toContain('id="btn-take-over"');
    expect(html).toContain('id="btn-exit-take-over"');
    expect(html).toContain('id="studio-mobile-bar"');
    expect(html).toContain('id="studio-take-over-pill"');

    // Take Over fullscreen play mode CSS & mobile 44px touch targets
    expect(html).toContain('body.take-over-mode');
    expect(html).toContain('100dvh');
    expect(html).toContain('min-height: 44px');

    // Auto-open when /api/run-config returns studioMode: true
    expect(html).toContain('mountIosStudioPanel');
    expect(html).toContain('cfg.studioMode');

    // PWA manifest & Service Worker registration
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain("navigator.serviceWorker.register('/sw.js')");

    const manifestPath = path.resolve(import.meta.dir, '../public/manifest.webmanifest');
    const swPath = path.resolve(import.meta.dir, '../public/sw.js');
    expect(fs.existsSync(manifestPath)).toBe(true);
    expect(fs.existsSync(swPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest.name).toBe('OpenPeach iOS Studio');
    expect(manifest.short_name).toBe('OpenPeach');
    expect(manifest.display).toBe('standalone');
    expect(manifest.background_color).toBe('#0b0e17');
    expect(manifest.theme_color).toBe('#0b0e17');
  });
});

describe('Agent Steps Trace, Audio Mute Button, and LAN QR Popover', () => {
  test('renders collapsible agentSteps details safely without innerHTML and toggles audio & QR popover', async () => {
    const doc = new StubDocument();
    const panelEl = doc.createElement('aside');
    panelEl.setAttribute('id', 'ios-studio-panel');
    doc.body.appendChild(panelEl);

    let mutedState = false;
    let unlockCalls = 0;

    const mounted = mountIosStudioPanel({
      document: doc as unknown as Document,
      storage: createMemoryStorage(),
      autoRefresh: false,
      audioControl: {
        isMuted: () => mutedState,
        setMuted: (m) => {
          mutedState = m;
        },
        unlock: () => {
          unlockCalls += 1;
          return true;
        },
      },
      fetchImpl: async (url) => {
        const u = String(url);
        if (u === '/api/studio/status') {
          return jsonResponse({
            ok: true,
            studioMode: true,
            appName: 'Powderline',
            lanUrl: 'http://192.168.1.55:3000',
            files: ['PowderlineApp.swift'],
          });
        }
        if (u === '/api/studio/chat') {
          return jsonResponse({
            ok: true,
            mode: 'chat',
            reply: 'Added double-jump and verified build.',
            edits: ['PowderlineApp.swift'],
            agentSteps: [
              { step: 1, tool: 'read_file', summary: 'Read PowderlineApp.swift', ok: true, durationMs: 12 },
              { step: 2, tool: 'edit_file', summary: 'Updated jump velocity', ok: true, durationMs: 34 },
              { step: 3, tool: 'swift_build', summary: 'Compiled Wasm cleanly', ok: false, durationMs: 420 },
            ],
          });
        }
        if (u === '/api/studio/files') {
          return jsonResponse({ ok: true, files: ['PowderlineApp.swift'] });
        }
        return jsonResponse({ ok: true });
      },
    });

    await mounted.controller.refreshStatus();

    // Audio Mute Toggle button
    const audioBtn = doc.getElementById('studio-btn-audio')!;
    expect(audioBtn).toBeTruthy();
    expect(audioBtn.textContent).toBe('🔊');
    audioBtn.click();
    expect(mutedState).toBe(true);
    expect(audioBtn.textContent).toBe('🔇');
    audioBtn.click();
    expect(mutedState).toBe(false);
    expect(unlockCalls).toBe(1);
    expect(audioBtn.textContent).toBe('🔊');

    // LAN QR Popover toggle from header button and Escape dismissal
    const qrBtn = doc.getElementById('studio-btn-qr')!;
    const qrPopover = doc.getElementById('studio-qr-popover')!;
    const qrImg = doc.getElementById('studio-qr-img')!;
    const qrUrl = doc.getElementById('studio-qr-url')!;
    expect(qrPopover.hidden).toBe(true);
    expect(qrImg.getAttribute('src')).toBe('/api/studio/qr.svg');
    expect(qrImg.getAttribute('alt')).toBe('Scan to open on iPhone');
    expect(qrUrl.textContent).toBe('http://192.168.1.55:3000');
    expect(qrPopover.textContent).toContain('Add to Home Screen in iOS Safari for fullscreen PWA');

    qrBtn.click();
    expect(qrPopover.hidden).toBe(false);
    expect(qrBtn.getAttribute('aria-expanded')).toBe('true');

    doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    expect(qrPopover.hidden).toBe(true);

    // Send chat returning agentSteps and verify collapsible <details class="studio-agent-steps">
    expect(await mounted.controller.sendChat('Add double jump')).toBe(true);
    const messagesEl = doc.getElementById('studio-chat-messages')!;
    const detailsEls = messagesEl.findAll((el) => el.tagName === 'DETAILS' && el.className === 'studio-agent-steps');
    expect(detailsEls).toHaveLength(1);
    const details = detailsEls[0]!;
    expect(details.textContent).toContain('Agent ran 3 steps');
    expect(details.textContent).toContain('read_file');
    expect(details.textContent).toContain('Read PowderlineApp.swift');
    expect(details.textContent).toContain('✓');
    expect(details.textContent).toContain('✕');
    expect(details.textContent).toContain('swift_build');

    mounted.unmount();
  });

  test('streams SSE chat steps live, manages AI-has-control banner, switches iPhone/iPad, and toggles Public Tunnel', async () => {
    const doc = new StubDocument();
    const panelEl = doc.createElement('aside');
    panelEl.id = 'ios-studio-panel';
    doc.body.appendChild(panelEl);

    const controlBarEl = doc.createElement('div');
    controlBarEl.id = 'studio-control-bar';
    controlBarEl.hidden = true;
    const controlLabelEl = doc.createElement('span');
    controlLabelEl.id = 'studio-control-label';
    const controlActionEl = doc.createElement('span');
    controlActionEl.id = 'studio-control-action';
    const takeControlBtnEl = doc.createElement('button');
    takeControlBtnEl.id = 'studio-btn-take-control';
    controlBarEl.appendChild(controlLabelEl);
    controlBarEl.appendChild(controlActionEl);
    controlBarEl.appendChild(takeControlBtnEl);
    doc.body.appendChild(controlBarEl);

    const switchedDevices: string[] = [];
    const controlPosts: Array<Record<string, unknown>> = [];
    const sseBody = [
      'event: control\ndata: {"owner":"ai","label":"AI has control","action":"Inspecting SlopeScene.swift"}\n\n',
      'event: step\ndata: {"step":1,"tool":"read_file","summary":"Read SlopeScene.swift","ok":true,"status":"done"}\n\n',
      'event: step\ndata: {"step":2,"tool":"preview_inspect","summary":"Verified live frame","ok":true,"status":"done"}\n\n',
      'event: done\ndata: {"ok":true,"mode":"chat","reply":"Verified and updated live!","edits":["SlopeScene.swift"],"agentSteps":[{"step":1,"tool":"read_file","summary":"Read SlopeScene.swift","ok":true},{"step":2,"tool":"preview_inspect","summary":"Verified live frame","ok":true}],"canUndo":true,"undoDepth":1}\n\n',
    ].join('');

    const mounted = mountIosStudioPanel({
      document: doc as unknown as Document,
      autoRefresh: false,
      onSwitchDevice: (d) => switchedDevices.push(d),
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (u === '/api/studio/status') {
          return jsonResponse({
            ok: true,
            studioMode: true,
            appName: 'Powderline',
            device: 'iphone-17-pro',
            lanUrl: 'http://192.168.1.55:4173',
            files: ['SlopeScene.swift'],
            tunnel: { active: false, provider: null, publicUrl: null, availableProviders: ['cloudflared'] },
          });
        }
        if (u === '/api/studio/chat/stream') {
          return new Response(sseBody, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          });
        }
        if (u === '/api/studio/control') {
          controlPosts.push(JSON.parse(String(init?.body || '{}')));
          return jsonResponse({ ok: true, owner: 'user' });
        }
        if (u === '/api/studio/tunnel/start') {
          return jsonResponse({
            ok: true,
            active: true,
            provider: 'cloudflared',
            publicUrl: 'https://powderline-demo.trycloudflare.com',
            availableProviders: ['cloudflared'],
          });
        }
        if (u === '/api/studio/tunnel/stop') {
          return jsonResponse({
            ok: true,
            active: false,
            provider: null,
            publicUrl: null,
            availableProviders: ['cloudflared'],
          });
        }
        if (u === '/api/studio/files') {
          return jsonResponse({ ok: true, files: ['SlopeScene.swift'], canUndo: true, undoDepth: 1 });
        }
        return jsonResponse({ ok: true });
      },
    });

    await mounted.controller.refreshStatus();

    // 1. One-tap iPhone / iPad toggle
    const deviceBtn = doc.getElementById('studio-btn-device')!;
    expect(deviceBtn.textContent).toBe('iPhone');
    deviceBtn.click();
    expect(deviceBtn.textContent).toBe('iPad');
    expect(switchedDevices).toEqual(['ipad-air']);
    deviceBtn.click();
    expect(deviceBtn.textContent).toBe('iPhone');
    expect(switchedDevices).toEqual(['ipad-air', 'iphone-17-pro']);

    // 2. "AI has control" banner + Take Over button
    mounted.setControlOwner('ai', 'Tapping JUMP button');
    expect(controlBarEl.hidden).toBe(false);
    expect(controlLabelEl.textContent).toBe('AI has control');
    expect(controlActionEl.textContent).toBe('Tapping JUMP button');
    takeControlBtnEl.click();
    await Promise.resolve();
    // The control line stays on screen in studio mode and says who is driving.
    expect(controlBarEl.hidden).toBe(false);
    expect(controlLabelEl.textContent).toBe('You have control');
    expect(controlPosts).toEqual([{ owner: 'user' }]);

    // 3. SSE streaming chat updates steps & finalizes reply
    expect(await mounted.controller.sendChat('Check the jump button')).toBe(true);
    const lastMsg = mounted.controller.getState().messages.at(-1)!;
    expect(lastMsg.content).toBe('Verified and updated live!');
    expect(lastMsg.agentSteps?.map((s) => s.tool)).toEqual(['read_file', 'preview_inspect']);

    // 4. One-Click Public Tunnel start/stop switches QR URL
    const qrImg = doc.getElementById('studio-qr-img')!;
    const qrUrl = doc.getElementById('studio-qr-url')!;
    const tunnelBtn = doc.getElementById('studio-btn-tunnel-toggle')!;
    expect(qrImg.getAttribute('src')).toBe('/api/studio/qr.svg');
    tunnelBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(qrUrl.textContent).toBe('https://powderline-demo.trycloudflare.com');
    expect(qrImg.getAttribute('src')).toBe('/api/studio/qr.svg?target=tunnel');
    expect(tunnelBtn.textContent).toBe('Stop Public Link');

    tunnelBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(qrUrl.textContent).toBe('http://192.168.1.55:4173');
    expect(qrImg.getAttribute('src')).toBe('/api/studio/qr.svg');

    mounted.unmount();
  });
});
