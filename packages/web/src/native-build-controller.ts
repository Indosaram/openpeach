/**
 * @openpeach/web — Native iOS Build Drawer & Daemon Studio UI Controller
 *
 * Pure-TS state controller + DOM mounter for:
 *   - `#native-build-drawer` (toggled by `#btn-toggle-native-build`)
 *   - Segmented backend selector (`Auto`, `Local Mac`, `XenoCI`, `BYO Remote`)
 *     with live capability badges from `/api/daemon/health`
 *   - Phase stepper (`upload -> build -> launch -> grade`) & tabular-nums timer
 *   - Scrollable monospace NDJSON log feed, screenshot preview, pass/fail summary
 *   - Neutral dual-option setup card (XenoCI Managed Mac sponsor + BYO worker)
 *   - `#project-switcher` (hidden cleanly in single-project/static mode)
 *   - `#daemon-pairing-popover` for Hosted Studio Bridge pairing
 */

import {
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  DaemonClient,
  DirectWorkerClient,
  createDaemonClient,
  createDirectWorkerClient,
  sanitizeTokenFromText,
  type DaemonClientState,
  type DaemonHealthResponse,
  type DaemonRemoteProfileSummary,
  type DaemonRemoteTestResponse,
  type NativeBackendProvider,
  type NativeExecutionMode,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
} from './daemon-client.ts';

export const NATIVE_BUILD_STEPS = ['upload', 'build', 'launch', 'grade'] as const;
export type NativeBuildStep = (typeof NATIVE_BUILD_STEPS)[number];
export type NativeBuildStepStatus = 'pending' | 'active' | 'done' | 'error';
export type NativeBuildRunStatus = 'idle' | 'running' | 'passed' | 'failed' | 'cancelled';
export type RemoteTestStatus = 'idle' | 'testing' | 'ok' | 'error';

export interface NativeBuildLogLine {
  timestampMs: number;
  type: NativeVerifyProgressEvent['type'];
  phase?: string;
  message: string;
}

export interface BackendResolutionPreview {
  selected: NativeBackendProvider;
  resolved: NativeExecutionMode | null;
  label: string;
  reason: string;
  needsSetup: boolean;
  xenociAuthHint?: 'env-token' | 'cli-installed' | 'missing';
  capabilities: {
    local: boolean;
    xenoci: boolean;
    remote: boolean;
  };
}

export interface NativeBuildState {
  drawerOpen: boolean;
  hideLocalBackend: boolean;
  selectedBackend: NativeBackendProvider;
  remoteUrl: string;
  profiles: DaemonRemoteProfileSummary[];
  selectedProfileId: string | null;
  remoteTestStatus: RemoteTestStatus;
  remoteTestMessage: string | null;
  remoteTestResult: DaemonRemoteTestResponse | null;
  runStatus: NativeBuildRunStatus;
  activeJobId: string | null;
  resolvedBackend: NativeExecutionMode | null;
  steps: Record<NativeBuildStep, NativeBuildStepStatus>;
  elapsedMs: number;
  logs: NativeBuildLogLine[];
  screenshotUrl: string | null;
  screenshotName: string | null;
  report: NativeVerifyReport | null;
  errorExcerpt: string | null;
  daemon: DaemonClientState;
  backendPreview: BackendResolutionPreview;
}

export type NativeBuildListener = (state: NativeBuildState) => void;

const MAX_LOG_LINES = 500;

function createInitialSteps(): Record<NativeBuildStep, NativeBuildStepStatus> {
  return {
    upload: 'pending',
    build: 'pending',
    launch: 'pending',
    grade: 'pending',
  };
}

export function mapPhaseToStep(phase?: string): NativeBuildStep | null {
  switch (phase) {
    case 'upload':
      return 'upload';
    case 'build':
      return 'build';
    case 'boot':
    case 'install':
    case 'launch':
      return 'launch';
    case 'replay':
    case 'profile':
    case 'grade':
      return 'grade';
    default:
      return null;
  }
}

export function formatBackendDisplayName(mode: NativeExecutionMode | null, sponsor?: string): string {
  if (sponsor) return sponsor;
  switch (mode) {
    case 'local':
      return 'Local Mac';
    case 'xenoci':
      return 'XenoCI (Mac mini M4)';
    case 'remote':
      return 'BYO Remote Mac';
    default:
      return 'Auto';
  }
}

export function formatElapsedDuration(ms: number): string {
  const clamped = Math.max(0, Number.isFinite(ms) ? ms : 0);
  return `${(clamped / 1000).toFixed(1)}s`;
}

export function extractCommandText(rawText: string): string {
  return rawText.trim().replace(/^\$\s+/, '').trim();
}

export async function copyTextToClipboard(
  text: string,
  clipboard?: { writeText?: (value: string) => Promise<void> }
): Promise<boolean> {
  const writer =
    clipboard?.writeText ??
    (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function'
      ? navigator.clipboard.writeText.bind(navigator.clipboard)
      : undefined);
  if (!writer) {
    return false;
  }
  try {
    await writer(text);
    return true;
  } catch {
    return false;
  }
}

export function formatRemoteTestStatusMessage(
  result: DaemonRemoteTestResponse,
  secretToken?: string | null
): string {
  if (result.ok) {
    const parts: string[] = ['Connected'];
    if (typeof result.protocolVersion === 'number') {
      parts.push(`v${result.protocolVersion}`);
    }
    if (result.platform) {
      parts.push(result.platform);
    }
    parts.push(`${Math.max(0, Math.round(result.latencyMs))}ms`);
    return parts.join(' · ');
  }
  const fallback =
    result.statusCode === 401 || result.statusCode === 403
      ? `Authentication failed (${result.statusCode}): check worker token.`
      : result.statusCode
        ? `Connection failed (${result.statusCode}).`
        : 'Connection failed.';
  const raw = result.error && result.error.trim().length > 0 ? result.error.trim() : fallback;
  return sanitizeTokenFromText(raw, secretToken);
}

function computeHideLocalBackend(health: DaemonHealthResponse | null): boolean {
  return Boolean(health && health.platform !== 'darwin');
}

function deriveProfileName(rawUrl: string): string {
  try {
    const withScheme = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `http://${rawUrl.trim()}`;
    const parsed = new URL(withScheme);
    return parsed.host || 'Remote Worker';
  } catch {
    return rawUrl.trim() || 'Remote Worker';
  }
}

/**
 * Pure capability preview mirroring `resolveNativeVerifyBackend` so the drawer
 * displays why `Auto` resolves to `Local Mac`, `XenoCI`, or `BYO Remote`, or
 * why the neutral dual-option setup card is shown.
 */
