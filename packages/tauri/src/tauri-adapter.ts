import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  LiveProjectAdapter,
  LiveProjectAdapterStartOptions,
} from '../../cli/src/project-adapter.ts';
import type { DevicePreset } from '../../core/src/device-presets.ts';
import type {
  HmrErrorMessage,
  InputEvent,
  SceneDiffPacket,
  ServerStreamMessage,
  TauriIpcEventMessage,
} from '../../streaming/src/protocol.ts';
import {
  serveTauriAssetRequest,
  TauriDevSupervisor,
  validateLoopbackHostHeader,
  validateTauriIpcRequest,
} from './dev-supervisor.ts';
import { buildTauriIpcShimTag } from './ipc-shim.ts';
import {
  locateTauriProject,
  parseTauriConfig,
  scanTauriProject,
  type TauriConfig,
  type TauriProjectScanResult,
  type TauriRustCommand,
} from './project-scanner.ts';
import { TauriRustProxy } from './rust-proxy.ts';

export interface TauriProjectAdapterOptions {
  cacheBaseDir?: string;
  watch?: boolean;
  debounceMs?: number;
  buildTimeoutMs?: number;
  readyTimeoutMs?: number;
  invokeReadyTimeoutMs?: number;
  cargoBin?: string;
  proxyPort?: number;
  devReadyTimeoutMs?: number;
  /**
   * When true (default unless `OPENPEACH_TAURI_STRICT_RUST=1`), a failing initial
   * `TauriRustProxy` compile degrades gracefully to frontend-only preview mode instead
   * of tearing down `TauriDevSupervisor`.
   */
  allowRustProxyFallback?: boolean;
}

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
  });
}

