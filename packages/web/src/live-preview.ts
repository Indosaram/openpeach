/**
 * @openpeach/web — live preview of the SwiftUI project that the server builds.
 *
 * Owns which app is on screen: it loads new builds without stopping the old one, drops builds that
 * were overtaken, notices when the app traps, and answers the `studio_preview_cmd` requests that
 * coding agents send. The page supplies the DOM, network and worker parts through `LivePreviewHost`.
 */

export interface PreviewFrame {
  scene?: unknown;
  needsFrame?: boolean;
}

/**
 * The part of the browser runtime the preview drives. A method returns null once the app crashed.
 * The Landmarks runtime only takes whole taps; every other SwiftUI app takes touches and ticks.
 */
export interface PreviewRuntime {
  getSnapshot(): PreviewFrame | null;
  tick?(timestamp: number): PreviewFrame | null;
  pointerDown?(x: number, y: number, touchId: number, timestamp: number): PreviewFrame | null;
  pointerUp?(x: number, y: number, touchId: number, timestamp: number): PreviewFrame | null;
  handleTap?(x: number, y: number): PreviewFrame | null;
}

export interface LoadedPreview {
  runtime: PreviewRuntime;
  /** The build the server named just before the app was fetched; null when it names none. */
  version: number | null;
  /** Puts the app on screen, laid out for the device that is selected now. */
  show(runtime: PreviewRuntime): void;
  /** Releases what loading allocated, for a build that is never shown. */
  discard(): void;
}

export type LivePreviewStatus = 'idle' | 'starting' | 'reloading' | 'running' | 'failed' | 'crashed';

export interface LivePreviewState {
  status: LivePreviewStatus;
  /** Server build number of the app on screen; null before the first one or when unknown. */
  version: number | null;
  error: string | null;
}

export interface CapturedImage {
  pngBase64: string;
  mimeType: string;
  imageDimensions: { width: number; height: number };
}

export interface LivePreviewHost {
  /** Loads the build the server serves now. It must not change what is on screen. */
  load(): Promise<LoadedPreview>;
  present(frame: PreviewFrame): void;
  capture(): Promise<CapturedImage>;
  viewport(): { width: number; height: number };
  onChange(state: LivePreviewState): void;
  isHidden(): boolean;
  /** Monotonic seconds, the clock the runtime's frames and touches use. */
  now(): number;
  wait(ms: number): Promise<void>;
}

export interface PreviewCommand {
  requestId: string;
  action: string;
  x?: unknown;
  y?: unknown;
}

export type PreviewFailureCode = 'app_crashed' | 'reloading' | 'preview_failed';

export type PreviewCommandResult =
  | ({
      requestId: string;
      ok: true;
      version: number | null;
      texts: string[];
      viewport: { width: number; height: number };
    } & CapturedImage)
  | { requestId: string; ok: false; version: number | null; code: PreviewFailureCode; error: string };

/** How long a command waits for a running reload before it answers `reloading`. */
export const RELOAD_WAIT_MS = 4000;
const TAP_HOLD_MS = 60;
const TAP_SETTLE_MS = 120;
/** Kept apart from real pointer ids, so an agent's tap cannot end the user's touch. */
const AGENT_TOUCH_ID = 99;
const HIDDEN_FRAME_SECONDS = 1 / 60;
const MAX_TEXTS = 40;

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Reports the first trap of an app. A trapped wasm instance has undefined memory, so every later
 * call returns null instead of running it again.
 */
export function guardRuntime<T extends object>(runtime: T, onCrash: (error: Error) => void): T {
  let crashed = false;
  return new Proxy(runtime, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (crashed) return null;
        try {
          return Reflect.apply(value, target, args);
        } catch (err) {
          crashed = true;
          onCrash(toError(err));
          return null;
        }
      };
    },
  });
}

/**
 * Hands scenes to the compositor worker one at a time and keeps only the newest waiting one, so a
 * slow compositor never falls behind what the app shows.
 */
export class LatestFrameQueue<F extends { damageRects: unknown[] }> {
  private drawing = 0;
  private waiting: F | null = null;

  constructor(private readonly post: (frame: F) => void) {}

  push(frame: F): void {
    if (this.drawing === 0) {
      this.send(frame);
      return;
    }
    // The damage of a skipped frame is still damage for the frame that replaces it.
    this.waiting = this.waiting
      ? { ...frame, damageRects: [...this.waiting.damageRects, ...frame.damageRects] }
      : frame;
  }

  /** The worker finished one frame. */
  drawn(): void {
    this.drawing = Math.max(0, this.drawing - 1);
    if (this.drawing === 0) this.flush();
  }

