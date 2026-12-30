/**
 * How the MCP server and the `openpeach studio <command>` CLI talk to a running Studio: finding it,
 * calling its API, and putting its answers into words.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STUDIO_KEY_HEADER, STUDIO_KEY_PARAM } from './studio-access.ts';
import type {
  StudioActivity,
  StudioActivitySource,
  StudioBuildState,
  StudioDiagnostic,
  StudioEditStat,
} from './studio-live.ts';
import type { StudioPreviewActionRequest, StudioPreviewCapture } from './studio-server.ts';

export const DEFAULT_STUDIO_PORT = 4173;
const DEFAULT_STUDIO_URL = `http://127.0.0.1:${DEFAULT_STUDIO_PORT}`;
/** Overrides where running Studios leave their records. */
export const STUDIO_RECORDS_DIR_ENV = 'OPENPEACH_STUDIO_RECORDS_DIR';
const PROBE_TIMEOUT_MS = 3_000;
const ACTIVITY_POLL_MS = 500;
const START_HINT = 'Start one with: openpeach studio <project-dir>';

export interface StudioStatus {
  projectDir: string;
  appName: string;
  device: string;
  url: string;
  lanUrl: string | null;
  files: string[];
  canUndo: boolean;
  undoDepth: number;
  undoLabel: string | null;
  previewTabs: number;
  build: StudioBuildState;
  activities: StudioActivity[];
}

export interface StudioFile {
  path: string;
  content: string;
  hash: string;
}

export type StudioEditRequest =
  | { path: string; content: string }
  | { path: string; oldText: string; newText: string };

export interface StudioChangeResult {
  activityId: string;
  /** Set when the build was still running after `waitMs`. */
  building?: true;
  label?: string | null;
  editedPaths?: string[];
  editStats?: StudioEditStat[];
  restoredPaths?: string[];
  build?: StudioBuildState;
  undoDepth?: number;
}

export interface StudioChangeOptions {
  source: StudioActivitySource;
  waitMs: number;
}

/** An answer from Studio that says no, or no answer at all (`status` 0). */
export class StudioRequestError extends Error {
  readonly code: string;
  readonly status: number;
  readonly diagnostics: StudioDiagnostic[];
  readonly rolledBack: boolean;

  constructor(
    message: string,
    details: { code: string; status: number; diagnostics?: StudioDiagnostic[]; rolledBack?: boolean }
  ) {
    super(message);
    this.name = 'StudioRequestError';
    this.code = details.code;
    this.status = details.status;
    this.diagnostics = details.diagnostics ?? [];
    this.rolledBack = details.rolledBack ?? false;
  }
}

interface StudioFailureBody {
  code?: string;
  error?: string;
  diagnostics?: StudioDiagnostic[];
  rolledBack?: boolean;
}

export class StudioClient {
  readonly url: string;
  private readonly key: string | null;

  constructor(url: string, key: string | null = null) {
    this.url = url;
    this.key = key;
  }

