import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  parseShareArgs,
  prepareShareBuild,
  ShareCommandError,
  startPreviewServer,
} from '../src/commands/share.ts';
import {
  getCacheControlHeader,
  getMimeType,
  IMMUTABLE_CACHE_CONTROL,
  NO_CACHE_CONTROL,
  S3UploadError,
  sha256Hex,
  signAwsV4Request,
  uploadDirectoryToS3,
} from '../src/storage/s3-adapter.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');

const tempDirs: string[] = [];
const activeServers: Array<{ stop: () => void }> = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createSampleRnFixture(rootDir: string, appName = 'share-rn-demo'): string {
  fs.mkdirSync(rootDir, { recursive: true });
  fs.writeFileSync(
    path.join(rootDir, 'package.json'),
    JSON.stringify(
      {
        name: appName,
        version: '1.0.0',
        main: 'App.tsx',
        dependencies: {
          react: '^19.0.0',
          'react-native': '^0.79.0',
          expo: '^53.0.0',
        },
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(rootDir, 'App.tsx'),
    `import React from 'react';
import { View, Text } from 'react-native';

export default function App() {
  return (
    <View style={{ flex: 1, backgroundColor: '#111827', alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: '#F9FAFB', fontSize: 22 }}>OpenPeach Share Demo</Text>
    </View>
  );
}
`,
    'utf8'
  );
  return rootDir;
}

function sendRawHttpRequest(port: number, rawRequestPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(
        `GET ${rawRequestPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`
      );
    });
    let raw = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      raw += chunk;
    });
    socket.on('end', () => {
      const statusLine = raw.split('\r\n', 1)[0] ?? '';
      const statusMatch = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})/);
      const status = statusMatch ? Number(statusMatch[1]) : 0;
      const bodyIndex = raw.indexOf('\r\n\r\n');
      const body = bodyIndex >= 0 ? raw.slice(bodyIndex + 4) : '';
      resolve({ status, body });
    });
    socket.on('error', reject);
  });
}

