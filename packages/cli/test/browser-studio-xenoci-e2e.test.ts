import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { resolveNativeVerifyBackend } from '../../qa/src/native-router.ts';
import type {
  NativeVerifyProgressEvent,
  NativeVerifyReport,
} from '../../qa/src/native-verify-types.ts';
import {
  XENOCI_PROVIDER_INFO,
  type CommandRunOptions,
  type CommandRunResult,
  type CommandRunner,
} from '../../qa/src/xenoci-backend.ts';
import {
  startDaemonServer,
  type DaemonServerHandle,
} from '../src/commands/daemon.ts';
import { validateGeneratedWorkflowYaml } from '../src/commands/init-ci.ts';
import {
  DAEMON_PROTOCOL_VERSION,
  DAEMON_STREAM_CONTENT_TYPE,
  type DaemonHealthResponse,
  type DaemonNativeVerifyStartResponse,
  type DaemonProjectEntry,
} from '../src/daemon/protocol.ts';

const TEST_PAIRING_TOKEN = 'e2e-browser-studio-pairing-token-0123456789abcdef';
const MOCK_XENOCI_TOKEN = 'xenoci-e2e-secret-token-9876543210fedcba';
const MOCK_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');

const activeServers: DaemonServerHandle[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function rawHttpRequest(opts: {
  port: number;
  method?: string;
  path: string;
  headers?: Record<string, string>;
}): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: opts.port,
        method: opts.method ?? 'GET',
        path: opts.path,
        headers: opts.headers,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body,
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function createMockXenoCiRunner(): {
  runner: CommandRunner;
  calls: Array<{ cmd: string; args: string[] }>;
} {
  const calls: Array<{ cmd: string; args: string[] }> = [];
  const runner: CommandRunner = {
    async run(
      cmd: string,
      args: string[],
      opts?: CommandRunOptions,
    ): Promise<CommandRunResult> {
      calls.push({ cmd, args: [...args] });

      if (cmd === 'box' && args[0] === '--version') {
        return {
          exitCode: 0,
          stdout: 'box 1.5.0\n',
          stderr: '',
          timedOut: false,
          aborted: false,
          durationMs: 10,
        };
      }

      if (cmd === 'box' && args[0] === 'build') {
        opts?.onStdoutLine?.('Job ID: box_e2e_998877');
        opts?.onStdoutLine?.('Machine: Mac mini M4 Pro');
        opts?.onStdoutLine?.(`XenoCI auth: ${MOCK_XENOCI_TOKEN}`);
        opts?.onStdoutLine?.('Build Succeeded');
        return {
          exitCode: 0,
          stdout: [
            'Job ID: box_e2e_998877',
            'Machine: Mac mini M4 Pro',
            'Build Succeeded',
          ].join('\n'),
          stderr: '',
          timedOut: false,
          aborted: false,
          durationMs: 1250,
        };
      }

      if (cmd === 'box' && args[0] === 'screenshot') {
        const outPath = args[args.length - 1];
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, MOCK_PNG_BYTES);
        return {
          exitCode: 0,
          stdout: `Saved screenshot to ${outPath}\n`,
          stderr: '',
          timedOut: false,
          aborted: false,
          durationMs: 180,
        };
      }

      throw new Error(`Unexpected mock box command: ${cmd} ${args.join(' ')}`);
    },
  };
  return { runner, calls };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
});