export function resolveEffectiveBackendPreview(
  selected: NativeBackendProvider,
  health: DaemonHealthResponse | null,
  remoteUrl = ''
): BackendResolutionPreview {
  const caps = health?.capabilities ?? {
    localXcode: false,
    xenociBox: false,
    remoteWorkerConfigured: false,
  };
  const xenociAuthHint = caps.xenociAuthHint;
  const hasRemote = caps.remoteWorkerConfigured || remoteUrl.trim().length > 0;
  const capabilities = {
    local: Boolean(caps.localXcode),
    xenoci: Boolean(caps.xenociBox),
    remote: hasRemote,
  };

  if (!health) {
    return {
      selected,
      resolved: null,
      label: 'Daemon offline',
      reason: 'Connect a local OpenPeach daemon to detect Xcode, XenoCI Box, or BYO remote workers.',
      needsSetup: false,
      xenociAuthHint,
      capabilities,
    };
  }

  if (selected === 'local') {
    if (capabilities.local) {
      return {
        selected,
        resolved: 'local',
        label: 'Local Mac',
        reason: `macOS Xcode & simctl ready (${health.platform}/${health.arch}).`,
        needsSetup: false,
        xenociAuthHint,
        capabilities,
      };
    }
    return {
      selected,
      resolved: null,
      label: 'Local Mac unavailable',
      reason:
        health.platform === 'darwin'
          ? 'Xcode Command Line Tools / simctl not detected on this Mac. Use XenoCI or a BYO Remote Mac.'
          : `Local Xcode requires macOS (host is ${health.platform}). Use XenoCI or a BYO Remote Mac.`,
      needsSetup: true,
      xenociAuthHint,
      capabilities,
    };
  }

  if (selected === 'xenoci') {
    if (capabilities.xenoci) {
      const reason =
        xenociAuthHint === 'env-token'
          ? 'XenoCI Box CLI (`box`) and API token detected — ready for managed native iOS builds.'
          : xenociAuthHint === 'cli-installed'
            ? 'XenoCI Box CLI (`box`) installed — verify login (`box login` or `XENOCI_API_KEY`) before building.'
            : 'XenoCI Box CLI (`box`) detected and ready for managed native iOS builds.';
      return {
        selected,
        resolved: 'xenoci',
        label: 'XenoCI (Mac mini M4)',
        reason,
        needsSetup: false,
        xenociAuthHint,
        capabilities,
      };
    }
    const missingReason =
      xenociAuthHint === 'missing'
        ? 'XenoCI Box CLI (`box`) is missing — install `@xenoci/box` or connect a BYO Remote Mac.'
        : 'XenoCI Box CLI (`box`) is not installed yet. Install `@xenoci/box` or connect a BYO Remote Mac.';
    return {
      selected,
      resolved: null,
      label: 'XenoCI setup required',
      reason: missingReason,
      needsSetup: true,
      xenociAuthHint,
      capabilities,
    };
  }

  if (selected === 'remote') {
    if (capabilities.remote) {
      return {
        selected,
        resolved: 'remote',
        label: 'BYO Remote Mac',
        reason: 'Remote OpenPeach Mac worker configured.',
        needsSetup: false,
        xenociAuthHint,
        capabilities,
      };
    }
    return {
      selected,
      resolved: null,
      label: 'BYO Remote URL required',
      reason: 'Enter your `openpeach worker` URL and token below, or use XenoCI Managed Mac.',
      needsSetup: true,
      xenociAuthHint,
      capabilities,
    };
  }

  // Auto routing preview
  if (remoteUrl.trim().length > 0) {
    return {
      selected,
      resolved: 'remote',
      label: 'Auto -> BYO Remote',
      reason: 'Auto selected BYO Remote because a worker URL is configured.',
      needsSetup: false,
      xenociAuthHint,
      capabilities,
    };
  }
  if (capabilities.local) {
    return {
      selected,
      resolved: 'local',
      label: 'Auto -> Local Mac',
      reason: 'Auto detected local macOS Xcode & simctl on this host.',
      needsSetup: false,
      xenociAuthHint,
      capabilities,
    };
  }
  if (capabilities.xenoci) {
    const autoXenociReason =
      xenociAuthHint === 'env-token'
        ? 'Auto selected XenoCI Box (`@xenoci/box`, API token ready) for managed native iOS verification.'
        : xenociAuthHint === 'cli-installed'
          ? 'Auto selected XenoCI Box (`@xenoci/box`, CLI installed — verify login if needed) for managed native iOS verification.'
          : 'Auto selected XenoCI Box (`@xenoci/box`) for managed native iOS verification.';
    return {
      selected,
      resolved: 'xenoci',
      label: 'Auto -> XenoCI',
      reason: autoXenociReason,
      needsSetup: false,
      xenociAuthHint,
      capabilities,
    };
  }
  if (caps.remoteWorkerConfigured) {
    return {
      selected,
      resolved: 'remote',
      label: 'Auto -> BYO Remote',
      reason: 'Auto selected configured BYO Remote Mac worker.',
      needsSetup: false,
      xenociAuthHint,
      capabilities,
    };
  }
  return {
    selected,
    resolved: null,
    label: 'Setup required',
    reason:
      xenociAuthHint === 'missing'
        ? 'No local Xcode, XenoCI Box CLI (missing), or BYO Remote Mac worker detected on this host.'
        : 'No local Xcode, XenoCI Box CLI, or BYO Remote Mac worker detected on this host.',
    needsSetup: true,
    xenociAuthHint,
    capabilities,
  };
}

function isImageArtifactName(name: string): boolean {
  return /\.(png|jpe?g|webp|gif)$/i.test(name.trim());
}

export class NativeBuildController {
  readonly daemonClient: DaemonClient;
  readonly directWorkerClient: DirectWorkerClient;
  private state: NativeBuildState;
  private readonly listeners = new Set<NativeBuildListener>();
  private readonly unsubDaemon: () => void;
  private remoteToken = '';
  private activeAbort: AbortController | null = null;
  private runGeneration = 0;
  private timerHandle: ReturnType<typeof setInterval> | null = null;
  private runStartedAtMs = 0;

  constructor(
    daemonClient: DaemonClient = createDaemonClient(),
    directWorkerClient: DirectWorkerClient = createDirectWorkerClient()
  ) {
    this.daemonClient = daemonClient;
    this.directWorkerClient = directWorkerClient;
    const daemonState = daemonClient.getState();
    const hideLocalBackend = computeHideLocalBackend(daemonState.health);
    this.state = {
      drawerOpen: false,
      hideLocalBackend,
      selectedBackend: 'auto',
      remoteUrl: directWorkerClient.getState().baseUrl ?? '',
      profiles: [],
      selectedProfileId: null,
      remoteTestStatus: 'idle',
      remoteTestMessage: null,
      remoteTestResult: null,
      runStatus: 'idle',
      activeJobId: null,
      resolvedBackend: null,
      steps: createInitialSteps(),
      elapsedMs: 0,
      logs: [],
      screenshotUrl: null,
      screenshotName: null,
      report: null,
      errorExcerpt: null,
      daemon: daemonState,
      backendPreview: resolveEffectiveBackendPreview(
        'auto',
        daemonState.health,
        directWorkerClient.getState().baseUrl ?? ''
      ),
    };

    this.unsubDaemon = daemonClient.subscribe((nextDaemon) => {
      const nextHideLocal = computeHideLocalBackend(nextDaemon.health);
      const nextSelectedBackend: NativeBackendProvider =
        nextHideLocal && this.state.selectedBackend === 'local'
          ? 'auto'
          : this.state.selectedBackend;
      const disconnected = nextDaemon.status !== 'connected';
      this.patchState({
        daemon: nextDaemon,
        hideLocalBackend: nextHideLocal,
        selectedBackend: nextSelectedBackend,
        profiles: disconnected ? [] : this.state.profiles,
        selectedProfileId: disconnected ? null : this.state.selectedProfileId,
        backendPreview: resolveEffectiveBackendPreview(
          nextSelectedBackend,
          nextDaemon.health,
          this.state.remoteUrl
        ),
      });
    });
  }

  getState(): NativeBuildState {
    return {
      ...this.state,
      profiles: this.state.profiles.map((p) => ({ ...p })),
      remoteTestResult: this.state.remoteTestResult ? { ...this.state.remoteTestResult } : null,
      steps: { ...this.state.steps },
      logs: this.state.logs.slice(),
      daemon: this.daemonClient.getState(),
      backendPreview: {
        ...this.state.backendPreview,
        capabilities: { ...this.state.backendPreview.capabilities },
      },
    };
  }