  /** Sends the newest frame now; the worker handles messages in order, so a capture sent next shows it. */
  flush(): void {
    if (!this.waiting) return;
    const frame = this.waiting;
    this.waiting = null;
    this.send(frame);
  }

  private send(frame: F): void {
    this.drawing += 1;
    this.post(frame);
  }
}

export function collectSceneTexts(root: unknown): string[] {
  const texts: string[] = [];
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object' || texts.length >= MAX_TEXTS) return;
    const { text, children } = node as { text?: unknown; children?: unknown };
    if (typeof text === 'string' && text.trim()) texts.push(text.trim());
    if (Array.isArray(children)) children.forEach(visit);
  };
  visit(root);
  return texts;
}

export class LivePreview {
  private runtime: PreviewRuntime | null = null;
  private state: LivePreviewState = { status: 'idle', version: null, error: null };
  private generation = 0;
  /** The build that is on screen or loading. */
  private wantedVersion: number | null = null;
  /** The Studio process that numbers the builds. */
  private runId: string | null = null;
  private loading: Promise<void> = Promise.resolve();
  private commands: Promise<unknown> = Promise.resolve();
  /** The time of the last agent touch; stepping a hidden app runs ahead of the real clock. */
  private touchClock = 0;

  constructor(private readonly host: LivePreviewHost) {}

  getState(): LivePreviewState {
    return this.state;
  }

  /** Loads the served build. The app on screen keeps running until the new one is ready. */
  load(version: number | null): Promise<void> {
    this.generation += 1;
    this.wantedVersion = version;
    this.loading = this.boot(this.generation, version);
    return this.loading;
  }

  /** Runs the served build again from its first frame. */
  restart(): Promise<void> {
    return this.load(this.wantedVersion);
  }

  /** `swiftwasm_reload`: the server has a new build. */
  buildReady(version: number): Promise<void> {
    if (version === this.wantedVersion && this.state.status !== 'failed') return this.loading;
    return this.load(version);
  }

  /**
   * `studio_state`: the build served now. A different number means a reload was missed. The first
   * number only names a build that was loaded before the page knew it. A different `runId` means
   * that Studio restarted and counts its builds from the start again.
   */
  servedVersion(version: number, runId: string): void {
    const restarted = this.runId !== null && this.runId !== runId;
    this.runId = runId;
    if (restarted) {
      void this.load(version);
      return;
    }
    if (this.wantedVersion === null) {
      this.wantedVersion = version;
      if (this.runtime) this.setState({ version });
      return;
    }
    if (version !== this.wantedVersion) void this.load(version);
  }

  /** The connection is back: a load that failed while it was gone is worth another try. */
  reconnected(): void {
    if (this.state.status === 'failed') void this.restart();
  }

  /** Runs one agent request at a time, because two taps at once would share a touch. */
  run(command: PreviewCommand): Promise<PreviewCommandResult> {
    const result = this.commands.then(() => this.execute(command));
    this.commands = result;
    return result;
  }

  private setState(patch: Partial<LivePreviewState>): void {
    this.state = { ...this.state, ...patch };
    this.host.onChange(this.state);
  }

  private async boot(generation: number, version: number | null): Promise<void> {
    this.setState({ status: this.runtime ? 'reloading' : 'starting', error: null });
    let loaded: LoadedPreview;
    try {
      loaded = await this.host.load();
    } catch (err) {
      if (generation === this.generation) this.setState({ status: 'failed', error: toError(err).message });
      return;
    }
    if (generation !== this.generation) {
      loaded.discard();
      return;
    }
    const runtime = guardRuntime(loaded.runtime, (error) => {
      if (this.runtime === runtime) this.setState({ status: 'crashed', error: error.message });
    });
    this.runtime = runtime;
    const served = this.wantedVersion;
    const running = newest(loaded.version, version) ?? served;
    this.wantedVersion = running;
    this.setState({ status: 'running', version: running, error: null });
    loaded.show(runtime);
    // The first `studio_state` can name a build that was made after this one was fetched.
    if (served !== null && running !== null && served > running) void this.load(served);
  }

  private async waitForLoad(): Promise<void> {
    const deadline = this.host.now() + RELOAD_WAIT_MS / 1000;
    while (this.isLoading()) {
      const remainingMs = (deadline - this.host.now()) * 1000;
      if (remainingMs <= 0) return;
      await Promise.race([this.loading, this.host.wait(remainingMs)]);
    }
  }

  private isLoading(): boolean {
    return this.state.status === 'starting' || this.state.status === 'reloading';
  }

