/**
 * @openpeach/cli — Agent Control & Observability Verbs
 *
 * Full CLI command dispatchers backed by `SimBridgeManager` or `SimBridgeClient`:
 *   - Multi-sim lifecycle: `open`, `list`, `use`, `claim`, `close`, `reset`, `state`
 *   - Scene inspection & targeting: `describe`, `find`, `get`, `wait`, `assert`
 *   - Semantic actions & batching: `do` (22 verbs + `--then` inline chaining)
 *   - Observability: `what-happened`, `timeline`, `logs`, `network`, `perf`, `debug`
 *   - Device & storage controls: `permissions`, `location`, `push`, `defaults`, `camera`,
 *     `storage`, `device`, `settings`, `shell`, `mode`
 *   - Studio/Canvas agent inbox: `agent` (`listen`, `info`, `reply`, `messages`, `post`)
 */

import path from 'node:path';
import type { AccessibilityNode, LayoutNode } from '../../../core/src/index.ts';
import {
  DEVICE_POSTURES,
  PERMISSION_KINDS,
  PERMISSION_STATUSES,
  SimBridgeClient,
  SimBridgeManager,
  SimLeaseError,
  SimNotFoundError,
  TIMELINE_EVENT_KINDS,
  connectRunningBridge,
  detectAgentEnvironment,
  parseDurationMs,
  redactString,
  redactValue,
  resolveCallerIdentity,
  type DefaultsValueType,
  type DevicePosture,
  type LogLevel,
  type PermissionAccuracy,
  type PermissionKind,
  type PermissionStatus,
  type SimSummary,
  type TimelineEvent,
  type TimelineEventKind,
  type WhatHappenedResult,
} from '../sim-bridge.ts';

// ============================================================================
// Context & Shared Bridge Transport
// ============================================================================

export interface SimCommandContext {
  manager?: SimBridgeManager;
  client?: SimBridgeClient;
  stateDir?: string;
  identity?: string;
  isAgent?: boolean;
  env?: Record<string, string | undefined>;
  autoOpenDefault?: boolean;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

interface ResolvedTransport {
  identity: string;
  isAgent: boolean;
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

let fallbackManager: SimBridgeManager | null = null;

async function resolveTransport(
  ctx: SimCommandContext = {},
  ensureOpenSim = true
): Promise<ResolvedTransport> {
  const env = ctx.env ?? process.env;
  const identity = resolveCallerIdentity(ctx.identity, env);
  const isAgent = ctx.isAgent ?? detectAgentEnvironment(env).isAgent;
  const stdout = ctx.stdout ?? ((line: string) => console.log(line));
  const stderr = ctx.stderr ?? ((line: string) => console.error(line));

  if (ctx.client) {
    const client = ctx.client;
    return {
      identity,
      isAgent,
      stdout,
      stderr,
      call: <T = unknown>(method: string, params: Record<string, unknown> = {}) =>
        client.call<T>(method, params, { identity, isAgent }),
    };
  }

  let manager = ctx.manager;
  if (!manager) {
    const remote = await connectRunningBridge(ctx.stateDir, { identity, isAgent });
    if (remote) {
      return {
        identity,
        isAgent,
        stdout,
        stderr,
        call: <T = unknown>(method: string, params: Record<string, unknown> = {}) =>
          remote.call<T>(method, params, { identity, isAgent }),
      };
    }
    if (!fallbackManager || (ctx.stateDir && fallbackManager.stateDir !== path.resolve(ctx.stateDir))) {
      fallbackManager = new SimBridgeManager({ stateDir: ctx.stateDir, env });
    }
    manager = fallbackManager;
  }

  if (ensureOpenSim && ctx.autoOpenDefault !== false && manager.listSims().length === 0) {
    await manager.openSim({ target: 'demo', device: 'iphone-17-pro', identity });
  }

  const activeManager = manager;
  return {
    identity,
    isAgent,
    stdout,
    stderr,
    call: <T = unknown>(method: string, params: Record<string, unknown> = {}) =>
      activeManager.dispatchRpc(method, params, { identity, isAgent }) as Promise<T>,
  };
}

// ============================================================================
// Flag Parsing & Glob Helpers
// ============================================================================

function getFlag(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === flag && i + 1 < args.length) return args[i + 1];
    if (a.startsWith(`${flag}=`)) return a.slice(flag.length + 1);
  }
  return undefined;
}

function hasFlag(args: string[], ...flags: string[]): boolean {
  return flags.some((f) => args.includes(f));
}

function getPositionals(args: string[], valueFlags: Set<string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (valueFlags.has(a)) {
      i += 1;
      continue;
    }
    if (a.startsWith('--')) continue;
    if (a === '-h' || a === '-v') continue;
    out.push(a);
  }
  return out;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regexStr = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${regexStr}$`, 'i');
}

function matchGlobOrRegex(value: string, pattern: string): boolean {
  if (pattern.startsWith('/') && pattern.lastIndexOf('/') > 0) {
    const lastSlash = pattern.lastIndexOf('/');
    const body = pattern.slice(1, lastSlash);
    const flags = pattern.slice(lastSlash + 1) || 'i';
    return new RegExp(body, flags).test(value);
  }
  if (pattern.includes('*') || pattern.includes('?')) {
    return globToRegExp(pattern).test(value);
  }
  return value.toLowerCase().includes(pattern.toLowerCase());
}

function parseBoolArg(raw: string | undefined, fallback = true): boolean {
  if (raw === undefined) return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'on' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'off' || v === 'no') return false;
  return fallback;
}

function parseValueLiteral(raw: string): unknown {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw === 'null') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  if ((raw.startsWith('{') && raw.endsWith('}')) || (raw.startsWith('[') && raw.endsWith(']'))) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

function getByDotPath(obj: unknown, dotPath: string): { found: boolean; value: unknown } {
  const parts = dotPath.split('.').filter(Boolean);
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      return { found: false, value: undefined };
    }
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) {
        return { found: false, value: undefined };
      }
      cur = cur[idx];
    } else {
      const rec = cur as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(rec, part)) {
        return { found: false, value: undefined };
      }
      cur = rec[part];
    }
  }
  return { found: true, value: cur };
}

// ============================================================================
// Tree Querying Helpers (`describe`, `find`, `get`)
// ============================================================================

export interface DescribeOptions {
  filter?: string;
  verbose?: boolean;
  compact?: boolean;
  noXy?: boolean;
  only?: string;
  subtree?: string;
  testidLike?: string;
  redact?: boolean;
}

export interface FlatTreeNode {
  path: string;
  depth: number;
  type: string;
  role: string;
  testID: string | null;
  label: string | null;
  value?: string;
  interactive: boolean;
  focused: boolean;
  visible: boolean;
  bounds: { x: number; y: number; width: number; height: number };
}

export function findA11ySubtree(
  node: AccessibilityNode | null,
  testId: string
): AccessibilityNode | null {
  if (!node) return null;
  if (node.testID === testId) return node;
  for (const ch of node.children) {
    const found = findA11ySubtree(ch, testId);
    if (found) return found;
  }
  return null;
}

export function flattenA11yNodes(
  node: AccessibilityNode | null,
  depth = 0,
  nodePath = '0',
  out: FlatTreeNode[] = []
): FlatTreeNode[] {
  if (!node) return out;
  out.push({
    path: nodePath,
    depth,
    type: node.type,
    role: node.role,
    testID: node.testID,
    label: node.label,
    ...(node.value !== undefined ? { value: node.value } : {}),
    interactive: Boolean(node.interactive),
    focused: Boolean(node.focused),
    visible: node.bounds.width > 0 && node.bounds.height > 0,
    bounds: { ...node.bounds },
  });
  for (let i = 0; i < node.children.length; i++) {
    flattenA11yNodes(node.children[i]!, depth + 1, `${nodePath}.${i}`, out);
  }
  return out;
}

function matchesDescribeNode(node: FlatTreeNode, opts: DescribeOptions): boolean {
  if (opts.filter) {
    const q = opts.filter.toLowerCase();
    const hay = `${node.type} ${node.role} ${node.testID ?? ''} ${node.label ?? ''} ${node.value ?? ''}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  if (opts.only) {
    const fields = [node.testID ?? '', node.label ?? '', node.role, node.type];
    if (!fields.some((f) => f.length > 0 && matchGlobOrRegex(f, opts.only!))) {
      return false;
    }
  }
  if (opts.testidLike) {
    if (!node.testID || !matchGlobOrRegex(node.testID, opts.testidLike)) {
      return false;
    }
  }
  return true;
}

export function formatDescribedNodes(
  sim: SimSummary,
  nodes: FlatTreeNode[],
  opts: DescribeOptions
): string {
  const lines: string[] = [];
  if (!opts.compact) {
    lines.push(
      `Sim ${sim.id}: ${sim.appName} (${sim.deviceId}, ${sim.viewport.width}x${sim.viewport.height}@${sim.viewport.scale}x) frame=#${sim.frameNumber} hash=${sim.sceneHash}`
    );
  }
  if (nodes.length === 0) {
    lines.push('(no matching nodes)');
    return lines.join('\n');
  }
  for (const n of nodes) {
    const indent = opts.compact ? '' : '  '.repeat(n.depth);
    const parts: string[] = [opts.verbose ? `${n.type}/${n.role}` : n.role || n.type];
    if (n.testID) parts.push(`#${n.testID}`);
    if (n.label) parts.push(`"${opts.redact ? redactString(n.label) : n.label}"`);
    if (n.value !== undefined) parts.push(`value="${opts.redact ? redactString(n.value) : n.value}"`);
    if (!opts.noXy) {
      parts.push(`(${n.bounds.x},${n.bounds.y} ${n.bounds.width}x${n.bounds.height})`);
    }
    if (n.interactive) parts.push('[interactive]');
    if (n.focused) parts.push('[focused]');
    if (opts.verbose) {
      parts.push(`path=${n.path}`);
      parts.push(`visible=${n.visible}`);
    }
    lines.push(`${indent}- ${parts.join(' ')}`);
  }
  return lines.join('\n');
}

