/**
 * @openpeach/cli — Local Xcode iOS Simulator & Android Emulator Live Streaming (`openpeach stream`)
 *
 * Subcommands:
 *   openpeach stream start [ios|android|--all|--list] [--fps <n>] [--format png|jpeg] [--port <p>] [--no-input] [--record <out.mp4>] [--json]
 *   openpeach stream list [--json]
 *   openpeach stream stop [--all|<id>] [--json]
 *
 * Architecture:
 * - Zero new npm dependencies; pure Bun HTTP + WebSocket loopback server (`127.0.0.1`)
 * - On-demand frame capture: pauses immediately when zero viewers are connected (and not recording)
 * - Adaptive FPS loop: never overlaps captures; adjusts sleep budget by capture latency
 * - Strict input sanitization: rejects shell metacharacters, control chars, non-finite coords,
 *   and invalid device IDs — never invokes a host shell (`sh -c`)
 * - Optional local MP4 recording (`--record <out.mp4>`) encoded via `ffmpeg` on `stream stop`
 * - Built-in lightweight HTML viewer at `/stream/<id>` + JSON API at `/api/streams`
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server, ServerWebSocket } from 'bun';
import { isLoopbackHost } from '../studio-access.ts';

// ============================================================================
// 1. Types & Errors
// ============================================================================

export type SimulatorPlatform = 'ios' | 'android' | 'openpeach';

export interface LocalNativeSimulator {
  id: string;
  platform: SimulatorPlatform;
  name: string;
  udid?: string;
  serial?: string;
  runtime?: string;
  model?: string;
  transportId?: string;
  state: 'booted';
}

export interface CommandRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  stdoutBytes?: Uint8Array;
  timedOut?: boolean;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: { stdin?: string; binary?: boolean; timeoutMs?: number; signal?: AbortSignal }
) => Promise<CommandRunResult> | CommandRunResult;

export interface DiscoverSimulatorsOptions {
  platform?: NodeJS.Platform;
  includeIos?: boolean;
  includeAndroid?: boolean;
  runner?: CommandRunner;
}

export type StreamFrameFormat = 'png' | 'jpeg';

export type StreamInputEvent =
  | { type: 'tap'; x: number; y: number }
  | { type: 'swipe'; x1: number; y1: number; x2: number; y2: number; durationMs?: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: string | number }
  | { type: 'openurl'; url: string }
  | { type: 'clipboard'; text: string };

export class InvalidStreamInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidStreamInputError';
  }
}

export interface StreamRecordingSummary {
  streamId: string;
  outPath: string;
  frameCount: number;
  fps: number;
  bytes: number;
}

export interface StreamSessionMetadata {
  id: string;
  device: LocalNativeSimulator;
  fps: number;
  effectiveFps: number;
  format: StreamFrameFormat;
  allowInput: boolean;
  viewerCount: number;
  frameCount: number;
  droppedFrames?: number;
  deduplicatedFrames?: number;
  capturing: boolean;
  recording: boolean;
  recordPath?: string;
  recordedFrames: number;
  startedAt: string;
  lastFrameAt?: string;
  lastError?: string;
  viewerUrl: string;
  wsUrl: string;
  frameUrl: string;
}

export interface StartStreamOptions {
  device: LocalNativeSimulator;
  id?: string;
  fps?: number;
  format?: StreamFrameFormat;
  allowInput?: boolean;
  recordPath?: string;
  captureFrame?: (device: LocalNativeSimulator, format: StreamFrameFormat) => Promise<Uint8Array | null>;
}

export const DEFAULT_WS_BACKPRESSURE_LIMIT_BYTES = 2 * 1024 * 1024;

export interface StreamManagerOptions {
  host?: string;
  port?: number;
  runner?: CommandRunner;
  ffmpegPath?: string | null;
  iosInputHandler?: (device: LocalNativeSimulator, event: StreamInputEvent) => Promise<void> | void;
  stateFilePath?: string;
  wsBackpressureLimitBytes?: number;
}

interface StreamWsData {
  streamId: string;
  viewerId: string;
}

interface ActiveStreamRecord {
  id: string;
  device: LocalNativeSimulator;
  fps: number;
  effectiveFps: number;
  format: StreamFrameFormat;
  allowInput: boolean;
  startedAt: string;
  lastFrameAt?: string;
  lastError?: string;
  frameCount: number;
  droppedFrames: number;
  deduplicatedFrames: number;
  lastFrameBytes: Uint8Array | null;
  viewers: Set<ServerWebSocket<StreamWsData>>;
  captureFn: (device: LocalNativeSimulator, format: StreamFrameFormat) => Promise<Uint8Array | null>;
  timer: ReturnType<typeof setTimeout> | null;
  loopActive: boolean;
  captureInFlight: boolean;
  capturePromise: Promise<Uint8Array | null> | null;
  abortController: AbortController;
  stopped: boolean;
  recordPath?: string;
  recordTempDir?: string;
  recordedFrames: number;
}

export const STREAM_USAGE = `Usage:
  openpeach stream start [ios|android|--all|--list] [--fps <1-60>] [--format png|jpeg] [--port <port>] [--no-input] [--record <out.mp4>] [--json]
  openpeach stream list [--json]
  openpeach stream stop [--all|<id>] [--json]`;

// ============================================================================
// 2. Default Safe Command Runner (Zero Shell Invocation)
// ============================================================================

export async function defaultCommandRunner(
  command: string,
  args: string[],
  options: { stdin?: string; binary?: boolean; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<CommandRunResult> {
  if (options.signal?.aborted) {
    return {
      exitCode: 130,
      stdout: '',
      stderr: 'Process aborted',
      stdoutBytes: new Uint8Array(0),
    };
  }

  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([command, ...args], {
      stdout: 'pipe',
      stderr: 'pipe',
      stdin: options.stdin !== undefined ? new TextEncoder().encode(options.stdin) : 'ignore',
    });
  } catch (err) {
    return {
      exitCode: 127,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
      stdoutBytes: new Uint8Array(0),
    };
  }

  const timeoutMs = options.timeoutMs ?? 10_000;
  let timedOut = false;
  let aborted = false;
  let killTimer: ReturnType<typeof setTimeout> | null = null;
  let sigkillTimer: ReturnType<typeof setTimeout> | null = null;

  const terminateProcess = () => {
    try {
      proc.kill('SIGTERM');
    } catch {
      // process may already have exited
    }
    if (!sigkillTimer) {
      sigkillTimer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 250);
      if (typeof sigkillTimer.unref === 'function') sigkillTimer.unref();
    }
  };

  if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
    killTimer = setTimeout(() => {
      timedOut = true;
      terminateProcess();
    }, timeoutMs);
    if (typeof killTimer.unref === 'function') killTimer.unref();
  }

  const onAbort = () => {
    aborted = true;
    terminateProcess();
  };
  if (options.signal) {
    options.signal.addEventListener('abort', onAbort, { once: true });
  }

  // Drain stdout and stderr in parallel with process exit to avoid pipe buffer stalls
  const stdoutPromise =
    proc.stdout && typeof proc.stdout !== 'number'
      ? new Response(proc.stdout).arrayBuffer().catch(() => new ArrayBuffer(0))
      : Promise.resolve(new ArrayBuffer(0));
  const stderrPromise =
    proc.stderr && typeof proc.stderr !== 'number'
      ? new Response(proc.stderr).text().catch(() => '')
      : Promise.resolve('');

  try {
    const rawExitCode = await proc.exited.catch(() => 1);
    let stdoutBuf: ArrayBuffer;
    let stderrText: string;

    if (timedOut || aborted) {
      const drainTimeout = new Promise<[ArrayBuffer, string]>((resolve) => {
        const t = setTimeout(() => resolve([new ArrayBuffer(0), '']), 100);
        if (typeof t.unref === 'function') t.unref();
      });
      [stdoutBuf, stderrText] = await Promise.race([
        Promise.all([stdoutPromise, stderrPromise]),
        drainTimeout,
      ]);
    } else {
      [stdoutBuf, stderrText] = await Promise.all([stdoutPromise, stderrPromise]);
    }

    const stdoutBytes = new Uint8Array(stdoutBuf);
    const exitCode = timedOut ? 124 : aborted ? 130 : rawExitCode;
    const stderr = timedOut
      ? stderrText
        ? `${stderrText}\nProcess timed out after ${timeoutMs}ms`
        : `Process timed out after ${timeoutMs}ms`
      : stderrText;

    return {
      exitCode,
      stdout: options.binary ? '' : new TextDecoder().decode(stdoutBytes),
      stderr,
      stdoutBytes,
      ...(timedOut ? { timedOut: true } : {}),
    };
  } catch (err) {
    return {
      exitCode: timedOut ? 124 : 127,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
      stdoutBytes: new Uint8Array(0),
      ...(timedOut ? { timedOut: true } : {}),
    };
  } finally {
    if (killTimer) clearTimeout(killTimer);
    if (sigkillTimer) clearTimeout(sigkillTimer);
    if (options.signal) {
      options.signal.removeEventListener('abort', onAbort);
    }
  }
}

// ============================================================================
// 3. Local Native Simulator Discovery (`discoverLocalNativeSimulators`)
// ============================================================================

const SAFE_DEVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function isSafeDeviceId(id: string): boolean {
  const trimmed = id.trim();
  return SAFE_DEVICE_ID_RE.test(trimmed) && !trimmed.includes('..');
}

function assertSafeDeviceId(id: string, label: string): string {
  const trimmed = id.trim();
  if (!isSafeDeviceId(trimmed)) {
    throw new InvalidStreamInputError(`Invalid ${label} "${id}": disallowed characters`);
  }
  return trimmed;
}

/**
 * Parses `xcrun simctl list devices booted -j` JSON output into booted iOS simulator descriptors.
 */
