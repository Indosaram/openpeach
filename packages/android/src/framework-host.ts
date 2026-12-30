import { spawn, type ChildProcessByStdio } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { DevicePreset } from '../../core/src/device-presets.ts';
import { findChromium } from './chromium.ts';
import { DeviceClock, jdkJava } from './device-clock.ts';
import { resolveAndroidHostDir, type GradleExport } from './gradle-build.ts';
import type { IntentExtras } from './intent-extras.ts';
import { terminateProcessGroup } from './jvm-worker.ts';
import { linkSystemFonts, type NavigationMode, type RealDevice } from './real-device.ts';

/** Android's density for 1 px per dp: android.util.DisplayMetrics.DENSITY_DEFAULT. */
const DENSITY_DEFAULT = 160;
const ANDROID_15 = 35;
const SHUTDOWN_GRACE_MS = 2_000;
const MAX_STDERR_LINES = 200;

/**
 * JDK internals Robolectric reaches into, as its own build opens them:
 * https://github.com/robolectric/robolectric/blob/robolectric-4.16.1/buildSrc/src/main/java/org/robolectric/gradle/TestTaskConfiguration.kt
 */
const JVM_OPENS = [
  'java.base/java.lang', 'java.base/java.lang.reflect', 'java.base/java.io', 'java.base/java.net', 'java.base/java.nio',
  'java.base/java.security', 'java.base/java.text', 'java.base/java.util', 'java.base/jdk.internal.access',
  'java.desktop/java.awt.font',
];

export interface AndroidNode {
  x: number;
  y: number;
  width: number;
  height: number;
  role: string;
  text?: string;
  label?: string;
  id?: string;
}

/** The app's windows in one PNG, with sizes in dp, and what an accessibility service reads in them. */
export interface AndroidFrame {
  png: string;
  width: number;
  height: number;
  nodes: AndroidNode[];
}

export type HostInput =
  | { cmd: 'tap'; x: number; y: number }
  | { cmd: 'touch'; action: 'down' | 'move' | 'up' | 'cancel'; x: number; y: number }
  | { cmd: 'scroll'; x: number; y: number; deltaY: number }
  /** Replaces what the focused field says; `type` adds at its cursor, `compose` shows a word an input method is still putting together. */
  | { cmd: 'text' | 'type' | 'compose'; text: string }
  | { cmd: 'key'; key: string };

interface HostMessage {
  id?: number;
  event?: 'ready' | 'frame' | 'error' | 'closed';
  ok?: boolean;
  phase?: 'evaluate' | 'render';
  error?: string;
  handled?: boolean;
  frame?: AndroidFrame;
}

export class AndroidHostError extends Error {
  readonly phase: 'evaluate' | 'render';

  constructor(message: string, phase: 'evaluate' | 'render') {
    super(message);
    this.name = 'AndroidHostError';
    this.phase = phase;
  }
}

export interface HostDevice {
  qualifiers: string;
  widthPx: number;
  heightPx: number;
  topInsetPx: number;
  bottomInsetPx: number;
  /** The status bar's cutout, when it is known. */
  cutoutTopPx?: number;
  /** android.view.WindowManagerPolicyConstants.NAV_BAR_MODE_* */
  navigation: number;
  fontScale: number;
  hour24?: boolean;
  build?: { model?: string; id?: string; fingerprint?: string };
}

/** frameworks/base/core/java/android/view/WindowManagerPolicyConstants.java */
const NAVIGATION: Readonly<Record<NavigationMode, number>> = { 'three-button': 0, 'two-button': 1, gesture: 2 };

/** What a phone's owner chooses in its display settings. */
export interface DisplaySettings {
  dark: boolean;
  fontScale: number;
}

function screenQualifiers(width: number, height: number, density: number, dark: boolean): string[] {
  return [
    `sw${Math.min(width, height)}dp`, `w${width}dp`, `h${height}dp`, height >= width ? 'port' : 'land',
    dark ? 'night' : 'notnight', `${density}dpi`,
  ];
}

/** A preset as Android resource qualifiers (https://developer.android.com/guide/topics/resources/providing-resources#QualifierRules) and pixels. */
export function hostDeviceFor(device: DevicePreset, { dark, fontScale }: DisplaySettings): HostDevice {
  const width = Math.floor(device.width);
  const height = Math.floor(device.height);
  return {
    qualifiers: screenQualifiers(width, height, Math.round(device.scale * DENSITY_DEFAULT), dark).join('-'),
    fontScale,
    widthPx: device.physicalWidth,
    heightPx: device.physicalHeight,
    topInsetPx: Math.round(device.safeArea.top * device.scale),
    bottomInsetPx: Math.round(device.safeArea.bottom * device.scale),
    // Android's own default since 10, and what the presets' insets were measured with.
    navigation: NAVIGATION.gesture,
  };
}

