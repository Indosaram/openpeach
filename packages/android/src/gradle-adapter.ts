import fs from 'node:fs';
import path from 'node:path';
import { acquireBuildLockAsync, type BuildLockHandle } from '../../core/src/swiftwasm-builder.ts';
import type { LiveProjectAdapter, LiveProjectAdapterStartOptions } from '../../cli/src/project-adapter.ts';
import { resolveDevicePreset, type DevicePreset } from '../../core/src/device-presets.ts';
import { buildAccessibilityTree } from '../../core/src/scene.ts';
import {
  encodeSceneDiff, type HmrErrorMessage, type HmrErrorPhase, type InputEvent, type SceneDiffPacket, type SerializableSceneNode,
  type ServerStreamMessage,
} from '../../streaming/src/protocol.ts';
import {
  AndroidFrameworkHost, AndroidHostError, hostDeviceFor, hostDeviceForReal, type AndroidFrame, type DisplaySettings, type HostDevice, type HostInput,
} from './framework-host.ts';
import { buildWithGradle, findJava, frameworkApiFor, GradleBuildError, requiredJdk, type GradleExport } from './gradle-build.ts';
import { parseClock } from './device-clock.ts';
import { SourceWatcher } from './gradle-watch.ts';
import { parseIntentExtras, type IntentExtras } from './intent-extras.ts';
import { computeSceneHash } from './hmr-watcher.ts';
import { computeProjectHash, resolveDefaultAndroidCacheRoot } from './jvm-worker.ts';
import { buildNativeLibraries, NativeBuildError } from './native-host-build.ts';
import { scanAndroidProject } from './project-scanner.ts';
import { readRealDevice, type RealDevice } from './real-device.ts';
import { renderStagePage } from './stage-page.ts';

export const ANDROID_STAGE_PREFIX = '/openpeach-android';

/** A first build downloads Gradle, the app's dependencies and SDK parts, and may compile a whole Rust workspace. */
const BUILD_TIMEOUT_MS = 60 * 60_000;
/** A first start downloads the Android framework, about 200 MB. */
const START_TIMEOUT_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
/** How often a build that waits for another OpenPeach's build of the same project looks whether it was stopped. */
const LOCK_TURN_MS = 1_000;
/** Under Bun.serve's default idle limit of 10 s, after which it closes a silent stream. */
const KEEPALIVE_MS = 5_000;

export interface AndroidGradleAdapterOptions {
  cacheRoot?: string;
  javaBin?: string;
  /** `am start` words for the launcher activity's intent, such as `--es Screen home`. */
  launchArguments?: readonly string[];
  /** A physical phone's inventory file, whose values replace the chosen preset's. OPENPEACH_ANDROID_DEVICE names one too. */
  realDeviceFile?: string;
  /** What the device's clock says as the app starts, such as 2026-01-31T09:30:00Z. It runs on from there. OPENPEACH_ANDROID_CLOCK sets it too. */
  clock?: string;
}

/** A phone shows its launcher then. */
const CLOSED = 'The app closed itself, as it does when you press Back on its first screen.';

function parseHostInput(value: unknown): HostInput | null {
  if (typeof value !== 'object' || value === null) return null;
  const input = value as Record<string, unknown>;
  const at = typeof input['x'] === 'number' && typeof input['y'] === 'number' ? { x: input['x'], y: input['y'] } : null;
  switch (input['cmd']) {
    case 'touch': {
      const action = input['action'];
      return at && (action === 'down' || action === 'move' || action === 'up' || action === 'cancel')
        ? { cmd: 'touch', action, ...at }
        : null;
    }
    case 'scroll':
      return at && typeof input['deltaY'] === 'number' ? { cmd: 'scroll', ...at, deltaY: input['deltaY'] } : null;
    case 'type':
    case 'compose':
      return typeof input['text'] === 'string' ? { cmd: input['cmd'], text: input['text'] } : null;
    case 'key':
      return typeof input['key'] === 'string' ? { cmd: 'key', key: input['key'] } : null;
    default:
      return null;
  }
}

function requireAndroid(device: DevicePreset): void {
  if (device.os !== 'android') throw new Error(`${device.name} has no Android, so this app can't run on it. Choose an Android device.`);
}

