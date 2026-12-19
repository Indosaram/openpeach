/**
 * OpenPeach `xcrun xctrace` (Apple Instruments) Profiler & Trace XML Parser.
 *
 * Implements `NativeProfiler` with:
 * - Injectable `XctraceProcessRunner` defaulting to `node:child_process.spawn(..., { detached: true })`
 * - POSIX process-group `SIGINT` flush on abort/timeout + 5s `SIGKILL` fallback so `.trace` bundles
 *   flush cleanly and never leave orphaned `xctrace` subprocesses
 * - Template-aware recording (`App Launch` via `--launch -- <bundleId>`, all other templates via `--attach <pid>`)
 * - TOC schema discovery + targeted `--xpath` XML table export
 * - Pure, zero-dependency Instruments XML table parser (`parseXctraceXmlTables`) with `<ref>` deduplication
 * - Graceful degradation to null metrics on non-macOS, missing Xcode, failed runs, or malformed/truncated XML
 *
 * Zero-VM safe: uses only Node/Bun built-ins and pure TypeScript; never throws on non-macOS hosts.
 */

import { spawn, type SpawnOptions } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  evaluatePerformanceBudgets,
  type NativeProfiler,
  type PerformanceMetrics,
} from './native-verify-types';

export { evaluatePerformanceBudgets };

export const DEFAULT_XCTRACE_TEMPLATE = 'Time Profiler';

export const SUPPORTED_XCTRACE_SCHEMAS = [
  'time-profile',
  'core-animation-fps',
  'hitches',
  'allocations',
  'app-launch',
] as const;

export type XctraceSchemaName = (typeof SUPPORTED_XCTRACE_SCHEMAS)[number];

const DEFAULT_KILL_GRACE_MS = 5_000;
const DEFAULT_RECORD_TIMEOUT_BUFFER_MS = 15_000;
const DEFAULT_EXPORT_TIMEOUT_MS = 30_000;
const DEFAULT_VERSION_TIMEOUT_MS = 5_000;
const MAX_STDOUT_BYTES = 32 * 1024 * 1024; // 32 MiB cap for XML exports
const MAX_STDERR_BYTES = 1 * 1024 * 1024; // 1 MiB cap for stderr

export interface XctraceRunOptions {
  /** Maximum runtime in milliseconds before sending `flushSignal`. */
  timeoutMs?: number;
  /** Optional external AbortSignal to cancel/flush the process. */
  signal?: AbortSignal;
  /** Signal sent first on timeout or abort (default `'SIGTERM'`; `'SIGINT'` for `xctrace record`). */
  flushSignal?: NodeJS.Signals;
  /** Grace period in milliseconds after `flushSignal` before escalating to `SIGKILL` (default 5000). */
  killGraceMs?: number;
  /** Optional working directory. */
  cwd?: string;
}

export interface XctraceRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  signalSent: NodeJS.Signals | null;
  killedWithSigkill: boolean;
}

export interface XctraceProcessRunner {
  run(command: string, args: string[], opts?: XctraceRunOptions): Promise<XctraceRunResult>;
}

export interface DefaultProcessRunnerDeps {
  spawnImpl?: typeof spawn;
  killImpl?: (pid: number, signal?: NodeJS.Signals | number) => boolean | void;
  platform?: NodeJS.Platform;
}

function sendSignalToProcessGroup(
  pid: number,
  sig: NodeJS.Signals,
  platform: NodeJS.Platform,
  killImpl: (pid: number, signal?: NodeJS.Signals | number) => boolean | void,
): void {
  if (platform !== 'win32') {
    try {
      killImpl(-pid, sig);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ESRCH') {
        // Process group already exited; still attempt direct PID in case it was not group leader.
      }
    }
  }
  try {
    killImpl(pid, sig);
  } catch {
    // Ignore ESRCH / already terminated processes.
  }
}

/**
 * Creates the default `XctraceProcessRunner` backed by `node:child_process.spawn(..., { detached: true })`.
 * On timeout or `AbortSignal`, sends `flushSignal` (e.g. `SIGINT` for `xctrace record`) to the entire
 * POSIX process group (`-pid`), escalating to `SIGKILL` after `killGraceMs` (default 5s).
 */