/** A phone's own values in the same terms, with the text size it was set to. */
export function hostDeviceForReal(device: RealDevice, api: number, { dark, fontScale }: DisplaySettings): HostDevice {
  const { sizePx, insetsPx, density } = device;
  // https://developer.android.com/about/versions/15/behavior-changes-15#stable-configuration
  const bars = api < ANDROID_15 ? insetsPx.statusBar + insetsPx.navigationBar : 0;
  const width = Math.floor((sizePx.width * DENSITY_DEFAULT) / density);
  const height = Math.floor(((sizePx.height - bars) * DENSITY_DEFAULT) / density);
  const locale = device.locale === null ? [] : [`b+${device.locale.replaceAll('-', '+')}`];
  return {
    qualifiers: [...locale, ...screenQualifiers(width, height, density, dark)].join('-'),
    widthPx: sizePx.width,
    heightPx: sizePx.height,
    topInsetPx: insetsPx.statusBar,
    bottomInsetPx: insetsPx.navigationBar,
    ...(insetsPx.displayCutoutTop === null ? {} : { cutoutTopPx: insetsPx.displayCutoutTop }),
    navigation: NAVIGATION[device.navigationMode ?? 'gesture'],
    fontScale: (device.fontScale ?? 1) * fontScale,
    ...(device.hour24 === null ? {} : { hour24: device.hour24 }),
    build: {
      ...(device.model === null ? {} : { model: device.model }),
      ...(device.buildId === null ? {} : { id: device.buildId }),
      ...(device.buildFingerprint === null ? {} : { fingerprint: device.buildFingerprint }),
    },
  };
}

export interface AndroidHostOptions {
  app: GradleExport;
  api: number;
  javaBin: string;
  device: HostDevice;
  /** The phone's fonts directory and time zone, which a process has from its start. */
  fontsDir: string | null;
  timeZone: string | null;
  /** What the device's clock says as the app starts, or null for this computer's own. */
  clock: Date | null;
  extras: IntentExtras;
  nativeDir: string | null;
  cacheDir: string;
  /** Covers the first start, when Robolectric fetches the Android framework for this API level. */
  startTimeoutMs: number;
  requestTimeoutMs: number;
  onFrame: (frame: AndroidFrame) => void;
  /** The app crashed, or its process ended without being asked to. It is called once, and nothing follows it. */
  onFailure: (error: AndroidHostError) => void;
  /** The app finished its last activity and its process ends. */
  onClosed: () => void;
}

/** One JVM running the app's debug classes on the Android framework. */
export class AndroidFrameworkHost {
  private readonly options: AndroidHostOptions;
  private readonly pending = new Map<number, { resolve: (message: HostMessage) => void; reject: (error: Error) => void }>();
  private child: ChildProcessByStdio<Writable, Readable, Readable> | null = null;
  private nextId = 1;
  private stopping = false;
  /** The app's own words for why it ended, which come before its process does. */
  private crash: AndroidHostError | null = null;
  private ended = false;
  private stderr: string[] = [];
  /** The run's settings and Chromium's profile for its WebViews, which is as short-lived as the app's own storage. */
  private runDir: string | null = null;
  private fontsDir: string | null = null;

  constructor(options: AndroidHostOptions) {
    this.options = options;
  }