export interface FindQueryOptions {
  text?: string;
  testid?: string;
  role?: string;
  type?: string;
  pressable?: boolean;
  visible?: boolean;
  interactiveTargets?: boolean;
  verbose?: boolean;
  redact?: boolean;
}

export interface FindMatchEntry extends FlatTreeNode {
  suggestedCommand?: string;
}

export function queryFindMatches(
  a11y: AccessibilityNode | null,
  opts: FindQueryOptions
): FindMatchEntry[] {
  const flat = flattenA11yNodes(a11y);
  const matches: FindMatchEntry[] = [];

  for (const n of flat) {
    if (opts.interactiveTargets) {
      const isScrollable = n.type === 'ScrollView' || n.role === 'scrollview';
      if (!n.interactive && !isScrollable) continue;
    }
    if (opts.pressable && !n.interactive) continue;
    if (opts.visible && !n.visible) continue;
    if (opts.role && n.role.toLowerCase() !== opts.role.toLowerCase()) continue;
    if (opts.type && n.type.toLowerCase() !== opts.type.toLowerCase()) continue;
    if (opts.testid) {
      if (!n.testID || !matchGlobOrRegex(n.testID, opts.testid)) continue;
    }
    if (opts.text) {
      const needle = opts.text.toLowerCase();
      const hay = `${n.label ?? ''} ${n.value ?? ''} ${n.testID ?? ''}`.toLowerCase();
      if (!hay.includes(needle)) continue;
    }

    const entry: FindMatchEntry = opts.redact
      ? {
          ...n,
          label: n.label ? redactString(n.label) : null,
          ...(n.value !== undefined ? { value: redactString(n.value) } : {}),
        }
      : { ...n };

    if (opts.interactiveTargets || n.interactive || n.type === 'ScrollView') {
      const targetArg = n.testID
        ? n.testID
        : n.label
          ? JSON.stringify(n.label)
          : `${Math.round(n.bounds.x + n.bounds.width / 2)},${Math.round(n.bounds.y + n.bounds.height / 2)}`;
      if (n.type === 'TextInput' || n.role === 'textbox') {
        entry.suggestedCommand = `openpeach do type-into ${targetArg} "<text>"`;
      } else if (n.type === 'ScrollView' || n.role === 'scrollview') {
        entry.suggestedCommand = `openpeach do scroll ${targetArg} 240`;
      } else if (n.testID) {
        entry.suggestedCommand = `openpeach do tap ${n.testID}`;
      } else if (n.label) {
        entry.suggestedCommand = `openpeach do tap-text ${JSON.stringify(n.label)}`;
      } else {
        entry.suggestedCommand = `openpeach do tap ${targetArg}`;
      }
    }

    matches.push(entry);
  }
  return matches;
}

// ============================================================================
// Command Implementations
// ============================================================================

