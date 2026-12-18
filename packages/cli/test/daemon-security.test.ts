import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  NativeBackendProvider,
  NativeExecutionMode,
  NativeVerifyReport,
  NativeVerifyRequest,
  XenoCiBackendOptions,
} from '../../qa/src/index';
import {
  DAEMON_PROTOCOL_VERSION,
  DAEMON_ROUTES,
  DAEMON_STREAM_CONTENT_TYPE,
  DEFAULT_ALLOWED_ORIGINS,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  WS_TOKEN_SUBPROTOCOL_PREFIX,
} from '../src/daemon/protocol';
import {
  constantTimeTokenEquals,
  evaluateOriginAndPna,
  generatePairingToken,
  isAllowedLoopbackHostHeader,
  isLoopbackHost,
  loadOrCreateDaemonState,
  redactDaemonSecrets,
  verifyHttpBearerToken,
  verifyWsAuthToken,
} from '../src/daemon/security';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('daemon protocol constants & native verify type contracts', () => {
  test('freezes daemon protocol constants and routes', () => {
    expect(DAEMON_PROTOCOL_VERSION).toBe(1);
    expect(DEFAULT_DAEMON_PORT).toBe(4791);
    expect(DEFAULT_DAEMON_HOST).toBe('127.0.0.1');
    expect(WS_TOKEN_SUBPROTOCOL_PREFIX).toBe('openpeach-token.');
    expect(DAEMON_STREAM_CONTENT_TYPE).toBe('application/x-ndjson; charset=utf-8');
    expect(DEFAULT_ALLOWED_ORIGINS).toEqual([
      'https://indosaram.github.io',
      'https://app.openpeach.dev',
    ]);
    expect(DAEMON_ROUTES.HEALTH).toBe('/api/daemon/health');
    expect(DAEMON_ROUTES.PROJECTS).toBe('/api/daemon/projects');
    expect(DAEMON_ROUTES.PROJECT_BY_ID).toBe('/api/daemon/projects/:id');
    expect(DAEMON_ROUTES.PROJECT_ACTIVATE).toBe('/api/daemon/projects/:id/activate');
    expect(DAEMON_ROUTES.NATIVE_VERIFY).toBe('/api/daemon/native-verify');
    expect(DAEMON_ROUTES.NATIVE_VERIFY_JOB).toBe('/api/daemon/native-verify/:jobId');
    expect(DAEMON_ROUTES.NATIVE_VERIFY_STREAM).toBe('/api/daemon/native-verify/:jobId/stream');
    expect(DAEMON_ROUTES.NATIVE_VERIFY_ARTIFACT).toBe(
      '/api/daemon/native-verify/:jobId/artifacts/:name',
    );
  });

  test('accepts widened NativeBackendProvider, NativeExecutionMode, AbortSignal, and XenoCiBackendOptions', () => {
    const providers: NativeBackendProvider[] = ['auto', 'local', 'remote', 'xenoci'];
    const modes: NativeExecutionMode[] = ['local', 'remote', 'xenoci'];
    const controller = new AbortController();
    const req: NativeVerifyRequest = {
      projectDir: '/tmp/app',
      platform: 'ios',
      profile: false,
      outDir: '/tmp/out',
      signal: controller.signal,
    };
    const opts: XenoCiBackendOptions = {
      boxBin: 'box',
      allowNpx: false,
      deviceBuild: true,
      timeoutMs: 120_000,
      env: { XENOCI_TOKEN: 'dummy' },
    };
    const report: Pick<NativeVerifyReport, 'executionMode' | 'provider'> = {
      executionMode: 'xenoci',
      provider: {
        name: 'xenoci',
        sponsor: 'XenoCI (Mac mini M4)',
        machine: 'mac-mini-m4',
        creditsUrl: 'https://docs.xenoci.com/setup',
      },
    };
    expect(providers).toHaveLength(4);
    expect(modes).toHaveLength(3);
    expect(req.signal).toBe(controller.signal);
    expect(opts.allowNpx).toBe(false);
    expect(report.provider?.name).toBe('xenoci');
  });
});