  get api(): number {
    return this.options.api;
  }

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  async start(): Promise<AndroidFrame> {
    const { app, api, cacheDir, clock, device, extras, fontsDir, javaBin, nativeDir, timeZone } = this.options;
    // Two apps of one project can run at once, each with its own screen.
    this.runDir = fs.mkdtempSync(path.join(cacheDir, 'run-'));
    const configDir = path.join(this.runDir, 'robolectric');
    fs.mkdirSync(configDir);
    fs.writeFileSync(
      path.join(configDir, 'robolectric.properties'),
      `sdk=${api}\ngraphicsMode=NATIVE\nlooperMode=PAUSED\nqualifiers=${device.qualifiers}\n`
    );
    const chromium = findChromium();
    this.fontsDir = fontsDir === null ? null : linkSystemFonts(fontsDir);
    const deviceClock = clock && await DeviceClock.make(cacheDir, this.runDir, clock);
    const child = spawn(
      deviceClock ? await jdkJava(javaBin) : javaBin,
      [
        ...JVM_OPENS.map((name) => `--add-opens=${name}=ALL-UNNAMED`),
        ...(nativeDir ? [`-Djava.library.path=${nativeDir}`] : []),
        // Draws windows with Android's own hardware renderer, which has the blurs and shadows software canvases lack.
        '-Drobolectric.pixelCopyRenderMode=hardware',
        '-Djava.awt.headless=true',
        `-Dopenpeach.chromiumProfile=${path.join(this.runDir, 'webview')}`,
        ...(chromium ? [`-Dopenpeach.chromium=${chromium}`] : []),
        ...(this.fontsDir ? [`-Dopenpeach.fonts=${this.fontsDir}`] : []),
        ...(deviceClock ? [`-Dopenpeach.clock=${deviceClock.file}`] : []),
        ...(timeZone ? [`-Duser.timezone=${timeZone}`] : []),
        '-cp', [configDir, path.join(resolveAndroidHostDir(), 'resources'), ...app.classpath].join(path.delimiter),
        'openpeach.androidhost.HostMain',
      ],
      {
        cwd: app.moduleDir, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, ...deviceClock?.env },
      }
    );
    this.child = child;
    const ready = Promise.withResolvers<void>();
    this.listen(child, ready);
    const timer = setTimeout(
      () => ready.reject(new AndroidHostError(`The Android framework didn't start in ${this.options.startTimeoutMs}ms`, 'evaluate')),
      this.options.startTimeoutMs
    );
    try {
      await ready.promise;
    } finally {
      clearTimeout(timer);
    }
    const started = await this.request({
      cmd: 'start', namespace: app.namespace, extras, device, ...(clock ? { clock: clock.getTime() } : {}),
    }, this.options.startTimeoutMs);
    if (!started.frame) throw new AndroidHostError('The app started without a window', 'render');
    return started.frame;
  }

  async input(input: HostInput): Promise<{ frame: AndroidFrame | null; handled: boolean }> {
    const done = await this.request({ ...input }, this.options.requestTimeoutMs);
    return { frame: done.frame ?? null, handled: done.handled ?? false };
  }

  async setDevice(device: HostDevice): Promise<AndroidFrame | null> {
    return (await this.request({ cmd: 'device', device }, this.options.requestTimeoutMs)).frame ?? null;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (!child) return;
    child.stdin.end();
    await terminateProcessGroup(child, SHUTDOWN_GRACE_MS);
    this.child = null;
    for (const made of [this.runDir, this.fontsDir]) if (made) fs.rmSync(made, { recursive: true, force: true });
  }

  private listen(child: ChildProcessByStdio<Writable, Readable, Readable>, ready: PromiseWithResolvers<void>): void {
    let rest = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) this.hear(line, ready);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      this.stderr.push(...chunk.split('\n').filter((line) => line.trim() !== ''));
      this.stderr.splice(0, this.stderr.length - MAX_STDERR_LINES);
      if (process.env['OPENPEACH_ANDROID_LOG']) fs.appendFileSync(process.env['OPENPEACH_ANDROID_LOG'], chunk);
    });
    // A write after the process died is reported by its exit.
    child.stdin.on('error', () => {});
    const end = (error: AndroidHostError) => {
      ready.reject(error);
      for (const waiting of this.pending.values()) waiting.reject(error);
      this.pending.clear();
      this.end(error);
    };
    child.on('error', (error) => end(new AndroidHostError(error.message, 'evaluate')));
    child.on('exit', (code, signal) => {
      const cause = this.stderr.find((line) => /^\S*(?:Error|Exception)\b/.test(line)) ?? this.stderr.at(-1) ?? '';
      end(this.crash ?? new AndroidHostError(`The app's process ended (${signal ?? code}). ${cause}`.trim(), 'evaluate'));
    });
  }

  private hear(line: string, ready: PromiseWithResolvers<void>): void {
    let message: HostMessage;
    try {
      message = JSON.parse(line) as HostMessage;
    } catch {
      // Native code can print to the same stdout; only whole JSON lines are the host's.
      return;
    }
    if (message.event === 'ready') ready.resolve();
    else if (message.event === 'frame' && message.frame) this.options.onFrame(message.frame);
    else if (message.event === 'closed') {
      if (!this.ended && !this.stopping) this.options.onClosed();
      this.ended = true;
    } else if (message.event === 'error' || message.ok === false) {
      this.crash = new AndroidHostError(message.error ?? 'The app crashed', message.phase ?? 'render');
      this.end(this.crash);
    }
    if (message.id === undefined) return;
    const waiting = this.pending.get(message.id);
    this.pending.delete(message.id);
    if (message.ok) waiting?.resolve(message);
    else waiting?.reject(this.crash ?? new AndroidHostError('The app crashed', 'render'));
  }

  private end(error: AndroidHostError): void {
    if (!this.ended && !this.stopping) this.options.onFailure(error);
    this.ended = true;
  }

  private request(body: Record<string, unknown>, timeoutMs: number): Promise<HostMessage> {
    const child = this.child;
    if (!child || child.exitCode !== null) return Promise.reject(new AndroidHostError('The app is not running', 'evaluate'));
    const id = this.nextId++;
    const { promise, resolve, reject } = Promise.withResolvers<HostMessage>();
    const timer = setTimeout(() => {
      this.pending.delete(id);
      reject(new AndroidHostError(`The app didn't answer ${String(body['cmd'])} in ${timeoutMs}ms`, 'render'));
    }, timeoutMs);
    this.pending.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ ...body, id })}\n`);
    return promise.finally(() => clearTimeout(timer));
  }
}