export function parseSimctlBootedJson(stdout: string): LocalNativeSimulator[] {
  if (!stdout.trim()) return [];
  let parsed: { devices?: Record<string, Array<Record<string, unknown>>> };
  try {
    parsed = JSON.parse(stdout) as { devices?: Record<string, Array<Record<string, unknown>>> };
  } catch {
    return [];
  }
  const devicesByRuntime = parsed.devices;
  if (!devicesByRuntime || typeof devicesByRuntime !== 'object') return [];

  const results: LocalNativeSimulator[] = [];
  for (const [runtimeKey, list] of Object.entries(devicesByRuntime)) {
    if (!Array.isArray(list)) continue;
    const runtimeLabel = runtimeKey
      .replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, '')
      .replace(/-/g, ' ');
    for (const dev of list) {
      if (dev.state !== 'Booted') continue;
      if (dev.isAvailable === false) continue;
      const udid = typeof dev.udid === 'string' ? dev.udid.trim() : '';
      if (!udid || !isSafeDeviceId(udid)) continue;
      const name = typeof dev.name === 'string' && dev.name.trim() ? dev.name.trim() : udid;
      results.push({
        id: `ios-${udid}`,
        platform: 'ios',
        name,
        udid,
        runtime: runtimeLabel,
        state: 'booted',
      });
    }
  }
  return results;
}

/**
 * Parses `adb devices -l` text output into booted/connected Android emulator & device descriptors.
 */
export function parseAdbDevicesOutput(stdout: string): LocalNativeSimulator[] {
  if (!stdout.trim()) return [];
  const results: LocalNativeSimulator[] = [];
  const lines = stdout.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) continue;
    const tokens = line.split(/\s+/);
    const serial = tokens[0] ?? '';
    const state = tokens[1] ?? '';
    if (state !== 'device') continue;
    if (!serial || !isSafeDeviceId(serial)) continue;

    let model: string | undefined;
    let deviceCode: string | undefined;
    let transportId: string | undefined;
    for (const tok of tokens.slice(2)) {
      if (tok.startsWith('model:')) model = tok.slice('model:'.length);
      else if (tok.startsWith('device:')) deviceCode = tok.slice('device:'.length);
      else if (tok.startsWith('transport_id:')) transportId = tok.slice('transport_id:'.length);
    }

    const name = (model ?? deviceCode ?? serial).replace(/_/g, ' ');
    results.push({
      id: `android-${serial}`,
      platform: 'android',
      name,
      serial,
      ...(model ? { model } : {}),
      ...(transportId ? { transportId } : {}),
      state: 'booted',
    });
  }
  return results;
}

/**
 * Discovers booted local Xcode iOS Simulators (macOS) and Android Emulators/devices (cross-platform).
 */
export async function discoverLocalNativeSimulators(
  options: DiscoverSimulatorsOptions = {}
): Promise<LocalNativeSimulator[]> {
  const runner = options.runner ?? defaultCommandRunner;
  const hostPlatform = options.platform ?? process.platform;
  const includeIos = options.includeIos ?? hostPlatform === 'darwin';
  const includeAndroid = options.includeAndroid ?? true;

  const discovered: LocalNativeSimulator[] = [];

  if (includeIos) {
    const res = await runner('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'], {
      timeoutMs: 5000,
    });
    if (res.exitCode === 0) {
      discovered.push(...parseSimctlBootedJson(res.stdout));
    }
  }

  if (includeAndroid) {
    const res = await runner('adb', ['devices', '-l'], { timeoutMs: 5000 });
    if (res.exitCode === 0) {
      discovered.push(...parseAdbDevicesOutput(res.stdout));
    }
  }

  return discovered;
}

// ============================================================================
// 4. Strict Input Sanitization & Command Builders (Zero Shell Injection)
// ============================================================================

const MAX_COORD = 10_000;
const MAX_TEXT_LEN = 512;
const SAFE_ANDROID_TEXT_RE = /^[A-Za-z0-9 ._@:/+=,][A-Za-z0-9 ._@:/+=,-]*$/;
const ANDROID_KEY_ALIASES: Readonly<Record<string, string>> = {
  enter: 'KEYCODE_ENTER',
  return: 'KEYCODE_ENTER',
  backspace: 'KEYCODE_DEL',
  delete: 'KEYCODE_FORWARD_DEL',
  tab: 'KEYCODE_TAB',
  space: 'KEYCODE_SPACE',
  escape: 'KEYCODE_ESCAPE',
  esc: 'KEYCODE_ESCAPE',
  home: 'KEYCODE_HOME',
  back: 'KEYCODE_BACK',
  arrowup: 'KEYCODE_DPAD_UP',
  arrowdown: 'KEYCODE_DPAD_DOWN',
  arrowleft: 'KEYCODE_DPAD_LEFT',
  arrowright: 'KEYCODE_DPAD_RIGHT',
  up: 'KEYCODE_DPAD_UP',
  down: 'KEYCODE_DPAD_DOWN',
  left: 'KEYCODE_DPAD_LEFT',
  right: 'KEYCODE_DPAD_RIGHT',
};
const VALID_ANDROID_KEYCODE_NAME_RE = /^KEYCODE_[A-Z0-9_]{1,32}$/;

function assertFiniteCoordinate(val: unknown, name: string): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > MAX_COORD) {
    throw new InvalidStreamInputError(
      `Invalid coordinate "${name}": expected finite number in [0, ${MAX_COORD}]`
    );
  }
  return Math.round(val);
}

/**
 * Validates and builds safe `adb` argument arrays for Android input forwarding.
 * Throws `InvalidStreamInputError` on any shell metacharacter, control character,
 * non-finite coordinate, invalid serial, or unknown keycode.
 */