/** The nodes of a frame lie side by side, each where it is on the screen. */
function readableScene({ width, height, nodes }: AndroidFrame): SerializableSceneNode {
  const children = nodes.map(({ role, text, label, id, ...modelRect }): SerializableSceneNode => ({
    type: 'View', accessibilityRole: role, modelRect, children: [],
    ...(text === undefined ? {} : { text }), ...(label === undefined ? {} : { accessibilityLabel: label }), ...(id === undefined ? {} : { testID: id }),
  }));
  return { type: 'View', modelRect: { x: 0, y: 0, width, height }, children };
}

/** Runs an Android app from its own Gradle build and shows its real windows. */
export class AndroidGradleAdapter implements LiveProjectAdapter {
  readonly kind = 'android' as const;
  readonly projectDir: string;

  private readonly options: AndroidGradleAdapterOptions;
  private readonly cacheDir: string;
  private extras: IntentExtras;
  private readonly listeners = new Set<(message: ServerStreamMessage) => void>();
  private readonly viewers = new Set<ReadableStreamDefaultController<string>>();
  private device: DevicePreset = resolveDevicePreset('pixel-9');
  private readonly realDeviceFile: string | null;
  private readonly clock: Date | null;
  private settings: DisplaySettings = { dark: false, fontScale: 1 };
  private host: AndroidFrameworkHost | null = null;
  private frame: AndroidFrame | null = null;
  private framePngBlob: Blob | null = null;
  private cachedProjectMeta: { appName: string; packageName: string } | null = null;
  /** The last build that worked. */
  private built: { app: GradleExport; nativeDir: string | null } | null = null;
  private sequence = 0;
  private version = 0;
  private lastError: HmrErrorMessage | null = null;
  private watcher: SourceWatcher | null = null;
  private keepalive: ReturnType<typeof setInterval> | null = null;
  private builds: Promise<void> = Promise.resolve();
  /** The change a waiting build will pick up with the ones after it. */
  private waiting: { file: string } | null = null;
  private starting: AndroidFrameworkHost | null = null;
  private running = new AbortController();

  constructor(projectDir: string, options: AndroidGradleAdapterOptions = {}) {
    this.projectDir = path.resolve(projectDir);
    this.options = options;
    this.realDeviceFile = options.realDeviceFile ?? process.env['OPENPEACH_ANDROID_DEVICE'] ?? null;
    const clock = options.clock ?? process.env['OPENPEACH_ANDROID_CLOCK'];
    this.clock = clock ? parseClock(clock) : null;
    this.extras = parseIntentExtras(options.launchArguments ?? []);
    this.cacheDir = path.join(
      path.resolve(options.cacheRoot ?? resolveDefaultAndroidCacheRoot()), `${computeProjectHash(this.projectDir)}-gradle`
    );
  }

  async start(options: LiveProjectAdapterStartOptions & { launchArguments?: readonly string[] }): Promise<void> {
    await this.stop();
    if (options.launchArguments) this.extras = parseIntentExtras(options.launchArguments);
    const running = new AbortController();
    this.running = running;
    this.device = options.device;
    this.keepalive = setInterval(() => this.tell(': alive\n\n'), KEEPALIVE_MS);
    if (options.hmr) this.watcher = new SourceWatcher(this.projectDir, (files) => void this.rebuild(files.join(', ')));
    await this.rebuild('');
  }

  /** Builds and starts the app again. The running app stays up until its replacement has drawn. */
  rebuild(changedFile: string): Promise<void> {
    this.cachedProjectMeta = null;
    if (this.waiting) {
      this.waiting.file = changedFile;
      return this.builds;
    }
    const change = { file: changedFile };
    this.waiting = change;
    const { signal } = this.running;
    this.builds = this.builds.then(async () => {
      if (this.waiting === change) this.waiting = null;
      if (signal.aborted) return;
      const startedAt = performance.now();
      try {
        this.cachedProjectMeta = null;
        this.built = await this.build(signal);
        await this.launch(this.built, signal);
        if (!signal.aborted) this.recover(change.file, performance.now() - startedAt);
      } catch (error) {
        if (!signal.aborted) this.fail(error, change.file, performance.now() - startedAt);
      }
    });
    return this.builds;
  }

