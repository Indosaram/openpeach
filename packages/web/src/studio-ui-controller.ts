/**
 * @openpeach/web — Studio panel state and its client for `/api/studio/*`.
 *
 * Coding agents change the project through the MCP server or the CLI; this controller shows what
 * they did, and lets a person edit a file, apply a quick mod, load a game or undo. The DOM lives in
 * `studio-ui-panel.ts`.
 */

import type { LivePreviewState } from './live-preview.ts';

export type StudioTab = 'activity' | 'code' | 'games';
export type StudioActivitySource = 'mcp' | 'cli' | 'studio' | 'external';
/** `full` can read and change the project, `play` can only run the app. */
export type StudioConnection = 'connecting' | 'full' | 'play' | 'offline';

export interface StudioDiagnostic {
  file: string;
  line: number;
  column: number;
  message: string;
}

export interface StudioBuild {
  status: 'ok' | 'building' | 'failed';
  version: number;
  error?: string;
  diagnostics?: StudioDiagnostic[];
  startedAt?: number;
}

export interface StudioEditStat {
  path: string;
  added: number;
  removed: number;
}

export interface StudioActivity {
  id: string;
  source: StudioActivitySource;
  label: string;
  status: 'building' | 'done' | 'failed';
  files: string[];
  editStats?: StudioEditStat[];
  error?: string;
  diagnostics?: StudioDiagnostic[];
  startedAt: number;
  durationMs?: number;
}

export interface StudioQuickMod {
  id: string;
  label: string;
  description: string;
}

export interface StudioGameTemplate {
  id: string;
  name: string;
  tagline: string;
}

export interface StudioTunnelStatus {
  active: boolean;
  provider: string | null;
  publicUrl: string | null;
  error?: string;
  installHint?: string;
}

/** The fields that change with every build; `studio_state` and `/api/studio/status` both carry them. */
export interface StudioLiveState {
  build?: StudioBuild;
  appName?: string;
  canUndo?: boolean;
  undoDepth?: number;
  undoLabel?: string | null;
  /** The activity the next undo takes back. */
  undoActivityId?: string | null;
}

export interface StudioStatus extends StudioLiveState {
  ok: boolean;
  studioMode: boolean;
  access: 'full' | 'play';
  projectDir?: string;
  /** The words that start this same OpenPeach from a shell. */
  cliCommand?: string[];
  url?: string;
  lanUrl?: string | null;
  lanUrlWithKey?: string | null;
  tunnel?: StudioTunnelStatus;
  files?: string[];
  quickMods?: StudioQuickMod[];
  templates?: StudioGameTemplate[];
  activities?: StudioActivity[];
}

/** One file in the editor. `text` is the draft; `saved` and `hash` are the version it started from. */
export interface StudioDocument {
  text: string;
  saved: string;
  hash: string;
  /** What is on disk now, when somebody else changed the file under an unsaved draft. */
  outside: { content: string; hash: string } | null;
}

export interface StudioProblem {
  message: string;
  diagnostics: StudioDiagnostic[];
}

export interface StudioUiState {
  open: boolean;
  studioMode: boolean;
  takeOverMode: boolean;
  activeTab: StudioTab;
  qrOpen: boolean;
  connection: StudioConnection;
  projectDir: string | null;
  cliCommand: string[];
  url: string | null;
  lanUrl: string | null;
  lanUrlWithKey: string | null;
  tunnel: StudioTunnelStatus;
  tunnelBusy: boolean;
  appName: string;
  device: string;
  controlOwner: 'user' | 'ai';
  controlAction: string | null;
  build: StudioBuild | null;
  preview: LivePreviewState | null;
  files: string[];
  selectedFile: string | null;
  documents: Readonly<Record<string, StudioDocument>>;
  /** Where the editor should put the cursor; a new object for every request. */
  jump: { path: string; line: number; column: number } | null;
  canUndo: boolean;
  undoLabel: string | null;
  undoActivityId: string | null;
  quickMods: StudioQuickMod[];
  templates: StudioGameTemplate[];
  /** The game waiting for a confirmation to replace the project. */
  confirmTemplateId: string | null;
  /** Newest first. */
  activities: StudioActivity[];
  lastAgentRequestAt: number | null;
  /** What this page asked the server to do and is waiting for. */
  busy: string | null;
  /** Why the last action of this page did not work, unless the build is the reason. */
  notice: string | null;
  /** The build errors of the last change this page made; the server has put the source back. */
  problem: StudioProblem | null;
}

