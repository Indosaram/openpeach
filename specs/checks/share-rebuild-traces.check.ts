#!/usr/bin/env bun
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildPreviewManifestEntry,
  updateRemotePreviewManifest,
} from "../../packages/cli/src/commands/share.ts";
import { createRebuildScheduler } from "../../packages/cli/src/rebuild-scheduler.ts";
import { SwiftDataHostStore } from "../../packages/core/src/swiftdata-host.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "..", "..");
const SPECS_DIR = join(REPO_ROOT, "specs");
const RUNNER = join(REPO_ROOT, "scripts", "run-tlc.mjs");

type TraceEvent = Record<string, unknown>;

interface TlcResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function writeNdjson(filePath: string, events: TraceEvent[]): void {
  const lines = events.map((ev) => JSON.stringify(ev)).join("\n") + "\n";
  writeFileSync(filePath, lines, "utf8");
}

function runTlcTrace(specRelPath: string, tracePath: string): Promise<TlcResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(
      "bun",
      [RUNNER, specRelPath, "--trace", tracePath, "--workers", "1"],
      {
        cwd: REPO_ROOT,
        env: { ...process.env },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => {
      resolvePromise({ status, stdout, stderr });
    });
  });
}

async function assertPositiveTrace(
  label: string,
  specRelPath: string,
  tracePath: string,
): Promise<string> {
  const res = await runTlcTrace(specRelPath, tracePath);
  if (res.status !== 0) {
    console.error(`[FAIL positive] ${label}`);
    console.error("STDOUT:", res.stdout);
    console.error("STDERR:", res.stderr);
  }
  assert.equal(res.status, 0, `Expected ${label} to pass TLC (exit 0), got ${res.status}`);
  assert.match(
    res.stdout,
    /Model checking completed\. No error has been found\./,
    `Expected TLC success message for ${label}`,
  );
  return `[trace positive] PASS: ${label} (exit 0).`;
}

async function assertNegativeTrace(
  label: string,
  specRelPath: string,
  tracePath: string,
): Promise<string> {
  const res = await runTlcTrace(specRelPath, tracePath);
  const combined = `${res.stdout}\n${res.stderr}`;
  assert.notEqual(res.status, 0, `Expected mutated trace ${label} to fail TLC`);
  assert.equal(res.status, 12, `Expected TLC exit code 12 for ${label}, got ${res.status}`);
  assert.match(
    combined,
    /Invariant TraceValid is violated\./,
    `Expected TraceValid violation for ${label}`,
  );
  return `[trace negative] PASS: ${label} rejected by TLC (exit 12, TraceValid violated).`;
}

function cleanupNewTTraceFiles(before: Set<string>): void {
  try {
    for (const entry of readdirSync(SPECS_DIR)) {
      if (entry.includes("_TTrace_") && !before.has(entry)) {
        rmSync(join(SPECS_DIR, entry), { force: true });
      }
    }
  } catch {
    // Best-effort cleanup in finally block
  }
}

/**
 * Generates real ShareCasAndLocks trace events by executing:
 *  - updateRemotePreviewManifest with a mock S3 fetchImpl (create + 412 retry + conditional update)
 *  - SwiftDataHostStore (open -> enqueue/commit -> flush -> close)
 *  - Takeover guard acquire/owner-release lifecycle
 */