  /** Why the app cannot be used now, or null. `runtime` is the one the command started on. */
  private problem(runtime: PreviewRuntime | null): { code: PreviewFailureCode; error: string } | null {
    const { status, error } = this.state;
    if (this.isLoading()) return { code: 'reloading', error: 'The app is still reloading. Try again in a moment.' };
    if (status === 'crashed') return { code: 'app_crashed', error: `The app crashed: ${error ?? 'unknown trap'}` };
    if (status === 'failed') return { code: 'preview_failed', error: `The new build did not start: ${error ?? 'unknown error'}` };
    if (!runtime) return { code: 'preview_failed', error: 'No app is running in this tab.' };
    if (runtime !== this.runtime) return { code: 'reloading', error: 'The app reloaded during the request.' };
    return null;
  }

  private async execute(command: PreviewCommand): Promise<PreviewCommandResult> {
    const { requestId } = command;
    const fail = (problem: { code: PreviewFailureCode; error: string }): PreviewCommandResult => ({
      requestId,
      ok: false,
      version: this.state.version,
      ...problem,
    });
    try {
      await this.waitForLoad();
      const runtime = this.runtime;
      const before = this.problem(runtime);
      if (before || !runtime) return fail(before ?? { code: 'preview_failed', error: 'No app is running in this tab.' });

      if (command.action === 'tap') {
        const { x, y } = command;
        if (!isUnit(x) || !isUnit(y)) {
          return fail({ code: 'preview_failed', error: 'A tap needs x and y between 0 and 1.' });
        }
        const { width, height } = this.host.viewport();
        await this.tap(runtime, Math.min(x * width, width - 1), Math.min(y * height, height - 1));
      }

      const frame = this.problem(runtime) ? null : runtime.getSnapshot();
      const after = this.problem(runtime);
      if (after || !frame) return fail(after ?? { code: 'preview_failed', error: 'The app has no frame to show.' });
      this.host.present(frame);
      const { version } = this.state;
      const image = await this.host.capture();
      // Another build may have been shown meanwhile, and then the image is not of this frame.
      const changed = this.problem(runtime);
      if (changed) return fail(changed);
      return {
        requestId,
        ok: true,
        version,
        texts: collectSceneTexts(frame.scene),
        viewport: this.host.viewport(),
        ...image,
      };
    } catch (err) {
      return fail({ code: 'preview_failed', error: toError(err).message });
    }
  }

  private async tap(runtime: PreviewRuntime, x: number, y: number): Promise<void> {
    let clock = Math.max(this.host.now(), this.touchClock);
    const show = (frame: PreviewFrame | null) => {
      if (frame && this.runtime === runtime) this.host.present(frame);
    };
    const pass = async (ms: number) => {
      if (!this.host.isHidden()) {
        await this.host.wait(ms);
        clock = Math.max(this.host.now(), clock);
        return;
      }
      // Browsers pause animation frames and slow timers in a hidden tab, so step the app directly.
      for (const end = clock + ms / 1000; clock < end; ) {
        clock += HIDDEN_FRAME_SECONDS;
        show(runtime.tick?.(clock) ?? null);
      }
    };
    if (runtime.pointerDown && runtime.pointerUp) {
      show(runtime.pointerDown(x, y, AGENT_TOUCH_ID, clock));
      await pass(TAP_HOLD_MS);
      show(runtime.pointerUp(x, y, AGENT_TOUCH_ID, clock));
    } else {
      show(runtime.handleTap?.(x, y) ?? null);
    }
    await pass(TAP_SETTLE_MS);
    this.touchClock = clock;
  }
}

function newest(...versions: Array<number | null>): number | null {
  const known = versions.filter((version) => version !== null);
  return known.length > 0 ? Math.max(...known) : null;
}

function isUnit(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

const PREVIEW_IMAGE_MAX_EDGE = 540;
/** Above this many base64 characters a PNG is sent as JPEG, to keep the agent's context small. */
const PREVIEW_PNG_MAX_CHARS = 360_000;

/** Shrinks a screenshot to a size an agent can read and encodes it. */
export async function encodePreviewImage(blob: Blob): Promise<CapturedImage> {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, PREVIEW_IMAGE_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser cannot encode a screenshot.');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    const encode = (mimeType: string, quality?: number) => ({
      mimeType,
      pngBase64: canvas.toDataURL(mimeType, quality).slice(`data:${mimeType};base64,`.length),
      imageDimensions: { width, height },
    });
    const png = encode('image/png');
    return png.pngBase64.length > PREVIEW_PNG_MAX_CHARS ? encode('image/jpeg', 0.85) : png;
  } finally {
    bitmap.close();
  }
}