  subscribe(listener: NativeBuildListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private patchState(patch: Partial<NativeBuildState>): void {
    this.state = { ...this.state, ...patch };
    const snap = this.getState();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  setDrawerOpen(open: boolean): void {
    if (this.state.drawerOpen === open) return;
    this.patchState({ drawerOpen: open });
  }

  toggleDrawer(): boolean {
    const next = !this.state.drawerOpen;
    this.setDrawerOpen(next);
    return next;
  }

  setBackend(backend: NativeBackendProvider): void {
    const effectiveBackend: NativeBackendProvider =
      this.state.hideLocalBackend && backend === 'local' ? 'auto' : backend;
    this.patchState({
      selectedBackend: effectiveBackend,
      backendPreview: resolveEffectiveBackendPreview(
        effectiveBackend,
        this.state.daemon.health,
        this.state.remoteUrl
      ),
    });
  }

  setRemoteConfig(url: string, token: string): void {
    this.remoteToken = token.trim();
    const trimmedUrl = url.trim();
    this.patchState({
      remoteUrl: trimmedUrl,
      backendPreview: resolveEffectiveBackendPreview(
        this.state.selectedBackend,
        this.state.daemon.health,
        trimmedUrl
      ),
    });
  }

  async loadRemoteProfiles(signal?: AbortSignal): Promise<DaemonRemoteProfileSummary[]> {
    if (this.daemonClient.getState().status !== 'connected') {
      this.patchState({ profiles: [], selectedProfileId: null });
      return [];
    }
    const res = await this.daemonClient.listRemoteProfiles(signal);
    const profiles = Array.isArray(res.profiles) ? res.profiles : [];
    const stillExists =
      this.state.selectedProfileId !== null &&
      profiles.some((p) => p.id === this.state.selectedProfileId);
    this.patchState({
      profiles,
      selectedProfileId: stillExists ? this.state.selectedProfileId : null,
    });
    return profiles;
  }

  selectProfile(profileId: string | null): void {
    const nextId = profileId && profileId.trim().length > 0 ? profileId.trim() : null;
    if (!nextId) {
      this.patchState({ selectedProfileId: null });
      return;
    }
    const matched = this.state.profiles.find((p) => p.id === nextId);
    if (!matched) {
      this.patchState({ selectedProfileId: null });
      return;
    }
    // Clear in-memory raw token so daemon uses its 0o600 stored token unless overridden
    this.remoteToken = '';
    this.patchState({
      selectedProfileId: matched.id,
      remoteUrl: matched.url,
      remoteTestStatus: 'idle',
      remoteTestMessage: null,
      remoteTestResult: null,
      backendPreview: resolveEffectiveBackendPreview(
        this.state.selectedBackend,
        this.state.daemon.health,
        matched.url
      ),
    });
  }

  async saveProfile(
    opts: { id?: string; name?: string; url?: string; token?: string } = {},
    signal?: AbortSignal
  ): Promise<DaemonRemoteProfileSummary | null> {
    if (this.daemonClient.getState().status !== 'connected') {
      return null;
    }
    const url = (opts.url ?? this.state.remoteUrl).trim();
    if (!url) {
      return null;
    }
    const name = (opts.name ?? '').trim() || deriveProfileName(url);
    const token = (opts.token ?? this.remoteToken).trim() || undefined;
    const id = opts.id ?? this.state.selectedProfileId ?? undefined;

    const saved = await this.daemonClient.saveRemoteProfile(
      { id, name, url, token },
      signal
    );

    let nextProfiles = this.state.profiles.filter((p) => p.id !== saved.id).concat(saved);
    try {
      const list = await this.daemonClient.listRemoteProfiles(signal);
      if (Array.isArray(list.profiles)) {
        nextProfiles = list.profiles;
      }
    } catch {
      // Keep locally merged list if refresh fails
    }

    this.patchState({
      profiles: nextProfiles,
      selectedProfileId: saved.id,
      remoteUrl: saved.url,
      backendPreview: resolveEffectiveBackendPreview(
        this.state.selectedBackend,
        this.state.daemon.health,
        saved.url
      ),
    });
    return saved;
  }

  async deleteProfile(id?: string, signal?: AbortSignal): Promise<boolean> {
    if (this.daemonClient.getState().status !== 'connected') {
      return false;
    }
    const targetId = (id ?? this.state.selectedProfileId ?? '').trim();
    if (!targetId) {
      return false;
    }
    await this.daemonClient.deleteRemoteProfile(targetId, signal);

    let nextProfiles = this.state.profiles.filter((p) => p.id !== targetId);
    try {
      const list = await this.daemonClient.listRemoteProfiles(signal);
      if (Array.isArray(list.profiles)) {
        nextProfiles = list.profiles;
      }
    } catch {
      // Keep locally filtered list if refresh fails
    }

    const nextSelected =
      this.state.selectedProfileId === targetId ? null : this.state.selectedProfileId;
    this.patchState({
      profiles: nextProfiles,
      selectedProfileId: nextSelected,
    });
    return true;
  }

  async testRemoteConnection(signal?: AbortSignal): Promise<DaemonRemoteTestResponse> {
    this.patchState({
      remoteTestStatus: 'testing',
      remoteTestMessage: 'Testing connection...',
      remoteTestResult: null,
    });

    const daemonConnected = this.daemonClient.getState().status === 'connected';
    let result: DaemonRemoteTestResponse;

    if (daemonConnected) {
      const remoteUrl = this.state.remoteUrl.trim();
      const profileId = this.state.selectedProfileId || undefined;
      if (!remoteUrl && !profileId) {
        result = {
          ok: false,
          latencyMs: 0,
          error: 'Enter a remote worker URL or select a saved profile.',
        };
      } else {
        try {
          result = await this.daemonClient.testRemoteWorker(
            {
              remoteUrl,
              remoteToken: this.remoteToken || undefined,
              profileId,
            },
            signal
          );
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err);
          result = {
            ok: false,
            latencyMs: 0,
            error: sanitizeTokenFromText(rawMsg, this.remoteToken),
          };
        }
      }
    } else {
      const remoteUrl = this.state.remoteUrl.trim();
      if (remoteUrl) {
        try {
          this.directWorkerClient.configure(remoteUrl, this.remoteToken, { persist: true });
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err);
          result = {
            ok: false,
            latencyMs: 0,
            error: sanitizeTokenFromText(rawMsg, this.remoteToken),
          };
          const msg = formatRemoteTestStatusMessage(result, this.remoteToken);
          this.patchState({
            remoteTestStatus: 'error',
            remoteTestMessage: msg,
            remoteTestResult: { ...result, error: msg },
          });
          return { ...result, error: msg };
        }
      }
      result = await this.directWorkerClient.checkHealth(signal);
    }

    const sanitizedMessage = formatRemoteTestStatusMessage(result, this.remoteToken);
    const sanitizedResult: DaemonRemoteTestResponse = result.ok
      ? result
      : { ...result, error: sanitizedMessage };

    this.patchState({
      remoteTestStatus: result.ok ? 'ok' : 'error',
      remoteTestMessage: sanitizedMessage,
      remoteTestResult: sanitizedResult,
    });

    return sanitizedResult;
  }

  async recheckCapabilities(signal?: AbortSignal): Promise<DaemonHealthResponse | null> {
    const health = await this.daemonClient.refreshHealth(signal);
    if (health && this.daemonClient.getState().status === 'connected') {
      try {
        await this.loadRemoteProfiles(signal);
      } catch {
        // Best-effort profile refresh
      }
    }
    return health;
  }

  private startTimer(): void {
    this.stopTimer();
    this.runStartedAtMs = Date.now();
    this.timerHandle = setInterval(() => {
      if (this.state.runStatus !== 'running') {
        this.stopTimer();
        return;
      }
      this.patchState({ elapsedMs: Date.now() - this.runStartedAtMs });
    }, 100);
  }

