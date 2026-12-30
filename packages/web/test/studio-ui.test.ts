import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  StudioUiController,
  openStudioAccess,
  type StudioActivity,
  type StudioUiState,
} from '../src/studio-ui-controller.ts';
import { mountIosStudioPanel, shellQuote, type MountIosStudioPanelOptions } from '../src/studio-ui-panel.ts';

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
  open = false;
  scrollTop = 0;
  scrollHeight = 100;
  clientHeight = 50;
  selection: [number, number] | null = null;
  parent: StubElement | null = null;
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
    for (const child of this.children) child.parent = null;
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
    child.parent = this;
    return child;
  }

  removeChild(child: StubElement): StubElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parent = null;
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  toggleAttribute(name: string, force: boolean): void {
    if (name !== 'disabled') throw new Error(`toggleAttribute(${name}) is not part of this stub`);
    this.disabled = force;
  }

  contains(node: StubElement | null): boolean {
    for (let at = node; at; at = at.parent) if (at === this) return true;
    return false;
  }

  focus(): void {
    this.ownerDoc.activeElement = this;
  }

  setSelectionRange(start: number, end: number): void {
    this.selection = [start, end];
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

  dispatchEvent(ev: { type: string; preventDefault?: () => void; stopPropagation?: () => void; key?: string }): void {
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
  documentElement: StubElement;
  activeElement: StubElement | null = null;
  private listeners = new Map<string, Set<(ev: any) => void>>();

  constructor() {
    this.body = new StubElement('body', this);
    this.documentElement = new StubElement('html', this);
  }

  createElement(tag: string): StubElement {
    return new StubElement(tag, this);
  }

  createElementNS(_namespace: string, tag: string): StubElement {
    return new StubElement(tag, this);
  }

  getElementById(id: string): StubElement | null {
    return this.body.findAll((el) => el.id === id)[0] ?? null;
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// ============================================================================
// A Studio server that lives in memory
// ============================================================================

const PROJECT_DIR = '/Users/me/My Games/powderline';
const STUDIO_URL = 'http://127.0.0.1:4173';
const NOW = 1_700_000_000_000;

interface RecordedCall {
  method: string;
  path: string;
  body: any;
}

function createStudio(options: { status?: Record<string, unknown>; files?: Record<string, string> } = {}) {
  const files = new Map(Object.entries(options.files ?? { 'App.swift': 'let a = 1\nlet b = 2\nlet c = 3' }));
  const hash = (content: string) => `hash of ${content}`;
  const calls: RecordedCall[] = [];
  const replies = new Map<string, () => Response>();
  const studio = {
    files,
    calls,
    online: true,
    status: {
      ok: true,
      studioMode: true,
      access: 'full',
      projectDir: PROJECT_DIR,
      appName: 'Powderline',
      url: STUDIO_URL,
      lanUrl: null,
      lanUrlWithKey: null,
      tunnel: { active: false, provider: null, publicUrl: null },
      canUndo: false,
      undoDepth: 0,
      undoLabel: null,
      quickMods: [{ id: 'moon', label: 'Moon Gravity', description: 'Float' }],
      templates: [{ id: 'neon', name: 'Neon Dodge', tagline: 'Dodge asteroids' }],
      build: { status: 'ok', version: 1 },
      activities: [] as StudioActivity[],
      ...options.status,
    } as Record<string, unknown>,
    /** Answers the next requests to `path` with this instead of the normal reply. */
    reply(path: string, body: Record<string, unknown>, status = 200) {
      replies.set(path, () => jsonResponse(body, status));
    },
    sent: (path: string) => calls.filter((call) => call.path === path && call.method !== 'GET').map((call) => call.body),
    fetchImpl: async (input: string, init?: RequestInit): Promise<Response> => {
      if (!studio.online) throw new TypeError('Failed to fetch');
      const url = new URL(input, STUDIO_URL);
      const path = url.pathname.replace('/api/studio/', '');
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path, body });
      const planned = replies.get(path);
      if (planned && method !== 'GET') return planned();
      if (path === 'status') return jsonResponse({ ...studio.status, files: [...files.keys()] });
      if (path === 'files') return jsonResponse({ ok: true, files: [...files.keys()] });
      if (path === 'qr.svg') return new Response('<svg/>');
      if (path === 'file' && method === 'GET') {
        const name = url.searchParams.get('path') ?? '';
        const content = files.get(name);
        if (content === undefined) return jsonResponse({ ok: false, code: 'not_found', error: 'No such file' }, 404);
        return jsonResponse({ ok: true, path: name, content, hash: hash(content) });
      }
      if (path === 'file') {
        if (body.baseHash !== hash(files.get(body.path) ?? '')) {
          return jsonResponse({ ok: false, code: 'stale', error: 'The file changed on disk' }, 409);
        }
        files.set(body.path, body.content);
      }
      return jsonResponse({ ok: true });
    },
  };
  return studio;
}

/** Resolves when the state matches; fails when it does not within two seconds. */
function until(controller: StudioUiController, matches: (state: StudioUiState) => boolean): Promise<void> {
  const reached = Promise.withResolvers<void>();
  const timer = setTimeout(() => reached.reject(new Error('the panel never reached the expected state')), 2000);
  const unsubscribe = controller.subscribe((state) => {
    if (matches(state)) reached.resolve();
  });
  return reached.promise.finally(() => {
    clearTimeout(timer);
    unsubscribe();
  });
}

function activity(patch: Partial<StudioActivity>): StudioActivity {
  return { id: '1', source: 'mcp', label: 'Raise points', status: 'done', files: ['App.swift'], startedAt: NOW - 5000, ...patch };
}

const DIAGNOSTIC = { file: 'App.swift', line: 2, column: 5, message: "cannot find 'x' in scope" };

// ============================================================================
// Controller Tests
// ============================================================================

describe('StudioUiController', () => {
  async function connect(options?: Parameters<typeof createStudio>[0]) {
    const studio = createStudio(options);
    const controller = new StudioUiController({ fetchImpl: studio.fetchImpl, now: () => NOW });
    await controller.refreshStatus();
    return { studio, controller };
  }

  test('reads the project from status and lists Swift files first', async () => {
    const { controller } = await connect({
      status: { canUndo: true, undoLabel: 'Moon Gravity' },
      files: { 'Assets.json': '{}', 'Tricks.swift': '', 'App.swift': '' },
    });
    const state = controller.getState();
    expect(state).toMatchObject({
      connection: 'full',
      studioMode: true,
      appName: 'Powderline',
      projectDir: PROJECT_DIR,
      canUndo: true,
      undoLabel: 'Moon Gravity',
      selectedFile: 'App.swift',
    });
    expect(state.files).toEqual(['App.swift', 'Tricks.swift', 'Assets.json']);
    expect(state.quickMods).toHaveLength(1);
    expect(state.templates).toHaveLength(1);
  });

  test('a play-only visitor gets the app without the panel', async () => {
    const { controller } = await connect({ status: { access: 'play' } });
    controller.setOpen(true);
    await controller.refreshStatus();
    expect(controller.getState()).toMatchObject({ connection: 'play', open: false, studioMode: true, projectDir: null });
  });

  test('an outside change does not replace unsaved text, and saving cannot overwrite it unseen', async () => {
    const { studio, controller } = await connect();
    await controller.selectFile('App.swift');
    controller.setFileText('mine');
    studio.files.set('App.swift', 'theirs');
    expect(await controller.saveFile()).toBe(false);
    expect(studio.files.get('App.swift')).toBe('theirs');
    expect(controller.getState().documents['App.swift']).toMatchObject({ text: 'mine', outside: { content: 'theirs' } });
    expect(await controller.saveFile()).toBe(false);
    expect(studio.sent('file')).toHaveLength(1);

    controller.resolveOutsideChange('keep');
    expect(await controller.saveFile()).toBe(true);
    expect(studio.files.get('App.swift')).toBe('mine');
  });

  test('an agent change updates an open file, but asks when it has unsaved text', async () => {
    const { studio, controller } = await connect();
    await controller.selectFile('App.swift');
    studio.files.set('App.swift', 'agent 1');
    controller.applyActivity(activity({ id: '1' }));
    await until(controller, (state) => state.documents['App.swift']?.text === 'agent 1');

    controller.setFileText('mine');
    studio.files.set('App.swift', 'agent 2');
    controller.applyActivity(activity({ id: '2' }));
    await until(controller, (state) => state.documents['App.swift']?.outside !== null);
    expect(controller.getState().documents['App.swift']?.text).toBe('mine');

    controller.resolveOutsideChange('reload');
    expect(controller.getState().documents['App.swift']).toMatchObject({ text: 'agent 2', saved: 'agent 2', outside: null });
  });

  test('switching files keeps unsaved text', async () => {
    const { controller } = await connect({ files: { 'App.swift': 'a', 'Tricks.swift': 'b' } });
    await controller.selectFile('App.swift');
    controller.setFileText('draft');
    await controller.selectFile('Tricks.swift');
    await controller.selectFile('App.swift');
    expect(controller.getState().documents['App.swift']).toMatchObject({ text: 'draft', saved: 'a' });
  });

  test('a failed save keeps the text and its build errors across tabs, until the next change', async () => {
    const { studio, controller } = await connect();
    await controller.selectFile('App.swift');
    controller.setFileText('broken');
    studio.reply('file', { ok: false, code: 'build_failed', rolledBack: true, error: '1 error', diagnostics: [DIAGNOSTIC] }, 422);
    expect(await controller.saveFile()).toBe(false);
    controller.setActiveTab('games');
    controller.setActiveTab('code');
    expect(controller.getState().problem?.diagnostics).toEqual([DIAGNOSTIC]);
    expect(controller.getState().documents['App.swift']?.text).toBe('broken');

    expect(await controller.applyQuickMod('moon')).toBe(true);
    expect(controller.getState().problem).toBeNull();
  });

  test('loading a game only asks at first and does nothing when it is cancelled', async () => {
    const { studio, controller } = await connect();
    controller.requestGame('neon');
    expect(controller.getState().confirmTemplateId).toBe('neon');
    controller.requestGame(null);
    expect(await controller.loadGame()).toBe(false);
    expect(studio.sent('new-game')).toEqual([]);

    controller.requestGame('neon');
    studio.status = { ...studio.status, appName: 'Neon Dodge' };
    expect(await controller.loadGame()).toBe(true);
    expect(studio.sent('new-game')).toEqual([{ templateId: 'neon' }]);
    expect(controller.getState().appName).toBe('Neon Dodge');
  });

  test('undo restores the app name, the file list and the selected file', async () => {
    const { studio, controller } = await connect({
      status: { appName: 'Neon Dodge', canUndo: true, undoLabel: 'Load Neon Dodge' },
      files: { 'Neon.swift': 'neon' },
    });
    studio.files.clear();
    studio.files.set('App.swift', 'old');
    studio.status = { ...studio.status, appName: 'Powderline', canUndo: false, undoLabel: null };
    expect(await controller.undo()).toBe(true);
    expect(controller.getState()).toMatchObject({
      appName: 'Powderline',
      files: ['App.swift'],
      selectedFile: 'App.swift',
      canUndo: false,
    });
  });

  test('does not start a second change while a build is running', async () => {
    const { studio, controller } = await connect();
    controller.applyLiveState({ build: { status: 'building', version: 1 } });
    expect(await controller.applyQuickMod('moon')).toBe(false);
    expect(studio.sent('quick-mod')).toEqual([]);
  });

  test('keeps the reason why a public link could not start', async () => {
    const { studio, controller } = await connect();
    studio.reply('tunnel/start', { ok: false, code: 'tunnel_failed', error: 'cloudflared is not installed', installHint: 'brew install cloudflared' });
    await controller.toggleTunnel();
    expect(controller.getState()).toMatchObject({
      tunnelBusy: false,
      tunnel: { active: false, error: 'cloudflared is not installed', installHint: 'brew install cloudflared' },
    });
  });

  test('counts only agents as agent requests', async () => {
    const { controller } = await connect();
    controller.applyActivity(activity({ id: '1', source: 'external' }));
    controller.applyActivity(activity({ id: '2', source: 'studio' }));
    expect(controller.getState().lastAgentRequestAt).toBeNull();
    controller.applyActivity(activity({ id: '3', source: 'cli', startedAt: NOW - 9000 }));
    expect(controller.getState().lastAgentRequestAt).toBe(NOW - 9000);
  });

  test('an activity that ends replaces its building entry', async () => {
    const { controller } = await connect();
    controller.applyActivity(activity({ id: '1', status: 'building' }));
    controller.applyActivity(activity({ id: '2', startedAt: NOW }));
    controller.applyActivity(activity({ id: '1', status: 'failed' }));
    expect(controller.getState().activities.map(({ id, status }) => [id, status])).toEqual([
      ['2', 'done'],
      ['1', 'failed'],
    ]);
  });
});

describe('openStudioAccess', () => {
  function page(href: string, stored = new Map<string, string>()) {
    const replaced: string[] = [];
    return {
      replaced,
      stored,
      location: { href },
      history: { state: null, replaceState: (_data: unknown, _unused: string, url: string) => void replaced.push(url) },
      sessionStorage: {
        getItem: (name: string) => stored.get(name) ?? null,
        setItem: (name: string, value: string) => void stored.set(name, value),
      },
    };
  }

  test('takes the key out of the address and sends it with every request, also after a reload', async () => {
    const sent: Array<string | null> = [];
    const fetchImpl = async (_input: string, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get('X-OpenPeach-Studio-Key'));
      return new Response();
    };
    const first = page('http://192.168.1.4:4173/?key=a%2Bb&device=ipad');
    const access = openStudioAccess(first, fetchImpl);
    expect(first.replaced).toEqual(['http://192.168.1.4:4173/?device=ipad']);
    await access.fetch('/api/studio/undo', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    expect(access.socketPath('/ws?encoding=binary')).toBe('/ws?encoding=binary&key=a%2Bb');

    const reloaded = page('http://192.168.1.4:4173/', first.stored);
    await openStudioAccess(reloaded, fetchImpl).fetch('/api/studio/status');
    expect(reloaded.replaced).toEqual([]);
    expect(sent).toEqual(['a+b', 'a+b']);
  });

  test('changes nothing on a page without a key', () => {
    const plain = page('http://127.0.0.1:4173/');
    expect(openStudioAccess(plain).socketPath('/ws')).toBe('/ws');
    expect(plain.replaced).toEqual([]);
  });
});

// ============================================================================
// DOM Mounter Tests (Strict No-innerHTML Stub)
// ============================================================================

describe('mountIosStudioPanel', () => {
  const PAGE_IDS = {
    aside: ['ios-studio-panel'],
    button: ['btn-toggle-studio', 'btn-take-over', 'btn-exit-take-over', 'btn-take-over-undo', 'btn-take-over-reset', 'studio-btn-device', 'studio-btn-full-screen', 'studio-btn-take-control'],
    div: ['studio-control-bar', 'studio-agent-control', 'studio-control-action'],
  };

  async function mount(options: Parameters<typeof createStudio>[0] = {}, panelOptions: MountIosStudioPanelOptions = {}) {
    const doc = new StubDocument();
    for (const [tag, ids] of Object.entries(PAGE_IDS)) {
      for (const id of ids) {
        const node = doc.createElement(tag);
        node.id = id;
        doc.body.appendChild(node);
      }
    }
    const studio = createStudio(options);
    const { controller, unmount } = mountIosStudioPanel({
      document: doc as unknown as Document,
      clipboard: null,
      fetchImpl: studio.fetchImpl,
      now: () => NOW,
      everySecond: () => () => {},
      ...panelOptions,
    });
    await controller.refreshStatus();
    controller.setOpen(true);
    const find = (id: string): StubElement => {
      const node = doc.getElementById(id);
      if (!node) throw new Error(`no #${id}`);
      return node;
    };
    const press = (target: StubElement | StubDocument, key: string) => {
      let stopped = false;
      target.dispatchEvent({ type: 'keydown', key, preventDefault: () => {}, stopPropagation: () => { stopped = true; } } as { type: string; key: string });
      return stopped;
    };
    return { doc, studio, controller, unmount, find, press };
  }

  test('shows how to connect with the real project and address, and never claims a connection', async () => {
    const copied: string[] = [];
    const { find, controller } = await mount({}, { clipboard: { writeText: async (text) => void copied.push(text) } });
    const waiting = find('studio-agent-status').textContent;
    expect(find('studio-connect-claude-text').textContent).toContain(STUDIO_URL);
    expect(find('studio-connect-codex-text').textContent).toContain(STUDIO_URL);
    expect(find('studio-connect-cli-text').textContent).toContain(STUDIO_URL);
    expect(find('studio-connect-prompt-text').textContent).toContain(PROJECT_DIR);
    expect(JSON.parse(find('studio-connect-json-text').textContent)).toEqual({
      mcpServers: { openpeach: { command: 'bunx', args: ['@openpeach/cli', 'mcp', '--studio', STUDIO_URL] } },
    });
    find('studio-connect-json-copy').click();
    expect(copied).toEqual([find('studio-connect-json-text').textContent]);

    controller.applyActivity(activity({ startedAt: NOW - 5000 }));
    expect(find('studio-agent-status').textContent).not.toBe(waiting);
    expect(find('studio-agent-status').textContent).toContain('5 s');
    expect(find('ios-studio-panel').textContent).not.toMatch(/\bconnected\b/i);
  });

  test('the commands start the same OpenPeach that runs Studio', async () => {
    const { find } = await mount({ status: { cliCommand: ['bun', '/my code/openpeach/cli.ts'] } });
    const mcp = `bun '/my code/openpeach/cli.ts' mcp --studio ${STUDIO_URL}`;
    expect(find('studio-connect-claude-text').textContent).toBe(`claude mcp add openpeach -- ${mcp}`);
    expect(JSON.parse(find('studio-connect-json-text').textContent)).toEqual({
      mcpServers: { openpeach: { command: 'bun', args: ['/my code/openpeach/cli.ts', 'mcp', '--studio', STUDIO_URL] } },
    });
    expect(find('studio-connect-cli-text').textContent).toContain(`bun '/my code/openpeach/cli.ts' studio status`);
  });

  test('lists a change with its files, line counts and errors, and offers undo on the latest one only', async () => {
    const { find, controller, studio } = await mount({
      status: { canUndo: true, undoLabel: 'Raise points', undoActivityId: 'new' },
    });
    controller.applyActivity(activity({ id: 'old', startedAt: NOW - 90_000 }));
    controller.applyActivity(activity({ id: 'new', editStats: [{ path: 'App.swift', added: 3, removed: 1 }] }));
    controller.applyActivity(activity({ id: 'bad', label: 'Add combo', status: 'failed', startedAt: NOW, diagnostics: [DIAGNOSTIC] }));
    const rows = find('studio-activity-list').children;
    expect(rows.map((row) => row.getAttribute('data-status'))).toEqual(['failed', 'done', 'done']);
    expect(rows[1]?.findAll((node) => node.className === 'studio-lines-added')[0]?.textContent).toBe('+3');
    expect(rows.map((row) => row.findAll((node) => node.id === 'studio-activity-undo').length)).toEqual([0, 1, 0]);
    find('studio-activity-undo').click();
    await until(controller, (state) => state.busy === null);
    expect(studio.sent('undo')).toHaveLength(1);

    // Both changes have the same label; once the newer one is undone, only the older one can be.
    controller.applyLiveState({ canUndo: true, undoLabel: 'Raise points', undoActivityId: 'old' });
    const after = find('studio-activity-list').children;
    expect(after.map((row) => row.findAll((node) => node.id === 'studio-activity-undo').length)).toEqual([0, 0, 1]);
  });

  test('a build error opens the file at its line', async () => {
    const { find, controller } = await mount();
    controller.applyActivity(activity({ id: 'bad', status: 'failed', diagnostics: [DIAGNOSTIC] }));
    const link = find('studio-activity-bad-0');
    expect(link.textContent).toContain('App.swift:2:5');
    link.click();
    await until(controller, (state) => state.jump !== null);
    expect(find('studio-pane-code').hidden).toBe(false);
    // Line 2 of the file is "let b = 2", and the error is at its fifth character.
    expect(find('studio-code-editor').selection).toEqual([14, 19]);
  });

  test('Escape closes one thing at a time and arrow keys move between tabs without reaching the app', async () => {
    const { doc, find, press, controller } = await mount();
    find('studio-tab-games').click();
    find('studio-game-load-neon').click();
    expect(doc.activeElement?.id).toBe('studio-game-cancel');
    find('studio-btn-qr').click();
    press(doc, 'Escape');
    expect(controller.getState()).toMatchObject({ confirmTemplateId: null, qrOpen: true });
    press(doc, 'Escape');
    expect(find('studio-qr-popover').hidden).toBe(true);
    expect(doc.activeElement?.id).toBe('studio-btn-qr');

    const tabs = find('studio-tab-games').parent;
    if (!tabs) throw new Error('no tab list');
    expect(press(tabs, 'ArrowRight')).toBe(true);
    expect(controller.getState().activeTab).toBe('activity');
    expect(doc.activeElement?.id).toBe('studio-tab-activity');
  });

  test('full screen returns the focus to the button that opened it', async () => {
    const { doc, find, press } = await mount();
    find('studio-btn-full-screen').click();
    expect(doc.body.classList.contains('take-over-mode')).toBe(true);
    expect(doc.activeElement?.id).toBe('btn-exit-take-over');
    press(doc, 'Escape');
    expect(doc.body.classList.contains('take-over-mode')).toBe(false);
    expect(doc.activeElement?.id).toBe('studio-btn-full-screen');
  });

  test('shows a QR code only when a phone can reach the address', async () => {
    const local = await mount();
    local.controller.setQrOpen(true);
    expect(local.doc.getElementById('studio-qr-img')).toBeNull();
    expect(local.find('studio-lan-command-text').textContent).toContain(shellQuote(PROJECT_DIR));
    expect(local.find('studio-lan-command-text').textContent).toContain(`--port ${new URL(STUDIO_URL).port}`);

    const lanUrlWithKey = 'http://192.168.1.4:4173/?key=abc';
    const lan = await mount({ status: { lanUrl: 'http://192.168.1.4:4173', lanUrlWithKey } });
    lan.controller.setQrOpen(true);
    expect(lan.find('studio-qr-img')).toBeDefined();
    expect(lan.find('studio-qr-url-text').textContent).toBe(lanUrlWithKey);

    lan.studio.reply('tunnel/start', { ok: true, active: true, provider: 'cloudflared', publicUrl: 'https://x.trycloudflare.com' });
    lan.find('studio-btn-tunnel-toggle').click();
    await until(lan.controller, (state) => state.tunnel.active);
    expect(lan.find('studio-qr-url-text').textContent).toBe('https://x.trycloudflare.com');
  });

  test('a page without a Studio server says so instead of showing empty tabs', async () => {
    const { find, controller, studio } = await mount();
    expect(find('studio-offline').hidden).toBe(true);
    studio.online = false;
    await controller.refreshStatus();
    expect(find('studio-offline').hidden).toBe(false);
    expect(find('studio-build-status').getAttribute('data-status')).toBe('error');

    const fresh = createStudio();
    fresh.online = false;
    const dashboard = await mount({}, { fetchImpl: fresh.fetchImpl });
    expect(dashboard.find('studio-offline').hidden).toBe(false);
    expect(dashboard.find('studio-pane-activity').hidden).toBe(true);
    expect(dashboard.find('studio-tab-activity').parent?.hidden).toBe(true);
  });

  test('the badge follows failed builds and crashes, not only good reloads', async () => {
    const { find, controller } = await mount();
    const tone = () => find('studio-build-status').getAttribute('data-status');
    controller.setPreview({ status: 'running', version: 1, error: null });
    expect(tone()).toBe('ok');
    controller.applyLiveState({ build: { status: 'building', version: 1, startedAt: NOW } });
    expect(tone()).toBe('busy');
    controller.applyLiveState({ build: { status: 'failed', version: 1, error: 'no', diagnostics: [] } });
    expect(tone()).toBe('error');
    controller.applyLiveState({ build: { status: 'ok', version: 2 } });
    controller.setPreview({ status: 'crashed', version: 2, error: 'unreachable' });
    expect(tone()).toBe('error');
  });

  test('names the agent only while it has control', async () => {
    const { find, controller, studio } = await mount();
    expect(find('studio-agent-control').hidden).toBe(true);
    controller.setControlOwner('ai', 'Tapping the app');
    expect(find('studio-agent-control').hidden).toBe(false);
    expect(find('studio-control-action').textContent).toBe('Tapping the app');
    find('studio-btn-take-control').click();
    expect(find('studio-agent-control').hidden).toBe(true);
    expect(find('studio-control-action').textContent).toBe('');
    await until(controller, () => studio.sent('control').length === 1);
    expect(studio.sent('control')).toEqual([{ owner: 'user' }]);
  });

  test('the device button says what it does and asks for that device', async () => {
    const switched: string[] = [];
    const { find, controller } = await mount({}, { onSwitchDevice: (device) => switched.push(device) });
    const onPhone = find('studio-btn-device').textContent;
    find('studio-btn-device').click();
    controller.setDevice('ipad-air');
    expect(find('studio-btn-device').textContent).not.toBe(onPhone);
    find('studio-btn-device').click();
    expect(switched).toEqual(['ipad-air', 'iphone-17-pro']);
  });
});

// ============================================================================
// index.html PWA & Mobile Studio Shell Invariants
// ============================================================================

describe('sw.js', () => {
  test('leaves addresses that carry the Studio key out of its cache', () => {
    const handlers = new Map<string, (event: any) => void>();
    const scope = {
      location: { origin: STUDIO_URL },
      addEventListener: (type: string, handler: (event: any) => void) => handlers.set(type, handler),
    };
    const source = fs.readFileSync(path.resolve(import.meta.dir, '../public/sw.js'), 'utf8');
    new Function('self', 'fetch', 'caches', source)(scope, () => Promise.resolve(new Response()), {});
    const handles = (address: string) => {
      let handled = false;
      handlers.get('fetch')?.({
        request: { method: 'GET', url: STUDIO_URL + address },
        respondWith: () => {
          handled = true;
        },
      });
      return handled;
    };
    expect(handles('/')).toBe(true);
    expect(handles('/?key=secret')).toBe(false);
  });
});

describe('index.html Studio shell wiring', () => {
  test('includes iOS PWA meta tags, the Studio panel, full-screen controls, and studioMode auto-open', () => {
    const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');

    // iOS PWA meta tags
    expect(html).toContain('viewport-fit=cover');
    expect(html).toContain('apple-mobile-web-app-capable');
    expect(html).toContain('apple-mobile-web-app-status-bar-style');

    // Required Studio & full-screen DOM IDs
    expect(html).toContain('id="btn-toggle-studio"');
    expect(html).toContain('id="ios-studio-panel"');
    expect(html).toContain('id="btn-take-over"');
    expect(html).toContain('id="btn-exit-take-over"');
    expect(html).toContain('id="studio-control-bar"');
    expect(html).toContain('id="studio-take-over-pill"');

    // Full-screen play mode CSS & mobile 44px touch targets
    expect(html).toContain('body.take-over-mode');
    expect(html).toContain('100dvh');
    expect(html).toContain('min-height: 44px');

    // Auto-open when /api/run-config returns studioMode: true
    expect(html).toContain('mountIosStudioPanel');
    expect(html).toContain('cfg.studioMode');

    // PWA manifest & Service Worker registration
    expect(html).toContain('<link rel="manifest" href="manifest.webmanifest"');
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
