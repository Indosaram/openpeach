/**
 * OpenPeach `.oprec` -> Native Simulator Replay Adapter
 *
 * Parses `.oprec` JSONL recordings with 1-based line-numbered error reporting,
 * supports additive `kind: 'os_event'` and `kind: 'checkpoint'` entries without
 * modifying `packages/streaming/src/protocol.ts` or `recorder.ts`, compiles
 * timestamp-ordered native replay plans with viewport coordinate scaling, and
 * executes them against a simulator harness via `NativeOprecReplayer`.
 *
 * Zero-VM safe: pure TypeScript with zero macOS/Xcode/simctl dependencies.
 */

import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isDevicePresetId, resolveDevicePreset } from '../../core/src/device-presets';
import type { InputEvent, SceneDiffPacket } from '../../streaming/src/protocol';
import type {
  OprecCommitEntry,
  OprecHeader,
  OprecInputEntry,
  OprecNetworkEntry,
  OprecRecording,
} from '../../streaming/src/recorder';
import type {
  NativeOprecReplayer,
  NativeOsEventSpec,
  NativeReplaySummary,
} from './native-verify-types';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const MIN_REPLAY_SPEED = 0.25;
export const MAX_REPLAY_SPEED = 4.0;
export const DEFAULT_REPLAY_SPEED = 1.0;

const VALID_INPUT_EVENT_TYPES: ReadonlySet<InputEvent['type']> = new Set([
  'tap',
  'text',
  'key',
  'compositionupdate',
  'compositionend',
  'selection',
  'blur',
  'scroll',
]);

// ---------------------------------------------------------------------------
// Error & Parsed Types
// ---------------------------------------------------------------------------

export class OprecParseError extends Error {
  readonly lineNumber: number;

  constructor(message: string, lineNumber: number) {
    super(message);
    this.name = 'OprecParseError';
    this.lineNumber = lineNumber;
  }
}

export interface OprecOsEventEntry {
  kind: 'os_event';
  seq: number;
  timestampMs: number;
  event: NativeOsEventSpec;
}

export interface OprecCheckpointEntry {
  kind: 'checkpoint';
  seq: number;
  timestampMs: number;
  label: string;
}

export interface ParsedNativeOprec {
  recording: OprecRecording;
  osEvents: OprecOsEventEntry[];
  checkpoints?: OprecCheckpointEntry[];
}

// ---------------------------------------------------------------------------
// Compiled Native Replay Plan Types
// ---------------------------------------------------------------------------

export interface NativeReplayOsEventAction {
  kind: 'os_event';
  seq: number;
  timestampMs: number;
  relativeTimestampMs: number;
  event: NativeOsEventSpec;
}

export interface NativeReplayUiInputAction {
  kind: 'ui_input';
  seq: number;
  timestampMs: number;
  relativeTimestampMs: number;
  frameNumber: number;
  inputType: InputEvent['type'];
  x?: number;
  y?: number;
  normalizedX?: number;
  normalizedY?: number;
  deltaY?: number;
  text?: string;
  testID?: string;
  key?: string;
  modifiers?: {
    shiftKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
  };
  rawEvent: InputEvent;
}

export interface NativeReplayCheckpointAction {
  kind: 'checkpoint';
  seq: number;
  timestampMs: number;
  relativeTimestampMs: number;
  label: string;
  frameNumber?: number;
  sceneHash?: string;
}

export type NativeReplayAction =
  | NativeReplayOsEventAction
  | NativeReplayUiInputAction
  | NativeReplayCheckpointAction;

export interface NativeTouchDriver {
  dispatch(action: NativeReplayUiInputAction): Promise<boolean>;
}

export interface NativeReplaySkippedRecord {
  actionIndex: number;
  seq: number;
  inputType: InputEvent['type'];
  reason: string;
}

export interface OprecNativeReplayerOptions {
  touchDriver?: NativeTouchDriver;
  sleep?: (ms: number) => Promise<void>;
  onSkippedAction?: (record: NativeReplaySkippedRecord) => void;
}