export function buildSanitizedAndroidInputArgs(
  serialInput: string,
  event: StreamInputEvent
): { command: 'adb'; args: string[] } {
  const serial = assertSafeDeviceId(serialInput, 'android serial');

  if (event.type === 'tap') {
    const x = assertFiniteCoordinate(event.x, 'x');
    const y = assertFiniteCoordinate(event.y, 'y');
    return {
      command: 'adb',
      args: ['-s', serial, 'shell', 'input', 'tap', String(x), String(y)],
    };
  }

  if (event.type === 'swipe') {
    const x1 = assertFiniteCoordinate(event.x1, 'x1');
    const y1 = assertFiniteCoordinate(event.y1, 'y1');
    const x2 = assertFiniteCoordinate(event.x2, 'x2');
    const y2 = assertFiniteCoordinate(event.y2, 'y2');
    const rawDuration = event.durationMs ?? 250;
    if (typeof rawDuration !== 'number' || !Number.isFinite(rawDuration)) {
      throw new InvalidStreamInputError('Invalid swipe durationMs: must be a finite number');
    }
    const durationMs = Math.max(10, Math.min(5000, Math.round(rawDuration)));
    return {
      command: 'adb',
      args: [
        '-s',
        serial,
        'shell',
        'input',
        'swipe',
        String(x1),
        String(y1),
        String(x2),
        String(y2),
        String(durationMs),
      ],
    };
  }

  if (event.type === 'text') {
    if (typeof event.text !== 'string' || event.text.length === 0) {
      throw new InvalidStreamInputError('Invalid text input: non-empty string required');
    }
    if (event.text.length > MAX_TEXT_LEN) {
      throw new InvalidStreamInputError(`Invalid text input: exceeds ${MAX_TEXT_LEN} characters`);
    }
    if (!SAFE_ANDROID_TEXT_RE.test(event.text)) {
      throw new InvalidStreamInputError(
        'Invalid text input: contains disallowed shell metacharacters or control characters'
      );
    }
    // `adb shell input text` expects `%s` for spaces; single-quote so `/system/bin/sh -c` cannot interpret globs/metachars
    const encoded = event.text.replace(/ /g, '%s');
    return {
      command: 'adb',
      args: ['-s', serial, 'shell', 'input', 'text', `'${encoded}'`],
    };
  }

  if (event.type === 'key') {
    if (typeof event.key === 'number') {
      if (!Number.isInteger(event.key) || event.key < 0 || event.key > 310) {
        throw new InvalidStreamInputError('Invalid numeric Android keycode: expected integer in [0, 310]');
      }
      return {
        command: 'adb',
        args: ['-s', serial, 'shell', 'input', 'keyevent', String(event.key)],
      };
    }
    if (typeof event.key !== 'string' || event.key.trim().length === 0) {
      throw new InvalidStreamInputError('Invalid key input: non-empty string or integer keycode required');
    }
    const trimmed = event.key.trim();
    const mapped = ANDROID_KEY_ALIASES[trimmed.toLowerCase()] ?? trimmed.toUpperCase();
    if (!VALID_ANDROID_KEYCODE_NAME_RE.test(mapped)) {
      throw new InvalidStreamInputError(`Invalid Android key "${event.key}": not an allowed keycode`);
    }
    return {
      command: 'adb',
      args: ['-s', serial, 'shell', 'input', 'keyevent', mapped],
    };
  }

  if (event.type === 'openurl') {
    const safeUrl = validateSafeOpenUrl(event.url);
    return {
      command: 'adb',
      args: ['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `'${safeUrl}'`],
    };
  }

  throw new InvalidStreamInputError(`Unsupported Android input event type: ${(event as { type: string }).type}`);
}

const DISALLOWED_URL_CHARS_RE = /[\s\0\r\n"'`$;|&<>\\()[\]{}*?~#!]/;
const DISALLOWED_URL_SCHEMES = new Set([
  'intent:',
  'content:',
  'javascript:',
  'file:',
  'data:',
  'vbscript:',
]);
const ALLOWED_URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:$/;

export function validateSafeOpenUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0 || rawUrl.length > 2048) {
    throw new InvalidStreamInputError('Invalid openurl: non-empty URL string (<= 2048 chars) required');
  }
  const trimmed = rawUrl.trim();
  if (DISALLOWED_URL_CHARS_RE.test(trimmed)) {
    throw new InvalidStreamInputError('Invalid openurl: contains disallowed whitespace or shell characters');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new InvalidStreamInputError(`Invalid openurl: "${trimmed}" is not a valid URL`);
  }
  const proto = parsed.protocol.toLowerCase();
  if (!ALLOWED_URL_SCHEME_RE.test(proto) || DISALLOWED_URL_SCHEMES.has(proto)) {
    throw new InvalidStreamInputError(`Disallowed URL scheme "${proto}" for openurl`);
  }
  return trimmed;
}

/**
 * Validates and builds safe `xcrun simctl` commands for iOS Simulator input events (`openurl` / `clipboard`).
 * Pointer/keyboard events (`tap`/`swipe`/`text`/`key`) are validated and delegated to `iosInputHandler` hooks.
 */
export function validateStreamInputEvent(raw: unknown): StreamInputEvent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidStreamInputError('Input payload must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const type = obj.type;
  if (type === 'tap') {
    return {
      type: 'tap',
      x: assertFiniteCoordinate(obj.x, 'x'),
      y: assertFiniteCoordinate(obj.y, 'y'),
    };
  }
  if (type === 'swipe') {
    const rawDur = obj.durationMs ?? 250;
    if (typeof rawDur !== 'number' || !Number.isFinite(rawDur)) {
      throw new InvalidStreamInputError('Invalid swipe durationMs');
    }
    return {
      type: 'swipe',
      x1: assertFiniteCoordinate(obj.x1, 'x1'),
      y1: assertFiniteCoordinate(obj.y1, 'y1'),
      x2: assertFiniteCoordinate(obj.x2, 'x2'),
      y2: assertFiniteCoordinate(obj.y2, 'y2'),
      durationMs: Math.max(10, Math.min(5000, Math.round(rawDur))),
    };
  }
  if (type === 'text') {
    if (typeof obj.text !== 'string' || obj.text.length === 0 || obj.text.length > MAX_TEXT_LEN) {
      throw new InvalidStreamInputError('Invalid text input: expected string of 1..512 chars');
    }
    if (!SAFE_ANDROID_TEXT_RE.test(obj.text)) {
      throw new InvalidStreamInputError(
        'Invalid text input: contains disallowed shell metacharacters or control characters'
      );
    }
    return { type: 'text', text: obj.text };
  }
  if (type === 'key') {
    if (typeof obj.key === 'number') {
      if (!Number.isInteger(obj.key) || obj.key < 0 || obj.key > 310) {
        throw new InvalidStreamInputError('Invalid keycode');
      }
      return { type: 'key', key: obj.key };
    }
    if (typeof obj.key !== 'string' || obj.key.trim().length === 0) {
      throw new InvalidStreamInputError('Invalid key input');
    }
    const trimmed = obj.key.trim();
    const mapped = ANDROID_KEY_ALIASES[trimmed.toLowerCase()] ?? trimmed.toUpperCase();
    if (!VALID_ANDROID_KEYCODE_NAME_RE.test(mapped)) {
      throw new InvalidStreamInputError(`Invalid key "${obj.key}"`);
    }
    return { type: 'key', key: mapped };
  }
  if (type === 'openurl') {
    return { type: 'openurl', url: validateSafeOpenUrl(obj.url) };
  }
  if (type === 'clipboard') {
    if (typeof obj.text !== 'string' || obj.text.length > 8192 || /[\0]/.test(obj.text)) {
      throw new InvalidStreamInputError('Invalid clipboard text');
    }
    return { type: 'clipboard', text: obj.text };
  }
  throw new InvalidStreamInputError(`Unsupported input event type "${String(type)}"`);
}

export function buildSanitizedIosSimctlInput(
  udidInput: string,
  event: Extract<StreamInputEvent, { type: 'openurl' | 'clipboard' }>
): { command: 'xcrun'; args: string[]; stdin?: string } {
  const udid = assertSafeDeviceId(udidInput, 'ios udid');
  if (event.type === 'openurl') {
    const safeUrl = validateSafeOpenUrl(event.url);
    return {
      command: 'xcrun',
      args: ['simctl', 'openurl', udid, safeUrl],
    };
  }
  return {
    command: 'xcrun',
    args: ['simctl', 'pbcopy', udid],
    stdin: event.text,
  };
}