describe('Browser Studio Daemon & XenoCI Loopback E2E', () => {
  test('full loopback flow: Host/PNA security, multi-project switching, XenoCI NDJSON stream, artifact download, and clean stop', async () => {
    const stateDir = makeTempDir('op-e2e-daemon-state-');
    const projectOneDir = makeTempDir('op-e2e-proj-one-');
    const projectTwoDir = makeTempDir('op-e2e-proj-two-');

    // Populate minimal project fixtures so framework detection works realistically.
    fs.writeFileSync(
      path.join(projectOneDir, 'ContentView.swift'),
      'import SwiftUI\nstruct ContentView: View { var body: some View { Text("One") } }\n',
    );
    fs.writeFileSync(
      path.join(projectTwoDir, 'package.json'),
      JSON.stringify({ name: 'project-two', dependencies: { 'react-native': '0.76.0' } }),
    );

    const { runner, calls } = createMockXenoCiRunner();

    // (a) Start daemon server on ephemeral 127.0.0.1:0 with known pairing token & injected mocked XenoCiVerifyBackend.
    const daemon = await startDaemonServer({
      port: 0,
      token: TEST_PAIRING_TOKEN,
      stateDir,
      hostPlatform: 'linux',
      getCapabilities: () => ({
        localXcode: false,
        xenociBox: true,
        remoteWorkerConfigured: false,
      }),
      resolveBackend: (opts) =>
        resolveNativeVerifyBackend({
          ...opts,
          hostPlatform: 'linux',
          xenociOptions: {
            ...opts.xenociOptions,
            env: {
              XENOCI_TOKEN: MOCK_XENOCI_TOKEN,
              OPENPEACH_DAEMON_TOKEN: TEST_PAIRING_TOKEN,
            },
            runner,
          },
        }),
    });
    activeServers.push(daemon);

    expect(daemon.host).toBe('127.0.0.1');
    expect(daemon.port).toBeGreaterThan(0);

    // (b) Verify loopback Host enforcement (403 on non-loopback Host: evil.rebind:<port>).
    const badHostRoot = await rawHttpRequest({
      port: daemon.port,
      method: 'GET',
      path: '/',
      headers: { Host: `evil.rebind:${daemon.port}` },
    });
    expect(badHostRoot.statusCode).toBe(403);

    const badHostHealth = await rawHttpRequest({
      port: daemon.port,
      method: 'GET',
      path: '/api/daemon/health',
      headers: {
        Host: `evil.rebind:${daemon.port}`,
        Authorization: `Bearer ${TEST_PAIRING_TOKEN}`,
      },
    });
    expect(badHostHealth.statusCode).toBe(403);

    // (b) Verify hosted-origin OPTIONS PNA preflight.
    const allowedPreflight = await fetch(`${daemon.baseUrl}/api/daemon/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://indosaram.github.io',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get('access-control-allow-private-network')).toBe('true');
    expect(allowedPreflight.headers.get('access-control-allow-origin')).toBe(
      'https://indosaram.github.io',
    );

    const untrustedPreflight = await fetch(`${daemon.baseUrl}/api/daemon/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://untrusted.example',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(untrustedPreflight.status).toBe(403);
    expect(untrustedPreflight.headers.get('access-control-allow-private-network')).toBeNull();

    // Verify HTTP REST rejects missing token / query-string token (401) and wrong Bearer token (403).
    const queryTokenRes = await fetch(
      `${daemon.baseUrl}/api/daemon/health?token=${TEST_PAIRING_TOKEN}`,
    );
    expect(queryTokenRes.status).toBe(401);

    const wrongTokenRes = await fetch(`${daemon.baseUrl}/api/daemon/health`, {
      headers: { Authorization: 'Bearer wrong-token-00000000' },
    });
    expect(wrongTokenRes.status).toBe(403);

    const hostedAuthHeaders = {
      Origin: 'https://indosaram.github.io',
      Authorization: `Bearer ${TEST_PAIRING_TOKEN}`,
      'Content-Type': 'application/json',
    };

    // (c) Register two temp projects via POST /api/daemon/projects.
    const regOneRes = await fetch(`${daemon.baseUrl}/api/daemon/projects`, {
      method: 'POST',
      headers: hostedAuthHeaders,
      body: JSON.stringify({ rootPath: projectOneDir, name: 'Studio Project One' }),
    });
    expect(regOneRes.status).toBe(201);
    const projectOne = (await regOneRes.json()) as DaemonProjectEntry & {
      activeProjectId: string | null;
    };
    expect(projectOne.name).toBe('Studio Project One');
    expect(projectOne.rootPath).toBe(fs.realpathSync(projectOneDir));

    const regTwoRes = await fetch(`${daemon.baseUrl}/api/daemon/projects`, {
      method: 'POST',
      headers: hostedAuthHeaders,
      body: JSON.stringify({ rootPath: projectTwoDir, name: 'Studio Project Two' }),
    });
    expect(regTwoRes.status).toBe(201);
    const projectTwo = (await regTwoRes.json()) as DaemonProjectEntry & {
      activeProjectId: string | null;
    };
    expect(projectTwo.name).toBe('Studio Project Two');
    expect(projectTwo.rootPath).toBe(fs.realpathSync(projectTwoDir));
    expect(projectTwo.id).not.toBe(projectOne.id);

    // Activate project 1 and confirm GET /api/daemon/health reflects activeProjectId.
    const actOneRes = await fetch(
      `${daemon.baseUrl}/api/daemon/projects/${projectOne.id}/activate`,
      {
        method: 'POST',
        headers: hostedAuthHeaders,
      },
    );
    expect(actOneRes.status).toBe(200);

    const healthOneRes = await fetch(`${daemon.baseUrl}/api/daemon/health`, {
      headers: {
        Origin: 'https://indosaram.github.io',
        Authorization: `Bearer ${TEST_PAIRING_TOKEN}`,
      },
    });
    expect(healthOneRes.status).toBe(200);
    const healthOne = (await healthOneRes.json()) as DaemonHealthResponse;
    expect(healthOne.ok).toBe(true);
    expect(healthOne.version).toBe(DAEMON_PROTOCOL_VERSION);
    expect(healthOne.activeProjectId).toBe(projectOne.id);
    expect(healthOne.capabilities.xenociBox).toBe(true);

    // Switch to project 2 and confirm GET /api/daemon/health reflects activeProjectId.
    const actTwoRes = await fetch(
      `${daemon.baseUrl}/api/daemon/projects/${projectTwo.id}/activate`,
      {
        method: 'POST',
        headers: hostedAuthHeaders,
      },
    );
    expect(actTwoRes.status).toBe(200);

    const healthTwoRes = await fetch(`${daemon.baseUrl}/api/daemon/health`, {
      headers: {
        Origin: 'https://indosaram.github.io',
        Authorization: `Bearer ${TEST_PAIRING_TOKEN}`,
      },
    });
    expect(healthTwoRes.status).toBe(200);
    const healthTwo = (await healthTwoRes.json()) as DaemonHealthResponse;
    expect(healthTwo.activeProjectId).toBe(projectTwo.id);

    // (d) Trigger POST /api/daemon/native-verify with backend: 'xenoci'.
    const startVerifyRes = await fetch(`${daemon.baseUrl}/api/daemon/native-verify`, {
      method: 'POST',
      headers: hostedAuthHeaders,
      body: JSON.stringify({
        backend: 'xenoci',
        scheme: 'StudioDemo',
        device: 'iPhone 16 Pro',
      }),
    });
    expect(startVerifyRes.status).toBe(202);
    const startedJob = (await startVerifyRes.json()) as DaemonNativeVerifyStartResponse;
    expect(startedJob.jobId).toBeTruthy();
    expect(startedJob.resolvedBackend).toBe('xenoci');

    // Consume NDJSON stream through upload -> build -> grade -> complete.
    const streamRes = await fetch(
      `${daemon.baseUrl}/api/daemon/native-verify/${startedJob.jobId}/stream`,
      {
        headers: {
          Origin: 'https://indosaram.github.io',
          Authorization: `Bearer ${TEST_PAIRING_TOKEN}`,
        },
      },
    );
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get('content-type')).toBe(DAEMON_STREAM_CONTENT_TYPE);

    const ndjsonPayload = await streamRes.text();
    expect(ndjsonPayload).not.toContain(TEST_PAIRING_TOKEN);
    expect(ndjsonPayload).not.toContain(MOCK_XENOCI_TOKEN);
    expect(ndjsonPayload).toContain('[REDACTED]');

    const events = ndjsonPayload
      .trim()
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as NativeVerifyProgressEvent);

    const phases = events
      .filter((evt) => evt.type === 'phase' && typeof evt.phase === 'string')
      .map((evt) => evt.phase);
    expect(phases).toContain('upload');
    expect(phases).toContain('build');
    expect(phases).toContain('grade');
    expect(phases.indexOf('upload')).toBeLessThan(phases.indexOf('build'));
    expect(phases.indexOf('build')).toBeLessThan(phases.indexOf('grade'));

    const artifactEvent = events.find(
      (evt) => evt.type === 'artifact' && evt.artifactName === 'screenshot.png',
    );
    expect(artifactEvent).toBeDefined();

    const completeEvent = events.find((evt) => evt.type === 'complete');
    expect(completeEvent).toBeDefined();
    const report = completeEvent?.report as NativeVerifyReport | undefined;
    expect(report?.passed).toBe(true);
    expect(report?.executionMode).toBe('xenoci');
    expect(report?.provider).toEqual({
      name: 'xenoci',
      sponsor: XENOCI_PROVIDER_INFO.sponsor,
      creditsUrl: XENOCI_PROVIDER_INFO.creditsUrl,
      machine: 'Mac mini M4 Pro',
    });

    // Verify mocked box commands were actually invoked.
    expect(calls.some((c) => c.cmd === 'box' && c.args[0] === 'build')).toBe(true);
    expect(calls.some((c) => c.cmd === 'box' && c.args[0] === 'screenshot')).toBe(true);

    // Download the produced screenshot artifact via GET /api/daemon/native-verify/:jobId/artifacts/<name>.
    const artifactRes = await fetch(
      `${daemon.baseUrl}/api/daemon/native-verify/${startedJob.jobId}/artifacts/screenshot.png`,
      {
        headers: {
          Origin: 'https://indosaram.github.io',
          Authorization: `Bearer ${TEST_PAIRING_TOKEN}`,
        },
      },
    );
    expect(artifactRes.status).toBe(200);
    expect(artifactRes.headers.get('content-type')).toBe('image/png');
    const downloadedBytes = new Uint8Array(await artifactRes.arrayBuffer());
    expect(Array.from(downloadedBytes)).toEqual(Array.from(MOCK_PNG_BYTES));

    // Confirm path-traversal on artifact endpoint fails closed.
    const traversalRes = await fetch(
      `${daemon.baseUrl}/api/daemon/native-verify/${startedJob.jobId}/artifacts/%2e%2e%2fdaemon.json`,
      {
        headers: { Authorization: `Bearer ${TEST_PAIRING_TOKEN}` },
      },
    );
    expect(traversalRes.status).toBe(400);

    // Confirm clean teardown (daemon.stop()).
    await daemon.stop();
    const idx = activeServers.indexOf(daemon);
    if (idx !== -1) activeServers.splice(idx, 1);

    const stateAfterStop = JSON.parse(fs.readFileSync(daemon.statePath, 'utf8')) as {
      pid?: number;
      token: string;
    };
    expect(stateAfterStop.pid).toBeUndefined();
    expect(stateAfterStop.token).toBe(TEST_PAIRING_TOKEN);

    let failedToConnect = false;
    try {
      await fetch(`${daemon.baseUrl}/api/daemon/health`, {
        headers: { Authorization: `Bearer ${TEST_PAIRING_TOKEN}` },
      });
    } catch {
      failedToConnect = true;
    }
    expect(failedToConnect).toBe(true);
  });

  test('openpeach init-ci --provider xenoci --release-ipa generates valid 2-tier workflow YAML via CLI entrypoint', () => {
    const outDir = makeTempDir('op-e2e-init-ci-');
    const outFile = path.join(outDir, 'openpeach.yml');

    // (e) Run `openpeach init-ci --provider xenoci --release-ipa --out <tmp>/openpeach.yml`
    const proc = Bun.spawnSync(
      [
        process.execPath,
        CLI_ENTRY,
        'init-ci',
        '--provider',
        'xenoci',
        '--release-ipa',
        '--out',
        outFile,
      ],
      {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );

    const stdout = new TextDecoder().decode(proc.stdout);
    const stderr = new TextDecoder().decode(proc.stderr);
    expect(proc.exitCode).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toContain(outFile);
    expect(fs.existsSync(outFile)).toBe(true);

    const yamlText = fs.readFileSync(outFile, 'utf8');
    const validation = validateGeneratedWorkflowYaml(yamlText, {
      provider: 'xenoci',
      releaseIpa: true,
    });
    expect(validation.errors).toEqual([]);
    expect(validation.valid).toBe(true);
    expect(validation.jobs).toEqual(['zero-vm-checks', 'native-ios-verify', 'release-ipa']);
    expect(validation.referencedSecrets).toContain('APPLE_CERT_P12_BASE64');
    expect(validation.referencedSecrets).toContain('APPLE_PROVISIONING_PROFILE_BASE64');
    expect(yamlText).toContain('runs-on: ubuntu-latest');
    expect(yamlText).toContain('runs-on: xenoci');
    expect(yamlText).toContain('oven-sh/setup-bun@v2');
    expect(yamlText).toContain('xcodebuild archive');
    expect(yamlText).toContain('xcodebuild -exportArchive');

    // Re-running without --force must refuse to clobber existing workflow (exit code 2).
    const secondProc = Bun.spawnSync(
      [
        process.execPath,
        CLI_ENTRY,
        'init-ci',
        '--provider',
        'xenoci',
        '--release-ipa',
        '--out',
        outFile,
      ],
      {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    expect(secondProc.exitCode).toBe(2);
  });
});
