import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HUB_MCP_TOOLS,
  mintHubViewerToken,
  startHubServer,
  verifyHubViewerToken,
} from '../src/commands/hub.ts';

describe('Epic 2.2: Self-Hosted Control Plane (openpeach hub REST API + HTTP Streamable MCP)', () => {
  test('mintHubViewerToken & verifyHubViewerToken enforce HMAC signature, expiry, simId, and origin lock', () => {
    const secret = 'test-hub-secret-key';
    const token = mintHubViewerToken(
      { simId: 'a1', origin: 'https://docs.example.com', role: 'viewer', ttlSeconds: 300, nowSeconds: 1000 },
      secret
    );

    const ok = verifyHubViewerToken(token, secret, {
      simId: 'a1',
      origin: 'https://docs.example.com',
      nowSeconds: 1100,
    });
    expect(ok.valid).toBe(true);

    const wrongOrigin = verifyHubViewerToken(token, secret, {
      simId: 'a1',
      origin: 'https://evil.example.com',
      nowSeconds: 1100,
    });
    expect(wrongOrigin.valid).toBe(false);

    const expired = verifyHubViewerToken(token, secret, {
      simId: 'a1',
      origin: 'https://docs.example.com',
      nowSeconds: 1500,
    });
    expect(expired.valid).toBe(false);
  });

  test('openpeach hub serves REST API v1, origin-locked viewer tokens, /canvas, /embed.js, and HTTP MCP /connect', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'openpeach-hub-test-'));
    const hub = startHubServer({ port: 0, dataDir, secret: 'hub-e2e-secret' });

    try {
      // 1. REST API: previews, builds, test-runs
      const prevRes = await fetch(`${hub.baseUrl}/api/v1/previews`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'PR #12', project: 'demo', author: 'alice' }),
      });
      expect(prevRes.status).toBe(201);
      const listPrev = (await (await fetch(`${hub.baseUrl}/api/v1/previews`)).json()) as {
        previews: Array<{ title: string }>;
      };
      expect(listPrev.previews).toHaveLength(1);
      expect(listPrev.previews[0]!.title).toBe('PR #12');

      const buildRes = await fetch(`${hub.baseUrl}/api/v1/builds`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: 'demo', platform: 'ios', status: 'ready' }),
      });
      expect(buildRes.status).toBe(201);

      const runRes = await fetch(`${hub.baseUrl}/api/v1/test-runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: 'demo', suite: 'smoke', status: 'passed', passedCount: 5, failedCount: 0 }),
      });
      expect(runRes.status).toBe(201);

      // 2. Origin-locked viewer token mint & verify
      const tokRes = (await (
        await fetch(`${hub.baseUrl}/api/v1/sims/sim42/tokens`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ origin: 'https://app.example.com', role: 'viewer' }),
        })
      ).json()) as { ok: boolean; token: string };
      expect(tokRes.ok).toBe(true);

      const verifyOk = await fetch(
        `${hub.baseUrl}/api/v1/sims/sim42/verify?token=${encodeURIComponent(tokRes.token)}`,
        { headers: { origin: 'https://app.example.com' } }
      );
      expect(verifyOk.status).toBe(200);

      const verifyFail = await fetch(
        `${hub.baseUrl}/api/v1/sims/sim42/verify?token=${encodeURIComponent(tokRes.token)}`,
        { headers: { origin: 'https://other.example.com' } }
      );
      expect(verifyFail.status).toBe(403);

      // 3. /canvas & /embed.js
      const canvasHtml = await (await fetch(`${hub.baseUrl}/canvas`)).text();
      expect(canvasHtml).toContain('openpeach-canvas-root');
      const embedJs = await (await fetch(`${hub.baseUrl}/embed.js`)).text();
      expect(embedJs).toContain("customElements.define('openpeach-simulator'");

      // 4. HTTP Streamable MCP /connect: initialize, tools/list, create_app -> write_files -> grep -> check_errors -> export_app -> start_simulator -> resume_simulator
      const mcpCall = async (method: string, params: Record<string, unknown> = {}) => {
        const res = await fetch(`${hub.baseUrl}/connect`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        expect(res.status).toBe(200);
        return (await res.json()) as { result: any };
      };

      const init = await mcpCall('initialize');
      expect(init.result.serverInfo.name).toBe('openpeach-hub');

      const listed = await mcpCall('tools/list');
      expect(listed.result.tools.map((t: { name: string }) => t.name)).toEqual(
        HUB_MCP_TOOLS.map((t) => t.name)
      );

      const created = await mcpCall('tools/call', {
        name: 'create_app',
        arguments: { name: 'WeatherMini', template: 'swiftui' },
      });
      const appObj = JSON.parse(created.result.content[0].text) as { id: string };
      expect(appObj.id).toStartWith('app-');

      await mcpCall('tools/call', {
        name: 'write_files',
        arguments: {
          appId: appObj.id,
          files: [{ path: 'Views/HomeView.swift', content: 'struct HomeView { let title = "Sunny" }\n' }],
        },
      });

      const grepRes = await mcpCall('tools/call', {
        name: 'grep',
        arguments: { appId: appObj.id, pattern: 'Sunny' },
      });
      const grepData = JSON.parse(grepRes.result.content[0].text) as { matches: Array<{ file: string }> };
      expect(grepData.matches).toHaveLength(1);
      expect(grepData.matches[0]!.file).toBe('Views/HomeView.swift');

      const checkRes = await mcpCall('tools/call', {
        name: 'check_errors',
        arguments: { appId: appObj.id },
      });
      expect(JSON.parse(checkRes.result.content[0].text).ok).toBe(true);

      const exportRes = await mcpCall('tools/call', {
        name: 'export_app',
        arguments: { appId: appObj.id },
      });
      const exported = JSON.parse(exportRes.result.content[0].text) as { files: Array<{ path: string }> };
      expect(exported.files.some((f) => f.path === 'Views/HomeView.swift')).toBe(true);

      const startedSim = await mcpCall('tools/call', {
        name: 'start_simulator',
        arguments: { appId: appObj.id, device: 'iphone-17-pro' },
      });
      const simId = JSON.parse(startedSim.result.content[0].text).sim.id as string;
      expect(simId.length).toBeGreaterThan(0);

      const resumedSim = await mcpCall('tools/call', {
        name: 'resume_simulator',
        arguments: { appId: appObj.id, simId },
      });
      expect(JSON.parse(resumedSim.result.content[0].text).resumed).toBe(true);
    } finally {
      hub.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