// ============================================================================
// 5. Built-in Live Viewer HTML & Index Pages
// ============================================================================

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function renderStreamViewerHtml(meta: StreamSessionMetadata): string {
  const safeName = escapeHtml(meta.device.name);
  const safeId = escapeHtml(meta.id);
  const safePlatform = escapeHtml(meta.device.platform.toUpperCase());
  const mimeType = meta.format === 'jpeg' ? 'image/jpeg' : 'image/png';
  const inputLabel = meta.allowInput ? 'Interactive' : 'View-Only (--no-input)';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenPeach Stream — ${safeName}</title>
  <style>
    :root { color-scheme: dark; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; }
    body { margin: 0; background: #0b0f1a; color: #f8fafc; display: flex; flex-direction: column; min-height: 100vh; }
    header { display: flex; align-items: center; justify-content: space-between; padding: 12px 18px; background: #111827; border-bottom: 1px solid #1f2937; gap: 12px; }
    .meta { display: flex; align-items: center; gap: 10px; font-size: 13px; }
    .badge { padding: 3px 8px; border-radius: 999px; background: #1e293b; color: #93c5fd; font-weight: 600; font-size: 11px; }
    .badge.readonly { color: #fbbf24; }
    main { flex: 1; display: flex; align-items: center; justify-content: center; padding: 16px; }
    #stage { position: relative; max-height: 85vh; border-radius: 22px; overflow: hidden; box-shadow: 0 24px 60px rgba(0,0,0,0.55); border: 2px solid #334155; background: #020617; }
    #frame { display: block; max-height: 84vh; max-width: 92vw; user-select: none; -webkit-user-drag: none; cursor: ${meta.allowInput ? 'pointer' : 'default'}; }
    #status { font-size: 12px; color: #94a3b8; }
  </style>
</head>
<body>
  <header>
    <div class="meta">
      <strong>${safeName}</strong>
      <span class="badge">${safePlatform}</span>
      <span class="badge ${meta.allowInput ? '' : 'readonly'}">${escapeHtml(inputLabel)}</span>
      <span id="status">Connecting…</span>
    </div>
    <div class="meta">
      <a href="/api/streams" style="color:#93c5fd;text-decoration:none;">/api/streams</a>
    </div>
  </header>
  <main>
    <div id="stage">
      <img id="frame" alt="Live stream for ${safeId}" />
    </div>
  </main>
  <script>
    const streamId = ${safeJsonForInlineScript(meta.id)};
    const allowInput = ${safeJsonForInlineScript(meta.allowInput)};
    const mimeType = ${safeJsonForInlineScript(mimeType)};
    const img = document.getElementById('frame');
    const statusEl = document.getElementById('status');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(proto + '//' + location.host + '/ws/stream/' + encodeURIComponent(streamId));
    ws.binaryType = 'arraybuffer';
    let lastBlobUrl = null;
    let frameCount = 0;

    ws.onopen = () => { statusEl.textContent = 'Live'; };
    ws.onclose = () => { statusEl.textContent = 'Disconnected'; };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'hello') {
            statusEl.textContent = 'Live (' + msg.fps + ' fps cap)';
          }
        } catch {}
        return;
      }
      frameCount += 1;
      const blob = new Blob([ev.data], { type: mimeType });
      const url = URL.createObjectURL(blob);
      img.src = url;
      if (lastBlobUrl) URL.revokeObjectURL(lastBlobUrl);
      lastBlobUrl = url;
      statusEl.textContent = 'Live · ' + frameCount + ' frames';
    };

    if (allowInput) {
      let downPos = null;
      const toDeviceCoord = (ev) => {
        const rect = img.getBoundingClientRect();
        const natW = img.naturalWidth || rect.width || 1;
        const natH = img.naturalHeight || rect.height || 1;
        return {
          x: Math.round(((ev.clientX - rect.left) / Math.max(1, rect.width)) * natW),
          y: Math.round(((ev.clientY - rect.top) / Math.max(1, rect.height)) * natH),
        };
      };
      img.addEventListener('pointerdown', (ev) => { downPos = toDeviceCoord(ev); });
      img.addEventListener('pointerup', (ev) => {
        if (!downPos || ws.readyState !== WebSocket.OPEN) return;
        const upPos = toDeviceCoord(ev);
        const dist = Math.hypot(upPos.x - downPos.x, upPos.y - downPos.y);
        if (dist < 12) {
          ws.send(JSON.stringify({ type: 'tap', x: upPos.x, y: upPos.y }));
        } else {
          ws.send(JSON.stringify({ type: 'swipe', x1: downPos.x, y1: downPos.y, x2: upPos.x, y2: upPos.y, durationMs: 220 }));
        }
        downPos = null;
      });
      window.addEventListener('keydown', (ev) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (ev.key.length === 1 && /^[A-Za-z0-9 ._@:/?+=,-]$/.test(ev.key)) {
          ws.send(JSON.stringify({ type: 'text', text: ev.key }));
        } else {
          ws.send(JSON.stringify({ type: 'key', key: ev.key }));
        }
      });
    }
  </script>
</body>
</html>`;
}

function renderIndexHtml(streams: StreamSessionMetadata[]): string {
  const items = streams
    .map(
      (s) =>
        `<li><a href="${escapeHtml(s.viewerUrl)}">${escapeHtml(s.device.name)}</a> <code>${escapeHtml(s.id)}</code> (${escapeHtml(s.device.platform)}, ${s.allowInput ? 'interactive' : 'view-only'})</li>`
    )
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>OpenPeach Local Streams</title></head>
<body style="font-family:system-ui,sans-serif;background:#0b0f1a;color:#f8fafc;padding:24px;">
  <h1>OpenPeach Local Simulator Streams</h1>
  <ul>${items || '<li>No active streams</li>'}</ul>
  <p><a href="/api/streams" style="color:#93c5fd;">JSON metadata (/api/streams)</a></p>
</body>
</html>`;
}

// ============================================================================
// 6. Local Simulator Stream Manager (Loopback HTTP + WebSocket Server)
// ============================================================================

const STREAM_PROXY_HEADERS = ['x-forwarded-for', 'cf-connecting-ip', 'forwarded', 'x-real-ip'];

