/**
 * @openpeach/web — "Develop iOS in iOS" Studio UI Controller & DOM Mounter
 *
 * Powers the mobile-first & desktop live SwiftUI / SwiftWasm Studio experience:
 *   - Chat tab with live AI chat-to-code, edited-file chips, auto-repair badges,
 *     and 1-tap zero-API-key Quick Mod chips
 *   - Code tab with confined Swift file switcher, monospace editor, and live Save & Rebuild
 *   - Games tab with built-in playable game template switcher (Powderline, Neon Dodge, Flappy Peach)
 *   - Undo button backed by server atomic snapshot stack
 *   - AI Provider Settings persisted strictly in browser localStorage (never logged) + LAN URL copy
 *   - "Take Over" fullscreen play mode with floating Edit in Chat / Undo / Reset pill
 *
 * Security & DOM Contract:
 *   - All untrusted strings (AI replies, file names, compiler errors, LAN URLs) render
 *     strictly via `document.createElement` + `textContent` (NEVER `innerHTML`).
 *   - API keys are stored only in `localStorage` under `STUDIO_PROVIDER_STORAGE_KEY`
 *     and never written to console logs or DOM text.
 */

export const STUDIO_PROVIDER_STORAGE_KEY = 'openpeach.studio.providerConfig.v1';

export type StudioLlmProviderKind = 'auto' | 'openai' | 'anthropic' | 'gemini';
export type StudioTab = 'chat' | 'code' | 'games';
export type StudioBuildStatus = 'live' | 'compiling' | 'reloaded' | 'error';

export interface StudioQuickMod {
  id: string;
  label: string;
  description: string;
  badge: string;
}

export interface StudioGameTemplateSummary {
  id: string;
  name: string;
  tagline: string;
  files?: string[];
}

export interface StudioProviderConfig {
  provider: StudioLlmProviderKind;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface StudioChatApiProviderConfig {
  provider?: 'auto' | 'openai' | 'anthropic' | 'gemini';
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

export interface StudioChatApiMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface StudioAgentStep {
  step: number;
  tool: string;
  summary: string;
  ok: boolean;
  durationMs?: number;
}

export interface StudioEditStat {
  path: string;
  added: number;
  removed: number;
}

export interface StudioChatEntry {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  edits?: string[];
  editStats?: StudioEditStat[];
  durationMs?: number;
  repaired?: boolean;
  repairAttempts?: number;
  rolledBack?: boolean;
  agentSteps?: StudioAgentStep[];
  mode?: 'chat' | 'no-api-key' | 'compile-error' | 'quick-mod' | 'undo' | 'new-game' | 'code-save';
  error?: string;
  provider?: string;
  timestampMs: number;
}

export type StudioChatMessage = StudioChatEntry;

export interface StudioTunnelStatus {
  active: boolean;
  provider: string | null;
  publicUrl: string | null;
  availableProviders: string[];
  error?: string;
  installHint?: string;
}

export interface StudioStatusResponse {
  ok: boolean;
  studioMode?: boolean;
  projectDir?: string;
  appName?: string;
  device?: string;
  lanUrl?: string | null;
  files?: string[];
  canUndo?: boolean;
  undoDepth?: number;
  quickMods?: StudioQuickMod[];
  templates?: StudioGameTemplateSummary[];
  llmConfigured?: boolean;
  tunnel?: StudioTunnelStatus;
  error?: string;
}

export interface StudioUiState {
  open: boolean;
  studioMode: boolean;
  takeOverMode: boolean;
  activeTab: StudioTab;
  settingsOpen: boolean;
  qrOpen: boolean;
  appName: string;
  device: string;
  lanUrl: string | null;
  controlOwner: 'user' | 'ai';
  controlAction: string | null;
  tunnel: StudioTunnelStatus;
  tunnelBusy: boolean;
  buildStatus: StudioBuildStatus;
  buildStatusLabel: string;
  llmConfigured: boolean;
  files: string[];
  selectedFile: string | null;
  fileContent: string;
  fileDirty: boolean;
  loadingFile: boolean;
  savingFile: boolean;
  canUndo: boolean;
  undoDepth: number;
  quickMods: StudioQuickMod[];
  templates: StudioGameTemplateSummary[];
  messages: StudioChatEntry[];
  busy: boolean;
  busyLabel: string | null;
  error: string | null;
  providerConfig: StudioProviderConfig;
}

export type StudioUiListener = (state: StudioUiState) => void;

export type StudioFetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface StudioStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface StudioClipboardLike {
  writeText(text: string): Promise<void>;
}

export interface StudioUiControllerOptions {
  apiBaseUrl?: string;
  fetchImpl?: StudioFetchLike;
  storage?: StudioStorageLike | null;
  now?: () => number;
  initialOpen?: boolean;
  initialStudioMode?: boolean;
}

export const DEFAULT_STUDIO_QUICK_MODS: readonly StudioQuickMod[] = [
  {
    id: 'backflip-1000',
    label: '+1000 Backflip',
    description: 'Boosts backflip trick points to 1000 and updates callout',
    badge: '+1000',
  },
  {
    id: 'moon-gravity',
    label: 'Moon Gravity',
    description: 'Lowers gravity multiplier for huge floaty air jumps',
    badge: '0.38x G',
  },
  {
    id: 'aurora-night',
    label: 'Aurora Night',
    description: 'Switches sky palette to deep midnight aurora theme',
    badge: 'NIGHT',
  },
  {
    id: 'turbo-speed',
    label: 'Turbo Speed',
    description: 'Increases downhill carving speed for rapid arcade action',
    badge: '1.6x',
  },
  {
    id: 'spin-360',
    label: '360 Spin',
    description: 'Boosts 360 Spin trick score to 750 points',
    badge: '+750',
  },
];

export const DEFAULT_PROVIDER_CONFIG: StudioProviderConfig = {
  provider: 'auto',
  baseUrl: '',
  model: '',
  apiKey: '',
};

const VALID_PROVIDERS = new Set<StudioLlmProviderKind>(['auto', 'openai', 'anthropic', 'gemini']);

export function normalizeProviderConfig(raw: unknown): StudioProviderConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PROVIDER_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const providerRaw = typeof obj.provider === 'string' ? obj.provider.trim().toLowerCase() : 'auto';
  const provider: StudioLlmProviderKind = VALID_PROVIDERS.has(providerRaw as StudioLlmProviderKind)
    ? (providerRaw as StudioLlmProviderKind)
    : 'auto';
  return {
    provider,
    baseUrl: typeof obj.baseUrl === 'string' ? obj.baseUrl.trim() : '',
    model: typeof obj.model === 'string' ? obj.model.trim() : '',
    apiKey: typeof obj.apiKey === 'string' ? obj.apiKey.trim() : '',
  };
}

export function loadStoredProviderConfig(storage?: StudioStorageLike | null): StudioProviderConfig {
  if (!storage) return { ...DEFAULT_PROVIDER_CONFIG };
  try {
    const raw = storage.getItem(STUDIO_PROVIDER_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PROVIDER_CONFIG };
    return normalizeProviderConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PROVIDER_CONFIG };
  }
}

export function saveStoredProviderConfig(
  config: StudioProviderConfig,
  storage?: StudioStorageLike | null
): void {
  if (!storage) return;
  try {
    const normalized = normalizeProviderConfig(config);
    storage.setItem(STUDIO_PROVIDER_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore quota or private browsing storage failures
  }
}

export function buildApiProviderConfig(
  config: StudioProviderConfig
): StudioChatApiProviderConfig | undefined {
  const normalized = normalizeProviderConfig(config);
  const hasExplicit =
    normalized.provider !== 'auto' ||
    normalized.apiKey.length > 0 ||
    normalized.baseUrl.length > 0 ||
    normalized.model.length > 0;
  if (!hasExplicit) return undefined;

  const out: StudioChatApiProviderConfig = {
    provider: normalized.provider,
  };
  if (normalized.apiKey) out.apiKey = normalized.apiKey;
  if (normalized.baseUrl) out.baseUrl = normalized.baseUrl;
  if (normalized.model) out.model = normalized.model;
  return out;
}

export function formatDurationSeconds(durationMs?: number): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return '';
  }
  const sec = Math.max(0.1, durationMs / 1000);
  return `${sec.toFixed(1)}s`;
}

export function formatEditChipText(edits: string[], durationMs?: number): string {
  if (!edits || edits.length === 0) return '';
  const primary = edits.length === 1 ? edits[0]! : `${edits[0]} +${edits.length - 1}`;
  const dur = formatDurationSeconds(durationMs);
  return dur ? `Edited ${primary} · Rebuilt in ${dur}` : `Edited ${primary}`;
}

function defaultStatusLabel(status: StudioBuildStatus): string {
  switch (status) {
    case 'compiling':
      return 'Compiling...';
    case 'reloaded':
      return 'Reloaded';
    case 'error':
      return 'Build Error';
    default:
      return 'Live';
  }
}

function resolveDefaultStorage(): StudioStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted storage environments
  }
  return null;
}

export class StudioUiController {
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: StudioFetchLike;
  private readonly storage: StudioStorageLike | null;
  private readonly now: () => number;
  private readonly listeners = new Set<StudioUiListener>();
  private nextMsgId = 1;
  private fileLoadSerial = 0;
  private state: StudioUiState;

