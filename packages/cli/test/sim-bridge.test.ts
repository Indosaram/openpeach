import { describe, expect, test, afterEach } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PERMISSION_KINDS,
  PERMISSION_STATUSES,
  SimBridgeClient,
  SimBridgeManager,
  SimLeaseError,
  TIMELINE_MAX_EVENTS,
  detectAgentEnvironment,
  parseDurationMs,
  redactString,
  resolveCallerIdentity,
  startSimBridgeServer,
} from '../src/sim-bridge.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Agent Detection, Identity & Redaction', () => {
  test('detects agent environment variables and honors explicit overrides', () => {
    expect(detectAgentEnvironment({ CLAUDECODE: '1' })).toEqual({
      isAgent: true,
      source: 'CLAUDECODE',
    });
    expect(detectAgentEnvironment({ CODEX_THREAD_ID: 'thr-1' })).toEqual({
      isAgent: true,
      source: 'CODEX_THREAD_ID',
    });
    expect(detectAgentEnvironment({ CURSOR_AGENT: '1' })).toEqual({
      isAgent: true,
      source: 'CURSOR_AGENT',
    });
    expect(detectAgentEnvironment({ GEMINI_CLI: '1' })).toEqual({
      isAgent: true,
      source: 'GEMINI_CLI',
    });
    expect(detectAgentEnvironment({ OPENCODE: '1' }).isAgent).toBe(true);
    expect(detectAgentEnvironment({ AIDER_MODEL: 'sonnet' }).isAgent).toBe(true);
    expect(detectAgentEnvironment({ OPENPEACH_AGENT: '1' }).isAgent).toBe(true);
    expect(detectAgentEnvironment({ PEACH_AGENT: '1' }).isAgent).toBe(true);
    expect(detectAgentEnvironment({ CLAUDECODE: '1', OPENPEACH_AGENT: '0' })).toEqual({
      isAgent: false,
      source: 'OPENPEACH_AGENT=0',
    });
    expect(detectAgentEnvironment({ CLAUDECODE: '1', PEACH_AGENT: '0' })).toEqual({
      isAgent: false,
      source: 'PEACH_AGENT=0',
    });
    expect(detectAgentEnvironment({})).toEqual({ isAgent: false, source: null });
  });

  test('resolves caller identity with priority order', () => {
    expect(
      resolveCallerIdentity('explicit-agent', { OPENPEACH_CLI_IDENTITY: 'env-a' })
    ).toBe('explicit-agent');
    expect(
      resolveCallerIdentity(undefined, { OPENPEACH_CLI_IDENTITY: 'env-openpeach' })
    ).toBe('env-openpeach');
    expect(
      resolveCallerIdentity(undefined, { PEACH_CLI_IDENTITY: 'env-peach' })
    ).toBe('env-peach');
    expect(
      resolveCallerIdentity(undefined, { CODEX_THREAD_ID: 'abc123' })
    ).toBe('codex:abc123');
  });

  test('redacts Bearer tokens, API keys, JWTs, emails, and secret query params', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const raw =
      `Authorization: Bearer secret_tok_987654 | key=sk-live-1234567890abcdef ` +
      `gh=ghp_abcd1234efgh5678 slack=xoxb-123456-abcdef jwt=${jwt} ` +
      `user=alice@example.com url=https://api.example.com/v1?token=mySecret&password=hunter2`;

    const redacted = redactString(raw);
    expect(redacted).not.toContain('secret_tok_987654');
    expect(redacted).not.toContain('sk-live-1234567890abcdef');
    expect(redacted).not.toContain('ghp_abcd1234efgh5678');
    expect(redacted).not.toContain('xoxb-123456-abcdef');
    expect(redacted).not.toContain(jwt);
    expect(redacted).not.toContain('alice@example.com');
    expect(redacted).not.toContain('mySecret');
    expect(redacted).not.toContain('hunter2');
    expect(redacted).toContain('Bearer [REDACTED]');
    expect(redacted).toContain('[REDACTED_JWT]');
    expect(redacted).toContain('[REDACTED_KEY]');
    expect(redacted).toContain('[REDACTED_EMAIL]');
    expect(redacted).toContain('token=[REDACTED]');
    expect(redacted).toContain('password=[REDACTED]');
  });

  test('parses durations cleanly', () => {
    expect(parseDurationMs('500ms')).toBe(500);
    expect(parseDurationMs('5s')).toBe(5000);
    expect(parseDurationMs('2m')).toBe(120000);
    expect(parseDurationMs(250)).toBe(250);
  });
});