// ---------------------------------------------------------------------------
// Internal Validation Helpers
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function lineError(lineNumber: number, detail: string): OprecParseError {
  return new OprecParseError(`Invalid .oprec JSONL at line ${lineNumber}: ${detail}`, lineNumber);
}

function validateOsEventSpec(raw: unknown, lineNumber: number): NativeOsEventSpec {
  if (!isPlainObject(raw)) {
    throw lineError(lineNumber, 'os_event.event must be an object');
  }
  const kind = raw.kind;
  if (kind === 'openurl') {
    if (typeof raw.url !== 'string' || raw.url.trim().length === 0) {
      throw lineError(lineNumber, 'os_event openurl requires a non-empty string "url"');
    }
    return { kind: 'openurl', url: raw.url };
  }
  if (kind === 'location') {
    if (!isFiniteNumber(raw.lat) || raw.lat < -90 || raw.lat > 90) {
      throw lineError(lineNumber, 'os_event location requires finite "lat" in [-90, 90]');
    }
    if (!isFiniteNumber(raw.lon) || raw.lon < -180 || raw.lon > 180) {
      throw lineError(lineNumber, 'os_event location requires finite "lon" in [-180, 180]');
    }
    return { kind: 'location', lat: raw.lat, lon: raw.lon };
  }
  if (kind === 'privacy') {
    if (raw.action !== 'grant' && raw.action !== 'revoke') {
      throw lineError(lineNumber, 'os_event privacy requires "action" to be "grant" or "revoke"');
    }
    if (typeof raw.service !== 'string' || raw.service.trim().length === 0) {
      throw lineError(lineNumber, 'os_event privacy requires a non-empty string "service"');
    }
    return { kind: 'privacy', action: raw.action, service: raw.service };
  }
  if (kind === 'push') {
    if (!isPlainObject(raw.payload)) {
      throw lineError(lineNumber, 'os_event push requires an object "payload"');
    }
    return { kind: 'push', payload: raw.payload };
  }
  throw lineError(
    lineNumber,
    `unsupported os_event kind ${JSON.stringify(kind)} (expected openurl, location, privacy, or push)`,
  );
}

function validateInputEvent(raw: unknown, lineNumber: number): InputEvent {
  if (!isPlainObject(raw)) {
    throw lineError(lineNumber, 'input.event must be an object');
  }
  const type = raw.type;
  if (typeof type !== 'string' || !VALID_INPUT_EVENT_TYPES.has(type as InputEvent['type'])) {
    throw lineError(lineNumber, `unsupported input.event.type ${JSON.stringify(type)}`);
  }
  if (type === 'tap') {
    if (!isFiniteNumber(raw.x) || !isFiniteNumber(raw.y)) {
      throw lineError(lineNumber, 'tap input requires finite numeric "x" and "y"');
    }
  } else if (type === 'text' || type === 'compositionupdate' || type === 'compositionend') {
    if (typeof raw.value !== 'string') {
      throw lineError(lineNumber, `${type} input requires string "value"`);
    }
  } else if (type === 'key') {
    if (typeof raw.key !== 'string') {
      throw lineError(lineNumber, 'key input requires string "key"');
    }
  } else if (type === 'scroll') {
    if (!isFiniteNumber(raw.deltaY)) {
      throw lineError(lineNumber, 'scroll input requires finite numeric "deltaY"');
    }
    if (raw.x !== undefined && !isFiniteNumber(raw.x)) {
      throw lineError(lineNumber, 'scroll input "x" must be a finite number when provided');
    }
    if (raw.y !== undefined && !isFiniteNumber(raw.y)) {
      throw lineError(lineNumber, 'scroll input "y" must be a finite number when provided');
    }
  } else if (type === 'selection') {
    if (!isFiniteNumber(raw.selectionStart)) {
      throw lineError(lineNumber, 'selection input requires finite numeric "selectionStart"');
    }
  }
  return raw as unknown as InputEvent;
}

// ---------------------------------------------------------------------------
// Line-Numbered `.oprec` Parser
// ---------------------------------------------------------------------------