  private stopTimer(): void {
    if (this.timerHandle !== null) {
      clearInterval(this.timerHandle);
      this.timerHandle = null;
    }
  }

  private advanceStep(step: NativeBuildStep): Record<NativeBuildStep, NativeBuildStepStatus> {
    const next = { ...this.state.steps };
    const targetIdx = NATIVE_BUILD_STEPS.indexOf(step);
    for (let i = 0; i < NATIVE_BUILD_STEPS.length; i++) {
      const key = NATIVE_BUILD_STEPS[i]!;
      if (i < targetIdx) {
        next[key] = 'done';
      } else if (i === targetIdx) {
        next[key] = 'active';
      }
    }
    return next;
  }

  private markActiveStepError(): Record<NativeBuildStep, NativeBuildStepStatus> {
    const next = { ...this.state.steps };
    let marked = false;
    for (const key of NATIVE_BUILD_STEPS) {
      if (next[key] === 'active') {
        next[key] = 'error';
        marked = true;
      }
    }
    if (!marked) {
      next.build = 'error';
    }
    return next;
  }

  private markAllStepsDone(): Record<NativeBuildStep, NativeBuildStepStatus> {
    return {
      upload: 'done',
      build: 'done',
      launch: 'done',
      grade: 'done',
    };
  }

  private appendLog(event: NativeVerifyProgressEvent): NativeBuildLogLine[] {
    const next = this.state.logs.concat({
      timestampMs: event.timestampMs || Date.now(),
      type: event.type,
      phase: event.phase,
      message: event.message,
    });
    if (next.length > MAX_LOG_LINES) {
      return next.slice(next.length - MAX_LOG_LINES);
    }
    return next;
  }

