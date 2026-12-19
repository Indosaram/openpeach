import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parsePreviewManifest,
  PREVIEW_MANIFEST_VERSION,
} from '../../core/src/preview-manifest.ts';
import { startDaemonServer, type DaemonServerHandle } from '../src/commands/daemon.ts';
import { validateGeneratedWorkflowYaml } from '../src/commands/init-ci.ts';
import { startPreviewServer, type RunningPreviewServer } from '../src/commands/share.ts';
import {
  startWorkerServer,
  WORKER_CORS_ALLOW_METHODS,
  type RunningWorkerServer,
} from '../src/commands/worker.ts';
import {
  DAEMON_ROUTES,
  type DaemonRemoteProfileSummary,
  type DaemonRemoteTestResponse,
} from '../src/daemon/protocol.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const ALLOWED_ORIGIN = 'https://app.openpeach.dev';
const DISALLOWED_ORIGIN = 'https://evil.example';
const DAEMON_TOKEN = 'daemon-e2e-token-0123456789abcdef';
const WORKER_TOKEN = 'worker-e2e-token-0123456789abcdef';
const BAD_WORKER_TOKEN = 'wrong-token-0123456789';

const tempDirs: string[] = [];
const daemons: DaemonServerHandle[] = [];
const workers: RunningWorkerServer[] = [];
const previews: RunningPreviewServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function trackDaemon(daemon: DaemonServerHandle): DaemonServerHandle {
  daemons.push(daemon);
  return daemon;
}

function trackWorker(worker: RunningWorkerServer): RunningWorkerServer {
  workers.push(worker);
  return worker;
}

function trackPreview(preview: RunningPreviewServer): RunningPreviewServer {
  previews.push(preview);
  return preview;
}

function extractWorkflowYaml(stdout: string): string {
  const lines = stdout.split(/\r?\n/);
  const startIndex = lines.findIndex((line) => line.startsWith('name:'));
  if (startIndex >= 0) {
    return lines.slice(startIndex).join('\n').trim();
  }
  return stdout.trim();
}

function findSecretsInIfExpressions(yaml: string): string[] {
  const violations: string[] = [];
  const lines = yaml.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const ifMatch = /^\s*if:\s*(.+)$/.exec(line);
    if (!ifMatch) {
      continue;
    }
    const expr = ifMatch[1] ?? '';
    if (/\bsecrets\./.test(expr)) {
      violations.push(`line ${i + 1}: ${line.trim()}`);
      continue;
    }
    if (expr === '|' || expr === '>') {
      const baseIndent = line.search(/\S/);
      for (let j = i + 1; j < lines.length; j += 1) {
        const nextLine = lines[j] ?? '';
        if (nextLine.trim().length === 0) {
          continue;
        }
        if (nextLine.search(/\S/) <= baseIndent) {
          break;
        }
        if (/\bsecrets\./.test(nextLine)) {
          violations.push(`line ${j + 1}: ${nextLine.trim()}`);
        }
      }
    }
  }
  return violations;
}