export async function runDescribeSimCommand(
  args: string[],
  ctx: SimCommandContext = {}
): Promise<number> {
  const stdout = ctx.stdout ?? ((line: string) => console.log(line));
  const stderr = ctx.stderr ?? ((line: string) => console.error(line));
  const asJson = hasFlag(args, '--json');
  try {
    const transport = await resolveTransport(ctx);
    const simId = getFlag(args, '--sim');
    const valueFlags = new Set(['--sim', '--only', '--subtree', '--testid-like']);
    const positionals = getPositionals(args, valueFlags);

    const opts: DescribeOptions = {
      filter: positionals[0],
      verbose: hasFlag(args, '--verbose', '-v'),
      compact: hasFlag(args, '--compact'),
      noXy: hasFlag(args, '--no-xy'),
      only: getFlag(args, '--only'),
      subtree: getFlag(args, '--subtree'),
      testidLike: getFlag(args, '--testid-like'),
      redact: hasFlag(args, '--redact'),
    };

    const artifacts = await transport.call<{
      sim: SimSummary;
      a11y: AccessibilityNode | null;
    }>('scene', { simId });

    let root = artifacts.a11y;
    if (opts.subtree) {
      root = findA11ySubtree(root, opts.subtree);
      if (!root) {
        transport.stderr(`Subtree root with testID="${opts.subtree}" not found.`);
        return 1;
      }
    }

    const allNodes = flattenA11yNodes(root);
    const filtered = allNodes.filter((n) => matchesDescribeNode(n, opts));
    const finalNodes = opts.redact
      ? filtered.map((n) => ({
          ...n,
          label: n.label ? redactString(n.label) : null,
          ...(n.value !== undefined ? { value: redactString(n.value) } : {}),
        }))
      : filtered;

    if (asJson) {
      transport.stdout(
        JSON.stringify(
          {
            sim: artifacts.sim,
            count: finalNodes.length,
            nodes: finalNodes,
          },
          null,
          2
        )
      );
    } else {
      transport.stdout(formatDescribedNodes(artifacts.sim, finalNodes, opts));
    }
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (asJson) {
      stdout(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      stderr(`Error: ${message}`);
    }
    return err instanceof SyntaxError ? 2 : 1;
  }
}

export async function runFindCommand(
  args: string[],
  ctx: SimCommandContext = {}
): Promise<number> {
  const stdout = ctx.stdout ?? ((line: string) => console.log(line));
  const stderr = ctx.stderr ?? ((line: string) => console.error(line));
  const asJson = hasFlag(args, '--json');
  try {
    const transport = await resolveTransport(ctx);
    const simId = getFlag(args, '--sim');
    const valueFlags = new Set(['--sim', '--testid', '--role', '--type']);
    const positionals = getPositionals(args, valueFlags);

    const opts: FindQueryOptions = {
      text: positionals[0],
      testid: getFlag(args, '--testid'),
      role: getFlag(args, '--role'),
      type: getFlag(args, '--type'),
      pressable: hasFlag(args, '--pressable'),
      visible: hasFlag(args, '--visible'),
      interactiveTargets: hasFlag(args, '--interactive-targets', '--actions'),
      verbose: hasFlag(args, '--verbose', '-v'),
      redact: hasFlag(args, '--redact'),
    };

    const artifacts = await transport.call<{
      sim: SimSummary;
      a11y: AccessibilityNode | null;
    }>('scene', { simId });

    const matches = queryFindMatches(artifacts.a11y, opts);
    if (asJson) {
      transport.stdout(JSON.stringify({ simId: artifacts.sim.id, count: matches.length, matches }, null, 2));
      return 0;
    }

    if (matches.length === 0) {
      transport.stdout('(no matches)');
      return 0;
    }

    if (opts.interactiveTargets) {
      const lines = matches.map((m) => {
        const label = m.label ? ` # "${m.label}"` : '';
        return `${m.suggestedCommand ?? `openpeach do tap ${m.testID ?? `${m.bounds.x},${m.bounds.y}`}`}${label}`;
      });
      transport.stdout(lines.join('\n'));
      return 0;
    }

    const lines = matches.map((m) => {
      const parts = [opts.verbose ? `${m.type}/${m.role}` : m.role];
      if (m.testID) parts.push(`#${m.testID}`);
      if (m.label) parts.push(`"${m.label}"`);
      if (m.value !== undefined) parts.push(`value="${m.value}"`);
      parts.push(`(${m.bounds.x},${m.bounds.y} ${m.bounds.width}x${m.bounds.height})`);
      if (opts.verbose && m.suggestedCommand) parts.push(`-> ${m.suggestedCommand}`);
      return parts.join(' ');
    });
    transport.stdout(lines.join('\n'));
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (asJson) {
      stdout(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      stderr(`Error: ${message}`);
    }
    return err instanceof SyntaxError ? 2 : 1;
  }
}

// ============================================================================
// `get` Command
// ============================================================================

const VALID_GET_TARGETS = new Set([
  'tree',
  'a11y',
  'layout',
  'node',
  'count',
  'diagnosis',
  'errors',
  'warnings',
  'requests',
  'state',
  'animations',
  'globals',
  'keyboard',
  'screens',
  'url',
]);

async function evaluateGet(
  transport: ResolvedTransport,
  sub: string,
  rest: string[],
  simId: string | undefined,
  redact: boolean
): Promise<unknown> {
  if (!VALID_GET_TARGETS.has(sub)) {
    throw new Error(
      `Unknown get target "${sub}". Expected one of: ${Array.from(VALID_GET_TARGETS).join(', ')}`
    );
  }
  const maybeRedact = <T>(v: T): T => (redact ? redactValue(v) : v);

  switch (sub) {
    case 'tree':
    case 'layout': {
      const a = await transport.call<{ scene: LayoutNode | null }>('scene', { simId });
      return maybeRedact(a.scene);
    }
    case 'a11y': {
      const a = await transport.call<{ a11y: AccessibilityNode | null }>('scene', { simId });
      return maybeRedact(a.a11y);
    }
    case 'node': {
      const targetId = rest[0];
      if (!targetId) throw new Error('Usage: openpeach get node <testID>');
      const a = await transport.call<{ a11y: AccessibilityNode | null }>('scene', { simId });
      const found = findA11ySubtree(a.a11y, targetId);
      return maybeRedact(found);
    }
    case 'count': {
      const a = await transport.call<{ a11y: AccessibilityNode | null }>('scene', { simId });
      const filter = rest[0];
      const matches = queryFindMatches(a.a11y, filter ? { text: filter } : {});
      return matches.length;
    }
    case 'errors': {
      const logs = await transport.call<unknown[]>('logs.list', {
        simId,
        level: 'error',
        redact,
      });
      return logs;
    }
    case 'warnings': {
      const logs = await transport.call<unknown[]>('logs.list', {
        simId,
        level: 'warn',
        redact,
      });
      return logs;
    }
    case 'requests': {
      return await transport.call<unknown[]>('network.list', { simId, redact });
    }
    case 'state': {
      return await transport.call<Record<string, unknown>>('state', { simId, redact });
    }
    case 'animations': {
      const a = await transport.call<{ animations: unknown }>('scene', { simId });
      return a.animations;
    }
    case 'globals': {
      const a = await transport.call<{ globals: unknown }>('scene', { simId });
      return maybeRedact(a.globals);
    }
    case 'keyboard': {
      const a = await transport.call<{ keyboard: unknown }>('scene', { simId });
      return a.keyboard;
    }
    case 'screens': {
      const a = await transport.call<{ screens: string[] }>('scene', { simId });
      return maybeRedact(a.screens);
    }
    case 'url': {
      const a = await transport.call<{ url: string }>('scene', { simId });
      return redact ? redactString(a.url) : a.url;
    }
    case 'diagnosis': {
      const [state, errors, warnings, failedReqs] = await Promise.all([
        transport.call<Record<string, unknown>>('state', { simId, redact }),
        transport.call<unknown[]>('logs.list', { simId, level: 'error', redact }),
        transport.call<unknown[]>('logs.list', { simId, level: 'warn', redact }),
        transport.call<unknown[]>('network.list', { simId, failed: true, redact }),
      ]);
      const healthy = errors.length === 0 && failedReqs.length === 0;
      return {
        healthy,
        errorCount: errors.length,
        warningCount: warnings.length,
        failedRequestCount: failedReqs.length,
        sim: state.sim,
        errors,
        failedRequests: failedReqs,
      };
    }
    default:
      throw new Error(`Unsupported get target: ${sub}`);
  }
}

export async function runGetCommand(
  args: string[],
  ctx: SimCommandContext = {}
): Promise<number> {
  const transport = await resolveTransport(ctx);
  const simId = getFlag(args, '--sim');
  const redact = hasFlag(args, '--redact');
  const asJson = hasFlag(args, '--json');
  const positionals = getPositionals(args, new Set(['--sim']));
  const sub = positionals[0]?.toLowerCase();
  if (!sub) {
    transport.stderr(`Usage: openpeach get <${Array.from(VALID_GET_TARGETS).join('|')}> [arg] [--redact] [--json]`);
    return 2;
  }
  try {
    const val = await evaluateGet(transport, sub, positionals.slice(1), simId, redact);
    if (asJson || typeof val === 'object') {
      transport.stdout(JSON.stringify(val, null, 2));
    } else {
      transport.stdout(String(val));
    }
    return 0;
  } catch (err) {
    transport.stderr(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

// ============================================================================
// `wait` Command
// ============================================================================

export async function runWaitCommand(
  args: string[],
  ctx: SimCommandContext = {}
): Promise<number> {
  const stdout = ctx.stdout ?? ((line: string) => console.log(line));
  const stderr = ctx.stderr ?? ((line: string) => console.error(line));
  const asJson = hasFlag(args, '--json');
  const simId = getFlag(args, '--sim');
  const maxMsRaw = getFlag(args, '--max-ms');
  let maxMs = 3000;
  if (maxMsRaw !== undefined) {
    try {
      maxMs = parseDurationMs(maxMsRaw);
    } catch (err) {
      stderr(err instanceof Error ? err.message : String(err));
      return 2;
    }
  }
  const gone = hasFlag(args, '--gone');
  const positionals = getPositionals(args, new Set(['--sim', '--max-ms']));
  const mode = positionals[0]?.toLowerCase();

  if (!mode || !['ready', 'idle', 'selector', 'event'].includes(mode)) {
    stderr('Usage: openpeach wait <ready|idle|selector <id-or-text> [--gone]|event <kind>> [--max-ms <ms>]');
    return 2;
  }

  if (mode === 'selector' && !positionals[1]) {
    stderr('Usage: openpeach wait selector <id-or-text> [--gone] [--max-ms <ms>]');
    return 2;
  }

  if (mode === 'event') {
    const kind = positionals[1]?.toLowerCase() as TimelineEventKind | undefined;
    if (!kind || !(TIMELINE_EVENT_KINDS as readonly string[]).includes(kind)) {
      stderr(
        `Invalid event kind "${positionals[1] ?? ''}". Valid kinds: ${TIMELINE_EVENT_KINDS.join(', ')}`
      );
      return 2;
    }
  }

  try {
    const transport = await resolveTransport(ctx);
    const startWall = performance.now();

    if (mode === 'ready') {
      let attempts = 0;
      while (performance.now() - startWall <= maxMs) {
        attempts += 1;
        const a = await transport.call<{ sim: SimSummary; a11y: AccessibilityNode | null }>('scene', { simId });
        if (a.a11y && a.sim.frameNumber >= 1) {
          const res = { ok: true, mode, simId: a.sim.id, frameNumber: a.sim.frameNumber, attempts };
          transport.stdout(asJson ? JSON.stringify(res, null, 2) : `READY sim=${a.sim.id} frame=#${a.sim.frameNumber}`);
          return 0;
        }
        if (attempts >= 30 || performance.now() - startWall >= maxMs) break;
        await transport.call('state', { simId });
      }
      const fail = { ok: false, mode, error: `Timed out waiting for ready within ${maxMs}ms` };
      transport.stdout(asJson ? JSON.stringify(fail, null, 2) : fail.error);
      return 1;
    }

    if (mode === 'idle') {
      const settle = await transport.call<{
        settled: boolean;
        framesStepped: number;
        elapsedMs: number;
        sceneHash: string;
        warnings: string[];
      }>('settle', { simId, wait: true, budgetMs: maxMs });
      if (asJson) {
        transport.stdout(JSON.stringify({ ok: settle.settled, mode, ...settle }, null, 2));
      } else {
        transport.stdout(
          settle.settled
            ? `IDLE hash=${settle.sceneHash} (${settle.framesStepped} frames)`
            : `NOT IDLE: ${settle.warnings.join('; ')}`
        );
      }
      return settle.settled ? 0 : 1;
    }

    if (mode === 'selector') {
      const target = positionals[1]!;
      const maxAttempts = Math.max(2, Math.min(60, Math.ceil(maxMs / 16)));
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const a = await transport.call<{ a11y: AccessibilityNode | null }>('scene', { simId });
        const byId = findA11ySubtree(a.a11y, target);
        const byText = queryFindMatches(a.a11y, { text: target });
        const present = Boolean(byId || byText.length > 0);
        const satisfied = gone ? !present : present;
        if (satisfied) {
          const res = { ok: true, mode, target, gone, present, attempts: attempt };
          transport.stdout(
            asJson ? JSON.stringify(res, null, 2) : `WAIT selector "${target}" ${gone ? 'gone' : 'present'} (ok)`
          );
          return 0;
        }
        if (performance.now() - startWall >= maxMs) break;
        await transport.call('settle', { simId, wait: true, budgetMs: Math.min(100, maxMs) });
      }
      const fail = {
        ok: false,
        mode,
        target,
        gone,
        error: `Timed out waiting for selector "${target}" to be ${gone ? 'gone' : 'present'} within ${maxMs}ms`,
      };
      transport.stdout(asJson ? JSON.stringify(fail, null, 2) : fail.error);
      return 1;
    }

    // mode === 'event'
    const kind = positionals[1]!.toLowerCase() as TimelineEventKind;
    const status = await transport.call<{ lastSeq: number }>('timeline.status', { simId });
    const baselineSeq = status.lastSeq;
    const maxAttempts = Math.max(2, Math.min(40, Math.ceil(maxMs / 25)));
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const wh = await transport.call<WhatHappenedResult>('what-happened', {
        simId,
        all: true,
        kinds: [kind],
        noisy: true,
        noAdvance: true,
      });
      const fresh = wh.events.filter((e) => e.seq > baselineSeq);
      if (fresh.length > 0) {
        const latest = fresh[fresh.length - 1]!;
        const res = { ok: true, mode, kind, event: latest, attempts: attempt };
        transport.stdout(
          asJson ? JSON.stringify(res, null, 2) : `WAIT event ${kind} matched #${latest.seq}: ${latest.summary}`
        );
        return 0;
      }
      if (performance.now() - startWall >= maxMs) break;
      await transport.call('settle', { simId, wait: true, budgetMs: Math.min(50, maxMs) });
    }
    const fail = { ok: false, mode, kind, error: `No "${kind}" event observed within ${maxMs}ms` };
    transport.stdout(asJson ? JSON.stringify(fail, null, 2) : fail.error);
    return 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (asJson) {
      stdout(JSON.stringify({ ok: false, mode, error: message }, null, 2));
    } else {
      stderr(`Error: ${message}`);
    }
    return 1;
  }
}

// ============================================================================
// `assert` Command (Bisect-friendly exit codes: 0 pass, 1 fail, 2 misuse, 125 skip)
// ============================================================================

const ASSERT_VALUE_FLAGS = new Set([
  '--sim',
  '--count',
  '--count-at-least',
  '--count-at-most',
  '--contains',
  '--not-contains',
  '--matches',
  '--not-matches',
  '--equals',
  '--has-path',
  '--path-equals',
  '--within',
]);

const ASSERT_BOOL_FLAGS = new Set([
  '--exists',
  '--empty',
  '--negate',
  '--quiet',
  '--json',
  '--redact',
]);

const ASSERT_SUPPORTED_VERBS = new Set([
  'find',
  'describe',
  'get',
  'logs',
  'network',
  'what-happened',
  'state',
  'permissions',
  'defaults',
  'location',
  'storage',
]);

export async function runAssertCommand(
  args: string[],
  ctx: SimCommandContext = {}
): Promise<number> {
  const stdout = ctx.stdout ?? ((line: string) => console.log(line));
  const stderr = ctx.stderr ?? ((line: string) => console.error(line));

  if (args.length === 0) {
    stderr(
      'Usage: openpeach assert [!] <verb> <args...> [--exists|--empty|--count N|--count-at-least N|--count-at-most N|--contains S|--not-contains S|--matches RE|--not-matches RE|--equals V|--has-path P|--path-equals P=V] [--within ms] [--negate] [--quiet]'
    );
    return 2;
  }

  let negate = false;
  let quiet = false;
  let asJson = false;
  let redact = false;
  let simId: string | undefined;
  let countEq: number | undefined;
  let countMin: number | undefined;
  let countMax: number | undefined;
  let wantExists = false;
  let wantEmpty = false;
  let containsStr: string | undefined;
  let notContainsStr: string | undefined;
  let matchesRe: RegExp | undefined;
  let notMatchesRe: RegExp | undefined;
  let equalsVal: string | undefined;
  let hasPath: string | undefined;
  let pathEqualsRaw: string | undefined;
  let withinMs = 0;

  const verbAndArgs: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (verbAndArgs.length === 0 && token === '!') {
      negate = true;
      continue;
    }
    if (ASSERT_BOOL_FLAGS.has(token)) {
      if (token === '--negate') negate = true;
      else if (token === '--quiet') quiet = true;
      else if (token === '--json') asJson = true;
      else if (token === '--redact') redact = true;
      else if (token === '--exists') wantExists = true;
      else if (token === '--empty') wantEmpty = true;
      continue;
    }

    let matchedValueFlag: string | null = null;
    let flagValue: string | undefined;
    for (const vf of ASSERT_VALUE_FLAGS) {
      if (token === vf) {
        if (i + 1 >= args.length) {
          stderr(`Missing value for ${vf}`);
          return 2;
        }
        matchedValueFlag = vf;
        flagValue = args[++i]!;
        break;
      }
      if (token.startsWith(`${vf}=`)) {
        matchedValueFlag = vf;
        flagValue = token.slice(vf.length + 1);
        break;
      }
    }

    if (matchedValueFlag) {
      try {
        switch (matchedValueFlag) {
          case '--sim':
            simId = flagValue;
            break;
          case '--count': {
            const n = Number(flagValue);
            if (!Number.isInteger(n) || n < 0) throw new Error(`Invalid --count "${flagValue}"`);
            countEq = n;
            break;
          }
          case '--count-at-least': {
            const n = Number(flagValue);
            if (!Number.isInteger(n) || n < 0) throw new Error(`Invalid --count-at-least "${flagValue}"`);
            countMin = n;
            break;
          }
          case '--count-at-most': {
            const n = Number(flagValue);
            if (!Number.isInteger(n) || n < 0) throw new Error(`Invalid --count-at-most "${flagValue}"`);
            countMax = n;
            break;
          }
          case '--contains':
            containsStr = flagValue;
            break;
          case '--not-contains':
            notContainsStr = flagValue;
            break;
          case '--matches':
            matchesRe = new RegExp(flagValue!);
            break;
          case '--not-matches':
            notMatchesRe = new RegExp(flagValue!);
            break;
          case '--equals':
            equalsVal = flagValue;
            break;
          case '--has-path':
            hasPath = flagValue;
            break;
          case '--path-equals':
            pathEqualsRaw = flagValue;
            break;
          case '--within':
            withinMs = parseDurationMs(flagValue!);
            break;
        }
      } catch (err) {
        stderr(err instanceof Error ? err.message : String(err));
        return 2;
      }
      continue;
    }

    verbAndArgs.push(token);
  }

  const verb = verbAndArgs[0]?.toLowerCase();
  const subArgs = verbAndArgs.slice(1);
  if (!verb || !ASSERT_SUPPORTED_VERBS.has(verb)) {
    stderr(
      `Invalid assert verb "${verb ?? ''}". Supported verbs: ${Array.from(ASSERT_SUPPORTED_VERBS).join(', ')}`
    );
    return 2;
  }

  const hasAnyPredicate =
    wantExists ||
    wantEmpty ||
    countEq !== undefined ||
    countMin !== undefined ||
    countMax !== undefined ||
    containsStr !== undefined ||
    notContainsStr !== undefined ||
    matchesRe !== undefined ||
    notMatchesRe !== undefined ||
    equalsVal !== undefined ||
    hasPath !== undefined ||
    pathEqualsRaw !== undefined;

  if (!hasAnyPredicate) {
    stderr('Assertion requires at least one predicate (e.g. --exists, --count, --contains, --equals, --has-path).');
    return 2;
  }

  let transport: ResolvedTransport;
  try {
    // Do NOT auto-open if caller specified an explicit --sim that doesn't exist -> return 125 (skip)!
    transport = await resolveTransport(
      { ...ctx, autoOpenDefault: simId ? false : ctx.autoOpenDefault },
      !simId
    );
  } catch (err) {
    if (!quiet) stderr(`SKIP: ${err instanceof Error ? err.message : String(err)}`);
    return 125;
  }

  const evaluateSubject = async (): Promise<{
    raw: unknown;
    items: unknown[] | null;
    text: string;
  }> => {
    switch (verb) {
      case 'find': {
        const valueFlags = new Set(['--testid', '--role', '--type']);
        const pos = getPositionals(subArgs, valueFlags);
        const a = await transport.call<{ a11y: AccessibilityNode | null }>('scene', { simId });
        const matches = queryFindMatches(a.a11y, {
          text: pos[0],
          testid: getFlag(subArgs, '--testid'),
          role: getFlag(subArgs, '--role'),
          type: getFlag(subArgs, '--type'),
          pressable: hasFlag(subArgs, '--pressable'),
          visible: hasFlag(subArgs, '--visible'),
          interactiveTargets: hasFlag(subArgs, '--interactive-targets', '--actions'),
          redact,
        });
        return { raw: matches, items: matches, text: JSON.stringify(matches) };
      }
      case 'describe': {
        const valueFlags = new Set(['--only', '--subtree', '--testid-like']);
        const pos = getPositionals(subArgs, valueFlags);
        const a = await transport.call<{ sim: SimSummary; a11y: AccessibilityNode | null }>('scene', { simId });
        const root = getFlag(subArgs, '--subtree')
          ? findA11ySubtree(a.a11y, getFlag(subArgs, '--subtree')!)
          : a.a11y;
        const opts: DescribeOptions = {
          filter: pos[0],
          only: getFlag(subArgs, '--only'),
          testidLike: getFlag(subArgs, '--testid-like'),
          redact,
        };
        const nodes = flattenA11yNodes(root).filter((n) => matchesDescribeNode(n, opts));
        return { raw: nodes, items: nodes, text: formatDescribedNodes(a.sim, nodes, opts) };
      }
      case 'get': {
        const sub = subArgs[0]?.toLowerCase();
        if (!sub) throw new Error('USAGE: assert get <target> [arg]');
        const val = await evaluateGet(transport, sub, subArgs.slice(1), simId, redact);
        const items = Array.isArray(val) ? val : null;
        const text = typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean'
          ? String(val)
          : JSON.stringify(val);
        return { raw: val, items, text };
      }
      case 'logs': {
        const logs = await transport.call<unknown[]>('logs.list', {
          simId,
          level: getFlag(subArgs, '--level'),
          filter: getFlag(subArgs, '--filter'),
          internal: hasFlag(subArgs, '--internal'),
          redact,
        });
        return { raw: logs, items: logs, text: JSON.stringify(logs) };
      }
      case 'network': {
        const reqs = await transport.call<unknown[]>('network.list', {
          simId,
          failed: hasFlag(subArgs, '--failed'),
          slow: hasFlag(subArgs, '--slow'),
          filter: getFlag(subArgs, '--filter'),
          redact,
        });
        return { raw: reqs, items: reqs, text: JSON.stringify(reqs) };
      }
      case 'what-happened': {
        const kindsRaw = getFlag(subArgs, '--kinds');
        const wh = await transport.call<WhatHappenedResult>('what-happened', {
          simId,
          all: hasFlag(subArgs, '--all'),
          since: getFlag(subArgs, '--since'),
          kinds: kindsRaw ? kindsRaw.split(',').map((s) => s.trim()) : undefined,
          noisy: hasFlag(subArgs, '--noisy'),
          noAdvance: true,
          redact,
        });
        return { raw: wh, items: wh.events, text: JSON.stringify(wh.events) };
      }
      case 'state': {
        const st = await transport.call<Record<string, unknown>>('state', { simId, redact });
        return { raw: st, items: null, text: JSON.stringify(st) };
      }
      case 'permissions': {
        const list = await transport.call<unknown[]>('permissions.list', { simId });
        return { raw: list, items: list, text: JSON.stringify(list) };
      }
      case 'defaults': {
        const key = subArgs[0]?.toLowerCase() === 'read' ? subArgs[1] : subArgs[0];
        const val = await transport.call<unknown>('defaults.read', { simId, key, redact });
        return { raw: val, items: null, text: JSON.stringify(val) };
      }
      case 'location': {
        const loc = await transport.call<unknown>('location.get', { simId });
        return { raw: loc, items: null, text: JSON.stringify(loc) };
      }
      case 'storage': {
        const st = await transport.call<unknown>('storage.get', { simId, redact });
        return { raw: st, items: null, text: JSON.stringify(st) };
      }
      default:
        throw new Error(`USAGE: Unsupported verb ${verb}`);
    }
  };

  const evaluatePredicates = (subject: {
    raw: unknown;
    items: unknown[] | null;
    text: string;
  }): { passed: boolean; reasons: string[] } => {
    const reasons: string[] = [];
    const itemCount =
      subject.items !== null
        ? subject.items.length
        : subject.raw === null || subject.raw === undefined
          ? 0
          : typeof subject.raw === 'object'
            ? Object.keys(subject.raw as Record<string, unknown>).length
            : String(subject.raw).length > 0
              ? 1
              : 0;

    if (wantExists) {
      const ok = itemCount > 0;
      if (!ok) reasons.push('expected subject to exist (non-empty/non-null)');
    }
    if (wantEmpty) {
      const ok =
        subject.items !== null
          ? subject.items.length === 0
          : subject.raw === null || subject.raw === undefined || subject.text === '' || subject.text === '{}' || subject.text === '[]';
      if (!ok) reasons.push(`expected subject to be empty (got count=${itemCount})`);
    }
    if (countEq !== undefined && itemCount !== countEq) {
      reasons.push(`expected count=${countEq}, got ${itemCount}`);
    }
    if (countMin !== undefined && itemCount < countMin) {
      reasons.push(`expected count >= ${countMin}, got ${itemCount}`);
    }
    if (countMax !== undefined && itemCount > countMax) {
      reasons.push(`expected count <= ${countMax}, got ${itemCount}`);
    }
    if (containsStr !== undefined && !subject.text.includes(containsStr)) {
      reasons.push(`expected output to contain "${containsStr}"`);
    }
    if (notContainsStr !== undefined && subject.text.includes(notContainsStr)) {
      reasons.push(`expected output NOT to contain "${notContainsStr}"`);
    }
    if (matchesRe !== undefined && !matchesRe.test(subject.text)) {
      reasons.push(`expected output to match /${matchesRe.source}/`);
    }
    if (notMatchesRe !== undefined && notMatchesRe.test(subject.text)) {
      reasons.push(`expected output NOT to match /${notMatchesRe.source}/`);
    }
    if (equalsVal !== undefined) {
      const expectedParsed = parseValueLiteral(equalsVal);
      const matches =
        subject.raw === expectedParsed ||
        String(subject.raw) === equalsVal ||
        subject.text === equalsVal;
      if (!matches) {
        reasons.push(`expected value to equal "${equalsVal}", got "${subject.text}"`);
      }
    }
    if (hasPath !== undefined) {
      const lookup = getByDotPath(subject.raw, hasPath);
      if (!lookup.found) {
        reasons.push(`expected path "${hasPath}" to exist`);
      }
    }
    if (pathEqualsRaw !== undefined) {
      let targetPath: string;
      let expectedRaw: string;
      if (hasPath) {
        if (pathEqualsRaw.startsWith(`${hasPath}=`)) {
          targetPath = hasPath;
          expectedRaw = pathEqualsRaw.slice(hasPath.length + 1);
        } else {
          targetPath = hasPath;
          expectedRaw = pathEqualsRaw;
        }
      } else {
        const eqIdx = pathEqualsRaw.indexOf('=');
        if (eqIdx === -1) {
          throw new Error('USAGE: --path-equals requires "path=value" or pairing with --has-path <path>');
        }
        targetPath = pathEqualsRaw.slice(0, eqIdx);
        expectedRaw = pathEqualsRaw.slice(eqIdx + 1);
      }
      const lookup = getByDotPath(subject.raw, targetPath);
      const expectedParsed = parseValueLiteral(expectedRaw);
      if (!lookup.found) {
        reasons.push(`path "${targetPath}" not found`);
      } else if (lookup.value !== expectedParsed && String(lookup.value) !== expectedRaw) {
        reasons.push(`expected ${targetPath} == "${expectedRaw}", got "${String(lookup.value)}"`);
      }
    }

    const basePassed = reasons.length === 0;
    const finalPassed = negate ? !basePassed : basePassed;
    if (negate && !finalPassed) {
      reasons.push('negated assertion unexpectedly satisfied all predicates');
    }
    return { passed: finalPassed, reasons };
  };

  const deadline = performance.now() + withinMs;
  let lastResult: { passed: boolean; reasons: string[] } = { passed: false, reasons: [] };
  let attempts = 0;

  while (true) {
    attempts += 1;
    try {
      const subject = await evaluateSubject();
      lastResult = evaluatePredicates(subject);
      if (lastResult.passed) break;
    } catch (err) {
      if (err instanceof SimNotFoundError) {
        if (!quiet) {
          const msg = `SKIP: ${err.message}`;
          stdout(asJson ? JSON.stringify({ ok: false, skipped: true, exitCode: 125, error: err.message }, null, 2) : msg);
        }
        return 125;
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('USAGE:') || msg.startsWith('Unknown get target')) {
        stderr(msg.replace(/^USAGE:\s*/, ''));
        return 2;
      }
      if (!quiet) stderr(`SKIP: ${msg}`);
      return 125;
    }

    if (withinMs <= 0 || performance.now() >= deadline || attempts >= 40) {
      break;
    }
    try {
      await transport.call('settle', { simId, wait: true, budgetMs: Math.min(50, withinMs) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!quiet) {
        if (asJson) {
          stdout(JSON.stringify({ ok: false, skipped: true, exitCode: 125, error: msg }, null, 2));
        } else {
          stderr(`SKIP: ${msg}`);
        }
      }
      return 125;
    }
  }

  const exitCode = lastResult.passed ? 0 : 1;
  if (!quiet) {
    if (asJson) {
      stdout(
        JSON.stringify(
          {
            ok: lastResult.passed,
            exitCode,
            verb,
            negated: negate,
            attempts,
            reasons: lastResult.passed ? [] : lastResult.reasons,
          },
          null,
          2
        )
      );
    } else if (lastResult.passed) {
      stdout(`ASSERT PASS (${verb}${negate ? ', negated' : ''})`);
    } else {
      stderr(`ASSERT FAIL (${verb}): ${lastResult.reasons.join('; ')}`);
    }
  }
  return exitCode;
}

// ============================================================================
// `do` Command (22 verbs + `--then` inline chaining)
// ============================================================================

const DO_VALID_VERBS = new Set([
  'tap',
  'tap-id',
  'tap-text',
  'tap-best',
  'double-tap',
  'long-press',
  'type',
  'type-into',
  'key',
  'key-sequence',
  'dismiss',
  'scroll',
  'drag',
  'swipe',
  'pinch',
  'scan',
  'increment',
  'decrement',
  'action',
  'reload',
  'settle',
  'sleep',
]);

function splitDoChain(args: string[]): {
  steps: string[][];
  globalSimId?: string;
  globalNoWait: boolean;
  globalAsJson: boolean;
  globalBudgetMs?: number;
} {
  const steps: string[][] = [];
  let current: string[] = [];
  let globalSimId: string | undefined;
  let globalNoWait = false;
  let globalAsJson = false;
  let globalBudgetMs: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token === '--then') {
      if (current.length > 0) {
        steps.push(current);
        current = [];
      }
      continue;
    }
    if (token === '--sim' && i + 1 < args.length) {
      globalSimId = args[++i];
      continue;
    }
    if (token.startsWith('--sim=')) {
      globalSimId = token.slice('--sim='.length);
      continue;
    }
    if (token === '--no-wait') {
      globalNoWait = true;
      continue;
    }
    if (token === '--json') {
      globalAsJson = true;
      continue;
    }
    if (token === '--budget') {
      if (i + 1 >= args.length) {
        throw new Error('Missing value for --budget');
      }
      globalBudgetMs = parseDurationMs(args[++i]!);
      continue;
    }
    if (token.startsWith('--budget=')) {
      globalBudgetMs = parseDurationMs(token.slice('--budget='.length));
      continue;
    }
    current.push(token);
  }
  if (current.length > 0) steps.push(current);
  return { steps, globalSimId, globalNoWait, globalAsJson, globalBudgetMs };
}

function parseSingleDoStep(stepArgs: string[]): Record<string, unknown> {
  const valueFlags = new Set(['--value', '--duration', '--steps', '--scale', '--format', '--to']);
  const pos = getPositionals(stepArgs, valueFlags);
  const kind = pos[0]?.toLowerCase();
  if (!kind || !DO_VALID_VERBS.has(kind)) {
    throw new Error(
      `Unsupported action "${kind ?? ''}". Valid actions: ${Array.from(DO_VALID_VERBS).join(', ')}`
    );
  }

  const params: Record<string, unknown> = { kind };
  const flagValue = getFlag(stepArgs, '--value');
  const durationRaw = getFlag(stepArgs, '--duration');
  const stepsRaw = getFlag(stepArgs, '--steps');
  const scaleRaw = getFlag(stepArgs, '--scale');
  const formatRaw = getFlag(stepArgs, '--format');
  const toRaw = getFlag(stepArgs, '--to');

  if (durationRaw !== undefined) {
    const dur = parseDurationMs(durationRaw);
    if (!Number.isFinite(dur) || dur <= 0) {
      throw new Error(`Invalid --duration "${durationRaw}": expected finite positive duration.`);
    }
    params.durationMs = dur;
  }
  if (stepsRaw !== undefined) {
    const steps = Number(stepsRaw);
    if (!Number.isFinite(steps) || steps <= 0) {
      throw new Error(`Invalid --steps "${stepsRaw}": expected finite positive number.`);
    }
    params.steps = steps;
  }
  if (scaleRaw !== undefined) {
    const scale = Number(scaleRaw);
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new Error(`Invalid --scale "${scaleRaw}": expected finite positive number.`);
    }
    params.scale = scale;
  }
  if (formatRaw) params.format = formatRaw;
  if (toRaw) params.to = toRaw;

  switch (kind) {
    case 'type-into':
      params.target = pos[1];
      params.value = flagValue ?? pos.slice(2).join(' ');
      break;
    case 'type':
      if (flagValue !== undefined) {
        params.target = pos[1];
        params.value = flagValue;
      } else {
        params.value = pos.slice(1).join(' ');
      }
      break;
    case 'key-sequence':
      params.keys =
        pos.length > 2
          ? pos.slice(1)
          : (pos[1] ?? '').split(',').map((k) => k.trim()).filter(Boolean);
      break;
    case 'scroll':
      params.target = pos[1];
      if (pos[2] !== undefined && Number.isFinite(Number(pos[2]))) {
        params.deltaY = Number(pos[2]);
      } else if (flagValue !== undefined && Number.isFinite(Number(flagValue))) {
        params.deltaY = Number(flagValue);
      }
      break;
    case 'drag':
    case 'swipe':
      params.target = pos[1];
      if (pos[2] !== undefined) params.to = pos[2];
      break;
    case 'action':
      params.target = pos[1];
      if (pos[2] !== undefined) params.value = pos[2];
      break;
    case 'sleep':
      if (pos[1] !== undefined) {
        const dur = parseDurationMs(pos[1]);
        if (!Number.isFinite(dur) || dur <= 0) {
          throw new Error(`Invalid sleep duration "${pos[1]}": expected finite positive duration.`);
        }
        params.durationMs = dur;
      }
      break;
    default:
      if (pos[1] !== undefined) params.target = pos[1];
      if (flagValue !== undefined) params.value = flagValue;
      break;
  }

  return params;
}