export type StudioUiListener = (state: StudioUiState) => void;

export type StudioFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface StudioUiControllerOptions {
  fetchImpl?: StudioFetchLike;
  now?: () => number;
}

/** The server keeps this many activities; the page keeps the same number. */
const MAX_ACTIVITIES = 50;
const STUDIO_KEY_STORAGE = 'openpeach.studio.key';
const STUDIO_KEY_HEADER = 'X-OpenPeach-Studio-Key';
const NO_TUNNEL: StudioTunnelStatus = { active: false, provider: null, publicUrl: null };

type StudioReply<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; error: string; diagnostics: StudioDiagnostic[]; data: Partial<T> };

/** The parts of `window` that hold the Studio key. */
export interface StudioKeyPage {
  location: { href: string };
  history: { state: unknown; replaceState(data: unknown, unused: string, url: string): void };
  sessionStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
}

export interface StudioAccess {
  fetch: StudioFetchLike;
  /** Adds the key to a WebSocket path; browsers cannot send headers with a WebSocket. */
  socketPath(path: string): string;
}

/**
 * Takes the per-run key out of the page's address, so it is not left in the history or in a shared
 * link, and keeps it for this tab.
 */
export function openStudioAccess(page: StudioKeyPage, fetchImpl: StudioFetchLike = (input, init) => fetch(input, init)): StudioAccess {
  const url = new URL(page.location.href);
  let key = url.searchParams.get('key');
  if (key !== null) {
    url.searchParams.delete('key');
    page.history.replaceState(page.history.state, '', url.href);
  }
  try {
    if (key) page.sessionStorage.setItem(STUDIO_KEY_STORAGE, key);
    else key = page.sessionStorage.getItem(STUDIO_KEY_STORAGE);
  } catch {
    // Without session storage the key lasts until the next page load.
  }
  if (!key) return { fetch: fetchImpl, socketPath: (path) => path };
  const secret = key;
  return {
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set(STUDIO_KEY_HEADER, secret);
      return fetchImpl(input, { ...init, headers });
    },
    socketPath: (path) => `${path}${path.includes('?') ? '&' : '?'}key=${encodeURIComponent(secret)}`,
  };
}

export function isAgentSource(source: StudioActivitySource): boolean {
  return source === 'mcp' || source === 'cli';
}

export function isBusy(state: StudioUiState): boolean {
  return state.busy !== null || state.build?.status === 'building';
}

export function isDirty(doc: StudioDocument | undefined): boolean {
  return doc !== undefined && doc.text !== doc.saved;
}

export function dirtyFiles(state: StudioUiState): string[] {
  return Object.keys(state.documents).filter((path) => isDirty(state.documents[path]));
}

/** The build errors to show: those of this page's last change, else those of the project itself. */
export function currentProblem(state: StudioUiState): StudioProblem | null {
  if (state.problem) return state.problem;
  if (state.build?.status !== 'failed') return null;
  return { message: state.build.error ?? 'The build failed.', diagnostics: state.build.diagnostics ?? [] };
}