  private async request<T>(method: string, route: string, body?: unknown, timeoutMs?: number): Promise<T> {
    let response: Response;
    let payload: unknown;
    try {
      response = await fetch(`${this.url}/api/studio/${route}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(this.key ? { [STUDIO_KEY_HEADER]: this.key } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(timeoutMs) }),
      });
      payload = await response.json();
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new StudioRequestError(`No Studio answers at ${this.url} (${reason}). ${START_HINT}`, {
        code: 'unreachable',
        status: 0,
      });
    }
    const failure = payload as StudioFailureBody & { ok?: boolean };
    if (!response.ok || failure.ok !== true) {
      throw new StudioRequestError(failure.error ?? `Studio answered HTTP ${response.status}`, {
        ...failure,
        code: failure.code ?? 'failed',
        status: response.status,
      });
    }
    return payload as T;
  }

  async status(timeoutMs?: number): Promise<StudioStatus> {
    const status = await this.request<StudioStatus & { studioMode?: boolean; access?: string }>(
      'GET',
      'status',
      undefined,
      timeoutMs
    );
    if (status.studioMode !== true) {
      throw new StudioRequestError(`${this.url} is not a Studio. ${START_HINT}`, { code: 'not_studio', status: 200 });
    }
    if (status.access !== 'full') {
      throw new StudioRequestError(
        `${this.url} only lets this client play the app. Use the Studio URL with its ?${STUDIO_KEY_PARAM}=... part.`,
        { code: 'forbidden', status: 403 }
      );
    }
    return status;
  }

  read(filePath: string): Promise<StudioFile> {
    return this.request('GET', `file?path=${encodeURIComponent(filePath)}`);
  }

  edit(edits: StudioEditRequest[], options: StudioChangeOptions & { label?: string }): Promise<StudioChangeResult> {
    return this.request('POST', 'edit', { edits, ...options });
  }

  undo(options: StudioChangeOptions): Promise<StudioChangeResult> {
    return this.request('POST', 'undo', options);
  }

  preview(request: StudioPreviewActionRequest): Promise<StudioPreviewCapture> {
    return this.request('POST', 'preview', request);
  }

  /** Waits for a change that was still building, and fails the way the change itself would have. */
  async finish(change: StudioChangeResult): Promise<StudioChangeResult> {
    if (!change.building) return change;
    for (;;) {
      const status = await this.status();
      const activity = status.activities.find((entry) => entry.id === change.activityId);
      if (!activity) {
        throw new StudioRequestError(
          `Studio at ${this.url} no longer knows change ${change.activityId}; it was probably restarted. Read the files to see whether the change is there.`,
          { code: 'activity_lost', status: 0 }
        );
      }
      if (activity.status === 'failed') {
        throw new StudioRequestError(activity.error ?? 'The change failed', {
          code: 'build_failed',
          status: 422,
          diagnostics: activity.diagnostics,
          rolledBack: status.build.status !== 'failed',
        });
      }
      if (activity.status === 'done') {
        return {
          activityId: activity.id,
          label: activity.label,
          editedPaths: activity.files,
          editStats: activity.editStats,
          build: status.build,
          undoDepth: status.undoDepth,
        };
      }
      await Bun.sleep(ACTIVITY_POLL_MS);
    }
  }
}

// ---------------------------------------------------------------------------
// Finding a running Studio
// ---------------------------------------------------------------------------

interface StudioRecord {
  pid: number;
  url: string;
  key: string;
  projectDir: string;
}

function recordsDir(): string {
  return process.env[STUDIO_RECORDS_DIR_ENV] ?? path.join(os.homedir(), '.cache', 'openpeach', 'studios');
}

/** Lets MCP and the CLI find this Studio; the returned function takes the record away again. */
export function writeStudioRecord(record: StudioRecord): () => void {
  const dir = recordsDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${record.pid}.json`);
  // The record holds the key, so only this user may read it.
  fs.writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
  return () => fs.rmSync(file, { force: true });
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err instanceof Error && 'code' in err && err.code === 'EPERM';
  }
}

function readStudioRecords(): StudioRecord[] {
  const dir = recordsDir();
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((name) => {
    if (!name.endsWith('.json')) return [];
    const file = path.join(dir, name);
    let record: StudioRecord;
    try {
      record = JSON.parse(fs.readFileSync(file, 'utf8')) as StudioRecord;
    } catch {
      // Being written or taken away right now.
      return [];
    }
    if (isProcessAlive(record.pid)) return [record];
    fs.rmSync(file, { force: true });
    return [];
  });
}

function realPath(dir: string): string {
  return fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir);
}

function parseStudioUrl(raw: string): { origin: string; key: string | null } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new StudioRequestError(`Invalid Studio URL "${raw}". Expected something like ${DEFAULT_STUDIO_URL}`, {
      code: 'invalid',
      status: 0,
    });
  }
  return { origin: url.origin, key: url.searchParams.get(STUDIO_KEY_PARAM) };
}

/**
 * The Studio to talk to: `studioUrl` if given, else a running one that left a record, else whatever
 * listens on the default port. Among several, the one whose project holds `cwd` wins.
 */
