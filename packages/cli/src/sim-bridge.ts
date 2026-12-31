/**
 * @openpeach/cli — Persistent Multi-Simulator Control Plane & HTTP/JSON Bridge
 *
 * Enables stateful, persistent multi-simulator sessions across CLI invocations,
 * MCP tool calls, and concurrent AI agents:
 *   - Stable hex sim IDs (`a1`, `a2`, ..., `ff`) & persisted `currentSimId`
 *   - Per-sim exclusive write leases (`claim`, 10m TTL, `--force`, read/close bypass)
 *   - Agent auto-detection & agent-aware auto-settle
 *   - Unified 2000-event semantic timeline with per-identity read cursors
 *   - Consistent secret/PII redaction (`--redact`)
 *   - Observability stores (logs, network) & device state/storage registries
 *   - Isolated persistent storage profiles under `<stateDir>/profiles/<id>`
 *   - In-sim Agent messaging queue (`listen`, `info`, `reply`)
 *   - Loopback-only HTTP/JSON bridge server + typed client
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FrameLoop,
  QARunner,
  buildAccessibilityTree,
  decodePngToRgba,
  findByTestId,
  getVisualRectInScene,
  hitTest,
  installSkiaTextMeasurer,
  listDevicePresets,
  renderSceneWithSkia,
  resolveDevicePreset,
  type AccessibilityNode,
  type DevicePreset,
  type LayoutNode,
  type RenderEnvironment,
} from '../../core/src/index.ts';
import { createCounterApp } from '../../../examples/counter-app/app.ts';
import { createReactNativeApp } from '../../../examples/rn-app/app.ts';
import {
  createDetoxDriver,
  dispatchDetoxRpc,
  type DetoxDriver,
  type QARunnerLike,
} from '../../detox/src/index.ts';
import { isLoopbackHost } from './studio-access.ts';
import { AgentSessionManager } from './agent-session-manager.ts';
import type { AgentSession } from './commands/agent.ts';
import type {
  AgentProviderId,
  ApprovalDecision,
  InspectedNodeContext,
} from '../../web/src/agent-devtool-panel.ts';

// ============================================================================
// Constants & Environment Detection
// ============================================================================

export const DEFAULT_BRIDGE_HOST = '127.0.0.1';
export const DEFAULT_BRIDGE_PORT = 7668;
export const DEFAULT_LEASE_TTL_MS = 10 * 60 * 1000;
export const TIMELINE_MAX_EVENTS = 2000;
export const DEFAULT_AGENT_SETTLE_MIN_MS = 800;
export const DEFAULT_AGENT_SETTLE_DEFAULT_MS = 1200;
export const DEFAULT_AGENT_SETTLE_MAX_MS = 3000;
export const DEFAULT_HUMAN_SETTLE_MS = 200;

export const AGENT_ENV_VARS = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_THREAD_ID',
  'CODEX_SANDBOX',
  'CURSOR_TRACE_ID',
  'CURSOR_AGENT',
  'GEMINI_CLI',
  'OPENCODE',
  'AIDER_MODEL',
] as const;

export const TIMELINE_EVENT_KINDS = [
  'tap',
  'type',
  'scroll',
  'swipe',
  'screen',
  'toast',
  'alert',
  'keyboard',
  'fetch',
  'console',
  'error',
  'permission',
  'location',
  'push',
  'lifecycle',
  'animation',
  'gesture',
  'defaults',
  'storage',
] as const;

export type TimelineEventKind = (typeof TIMELINE_EVENT_KINDS)[number];

export const NOISY_TIMELINE_KINDS: readonly TimelineEventKind[] = [
  'animation',
  'gesture',
] as const;

export const PERMISSION_KINDS = [
  'app-tracking-transparency',
  'bluetooth',
  'calendars',
  'camera',
  'contacts',
  'face-id',
  'local-network',
  'location-always',
  'location-when-in-use',
  'media-library',
  'microphone',
  'motion',
  'notifications',
  'photo-library',
  'photo-library-add-only',
  'reminders',
  'siri',
  'speech-recognition',
] as const;

export type PermissionKind = (typeof PERMISSION_KINDS)[number];

export const PERMISSION_STATUSES = [
  'not-determined',
  'restricted',
  'denied',
  'authorized',
  'limited',
  'provisional',
  'ephemeral',
  'unavailable',
] as const;

export type PermissionStatus = (typeof PERMISSION_STATUSES)[number];
export type PermissionAccuracy = 'reduced' | 'full';

export const DEVICE_POSTURES = ['closed', 'book', 'open', 'laptop', 'tent'] as const;
export type DevicePosture = (typeof DEVICE_POSTURES)[number];

export type LogLevel = 'log' | 'info' | 'warn' | 'error' | 'debug';
export type DefaultsValueType = 'string' | 'number' | 'boolean' | 'json';
export type SimTargetKind = 'demo' | 'rn' | 'custom';

export interface AgentDetectionResult {
  isAgent: boolean;
  source: string | null;
}

export function detectAgentEnvironment(
  env: Record<string, string | undefined> = process.env
): AgentDetectionResult {
  const explicitOpenPeach = env.OPENPEACH_AGENT?.trim();
  if (explicitOpenPeach === '0') return { isAgent: false, source: 'OPENPEACH_AGENT=0' };
  if (explicitOpenPeach === '1') return { isAgent: true, source: 'OPENPEACH_AGENT=1' };

  const explicitPeach = env.PEACH_AGENT?.trim();
  if (explicitPeach === '0') return { isAgent: false, source: 'PEACH_AGENT=0' };
  if (explicitPeach === '1') return { isAgent: true, source: 'PEACH_AGENT=1' };

  for (const key of AGENT_ENV_VARS) {
    const val = env[key];
    if (typeof val === 'string' && val.trim().length > 0 && val.trim() !== '0') {
      return { isAgent: true, source: key };
    }
  }
  return { isAgent: false, source: null };
}

export function resolveCallerIdentity(
  override?: string,
  env: Record<string, string | undefined> = process.env
): string {
  if (override && override.trim().length > 0) return override.trim();
  if (env.OPENPEACH_CLI_IDENTITY?.trim()) return env.OPENPEACH_CLI_IDENTITY.trim();
  if (env.PEACH_CLI_IDENTITY?.trim()) return env.PEACH_CLI_IDENTITY.trim();
  if (env.CODEX_THREAD_ID?.trim()) return `codex:${env.CODEX_THREAD_ID.trim()}`;
  if (env.CURSOR_TRACE_ID?.trim()) return `cursor:${env.CURSOR_TRACE_ID.trim()}`;
  if (env.CLAUDE_CODE_ENTRYPOINT?.trim()) return `claude:${env.CLAUDE_CODE_ENTRYPOINT.trim()}`;
  if (env.CLAUDECODE?.trim()) return 'claude-code';
  if (env.GEMINI_CLI?.trim()) return 'gemini-cli';
  if (env.OPENCODE?.trim()) return 'opencode';
  if (env.AIDER_MODEL?.trim()) return `aider:${env.AIDER_MODEL.trim()}`;
  try {
    const username = os.userInfo().username;
    if (username) return `user:${username}`;
  } catch {
    // Fallback when OS userInfo is unavailable
  }
  return 'default';
}

export function resolveBridgePort(
  env: Record<string, string | undefined> = process.env
): number {
  const raw = env.OPENPEACH_BRIDGE_PORT;
  if (raw) {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
      return parsed;
    }
  }
  return DEFAULT_BRIDGE_PORT;
}

export function resolveBridgeStateDir(
  override?: string,
  env: Record<string, string | undefined> = process.env
): string {
  if (override && override.trim().length > 0) return path.resolve(override);
  if (env.OPENPEACH_BRIDGE_STATE_DIR?.trim()) {
    return path.resolve(env.OPENPEACH_BRIDGE_STATE_DIR.trim());
  }
  return path.join(os.homedir(), '.openpeach', 'bridge');
}

export function parseDurationMs(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) {
      throw new Error(`Invalid duration: ${input}`);
    }
    return input;
  }
  const trimmed = input.trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid duration "${input}". Expected e.g. 500ms, 5s, 2m, 1h.`);
  }
  const value = Number(match[1]);
  const unit = match[2] ?? 'ms';
  switch (unit) {
    case 'ms':
      return Math.round(value);
    case 's':
      return Math.round(value * 1000);
    case 'm':
      return Math.round(value * 60 * 1000);
    case 'h':
      return Math.round(value * 60 * 60 * 1000);
    default:
      return Math.round(value);
  }
}

// ============================================================================
// Consistent Secret & PII Redaction
// ============================================================================

const SENSITIVE_KEY_RE =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|passwd|secret|client[-_]?secret)$/i;

export function redactString(input: string): string {
  let out = input;
  // Bearer & Basic auth tokens
  out = out.replace(/((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]');
  // JWTs (header.payload.signature starting with eyJ)
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?![A-Za-z0-9_-])/g,
    '[REDACTED_JWT]'
  );
  // Known API key prefixes
  out = out.replace(
    /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|gho_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16})(?![A-Za-z0-9_-])/g,
    '[REDACTED_KEY]'
  );
  // JSON key-value secrets (e.g. "access_token": "...", "password": "...", "api_key": "...", "authorization": "...")
  out = out.replace(
    /("(?:access[-_]?token|refresh[-_]?token|api[-_]?key|apikey|password|passwd|secret|client[-_]?secret|authorization|x-api-key|token)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi,
    '$1"[REDACTED]"'
  );
  // Raw HTTP Authorization / X-API-Key header lines (preserve already-redacted Bearer/Basic tokens)
  out = out.replace(
    /(Authorization:[ \t]*)(?![ \t]*(?:Bearer|Basic)[ \t]+\[REDACTED\]|[ \t]*\[REDACTED\])[^\r\n|]+/gi,
    '$1[REDACTED]'
  );
  out = out.replace(/(X-API-Key:[ \t]*)(?![ \t]*\[REDACTED\])[^\r\n|]+/gi, '$1[REDACTED]');
  // URL embedded credentials: scheme://user:pass@host
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+:[^/\s@]+@)/gi, '$1[REDACTED]@');
  // Query / key=value secrets
  out = out.replace(
    /([?&;,\s]|^)(token|access_token|refresh_token|api_key|apikey|password|passwd|secret|auth|authorization)=([^&\s"'`]+)/gi,
    '$1$2=[REDACTED]'
  );
  // Emails
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]');
  return out;
}

export function redactValue<T>(value: T): T {
  if (typeof value === 'string') {
    return redactString(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactValue(v);
      }
    }
    return out as T;
  }
  return value;
}

// ============================================================================
// Domain Types
// ============================================================================

export interface SimLease {
  owner: string;
  acquiredAt: number;
  lastActivityAt: number;
  ttlMs: number;
  expiresAt: number;
}

export class SimLeaseError extends Error {
  readonly code = 'LEASE_CONFLICT';
  readonly status = 409;
  readonly simId: string;
  readonly owner: string;
  readonly expiresAt: number;

  constructor(simId: string, owner: string, expiresAt: number) {
    const remainingSec = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    super(
      `Simulator "${simId}" is claimed by "${owner}" (${remainingSec}s remaining). Pass --force to steal the lease or use a different simulator.`
    );
    this.name = 'SimLeaseError';
    this.simId = simId;
    this.owner = owner;
    this.expiresAt = expiresAt;
  }
}

export class SimNotFoundError extends Error {
  readonly code = 'SIM_NOT_FOUND';
  readonly status = 404;
  readonly simId: string;

  constructor(simId: string) {
    super(`Simulator "${simId}" not found.`);
    this.name = 'SimNotFoundError';
    this.simId = simId;
  }
}

export interface TimelineEvent {
  seq: number;
  timestampMs: number;
  isoTime: string;
  kind: TimelineEventKind;
  summary: string;
  noisy: boolean;
  data?: Record<string, unknown>;
}

export interface TimelineStatus {
  recording: boolean;
  bufferedCount: number;
  maxEvents: number;
  lastSeq: number;
  enabledKinds: TimelineEventKind[];
  noisyKinds: TimelineEventKind[];
}

export interface WhatHappenedOptions {
  identity?: string;
  all?: boolean;
  since?: string | number;
  kinds?: TimelineEventKind[];
  summary?: boolean;
  flow?: boolean;
  noAdvance?: boolean;
  noisy?: boolean;
  redact?: boolean;
}

export interface WhatHappenedSummary {
  total: number;
  byKind: Record<string, number>;
  errorCount: number;
  screens: string[];
  firstTimestampMs: number | null;
  lastTimestampMs: number | null;
}

export interface WhatHappenedResult {
  simId: string;
  identity: string;
  cursorBefore: number;
  cursorAfter: number;
  totalBuffered: number;
  events: TimelineEvent[];
  summary?: WhatHappenedSummary;
  flow?: string;
}

export interface LogEntry {
  id: number;
  level: LogLevel;
  internal: boolean;
  timestampMs: number;
  isoTime: string;
  message: string;
  source?: string;
}

export interface LogFilterOptions {
  level?: LogLevel;
  filter?: string;
  internal?: boolean;
  limit?: number;
  redact?: boolean;
}

export interface NetworkRequestEntry {
  id: string;
  method: string;
  url: string;
  status: number;
  durationMs: number;
  timestampMs: number;
  isoTime: string;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  responseBodyPreview: string;
  error?: string;
}

export interface NetworkFilterOptions {
  failed?: boolean;
  slow?: boolean;
  thresholdMs?: number;
  filter?: string;
  limit?: number;
  redact?: boolean;
}

export interface PermissionEntry {
  kind: PermissionKind;
  status: PermissionStatus;
  once: boolean;
  accuracy?: PermissionAccuracy;
  updatedAt: number;
}

export interface LocationState {
  lat: number;
  lon: number;
  accuracy: number;
  altitude?: number;
  heading?: number;
  speed?: number;
  updatedAt: number;
}

export interface PushDelivery {
  id: string;
  title?: string;
  body?: string;
  badge?: number;
  sound?: string;
  data?: Record<string, unknown>;
  payload: Record<string, unknown>;
  deliveredAt: number;
}

export interface DefaultsEntry {
  key: string;
  type: DefaultsValueType;
  value: unknown;
  updatedAt: number;
}

export interface BarcodeScanEntry {
  text: string;
  format: string;
  scannedAt: number;
}

export interface CameraState {
  playing: boolean;
  source: string | null;
  sourceKind: 'video' | 'image' | null;
  loop: boolean;
  rate: number;
  startedAt: number | null;
  lastBarcode: BarcodeScanEntry | null;
  barcodeHistory: BarcodeScanEntry[];
}

export interface SimStorageState {
  profileId: string | null;
  ephemeral: boolean;
  kv: Record<string, string>;
  files: Record<string, string>;
}

export interface StorageProfileInfo {
  id: string;
  path: string;
  sizeBytes: number;
  updatedAt: number;
  kvCount: number;
  fileCount: number;
  defaultsCount: number;
  activeSims: string[];
}

export interface SimDeviceSettings {
  appearance: 'light' | 'dark' | 'auto';
  locale: string;
  timeZone: string;
  dynamicTypeScale: number;
  reduceMotion: boolean;
  reduceTransparency: boolean;
  increaseContrast: boolean;
  boldText: boolean;
  voiceOver: boolean;
  batteryLevel: number;
  batteryState: 'unplugged' | 'charging' | 'full';
  networkCondition: 'wifi' | '5g' | '4g' | '3g' | 'offline';
  airplaneMode: boolean;
  statusBarTime: string | null;
  extra: Record<string, unknown>;
}

export interface SimShellState {
  screen: 'app' | 'home' | 'switcher' | 'locked';
  appearance: 'light' | 'dark' | 'auto';
  ringer: 'ring' | 'silent';
  lastShakeAt: number | null;
  launchCount: number;
}

export interface ThreeStageConfig {
  enabled: boolean;
  tiltX: number;
  tiltY: number;
  zoom: number;
  environment: string;
  shadows: boolean;
}

export interface SimModeState {
  screenshot: boolean;
  showTouches: boolean;
  agentIndicator: boolean;
  motion: 'normal' | 'reduced' | 'off';
  three: ThreeStageConfig;
}

export interface SettleResult {
  settled: boolean;
  skipped: boolean;
  framesStepped: number;
  elapsedMs: number;
  budgetMs: number;
  sceneHash: string;
  warnings: string[];
}

export interface DebugSnapshotRecord {
  id: string;
  label: string;
  createdAt: number;
  frameNumber: number;
  sceneHash: string;
  nodeCount: number;
  tree: AccessibilityNode | null;
}

export interface DebugSnapshotDiff {
  fromId: string;
  toId: string;
  beforeHash: string;
  afterHash: string;
  changed: boolean;
  added: string[];
  removed: string[];
  modified: Array<{ key: string; field: 'label' | 'value' | 'bounds'; before: string; after: string }>;
}

export interface PerfRunResult {
  simId: string;
  frames: number;
  targetFps: number;
  nominalFrameMs: number;
  totalWallMs: number;
  fps: number;
  avgFrameMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  hitchCount: number;
  missedFrames: number;
  sceneHash: string;
}

export interface AgentReplyMessage {
  id: string;
  messageId: string;
  author: string;
  text: string;
  createdAt: number;
  metadata?: Record<string, unknown>;
}

export interface AgentInboxMessage {
  id: string;
  simId: string;
  author: string;
  text: string;
  createdAt: number;
  pinned?: { x: number; y: number };
  element?: {
    testID?: string | null;
    role?: string;
    label?: string | null;
    bounds?: { x: number; y: number; width: number; height: number };
  };
  evidencePaths: string[];
  status: 'pending' | 'replied';
  replies: AgentReplyMessage[];
}

export interface SimSummary {
  id: string;
  current: boolean;
  target: SimTargetKind;
  appName: string;
  deviceId: string;
  deviceName: string;
  viewport: { width: number; height: number; scale: number; fps: number };
  posture: DevicePosture;
  frameNumber: number;
  sceneHash: string;
  profileId: string | null;
  ephemeral: boolean;
  createdAt: number;
  lease: SimLease | null;
}

export interface OpenSimOptions {
  target?: SimTargetKind;
  device?: string;
  profileId?: string | null;
  ephemeral?: boolean;
  appName?: string;
  renderRoot?: (env: RenderEnvironment) => any;
  state?: Record<string, unknown>;
  identity?: string;
  claim?: boolean;
}

export interface SimBridgeManagerOptions {
  stateDir?: string;
  evidenceDir?: string;
  defaultLeaseTtlMs?: number;
  now?: () => number;
  env?: Record<string, string | undefined>;
}

interface PersistedProfileData {
  version: 1;
  id: string;
  updatedAt: number;
  kv: Record<string, string>;
  files: Record<string, string>;
  defaults: Record<string, DefaultsEntry>;
}

interface ManagedSimInstance {
  id: string;
  target: SimTargetKind;
  appName: string;
  createdAt: number;
  device: DevicePreset;
  posture: DevicePosture;
  appState: Record<string, unknown>;
  customRenderRoot?: (env: RenderEnvironment) => any;
  loop: FrameLoop;
  qa: QARunner;
  lease: SimLease | null;

  // Timeline
  timelineRecording: boolean;
  timelineEnabledKinds: Set<TimelineEventKind>;
  timelineSeq: number;
  timelineEvents: TimelineEvent[];
  timelineCursors: Map<string, number>;

  // Observability
  logSeq: number;
  logs: LogEntry[];
  networkSeq: number;
  network: NetworkRequestEntry[];

  // Device state & storage
  permissions: Map<PermissionKind, PermissionEntry>;
  location: LocationState | null;
  pushSeq: number;
  pushes: PushDelivery[];
  defaults: Map<string, DefaultsEntry>;
  camera: CameraState;
  storage: SimStorageState;
  settings: SimDeviceSettings;
  shell: SimShellState;
  mode: SimModeState;
  currentUrl: string;
  screensHistory: string[];

  // Debug
  snapshotSeq: number;
  snapshots: DebugSnapshotRecord[];

  // Agent inbox
  agentMessageSeq: number;
  agentReplySeq: number;
  agentMessages: AgentInboxMessage[];
  agentListeners: Set<(msg: AgentInboxMessage) => void>;
  agentListenCancelers: Set<() => void>;
}

// ============================================================================
// Internal Helpers
// ============================================================================

const SAFE_PROFILE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function assertValidProfileId(id: string): void {
  if (!SAFE_PROFILE_ID_RE.test(id)) {
    throw new Error(
      `Invalid profile id "${id}". Must match ${SAFE_PROFILE_ID_RE.source} (alphanumeric, ., _, -).`
    );
  }
}

function createDefaultPermissions(now: number): Map<PermissionKind, PermissionEntry> {
  const map = new Map<PermissionKind, PermissionEntry>();
  for (const kind of PERMISSION_KINDS) {
    map.set(kind, {
      kind,
      status: 'not-determined',
      once: false,
      updatedAt: now,
    });
  }
  return map;
}

function createDefaultSettings(): SimDeviceSettings {
  return {
    appearance: 'light',
    locale: 'en-US',
    timeZone: 'UTC',
    dynamicTypeScale: 1.0,
    reduceMotion: false,
    reduceTransparency: false,
    increaseContrast: false,
    boldText: false,
    voiceOver: false,
    batteryLevel: 100,
    batteryState: 'full',
    networkCondition: 'wifi',
    airplaneMode: false,
    statusBarTime: '9:41',
    extra: {},
  };
}

function createDefaultShell(): SimShellState {
  return {
    screen: 'app',
    appearance: 'light',
    ringer: 'ring',
    lastShakeAt: null,
    launchCount: 1,
  };
}

function createDefaultMode(isAgent: boolean): SimModeState {
  return {
    screenshot: false,
    showTouches: false,
    agentIndicator: isAgent,
    motion: 'normal',
    three: {
      enabled: false,
      tiltX: 0,
      tiltY: 0,
      zoom: 1,
      environment: 'studio',
      shadows: true,
    },
  };
}

function createDefaultCamera(): CameraState {
  return {
    playing: false,
    source: null,
    sourceKind: null,
    loop: false,
    rate: 1,
    startedAt: null,
    lastBarcode: null,
    barcodeHistory: [],
  };
}

function resolveDevicePresetWithAliases(raw?: string): DevicePreset {
  if (!raw) return resolveDevicePreset('iphone-17-pro');
  const trimmed = raw.trim().toLowerCase();
  const aliases: Record<string, string> = {
    iphone: 'iphone-17-pro',
    'iphone-17': 'iphone-17-pro',
    'iphone-12': 'iphone-12-pro',
    ipad: 'ipad-pro-11',
    pixel: 'pixel-9',
    android: 'pixel-9',
    galaxy: 'galaxy-note20',
    mac: 'macos-desktop',
    macos: 'macos-desktop',
    windows: 'windows-desktop',
  };
  return resolveDevicePreset(aliases[trimmed] ?? trimmed);
}

function countA11yNodes(node: AccessibilityNode | null): number {
  if (!node) return 0;
  let total = 1;
  for (const child of node.children) total += countA11yNodes(child);
  return total;
}

interface FlatNodeEntry {
  key: string;
  label: string;
  value: string;
  bounds: string;
}

function flattenA11y(
  node: AccessibilityNode | null,
  idxPath = '0',
  out = new Map<string, FlatNodeEntry>()
): Map<string, FlatNodeEntry> {
  if (!node) return out;
  const key = node.testID ? `#${node.testID}` : `${node.role}@${idxPath}`;
  out.set(key, {
    key,
    label: node.label ?? '',
    value: node.value ?? '',
    bounds: `${node.bounds.x},${node.bounds.y} ${node.bounds.width}x${node.bounds.height}`,
  });
  for (let i = 0; i < node.children.length; i++) {
    flattenA11y(node.children[i]!, `${idxPath}.${i}`, out);
  }
  return out;
}

function diffA11yTrees(
  before: AccessibilityNode | null,
  after: AccessibilityNode | null
): {
  added: string[];
  removed: string[];
  modified: Array<{ key: string; field: 'label' | 'value' | 'bounds'; before: string; after: string }>;
} {
  const flatBefore = flattenA11y(before);
  const flatAfter = flattenA11y(after);
  const added: string[] = [];
  const removed: string[] = [];
  const modified: Array<{
    key: string;
    field: 'label' | 'value' | 'bounds';
    before: string;
    after: string;
  }> = [];

  for (const [key, entry] of flatAfter.entries()) {
    const prev = flatBefore.get(key);
    if (!prev) {
      added.push(entry.label ? `${key} "${entry.label}"` : key);
      continue;
    }
    if (prev.label !== entry.label) {
      modified.push({ key, field: 'label', before: prev.label, after: entry.label });
    }
    if (prev.value !== entry.value) {
      modified.push({ key, field: 'value', before: prev.value, after: entry.value });
    }
    if (prev.bounds !== entry.bounds) {
      modified.push({ key, field: 'bounds', before: prev.bounds, after: entry.bounds });
    }
  }
  for (const [key, prev] of flatBefore.entries()) {
    if (!flatAfter.has(key)) {
      removed.push(prev.label ? `${key} "${prev.label}"` : key);
    }
  }
  return { added, removed, modified };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

function parseHexColor(color: string): { r: number; g: number; b: number; a: number } | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color.trim());
  if (hex) {
    const raw = hex[1]!;
    if (raw.length === 3) {
      return {
        r: parseInt(raw[0]! + raw[0]!, 16),
        g: parseInt(raw[1]! + raw[1]!, 16),
        b: parseInt(raw[2]! + raw[2]!, 16),
        a: 255,
      };
    }
    if (raw.length === 6) {
      return {
        r: parseInt(raw.slice(0, 2), 16),
        g: parseInt(raw.slice(2, 4), 16),
        b: parseInt(raw.slice(4, 6), 16),
        a: 255,
      };
    }
    return {
      r: parseInt(raw.slice(0, 2), 16),
      g: parseInt(raw.slice(2, 4), 16),
      b: parseInt(raw.slice(4, 6), 16),
      a: parseInt(raw.slice(6, 8), 16),
    };
  }
  const rgba =
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/i.exec(
      color.trim()
    );
  if (rgba) {
    return {
      r: Math.round(Number(rgba[1])),
      g: Math.round(Number(rgba[2])),
      b: Math.round(Number(rgba[3])),
      a: rgba[4] !== undefined ? Math.round(Number(rgba[4]) * 255) : 255,
    };
  }
  return null;
}

function rgbaToHex(r: number, g: number, b: number, a = 255): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return a < 255 ? `#${h(r)}${h(g)}${h(b)}${h(a)}` : `#${h(r)}${h(g)}${h(b)}`;
}

// ============================================================================
// SimBridgeManager (In-Process Control Plane)
// ============================================================================

export class SimBridgeManager {
  readonly stateDir: string;
  readonly profilesDir: string;
  readonly evidenceDir: string;
  readonly defaultLeaseTtlMs: number;
  private readonly nowFn: () => number;
  private readonly env: Record<string, string | undefined>;
  private readonly sims = new Map<string, ManagedSimInstance>();
  private readonly simCloseListeners = new Set<(closedIds: string[]) => void>();
  private readonly simDeviceChangeListeners = new Set<(simId: string, device: DevicePreset) => void>();
  private currentSimId: string | null = null;
  private nextHexCounter = 0xa1;
  private skiaInitialized = false;

  constructor(options: SimBridgeManagerOptions = {}) {
    this.env = options.env ?? process.env;
    this.stateDir = resolveBridgeStateDir(options.stateDir, this.env);
    this.profilesDir = path.join(this.stateDir, 'profiles');
    this.evidenceDir =
      options.evidenceDir ?? path.join(os.tmpdir(), 'openpeach-agent-evidence');
    this.defaultLeaseTtlMs = options.defaultLeaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    this.nowFn = options.now ?? (() => Date.now());
    this.ensureDirs();
    this.loadPersistedState();
  }

  private ensureDirs(): void {
    fs.mkdirSync(this.stateDir, { recursive: true });
    fs.mkdirSync(this.profilesDir, { recursive: true });
  }

  private stateFilePath(): string {
    return path.join(this.stateDir, 'state.json');
  }

  private loadPersistedState(): void {
    try {
      const p = this.stateFilePath();
      if (!fs.existsSync(p)) return;
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as {
        nextHexCounter?: number;
      };
      if (
        typeof parsed.nextHexCounter === 'number' &&
        Number.isInteger(parsed.nextHexCounter) &&
        parsed.nextHexCounter >= 0xa1
      ) {
        this.nextHexCounter = parsed.nextHexCounter;
      }
    } catch {
      // Ignore corrupt/missing persisted state
    }
  }

  private persistState(): void {
    try {
      this.ensureDirs();
      fs.writeFileSync(
        this.stateFilePath(),
        JSON.stringify(
          {
            currentSimId: this.currentSimId,
            nextHexCounter: this.nextHexCounter,
            updatedAt: this.nowFn(),
            activeSimIds: Array.from(this.sims.keys()),
          },
          null,
          2
        )
      );
    } catch {
      // Best-effort persistence
    }
  }

  private allocateSimId(): string {
    for (let attempts = 0; attempts < 512; attempts++) {
      const candidate = this.nextHexCounter.toString(16);
      this.nextHexCounter += 1;
      if (this.nextHexCounter > 0xff && this.sims.size < 95) {
        // Wrap within a1..ff if slots freed up
        this.nextHexCounter = 0xa1;
      }
      if (!this.sims.has(candidate)) {
        return candidate;
      }
    }
    // Fallback if all a1..ff are active simultaneously
    let extended = 0x100;
    while (this.sims.has(extended.toString(16))) extended += 1;
    return extended.toString(16);
  }

  private async ensureSkia(): Promise<void> {
    if (this.skiaInitialized) return;
    try {
      await installSkiaTextMeasurer();
    } catch {
      // Pure-TS fallback measurer remains active if Skia unavailable
    }
    this.skiaInitialized = true;
  }

  private buildAppForSim(
    target: SimTargetKind,
    customRenderRoot?: (env: RenderEnvironment) => any,
    customAppName?: string,
    customState?: Record<string, unknown>
  ): {
    appName: string;
    appState: Record<string, unknown>;
    renderRoot: (env: RenderEnvironment) => any;
  } {
    if (target === 'custom' && customRenderRoot) {
      return {
        appName: customAppName ?? 'custom-app',
        appState: customState ?? {},
        renderRoot: customRenderRoot,
      };
    }
    if (target === 'rn') {
      const rn = createReactNativeApp();
      return {
        appName: customAppName ?? 'rn-app',
        appState: rn.state as unknown as Record<string, unknown>,
        renderRoot: rn.render,
      };
    }
    const demo = createCounterApp();
    return {
      appName: customAppName ?? 'counter-app',
      appState: demo.state as unknown as Record<string, unknown>,
      renderRoot: demo.render,
    };
  }

  getCurrentSimId(): string | null {
    return this.currentSimId;
  }

  private resolveSim(simId?: string): ManagedSimInstance {
    const id = simId ?? this.currentSimId;
    if (!id) {
      throw new SimNotFoundError('(none — no simulator open)');
    }
    const sim = this.sims.get(id);
    if (!sim) {
      throw new SimNotFoundError(id);
    }
    return sim;
  }

  getSimLoop(simId?: string): FrameLoop {
    return this.resolveSim(simId).loop;
  }

  getSimDevice(simId?: string): DevicePreset {
    return this.resolveSim(simId).device;
  }

  onSimClosed(listener: (closedIds: string[]) => void): () => void {
    this.simCloseListeners.add(listener);
    return () => {
      this.simCloseListeners.delete(listener);
    };
  }

  onSimDeviceChanged(listener: (simId: string, device: DevicePreset) => void): () => void {
    this.simDeviceChangeListeners.add(listener);
    return () => {
      this.simDeviceChangeListeners.delete(listener);
    };
  }

  private notifySimDeviceChanged(simId: string, device: DevicePreset): void {
    for (const listener of Array.from(this.simDeviceChangeListeners)) {
      listener(simId, device);
    }
  }

  private notifySimsClosed(closedIds: string[]): void {
    if (closedIds.length === 0) return;
    for (const listener of Array.from(this.simCloseListeners)) {
      listener(closedIds);
    }
  }

  assertWriteLease(simId?: string, identity?: string, force?: boolean): void {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity, force);
  }

  // --------------------------------------------------------------------------
  // Leases (`claim`)
  // --------------------------------------------------------------------------

  private normalizeLease(sim: ManagedSimInstance): SimLease | null {
    if (!sim.lease) return null;
    if (this.nowFn() >= sim.lease.expiresAt) {
      sim.lease = null;
      return null;
    }
    return { ...sim.lease };
  }

  private enforceWriteLease(sim: ManagedSimInstance, identity?: string, force?: boolean): void {
    if (force) return;
    const caller = resolveCallerIdentity(identity, this.env);
    const active = this.normalizeLease(sim);
    if (!active) return;
    if (active.owner !== caller) {
      throw new SimLeaseError(sim.id, active.owner, active.expiresAt);
    }
    // Same-identity concurrent requests coexist and refresh activity timestamp.
    const now = this.nowFn();
    sim.lease = {
      ...active,
      lastActivityAt: now,
      expiresAt: now + active.ttlMs,
    };
  }

  claimSim(
    simId: string | undefined,
    identity: string | undefined,
    options: { force?: boolean; ttlMs?: number } = {}
  ): SimLease {
    const sim = this.resolveSim(simId);
    const caller = resolveCallerIdentity(identity, this.env);
    const now = this.nowFn();
    const ttlMs =
      typeof options.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs > 0
        ? options.ttlMs
        : this.defaultLeaseTtlMs;
    const active = this.normalizeLease(sim);

    if (active && active.owner !== caller && !options.force) {
      throw new SimLeaseError(sim.id, active.owner, active.expiresAt);
    }

    const previousOwner = active && active.owner !== caller ? active.owner : null;
    sim.lease = {
      owner: caller,
      acquiredAt: active && active.owner === caller ? active.acquiredAt : now,
      lastActivityAt: now,
      ttlMs,
      expiresAt: now + ttlMs,
    };

    this.recordTimelineEvent(sim, 'lifecycle', previousOwner
      ? `lease stolen by ${caller} from ${previousOwner}`
      : `lease claimed by ${caller}`, {
      owner: caller,
      previousOwner,
      ttlMs,
      forced: Boolean(options.force),
    });

    return { ...sim.lease };
  }

  releaseSim(
    simId: string | undefined,
    identity: string | undefined,
    options: { force?: boolean } = {}
  ): { released: boolean; previousOwner: string | null } {
    const sim = this.resolveSim(simId);
    const caller = resolveCallerIdentity(identity, this.env);
    const active = this.normalizeLease(sim);
    if (!active) {
      return { released: false, previousOwner: null };
    }
    if (active.owner !== caller && !options.force) {
      throw new SimLeaseError(sim.id, active.owner, active.expiresAt);
    }
    sim.lease = null;
    this.recordTimelineEvent(sim, 'lifecycle', `lease released by ${caller}`, {
      previousOwner: active.owner,
      forced: Boolean(options.force),
    });
    return { released: true, previousOwner: active.owner };
  }

  // --------------------------------------------------------------------------
  // Multi-Sim Lifecycle (`open`, `list`, `use`, `close`, `reset`)
  // --------------------------------------------------------------------------

  async openSim(options: OpenSimOptions = {}): Promise<SimSummary> {
    await this.ensureSkia();
    const id = this.allocateSimId();
    const target: SimTargetKind = options.renderRoot
      ? 'custom'
      : options.target ?? 'demo';
    const device = resolveDevicePresetWithAliases(options.device);
    const app = this.buildAppForSim(target, options.renderRoot, options.appName, options.state);
    const loop = new FrameLoop({ renderRoot: app.renderRoot, profile: device.id });
    const qa = new QARunner(loop);
    const now = this.nowFn();
    const ephemeral = Boolean(options.ephemeral);
    const profileId = !ephemeral && options.profileId ? options.profileId : null;
    if (profileId) {
      assertValidProfileId(profileId);
    }

    const detected = detectAgentEnvironment(this.env);
    const storage: SimStorageState = {
      profileId,
      ephemeral,
      kv: {},
      files: {},
    };
    const defaults = new Map<string, DefaultsEntry>();

    if (profileId) {
      const loaded = this.readProfileData(profileId);
      if (loaded) {
        storage.kv = { ...loaded.kv };
        storage.files = { ...loaded.files };
        for (const [k, entry] of Object.entries(loaded.defaults)) {
          defaults.set(k, { ...entry });
        }
      } else {
        this.writeProfileData(profileId, {
          version: 1,
          id: profileId,
          updatedAt: now,
          kv: {},
          files: {},
          defaults: {},
        });
      }
    }

    const sim: ManagedSimInstance = {
      id,
      target,
      appName: app.appName,
      createdAt: now,
      device,
      posture: 'open',
      appState: app.appState,
      customRenderRoot: options.renderRoot,
      loop,
      qa,
      lease: null,
      timelineRecording: true,
      timelineEnabledKinds: new Set<TimelineEventKind>(TIMELINE_EVENT_KINDS),
      timelineSeq: 0,
      timelineEvents: [],
      timelineCursors: new Map(),
      logSeq: 0,
      logs: [],
      networkSeq: 0,
      network: [],
      permissions: createDefaultPermissions(now),
      location: null,
      pushSeq: 0,
      pushes: [],
      defaults,
      camera: createDefaultCamera(),
      storage,
      settings: createDefaultSettings(),
      shell: createDefaultShell(),
      mode: createDefaultMode(detected.isAgent),
      currentUrl: `openpeach://${app.appName}/`,
      screensHistory: [app.appName],
      snapshotSeq: 0,
      snapshots: [],
      agentMessageSeq: 0,
      agentReplySeq: 0,
      agentMessages: [],
      agentListeners: new Set(),
      agentListenCancelers: new Set(),
    };

    // Subscribe to keyboard events from FrameLoop so keyboard timeline events emit automatically
    loop.subscribeKeyboard((eventName, payload) => {
      this.recordTimelineEvent(sim, 'keyboard', `${eventName} (height=${payload.endCoordinates.height})`, {
        eventName,
        height: payload.endCoordinates.height,
        visible: loop.keyboardVisible,
      });
    });

    this.sims.set(id, sim);
    this.currentSimId = id;
    this.recordTimelineEvent(sim, 'lifecycle', `sim ${id} opened (${app.appName} on ${device.id})`, {
      target,
      appName: app.appName,
      device: device.id,
      profileId,
      ephemeral,
    });
    this.recordTimelineEvent(sim, 'screen', `screen mounted: ${app.appName}`, {
      screen: app.appName,
      sceneHash: loop.computeSceneHash(),
    });

    if (options.claim) {
      this.claimSim(id, options.identity);
    }

    this.persistState();
    return this.toSimSummary(sim);
  }

  listSims(): SimSummary[] {
    return Array.from(this.sims.values()).map((sim) => this.toSimSummary(sim));
  }

  useSim(simId: string): SimSummary {
    const sim = this.resolveSim(simId);
    this.currentSimId = sim.id;
    this.persistState();
    return this.toSimSummary(sim);
  }

  private cancelAgentListeners(sim: ManagedSimInstance): void {
    for (const cancel of Array.from(sim.agentListenCancelers)) {
      cancel();
    }
    sim.agentListenCancelers.clear();
    sim.agentListeners.clear();
  }

  closeSim(simId?: string): { closed: string[]; currentSimId: string | null } {
    // Note: `close` explicitly bypasses write leases.
    const sim = this.resolveSim(simId);
    this.cancelAgentListeners(sim);
    this.sims.delete(sim.id);
    if (this.currentSimId === sim.id) {
      const remaining = Array.from(this.sims.keys());
      this.currentSimId = remaining.length > 0 ? remaining[remaining.length - 1]! : null;
    }
    this.notifySimsClosed([sim.id]);
    this.persistState();
    return { closed: [sim.id], currentSimId: this.currentSimId };
  }

  closeOtherSims(
    keepId?: string,
    _identity?: string,
    _force?: boolean
  ): { closed: string[]; currentSimId: string | null } {
    // Note: `close` explicitly bypasses write leases.
    const keepSim = this.resolveSim(keepId);
    const closed: string[] = [];
    for (const [id, sim] of Array.from(this.sims.entries())) {
      if (id === keepSim.id) continue;
      this.cancelAgentListeners(sim);
      this.sims.delete(id);
      closed.push(id);
    }
    this.currentSimId = keepSim.id;
    this.notifySimsClosed(closed);
    this.persistState();
    return { closed, currentSimId: this.currentSimId };
  }

  closeAllSims(): { closed: string[]; currentSimId: null } {
    const closed = Array.from(this.sims.keys());
    for (const sim of Array.from(this.sims.values())) {
      this.cancelAgentListeners(sim);
    }
    this.sims.clear();
    this.currentSimId = null;
    this.notifySimsClosed(closed);
    this.persistState();
    return { closed, currentSimId: null };
  }

  async resetSim(
    simId: string | undefined,
    options: { full?: boolean; identity?: string } = {}
  ): Promise<SimSummary> {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, options.identity);
    await this.ensureSkia();
    const app = this.buildAppForSim(sim.target, sim.customRenderRoot, sim.appName);
    sim.appState = app.appState;
    sim.loop = new FrameLoop({ renderRoot: app.renderRoot, profile: sim.device.id });
    sim.qa = new QARunner(sim.loop);
    sim.loop.subscribeKeyboard((eventName, payload) => {
      this.recordTimelineEvent(sim, 'keyboard', `${eventName} (height=${payload.endCoordinates.height})`, {
        eventName,
        height: payload.endCoordinates.height,
        visible: sim.loop.keyboardVisible,
      });
    });

    sim.timelineEvents = [];
    sim.timelineCursors.clear();
    sim.logs = [];
    sim.network = [];
    sim.screensHistory = [sim.appName];
    sim.currentUrl = `openpeach://${sim.appName}/`;

    if (options.full) {
      const now = this.nowFn();
      sim.permissions = createDefaultPermissions(now);
      sim.location = null;
      sim.pushes = [];
      sim.defaults.clear();
      sim.camera = createDefaultCamera();
      sim.storage.kv = {};
      sim.storage.files = {};
      sim.settings = createDefaultSettings();
      sim.shell = createDefaultShell();
      sim.mode = createDefaultMode(detectAgentEnvironment(this.env).isAgent);
      sim.posture = 'open';
      sim.snapshots = [];
      this.syncProfileIfBound(sim);
    }

    this.recordTimelineEvent(
      sim,
      'lifecycle',
      options.full ? `sim ${sim.id} full reset` : `sim ${sim.id} reset`,
      { full: Boolean(options.full), sceneHash: sim.loop.computeSceneHash() }
    );
    return this.toSimSummary(sim);
  }

  private toSimSummary(sim: ManagedSimInstance): SimSummary {
    return {
      id: sim.id,
      current: this.currentSimId === sim.id,
      target: sim.target,
      appName: sim.appName,
      deviceId: sim.device.id,
      deviceName: sim.device.name,
      viewport: {
        width: sim.device.width,
        height: sim.device.height,
        scale: sim.device.scale,
        fps: sim.device.fps,
      },
      posture: sim.posture,
      frameNumber: sim.loop.frameNumber,
      sceneHash: sim.loop.computeSceneHash(),
      profileId: sim.storage.profileId,
      ephemeral: sim.storage.ephemeral,
      createdAt: sim.createdAt,
      lease: this.normalizeLease(sim),
    };
  }

  // --------------------------------------------------------------------------
  // Agent-Aware Auto-Settle
  // --------------------------------------------------------------------------

  settleSim(
    simId?: string,
    options: {
      wait?: boolean;
      budgetMs?: number;
      isAgent?: boolean;
      identity?: string;
      force?: boolean;
    } = {}
  ): SettleResult {
    const sim = this.resolveSim(simId);
    const detected = detectAgentEnvironment(this.env);
    const isAgent = options.isAgent ?? detected.isAgent;
    const defaultBudget = isAgent
      ? DEFAULT_AGENT_SETTLE_DEFAULT_MS
      : DEFAULT_HUMAN_SETTLE_MS;
    const budgetMs =
      typeof options.budgetMs === 'number' && Number.isFinite(options.budgetMs) && options.budgetMs >= 0
        ? options.budgetMs
        : defaultBudget;

    if (options.wait === false) {
      return {
        settled: true,
        skipped: true,
        framesStepped: 0,
        elapsedMs: 0,
        budgetMs,
        sceneHash: sim.loop.computeSceneHash(),
        warnings: [],
      };
    }

    this.enforceWriteLease(sim, options.identity, options.force);

    const startWall = performance.now();
    const frameDurationMs = Math.max(1, sim.loop.frameDurationMs);
    const maxFrames = Math.max(2, Math.ceil(budgetMs / frameDurationMs));

    let prevHash = sim.loop.computeSceneHash();
    let consecutiveStable = 0;
    let framesStepped = 0;
    let simulatedElapsedMs = 0;

    while (framesStepped < maxFrames) {
      sim.loop.step();
      framesStepped += 1;
      simulatedElapsedMs += frameDurationMs;

      const currentHash = sim.loop.computeSceneHash();
      const hasActiveAnimations = this.hasUnsettledAnimations(sim.loop);

      if (currentHash === prevHash && !hasActiveAnimations && sim.loop.inputQueue.length === 0) {
        consecutiveStable += 1;
        if (consecutiveStable >= 2) {
          return {
            settled: true,
            skipped: false,
            framesStepped,
            elapsedMs: Number((performance.now() - startWall).toFixed(2)),
            budgetMs,
            sceneHash: currentHash,
            warnings: [],
          };
        }
      } else {
        consecutiveStable = 0;
        prevHash = currentHash;
      }

      if (framesStepped >= 2 && (simulatedElapsedMs >= budgetMs || performance.now() - startWall >= budgetMs)) {
        break;
      }
    }

    const finalHash = sim.loop.computeSceneHash();
    const elapsedMs = Number((performance.now() - startWall).toFixed(2));
    return {
      settled: false,
      skipped: false,
      framesStepped,
      elapsedMs,
      budgetMs,
      sceneHash: finalHash,
      warnings: [
        `Scene did not settle within ${budgetMs}ms budget (${framesStepped} frames stepped; animations or updates still in flight).`,
      ],
    };
  }

  private hasUnsettledAnimations(loop: FrameLoop): boolean {
    for (const spring of loop.springs.values()) {
      if (!spring.settled) return true;
    }
    for (const timing of loop.timings.values()) {
      if (!timing.settled) return true;
    }
    return false;
  }

  // --------------------------------------------------------------------------
  // Unified Semantic Event Timeline & `what-happened`
  // --------------------------------------------------------------------------

  private recordTimelineEvent(
    sim: ManagedSimInstance,
    kind: TimelineEventKind,
    summary: string,
    data?: Record<string, unknown>
  ): TimelineEvent | null {
    if (!sim.timelineRecording || !sim.timelineEnabledKinds.has(kind)) {
      return null;
    }
    const now = this.nowFn();
    const event: TimelineEvent = {
      seq: ++sim.timelineSeq,
      timestampMs: now,
      isoTime: new Date(now).toISOString(),
      kind,
      summary,
      noisy: (NOISY_TIMELINE_KINDS as readonly string[]).includes(kind),
      ...(data ? { data } : {}),
    };
    sim.timelineEvents.push(event);
    if (sim.timelineEvents.length > TIMELINE_MAX_EVENTS) {
      sim.timelineEvents.splice(0, sim.timelineEvents.length - TIMELINE_MAX_EVENTS);
    }
    return event;
  }

  emitEvent(
    simId: string | undefined,
    kind: TimelineEventKind,
    summary: string,
    data?: Record<string, unknown>,
    identity?: string
  ): TimelineEvent | null {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    return this.recordTimelineEvent(sim, kind, summary, data);
  }

  whatHappened(
    simId: string | undefined,
    options: WhatHappenedOptions = {}
  ): WhatHappenedResult {
    const sim = this.resolveSim(simId);
    const identity = resolveCallerIdentity(options.identity, this.env);
    const cursorBefore = sim.timelineCursors.get(identity) ?? 0;

    let filtered = sim.timelineEvents.slice();

    if (!options.all && options.since === undefined) {
      filtered = filtered.filter((e) => e.seq > cursorBefore);
    }

    if (options.since !== undefined) {
      const windowMs = parseDurationMs(options.since);
      const cutoff = this.nowFn() - windowMs;
      filtered = filtered.filter((e) => e.timestampMs >= cutoff);
    }

    if (options.kinds && options.kinds.length > 0) {
      const allowed = new Set(options.kinds);
      filtered = filtered.filter((e) => allowed.has(e.kind));
    } else if (!options.noisy) {
      filtered = filtered.filter((e) => !e.noisy);
    }

    const latestBufferedSeq =
      sim.timelineEvents.length > 0
        ? sim.timelineEvents[sim.timelineEvents.length - 1]!.seq
        : cursorBefore;

    const cursorAfter = options.noAdvance ? cursorBefore : Math.max(cursorBefore, latestBufferedSeq);
    if (!options.noAdvance) {
      sim.timelineCursors.set(identity, cursorAfter);
    }

    const outputEvents = options.redact
      ? filtered.map((e) => ({
          ...e,
          summary: redactString(e.summary),
          ...(e.data ? { data: redactValue(e.data) } : {}),
        }))
      : filtered.map((e) => ({ ...e, ...(e.data ? { data: structuredClone(e.data) } : {}) }));

    const result: WhatHappenedResult = {
      simId: sim.id,
      identity,
      cursorBefore,
      cursorAfter,
      totalBuffered: sim.timelineEvents.length,
      events: outputEvents,
    };

    if (options.summary) {
      const byKind: Record<string, number> = {};
      const screens: string[] = [];
      let errorCount = 0;
      for (const e of outputEvents) {
        byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
        if (e.kind === 'error') errorCount += 1;
        if (e.kind === 'screen') screens.push(e.summary);
      }
      result.summary = {
        total: outputEvents.length,
        byKind,
        errorCount,
        screens,
        firstTimestampMs: outputEvents.length > 0 ? outputEvents[0]!.timestampMs : null,
        lastTimestampMs:
          outputEvents.length > 0 ? outputEvents[outputEvents.length - 1]!.timestampMs : null,
      };
    }

    if (options.flow) {
      result.flow =
        outputEvents.length === 0
          ? '(no events)'
          : outputEvents.map((e) => `${e.kind}(${e.summary})`).join(' -> ');
    }

    return result;
  }

  timelineStatus(simId?: string): TimelineStatus {
    const sim = this.resolveSim(simId);
    return {
      recording: sim.timelineRecording,
      bufferedCount: sim.timelineEvents.length,
      maxEvents: TIMELINE_MAX_EVENTS,
      lastSeq: sim.timelineSeq,
      enabledKinds: Array.from(sim.timelineEnabledKinds),
      noisyKinds: [...NOISY_TIMELINE_KINDS],
    };
  }

  timelineStart(
    simId: string | undefined,
    kinds?: TimelineEventKind[],
    identity?: string
  ): TimelineStatus {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    sim.timelineRecording = true;
    if (kinds && kinds.length > 0) {
      for (const k of kinds) sim.timelineEnabledKinds.add(k);
    } else {
      for (const k of TIMELINE_EVENT_KINDS) sim.timelineEnabledKinds.add(k);
    }
    return this.timelineStatus(sim.id);
  }

  timelineStop(
    simId: string | undefined,
    kinds?: TimelineEventKind[],
    identity?: string
  ): TimelineStatus {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    if (kinds && kinds.length > 0) {
      for (const k of kinds) sim.timelineEnabledKinds.delete(k);
    } else {
      sim.timelineRecording = false;
    }
    return this.timelineStatus(sim.id);
  }

  timelineClear(simId?: string, identity?: string): TimelineStatus {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    sim.timelineEvents = [];
    return this.timelineStatus(sim.id);
  }

  timelineDump(
    simId?: string,
    options: { kinds?: TimelineEventKind[]; redact?: boolean } = {}
  ): TimelineEvent[] {
    const sim = this.resolveSim(simId);
    let events = sim.timelineEvents.slice();
    if (options.kinds && options.kinds.length > 0) {
      const set = new Set(options.kinds);
      events = events.filter((e) => set.has(e.kind));
    }
    return options.redact
      ? events.map((e) => ({
          ...e,
          summary: redactString(e.summary),
          ...(e.data ? { data: redactValue(e.data) } : {}),
        }))
      : events.map((e) => ({ ...e, ...(e.data ? { data: structuredClone(e.data) } : {}) }));
  }

  // --------------------------------------------------------------------------
  // Observability Stores: Logs & Network
  // --------------------------------------------------------------------------

  addLog(
    simId: string | undefined,
    entry: { level?: LogLevel; message: string; internal?: boolean; source?: string },
    identity?: string
  ): LogEntry {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const now = this.nowFn();
    const level: LogLevel = entry.level ?? 'log';
    const record: LogEntry = {
      id: ++sim.logSeq,
      level,
      internal: Boolean(entry.internal),
      timestampMs: now,
      isoTime: new Date(now).toISOString(),
      message: entry.message,
      ...(entry.source ? { source: entry.source } : {}),
    };
    sim.logs.push(record);
    if (sim.logs.length > TIMELINE_MAX_EVENTS) {
      sim.logs.splice(0, sim.logs.length - TIMELINE_MAX_EVENTS);
    }
    if (!record.internal) {
      this.recordTimelineEvent(
        sim,
        level === 'error' ? 'error' : 'console',
        `[${level}] ${entry.message}`,
        { level, logId: record.id, source: entry.source }
      );
    }
    return { ...record };
  }

  getLogs(simId?: string, options: LogFilterOptions = {}): LogEntry[] {
    const sim = this.resolveSim(simId);
    let items = sim.logs.slice();
    if (!options.internal) {
      items = items.filter((l) => !l.internal);
    }
    if (options.level) {
      items = items.filter((l) => l.level === options.level);
    }
    if (options.filter) {
      const needle = options.filter.toLowerCase();
      items = items.filter(
        (l) =>
          l.message.toLowerCase().includes(needle) ||
          (l.source?.toLowerCase().includes(needle) ?? false)
      );
    }
    if (typeof options.limit === 'number' && options.limit > 0 && items.length > options.limit) {
      items = items.slice(items.length - options.limit);
    }
    return options.redact
      ? items.map((l) => ({
          ...l,
          message: redactString(l.message),
          ...(l.source ? { source: redactString(l.source) } : {}),
        }))
      : items.map((l) => ({ ...l }));
  }

  clearLogs(simId?: string, identity?: string): { cleared: number } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const cleared = sim.logs.length;
    sim.logs = [];
    return { cleared };
  }

  recordNetworkRequest(
    simId: string | undefined,
    req: {
      method: string;
      url: string;
      status: number;
      durationMs: number;
      requestHeaders?: Record<string, string>;
      responseHeaders?: Record<string, string>;
      responseBodyPreview?: string;
      error?: string;
    },
    identity?: string
  ): NetworkRequestEntry {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const now = this.nowFn();
    const id = `req-${++sim.networkSeq}`;
    const entry: NetworkRequestEntry = {
      id,
      method: req.method.toUpperCase(),
      url: req.url,
      status: req.status,
      durationMs: req.durationMs,
      timestampMs: now,
      isoTime: new Date(now).toISOString(),
      requestHeaders: { ...(req.requestHeaders ?? {}) },
      responseHeaders: { ...(req.responseHeaders ?? {}) },
      responseBodyPreview: (req.responseBodyPreview ?? '').slice(0, 2048),
      ...(req.error ? { error: req.error } : {}),
    };
    sim.network.push(entry);
    if (sim.network.length > TIMELINE_MAX_EVENTS) {
      sim.network.splice(0, sim.network.length - TIMELINE_MAX_EVENTS);
    }
    this.recordTimelineEvent(
      sim,
      'fetch',
      `${entry.method} ${entry.url} -> ${entry.status} (${entry.durationMs}ms)`,
      {
        id: entry.id,
        method: entry.method,
        url: entry.url,
        status: entry.status,
        durationMs: entry.durationMs,
        ...(entry.error ? { error: entry.error } : {}),
      }
    );
    if (entry.error || entry.status >= 500) {
      this.recordTimelineEvent(
        sim,
        'error',
        `Network failure ${entry.id}: ${entry.method} ${entry.url} (${entry.error ?? entry.status})`,
        { requestId: entry.id, status: entry.status, error: entry.error }
      );
    }
    return structuredClone(entry);
  }

  getNetworkRequests(
    simId?: string,
    options: NetworkFilterOptions = {}
  ): NetworkRequestEntry[] {
    const sim = this.resolveSim(simId);
    let items = sim.network.slice();
    if (options.failed) {
      items = items.filter((r) => Boolean(r.error) || r.status === 0 || r.status >= 400);
    }
    if (options.slow) {
      const threshold = options.thresholdMs ?? 500;
      items = items.filter((r) => r.durationMs >= threshold);
    }
    if (options.filter) {
      const needle = options.filter.toLowerCase();
      items = items.filter(
        (r) =>
          r.url.toLowerCase().includes(needle) ||
          r.method.toLowerCase().includes(needle) ||
          r.id.toLowerCase().includes(needle)
      );
    }
    if (typeof options.limit === 'number' && options.limit > 0 && items.length > options.limit) {
      items = items.slice(items.length - options.limit);
    }
    return items.map((r) => (options.redact ? redactValue(structuredClone(r)) : structuredClone(r)));
  }

  getNetworkRequestById(
    simId: string | undefined,
    reqId: string,
    options: { redact?: boolean } = {}
  ): NetworkRequestEntry | null {
    const sim = this.resolveSim(simId);
    const found = sim.network.find((r) => r.id === reqId);
    if (!found) return null;
    return options.redact ? redactValue(structuredClone(found)) : structuredClone(found);
  }

  clearNetworkRequests(simId?: string, identity?: string): { cleared: number } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const cleared = sim.network.length;
    sim.network = [];
    return { cleared };
  }

  // --------------------------------------------------------------------------
  // Device State: Permissions, Location, Push, Defaults, Camera
  // --------------------------------------------------------------------------

  listPermissions(simId?: string): PermissionEntry[] {
    const sim = this.resolveSim(simId);
    return Array.from(sim.permissions.values()).map((p) => ({ ...p }));
  }

  getPermission(simId: string | undefined, kind: PermissionKind): PermissionEntry {
    const sim = this.resolveSim(simId);
    const entry = sim.permissions.get(kind);
    if (!entry) {
      throw new Error(
        `Unknown permission kind "${kind}". Valid kinds: ${PERMISSION_KINDS.join(', ')}`
      );
    }
    return { ...entry };
  }

  setPermission(
    simId: string | undefined,
    kind: PermissionKind,
    status: PermissionStatus,
    options: { once?: boolean; accuracy?: PermissionAccuracy; identity?: string } = {}
  ): PermissionEntry {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, options.identity);
    if (!(PERMISSION_KINDS as readonly string[]).includes(kind)) {
      throw new Error(
        `Unknown permission kind "${kind}". Valid kinds: ${PERMISSION_KINDS.join(', ')}`
      );
    }
    if (!(PERMISSION_STATUSES as readonly string[]).includes(status)) {
      throw new Error(
        `Unknown permission status "${status}". Valid statuses: ${PERMISSION_STATUSES.join(', ')}`
      );
    }
    const entry: PermissionEntry = {
      kind,
      status,
      once: Boolean(options.once),
      ...(options.accuracy ? { accuracy: options.accuracy } : {}),
      updatedAt: this.nowFn(),
    };
    sim.permissions.set(kind, entry);
    this.recordTimelineEvent(
      sim,
      'permission',
      `${kind} -> ${status}${entry.once ? ' (once)' : ''}${entry.accuracy ? ` [${entry.accuracy}]` : ''}`,
      { kind, status, once: entry.once, accuracy: entry.accuracy }
    );
    return { ...entry };
  }

  resetPermissions(
    simId?: string,
    kind?: PermissionKind,
    identity?: string
  ): PermissionEntry[] {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const now = this.nowFn();
    if (kind) {
      if (!(PERMISSION_KINDS as readonly string[]).includes(kind)) {
        throw new Error(`Unknown permission kind "${kind}".`);
      }
      sim.permissions.set(kind, {
        kind,
        status: 'not-determined',
        once: false,
        updatedAt: now,
      });
      this.recordTimelineEvent(sim, 'permission', `${kind} reset to not-determined`, { kind });
    } else {
      sim.permissions = createDefaultPermissions(now);
      this.recordTimelineEvent(sim, 'permission', 'all permissions reset to not-determined');
    }
    return this.listPermissions(sim.id);
  }

  getLocation(simId?: string): LocationState | null {
    const sim = this.resolveSim(simId);
    return sim.location ? { ...sim.location } : null;
  }

  setLocation(
    simId: string | undefined,
    loc: {
      lat: number;
      lon: number;
      accuracy?: number;
      altitude?: number;
      heading?: number;
      speed?: number;
    },
    identity?: string
  ): LocationState {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    if (!Number.isFinite(loc.lat) || loc.lat < -90 || loc.lat > 90) {
      throw new Error(`Invalid latitude "${loc.lat}". Must be in [-90, 90].`);
    }
    if (!Number.isFinite(loc.lon) || loc.lon < -180 || loc.lon > 180) {
      throw new Error(`Invalid longitude "${loc.lon}". Must be in [-180, 180].`);
    }
    const next: LocationState = {
      lat: loc.lat,
      lon: loc.lon,
      accuracy: loc.accuracy ?? 5,
      ...(loc.altitude !== undefined ? { altitude: loc.altitude } : {}),
      ...(loc.heading !== undefined ? { heading: loc.heading } : {}),
      ...(loc.speed !== undefined ? { speed: loc.speed } : {}),
      updatedAt: this.nowFn(),
    };
    sim.location = next;
    this.recordTimelineEvent(
      sim,
      'location',
      `location set (${next.lat.toFixed(5)}, ${next.lon.toFixed(5)}, acc=${next.accuracy}m)`,
      { ...next }
    );
    return { ...next };
  }

  clearLocation(simId?: string, identity?: string): { cleared: boolean } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const had = sim.location !== null;
    sim.location = null;
    this.recordTimelineEvent(sim, 'location', 'location cleared');
    return { cleared: had };
  }

  sendPush(
    simId: string | undefined,
    payload: {
      title?: string;
      body?: string;
      badge?: number;
      sound?: string;
      data?: Record<string, unknown>;
      rawPayload?: Record<string, unknown>;
    },
    identity?: string
  ): PushDelivery {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const now = this.nowFn();
    const apnsPayload: Record<string, unknown> = payload.rawPayload ?? {
      aps: {
        alert: {
          ...(payload.title !== undefined ? { title: payload.title } : {}),
          ...(payload.body !== undefined ? { body: payload.body } : {}),
        },
        ...(payload.badge !== undefined ? { badge: payload.badge } : {}),
        ...(payload.sound !== undefined ? { sound: payload.sound } : {}),
      },
      ...(payload.data ?? {}),
    };
    const delivery: PushDelivery = {
      id: `push-${++sim.pushSeq}`,
      ...(payload.title !== undefined ? { title: payload.title } : {}),
      ...(payload.body !== undefined ? { body: payload.body } : {}),
      ...(payload.badge !== undefined ? { badge: payload.badge } : {}),
      ...(payload.sound !== undefined ? { sound: payload.sound } : {}),
      ...(payload.data !== undefined ? { data: structuredClone(payload.data) } : {}),
      payload: structuredClone(apnsPayload),
      deliveredAt: now,
    };
    sim.pushes.push(delivery);
    this.recordTimelineEvent(
      sim,
      'push',
      `push delivered (${delivery.id}): ${delivery.title ?? delivery.body ?? 'silent'}`,
      { id: delivery.id, title: delivery.title, body: delivery.body, badge: delivery.badge }
    );
    return structuredClone(delivery);
  }

  listPushes(simId?: string, options: { redact?: boolean } = {}): PushDelivery[] {
    const sim = this.resolveSim(simId);
    return sim.pushes.map((p) =>
      options.redact ? redactValue(structuredClone(p)) : structuredClone(p)
    );
  }

  clearPushes(simId?: string, identity?: string): { cleared: number } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const cleared = sim.pushes.length;
    sim.pushes = [];
    return { cleared };
  }

  readDefaults(
    simId?: string,
    key?: string,
    options: { redact?: boolean } = {}
  ): DefaultsEntry | Record<string, DefaultsEntry> | null {
    const sim = this.resolveSim(simId);
    const formatEntry = (entry: DefaultsEntry): DefaultsEntry => {
      const copy = structuredClone(entry);
      if (!options.redact) return copy;
      if (SENSITIVE_KEY_RE.test(copy.key)) {
        copy.value = '[REDACTED]';
        return copy;
      }
      return redactValue(copy);
    };
    if (key !== undefined) {
      const entry = sim.defaults.get(key);
      if (!entry) return null;
      return formatEntry(entry);
    }
    const all: Record<string, DefaultsEntry> = {};
    for (const [k, v] of sim.defaults.entries()) {
      all[k] = formatEntry(v);
    }
    return all;
  }

  writeDefault(
    simId: string | undefined,
    key: string,
    rawValue: unknown,
    type?: DefaultsValueType,
    identity?: string
  ): DefaultsEntry {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    let resolvedType: DefaultsValueType = type ?? 'string';
    let parsedValue: unknown = rawValue;

    if (!type) {
      if (typeof rawValue === 'boolean') resolvedType = 'boolean';
      else if (typeof rawValue === 'number') resolvedType = 'number';
      else if (typeof rawValue === 'object' && rawValue !== null) resolvedType = 'json';
      else resolvedType = 'string';
    } else if (type === 'number') {
      const n = Number(rawValue);
      if (!Number.isFinite(n)) throw new Error(`Invalid number value for key "${key}": ${rawValue}`);
      parsedValue = n;
    } else if (type === 'boolean') {
      if (typeof rawValue === 'boolean') parsedValue = rawValue;
      else if (rawValue === 'true' || rawValue === '1') parsedValue = true;
      else if (rawValue === 'false' || rawValue === '0') parsedValue = false;
      else throw new Error(`Invalid boolean value for key "${key}": ${rawValue}`);
    } else if (type === 'json') {
      parsedValue = typeof rawValue === 'string' ? JSON.parse(rawValue) : rawValue;
    } else {
      parsedValue = String(rawValue);
    }

    const entry: DefaultsEntry = {
      key,
      type: resolvedType,
      value: structuredClone(parsedValue),
      updatedAt: this.nowFn(),
    };
    sim.defaults.set(key, entry);
    this.syncProfileIfBound(sim);
    this.recordTimelineEvent(sim, 'defaults', `write ${key} (${resolvedType})`, {
      key,
      type: resolvedType,
    });
    return structuredClone(entry);
  }

  deleteDefault(
    simId: string | undefined,
    key: string,
    identity?: string
  ): { deleted: boolean } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const deleted = sim.defaults.delete(key);
    this.syncProfileIfBound(sim);
    this.recordTimelineEvent(sim, 'defaults', `delete ${key}`, { key, deleted });
    return { deleted };
  }

  clearDefaults(simId?: string, identity?: string): { cleared: number } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const cleared = sim.defaults.size;
    sim.defaults.clear();
    this.syncProfileIfBound(sim);
    this.recordTimelineEvent(sim, 'defaults', `cleared ${cleared} defaults`, { cleared });
    return { cleared };
  }

  cameraPlay(
    simId: string | undefined,
    file: string,
    options: { loop?: boolean; rate?: number; identity?: string } = {}
  ): CameraState {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, options.identity);
    const ext = path.extname(file).toLowerCase();
    const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.heic', '.gif'].includes(ext);
    const rate =
      typeof options.rate === 'number' && Number.isFinite(options.rate) && options.rate > 0
        ? options.rate
        : 1;
    sim.camera = {
      ...sim.camera,
      playing: true,
      source: file,
      sourceKind: isImage ? 'image' : 'video',
      loop: Boolean(options.loop),
      rate,
      startedAt: this.nowFn(),
    };
    this.recordTimelineEvent(sim, 'lifecycle', `camera play ${file} (loop=${sim.camera.loop}, rate=${rate})`, {
      source: file,
      sourceKind: sim.camera.sourceKind,
      loop: sim.camera.loop,
      rate,
    });
    return structuredClone(sim.camera);
  }

  cameraStatus(simId?: string): CameraState {
    const sim = this.resolveSim(simId);
    return structuredClone(sim.camera);
  }

  cameraStop(simId?: string, identity?: string): CameraState {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    sim.camera = {
      ...sim.camera,
      playing: false,
      startedAt: null,
    };
    this.recordTimelineEvent(sim, 'lifecycle', 'camera stopped');
    return structuredClone(sim.camera);
  }

  cameraScanBarcode(
    simId: string | undefined,
    text: string,
    options: { format?: string; identity?: string } = {}
  ): BarcodeScanEntry {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, options.identity);
    const entry: BarcodeScanEntry = {
      text,
      format: (options.format ?? 'qr').toLowerCase(),
      scannedAt: this.nowFn(),
    };
    sim.camera.lastBarcode = entry;
    sim.camera.barcodeHistory.push(entry);
    this.recordTimelineEvent(sim, 'lifecycle', `barcode scanned (${entry.format}): ${entry.text}`, {
      format: entry.format,
      text: entry.text,
    });
    return { ...entry };
  }

  // --------------------------------------------------------------------------
  // Storage & Persistent Profiles
  // --------------------------------------------------------------------------

  private profileFilePath(profileId: string): string {
    assertValidProfileId(profileId);
    return path.join(this.profilesDir, profileId, 'storage.json');
  }

  private readProfileData(profileId: string): PersistedProfileData | null {
    const p = this.profileFilePath(profileId);
    if (!fs.existsSync(p)) return null;
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8')) as PersistedProfileData;
    } catch {
      return null;
    }
  }

  private writeProfileData(profileId: string, data: PersistedProfileData): void {
    const p = this.profileFilePath(profileId);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(data, null, 2));
  }

  private syncProfileIfBound(sim: ManagedSimInstance): void {
    if (sim.storage.ephemeral || !sim.storage.profileId) return;
    const defaultsObj: Record<string, DefaultsEntry> = {};
    for (const [k, v] of sim.defaults.entries()) defaultsObj[k] = v;
    this.writeProfileData(sim.storage.profileId, {
      version: 1,
      id: sim.storage.profileId,
      updatedAt: this.nowFn(),
      kv: { ...sim.storage.kv },
      files: { ...sim.storage.files },
      defaults: defaultsObj,
    });
  }

  createProfile(id: string): StorageProfileInfo {
    assertValidProfileId(id);
    const existing = this.readProfileData(id);
    if (!existing) {
      this.writeProfileData(id, {
        version: 1,
        id,
        updatedAt: this.nowFn(),
        kv: {},
        files: {},
        defaults: {},
      });
    }
    return this.getProfileInfo(id)!;
  }

  getProfileInfo(id: string): StorageProfileInfo | null {
    assertValidProfileId(id);
    const filePath = this.profileFilePath(id);
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    const data = this.readProfileData(id);
    const activeSims = Array.from(this.sims.values())
      .filter((s) => s.storage.profileId === id && !s.storage.ephemeral)
      .map((s) => s.id);
    return {
      id,
      path: path.dirname(filePath),
      sizeBytes: stat.size,
      updatedAt: data?.updatedAt ?? stat.mtimeMs,
      kvCount: data ? Object.keys(data.kv).length : 0,
      fileCount: data ? Object.keys(data.files).length : 0,
      defaultsCount: data ? Object.keys(data.defaults).length : 0,
      activeSims,
    };
  }

  listProfiles(): StorageProfileInfo[] {
    if (!fs.existsSync(this.profilesDir)) return [];
    const entries = fs.readdirSync(this.profilesDir, { withFileTypes: true });
    const out: StorageProfileInfo[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!SAFE_PROFILE_ID_RE.test(entry.name)) continue;
      const info = this.getProfileInfo(entry.name);
      if (info) out.push(info);
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  clearProfile(
    id: string,
    options: { identity?: string; force?: boolean } | string = {}
  ): StorageProfileInfo {
    assertValidProfileId(id);
    const identity = typeof options === 'string' ? options : options.identity;
    const force = typeof options === 'string' ? false : Boolean(options.force);
    const boundSims = Array.from(this.sims.values()).filter(
      (sim) => sim.storage.profileId === id && !sim.storage.ephemeral
    );
    for (const sim of boundSims) {
      this.enforceWriteLease(sim, identity, force);
    }
    const now = this.nowFn();
    this.writeProfileData(id, {
      version: 1,
      id,
      updatedAt: now,
      kv: {},
      files: {},
      defaults: {},
    });
    for (const sim of boundSims) {
      sim.storage.kv = {};
      sim.storage.files = {};
      sim.defaults.clear();
      this.recordTimelineEvent(sim, 'storage', `profile "${id}" cleared`, { profileId: id });
    }
    return this.getProfileInfo(id)!;
  }

  deleteProfile(
    id: string,
    options: { identity?: string; force?: boolean } | string = {}
  ): { deleted: boolean } {
    assertValidProfileId(id);
    const identity = typeof options === 'string' ? options : options.identity;
    const force = typeof options === 'string' ? false : Boolean(options.force);
    const dir = path.join(this.profilesDir, id);
    if (!fs.existsSync(dir)) return { deleted: false };
    const boundSims = Array.from(this.sims.values()).filter(
      (sim) => sim.storage.profileId === id
    );
    for (const sim of boundSims) {
      this.enforceWriteLease(sim, identity, force);
    }
    for (const sim of boundSims) {
      sim.storage.profileId = null;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    return { deleted: true };
  }

  storageGet(simId?: string, options: { redact?: boolean } = {}): SimStorageState {
    const sim = this.resolveSim(simId);
    const copy = structuredClone(sim.storage);
    return options.redact ? redactValue(copy) : copy;
  }

  storageKvRead(simId: string | undefined, key: string): string | null {
    const sim = this.resolveSim(simId);
    return Object.prototype.hasOwnProperty.call(sim.storage.kv, key)
      ? sim.storage.kv[key]!
      : null;
  }

  storageKvWrite(
    simId: string | undefined,
    key: string,
    value: string,
    identity?: string
  ): { key: string; value: string } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    sim.storage.kv[key] = value;
    this.syncProfileIfBound(sim);
    this.recordTimelineEvent(sim, 'storage', `kv write ${key}`, { key });
    return { key, value };
  }

  storageKvDelete(
    simId: string | undefined,
    key: string,
    identity?: string
  ): { deleted: boolean } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const deleted = Object.prototype.hasOwnProperty.call(sim.storage.kv, key);
    delete sim.storage.kv[key];
    this.syncProfileIfBound(sim);
    this.recordTimelineEvent(sim, 'storage', `kv delete ${key}`, { key, deleted });
    return { deleted };
  }

  storageFileRead(simId: string | undefined, filePath: string): string | null {
    const sim = this.resolveSim(simId);
    return Object.prototype.hasOwnProperty.call(sim.storage.files, filePath)
      ? sim.storage.files[filePath]!
      : null;
  }

  storageFileWrite(
    simId: string | undefined,
    filePath: string,
    content: string,
    identity?: string
  ): { path: string; bytes: number } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    sim.storage.files[filePath] = content;
    this.syncProfileIfBound(sim);
    const bytes = Buffer.byteLength(content, 'utf8');
    this.recordTimelineEvent(sim, 'storage', `file write ${filePath} (${bytes}B)`, {
      path: filePath,
      bytes,
    });
    return { path: filePath, bytes };
  }

  storageFileDelete(
    simId: string | undefined,
    filePath: string,
    identity?: string
  ): { deleted: boolean } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const deleted = Object.prototype.hasOwnProperty.call(sim.storage.files, filePath);
    delete sim.storage.files[filePath];
    this.syncProfileIfBound(sim);
    this.recordTimelineEvent(sim, 'storage', `file delete ${filePath}`, {
      path: filePath,
      deleted,
    });
    return { deleted };
  }

  storageClear(simId?: string, identity?: string): { clearedKv: number; clearedFiles: number } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const clearedKv = Object.keys(sim.storage.kv).length;
    const clearedFiles = Object.keys(sim.storage.files).length;
    sim.storage.kv = {};
    sim.storage.files = {};
    this.syncProfileIfBound(sim);
    this.recordTimelineEvent(sim, 'storage', `storage cleared (${clearedKv} kv, ${clearedFiles} files)`);
    return { clearedKv, clearedFiles };
  }

  // --------------------------------------------------------------------------
  // Device, Settings, Shell, Mode
  // --------------------------------------------------------------------------

  getDeviceInfo(simId?: string): {
    device: DevicePreset;
    posture: DevicePosture;
    availablePresets: Array<{ id: string; name: string; os: string; width: number; height: number }>;
  } {
    const sim = this.resolveSim(simId);
    return {
      device: structuredClone(sim.device),
      posture: sim.posture,
      availablePresets: listDevicePresets().map((d) => ({
        id: d.id,
        name: d.name,
        os: d.os,
        width: d.width,
        height: d.height,
      })),
    };
  }

  setDeviceModel(
    simId: string | undefined,
    model: string,
    identity?: string
  ): { device: DevicePreset; posture: DevicePosture; sceneHash: string } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const preset = resolveDevicePresetWithAliases(model);
    const prevOs = sim.device.os;
    sim.device = preset;
    sim.loop.setDeviceProfile(preset.id);
    if (prevOs !== preset.os) {
      this.notifySimDeviceChanged(sim.id, preset);
    }
    const sceneHash = sim.loop.computeSceneHash();
    this.recordTimelineEvent(sim, 'screen', `device changed to ${preset.id} (${preset.width}x${preset.height})`, {
      deviceId: preset.id,
      width: preset.width,
      height: preset.height,
      sceneHash,
    });
    return { device: structuredClone(preset), posture: sim.posture, sceneHash };
  }

  setDevicePosture(
    simId: string | undefined,
    posture: DevicePosture | 'toggle',
    identity?: string
  ): { posture: DevicePosture; previous: DevicePosture } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const previous = sim.posture;
    let next: DevicePosture;
    if (posture === 'toggle') {
      next = previous === 'closed' ? 'open' : 'closed';
    } else if ((DEVICE_POSTURES as readonly string[]).includes(posture)) {
      next = posture;
    } else {
      throw new Error(
        `Invalid posture "${posture}". Expected one of: ${DEVICE_POSTURES.join(', ')}, toggle`
      );
    }
    sim.posture = next;
    this.recordTimelineEvent(sim, 'lifecycle', `posture ${previous} -> ${next}`, {
      previous,
      posture: next,
    });
    return { posture: next, previous };
  }

  getSettings(simId?: string): SimDeviceSettings {
    const sim = this.resolveSim(simId);
    return structuredClone(sim.settings);
  }

  patchSettings(
    simId: string | undefined,
    patch: Partial<SimDeviceSettings> & Record<string, unknown>,
    identity?: string
  ): SimDeviceSettings {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const knownKeys = new Set<keyof SimDeviceSettings>([
      'appearance',
      'locale',
      'timeZone',
      'dynamicTypeScale',
      'reduceMotion',
      'reduceTransparency',
      'increaseContrast',
      'boldText',
      'voiceOver',
      'batteryLevel',
      'batteryState',
      'networkCondition',
      'airplaneMode',
      'statusBarTime',
      'extra',
    ]);
    const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);
    for (const [k, v] of Object.entries(patch)) {
      if (forbiddenKeys.has(k)) {
        throw new Error(`Disallowed settings key "${k}".`);
      }
      if (k === 'extra' && v && typeof v === 'object' && !Array.isArray(v)) {
        for (const ek of Object.keys(v as Record<string, unknown>)) {
          if (forbiddenKeys.has(ek)) {
            throw new Error(`Disallowed settings key "extra.${ek}".`);
          }
        }
      }
    }
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'extra' && v && typeof v === 'object') {
        sim.settings.extra = { ...sim.settings.extra, ...(v as Record<string, unknown>) };
      } else if (knownKeys.has(k as keyof SimDeviceSettings)) {
        (sim.settings as unknown as Record<string, unknown>)[k] = v;
      } else {
        sim.settings.extra[k] = v;
      }
    }
    if (patch.appearance) {
      sim.shell.appearance = sim.settings.appearance;
    }
    this.recordTimelineEvent(sim, 'lifecycle', `settings updated (${Object.keys(patch).join(', ')})`, {
      patch,
    });
    return structuredClone(sim.settings);
  }

  resetSettings(simId?: string, identity?: string): SimDeviceSettings {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    sim.settings = createDefaultSettings();
    sim.shell.appearance = sim.settings.appearance;
    this.recordTimelineEvent(sim, 'lifecycle', 'settings reset to defaults');
    return structuredClone(sim.settings);
  }

  getShellState(simId?: string): SimShellState {
    const sim = this.resolveSim(simId);
    return { ...sim.shell };
  }

  runShellAction(
    simId: string | undefined,
    action:
      | 'launch'
      | 'home'
      | 'switcher'
      | 'appearance'
      | 'lock'
      | 'unlock'
      | 'shake'
      | 'ring'
      | 'silent',
    arg?: string,
    identity?: string
  ): SimShellState {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    switch (action) {
      case 'launch':
        sim.shell.screen = 'app';
        sim.shell.launchCount += 1;
        this.recordTimelineEvent(sim, 'lifecycle', `app launched (#${sim.shell.launchCount})`);
        this.recordTimelineEvent(sim, 'screen', `screen: ${sim.appName}`);
        break;
      case 'home':
        sim.shell.screen = 'home';
        this.recordTimelineEvent(sim, 'screen', 'screen: Home Screen');
        break;
      case 'switcher':
        sim.shell.screen = 'switcher';
        this.recordTimelineEvent(sim, 'screen', 'screen: App Switcher');
        break;
      case 'lock':
        sim.shell.screen = 'locked';
        this.recordTimelineEvent(sim, 'lifecycle', 'device locked');
        break;
      case 'unlock':
        sim.shell.screen = 'app';
        this.recordTimelineEvent(sim, 'lifecycle', 'device unlocked');
        break;
      case 'shake':
        sim.shell.lastShakeAt = this.nowFn();
        this.recordTimelineEvent(sim, 'gesture', 'device shake');
        break;
      case 'ring':
        sim.shell.ringer = 'ring';
        this.recordTimelineEvent(sim, 'lifecycle', 'ringer set to ring');
        break;
      case 'silent':
        sim.shell.ringer = 'silent';
        this.recordTimelineEvent(sim, 'lifecycle', 'ringer set to silent');
        break;
      case 'appearance': {
        const mode = (arg ?? 'toggle').toLowerCase();
        if (mode === 'toggle') {
          sim.shell.appearance = sim.shell.appearance === 'dark' ? 'light' : 'dark';
        } else if (mode === 'light' || mode === 'dark' || mode === 'auto') {
          sim.shell.appearance = mode;
        } else {
          throw new Error(`Invalid appearance "${arg}". Expected: light, dark, auto, toggle`);
        }
        sim.settings.appearance = sim.shell.appearance;
        this.recordTimelineEvent(sim, 'lifecycle', `appearance set to ${sim.shell.appearance}`, {
          appearance: sim.shell.appearance,
        });
        break;
      }
      default:
        throw new Error(`Unknown shell action "${String(action)}".`);
    }
    return { ...sim.shell };
  }

  getMode(simId?: string): SimModeState {
    const sim = this.resolveSim(simId);
    return structuredClone(sim.mode);
  }

  setMode(
    simId: string | undefined,
    patch: {
      screenshot?: boolean;
      showTouches?: boolean;
      agentIndicator?: boolean;
      motion?: 'normal' | 'reduced' | 'off';
      three?: Partial<ThreeStageConfig>;
    },
    identity?: string
  ): SimModeState {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    if (patch.screenshot !== undefined) sim.mode.screenshot = patch.screenshot;
    if (patch.showTouches !== undefined) sim.mode.showTouches = patch.showTouches;
    if (patch.agentIndicator !== undefined) sim.mode.agentIndicator = patch.agentIndicator;
    if (patch.motion !== undefined) {
      if (patch.motion !== 'normal' && patch.motion !== 'reduced' && patch.motion !== 'off') {
        throw new Error(
          `Invalid motion mode "${String(patch.motion)}". Expected one of: normal, reduced, off.`
        );
      }
      sim.mode.motion = patch.motion;
      sim.settings.reduceMotion = patch.motion !== 'normal';
    }
    if (patch.three) {
      sim.mode.three = { ...sim.mode.three, ...patch.three };
    }
    this.recordTimelineEvent(sim, 'lifecycle', 'mode updated', { mode: sim.mode });
    return structuredClone(sim.mode);
  }

  // --------------------------------------------------------------------------
  // State Snapshot, Perf, Debug
  // --------------------------------------------------------------------------

  getSimStateSnapshot(
    simId?: string,
    options: { redact?: boolean } = {}
  ): Record<string, unknown> {
    const sim = this.resolveSim(simId);
    const a11y = buildAccessibilityTree(sim.loop.scene);
    const grantedPermissions = Array.from(sim.permissions.values())
      .filter((p) => p.status !== 'not-determined')
      .map((p) => ({ kind: p.kind, status: p.status, once: p.once, accuracy: p.accuracy }));

    const snapshot: Record<string, unknown> = {
      sim: this.toSimSummary(sim),
      focusedTestId: sim.loop.focusedTestId,
      keyboard: sim.loop.getKeyboardState(),
      url: sim.currentUrl,
      screens: [...sim.screensHistory],
      device: {
        id: sim.device.id,
        name: sim.device.name,
        os: sim.device.os,
        width: sim.device.width,
        height: sim.device.height,
        scale: sim.device.scale,
        fps: sim.device.fps,
        posture: sim.posture,
      },
      settings: structuredClone(sim.settings),
      shell: { ...sim.shell },
      mode: structuredClone(sim.mode),
      location: sim.location ? { ...sim.location } : null,
      camera: structuredClone(sim.camera),
      permissionsNonDefault: grantedPermissions,
      counts: {
        nodes: countA11yNodes(a11y),
        timelineEvents: sim.timelineEvents.length,
        logs: sim.logs.length,
        networkRequests: sim.network.length,
        pushes: sim.pushes.length,
        defaults: sim.defaults.size,
        storageKv: Object.keys(sim.storage.kv).length,
        storageFiles: Object.keys(sim.storage.files).length,
        snapshots: sim.snapshots.length,
        pendingAgentMessages: sim.agentMessages.filter((m) => m.status === 'pending').length,
      },
      appState: structuredClone(sim.appState),
    };
    return options.redact ? redactValue(snapshot) : snapshot;
  }

  runPerf(
    simId?: string,
    options: { frames?: number; identity?: string; force?: boolean } = {}
  ): PerfRunResult {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, options.identity, options.force);
    const frames = Math.max(1, Math.min(600, Math.round(options.frames ?? 60)));
    const deltas: number[] = [];
    const nominalFrameMs = sim.loop.frameDurationMs;
    const hitchThresholdMs = Math.max(16.67, nominalFrameMs * 1.5);
    const beforeMissed = sim.loop.missedFrames;
    const runStart = performance.now();

    for (let i = 0; i < frames; i++) {
      const t0 = performance.now();
      sim.loop.step();
      deltas.push(performance.now() - t0);
    }

    const totalWallMs = Math.max(0.001, performance.now() - runStart);
    const sorted = deltas.slice().sort((a, b) => a - b);
    const sum = deltas.reduce((acc, d) => acc + d, 0);
    const avgFrameMs = sum / deltas.length;
    const p50Ms = percentile(sorted, 50);
    const p95Ms = percentile(sorted, 95);
    const maxMs = sorted[sorted.length - 1] ?? 0;
    const hitchCount = deltas.filter((d) => d > hitchThresholdMs).length;
    const fps = Math.min(sim.device.fps, Math.round((frames / (totalWallMs / 1000)) * 10) / 10);

    return {
      simId: sim.id,
      frames,
      targetFps: sim.device.fps,
      nominalFrameMs: Number(nominalFrameMs.toFixed(3)),
      totalWallMs: Number(totalWallMs.toFixed(3)),
      fps,
      avgFrameMs: Number(avgFrameMs.toFixed(3)),
      p50Ms: Number(p50Ms.toFixed(3)),
      p95Ms: Number(p95Ms.toFixed(3)),
      maxMs: Number(maxMs.toFixed(3)),
      hitchCount,
      missedFrames: sim.loop.missedFrames - beforeMissed,
      sceneHash: sim.loop.computeSceneHash(),
    };
  }

  // --------------------------------------------------------------------------
  // Debug Subcommands
  // --------------------------------------------------------------------------

  debugSnapshot(
    simId?: string,
    label?: string,
    identity?: string
  ): DebugSnapshotRecord {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const tree = buildAccessibilityTree(sim.loop.scene);
    const id = `snap-${++sim.snapshotSeq}`;
    const record: DebugSnapshotRecord = {
      id,
      label: label?.trim() || id,
      createdAt: this.nowFn(),
      frameNumber: sim.loop.frameNumber,
      sceneHash: sim.loop.computeSceneHash(),
      nodeCount: countA11yNodes(tree),
      tree,
    };
    sim.snapshots.push(record);
    return structuredClone(record);
  }

  debugListSnapshots(simId?: string): Array<Omit<DebugSnapshotRecord, 'tree'>> {
    const sim = this.resolveSim(simId);
    return sim.snapshots.map(({ tree: _tree, ...meta }) => ({ ...meta }));
  }

  debugDiffSnapshots(
    simId?: string,
    fromId?: string,
    toId?: string
  ): DebugSnapshotDiff {
    const sim = this.resolveSim(simId);
    if (sim.snapshots.length === 0) {
      throw new Error('No debug snapshots captured yet. Run `debug snapshot` first.');
    }
    const fromSnap = fromId
      ? sim.snapshots.find((s) => s.id === fromId || s.label === fromId)
      : sim.snapshots[sim.snapshots.length - 1];
    if (!fromSnap) {
      throw new Error(`Debug snapshot "${fromId}" not found.`);
    }
    let toTree: AccessibilityNode | null;
    let toHash: string;
    let resolvedToId: string;
    if (toId) {
      const toSnap = sim.snapshots.find((s) => s.id === toId || s.label === toId);
      if (!toSnap) {
        throw new Error(`Debug snapshot "${toId}" not found.`);
      }
      toTree = toSnap.tree;
      toHash = toSnap.sceneHash;
      resolvedToId = toSnap.id;
    } else {
      toTree = buildAccessibilityTree(sim.loop.scene);
      toHash = sim.loop.computeSceneHash();
      resolvedToId = 'live';
    }

    const diff = diffA11yTrees(fromSnap.tree, toTree);
    return {
      fromId: fromSnap.id,
      toId: resolvedToId,
      beforeHash: fromSnap.sceneHash,
      afterHash: toHash,
      changed:
        fromSnap.sceneHash !== toHash ||
        diff.added.length > 0 ||
        diff.removed.length > 0 ||
        diff.modified.length > 0,
      ...diff,
    };
  }

  debugClearSnapshots(simId?: string, identity?: string): { cleared: number } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, identity);
    const cleared = sim.snapshots.length;
    sim.snapshots = [];
    return { cleared };
  }

  debugState(simId?: string): Record<string, unknown> {
    const sim = this.resolveSim(simId);
    const springs: Record<string, unknown> = {};
    for (const [k, v] of sim.loop.springs.entries()) springs[k] = { ...v };
    const timings: Record<string, unknown> = {};
    for (const [k, v] of sim.loop.timings.entries()) timings[k] = { ...v };
    const scrollStates: Record<string, unknown> = {};
    for (const [k, v] of sim.loop.scrollStates.entries()) scrollStates[k] = { ...v };
    return {
      simId: sim.id,
      frameNumber: sim.loop.frameNumber,
      displayTimestampMs: sim.loop.displayTimestampMs,
      sceneHash: sim.loop.computeSceneHash(),
      focusedTestId: sim.loop.focusedTestId,
      keyboard: sim.loop.getKeyboardState(),
      appState: structuredClone(sim.appState),
      springs,
      timings,
      scrollStates,
    };
  }

  debugMemory(simId?: string): Record<string, unknown> {
    const sim = this.resolveSim(simId);
    const mem = process.memoryUsage();
    return {
      simId: sim.id,
      process: {
        rssBytes: mem.rss,
        heapTotalBytes: mem.heapTotal,
        heapUsedBytes: mem.heapUsed,
        externalBytes: mem.external,
      },
      buffers: {
        timelineEvents: sim.timelineEvents.length,
        logs: sim.logs.length,
        networkRequests: sim.network.length,
        snapshots: sim.snapshots.length,
        springs: sim.loop.springs.size,
        timings: sim.loop.timings.size,
        agentMessages: sim.agentMessages.length,
      },
    };
  }

  async debugSampleColor(
    simId: string | undefined,
    x: number,
    y: number
  ): Promise<{
    x: number;
    y: number;
    r: number;
    g: number;
    b: number;
    a: number;
    hex: string;
    source: 'skia-framebuffer' | 'scene-style';
  }> {
    const sim = this.resolveSim(simId);
    if (!sim.loop.scene) {
      throw new Error('Cannot sample color: scene is empty.');
    }
    try {
      const rendered = await renderSceneWithSkia(sim.loop.scene, {
        device: sim.device.id,
        width: sim.device.width,
        height: sim.device.height,
        scale: 1,
      });
      const decoded = await decodePngToRgba(rendered.png);
      const px = Math.max(0, Math.min(decoded.width - 1, Math.round(x)));
      const py = Math.max(0, Math.min(decoded.height - 1, Math.round(y)));
      const idx = (py * decoded.width + px) * 4;
      const r = decoded.rgba[idx] ?? 0;
      const g = decoded.rgba[idx + 1] ?? 0;
      const b = decoded.rgba[idx + 2] ?? 0;
      const a = decoded.rgba[idx + 3] ?? 255;
      return {
        x: px,
        y: py,
        r,
        g,
        b,
        a,
        hex: rgbaToHex(r, g, b, a),
        source: 'skia-framebuffer',
      };
    } catch {
      // Fallback: inspect deepest node backgroundColor at (x, y)
      const node = hitTest(sim.loop.scene, x, y, false) ?? sim.loop.scene;
      const bg = node.style?.backgroundColor ?? '#FFFFFF';
      const parsed = parseHexColor(bg) ?? { r: 255, g: 255, b: 255, a: 255 };
      return {
        x: Math.round(x),
        y: Math.round(y),
        ...parsed,
        hex: rgbaToHex(parsed.r, parsed.g, parsed.b, parsed.a),
        source: 'scene-style',
      };
    }
  }

  debugTrace(
    simId?: string,
    frames = 10,
    options: { identity?: string; force?: boolean } | string = {}
  ): Array<{
    frameNumber: number;
    displayTimestampMs: number;
    sceneHash: string;
    damageCount: number;
    damageRects: Array<{ nodeKey: string; reason: string; x: number; y: number; width: number; height: number }>;
  }> {
    const sim = this.resolveSim(simId);
    const identity = typeof options === 'string' ? options : options.identity;
    const force = typeof options === 'string' ? false : Boolean(options.force);
    this.enforceWriteLease(sim, identity, force);
    const count = Math.max(1, Math.min(240, Math.round(frames)));
    const trace = [];
    for (let i = 0; i < count; i++) {
      const snap = sim.loop.step();
      trace.push({
        frameNumber: snap.frameNumber,
        displayTimestampMs: snap.displayTimestampMs,
        sceneHash: snap.sceneHash,
        damageCount: snap.damageRects.length,
        damageRects: snap.damageRects.map((d) => ({
          nodeKey: d.nodeKey,
          reason: d.reason,
          x: Math.round(d.x),
          y: Math.round(d.y),
          width: Math.round(d.width),
          height: Math.round(d.height),
        })),
      });
    }
    return trace;
  }

  // --------------------------------------------------------------------------
  // Scene Inspection & Direct Action Execution (with Auto-Settle + Timeline)
  // --------------------------------------------------------------------------

  getSceneArtifacts(simId?: string): {
    sim: SimSummary;
    scene: LayoutNode | null;
    a11y: AccessibilityNode | null;
    keyboard: ReturnType<FrameLoop['getKeyboardState']>;
    url: string;
    screens: string[];
    animations: { springs: number; timings: number; active: number };
    globals: Record<string, unknown>;
  } {
    const sim = this.resolveSim(simId);
    const a11y = buildAccessibilityTree(sim.loop.scene);
    let activeAnims = 0;
    for (const s of sim.loop.springs.values()) if (!s.settled) activeAnims += 1;
    for (const t of sim.loop.timings.values()) if (!t.settled) activeAnims += 1;
    return {
      sim: this.toSimSummary(sim),
      scene: sim.loop.scene,
      a11y,
      keyboard: sim.loop.getKeyboardState(),
      url: sim.currentUrl,
      screens: [...sim.screensHistory],
      animations: {
        springs: sim.loop.springs.size,
        timings: sim.loop.timings.size,
        active: activeAnims,
      },
      globals: {
        device: sim.device.id,
        os: sim.device.os,
        locale: sim.settings.locale,
        appearance: sim.settings.appearance,
        posture: sim.posture,
      },
    };
  }

  executeWriteAction(
    simId: string | undefined,
    action: {
      kind:
        | 'tap'
        | 'tap-id'
        | 'tap-text'
        | 'tap-best'
        | 'double-tap'
        | 'long-press'
        | 'type'
        | 'type-into'
        | 'key'
        | 'key-sequence'
        | 'dismiss'
        | 'scroll'
        | 'drag'
        | 'swipe'
        | 'pinch'
        | 'scan'
        | 'increment'
        | 'decrement'
        | 'action'
        | 'reload'
        | 'settle'
        | 'sleep';
      target?: string;
      value?: string;
      deltaY?: number;
      to?: string;
      durationMs?: number;
      steps?: number;
      scale?: number;
      format?: string;
      keys?: string[];
      wait?: boolean;
      settleBudgetMs?: number;
      identity?: string;
      isAgent?: boolean;
    }
  ): {
    simId: string;
    action: string;
    beforeHash: string;
    afterHash: string;
    stateChanged: boolean;
    frameNumber: number;
    detail: Record<string, unknown>;
    settle: SettleResult;
  } {
    const sim = this.resolveSim(simId);
    this.enforceWriteLease(sim, action.identity);

    const beforeHash = sim.loop.computeSceneHash();
    const detail: Record<string, unknown> = {};

    const resolvePoint = (
      raw: string | undefined,
      mode: 'any' | 'id' | 'text' | 'best' = 'any'
    ): { x: number; y: number; testID: string | null; label: string | null; resolvedBy: string } => {
      if (!raw) throw new Error(`Action "${action.kind}" requires a target.`);
      const coordMatch = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(raw);
      if (coordMatch && (mode === 'any' || mode === 'best')) {
        return {
          x: Number(coordMatch[1]),
          y: Number(coordMatch[2]),
          testID: null,
          label: null,
          resolvedBy: 'coordinates',
        };
      }
      if (mode === 'id' || mode === 'any') {
        const byId = findByTestId(sim.loop.scene, raw);
        if (byId) {
          const rect = getVisualRectInScene(sim.loop.scene, byId)!;
          return {
            x: rect.x + rect.width / 2,
            y: rect.y + rect.height / 2,
            testID: byId.testID ?? null,
            label: byId.accessibilityLabel ?? byId.text ?? null,
            resolvedBy: 'testID',
          };
        }
        if (mode === 'id') {
          throw new Error(`Element with testID="${raw}" not found in simulator "${sim.id}".`);
        }
      }
      // Search by exact text/label, then fuzzy substring for tap-best
      const a11y = buildAccessibilityTree(sim.loop.scene);
      const candidates: Array<{ node: AccessibilityNode; score: number }> = [];
      const needle = raw.toLowerCase();
      const visit = (n: AccessibilityNode | null) => {
        if (!n) return;
        const label = (n.label ?? '').toLowerCase();
        const tid = (n.testID ?? '').toLowerCase();
        let score = 0;
        if (n.label === raw) score = 100;
        else if (label === needle) score = 90;
        else if (tid === needle) score = 85;
        else if (mode === 'best') {
          if (label.includes(needle)) score = 60;
          else if (tid.includes(needle)) score = 55;
        }
        if (score > 0) {
          if (n.interactive) score += 20;
          candidates.push({ node: n, score });
        }
        for (const ch of n.children) visit(ch);
      };
      visit(a11y);
      candidates.sort((a, b) => b.score - a.score);
      const best = candidates[0]?.node;
      if (!best) {
        throw new Error(`Element matching "${raw}" not found in simulator "${sim.id}".`);
      }
      return {
        x: best.bounds.x + best.bounds.width / 2,
        y: best.bounds.y + best.bounds.height / 2,
        testID: best.testID,
        label: best.label,
        resolvedBy: mode === 'best' ? 'best-match' : 'text',
      };
    };

    switch (action.kind) {
      case 'tap':
      case 'tap-id':
      case 'tap-text':
      case 'tap-best': {
        const mode =
          action.kind === 'tap-id'
            ? 'id'
            : action.kind === 'tap-text'
              ? 'text'
              : action.kind === 'tap-best'
                ? 'best'
                : 'any';
        const pt = resolvePoint(action.target, mode);
        sim.qa.tap({ x: pt.x, y: pt.y });
        detail.point = { x: Math.round(pt.x), y: Math.round(pt.y) };
        detail.resolvedBy = pt.resolvedBy;
        detail.testID = pt.testID;
        this.recordTimelineEvent(
          sim,
          'tap',
          `tap ${pt.testID ? `#${pt.testID}` : pt.label ? `"${pt.label}"` : `(${Math.round(pt.x)},${Math.round(pt.y)})`}`,
          detail
        );
        break;
      }

      case 'double-tap': {
        const pt = resolvePoint(action.target, 'any');
        sim.qa.tap({ x: pt.x, y: pt.y });
        sim.qa.tap({ x: pt.x, y: pt.y });
        detail.point = { x: Math.round(pt.x), y: Math.round(pt.y) };
        detail.resolvedBy = pt.resolvedBy;
        this.recordTimelineEvent(sim, 'tap', `double-tap ${action.target}`, detail);
        break;
      }

      case 'long-press': {
        const pt = resolvePoint(action.target, 'any');
        if (
          action.durationMs !== undefined &&
          (!Number.isFinite(action.durationMs) || action.durationMs <= 0)
        ) {
          throw new Error(`Invalid long-press durationMs "${action.durationMs}": expected finite positive number.`);
        }
        const duration = action.durationMs ?? 550;
        const startTs = sim.loop.displayTimestampMs;
        sim.loop.enqueueInput({ type: 'pointerDown', x: pt.x, y: pt.y, timestampMs: startTs });
        sim.loop.step(sim.loop.frameDurationMs);
        sim.loop.step(duration);
        sim.loop.enqueueInput({
          type: 'pointerUp',
          x: pt.x,
          y: pt.y,
          timestampMs: sim.loop.displayTimestampMs,
        });
        sim.loop.step(sim.loop.frameDurationMs);
        detail.point = { x: Math.round(pt.x), y: Math.round(pt.y) };
        detail.durationMs = duration;
        this.recordTimelineEvent(sim, 'gesture', `long-press ${action.target} (${duration}ms)`, detail);
        break;
      }

      case 'type': {
        const text = action.value ?? action.target ?? '';
        const focusedId = sim.loop.focusedTestId;
        sim.loop.enqueueInput({
          type: 'text',
          ...(focusedId ? { testID: focusedId } : {}),
          value: text,
        });
        sim.loop.step();
        detail.text = text;
        detail.focusedTestId = focusedId;
        this.recordTimelineEvent(sim, 'type', `type "${text}"`, detail);
        break;
      }

      case 'type-into': {
        const text = action.value ?? '';
        const pt = resolvePoint(action.target, 'any');
        sim.qa.tap({ x: pt.x, y: pt.y });
        sim.loop.enqueueInput({
          type: 'text',
          ...(pt.testID ? { testID: pt.testID } : {}),
          value: text,
        });
        sim.loop.step();
        detail.target = action.target;
        detail.testID = pt.testID;
        detail.text = text;
        this.recordTimelineEvent(sim, 'type', `type-into ${pt.testID ?? action.target}: "${text}"`, detail);
        break;
      }

      case 'key': {
        const key = action.target ?? action.value;
        if (!key) throw new Error('Action "key" requires a key name.');
        sim.loop.enqueueInput({ type: 'key', key });
        sim.loop.step();
        detail.key = key;
        this.recordTimelineEvent(sim, 'keyboard', `key ${key}`, detail);
        break;
      }

      case 'key-sequence': {
        const keys =
          action.keys && action.keys.length > 0
            ? action.keys
            : (action.target ?? action.value ?? '')
                .split(',')
                .map((k) => k.trim())
                .filter(Boolean);
        if (keys.length === 0) throw new Error('Action "key-sequence" requires at least one key.');
        for (const k of keys) {
          sim.loop.enqueueInput({ type: 'key', key: k });
          sim.loop.step();
        }
        detail.keys = keys;
        this.recordTimelineEvent(sim, 'keyboard', `key-sequence [${keys.join(', ')}]`, detail);
        break;
      }

      case 'dismiss': {
        sim.loop.dismissKeyboard();
        sim.loop.enqueueInput({ type: 'blur' });
        sim.loop.step();
        detail.keyboardVisible = sim.loop.keyboardVisible;
        this.recordTimelineEvent(sim, 'keyboard', 'dismiss keyboard/focus', detail);
        break;
      }

      case 'scroll': {
        let deltaY = action.deltaY ?? 240;
        let scrollTarget = action.target;
        if (scrollTarget === 'up') {
          deltaY = -Math.abs(deltaY);
          scrollTarget = undefined;
        } else if (scrollTarget === 'down') {
          deltaY = Math.abs(deltaY);
          scrollTarget = undefined;
        } else if (scrollTarget && /^-?\d+$/.test(scrollTarget)) {
          deltaY = Number(scrollTarget);
          scrollTarget = undefined;
        }
        if (scrollTarget) {
          const byId = findByTestId(sim.loop.scene, scrollTarget);
          if (byId) {
            sim.loop.enqueueInput({ type: 'scroll', testID: scrollTarget, deltaY });
          } else {
            const pt = resolvePoint(scrollTarget, 'any');
            sim.loop.enqueueInput({ type: 'scroll', x: pt.x, y: pt.y, deltaY });
          }
        } else {
          sim.loop.enqueueInput({
            type: 'scroll',
            x: sim.device.width / 2,
            y: sim.device.height / 2,
            deltaY,
          });
        }
        sim.loop.step();
        detail.target = scrollTarget ?? 'viewport';
        detail.deltaY = deltaY;
        this.recordTimelineEvent(sim, 'scroll', `scroll ${detail.target} dy=${deltaY}`, detail);
        break;
      }

      case 'drag':
      case 'swipe': {
        let fromPt: { x: number; y: number };
        let toPt: { x: number; y: number };
        const dir = action.target?.toLowerCase();
        const cx = sim.device.width / 2;
        const cy = sim.device.height / 2;
        if (action.kind === 'swipe' && (dir === 'up' || dir === 'down' || dir === 'left' || dir === 'right')) {
          const span = 180;
          fromPt = { x: cx, y: cy };
          toPt =
            dir === 'up'
              ? { x: cx, y: cy - span }
              : dir === 'down'
                ? { x: cx, y: cy + span }
                : dir === 'left'
                  ? { x: cx - span, y: cy }
                  : { x: cx + span, y: cy };
        } else {
          fromPt = resolvePoint(action.target, 'any');
          toPt = resolvePoint(action.to ?? action.value, 'any');
        }
        if (
          action.steps !== undefined &&
          (!Number.isFinite(action.steps) || action.steps <= 0)
        ) {
          throw new Error(`Invalid ${action.kind} steps "${action.steps}": expected finite positive number.`);
        }
        const steps = Math.max(2, Math.min(30, Math.round(action.steps ?? 5)));
        sim.loop.enqueueInput({ type: 'pointerDown', x: fromPt.x, y: fromPt.y });
        sim.loop.step();
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          sim.loop.enqueueInput({
            type: 'pointerMove',
            x: fromPt.x + (toPt.x - fromPt.x) * t,
            y: fromPt.y + (toPt.y - fromPt.y) * t,
          });
          sim.loop.step();
        }
        sim.loop.enqueueInput({ type: 'pointerUp', x: toPt.x, y: toPt.y });
        sim.loop.step();
        detail.from = { x: Math.round(fromPt.x), y: Math.round(fromPt.y) };
        detail.to = { x: Math.round(toPt.x), y: Math.round(toPt.y) };
        this.recordTimelineEvent(
          sim,
          action.kind === 'swipe' ? 'swipe' : 'gesture',
          `${action.kind} (${Math.round(fromPt.x)},${Math.round(fromPt.y)}) -> (${Math.round(toPt.x)},${Math.round(toPt.y)})`,
          detail
        );
        break;
      }

      case 'pinch': {
        const pt = action.target
          ? resolvePoint(action.target, 'any')
          : { x: sim.device.width / 2, y: sim.device.height / 2, testID: null, label: null, resolvedBy: 'viewport' };
        if (
          action.scale !== undefined &&
          (!Number.isFinite(action.scale) || action.scale <= 0)
        ) {
          throw new Error(`Invalid pinch scale "${action.scale}": expected finite positive number.`);
        }
        const scale = action.scale ?? 1.5;
        sim.loop.step();
        detail.center = { x: Math.round(pt.x), y: Math.round(pt.y) };
        detail.scale = scale;
        this.recordTimelineEvent(sim, 'gesture', `pinch scale=${scale}`, detail);
        break;
      }

      case 'scan': {
        const text = action.target ?? action.value;
        if (!text) throw new Error('Action "scan" requires barcode text.');
        const scan = this.cameraScanBarcode(sim.id, text, {
          format: action.format,
          identity: action.identity,
        });
        detail.barcode = scan;
        break;
      }

      case 'increment':
      case 'decrement': {
        const pt = resolvePoint(action.target, 'best');
        sim.qa.tap({ x: pt.x, y: pt.y });
        detail.target = pt.testID ?? action.target;
        detail.direction = action.kind;
        this.recordTimelineEvent(sim, 'tap', `${action.kind} ${detail.target}`, detail);
        break;
      }

      case 'action': {
        const actionName = action.target ?? 'activate';
        if (action.value) {
          const pt = resolvePoint(action.value, 'best');
          sim.qa.tap({ x: pt.x, y: pt.y });
          detail.target = pt.testID ?? action.value;
        } else {
          sim.loop.step();
        }
        detail.customAction = actionName;
        this.recordTimelineEvent(sim, 'lifecycle', `custom action: ${actionName}`, detail);
        break;
      }

      case 'reload': {
        sim.loop.step(0);
        detail.reloaded = true;
        this.recordTimelineEvent(sim, 'lifecycle', 'reload scene');
        break;
      }

      case 'settle': {
        const settle = this.settleSim(sim.id, {
          wait: true,
          budgetMs: action.settleBudgetMs,
          isAgent: action.isAgent,
          identity: action.identity,
        });
        return {
          simId: sim.id,
          action: 'settle',
          beforeHash,
          afterHash: settle.sceneHash,
          stateChanged: beforeHash !== settle.sceneHash,
          frameNumber: sim.loop.frameNumber,
          detail: { settled: settle.settled, framesStepped: settle.framesStepped },
          settle,
        };
      }

      case 'sleep': {
        if (
          action.durationMs !== undefined &&
          (!Number.isFinite(action.durationMs) || action.durationMs <= 0)
        ) {
          throw new Error(`Invalid sleep durationMs "${action.durationMs}": expected finite positive number.`);
        }
        const ms = action.durationMs ?? (action.target ? parseDurationMs(action.target) : 100);
        if (!Number.isFinite(ms) || ms <= 0) {
          throw new Error(`Invalid sleep duration "${ms}": expected finite positive number.`);
        }
        const frameMs = Math.max(1, sim.loop.frameDurationMs);
        const steps = Math.max(1, Math.min(600, Math.round(ms / frameMs)));
        for (let i = 0; i < steps; i++) {
          sim.loop.step(frameMs);
        }
        detail.sleptMs = ms;
        detail.framesStepped = steps;
        this.recordTimelineEvent(sim, 'animation', `sleep ${ms}ms (${steps} frames)`, detail);
        break;
      }
    }

    const settle = this.settleSim(sim.id, {
      wait: action.wait,
      budgetMs: action.settleBudgetMs,
      isAgent: action.isAgent,
      identity: action.identity,
    });

    const afterHash = sim.loop.computeSceneHash();
    if (afterHash !== beforeHash) {
      this.recordTimelineEvent(sim, 'screen', `scene updated (${beforeHash} -> ${afterHash})`, {
        beforeHash,
        afterHash,
        frameNumber: sim.loop.frameNumber,
      });
    }

    return {
      simId: sim.id,
      action: action.kind,
      beforeHash,
      afterHash,
      stateChanged: beforeHash !== afterHash,
      frameNumber: sim.loop.frameNumber,
      detail,
      settle,
    };
  }

  // --------------------------------------------------------------------------
  // In-Sim Agent Messaging Queue (`agent listen|info|reply`)
  // --------------------------------------------------------------------------

  postAgentMessage(
    simId: string | undefined,
    input: {
      author?: string;
      text: string;
      pinned?: { x: number; y: number };
      element?: AgentInboxMessage['element'];
      evidence?: Record<string, unknown>;
    }
  ): AgentInboxMessage {
    const sim = this.resolveSim(simId);
    const now = this.nowFn();
    const id = `msg-${++sim.agentMessageSeq}`;
    const evidencePaths: string[] = [];

    const msgDir = path.join(this.evidenceDir, sim.id, id);
    fs.mkdirSync(msgDir, { recursive: true });
    const metaPath = path.join(msgDir, 'evidence.json');
    fs.writeFileSync(
      metaPath,
      JSON.stringify(
        {
          id,
          simId: sim.id,
          createdAt: now,
          author: input.author ?? 'studio-user',
          text: input.text,
          pinned: input.pinned ?? null,
          element: input.element ?? null,
          sceneHash: sim.loop.computeSceneHash(),
          frameNumber: sim.loop.frameNumber,
          extra: input.evidence ?? null,
        },
        null,
        2
      )
    );
    evidencePaths.push(metaPath);

    const msg: AgentInboxMessage = {
      id,
      simId: sim.id,
      author: input.author ?? 'studio-user',
      text: input.text,
      createdAt: now,
      ...(input.pinned ? { pinned: { ...input.pinned } } : {}),
      ...(input.element ? { element: structuredClone(input.element) } : {}),
      evidencePaths,
      status: 'pending',
      replies: [],
    };
    sim.agentMessages.push(msg);
    this.recordTimelineEvent(sim, 'alert', `agent message ${id}: ${input.text}`, {
      messageId: id,
      author: msg.author,
    });

    for (const listener of Array.from(sim.agentListeners)) {
      listener(structuredClone(msg));
    }

    return structuredClone(msg);
  }

  getAgentMessages(
    simId?: string,
    options: { pendingOnly?: boolean } = {}
  ): AgentInboxMessage[] {
    const sim = this.resolveSim(simId);
    const list = options.pendingOnly
      ? sim.agentMessages.filter((m) => m.status === 'pending')
      : sim.agentMessages;
    return list.map((m) => structuredClone(m));
  }

  getAgentInfo(simId?: string): {
    simId: string;
    totalMessages: number;
    pendingMessages: number;
    repliedMessages: number;
    evidenceDir: string;
    activeListeners: number;
    latestMessage: AgentInboxMessage | null;
  } {
    const sim = this.resolveSim(simId);
    const pending = sim.agentMessages.filter((m) => m.status === 'pending').length;
    const latest =
      sim.agentMessages.length > 0
        ? structuredClone(sim.agentMessages[sim.agentMessages.length - 1]!)
        : null;
    return {
      simId: sim.id,
      totalMessages: sim.agentMessages.length,
      pendingMessages: pending,
      repliedMessages: sim.agentMessages.length - pending,
      evidenceDir: path.join(this.evidenceDir, sim.id),
      activeListeners: sim.agentListeners.size,
      latestMessage: latest,
    };
  }

  replyToAgentMessage(
    simId: string | undefined,
    messageId: string,
    text: string,
    options: { author?: string; metadata?: Record<string, unknown> } = {}
  ): AgentReplyMessage {
    const sim = this.resolveSim(simId);
    const msg = sim.agentMessages.find((m) => m.id === messageId);
    if (!msg) {
      throw new Error(`Agent message "${messageId}" not found in simulator "${sim.id}".`);
    }
    const reply: AgentReplyMessage = {
      id: `reply-${++sim.agentReplySeq}`,
      messageId: msg.id,
      author: options.author ?? resolveCallerIdentity(undefined, this.env),
      text,
      createdAt: this.nowFn(),
      ...(options.metadata ? { metadata: structuredClone(options.metadata) } : {}),
    };
    msg.replies.push(reply);
    msg.status = 'replied';
    this.recordTimelineEvent(sim, 'toast', `agent replied to ${msg.id}: ${text}`, {
      messageId: msg.id,
      replyId: reply.id,
    });
    return structuredClone(reply);
  }

  async listenForAgentMessage(
    simId?: string,
    options: { timeoutMs?: number; includePending?: boolean } = {}
  ): Promise<AgentInboxMessage | null> {
    const sim = this.resolveSim(simId);
    if (options.includePending !== false) {
      const pending = sim.agentMessages.find((m) => m.status === 'pending');
      if (pending) return structuredClone(pending);
    }
    const timeoutMs = options.timeoutMs ?? 5000;
    return await new Promise<AgentInboxMessage | null>((resolve) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        sim.agentListeners.delete(onMessage);
        sim.agentListenCancelers.delete(cancel);
      };
      const onMessage = (msg: AgentInboxMessage) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(msg);
      };
      const cancel = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(null);
      };
      const timer = setTimeout(cancel, timeoutMs);
      sim.agentListeners.add(onMessage);
      sim.agentListenCancelers.add(cancel);
    });
  }

  // --------------------------------------------------------------------------
  // RPC Dispatcher (shared by HTTP server and direct callers)
  // --------------------------------------------------------------------------

  async dispatchRpc(
    method: string,
    params: Record<string, unknown> = {},
    meta: { identity?: string; isAgent?: boolean } = {}
  ): Promise<unknown> {
    const simId = typeof params.simId === 'string' ? params.simId : undefined;
    const identity = meta.identity ?? (typeof params.identity === 'string' ? params.identity : undefined);
    const force = Boolean(params.force);
    const requireNonEmptyString = (val: unknown, name: string): string => {
      if (typeof val !== 'string' || val.length === 0) {
        throw new Error(`Missing or invalid required parameter "${name}" (expected non-empty string).`);
      }
      return val;
    };

    switch (method) {
      case 'open':
        return await this.openSim({
          target: params.target as SimTargetKind | undefined,
          device: params.device as string | undefined,
          profileId: params.profileId as string | null | undefined,
          ephemeral: Boolean(params.ephemeral),
          appName: params.appName as string | undefined,
          claim: Boolean(params.claim),
          identity,
        });
      case 'list':
        return this.listSims();
      case 'use':
        return this.useSim(String(params.simId ?? params.id ?? ''));
      case 'claim':
        return this.claimSim(simId, identity, {
          force: Boolean(params.force),
          ttlMs: typeof params.ttlMs === 'number' ? params.ttlMs : undefined,
        });
      case 'release':
        return this.releaseSim(simId, identity, { force: Boolean(params.force) });
      case 'close':
        if (params.all) return this.closeAllSims();
        if (params.others) return this.closeOtherSims(simId, identity, force);
        return this.closeSim(simId);
      case 'reset':
        return await this.resetSim(simId, { full: Boolean(params.full), identity });
      case 'state':
        return this.getSimStateSnapshot(simId, { redact: Boolean(params.redact) });
      case 'scene':
        return this.getSceneArtifacts(simId);
      case 'do':
        return this.executeWriteAction(simId, {
          ...(params as any),
          identity,
          isAgent: meta.isAgent,
        });
      case 'settle':
        return this.settleSim(simId, {
          wait: params.wait as boolean | undefined,
          budgetMs: params.budgetMs as number | undefined,
          isAgent: meta.isAgent,
          identity,
          force,
        });
      case 'what-happened':
        return this.whatHappened(simId, {
          identity,
          all: Boolean(params.all),
          since: params.since as string | number | undefined,
          kinds: params.kinds as TimelineEventKind[] | undefined,
          summary: Boolean(params.summary),
          flow: Boolean(params.flow),
          noAdvance: Boolean(params.noAdvance),
          noisy: Boolean(params.noisy),
          redact: Boolean(params.redact),
        });
      case 'timeline.status':
        return this.timelineStatus(simId);
      case 'timeline.start':
        return this.timelineStart(simId, params.kinds as TimelineEventKind[] | undefined, identity);
      case 'timeline.stop':
        return this.timelineStop(simId, params.kinds as TimelineEventKind[] | undefined, identity);
      case 'timeline.clear':
        return this.timelineClear(simId, identity);
      case 'timeline.dump':
        return this.timelineDump(simId, {
          kinds: params.kinds as TimelineEventKind[] | undefined,
          redact: Boolean(params.redact),
        });
      case 'logs.list':
        return this.getLogs(simId, params as LogFilterOptions);
      case 'logs.add':
        return this.addLog(simId, params as any, identity);
      case 'logs.clear':
        return this.clearLogs(simId, identity);
      case 'network.list':
        return this.getNetworkRequests(simId, params as NetworkFilterOptions);
      case 'network.get':
        return this.getNetworkRequestById(simId, String(params.id ?? ''), {
          redact: Boolean(params.redact),
        });
      case 'network.record':
        return this.recordNetworkRequest(simId, params as any, identity);
      case 'network.clear':
        return this.clearNetworkRequests(simId, identity);
      case 'permissions.list':
        return this.listPermissions(simId);
      case 'permissions.get':
        return this.getPermission(simId, params.kind as PermissionKind);
      case 'permissions.set':
        return this.setPermission(
          simId,
          params.kind as PermissionKind,
          params.status as PermissionStatus,
          {
            once: Boolean(params.once),
            accuracy: params.accuracy as PermissionAccuracy | undefined,
            identity,
          }
        );
      case 'permissions.reset':
        return this.resetPermissions(simId, params.kind as PermissionKind | undefined, identity);
      case 'location.get':
        return this.getLocation(simId);
      case 'location.set':
        return this.setLocation(simId, params as any, identity);
      case 'location.clear':
        return this.clearLocation(simId, identity);
      case 'push.send':
        return this.sendPush(simId, params as any, identity);
      case 'push.list':
        return this.listPushes(simId, { redact: Boolean(params.redact) });
      case 'push.clear':
        return this.clearPushes(simId, identity);
      case 'defaults.read':
        return this.readDefaults(simId, params.key as string | undefined, {
          redact: Boolean(params.redact),
        });
      case 'defaults.write':
        return this.writeDefault(
          simId,
          requireNonEmptyString(params.key, 'key'),
          params.value,
          params.type as DefaultsValueType | undefined,
          identity
        );
      case 'defaults.delete':
        return this.deleteDefault(simId, requireNonEmptyString(params.key, 'key'), identity);
      case 'defaults.clear':
        return this.clearDefaults(simId, identity);
      case 'camera.play':
        return this.cameraPlay(simId, requireNonEmptyString(params.file, 'file'), {
          loop: Boolean(params.loop),
          rate: typeof params.rate === 'number' ? params.rate : undefined,
          identity,
        });
      case 'camera.status':
        return this.cameraStatus(simId);
      case 'camera.stop':
        return this.cameraStop(simId, identity);
      case 'camera.scan':
        return this.cameraScanBarcode(simId, requireNonEmptyString(params.text, 'text'), {
          format: params.format as string | undefined,
          identity,
        });
      case 'storage.get':
        return this.storageGet(simId, { redact: Boolean(params.redact) });
      case 'storage.kv.read':
        return this.storageKvRead(simId, requireNonEmptyString(params.key, 'key'));
      case 'storage.kv.write':
        return this.storageKvWrite(
          simId,
          requireNonEmptyString(params.key, 'key'),
          String(params.value ?? ''),
          identity
        );
      case 'storage.kv.delete':
        return this.storageKvDelete(simId, requireNonEmptyString(params.key, 'key'), identity);
      case 'storage.file.read':
        return this.storageFileRead(simId, requireNonEmptyString(params.path, 'path'));
      case 'storage.file.write':
        return this.storageFileWrite(
          simId,
          requireNonEmptyString(params.path, 'path'),
          String(params.content ?? ''),
          identity
        );
      case 'storage.file.delete':
        return this.storageFileDelete(simId, requireNonEmptyString(params.path, 'path'), identity);
      case 'storage.clear':
        return this.storageClear(simId, identity);
      case 'storage.profile.create':
        return this.createProfile(requireNonEmptyString(params.id, 'id'));
      case 'storage.profile.list':
        return this.listProfiles();
      case 'storage.profile.clear':
        return this.clearProfile(requireNonEmptyString(params.id, 'id'), { identity, force });
      case 'storage.profile.delete':
        return this.deleteProfile(requireNonEmptyString(params.id, 'id'), { identity, force });
      case 'device.get':
        return this.getDeviceInfo(simId);
      case 'device.set':
        return this.setDeviceModel(simId, requireNonEmptyString(params.model, 'model'), identity);
      case 'device.posture':
        return this.setDevicePosture(simId, params.posture as DevicePosture | 'toggle', identity);
      case 'settings.get':
        return this.getSettings(simId);
      case 'settings.patch':
        return this.patchSettings(simId, (params.patch as Record<string, unknown>) ?? {}, identity);
      case 'settings.reset':
        return this.resetSettings(simId, identity);
      case 'shell.get':
        return this.getShellState(simId);
      case 'shell.run':
        return this.runShellAction(simId, params.action as any, params.arg as string | undefined, identity);
      case 'mode.get':
        return this.getMode(simId);
      case 'mode.set':
        return this.setMode(simId, params as any, identity);
      case 'perf.run':
        return this.runPerf(simId, {
          frames: params.frames as number | undefined,
          identity,
          force,
        });
      case 'debug.snapshot':
        return this.debugSnapshot(simId, params.label as string | undefined, identity);
      case 'debug.snapshots':
        return this.debugListSnapshots(simId);
      case 'debug.diff':
        return this.debugDiffSnapshots(
          simId,
          params.from as string | undefined,
          params.to as string | undefined
        );
      case 'debug.clear-snapshots':
        return this.debugClearSnapshots(simId, identity);
      case 'debug.state':
        return this.debugState(simId);
      case 'debug.memory':
        return this.debugMemory(simId);
      case 'debug.sample-color':
        return await this.debugSampleColor(simId, Number(params.x), Number(params.y));
      case 'debug.trace':
        return this.debugTrace(simId, typeof params.frames === 'number' ? params.frames : 10, {
          identity,
          force,
        });
      case 'agent.post':
        return this.postAgentMessage(simId, params as any);
      case 'agent.messages':
        return this.getAgentMessages(simId, { pendingOnly: Boolean(params.pendingOnly) });
      case 'agent.info':
        return this.getAgentInfo(simId);
      case 'agent.reply':
        return this.replyToAgentMessage(
          simId,
          requireNonEmptyString(params.messageId, 'messageId'),
          requireNonEmptyString(params.text, 'text'),
          {
            author: identity,
            metadata: params.metadata as Record<string, unknown> | undefined,
          }
        );
      case 'agent.listen':
        return await this.listenForAgentMessage(simId, {
          timeoutMs: typeof params.timeoutMs === 'number' ? params.timeoutMs : 5000,
          includePending: params.includePending as boolean | undefined,
        });
      default:
        throw new Error(`Unknown bridge RPC method "${method}".`);
    }
  }
}

// ============================================================================
// Loopback HTTP/JSON Bridge Server & Discovery
// ============================================================================

export interface BridgeRecord {
  pid: number;
  host: string;
  port: number;
  url: string;
  startedAt: number;
}

export interface SimBridgeServerHandle {
  host: string;
  port: number;
  url: string;
  manager: SimBridgeManager;
  stop(): void;
}

export interface DetoxRpcServerHandle {
  host: string;
  port: number;
  url: string;
  driver: DetoxDriver;
  stop(): void;
}

function createDetoxDriverForAgentSession(
  session: AgentSession,
  screenshotsDir?: string
): DetoxDriver {
  const qaProxy: QARunnerLike = {
    get loop() {
      return session.loop as unknown as QARunnerLike['loop'];
    },
    get trace() {
      return session.qa.trace;
    },
    tap(target) {
      return session.qa.tap(target);
    },
    typeText(testID, value) {
      return session.qa.typeText(testID, value);
    },
    scroll(testID, deltaY) {
      return session.qa.scroll(testID, deltaY);
    },
    advanceFrames(count) {
      return session.qa.advanceFrames(count);
    },
  };

  const outDir = screenshotsDir ?? path.join(os.tmpdir(), 'openpeach-detox-screenshots');
  return createDetoxDriver(qaProxy, {
    platform: session.device.os === 'android' ? 'android' : 'ios',
    screenshotsDir: outDir,
    deterministicWait: true,
    onLaunchApp: async (opts) => {
      if (opts?.newInstance || opts?.delete) {
        await session.reset();
      }
      if (opts?.url) {
        await session.openURL?.(opts.url);
      }
      await session.flushAsync?.();
    },
    onReloadReactNative: async () => {
      await session.reset();
    },
    onOpenURL: async (url) => {
      await session.openURL?.(url);
      await session.flushAsync?.();
    },
    onScreenshot: async ({ name }) => {
      if (!session.loop.scene) return '';
      const rendered = await renderSceneWithSkia(session.loop.scene, {
        device: session.device.id,
        width: session.device.width,
        height: session.device.height,
        scale: session.device.scale,
      });
      fs.mkdirSync(outDir, { recursive: true });
      const safe = name.replace(/[^a-zA-Z0-9._-]+/g, '_');
      const filePath = path.join(outDir, safe.endsWith('.png') ? safe : `${safe}.png`);
      fs.writeFileSync(filePath, rendered.png);
      return {
        name,
        path: filePath,
        width: rendered.width,
        height: rendered.height,
      };
    },
  });
}

const MAX_BRIDGE_REQUEST_BODY_BYTES = 1 * 1024 * 1024;

const detoxIdentityStore = new AsyncLocalStorage<string | undefined>();

const DETOX_READ_ONLY_OPS = new Set<string>([
  'expect',
  'element.getAttributes',
  'element.takeScreenshot',
  'device.takeScreenshot',
  'device.takeScreenshotFast',
  'device.getPlatform',
  'device.getState',
]);

function createDetoxDriverForManagedSim(
  manager: SimBridgeManager,
  simId?: string,
  getIdentity?: () => string | undefined,
  screenshotsDir?: string
): DetoxDriver {
  let cachedLoop: FrameLoop | null = null;
  let cachedQa: QARunner | null = null;

  const getQa = (): QARunner => {
    const curLoop = manager.getSimLoop(simId);
    if (cachedLoop !== curLoop || !cachedQa) {
      cachedLoop = curLoop;
      cachedQa = new QARunner(curLoop);
    }
    return cachedQa;
  };

  const qaProxy: QARunnerLike = {
    get loop() {
      return manager.getSimLoop(simId) as unknown as QARunnerLike['loop'];
    },
    get trace() {
      return getQa().trace;
    },
    tap(target) {
      return getQa().tap(target);
    },
    typeText(testID, value) {
      return getQa().typeText(testID, value);
    },
    scroll(testID, deltaY) {
      return getQa().scroll(testID, deltaY);
    },
    advanceFrames(count) {
      return getQa().advanceFrames(count);
    },
  };

  const outDir = screenshotsDir ?? path.join(manager.evidenceDir, 'detox-screenshots');

  return createDetoxDriver(qaProxy, {
    getPlatform: () => (manager.getSimDevice(simId).os === 'android' ? 'android' : 'ios'),
    screenshotsDir: outDir,
    deterministicWait: true,
    onLaunchApp: async (opts) => {
      const identity = getIdentity?.();
      if (opts?.newInstance || opts?.delete) {
        await manager.resetSim(simId, { full: Boolean(opts.delete), identity });
      }
      if (opts?.permissions) {
        for (const [k, v] of Object.entries(opts.permissions)) {
          if ((PERMISSION_KINDS as readonly string[]).includes(k)) {
            const mappedStatus: PermissionStatus =
              v === 'YES' || v === 'allow' || v === 'always' || v === 'inuse'
                ? 'authorized'
                : v === 'NO' || v === 'deny'
                  ? 'denied'
                  : 'not-determined';
            manager.setPermission(simId, k as PermissionKind, mappedStatus, { identity });
          }
        }
      }
    },
    onReloadReactNative: async () => {
      await manager.resetSim(simId, { identity: getIdentity?.() });
    },
    onOpenURL: async (url) => {
      manager.patchSettings(simId, { extra: { lastOpenURL: url } }, getIdentity?.());
    },
    onSetLocation: async (lat, lon) => {
      manager.setLocation(simId, { lat, lon }, getIdentity?.());
    },
    onSendToHome: async () => {
      manager.runShellAction(simId, 'home', undefined, getIdentity?.());
    },
    onShake: async () => {
      manager.runShellAction(simId, 'shake', undefined, getIdentity?.());
    },
    onSetStatusBar: async (flags) => {
      const time = typeof flags.time === 'string' ? flags.time : undefined;
      manager.patchSettings(
        simId,
        {
          ...(time ? { statusBarTime: time } : {}),
          extra: { statusBar: flags },
        },
        getIdentity?.()
      );
    },
    onResetStatusBar: async () => {
      manager.patchSettings(
        simId,
        { statusBarTime: '9:41', extra: { statusBar: null } },
        getIdentity?.()
      );
    },
    onSetBiometricEnrollment: async (enrolled) => {
      manager.setPermission(simId, 'face-id', enrolled ? 'authorized' : 'denied', {
        identity: getIdentity?.(),
      });
    },
    onSendUserNotification: async (params) => {
      manager.sendPush(
        simId,
        {
          title: typeof params.title === 'string' ? params.title : undefined,
          body: typeof params.body === 'string' ? params.body : undefined,
          rawPayload: params,
        },
        getIdentity?.()
      );
    },
    onScreenshot: async ({ name }) => {
      const curLoop = manager.getSimLoop(simId);
      const curDev = manager.getSimDevice(simId);
      if (!curLoop.scene) return '';
      const rendered = await renderSceneWithSkia(curLoop.scene, {
        device: curDev.id,
        width: curDev.width,
        height: curDev.height,
        scale: curDev.scale,
      });
      fs.mkdirSync(outDir, { recursive: true });
      const safe = name.replace(/[^a-zA-Z0-9._-]+/g, '_');
      const filePath = path.join(outDir, safe.endsWith('.png') ? safe : `${safe}.png`);
      fs.writeFileSync(filePath, rendered.png);
      return {
        name,
        path: filePath,
        width: rendered.width,
        height: rendered.height,
      };
    },
  });
}

/**
 * Starts a dedicated loopback HTTP server serving `POST /__openpeach__/detox`
 * directly against a live `AgentSession` (for Detox Jest/Bun suites running over HTTP).
 */
