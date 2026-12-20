import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packFilteredProjectArchive } from '../../qa/src/archive.ts';
import {
  parseWorkerArgs,
  startWorkerServer,
  type RunningWorkerServer,
} from '../src/commands/worker.ts';
import {
  XenoCiVerifyBackend,
  type CommandRunner,
  type CommandRunOptions,
  type CommandRunResult,
} from '../../qa/src/xenoci-backend.ts';

const TEST_TOKEN = 'managed-worker-secret-token-2026';
const FAKE_BOX_API_KEY = 'box_live_super_secret_platform_key_999';
const tempDirs: string[] = [];
const runningServers: RunningWorkerServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (runningServers.length > 0) {
    runningServers.pop()!.stop();
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Managed & Self-Hosted Worker XenoCI Backend', () => {
  test('parseWorkerArgs parses --backend, OPENPEACH_WORKER_BACKEND, --allow-npx, and rejects invalid backend', () => {
    const cliParsed = parseWorkerArgs([
      '--token',
      TEST_TOKEN,
      '--backend',
      'xenoci',
      '--allow-npx',
    ]);
    expect(cliParsed.backendMode).toBe('xenoci');
    expect(cliParsed.allowNpx).toBe(true);

    const envParsed = parseWorkerArgs(['--token', TEST_TOKEN], {
      OPENPEACH_WORKER_BACKEND: 'local',
    });
    expect(envParsed.backendMode).toBe('local');
    expect(envParsed.allowNpx).toBe(false);

    expect(() =>
      parseWorkerArgs(['--token', TEST_TOKEN, '--backend', 'bogus'])
    ).toThrow(/Invalid --backend/);
  });

  test('XenoCiVerifyBackend redacts BOX_API_KEY, collects device-build.zip on req.deviceBuild, and runs box ship on req.shipToTestFlight', async () => {
    const projectDir = makeTempDir('openpeach-xeno-proj-');
    const deviceOutDir = makeTempDir('openpeach-xeno-device-out-');
    const shipOutDir = makeTempDir('openpeach-xeno-ship-out-');
    const calls: string[][] = [];

    const runner: CommandRunner = {
      async run(_cmd: string, args: string[], opts?: CommandRunOptions): Promise<CommandRunResult> {
        calls.push(args);
        if (args[0] === '--version') {
          return { exitCode: 0, stdout: 'box 1.4.0\n', stderr: '', timedOut: false, aborted: false, durationMs: 5 };
        }
        if (args[0] === 'build' && args.includes('--device-build')) {
          const outJobDir = path.join(opts!.cwd!, '.box', 'out', 'job-device-42');
          fs.mkdirSync(outJobDir, { recursive: true });
          fs.writeFileSync(path.join(outJobDir, 'device-build.zip'), 'FAKE-ZIP-PAYLOAD');
          opts?.onStdoutLine?.(`job=job-device-42 key=${FAKE_BOX_API_KEY} device-build ready`);
          return {
            exitCode: 0,
            stdout: `job=job-device-42 key=${FAKE_BOX_API_KEY}\n`,
            stderr: '',
            timedOut: false,
            aborted: false,
            durationMs: 25,
          };
        }
        if (args[0] === 'ship') {
          opts?.onStdoutLine?.('Uploaded build 42 to App Store Connect (TestFlight)');
          return {
            exitCode: 0,
            stdout: 'Uploaded build 42 to App Store Connect (TestFlight)\n',
            stderr: '',
            timedOut: false,
            aborted: false,
            durationMs: 30,
          };
        }
        return { exitCode: 0, stdout: '', stderr: '', timedOut: false, aborted: false, durationMs: 5 };
      },
    };

    const backend = new XenoCiVerifyBackend({
      runner,
      env: { BOX_API_KEY: FAKE_BOX_API_KEY },
    });

    // 1. Per-request deviceBuild: true collects device-build.zip and redacts BOX_API_KEY
    const deviceEvents: string[] = [];
    const deviceReport = await backend.verify(
      {
        projectDir,
        platform: 'ios',
        profile: false,
        outDir: deviceOutDir,
        deviceBuild: true,
      },
      (evt) => deviceEvents.push(evt.message)
    );

    expect(deviceReport.passed).toBe(true);
    expect(deviceReport.device.name).toBe('iOS Device Build');
    expect(deviceReport.artifacts['device-build.zip']).toBe(path.join(deviceOutDir, 'device-build.zip'));
    expect(fs.readFileSync(path.join(deviceOutDir, 'device-build.zip'), 'utf8')).toBe('FAKE-ZIP-PAYLOAD');
    expect(deviceEvents.join('\n')).not.toContain(FAKE_BOX_API_KEY);
    expect(JSON.stringify(deviceReport)).not.toContain(FAKE_BOX_API_KEY);

    // 2. Per-request shipToTestFlight: true invokes `box ship --platform ios`
    const shipReport = await backend.verify({
      projectDir,
      platform: 'ios',
      scheme: 'DemoApp',
      profile: false,
      outDir: shipOutDir,
      shipToTestFlight: true,
    });
    expect(shipReport.passed).toBe(true);
    expect(shipReport.device.name).toBe('iOS TestFlight');
    expect(calls.some((a) => a[0] === 'ship' && a.includes('--scheme') && a.includes('DemoApp'))).toBe(true);
  });

  test('openpeach worker --backend xenoci serves device-build.zip over HTTP + NDJSON with BOX_API_KEY redacted', async () => {
    const cacheDir = makeTempDir('openpeach-worker-xeno-cache-');

    const runner: CommandRunner = {
      async run(_cmd: string, args: string[], opts?: CommandRunOptions): Promise<CommandRunResult> {
        if (args[0] === '--version') {
          return { exitCode: 0, stdout: 'box 1.4.0\n', stderr: '', timedOut: false, aborted: false, durationMs: 4 };
        }
        const outJobDir = path.join(opts!.cwd!, '.box', 'out', 'job-99');
        fs.mkdirSync(outJobDir, { recursive: true });
        fs.writeFileSync(path.join(outJobDir, 'device-build.zip'), 'MANAGED-IPHONE-ARCHIVE');
        opts?.onStdoutLine?.(`Building with ${FAKE_BOX_API_KEY}`);
        return {
          exitCode: 0,
          stdout: `job=job-99 done\n`,
          stderr: '',
          timedOut: false,
          aborted: false,
          durationMs: 15,
        };
      },
    };

    const server = startWorkerServer({
      token: TEST_TOKEN,
      port: 0,
      cacheDir,
      backendMode: 'xenoci',
      backend: new XenoCiVerifyBackend({
        runner,
        env: { BOX_API_KEY: FAKE_BOX_API_KEY },
      }),
    });
    runningServers.push(server);

    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    // 1. Health check reports backendMode: 'xenoci'
    const healthRes = await fetch(`${server.url}/v1/health`, { headers: authHeader });
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as Record<string, any>;
    expect(health.backendMode).toBe('xenoci');
    expect(health.backend.ok).toBe(true);

    // 2. Submit multipart job with deviceBuild: true
    const srcProj = makeTempDir('openpeach-worker-xeno-src-');
    const archiveOut = path.join(makeTempDir('openpeach-worker-xeno-tar-'), 'workspace.tar.gz');
    fs.writeFileSync(path.join(srcProj, 'App.swift'), 'import SwiftUI\n', 'utf8');
    const packed = await packFilteredProjectArchive(srcProj, archiveOut);
    const archiveBytes = new Uint8Array(fs.readFileSync(packed.archivePath));
    const form = new FormData();
    form.set(
      'metadata',
      JSON.stringify({
        contentHash: packed.contentHash,
        request: {
          platform: 'ios',
          profile: false,
          deviceBuild: true,
        },
      })
    );
    form.set('archive', new Blob([archiveBytes], { type: 'application/gzip' }), 'workspace.tar.gz');

    const createRes = await fetch(`${server.url}/v1/jobs`, {
      method: 'POST',
      headers: authHeader,
      body: form,
    });
    expect(createRes.status).toBe(202);
    const created = (await createRes.json()) as { jobId: string };

    // 3. Stream NDJSON until complete
    const streamRes = await fetch(`${server.url}/v1/jobs/${created.jobId}/stream`, {
      headers: authHeader,
    });
    expect(streamRes.status).toBe(200);
    const ndjson = await streamRes.text();
    expect(ndjson).not.toContain(FAKE_BOX_API_KEY);
    expect(ndjson).toContain('device-build.zip');

    // 4. Download device-build.zip artifact
    const zipRes = await fetch(`${server.url}/v1/jobs/${created.jobId}/artifacts/device-build.zip`, {
      headers: authHeader,
    });
    expect(zipRes.status).toBe(200);
    expect(await zipRes.text()).toBe('MANAGED-IPHONE-ARCHIVE');
  });
});