export async function findStudio(options: { studioUrl?: string; cwd?: string } = {}): Promise<StudioClient> {
  const records = readStudioRecords();
  if (options.studioUrl) {
    const { origin, key } = parseStudioUrl(options.studioUrl);
    const known = records.find((record) => record.url === origin);
    const client = new StudioClient(origin, key ?? known?.key ?? null);
    await client.status(PROBE_TIMEOUT_MS);
    return client;
  }

  const probed = await Promise.all(
    records.map(async (record) => {
      const client = new StudioClient(record.url, record.key);
      try {
        const { projectDir } = await client.status(PROBE_TIMEOUT_MS);
        return projectDir === record.projectDir ? [{ client, projectDir }] : [];
      } catch (err) {
        if (err instanceof StudioRequestError) return [];
        throw err;
      }
    })
  );
  const running = probed.flat();
  const only = running.length === 1 ? running[0] : undefined;
  if (only) return only.client;
  if (running.length > 1) {
    const norm = (p: string) => {
      const rp = realPath(p);
      const folded = process.platform === 'win32' ? rp.toLowerCase() : rp;
      return folded.endsWith(path.sep) ? folded : folded + path.sep;
    };
    const cwd = norm(options.cwd ?? process.cwd());
    const holding = running
      .filter(({ projectDir }) => cwd.startsWith(norm(projectDir)))
      .sort((a, b) => b.projectDir.length - a.projectDir.length)[0];
    if (holding) return holding.client;
    const list = running.map(({ client, projectDir }) => `  ${client.url}  ${projectDir}`).join('\n');
    throw new StudioRequestError(`Several Studios are running. Pick one with --studio <url>:\n${list}`, {
      code: 'ambiguous',
      status: 0,
    });
  }

  const fallback = new StudioClient(DEFAULT_STUDIO_URL);
  try {
    await fallback.status(PROBE_TIMEOUT_MS);
  } catch (err) {
    if (!(err instanceof StudioRequestError) || err.code === 'forbidden') throw err;
    throw new StudioRequestError(`No running Studio found. ${START_HINT}`, { code: 'unreachable', status: 0 });
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// Wording shared by MCP and the CLI
// ---------------------------------------------------------------------------

const LISTED_ACTIVITIES = 10;

function formatDiagnostics(diagnostics: readonly StudioDiagnostic[]): string[] {
  return diagnostics.map(({ file, line, column, message }) => `  ${file}:${line}:${column}: ${message}`);
}

function formatStats(stats: readonly StudioEditStat[]): string {
  return stats.map(({ path: file, added, removed }) => `${file} +${added} -${removed}`).join(', ');
}

function formatBuild(build: StudioBuildState): string[] {
  if (build.status === 'failed') {
    const details = build.diagnostics ? formatDiagnostics(build.diagnostics) : [`  ${build.error ?? 'unknown error'}`];
    return [`Build: failed; the app still runs version ${build.version}`, ...details];
  }
  return [`Build: ${build.status}, version ${build.version}`];
}

export function formatStudioStatus(status: StudioStatus): string {
  const recent = status.activities.slice(-LISTED_ACTIVITIES).reverse();
  return [
    `Studio: ${status.url}`,
    `Project: ${status.projectDir} (${status.appName}, ${status.device})`,
    ...formatBuild(status.build),
    status.previewTabs > 0
      ? `Preview tabs: ${status.previewTabs}`
      : `Preview tabs: none. Open ${status.url} in a browser to take screenshots and tap.`,
    status.undoLabel === null ? 'Undo: nothing to undo' : `Undo: "${status.undoLabel}" (${status.undoDepth} in total)`,
    // The entries of an asset catalog would bury the sources; --json has them all.
    `Files: ${status.files.filter((file) => !file.includes('.xcassets/')).join(', ')}`,
    ...(recent.length > 0 ? ['Recent changes:'] : []),
    ...recent.flatMap((activity) => [
      `  [${activity.status}] ${activity.label} (${activity.source}, id ${activity.id})`,
      ...(activity.diagnostics ? formatDiagnostics(activity.diagnostics).map((line) => `  ${line}`) : []),
    ]),
  ].join('\n');
}

export function formatStudioChange(verb: 'Changed' | 'Undone', change: StudioChangeResult): string {
  if (change.building) {
    return `Still building. Check the status for activity ${change.activityId} to see how it ends.`;
  }
  const stats = change.editStats ?? [];
  const running = change.build ? ` The app now runs version ${change.build.version}.` : '';
  if (stats.length === 0) return `Nothing changed: the files already have this content.${running}`;
  const subject = verb === 'Undone' && change.label ? `"${change.label}" (${formatStats(stats)})` : formatStats(stats);
  return `${verb}: ${subject}.${running}`;
}

export function formatStudioError(err: unknown): string {
  if (!(err instanceof StudioRequestError)) return err instanceof Error ? err.message : String(err);
  if (err.diagnostics.length === 0) {
    return err.rolledBack ? `${err.message}\nThe source was put back and the app was left as it was.` : err.message;
  }
  const outcome = err.rolledBack
    ? 'The change does not build, so the source was put back and the app was left as it was:'
    : 'The source does not build:';
  const conflict = err.code === 'conflict' ? [err.message] : [];
  return [outcome, ...formatDiagnostics(err.diagnostics), ...conflict].join('\n');
}

/** What the app shows, for a caller that may not be able to look at the picture. */
export function formatStudioCapture(capture: StudioPreviewCapture): string {
  const version = capture.version === undefined ? 'The app' : `App version ${capture.version}`;
  return capture.texts.length > 0
    ? `${version} shows: ${capture.texts.map((text) => JSON.stringify(text)).join(', ')}`
    : `${version} shows no text.`;
}