export function startDetoxRpcServer(
  session: AgentSession,
  options: { port?: number; screenshotsDir?: string } = {}
): DetoxRpcServerHandle {
  const driver = createDetoxDriverForAgentSession(session, options.screenshotsDir);
  const requestedPort = options.port ?? 0;

  const server = Bun.serve({
    hostname: DEFAULT_BRIDGE_HOST,
    port: requestedPort,
    maxRequestBodySize: MAX_BRIDGE_REQUEST_BODY_BYTES,
    async fetch(req): Promise<Response> {
      const securityError = validateLoopbackRequest(req);
      if (securityError) {
        return Response.json(
          { ok: false, code: 'FORBIDDEN_HOST', error: securityError },
          { status: 403 }
        );
      }
      const url = new URL(req.url);
      if (req.method === 'GET' && url.pathname === '/health') {
        return Response.json({
          ok: true,
          target: session.target,
          appName: session.appName,
          device: session.device.id,
        });
      }
      if (req.method === 'POST' && url.pathname === '/__openpeach__/detox') {
        if (!isBridgeJsonContentType(req)) {
          return Response.json(
            { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', error: 'Content-Type must be application/json.' },
            { status: 415 }
          );
        }
        try {
          const body = (await req.json()) as {
            op?: string;
            payload?: Record<string, unknown>;
          };
          if (!body.op || typeof body.op !== 'string') {
            return Response.json(
              { ok: false, error: 'Missing Detox RPC "op".' },
              { status: 400 }
            );
          }
          const result = await dispatchDetoxRpc(driver, body.op, body.payload ?? {});
          await session.flushAsync?.();
          return Response.json({ ok: true, result });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return Response.json({ ok: false, error: message }, { status: 400 });
        }
      }
      return Response.json(
        { ok: false, code: 'NOT_FOUND', error: `Route ${req.method} ${url.pathname} not found.` },
        { status: 404 }
      );
    },
  });

  const actualPort = server.port ?? requestedPort;
  const baseUrl = `http://${DEFAULT_BRIDGE_HOST}:${actualPort}`;
  return {
    host: DEFAULT_BRIDGE_HOST,
    port: actualPort,
    url: baseUrl,
    driver,
    stop() {
      server.stop(true);
    },
  };
}

const PROXY_HEADERS = ['x-forwarded-for', 'cf-connecting-ip', 'forwarded', 'x-real-ip'];

function validateLoopbackRequest(req: Request): string | null {
  if (PROXY_HEADERS.some((h) => req.headers.has(h))) {
    return 'Proxy headers are not allowed on the local simulator bridge.';
  }
  const hostHeader = req.headers.get('host')?.trim();
  if (!hostHeader) {
    return 'Missing Host header on the local simulator bridge.';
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
      return `Rejected non-loopback or malformed Host header "${hostHeader}".`;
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

function isBridgeJsonContentType(req: Request): boolean {
  const ct = req.headers.get('content-type')?.trim() ?? '';
  return /^application\/json(?:\s*;|$)/i.test(ct);
}

export function bridgeRecordPath(stateDir?: string): string {
  return path.join(resolveBridgeStateDir(stateDir), 'bridge.json');
}

export function readBridgeRecord(stateDir?: string): BridgeRecord | null {
  const filePath = bridgeRecordPath(stateDir);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as BridgeRecord;
  } catch {
    return null;
  }
}

export function startSimBridgeServer(options: {
  port?: number;
  manager?: SimBridgeManager;
  agentSessionManager?: AgentSessionManager;
  agentSession?: AgentSession;
  stateDir?: string;
  writeRecord?: boolean;
} = {}): SimBridgeServerHandle {
  const manager =
    options.manager ??
    new SimBridgeManager({
      stateDir: options.stateDir,
    });
  const agentSessions = options.agentSessionManager ?? new AgentSessionManager();
  const port = options.port ?? resolveBridgePort();
  let boundPort = port;
  const detoxDriversBySim = new Map<string, DetoxDriver>();
  const unsubSimClosed = manager.onSimClosed((closedIds) => {
    for (const id of closedIds) {
      detoxDriversBySim.delete(id);
    }
  });
  const unsubSimDeviceChanged = manager.onSimDeviceChanged((changedId) => {
    detoxDriversBySim.delete(changedId);
  });
  const attachedSessionDriver = options.agentSession
    ? createDetoxDriverForAgentSession(options.agentSession)
    : null;

  const server = Bun.serve({
    hostname: DEFAULT_BRIDGE_HOST,
    port,
    maxRequestBodySize: MAX_BRIDGE_REQUEST_BODY_BYTES,
    async fetch(req): Promise<Response> {
      const securityError = validateLoopbackRequest(req);
      if (securityError) {
        return Response.json(
          { ok: false, code: 'FORBIDDEN_HOST', error: securityError },
          { status: 403 }
        );
      }

      const url = new URL(req.url);
      const identity = req.headers.get('x-openpeach-identity') ?? undefined;
      const agentHeader = req.headers.get('x-openpeach-agent');
      const isAgent =
        agentHeader === '1' ? true : agentHeader === '0' ? false : undefined;

      try {
        if (req.method === 'GET' && url.pathname === '/health') {
          return Response.json({
            ok: true,
            pid: process.pid,
            host: DEFAULT_BRIDGE_HOST,
            port: boundPort,
            simCount: manager.listSims().length,
            currentSimId: manager.getCurrentSimId(),
          });
        }

        if (req.method === 'GET' && url.pathname === '/sims') {
          return Response.json({ ok: true, result: manager.listSims() });
        }

        if (req.method === 'GET' && url.pathname === '/agent-sessions') {
          return Response.json({ ok: true, result: agentSessions.listSessions() });
        }

        if (req.method === 'POST' && url.pathname === '/agent-sessions') {
          if (!isBridgeJsonContentType(req)) {
            return Response.json(
              { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', error: 'Content-Type must be application/json.' },
              { status: 415 }
            );
          }
          const body = (await req.json()) as {
            projectDir?: string;
            provider?: AgentProviderId;
            simId?: string | null;
          };
          const provider: AgentProviderId =
            body.provider === 'codex' || body.provider === 'gemini' || body.provider === 'custom'
              ? body.provider
              : 'claude';
          const session = agentSessions.getOrCreateSession({
            projectDir: body.projectDir ?? process.cwd(),
            provider,
            simId: body.simId ?? manager.getCurrentSimId(),
          });
          return Response.json({ ok: true, result: session });
        }

        const agentTurnMatch = /^\/agent-sessions\/([^/]+)\/turns$/.exec(url.pathname);
        if (agentTurnMatch && req.method === 'POST') {
          if (!isBridgeJsonContentType(req)) {
            return Response.json(
              { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', error: 'Content-Type must be application/json.' },
              { status: 415 }
            );
          }
          const sessionId = decodeURIComponent(agentTurnMatch[1]!);
          const body = (await req.json()) as {
            prompt?: string;
            attachments?: InspectedNodeContext[];
          };
          if (!body.prompt || typeof body.prompt !== 'string' || !body.prompt.trim()) {
            return Response.json(
              { ok: false, code: 'BAD_REQUEST', error: 'Missing non-empty "prompt".' },
              { status: 400 }
            );
          }
          const wantsStream = (req.headers.get('accept') ?? '').includes('application/x-ndjson');
          if (wantsStream) {
            const encoder = new TextEncoder();
            const stream = new ReadableStream<Uint8Array>({
              async start(controller) {
                try {
                  await agentSessions.runTurn(
                    { sessionId, prompt: body.prompt!, attachments: body.attachments },
                    (evt) => {
                      controller.enqueue(encoder.encode(`${JSON.stringify(evt)}\n`));
                    }
                  );
                } catch (err) {
                  const message = err instanceof Error ? err.message : String(err);
                  controller.enqueue(
                    encoder.encode(
                      `${JSON.stringify({ id: 'evt-err', kind: 'error', message, timestamp: Date.now() })}\n`
                    )
                  );
                } finally {
                  controller.close();
                }
              },
            });
            return new Response(stream, {
              headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
            });
          }
          const result = await agentSessions.runTurn({
            sessionId,
            prompt: body.prompt,
            attachments: body.attachments,
          });
          return Response.json({ ok: true, result });
        }

        const agentApprovalMatch = /^\/agent-sessions\/([^/]+)\/approvals\/([^/]+)$/.exec(
          url.pathname
        );
        if (agentApprovalMatch && req.method === 'POST') {
          if (!isBridgeJsonContentType(req)) {
            return Response.json(
              { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', error: 'Content-Type must be application/json.' },
              { status: 415 }
            );
          }
          const sessionId = decodeURIComponent(agentApprovalMatch[1]!);
          const approvalId = decodeURIComponent(agentApprovalMatch[2]!);
          const body = (await req.json()) as { decision?: ApprovalDecision };
          const decision: ApprovalDecision = body.decision === 'denied' ? 'denied' : 'approved';
          const resolved = agentSessions.resolveApproval(sessionId, approvalId, decision);
          if (!resolved) {
            return Response.json(
              { ok: false, code: 'NOT_FOUND', error: `Pending approval "${approvalId}" not found.` },
              { status: 404 }
            );
          }
          return Response.json({ ok: true, result: { sessionId, approvalId, decision } });
        }

        const simDevtoolMatch = /^\/sims\/([a-f0-9]+|active)\/devtool\/snapshot$/.exec(url.pathname);
        if (simDevtoolMatch && req.method === 'GET') {
          const targetId = simDevtoolMatch[1] === 'active' ? undefined : simDevtoolMatch[1];
          return Response.json({
            ok: true,
            result: {
              logs: manager.getLogs(targetId),
              network: manager.getNetworkRequests(targetId),
              agentMessages: manager.getAgentMessages(targetId),
              sessions: agentSessions.listSessions(),
            },
          });
        }

        const simAgentMatch = /^\/sims\/([a-f0-9]+|active)\/agent\/(messages|reply|info)$/.exec(
          url.pathname
        );
        if (simAgentMatch) {
          const rawSimId = simAgentMatch[1]!;
          const simId = rawSimId === 'active' ? undefined : rawSimId;
          const sub = simAgentMatch[2]!;
          if (sub === 'info' && req.method === 'GET') {
            return Response.json({ ok: true, result: manager.getAgentInfo(simId) });
          }
          if (sub === 'messages' && req.method === 'GET') {
            const pendingOnly = url.searchParams.get('pending') === '1';
            return Response.json({
              ok: true,
              result: manager.getAgentMessages(simId, { pendingOnly }),
            });
          }
          if (sub === 'messages' && req.method === 'POST') {
            if (!isBridgeJsonContentType(req)) {
              return Response.json(
                { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', error: 'Content-Type must be application/json.' },
                { status: 415 }
              );
            }
            const body = (await req.json()) as Record<string, unknown>;
            return Response.json({
              ok: true,
              result: manager.postAgentMessage(simId, body as any),
            });
          }
          if (sub === 'reply' && req.method === 'POST') {
            if (!isBridgeJsonContentType(req)) {
              return Response.json(
                { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', error: 'Content-Type must be application/json.' },
                { status: 415 }
              );
            }
            const body = (await req.json()) as {
              messageId: string;
              text: string;
              metadata?: Record<string, unknown>;
            };
            return Response.json({
              ok: true,
              result: manager.replyToAgentMessage(simId, body.messageId, body.text, {
                author: identity,
                metadata: body.metadata,
              }),
            });
          }
        }

        if (req.method === 'POST' && url.pathname === '/__openpeach__/detox') {
          if (!isBridgeJsonContentType(req)) {
            return Response.json(
              { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', error: 'Content-Type must be application/json.' },
              { status: 415 }
            );
          }
          const body = (await req.json()) as {
            op?: string;
            payload?: Record<string, unknown>;
            simId?: string;
            identity?: string;
          };
          if (!body.op || typeof body.op !== 'string') {
            return Response.json(
              { ok: false, code: 'BAD_REQUEST', error: 'Missing Detox RPC "op".' },
              { status: 400 }
            );
          }
          const effectiveIdentity =
            identity ?? (typeof body.identity === 'string' ? body.identity : undefined);
          const isReadOnlyOp =
            DETOX_READ_ONLY_OPS.has(body.op) ||
            (body.op === 'waitFor.withTimeout' &&
              typeof body.payload?.timeoutMs === 'number' &&
              Number.isFinite(body.payload.timeoutMs) &&
              body.payload.timeoutMs <= 0);
          let activeDriver = attachedSessionDriver;
          if (!activeDriver) {
            const targetSimId = body.simId ?? manager.getCurrentSimId() ?? undefined;
            // Verify target simulator still exists (throws SimNotFoundError -> 404 if closed or missing)
            manager.getSimLoop(targetSimId);
            const resolvedSimId = targetSimId!;
            if (!isReadOnlyOp) {
              manager.assertWriteLease(resolvedSimId, effectiveIdentity);
            }
            let cachedDriver = detoxDriversBySim.get(resolvedSimId) ?? null;
            if (!cachedDriver) {
              cachedDriver = createDetoxDriverForManagedSim(
                manager,
                resolvedSimId,
                () => detoxIdentityStore.getStore()
              );
              detoxDriversBySim.set(resolvedSimId, cachedDriver);
            }
            activeDriver = cachedDriver;
          }
          const op = body.op;
          const result = await detoxIdentityStore.run(effectiveIdentity, () =>
            dispatchDetoxRpc(activeDriver, op, body.payload ?? {})
          );
          if (options.agentSession) {
            await options.agentSession.flushAsync?.();
          }
          return Response.json({ ok: true, result });
        }

        if (req.method === 'POST' && url.pathname === '/rpc') {
          if (!isBridgeJsonContentType(req)) {
            return Response.json(
              { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', error: 'Content-Type must be application/json.' },
              { status: 415 }
            );
          }
          const payload = (await req.json()) as {
            method?: string;
            params?: Record<string, unknown>;
            identity?: string;
            isAgent?: boolean;
          };
          if (!payload.method || typeof payload.method !== 'string') {
            return Response.json(
              { ok: false, code: 'BAD_REQUEST', error: 'Missing RPC "method".' },
              { status: 400 }
            );
          }
          const result = await manager.dispatchRpc(payload.method, payload.params ?? {}, {
            identity: identity ?? payload.identity,
            isAgent: isAgent ?? payload.isAgent,
          });
          return Response.json({ ok: true, result });
        }

        return Response.json(
          { ok: false, code: 'NOT_FOUND', error: `Route ${req.method} ${url.pathname} not found.` },
          { status: 404 }
        );
      } catch (err) {
        if (err instanceof SimLeaseError) {
          return Response.json(
            {
              ok: false,
              code: err.code,
              error: err.message,
              simId: err.simId,
              owner: err.owner,
              expiresAt: err.expiresAt,
            },
            { status: err.status }
          );
        }
        if (err instanceof SimNotFoundError) {
          return Response.json(
            { ok: false, code: err.code, error: err.message, simId: err.simId },
            { status: err.status }
          );
        }
        const message = err instanceof Error ? err.message : String(err);
        return Response.json(
          { ok: false, code: 'BRIDGE_ERROR', error: message },
          { status: 400 }
        );
      }
    },
  });

  const actualPort = server.port ?? port;
  boundPort = actualPort;
  const baseUrl = `http://${DEFAULT_BRIDGE_HOST}:${actualPort}`;
  const recPath = bridgeRecordPath(manager.stateDir);
  const shouldWriteRecord = options.writeRecord !== false;
  if (shouldWriteRecord) {
    fs.mkdirSync(path.dirname(recPath), { recursive: true });
    fs.writeFileSync(
      recPath,
      JSON.stringify(
        {
          pid: process.pid,
          host: DEFAULT_BRIDGE_HOST,
          port: actualPort,
          url: baseUrl,
          startedAt: Date.now(),
        } satisfies BridgeRecord,
        null,
        2
      )
    );
  }

  return {
    host: DEFAULT_BRIDGE_HOST,
    port: actualPort,
    url: baseUrl,
    manager,
    stop() {
      unsubSimClosed();
      unsubSimDeviceChanged();
      detoxDriversBySim.clear();
      server.stop(true);
      if (shouldWriteRecord) {
        try {
          const existing = readBridgeRecord(manager.stateDir);
          if (existing && existing.port === actualPort && existing.pid === process.pid) {
            fs.rmSync(recPath, { force: true });
          }
        } catch {
          // Best-effort cleanup
        }
      }
    },
  };
}

// ============================================================================
// Typed HTTP Bridge Client
// ============================================================================

export class SimBridgeClient {
  readonly baseUrl: string;
  readonly identity: string;
  readonly isAgent: boolean;

  constructor(options: {
    baseUrl?: string;
    port?: number;
    identity?: string;
    isAgent?: boolean;
    env?: Record<string, string | undefined>;
  } = {}) {
    const env = options.env ?? process.env;
    const port = options.port ?? resolveBridgePort(env);
    this.baseUrl = (options.baseUrl ?? `http://${DEFAULT_BRIDGE_HOST}:${port}`).replace(/\/+$/, '');
    this.identity = resolveCallerIdentity(options.identity, env);
    this.isAgent = options.isAgent ?? detectAgentEnvironment(env).isAgent;
  }

  async health(): Promise<{
    ok: boolean;
    pid: number;
    host: string;
    port: number;
    simCount: number;
    currentSimId: string | null;
  }> {
    const res = await fetch(`${this.baseUrl}/health`);
    if (!res.ok) {
      throw new Error(`Bridge health check failed (${res.status})`);
    }
    return (await res.json()) as any;
  }

  async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    overrides: { identity?: string; isAgent?: boolean } = {}
  ): Promise<T> {
    const effectiveIdentity = overrides.identity ?? this.identity;
    const effectiveAgent = overrides.isAgent ?? this.isAgent;
    const res = await fetch(`${this.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-openpeach-identity': effectiveIdentity,
        'x-openpeach-agent': effectiveAgent ? '1' : '0',
      },
      body: JSON.stringify({
        method,
        params,
        identity: effectiveIdentity,
        isAgent: effectiveAgent,
      }),
    });
    const body = (await res.json()) as {
      ok: boolean;
      result?: T;
      code?: string;
      error?: string;
      simId?: string;
      owner?: string;
      expiresAt?: number;
    };
    if (!res.ok || !body.ok) {
      if (body.code === 'LEASE_CONFLICT' && body.simId && body.owner) {
        throw new SimLeaseError(body.simId, body.owner, body.expiresAt ?? Date.now());
      }
      if (body.code === 'SIM_NOT_FOUND' && body.simId) {
        throw new SimNotFoundError(body.simId);
      }
      throw new Error(body.error ?? `Bridge RPC "${method}" failed (${res.status}).`);
    }
    return body.result as T;
  }
}

export async function connectRunningBridge(
  stateDir?: string,
  options: { identity?: string; isAgent?: boolean } = {}
): Promise<SimBridgeClient | null> {
  const record = readBridgeRecord(stateDir);
  if (!record) return null;
  const client = new SimBridgeClient({
    baseUrl: record.url,
    identity: options.identity,
    isAgent: options.isAgent,
  });
  try {
    const h = await client.health();
    return h.ok ? client : null;
  } catch {
    return null;
  }
}