describe('SimBridgeManager — Multi-Sim IDs, Leases, Auto-Settle, Timeline', () => {
  test('allocates stable hex sim IDs (a1, a2, ...) and tracks currentSimId', async () => {
    const stateDir = makeTempDir('openpeach-bridge-ids-');
    const mgr = new SimBridgeManager({ stateDir });

    const s1 = await mgr.openSim({ target: 'demo', device: 'iphone-17-pro' });
    const s2 = await mgr.openSim({ target: 'rn', device: 'pixel-9' });
    expect(s1.id).toBe('a1');
    expect(s2.id).toBe('a2');
    expect(mgr.getCurrentSimId()).toBe('a2');

    const switched = mgr.useSim('a1');
    expect(switched.id).toBe('a1');
    expect(switched.current).toBe(true);
    expect(mgr.getCurrentSimId()).toBe('a1');

    const list = mgr.listSims();
    expect(list.map((s) => s.id)).toEqual(['a1', 'a2']);

    const closed = mgr.closeSim('a1');
    expect(closed.closed).toEqual(['a1']);
    expect(closed.currentSimId).toBe('a2');
  });

  test('enforces exclusive write leases, same-identity coexistence, read/close bypass, --force steal, and 10m TTL expiry', async () => {
    const stateDir = makeTempDir('openpeach-bridge-lease-');
    let now = 1_700_000_000_000;
    const mgr = new SimBridgeManager({ stateDir, now: () => now });
    const sim = await mgr.openSim({ target: 'demo', identity: 'agent-a' });

    const lease = mgr.claimSim(sim.id, 'agent-a');
    expect(lease.owner).toBe('agent-a');
    expect(lease.expiresAt).toBe(now + 10 * 60 * 1000);

    // Same identity concurrent writes coexist and refresh activity TTL
    now += 60_000;
    const res1 = mgr.executeWriteAction(sim.id, { kind: 'tap', target: 'btn-inc', identity: 'agent-a' });
    expect(res1.stateChanged).toBe(true);
    const refreshed = mgr.listSims()[0]!.lease!;
    expect(refreshed.lastActivityAt).toBe(now);
    expect(refreshed.expiresAt).toBe(now + 10 * 60 * 1000);

    // Another identity is blocked on writes
    expect(() =>
      mgr.executeWriteAction(sim.id, { kind: 'tap', target: 'btn-inc', identity: 'agent-b' })
    ).toThrow(SimLeaseError);

    // Another identity cannot claim without --force
    expect(() => mgr.claimSim(sim.id, 'agent-b')).toThrow(SimLeaseError);

    // Read-only operations bypass leases cleanly
    expect(mgr.getSimStateSnapshot(sim.id)).toBeDefined();
    expect(mgr.whatHappened(sim.id, { identity: 'agent-b', all: true }).events.length).toBeGreaterThan(0);

    // Force steal works
    const stolen = mgr.claimSim(sim.id, 'agent-b', { force: true });
    expect(stolen.owner).toBe('agent-b');

    // TTL expiration (advance > 10 minutes) releases lease automatically
    now += 10 * 60 * 1000 + 1;
    const afterExpiry = mgr.executeWriteAction(sim.id, {
      kind: 'tap',
      target: 'btn-inc',
      identity: 'agent-c',
    });
    expect(afterExpiry.stateChanged).toBe(true);

    // `close` always bypasses active leases
    mgr.claimSim(sim.id, 'agent-b');
    const closed = mgr.closeSim(sim.id);
    expect(closed.closed).toEqual([sim.id]);
  });

  test('supports agent-aware auto-settle, --no-wait opt-out, and bounded timeout warning', async () => {
    const stateDir = makeTempDir('openpeach-bridge-settle-');
    const mgr = new SimBridgeManager({ stateDir });

    const demo = await mgr.openSim({ target: 'demo' });
    const skipped = mgr.executeWriteAction(demo.id, {
      kind: 'tap',
      target: 'btn-inc',
      wait: false,
      isAgent: true,
    });
    expect(skipped.settle.skipped).toBe(true);
    expect(skipped.settle.framesStepped).toBe(0);

    const settled = mgr.executeWriteAction(demo.id, {
      kind: 'tap',
      target: 'btn-inc',
      wait: true,
      isAgent: true,
    });
    expect(settled.settle.settled).toBe(true);
    expect(settled.settle.framesStepped).toBeGreaterThanOrEqual(2);
    expect(settled.settle.warnings).toEqual([]);

    // Permanently changing custom scene cannot settle -> bounded budget warning
    let tick = 0;
    const oscillating = await mgr.openSim({
      target: 'custom',
      appName: 'oscillator',
      renderRoot: () => ({
        type: 'View',
        testID: 'root',
        style: { width: 400, height: 800 },
        children: [{ type: 'Text', testID: 'ticker', text: `tick-${++tick}` }],
      }),
    });
    const unsettled = mgr.settleSim(oscillating.id, {
      wait: true,
      budgetMs: 80,
      isAgent: true,
    });
    expect(unsettled.settled).toBe(false);
    expect(unsettled.warnings.length).toBe(1);
    expect(unsettled.warnings[0]).toContain('did not settle');
  });

  test('maintains 2000-event ring buffer, per-identity timeline cursors, and --redact', async () => {
    const stateDir = makeTempDir('openpeach-bridge-timeline-');
    let now = 1_700_000_000_000;
    const mgr = new SimBridgeManager({ stateDir, now: () => now });
    const sim = await mgr.openSim({ target: 'demo' });

    // Initial events read by agent-1
    const firstA = mgr.whatHappened(sim.id, { identity: 'agent-1' });
    expect(firstA.events.length).toBeGreaterThan(0);
    expect(firstA.cursorAfter).toBeGreaterThan(0);

    // Second read by agent-1 with no new events returns empty
    const secondA = mgr.whatHappened(sim.id, { identity: 'agent-1' });
    expect(secondA.events.length).toBe(0);

    // Independent cursor for agent-2 still sees initial events (and --no-advance preserves cursor)
    const peekB = mgr.whatHappened(sim.id, { identity: 'agent-2', noAdvance: true });
    expect(peekB.events.length).toBe(firstA.events.length);
    expect(peekB.cursorAfter).toBe(0);

    // Add log + network with secrets, then verify --redact, --summary, --flow
    now += 1000;
    mgr.addLog(sim.id, {
      level: 'error',
      message: 'Failed auth for alice@example.com with Bearer secret_token_12345',
    });
    mgr.recordNetworkRequest(sim.id, {
      method: 'POST',
      url: 'https://api.example.com/login?token=topsecret123',
      status: 500,
      durationMs: 750,
      requestHeaders: { Authorization: 'Bearer super_secret_xyz' },
      responseHeaders: { 'content-type': 'application/json' },
      responseBodyPreview: '{"email":"alice@example.com"}',
    });

    const deltaA = mgr.whatHappened(sim.id, {
      identity: 'agent-1',
      redact: true,
      summary: true,
      flow: true,
    });
    expect(deltaA.events.length).toBeGreaterThanOrEqual(2);
    expect(deltaA.summary?.errorCount).toBeGreaterThanOrEqual(1);
    expect(deltaA.flow).toContain('->');
    const serialized = JSON.stringify(deltaA);
    expect(serialized).not.toContain('secret_token_12345');
    expect(serialized).not.toContain('topsecret123');
    expect(serialized).not.toContain('alice@example.com');

    // Timeline start/stop/clear/ring-buffer cap
    mgr.timelineStop(sim.id, ['toast']);
    expect(mgr.emitEvent(sim.id, 'toast', 'ignored toast')).toBeNull();
    mgr.timelineStart(sim.id, ['toast']);
    expect(mgr.emitEvent(sim.id, 'toast', 'captured toast')).not.toBeNull();

    // Verify 2000-event ring buffer cap
    for (let i = 0; i < TIMELINE_MAX_EVENTS + 50; i++) {
      mgr.emitEvent(sim.id, 'toast', `evt-${i}`);
    }
    const status = mgr.timelineStatus(sim.id);
    expect(status.bufferedCount).toBe(TIMELINE_MAX_EVENTS);
  });
});