  private revokeBlobUrl(url: string | null): void {
    if (
      url &&
      url.startsWith('blob:') &&
      typeof URL !== 'undefined' &&
      typeof URL.revokeObjectURL === 'function'
    ) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revocation errors in stub environments
      }
    }
  }

  private setScreenshotArtifact(
    jobId: string,
    artifactName: string,
    blobUrl: string,
    signal: AbortSignal,
    generation: number
  ): void {
    if (generation !== this.runGeneration || signal.aborted || this.state.activeJobId !== jobId) {
      this.revokeBlobUrl(blobUrl);
      return;
    }
    const prev = this.state.screenshotUrl;
    if (prev && prev !== blobUrl) {
      this.revokeBlobUrl(prev);
    }
    this.patchState({
      screenshotUrl: blobUrl,
      screenshotName: artifactName,
    });
  }

  private async loadScreenshotArtifact(
    jobId: string,
    artifactName: string,
    signal: AbortSignal,
    generation: number
  ): Promise<void> {
    try {
      const blobUrl = await this.daemonClient.fetchArtifactBlobUrl(jobId, artifactName, signal);
      this.setScreenshotArtifact(jobId, artifactName, blobUrl, signal, generation);
    } catch {
      // Non-fatal: screenshot preview is best-effort
    }
  }

  private async loadDirectWorkerScreenshot(
    jobId: string,
    artifactName: string,
    signal: AbortSignal,
    generation: number
  ): Promise<void> {
    try {
      const blobUrl = await this.directWorkerClient.fetchArtifactBlobUrl(jobId, artifactName, signal);
      this.setScreenshotArtifact(jobId, artifactName, blobUrl, signal, generation);
    } catch {
      // Non-fatal: screenshot preview is best-effort
    }
  }

  /**
   * Attaches directly to an existing remote BYO `openpeach worker` job without a local daemon,
   * streaming NDJSON progress events, polling status, and loading screenshot artifacts.
   */
  async attachDirectWorkerJob(jobId: string): Promise<NativeVerifyReport | null> {
    const trimmedJobId = jobId.trim();
    if (!trimmedJobId) {
      this.patchState({
        runStatus: 'failed',
        errorExcerpt: 'Enter a remote worker Job ID to attach.',
      });
      return null;
    }
    if (this.state.runStatus === 'running') {
      return null;
    }

    const remoteUrl = this.state.remoteUrl.trim();
    if (!remoteUrl) {
      this.patchState({
        runStatus: 'failed',
        errorExcerpt: 'Enter a remote worker URL before attaching to a job.',
      });
      return null;
    }

    try {
      this.directWorkerClient.configure(remoteUrl, this.remoteToken, { persist: true });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Invalid remote worker URL';
      this.patchState({
        runStatus: 'failed',
        errorExcerpt: sanitizeTokenFromText(rawMsg, this.remoteToken),
      });
      return null;
    }

    const generation = ++this.runGeneration;
    const abort = new AbortController();
    this.activeAbort = abort;
    this.revokeBlobUrl(this.state.screenshotUrl);

    this.patchState({
      runStatus: 'running',
      activeJobId: trimmedJobId,
      resolvedBackend: 'remote',
      steps: { upload: 'done', build: 'active', launch: 'pending', grade: 'pending' },
      elapsedMs: 0,
      logs: [],
      screenshotUrl: null,
      screenshotName: null,
      report: null,
      errorExcerpt: null,
    });
    this.startTimer();

    try {
      // Verify job exists via authenticated GET /v1/jobs/:id before streaming
      await this.directWorkerClient.getJobStatus(trimmedJobId, abort.signal);

      let sawErrorEvent = false;
      let lastErrorMsg: string | null = null;
      let loadedScreenshot = false;

      const report = await this.directWorkerClient.streamJob(
        trimmedJobId,
        (event) => {
          const logs = this.appendLog(event);
          let steps = this.state.steps;
          const mappedStep = mapPhaseToStep(event.phase);
          if (mappedStep) {
            steps = this.advanceStep(mappedStep);
          }

          if (event.type === 'artifact' && event.artifactName && isImageArtifactName(event.artifactName)) {
            loadedScreenshot = true;
            void this.loadDirectWorkerScreenshot(trimmedJobId, event.artifactName, abort.signal, generation);
          }

          if (event.type === 'error') {
            sawErrorEvent = true;
            lastErrorMsg = sanitizeTokenFromText(event.message, this.remoteToken);
            steps = this.markActiveStepError();
          }

          this.patchState({
            logs,
            steps,
            elapsedMs: Date.now() - this.runStartedAtMs,
            errorExcerpt: event.type === 'error' ? lastErrorMsg : this.state.errorExcerpt,
          });
        },
        abort.signal
      );

      this.stopTimer();
      const finalElapsed = report?.totalDurationMs ?? Date.now() - this.runStartedAtMs;

      if (!loadedScreenshot && report?.artifacts) {
        const imageEntry = Object.keys(report.artifacts).find((k) => isImageArtifactName(k));
        if (imageEntry) {
          void this.loadDirectWorkerScreenshot(trimmedJobId, imageEntry, abort.signal, generation);
        }
      }

      if (report) {
        const passed = Boolean(report.passed) && !sawErrorEvent;
        const excerpt = !passed
          ? sanitizeTokenFromText(
              report.build?.stderrSnippet ||
                report.logs?.crashes?.[0] ||
                lastErrorMsg ||
                'Remote worker verification failed.',
              this.remoteToken
            )
          : null;
        this.patchState({
          runStatus: passed ? 'passed' : 'failed',
          steps: passed ? this.markAllStepsDone() : this.markActiveStepError(),
          elapsedMs: finalElapsed,
          report,
          errorExcerpt: excerpt,
        });
        return report;
      }

      if (sawErrorEvent) {
        this.patchState({
          runStatus: 'failed',
          steps: this.markActiveStepError(),
          elapsedMs: finalElapsed,
          errorExcerpt: lastErrorMsg || 'Remote worker job failed.',
        });
        return null;
      }

      this.patchState({
        runStatus: 'failed',
        steps: this.markActiveStepError(),
        elapsedMs: finalElapsed,
        errorExcerpt: 'Remote worker stream ended without a verification report.',
      });
      return null;
    } catch (err) {
      this.stopTimer();
      const isAbort =
        abort.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError');
      if (isAbort) {
        this.patchState({
          runStatus: 'cancelled',
          elapsedMs: Date.now() - this.runStartedAtMs,
          errorExcerpt: 'Remote job stream cancelled.',
        });
        return null;
      }
      const message = sanitizeTokenFromText(
        err instanceof Error ? err.message : String(err),
        this.remoteToken
      );
      this.patchState({
        runStatus: 'failed',
        steps: this.markActiveStepError(),
        elapsedMs: Date.now() - this.runStartedAtMs,
        errorExcerpt: message,
      });
      return null;
    } finally {
      if (this.activeAbort === abort) {
        this.activeAbort = null;
      }
    }
  }

  /**
   * Starts a native iOS build/verify job against the connected daemon and
   * consumes the live NDJSON event stream until completion, failure, or cancellation.
   */
  async runBuild(opts: { projectId?: string; scheme?: string; device?: string; profile?: boolean } = {}): Promise<NativeVerifyReport | null> {
    if (this.state.runStatus === 'running') {
      return null;
    }

    const daemonState = this.daemonClient.getState();
    if (daemonState.status !== 'connected') {
      this.patchState({
        runStatus: 'failed',
        errorExcerpt: 'Connect a local OpenPeach daemon before running a native iOS build.',
      });
      return null;
    }

    const generation = ++this.runGeneration;
    const abort = new AbortController();
    this.activeAbort = abort;
    this.revokeBlobUrl(this.state.screenshotUrl);

    this.patchState({
      runStatus: 'running',
      activeJobId: null,
      resolvedBackend: null,
      steps: { upload: 'active', build: 'pending', launch: 'pending', grade: 'pending' },
      elapsedMs: 0,
      logs: [],
      screenshotUrl: null,
      screenshotName: null,
      report: null,
      errorExcerpt: null,
    });
    this.startTimer();

    try {
      const startRes = await this.daemonClient.startNativeVerify(
        {
          projectId: opts.projectId ?? daemonState.activeProjectId ?? undefined,
          backend: this.state.selectedBackend,
          scheme: opts.scheme,
          device: opts.device,
          remoteUrl: this.state.remoteUrl || undefined,
          remoteToken: this.remoteToken || undefined,
          remoteProfileId: this.state.selectedProfileId || undefined,
          profile: opts.profile,
        },
        abort.signal
      );

      this.patchState({
        activeJobId: startRes.jobId,
        resolvedBackend: startRes.resolvedBackend,
      });

      let sawErrorEvent = false;
      let lastErrorMsg: string | null = null;
      let loadedScreenshot = false;

      const report = await this.daemonClient.streamNativeVerify(
        startRes.jobId,
        (event) => {
          const logs = this.appendLog(event);
          let steps = this.state.steps;
          const mappedStep = mapPhaseToStep(event.phase);
          if (mappedStep) {
            steps = this.advanceStep(mappedStep);
          }

          if (event.type === 'artifact' && event.artifactName && isImageArtifactName(event.artifactName)) {
            loadedScreenshot = true;
            void this.loadScreenshotArtifact(startRes.jobId, event.artifactName, abort.signal, generation);
          }

          if (event.type === 'error') {
            sawErrorEvent = true;
            lastErrorMsg = event.message;
            steps = this.markActiveStepError();
          }

          this.patchState({
            logs,
            steps,
            elapsedMs: Date.now() - this.runStartedAtMs,
            errorExcerpt: event.type === 'error' ? event.message : this.state.errorExcerpt,
          });
        },
        abort.signal
      );

      this.stopTimer();
      const finalElapsed = report?.totalDurationMs ?? Date.now() - this.runStartedAtMs;

      if (!loadedScreenshot && report?.artifacts) {
        const imageEntry = Object.keys(report.artifacts).find((k) => isImageArtifactName(k));
        if (imageEntry) {
          void this.loadScreenshotArtifact(startRes.jobId, imageEntry, abort.signal, generation);
        }
      }

      if (report) {
        const passed = Boolean(report.passed) && !sawErrorEvent;
        const excerpt =
          !passed
            ? report.build?.stderrSnippet ||
              report.logs?.crashes?.[0] ||
              lastErrorMsg ||
              'Native iOS verification failed.'
            : null;
        this.patchState({
          runStatus: passed ? 'passed' : 'failed',
          steps: passed ? this.markAllStepsDone() : this.markActiveStepError(),
          elapsedMs: finalElapsed,
          report,
          errorExcerpt: excerpt,
        });
        return report;
      }

      if (abort.signal.aborted) {
        this.patchState({
          runStatus: 'cancelled',
          elapsedMs: finalElapsed,
          errorExcerpt: 'Native build cancelled.',
        });
        return null;
      }

      this.patchState({
        runStatus: 'failed',
        steps: this.markActiveStepError(),
        elapsedMs: finalElapsed,
        errorExcerpt:
          lastErrorMsg || 'Native build stream ended unexpectedly without a completion report.',
      });
      return null;
    } catch (err) {
      this.stopTimer();
      const isAbort =
        abort.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError');
      if (isAbort) {
        this.patchState({
          runStatus: 'cancelled',
          elapsedMs: Date.now() - this.runStartedAtMs,
          errorExcerpt: 'Native build cancelled.',
        });
        return null;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.patchState({
        runStatus: 'failed',
        steps: this.markActiveStepError(),
        elapsedMs: Date.now() - this.runStartedAtMs,
        errorExcerpt: message,
      });
      return null;
    } finally {
      if (this.activeAbort === abort) {
        this.activeAbort = null;
      }
    }
  }

  async cancelBuild(): Promise<void> {
    if (this.state.runStatus !== 'running') {
      return;
    }
    const generation = this.runGeneration;
    const jobId = this.state.activeJobId;
    if (this.activeAbort) {
      this.activeAbort.abort();
    }
    this.stopTimer();
    if (jobId && this.daemonClient.getState().status === 'connected') {
      try {
        await this.daemonClient.cancelNativeVerify(jobId);
      } catch {
        // Best-effort cancellation on daemon
      }
    }
    if (generation === this.runGeneration && this.state.runStatus === 'running') {
      this.patchState({
        runStatus: 'cancelled',
        elapsedMs: this.runStartedAtMs > 0 ? Date.now() - this.runStartedAtMs : this.state.elapsedMs,
        errorExcerpt: 'Native build cancelled.',
      });
    }
  }

  dispose(): void {
    this.runGeneration += 1;
    this.stopTimer();
    this.activeAbort?.abort();
    this.revokeBlobUrl(this.state.screenshotUrl);
    this.unsubDaemon();
    this.listeners.clear();
  }
}

export function createNativeBuildController(
  daemonClient?: DaemonClient,
  directWorkerClient?: DirectWorkerClient
): NativeBuildController {
  return new NativeBuildController(daemonClient, directWorkerClient);
}

export interface MountNativeBuildStudioOptions {
  doc?: Document;
  daemonClient?: DaemonClient;
  directWorkerClient?: DirectWorkerClient;
  controller?: NativeBuildController;
  autoConnect?: boolean;
  clipboard?: { writeText: (text: string) => Promise<void> };
  onProjectActivated?: (projectId: string) => void;
  onDaemonConnected?: (state: DaemonClientState) => void;
}

export interface MountedNativeBuildStudio {
  daemonClient: DaemonClient;
  controller: NativeBuildController;
  dispose: () => void;
}