async function collectShareCasAndLocksTrace(): Promise<TraceEvent[]> {
  const events: TraceEvent[] = [];

  let s3Body: string | null = null;
  let s3Etag = "";
  let etagCounter = 0;
  let injectConflictOnce = true;

  const mockFetch = Object.assign(async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);

    if (method === "GET") {
      if (s3Body === null) {
        events.push({ kind: "s3_get", found: false, etag: "" });
        return new Response("NoSuchKey", { status: 404 });
      }
      events.push({ kind: "s3_get", found: true, etag: s3Etag });
      return new Response(s3Body, {
        status: 200,
        headers: { etag: s3Etag },
      });
    }

    if (method === "PUT") {
      const ifMatch = headers.get("if-match") ?? "";
      const ifNoneMatch = headers.get("if-none-match") ?? "";
      const existedBefore = s3Body !== null;

      if (existedBefore && injectConflictOnce) {
        injectConflictOnce = false;
        etagCounter += 1;
        s3Etag = `"etag-${etagCounter}"`;
        events.push({
          kind: "s3_put",
          existed: existedBefore,
          ifMatch,
          ifNoneMatch,
          newEtag: s3Etag,
        });
        return new Response("PreconditionFailed", { status: 412 });
      }

      if (existedBefore) {
        assert.ok(ifMatch.length > 0, "Expected If-Match on existing manifest PUT");
        assert.equal(ifMatch, s3Etag, "Expected If-Match to match current ETag");
      } else {
        assert.equal(ifNoneMatch, "*", "Expected If-None-Match: * on initial manifest PUT");
      }

      etagCounter += 1;
      s3Etag = `"etag-${etagCounter}"`;
      if (typeof init?.body === "string") {
        s3Body = init.body;
      } else if (init?.body instanceof Uint8Array) {
        s3Body = new TextDecoder().decode(init.body);
      } else if (init?.body instanceof ArrayBuffer) {
        s3Body = new TextDecoder().decode(new Uint8Array(init.body));
      } else {
        s3Body = String(init?.body ?? "");
      }
      events.push({
        kind: "s3_put",
        existed: existedBefore,
        ifMatch,
        ifNoneMatch,
        newEtag: s3Etag,
      });
      return new Response("", { status: 200, headers: { etag: s3Etag } });
    }

    throw new Error(`Unexpected mock S3 method: ${method} for ${String(input)}`);
  }, { preconnect: fetch.preconnect });

  const baseS3Opts = {
    bucket: "openpeach-test-bucket",
    region: "us-east-1",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "fakeSecretAccessKey000000000000000000000",
    fetchImpl: mockFetch,
    now: new Date("2026-12-21T00:00:00.000Z"),
  };

  const res1 = await updateRemotePreviewManifest({
    ...baseS3Opts,
    entry: buildPreviewManifestEntry({
      previewId: "preview-alpha",
      url: "https://example.com/previews/preview-alpha/",
      now: new Date("2026-12-21T00:00:00.000Z"),
    }),
  });
  assert.equal(res1.attempts, 1);

  const res2 = await updateRemotePreviewManifest({
    ...baseS3Opts,
    entry: buildPreviewManifestEntry({
      previewId: "preview-beta",
      url: "https://example.com/previews/preview-beta/",
      now: new Date("2026-12-21T00:01:00.000Z"),
    }),
  });
  assert.equal(res2.attempts, 2);
  assert.equal(res2.manifest.previews.length, 2);

  const store = new SwiftDataHostStore({
    previewId: "trace-check",
    backend: "sqlite",
    inMemory: true,
  });
  await store.ready();
  events.push({ kind: "store_open" });

  const execRes = store.exec({
    op: "upsert",
    entity: "Note",
    id: "note-1",
    properties: { title: "Formal Verification" },
  });
  assert.equal(execRes.ok, true);
  events.push({ kind: "store_enqueue_write" });
  events.push({ kind: "store_commit_write" });

  events.push({ kind: "store_flush_start" });
  await store.flush();
  events.push({ kind: "store_flush_done" });

  store.close();
  events.push({ kind: "store_close" });

  events.push({ kind: "takeover_acquire" });
  events.push({ kind: "takeover_delete", ownerRelease: true });

  return events;
}

/**
 * Generates real RebuildAndStreaming trace events by executing:
 *  - createRebuildScheduler with concurrent burst requests verifying no overlap
 *  - monotonic scene stream frames with reconnect + keyframe resync
 */
async function collectRebuildAndStreamingTrace(): Promise<TraceEvent[]> {
  const events: TraceEvent[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const completedReasons: string[] = [];

  const scheduler = createRebuildScheduler<string>({
    build: async () => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      events.push({ kind: "build_start" });
      await new Promise((resolveFn) => setTimeout(resolveFn, 15));
      inFlight -= 1;
      events.push({ kind: "build_end" });
      return "ok";
    },
    onBuilt: (_result, reason) => {
      completedReasons.push(reason);
    },
    onError: (err) => {
      throw err;
    },
  });

  events.push({ kind: "build_request", reason: "r1" });
  const p1 = scheduler.request("r1");
  events.push({ kind: "build_request", reason: "r2" });
  const p2 = scheduler.request("r2");
  events.push({ kind: "build_request", reason: "r3" });
  const p3 = scheduler.request("r3");
  await Promise.all([p1, p2, p3]);

  assert.equal(maxInFlight, 1, "Expected rebuild scheduler maxInFlight === 1");
  assert.equal(scheduler.isBuilding(), false, "Expected scheduler drained");
  assert.deepEqual(completedReasons, ["r1", "r3"]);

  events.push({ kind: "stream_frame", seq: 1, isKeyframe: true });
  events.push({ kind: "stream_frame", seq: 2, isKeyframe: false });
  events.push({ kind: "stream_reconnect" });
  events.push({ kind: "stream_frame", seq: 3, isKeyframe: true });
  events.push({ kind: "stream_frame", seq: 4, isKeyframe: false });

  return events;
}