afterEach(async () => {
  while (daemons.length > 0) {
    const daemon = daemons.pop();
    if (daemon) {
      await daemon.stop();
    }
  }
  while (workers.length > 0) {
    const worker = workers.pop();
    if (worker) {
      worker.stop();
    }
  }
  while (previews.length > 0) {
    const preview = previews.pop();
    if (preview) {
      preview.stop();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('static-remote-console E2E (Wave 3 Task 8)', () => {
  test('daemon saves remote worker profile without leaking token (0600) and tests connectivity', async () => {
    const workerCacheDir = makeTempDir('openpeach-e2e-worker-cache-');
    const daemonStateDir = makeTempDir('openpeach-e2e-daemon-state-');

    const worker = trackWorker(
      await startWorkerServer({
        token: WORKER_TOKEN,
        host: '127.0.0.1',
        port: 0,
        cacheDir: workerCacheDir,
        allowedOrigins: [ALLOWED_ORIGIN],
      }),
    );

    const daemon = trackDaemon(
      await startDaemonServer({
        port: 0,
        host: '127.0.0.1',
        token: DAEMON_TOKEN,
        stateDir: daemonStateDir,
        hostPlatform: 'linux',
      }),
    );

    const authHeaders = {
      Authorization: `Bearer ${DAEMON_TOKEN}`,
      'Content-Type': 'application/json',
    };

    const createRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_PROFILES}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Loopback Mac Worker',
        url: worker.url,
        token: WORKER_TOKEN,
      }),
    });

    expect([200, 201]).toContain(createRes.status);
    const createRaw = await createRes.text();
    expect(createRaw).not.toContain(WORKER_TOKEN);

    const createBody = JSON.parse(createRaw) as DaemonRemoteProfileSummary;
    expect(createBody.name).toBe('Loopback Mac Worker');
    expect(createBody.url).toBe(worker.url);
    expect(typeof createBody.id).toBe('string');
    expect(createBody.id.length).toBeGreaterThan(0);

    expect(fs.existsSync(daemon.remoteWorkersPath)).toBe(true);
    expect(fs.statSync(daemon.remoteWorkersPath).mode & 0o777).toBe(0o600);

    const validTestRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_TEST}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        remoteUrl: worker.url,
        remoteToken: WORKER_TOKEN,
      }),
    });
    expect(validTestRes.status).toBe(200);
    const validTestBody = (await validTestRes.json()) as DaemonRemoteTestResponse;
    expect(validTestBody.ok).toBe(true);
    expect(validTestBody.statusCode).toBe(200);

    const profileTestRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_TEST}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        remoteUrl: worker.url,
        profileId: createBody.id,
      }),
    });
    expect(profileTestRes.status).toBe(200);
    const profileTestBody = (await profileTestRes.json()) as DaemonRemoteTestResponse;
    expect(profileTestBody.ok).toBe(true);
    expect(profileTestBody.statusCode).toBe(200);

    const badTestRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_TEST}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        remoteUrl: worker.url,
        remoteToken: BAD_WORKER_TOKEN,
      }),
    });
    const badTestBody = (await badTestRes.json()) as DaemonRemoteTestResponse;
    expect(badTestBody.ok).toBe(false);
    expect(typeof badTestBody.statusCode).toBe('number');
    if (typeof badTestBody.statusCode === 'number') {
      expect([401, 403]).toContain(badTestBody.statusCode);
    }
  });

  test('worker enforces CORS, PNA preflight, auth, and origin allowlist on /v1/health', async () => {
    const workerCacheDir = makeTempDir('openpeach-e2e-worker-cors-');
    const worker = trackWorker(
      await startWorkerServer({
        token: WORKER_TOKEN,
        host: '127.0.0.1',
        port: 0,
        cacheDir: workerCacheDir,
        allowedOrigins: [ALLOWED_ORIGIN],
      }),
    );

    const preflightRes = await fetch(`${worker.url}/v1/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: ALLOWED_ORIGIN,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(preflightRes.status).toBe(204);
    expect(preflightRes.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(preflightRes.headers.get('access-control-allow-private-network')).toBe('true');
    const allowMethods = preflightRes.headers.get('access-control-allow-methods') ?? '';
    expect(allowMethods).toContain('HEAD');
    expect(allowMethods).toBe(WORKER_CORS_ALLOW_METHODS);

    const healthRes = await fetch(`${worker.url}/v1/health`, {
      method: 'GET',
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: `Bearer ${WORKER_TOKEN}`,
      },
    });
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);

    const evilPreflightRes = await fetch(`${worker.url}/v1/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: DISALLOWED_ORIGIN,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(evilPreflightRes.status).toBe(403);

    const evilHealthRes = await fetch(`${worker.url}/v1/health`, {
      method: 'GET',
      headers: {
        Origin: DISALLOWED_ORIGIN,
        Authorization: `Bearer ${WORKER_TOKEN}`,
      },
    });
    expect(evilHealthRes.status).toBe(403);
  });

  test('share preview server serves preview HTML and updates previews.json manifest with no-cache', async () => {
    const outDir = makeTempDir('openpeach-e2e-preview-');
    fs.writeFileSync(
      path.join(outDir, 'index.html'),
      '<!doctype html><html><body><h1>OpenPeach Preview</h1></body></html>',
      'utf8',
    );
    fs.writeFileSync(
      path.join(outDir, 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        framework: 'swiftui',
        device: 'iphone-16-pro',
        builtAt: new Date().toISOString(),
      }),
      'utf8',
    );

    const preview = trackPreview(
      await startPreviewServer({
        outDir,
        previewId: 'pr-42-e2e',
        host: '127.0.0.1',
        port: 0,
        updateManifest: true,
        project: 'demo-ios',
        branch: 'feat/static-console',
        commit: 'abc1234',
        pr: 42,
      }),
    );

    const manifestUrl = preview.manifestUrl ?? `http://127.0.0.1:${preview.port}/previews.json`;
    const manifestRes = await fetch(manifestUrl);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get('cache-control') ?? '').toContain('no-cache');

    const manifest = parsePreviewManifest(await manifestRes.json());
    expect(manifest.version).toBe(PREVIEW_MANIFEST_VERSION);
    const entry = manifest.previews.find((item) => item.previewId === 'pr-42-e2e');
    expect(entry).toBeDefined();
    expect(entry?.previewId).toBe('pr-42-e2e');
    expect(entry?.branch).toBe('feat/static-console');
    expect(entry?.prNumber).toBe(42);

    const previewRes = await fetch(preview.url);
    expect(previewRes.status).toBe(200);
    const html = await previewRes.text();
    expect(html).toContain('OpenPeach Preview');
  });

  test('init-ci --provider xenoci --publish-preview --project-dir apps/mobile --dry-run outputs valid safe workflow YAML', async () => {
    const proc = Bun.spawn(
      [
        process.execPath,
        CLI_ENTRY,
        'init-ci',
        '--provider',
        'xenoci',
        '--publish-preview',
        '--project-dir',
        'apps/mobile',
        '--dry-run',
      ],
      {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    expect(exitCode).toBe(0);
    expect(stderr.trim()).toBe('');

    const yaml = extractWorkflowYaml(stdout);
    const validation = validateGeneratedWorkflowYaml(yaml, {
      provider: 'xenoci',
      publishPreview: true,
    });
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);

    expect(yaml).toContain('workflow_dispatch:');
    expect(yaml).toContain('device:');
    expect(yaml).toContain('backend:');
    expect(yaml).toContain('publish_preview:');
    expect(yaml).toContain('apps/mobile/dist-openpeach');
    expect(yaml).toContain('env:');
    expect(findSecretsInIfExpressions(yaml)).toEqual([]);
  });
});
