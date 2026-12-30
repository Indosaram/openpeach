/**
 * The running app of a Studio: one build queue shared by every way the source can change (API edits,
 * undo, quick mods, templates and files saved outside Studio), plus the activity log and the build
 * state that pages and agents read.
 */

import { createSerialQueue } from './serial-queue.ts';
import {
  computeSwiftLiteralPatch,
  SwiftStatePreservationStore,
  type SwiftLiteralChange,
} from '../../core/src/swift-live-patch.ts';

export type StudioActivitySource = 'mcp' | 'cli' | 'studio' | 'external';

export interface StudioDiagnostic {
  file: string;
  line: number;
  column: number;
  message: string;
}

export interface StudioEditStat {
  path: string;
  added: number;
  removed: number;
}

export interface StudioBuildState {
  /** `failed` means the source on disk does not build; a change that was rolled back does not count. */
  status: 'ok' | 'building' | 'failed';
  /** Version of the app being served: 0 at start, then the version of the last `swiftwasm_reload`. */
  version: number;
  error?: string;
  diagnostics?: StudioDiagnostic[];
  startedAt?: number;
}

export interface StudioActivity {
  id: string;
  source: StudioActivitySource;
  label: string;
  status: 'building' | 'done' | 'failed';
  files: string[];
  editStats?: StudioEditStat[];
  error?: string;
  diagnostics?: StudioDiagnostic[];
  startedAt: number;
  durationMs?: number;
}

export interface StudioLiveOptions {
  /** Hash of the sources the app being served at start was built from. */
  builtSourceHash: string | null;
  /** Compiles the project and serves the result; resolves once clients were told to reload. */
  build(changedFile: string): Promise<{ version: number; sourceHash: string }>;
  /** Hash of the sources on disk, or null when they cannot be read as a project. */
  readSourceHash(): string | null;
  /** Optional zero-recompile literal hot-patch callback when only plain SwiftUI body literals changed. */
  onLiteralPatch?(changes: readonly SwiftLiteralChange[], file: string): Promise<void> | void;
  onActivity?(activity: StudioActivity): void;
  onStateChange?(): void;
}

export interface StudioChange {
  id: string;
  source: StudioActivitySource;
  label: string;
  files: string[];
  editStats?: StudioEditStat[];
}

/** A change that did not build. */
export class StudioBuildFailure extends Error {
  readonly diagnostics: StudioDiagnostic[] | undefined;
  /** Set when the source could not be put back, because it changed again during the build. */
  readonly rollbackError: unknown;

  constructor(cause: unknown, rollbackError?: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'StudioBuildFailure';
    this.diagnostics = readDiagnostics(cause);
    this.rollbackError = rollbackError;
  }
}

/** The errors of a compiler failure, or undefined when the build failed for another reason. */
function readDiagnostics(err: unknown): StudioDiagnostic[] | undefined {
  if (!(err instanceof Error) || !('diagnostics' in err) || !Array.isArray(err.diagnostics)) return undefined;
  const errors = (err.diagnostics as Array<StudioDiagnostic & { severity: string }>).filter(
    (diagnostic) => diagnostic.severity === 'error'
  );
  if (errors.length === 0) return undefined;
  return errors.map(({ file, line, column, message }) => ({ file, line, column, message }));
}

const MAX_ACTIVITIES = 50;

export class StudioLive {
  private readonly options: StudioLiveOptions;
  private readonly log: StudioActivity[] = [];
  private state: StudioBuildState = { status: 'ok', version: 0 };
  /** Hash of the sources whose build result is known, so a file event for them needs no build. */
  private settledHash: string | null;
  private readonly externalFiles = new Set<string>();
  private queuedExternalBuild: Promise<void> | null = null;

  constructor(options: StudioLiveOptions) {
    this.options = options;
    this.settledHash = options.builtSourceHash;
  }

  get build(): StudioBuildState {
    return this.state;
  }

  /** Oldest first. */
  get activities(): readonly StudioActivity[] {
    return this.log;
  }

  /** Whether the app being served was built from the sources on disk. */
  isCurrent(): boolean {
    return this.state.status === 'ok' && this.settledHash !== null && this.options.readSourceHash() === this.settledHash;
  }

  /** Preserves structural SwiftUI @State, navigation, tab & sheet snapshots across reloads. */
  readonly statePreservation = new SwiftStatePreservationStore();

  /**
   * Attempts a zero-recompile literal patch when only plain literals in a SwiftUI view body changed.
   * Returns the applied changes when patched without invoking the Swift compiler, or `null` when
   * a full build is required.
   */
  async tryFastLiteralPatch(
    file: string,
    beforeSource: string,
    afterSource: string
  ): Promise<readonly SwiftLiteralChange[] | null> {
    if (!this.options.onLiteralPatch) return null;
    const patch = computeSwiftLiteralPatch(beforeSource, afterSource);
    if (!patch.eligible || patch.changes.length === 0) return null;
    await this.options.onLiteralPatch(patch.changes, file);
    const nextHash = this.options.readSourceHash();
    if (nextHash !== null) this.settledHash = nextHash;
    return patch.changes;
  }