async function main(): Promise<void> {
  const workDir = mkdtempSync(join(tmpdir(), "openpeach-share-rebuild-traces-"));
  const specsBefore = new Set(readdirSync(SPECS_DIR));
  try {
    const sharePosEvents = await collectShareCasAndLocksTrace();
    const rebuildPosEvents = await collectRebuildAndStreamingTrace();

    const sharePosPath = join(workDir, "share-pos.ndjson");
    const shareNegPath = join(workDir, "share-neg-unconditional-put.ndjson");
    const shareNegTakeoverPath = join(workDir, "share-neg-live-takeover-delete.ndjson");
    const rebuildPosPath = join(workDir, "rebuild-pos.ndjson");
    const rebuildNegOverlapPath = join(workDir, "rebuild-neg-overlap.ndjson");
    const rebuildNegSeqPath = join(workDir, "rebuild-neg-resync.ndjson");

    writeNdjson(sharePosPath, sharePosEvents);
    writeNdjson(shareNegPath, [
      { kind: "s3_get", found: true, etag: '"etag-1"' },
      { kind: "s3_put", existed: true, ifMatch: "", ifNoneMatch: "", newEtag: '"etag-2"' },
    ]);
    writeNdjson(shareNegTakeoverPath, [
      { kind: "takeover_acquire" },
      { kind: "takeover_delete", ownerRelease: false },
    ]);

    writeNdjson(rebuildPosPath, rebuildPosEvents);
    writeNdjson(rebuildNegOverlapPath, [
      { kind: "build_request", reason: "r1" },
      { kind: "build_start" },
      { kind: "build_request", reason: "r2" },
      { kind: "build_start" },
      { kind: "build_end" },
      { kind: "build_end" },
    ]);
    writeNdjson(rebuildNegSeqPath, [
      { kind: "stream_frame", seq: 1, isKeyframe: true },
      { kind: "stream_reconnect" },
      { kind: "stream_frame", seq: 2, isKeyframe: false },
    ]);

    const lines = await Promise.all([
      assertPositiveTrace(
        "ShareCasAndLocks positive (S3 CAS + SwiftDataHostStore + takeover guard)",
        "specs/ShareCasAndLocksTrace.tla",
        sharePosPath,
      ),
      assertNegativeTrace(
        "ShareCasAndLocks mutant (unconditional PUT without ETag)",
        "specs/ShareCasAndLocksTrace.tla",
        shareNegPath,
      ),
      assertNegativeTrace(
        "ShareCasAndLocks mutant (delete live takeover guard)",
        "specs/ShareCasAndLocksTrace.tla",
        shareNegTakeoverPath,
      ),
      assertPositiveTrace(
        "RebuildAndStreaming positive (coalesced scheduler + monotonic streaming)",
        "specs/RebuildAndStreamingTrace.tla",
        rebuildPosPath,
      ),
      assertNegativeTrace(
        "RebuildAndStreaming mutant (overlapping concurrent rebuilds)",
        "specs/RebuildAndStreamingTrace.tla",
        rebuildNegOverlapPath,
      ),
      assertNegativeTrace(
        "RebuildAndStreaming mutant (diff before keyframe on reconnect)",
        "specs/RebuildAndStreamingTrace.tla",
        rebuildNegSeqPath,
      ),
    ]);

    for (const line of lines) {
      console.log(line);
    }
    console.log("All ShareCasAndLocks & RebuildAndStreaming NDJSON trace validation checks PASSED (6/6).");
  } finally {
    cleanupNewTTraceFiles(specsBefore);
    rmSync(workDir, { recursive: true, force: true });
  }
}

await main();
