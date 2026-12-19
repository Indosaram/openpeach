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
  createDaemonClient,
  type DaemonClientState,
  type DaemonHealthResponse,
  type NativeBackendProvider,
  type NativeExecutionMode,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
} from './daemon-client.ts';

export const NATIVE_BUILD_STEPS = ['upload', 'build', 'launch', 'grade'] as const;
export type NativeBuildStep = (typeof NATIVE_BUILD_STEPS)[number];
export type NativeBuildStepStatus = 'pending' | 'active' | 'done' | 'error';
export type NativeBuildRunStatus = 'idle' | 'running' | 'passed' | 'failed' | 'cancelled';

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
  capabilities: {
    local: boolean;
    xenoci: boolean;
    remote: boolean;
  };
}

export interface NativeBuildState {
  drawerOpen: boolean;
  selectedBackend: NativeBackendProvider;
  remoteUrl: string;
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
      capabilities,
    };
  }

  if (selected === 'xenoci') {
    if (capabilities.xenoci) {
      return {
        selected,
        resolved: 'xenoci',
        label: 'XenoCI (Mac mini M4)',
        reason: 'XenoCI Box CLI (`box`) detected and ready for managed native iOS builds.',
        needsSetup: false,
        capabilities,
      };
    }
    return {
      selected,
      resolved: null,
      label: 'XenoCI setup required',
      reason: 'XenoCI Box CLI (`box`) is not installed yet. Install `@xenoci/box` or connect a BYO Remote Mac.',
      needsSetup: true,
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
        capabilities,
      };
    }
    return {
      selected,
      resolved: null,
      label: 'BYO Remote URL required',
      reason: 'Enter your `openpeach worker` URL and token below, or use XenoCI Managed Mac.',
      needsSetup: true,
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
      capabilities,
    };
  }
  if (capabilities.xenoci) {
    return {
      selected,
      resolved: 'xenoci',
      label: 'Auto -> XenoCI',
      reason: 'Auto selected XenoCI Box (`@xenoci/box`) for managed native iOS verification.',
      needsSetup: false,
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
      capabilities,
    };
  }
  return {
    selected,
    resolved: null,
    label: 'Setup required',
    reason: 'No local Xcode, XenoCI Box CLI, or BYO Remote Mac worker detected on this host.',
    needsSetup: true,
    capabilities,
  };
}

function isImageArtifactName(name: string): boolean {
  return /\.(png|jpe?g|webp|gif)$/i.test(name.trim());
}

export class NativeBuildController {
  readonly daemonClient: DaemonClient;
  private state: NativeBuildState;
  private readonly listeners = new Set<NativeBuildListener>();
  private readonly unsubDaemon: () => void;
  private remoteToken = '';
  private activeAbort: AbortController | null = null;
  private runGeneration = 0;
  private timerHandle: ReturnType<typeof setInterval> | null = null;
  private runStartedAtMs = 0;

  constructor(daemonClient: DaemonClient = createDaemonClient()) {
    this.daemonClient = daemonClient;
    const daemonState = daemonClient.getState();
    this.state = {
      drawerOpen: false,
      selectedBackend: 'auto',
      remoteUrl: '',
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
      backendPreview: resolveEffectiveBackendPreview('auto', daemonState.health, ''),
    };

    this.unsubDaemon = daemonClient.subscribe((nextDaemon) => {
      this.patchState({
        daemon: nextDaemon,
        backendPreview: resolveEffectiveBackendPreview(
          this.state.selectedBackend,
          nextDaemon.health,
          this.state.remoteUrl
        ),
      });
    });
  }

  getState(): NativeBuildState {
    return {
      ...this.state,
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
    this.patchState({
      selectedBackend: backend,
      backendPreview: resolveEffectiveBackendPreview(
        backend,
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

  private async loadScreenshotArtifact(
    jobId: string,
    artifactName: string,
    signal: AbortSignal,
    generation: number
  ): Promise<void> {
    try {
      const blobUrl = await this.daemonClient.fetchArtifactBlobUrl(jobId, artifactName, signal);
      if (generation === this.runGeneration && this.state.activeJobId === jobId) {
        this.patchState({
          screenshotUrl: blobUrl,
          screenshotName: artifactName,
        });
      }
    } catch {
      // Non-fatal: screenshot preview is best-effort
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
    this.unsubDaemon();
    this.listeners.clear();
  }
}

export function createNativeBuildController(daemonClient?: DaemonClient): NativeBuildController {
  return new NativeBuildController(daemonClient);
}

export interface MountNativeBuildStudioOptions {
  doc?: Document;
  daemonClient?: DaemonClient;
  controller?: NativeBuildController;
  autoConnect?: boolean;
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
  const controller = options.controller ?? createNativeBuildController(daemonClient);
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

    // 5. Segmented Backend Selector + capability badges
    if (backendSelectorEl) {
      const buttons = backendSelectorEl.querySelectorAll<HTMLButtonElement>('[data-backend]');
      for (const btn of Array.from(buttons)) {
        const key = btn.dataset.backend as NativeBackendProvider;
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

    // 6. BYO Remote inputs
    if (remoteFieldsEl) {
      remoteFieldsEl.hidden = state.selectedBackend !== 'remote';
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