function validateStreamLoopbackRequest(req: Request): string | null {
  if (STREAM_PROXY_HEADERS.some((h) => req.headers.has(h))) {
    return 'Proxy headers are not allowed on the local stream server.';
  }
  const hostHeader = req.headers.get('host')?.trim();
  if (!hostHeader) {
    return 'Missing Host header on local stream server.';
  }
  if (/[\s/?#@]/.test(hostHeader)) {
    return `Invalid Host header "${hostHeader}".`;
  }
  let parsedHost: URL;
  try {
    parsedHost = new URL(`http://${hostHeader}`);
    if (
      !isLoopbackHost(parsedHost.hostname) ||
      parsedHost.username !== '' ||
      parsedHost.password !== '' ||
      parsedHost.pathname !== '/' ||
      parsedHost.search !== '' ||
      parsedHost.hash !== ''
    ) {
      return `Rejected non-loopback Host header "${hostHeader}".`;
    }
  } catch {
    return `Invalid Host header "${hostHeader}".`;
  }
  const origin = req.headers.get('origin');
  if (origin !== null) {
    try {
      const parsedOrigin = new URL(origin);
      if (
        (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') ||
        parsedOrigin.host !== parsedHost.host
      ) {
        return `Rejected cross-origin Origin "${origin}" for Host "${hostHeader}".`;
      }
    } catch {
      return `Invalid Origin "${origin}".`;
    }
  }
  return null;
}

function isJsonContentType(req: Request): boolean {
  const ct = req.headers.get('content-type')?.trim() ?? '';
  return /^application\/json(?:\s*;|$)/i.test(ct);
}

function safeDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function areBytesEqual(a: Uint8Array | null, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.byteLength) return false;
  return Buffer.compare(a, b) === 0;
}

export class LocalSimulatorStreamManager {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly runner: CommandRunner;
  private readonly ffmpegPath?: string | null;
  private readonly iosInputHandler?: (
    device: LocalNativeSimulator,
    event: StreamInputEvent
  ) => Promise<void> | void;
  private readonly stateFilePath?: string;
  private readonly wsBackpressureLimitBytes?: number;

  private server: Server<StreamWsData> | null = null;
  private readonly streams = new Map<string, ActiveStreamRecord>();
  private viewerSeq = 0;
  private shutdownResolvers: Array<() => void> = [];
  private shutdownSignaled = false;

  constructor(options: StreamManagerOptions = {}) {
    this.host = options.host ?? '127.0.0.1';
    this.requestedPort = options.port ?? 4317;
    this.runner = options.runner ?? defaultCommandRunner;
    this.ffmpegPath = options.ffmpegPath;
    this.iosInputHandler = options.iosInputHandler;
    this.stateFilePath = options.stateFilePath;
    this.wsBackpressureLimitBytes = options.wsBackpressureLimitBytes;
  }

  private getWsBackpressureLimit(frameByteLength: number): number {
    if (this.wsBackpressureLimitBytes !== undefined) {
      return this.wsBackpressureLimitBytes;
    }
    return Math.max(frameByteLength * 4, DEFAULT_WS_BACKPRESSURE_LIMIT_BYTES);
  }

  get serverUrl(): string | null {
    if (!this.server) return null;
    return `http://${this.host}:${this.server.port}`;
  }

  get port(): number | null {
    return this.server?.port ?? null;
  }

  async startServer(): Promise<{ url: string; port: number }> {
    if (this.server) {
      return { url: this.serverUrl!, port: this.server.port ?? this.requestedPort };
    }

    this.shutdownSignaled = false;
    const manager = this;
    this.server = Bun.serve<StreamWsData>({
      hostname: this.host,
      port: this.requestedPort,
      fetch(req, server) {
        return manager.handleHttpRequest(req, server);
      },
      websocket: {
        open(ws) {
          manager.handleWsOpen(ws);
        },
        message(ws, message) {
          void manager.handleWsMessage(ws, message);
        },
        close(ws) {
          manager.handleWsClose(ws);
        },
      },
    });

    this.persistStateFile();
    return { url: this.serverUrl!, port: this.server.port ?? this.requestedPort };
  }

  async startStream(options: StartStreamOptions): Promise<StreamSessionMetadata> {
    if (!this.server) {
      await this.startServer();
    }

    const id = assertSafeDeviceId(options.id ?? options.device.id, 'stream id');
    if (this.streams.has(id)) {
      throw new Error(`Stream "${id}" is already active`);
    }

    const fps = Math.max(1, Math.min(60, Math.round(options.fps ?? 15)));
    const format: StreamFrameFormat = options.format ?? 'png';
    const allowInput = options.allowInput !== false;
    const abortController = new AbortController();
    const captureFn =
      options.captureFrame ??
      ((dev, fmt) => this.defaultCaptureFrame(dev, fmt, abortController.signal));

    let recordPath: string | undefined;
    let recordTempDir: string | undefined;
    if (options.recordPath) {
      recordPath = path.resolve(options.recordPath);
      recordTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-stream-rec-'));
    }

    const rec: ActiveStreamRecord = {
      id,
      device: options.device,
      fps,
      effectiveFps: fps,
      format,
      allowInput,
      startedAt: new Date().toISOString(),
      frameCount: 0,
      droppedFrames: 0,
      deduplicatedFrames: 0,
      lastFrameBytes: null,
      viewers: new Set(),
      captureFn,
      timer: null,
      loopActive: false,
      captureInFlight: false,
      capturePromise: null,
      abortController,
      stopped: false,
      recordPath,
      recordTempDir,
      recordedFrames: 0,
    };

    this.streams.set(id, rec);

    // Only start capturing immediately if recording is requested; otherwise stay idle until a viewer connects
    if (rec.recordPath) {
      this.ensureCaptureLoop(rec);
    }

    this.persistStateFile();
    return this.toMetadata(rec);
  }

  listStreams(): StreamSessionMetadata[] {
    return Array.from(this.streams.values()).map((rec) => this.toMetadata(rec));
  }

  getStream(id: string): StreamSessionMetadata | null {
    const rec = this.streams.get(id);
    return rec ? this.toMetadata(rec) : null;
  }

  async dispatchInput(streamId: string, rawEvent: unknown): Promise<void> {
    const rec = this.streams.get(streamId);
    if (!rec) {
      throw new Error(`Stream not found: ${streamId}`);
    }
    if (!rec.allowInput) {
      throw new InvalidStreamInputError('Input disabled (--no-input view-only mode)');
    }

    const event = validateStreamInputEvent(rawEvent);

    if (rec.device.platform === 'android') {
      const serial = rec.device.serial ?? rec.device.id.replace(/^android-/, '');
      const { command, args } = buildSanitizedAndroidInputArgs(serial, event);
      const res = await this.runner(command, args, { timeoutMs: 5000 });
      if (res.exitCode !== 0) {
        throw new Error(`adb input failed (exit ${res.exitCode}): ${res.stderr.trim()}`);
      }
      return;
    }

    if (rec.device.platform === 'ios') {
      const udid = rec.device.udid ?? rec.device.id.replace(/^ios-/, '');
      if (event.type === 'openurl' || event.type === 'clipboard') {
        const built = buildSanitizedIosSimctlInput(udid, event);
        const res = await this.runner(built.command, built.args, {
          stdin: built.stdin,
          timeoutMs: 5000,
        });
        if (res.exitCode !== 0) {
          throw new Error(`simctl ${event.type} failed (exit ${res.exitCode}): ${res.stderr.trim()}`);
        }
        return;
      }
      if (this.iosInputHandler) {
        await this.iosInputHandler(rec.device, event);
        return;
      }
      throw new InvalidStreamInputError(
        `iOS Simulator "${event.type}" requires an iosInputHandler hook (simctl natively supports openurl/clipboard)`
      );
    }

    // Local OpenPeach simulator target
    if (this.iosInputHandler) {
      await this.iosInputHandler(rec.device, event);
    }
  }

  async stopStream(id: string): Promise<{ stopped: boolean; recording?: StreamRecordingSummary }> {
    const rec = this.streams.get(id);
    if (!rec) return { stopped: false };

    rec.stopped = true;
    rec.loopActive = false;
    if (rec.timer) {
      clearTimeout(rec.timer);
      rec.timer = null;
    }
    rec.abortController.abort();

    for (const ws of Array.from(rec.viewers)) {
      try {
        ws.close(1000, 'Stream stopped');
      } catch {
        // ignore close errors
      }
    }
    rec.viewers.clear();
    this.streams.delete(id);

    if (rec.capturePromise) {
      await rec.capturePromise.catch(() => null);
    }

    let recording: StreamRecordingSummary | undefined;
    if (rec.recordPath && rec.recordTempDir) {
      try {
        recording = await this.finalizeRecording(rec);
      } finally {
        fs.rmSync(rec.recordTempDir, { recursive: true, force: true });
      }
    }

    this.persistStateFile();
    return { stopped: true, ...(recording ? { recording } : {}) };
  }

  waitForShutdown(): Promise<void> {
    if (this.shutdownSignaled || !this.server) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.shutdownResolvers.push(resolve);
    });
  }

  private notifyShutdown(): void {
    this.shutdownSignaled = true;
    const resolvers = this.shutdownResolvers.splice(0, this.shutdownResolvers.length);
    for (const resolve of resolvers) {
      resolve();
    }
  }

  async stopAll(options: { closeServer?: boolean; notifyShutdown?: boolean } = {}): Promise<{
    stoppedIds: string[];
    recordings: StreamRecordingSummary[];
    errors?: Array<{ id: string; error: string }>;
  }> {
    const ids = Array.from(this.streams.keys());
    const stoppedIds: string[] = [];
    const recordings: StreamRecordingSummary[] = [];
    const errors: Array<{ id: string; error: string }> = [];
    try {
      for (const id of ids) {
        try {
          const res = await this.stopStream(id);
          if (res.stopped) stoppedIds.push(id);
          if (res.recording) recordings.push(res.recording);
        } catch (err) {
          errors.push({ id, error: err instanceof Error ? err.message : String(err) });
        }
      }
    } finally {
      if (options.closeServer !== false && this.server) {
        try {
          this.server.stop(true);
        } catch {
          // ignore
        }
        this.server = null;
      }
      if (this.stateFilePath) {
        try {
          const lst = fs.lstatSync(this.stateFilePath);
          if (!lst.isSymbolicLink()) {
            fs.unlinkSync(this.stateFilePath);
          }
        } catch {
          // ignore
        }
      }
      if (options.notifyShutdown !== false) {
        this.notifyShutdown();
      }
    }
    return { stoppedIds, recordings, ...(errors.length > 0 ? { errors } : {}) };
  }

  // --------------------------------------------------------------------------
  // Internal HTTP / WebSocket Handlers
  // --------------------------------------------------------------------------

  private jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body, null, 2), {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  private async handleHttpRequest(
    req: Request,
    server: Server<StreamWsData>
  ): Promise<Response | undefined> {
    const securityError = validateStreamLoopbackRequest(req);
    if (securityError) {
      return this.jsonResponse({ ok: false, error: securityError }, 403);
    }

    const url = new URL(req.url);
    const pathname = url.pathname;

    // WebSocket upgrade: /ws/stream/:id
    const wsMatch = /^\/ws\/stream\/([^/]+)$/.exec(pathname);
    if (wsMatch) {
      const streamId = safeDecodeURIComponent(wsMatch[1]!);
      if (streamId === null) {
        return this.jsonResponse({ ok: false, error: 'Malformed stream ID encoding' }, 400);
      }
      if (!this.streams.has(streamId)) {
        return this.jsonResponse({ ok: false, error: `Stream not found: ${streamId}` }, 404);
      }
      const viewerId = `viewer-${++this.viewerSeq}`;
      const upgraded = server.upgrade(req, { data: { streamId, viewerId } });
      if (upgraded) return undefined;
      return this.jsonResponse({ ok: false, error: 'WebSocket upgrade failed' }, 400);
    }

    // GET / -> index page
    if (req.method === 'GET' && pathname === '/') {
      return new Response(renderIndexHtml(this.listStreams()), {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    // GET /api/streams -> list active streams
    if (req.method === 'GET' && pathname === '/api/streams') {
      return this.jsonResponse({
        ok: true,
        serverUrl: this.serverUrl,
        streams: this.listStreams(),
      });
    }

    // GET /stream/:id -> built-in HTML live viewer
    const viewerMatch = /^\/stream\/([^/]+)$/.exec(pathname);
    if (req.method === 'GET' && viewerMatch) {
      const streamId = safeDecodeURIComponent(viewerMatch[1]!);
      if (streamId === null) {
        return this.jsonResponse({ ok: false, error: 'Malformed stream ID encoding' }, 400);
      }
      const meta = this.getStream(streamId);
      if (!meta) {
        return new Response(`Stream not found: ${escapeHtml(streamId)}`, { status: 404 });
      }
      return new Response(renderStreamViewerHtml(meta), {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    // GET /api/streams/:id
    const metaMatch = /^\/api\/streams\/([^/]+)$/.exec(pathname);
    if (req.method === 'GET' && metaMatch) {
      const streamId = safeDecodeURIComponent(metaMatch[1]!);
      if (streamId === null) {
        return this.jsonResponse({ ok: false, error: 'Malformed stream ID encoding' }, 400);
      }
      const meta = this.getStream(streamId);
      if (!meta) return this.jsonResponse({ ok: false, error: `Stream not found: ${streamId}` }, 404);
      return this.jsonResponse({ ok: true, stream: meta });
    }

    // GET /api/streams/:id/frame -> on-demand single frame
    const frameMatch = /^\/api\/streams\/([^/]+)\/frame$/.exec(pathname);
    if (req.method === 'GET' && frameMatch) {
      const streamId = safeDecodeURIComponent(frameMatch[1]!);
      if (streamId === null) {
        return this.jsonResponse({ ok: false, error: 'Malformed stream ID encoding' }, 400);
      }
      const rec = this.streams.get(streamId);
      if (!rec) return this.jsonResponse({ ok: false, error: `Stream not found: ${streamId}` }, 404);
      const bytes = await this.captureSingleFrame(rec);
      if (!bytes) {
        return this.jsonResponse(
          { ok: false, error: rec.lastError ?? 'Failed to capture frame' },
          503
        );
      }
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          'Content-Type': rec.format === 'jpeg' ? 'image/jpeg' : 'image/png',
          'Cache-Control': 'no-store',
        },
      });
    }

    // Enforce application/json Content-Type on all POST endpoints
    if (req.method === 'POST' && !isJsonContentType(req)) {
      return this.jsonResponse(
        { ok: false, error: 'Content-Type must be application/json' },
        415
      );
    }

    // POST /api/streams/:id/input
    const inputMatch = /^\/api\/streams\/([^/]+)\/input$/.exec(pathname);
    if (req.method === 'POST' && inputMatch) {
      const streamId = safeDecodeURIComponent(inputMatch[1]!);
      if (streamId === null) {
        return this.jsonResponse({ ok: false, error: 'Malformed stream ID encoding' }, 400);
      }
      const rec = this.streams.get(streamId);
      if (!rec) return this.jsonResponse({ ok: false, error: `Stream not found: ${streamId}` }, 404);
      if (!rec.allowInput) {
        return this.jsonResponse(
          { ok: false, error: 'Input disabled (--no-input view-only mode)' },
          403
        );
      }
      let payload: unknown;
      try {
        payload = await req.json();
      } catch {
        return this.jsonResponse({ ok: false, error: 'Invalid JSON request body' }, 400);
      }
      try {
        await this.dispatchInput(streamId, payload);
        return this.jsonResponse({ ok: true });
      } catch (err) {
        const status = err instanceof InvalidStreamInputError ? 400 : 500;
        return this.jsonResponse(
          { ok: false, error: err instanceof Error ? err.message : String(err) },
          status
        );
      }
    }

    // POST /api/streams/:id/stop or /api/streams/stop-all
    if (req.method === 'POST' && pathname === '/api/streams/stop-all') {
      const result = await this.stopAll({ closeServer: false, notifyShutdown: false });
      const srv = this.server;
      this.server = null;
      if (srv) {
        queueMicrotask(() => {
          Promise.resolve(srv.stop(false))
            .catch(() => {})
            .finally(() => this.notifyShutdown());
        });
      } else {
        this.notifyShutdown();
      }
      return this.jsonResponse({ ok: true, ...result });
    }

    const stopMatch = /^\/api\/streams\/([^/]+)\/stop$/.exec(pathname);
    if (req.method === 'POST' && stopMatch) {
      const streamId = safeDecodeURIComponent(stopMatch[1]!);
      if (streamId === null) {
        return this.jsonResponse({ ok: false, error: 'Malformed stream ID encoding' }, 400);
      }
      const res = await this.stopStream(streamId);
      if (!res.stopped) {
        return this.jsonResponse({ ok: false, error: `Stream not found: ${streamId}` }, 404);
      }
      return this.jsonResponse({ ok: true, ...res });
    }

    return this.jsonResponse({ ok: false, error: 'Not found' }, 404);
  }

  private handleWsOpen(ws: ServerWebSocket<StreamWsData>): void {
    const rec = this.streams.get(ws.data.streamId);
    if (!rec || rec.stopped) {
      ws.close(1008, 'Stream not found');
      return;
    }
    rec.viewers.add(ws);
    ws.send(
      JSON.stringify({
        type: 'hello',
        streamId: rec.id,
        device: rec.device,
        allowInput: rec.allowInput,
        fps: rec.fps,
        format: rec.format,
      })
    );
    if (rec.lastFrameBytes) {
      try {
        const highWaterMark = this.getWsBackpressureLimit(rec.lastFrameBytes.byteLength);
        const buffered = typeof ws.getBufferedAmount === 'function' ? ws.getBufferedAmount() : 0;
        if (buffered <= highWaterMark) {
          ws.send(rec.lastFrameBytes);
        } else {
          rec.droppedFrames += 1;
        }
      } catch {
        rec.viewers.delete(ws);
        return;
      }
    }
    this.ensureCaptureLoop(rec);
  }

  private async handleWsMessage(
    ws: ServerWebSocket<StreamWsData>,
    message: string | Buffer
  ): Promise<void> {
    const rec = this.streams.get(ws.data.streamId);
    if (!rec) return;

    const text = typeof message === 'string' ? message : message.toString('utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      ws.send(JSON.stringify({ type: 'input_ack', ok: false, error: 'Invalid JSON message' }));
      return;
    }

    if (!rec.allowInput) {
      ws.send(
        JSON.stringify({
          type: 'input_ack',
          ok: false,
          error: 'Input disabled (--no-input view-only mode)',
        })
      );
      return;
    }

    try {
      await this.dispatchInput(rec.id, parsed);
      ws.send(JSON.stringify({ type: 'input_ack', ok: true }));
    } catch (err) {
      ws.send(
        JSON.stringify({
          type: 'input_ack',
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  private handleWsClose(ws: ServerWebSocket<StreamWsData>): void {
    const rec = this.streams.get(ws.data.streamId);
    if (!rec) return;
    rec.viewers.delete(ws);
    if (rec.viewers.size === 0 && !rec.recordPath) {
      if (rec.timer) {
        clearTimeout(rec.timer);
        rec.timer = null;
      }
      rec.loopActive = false;
    }
  }

  // --------------------------------------------------------------------------
  // On-Demand Adaptive Frame Capture & Recording
  // --------------------------------------------------------------------------

  private ensureCaptureLoop(rec: ActiveStreamRecord): void {
    if (rec.stopped || rec.loopActive || rec.timer !== null || rec.captureInFlight) return;
    if (rec.viewers.size === 0 && !rec.recordPath) return;

    rec.loopActive = true;
    const tick = async () => {
      rec.timer = null;
      if (rec.stopped || (rec.viewers.size === 0 && !rec.recordPath)) {
        rec.loopActive = false;
        return;
      }

      const startedMs = performance.now();
      await this.captureSingleFrame(rec);
      const elapsedMs = performance.now() - startedMs;

      const targetIntervalMs = 1000 / rec.fps;
      const actualIntervalMs = Math.max(targetIntervalMs, elapsedMs);
      rec.effectiveFps = Number(Math.min(rec.fps, 1000 / Math.max(1, actualIntervalMs)).toFixed(1));

      if (!rec.stopped && (rec.viewers.size > 0 || rec.recordPath)) {
        const delayMs = Math.max(5, Math.round(targetIntervalMs - elapsedMs));
        rec.timer = setTimeout(() => {
          void tick();
        }, delayMs);
        if (typeof rec.timer.unref === 'function') rec.timer.unref();
      } else {
        rec.loopActive = false;
      }
    };

    void tick();
  }

  private async captureSingleFrame(rec: ActiveStreamRecord): Promise<Uint8Array | null> {
    if (rec.captureInFlight) return rec.lastFrameBytes;
    if (rec.stopped) return null;
    rec.captureInFlight = true;
    const run = (async (): Promise<Uint8Array | null> => {
      try {
        const frame = await rec.captureFn(rec.device, rec.format);
        if (rec.stopped || !frame || frame.byteLength === 0) {
          return null;
        }
        const isDuplicate = areBytesEqual(rec.lastFrameBytes, frame);
        rec.lastFrameBytes = frame;
        rec.frameCount += 1;
        rec.lastFrameAt = new Date().toISOString();
        rec.lastError = undefined;
        if (isDuplicate) {
          rec.deduplicatedFrames += 1;
        }

        // Write frame asynchronously to temp recording directory when `--record` is enabled
        if (rec.recordTempDir && !rec.stopped) {
          rec.recordedFrames += 1;
          const ext = rec.format === 'jpeg' ? 'jpg' : 'png';
          const frameFile = path.join(
            rec.recordTempDir,
            `frame-${String(rec.recordedFrames).padStart(6, '0')}.${ext}`
          );
          await Bun.write(frameFile, frame);
        }

        if (rec.stopped) {
          return null;
        }

        // Broadcast binary frame to connected viewers (skip byte-identical static frames and backpressured viewers)
        if (!isDuplicate && rec.viewers.size > 0) {
          const highWaterMark = this.getWsBackpressureLimit(frame.byteLength);
          for (const ws of Array.from(rec.viewers)) {
            try {
              const buffered =
                typeof ws.getBufferedAmount === 'function' ? ws.getBufferedAmount() : 0;
              if (buffered > highWaterMark) {
                rec.droppedFrames += 1;
                continue;
              }
              ws.send(frame);
            } catch {
              rec.viewers.delete(ws);
            }
          }
        }
        return frame;
      } catch (err) {
        if (!rec.stopped) {
          rec.lastError = err instanceof Error ? err.message : String(err);
        }
        return null;
      } finally {
        rec.captureInFlight = false;
        rec.capturePromise = null;
        if (
          !rec.stopped &&
          !rec.loopActive &&
          rec.timer === null &&
          (rec.viewers.size > 0 || rec.recordPath)
        ) {
          this.ensureCaptureLoop(rec);
        }
      }
    })();
    rec.capturePromise = run;
    return run;
  }

  private async defaultCaptureFrame(
    device: LocalNativeSimulator,
    format: StreamFrameFormat,
    signal?: AbortSignal
  ): Promise<Uint8Array | null> {
    if (device.platform === 'ios') {
      const udid = assertSafeDeviceId(device.udid ?? device.id.replace(/^ios-/, ''), 'ios udid');
      const res = await this.runner(
        'xcrun',
        ['simctl', 'io', udid, 'screenshot', `--type=${format}`, '-'],
        { binary: true, timeoutMs: 5000, signal }
      );
      if (res.exitCode !== 0 || !res.stdoutBytes || res.stdoutBytes.byteLength === 0) {
        throw new Error(`simctl screenshot failed: ${res.stderr.trim()}`);
      }
      return res.stdoutBytes;
    }

    if (device.platform === 'android') {
      const serial = assertSafeDeviceId(
        device.serial ?? device.id.replace(/^android-/, ''),
        'android serial'
      );
      const res = await this.runner('adb', ['-s', serial, 'exec-out', 'screencap', '-p'], {
        binary: true,
        timeoutMs: 5000,
        signal,
      });
      if (res.exitCode !== 0 || !res.stdoutBytes || res.stdoutBytes.byteLength === 0) {
        throw new Error(`adb screencap failed: ${res.stderr.trim()}`);
      }
      return res.stdoutBytes;
    }

    return null;
  }

  private async finalizeRecording(rec: ActiveStreamRecord): Promise<StreamRecordingSummary | undefined> {
    if (!rec.recordPath || !rec.recordTempDir || rec.recordedFrames === 0) {
      return undefined;
    }
    const ffmpegBin =
      this.ffmpegPath === null || this.ffmpegPath === ''
        ? ''
        : typeof this.ffmpegPath === 'string'
          ? this.ffmpegPath
          : Bun.which('ffmpeg') ?? '';

    if (!ffmpegBin) {
      throw new Error(
        `ffmpeg is required to save MP4 recording "${rec.recordPath}", but was not found in PATH.`
      );
    }

    fs.mkdirSync(path.dirname(rec.recordPath), { recursive: true });
    const ext = rec.format === 'jpeg' ? 'jpg' : 'png';
    const inputPattern = path.join(rec.recordTempDir, `frame-%06d.${ext}`);
    const encodeFps = Math.max(1, Math.round(rec.effectiveFps || rec.fps));
    const res = await this.runner(
      ffmpegBin,
      [
        '-y',
        '-framerate',
        String(encodeFps),
        '-i',
        inputPattern,
        '-vf',
        'pad=ceil(iw/2)*2:ceil(ih/2)*2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        rec.recordPath,
      ],
      { timeoutMs: 120_000 }
    );
    if (res.exitCode !== 0) {
      throw new Error(`ffmpeg failed saving recording (exit ${res.exitCode}): ${res.stderr.trim()}`);
    }
    const bytes = fs.existsSync(rec.recordPath) ? fs.statSync(rec.recordPath).size : 0;
    return {
      streamId: rec.id,
      outPath: rec.recordPath,
      frameCount: rec.recordedFrames,
      fps: encodeFps,
      bytes,
    };
  }

  private toMetadata(rec: ActiveStreamRecord): StreamSessionMetadata {
    const base = this.serverUrl ?? `http://${this.host}:${this.requestedPort}`;
    const wsBase = base.replace(/^http/, 'ws');
    const encodedId = encodeURIComponent(rec.id);
    return {
      id: rec.id,
      device: rec.device,
      fps: rec.fps,
      effectiveFps: rec.effectiveFps,
      format: rec.format,
      allowInput: rec.allowInput,
      viewerCount: rec.viewers.size,
      frameCount: rec.frameCount,
      droppedFrames: rec.droppedFrames,
      deduplicatedFrames: rec.deduplicatedFrames,
      capturing: rec.loopActive || rec.timer !== null || rec.captureInFlight,
      recording: Boolean(rec.recordPath),
      ...(rec.recordPath ? { recordPath: rec.recordPath } : {}),
      recordedFrames: rec.recordedFrames,
      startedAt: rec.startedAt,
      ...(rec.lastFrameAt ? { lastFrameAt: rec.lastFrameAt } : {}),
      ...(rec.lastError ? { lastError: rec.lastError } : {}),
      viewerUrl: `${base}/stream/${encodedId}`,
      wsUrl: `${wsBase}/ws/stream/${encodedId}`,
      frameUrl: `${base}/api/streams/${encodedId}/frame`,
    };
  }

  private persistStateFile(): void {
    if (!this.stateFilePath || !this.server) return;
    try {
      const parentDir = path.dirname(this.stateFilePath);
      fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
      try {
        const lst = fs.lstatSync(this.stateFilePath);
        if (lst.isSymbolicLink()) {
          return;
        }
      } catch (err: any) {
        if (err?.code !== 'ENOENT') return;
      }
      fs.writeFileSync(
        this.stateFilePath,
        JSON.stringify(
          {
            pid: process.pid,
            serverUrl: this.serverUrl,
            streams: this.listStreams(),
          },
          null,
          2
        ),
        { mode: 0o600 }
      );
      try {
        fs.chmodSync(this.stateFilePath, 0o600);
      } catch {
        // ignore chmod failures on unsupported filesystems
      }
    } catch {
      // non-fatal
    }
  }
}

// ============================================================================
// 7. CLI Entrypoint (`runStreamCommand`)
// ============================================================================

export interface RunStreamCommandDeps {
  runner?: CommandRunner;
  platform?: NodeJS.Platform;
  stateFilePath?: string;
  /** When true, `stream start` returns immediately after starting instead of blocking on SIGINT (useful for tests). */
  detach?: boolean;
  onManagerCreated?: (manager: LocalSimulatorStreamManager) => void;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

function defaultStateFilePath(): string {
  return path.join(os.homedir(), '.openpeach', 'streams.json');
}

function parseStreamArgs(args: string[]) {
  const subcommand = args[0] && !args[0].startsWith('-') ? args[0] : 'list';
  const rest = args[0] && !args[0].startsWith('-') ? args.slice(1) : args;

  let json = false;
  let all = false;
  let listFlag = false;
  let noInput = false;
  let help = false;
  let fps = 15;
  let port = 4317;
  let format: StreamFrameFormat = 'png';
  let recordPath: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? '';
    if (a === '--json') json = true;
    else if (a === '--all') all = true;
    else if (a === '--list') listFlag = true;
    else if (a === '--no-input') noInput = true;
    else if (a === '--help' || a === '-h') help = true;
    else if (a === '--fps') fps = Number(rest[++i]);
    else if (a.startsWith('--fps=')) fps = Number(a.slice('--fps='.length));
    else if (a === '--port') port = Number(rest[++i]);
    else if (a.startsWith('--port=')) port = Number(a.slice('--port='.length));
    else if (a === '--format') format = (rest[++i] ?? 'png') as StreamFrameFormat;
    else if (a.startsWith('--format=')) format = a.slice('--format='.length) as StreamFrameFormat;
    else if (a === '--record') recordPath = rest[++i];
    else if (a.startsWith('--record=')) recordPath = a.slice('--record='.length);
    else if (!a.startsWith('-')) positional.push(a);
  }

  return {
    subcommand,
    json,
    all,
    listFlag,
    noInput,
    help,
    fps: Number.isFinite(fps) ? Math.max(1, Math.min(60, Math.round(fps))) : 15,
    port: Number.isFinite(port) ? Math.max(0, Math.min(65535, Math.round(port))) : 4317,
    format: format === 'jpeg' ? ('jpeg' as const) : ('png' as const),
    recordPath,
    positional,
  };
}

export async function runStreamCommand(
  args: string[],
  deps: RunStreamCommandDeps = {}
): Promise<number> {
  const out = deps.stdout ?? ((line: string) => console.log(line));
  const errOut = deps.stderr ?? ((line: string) => console.error(line));
  const parsed = parseStreamArgs(args);

  if (parsed.help || args.includes('--help') || args.includes('-h')) {
    out(STREAM_USAGE);
    return 0;
  }

  const stateFile = deps.stateFilePath ?? defaultStateFilePath();

  // `openpeach stream list` or `openpeach stream start --list`
  if (parsed.subcommand === 'list' || (parsed.subcommand === 'start' && parsed.listFlag)) {
    const simulators = await discoverLocalNativeSimulators({
      runner: deps.runner,
      platform: deps.platform,
    });
    if (parsed.json) {
      out(JSON.stringify({ ok: true, simulators }, null, 2));
    } else if (simulators.length === 0) {
      out('No booted iOS Simulators or Android Emulators detected.');
    } else {
      out(`Discovered ${simulators.length} booted local simulator(s):`);
      for (const sim of simulators) {
        const extra = sim.runtime ? ` (${sim.runtime})` : sim.model ? ` (${sim.model})` : '';
        out(`  - [${sim.platform}] ${sim.name}${extra}  id=${sim.id}`);
      }
    }
    return 0;
  }

  // `openpeach stream stop [--all|<id>]`
  if (parsed.subcommand === 'stop') {
    let stateStat: fs.Stats | null = null;
    try {
      stateStat = fs.lstatSync(stateFile);
    } catch {
      stateStat = null;
    }
    if (!stateStat) {
      const msg = 'No active local stream server found.';
      if (parsed.json) out(JSON.stringify({ ok: false, error: msg }, null, 2));
      else errOut(msg);
      return 1;
    }
    if (stateStat.isSymbolicLink()) {
      const msg = `Refusing to read symlink stream state file: ${stateFile}`;
      if (parsed.json) out(JSON.stringify({ ok: false, error: msg }, null, 2));
      else errOut(msg);
      return 1;
    }
    try {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as { serverUrl?: string };
      if (!state.serverUrl) throw new Error('Missing serverUrl in stream state file');
      let parsedServerUrl: URL;
      try {
        parsedServerUrl = new URL(state.serverUrl);
      } catch {
        throw new Error(`Invalid serverUrl in stream state file: "${state.serverUrl}"`);
      }
      if (
        parsedServerUrl.protocol !== 'http:' ||
        !isLoopbackHost(parsedServerUrl.hostname) ||
        parsedServerUrl.username !== '' ||
        parsedServerUrl.password !== ''
      ) {
        throw new Error(`Refusing non-loopback stream serverUrl: "${state.serverUrl}"`);
      }
      const baseServerUrl = `${parsedServerUrl.protocol}//${parsedServerUrl.host}`;
      const targetId = parsed.positional[0];
      const endpoint =
        parsed.all || !targetId
          ? `${baseServerUrl}/api/streams/stop-all`
          : `${baseServerUrl}/api/streams/${encodeURIComponent(targetId)}/stop`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const data = await res.json();
      if (parsed.json) out(JSON.stringify(data, null, 2));
      else out(res.ok ? `Stopped stream(s).` : `Failed to stop stream: ${JSON.stringify(data)}`);
      return res.ok ? 0 : 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (parsed.json) out(JSON.stringify({ ok: false, error: message }, null, 2));
      else errOut(`Error: ${message}`);
      return 1;
    }
  }

  // `openpeach stream start [ios|android|--all]`
  if (parsed.subcommand === 'start') {
    const targetFilter = parsed.positional[0]?.toLowerCase();
    const simulators = await discoverLocalNativeSimulators({
      runner: deps.runner,
      platform: deps.platform,
    });

    let selected: LocalNativeSimulator[];
    if (parsed.all) {
      selected = simulators;
    } else if (targetFilter === 'ios' || targetFilter === 'android') {
      selected = simulators.filter((s) => s.platform === targetFilter);
    } else if (targetFilter) {
      selected = simulators.filter(
        (s) =>
          s.id.toLowerCase() === targetFilter ||
          s.udid?.toLowerCase() === targetFilter ||
          s.serial?.toLowerCase() === targetFilter ||
          s.name.toLowerCase() === targetFilter
      );
    } else {
      selected = simulators.slice(0, 1);
    }

    if (selected.length === 0) {
      const msg = targetFilter
        ? `No booted local simulators matched "${targetFilter}".`
        : 'No booted local iOS Simulators or Android Emulators found.';
      if (parsed.json) out(JSON.stringify({ ok: false, error: msg }, null, 2));
      else errOut(msg);
      return 1;
    }

    const manager = new LocalSimulatorStreamManager({
      port: parsed.port,
      runner: deps.runner,
      stateFilePath: stateFile,
    });
    deps.onManagerCreated?.(manager);
    const { url } = await manager.startServer();

    const started: StreamSessionMetadata[] = [];
    try {
      for (let i = 0; i < selected.length; i++) {
        const dev = selected[i]!;
        let recFile = parsed.recordPath;
        if (parsed.recordPath && selected.length > 1) {
          const parsedRec = path.parse(parsed.recordPath);
          recFile = path.join(parsedRec.dir, `${parsedRec.name}-${i + 1}${parsedRec.ext}`);
        }
        const meta = await manager.startStream({
          device: dev,
          fps: parsed.fps,
          format: parsed.format,
          allowInput: !parsed.noInput,
          recordPath: recFile,
        });
        started.push(meta);
      }
    } catch (err) {
      await manager.stopAll();
      const message = err instanceof Error ? err.message : String(err);
      if (parsed.json) out(JSON.stringify({ ok: false, error: message }, null, 2));
      else errOut(`Error: ${message}`);
      return 1;
    }

    if (parsed.json) {
      out(JSON.stringify({ ok: true, serverUrl: url, streams: started }, null, 2));
    } else {
      out(`OpenPeach Local Stream Server listening at ${url}`);
      for (const s of started) {
        out(`  - ${s.device.name} (${s.device.platform}): ${s.viewerUrl}`);
      }
      out(`  JSON API: ${url}/api/streams`);
    }

    if (!deps.detach) {
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          process.off('SIGINT', onSignal);
          process.off('SIGTERM', onSignal);
          resolve();
        };
        const onSignal = () => {
          void manager.stopAll().finally(finish);
        };
        process.once('SIGINT', onSignal);
        process.once('SIGTERM', onSignal);
        void manager.waitForShutdown().then(finish);
      });
    }
    return 0;
  }

  errOut(`Unknown stream subcommand "${parsed.subcommand}".\n${STREAM_USAGE}`);
  return 1;
}