function loadPartialTauriConfig(projectDir: string): TauriConfig | null {
  const candidates = [
    path.join(projectDir, 'src-tauri', 'tauri.conf.json'),
    path.join(projectDir, 'tauri.conf.json'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      try {
        return parseTauriConfig(candidate, path.basename(projectDir));
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Full `LiveProjectAdapter` implementation for Tauri v2 (and v1 fallback) projects.
 *
 * Coordinates:
 * - `TauriDevSupervisor` (dedicated loopback proxy origin with `<head>` IPC shim injection + WS HMR passthrough)
 * - `TauriRustProxy` (isolated scratch Cargo bridge runner + `.rs` watcher + live sidecar hot-swap)
 * - Authenticated `/api/tauri/invoke`, `/api/tauri/events`, `/api/tauri/commands`, and confined `/api/tauri/asset`
 */
export class TauriProjectAdapter implements LiveProjectAdapter {
  readonly kind = 'tauri' as const;

  private readonly projectDir: string;
  private readonly options: TauriProjectAdapterOptions;
  private readonly ipcToken: string;
  private readonly listeners = new Set<(msg: ServerStreamMessage) => void>();

  private activeDevice: DevicePreset | null = null;
  private openpeachPort = 0;
  private scanResult: TauriProjectScanResult | null = null;
  private fallbackConfig: TauriConfig | null = null;
  private devSupervisor: TauriDevSupervisor | null = null;
  private rustProxy: TauriRustProxy | null = null;
  private rustProxyReadyPromise: Promise<void> | null = null;
  private resolveRustProxyReady: (() => void) | null = null;
  private rustProxyUnavailableReason: string | null = null;
  private lastError: HmrErrorMessage | null = null;
  private proxyUrl: string | null = null;
  private proxyOrigin: string | null = null;
  private proxyPort: number | null = null;
  private started = false;
  /** Bumped by every start() and stop(); a start() whose generation is stale abandons itself. */
  private lifecycleGeneration = 0;

  constructor(projectDir: string, options: TauriProjectAdapterOptions = {}) {
    this.projectDir = path.resolve(projectDir);
    this.options = options;
    this.ipcToken = crypto.randomBytes(32).toString('hex');
  }

  private get effectiveConfig(): TauriConfig | null {
    return this.rustProxy?.getScanResult()?.config ?? this.scanResult?.config ?? this.fallbackConfig;
  }

  private get discoveredCommands(): TauriRustCommand[] {
    return this.rustProxy?.getCommands() ?? this.scanResult?.commands ?? [];
  }

  private get primaryWindow() {
    return this.effectiveConfig?.windows[0] ?? null;
  }

  private get appName(): string {
    return this.effectiveConfig?.productName ?? path.basename(this.projectDir);
  }

  private broadcast(msg: ServerStreamMessage): void {
    for (const cb of this.listeners) {
      try {
        cb(msg);
      } catch {
        // Isolate listener failures
      }
    }
  }

  getProxyUrl(): string | null {
    return this.proxyUrl;
  }

  getProxyOrigin(): string | null {
    return this.proxyOrigin;
  }

  getProxyPort(): number | null {
    return this.proxyPort;
  }

  getRustProxy(): TauriRustProxy | null {
    return this.rustProxy;
  }

  getRustProxyUnavailableReason(): string | null {
    return this.rustProxyUnavailableReason;
  }

  getStartupWarning(): string | null {
    if (!this.rustProxyUnavailableReason) return null;
    return `Tauri Rust backend sidecar unavailable: ${this.rustProxyUnavailableReason}`;
  }

  getDevSupervisor(): TauriDevSupervisor | null {
    return this.devSupervisor;
  }

  private async waitForRustProxyReady(timeoutMs: number): Promise<'ready' | 'timeout'> {
    const pending = this.rustProxyReadyPromise;
    if (!pending) return 'ready';
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        pending.then(() => 'ready' as const),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async start(opts: LiveProjectAdapterStartOptions): Promise<void> {
    const generation = ++this.lifecycleGeneration;
    if (this.started || this.devSupervisor || this.rustProxy) {
      await this.teardown();
      if (generation !== this.lifecycleGeneration) return;
    }

    this.activeDevice = opts.device;
    this.openpeachPort = opts.openpeachPort;
    this.lastError = null;
    this.rustProxyUnavailableReason = null;

    const located = locateTauriProject(this.projectDir);
    if (located) {
      this.scanResult = scanTauriProject(this.projectDir);
      this.fallbackConfig = null;
    } else {
      this.scanResult = null;
      this.fallbackConfig = loadPartialTauriConfig(this.projectDir);
    }

    const config = this.effectiveConfig;
    const supervisor = new TauriDevSupervisor({
      projectDir: this.projectDir,
      tauriDir: this.scanResult?.tauriDir,
      devUrl: config?.build.devUrl ?? null,
      beforeDevCommand: config?.build.beforeDevCommand ?? null,
      beforeDevCommandCwd: config?.build.beforeDevCommandCwd ?? null,
      frontendDist: config?.build.frontendDist ?? null,
      proxyPort: this.options.proxyPort,
      readyTimeoutMs: this.options.devReadyTimeoutMs,
      injectScript: () =>
        buildTauriIpcShimTag({
          openpeachPort: this.openpeachPort,
          ipcToken: this.ipcToken,
          proxyOrigin: this.proxyOrigin ?? '',
          windowLabel: this.primaryWindow?.label ?? 'main',
          appName: this.appName,
          tauriVersion: this.effectiveConfig?.tauriVersion ?? 'v2',
          commands: this.discoveredCommands.map((c) => c.name),
          withGlobalTauri: this.effectiveConfig?.withGlobalTauri ?? true,
        }),
    });

    // Own the supervisor before awaiting it so a concurrent stop() can release it.
    this.devSupervisor = supervisor;
    let proxyInfo: Awaited<ReturnType<TauriDevSupervisor['start']>>;
    try {
      proxyInfo = await supervisor.start();
    } catch (err) {
      if (generation !== this.lifecycleGeneration) return;
      this.devSupervisor = null;
      await supervisor.stop();
      throw err;
    }
    // stop() (or a newer start()) already stopped this supervisor.
    if (generation !== this.lifecycleGeneration) return;
    this.proxyUrl = proxyInfo.proxyUrl;
    this.proxyOrigin = proxyInfo.proxyOrigin;
    this.proxyPort = proxyInfo.proxyPort;

    if (this.scanResult) {
      const proxy = new TauriRustProxy({
        projectDir: this.projectDir,
        cacheBaseDir: this.options.cacheBaseDir,
        watch: this.options.watch ?? opts.hmr,
        debounceMs: this.options.debounceMs,
        buildTimeoutMs: this.options.buildTimeoutMs,
        readyTimeoutMs: this.options.readyTimeoutMs,
        cargoBin: this.options.cargoBin,
        onEvent: (msg) => {
          if (msg.type === 'hmr_error') {
            this.lastError = msg;
          } else {
            this.lastError = null;
          }
          this.broadcast(msg);
        },
      });
      this.rustProxy = proxy;
      let resolveReady!: () => void;
      const readyPromise = new Promise<void>((resolve) => {
        resolveReady = resolve;
      });
      this.rustProxyReadyPromise = readyPromise;
      this.resolveRustProxyReady = resolveReady;
      try {
        await proxy.start();
      } catch (err) {
        if (generation !== this.lifecycleGeneration) return;
        const allowFallback =
          this.options.allowRustProxyFallback ?? process.env.OPENPEACH_TAURI_STRICT_RUST !== '1';
        if (!allowFallback) {
          // Clean up supervisor and proxy if initial Rust build fails in strict mode
          await this.stop();
          throw err;
        }
        const detail = err instanceof Error ? err.message : String(err);
        const reason = detail.trim() || 'Rust sidecar build failed';
        this.rustProxyUnavailableReason = reason;
        await proxy.stop().catch(() => {});
        this.rustProxy = null;
        const firstLine = reason.split('\n')[0]?.slice(0, 220) || 'Rust sidecar build failed';
        console.warn(
          `[openpeach/tauri] Rust sidecar unavailable (${firstLine}); continuing in frontend-only preview mode.`
        );
      } finally {
        resolveReady();
        if (this.rustProxyReadyPromise === readyPromise) {
          this.rustProxyReadyPromise = null;
          this.resolveRustProxyReady = null;
        }
      }
      if (generation !== this.lifecycleGeneration) return;
    }

    this.started = true;
  }

  async handleHttp(
    req: Request,
    pathname: string,
    searchParams: URLSearchParams
  ): Promise<Response | null> {
    if (pathname === '/api/tauri/invoke') {
      return this.handleInvokeRequest(req);
    }

    if (pathname === '/api/tauri/events') {
      return this.handleEventsRequest(req);
    }

    if (pathname === '/api/tauri/commands') {
      return this.handleCommandsRequest(req);
    }

    if (pathname === '/api/tauri/asset') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return jsonResponse({ ok: false, error: 'Method Not Allowed' }, 405);
      }
      const requestedPath = searchParams.get('path') ?? '';
      return serveTauriAssetRequest(req, this.projectDir, requestedPath, this.openpeachPort);
    }

    return null;
  }

  private async handleInvokeRequest(req: Request): Promise<Response> {
    const proxyOrigin = this.proxyOrigin ?? '';

    if (req.method === 'OPTIONS') {
      const preflight = validateTauriIpcRequest(req, {
        openpeachPort: this.openpeachPort,
        proxyOrigin,
        sessionToken: this.ipcToken,
        requireToken: false,
      });
      if (!preflight.ok) {
        return jsonResponse({ ok: false, phase: 'ipc', error: preflight.error }, preflight.status);
      }
      return new Response(null, {
        status: 204,
        headers: preflight.corsHeaders,
      });
    }

    if (req.method !== 'POST') {
      return jsonResponse({ ok: false, phase: 'ipc', error: 'Method Not Allowed' }, 405);
    }

    const auth = validateTauriIpcRequest(req, {
      openpeachPort: this.openpeachPort,
      proxyOrigin,
      sessionToken: this.ipcToken,
      requireToken: true,
    });
    if (!auth.ok) {
      return jsonResponse({ ok: false, phase: 'ipc', error: auth.error }, auth.status);
    }

    let body: { cmd?: unknown; args?: unknown };
    try {
      body = (await req.json()) as { cmd?: unknown; args?: unknown };
    } catch {
      return jsonResponse(
        { ok: false, phase: 'ipc', error: 'Invalid JSON request body' },
        400,
        auth.corsHeaders
      );
    }

    if (!body || typeof body.cmd !== 'string' || !body.cmd.trim()) {
      return jsonResponse(
        { ok: false, phase: 'ipc', error: 'Missing required string field "cmd"' },
        400,
        auth.corsHeaders
      );
    }

    const cmd = body.cmd.trim();
    const args =
      body.args && typeof body.args === 'object' && !Array.isArray(body.args)
        ? (body.args as Record<string, unknown>)
        : {};

    // Built-in @tauri-apps/api v2 event plugin routing
    if (cmd === 'plugin:event|emit' || cmd === 'plugin:event|emit_to') {
      const eventName = typeof args.event === 'string' ? args.event : '';
      if (!eventName) {
        return jsonResponse(
          { ok: false, phase: 'ipc', error: 'Missing required string field "args.event"' },
          400,
          auth.corsHeaders
        );
      }
      const windowLabel =
        typeof args.windowLabel === 'string' && args.windowLabel
          ? args.windowLabel
          : this.primaryWindow?.label ?? 'main';
      const eventMsg: TauriIpcEventMessage = {
        type: 'tauri_ipc_event',
        event: eventName,
        payload: args.payload,
        windowLabel,
        timestampMs: Date.now(),
      };
      this.broadcast(eventMsg);
      return jsonResponse({ ok: true, result: null }, 200, auth.corsHeaders);
    }

    if (cmd === 'plugin:event|listen' || cmd === 'plugin:event|unlisten') {
      return jsonResponse({ ok: true, result: null }, 200, auth.corsHeaders);
    }

    if (this.rustProxyReadyPromise) {
      const waitTimeoutMs =
        this.options.invokeReadyTimeoutMs ?? this.options.readyTimeoutMs ?? 15_000;
      const readyState = await this.waitForRustProxyReady(waitTimeoutMs);
      if (readyState === 'timeout') {
        return jsonResponse(
          {
            ok: false,
            phase: 'ipc',
            error: `Tauri Rust backend sidecar is still starting (timed out after ${waitTimeoutMs}ms waiting for ready signal)`,
          },
          503,
          auth.corsHeaders
        );
      }
    }

    if (!this.rustProxy) {
      const errorMsg = this.rustProxyUnavailableReason
        ? `Tauri Rust backend sidecar is not running: ${this.rustProxyUnavailableReason}`
        : 'Tauri Rust backend sidecar is not running';
      return jsonResponse(
        { ok: false, phase: 'ipc', error: errorMsg },
        503,
        auth.corsHeaders
      );
    }

    const result = await this.rustProxy.invoke(cmd, args);
    if (result.ok) {
      return jsonResponse({ ok: true, result: result.result }, 200, auth.corsHeaders);
    }
    return jsonResponse(
      { ok: false, phase: result.phase, error: result.error },
      400,
      auth.corsHeaders
    );
  }

  private async handleEventsRequest(req: Request): Promise<Response> {
    const proxyOrigin = this.proxyOrigin ?? '';

    if (req.method === 'OPTIONS') {
      const preflight = validateTauriIpcRequest(req, {
        openpeachPort: this.openpeachPort,
        proxyOrigin,
        sessionToken: this.ipcToken,
        requireToken: false,
      });
      if (!preflight.ok) {
        return jsonResponse({ ok: false, phase: 'ipc', error: preflight.error }, preflight.status);
      }
      return new Response(null, { status: 204, headers: preflight.corsHeaders });
    }

    if (req.method !== 'POST') {
      return jsonResponse({ ok: false, phase: 'ipc', error: 'Method Not Allowed' }, 405);
    }

    const auth = validateTauriIpcRequest(req, {
      openpeachPort: this.openpeachPort,
      proxyOrigin,
      sessionToken: this.ipcToken,
      requireToken: true,
    });
    if (!auth.ok) {
      return jsonResponse({ ok: false, phase: 'ipc', error: auth.error }, auth.status);
    }

    let body: { event?: unknown; payload?: unknown; windowLabel?: unknown };
    try {
      body = (await req.json()) as { event?: unknown; payload?: unknown; windowLabel?: unknown };
    } catch {
      return jsonResponse(
        { ok: false, phase: 'ipc', error: 'Invalid JSON request body' },
        400,
        auth.corsHeaders
      );
    }

    if (!body || typeof body.event !== 'string' || !body.event.trim()) {
      return jsonResponse(
        { ok: false, phase: 'ipc', error: 'Missing required string field "event"' },
        400,
        auth.corsHeaders
      );
    }

    const eventMsg: TauriIpcEventMessage = {
      type: 'tauri_ipc_event',
      event: body.event.trim(),
      payload: body.payload,
      windowLabel:
        typeof body.windowLabel === 'string' && body.windowLabel
          ? body.windowLabel
          : this.primaryWindow?.label ?? 'main',
      timestampMs: Date.now(),
    };
    this.broadcast(eventMsg);
    return jsonResponse({ ok: true }, 200, auth.corsHeaders);
  }

  private handleCommandsRequest(req: Request): Response {
    if (req.method !== 'GET') {
      return jsonResponse({ ok: false, error: 'Method Not Allowed' }, 405);
    }

    const hostHeader = req.headers.get('host');
    if (!validateLoopbackHostHeader(hostHeader, this.openpeachPort)) {
      return jsonResponse({ ok: false, error: 'Forbidden: invalid Host header' }, 403);
    }

    const commands = this.discoveredCommands.map((c) => ({
      name: c.name,
      isAsync: c.isAsync,
      visibility: c.visibility,
      args: c.args.map((a) => ({ name: a.jsName, rustName: a.name, rustType: a.rustType })),
      returnType: c.returnType,
      returnsResult: c.returnsResult,
      usesState: c.usesState,
      usesAppHandle: c.usesAppHandle,
      usesWindow: c.usesWindow,
      unsupportedInjectedParams: c.unsupportedInjectedParams,
      relativeFilePath: c.relativeFilePath,
      line: c.line,
      registeredInHandler: c.registeredInHandler,
    }));

    return jsonResponse({ ok: true, commands }, 200);
  }

  async handleInput(_event: InputEvent): Promise<SceneDiffPacket | null> {
    return null;
  }

  async onDeviceChange(device: DevicePreset): Promise<SceneDiffPacket | null> {
    this.activeDevice = device;
    return null;
  }

  onMessage(cb: (msg: ServerStreamMessage) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  /**
   * Returns public simulator metadata for `/api/run-config`.
   * SECURITY INVARIANT: NEVER exposes `ipcToken` in `getRunConfig()`.
   */
  getRunConfig(): Record<string, unknown> {
    const config = this.effectiveConfig;
    const primaryWin = this.primaryWindow;
    const commands = this.discoveredCommands;

    return {
      framework: 'tauri',
      renderMode: 'webview',
      appName: this.appName,
      device: this.activeDevice?.id ?? 'macos-desktop',
      tauriProxyUrl: this.proxyUrl,
      webviewUrl: this.proxyUrl,
      devUrl: config?.build.devUrl ?? null,
      windowTitle: primaryWin?.title ?? this.appName,
      initialViewport: primaryWin
        ? { width: primaryWin.width, height: primaryWin.height }
        : { width: this.activeDevice?.width ?? 1280, height: this.activeDevice?.height ?? 800 },
      tauriVersion: config?.tauriVersion ?? 'v2',
      commands: commands.map((c) => c.name),
      commandDetails: commands.map((c) => ({
        name: c.name,
        isAsync: c.isAsync,
        args: c.args.map((a) => ({ name: a.jsName, rustType: a.rustType })),
        returnsResult: c.returnsResult,
        unsupportedInjectedParams: c.unsupportedInjectedParams,
      })),
    };
  }

  getInitialKeyframePacket(): SceneDiffPacket | null {
    return null;
  }

  getLastHmrError(): HmrErrorMessage | null {
    return this.lastError ?? this.rustProxy?.getLastError() ?? null;
  }

  async stop(): Promise<void> {
    this.lifecycleGeneration += 1;
    await this.teardown();
  }

  private async teardown(): Promise<void> {
    const proxy = this.rustProxy;
    const supervisor = this.devSupervisor;
    const resolveReady = this.resolveRustProxyReady;
    this.rustProxy = null;
    this.rustProxyReadyPromise = null;
    this.resolveRustProxyReady = null;
    this.rustProxyUnavailableReason = null;
    this.devSupervisor = null;
    this.proxyUrl = null;
    this.proxyOrigin = null;
    this.proxyPort = null;
    this.started = false;
    resolveReady?.();

    await Promise.allSettled([proxy?.stop(), supervisor?.stop()]);
    this.listeners.clear();
  }
}