/** Swift files first, because `Package.swift`-less projects also list plists and JSON. */
export function sortStudioFiles(files: readonly string[]): string[] {
  const rank = (file: string) => (file.endsWith('.swift') ? 0 : 1);
  return [...files].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function mergeDocument(doc: StudioDocument | undefined, content: string, hash: string): StudioDocument {
  if (!doc || !isDirty(doc) || doc.text === content) return { text: content, saved: content, hash, outside: null };
  if (doc.saved === content) return { ...doc, hash, outside: null };
  return { ...doc, outside: { content, hash } };
}

export class StudioUiController {
  private readonly fetchImpl: StudioFetchLike;
  private readonly now: () => number;
  private readonly listeners = new Set<StudioUiListener>();
  private state: StudioUiState = {
    open: false,
    studioMode: false,
    takeOverMode: false,
    activeTab: 'activity',
    qrOpen: false,
    connection: 'connecting',
    projectDir: null,
    cliCommand: ['bunx', '@openpeach/cli'],
    url: null,
    lanUrl: null,
    lanUrlWithKey: null,
    tunnel: NO_TUNNEL,
    tunnelBusy: false,
    appName: 'Studio',
    device: 'iphone-17-pro',
    controlOwner: 'user',
    controlAction: null,
    build: null,
    preview: null,
    files: [],
    selectedFile: null,
    documents: {},
    jump: null,
    canUndo: false,
    undoLabel: null,
    undoActivityId: null,
    quickMods: [],
    templates: [],
    confirmTemplateId: null,
    activities: [],
    lastAgentRequestAt: null,
    busy: null,
    notice: null,
    problem: null,
  };

  constructor(options: StudioUiControllerOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? (() => Date.now());
  }

  getState(): StudioUiState {
    return this.state;
  }

  subscribe(listener: StudioUiListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(patch: Partial<StudioUiState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  // --- Panel -----------------------------------------------------------------

  setStudioMode(studioMode: boolean): void {
    this.setState({ studioMode });
  }

  setOpen(open: boolean): void {
    this.setState(open ? { open } : { open, qrOpen: false, confirmTemplateId: null });
  }

  setTakeOverMode(takeOverMode: boolean): void {
    this.setState({ takeOverMode });
  }

  setActiveTab(activeTab: StudioTab): void {
    this.setState({ activeTab, confirmTemplateId: null });
    const { selectedFile, documents } = this.state;
    if (activeTab === 'code' && selectedFile && !documents[selectedFile]) void this.syncFile(selectedFile);
  }

  setQrOpen(qrOpen: boolean): void {
    this.setState({ qrOpen });
  }

  dismissNotice(): void {
    this.setState({ notice: null });
  }

  setDevice(device: string): void {
    if (device !== this.state.device) this.setState({ device });
  }

  /** The device the switch button leads to. */
  otherDevice(): string {
    return this.state.device.includes('ipad') ? 'iphone-17-pro' : 'ipad-air';
  }

  setPreview(preview: LivePreviewState): void {
    this.setState({ preview });
  }

  // --- Events from the server --------------------------------------------------

  /** `studio_state`, and the same fields of a status reply. */
  applyLiveState(live: StudioLiveState): void {
    this.setState({
      build: live.build ?? this.state.build,
      appName: live.appName || this.state.appName,
      canUndo: live.canUndo ?? this.state.canUndo,
      undoLabel: live.undoLabel === undefined ? this.state.undoLabel : live.undoLabel,
      undoActivityId: live.undoActivityId === undefined ? this.state.undoActivityId : live.undoActivityId,
    });
  }

  /** `studio_activity`: a change started building, or ended. */
  applyActivity(activity: StudioActivity): void {
    const others = this.state.activities.filter((known) => known.id !== activity.id);
    this.setState({
      activities: [activity, ...others].sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_ACTIVITIES),
    });
    if (isAgentSource(activity.source)) this.noteAgentRequest(activity.startedAt);
    if (activity.status === 'building') return;
    void this.refreshFiles();
    for (const file of activity.files) {
      if (this.state.documents[file]) void this.syncFile(file);
    }
  }

  setControlOwner(owner: 'user' | 'ai', action: string | null = null): void {
    this.setState({ controlOwner: owner, controlAction: owner === 'ai' ? action : null });
    if (owner === 'ai') this.noteAgentRequest(this.now());
  }

  private noteAgentRequest(at: number): void {
    this.setState({ lastAgentRequestAt: Math.max(at, this.state.lastAgentRequestAt ?? 0) });
  }

  // --- Requests ----------------------------------------------------------------

  private async call<T>(path: string, body?: object, method = body ? 'POST' : 'GET'): Promise<StudioReply<T>> {
    let resp: Response;
    try {
      resp = await this.fetchImpl(
        `/api/studio/${path}`,
        body
          ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
          : { method, cache: 'no-store' }
      );
    } catch {
      const error = 'Studio did not answer. Check that it is still running.';
      return { ok: false, code: 'unreachable', error, diagnostics: [], data: {} };
    }
    try {
      const data = (await resp.json()) as T & { ok: boolean; code?: string; error?: string; diagnostics?: StudioDiagnostic[] };
      if (resp.ok && data.ok) return { ok: true, data };
      const { code = 'failed', error = `Studio answered with HTTP ${resp.status}.`, diagnostics = [] } = data;
      return { ok: false, code, error, diagnostics, data };
    } catch {
      const error = `This server has no Studio (HTTP ${resp.status}).`;
      return { ok: false, code: 'not_studio', error, diagnostics: [], data: {} };
    }
  }

  async refreshStatus(): Promise<boolean> {
    const reply = await this.call<StudioStatus>('status');
    if (!reply.ok) {
      this.setState({ connection: 'offline' });
      return false;
    }
    const status = reply.data;
    this.applyLiveState(status);
    if (status.access === 'play') {
      this.setState({ studioMode: true, connection: 'play', open: false });
      return true;
    }
    const files = sortStudioFiles(status.files ?? []);
    const activities = [...(status.activities ?? [])].sort((a, b) => b.startedAt - a.startedAt);
    this.setState({
      studioMode: status.studioMode,
      connection: 'full',
      projectDir: status.projectDir ?? null,
      cliCommand: status.cliCommand ?? this.state.cliCommand,
      url: status.url ?? null,
      lanUrl: status.lanUrl ?? null,
      lanUrlWithKey: status.lanUrlWithKey ?? null,
      tunnel: status.tunnel ?? NO_TUNNEL,
      quickMods: status.quickMods ?? [],
      templates: status.templates ?? [],
      activities,
      ...this.withFiles(files),
    });
    const lastRequest = activities.find((activity) => isAgentSource(activity.source));
    if (lastRequest) this.noteAgentRequest(lastRequest.startedAt);
    await this.syncOpenFiles(files);
    return true;
  }

  private async refreshFiles(): Promise<void> {
    const reply = await this.call<{ files: string[] }>('files');
    if (!reply.ok) return;
    this.setState(this.withFiles(sortStudioFiles(reply.data.files)));
  }

  /** The file list, with the selection kept where the file still exists. */
  private withFiles(files: string[]): Pick<StudioUiState, 'files' | 'selectedFile' | 'documents'> {
    const { selectedFile, documents } = this.state;
    const kept = Object.entries(documents).filter(([path, doc]) => files.includes(path) || isDirty(doc));
    const stillThere = selectedFile !== null && (files.includes(selectedFile) || isDirty(documents[selectedFile]));
    return {
      files,
      selectedFile: stillThere ? selectedFile : (files[0] ?? null),
      documents: Object.fromEntries(kept),
    };
  }

  private async syncOpenFiles(files: readonly string[]): Promise<void> {
    const { activeTab, selectedFile, documents } = this.state;
    const open = new Set(Object.keys(documents).filter((path) => files.includes(path)));
    if (activeTab === 'code' && selectedFile) open.add(selectedFile);
    await Promise.all([...open].map((path) => this.syncFile(path)));
  }

  // --- Files -------------------------------------------------------------------

  async selectFile(path: string): Promise<void> {
    this.setState({ selectedFile: path, jump: null });
    await this.syncFile(path);
  }

  async openDiagnostic(diagnostic: StudioDiagnostic): Promise<void> {
    this.setState({ activeTab: 'code', selectedFile: diagnostic.file, confirmTemplateId: null });
    await this.syncFile(diagnostic.file);
    if (this.state.selectedFile !== diagnostic.file) return;
    this.setState({ jump: { path: diagnostic.file, line: diagnostic.line, column: diagnostic.column } });
  }

  /** Reads a file again and merges it with the draft; an unsaved draft is never replaced. */
  private async syncFile(path: string): Promise<void> {
    const reply = await this.call<{ content: string; hash: string }>(`file?path=${encodeURIComponent(path)}`);
    if (!reply.ok) {
      if (this.state.selectedFile === path) this.setState({ notice: `Could not open ${path}: ${reply.error}` });
      return;
    }
    this.setDocument(path, mergeDocument(this.state.documents[path], reply.data.content, reply.data.hash));
  }

  private setDocument(path: string, doc: StudioDocument): void {
    this.setState({ documents: { ...this.state.documents, [path]: doc } });
  }

  setFileText(text: string): void {
    const { selectedFile, documents } = this.state;
    const doc = selectedFile ? documents[selectedFile] : undefined;
    if (selectedFile && doc) this.setDocument(selectedFile, { ...doc, text });
  }

  /** Answers an outside change: take the version on disk, or keep the draft and save over it. */
  resolveOutsideChange(choice: 'reload' | 'keep'): void {
    const { selectedFile, documents } = this.state;
    const doc = selectedFile ? documents[selectedFile] : undefined;
    if (!selectedFile || !doc?.outside) return;
    const { content, hash } = doc.outside;
    this.setDocument(selectedFile, {
      text: choice === 'reload' ? content : doc.text,
      saved: content,
      hash,
      outside: null,
    });
  }

  async saveFile(): Promise<boolean> {
    const { selectedFile: path, documents } = this.state;
    const doc = path ? documents[path] : undefined;
    if (!path || !doc || doc.outside) return false;
    const { text, hash } = doc;
    const saved = await this.change(`Saving ${path}`, 'file', { path, content: text, baseHash: hash }, 'PUT');
    if (saved) {
      const latest = this.state.documents[path];
      if (latest) this.setDocument(path, { ...latest, saved: text });
    }
    // Also after a failure: "stale" means the disk has a version to show, and a failed build may
    // have put back a file that somebody changed in the meantime.
    await this.syncFile(path);
    if (this.state.documents[path]?.outside) this.setState({ notice: null });
    return saved;
  }

  // --- Changes to the project ----------------------------------------------------

  private async change(busy: string, path: string, body: object, method = 'POST'): Promise<boolean> {
    if (isBusy(this.state)) return false;
    this.setState({ busy, notice: null, problem: null });
    const reply = await this.call<StudioLiveState>(path, body, method);
    this.setState({ busy: null });
    const { canUndo, undoLabel, undoActivityId } = reply.data;
    this.applyLiveState({ canUndo, undoLabel, undoActivityId });
    if (reply.ok) return true;
    if (reply.code === 'build_failed') {
      this.setState({ problem: { message: reply.error, diagnostics: reply.diagnostics } });
    } else {
      this.setState({ notice: reply.error });
    }
    if (reply.code === 'unreachable') this.setState({ connection: 'offline' });
    return false;
  }

  async applyQuickMod(modId: string): Promise<boolean> {
    const label = this.state.quickMods.find((mod) => mod.id === modId)?.label ?? modId;
    const done = await this.change(`Applying ${label}`, 'quick-mod', { modId });
    if (done) await this.refreshStatus();
    return done;
  }

  async undo(): Promise<boolean> {
    if (!this.state.canUndo) return false;
    const done = await this.change(`Undoing ${this.state.undoLabel ?? 'the last change'}`, 'undo', {});
    if (done) await this.refreshStatus();
    return done;
  }

  /** Loading a game replaces the project's Swift files, so the first call only asks. */
  requestGame(templateId: string | null): void {
    this.setState({ confirmTemplateId: templateId });
  }

  async loadGame(): Promise<boolean> {
    const templateId = this.state.confirmTemplateId;
    if (templateId === null) return false;
    const name = this.state.templates.find((template) => template.id === templateId)?.name ?? templateId;
    this.setState({ confirmTemplateId: null });
    const done = await this.change(`Loading ${name}`, 'new-game', { templateId });
    if (done) {
      this.setState({ documents: {}, selectedFile: null });
      await this.refreshStatus();
    }
    return done;
  }

  // --- Sharing -----------------------------------------------------------------

  async takeControl(): Promise<void> {
    this.setControlOwner('user');
    const reply = await this.call('control', { owner: 'user' });
    if (!reply.ok) this.setState({ notice: reply.error });
  }

  async toggleTunnel(): Promise<void> {
    if (this.state.tunnelBusy) return;
    this.setState({ tunnelBusy: true });
    const reply = await this.call<StudioTunnelStatus>(this.state.tunnel.active ? 'tunnel/stop' : 'tunnel/start', {});
    this.setState({
      tunnelBusy: false,
      tunnel: {
        active: reply.data.active ?? false,
        provider: reply.data.provider ?? null,
        publicUrl: reply.data.publicUrl ?? null,
        error: reply.ok ? reply.data.error : reply.error,
        installHint: reply.data.installHint,
      },
    });
  }

  /** The QR code as an image address. It is fetched here because an `<img>` cannot send the key. */
  async loadQrCode(target: 'lan' | 'tunnel'): Promise<string | null> {
    try {
      const resp = await this.fetchImpl(`/api/studio/qr.svg?target=${target}`);
      return resp.ok ? `data:image/svg+xml,${encodeURIComponent(await resp.text())}` : null;
    } catch {
      return null;
    }
  }
}