  constructor(options: StudioUiControllerOptions = {}) {
    this.apiBaseUrl = (options.apiBaseUrl ?? '').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.storage = options.storage !== undefined ? options.storage : resolveDefaultStorage();
    this.now = options.now ?? (() => Date.now());
    const providerConfig = loadStoredProviderConfig(this.storage);

    this.state = {
      open: Boolean(options.initialOpen),
      studioMode: Boolean(options.initialStudioMode),
      takeOverMode: false,
      activeTab: 'chat',
      settingsOpen: false,
      qrOpen: false,
      appName: 'iOS Studio',
      device: 'iphone-17-pro',
      lanUrl: null,
      controlOwner: 'user',
      controlAction: null,
      tunnel: {
        active: false,
        provider: null,
        publicUrl: null,
        availableProviders: [],
      },
      tunnelBusy: false,
      buildStatus: 'live',
      buildStatusLabel: 'Live',
      llmConfigured: Boolean(providerConfig.apiKey),
      files: [],
      selectedFile: null,
      fileContent: '',
      fileDirty: false,
      loadingFile: false,
      savingFile: false,
      canUndo: false,
      undoDepth: 0,
      quickMods: [...DEFAULT_STUDIO_QUICK_MODS],
      templates: [],
      messages: [
        {
          id: 'studio-welcome',
          role: 'system',
          content: 'Describe a change and watch it run in the app.',
          timestampMs: this.now(),
        },
      ],
      busy: false,
      busyLabel: null,
      error: null,
      providerConfig,
    };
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
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private endpoint(pathname: string): string {
    return `${this.apiBaseUrl}${pathname}`;
  }

  private appendMessage(entry: Omit<StudioChatEntry, 'id' | 'timestampMs'>): StudioChatEntry {
    const msg: StudioChatEntry = {
      ...entry,
      id: `studio-msg-${this.nextMsgId++}`,
      timestampMs: this.now(),
    };
    this.setState({
      messages: [...this.state.messages, msg],
    });
    return msg;
  }

  setStudioMode(active: boolean): void {
    if (this.state.studioMode === active) return;
    this.setState({ studioMode: active });
  }

  setOpen(open: boolean): void {
    if (this.state.open === open) return;
    this.setState({ open });
  }

  toggleOpen(): void {
    this.setOpen(!this.state.open);
  }

  setTakeOverMode(active: boolean): void {
    if (this.state.takeOverMode === active) return;
    this.setState({ takeOverMode: active });
  }

  toggleTakeOverMode(): void {
    this.setTakeOverMode(!this.state.takeOverMode);
  }

  setSettingsOpen(open: boolean): void {
    if (this.state.settingsOpen === open) return;
    this.setState({ settingsOpen: open });
  }

  toggleSettingsOpen(): void {
    this.setSettingsOpen(!this.state.settingsOpen);
  }

  setQrOpen(open: boolean): void {
    if (this.state.qrOpen === open) return;
    this.setState({ qrOpen: open });
  }

  toggleQrOpen(): void {
    this.setQrOpen(!this.state.qrOpen);
  }

  setBuildStatus(status: StudioBuildStatus, label?: string): void {
    this.setState({
      buildStatus: status,
      buildStatusLabel: label ?? defaultStatusLabel(status),
    });
  }

  setActiveTab(tab: StudioTab): void {
    if (this.state.activeTab !== tab) {
      this.setState({ activeTab: tab, error: null });
    }
    if (tab === 'code') {
      if (this.state.files.length === 0) {
        void this.refreshFiles().then(() => {
          const next = this.state.selectedFile ?? this.state.files[0] ?? null;
          if (next) void this.loadFile(next);
        });
      } else if (!this.state.selectedFile) {
        void this.loadFile(this.state.files[0]!);
      } else if (!this.state.fileContent && !this.state.loadingFile) {
        void this.loadFile(this.state.selectedFile);
      }
    } else if (tab === 'games' && this.state.templates.length === 0) {
      void this.refreshTemplates();
    }
  }

  updateProviderConfig(partial: Partial<StudioProviderConfig>): StudioProviderConfig {
    const next = normalizeProviderConfig({
      ...this.state.providerConfig,
      ...partial,
    });
    saveStoredProviderConfig(next, this.storage);
    this.setState({
      providerConfig: next,
      llmConfigured: this.state.llmConfigured || Boolean(next.apiKey),
    });
    return next;
  }

  clearProviderConfig(): StudioProviderConfig {
    const next: StudioProviderConfig = { ...DEFAULT_PROVIDER_CONFIG };
    if (this.storage?.removeItem) {
      try {
        this.storage.removeItem(STUDIO_PROVIDER_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    } else {
      saveStoredProviderConfig(next, this.storage);
    }
    this.setState({ providerConfig: next });
    return next;
  }

  setFileContent(content: string): void {
    this.setState({
      fileContent: content,
      fileDirty: true,
    });
  }

  async refreshStatus(): Promise<StudioStatusResponse | null> {
    try {
      const resp = await this.fetchImpl(this.endpoint('/api/studio/status'));
      const data = (await resp.json()) as StudioStatusResponse;
      if (!resp.ok || !data.ok) {
        return null;
      }
      const files = Array.isArray(data.files) ? data.files : this.state.files;
      const selectedFile =
        this.state.selectedFile && files.includes(this.state.selectedFile)
          ? this.state.selectedFile
          : files[0] ?? null;

      this.setState({
        studioMode: data.studioMode !== undefined ? Boolean(data.studioMode) : true,
        appName: data.appName || this.state.appName,
        device: data.device || this.state.device,
        lanUrl: data.lanUrl ?? null,
        files,
        selectedFile,
        canUndo: Boolean(data.canUndo),
        undoDepth: typeof data.undoDepth === 'number' ? data.undoDepth : 0,
        quickMods:
          Array.isArray(data.quickMods) && data.quickMods.length > 0
            ? data.quickMods
            : this.state.quickMods,
        templates:
          Array.isArray(data.templates) && data.templates.length > 0
            ? data.templates
            : this.state.templates,
        llmConfigured: Boolean(data.llmConfigured) || Boolean(this.state.providerConfig.apiKey),
        tunnel: data.tunnel
          ? {
              active: Boolean(data.tunnel.active),
              provider: data.tunnel.provider ?? null,
              publicUrl: data.tunnel.publicUrl ?? null,
              availableProviders: Array.isArray(data.tunnel.availableProviders)
                ? data.tunnel.availableProviders
                : [],
              ...(data.tunnel.error ? { error: data.tunnel.error } : {}),
              ...(data.tunnel.installHint ? { installHint: data.tunnel.installHint } : {}),
            }
          : this.state.tunnel,
        error: null,
      });
      return data;
    } catch {
      return null;
    }
  }

  async refreshFiles(): Promise<string[]> {
    try {
      const resp = await this.fetchImpl(this.endpoint('/api/studio/files'));
      const data = (await resp.json()) as {
        ok?: boolean;
        files?: string[];
        canUndo?: boolean;
        undoDepth?: number;
      };
      if (!resp.ok || !data.ok || !Array.isArray(data.files)) {
        return this.state.files;
      }
      const selectedFile =
        this.state.selectedFile && data.files.includes(this.state.selectedFile)
          ? this.state.selectedFile
          : data.files[0] ?? null;
      this.setState({
        files: data.files,
        selectedFile,
        canUndo: data.canUndo !== undefined ? Boolean(data.canUndo) : this.state.canUndo,
        undoDepth: typeof data.undoDepth === 'number' ? data.undoDepth : this.state.undoDepth,
      });
      return data.files;
    } catch {
      return this.state.files;
    }
  }

  async refreshTemplates(): Promise<StudioGameTemplateSummary[]> {
    try {
      const resp = await this.fetchImpl(this.endpoint('/api/studio/templates'));
      const data = (await resp.json()) as {
        ok?: boolean;
        templates?: StudioGameTemplateSummary[];
      };
      if (!resp.ok || !data.ok || !Array.isArray(data.templates)) {
        return this.state.templates;
      }
      this.setState({ templates: data.templates });
      return data.templates;
    } catch {
      return this.state.templates;
    }
  }

  async loadFile(filePath: string): Promise<boolean> {
    if (!filePath) return false;
    const serial = ++this.fileLoadSerial;
    this.setState({
      selectedFile: filePath,
      loadingFile: true,
      error: null,
    });
    try {
      const resp = await this.fetchImpl(
        this.endpoint(`/api/studio/file?path=${encodeURIComponent(filePath)}`)
      );
      const data = (await resp.json()) as {
        ok?: boolean;
        path?: string;
        content?: string;
        error?: string;
      };
      if (serial !== this.fileLoadSerial) return false;
      if (!resp.ok || !data.ok || typeof data.content !== 'string') {
        this.setState({
          loadingFile: false,
          error: data.error || `Failed to load ${filePath}`,
        });
        return false;
      }
      this.setState({
        selectedFile: data.path || filePath,
        fileContent: data.content,
        fileDirty: false,
        loadingFile: false,
        error: null,
      });
      return true;
    } catch (err) {
      if (serial !== this.fileLoadSerial) return false;
      this.setState({
        loadingFile: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  async saveCurrentFile(): Promise<boolean> {
    const filePath = this.state.selectedFile;
    if (!filePath || this.state.savingFile || this.state.busy) return false;
    const startedAt = this.now();
    this.setState({
      savingFile: true,
      busy: true,
      busyLabel: `Compiling ${filePath}...`,
      buildStatus: 'compiling',
      buildStatusLabel: 'Compiling...',
      error: null,
    });
    try {
      const resp = await this.fetchImpl(this.endpoint('/api/studio/file'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: filePath,
          content: this.state.fileContent,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        path?: string;
        bytes?: number;
        canUndo?: boolean;
        undoDepth?: number;
        error?: string;
      };
      const durationMs = Math.max(1, this.now() - startedAt);
      if (!resp.ok || !data.ok) {
        const errMsg = data.error || `Compile failed for ${filePath}`;
        this.setState({
          savingFile: false,
          busy: false,
          busyLabel: null,
          buildStatus: 'error',
          buildStatusLabel: 'Build Error',
          canUndo: data.canUndo !== undefined ? Boolean(data.canUndo) : this.state.canUndo,
          undoDepth: typeof data.undoDepth === 'number' ? data.undoDepth : this.state.undoDepth,
          error: errMsg,
        });
        return false;
      }
      const savedPath = data.path || filePath;
      this.setState({
        savingFile: false,
        busy: false,
        busyLabel: null,
        fileDirty: false,
        buildStatus: 'reloaded',
        buildStatusLabel: 'Reloaded',
        canUndo: data.canUndo !== undefined ? Boolean(data.canUndo) : true,
        undoDepth: typeof data.undoDepth === 'number' ? data.undoDepth : this.state.undoDepth + 1,
        error: null,
      });
      this.appendMessage({
        role: 'system',
        content: `Saved ${savedPath} and reloaded live preview.`,
        edits: [savedPath],
        durationMs,
        mode: 'code-save',
      });
      return true;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.setState({
        savingFile: false,
        busy: false,
        busyLabel: null,
        buildStatus: 'error',
        buildStatusLabel: 'Build Error',
        error: errMsg,
      });
      return false;
    }
  }

  setControlOwner(owner: 'user' | 'ai', action: string | null = null): void {
    this.setState({
      controlOwner: owner,
      controlAction: owner === 'ai' ? (action ?? this.state.controlAction ?? 'Working on preview...') : null,
    });
  }

  async takeControl(): Promise<boolean> {
    this.setState({
      controlOwner: 'user',
      controlAction: null,
    });
    try {
      const resp = await this.fetchImpl(this.endpoint('/api/studio/control'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: 'user' }),
      });
      return resp.ok;
    } catch {
      return false;
    }
  }

  setDevice(deviceId: string): void {
    const clean = deviceId.trim();
    if (!clean || clean === this.state.device) return;
    this.setState({ device: clean });
  }

  toggleDevicePreset(): string {
    const next = this.state.device.toLowerCase().includes('ipad') ? 'iphone-17-pro' : 'ipad-air';
    this.setState({ device: next });
    return next;
  }

  async refreshTunnelStatus(): Promise<StudioTunnelStatus | null> {
    try {
      const resp = await this.fetchImpl(this.endpoint('/api/studio/tunnel/status'));
      const data = (await resp.json()) as Partial<StudioTunnelStatus> & { ok?: boolean };
      const tunnel: StudioTunnelStatus = {
        active: Boolean(data.active),
        provider: data.provider ?? null,
        publicUrl: data.publicUrl ?? null,
        availableProviders: Array.isArray(data.availableProviders) ? data.availableProviders : [],
        ...(data.error ? { error: data.error } : {}),
        ...(data.installHint ? { installHint: data.installHint } : {}),
      };
      this.setState({ tunnel });
      return tunnel;
    } catch {
      return null;
    }
  }

  async startTunnel(provider?: string): Promise<boolean> {
    if (this.state.tunnelBusy) return false;
    this.setState({ tunnelBusy: true });
    try {
      const resp = await this.fetchImpl(this.endpoint('/api/studio/tunnel/start'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(provider ? { provider } : {}),
      });
      const data = (await resp.json()) as Partial<StudioTunnelStatus> & { ok?: boolean };
      const tunnel: StudioTunnelStatus = {
        active: Boolean(data.active),
        provider: data.provider ?? null,
        publicUrl: data.publicUrl ?? null,
        availableProviders: Array.isArray(data.availableProviders) ? data.availableProviders : [],
        ...(data.error ? { error: data.error } : {}),
        ...(data.installHint ? { installHint: data.installHint } : {}),
      };
      this.setState({ tunnel, tunnelBusy: false });
      return Boolean(data.ok && tunnel.active);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.setState({
        tunnelBusy: false,
        tunnel: {
          ...this.state.tunnel,
          active: false,
          error: errMsg,
        },
      });
      return false;
    }
  }

  async stopTunnel(): Promise<boolean> {
    if (this.state.tunnelBusy) return false;
    this.setState({ tunnelBusy: true });
    try {
      const resp = await this.fetchImpl(this.endpoint('/api/studio/tunnel/stop'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await resp.json()) as Partial<StudioTunnelStatus> & { ok?: boolean };
      this.setState({
        tunnelBusy: false,
        tunnel: {
          active: false,
          provider: null,
          publicUrl: null,
          availableProviders: Array.isArray(data.availableProviders)
            ? data.availableProviders
            : this.state.tunnel.availableProviders,
        },
      });
      return true;
    } catch {
      this.setState({ tunnelBusy: false });
      return false;
    }
  }

  private updateMessageById(id: string, updater: (entry: StudioChatEntry) => StudioChatEntry): void {
    const nextMessages = this.state.messages.map((m) => (m.id === id ? updater(m) : m));
    this.setState({ messages: nextMessages });
  }

  async sendChat(rawMessage: string): Promise<boolean> {
    const message = rawMessage.trim();
    if (!message || this.state.busy) return false;

    const history: StudioChatApiMessage[] = this.state.messages
      .filter((m): m is StudioChatEntry & { role: 'user' | 'assistant' } => m.role === 'user' || m.role === 'assistant')
      .slice(-12)
      .map((m) => ({ role: m.role, content: m.content }));

    this.appendMessage({
      role: 'user',
      content: message,
    });

    const startedAt = this.now();
    this.setState({
      busy: true,
      busyLabel: 'Thinking & building...',
      buildStatus: 'compiling',
      buildStatusLabel: 'Compiling...',
      error: null,
    });

    const providerConfig = buildApiProviderConfig(this.state.providerConfig);
    const payload: {
      message: string;
      history: StudioChatApiMessage[];
      providerConfig?: StudioChatApiProviderConfig;
    } = {
      message,
      history,
    };
    if (providerConfig) {
      payload.providerConfig = providerConfig;
    }

    type ChatApiPayload = {
      ok?: boolean;
      mode?: 'chat' | 'no-api-key' | 'compile-error';
      reply?: string;
      provider?: string;
      edits?: string[];
      editStats?: StudioEditStat[];
      repaired?: boolean;
      repairAttempts?: number;
      rolledBack?: boolean;
      agentSteps?: StudioAgentStep[];
      error?: string;
      suggestedMods?: StudioQuickMod[];
      canUndo?: boolean;
      undoDepth?: number;
    };

    const normalizeSteps = (raw: unknown): StudioAgentStep[] | undefined => {
      if (!Array.isArray(raw)) return undefined;
      return raw
        .filter((s): s is StudioAgentStep => Boolean(s && typeof s === 'object' && typeof (s as any).tool === 'string'))
        .map((s, idx) => ({
          step: typeof s.step === 'number' && Number.isFinite(s.step) ? s.step : idx + 1,
          tool: String(s.tool),
          summary: typeof s.summary === 'string' ? s.summary : '',
          ok: Boolean(s.ok),
          ...(typeof s.durationMs === 'number' && Number.isFinite(s.durationMs)
            ? { durationMs: s.durationMs }
            : {}),
        }));
    };

    const finalizeChatResult = async (data: ChatApiPayload, streamingMsgId: string | null): Promise<boolean> => {
      const durationMs = Math.max(1, this.now() - startedAt);
      const edits = Array.isArray(data.edits) ? data.edits : [];
      const agentSteps = normalizeSteps(data.agentSteps);
      const ok = Boolean(data.ok);

      this.setState({
        busy: false,
        busyLabel: null,
        controlOwner: 'user',
        controlAction: null,
        buildStatus: ok ? (edits.length > 0 ? 'reloaded' : 'live') : 'error',
        buildStatusLabel: ok ? (edits.length > 0 ? 'Reloaded' : 'Live') : 'Build Error',
        canUndo: data.canUndo !== undefined ? Boolean(data.canUndo) : this.state.canUndo,
        undoDepth: typeof data.undoDepth === 'number' ? data.undoDepth : this.state.undoDepth,
        quickMods:
          Array.isArray(data.suggestedMods) && data.suggestedMods.length > 0
            ? data.suggestedMods
            : this.state.quickMods,
        error: ok ? null : data.error || null,
      });

      const finalFields = {
        content: data.reply || data.error || (ok ? 'Updated your app.' : 'Could not complete request.'),
        edits,
        editStats: data.editStats,
        durationMs,
        repaired: Boolean(data.repaired),
        repairAttempts: typeof data.repairAttempts === 'number' ? data.repairAttempts : 0,
        rolledBack: Boolean(data.rolledBack),
        ...(agentSteps && agentSteps.length > 0 ? { agentSteps } : {}),
        mode: data.mode || 'chat',
        error: data.error,
        provider: data.provider,
      };

      if (streamingMsgId) {
        this.updateMessageById(streamingMsgId, (existing) => ({
          ...existing,
          ...finalFields,
          agentSteps:
            agentSteps && agentSteps.length > 0
              ? agentSteps
              : existing.agentSteps,
        }));
      } else {
        this.appendMessage({
          role: 'assistant',
          ...finalFields,
        });
      }

      if (ok && edits.length > 0) {
        await this.refreshFiles();
        if (this.state.selectedFile && edits.includes(this.state.selectedFile)) {
          await this.loadFile(this.state.selectedFile);
        }
      }
      return ok;
    };

    let streamingMsgId: string | null = null;
    try {
      // 1. Prefer real-time SSE streaming endpoint (`/api/studio/chat/stream`)
      let streamResp: Response | null = null;
      try {
        streamResp = await this.fetchImpl(this.endpoint('/api/studio/chat/stream'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          body: JSON.stringify(payload),
        });
      } catch {
        streamResp = null;
      }

      const ct = streamResp?.headers?.get?.('content-type') || '';
      if (streamResp && streamResp.ok && ct.toLowerCase().includes('text/event-stream')) {
        const streamEntry = this.appendMessage({
          role: 'assistant',
          content: 'AI is working on your app...',
          agentSteps: [],
          mode: 'chat',
        });
        streamingMsgId = streamEntry.id;

        let finalResult: ChatApiPayload | null = null;
        let streamError: string | null = null;
        const liveSteps: StudioAgentStep[] = [];

        const processSseBlock = (block: string) => {
          const lines = block.split(/\r?\n/);
          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of lines) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }
          if (dataLines.length === 0) return;
          let parsed: Record<string, any>;
          try {
            parsed = JSON.parse(dataLines.join('\n')) as Record<string, any>;
          } catch {
            return;
          }

          if (eventName === 'control') {
            const owner = parsed.owner === 'ai' ? 'ai' : 'user';
            const action = typeof parsed.action === 'string' ? parsed.action : (owner === 'ai' ? 'AI has control' : null);
            this.setControlOwner(owner, action);
          } else if (eventName === 'preview_action') {
            const summary = typeof parsed.summary === 'string' ? parsed.summary : `AI ${parsed.action || 'inspecting'} preview...`;
            this.setControlOwner('ai', summary);
          } else if (eventName === 'step') {
            const stepNum = typeof parsed.step === 'number' ? parsed.step : liveSteps.length + 1;
            const tool = typeof parsed.tool === 'string' ? parsed.tool : 'tool';
            const summary = typeof parsed.summary === 'string' ? parsed.summary : '';
            const status = parsed.status === 'running' ? 'running' : 'done';
            const stepObj: StudioAgentStep = {
              step: stepNum,
              tool,
              summary: status === 'running' && summary ? `${summary}...` : summary,
              ok: status === 'running' ? true : Boolean(parsed.ok),
              ...(typeof parsed.durationMs === 'number' ? { durationMs: parsed.durationMs } : {}),
            };
            const existingIdx = liveSteps.findIndex((s) => s.step === stepNum && s.tool === tool);
            if (existingIdx >= 0) {
              liveSteps[existingIdx] = stepObj;
            } else {
              liveSteps.push(stepObj);
            }
            this.setState({
              busyLabel: `${tool}: ${summary || 'running'}`,
            });
            if (streamingMsgId) {
              const snapshotSteps = liveSteps.map((s) => ({ ...s }));
              this.updateMessageById(streamingMsgId, (m) => ({
                ...m,
                content: `Running ${tool}...`,
                agentSteps: snapshotSteps,
              }));
            }
          } else if (eventName === 'done') {
            finalResult = (parsed.result ?? parsed) as ChatApiPayload;
          } else if (eventName === 'error') {
            streamError = typeof parsed.error === 'string' ? parsed.error : 'Stream error';
          }
        };

        let buffer = '';
        if (streamResp.body && typeof streamResp.body.getReader === 'function') {
          const reader = streamResp.body.getReader();
          const decoder = new TextDecoder();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let sepIdx = buffer.indexOf('\n\n');
            while (sepIdx !== -1) {
              const block = buffer.slice(0, sepIdx);
              buffer = buffer.slice(sepIdx + 2);
              if (block.trim()) processSseBlock(block);
              sepIdx = buffer.indexOf('\n\n');
            }
          }
          buffer += decoder.decode();
        } else {
          buffer = await streamResp.text();
        }
        for (const leftover of buffer.split(/\r?\n\r?\n/)) {
          if (leftover.trim()) processSseBlock(leftover);
        }

        if (finalResult) {
          return await finalizeChatResult(finalResult, streamingMsgId);
        }
        if (streamError) {
          throw new Error(streamError);
        }
        return await finalizeChatResult({ ok: true, reply: 'Updated your app.', agentSteps: liveSteps }, streamingMsgId);
      }

      // 2. Transparent fallback to standard JSON `/api/studio/chat`
      const resp = await this.fetchImpl(this.endpoint('/api/studio/chat'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await resp.json()) as ChatApiPayload;
      return await finalizeChatResult(data, null);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.setState({
        busy: false,
        busyLabel: null,
        controlOwner: 'user',
        controlAction: null,
        buildStatus: 'error',
        buildStatusLabel: 'Build Error',
        error: errMsg,
      });
      if (streamingMsgId) {
        this.updateMessageById(streamingMsgId, (m) => ({
          ...m,
          content: `Request failed: ${errMsg}`,
          mode: 'compile-error',
          error: errMsg,
        }));
      } else {
        this.appendMessage({
          role: 'assistant',
          content: `Request failed: ${errMsg}`,
          mode: 'compile-error',
          error: errMsg,
        });
      }
      return false;
    }
  }

  async applyQuickMod(modId: string): Promise<boolean> {
    if (!modId || this.state.busy) return false;
    const mod = this.state.quickMods.find((m) => m.id === modId);
    const label = mod?.label ?? modId;
    const startedAt = this.now();

    this.setState({
      busy: true,
      busyLabel: `Applying ${label}...`,
      buildStatus: 'compiling',
      buildStatusLabel: 'Compiling...',
      error: null,
    });

    try {
      const resp = await this.fetchImpl(this.endpoint('/api/studio/quick-mod'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modId }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        modId?: string;
        label?: string;
        editedPaths?: string[];
        editStats?: StudioEditStat[];
        rolledBack?: boolean;
        error?: string;
        canUndo?: boolean;
        undoDepth?: number;
      };
      const durationMs = Math.max(1, this.now() - startedAt);
      const editedPaths = Array.isArray(data.editedPaths) ? data.editedPaths : [];

      if (!resp.ok || !data.ok) {
        const errMsg = data.error || `Failed to apply ${label}`;
        this.setState({
          busy: false,
          busyLabel: null,
          buildStatus: 'error',
          buildStatusLabel: 'Build Error',
          canUndo: data.canUndo !== undefined ? Boolean(data.canUndo) : this.state.canUndo,
          undoDepth: typeof data.undoDepth === 'number' ? data.undoDepth : this.state.undoDepth,
          error: errMsg,
        });
        this.appendMessage({
          role: 'assistant',
          content: data.rolledBack
            ? `Quick Mod "${label}" failed to compile and was rolled back.`
            : `Quick Mod "${label}" failed: ${errMsg}`,
          rolledBack: Boolean(data.rolledBack),
          mode: 'quick-mod',
          error: errMsg,
        });
        return false;
      }

      this.setState({
        busy: false,
        busyLabel: null,
        buildStatus: 'reloaded',
        buildStatusLabel: 'Reloaded',
        canUndo: data.canUndo !== undefined ? Boolean(data.canUndo) : true,
        undoDepth: typeof data.undoDepth === 'number' ? data.undoDepth : this.state.undoDepth + 1,
        error: null,
      });

      this.appendMessage({
        role: 'assistant',
        content: `Applied Quick Mod: ${data.label || label}`,
        edits: editedPaths,
        editStats: data.editStats,
        durationMs,
        mode: 'quick-mod',
      });

      await this.refreshFiles();
      if (this.state.selectedFile && editedPaths.includes(this.state.selectedFile)) {
        await this.loadFile(this.state.selectedFile);
      }
      return true;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.setState({
        busy: false,
        busyLabel: null,
        buildStatus: 'error',
        buildStatusLabel: 'Build Error',
        error: errMsg,
      });
      return false;
    }
  }

  async undo(): Promise<boolean> {
    if (this.state.busy || !this.state.canUndo) return false;
    const startedAt = this.now();
    this.setState({
      busy: true,
      busyLabel: 'Undoing last change...',
      buildStatus: 'compiling',
      buildStatusLabel: 'Compiling...',
      error: null,
    });

    try {
      const resp = await this.fetchImpl(this.endpoint('/api/studio/undo'), {
        method: 'POST',
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        label?: string;
        restoredPaths?: string[];
        canUndo?: boolean;
        undoDepth?: number;
        error?: string;
      };
      const durationMs = Math.max(1, this.now() - startedAt);
      const restoredPaths = Array.isArray(data.restoredPaths) ? data.restoredPaths : [];

      if (!resp.ok || !data.ok) {
        this.setState({
          busy: false,
          busyLabel: null,
          buildStatus: data.error === 'Nothing to undo' ? 'live' : 'error',
          buildStatusLabel: data.error === 'Nothing to undo' ? 'Live' : 'Build Error',
          canUndo: Boolean(data.canUndo),
          undoDepth: typeof data.undoDepth === 'number' ? data.undoDepth : 0,
          error: data.error || 'Nothing to undo',
        });
        return false;
      }

      this.setState({
        busy: false,
        busyLabel: null,
        buildStatus: 'reloaded',
        buildStatusLabel: 'Reloaded',
        canUndo: Boolean(data.canUndo),
        undoDepth: typeof data.undoDepth === 'number' ? data.undoDepth : 0,
        error: null,
      });

      this.appendMessage({
        role: 'system',
        content: `Undid: ${data.label || 'last edit'}`,
        edits: restoredPaths,
        durationMs,
        mode: 'undo',
      });

      await this.refreshFiles();
      if (this.state.selectedFile && restoredPaths.includes(this.state.selectedFile)) {
        await this.loadFile(this.state.selectedFile);
      }
      return true;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.setState({
        busy: false,
        busyLabel: null,
        buildStatus: 'error',
        buildStatusLabel: 'Build Error',
        error: errMsg,
      });
      return false;
    }
  }

  async loadGameTemplate(templateId: string): Promise<boolean> {
    if (!templateId || this.state.busy) return false;
    const tpl = this.state.templates.find((t) => t.id === templateId);
    const displayName = tpl?.name ?? templateId;
    const startedAt = this.now();

    this.setState({
      busy: true,
      busyLabel: `Loading ${displayName}...`,
      buildStatus: 'compiling',
      buildStatusLabel: 'Compiling...',
      error: null,
    });

    try {
      const resp = await this.fetchImpl(this.endpoint('/api/studio/new-game'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateId }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        templateId?: string;
        name?: string;
        files?: string[];
        rolledBack?: boolean;
        canUndo?: boolean;
        undoDepth?: number;
        error?: string;
      };
      const durationMs = Math.max(1, this.now() - startedAt);

      if (!resp.ok || !data.ok) {
        const errMsg = data.error || `Failed to load ${displayName}`;
        this.setState({
          busy: false,
          busyLabel: null,
          buildStatus: 'error',
          buildStatusLabel: 'Build Error',
          canUndo: data.canUndo !== undefined ? Boolean(data.canUndo) : this.state.canUndo,
          undoDepth: typeof data.undoDepth === 'number' ? data.undoDepth : this.state.undoDepth,
          error: errMsg,
        });
        return false;
      }

      const files = Array.isArray(data.files) ? data.files : this.state.files;
      const appName = data.name || displayName;
      this.setState({
        busy: false,
        busyLabel: null,
        appName,
        files,
        selectedFile: files[0] ?? null,
        fileDirty: false,
        buildStatus: 'reloaded',
        buildStatusLabel: 'Reloaded',
        canUndo: data.canUndo !== undefined ? Boolean(data.canUndo) : true,
        undoDepth: typeof data.undoDepth === 'number' ? data.undoDepth : this.state.undoDepth + 1,
        error: null,
      });

      this.appendMessage({
        role: 'system',
        content: `Loaded game template: ${appName}`,
        edits: files,
        durationMs,
        mode: 'new-game',
      });

      if (files[0]) {
        await this.loadFile(files[0]);
      }
      return true;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.setState({
        busy: false,
        busyLabel: null,
        buildStatus: 'error',
        buildStatusLabel: 'Build Error',
        error: errMsg,
      });
      return false;
    }
  }
}

export function createStudioUiController(options?: StudioUiControllerOptions): StudioUiController {
  return new StudioUiController(options);
}

// ---------------------------------------------------------------------------
// DOM Mounter (`mountIosStudioPanel`)
// ---------------------------------------------------------------------------

export interface StudioAudioControlLike {
  isMuted(): boolean;
  setMuted(muted: boolean): void;
  unlock?: () => boolean | void;
}

export interface MountIosStudioPanelOptions {
  controller?: StudioUiController;
  apiBaseUrl?: string;
  fetchImpl?: StudioFetchLike;
  storage?: StudioStorageLike | null;
  clipboard?: StudioClipboardLike | null;
  audioControl?: StudioAudioControlLike | null;
  document?: Document;
  panelEl?: HTMLElement | null;
  toggleBtnEl?: HTMLElement | null;
  takeOverBtnEl?: HTMLElement | null;
  exitTakeOverBtnEl?: HTMLElement | null;
  takeOverUndoBtnEl?: HTMLElement | null;
  takeOverResetBtnEl?: HTMLElement | null;
  mobileBarEl?: HTMLElement | null;
  controlBarEl?: HTMLElement | null;
  autoRefresh?: boolean;
  onOpenChange?: (open: boolean) => void;
  onTakeOverChange?: (active: boolean) => void;
  onSwitchDevice?: (deviceId: string) => void;
  onResetApp?: () => void;
}

export interface MountedIosStudioPanel {
  controller: StudioUiController;
  open: () => void;
  close: () => void;
  setStudioMode: (active: boolean) => void;
  setTakeOverMode: (active: boolean) => void;
  setControlOwner: (owner: 'user' | 'ai', action?: string | null) => void;
  setDevice: (deviceId: string) => void;
  setBuildStatus: (status: StudioBuildStatus, label?: string) => void;
  unmount: () => void;
}

function clearChildren(el: HTMLElement): void {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

/** Resting heights of the mobile chat sheet, as fractions of the viewport. */
const SHEET_DETENTS = [0.22, 0.46, 0.88] as const;

/** Lets the mobile chat sheet follow the finger and settle on the detent it was thrown toward. */
function bindSheetDrag(
  doc: Document,
  panel: HTMLElement,
  handles: readonly HTMLElement[],
  addListener: (target: EventTarget | null, event: string, handler: (ev: Event) => void) => void
): void {
  const setHeight = (value: string) => doc.body.style.setProperty('--studio-sheet-h', value);
  let drag: { startY: number; startH: number; lastY: number; lastT: number; velocity: number } | null = null;

  for (const handle of handles) {
    addListener(handle, 'pointerdown', (ev) => {
      const e = ev as PointerEvent;
      if ((e.target as Element).closest('button, summary, details')) return;
      drag = {
        startY: e.clientY,
        startH: panel.getBoundingClientRect().height,
        lastY: e.clientY,
        lastT: e.timeStamp,
        velocity: 0,
      };
      handle.setPointerCapture(e.pointerId);
      doc.body.classList.add('studio-sheet-dragging');
    });
    addListener(handle, 'pointermove', (ev) => {
      if (!drag) return;
      const e = ev as PointerEvent;
      const dt = e.timeStamp - drag.lastT;
      if (dt > 0) drag.velocity = (drag.lastY - e.clientY) / dt;
      drag.lastY = e.clientY;
      drag.lastT = e.timeStamp;
      setHeight(`${drag.startH + drag.startY - e.clientY}px`);
    });
    const settle = () => {
      if (!drag) return;
      const viewport = doc.documentElement.clientHeight;
      // Project the throw 200ms ahead so a quick flick reaches the next detent.
      const projected = (drag.startH + drag.startY - drag.lastY + drag.velocity * 200) / viewport;
      const target = SHEET_DETENTS.reduce((a, b) => (Math.abs(b - projected) < Math.abs(a - projected) ? b : a));
      drag = null;
      doc.body.classList.remove('studio-sheet-dragging');
      setHeight(`${target * 100}dvh`);
    };
    addListener(handle, 'pointerup', settle);
    addListener(handle, 'pointercancel', settle);
  }
}

export function mountIosStudioPanel(options: MountIosStudioPanelOptions = {}): MountedIosStudioPanel {
  const doc = options.document ?? (typeof document !== 'undefined' ? document : null);
  if (!doc) {
    throw new Error('mountIosStudioPanel requires a Document instance');
  }

  const controller =
    options.controller ??
    new StudioUiController({
      apiBaseUrl: options.apiBaseUrl,
      fetchImpl: options.fetchImpl,
      storage: options.storage,
    });

  const panelEl = options.panelEl ?? (doc.getElementById('ios-studio-panel') as HTMLElement | null);
  const toggleBtnEl = options.toggleBtnEl ?? (doc.getElementById('btn-toggle-studio') as HTMLElement | null);
  const takeOverBtnEl = options.takeOverBtnEl ?? (doc.getElementById('btn-take-over') as HTMLElement | null);
  const exitTakeOverBtnEl =
    options.exitTakeOverBtnEl ?? (doc.getElementById('btn-exit-take-over') as HTMLElement | null);
  const takeOverUndoBtnEl =
    options.takeOverUndoBtnEl ?? (doc.getElementById('btn-take-over-undo') as HTMLElement | null);
  const takeOverResetBtnEl =
    options.takeOverResetBtnEl ?? (doc.getElementById('btn-take-over-reset') as HTMLElement | null);
  const mobileBarEl = options.mobileBarEl ?? (doc.getElementById('studio-mobile-bar') as HTMLElement | null);
  const mobileAppNameEl = doc.getElementById('studio-mobile-app-name') as HTMLElement | null;
  const mobileBuildBadgeEl = doc.getElementById('studio-mobile-build-badge') as HTMLElement | null;
  const mobileTakeOverBtnEl = doc.getElementById('btn-mobile-take-over') as HTMLElement | null;
  const controlBarEl =
    options.controlBarEl ?? (doc.getElementById('studio-control-bar') as HTMLElement | null);
  const controlLabelEl = doc.getElementById('studio-control-label') as HTMLElement | null;
  const controlActionEl = doc.getElementById('studio-control-action') as HTMLElement | null;
  const takeControlBtnEl = doc.getElementById('studio-btn-take-control') as HTMLButtonElement | null;
  const mobileUndoBtnEl = doc.getElementById('btn-mobile-undo') as HTMLElement | null;

  const clipboard: StudioClipboardLike | null =
    options.clipboard !== undefined
      ? options.clipboard
      : typeof navigator !== 'undefined' && navigator.clipboard
        ? navigator.clipboard
        : null;

  const cleanups: Array<() => void> = [];
  const addListener = (
    target: EventTarget | null | undefined,
    event: string,
    handler: EventListener
  ) => {
    if (!target) return;
    target.addEventListener(event, handler);
    cleanups.push(() => target.removeEventListener(event, handler));
  };

  // Build internal DOM structure inside #ios-studio-panel (strictly createElement + textContent)
  let tabChatBtn: HTMLButtonElement | null = null;
  let tabCodeBtn: HTMLButtonElement | null = null;
  let tabGamesBtn: HTMLButtonElement | null = null;
  let headerUndoBtn: HTMLButtonElement | null = null;
  let headerAudioBtn: HTMLButtonElement | null = null;
  let headerDeviceBtn: HTMLButtonElement | null = null;
  let headerQrBtn: HTMLButtonElement | null = null;
  let headerSettingsBtn: HTMLButtonElement | null = null;
  let headerCloseBtn: HTMLButtonElement | null = null;
  let statusBadgeEl: HTMLElement | null = null;
  let panelAppNameEl: HTMLElement | null = null;
  let qrPopoverEl: HTMLElement | null = null;
  let qrTitleEl: HTMLElement | null = null;
  let qrImgEl: HTMLImageElement | null = null;
  let qrUrlEl: HTMLElement | null = null;
  let tunnelToggleBtn: HTMLButtonElement | null = null;
  let tunnelCopyBtn: HTMLButtonElement | null = null;
  let tunnelHintEl: HTMLElement | null = null;
  let lastQrTarget: string | null = null;

  if (takeControlBtnEl) {
    addListener(takeControlBtnEl, 'click', () => {
      if (controller.getState().controlOwner === 'ai') void controller.takeControl();
      else controller.setTakeOverMode(true);
    });
  }
  let settingsDrawerEl: HTMLElement | null = null;
  let providerSelectEl: HTMLSelectElement | null = null;
  let baseUrlInputEl: HTMLInputElement | null = null;
  let modelInputEl: HTMLInputElement | null = null;
  let apiKeyInputEl: HTMLInputElement | null = null;
  let settingsSavedMsgEl: HTMLElement | null = null;
  let lanRowEl: HTMLElement | null = null;
  let lanUrlTextEl: HTMLElement | null = null;
  let lanCopyBtn: HTMLButtonElement | null = null;
  let lanQrBtn: HTMLButtonElement | null = null;

  const getAudioControl = (): StudioAudioControlLike | null => {
    if (options.audioControl !== undefined) return options.audioControl;
    if (typeof window !== 'undefined' && (window as any).__openpeachAudio) {
      return (window as any).__openpeachAudio as StudioAudioControlLike;
    }
    return null;
  };
  let audioMuted = Boolean(getAudioControl()?.isMuted?.());

  let chatPaneEl: HTMLElement | null = null;
  let chatMessagesEl: HTMLElement | null = null;
  let quickModsEl: HTMLElement | null = null;
  let chatInputEl: HTMLInputElement | null = null;
  let chatSendBtn: HTMLButtonElement | null = null;
  let composerModelBtn: HTMLButtonElement | null = null;

  let codePaneEl: HTMLElement | null = null;
  let codeFileSelectEl: HTMLSelectElement | null = null;
  let codeDirtyBadgeEl: HTMLElement | null = null;
  let codeEditorEl: HTMLTextAreaElement | null = null;
  let codeErrorEl: HTMLElement | null = null;
  let codeSaveBtn: HTMLButtonElement | null = null;

  let gamesPaneEl: HTMLElement | null = null;
  let gamesListEl: HTMLElement | null = null;

  if (panelEl) {
    clearChildren(panelEl);

    // 1. Header bar: app title, Undo / Device / Share, and an overflow menu for everything else
    const grabber = doc.createElement('div');
    grabber.className = 'studio-sheet-grabber';
    grabber.setAttribute('aria-hidden', 'true');
    panelEl.appendChild(grabber);

    const header = doc.createElement('div');
    header.className = 'studio-panel-header';
    bindSheetDrag(doc, panelEl, [grabber, header], addListener);

    const titleWrap = doc.createElement('div');
    titleWrap.className = 'studio-panel-title';
    panelAppNameEl = doc.createElement('span');
    panelAppNameEl.className = 'studio-panel-app-name';
    titleWrap.appendChild(panelAppNameEl);
    header.appendChild(titleWrap);

    const moreMenu = doc.createElement('details');
    moreMenu.className = 'studio-more';
    const moreSummary = doc.createElement('summary');
    moreSummary.className = 'studio-icon-btn studio-more-btn';
    moreSummary.setAttribute('aria-label', 'More');
    moreMenu.appendChild(moreSummary);
    const moreList = doc.createElement('div');
    moreList.className = 'studio-more-list';
    moreMenu.appendChild(moreList);
    // Any click outside the summary (a menu item or elsewhere on the page) dismisses the menu.
    addListener(doc, 'click', (ev) => {
      if (moreMenu.open && !moreSummary.contains(ev.target as Node)) moreMenu.open = false;
    });

    const tabsWrap = doc.createElement('div');
    tabsWrap.className = 'studio-segmented-tabs';
    tabsWrap.setAttribute('role', 'tablist');
    tabsWrap.setAttribute('aria-label', 'iOS Studio Views');

    const makeTab = (id: StudioTab, label: string): HTMLButtonElement => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.id = `studio-tab-${id}`;
      btn.className = 'studio-seg-btn';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('data-studio-tab', id);
      btn.textContent = label;
      addListener(btn, 'click', () => controller.setActiveTab(id));
      return btn;
    };

    tabChatBtn = makeTab('chat', 'Chat');
    tabCodeBtn = makeTab('code', 'Code');
    tabGamesBtn = makeTab('games', 'Games');
    tabsWrap.appendChild(tabChatBtn);
    tabsWrap.appendChild(tabCodeBtn);
    tabsWrap.appendChild(tabGamesBtn);
    moreList.appendChild(tabsWrap);

    const headerActions = doc.createElement('div');
    headerActions.className = 'studio-header-actions';

    statusBadgeEl = doc.createElement('span');
    statusBadgeEl.id = 'studio-build-status';
    statusBadgeEl.className = 'studio-build-badge';
    statusBadgeEl.setAttribute('data-status', 'live');
    statusBadgeEl.textContent = 'Live';
    titleWrap.appendChild(statusBadgeEl);

    headerUndoBtn = doc.createElement('button');
    headerUndoBtn.type = 'button';
    headerUndoBtn.id = 'studio-btn-undo';
    headerUndoBtn.className = 'studio-icon-btn';
    headerUndoBtn.setAttribute('aria-label', 'Undo last edit');
    headerUndoBtn.setAttribute('title', 'Undo last edit');
    headerUndoBtn.textContent = 'Undo';
    addListener(headerUndoBtn, 'click', () => {
      void controller.undo();
    });
    headerActions.appendChild(headerUndoBtn);

    const syncAudioBtnUi = () => {
      if (!headerAudioBtn) return;
      headerAudioBtn.textContent = audioMuted ? '🔇' : '🔊';
      headerAudioBtn.classList.toggle('active', audioMuted);
      headerAudioBtn.setAttribute('aria-pressed', audioMuted ? 'true' : 'false');
      headerAudioBtn.setAttribute('aria-label', audioMuted ? 'Unmute game audio' : 'Mute game audio');
      headerAudioBtn.setAttribute('title', audioMuted ? 'Unmute game audio' : 'Mute game audio');
    };

    headerAudioBtn = doc.createElement('button');
    headerAudioBtn.type = 'button';
    headerAudioBtn.id = 'studio-btn-audio';
    headerAudioBtn.className = 'studio-icon-btn';
    syncAudioBtnUi();
    addListener(headerAudioBtn, 'click', () => {
      const ctrl = getAudioControl();
      audioMuted = !audioMuted;
      ctrl?.setMuted(audioMuted);
      if (!audioMuted) {
        ctrl?.unlock?.();
      }
      syncAudioBtnUi();
    });
    moreList.appendChild(headerAudioBtn);

    const fullScreenBtn = doc.createElement('button');
    fullScreenBtn.type = 'button';
    fullScreenBtn.id = 'studio-btn-full-screen';
    fullScreenBtn.className = 'studio-icon-btn';
    fullScreenBtn.setAttribute('aria-label', 'Play full screen');
    fullScreenBtn.textContent = 'Play full screen';
    addListener(fullScreenBtn, 'click', () => controller.setTakeOverMode(true));
    moreList.appendChild(fullScreenBtn);

    headerDeviceBtn = doc.createElement('button');
    headerDeviceBtn.type = 'button';
    headerDeviceBtn.id = 'studio-btn-device';
    headerDeviceBtn.className = 'studio-icon-btn studio-device-toggle-btn';
    headerDeviceBtn.setAttribute('aria-label', 'Switch between iPhone and iPad preview');
    headerDeviceBtn.setAttribute('title', 'Switch iPhone / iPad');
    headerDeviceBtn.textContent = 'iPhone';
    addListener(headerDeviceBtn, 'click', () => {
      const next = controller.toggleDevicePreset();
      options.onSwitchDevice?.(next);
    });
    headerActions.appendChild(headerDeviceBtn);

    headerQrBtn = doc.createElement('button');
    headerQrBtn.type = 'button';
    headerQrBtn.id = 'studio-btn-qr';
    headerQrBtn.className = 'studio-icon-btn';
    headerQrBtn.setAttribute('aria-label', 'Show iPhone QR Code & Public Share');
    headerQrBtn.setAttribute('aria-expanded', 'false');
    headerQrBtn.setAttribute('title', 'Open on iPhone / Public Link');
    headerQrBtn.textContent = 'QR';
    addListener(headerQrBtn, 'click', () => controller.toggleQrOpen());
    headerActions.appendChild(headerQrBtn);

    headerSettingsBtn = doc.createElement('button');
    headerSettingsBtn.type = 'button';
    headerSettingsBtn.id = 'studio-btn-settings';
    headerSettingsBtn.className = 'studio-icon-btn';
    headerSettingsBtn.setAttribute('aria-label', 'AI Provider Settings');
    headerSettingsBtn.setAttribute('aria-expanded', 'false');
    headerSettingsBtn.setAttribute('title', 'AI Provider Settings');
    headerSettingsBtn.textContent = '⚙';
    addListener(headerSettingsBtn, 'click', () => controller.toggleSettingsOpen());
    moreList.appendChild(headerSettingsBtn);

    headerCloseBtn = doc.createElement('button');
    headerCloseBtn.type = 'button';
    headerCloseBtn.id = 'studio-btn-close';
    headerCloseBtn.className = 'studio-icon-btn icon-close-btn';
    headerCloseBtn.setAttribute('aria-label', 'Close iOS Studio');
    headerCloseBtn.setAttribute('title', 'Close iOS Studio');
    headerCloseBtn.textContent = '✕';
    addListener(headerCloseBtn, 'click', () => controller.setOpen(false));
    headerActions.appendChild(moreMenu);
    headerActions.appendChild(headerCloseBtn);

    header.appendChild(headerActions);
    panelEl.appendChild(header);

    // 1b. Collapsible iPhone LAN QR Code + One-Click Public Tunnel Popover
    qrPopoverEl = doc.createElement('section');
    qrPopoverEl.id = 'studio-qr-popover';
    qrPopoverEl.className = 'studio-qr-popover';
    qrPopoverEl.setAttribute('aria-label', 'Open on iPhone QR Code & Public Share');
    qrPopoverEl.hidden = true;

    const qrHeader = doc.createElement('div');
    qrHeader.className = 'studio-qr-header';
    qrTitleEl = doc.createElement('span');
    qrTitleEl.className = 'studio-qr-title';
    qrTitleEl.textContent = 'Open on iPhone (LAN)';
    const qrCloseBtn = doc.createElement('button');
    qrCloseBtn.type = 'button';
    qrCloseBtn.id = 'studio-qr-close';
    qrCloseBtn.className = 'studio-icon-btn';
    qrCloseBtn.setAttribute('aria-label', 'Close QR Code');
    qrCloseBtn.textContent = '✕';
    addListener(qrCloseBtn, 'click', () => controller.setQrOpen(false));
    qrHeader.appendChild(qrTitleEl);
    qrHeader.appendChild(qrCloseBtn);
    qrPopoverEl.appendChild(qrHeader);

    const qrImgWrap = doc.createElement('div');
    qrImgWrap.className = 'studio-qr-img-wrap';
    qrImgEl = doc.createElement('img');
    qrImgEl.id = 'studio-qr-img';
    qrImgEl.className = 'studio-qr-img';
    const qrBaseSrc = `${(options.apiBaseUrl ?? '').replace(/\/+$/, '')}/api/studio/qr.svg`;
    qrImgEl.setAttribute('src', qrBaseSrc);
    qrImgEl.setAttribute('alt', 'Scan to open on iPhone');
    qrImgWrap.appendChild(qrImgEl);
    qrPopoverEl.appendChild(qrImgWrap);

    qrUrlEl = doc.createElement('code');
    qrUrlEl.id = 'studio-qr-url';
    qrUrlEl.className = 'studio-qr-url';
    qrUrlEl.textContent = 'Waiting for LAN URL...';
    qrPopoverEl.appendChild(qrUrlEl);

    const tunnelActions = doc.createElement('div');
    tunnelActions.className = 'studio-tunnel-actions';

    tunnelToggleBtn = doc.createElement('button');
    tunnelToggleBtn.type = 'button';
    tunnelToggleBtn.id = 'studio-btn-tunnel-toggle';
    tunnelToggleBtn.className = 'studio-btn-primary studio-tunnel-btn';
    tunnelToggleBtn.textContent = 'Start Public Link';
    addListener(tunnelToggleBtn, 'click', () => {
      if (controller.getState().tunnel.active) {
        void controller.stopTunnel();
      } else {
        void controller.startTunnel();
      }
    });
    tunnelActions.appendChild(tunnelToggleBtn);

    tunnelCopyBtn = doc.createElement('button');
    tunnelCopyBtn.type = 'button';
    tunnelCopyBtn.id = 'studio-btn-copy-tunnel';
    tunnelCopyBtn.className = 'studio-icon-btn';
    tunnelCopyBtn.textContent = 'Copy URL';
    addListener(tunnelCopyBtn, 'click', () => {
      const st = controller.getState();
      const targetUrl = st.tunnel.active && st.tunnel.publicUrl ? st.tunnel.publicUrl : st.lanUrl;
      if (!targetUrl) return;
      if (clipboard) {
        void clipboard.writeText(targetUrl).then(() => {
          if (tunnelCopyBtn) {
            tunnelCopyBtn.textContent = 'Copied!';
            setTimeout(() => {
              if (tunnelCopyBtn) tunnelCopyBtn.textContent = 'Copy URL';
            }, 1500);
          }
        });
      }
    });
    tunnelActions.appendChild(tunnelCopyBtn);
    qrPopoverEl.appendChild(tunnelActions);

    tunnelHintEl = doc.createElement('div');
    tunnelHintEl.id = 'studio-tunnel-hint';
    tunnelHintEl.className = 'studio-qr-hint';
    tunnelHintEl.textContent = 'Add to Home Screen in iOS Safari for fullscreen PWA';
    qrPopoverEl.appendChild(tunnelHintEl);

    panelEl.appendChild(qrPopoverEl);

    // 2. Collapsible AI Provider Settings + LAN URL drawer
    settingsDrawerEl = doc.createElement('section');
    settingsDrawerEl.id = 'studio-settings-drawer';
    settingsDrawerEl.className = 'studio-settings-drawer';
    settingsDrawerEl.setAttribute('aria-label', 'AI Provider Settings');
    settingsDrawerEl.hidden = true;

    const settingsTitle = doc.createElement('div');
    settingsTitle.className = 'studio-settings-title';
    settingsTitle.textContent = 'AI Provider Settings (Local Only)';
    settingsDrawerEl.appendChild(settingsTitle);

    const makeField = (labelText: string, control: HTMLElement): HTMLElement => {
      const wrap = doc.createElement('div');
      wrap.className = 'studio-field';
      const lbl = doc.createElement('label');
      lbl.textContent = labelText;
      if (control.id) lbl.setAttribute('for', control.id);
      wrap.appendChild(lbl);
      wrap.appendChild(control);
      return wrap;
    };

    providerSelectEl = doc.createElement('select');
    providerSelectEl.id = 'studio-provider-select';
    providerSelectEl.setAttribute('aria-label', 'AI Provider');
    const providerOptions: Array<[StudioLlmProviderKind, string]> = [
      ['auto', 'Auto (Server Env)'],
      ['openai', 'OpenAI / Compatible'],
      ['anthropic', 'Anthropic'],
      ['gemini', 'Gemini'],
    ];
    for (const [val, text] of providerOptions) {
      const opt = doc.createElement('option');
      opt.value = val;
      opt.textContent = text;
      providerSelectEl.appendChild(opt);
    }
    settingsDrawerEl.appendChild(makeField('Provider', providerSelectEl));

    baseUrlInputEl = doc.createElement('input');
    baseUrlInputEl.id = 'studio-provider-base-url';
    baseUrlInputEl.type = 'text';
    baseUrlInputEl.placeholder = 'Optional custom base URL';
    baseUrlInputEl.setAttribute('autocomplete', 'off');
    settingsDrawerEl.appendChild(makeField('Base URL', baseUrlInputEl));

    modelInputEl = doc.createElement('input');
    modelInputEl.id = 'studio-provider-model';
    modelInputEl.type = 'text';
    modelInputEl.placeholder = 'e.g. gpt-4o, claude-sonnet-4, gemini-2.5-pro';
    modelInputEl.setAttribute('autocomplete', 'off');
    settingsDrawerEl.appendChild(makeField('Model', modelInputEl));

    apiKeyInputEl = doc.createElement('input');
    apiKeyInputEl.id = 'studio-provider-api-key';
    apiKeyInputEl.type = 'password';
    apiKeyInputEl.placeholder = 'Saved only in browser localStorage';
    apiKeyInputEl.setAttribute('autocomplete', 'off');
    settingsDrawerEl.appendChild(makeField('API Key', apiKeyInputEl));

    const settingsActions = doc.createElement('div');
    settingsActions.className = 'studio-settings-actions';

    const saveSettingsBtn = doc.createElement('button');
    saveSettingsBtn.type = 'button';
    saveSettingsBtn.id = 'studio-settings-save';
    saveSettingsBtn.className = 'studio-btn-primary';
    saveSettingsBtn.textContent = 'Save Settings';
    addListener(saveSettingsBtn, 'click', () => {
      controller.updateProviderConfig({
        provider: (providerSelectEl?.value as StudioLlmProviderKind) || 'auto',
        baseUrl: baseUrlInputEl?.value ?? '',
        model: modelInputEl?.value ?? '',
        apiKey: apiKeyInputEl?.value ?? '',
      });
      if (settingsSavedMsgEl) {
        settingsSavedMsgEl.textContent = 'Saved in browser localStorage.';
      }
    });

    const clearSettingsBtn = doc.createElement('button');
    clearSettingsBtn.type = 'button';
    clearSettingsBtn.id = 'studio-settings-clear';
    clearSettingsBtn.className = 'studio-btn-ghost';
    clearSettingsBtn.textContent = 'Clear';
    addListener(clearSettingsBtn, 'click', () => {
      controller.clearProviderConfig();
      if (providerSelectEl) providerSelectEl.value = 'auto';
      if (baseUrlInputEl) baseUrlInputEl.value = '';
      if (modelInputEl) modelInputEl.value = '';
      if (apiKeyInputEl) apiKeyInputEl.value = '';
      if (settingsSavedMsgEl) {
        settingsSavedMsgEl.textContent = 'Cleared local settings.';
      }
    });

    settingsActions.appendChild(saveSettingsBtn);
    settingsActions.appendChild(clearSettingsBtn);
    settingsDrawerEl.appendChild(settingsActions);

    settingsSavedMsgEl = doc.createElement('div');
    settingsSavedMsgEl.id = 'studio-settings-hint';
    settingsSavedMsgEl.className = 'studio-settings-hint';
    settingsSavedMsgEl.textContent = 'API keys stay in browser localStorage and are never logged.';
    settingsDrawerEl.appendChild(settingsSavedMsgEl);

    lanRowEl = doc.createElement('div');
    lanRowEl.id = 'studio-lan-row';
    lanRowEl.className = 'studio-lan-row';
    lanRowEl.hidden = true;

    const lanLabel = doc.createElement('div');
    lanLabel.className = 'studio-lan-label';
    lanLabel.textContent = 'Open on iPhone (LAN URL)';
    lanRowEl.appendChild(lanLabel);

    const lanInner = doc.createElement('div');
    lanInner.className = 'studio-lan-inner';
    lanUrlTextEl = doc.createElement('code');
    lanUrlTextEl.id = 'studio-lan-url';
    lanUrlTextEl.className = 'studio-lan-url';
    lanCopyBtn = doc.createElement('button');
    lanCopyBtn.type = 'button';
    lanCopyBtn.id = 'studio-lan-copy';
    lanCopyBtn.className = 'studio-btn-ghost';
    lanCopyBtn.textContent = 'Copy';
    addListener(lanCopyBtn, 'click', () => {
      const url = controller.getState().lanUrl;
      if (!url || !clipboard) return;
      void clipboard.writeText(url).then(() => {
        if (lanCopyBtn) {
          lanCopyBtn.textContent = 'Copied!';
          setTimeout(() => {
            if (lanCopyBtn) lanCopyBtn.textContent = 'Copy';
          }, 1500);
        }
      });
    });
    lanQrBtn = doc.createElement('button');
    lanQrBtn.type = 'button';
    lanQrBtn.id = 'studio-lan-qr-btn';
    lanQrBtn.className = 'studio-btn-ghost';
    lanQrBtn.setAttribute('aria-label', 'Show LAN QR Code');
    lanQrBtn.textContent = 'QR';
    addListener(lanQrBtn, 'click', () => controller.toggleQrOpen());

    lanInner.appendChild(lanUrlTextEl);
    lanInner.appendChild(lanCopyBtn);
    lanInner.appendChild(lanQrBtn);
    lanRowEl.appendChild(lanInner);
    settingsDrawerEl.appendChild(lanRowEl);

    panelEl.appendChild(settingsDrawerEl);

    // 3. Chat Tab Pane
    chatPaneEl = doc.createElement('section');
    chatPaneEl.id = 'studio-pane-chat';
    chatPaneEl.className = 'studio-pane studio-pane-chat';
    chatPaneEl.setAttribute('aria-label', 'AI Studio Chat');

    chatMessagesEl = doc.createElement('div');
    chatMessagesEl.id = 'studio-chat-messages';
    chatMessagesEl.className = 'studio-chat-messages';
    chatMessagesEl.setAttribute('aria-live', 'polite');
    chatPaneEl.appendChild(chatMessagesEl);

    const quickModsWrap = doc.createElement('div');
    quickModsWrap.className = 'studio-quick-mods-wrap';
    const quickModsTitle = doc.createElement('div');
    quickModsTitle.className = 'studio-quick-mods-label';
    quickModsTitle.textContent = '1-Tap Quick Mods (No API Key Needed)';
    quickModsWrap.appendChild(quickModsTitle);
    quickModsEl = doc.createElement('div');
    quickModsEl.id = 'studio-quick-mods';
    quickModsEl.className = 'studio-quick-mods';
    quickModsWrap.appendChild(quickModsEl);
    chatPaneEl.appendChild(quickModsWrap);

    const chatForm = doc.createElement('form');
    chatForm.id = 'studio-chat-form';
    chatForm.className = 'studio-chat-composer';
    addListener(chatForm, 'submit', (e) => {
      e.preventDefault();
      if (!chatInputEl) return;
      const val = chatInputEl.value.trim();
      if (!val) return;
      chatInputEl.value = '';
      void controller.sendChat(val);
    });

    chatInputEl = doc.createElement('input');
    chatInputEl.id = 'studio-chat-input';
    chatInputEl.type = 'text';
    chatInputEl.className = 'studio-chat-input';
    chatInputEl.placeholder = 'Describe a change';
    chatInputEl.setAttribute('aria-label', 'Chat prompt to edit iOS app');
    chatInputEl.setAttribute('autocomplete', 'off');

    chatSendBtn = doc.createElement('button');
    chatSendBtn.id = 'studio-chat-send';
    chatSendBtn.type = 'submit';
    chatSendBtn.className = 'studio-btn-primary studio-chat-send';
    chatSendBtn.setAttribute('aria-label', 'Send');
    chatSendBtn.textContent = '↑';

    composerModelBtn = doc.createElement('button');
    composerModelBtn.type = 'button';
    composerModelBtn.className = 'studio-composer-model';
    composerModelBtn.setAttribute('aria-label', 'Choose AI model');
    addListener(composerModelBtn, 'click', () => controller.toggleSettingsOpen());

    chatForm.appendChild(chatInputEl);
    chatForm.appendChild(composerModelBtn);
    chatForm.appendChild(chatSendBtn);
    chatPaneEl.appendChild(chatForm);
    panelEl.appendChild(chatPaneEl);

    // 4. Code Tab Pane
    codePaneEl = doc.createElement('section');
    codePaneEl.id = 'studio-pane-code';
    codePaneEl.className = 'studio-pane studio-pane-code';
    codePaneEl.setAttribute('aria-label', 'Swift Source Editor');
    codePaneEl.hidden = true;

    const codeBar = doc.createElement('div');
    codeBar.className = 'studio-code-toolbar';

    codeFileSelectEl = doc.createElement('select');
    codeFileSelectEl.id = 'studio-code-file-select';
    codeFileSelectEl.className = 'studio-code-select';
    codeFileSelectEl.setAttribute('aria-label', 'Select Swift File');
    addListener(codeFileSelectEl, 'change', () => {
      if (codeFileSelectEl?.value) {
        void controller.loadFile(codeFileSelectEl.value);
      }
    });

    codeDirtyBadgeEl = doc.createElement('span');
    codeDirtyBadgeEl.id = 'studio-code-dirty';
    codeDirtyBadgeEl.className = 'studio-dirty-dot';
    codeDirtyBadgeEl.textContent = 'Edited';
    codeDirtyBadgeEl.hidden = true;

    codeBar.appendChild(codeFileSelectEl);
    codeBar.appendChild(codeDirtyBadgeEl);
    codePaneEl.appendChild(codeBar);

    codeEditorEl = doc.createElement('textarea');
    codeEditorEl.id = 'studio-code-editor';
    codeEditorEl.className = 'studio-code-editor';
    codeEditorEl.setAttribute('aria-label', 'Swift File Editor');
    codeEditorEl.setAttribute('spellcheck', 'false');
    codeEditorEl.setAttribute('autocapitalize', 'off');
    codeEditorEl.setAttribute('autocorrect', 'off');
    addListener(codeEditorEl, 'input', () => {
      if (codeEditorEl) controller.setFileContent(codeEditorEl.value);
    });
    codePaneEl.appendChild(codeEditorEl);

    codeErrorEl = doc.createElement('div');
    codeErrorEl.id = 'studio-code-error';
    codeErrorEl.className = 'studio-code-error';
    codeErrorEl.setAttribute('role', 'alert');
    codeErrorEl.hidden = true;
    codePaneEl.appendChild(codeErrorEl);

    const codeFooter = doc.createElement('div');
    codeFooter.className = 'studio-code-footer';

    codeSaveBtn = doc.createElement('button');
    codeSaveBtn.id = 'studio-code-save';
    codeSaveBtn.type = 'button';
    codeSaveBtn.className = 'studio-btn-primary';
    codeSaveBtn.textContent = 'Save & Rebuild';
    addListener(codeSaveBtn, 'click', () => {
      void controller.saveCurrentFile();
    });

    codeFooter.appendChild(codeSaveBtn);
    codePaneEl.appendChild(codeFooter);
    panelEl.appendChild(codePaneEl);

    // 5. Games Tab Pane
    gamesPaneEl = doc.createElement('section');
    gamesPaneEl.id = 'studio-pane-games';
    gamesPaneEl.className = 'studio-pane studio-pane-games';
    gamesPaneEl.setAttribute('aria-label', 'Playable iOS Game Templates');
    gamesPaneEl.hidden = true;

    const gamesHeader = doc.createElement('div');
    gamesHeader.className = 'studio-games-intro';
    gamesHeader.textContent = 'Switch your live iOS SwiftUI game in 1 tap:';
    gamesPaneEl.appendChild(gamesHeader);

    gamesListEl = doc.createElement('div');
    gamesListEl.id = 'studio-games-list';
    gamesListEl.className = 'studio-games-list';
    gamesPaneEl.appendChild(gamesListEl);
    panelEl.appendChild(gamesPaneEl);
  }

  // External button wiring
  addListener(toggleBtnEl, 'click', () => controller.toggleOpen());
  addListener(takeOverBtnEl, 'click', () => controller.toggleTakeOverMode());
  addListener(mobileTakeOverBtnEl, 'click', () => controller.setTakeOverMode(true));
  addListener(exitTakeOverBtnEl, 'click', () => {
    controller.setTakeOverMode(false);
    controller.setOpen(true);
    controller.setActiveTab('chat');
  });
  addListener(takeOverUndoBtnEl, 'click', () => {
    void controller.undo();
  });
  addListener(mobileUndoBtnEl, 'click', () => {
    void controller.undo();
  });
  addListener(takeOverResetBtnEl, 'click', () => {
    options.onResetApp?.();
  });

  // Escape exits Take Over mode or closes QR popover cleanly
  addListener(doc, 'keydown', (ev) => {
    const keyEv = ev as KeyboardEvent;
    if (keyEv.key === 'Escape') {
      if (controller.getState().qrOpen) {
        controller.setQrOpen(false);
      } else if (controller.getState().takeOverMode) {
        controller.setTakeOverMode(false);
      }
    }
  });

  let prevOpen: boolean | null = null;
  let prevTakeOver: boolean | null = null;
  let lastMessagesSignature = '';
  let lastQuickModsSignature = '';
  let lastFilesSignature = '';
  let lastTemplatesSignature = '';

  const seenMessageIds = new Set<string>();

  const render = (state: StudioUiState) => {
    const body = doc.body;
    if (body) {
      body.classList.toggle('studio-mode-open', state.open);
      body.classList.toggle('studio-mode-active', state.studioMode);
      const applyTakeOver = () => body.classList.toggle('take-over-mode', state.takeOverMode);
      // The device morphs between its framed and full-screen rects where the browser can do it.
      if (prevTakeOver !== null && prevTakeOver !== state.takeOverMode && doc.startViewTransition) {
        doc.startViewTransition(applyTakeOver);
      } else {
        applyTakeOver();
      }
    }

    if (panelEl) {
      panelEl.classList.toggle('open', state.open);
      panelEl.setAttribute('aria-hidden', state.open ? 'false' : 'true');
    }

    if (toggleBtnEl) {
      toggleBtnEl.classList.toggle('active', state.open);
      toggleBtnEl.setAttribute('aria-expanded', state.open ? 'true' : 'false');
    }

    if (takeOverBtnEl) {
      takeOverBtnEl.classList.toggle('active', state.takeOverMode);
      takeOverBtnEl.setAttribute('aria-pressed', state.takeOverMode ? 'true' : 'false');
    }

    if (mobileBarEl) {
      mobileBarEl.hidden = !state.studioMode;
    }
    if (mobileAppNameEl) {
      mobileAppNameEl.textContent = state.appName;
    }
    if (mobileBuildBadgeEl) {
      mobileBuildBadgeEl.textContent = state.buildStatusLabel;
      mobileBuildBadgeEl.setAttribute('data-status', state.buildStatus);
    }
    if (mobileUndoBtnEl) {
      (mobileUndoBtnEl as HTMLButtonElement).disabled = !state.canUndo || state.busy;
    }
    if (takeOverUndoBtnEl) {
      (takeOverUndoBtnEl as HTMLButtonElement).disabled = !state.canUndo || state.busy;
    }

    if (prevOpen !== state.open) {
      prevOpen = state.open;
      options.onOpenChange?.(state.open);
    }
    if (prevTakeOver !== state.takeOverMode) {
      prevTakeOver = state.takeOverMode;
      options.onTakeOverChange?.(state.takeOverMode);
    }

    // "AI has control" floating control bar
    if (controlBarEl) {
      const aiActive = state.controlOwner === 'ai';
      controlBarEl.hidden = !aiActive && !state.studioMode;
      if (takeControlBtnEl) takeControlBtnEl.textContent = aiActive ? 'Take over' : 'Full screen';
      controlBarEl.classList.toggle('visible', aiActive);
      if (controlLabelEl) {
        controlLabelEl.textContent = aiActive ? 'AI has control' : 'You have control';
      }
      if (controlActionEl) {
        controlActionEl.textContent = state.controlAction || '';
      }
    }

    if (!panelEl) return;

    // Header state
    if (panelAppNameEl) {
      panelAppNameEl.textContent = state.appName;
    }
    if (statusBadgeEl) {
      statusBadgeEl.textContent = state.buildStatusLabel;
      statusBadgeEl.setAttribute('data-status', state.buildStatus);
    }
    if (headerUndoBtn) {
      headerUndoBtn.disabled = !state.canUndo || state.busy;
      headerUndoBtn.textContent = state.undoDepth > 0 ? `Undo (${state.undoDepth})` : 'Undo';
    }
    if (headerDeviceBtn) {
      const isIpad = state.device.toLowerCase().includes('ipad');
      headerDeviceBtn.textContent = isIpad ? 'iPad' : 'iPhone';
      headerDeviceBtn.setAttribute('data-device', state.device);
      headerDeviceBtn.classList.toggle('active', isIpad);
    }
    if (headerQrBtn) {
      headerQrBtn.classList.toggle('active', state.qrOpen || state.tunnel.active);
      headerQrBtn.setAttribute('aria-expanded', state.qrOpen ? 'true' : 'false');
    }
    if (qrPopoverEl) {
      qrPopoverEl.hidden = !state.qrOpen;
    }
    const isTunnelActive = Boolean(state.tunnel.active && state.tunnel.publicUrl);
    if (qrTitleEl) {
      qrTitleEl.textContent = isTunnelActive
        ? `Public Link (${state.tunnel.provider || 'tunnel'})`
        : 'Open on iPhone (LAN)';
    }
    if (qrUrlEl) {
      qrUrlEl.textContent = isTunnelActive
        ? state.tunnel.publicUrl!
        : state.lanUrl || 'Waiting for LAN URL...';
    }
    if (qrImgEl) {
      const targetKey = isTunnelActive ? `tunnel:${state.tunnel.publicUrl}` : 'lan';
      if (targetKey !== lastQrTarget) {
        lastQrTarget = targetKey;
        const base = `${(options.apiBaseUrl ?? '').replace(/\/+$/, '')}/api/studio/qr.svg`;
        qrImgEl.setAttribute('src', isTunnelActive ? `${base}?target=tunnel` : base);
      }
    }
    if (tunnelToggleBtn) {
      tunnelToggleBtn.disabled = state.tunnelBusy;
      tunnelToggleBtn.textContent = state.tunnelBusy
        ? isTunnelActive
          ? 'Stopping...'
          : 'Starting Tunnel...'
        : isTunnelActive
          ? 'Stop Public Link'
          : 'Start Public Link';
    }
    if (tunnelHintEl) {
      if (state.tunnel.error) {
        tunnelHintEl.textContent = state.tunnel.installHint
          ? `${state.tunnel.error} — install: ${state.tunnel.installHint}`
          : state.tunnel.error;
      } else if (isTunnelActive) {
        tunnelHintEl.textContent = 'Works from any iPhone over 5G/LTE (outside Wi-Fi)';
      } else {
        tunnelHintEl.textContent = 'Add to Home Screen in iOS Safari for fullscreen PWA';
      }
    }
    if (headerSettingsBtn) {
      headerSettingsBtn.classList.toggle('active', state.settingsOpen);
      headerSettingsBtn.setAttribute('aria-expanded', state.settingsOpen ? 'true' : 'false');
    }
    if (settingsDrawerEl) {
      settingsDrawerEl.hidden = !state.settingsOpen;
    }

    // Sync settings inputs when drawer opens and inputs are untouched
    if (state.settingsOpen && providerSelectEl && baseUrlInputEl && modelInputEl && apiKeyInputEl) {
      if (doc.activeElement !== providerSelectEl) {
        providerSelectEl.value = state.providerConfig.provider;
      }
      if (doc.activeElement !== baseUrlInputEl) {
        baseUrlInputEl.value = state.providerConfig.baseUrl;
      }
      if (doc.activeElement !== modelInputEl) {
        modelInputEl.value = state.providerConfig.model;
      }
      if (doc.activeElement !== apiKeyInputEl) {
        apiKeyInputEl.value = state.providerConfig.apiKey;
      }
    }

    if (lanRowEl && lanUrlTextEl) {
      if (state.lanUrl) {
        lanRowEl.hidden = false;
        lanUrlTextEl.textContent = state.lanUrl;
      } else {
        lanRowEl.hidden = true;
      }
    }

    // Tabs visibility
    const tabMap: Array<[StudioTab, HTMLButtonElement | null, HTMLElement | null]> = [
      ['chat', tabChatBtn, chatPaneEl],
      ['code', tabCodeBtn, codePaneEl],
      ['games', tabGamesBtn, gamesPaneEl],
    ];
    for (const [id, btn, pane] of tabMap) {
      const isActive = state.activeTab === id;
      if (btn) {
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      }
      if (pane) {
        pane.hidden = !isActive;
      }
    }

    // Chat messages
    if (chatMessagesEl) {
      const last = state.messages[state.messages.length - 1];
      const sig = `${last?.id ?? ''}:${last?.content ?? ''}:${last?.agentSteps?.length ?? 0}:${state.busy ? state.busyLabel : ''}`;
      if (sig !== lastMessagesSignature) {
        lastMessagesSignature = sig;
        clearChildren(chatMessagesEl);
        for (const msg of state.messages) {
          const item = doc.createElement('div');
          item.className = `studio-chat-msg studio-chat-msg-${msg.role}`;
          if (!seenMessageIds.has(msg.id)) {
            seenMessageIds.add(msg.id);
            item.className += ' is-new';
          }

          const bodyEl = doc.createElement('div');
          bodyEl.className = 'studio-chat-bubble';
          bodyEl.textContent = msg.content;
          // While the agent runs, its steps say what is happening; the text is only a placeholder.
          const isRunning = state.busy && msg === last && msg.role === 'assistant';
          if (msg.content && !isRunning) item.appendChild(bodyEl);

          const metaRow = doc.createElement('div');
          metaRow.className = 'studio-chat-meta';
          let hasMeta = false;

          if (msg.edits && msg.edits.length > 0) {
            const chip = doc.createElement('span');
            chip.className = 'studio-edit-chip';
            const stats = msg.editStats?.filter((s) => s.added + s.removed > 0) ?? [];
            if (stats.length > 0) {
              chip.title = formatEditChipText(msg.edits, msg.durationMs);
              chip.textContent = 'Edited';
              const part = (className: string, text: string) => {
                const el = doc.createElement('span');
                el.className = className;
                el.textContent = text;
                chip.appendChild(el);
              };
              part('studio-edit-file', stats.length === 1 ? stats[0]!.path : `${stats.length} files`);
              part('studio-edit-added', `+${stats.reduce((n, s) => n + s.added, 0)}`);
              part('studio-edit-removed', `\u2212${stats.reduce((n, s) => n + s.removed, 0)}`);
            } else {
              chip.textContent = formatEditChipText(msg.edits, msg.durationMs);
            }
            metaRow.appendChild(chip);
            hasMeta = true;
          }
          if (msg.repaired) {
            const repairBadge = doc.createElement('span');
            repairBadge.className = 'studio-repair-badge';
            const attempts = msg.repairAttempts || 1;
            repairBadge.textContent = `Auto-repaired · ${attempts} ${attempts === 1 ? 'fix' : 'fixes'}`;
            metaRow.appendChild(repairBadge);
            hasMeta = true;
          }
          if (msg.rolledBack) {
            const rbBadge = doc.createElement('span');
            rbBadge.className = 'studio-rollback-badge';
            rbBadge.textContent = 'Rolled back';
            metaRow.appendChild(rbBadge);
            hasMeta = true;
          }
          if (hasMeta) {
            item.appendChild(metaRow);
          }

          if (msg.agentSteps && msg.agentSteps.length > 0) {
            const details = doc.createElement('details');
            details.className = 'studio-agent-steps';
            // Steps stay visible while the agent works and fold away once it is done.
            details.open = state.busy && msg === last;

            const summary = doc.createElement('summary');
            summary.className = 'studio-agent-steps-summary';
            const stepCount = msg.agentSteps.length;
            summary.textContent = `Agent ran ${stepCount} ${stepCount === 1 ? 'step' : 'steps'}`;
            details.appendChild(summary);

            const list = doc.createElement('ul');
            list.className = 'studio-agent-steps-list';
            for (const stepItem of msg.agentSteps) {
              const li = doc.createElement('li');
              li.className = stepItem.ok ? 'studio-agent-step ok' : 'studio-agent-step err';

              const statusSpan = doc.createElement('span');
              statusSpan.className = 'studio-agent-step-status';
              statusSpan.textContent = stepItem.ok ? '✓' : '✕';

              const toolEl = doc.createElement('code');
              toolEl.className = 'studio-agent-step-tool';
              toolEl.textContent = stepItem.tool;

              const sumSpan = doc.createElement('span');
              sumSpan.className = 'studio-agent-step-summary';
              const durText =
                typeof stepItem.durationMs === 'number' && Number.isFinite(stepItem.durationMs)
                  ? ` (${Math.round(stepItem.durationMs)}ms)`
                  : '';
              sumSpan.textContent = `${stepItem.summary}${durText}`;

              li.appendChild(statusSpan);
              li.appendChild(toolEl);
              li.appendChild(sumSpan);
              list.appendChild(li);
            }
            details.appendChild(list);
            item.appendChild(details);
          }

          chatMessagesEl.appendChild(item);
        }
        if (state.busy && state.busyLabel) {
          const typing = doc.createElement('div');
          typing.className = 'studio-chat-msg studio-chat-msg-system studio-chat-busy';
          typing.textContent = state.busyLabel;
          chatMessagesEl.appendChild(typing);
        }
        chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
      }
    }

    // Quick Mod chips
    if (quickModsEl) {
      const modsSig = `${state.quickMods.map((m) => m.id).join(',')}:${state.busy}`;
      if (modsSig !== lastQuickModsSignature) {
        lastQuickModsSignature = modsSig;
        clearChildren(quickModsEl);
        for (const mod of state.quickMods) {
          const chip = doc.createElement('button');
          chip.type = 'button';
          chip.className = 'studio-quick-mod-chip';
          chip.setAttribute('data-mod-id', mod.id);
          chip.setAttribute('title', mod.description);
          chip.disabled = state.busy;

          const labelSpan = doc.createElement('span');
          labelSpan.textContent = mod.label;
          chip.appendChild(labelSpan);

          if (mod.badge) {
            const badgeSpan = doc.createElement('span');
            badgeSpan.className = 'studio-mod-badge';
            badgeSpan.textContent = mod.badge;
            chip.appendChild(badgeSpan);
          }

          addListener(chip, 'click', () => {
            void controller.applyQuickMod(mod.id);
          });
          quickModsEl.appendChild(chip);
        }
      }
    }

    if (chatInputEl) {
      chatInputEl.disabled = state.busy;
    }
    if (composerModelBtn) {
      composerModelBtn.textContent = state.providerConfig.model || 'Auto model';
    }
    if (chatSendBtn) {
      chatSendBtn.disabled = state.busy;
    }

    // Code tab
    if (codeFileSelectEl) {
      const filesSig = `${state.files.join('|')}::${state.selectedFile ?? ''}`;
      if (filesSig !== lastFilesSignature) {
        lastFilesSignature = filesSig;
        clearChildren(codeFileSelectEl);
        if (state.files.length === 0) {
          const opt = doc.createElement('option');
          opt.value = '';
          opt.textContent = 'No Swift files found';
          codeFileSelectEl.appendChild(opt);
        } else {
          for (const f of state.files) {
            const opt = doc.createElement('option');
            opt.value = f;
            opt.textContent = f;
            if (f === state.selectedFile) opt.selected = true;
            codeFileSelectEl.appendChild(opt);
          }
        }
      }
    }

    if (codeEditorEl && doc.activeElement !== codeEditorEl) {
      if (codeEditorEl.value !== state.fileContent) {
        codeEditorEl.value = state.fileContent;
      }
    }
    if (codeDirtyBadgeEl) {
      codeDirtyBadgeEl.hidden = !state.fileDirty;
    }
    if (codeSaveBtn) {
      codeSaveBtn.disabled = state.savingFile || state.loadingFile || !state.selectedFile;
      codeSaveBtn.textContent = state.savingFile ? 'Compiling...' : 'Save & Rebuild';
    }
    if (codeErrorEl) {
      if (state.activeTab === 'code' && state.error) {
        codeErrorEl.hidden = false;
        codeErrorEl.textContent = state.error;
      } else {
        codeErrorEl.hidden = true;
        codeErrorEl.textContent = '';
      }
    }

    // Games tab
    if (gamesListEl) {
      const tplSig = `${state.templates.map((t) => t.id).join(',')}:${state.busy}`;
      if (tplSig !== lastTemplatesSignature) {
        lastTemplatesSignature = tplSig;
        clearChildren(gamesListEl);
        if (state.templates.length === 0) {
          const empty = doc.createElement('div');
          empty.className = 'studio-games-empty';
          empty.textContent = 'No built-in game templates loaded yet.';
          gamesListEl.appendChild(empty);
        } else {
          for (const tpl of state.templates) {
            const card = doc.createElement('div');
            card.className = 'studio-game-card';
            card.setAttribute('data-template-id', tpl.id);

            const info = doc.createElement('div');
            info.className = 'studio-game-info';

            const nameEl = doc.createElement('div');
            nameEl.className = 'studio-game-name';
            nameEl.textContent = tpl.name;
            info.appendChild(nameEl);

            const tagEl = doc.createElement('div');
            tagEl.className = 'studio-game-tagline';
            tagEl.textContent = tpl.tagline;
            info.appendChild(tagEl);

            const loadBtn = doc.createElement('button');
            loadBtn.type = 'button';
            loadBtn.className = 'studio-btn-primary studio-game-load-btn';
            loadBtn.textContent = 'Load Game';
            loadBtn.disabled = state.busy;
            addListener(loadBtn, 'click', () => {
              void controller.loadGameTemplate(tpl.id);
            });

            card.appendChild(info);
            card.appendChild(loadBtn);
            gamesListEl.appendChild(card);
          }
        }
      }
    }
  };

  const unsubscribe = controller.subscribe(render);

  if (options.autoRefresh !== false) {
    void controller.refreshStatus();
  }

  return {
    controller,
    open: () => controller.setOpen(true),
    close: () => controller.setOpen(false),
    setStudioMode: (active: boolean) => controller.setStudioMode(active),
    setTakeOverMode: (active: boolean) => controller.setTakeOverMode(active),
    setControlOwner: (owner: 'user' | 'ai', action?: string | null) =>
      controller.setControlOwner(owner, action ?? null),
    setDevice: (deviceId: string) => controller.setDevice(deviceId),
    setBuildStatus: (status: StudioBuildStatus, label?: string) =>
      controller.setBuildStatus(status, label),
    unmount: () => {
      unsubscribe();
      for (const fn of cleanups) {
        fn();
      }
    },
  };
}