/**
 * Mounts `#project-switcher`, `#daemon-pairing-popover`, `#btn-toggle-native-build`,
 * and `#native-build-drawer` onto the Studio DOM.
 */
export function mountNativeBuildStudio(
  options: MountNativeBuildStudioOptions = {}
): MountedNativeBuildStudio {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const daemonClient = options.daemonClient ?? createDaemonClient();
  const controller =
    options.controller ?? createNativeBuildController(daemonClient, options.directWorkerClient);
  const cleanups: Array<() => void> = [];

  if (!doc) {
    return {
      daemonClient,
      controller,
      dispose: () => controller.dispose(),
    };
  }

  const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    doc.getElementById(id) as T | null;

  const projectSwitcherEl = byId<HTMLElement>('project-switcher');
  const projectSelectEl = byId<HTMLSelectElement>('project-selector');

  const btnDaemonPair = byId<HTMLButtonElement>('btn-daemon-pair');
  const daemonPopoverEl = byId<HTMLElement>('daemon-pairing-popover');
  const daemonPairStatusEl = byId<HTMLElement>('daemon-pair-status');
  const daemonPairUrlInput = byId<HTMLInputElement>('daemon-pair-url');
  const daemonPairTokenInput = byId<HTMLInputElement>('daemon-pair-token');
  const btnDaemonConnect = byId<HTMLButtonElement>('btn-daemon-connect');
  const btnDaemonDisconnect = byId<HTMLButtonElement>('btn-daemon-disconnect');
  const daemonPairErrorEl = byId<HTMLElement>('daemon-pair-error');

  const btnToggleDrawer = byId<HTMLButtonElement>('btn-toggle-native-build');
  const btnCloseDrawer = byId<HTMLButtonElement>('btn-close-native-build');
  const drawerEl = byId<HTMLElement>('native-build-drawer');
  const connBadgeEl = byId<HTMLElement>('native-build-conn-badge');
  const offlineBannerEl = byId<HTMLElement>('native-build-offline-banner');
  const btnOpenPairingFromDrawer = byId<HTMLButtonElement>('btn-native-open-pairing');
  const backendSelectorEl = byId<HTMLElement>('native-backend-selector');
  const capabilityNoteEl = byId<HTMLElement>('native-backend-capability-note');
  const remoteFieldsEl = byId<HTMLElement>('native-remote-fields');
  const remoteUrlInput = byId<HTMLInputElement>('native-remote-url');
  const remoteTokenInput = byId<HTMLInputElement>('native-remote-token');

  // Optional Wave 2/3 Native UX controls (defensively wired; may not exist in DOM yet)
  const remoteProfileSelectEl = byId<HTMLSelectElement>('native-remote-profile-select');
  const btnRemoteSave = byId<HTMLButtonElement>('btn-native-remote-save');
  const btnRemoteDelete = byId<HTMLButtonElement>('btn-native-remote-delete');
  const btnRemoteTest = byId<HTMLButtonElement>('btn-native-remote-test');
  const remoteTestStatusEl = byId<HTMLElement>('native-remote-test-status');
  const remoteJobIdInput = byId<HTMLInputElement>('native-remote-job-id');
  const btnRemoteAttach = byId<HTMLButtonElement>('btn-native-remote-attach');
  const btnRecheck = byId<HTMLButtonElement>('btn-native-recheck');

  const btnRun = byId<HTMLButtonElement>('btn-native-build-run');
  const btnCancel = byId<HTMLButtonElement>('btn-native-build-cancel');
  const timerEl = byId<HTMLElement>('native-build-timer');
  const setupCardEl = byId<HTMLElement>('native-build-setup-card');
  const stepperEl = byId<HTMLElement>('native-build-stepper');
  const summaryEl = byId<HTMLElement>('native-build-summary');
  const summaryStatusEl = byId<HTMLElement>('native-build-summary-status');
  const summaryMetaEl = byId<HTMLElement>('native-build-summary-meta');
  const errorExcerptEl = byId<HTMLElement>('native-build-error-excerpt');
  const screenshotWrapEl = byId<HTMLElement>('native-build-screenshot-wrap');
  const screenshotImgEl = byId<HTMLImageElement>('native-build-screenshot');
  const logEl = byId<HTMLElement>('native-build-log');

  let pairingPopoverOpen = false;
  const setPairingPopoverOpen = (open: boolean) => {
    pairingPopoverOpen = open;
    if (daemonPopoverEl) {
      daemonPopoverEl.classList.toggle('visible', open);
      daemonPopoverEl.setAttribute('aria-hidden', open ? 'false' : 'true');
    }
    if (btnDaemonPair) {
      btnDaemonPair.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
  };

  const render = (state: NativeBuildState) => {
    const { daemon, backendPreview } = state;

    // 1. Project Switcher (hidden cleanly when single-project / static / offline)
    if (projectSwitcherEl && projectSelectEl) {
      const showSwitcher = daemon.status === 'connected' && daemon.projects.length > 1;
      projectSwitcherEl.hidden = !showSwitcher;
      if (showSwitcher) {
        const existingValues = Array.from(projectSelectEl.options).map((o) => o.value).join('|');
        const nextValues = daemon.projects.map((p) => p.id).join('|');
        if (existingValues !== nextValues) {
          projectSelectEl.innerHTML = '';
          for (const proj of daemon.projects) {
            const opt = doc.createElement('option');
            opt.value = proj.id;
            opt.textContent = proj.name;
            projectSelectEl.appendChild(opt);
          }
        }
        if (daemon.activeProjectId && projectSelectEl.value !== daemon.activeProjectId) {
          projectSelectEl.value = daemon.activeProjectId;
        }
      }
    }

    // 2. Daemon Pairing Button & Popover Status
    if (btnDaemonPair) {
      btnDaemonPair.dataset.daemonStatus = daemon.status;
      btnDaemonPair.classList.toggle('daemon-connected', daemon.status === 'connected');
    }
    if (daemonPairStatusEl) {
      daemonPairStatusEl.dataset.status = daemon.status;
      daemonPairStatusEl.textContent =
        daemon.status === 'connected'
          ? `Connected (${daemon.mode === 'direct' ? 'Direct Local' : 'Hosted Bridge'})`
          : daemon.status === 'connecting'
            ? 'Connecting...'
            : daemon.status === 'unauthorized'
              ? 'Token Rejected'
              : 'Offline';
    }
    if (daemonPairUrlInput && !daemonPairUrlInput.value) {
      daemonPairUrlInput.value = daemon.baseUrl || `http://${DEFAULT_DAEMON_HOST}:${DEFAULT_DAEMON_PORT}`;
    }
    if (daemonPairErrorEl) {
      daemonPairErrorEl.textContent = daemon.error || '';
    }
    if (btnDaemonDisconnect) {
      btnDaemonDisconnect.hidden = !daemon.hasToken && daemon.status !== 'connected';
    }

    // 3. Drawer open/close state
    if (drawerEl) {
      drawerEl.classList.toggle('open', state.drawerOpen);
      drawerEl.setAttribute('aria-hidden', state.drawerOpen ? 'false' : 'true');
    }
    if (btnToggleDrawer) {
      btnToggleDrawer.setAttribute('aria-expanded', state.drawerOpen ? 'true' : 'false');
      btnToggleDrawer.classList.toggle('active', state.drawerOpen);
    }

    // 4. Connection badge & offline banner inside drawer
    if (connBadgeEl) {
      connBadgeEl.dataset.status = daemon.status;
      connBadgeEl.textContent =
        daemon.status === 'connected'
          ? backendPreview.label
          : daemon.status === 'connecting'
            ? 'Connecting'
            : daemon.status === 'unauthorized'
              ? 'Auth Required'
              : 'Offline';
    }
    if (offlineBannerEl) {
      offlineBannerEl.hidden = daemon.status === 'connected';
    }

    // 5. Segmented Backend Selector + capability badges + OS-aware visibility
    if (backendSelectorEl) {
      const buttons = backendSelectorEl.querySelectorAll<HTMLButtonElement>('[data-backend]');
      for (const btn of Array.from(buttons)) {
        const key = btn.dataset.backend as NativeBackendProvider;
        if (key === 'local') {
          // OS-aware visibility: hide via `hidden` attribute on non-macOS hosts (never remove from DOM)
          btn.hidden = state.hideLocalBackend;
        }
        const isActive = key === state.selectedBackend;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
        const capDot = btn.querySelector<HTMLElement>('.backend-cap-dot');
        if (capDot) {
          let avail: boolean;
          if (key === 'auto') {
            avail =
              backendPreview.capabilities.local ||
              backendPreview.capabilities.xenoci ||
              backendPreview.capabilities.remote;
          } else if (key === 'local') {
            avail = backendPreview.capabilities.local;
          } else if (key === 'xenoci') {
            avail = backendPreview.capabilities.xenoci;
          } else {
            avail = backendPreview.capabilities.remote;
          }
          capDot.dataset.available = daemon.status === 'connected' && avail ? 'true' : 'false';
        }
      }
    }
    if (capabilityNoteEl) {
      capabilityNoteEl.textContent = backendPreview.reason;
    }

    // 6. BYO Remote inputs, profiles & connection tester
    if (remoteFieldsEl) {
      remoteFieldsEl.hidden = state.selectedBackend !== 'remote';
    }
    if (remoteProfileSelectEl) {
      remoteProfileSelectEl.disabled = daemon.status !== 'connected';
      const existingValues = Array.from(remoteProfileSelectEl.options)
        .map((o) => `${o.value}:${o.textContent}`)
        .join('|');
      const nextEntries: Array<{ value: string; label: string }> = [
        { value: '', label: 'Manual / Custom' },
        ...state.profiles.map((p) => ({
          value: p.id,
          label: p.hasToken ? `${p.name} (saved)` : p.name,
        })),
      ];
      const nextValues = nextEntries.map((e) => `${e.value}:${e.label}`).join('|');
      if (existingValues !== nextValues) {
        remoteProfileSelectEl.innerHTML = '';
        for (const entry of nextEntries) {
          const opt = doc.createElement('option');
          opt.value = entry.value;
          opt.textContent = entry.label;
          remoteProfileSelectEl.appendChild(opt);
        }
      }
      const desiredVal = state.selectedProfileId ?? '';
      if (remoteProfileSelectEl.value !== desiredVal) {
        remoteProfileSelectEl.value = desiredVal;
      }
    }
    if (btnRemoteSave) {
      btnRemoteSave.disabled = daemon.status !== 'connected' || state.remoteUrl.trim().length === 0;
    }
    if (btnRemoteDelete) {
      btnRemoteDelete.disabled = daemon.status !== 'connected' || !state.selectedProfileId;
    }
    if (btnRemoteTest) {
      const canTest =
        state.remoteTestStatus !== 'testing' &&
        (state.remoteUrl.trim().length > 0 ||
          (daemon.status === 'connected' && Boolean(state.selectedProfileId)));
      btnRemoteTest.disabled = !canTest;
    }
    if (remoteTestStatusEl) {
      remoteTestStatusEl.dataset.status = state.remoteTestStatus;
      remoteTestStatusEl.hidden = !state.remoteTestMessage;
      // Strict textContent rendering (never innerHTML)
      remoteTestStatusEl.textContent = state.remoteTestMessage ?? '';
    }
    if (btnRemoteAttach) {
      const hasJobId = Boolean(remoteJobIdInput?.value.trim());
      const canAttach =
        state.runStatus !== 'running' &&
        state.remoteUrl.trim().length > 0 &&
        hasJobId;
      btnRemoteAttach.disabled = !canAttach;
    }
    if (btnRecheck) {
      btnRecheck.disabled = !daemon.hasToken || daemon.status === 'connecting';
    }

    // 7. Setup Card (neutral dual-option XenoCI + BYO worker)
    if (setupCardEl) {
      setupCardEl.hidden = !(daemon.status === 'connected' && backendPreview.needsSetup);
    }

    // 8. Action buttons & Timer
    const isRunning = state.runStatus === 'running';
    if (btnRun) {
      btnRun.disabled = isRunning || daemon.status !== 'connected';
      btnRun.textContent = isRunning ? 'Building...' : 'Run Native iOS Build';
    }
    if (btnCancel) {
      btnCancel.disabled = !isRunning;
    }
    if (timerEl) {
      timerEl.textContent = formatElapsedDuration(state.elapsedMs);
    }

    // 9. Phase Stepper
    if (stepperEl) {
      const stepEls = stepperEl.querySelectorAll<HTMLElement>('[data-step]');
      for (const stepEl of Array.from(stepEls)) {
        const key = stepEl.dataset.step as NativeBuildStep;
        if (key in state.steps) {
          stepEl.dataset.status = state.steps[key];
        }
      }
    }

    // 10. Summary Card & Error Excerpt
    if (summaryEl) {
      const showSummary =
        state.runStatus === 'passed' ||
        state.runStatus === 'failed' ||
        state.runStatus === 'cancelled';
      summaryEl.hidden = !showSummary;
      summaryEl.dataset.status = state.runStatus;
    }
    if (summaryStatusEl) {
      summaryStatusEl.dataset.status = state.runStatus;
      summaryStatusEl.textContent =
        state.runStatus === 'passed'
          ? 'PASS'
          : state.runStatus === 'failed'
            ? 'FAIL'
            : state.runStatus === 'cancelled'
              ? 'CANCELLED'
              : 'IDLE';
    }
    if (summaryMetaEl) {
      const backendName = formatBackendDisplayName(
        state.report?.executionMode ?? state.resolvedBackend,
        state.report?.provider?.sponsor
      );
      const deviceName = state.report?.device?.name ? ` · ${state.report.device.name}` : '';
      summaryMetaEl.textContent = `${backendName}${deviceName} · ${formatElapsedDuration(state.elapsedMs)}`;
    }
    if (errorExcerptEl) {
      errorExcerptEl.hidden = !state.errorExcerpt;
      errorExcerptEl.textContent = state.errorExcerpt || '';
    }

    // 11. Screenshot Preview
    if (screenshotWrapEl && screenshotImgEl) {
      const hasShot = Boolean(state.screenshotUrl);
      screenshotWrapEl.hidden = !hasShot;
      if (hasShot && screenshotImgEl.src !== state.screenshotUrl) {
        screenshotImgEl.src = state.screenshotUrl!;
      }
    }

    // 12. NDJSON Log Feed
    if (logEl) {
      if (state.logs.length === 0) {
        logEl.textContent = 'Ready. Select a backend and run native iOS verification.';
      } else {
        logEl.textContent = state.logs
          .map((l) => {
            const tag = l.phase ? `[${l.phase}]` : `[${l.type}]`;
            return `${tag} ${l.message}`;
          })
          .join('\n');
        logEl.scrollTop = logEl.scrollHeight;
      }
    }
  };

  const unsubController = controller.subscribe(render);
  cleanups.push(unsubController);

  // Wire event listeners
  const on = <K extends keyof HTMLElementEventMap>(
    el: EventTarget | null,
    type: K | string,
    handler: EventListener
  ) => {
    if (!el) return;
    el.addEventListener(type, handler);
    cleanups.push(() => el.removeEventListener(type, handler));
  };

  on(btnToggleDrawer, 'click', () => {
    const nextOpen = controller.toggleDrawer();
    if (nextOpen) {
      // Close Mock Control Panel if open so right-rail drawers stay focused
      const mockPanel = byId('mock-control-panel');
      const mockBtn = byId('btn-toggle-mock-panel');
      if (mockPanel?.classList.contains('open')) {
        mockPanel.classList.remove('open');
        mockPanel.setAttribute('aria-hidden', 'true');
        mockBtn?.setAttribute('aria-expanded', 'false');
      }
    }
  });

  on(btnCloseDrawer, 'click', () => {
    controller.setDrawerOpen(false);
  });

  on(btnDaemonPair, 'click', (ev) => {
    ev.stopPropagation();
    setPairingPopoverOpen(!pairingPopoverOpen);
  });

  on(btnOpenPairingFromDrawer, 'click', (ev) => {
    ev.stopPropagation();
    setPairingPopoverOpen(true);
  });

  on(btnDaemonConnect, 'click', async () => {
    const url = daemonPairUrlInput?.value.trim() || `http://${DEFAULT_DAEMON_HOST}:${DEFAULT_DAEMON_PORT}`;
    const token = daemonPairTokenInput?.value.trim() || '';
    if (!token) {
      if (daemonPairErrorEl) {
        daemonPairErrorEl.textContent = 'Enter the pairing token from `openpeach daemon start`.';
      }
      return;
    }
    try {
      daemonClient.configure(url, token, { persist: true });
      if (daemonPairTokenInput) {
        daemonPairTokenInput.value = '';
      }
      const ok = await daemonClient.connect();
      if (ok) {
        void controller.loadRemoteProfiles().catch(() => {});
        setPairingPopoverOpen(false);
        options.onDaemonConnected?.(daemonClient.getState());
      }
    } catch (err) {
      if (daemonPairErrorEl) {
        daemonPairErrorEl.textContent = err instanceof Error ? err.message : String(err);
      }
    }
  });

  on(btnDaemonDisconnect, 'click', () => {
    daemonClient.disconnect({ clearStorage: true });
    setPairingPopoverOpen(false);
  });

  on(projectSelectEl, 'change', async () => {
    const nextId = projectSelectEl?.value;
    if (!nextId) return;
    try {
      await daemonClient.activateProject(nextId);
      options.onProjectActivated?.(nextId);
    } catch {
      // Errors surfaced via daemonClient state
    }
  });

  if (backendSelectorEl) {
    const buttons = backendSelectorEl.querySelectorAll<HTMLButtonElement>('[data-backend]');
    for (const btn of Array.from(buttons)) {
      on(btn, 'click', () => {
        const backend = btn.dataset.backend as NativeBackendProvider;
        if (backend) {
          controller.setBackend(backend);
        }
      });
    }
  }

  on(remoteUrlInput, 'input', () => {
    controller.setRemoteConfig(remoteUrlInput?.value ?? '', remoteTokenInput?.value ?? '');
  });
  on(remoteTokenInput, 'input', () => {
    controller.setRemoteConfig(remoteUrlInput?.value ?? '', remoteTokenInput?.value ?? '');
  });

  on(remoteProfileSelectEl, 'change', () => {
    const nextId = remoteProfileSelectEl?.value || null;
    controller.selectProfile(nextId);
    const nextState = controller.getState();
    if (remoteUrlInput && nextId) {
      remoteUrlInput.value = nextState.remoteUrl;
    }
    if (remoteTokenInput && nextId) {
      remoteTokenInput.value = '';
    }
  });

  on(btnRemoteSave, 'click', () => {
    void controller.saveProfile().catch(() => {});
  });

  on(btnRemoteDelete, 'click', () => {
    void controller.deleteProfile().catch(() => {});
  });

  on(btnRemoteTest, 'click', () => {
    void controller.testRemoteConnection();
  });

  const syncRemoteAttachDisabled = () => {
    if (!btnRemoteAttach) return;
    const st = controller.getState();
    btnRemoteAttach.disabled =
      st.runStatus === 'running' ||
      st.remoteUrl.trim().length === 0 ||
      !(remoteJobIdInput?.value.trim());
  };

  on(remoteJobIdInput, 'input', () => {
    syncRemoteAttachDisabled();
  });

  on(remoteJobIdInput, 'keydown', (ev) => {
    const ke = ev as KeyboardEvent;
    if (ke.key === 'Enter' && btnRemoteAttach && !btnRemoteAttach.disabled) {
      ke.preventDefault?.();
      void controller.attachDirectWorkerJob(remoteJobIdInput?.value ?? '');
    }
  });

  on(btnRemoteAttach, 'click', () => {
    void controller.attachDirectWorkerJob(remoteJobIdInput?.value ?? '');
  });

  on(btnRecheck, 'click', () => {
    void controller.recheckCapabilities();
  });

  // 1-click copy helper for `.daemon-cmd-hint` setup command blocks (defensive)
  if (typeof doc.querySelectorAll === 'function') {
    const hintBlocks = doc.querySelectorAll<HTMLElement>('.daemon-cmd-hint');
    for (const hint of Array.from(hintBlocks)) {
      const copyBtn =
        typeof hint.querySelector === 'function'
          ? hint.querySelector<HTMLButtonElement>('[data-copy-cmd], .btn-copy-cmd, button')
          : null;
      if (!copyBtn) continue;
      let resetTimer: ReturnType<typeof setTimeout> | null = null;
      const originalLabel = copyBtn.textContent || 'Copy';
      on(copyBtn, 'click', async (ev) => {
        ev.stopPropagation();
        const codeEl =
          typeof hint.querySelector === 'function' ? hint.querySelector<HTMLElement>('code') : null;
        const rawCmd =
          copyBtn.dataset.copyCmd ||
          hint.dataset.copyCmd ||
          codeEl?.textContent ||
          (hint.textContent || '').replace(originalLabel, '');
        const cmdText = extractCommandText(rawCmd);
        if (!cmdText) return;
        const ok = await copyTextToClipboard(cmdText, options.clipboard);
        if (ok) {
          copyBtn.dataset.copied = 'true';
          copyBtn.textContent = 'Copied';
          if (resetTimer !== null) clearTimeout(resetTimer);
          resetTimer = setTimeout(() => {
            copyBtn.dataset.copied = 'false';
            copyBtn.textContent = originalLabel;
            resetTimer = null;
          }, 1500);
        }
      });
      cleanups.push(() => {
        if (resetTimer !== null) {
          clearTimeout(resetTimer);
          resetTimer = null;
        }
      });
    }
  }

  on(btnRun, 'click', () => {
    void controller.runBuild();
  });

  on(btnCancel, 'click', () => {
    void controller.cancelBuild();
  });

  on(doc, 'keydown', (ev) => {
    const ke = ev as KeyboardEvent;
    if (ke.key === 'Escape' && pairingPopoverOpen) {
      setPairingPopoverOpen(false);
    }
  });

  on(doc, 'click', (ev) => {
    if (!pairingPopoverOpen || !daemonPopoverEl) return;
    const target = ev.target as Node | null;
    if (
      target &&
      !daemonPopoverEl.contains(target) &&
      !(btnDaemonPair && btnDaemonPair.contains(target))
    ) {
      setPairingPopoverOpen(false);
    }
  });

  // Initial render
  render(controller.getState());

  // Auto-connect if daemon credentials were detected
  if (options.autoConnect !== false && daemonClient.getState().hasToken) {
    void daemonClient.connect().then((ok) => {
      if (ok) {
        void controller.loadRemoteProfiles().catch(() => {});
        options.onDaemonConnected?.(daemonClient.getState());
      }
    });
  }

  return {
    daemonClient,
    controller,
    dispose: () => {
      for (const fn of cleanups) {
        fn();
      }
      controller.dispose();
    },
  };
}