  private async build(signal: AbortSignal): Promise<{ app: GradleExport; nativeDir: string | null }> {
    const limits = { timeoutMs: BUILD_TIMEOUT_MS, signal };
    const lock = await this.lock(signal);
    try {
      const app = await buildWithGradle({ projectDir: this.projectDir, cacheDir: this.cacheDir, ...limits });
      const native = await buildNativeLibraries({ app, projectDir: this.projectDir, cacheDir: path.join(this.cacheDir, 'native'), ...limits });
      const sources = [...(native?.sources ?? []).map((file) => path.dirname(file)), ...(app.cmake ? [path.dirname(app.cmake.path)] : [])];
      this.watcher?.follow([...app.sourceDirs, ...sources]);
      return { app, nativeDir: native?.dir ?? null };
    } finally {
      lock.release();
    }
  }

  /** One build at a time in a project's cache, whichever process it runs in. */
  private async lock(signal: AbortSignal): Promise<BuildLockHandle> {
    const lockFile = path.join(this.cacheDir, 'openpeach.lock');
    fs.mkdirSync(this.cacheDir, { recursive: true });
    const until = Date.now() + BUILD_TIMEOUT_MS;
    while (true) {
      signal.throwIfAborted();
      try {
        return await acquireBuildLockAsync(lockFile, { timeoutMs: LOCK_TURN_MS });
      } catch (error) {
        if (!fs.existsSync(lockFile) || Date.now() > until) throw error;
      }
    }
  }

  private async launch({ app, nativeDir }: { app: GradleExport; nativeDir: string | null }, signal: AbortSignal): Promise<void> {
    const real: RealDevice | null = this.realDeviceFile === null ? null : readRealDevice(this.realDeviceFile);
    if (real === null) requireAndroid(this.device);
    const api = real === null ? frameworkApiFor(this.device.osVersion, app.minSdk) : Math.max(real.sdk, app.minSdk ?? 0);
    const javaBin = await findJava(requiredJdk(api), this.options.javaBin);
    signal.throwIfAborted();
    const host = new AndroidFrameworkHost({
      app, api, javaBin,
      device: this.hostDevice(real, api),
      fontsDir: real?.fontsDir ?? null,
      timeZone: real?.timeZone ?? null,
      clock: this.clock,
      extras: this.extras,
      nativeDir,
      cacheDir: this.cacheDir,
      startTimeoutMs: START_TIMEOUT_MS,
      requestTimeoutMs: REQUEST_TIMEOUT_MS,
      onFrame: (frame) => {
        if (this.host === host) this.show(frame);
      },
      onFailure: (error) => {
        if (this.host !== host) return;
        this.host = null;
        this.fail(error, '', 0);
        void host.stop();
      },
      onClosed: () => {
        if (this.host !== host) return;
        this.host = null;
        this.tell(this.failureEvent(CLOSED));
        void host.stop();
      },
    });
    this.starting = host;
    try {
      const frame = await host.start();
      signal.throwIfAborted();
      const previous = this.host;
      this.host = host;
      this.show(frame);
      await previous?.stop();
    } catch (error) {
      await host.stop();
      throw error;
    } finally {
      this.starting = null;
    }
  }

  private hostDevice(real: RealDevice | null, api: number): HostDevice {
    return real === null ? hostDeviceFor(this.device, this.settings) : hostDeviceForReal(real, api, this.settings);
  }

  /** Opens the app again after it closed itself or crashed, as its launcher icon would. */
  private async open(): Promise<void> {
    const { signal } = this.running;
    if (!this.built || this.host || this.starting || signal.aborted) return;
    try {
      await this.launch(this.built, signal);
      this.recover('', 0);
    } catch (error) {
      if (!signal.aborted) this.fail(error, '', 0);
    }
  }

