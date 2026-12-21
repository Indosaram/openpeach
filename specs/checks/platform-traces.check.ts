#!/usr/bin/env bun
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PlatformJobQueue } from '../../packages/platform/src/queue.ts';
import { PlatformStore } from '../../packages/platform/src/store.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const RUNNER = path.join(REPO_ROOT, 'scripts', 'run-tlc.mjs');

function runTlcTrace(specRel: string, tracePath: string) {
  return spawnSync('bun', [RUNNER, path.join(REPO_ROOT, specRel), '--trace', tracePath, '--workers', '1'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env },
  });
}

function writeNdjson(filePath: string, events: Array<Record<string, unknown>>): void {
  const body =
    events
      .map((e) => JSON.stringify(e, (_k, v) => (v === null ? 'none' : v)))
      .join('\n') + '\n';
  fs.writeFileSync(filePath, body, 'utf8');
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function waitFor(fn: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await Bun.sleep(15);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-platform-traces-'));
  const dataDir = path.join(tmpDir, 'data');
  const sourcesDir = path.join(tmpDir, 'sources');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(sourcesDir, 'prev_1'), { recursive: true });
  fs.writeFileSync(path.join(sourcesDir, 'prev_1', 'package.json'), JSON.stringify({ name: 'demo' }), 'utf8');
  fs.writeFileSync(path.join(sourcesDir, 'prev_1', 'App.tsx'), 'export default function App() { return null; }\n', 'utf8');

  const deletedWorkerIds: string[] = [];
  let submitCount = 0;

  const mockWorker = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === 'POST' && url.pathname === '/v1/jobs') {
        submitCount++;
        return Response.json({ jobId: `wjob_${submitCount}` }, { status: 201 });
      }
      if (req.method === 'GET' && url.pathname.endsWith('/stream')) {
        const line = JSON.stringify({
          type: 'complete',
          report: { passed: true, totalDurationMs: 1200, artifacts: { 'app.ipa': 'ok' } },
        });
        return new Response(`${line}\n`, {
          status: 200,
          headers: { 'content-type': 'application/x-ndjson' },
        });
      }
      if (req.method === 'DELETE' && url.pathname.startsWith('/v1/jobs/')) {
        deletedWorkerIds.push(url.pathname.slice('/v1/jobs/'.length));
        return Response.json({ deleted: true }, { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    },
  });

  const queueTrace: Array<Record<string, unknown>> = [];
  const billingTrace: Array<Record<string, unknown>> = [];

  const store = new PlatformStore(path.join(dataDir, 'platform.sqlite'), 'trace-check-master-key-32b', {
    onTraceEvent: (evt) => billingTrace.push(evt),
  });

  const queue = new PlatformJobQueue({
    store,
    dataDir,
    sourcesDir,
    workerUrl: mockWorker.url.toString(),
    workerToken: 'trace-worker-token',
    maxConcurrency: 1,
    pollIntervalMs: 25,
    retryBaseDelayMs: 25,
    onTraceEvent: (evt) => queueTrace.push(evt),
  });

  try {
    // --- Scenario A: Real PlatformJobQueue scenarios ---
    const { tenant } = store.createTenant({
      id: 'ten_ent_1',
      name: 'Enterprise Tenant',
      plan: 'enterprise',
      macSecondsBalance: 1000,
    });
    store.savePreview({
      id: 'prev_1',
      tenantId: tenant.id,
      name: 'Demo Preview',
      framework: 'react-native',
      status: 'ready',
      contentHash: 'abc123',
      previewPath: path.join(sourcesDir, 'prev_1'),
      bundleBytes: 128,
      buildMs: 10,
      error: null,
      createdAt: Date.now(),
    });
    store.saveAppleCredentials(tenant.id, {
      issuerId: 'issuer-trace',
      keyId: 'KEYTRACE',
      privateKeyPem: '-----BEGIN PRIVATE KEY-----\nTEST_TRACE_KEY\n-----END PRIVATE KEY-----',
      teamId: 'TEAMTRACE',
    });

    // Record initial billing state before any job deductions or credits
    billingTrace.unshift({
      action: 'InitTenant',
      tenantId: tenant.id,
      plan: 'enterprise',
      macSecondsBalance: 1000,
    });

    // Job 1: TestFlight happy path (.p8 decrypted only for mode === 'testflight')
    queue.enqueue({
      id: 'job_tf_1',
      tenantId: tenant.id,
      previewId: 'prev_1',
      mode: 'testflight',
      status: 'queued',
      workerJobId: null,
      attempts: 0,
      maxAttempts: 2,
      nextRunAt: 0,
      macSecondsUsed: 0,
      artifacts: [],
      error: null,
      createdAt: Date.now(),
      completedAt: null,
    });
    await waitFor(
      () => store.getNativeJob('job_tf_1')?.status === 'completed' && queueTrace.some((e) => e.action === 'ReleaseSlot' && e.jobId === 'job_tf_1'),
      'job_tf_1 completed and slot released'
    );

    // Job 2: device-build cancelled in the exact race window after POST /v1/jobs returns
    // createJson.jobId and before saveNativeJob(runningJob) (Defect #1).
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await origFetch(input, init);
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (init?.method === 'POST' && urlStr.endsWith('/v1/jobs') && submitCount === 2) {
        const realJson = res.json.bind(res);
        res.json = async () => {
          const data = await realJson();
          await queue.cancel('job_cancel_submit');
          return data;
        };
      }
      return res;
    }) as typeof fetch;

    try {
      queue.enqueue({
        id: 'job_cancel_submit',
        tenantId: tenant.id,
        previewId: 'prev_1',
        mode: 'device-build',
        status: 'queued',
        workerJobId: null,
        attempts: 0,
        maxAttempts: 2,
        nextRunAt: 0,
        macSecondsUsed: 0,
        artifacts: [],
        error: null,
        createdAt: Date.now(),
        completedAt: null,
      });
      await waitFor(
        () =>
          deletedWorkerIds.includes('wjob_2') &&
          queueTrace.some((e) => e.action === 'ReleaseSlot' && e.jobId === 'job_cancel_submit'),
        'orphan worker job wjob_2 deleted and slot released'
      );
    } finally {
      globalThis.fetch = origFetch;
    }
    const cancelledJob = store.getNativeJob('job_cancel_submit')!;
    assert.equal(cancelledJob.status, 'cancelled', 'cancel-during-submit must stay cancelled');
    assert.equal(cancelledJob.workerJobId, 'wjob_2', 'cancel-during-submit must persist workerJobId');
    assert.ok(deletedWorkerIds.includes('wjob_2'), 'orphan worker job must receive DELETE');

    // Job 3: retry-vs-cancel (Defect #2) — worker returns HTTP 400 (non-500 error path calling
    // failJob directly), job is cancelled before failJob() runs; failJob() must ignore it and keep status 'cancelled'.
    const origFetch2 = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (init?.method === 'POST' && urlStr.endsWith('/v1/jobs')) {
        await queue.cancel('job_retry_cancel');
        return Response.json({ error: 'Worker rejected job' }, { status: 400 });
      }
      return origFetch2(input, init);
    }) as typeof fetch;

    try {
      queue.enqueue({
        id: 'job_retry_cancel',
        tenantId: tenant.id,
        previewId: 'prev_1',
        mode: 'simulator',
        status: 'queued',
        workerJobId: null,
        attempts: 0,
        maxAttempts: 3,
        nextRunAt: 0,
        macSecondsUsed: 0,
        artifacts: [],
        error: null,
        createdAt: Date.now(),
        completedAt: null,
      });
      await waitFor(
        () =>
          queueTrace.some((e) => e.action === 'FailIgnoredCancelled' && e.jobId === 'job_retry_cancel') &&
          queueTrace.some((e) => e.action === 'ReleaseSlot' && e.jobId === 'job_retry_cancel'),
        'job_retry_cancel FailIgnoredCancelled and slot released'
      );
    } finally {
      globalThis.fetch = origFetch2;
    }
    const retryCancelledJob = store.getNativeJob('job_retry_cancel')!;
    assert.equal(retryCancelledJob.status, 'cancelled', 'retry-vs-cancel must stay cancelled');

    // Verify positive Queue trace via TLC
    const queueTraceFile = path.join(tmpDir, 'queue-valid.ndjson');
    writeNdjson(queueTraceFile, queueTrace);
    console.log(`[trace 1/4] Validating positive PlatformJobQueue trace (${queueTrace.length} events)...`);
    const qPass = runTlcTrace('specs/PlatformJobQueueTrace.tla', queueTraceFile);
    if (qPass.status !== 0) {
      console.error('STDOUT:', qPass.stdout);
      console.error('STDERR:', qPass.stderr);
    }
    assert.equal(qPass.status, 0, 'Expected positive PlatformJobQueueTrace to pass TLC');
    assert.match(qPass.stdout, /Model checking completed\. No error has been found\./);
    console.log('  PASS: PlatformJobQueueTrace accepted.');

    // Verify negative mutated Queue trace (cancelled -> running resurrection) is REJECTED
    const mutatedQueueTrace = queueTrace.flatMap((e) => {
      if (e.action === 'CancelDuringSubmit') {
        return [
          {
            action: 'WorkerSubmitted',
            jobId: e.jobId,
            mode: e.mode,
            status: 'running',
            workerJobId: e.workerJobId,
            activeCount: e.activeCount,
            maxConcurrency: e.maxConcurrency,
          },
        ];
      }
      return [e];
    });
    const mutatedQueueFile = path.join(tmpDir, 'queue-mutated.ndjson');
    writeNdjson(mutatedQueueFile, mutatedQueueTrace);
    console.log('[trace 2/4] Verifying mutated Queue trace (cancelled->running) is REJECTED...');
    const qFail = runTlcTrace('specs/PlatformJobQueueTrace.tla', mutatedQueueFile);
    assert.notEqual(qFail.status, 0, 'Expected mutated cancelled->running trace to be rejected by TLC');
    console.log(`  PASS: TLC rejected mutated queue trace with exit code ${qFail.status}.`);

    // --- Scenario B: Real PlatformStore billing scenarios ---
    const first = store.applyBillingCredit({
      stripeEventId: 'evt_trace_dup_1',
      tenantId: tenant.id,
      kind: 'pro_1h',
      macSecondsDelta: 3600,
      amountCents: 2900,
      upgradePlan: 'pro',
    });
    assert.equal(first.applied, true);
    assert.equal(first.tenant?.plan, 'enterprise', 'enterprise buying pro_1h must not downgrade');

    const dup = store.applyBillingCredit({
      stripeEventId: 'evt_trace_dup_1',
      tenantId: tenant.id,
      kind: 'pro_1h',
      macSecondsDelta: 3600,
      amountCents: 2900,
      upgradePlan: 'pro',
    });
    assert.equal(dup.applied, false);
    assert.equal(dup.tenant?.macSecondsBalance, first.tenant?.macSecondsBalance);

    const balAfterDeduct = store.deductMacSeconds(tenant.id, 999999);
    assert.equal(balAfterDeduct, 0, 'balance must clamp at 0 and never go negative');

    // Verify positive Billing trace via TLC
    const billingTraceFile = path.join(tmpDir, 'billing-valid.ndjson');
    writeNdjson(billingTraceFile, billingTrace);
    console.log(`[trace 3/4] Validating positive BillingCredits trace (${billingTrace.length} events)...`);
    const bPass = runTlcTrace('specs/BillingCreditsTrace.tla', billingTraceFile);
    if (bPass.status !== 0) {
      console.error('STDOUT:', bPass.stdout);
      console.error('STDERR:', bPass.stderr);
    }
    assert.equal(bPass.status, 0, 'Expected positive BillingCreditsTrace to pass TLC');
    assert.match(bPass.stdout, /Model checking completed\. No error has been found\./);
    console.log('  PASS: BillingCreditsTrace accepted.');

    // Verify negative mutated Billing trace (duplicate stripeEventId double-credit) is REJECTED
    const mutatedBillingTrace = billingTrace.map((e) => {
      if (e.action === 'DuplicateEventIgnored') {
        return {
          ...e,
          action: 'ApplyCredit',
          applied: true,
          macSecondsBalance: (e.macSecondsBalance as number) + 3600,
        };
      }
      return e;
    });
    const mutatedBillingFile = path.join(tmpDir, 'billing-mutated.ndjson');
    writeNdjson(mutatedBillingFile, mutatedBillingTrace);
    console.log('[trace 4/4] Verifying mutated Billing trace (duplicate stripeEventId double-credit) is REJECTED...');
    const bFail = runTlcTrace('specs/BillingCreditsTrace.tla', mutatedBillingFile);
    assert.notEqual(bFail.status, 0, 'Expected mutated duplicate stripeEventId trace to be rejected by TLC');
    console.log(`  PASS: TLC rejected mutated billing trace with exit code ${bFail.status}.`);

    console.log('All platform trace validation checks PASSED (2 positive + 2 negative mutations rejected).');
  } finally {
    queue.stop();
    mockWorker.stop(true);
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    const specsDir = path.join(REPO_ROOT, 'specs');
    for (const entry of fs.readdirSync(specsDir)) {
      if (/_TTrace_\d+\.(bin|tla)$/.test(entry)) {
        fs.rmSync(path.join(specsDir, entry), { force: true });
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