/**
 * Parses `.oprec` JSONL line-by-line with 1-based line-numbered error reporting.
 * Compatible with `SceneRecorder.parseJSONL` (`header`, `input`, `commit`, `network`)
 * while additionally supporting `kind: 'os_event'` and `kind: 'checkpoint'` entries.
 */
export function parseOprecForNativeReplay(jsonl: string): ParsedNativeOprec {
  if (typeof jsonl !== 'string') {
    throw new OprecParseError('Invalid .oprec JSONL: input must be a string', 0);
  }

  const lines = jsonl.split(/\r?\n/);

  let header: OprecHeader | null = null;
  const inputs: OprecInputEntry[] = [];
  const commits: OprecCommitEntry[] = [];
  const network: OprecNetworkEntry[] = [];
  const osEvents: OprecOsEventEntry[] = [];
  const checkpoints: OprecCheckpointEntry[] = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    const trimmed = lines[i]!.trim();
    if (trimmed.length === 0) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw lineError(lineNumber, `malformed JSON (${msg})`);
    }

    if (!isPlainObject(parsed)) {
      throw lineError(lineNumber, 'entry must be a JSON object');
    }

    const kind = parsed.kind;
    if (typeof kind !== 'string') {
      throw lineError(lineNumber, 'entry is missing string "kind" field');
    }

    if (kind === 'header') {
      if (parsed.version !== 1) {
        throw lineError(lineNumber, `unsupported header version ${JSON.stringify(parsed.version)}`);
      }
      if (typeof parsed.appName !== 'string') {
        throw lineError(lineNumber, 'header requires string "appName"');
      }
      if (typeof parsed.profile !== 'string') {
        throw lineError(lineNumber, 'header requires string "profile"');
      }
      if (typeof parsed.createdAtIso !== 'string') {
        throw lineError(lineNumber, 'header requires string "createdAtIso"');
      }
      header = {
        kind: 'header',
        version: 1,
        appName: parsed.appName,
        profile: parsed.profile,
        createdAtIso: parsed.createdAtIso,
      };
    } else if (kind === 'input') {
      if (!isFiniteNumber(parsed.seq)) {
        throw lineError(lineNumber, 'input entry requires finite numeric "seq"');
      }
      if (!isFiniteNumber(parsed.timestampMs)) {
        throw lineError(lineNumber, 'input entry requires finite numeric "timestampMs"');
      }
      if (!isFiniteNumber(parsed.frameNumber)) {
        throw lineError(lineNumber, 'input entry requires finite numeric "frameNumber"');
      }
      const event = validateInputEvent(parsed.event, lineNumber);
      inputs.push({
        kind: 'input',
        seq: parsed.seq,
        timestampMs: parsed.timestampMs,
        frameNumber: parsed.frameNumber,
        event,
      });
    } else if (kind === 'commit') {
      if (!isFiniteNumber(parsed.seq)) {
        throw lineError(lineNumber, 'commit entry requires finite numeric "seq"');
      }
      if (!isFiniteNumber(parsed.timestampMs)) {
        throw lineError(lineNumber, 'commit entry requires finite numeric "timestampMs"');
      }
      if (!isFiniteNumber(parsed.frameNumber)) {
        throw lineError(lineNumber, 'commit entry requires finite numeric "frameNumber"');
      }
      if (typeof parsed.sceneHash !== 'string') {
        throw lineError(lineNumber, 'commit entry requires string "sceneHash"');
      }
      if (!isPlainObject(parsed.diff)) {
        throw lineError(lineNumber, 'commit entry requires object "diff"');
      }
      commits.push({
        kind: 'commit',
        seq: parsed.seq,
        timestampMs: parsed.timestampMs,
        frameNumber: parsed.frameNumber,
        sceneHash: parsed.sceneHash,
        diff: parsed.diff as unknown as SceneDiffPacket,
      });
    } else if (kind === 'network') {
      if (!isFiniteNumber(parsed.seq)) {
        throw lineError(lineNumber, 'network entry requires finite numeric "seq"');
      }
      if (!isFiniteNumber(parsed.timestampMs)) {
        throw lineError(lineNumber, 'network entry requires finite numeric "timestampMs"');
      }
      if (typeof parsed.url !== 'string') {
        throw lineError(lineNumber, 'network entry requires string "url"');
      }
      if (typeof parsed.method !== 'string') {
        throw lineError(lineNumber, 'network entry requires string "method"');
      }
      if (!isFiniteNumber(parsed.status)) {
        throw lineError(lineNumber, 'network entry requires finite numeric "status"');
      }
      network.push({
        kind: 'network',
        seq: parsed.seq,
        timestampMs: parsed.timestampMs,
        url: parsed.url,
        method: parsed.method,
        status: parsed.status,
        body: parsed.body,
        headers: isPlainObject(parsed.headers)
          ? (parsed.headers as Record<string, string>)
          : undefined,
      });
    } else if (kind === 'os_event') {
      if (!isFiniteNumber(parsed.seq)) {
        throw lineError(lineNumber, 'os_event entry requires finite numeric "seq"');
      }
      if (!isFiniteNumber(parsed.timestampMs)) {
        throw lineError(lineNumber, 'os_event entry requires finite numeric "timestampMs"');
      }
      const event = validateOsEventSpec(parsed.event, lineNumber);
      osEvents.push({
        kind: 'os_event',
        seq: parsed.seq,
        timestampMs: parsed.timestampMs,
        event,
      });
    } else if (kind === 'checkpoint') {
      if (!isFiniteNumber(parsed.timestampMs)) {
        throw lineError(lineNumber, 'checkpoint entry requires finite numeric "timestampMs"');
      }
      const seq = parsed.seq === undefined ? 0 : parsed.seq;
      if (!isFiniteNumber(seq)) {
        throw lineError(lineNumber, 'checkpoint entry "seq" must be a finite number when provided');
      }
      const label =
        typeof parsed.label === 'string' && parsed.label.trim().length > 0
          ? parsed.label.trim()
          : `checkpoint-s${seq}`;
      checkpoints.push({
        kind: 'checkpoint',
        seq,
        timestampMs: parsed.timestampMs,
        label,
      });
    } else {
      throw lineError(lineNumber, `unknown entry kind ${JSON.stringify(kind)}`);
    }
  }

  if (!header) {
    throw new OprecParseError('Invalid .oprec recording: missing header line', 0);
  }

  const result: ParsedNativeOprec = {
    recording: { header, inputs, commits, network },
    osEvents,
  };
  if (checkpoints.length > 0) {
    result.checkpoints = checkpoints;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Plan Compiler (Coordinate Scaling & Timestamp Ordering)
// ---------------------------------------------------------------------------

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

function resolveSourceViewportSize(
  parsed: ParsedNativeOprec,
  fallbackSize: { width: number; height: number },
): { width: number; height: number } {
  for (const commit of parsed.recording.commits) {
    const rect = commit.diff?.fullScene?.modelRect ?? commit.diff?.fullScene?.presentationRect;
    if (rect && isFiniteNumber(rect.width) && rect.width > 0 && isFiniteNumber(rect.height) && rect.height > 0) {
      return { width: rect.width, height: rect.height };
    }
  }

  const profile = parsed.recording.header.profile?.trim();
  if (profile && isDevicePresetId(profile)) {
    const preset = resolveDevicePreset(profile);
    if (preset.width > 0 && preset.height > 0) {
      return { width: preset.width, height: preset.height };
    }
  }

  return fallbackSize;
}

function actionKindOrder(kind: NativeReplayAction['kind']): number {
  if (kind === 'os_event') return 0;
  if (kind === 'ui_input') return 1;
  return 2;
}

/**
 * Compiles a parsed `.oprec` recording into a timestamp-ordered list of
 * `NativeReplayAction`s with viewport coordinate scaling for `tap`/`scroll`.
 */
export function compileOprecToNativePlan(
  parsed: ParsedNativeOprec,
  deviceSize: { width: number; height: number },
): NativeReplayAction[] {
  if (
    !deviceSize ||
    !isFiniteNumber(deviceSize.width) ||
    deviceSize.width <= 0 ||
    !isFiniteNumber(deviceSize.height) ||
    deviceSize.height <= 0
  ) {
    throw new RangeError(
      `Invalid target deviceSize: expected positive finite width and height, got ${JSON.stringify(deviceSize)}`,
    );
  }

  const sourceSize = resolveSourceViewportSize(parsed, deviceSize);
  const scaleX = deviceSize.width / sourceSize.width;
  const scaleY = deviceSize.height / sourceSize.height;

  const actions: NativeReplayAction[] = [];

  for (const entry of parsed.osEvents) {
    actions.push({
      kind: 'os_event',
      seq: entry.seq,
      timestampMs: entry.timestampMs,
      relativeTimestampMs: 0,
      event: entry.event,
    });
  }

  for (const entry of parsed.recording.inputs) {
    const ev = entry.event;
    const action: NativeReplayUiInputAction = {
      kind: 'ui_input',
      seq: entry.seq,
      timestampMs: entry.timestampMs,
      relativeTimestampMs: 0,
      frameNumber: entry.frameNumber,
      inputType: ev.type,
      rawEvent: ev,
    };

    if (ev.type === 'tap') {
      const normX = clamp(ev.x / sourceSize.width, 0, 1);
      const normY = clamp(ev.y / sourceSize.height, 0, 1);
      action.normalizedX = roundCoord(normX * 100) / 100;
      action.normalizedY = roundCoord(normY * 100) / 100;
      action.x = roundCoord(clamp(ev.x * scaleX, 0, deviceSize.width));
      action.y = roundCoord(clamp(ev.y * scaleY, 0, deviceSize.height));
    } else if (ev.type === 'scroll') {
      if (ev.x !== undefined) {
        const normX = clamp(ev.x / sourceSize.width, 0, 1);
        action.normalizedX = roundCoord(normX * 100) / 100;
        action.x = roundCoord(clamp(ev.x * scaleX, 0, deviceSize.width));
      }
      if (ev.y !== undefined) {
        const normY = clamp(ev.y / sourceSize.height, 0, 1);
        action.normalizedY = roundCoord(normY * 100) / 100;
        action.y = roundCoord(clamp(ev.y * scaleY, 0, deviceSize.height));
      }
      action.deltaY = roundCoord(ev.deltaY * scaleY);
      if (ev.testID !== undefined) {
        action.testID = ev.testID;
      }
    } else if (ev.type === 'text') {
      action.text = ev.value;
      if (ev.testID !== undefined) {
        action.testID = ev.testID;
      }
    } else if (ev.type === 'compositionupdate' || ev.type === 'compositionend') {
      action.text = ev.value;
    } else if (ev.type === 'key') {
      action.key = ev.key;
      action.modifiers = {
        shiftKey: ev.shiftKey,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey,
        altKey: ev.altKey,
      };
    }

    actions.push(action);
  }

  for (const commit of parsed.recording.commits) {
    if (commit.diff?.isKeyframe === true) {
      actions.push({
        kind: 'checkpoint',
        seq: commit.seq,
        timestampMs: commit.timestampMs,
        relativeTimestampMs: 0,
        label: `keyframe-f${commit.frameNumber}-s${commit.seq}`,
        frameNumber: commit.frameNumber,
        sceneHash: commit.sceneHash,
      });
    }
  }

  for (const cp of parsed.checkpoints ?? []) {
    actions.push({
      kind: 'checkpoint',
      seq: cp.seq,
      timestampMs: cp.timestampMs,
      relativeTimestampMs: 0,
      label: cp.label,
    });
  }

  actions.sort((a, b) => {
    if (a.timestampMs !== b.timestampMs) {
      return a.timestampMs - b.timestampMs;
    }
    if (a.seq !== b.seq) {
      return a.seq - b.seq;
    }
    return actionKindOrder(a.kind) - actionKindOrder(b.kind);
  });

  if (actions.length > 0) {
    const baseTs = actions[0]!.timestampMs;
    for (const action of actions) {
      action.relativeTimestampMs = Math.max(0, action.timestampMs - baseTs);
    }
  }

  return actions;
}

// ---------------------------------------------------------------------------
// Speed Multiplier & Native Replayer Implementation
// ---------------------------------------------------------------------------

/**
 * Clamps replay speed multiplier into `[0.25, 4.0]`, defaulting to `1.0`
 * when omitted or `NaN`.
 */
export function clampReplaySpeed(speedMultiplier?: number): number {
  if (speedMultiplier === undefined || Number.isNaN(speedMultiplier)) {
    return DEFAULT_REPLAY_SPEED;
  }
  return clamp(speedMultiplier, MIN_REPLAY_SPEED, MAX_REPLAY_SPEED);
}

function sanitizeCheckpointLabel(label: string): string {
  const cleaned = label
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, 64) : 'checkpoint';
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class OprecNativeReplayer implements NativeOprecReplayer {
  private readonly touchDriver?: NativeTouchDriver;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly onSkippedAction?: (record: NativeReplaySkippedRecord) => void;

  constructor(options: OprecNativeReplayerOptions = {}) {
    this.touchDriver = options.touchDriver;
    this.sleepFn = options.sleep ?? defaultSleep;
    this.onSkippedAction = options.onSkippedAction;
  }

  async replayFile(opts: {
    oprecPath: string;
    udid: string;
    bundleId: string;
    deviceSize: { width: number; height: number };
    outDir: string;
    speedMultiplier?: number;
    injectOsEvent: (ev: NativeOsEventSpec) => Promise<void>;
    captureCheckpoint: (label: string, outPath: string) => Promise<boolean | void>;
  }): Promise<NativeReplaySummary> {
    const startedAt = Date.now();
    const jsonl = readFileSync(opts.oprecPath, 'utf8');
    const parsed = parseOprecForNativeReplay(jsonl);
    const plan = compileOprecToNativePlan(parsed, opts.deviceSize);
    const speed = clampReplaySpeed(opts.speedMultiplier);

    mkdirSync(opts.outDir, { recursive: true });

    let executedActions = 0;
    let skippedActions = 0;
    let checkpointsCaptured = 0;
    const checkpointPaths: string[] = [];
    let prevRelativeMs = 0;

    for (let i = 0; i < plan.length; i++) {
      const action = plan[i]!;
      const deltaMs = action.relativeTimestampMs - prevRelativeMs;
      if (deltaMs > 0) {
        const waitMs = deltaMs / speed;
        if (waitMs > 0) {
          await this.sleepFn(waitMs);
        }
      }
      prevRelativeMs = action.relativeTimestampMs;

      if (action.kind === 'os_event') {
        await opts.injectOsEvent(action.event);
        executedActions += 1;
      } else if (action.kind === 'ui_input') {
        if (!this.touchDriver) {
          skippedActions += 1;
          this.onSkippedAction?.({
            actionIndex: i,
            seq: action.seq,
            inputType: action.inputType,
            reason: 'No UI touch driver configured for native simulator replay',
          });
        } else {
          const dispatched = await this.touchDriver.dispatch(action);
          if (dispatched) {
            executedActions += 1;
          } else {
            skippedActions += 1;
            this.onSkippedAction?.({
              actionIndex: i,
              seq: action.seq,
              inputType: action.inputType,
              reason: 'UI touch driver declined or failed to dispatch input action',
            });
          }
        }
      } else if (action.kind === 'checkpoint') {
        const nextIdx = checkpointsCaptured + 1;
        const idxPrefix = String(nextIdx).padStart(3, '0');
        const filename = `checkpoint-${idxPrefix}-${sanitizeCheckpointLabel(action.label)}.png`;
        const outPath = path.join(opts.outDir, filename);
        const captured = await opts.captureCheckpoint(action.label, outPath);
        if (captured !== false) {
          checkpointsCaptured += 1;
          checkpointPaths.push(outPath);
        }
      }
    }

    return {
      oprecPath: opts.oprecPath,
      totalInputs: parsed.recording.inputs.length + parsed.osEvents.length,
      executedActions,
      skippedActions,
      checkpointsCaptured,
      checkpointPaths,
      durationMs: Math.max(0, Date.now() - startedAt),
    };
  }
}