export function createDefaultXctraceProcessRunner(
  deps?: DefaultProcessRunnerDeps,
): XctraceProcessRunner {
  const spawnImpl = deps?.spawnImpl ?? spawn;
  const killImpl = deps?.killImpl ?? process.kill.bind(process);
  const platform = deps?.platform ?? process.platform;

  return {
    run(command: string, args: string[], opts?: XctraceRunOptions): Promise<XctraceRunResult> {
      const timeoutMs = opts?.timeoutMs;
      const signal = opts?.signal;
      const flushSignal: NodeJS.Signals = opts?.flushSignal ?? 'SIGTERM';
      const killGraceMs =
        opts?.killGraceMs !== undefined && Number.isFinite(opts.killGraceMs) && opts.killGraceMs >= 0
          ? opts.killGraceMs
          : DEFAULT_KILL_GRACE_MS;

      if (signal?.aborted) {
        return Promise.resolve({
          exitCode: null,
          stdout: '',
          stderr: 'Aborted before process start',
          timedOut: false,
          aborted: true,
          signalSent: null,
          killedWithSigkill: false,
        });
      }

      return new Promise<XctraceRunResult>((resolve) => {
        const spawnOpts: SpawnOptions = {
          detached: platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
          ...(opts?.cwd ? { cwd: opts.cwd } : {}),
        };

        let child: ReturnType<typeof spawn>;
        try {
          child = spawnImpl(command, args, spawnOpts);
        } catch (err) {
          resolve({
            exitCode: null,
            stdout: '',
            stderr: err instanceof Error ? err.message : String(err),
            timedOut: false,
            aborted: false,
            signalSent: null,
            killedWithSigkill: false,
          });
          return;
        }

        const stdoutChunks: Buffer[] = [];
        let stdoutBytes = 0;
        const stderrChunks: Buffer[] = [];
        let stderrBytes = 0;

        let settled = false;
        let terminating = false;
        let timedOut = false;
        let aborted = false;
        let signalSent: NodeJS.Signals | null = null;
        let killedWithSigkill = false;
        let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

        const cleanupTimersAndListeners = () => {
          if (timeoutTimer !== null) {
            clearTimeout(timeoutTimer);
            timeoutTimer = null;
          }
          if (signal) {
            signal.removeEventListener('abort', onAbort);
          }
        };

        const finish = (exitCode: number | null, extraStderr?: string) => {
          if (settled) return;
          settled = true;
          cleanupTimersAndListeners();
          const stdout = Buffer.concat(stdoutChunks).toString('utf8');
          const stderrBase = Buffer.concat(stderrChunks).toString('utf8');
          const stderr = extraStderr ? (stderrBase ? `${stderrBase}\n${extraStderr}` : extraStderr) : stderrBase;
          resolve({
            exitCode,
            stdout,
            stderr,
            timedOut,
            aborted,
            signalSent,
            killedWithSigkill,
          });
        };

        const initiateTermination = (reason: 'timeout' | 'abort') => {
          if (settled || terminating) return;
          terminating = true;
          if (reason === 'timeout') {
            timedOut = true;
          } else {
            aborted = true;
          }

          const pid = child.pid;
          if (pid === undefined) {
            finish(null, `Process terminated (${reason}) without pid`);
            return;
          }

          signalSent = flushSignal;
          sendSignalToProcessGroup(pid, flushSignal, platform, killImpl);

          // Never cleared on close: detached process-group members that ignore flushSignal
          // can outlive the leader, so the SIGKILL fallback must still reach the group.
          const killTimer = setTimeout(() => {
            if (!settled) {
              killedWithSigkill = true;
            }
            sendSignalToProcessGroup(pid, 'SIGKILL', platform, killImpl);
          }, killGraceMs);
          killTimer.unref?.();
        };

        const onAbort = () => {
          initiateTermination('abort');
        };

        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
        }

        if (timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0) {
          timeoutTimer = setTimeout(() => {
            initiateTermination('timeout');
          }, timeoutMs);
          timeoutTimer.unref?.();
        }

        child.stdout?.on('data', (chunk: Buffer | string) => {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
          if (stdoutBytes < MAX_STDOUT_BYTES) {
            const remaining = MAX_STDOUT_BYTES - stdoutBytes;
            stdoutChunks.push(buf.byteLength <= remaining ? buf : buf.subarray(0, remaining));
            stdoutBytes += Math.min(buf.byteLength, remaining);
          }
        });

        child.stderr?.on('data', (chunk: Buffer | string) => {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
          if (stderrBytes < MAX_STDERR_BYTES) {
            const remaining = MAX_STDERR_BYTES - stderrBytes;
            stderrChunks.push(buf.byteLength <= remaining ? buf : buf.subarray(0, remaining));
            stderrBytes += Math.min(buf.byteLength, remaining);
          }
        });

        child.on('error', (err) => {
          finish(null, err.message);
        });

        child.on('close', (code) => {
          finish(code);
        });
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Pure XML Helpers for Apple Instruments `xctrace export` Output
// ---------------------------------------------------------------------------

interface XmlElementNode {
  tag: string;
  attrs: Record<string, string>;
  text: string;
}

const ATTRIBUTE_REGEX = /([a-zA-Z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function parseXmlAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  ATTRIBUTE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTRIBUTE_REGEX.exec(rawAttrs)) !== null) {
    const key = match[1];
    const value = match[2] !== undefined ? match[2] : (match[3] ?? '');
    attrs[key] = value;
  }
  return attrs;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function stripNestedTags(xmlFragment: string): string {
  return decodeXmlEntities(xmlFragment.replace(/<[^>]+>/g, ' ').trim());
}

/**
 * Extracts available target schema names from `xcrun xctrace export --toc` XML.
 * Restricts results to `SUPPORTED_XCTRACE_SCHEMAS` in deterministic unique order.
 */
export function parseXctraceTocSchemas(tocXml: string): XctraceSchemaName[] {
  if (!tocXml || !tocXml.includes('<')) {
    return [];
  }

  // Prefer <run number="1"> if present; otherwise scan full TOC.
  const run1Match = /<run\b[^>]*\bnumber\s*=\s*(?:"1"|'1')[^>]*>([\s\S]*?)<\/run>/i.exec(tocXml);
  const scope = run1Match ? run1Match[1] : tocXml;

  const supportedSet = new Set<string>(SUPPORTED_XCTRACE_SCHEMAS);
  const found: XctraceSchemaName[] = [];
  const seen = new Set<string>();

  const tableTagRegex = /<table\b([^>]*?)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = tableTagRegex.exec(scope)) !== null) {
    const attrs = parseXmlAttributes(match[1]);
    const schema = attrs.schema?.trim();
    if (schema && supportedSet.has(schema) && !seen.has(schema)) {
      seen.add(schema);
      found.push(schema as XctraceSchemaName);
    }
  }

  return found;
}

/**
 * Parses all complete `<row>...</row>` blocks in an Instruments XML table,
 * recursively indexing nested `<tag id="N">` elements and resolving `<tag ref="N"/>`
 * deduplication references.
 */
function parseInstrumentsRows(xml: string): XmlElementNode[][] {
  if (!xml || !xml.includes('<row')) {
    return [];
  }

  const idTable = new Map<string, XmlElementNode>();
  const rows: XmlElementNode[][] = [];

  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
  // Matches either self-closing `<tag attrs/>` or paired `<tag attrs>inner</tag>`
  const elemPattern = '<([a-zA-Z_][\\w:-]*)(\\s[^<>]*?)?(?:\\/>|>([\\s\\S]*?)<\\/\\1>)';

  const scanFragment = (fragment: string, out: XmlElementNode[]): void => {
    const elemRegex = new RegExp(elemPattern, 'g');
    let elemMatch: RegExpExecArray | null;
    while ((elemMatch = elemRegex.exec(fragment)) !== null) {
      const tag = elemMatch[1].toLowerCase();
      const rawAttrs = elemMatch[2] ?? '';
      const rawInner = elemMatch[3] ?? '';
      const attrs = parseXmlAttributes(rawAttrs);
      const text = rawInner ? stripNestedTags(rawInner) : '';

      // Handle `<ref id="N"/>` or `<tag ref="N"/>` deduplication
      if (attrs.ref !== undefined) {
        const referenced = idTable.get(attrs.ref);
        if (referenced) {
          out.push({
            tag: tag === 'ref' ? referenced.tag : tag,
            attrs: { ...referenced.attrs, ...attrs },
            text: text || referenced.text,
          });
        }
        continue;
      }

      if (tag === 'ref' && attrs.id !== undefined) {
        const referenced = idTable.get(attrs.id);
        if (referenced) {
          out.push({ ...referenced });
        }
        continue;
      }

      const node: XmlElementNode = { tag, attrs, text };
      if (attrs.id !== undefined) {
        idTable.set(attrs.id, node);
      }
      out.push(node);

      if (rawInner && rawInner.includes('<')) {
        scanFragment(rawInner, out);
      }
    }
  };

  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const rowBody = rowMatch[1];
    const rowElements: XmlElementNode[] = [];
    scanFragment(rowBody, rowElements);

    if (rowElements.length > 0) {
      rows.push(rowElements);
    }
  }

  return rows;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parsePlainNumber(raw: string): number | null {
  const trimmed = raw.trim().replace(/,/g, '');
  if (!trimmed) return null;
  if (!/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(trimmed)) {
    return null;
  }
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parses a duration string with an explicit unit (`ns`, `us`/`µs`, `ms`, `s`/`sec`, `min`) into milliseconds.
 */
function parseDurationWithUnitMs(raw: string): number | null {
  const match = /^\s*([+-]?\d+(?:,\d{3})*(?:\.\d+)?)\s*(ns|µs|us|ms|sec|s|min)\b/i.exec(raw);
  if (!match) return null;
  const val = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(val)) return null;
  const unit = match[2].toLowerCase();
  switch (unit) {
    case 'ns':
      return val / 1_000_000;
    case 'µs':
    case 'us':
      return val / 1_000;
    case 'ms':
      return val;
    case 's':
    case 'sec':
      return val * 1_000;
    case 'min':
      return val * 60_000;
    default:
      return null;
  }
}

/**
 * Parses an Instruments duration element into milliseconds.
 * Apple Instruments stores bare numeric text in nanoseconds alongside human-readable `fmt`.
 */
function parseDurationElementMs(node: XmlElementNode): number | null {
  const text = node.text.trim();
  const fmt = (node.attrs.fmt ?? '').trim();

  // 1. Explicit unit inside element text (e.g. "1420 ms" or "1.42 s")
  if (text) {
    const fromTextUnit = parseDurationWithUnitMs(text);
    if (fromTextUnit !== null) return fromTextUnit;
  }

  // 2. Bare numeric text
  const rawNum = parsePlainNumber(text);
  if (rawNum !== null) {
    if (node.tag.endsWith('-ms')) {
      return rawNum;
    }
    if (fmt) {
      const fmtMs = parseDurationWithUnitMs(fmt);
      if (fmtMs !== null) {
        const asNsMs = rawNum / 1_000_000;
        // Standard Instruments XML: text is nanoseconds, fmt is formatted duration
        if (Math.abs(asNsMs - fmtMs) <= Math.max(Math.abs(fmtMs) * 0.05, 0.5)) {
          return asNsMs;
        }
        // Fixture where text is already in ms matching fmt
        if (Math.abs(rawNum - fmtMs) <= Math.max(Math.abs(fmtMs) * 0.05, 0.5)) {
          return rawNum;
        }
        return fmtMs;
      }
    }
    // Default Apple Instruments unit for duration/weight/time elements is nanoseconds
    return rawNum / 1_000_000;
  }

  // 3. Fallback to `fmt` attribute alone
  if (fmt) {
    const fromFmt = parseDurationWithUnitMs(fmt);
    if (fromFmt !== null) return fromFmt;
  }

  return null;
}

/**
 * Parses a memory size string with an explicit unit (`GiB`/`GB`, `MiB`/`MB`, `KiB`/`KB`, `B`) into MiB.
 */
function parseSizeWithUnitMb(raw: string): number | null {
  const match = /^\s*([+-]?\d+(?:,\d{3})*(?:\.\d+)?)\s*(gib|gb|mib|mb|kib|kb|bytes|byte|b)\b/i.exec(raw);
  if (!match) return null;
  const val = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(val)) return null;
  const unit = match[2].toLowerCase();
  switch (unit) {
    case 'gib':
    case 'gb':
      return val * 1024;
    case 'mib':
    case 'mb':
      return val;
    case 'kib':
    case 'kb':
      return val / 1024;
    case 'b':
    case 'byte':
    case 'bytes':
      return val / (1024 * 1024);
    default:
      return null;
  }
}

/**
 * Parses an Instruments size/memory element into megabytes (MiB).
 * Apple Instruments stores bare numeric text in bytes alongside human-readable `fmt`.
 */
function parseSizeElementMb(node: XmlElementNode): number | null {
  const text = node.text.trim();
  const fmt = (node.attrs.fmt ?? '').trim();

  if (text) {
    const fromTextUnit = parseSizeWithUnitMb(text);
    if (fromTextUnit !== null) return fromTextUnit;
  }

  const rawNum = parsePlainNumber(text);
  if (rawNum !== null) {
    if (node.tag.endsWith('-mb')) {
      return rawNum;
    }
    const asBytesMb = rawNum / (1024 * 1024);
    if (fmt) {
      const fmtMb = parseSizeWithUnitMb(fmt);
      if (fmtMb !== null) {
        if (Math.abs(asBytesMb - fmtMb) <= Math.max(Math.abs(fmtMb) * 0.05, 0.5)) {
          return asBytesMb;
        }
        if (Math.abs(rawNum - fmtMb) <= Math.max(Math.abs(fmtMb) * 0.05, 0.5)) {
          return rawNum;
        }
        return asBytesMb;
      }
    }
    return asBytesMb;
  }

  if (fmt) {
    return parseSizeWithUnitMb(fmt);
  }

  return null;
}

/**
 * Parses a percentage or ratio value (supports `%`, `ms/s` -> `/ 10`, or bare number).
 */
function parsePercentElement(node: XmlElementNode): number | null {
  const candidates = [node.text.trim(), (node.attrs.fmt ?? '').trim()].filter(Boolean);
  for (const raw of candidates) {
    // Apple Animation Hitches often reports hitch time ratio in "ms/s" (10 ms/s == 1.0%)
    const msPerSec = /^\s*([+-]?\d+(?:,\d{3})*(?:\.\d+)?)\s*ms\s*\/\s*s\b/i.exec(raw);
    if (msPerSec) {
      const val = Number(msPerSec[1].replace(/,/g, ''));
      if (Number.isFinite(val)) return val / 10;
    }
    const pct = /^\s*([+-]?\d+(?:,\d{3})*(?:\.\d+)?)\s*%/.exec(raw);
    if (pct) {
      const val = Number(pct[1].replace(/,/g, ''));
      if (Number.isFinite(val)) return val;
    }
    const plain = parsePlainNumber(raw);
    if (plain !== null) {
      return plain;
    }
  }
  return null;
}

/**
 * Parses an FPS value (supports `58.4 FPS`, `58.4 fps`, or bare number).
 */
function parseFpsElement(node: XmlElementNode): number | null {
  const candidates = [node.text.trim(), (node.attrs.fmt ?? '').trim()].filter(Boolean);
  for (const raw of candidates) {
    const fpsMatch = /^\s*([+-]?\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:fps|hz)?\s*$/i.exec(raw);
    if (fpsMatch) {
      const val = Number(fpsMatch[1].replace(/,/g, ''));
      if (Number.isFinite(val) && val >= 0 && val <= 240) {
        return val;
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Per-Schema Parsers
// ---------------------------------------------------------------------------

function parseTimeProfileTable(xml: string): number | null {
  const rows = parseInstrumentsRows(xml);
  if (rows.length === 0) return null;

  let maxExplicitCpu: number | null = null;
  let maxWeightDurationCpu: number | null = null;

  const bucketWeightsMs = new Map<number, number>();
  let minSampleMs = Infinity;
  let maxSampleMs = -Infinity;
  let totalWeightMs = 0;

  for (const row of rows) {
    let rowWeightMs: number | null = null;
    let rowDurationMs: number | null = null;
    let rowSampleMs: number | null = null;

    for (const node of row) {
      if (node.tag === 'cpu-percent' || node.tag === 'cpu-usage' || node.tag === 'cpu') {
        const cpu = parsePercentElement(node);
        if (cpu !== null && cpu >= 0) {
          maxExplicitCpu = maxExplicitCpu === null ? cpu : Math.max(maxExplicitCpu, cpu);
        }
      } else if (node.tag === 'weight') {
        const w = parseDurationElementMs(node);
        if (w !== null && w >= 0) rowWeightMs = w;
      } else if (node.tag === 'duration' || node.tag === 'interval') {
        const d = parseDurationElementMs(node);
        if (d !== null && d > 0) rowDurationMs = d;
      } else if (node.tag === 'sample-time' || node.tag === 'time' || node.tag === 'start-time') {
        const t = parseDurationElementMs(node);
        if (t !== null && t >= 0) rowSampleMs = t;
      }
    }

    if (rowWeightMs !== null && rowDurationMs !== null && rowDurationMs > 0) {
      const pct = (rowWeightMs / rowDurationMs) * 100;
      if (Number.isFinite(pct) && pct >= 0) {
        maxWeightDurationCpu =
          maxWeightDurationCpu === null ? pct : Math.max(maxWeightDurationCpu, pct);
      }
    }

    if (rowWeightMs !== null && rowSampleMs !== null) {
      totalWeightMs += rowWeightMs;
      minSampleMs = Math.min(minSampleMs, rowSampleMs);
      maxSampleMs = Math.max(maxSampleMs, rowSampleMs);
      const bucket = Math.floor(rowSampleMs / 1_000);
      bucketWeightsMs.set(bucket, (bucketWeightsMs.get(bucket) ?? 0) + rowWeightMs);
    }
  }

  if (maxExplicitCpu !== null) {
    return round2(maxExplicitCpu);
  }
  if (maxWeightDurationCpu !== null) {
    return round2(maxWeightDurationCpu);
  }
  if (bucketWeightsMs.size > 0 && totalWeightMs > 0) {
    const spanMs = maxSampleMs - minSampleMs;
    if (spanMs >= 1_000) {
      let peakBucketPct = 0;
      for (const wMs of bucketWeightsMs.values()) {
        peakBucketPct = Math.max(peakBucketPct, (wMs / 1_000) * 100);
      }
      return round2(peakBucketPct);
    }
    if (spanMs > 0) {
      return round2((totalWeightMs / spanMs) * 100);
    }
  }

  return null;
}

function parseAllocationsTable(xml: string): number | null {
  const rows = parseInstrumentsRows(xml);
  if (rows.length === 0) return null;

  let hasLifecycleEvents = false;
  for (const row of rows) {
    for (const node of row) {
      if (node.tag === 'event-type' || node.tag === 'action') {
        const v = (node.text || node.attrs.fmt || '').toLowerCase();
        if (v.includes('malloc') || v.includes('alloc') || v.includes('free') || v.includes('dealloc')) {
          hasLifecycleEvents = true;
          break;
        }
      }
    }
    if (hasLifecycleEvents) break;
  }

  let peakMb: number | null = null;
  let runningLiveMb = 0;

  for (const row of rows) {
    let rowSizeMb: number | null = null;
    let eventKind: 'alloc' | 'free' | null = null;

    for (const node of row) {
      if (
        node.tag === 'size' ||
        node.tag === 'bytes' ||
        node.tag === 'live-bytes' ||
        node.tag === 'resident-size' ||
        node.tag === 'dirty-size' ||
        node.tag === 'footprint' ||
        node.tag === 'memory' ||
        node.tag === 'peak-memory-mb'
      ) {
        const mb = parseSizeElementMb(node);
        if (mb !== null && mb >= 0) {
          rowSizeMb = rowSizeMb === null ? mb : Math.max(rowSizeMb, mb);
        }
      } else if (node.tag === 'event-type' || node.tag === 'action') {
        const v = (node.text || node.attrs.fmt || '').toLowerCase();
        if (v.includes('free') || v.includes('dealloc') || v.includes('release')) {
          eventKind = 'free';
        } else if (v.includes('malloc') || v.includes('alloc') || v.includes('retain')) {
          eventKind = 'alloc';
        }
      }
    }

    if (rowSizeMb === null) continue;

    if (hasLifecycleEvents && eventKind !== null) {
      if (eventKind === 'alloc') {
        runningLiveMb += rowSizeMb;
      } else {
        runningLiveMb = Math.max(0, runningLiveMb - rowSizeMb);
      }
      peakMb = peakMb === null ? runningLiveMb : Math.max(peakMb, runningLiveMb);
    } else {
      peakMb = peakMb === null ? rowSizeMb : Math.max(peakMb, rowSizeMb);
    }
  }

  return peakMb !== null ? round2(peakMb) : null;
}

function parseCoreAnimationFpsTable(xml: string): number | null {
  const rows = parseInstrumentsRows(xml);
  if (rows.length === 0) return null;

  const fpsSamples: number[] = [];
  for (const row of rows) {
    for (const node of row) {
      if (
        node.tag === 'fps' ||
        node.tag === 'frames-per-second' ||
        node.tag === 'core-animation-fps' ||
        node.tag === 'frame-rate'
      ) {
        const fps = parseFpsElement(node);
        if (fps !== null) {
          fpsSamples.push(fps);
        }
      } else if (node.tag === 'frame-duration') {
        const durMs = parseDurationElementMs(node);
        if (durMs !== null && durMs > 0) {
          const derived = Math.min(240, 1_000 / durMs);
          if (Number.isFinite(derived)) {
            fpsSamples.push(derived);
          }
        }
      }
    }
  }

  if (fpsSamples.length === 0) return null;
  const avg = fpsSamples.reduce((sum, v) => sum + v, 0) / fpsSamples.length;
  return round2(avg);
}

function parseHitchesTable(
  xml: string,
  durationSecHint?: number,
): { hitchRatioPercent: number | null; avgFps: number | null } {
  const rows = parseInstrumentsRows(xml);
  if (rows.length === 0) {
    return { hitchRatioPercent: null, avgFps: null };
  }

  const explicitRatios: number[] = [];
  const fpsSamples: number[] = [];
  let totalHitchDurationMs = 0;
  let hitchCount = 0;
  let totalWindowDurationMs = 0;
  let minStartMs = Infinity;
  let maxEndMs = -Infinity;

  for (const row of rows) {
    let rowHitchMs: number | null = null;
    let rowStartMs: number | null = null;

    for (const node of row) {
      if (
        node.tag === 'hitch-ratio' ||
        node.tag === 'hitch-ratio-percent' ||
        node.tag === 'hitch-time-ratio'
      ) {
        const ratio = parsePercentElement(node);
        if (ratio !== null && ratio >= 0 && ratio <= 100) {
          explicitRatios.push(ratio);
        }
      } else if (node.tag === 'hitch-duration') {
        const d = parseDurationElementMs(node);
        if (d !== null && d >= 0) {
          rowHitchMs = d;
          totalHitchDurationMs += d;
          hitchCount += 1;
        }
      } else if (node.tag === 'total-duration' || node.tag === 'window-duration') {
        const w = parseDurationElementMs(node);
        if (w !== null && w > 0) {
          totalWindowDurationMs += w;
        }
      } else if (node.tag === 'start-time' || node.tag === 'sample-time') {
        const t = parseDurationElementMs(node);
        if (t !== null && t >= 0) {
          rowStartMs = t;
        }
      } else if (
        node.tag === 'fps' ||
        node.tag === 'frames-per-second' ||
        node.tag === 'core-animation-fps'
      ) {
        const fps = parseFpsElement(node);
        if (fps !== null) fpsSamples.push(fps);
      }
    }

    if (rowStartMs !== null) {
      minStartMs = Math.min(minStartMs, rowStartMs);
      maxEndMs = Math.max(maxEndMs, rowStartMs + (rowHitchMs ?? 0));
    }
  }

  const avgFps =
    fpsSamples.length > 0
      ? round2(fpsSamples.reduce((s, v) => s + v, 0) / fpsSamples.length)
      : null;

  if (explicitRatios.length > 0) {
    const avgRatio = explicitRatios.reduce((s, v) => s + v, 0) / explicitRatios.length;
    return { hitchRatioPercent: round2(Math.min(100, Math.max(0, avgRatio))), avgFps };
  }

  if (hitchCount > 0) {
    let denomMs = totalWindowDurationMs;
    const spanMs = Number.isFinite(minStartMs) && maxEndMs > minStartMs ? maxEndMs - minStartMs : 0;
    const hintMs =
      durationSecHint !== undefined && Number.isFinite(durationSecHint) && durationSecHint > 0
        ? durationSecHint * 1_000
        : 0;
    if (denomMs <= 0) {
      denomMs = Math.max(spanMs, hintMs);
    }
    if (denomMs > 0) {
      const ratio = Math.min(100, Math.max(0, (totalHitchDurationMs / denomMs) * 100));
      return { hitchRatioPercent: round2(ratio), avgFps };
    }
  }

  return { hitchRatioPercent: null, avgFps };
}

function parseAppLaunchTable(xml: string): number | null {
  const rows = parseInstrumentsRows(xml);
  if (rows.length === 0) return null;

  let explicitTotalMs: number | null = null;
  let sumDurationMs = 0;
  let durationCount = 0;
  let minStartMs = Infinity;
  let maxEndMs = -Infinity;

  for (const row of rows) {
    let rowStartMs: number | null = null;
    let rowDurationMs: number | null = null;

    for (const node of row) {
      if (node.tag === 'cold-launch-ms' || node.tag === 'launch-duration' || node.tag === 'total-duration') {
        const ms = parseDurationElementMs(node);
        if (ms !== null && ms >= 0) {
          explicitTotalMs = explicitTotalMs === null ? ms : Math.max(explicitTotalMs, ms);
        }
      } else if (node.tag === 'duration' || node.tag === 'elapsed-time') {
        const ms = parseDurationElementMs(node);
        if (ms !== null && ms >= 0) {
          rowDurationMs = ms;
          sumDurationMs += ms;
          durationCount += 1;
        }
      } else if (node.tag === 'start-time' || node.tag === 'sample-time') {
        const ms = parseDurationElementMs(node);
        if (ms !== null && ms >= 0) {
          rowStartMs = ms;
        }
      }
    }

    if (rowStartMs !== null && rowDurationMs !== null) {
      minStartMs = Math.min(minStartMs, rowStartMs);
      maxEndMs = Math.max(maxEndMs, rowStartMs + rowDurationMs);
    }
  }

  if (explicitTotalMs !== null) {
    return round2(explicitTotalMs);
  }
  if (Number.isFinite(minStartMs) && maxEndMs > minStartMs) {
    return round2(maxEndMs - minStartMs);
  }
  if (durationCount > 0) {
    return round2(sumDurationMs);
  }

  return null;
}

// ---------------------------------------------------------------------------
// Public Pure XML Table Parser
// ---------------------------------------------------------------------------

export interface ParseXctraceXmlOptions {
  templateUsed?: string;
  coldLaunchMs?: number | null;
  tracePath?: string;
  durationSec?: number;
}

/**
 * Pure parser converting exported `xctrace` XML tables (keyed by schema name such as
 * `'time-profile'`, `'allocations'`, `'core-animation-fps'`, `'hitches'`, `'app-launch'`)
 * into `PerformanceMetrics`.
 *
 * Metrics not emitted by the selected template remain `null` so `evaluatePerformanceBudgets` skips them.
 */
export function parseXctraceXmlTables(
  tables: Record<string, string>,
  opts?: ParseXctraceXmlOptions,
): PerformanceMetrics {
  const baseColdLaunchMs =
    typeof opts?.coldLaunchMs === 'number' && Number.isFinite(opts.coldLaunchMs)
      ? opts.coldLaunchMs
      : null;

  const cpuPeakPercent =
    typeof tables['time-profile'] === 'string'
      ? parseTimeProfileTable(tables['time-profile'])
      : null;

  const peakMemoryMb =
    typeof tables.allocations === 'string' ? parseAllocationsTable(tables.allocations) : null;

  const caFps =
    typeof tables['core-animation-fps'] === 'string'
      ? parseCoreAnimationFpsTable(tables['core-animation-fps'])
      : null;

  const hitchesParsed =
    typeof tables.hitches === 'string'
      ? parseHitchesTable(tables.hitches, opts?.durationSec)
      : { hitchRatioPercent: null, avgFps: null };

  const parsedLaunchMs =
    typeof tables['app-launch'] === 'string' ? parseAppLaunchTable(tables['app-launch']) : null;

  const avgFps = caFps !== null ? caFps : hitchesParsed.avgFps;
  const hitchRatioPercent = hitchesParsed.hitchRatioPercent;
  const coldLaunchMs = parsedLaunchMs !== null ? parsedLaunchMs : baseColdLaunchMs;

  const metrics: PerformanceMetrics = {
    coldLaunchMs,
    peakMemoryMb,
    avgFps,
    hitchRatioPercent,
    cpuPeakPercent,
  };

  if (opts?.tracePath !== undefined) {
    metrics.tracePath = opts.tracePath;
  }
  if (opts?.templateUsed !== undefined) {
    metrics.templateUsed = opts.templateUsed;
  }

  return metrics;
}

// ---------------------------------------------------------------------------
// XctraceProfiler (`implements NativeProfiler`)
// ---------------------------------------------------------------------------

export interface XctraceProfilerOptions {
  runner?: XctraceProcessRunner;
  /** Override host platform (defaults to `process.platform` when using default runner). */
  platform?: NodeJS.Platform;
  /** Grace period in ms after `SIGINT` before `SIGKILL` fallback (default 5000). */
  killGraceMs?: number;
  /** Extra buffer in ms added to `durationSec` for `xctrace record` timeout (default 15000). */
  recordTimeoutBufferMs?: number;
  /** Timeout in ms for `xctrace export` commands (default 30000). */
  exportTimeoutMs?: number;
  /** Timeout in ms for `xctrace version` availability check (default 5000). */
  versionTimeoutMs?: number;
}

export class XctraceProfiler implements NativeProfiler {
  private readonly runner: XctraceProcessRunner;
  private readonly enforceDarwinPlatform: boolean;
  private readonly platform: NodeJS.Platform;
  private readonly killGraceMs: number;
  private readonly recordTimeoutBufferMs: number;
  private readonly exportTimeoutMs: number;
  private readonly versionTimeoutMs: number;

  constructor(opts?: XctraceProfilerOptions) {
    this.runner = opts?.runner ?? createDefaultXctraceProcessRunner({ platform: opts?.platform });
    this.platform = opts?.platform ?? process.platform;
    // When a custom runner is injected without an explicit platform override, allow cross-platform unit tests.
    this.enforceDarwinPlatform = opts?.platform !== undefined || opts?.runner === undefined;
    this.killGraceMs = opts?.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    this.recordTimeoutBufferMs = opts?.recordTimeoutBufferMs ?? DEFAULT_RECORD_TIMEOUT_BUFFER_MS;
    this.exportTimeoutMs = opts?.exportTimeoutMs ?? DEFAULT_EXPORT_TIMEOUT_MS;
    this.versionTimeoutMs = opts?.versionTimeoutMs ?? DEFAULT_VERSION_TIMEOUT_MS;
  }

  async isAvailable(): Promise<boolean> {
    if (this.enforceDarwinPlatform && this.platform !== 'darwin') {
      return false;
    }

    try {
      const res = await this.runner.run('xcrun', ['xctrace', 'version'], {
        timeoutMs: this.versionTimeoutMs,
        flushSignal: 'SIGTERM',
        killGraceMs: this.killGraceMs,
      });
      return res.exitCode === 0 && !res.timedOut && !res.aborted;
    } catch {
      return false;
    }
  }

  async profileSession(opts: {
    udid: string;
    pid: number | null;
    bundleId: string;
    template: string;
    durationSec: number;
    outTracePath: string;
    coldLaunchMs?: number | null;
    signal?: AbortSignal;
  }): Promise<PerformanceMetrics> {
    const templateUsed = opts.template?.trim() || DEFAULT_XCTRACE_TEMPLATE;
    const baseColdLaunchMs =
      typeof opts.coldLaunchMs === 'number' && Number.isFinite(opts.coldLaunchMs)
        ? opts.coldLaunchMs
        : null;
    const durationSec =
      Number.isFinite(opts.durationSec) && opts.durationSec > 0
        ? Math.max(1, Math.round(opts.durationSec))
        : 5;

    const gracefulFallback = (includeTracePath = false): PerformanceMetrics => ({
      coldLaunchMs: baseColdLaunchMs,
      peakMemoryMb: null,
      avgFps: null,
      hitchRatioPercent: null,
      cpuPeakPercent: null,
      templateUsed,
      ...(includeTracePath ? { tracePath: opts.outTracePath } : {}),
    });

    if (this.enforceDarwinPlatform && this.platform !== 'darwin') {
      return gracefulFallback(false);
    }

    if (opts.signal?.aborted) {
      return gracefulFallback(false);
    }

    const isAppLaunch = templateUsed.toLowerCase() === 'app launch';
    let recordArgs: string[];

    if (isAppLaunch) {
      if (!opts.bundleId || !opts.bundleId.trim()) {
        return gracefulFallback(false);
      }
      recordArgs = [
        'xctrace',
        'record',
        '--template',
        'App Launch',
        '--device',
        opts.udid,
        '--time-limit',
        `${durationSec}s`,
        '--output',
        opts.outTracePath,
        '--launch',
        '--',
        opts.bundleId,
      ];
    } else {
      if (opts.pid === null || !Number.isFinite(opts.pid) || opts.pid <= 0) {
        return gracefulFallback(false);
      }
      recordArgs = [
        'xctrace',
        'record',
        '--template',
        templateUsed,
        '--device',
        opts.udid,
        '--time-limit',
        `${durationSec}s`,
        '--output',
        opts.outTracePath,
        '--attach',
        String(Math.trunc(opts.pid)),
      ];
    }

    // Best-effort ensure parent directory exists and clear any stale .trace bundle on real runs
    if (this.enforceDarwinPlatform) {
      try {
        mkdirSync(path.dirname(opts.outTracePath), { recursive: true });
      } catch {
        // Ignore directory creation errors (e.g. mock paths)
      }
      try {
        rmSync(opts.outTracePath, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors (e.g. mock paths)
      }
    }

    let recordResult: XctraceRunResult;
    try {
      recordResult = await this.runner.run('xcrun', recordArgs, {
        timeoutMs: durationSec * 1_000 + this.recordTimeoutBufferMs,
        signal: opts.signal,
        flushSignal: 'SIGINT',
        killGraceMs: this.killGraceMs,
      });
    } catch {
      return gracefulFallback(false);
    }

    // If xctrace failed cleanly (not a SIGINT flush timeout), degrade gracefully
    if (recordResult.exitCode !== 0 && !recordResult.timedOut) {
      return gracefulFallback(false);
    }

    // Export schema TOC to discover available tables
    let tocResult: XctraceRunResult;
    try {
      tocResult = await this.runner.run(
        'xcrun',
        ['xctrace', 'export', '--input', opts.outTracePath, '--toc'],
        {
          timeoutMs: this.exportTimeoutMs,
          signal: opts.signal,
          flushSignal: 'SIGTERM',
          killGraceMs: this.killGraceMs,
        },
      );
    } catch {
      return gracefulFallback(true);
    }

    if (tocResult.exitCode !== 0 || !tocResult.stdout.trim()) {
      return gracefulFallback(true);
    }

    const schemas = parseXctraceTocSchemas(tocResult.stdout);
    if (schemas.length === 0) {
      return gracefulFallback(true);
    }

    const exportedTables: Record<string, string> = {};
    for (const schema of schemas) {
      if (opts.signal?.aborted) {
        break;
      }
      const xpath = `/trace-toc/run[@number="1"]/data/table[@schema="${schema}"]`;
      try {
        const tableRes = await this.runner.run(
          'xcrun',
          ['xctrace', 'export', '--input', opts.outTracePath, '--xpath', xpath],
          {
            timeoutMs: this.exportTimeoutMs,
            signal: opts.signal,
            flushSignal: 'SIGTERM',
            killGraceMs: this.killGraceMs,
          },
        );
        if (tableRes.exitCode === 0 && tableRes.stdout.trim().length > 0) {
          exportedTables[schema] = tableRes.stdout;
        }
      } catch {
        // Skip failed individual table exports without crashing
      }
    }

    return parseXctraceXmlTables(exportedTables, {
      templateUsed,
      coldLaunchMs: baseColdLaunchMs,
      tracePath: opts.outTracePath,
      durationSec,
    });
  }
}