  /** Runs jobs that touch the source or build it one after another, in the order they were asked for. */
  readonly exclusive = createSerialQueue();

  /**
   * Builds the change that was just written to disk and records it as one activity. Call it inside
   * `exclusive`. `commit` runs once the build is good, `rollback` puts the source back otherwise.
   */
  async buildChange(
    change: StudioChange,
    handlers: { commit?: () => void; rollback?: () => void } = {}
  ): Promise<void> {
    const before = this.state;
    const sourceHash = this.options.readSourceHash();
    const startedAt = Date.now();
    const activity: StudioActivity = { ...change, status: 'building', startedAt };
    this.record(activity);
    this.setState({ status: 'building', version: before.version, startedAt });

    try {
      const built = await this.options.build(change.files[0] ?? '');
      this.settledHash = built.sourceHash;
      handlers.commit?.();
      this.setState({ status: 'ok', version: built.version });
      this.record({ ...activity, status: 'done', durationMs: Date.now() - startedAt });
    } catch (err) {
      const failure = this.settleFailure(err, handlers.rollback, before, sourceHash);
      this.record({
        ...activity,
        status: 'failed',
        error: failure.message,
        ...(failure.diagnostics ? { diagnostics: failure.diagnostics } : {}),
        durationMs: Date.now() - startedAt,
      });
      throw failure;
    }
  }

  private settleFailure(
    err: unknown,
    rollback: (() => void) | undefined,
    before: StudioBuildState,
    sourceHash: string | null
  ): StudioBuildFailure {
    let rollbackError: unknown;
    if (rollback) {
      try {
        rollback();
        this.setState(before);
        return new StudioBuildFailure(err);
      } catch (rollbackFailure) {
        rollbackError = rollbackFailure;
      }
    }
    const failure = new StudioBuildFailure(err, rollbackError);
    // Only a compiler error is certain to come back for the same sources.
    this.settledHash = failure.diagnostics ? sourceHash : null;
    this.setState({
      status: 'failed',
      version: before.version,
      error: failure.message,
      ...(failure.diagnostics ? { diagnostics: failure.diagnostics } : {}),
    });
    return failure;
  }

  /** Shows a change that the caller was told to wait for, also while it is still in the queue. */
  announce(change: StudioChange): void {
    if (this.log.some((entry) => entry.id === change.id)) return;
    this.record({ ...change, status: 'building', startedAt: Date.now() });
  }

  /** Records a change that the caller was told to wait for but that never came to a build. */
  recordWithoutBuild(change: StudioChange, error?: string): void {
    const outcome = error === undefined ? { status: 'done' as const } : { status: 'failed' as const, error };
    this.record({ ...change, ...outcome, startedAt: Date.now(), durationMs: 0 });
  }

  /**
   * Queues a build for files saved outside Studio. Saves that arrive before that build starts share
   * it, and sources whose result is already known are not built again.
   */
  externalChange(files: string[], isStudioWrite: (file: string) => boolean = () => false): Promise<void> {
    for (const file of files) this.externalFiles.add(file);
    this.queuedExternalBuild ??= this.exclusive(async () => {
      this.queuedExternalBuild = null;
      const saved = [...this.externalFiles];
      this.externalFiles.clear();
      const hash = this.options.readSourceHash();
      if (hash !== null && hash === this.settledHash) return;
      const outside = saved.filter((name) => !isStudioWrite(name));
      const changed = outside.length > 0 ? outside : saved;
      try {
        await this.buildChange({
          id: crypto.randomUUID(),
          source: 'external',
          label: `${changed.length === 1 ? changed[0] : `${changed.length} files`} changed on disk`,
          files: changed,
        });
      } catch (err) {
        // Nobody waits for this build: its failure is in the activity log and the build state.
        if (!(err instanceof StudioBuildFailure)) throw err;
      }
    });
    return this.queuedExternalBuild;
  }

  private record(activity: StudioActivity): void {
    const index = this.log.findIndex((entry) => entry.id === activity.id);
    if (index === -1) this.log.push(activity);
    else this.log[index] = activity;
    if (this.log.length > MAX_ACTIVITIES) {
      // Somebody may be waiting for a change that is still building.
      const oldestFinished = this.log.findIndex((entry) => entry.status !== 'building');
      if (oldestFinished !== -1) this.log.splice(oldestFinished, 1);
    }
    this.options.onActivity?.(activity);
  }

  private setState(state: StudioBuildState): void {
    this.state = state;
    this.options.onStateChange?.();
  }
}