export async function runDoSimCommand(
  args: string[],
  ctx: SimCommandContext = {}
): Promise<number> {
  const stdout = ctx.stdout ?? ((line: string) => console.log(line));
  const stderr = ctx.stderr ?? ((line: string) => console.error(line));
  let parsedChain: ReturnType<typeof splitDoChain>;
  try {
    parsedChain = splitDoChain(args);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (hasFlag(args, '--json')) {
      stdout(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      stderr(`Error: ${message}`);
    }
    return 2;
  }

  const { steps, globalSimId, globalNoWait, globalAsJson, globalBudgetMs } = parsedChain;
  if (steps.length === 0) {
    stderr(
      `Usage: openpeach do <${Array.from(DO_VALID_VERBS).join('|')}> [args...] [--then <next-action> ...] [--no-wait] [--json]`
    );
    return 2;
  }

  let transport: ResolvedTransport;
  try {
    transport = await resolveTransport(ctx);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (globalAsJson) {
      stdout(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      stderr(`Error: ${message}`);
    }
    return 1;
  }

  const results: Array<Record<string, unknown>> = [];
  for (let i = 0; i < steps.length; i++) {
    try {
      const parsed = parseSingleDoStep(steps[i]!);
      const isLast = i === steps.length - 1;
      const res = await transport.call<Record<string, unknown>>('do', {
        simId: globalSimId,
        ...parsed,
        // Wait after final step or when explicitly settling; skip intermediate waits if --no-wait
        wait: globalNoWait ? false : isLast ? true : true,
        ...(globalBudgetMs !== undefined ? { settleBudgetMs: globalBudgetMs } : {}),
      });
      results.push(res);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (globalAsJson) {
        transport.stdout(
          JSON.stringify(
            { ok: false, failedStepIndex: i, completed: results, error: message },
            null,
            2
          )
        );
      } else {
        transport.stderr(`do step #${i + 1} failed: ${message}`);
      }
      return err instanceof SimLeaseError ? 1 : 1;
    }
  }

  if (globalAsJson) {
    transport.stdout(
      JSON.stringify(
        steps.length === 1 ? results[0] : { ok: true, count: results.length, steps: results },
        null,
        2
      )
    );
  } else {
    for (const r of results) {
      const settle = r.settle as { settled: boolean; warnings: string[] } | undefined;
      const warnText =
        settle && settle.warnings.length > 0 ? ` [WARN: ${settle.warnings.join('; ')}]` : '';
      transport.stdout(
        `DO ${r.action} sim=${r.simId} frame=#${r.frameNumber} ${r.beforeHash} -> ${r.afterHash} (changed=${r.stateChanged})${warnText}`
      );
    }
  }
  return 0;
}

// ============================================================================
// Lifecycle, Observability, Device & Agent Commands
// ============================================================================

export async function runSimCommand(
  command: string,
  args: string[],
  ctx: SimCommandContext = {}
): Promise<number> {
  const cmd = command.trim().toLowerCase();

  switch (cmd) {
    case 'describe':
      return await runDescribeSimCommand(args, ctx);
    case 'find':
      return await runFindCommand(args, ctx);
    case 'assert':
      return await runAssertCommand(args, ctx);
    case 'wait':
      return await runWaitCommand(args, ctx);
    case 'get':
      return await runGetCommand(args, ctx);
    case 'do':
      return await runDoSimCommand(args, ctx);
  }

  const ensureOpen = !['open', 'list', 'close', 'storage'].includes(cmd);
  const transport = await resolveTransport(ctx, ensureOpen);
  const simId = getFlag(args, '--sim');
  const asJson = hasFlag(args, '--json');
  const redact = hasFlag(args, '--redact');

  try {
    switch (cmd) {
      case 'open': {
        const pos = getPositionals(args, new Set(['--target', '--device', '--profile', '--sim']));
        const res = await transport.call<SimSummary>('open', {
          target: getFlag(args, '--target') ?? pos[0] ?? 'demo',
          device: getFlag(args, '--device') ?? 'iphone-17-pro',
          profileId: getFlag(args, '--profile') ?? null,
          ephemeral: hasFlag(args, '--ephemeral'),
          claim: hasFlag(args, '--claim'),
        });
        transport.stdout(
          asJson
            ? JSON.stringify(res, null, 2)
            : `OPENED ${res.id} (${res.appName}, ${res.deviceId}, ${res.viewport.width}x${res.viewport.height})`
        );
        return 0;
      }

      case 'list': {
        const list = await transport.call<SimSummary[]>('list', {});
        if (asJson) {
          transport.stdout(JSON.stringify(list, null, 2));
        } else if (list.length === 0) {
          transport.stdout('(no active simulators)');
        } else {
          for (const s of list) {
            const star = s.current ? '*' : ' ';
            const lease = s.lease ? ` [claimed by ${s.lease.owner}]` : '';
            const prof = s.profileId ? ` profile=${s.profileId}` : s.ephemeral ? ' [ephemeral]' : '';
            transport.stdout(`${star} ${s.id}  ${s.appName}  ${s.deviceId}  frame=#${s.frameNumber}${prof}${lease}`);
          }
        }
        return 0;
      }

      case 'use': {
        const pos = getPositionals(args, new Set(['--sim']));
        const targetId = pos[0] ?? simId;
        if (!targetId) {
          transport.stderr('Usage: openpeach use <sim-id>');
          return 2;
        }
        const res = await transport.call<SimSummary>('use', { simId: targetId });
        transport.stdout(asJson ? JSON.stringify(res, null, 2) : `ACTIVE ${res.id} (${res.appName})`);
        return 0;
      }

      case 'claim': {
        const pos = getPositionals(args, new Set(['--sim', '--ttl']));
        const targetId = pos[0] ?? simId;
        if (hasFlag(args, '--release')) {
          const rel = await transport.call('release', {
            simId: targetId,
            force: hasFlag(args, '--force'),
          });
          transport.stdout(asJson ? JSON.stringify(rel, null, 2) : `RELEASED ${targetId ?? '(current)'}`);
          return 0;
        }
        const ttlRaw = getFlag(args, '--ttl');
        const res = await transport.call<{ owner: string; expiresAt: number }>('claim', {
          simId: targetId,
          force: hasFlag(args, '--force'),
          ...(ttlRaw ? { ttlMs: parseDurationMs(ttlRaw) } : {}),
        });
        transport.stdout(
          asJson
            ? JSON.stringify(res, null, 2)
            : `CLAIMED ${targetId ?? '(current)'} by ${res.owner}`
        );
        return 0;
      }

      case 'close': {
        const pos = getPositionals(args, new Set(['--sim']));
        const all = hasFlag(args, '--all');
        const others = hasFlag(args, '--others');
        const targetId = pos[0] ?? simId;
        const res = await transport.call<{ closed: string[]; currentSimId: string | null }>('close', {
          simId: targetId,
          all,
          others,
          force: hasFlag(args, '--force'),
        });
        transport.stdout(
          asJson
            ? JSON.stringify(res, null, 2)
            : `CLOSED ${res.closed.join(', ') || '(none)'}`
        );
        return 0;
      }

      case 'what-happened': {
        const kindsRaw = getFlag(args, '--kinds');
        const kinds = kindsRaw
          ? (kindsRaw.split(',').map((k) => k.trim()).filter(Boolean) as TimelineEventKind[])
          : undefined;
        const res = await transport.call<WhatHappenedResult>('what-happened', {
          simId,
          all: hasFlag(args, '--all'),
          since: getFlag(args, '--since'),
          kinds,
          summary: hasFlag(args, '--summary'),
          flow: hasFlag(args, '--flow'),
          noAdvance: hasFlag(args, '--no-advance'),
          noisy: hasFlag(args, '--noisy'),
          redact,
        });
        if (asJson) {
          transport.stdout(JSON.stringify(res, null, 2));
        } else if (res.flow !== undefined) {
          transport.stdout(res.flow);
        } else if (res.summary) {
          transport.stdout(
            `Events: ${res.summary.total} (errors=${res.summary.errorCount}) | ${Object.entries(res.summary.byKind).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'}`
          );
        } else if (res.events.length === 0) {
          transport.stdout('(no new events)');
        } else {
          for (const ev of res.events) {
            transport.stdout(`#${ev.seq} [${ev.kind}] ${ev.summary}`);
          }
        }
        return 0;
      }

      case 'timeline': {
        const pos = getPositionals(args, new Set(['--sim', '--kinds']));
        const sub = pos[0]?.toLowerCase() ?? 'status';
        const flagKinds =
          getFlag(args, '--kinds')
            ?.split(',')
            .map((s) => s.trim())
            .filter(Boolean) ?? [];
        const posKinds = pos.slice(1).flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean);
        const kinds = Array.from(new Set([...flagKinds, ...posKinds]));
        const rpc = `timeline.${sub}`;
        const res = await transport.call(rpc, {
          simId,
          ...(kinds.length > 0 ? { kinds } : {}),
          redact,
        });
        transport.stdout(JSON.stringify(res, null, 2));
        return 0;
      }

      case 'logs': {
        const pos = getPositionals(args, new Set(['--sim', '--level', '--filter', '--limit']));
        if (pos[0]?.toLowerCase() === 'clear') {
          const res = await transport.call('logs.clear', { simId });
          transport.stdout(asJson ? JSON.stringify(res, null, 2) : 'LOGS CLEARED');
          return 0;
        }
        const limitRaw = getFlag(args, '--limit');
        const logs = await transport.call<Array<{ id: number; level: string; message: string }>>('logs.list', {
          simId,
          level: getFlag(args, '--level') as LogLevel | undefined,
          filter: getFlag(args, '--filter'),
          internal: hasFlag(args, '--internal'),
          ...(limitRaw ? { limit: Number(limitRaw) } : {}),
          redact,
        });
        if (asJson) {
          transport.stdout(JSON.stringify(logs, null, 2));
        } else if (logs.length === 0) {
          transport.stdout('(no logs)');
        } else {
          for (const l of logs) transport.stdout(`[${l.level}] ${l.message}`);
        }
        return 0;
      }

      case 'network': {
        const pos = getPositionals(args, new Set(['--sim', '--threshold', '--filter', '--limit']));
        const sub = pos[0]?.toLowerCase();
        if (sub === 'clear') {
          const res = await transport.call('network.clear', { simId });
          transport.stdout(asJson ? JSON.stringify(res, null, 2) : 'NETWORK CLEARED');
          return 0;
        }
        if (sub === 'get') {
          const id = pos[1];
          if (!id) {
            transport.stderr('Usage: openpeach network get <req-id>');
            return 2;
          }
          const req = await transport.call('network.get', { simId, id, redact });
          if (!req) {
            transport.stderr(`Network request "${id}" not found.`);
            return 1;
          }
          transport.stdout(JSON.stringify(req, null, 2));
          return 0;
        }
        const thresholdRaw = getFlag(args, '--threshold');
        const limitRaw = getFlag(args, '--limit');
        const list = await transport.call<
          Array<{ id: string; method: string; url: string; status: number; durationMs: number }>
        >('network.list', {
          simId,
          failed: hasFlag(args, '--failed'),
          slow: hasFlag(args, '--slow'),
          ...(thresholdRaw ? { thresholdMs: Number(thresholdRaw) } : {}),
          filter: getFlag(args, '--filter'),
          ...(limitRaw ? { limit: Number(limitRaw) } : {}),
          redact,
        });
        if (asJson) {
          transport.stdout(JSON.stringify(list, null, 2));
        } else if (list.length === 0) {
          transport.stdout('(no network requests)');
        } else {
          for (const r of list) {
            transport.stdout(`${r.id} ${r.method} ${r.status} ${r.durationMs}ms ${r.url}`);
          }
        }
        return 0;
      }

      case 'permissions': {
        const pos = getPositionals(args, new Set(['--sim', '--accuracy']));
        const sub = pos[0]?.toLowerCase() ?? 'list';
        if (sub === 'list') {
          const res = await transport.call('permissions.list', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'get') {
          const res = await transport.call('permissions.get', { simId, kind: pos[1] as PermissionKind });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'set') {
          const kind = pos[1] as PermissionKind;
          const status = pos[2] as PermissionStatus;
          if (!kind || !status) {
            transport.stderr(
              `Usage: openpeach permissions set <kind> <status> [--once] [--accuracy reduced|full]\nKinds: ${PERMISSION_KINDS.join(', ')}\nStatuses: ${PERMISSION_STATUSES.join(', ')}`
            );
            return 2;
          }
          const res = await transport.call('permissions.set', {
            simId,
            kind,
            status,
            once: hasFlag(args, '--once'),
            accuracy: getFlag(args, '--accuracy') as PermissionAccuracy | undefined,
          });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'reset') {
          const res = await transport.call('permissions.reset', {
            simId,
            kind: pos[1] as PermissionKind | undefined,
          });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        transport.stderr('Usage: openpeach permissions <list|get|set|reset> ...');
        return 2;
      }

      case 'location': {
        const pos = getPositionals(
          args,
          new Set(['--sim', '--accuracy', '--altitude', '--heading', '--speed'])
        );
        const sub = pos[0]?.toLowerCase() ?? 'get';
        if (sub === 'get') {
          const res = await transport.call('location.get', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'clear') {
          const res = await transport.call('location.clear', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'set') {
          const lat = Number(pos[1]);
          const lon = Number(pos[2]);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
            transport.stderr('Usage: openpeach location set <lat> <lon> [--accuracy <m>] [--altitude <m>] [--heading <deg>] [--speed <mps>]');
            return 2;
          }
          const optNum = (f: string) => {
            const raw = getFlag(args, f);
            return raw !== undefined ? Number(raw) : undefined;
          };
          const res = await transport.call('location.set', {
            simId,
            lat,
            lon,
            accuracy: optNum('--accuracy'),
            altitude: optNum('--altitude'),
            heading: optNum('--heading'),
            speed: optNum('--speed'),
          });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        transport.stderr('Usage: openpeach location <get|set|clear> ...');
        return 2;
      }

      case 'push': {
        const pos = getPositionals(
          args,
          new Set(['--sim', '--title', '--body', '--badge', '--sound', '--data'])
        );
        const sub = pos[0]?.toLowerCase() ?? 'list';
        if (sub === 'list') {
          const res = await transport.call('push.list', { simId, redact });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'clear') {
          const res = await transport.call('push.clear', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'send') {
          const dataRaw = getFlag(args, '--data');
          const badgeRaw = getFlag(args, '--badge');
          const res = await transport.call('push.send', {
            simId,
            title: getFlag(args, '--title') ?? pos[1],
            body: getFlag(args, '--body') ?? pos[2],
            ...(badgeRaw !== undefined ? { badge: Number(badgeRaw) } : {}),
            sound: getFlag(args, '--sound'),
            ...(dataRaw ? { data: JSON.parse(dataRaw) } : {}),
          });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        transport.stderr('Usage: openpeach push <send|list|clear> ...');
        return 2;
      }

      case 'defaults': {
        const pos = getPositionals(args, new Set(['--sim', '--type']));
        const sub = pos[0]?.toLowerCase() ?? 'read';
        if (sub === 'read') {
          const res = await transport.call('defaults.read', { simId, key: pos[1], redact });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'write') {
          const key = pos[1];
          const val = pos[2];
          if (!key || val === undefined) {
            transport.stderr('Usage: openpeach defaults write <key> <value> [--type string|number|boolean|json]');
            return 2;
          }
          const res = await transport.call('defaults.write', {
            simId,
            key,
            value: val,
            type: getFlag(args, '--type') as DefaultsValueType | undefined,
          });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'delete') {
          const key = pos[1];
          if (!key) {
            transport.stderr('Usage: openpeach defaults delete <key>');
            return 2;
          }
          const res = await transport.call('defaults.delete', { simId, key });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'clear') {
          const res = await transport.call('defaults.clear', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        transport.stderr('Usage: openpeach defaults <read|write|delete|clear> ...');
        return 2;
      }

      case 'camera': {
        const pos = getPositionals(args, new Set(['--sim', '--rate', '--format']));
        const sub = pos[0]?.toLowerCase() ?? 'status';
        if (sub === 'status') {
          const res = await transport.call('camera.status', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'play') {
          const file = pos[1];
          if (!file) {
            transport.stderr('Usage: openpeach camera play <file> [--loop] [--rate <n>]');
            return 2;
          }
          const rateRaw = getFlag(args, '--rate');
          const res = await transport.call('camera.play', {
            simId,
            file,
            loop: hasFlag(args, '--loop'),
            ...(rateRaw ? { rate: Number(rateRaw) } : {}),
          });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'stop') {
          const res = await transport.call('camera.stop', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'scan') {
          const text = pos[1];
          if (!text) {
            transport.stderr('Usage: openpeach camera scan <text> [--format qr|ean13|code128]');
            return 2;
          }
          const res = await transport.call('camera.scan', {
            simId,
            text,
            format: getFlag(args, '--format'),
          });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        transport.stderr('Usage: openpeach camera <play|status|stop|scan> ...');
        return 2;
      }

      case 'storage': {
        const pos = getPositionals(args, new Set(['--sim']));
        const sub = pos[0]?.toLowerCase() ?? 'get';
        if (sub === 'profile') {
          const action = pos[1]?.toLowerCase() ?? 'list';
          if (action === 'list') {
            const res = await transport.call('storage.profile.list', {});
            transport.stdout(JSON.stringify(res, null, 2));
            return 0;
          }
          if (!['create', 'clear', 'delete'].includes(action)) {
            transport.stderr('Usage: openpeach storage profile <create|list|clear|delete> [id]');
            return 2;
          }
          const id = pos[2];
          if (!id) {
            transport.stderr('Usage: openpeach storage profile <create|list|clear|delete> [id]');
            return 2;
          }
          const res = await transport.call(`storage.profile.${action}`, {
            id,
            force: hasFlag(args, '--force'),
          });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'kv') {
          const op = pos[1]?.toLowerCase();
          if (op === 'read') {
            if (!pos[2]) {
              transport.stderr('Usage: openpeach storage kv read <key>');
              return 2;
            }
            const res = await transport.call('storage.kv.read', { simId, key: pos[2] });
            transport.stdout(JSON.stringify(res, null, 2));
            return 0;
          }
          if (op === 'write') {
            if (!pos[2] || pos[3] === undefined) {
              transport.stderr('Usage: openpeach storage kv write <key> <value>');
              return 2;
            }
            const res = await transport.call('storage.kv.write', {
              simId,
              key: pos[2],
              value: pos[3],
            });
            transport.stdout(JSON.stringify(res, null, 2));
            return 0;
          }
          if (op === 'delete') {
            if (!pos[2]) {
              transport.stderr('Usage: openpeach storage kv delete <key>');
              return 2;
            }
            const res = await transport.call('storage.kv.delete', { simId, key: pos[2] });
            transport.stdout(JSON.stringify(res, null, 2));
            return 0;
          }
          transport.stderr('Usage: openpeach storage kv <read|write|delete> ...');
          return 2;
        }
        if (sub === 'file') {
          const op = pos[1]?.toLowerCase();
          if (op === 'read') {
            if (!pos[2]) {
              transport.stderr('Usage: openpeach storage file read <path>');
              return 2;
            }
            const res = await transport.call('storage.file.read', { simId, path: pos[2] });
            transport.stdout(JSON.stringify(res, null, 2));
            return 0;
          }
          if (op === 'write') {
            if (!pos[2] || pos[3] === undefined) {
              transport.stderr('Usage: openpeach storage file write <path> <content>');
              return 2;
            }
            const res = await transport.call('storage.file.write', {
              simId,
              path: pos[2],
              content: pos[3],
            });
            transport.stdout(JSON.stringify(res, null, 2));
            return 0;
          }
          if (op === 'delete') {
            if (!pos[2]) {
              transport.stderr('Usage: openpeach storage file delete <path>');
              return 2;
            }
            const res = await transport.call('storage.file.delete', { simId, path: pos[2] });
            transport.stdout(JSON.stringify(res, null, 2));
            return 0;
          }
          transport.stderr('Usage: openpeach storage file <read|write|delete> ...');
          return 2;
        }
        if (sub === 'clear') {
          const res = await transport.call('storage.clear', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'get') {
          const res = await transport.call('storage.get', { simId, redact });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        transport.stderr('Usage: openpeach storage <get|clear|kv|file|profile> ...');
        return 2;
      }

      case 'device': {
        const pos = getPositionals(args, new Set(['--sim']));
        const sub = pos[0]?.toLowerCase() ?? 'get';
        if (sub === 'get' || sub === 'list') {
          const res = await transport.call('device.get', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'set') {
          const model = pos[1];
          if (!model) {
            transport.stderr('Usage: openpeach device set <model>');
            return 2;
          }
          const res = await transport.call('device.set', { simId, model });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'posture') {
          const posture = (pos[1] ?? 'toggle').toLowerCase() as DevicePosture | 'toggle';
          if (posture !== 'toggle' && !(DEVICE_POSTURES as readonly string[]).includes(posture)) {
            transport.stderr(`Invalid posture "${posture}". Expected: ${DEVICE_POSTURES.join(', ')}, toggle`);
            return 2;
          }
          const res = await transport.call('device.posture', { simId, posture });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        transport.stderr('Usage: openpeach device <get|list|set <model>|posture <closed|book|open|laptop|tent|toggle>>');
        return 2;
      }

      case 'settings': {
        const pos = getPositionals(args, new Set(['--sim']));
        const sub = pos[0]?.toLowerCase() ?? 'get';
        if (sub === 'get' || sub === 'list') {
          const res = await transport.call('settings.get', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'reset') {
          const res = await transport.call('settings.reset', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'set' || sub === 'patch') {
          const patch: Record<string, unknown> = Object.create(null);
          for (const kv of pos.slice(1)) {
            const eq = kv.indexOf('=');
            if (eq !== -1) {
              const key = kv.slice(0, eq);
              if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
                transport.stderr(`Disallowed settings key "${key}".`);
                return 2;
              }
              patch[key] = parseValueLiteral(kv.slice(eq + 1));
            }
          }
          const res = await transport.call('settings.patch', { simId, patch });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        transport.stderr('Usage: openpeach settings <get|set key=val ...|reset>');
        return 2;
      }

      case 'shell': {
        const pos = getPositionals(args, new Set(['--sim']));
        const action = pos[0]?.toLowerCase();
        if (!action) {
          const res = await transport.call('shell.get', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        const res = await transport.call('shell.run', { simId, action, arg: pos[1] });
        transport.stdout(JSON.stringify(res, null, 2));
        return 0;
      }

      case 'mode': {
        const pos = getPositionals(
          args,
          new Set(['--sim', '--tilt-x', '--tilt-y', '--zoom', '--env'])
        );
        const sub = pos[0]?.toLowerCase();
        if (!sub || sub === 'get') {
          const res = await transport.call('mode.get', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        const patch: Record<string, unknown> = {};
        if (sub === 'screenshot') patch.screenshot = parseBoolArg(pos[1], true);
        else if (sub === 'show-touches') patch.showTouches = parseBoolArg(pos[1], true);
        else if (sub === 'agent-indicator') patch.agentIndicator = parseBoolArg(pos[1], true);
        else if (sub === 'motion') {
          const motionVal = (pos[1] ?? 'reduced').toLowerCase();
          if (motionVal !== 'normal' && motionVal !== 'reduced' && motionVal !== 'off') {
            transport.stderr(`Invalid motion mode "${pos[1]}". Expected: normal, reduced, off`);
            return 2;
          }
          patch.motion = motionVal;
        }
        else if (sub === 'three') {
          const three: Record<string, unknown> = {
            enabled: parseBoolArg(pos[1], true),
          };
          const tx = getFlag(args, '--tilt-x');
          const ty = getFlag(args, '--tilt-y');
          const zoom = getFlag(args, '--zoom');
          const env = getFlag(args, '--env');
          if (tx !== undefined) three.tiltX = Number(tx);
          if (ty !== undefined) three.tiltY = Number(ty);
          if (zoom !== undefined) three.zoom = Number(zoom);
          if (env !== undefined) three.environment = env;
          if (hasFlag(args, '--no-shadows')) three.shadows = false;
          patch.three = three;
        } else {
          transport.stderr('Usage: openpeach mode <get|screenshot|show-touches|agent-indicator|motion|three> [value]');
          return 2;
        }
        const res = await transport.call('mode.set', { simId, ...patch });
        transport.stdout(JSON.stringify(res, null, 2));
        return 0;
      }

      case 'reset': {
        const res = await transport.call<SimSummary>('reset', {
          simId,
          full: hasFlag(args, '--full'),
        });
        transport.stdout(
          asJson ? JSON.stringify(res, null, 2) : `RESET ${res.id} (frame=#${res.frameNumber})`
        );
        return 0;
      }

      case 'state': {
        const res = await transport.call('state', { simId, redact });
        transport.stdout(JSON.stringify(res, null, 2));
        return 0;
      }

      case 'perf': {
        const pos = getPositionals(args, new Set(['--sim', '--frames']));
        const sub = pos[0]?.toLowerCase() ?? 'run';
        if (sub !== 'run') {
          transport.stderr('Usage: openpeach perf run [--frames <n>] [--json]');
          return 2;
        }
        const framesRaw = getFlag(args, '--frames');
        const res = await transport.call<{
          simId: string;
          frames: number;
          fps: number;
          p50Ms: number;
          p95Ms: number;
          maxMs: number;
          hitchCount: number;
        }>('perf.run', {
          simId,
          ...(framesRaw ? { frames: Number(framesRaw) } : {}),
          force: hasFlag(args, '--force'),
        });
        if (asJson) {
          transport.stdout(JSON.stringify(res, null, 2));
        } else {
          transport.stdout(
            `PERF sim=${res.simId} frames=${res.frames} fps=${res.fps} p50=${res.p50Ms}ms p95=${res.p95Ms}ms max=${res.maxMs}ms hitches=${res.hitchCount}`
          );
        }
        return 0;
      }

      case 'debug': {
        const pos = getPositionals(args, new Set(['--sim', '--frames', '--label']));
        const sub = pos[0]?.toLowerCase();
        if (!sub) {
          transport.stderr(
            'Usage: openpeach debug <snapshot|snapshots|diff|clear-snapshots|state|memory|sample-color|trace> ...'
          );
          return 2;
        }
        if (sub === 'snapshot') {
          const res = await transport.call('debug.snapshot', {
            simId,
            label: getFlag(args, '--label') ?? pos[1],
          });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'snapshots') {
          const res = await transport.call('debug.snapshots', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'diff') {
          const res = await transport.call('debug.diff', { simId, from: pos[1], to: pos[2] });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'clear-snapshots') {
          const res = await transport.call('debug.clear-snapshots', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'state') {
          const res = await transport.call('debug.state', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'memory') {
          const res = await transport.call('debug.memory', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'sample-color') {
          const x = Number(pos[1]);
          const y = Number(pos[2]);
          if (!Number.isFinite(x) || !Number.isFinite(y)) {
            transport.stderr('Usage: openpeach debug sample-color <x> <y>');
            return 2;
          }
          const res = await transport.call('debug.sample-color', { simId, x, y });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'trace') {
          const framesRaw = getFlag(args, '--frames') ?? pos[1];
          const res = await transport.call('debug.trace', {
            simId,
            frames: framesRaw ? Number(framesRaw) : 10,
            force: hasFlag(args, '--force'),
          });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        transport.stderr(`Unknown debug subcommand "${sub}".`);
        return 2;
      }

      case 'agent': {
        const pos = getPositionals(args, new Set(['--sim', '--timeout', '--author']));
        const sub = pos[0]?.toLowerCase() ?? 'info';
        if (sub === 'info') {
          const res = await transport.call('agent.info', { simId });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'messages') {
          const res = await transport.call('agent.messages', {
            simId,
            pendingOnly: hasFlag(args, '--pending'),
          });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'post') {
          const text = pos.slice(1).join(' ');
          if (!text) {
            transport.stderr('Usage: openpeach agent post <text>');
            return 2;
          }
          const res = await transport.call('agent.post', {
            simId,
            text,
            author: getFlag(args, '--author') ?? 'user',
          });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'reply') {
          const messageId = pos[1];
          const text = pos.slice(2).join(' ');
          if (!messageId || !text) {
            transport.stderr('Usage: openpeach agent reply <message-id> <text>');
            return 2;
          }
          const res = await transport.call('agent.reply', { simId, messageId, text });
          transport.stdout(JSON.stringify(res, null, 2));
          return 0;
        }
        if (sub === 'listen') {
          const timeoutRaw = getFlag(args, '--timeout');
          const res = await transport.call('agent.listen', {
            simId,
            timeoutMs: timeoutRaw ? parseDurationMs(timeoutRaw) : 5000,
          });
          transport.stdout(JSON.stringify(res, null, 2));
          return res ? 0 : 1;
        }
        transport.stderr('Usage: openpeach agent <listen|info|reply|messages|post> ...');
        return 2;
      }

      default:
        transport.stderr(`Unknown simulator command "${command}".`);
        return 2;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (asJson) {
      transport.stdout(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      transport.stderr(`Error: ${message}`);
    }
    return 1;
  }
}
