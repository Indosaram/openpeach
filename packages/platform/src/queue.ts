/**
 * @openpeach/platform — Durable Async Job Queue & Live NDJSON Stream Dispatcher
 *
 * - Persists jobs in SQLite (`status: 'queued'`) before returning 202.
 * - Background dispatcher enforces `maxConcurrency`, retries transient worker
 *   failures with exponential backoff up to `maxAttempts`, and supports
 *   in-flight / queued cancellation (`cancel(jobId)`).
 * - Streams upstream worker NDJSON chunks incrementally (no full-body buffering)
 *   to all connected SSE/NDJSON subscribers, while decrypting per-tenant Apple
 *   signing credentials in memory ONLY for `mode === 'testflight'`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { packFilteredProjectArchive } from '../../qa/src/archive.ts';
import type { NativeJobRecord, PlatformStore } from './store.ts';

export interface PlatformJobQueueOptions {
  store: PlatformStore;
  dataDir: string;
  sourcesDir: string;
  workerUrl?: string;
  workerToken?: string;
  maxConcurrency?: number;
  pollIntervalMs?: number;
  retryBaseDelayMs?: number;
  onTraceEvent?: (evt: Record<string, unknown>) => void;
}

interface JobStreamChannel {
  history: string[];
  listeners: Set<(line: string) => void>;
  closed: boolean;
  abortController: AbortController;
}

export class PlatformJobQueue {
  private readonly store: PlatformStore;
  private readonly dataDir: string;
  private readonly sourcesDir: string;
  private readonly workerUrl?: string;
  private readonly workerToken?: string;
  private readonly maxConcurrency: number;
  private readonly retryBaseDelayMs: number;
  private readonly onTraceEvent?: (evt: Record<string, unknown>) => void;
  private readonly channels = new Map<string, JobStreamChannel>();
  private activeCount = 0;
  private stopped = false;
  private readonly pollTimer: ReturnType<typeof setInterval>;

  constructor(opts: PlatformJobQueueOptions) {
    this.store = opts.store;
    this.dataDir = opts.dataDir;
    this.sourcesDir = opts.sourcesDir;
    this.workerUrl = opts.workerUrl?.replace(/\/+$/, '');
    this.workerToken = opts.workerToken;
    this.maxConcurrency = Math.max(1, opts.maxConcurrency ?? 2);
    this.retryBaseDelayMs = Math.max(25, opts.retryBaseDelayMs ?? 150);
    this.onTraceEvent = opts.onTraceEvent;

    this.pollTimer = setInterval(() => {
      this.pump();
    }, opts.pollIntervalMs ?? 50);
    this.pollTimer.unref?.();
  }

  private getOrCreateChannel(jobId: string): JobStreamChannel {
    let ch = this.channels.get(jobId);
    if (!ch) {
      ch = {
        history: [],
        listeners: new Set(),
        closed: false,
        abortController: new AbortController(),
      };
      this.channels.set(jobId, ch);
    }
    return ch;
  }

  private publish(jobId: string, line: string): void {
    const ch = this.getOrCreateChannel(jobId);
    ch.history.push(line);
    for (const listener of ch.listeners) {
      listener(line);
    }
  }

  private closeChannel(jobId: string): void {
    const ch = this.getOrCreateChannel(jobId);
    ch.closed = true;
    for (const listener of ch.listeners) {
      listener('');
    }
    ch.listeners.clear();
  }

  enqueue(job: NativeJobRecord): NativeJobRecord {
    this.store.saveNativeJob(job);
    if (this.onTraceEvent) {
      this.onTraceEvent({
        action: 'Enqueue',
        jobId: job.id,
        mode: job.mode,
        status: job.status,
        activeCount: this.activeCount,
        maxConcurrency: this.maxConcurrency,
      });
    }
    this.publish(
      job.id,
      JSON.stringify({
        type: 'phase',
        phase: 'upload',
        message: `Queued native ${job.mode} job (${job.id})`,
        timestampMs: Date.now(),
      })
    );
    queueMicrotask(() => this.pump());
    return job;
  }

  async cancel(jobId: string): Promise<NativeJobRecord | null> {
    const current = this.store.getNativeJob(jobId);
    if (!current) return null;
    if (current.status === 'completed' || current.status === 'failed' || current.status === 'cancelled') {
      return current;
    }

    const cancelled: NativeJobRecord = {
      ...current,
      status: 'cancelled',
      error: 'Job cancelled by tenant',
      completedAt: Date.now(),
    };
    this.store.saveNativeJob(cancelled);
    if (this.onTraceEvent) {
      this.onTraceEvent({
        action: 'CancelJob',
        jobId,
        mode: current.mode,
        status: 'cancelled',
        workerJobId: current.workerJobId ?? null,
        activeCount: this.activeCount,
        maxConcurrency: this.maxConcurrency,
      });
    }

    const ch = this.channels.get(jobId);
    ch?.abortController.abort(new Error('Job cancelled by tenant'));

    if (current.workerJobId && this.workerUrl && this.workerToken) {
      void fetch(`${this.workerUrl}/v1/jobs/${current.workerJobId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${this.workerToken}` },
      }).catch(() => {});
    }

    this.publish(
      jobId,
      JSON.stringify({
        type: 'error',
        phase: 'build',
        message: 'Job cancelled by tenant',
        timestampMs: Date.now(),
      })
    );
    this.closeChannel(jobId);
    return cancelled;
  }

  createNdjsonStream(jobId: string): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    const ch = this.getOrCreateChannel(jobId);
    const existing = this.store.getNativeJob(jobId);
    const alreadyTerminal =
      existing !== null &&
      (existing.status === 'completed' ||
        existing.status === 'failed' ||
        existing.status === 'cancelled');

    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        for (const line of ch.history) {
          controller.enqueue(encoder.encode(`${line}\n`));
        }
        if (ch.closed || (alreadyTerminal && ch.history.length > 0)) {
          controller.close();
          return;
        }
        if (alreadyTerminal && ch.history.length === 0) {
          controller.enqueue(
            encoder.encode(
              `${JSON.stringify({
                type: existing.status === 'completed' ? 'complete' : 'error',
                message: existing.error ?? `Job ${existing.status}`,
                timestampMs: existing.completedAt ?? Date.now(),
              })}\n`
            )
          );
          controller.close();
          return;
        }
        const onLine = (line: string) => {
          if (line === '') {
            ch.listeners.delete(onLine);
            try {
              controller.close();
            } catch {
              // Already closed
            }
            return;
          }
          try {
            controller.enqueue(encoder.encode(`${line}\n`));
          } catch {
            ch.listeners.delete(onLine);
          }
        };
        ch.listeners.add(onLine);
      },
    });
  }

  private pump(): void {
    if (this.stopped) return;
    while (this.activeCount < this.maxConcurrency) {
      const next = this.store.claimNextQueuedJob(Date.now());
      if (!next) break;
      this.activeCount++;
      if (this.onTraceEvent) {
        this.onTraceEvent({
          action: 'ClaimJob',
          jobId: next.id,
          mode: next.mode,
          status: 'running',
          activeCount: this.activeCount,
          maxConcurrency: this.maxConcurrency,
        });
      }
      void this.runJob(next).finally(() => {
        this.activeCount--;
        if (this.onTraceEvent) {
          this.onTraceEvent({
            action: 'ReleaseSlot',
            jobId: next.id,
            mode: next.mode,
            activeCount: this.activeCount,
            maxConcurrency: this.maxConcurrency,
          });
        }
        if (!this.stopped) {
          queueMicrotask(() => this.pump());
        }
      });
    }
  }

  private async runJob(job: NativeJobRecord): Promise<void> {
    const ch = this.getOrCreateChannel(job.id);
    if (!this.workerUrl || !this.workerToken) {
      this.failJob(job, 'Native worker is not configured', false);
      return;
    }

    const srcDir = path.join(this.sourcesDir, job.previewId);
    if (!fs.existsSync(srcDir)) {
      this.failJob(job, 'Preview source workspace no longer exists', false);
      return;
    }

    const tmpArchive = path.join(this.dataDir, `queue-${job.id}-a${job.attempts}.tar.gz`);
    try {
      // Decrypt tenant's Apple signing credentials in memory ONLY when mode === 'testflight'
      const appleSigning =
        job.mode === 'testflight'
          ? this.store.decryptAppleCredentials(job.tenantId) ?? undefined
          : undefined;
      if (appleSigning && this.onTraceEvent) {
        this.onTraceEvent({
          action: 'DecryptP8',
          jobId: job.id,
          mode: job.mode,
          status: 'running',
          activeCount: this.activeCount,
          maxConcurrency: this.maxConcurrency,
        });
      }
      if (job.mode === 'testflight' && !appleSigning) {
        this.failJob(job, 'Apple App Store Connect credentials missing for TestFlight build', false);
        return;
      }

      const packed = await packFilteredProjectArchive(srcDir, tmpArchive);
      const archiveBytes = new Uint8Array(fs.readFileSync(packed.archivePath));
      const form = new FormData();
      form.set(
        'metadata',
        JSON.stringify({
          contentHash: packed.contentHash,
          request: {
            platform: 'ios',
            profile: false,
            scheme: job.scheme ?? undefined,
            device: job.device ?? undefined,
            deviceBuild: job.mode === 'device-build',
            shipToTestFlight: job.mode === 'testflight',
            appleSigning,
          },
        })
      );
      form.set(
        'archive',
        new Blob([archiveBytes], { type: 'application/gzip' }),
        'workspace.tar.gz'
      );

      const createRes = await fetch(`${this.workerUrl}/v1/jobs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.workerToken}` },
        body: form,
        signal: ch.abortController.signal,
      });

      if (createRes.status >= 500) {
        throw new Error(`Transient worker error (${createRes.status})`);
      }

      const createJson = (await createRes.json()) as { jobId?: string; error?: string };
      if (!createRes.ok || !createJson.jobId) {
        this.failJob(job, createJson.error ?? `Worker rejected job (${createRes.status})`, false);
        return;
      }

      // Defect #1 fix: re-read job state after async POST /v1/jobs returns so a
      // cancel-during-submit never resurrects status back to 'running' or orphans workerJobId.
      const preSaveLatest = this.store.getNativeJob(job.id);
      if (preSaveLatest?.status === 'cancelled' || ch.abortController.signal.aborted) {
        const cancelledBase = preSaveLatest ?? job;
        this.store.saveNativeJob({
          ...cancelledBase,
          status: 'cancelled',
          workerJobId: createJson.jobId,
          error: cancelledBase.error ?? 'Job cancelled by tenant',
          completedAt: cancelledBase.completedAt ?? Date.now(),
        });
        if (this.onTraceEvent) {
          this.onTraceEvent({
            action: 'CancelDuringSubmit',
            jobId: job.id,
            mode: job.mode,
            status: 'cancelled',
            workerJobId: createJson.jobId,
            orphanDeleted: true,
            activeCount: this.activeCount,
            maxConcurrency: this.maxConcurrency,
          });
        }
        void fetch(`${this.workerUrl}/v1/jobs/${createJson.jobId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${this.workerToken}` },
        }).catch(() => {});
        this.closeChannel(job.id);
        return;
      }

      const runningJob: NativeJobRecord = { ...job, workerJobId: createJson.jobId };
      this.store.saveNativeJob(runningJob);
      if (this.onTraceEvent) {
        this.onTraceEvent({
          action: 'WorkerSubmitted',
          jobId: job.id,
          mode: job.mode,
          status: 'running',
          workerJobId: createJson.jobId,
          activeCount: this.activeCount,
          maxConcurrency: this.maxConcurrency,
        });
      }

      const streamRes = await fetch(`${this.workerUrl}/v1/jobs/${createJson.jobId}/stream`, {
        headers: { Authorization: `Bearer ${this.workerToken}` },
        signal: ch.abortController.signal,
      });
      if (!streamRes.ok || !streamRes.body) {
        throw new Error(`Transient worker stream error (${streamRes.status})`);
      }

      const reader = streamRes.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalStatus: NativeJobRecord['status'] = 'completed';
      let durationMs = 1000;
      let errMsg: string | null = null;
      const artifacts = new Set<string>(runningJob.artifacts);

      const sanitizeHostPath = (text: string): string =>
        text
          .replace(/(?:\/(?:var\/folders|private\/var|tmp|Users|home)\/[^\s"'`]+\/)([^\s"'`/]+)/g, '$1')
          .replace(/\bjob_[a-z0-9]{6,}_[a-f0-9]{8,}\b/g, job.id);

      const handleLine = (rawLine: string) => {
        const trimmed = rawLine.trim();
        if (!trimmed) return;
        try {
          const evt = JSON.parse(trimmed) as {
            type?: string;
            artifactName?: string;
            message?: string;
            report?: {
              totalDurationMs?: number;
              artifacts?: Record<string, string>;
              passed?: boolean;
            };
          };
          if (typeof evt.message === 'string') {
            evt.message = sanitizeHostPath(evt.message);
          }
          if (evt.type === 'artifact' && evt.artifactName) {
            artifacts.add(evt.artifactName);
          }
          if (evt.type === 'complete' && evt.report) {
            durationMs = Math.max(1000, evt.report.totalDurationMs ?? 1000);
            const cleanArtifacts: Record<string, string> = {};
            for (const k of Object.keys(evt.report.artifacts ?? {})) {
              artifacts.add(k);
              cleanArtifacts[k] = k;
            }
            if (evt.report.artifacts) {
              evt.report = { ...evt.report, artifacts: cleanArtifacts };
            }
            finalStatus = evt.report.passed === false ? 'failed' : 'completed';
          }
          if (evt.type === 'error') {
            finalStatus = 'failed';
            errMsg = evt.message ?? 'Native build failed';
          }
          this.publish(job.id, JSON.stringify(evt));
        } catch {
          this.publish(job.id, sanitizeHostPath(trimmed));
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nlIdx: number;
        while ((nlIdx = buffer.indexOf('\n')) !== -1) {
          handleLine(buffer.slice(0, nlIdx));
          buffer = buffer.slice(nlIdx + 1);
        }
      }
      if (buffer.trim()) handleLine(buffer);

      // Check if cancelled mid-flight
      const latest = this.store.getNativeJob(job.id);
      if (latest?.status === 'cancelled') {
        if (this.onTraceEvent) {
          this.onTraceEvent({
            action: 'CancelMidFlightIgnored',
            jobId: job.id,
            mode: job.mode,
            status: 'cancelled',
            workerJobId: latest.workerJobId ?? runningJob.workerJobId,
            activeCount: this.activeCount,
            maxConcurrency: this.maxConcurrency,
          });
        }
        this.closeChannel(job.id);
        return;
      }

      const macSecondsUsed = Math.max(1, Math.ceil(durationMs / 1000));
      this.store.deductMacSeconds(runningJob.tenantId, macSecondsUsed);
      this.store.saveNativeJob({
        ...runningJob,
        status: finalStatus,
        macSecondsUsed,
        artifacts: Array.from(artifacts).sort(),
        error: errMsg,
        completedAt: Date.now(),
      });
      if (this.onTraceEvent) {
        this.onTraceEvent({
          action: finalStatus === 'completed' ? 'CompleteJob' : 'FailJob',
          jobId: job.id,
          mode: job.mode,
          status: finalStatus,
          workerJobId: runningJob.workerJobId,
          activeCount: this.activeCount,
          maxConcurrency: this.maxConcurrency,
        });
      }
      this.closeChannel(job.id);
    } catch (err) {
      const latest = this.store.getNativeJob(job.id);
      if (latest?.status === 'cancelled' || ch.abortController.signal.aborted) {
        this.closeChannel(job.id);
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.failJob(job, message, true);
    } finally {
      fs.rmSync(tmpArchive, { force: true });
    }
  }

  private failJob(job: NativeJobRecord, message: string, retryable: boolean): void {
    // Defect #2 fix: never overwrite a cancelled job back to 'queued' or 'failed'.
    const latest = this.store.getNativeJob(job.id);
    if (latest?.status === 'cancelled') {
      if (this.onTraceEvent) {
        this.onTraceEvent({
          action: 'FailIgnoredCancelled',
          jobId: job.id,
          mode: job.mode,
          status: 'cancelled',
          workerJobId: latest.workerJobId ?? job.workerJobId ?? null,
          activeCount: this.activeCount,
          maxConcurrency: this.maxConcurrency,
        });
      }
      this.closeChannel(job.id);
      return;
    }

    if (retryable && job.attempts < job.maxAttempts) {
      const delay = this.retryBaseDelayMs * Math.pow(2, Math.max(0, job.attempts - 1));
      this.store.saveNativeJob({
        ...job,
        status: 'queued',
        nextRunAt: Date.now() + delay,
        error: message,
      });
      if (this.onTraceEvent) {
        this.onTraceEvent({
          action: 'RetryJob',
          jobId: job.id,
          mode: job.mode,
          status: 'queued',
          workerJobId: job.workerJobId ?? null,
          activeCount: this.activeCount,
          maxConcurrency: this.maxConcurrency,
        });
      }
      this.publish(
        job.id,
        JSON.stringify({
          type: 'log',
          phase: 'upload',
          message: `Attempt ${job.attempts}/${job.maxAttempts} failed (${message}); retrying in ${delay}ms`,
          timestampMs: Date.now(),
        })
      );
      return;
    }

    this.store.saveNativeJob({
      ...job,
      status: 'failed',
      error: message,
      completedAt: Date.now(),
    });
    if (this.onTraceEvent) {
      this.onTraceEvent({
        action: 'FailJob',
        jobId: job.id,
        mode: job.mode,
        status: 'failed',
        workerJobId: job.workerJobId ?? null,
        activeCount: this.activeCount,
        maxConcurrency: this.maxConcurrency,
      });
    }
    this.publish(
      job.id,
      JSON.stringify({
        type: 'error',
        phase: 'build',
        message,
        timestampMs: Date.now(),
      })
    );
    this.closeChannel(job.id);
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.pollTimer);
    for (const [jobId, ch] of this.channels.entries()) {
      ch.abortController.abort(new Error('Platform shutting down'));
      this.closeChannel(jobId);
    }
  }
}