  async handleHttp(request: Request, pathname: string): Promise<Response | null> {
    if (!pathname.startsWith(`${ANDROID_STAGE_PREFIX}/`)) return null;
    const headers = { 'Cache-Control': 'no-store' };
    switch (`${request.method} ${pathname.slice(ANDROID_STAGE_PREFIX.length)}`) {
      case 'GET /index.html':
        return new Response(renderStagePage(ANDROID_STAGE_PREFIX), { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
      case 'GET /frame.png':
        return this.framePngBlob
          ? new Response(this.framePngBlob, { headers: { ...headers, 'Content-Type': 'image/png' } })
          : new Response('The app has not drawn yet', { status: 404 });
      case 'GET /events':
        return this.openStream(headers);
      case 'POST /open':
        await this.open();
        return new Response(null, { status: 204, headers });
      case 'POST /input': {
        const input = parseHostInput(await request.json().catch(() => null));
        if (!input) return new Response('No such input', { status: 400 });
        return Response.json({ handled: await this.send(input) }, { headers });
      }
      default:
        return new Response('Not Found', { status: 404 });
    }
  }

  async handleInput(event: InputEvent): Promise<null> {
    switch (event.type) {
      case 'tap':
        await this.send({ cmd: 'tap', x: event.x, y: event.y });
        break;
      case 'scroll':
        await this.send({
          cmd: 'scroll', x: event.x ?? this.device.width / 2, y: event.y ?? this.device.height / 2, deltaY: event.deltaY,
        });
        break;
      case 'text':
        await this.send({ cmd: 'text', text: event.value });
        break;
      case 'compositionupdate':
        await this.send({ cmd: 'compose', text: event.value });
        break;
      case 'compositionend':
        await this.send({ cmd: 'type', text: event.value });
        break;
      case 'key':
        await this.send(event.key.length === 1 ? { cmd: 'type', text: event.key } : { cmd: 'key', key: event.key });
        break;
    }
    return null;
  }

  /** Throws, and stays as it is, for a device this app can't run on. */
  async onDeviceChange(device: DevicePreset): Promise<null> {
    requireAndroid(device);
    const same = device.id === this.device.id;
    const newFramework = device.osVersion !== this.device.osVersion;
    this.device = device;
    if (same || !this.host || this.realDeviceFile !== null) return null;
    // A different Android version is a different framework, which a running process can't change.
    if (newFramework) await this.rebuild('');
    else await this.showOn(this.host, hostDeviceFor(device, this.settings));
    return null;
  }

  /** The dashboard's Mode button and text size, which on a phone are its dark theme and font size settings. */
  async onThemeChange(theme: { colorScheme: 'light' | 'dark'; dynamicTypeScale: number }): Promise<void> {
    this.settings = { dark: theme.colorScheme === 'dark', fontScale: theme.dynamicTypeScale };
    const host = this.host;
    if (!host) return;
    await this.showOn(host, this.hostDevice(this.realDeviceFile === null ? null : readRealDevice(this.realDeviceFile), host.api));
  }

  private async showOn(host: AndroidFrameworkHost, device: HostDevice): Promise<void> {
    try {
      const frame = await host.setDevice(device);
      if (frame && this.host === host) this.show(frame);
    } catch (error) {
      if (this.host === host) this.fail(error, '', 0);
    }
  }

  onMessage(listener: (message: ServerStreamMessage) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private getProjectMeta(): { appName: string; packageName: string } {
    if (this.cachedProjectMeta) return this.cachedProjectMeta;
    const scan = scanAndroidProject(this.projectDir);
    this.cachedProjectMeta = {
      appName: scan?.appName ?? path.basename(this.projectDir),
      packageName: scan?.packageName ?? '',
    };
    return this.cachedProjectMeta;
  }

  getRunConfig(): Record<string, unknown> {
    const meta = this.getProjectMeta();
    return {
      framework: 'android',
      renderMode: 'webview',
      webviewUrl: `${ANDROID_STAGE_PREFIX}/index.html`,
      appName: meta.appName,
      packageName: meta.packageName,
      device: this.device.id,
    };
  }

  getFrame(): AndroidFrame | null {
    return this.frame;
  }

  /** What an accessibility service reads on the screen, as a scene. The picture itself travels on its own stream. */
  getInitialKeyframePacket(): SceneDiffPacket | null {
    if (!this.frame) return null;
    const scene = readableScene(this.frame);
    const sentAtMs = Date.now();
    return encodeSceneDiff(null, scene, {
      seq: this.sequence, frameNumber: this.sequence, displayTimestampMs: sentAtMs, sentAtMs, sceneHash: computeSceneHash(scene),
      forceKeyframe: true, accessibilityTree: buildAccessibilityTree(scene), pathScheme: 'positional',
    });
  }

  getHostPid(): number | null {
    return this.host?.pid ?? null;
  }

  getLastHmrError(): HmrErrorMessage | null {
    return this.lastError;
  }

  getStartupWarning(): string | null {
    return this.lastError?.error ?? null;
  }

  async stop(): Promise<void> {
    this.running.abort(new Error('OpenPeach stopped'));
    this.watcher?.close();
    this.watcher = null;
    if (this.keepalive) clearInterval(this.keepalive);
    for (const viewer of this.viewers) viewer.close();
    this.viewers.clear();
    const host = this.host;
    this.host = null;
    this.frame = null;
    this.framePngBlob = null;
    this.cachedProjectMeta = null;
    this.lastError = null;
    await Promise.all([host?.stop(), this.starting?.stop()]);
    // A build ends here with every process it started.
    await this.builds;
  }

  private async send(input: HostInput): Promise<boolean> {
    const host = this.host;
    if (!host) return false;
    try {
      const done = await host.input(input);
      if (done.frame && this.host === host) this.show(done.frame);
      return done.handled;
    } catch (error) {
      // A crash has already been told.
      if (this.host === host) this.fail(error, '', 0);
      return false;
    }
  }

  private openStream(headers: Record<string, string>): Response {
    let viewer: ReadableStreamDefaultController<string>;
    const stream = new ReadableStream<string>({
      start: (controller) => {
        viewer = controller;
        this.viewers.add(controller);
        controller.enqueue(this.frameEvent());
        if (this.lastError) controller.enqueue(this.failureEvent(this.lastError.error));
        else if (this.frame && !this.host) controller.enqueue(this.failureEvent(CLOSED));
      },
      cancel: () => {
        this.viewers.delete(viewer);
      },
    });
    return new Response(stream.pipeThrough(new TextEncoderStream()), {
      headers: { ...headers, 'Content-Type': 'text/event-stream' },
    });
  }

  private frameEvent(): string {
    if (!this.frame) return ': no frame yet\n\n';
    const { width, height, nodes } = this.frame;
    return `event: frame\ndata: ${JSON.stringify({ sequence: this.sequence, width, height, nodes })}\n\n`;
  }

  private failureEvent(error: string): string {
    return `event: failure\ndata: ${JSON.stringify({ error, canOpen: this.built !== null && this.host === null })}\n\n`;
  }

  private show(frame: AndroidFrame): void {
    const same = Bun.deepEquals(this.frame?.nodes, frame.nodes);
    this.frame = frame;
    this.framePngBlob = new Blob([Buffer.from(frame.png, 'base64')], { type: 'image/png' });
    this.sequence += 1;
    this.tell(this.frameEvent());
    const scene = same ? null : this.getInitialKeyframePacket();
    if (scene) for (const listener of this.listeners) listener(scene);
  }

  private tell(words: string): void {
    for (const viewer of this.viewers) viewer.enqueue(words);
  }

  /** Tells everyone that a build worked, which also takes the last error off their screens. */
  private recover(changedFile: string, rebuildMs: number): void {
    const failed = this.lastError !== null;
    this.lastError = null;
    if (!failed && changedFile === '') return;
    this.version += 1;
    const [timestampMs, ms] = [Date.now(), Math.round(rebuildMs)];
    const diff = this.getInitialKeyframePacket();
    if (!diff) return;
    for (const listener of this.listeners) {
      listener({ type: 'hmr_update', version: this.version, changedFile, rebuildMs: ms, bundleMs: ms, timestampMs, statePreserved: false, diff });
    }
  }

  private fail(error: unknown, changedFile: string, rebuildMs: number): void {
    let phase: HmrErrorPhase = 'evaluate';
    if (error instanceof GradleBuildError || error instanceof NativeBuildError) phase = 'compile';
    else if (error instanceof AndroidHostError) phase = error.phase;
    const message = error instanceof Error ? error.message : String(error);
    this.lastError = {
      type: 'hmr_error', version: ++this.version, changedFile, phase, error: message,
      rebuildMs: Math.round(rebuildMs), timestampMs: Date.now(),
    };
    for (const listener of this.listeners) listener(this.lastError);
    this.tell(this.failureEvent(message));
  }
}