describe('daemon security: loopback & DNS-rebinding Host validation', () => {
  test('isLoopbackHost accepts only 127.0.0.1, ::1, and localhost', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost(' LOCALHOST ')).toBe(true);

    expect(isLoopbackHost('0.0.0.0')).toBe(false);
    expect(isLoopbackHost('::')).toBe(false);
    expect(isLoopbackHost('127.0.0.2')).toBe(false);
    expect(isLoopbackHost('192.168.1.10')).toBe(false);
    expect(isLoopbackHost('localhost.evil.test')).toBe(false);
    expect(isLoopbackHost('127.0.0.1:4791')).toBe(false);
    expect(isLoopbackHost('')).toBe(false);
  });

  test('isAllowedLoopbackHostHeader strictly enforces 127.0.0.1:<port> or localhost:<port>', () => {
    expect(isAllowedLoopbackHostHeader('127.0.0.1:4791', 4791)).toBe(true);
    expect(isAllowedLoopbackHostHeader('localhost:4791', 4791)).toBe(true);
    expect(isAllowedLoopbackHostHeader('LOCALHOST:4791', 4791)).toBe(true);

    // DNS rebinding & malformed host headers
    expect(isAllowedLoopbackHostHeader('evil.rebind.test:4791', 4791)).toBe(false);
    expect(isAllowedLoopbackHostHeader('attacker.local:4791', 4791)).toBe(false);
    expect(isAllowedLoopbackHostHeader('127.0.0.1:9999', 4791)).toBe(false);
    expect(isAllowedLoopbackHostHeader('127.0.0.1', 4791)).toBe(false);
    expect(isAllowedLoopbackHostHeader('localhost', 4791)).toBe(false);
    expect(isAllowedLoopbackHostHeader('localhost:4791.evil.com', 4791)).toBe(false);
    expect(isAllowedLoopbackHostHeader('0.0.0.0:4791', 4791)).toBe(false);
    expect(isAllowedLoopbackHostHeader(null, 4791)).toBe(false);
    expect(isAllowedLoopbackHostHeader('', 4791)).toBe(false);
    expect(isAllowedLoopbackHostHeader('127.0.0.1:4791', 0)).toBe(false);
    expect(isAllowedLoopbackHostHeader('127.0.0.1:4791', 70000)).toBe(false);
  });
});

describe('daemon security: scoped HTTP Bearer & WS token verification', () => {
  const validToken = generatePairingToken();

  test('constantTimeTokenEquals handles matching, mismatched, empty, and different-length tokens without RangeError', () => {
    expect(constantTimeTokenEquals(validToken, validToken)).toBe(true);
    expect(constantTimeTokenEquals('short', validToken)).toBe(false);
    expect(constantTimeTokenEquals(`${validToken}extra-bytes`, validToken)).toBe(false);
    expect(constantTimeTokenEquals('', validToken)).toBe(false);
    expect(constantTimeTokenEquals(validToken, '')).toBe(false);
  });

  test('verifyHttpBearerToken passes valid Authorization Bearer header', () => {
    const req = new Request('http://127.0.0.1:4791/api/daemon/health', {
      headers: { Authorization: `Bearer ${validToken}` },
    });
    expect(verifyHttpBearerToken(req, validToken)).toEqual({ ok: true });
  });

  test('verifyHttpBearerToken rejects ?token= query param on HTTP REST routes with 401 and no token leakage', () => {
    const req = new Request(
      `http://127.0.0.1:4791/api/daemon/health?token=${validToken}`,
    );
    const res = verifyHttpBearerToken(req, validToken);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(401);
      expect(res.error).not.toContain(validToken);
    }
  });

  test('verifyHttpBearerToken rejects malformed Authorization headers with 401', () => {
    const cases = [
      new Request('http://127.0.0.1:4791/api/daemon/health', {
        headers: { Authorization: `Basic ${validToken}` },
      }),
      new Request('http://127.0.0.1:4791/api/daemon/health', {
        headers: { Authorization: 'Bearer   ' },
      }),
      new Request('http://127.0.0.1:4791/api/daemon/health', {
        headers: { Authorization: `Bearer ${validToken} extra` },
      }),
    ];
    for (const req of cases) {
      const res = verifyHttpBearerToken(req, validToken);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(401);
        expect(res.error).not.toContain(validToken);
      }
    }
  });

  test('verifyHttpBearerToken rejects wrong-length and wrong-value Bearer tokens with 403 and no RangeError or leakage', () => {
    const wrongShort = 'too-short';
    const wrongLong = `${validToken}-tampered-suffix`;
    for (const bad of [wrongShort, wrongLong]) {
      const req = new Request('http://127.0.0.1:4791/api/daemon/health', {
        headers: { Authorization: `Bearer ${bad}` },
      });
      const res = verifyHttpBearerToken(req, validToken);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(403);
        expect(res.error).not.toContain(bad);
        expect(res.error).not.toContain(validToken);
      }
    }
  });

  test('verifyWsAuthToken accepts Bearer header, ?token= query param, and Sec-WebSocket-Protocol', () => {
    const bearerReq = new Request('http://127.0.0.1:4791/ws', {
      headers: { Authorization: `Bearer ${validToken}` },
    });
    expect(verifyWsAuthToken(bearerReq, validToken)).toEqual({ ok: true });

    const queryReq = new Request(`http://127.0.0.1:4791/ws?token=${validToken}`);
    expect(verifyWsAuthToken(queryReq, validToken)).toEqual({ ok: true });

    const protoValue = `${WS_TOKEN_SUBPROTOCOL_PREFIX}${validToken}`;
    const protoReq = new Request('http://127.0.0.1:4791/ws', {
      headers: { 'Sec-WebSocket-Protocol': `openpeach-v1, ${protoValue}` },
    });
    expect(verifyWsAuthToken(protoReq, validToken)).toEqual({
      ok: true,
      matchedSubprotocol: protoValue,
    });
  });

  test('verifyWsAuthToken rejects missing (401) and invalid (403) WS tokens cleanly', () => {
    const missing = verifyWsAuthToken(new Request('http://127.0.0.1:4791/ws'), validToken);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.status).toBe(401);

    const emptyProto = verifyWsAuthToken(
      new Request('http://127.0.0.1:4791/ws', {
        headers: { 'Sec-WebSocket-Protocol': WS_TOKEN_SUBPROTOCOL_PREFIX },
      }),
      validToken,
    );
    expect(emptyProto.ok).toBe(false);
    if (!emptyProto.ok) expect(emptyProto.status).toBe(401);

    const badProto = verifyWsAuthToken(
      new Request('http://127.0.0.1:4791/ws', {
        headers: { 'Sec-WebSocket-Protocol': `${WS_TOKEN_SUBPROTOCOL_PREFIX}wrong-len` },
      }),
      validToken,
    );
    expect(badProto.ok).toBe(false);
    if (!badProto.ok) {
      expect(badProto.status).toBe(403);
      expect(badProto.error).not.toContain('wrong-len');
      expect(badProto.error).not.toContain(validToken);
    }

    const badQuery = verifyWsAuthToken(
      new Request('http://127.0.0.1:4791/ws?token=wrong-token'),
      validToken,
    );
    expect(badQuery.ok).toBe(false);
    if (!badQuery.ok) {
      expect(badQuery.status).toBe(403);
      expect(badQuery.error).not.toContain('wrong-token');
      expect(badQuery.error).not.toContain(validToken);
    }
  });
});