describe('SimBridgeManager — Observability, Device State, Profiles, Debug & Agent Inbox', () => {
  test('supports logs, network, 18 permissions, location, push, defaults, camera, device/settings/shell/mode, perf & debug', async () => {
    const stateDir = makeTempDir('openpeach-bridge-full-');
    const mgr = new SimBridgeManager({ stateDir });
    const sim = await mgr.openSim({ target: 'demo' });

    // Verify 18 permission kinds & 8 statuses
    expect(PERMISSION_KINDS.length).toBe(18);
    expect(PERMISSION_STATUSES.length).toBe(8);
    const perm = mgr.setPermission(sim.id, 'location-when-in-use', 'authorized', {
      once: true,
      accuracy: 'reduced',
    });
    expect(perm.status).toBe('authorized');
    expect(perm.once).toBe(true);
    expect(perm.accuracy).toBe('reduced');
    expect(mgr.listPermissions(sim.id).length).toBe(18);

    // Location & Push
    const loc = mgr.setLocation(sim.id, {
      lat: 37.7749,
      lon: -122.4194,
      accuracy: 4,
      altitude: 15,
      heading: 90,
      speed: 1.5,
    });
    expect(loc.lat).toBe(37.7749);
    expect(mgr.getLocation(sim.id)?.lon).toBe(-122.4194);
    mgr.clearLocation(sim.id);
    expect(mgr.getLocation(sim.id)).toBeNull();

    const push = mgr.sendPush(sim.id, {
      title: 'Order Ready',
      body: 'Pickup #42',
      badge: 3,
      data: { orderId: 42 },
    });
    expect(push.id).toBe('push-1');
    expect(mgr.listPushes(sim.id).length).toBe(1);

    // Typed UserDefaults
    mgr.writeDefault(sim.id, 'darkMode', 'true', 'boolean');
    mgr.writeDefault(sim.id, 'retryCount', '5', 'number');
    mgr.writeDefault(sim.id, 'flags', '{"beta":true}', 'json');
    expect((mgr.readDefaults(sim.id, 'darkMode') as any).value).toBe(true);
    expect((mgr.readDefaults(sim.id, 'retryCount') as any).value).toBe(5);
    expect((mgr.readDefaults(sim.id, 'flags') as any).value).toEqual({ beta: true });
    mgr.deleteDefault(sim.id, 'retryCount');
    expect(mgr.readDefaults(sim.id, 'retryCount')).toBeNull();

    // Camera fixture + barcode injection
    const cam = mgr.cameraPlay(sim.id, '/tmp/sample.mp4', { loop: true, rate: 1.5 });
    expect(cam.playing).toBe(true);
    expect(cam.sourceKind).toBe('video');
    expect(cam.loop).toBe(true);
    const barcode = mgr.cameraScanBarcode(sim.id, 'https://openpeach.dev/pass', { format: 'qr' });
    expect(barcode.format).toBe('qr');
    expect(mgr.cameraStatus(sim.id).lastBarcode?.text).toBe('https://openpeach.dev/pass');
    expect(mgr.cameraStop(sim.id).playing).toBe(false);

    // Device live switch & posture, settings, shell, mode
    const dev = mgr.setDeviceModel(sim.id, 'ipad-pro-11');
    expect(dev.device.id).toBe('ipad-pro-11');
    expect(mgr.setDevicePosture(sim.id, 'book').posture).toBe('book');
    expect(mgr.setDevicePosture(sim.id, 'toggle').posture).toBe('closed');
    const settings = mgr.patchSettings(sim.id, { locale: 'ko-KR', dynamicTypeScale: 1.25 });
    expect(settings.locale).toBe('ko-KR');
    expect(mgr.runShellAction(sim.id, 'appearance', 'dark').appearance).toBe('dark');
    expect(mgr.runShellAction(sim.id, 'appearance', 'toggle').appearance).toBe('light');
    expect(mgr.runShellAction(sim.id, 'silent').ringer).toBe('silent');
    const mode = mgr.setMode(sim.id, {
      showTouches: true,
      motion: 'reduced',
      three: { enabled: true, tiltX: 15, zoom: 1.2 },
    });
    expect(mode.three.enabled).toBe(true);
    expect(mode.three.tiltX).toBe(15);

    // Perf & Debug (snapshot, diff, memory, sample-color, trace)
    const perf = mgr.runPerf(sim.id, { frames: 12 });
    expect(perf.frames).toBe(12);
    expect(perf.p95Ms).toBeGreaterThanOrEqual(perf.p50Ms);

    const snap1 = mgr.debugSnapshot(sim.id, 'before');
    mgr.executeWriteAction(sim.id, { kind: 'tap', target: 'btn-inc' });
    const diff = mgr.debugDiffSnapshots(sim.id, snap1.id);
    expect(diff.changed).toBe(true);
    expect(diff.modified.some((m) => m.after.includes('Count: 1'))).toBe(true);

    const color = await mgr.debugSampleColor(sim.id, 20, 20);
    expect(color.hex).toMatch(/^#[0-9a-f]{6,8}$/i);

    const trace = mgr.debugTrace(sim.id, 4);
    expect(trace.length).toBe(4);
  });

  test('persists isolated storage profiles across managers while keeping ephemeral sims unpersisted', async () => {
    const stateDir = makeTempDir('openpeach-bridge-profiles-');
    const mgr1 = new SimBridgeManager({ stateDir });

    const profile = mgr1.createProfile('qa-user-1');
    expect(profile.id).toBe('qa-user-1');

    const persistentSim = await mgr1.openSim({ target: 'demo', profileId: 'qa-user-1' });
    mgr1.storageKvWrite(persistentSim.id, 'session', 'active-token');
    mgr1.storageFileWrite(persistentSim.id, 'notes/todo.txt', 'hello world');
    mgr1.writeDefault(persistentSim.id, 'onboardingDone', true, 'boolean');

    const ephemeralSim = await mgr1.openSim({
      target: 'demo',
      profileId: 'qa-user-1',
      ephemeral: true,
    });
    expect(ephemeralSim.profileId).toBeNull();
    expect(ephemeralSim.ephemeral).toBe(true);
    mgr1.storageKvWrite(ephemeralSim.id, 'temp', 'ephemeral-only');

    // Reload from disk in a brand-new manager instance
    const mgr2 = new SimBridgeManager({ stateDir });
    const restoredSim = await mgr2.openSim({ target: 'demo', profileId: 'qa-user-1' });
    expect(mgr2.storageKvRead(restoredSim.id, 'session')).toBe('active-token');
    expect(mgr2.storageFileRead(restoredSim.id, 'notes/todo.txt')).toBe('hello world');
    expect((mgr2.readDefaults(restoredSim.id, 'onboardingDone') as any).value).toBe(true);
    expect(mgr2.storageKvRead(restoredSim.id, 'temp')).toBeNull();

    // Clear and delete profile
    mgr2.clearProfile('qa-user-1');
    expect(mgr2.storageKvRead(restoredSim.id, 'session')).toBeNull();
    expect(mgr2.deleteProfile('qa-user-1').deleted).toBe(true);
    expect(mgr2.listProfiles().length).toBe(0);
  });

  test('supports HTTP loopback bridge server/client roundtrip, security checks, and agent inbox queue', async () => {
    const stateDir = makeTempDir('openpeach-bridge-http-');
    const evidenceDir = makeTempDir('openpeach-evidence-');
    const manager = new SimBridgeManager({ stateDir, evidenceDir });
    const server = startSimBridgeServer({ port: 0, manager, writeRecord: true });

    try {
      const clientA = new SimBridgeClient({
        baseUrl: server.url,
        identity: 'agent-alpha',
        isAgent: true,
      });
      const clientB = new SimBridgeClient({
        baseUrl: server.url,
        identity: 'agent-beta',
        isAgent: true,
      });

      const health = await clientA.health();
      expect(health.ok).toBe(true);
      expect(health.port).toBe(server.port);

      // Security: reject spoofed proxy headers & non-loopback Host/Origin
      const badProxy = await fetch(`${server.url}/health`, {
        headers: { 'x-forwarded-for': '203.0.113.5' },
      });
      expect(badProxy.status).toBe(403);

      const badOrigin = await fetch(`${server.url}/health`, {
        headers: { origin: 'https://evil.example.com' },
      });
      expect(badOrigin.status).toBe(403);

      // Open sim via HTTP RPC, claim, test 409 conflict for clientB, execute tap
      const opened = await clientA.call<{ id: string }>('open', { target: 'demo', claim: true });
      expect(opened.id).toBe('a1');

      await expect(
        clientB.call('do', { simId: opened.id, kind: 'tap', target: 'btn-inc' })
      ).rejects.toThrow(SimLeaseError);

      const tapped = await clientA.call<{ stateChanged: boolean }>('do', {
        simId: opened.id,
        kind: 'tap',
        target: 'btn-inc',
      });
      expect(tapped.stateChanged).toBe(true);

      // Agent messaging queue via REST + RPC
      const listenPromise = clientA.call<{ id: string; text: string; evidencePaths: string[] }>(
        'agent.listen',
        { simId: opened.id, timeoutMs: 2000 }
      );
      const postedRes = await fetch(`${server.url}/sims/${opened.id}/agent/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          author: 'designer',
          text: 'Please increase header contrast',
          pinned: { x: 180, y: 72 },
          element: { testID: 'nav-bar', role: 'container', label: 'OpenPeach' },
        }),
      });
      expect(postedRes.ok).toBe(true);

      const received = await listenPromise;
      expect(received.id).toBe('msg-1');
      expect(received.text).toBe('Please increase header contrast');
      expect(received.evidencePaths.length).toBe(1);
      expect(fs.existsSync(received.evidencePaths[0]!)).toBe(true);

      const reply = await clientA.call<{ id: string; text: string }>('agent.reply', {
        simId: opened.id,
        messageId: received.id,
        text: 'Updated contrast to WCAG AA.',
      });
      expect(reply.id).toBe('reply-1');

      const info = await clientA.call<{ pendingMessages: number; repliedMessages: number }>(
        'agent.info',
        { simId: opened.id }
      );
      expect(info.pendingMessages).toBe(0);
      expect(info.repliedMessages).toBe(1);

      // Security hardening: cross-port Origin rejected (403), non-JSON Content-Type rejected (415), missing/evil Host rejected (403)
      const crossPortOrigin = await fetch(`${server.url}/health`, {
        headers: { origin: `http://127.0.0.1:${server.port + 1}` },
      });
      expect(crossPortOrigin.status).toBe(403);

      const sameOrigin = await fetch(`${server.url}/health`, {
        headers: { origin: server.url },
      });
      expect(sameOrigin.status).toBe(200);

      const badCtRpc = await fetch(`${server.url}/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({ method: 'list', params: {} }),
      });
      expect(badCtRpc.status).toBe(415);

      const badCtAgentMsg = await fetch(`${server.url}/sims/${opened.id}/agent/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'text=hi',
      });
      expect(badCtAgentMsg.status).toBe(415);

      const badCtAgentReply = await fetch(`${server.url}/sims/${opened.id}/agent/reply`, {
        method: 'POST',
        body: JSON.stringify({ messageId: 'msg-1', text: 'nope' }),
      });
      expect(badCtAgentReply.status).toBe(415);

      const sendRaw = (rawReq: string) =>
        new Promise<string>((resolve, reject) => {
          let buf = '';
          const t = setTimeout(() => reject(new Error('raw http timeout')), 3000);
          void Bun.connect({
            hostname: '127.0.0.1',
            port: server.port,
            socket: {
              open(sock) {
                sock.write(rawReq);
              },
              data(_sock, chunk) {
                buf += Buffer.from(chunk).toString('utf8');
              },
              close() {
                clearTimeout(t);
                resolve(buf);
              },
              error(_sock, err) {
                clearTimeout(t);
                reject(err);
              },
            },
          });
        });

      const missingHostRes = await sendRaw('GET /health HTTP/1.0\r\n\r\n');
      expect(missingHostRes).toContain('403');
      const evilHostRes = await sendRaw(
        'GET /health HTTP/1.1\r\nHost: evil.example.com\r\nConnection: close\r\n\r\n'
      );
      expect(evilHostRes).toContain('403');
      const userinfoHostRes = await sendRaw(
        'GET /health HTTP/1.1\r\nHost: 127.0.0.1:80@evil.com\r\nConnection: close\r\n\r\n'
      );
      expect(userinfoHostRes).toContain('403');
    } finally {
      server.stop();
    }
  });

  test('redacts Basic auth, JSON/header secrets, trailing-hyphen keys, log source, and single-key defaults', async () => {
    const basicRedacted = redactString(
      'Authorization: Basic dXNlcjpwYXNz | {"access_token":"tok_abc123","password":"secretPass","api_key":"k_999"} | X-API-Key: hdr_secret_42 | key=sk-12345678- end'
    );
    expect(basicRedacted).not.toContain('dXNlcjpwYXNz');
    expect(basicRedacted).not.toContain('tok_abc123');
    expect(basicRedacted).not.toContain('secretPass');
    expect(basicRedacted).not.toContain('k_999');
    expect(basicRedacted).not.toContain('hdr_secret_42');
    expect(basicRedacted).not.toContain('sk-12345678-');
    expect(basicRedacted).toContain('Basic [REDACTED]');
    expect(basicRedacted).toContain('"access_token":"[REDACTED]"');
    expect(basicRedacted).toContain('"password":"[REDACTED]"');
    expect(basicRedacted).toContain('"api_key":"[REDACTED]"');
    expect(basicRedacted).toContain('[REDACTED_KEY]');

    const stateDir = makeTempDir('openpeach-bridge-redact-');
    const mgr = new SimBridgeManager({ stateDir });
    const sim = await mgr.openSim({ target: 'demo' });

    mgr.writeDefault(sim.id, 'access_token', 'super-secret-default-val', 'string');
    const single = mgr.readDefaults(sim.id, 'access_token', { redact: true }) as { value: unknown };
    expect(single.value).toBe('[REDACTED]');

    mgr.addLog(sim.id, {
      level: 'info',
      message: 'request finished',
      source: 'https://user:pass@api.example.com/auth?token=abc',
    });
    const logs = mgr.getLogs(sim.id, { redact: true });
    expect(logs[0]?.source).not.toContain('user:pass');
    expect(logs[0]?.source).not.toContain('token=abc');
  });

  test('supports closeOtherSims, cancels pending agent.listen on closeSim, enforces leases on profile/settle/perf/trace, and validates settings/mode', async () => {
    const stateDir = makeTempDir('openpeach-bridge-hardening-');
    const mgr = new SimBridgeManager({ stateDir });
    const s1 = await mgr.openSim({ target: 'demo', profileId: 'prof-1' });
    const s2 = await mgr.openSim({ target: 'demo' });
    const s3 = await mgr.openSim({ target: 'demo' });

    // agent.listen immediately resolves with null when sim is closed
    const listenStart = performance.now();
    const listenPromise = mgr.listenForAgentMessage(s2.id, { timeoutMs: 10_000 });
    mgr.closeSim(s2.id);
    const listenResult = await listenPromise;
    expect(listenResult).toBeNull();
    expect(performance.now() - listenStart).toBeLessThan(2000);

    // closeOtherSims keeps specified sim and closes all others
    const closedOthers = await mgr.dispatchRpc('close', { simId: s1.id, others: true }) as {
      closed: string[];
      currentSimId: string | null;
    };
    expect(closedOthers.closed).toEqual([s3.id]);
    expect(closedOthers.currentSimId).toBe(s1.id);
    expect(mgr.listSims().map((s) => s.id)).toEqual([s1.id]);

    // Write leases enforced on clearProfile, deleteProfile, settleSim, runPerf, debugTrace
    mgr.claimSim(s1.id, 'owner-a');
    expect(() => mgr.clearProfile('prof-1', { identity: 'intruder-b' })).toThrow(SimLeaseError);
    expect(() => mgr.deleteProfile('prof-1', { identity: 'intruder-b' })).toThrow(SimLeaseError);
    expect(() => mgr.settleSim(s1.id, { wait: true, identity: 'intruder-b' })).toThrow(SimLeaseError);
    expect(() => mgr.runPerf(s1.id, { frames: 2, identity: 'intruder-b' })).toThrow(SimLeaseError);
    expect(() => mgr.debugTrace(s1.id, 2, { identity: 'intruder-b' })).toThrow(SimLeaseError);

    // Tiny budget still steps at least 2 frames to settle cleanly
    const tinySettle = mgr.settleSim(s1.id, { wait: true, budgetMs: 1, identity: 'owner-a' });
    expect(tinySettle.settled).toBe(true);
    expect(tinySettle.framesStepped).toBeGreaterThanOrEqual(2);

    // Prototype pollution keys rejected in patchSettings & invalid motion enum rejected in setMode
    const protoPatch = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
    expect(() => mgr.patchSettings(s1.id, protoPatch, 'owner-a')).toThrow(/Disallowed settings key/);
    expect(() => mgr.patchSettings(s1.id, { constructor: 'bad' }, 'owner-a')).toThrow(
      /Disallowed settings key/
    );
    expect(() => mgr.setMode(s1.id, { motion: 'turbo' as any }, 'owner-a')).toThrow(/Invalid motion mode/);
  });
});