afterAll(() => {
  for (const s of activeServers) {
    try {
      s.stop();
    } catch {
      // ignore cleanup errors
    }
  }
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('openpeach share — argument parsing & header policies', () => {
  test('parses --serve and --upload arguments cleanly', () => {
    const serveArgs = parseShareArgs([
      './demo-app',
      '--serve',
      '--port',
      '0',
      '--host',
      '127.0.0.1',
      '--preview-id',
      'My Preview 01',
      '--coop-coep',
    ]);
    expect(serveArgs.mode).toBe('serve');
    expect(serveArgs.port).toBe(0);
    expect(serveArgs.host).toBe('127.0.0.1');
    expect(serveArgs.previewId).toBe('My-Preview-01');
    expect(serveArgs.coopCoep).toBe(true);

    const uploadArgs = parseShareArgs([
      './dist-preview',
      '--upload',
      'r2',
      '--bucket=openpeach-previews',
      '--endpoint',
      'http://127.0.0.1:9000',
      '--region',
      'auto',
      '--prefix',
      'pr-42',
      '--public-url',
      'https://previews.openpeach.dev',
      '--dry-run',
    ]);
    expect(uploadArgs.mode).toBe('upload');
    expect(uploadArgs.uploadProvider).toBe('r2');
    expect(uploadArgs.bucket).toBe('openpeach-previews');
    expect(uploadArgs.endpoint).toBe('http://127.0.0.1:9000');
    expect(uploadArgs.region).toBe('auto');
    expect(uploadArgs.prefix).toBe('pr-42');
    expect(uploadArgs.publicUrl).toBe('https://previews.openpeach.dev');
    expect(uploadArgs.dryRun).toBe(true);
  });

  test('rejects invalid flag combinations and bad ports', () => {
    expect(() => parseShareArgs([])).toThrow(ShareCommandError);
    expect(() => parseShareArgs(['./demo'])).toThrow(ShareCommandError);
    expect(() => parseShareArgs(['./demo', '--serve', '--upload', 's3'])).toThrow(ShareCommandError);
    expect(() => parseShareArgs(['./demo', '--upload', 'gcs'])).toThrow(ShareCommandError);
    expect(() => parseShareArgs(['./demo', '--serve', '--port', '99999'])).toThrow(ShareCommandError);
    expect(() => parseShareArgs(['./demo', '--serve', '--bogus'])).toThrow(ShareCommandError);
  });

  test('assigns immutable Cache-Control to hashed/asset files and no-cache to HTML/manifest', () => {
    expect(getCacheControlHeader('index.html')).toBe(NO_CACHE_CONTROL);
    expect(getCacheControlHeader('manifest.json')).toBe(NO_CACHE_CONTROL);
    expect(getCacheControlHeader('canvaskit/canvaskit.a1b2c3d4.wasm')).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(getCacheControlHeader('assets/app.deadbeef.js')).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(getCacheControlHeader('fonts/Inter-Variable.ttf')).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(getCacheControlHeader('compositor-worker.0123456789ab.js')).toBe(IMMUTABLE_CACHE_CONTROL);

    expect(getMimeType('canvaskit.a1b2c3d4.wasm')).toBe('application/wasm');
    expect(getMimeType('app.deadbeef.js')).toBe('application/javascript; charset=utf-8');
    expect(getMimeType('Inter-Variable.ttf')).toBe('font/ttf');
    expect(getMimeType('index.html')).toBe('text/html; charset=utf-8');
  });
});

describe('openpeach share --serve — self-hosted Bun preview server', () => {
  test('builds RN fixture, serves under /previews/<id>/ with immutable CDN headers, and blocks path traversal', async () => {
    const fixtureDir = createSampleRnFixture(makeTempDir('openpeach-share-fixture-'));
    const outDir = makeTempDir('openpeach-share-built-');

    const prepared = await prepareShareBuild({
      targetDir: fixtureDir,
      mode: 'serve',
      outDir,
      previewId: 'demo-preview',
    });
    expect(prepared.rebuilt).toBe(true);
    expect(prepared.previewId).toBe('demo-preview');

    // Reusing an already-built directory skips rebuild
    const reused = await prepareShareBuild({
      targetDir: outDir,
      mode: 'serve',
    });
    expect(reused.rebuilt).toBe(false);
    expect(reused.previewId).toBe('demo-preview');

    const running = startPreviewServer({
      outDir: prepared.outDir,
      previewId: prepared.previewId,
      port: 0,
      host: '127.0.0.1',
      coopCoep: true,
    });
    activeServers.push(running);

    expect(running.port).toBeGreaterThan(0);
    expect(running.url).toBe(`http://127.0.0.1:${running.port}/previews/demo-preview/`);

    // 1. Root redirects to /previews/<id>/
    const rootRes = await fetch(`http://127.0.0.1:${running.port}/`, { redirect: 'manual' });
    expect(rootRes.status).toBe(302);
    expect(rootRes.headers.get('location')).toBe('/previews/demo-preview/');

    // 2. index.html -> Cache-Control: no-cache + COOP/COEP
    const htmlRes = await fetch(`${running.url}index.html`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(htmlRes.headers.get('cache-control')).toBe('no-cache');
    expect(htmlRes.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(htmlRes.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    const htmlText = await htmlRes.text();
    expect(htmlText).toContain('__OPENPEACH_STATIC_CONFIG__');

    // 3. CanvasKit .wasm -> application/wasm + immutable cache header
    const ckWasmRel = prepared.manifest.assets.canvaskitWasmUrl;
    const wasmRes = await fetch(`${running.url}${ckWasmRel}`);
    expect(wasmRes.status).toBe(200);
    expect(wasmRes.headers.get('content-type')).toBe('application/wasm');
    expect(wasmRes.headers.get('cache-control')).toBe(IMMUTABLE_CACHE_CONTROL);
    const wasmBytes = new Uint8Array(await wasmRes.arrayBuffer());
    expect(wasmBytes.byteLength).toBeGreaterThan(1024);

    // 4. App JS bundle -> application/javascript + immutable cache header
    const appBundleRel = prepared.manifest.appBundle!;
    const jsRes = await fetch(`${running.url}${appBundleRel}`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
    expect(jsRes.headers.get('cache-control')).toBe(IMMUTABLE_CACHE_CONTROL);

    // 5. Bundled font -> font/ttf + immutable cache header
    const firstFont = prepared.manifest.assets.fonts.find((f) => f.endsWith('.ttf'));
    expect(firstFont).toBeTruthy();
    const fontRes = await fetch(`${running.url}${firstFont}`);
    expect(fontRes.status).toBe(200);
    expect(fontRes.headers.get('content-type')).toBe('font/ttf');
    expect(fontRes.headers.get('cache-control')).toBe(IMMUTABLE_CACHE_CONTROL);

    // 6. HEAD works and POST is 405
    const headRes = await fetch(`${running.url}index.html`, { method: 'HEAD' });
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe('');

    const postRes = await fetch(`${running.url}index.html`, { method: 'POST' });
    expect(postRes.status).toBe(405);

    // 7. Unrelated prefix returns 404
    const wrongPrefixRes = await fetch(`http://127.0.0.1:${running.port}/previews/other-id/index.html`);
    expect(wrongPrefixRes.status).toBe(404);

    // 8. Path traversal attacks (raw socket so client doesn't normalize `..`)
    const traversalPayloads = [
      '/previews/demo-preview/../../etc/passwd',
      '/previews/demo-preview/%2e%2e/%2e%2e/etc/passwd',
      '/previews/demo-preview/assets/..%2f..%2f..%2fetc/passwd',
      '/previews/demo-preview/..%5c..%5cetc/passwd',
      '/previews/demo-preview/%00index.html',
    ];
    for (const payload of traversalPayloads) {
      const rawRes = await sendRawHttpRequest(running.port, payload);
      expect([400, 403, 404]).toContain(rawRes.status);
      expect(rawRes.body).not.toContain('root:x:0:0');
    }

    // 9. Symlink escape attempt inside outDir is rejected with 403
    const outsideSecretFile = path.join(makeTempDir('openpeach-secret-'), 'secret.txt');
    fs.writeFileSync(outsideSecretFile, 'TOP_SECRET_OUTSIDE_ROOT', 'utf8');
    const escapeSymlink = path.join(outDir, 'escape-link.txt');
    fs.symlinkSync(outsideSecretFile, escapeSymlink);
    const symlinkRes = await fetch(`${running.url}escape-link.txt`);
    expect(symlinkRes.status).toBe(403);
    expect(await symlinkRes.text()).not.toContain('TOP_SECRET_OUTSIDE_ROOT');

    running.stop();
  });

  test('CLI subprocess openpeach share <fixture> --serve --port 0 prints ready URL and serves preview', async () => {
    const fixtureDir = createSampleRnFixture(makeTempDir('openpeach-share-cli-'), 'cli-serve-demo');
    const proc = Bun.spawn(
      ['bun', CLI_ENTRY, 'share', fixtureDir, '--serve', '--port', '0', '--preview-id', 'cli-live'],
      {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      }
    );

    try {
      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();
      let output = '';
      const deadline = Date.now() + 15000;
      let readyUrl: string | null = null;

      while (Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        output += decoder.decode(value, { stream: true });
        const match = output.match(/URL:\s+(http:\/\/127\.0\.0\.1:\d+\/previews\/cli-live\/)/);
        if (match) {
          readyUrl = match[1]!;
          break;
        }
      }
      reader.releaseLock();

      expect(readyUrl).toBeTruthy();
      const res = await fetch(`${readyUrl!}index.html`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe(NO_CACHE_CONTROL);
      expect(await res.text()).toContain('__OPENPEACH_STATIC_CONFIG__');
    } finally {
      proc.kill();
      await proc.exited;
    }
  });

  test('CLI subprocess fails cleanly on nonexistent directory', async () => {
    const proc = Bun.spawn(
      ['bun', CLI_ENTRY, 'share', '/nonexistent/openpeach-missing-dir', '--serve', '--port', '0'],
      {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      }
    );
    const exitCode = await proc.exited;
    const stderr = await new Response(proc.stderr).text();
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain('Directory does not exist');
  });
});

describe('openpeach share --upload s3 — pure-Bun AWS SigV4 adapter', () => {
  test('uploads built preview to local loopback mock S3 server with verified SigV4 headers & CDN Cache-Control', async () => {
    const fixtureDir = createSampleRnFixture(makeTempDir('openpeach-s3-fixture-'), 's3-upload-demo');
    const outDir = makeTempDir('openpeach-s3-built-');
    const prepared = await prepareShareBuild({
      targetDir: fixtureDir,
      mode: 'upload',
      outDir,
      previewId: 's3-preview',
    });

    const accessKeyId = 'AKIAOPENPEACHTEST001';
    const secretAccessKey = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYOPENPEACHSECRET';
    const region = 'us-east-1';

    interface CapturedPut {
      pathname: string;
      authorization: string;
      contentType: string;
      cacheControl: string;
      amzDate: string;
      amzContentSha256: string;
      bodySha256: string;
      bytes: number;
    }
    const captured: CapturedPut[] = [];

    const mockS3 = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        if (req.method !== 'PUT') {
          return new Response('Method Not Allowed', { status: 405 });
        }
        const url = new URL(req.url);
        const bytes = new Uint8Array(await req.arrayBuffer());
        const bodySha256 = await sha256Hex(bytes);
        captured.push({
          pathname: url.pathname,
          authorization: req.headers.get('authorization') ?? '',
          contentType: req.headers.get('content-type') ?? '',
          cacheControl: req.headers.get('cache-control') ?? '',
          amzDate: req.headers.get('x-amz-date') ?? '',
          amzContentSha256: req.headers.get('x-amz-content-sha256') ?? '',
          bodySha256,
          bytes: bytes.byteLength,
        });
        return new Response(null, {
          status: 200,
          headers: { ETag: `"${bodySha256.slice(0, 32)}"` },
        });
      },
    });
    activeServers.push({ stop: () => mockS3.stop(true) });

    const fixedNow = new Date('2026-04-15T12:34:56.000Z');
    const result = await uploadDirectoryToS3({
      sourceDir: prepared.outDir,
      bucket: 'openpeach-previews',
      prefix: 'previews/s3-preview',
      endpoint: `http://127.0.0.1:${mockS3.port}`,
      region,
      publicUrl: 'https://cdn.openpeach.test',
      accessKeyId,
      secretAccessKey,
      now: fixedNow,
    });

    expect(result.dryRun).toBe(false);
    expect(result.uploaded.length).toBeGreaterThanOrEqual(6);
    expect(captured.length).toBe(result.uploaded.length);
    expect(result.publicUrl).toBe('https://cdn.openpeach.test/previews/s3-preview/index.html');

    // Verify `index.html` is uploaded LAST
    expect(captured[captured.length - 1]!.pathname).toBe(
      '/openpeach-previews/previews/s3-preview/index.html'
    );

    // Verify every captured PUT has valid SigV4 headers & matching payload SHA-256
    for (const item of captured) {
      expect(item.amzDate).toBe('20260415T123456Z');
      expect(item.amzContentSha256).toBe(item.bodySha256);
      expect(item.authorization).toMatch(
        /^AWS4-HMAC-SHA256 Credential=AKIAOPENPEACHTEST001\/20260415\/us-east-1\/s3\/aws4_request, SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
      );
    }

    // Cryptographically verify SigV4 signature on index.html against independent signing
    const indexPut = captured.find((c) => c.pathname.endsWith('/index.html'))!;
    const indexBytes = new Uint8Array(fs.readFileSync(path.join(outDir, 'index.html')));
    const expectedSig = await signAwsV4Request({
      method: 'PUT',
      url: `http://127.0.0.1:${mockS3.port}/openpeach-previews/previews/s3-preview/index.html`,
      region,
      accessKeyId,
      secretAccessKey,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': NO_CACHE_CONTROL,
      },
      body: indexBytes,
      now: fixedNow,
    });
    expect(indexPut.authorization).toBe(expectedSig.authorization);
    expect(indexPut.cacheControl).toBe(NO_CACHE_CONTROL);
    expect(indexPut.contentType).toBe('text/html; charset=utf-8');

    // Verify CanvasKit wasm PUT headers
    const wasmPut = captured.find((c) => c.pathname.endsWith('.wasm') && c.pathname.includes('canvaskit'))!;
    expect(wasmPut).toBeTruthy();
    expect(wasmPut.contentType).toBe('application/wasm');
    expect(wasmPut.cacheControl).toBe(IMMUTABLE_CACHE_CONTROL);

    // Verify CLI subprocess `--upload s3` works end-to-end against loopback mock S3
    const beforeCliCount = captured.length;
    const cliProc = Bun.spawn(
      [
        'bun',
        CLI_ENTRY,
        'share',
        outDir,
        '--upload',
        's3',
        '--bucket',
        'openpeach-previews',
        '--endpoint',
        `http://127.0.0.1:${mockS3.port}`,
        '--prefix',
        'cli-e2e',
        '--public-url',
        'https://cdn.openpeach.test',
      ],
      {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
        env: {
          ...process.env,
          OPENPEACH_S3_ACCESS_KEY: accessKeyId,
          OPENPEACH_S3_SECRET_KEY: secretAccessKey,
          OPENPEACH_S3_REGION: region,
        },
      }
    );
    const cliExit = await cliProc.exited;
    const cliStdout = await new Response(cliProc.stdout).text();
    const cliStderr = await new Response(cliProc.stderr).text();
    expect(cliExit).toBe(0);
    expect(cliStdout).toContain('https://cdn.openpeach.test/cli-e2e/index.html');
    expect(cliStdout).not.toContain(secretAccessKey);
    expect(cliStderr).not.toContain(secretAccessKey);
    expect(captured.length).toBeGreaterThan(beforeCliCount);

    // Verify --dry-run succeeds without credentials and sends zero HTTP requests
    const countBeforeDryRun = captured.length;
    const dryRunResult = await uploadDirectoryToS3({
      sourceDir: outDir,
      bucket: 'openpeach-previews',
      prefix: 'dry-run-test',
      endpoint: `http://127.0.0.1:${mockS3.port}`,
      dryRun: true,
      env: {},
    });
    expect(dryRunResult.dryRun).toBe(true);
    expect(dryRunResult.uploaded.length).toBeGreaterThanOrEqual(6);
    expect(captured.length).toBe(countBeforeDryRun);

    mockS3.stop(true);
  });

  test('fails cleanly when S3/R2 credentials are missing and never leaks secrets on HTTP 403', async () => {
    const builtDir = makeTempDir('openpeach-s3-fail-');
    fs.writeFileSync(path.join(builtDir, 'index.html'), '<html></html>', 'utf8');
    fs.writeFileSync(
      path.join(builtDir, 'manifest.json'),
      JSON.stringify({ version: 1, mode: 'static', previewId: 'fail-test' }),
      'utf8'
    );

    // 1. Missing credentials fails cleanly (library & CLI subprocess)
    await expect(
      uploadDirectoryToS3({
        sourceDir: builtDir,
        bucket: 'openpeach-previews',
        endpoint: 'http://127.0.0.1:9999',
        env: {},
      })
    ).rejects.toThrow(S3UploadError);

    const missingCredsProc = Bun.spawn(
      [
        'bun',
        CLI_ENTRY,
        'share',
        builtDir,
        '--upload',
        's3',
        '--bucket',
        'openpeach-previews',
        '--endpoint',
        'http://127.0.0.1:9999',
      ],
      {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
        env: {
          PATH: process.env.PATH ?? '',
          HOME: process.env.HOME ?? '',
        },
      }
    );
    const missingExit = await missingCredsProc.exited;
    const missingStderr = await new Response(missingCredsProc.stderr).text();
    expect(missingExit).not.toBe(0);
    expect(missingStderr).toContain('Missing S3/R2 credentials');

    // 2. Mock HTTP 403 AccessDenied — even if server echoes secret, CLI redacts it!
    const superSecret = 'SUPER_SECRET_KEY_NEVER_LEAK_987654321';
    const forbiddenS3 = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        return new Response(
          `<Error><Code>AccessDenied</Code><Message>Denied for ${superSecret}</Message></Error>`,
          { status: 403, statusText: 'Forbidden' }
        );
      },
    });
    activeServers.push({ stop: () => forbiddenS3.stop(true) });

    const forbiddenProc = Bun.spawn(
      [
        'bun',
        CLI_ENTRY,
        'share',
        builtDir,
        '--upload',
        's3',
        '--bucket',
        'openpeach-previews',
        '--endpoint',
        `http://127.0.0.1:${forbiddenS3.port}`,
      ],
      {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
        env: {
          ...process.env,
          AWS_ACCESS_KEY_ID: 'AKIATEST403',
          AWS_SECRET_ACCESS_KEY: superSecret,
        },
      }
    );
    const forbiddenExit = await forbiddenProc.exited;
    const forbiddenStdout = await new Response(forbiddenProc.stdout).text();
    const forbiddenStderr = await new Response(forbiddenProc.stderr).text();

    expect(forbiddenExit).not.toBe(0);
    expect(forbiddenStderr).toContain('HTTP 403');
    expect(forbiddenStderr).toContain('[REDACTED]');
    expect(forbiddenStdout).not.toContain(superSecret);
    expect(forbiddenStderr).not.toContain(superSecret);

    forbiddenS3.stop(true);
  });
});

describe('AWS SigV4 canonical query', () => {
  const awsExample = {
    region: 'us-east-1',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    now: new Date('2013-05-24T00:00:00Z'),
  };

  test('matches the AWS S3 documented GET Bucket (List Objects) example signature', async () => {
    const signed = await signAwsV4Request({
      ...awsExample,
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J',
    });
    expect(signed.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7'
    );
  });

  test('sorts encoded query names then values in byte order, not locale order', async () => {
    const signed = await signAwsV4Request({
      ...awsExample,
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/?b=1&a=2&Z=3&_x=4&A-b=5&a=1&a=B',
    });
    expect(signed.canonicalRequest.split('\n')[2]).toBe('A-b=5&Z=3&_x=4&a=1&a=2&a=B&b=1');
  });
});