describe('daemon security: Origin allowlist & Private Network Access (PNA)', () => {
  test('grants PNA header ONLY on OPTIONS preflight from allowlisted origin with PNA request header', () => {
    const preflightPna = new Request('http://127.0.0.1:4791/api/daemon/health', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://indosaram.github.io',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    const res = evaluateOriginAndPna(preflightPna, DEFAULT_ALLOWED_ORIGINS, 4791);
    expect(res.allowed).toBe(true);
    expect(res.headers['Access-Control-Allow-Origin']).toBe('https://indosaram.github.io');
    expect(res.headers['Access-Control-Allow-Private-Network']).toBe('true');
    expect(res.headers['Access-Control-Allow-Headers']).toBe('Authorization, Content-Type');
    expect(res.headers['Access-Control-Allow-Methods']).toBe('GET, POST, DELETE, OPTIONS');
    expect(res.headers.Vary).toBe('Origin, Access-Control-Request-Private-Network');

    // GET request from allowlisted origin does NOT get Access-Control-Allow-Private-Network
    const getReq = new Request('http://127.0.0.1:4791/api/daemon/health', {
      method: 'GET',
      headers: {
        Origin: 'https://indosaram.github.io',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    const getRes = evaluateOriginAndPna(getReq, DEFAULT_ALLOWED_ORIGINS, 4791);
    expect(getRes.allowed).toBe(true);
    expect(getRes.headers['Access-Control-Allow-Private-Network']).toBeUndefined();

    // OPTIONS preflight WITHOUT PNA request header does NOT get Access-Control-Allow-Private-Network
    const optionsNoPna = new Request('http://127.0.0.1:4791/api/daemon/health', {
      method: 'OPTIONS',
      headers: { Origin: 'https://app.openpeach.dev' },
    });
    const optRes = evaluateOriginAndPna(optionsNoPna, DEFAULT_ALLOWED_ORIGINS, 4791);
    expect(optRes.allowed).toBe(true);
    expect(optRes.headers['Access-Control-Allow-Origin']).toBe('https://app.openpeach.dev');
    expect(optRes.headers['Access-Control-Allow-Private-Network']).toBeUndefined();
  });

  test('allows same-origin loopback origins and requests without Origin header', () => {
    for (const origin of ['http://127.0.0.1:4791', 'http://localhost:4791']) {
      const req = new Request('http://127.0.0.1:4791/api/daemon/health', {
        headers: { Origin: origin },
      });
      const res = evaluateOriginAndPna(req, DEFAULT_ALLOWED_ORIGINS, 4791);
      expect(res.allowed).toBe(true);
      expect(res.headers['Access-Control-Allow-Origin']).toBe(origin);
    }

    const noOrigin = new Request('http://127.0.0.1:4791/api/daemon/health');
    const res = evaluateOriginAndPna(noOrigin, DEFAULT_ALLOWED_ORIGINS, 4791);
    expect(res.allowed).toBe(true);
    expect(res.headers.Vary).toBe('Origin, Access-Control-Request-Private-Network');
  });

  test('rejects disallowed origins and null origin without leaking CORS/PNA headers', () => {
    for (const badOrigin of [
      'https://evil.example',
      'https://malicious.site',
      'https://indosaram.github.io.evil.com',
      'http://127.0.0.1:9999',
      'null',
    ]) {
      const req = new Request('http://127.0.0.1:4791/api/daemon/health', {
        method: 'OPTIONS',
        headers: {
          Origin: badOrigin,
          'Access-Control-Request-Private-Network': 'true',
        },
      });
      const res = evaluateOriginAndPna(req, DEFAULT_ALLOWED_ORIGINS, 4791);
      expect(res.allowed).toBe(false);
      expect(res.headers['Access-Control-Allow-Origin']).toBeUndefined();
      expect(res.headers['Access-Control-Allow-Private-Network']).toBeUndefined();
      expect(res.headers.Vary).toBe('Origin, Access-Control-Request-Private-Network');
    }
  });
});

describe('daemon security: pairing token, atomic 0o600 state persistence, and redaction', () => {
  test('generatePairingToken produces 32-byte (64-char) unique CSPRNG hex tokens', () => {
    const t1 = generatePairingToken();
    const t2 = generatePairingToken();
    expect(t1).toMatch(/^[a-f0-9]{64}$/);
    expect(t2).toMatch(/^[a-f0-9]{64}$/);
    expect(t1).not.toBe(t2);
  });

  test('loadOrCreateDaemonState persists atomically with 0o600 mode and reloads idempotently', () => {
    const dir = makeTempDir('op-daemon-state-');
    const statePath = path.join(dir, 'nested', 'daemon-state.json');

    const created = loadOrCreateDaemonState(statePath);
    expect(created.version).toBe(DAEMON_PROTOCOL_VERSION);
    expect(created.token).toMatch(/^[a-f0-9]{64}$/);
    expect(existsSync(statePath)).toBe(true);

    if (process.platform !== 'win32') {
      const mode = statSync(statePath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // Reloading returns the exact same persisted token
    const reloaded = loadOrCreateDaemonState(statePath);
    expect(reloaded.token).toBe(created.token);
    expect(reloaded.createdAt).toBe(created.createdAt);

    // If permissions were loosened, loadOrCreateDaemonState tightens back to 0o600
    if (process.platform !== 'win32') {
      chmodSync(statePath, 0o644);
      loadOrCreateDaemonState(statePath);
      expect(statSync(statePath).mode & 0o777).toBe(0o600);
    }
  });

  test('loadOrCreateDaemonState recovers cleanly from corrupt/stale state JSON', () => {
    const dir = makeTempDir('op-daemon-corrupt-');
    const statePath = path.join(dir, 'daemon-state.json');
    writeFileSync(statePath, '{not-valid-json', 'utf8');

    const recovered = loadOrCreateDaemonState(statePath);
    expect(recovered.token).toMatch(/^[a-f0-9]{64}$/);
    const disk = JSON.parse(readFileSync(statePath, 'utf8'));
    expect(disk.token).toBe(recovered.token);
  });

  test('redactDaemonSecrets strips explicit tokens, ?token= query params, and WS subprotocol tokens', () => {
    const daemonToken = generatePairingToken();
    const xenociToken = 'xci_live_secret_9876543210';
    const raw =
      `GET /ws?token=${daemonToken}&foo=1 proto=openpeach-token.${daemonToken} ` +
      `XENOCI_TOKEN=${xenociToken}`;
    const redacted = redactDaemonSecrets(raw, [daemonToken, xenociToken]);
    expect(redacted).not.toContain(daemonToken);
    expect(redacted).not.toContain(xenociToken);
    expect(redacted).toContain('?token=[REDACTED]&foo=1');
    expect(redacted).toContain('openpeach-token.[REDACTED]');
  });
});
