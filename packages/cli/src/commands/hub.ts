/**
 * @openpeach/cli — Self-Hosted Control Plane (`openpeach hub`)
 *
 * Vendor-free, self-hosted equivalent of Peach Cloud Control Plane & Hosted MCP:
 *   1. REST API v1:
 *        - GET/POST /api/v1/previews
 *        - GET/POST /api/v1/builds
 *        - GET/POST /api/v1/test-runs
 *        - POST     /api/v1/sims/:id/tokens   (origin-locked HMAC-SHA256 viewer token)
 *        - GET      /api/v1/sims/:id/verify   (token verification check)
 *   2. HTTP Streamable MCP endpoint (`POST /connect`):
 *        - JSON-RPC 2.0 `initialize`, `tools/list`, `tools/call`
 *        - Tools: `create_app`, `write_files`, `grep`, `check_errors`,
 *                 `export_app`, `start_simulator`, `resume_simulator`
 *   3. Multi-Sim `/canvas` page and `/embed.js` loader script.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SimBridgeManager } from '../sim-bridge.ts';

export interface HubPreviewRecord {
  id: string;
  title: string;
  project: string;
  author: string;
  branch?: string;
  commitSha?: string;
  url: string;
  device: string;
  createdAt: number;
}

export interface HubBuildRecord {
  id: string;
  project: string;
  platform: 'ios' | 'android' | 'rn' | 'swiftui' | 'web';
  status: 'queued' | 'building' | 'ready' | 'failed';
  artifactUrl?: string;
  commitSha?: string;
  createdAt: number;
  updatedAt: number;
}

export interface HubTestRunRecord {
  id: string;
  project: string;
  suite: string;
  status: 'passed' | 'failed' | 'running';
  passedCount: number;
  failedCount: number;
  durationMs: number;
  recordingUrl?: string;
  createdAt: number;
}

export interface HubViewerTokenClaims {
  simId: string;
  origin: string;
  role: 'viewer' | 'controller';
  iat: number;
  exp: number;
}

export interface HubWorkspaceApp {
  id: string;
  name: string;
  template: 'swiftui' | 'react-native' | 'expo';
  rootDir: string;
  simId: string | null;
  createdAt: number;
}

export interface StartHubServerOptions {
  port?: number;
  host?: string;
  dataDir?: string;
  secret?: string;
  simManager?: SimBridgeManager;
}

export interface HubServerHandle {
  readonly port: number;
  readonly host: string;
  readonly baseUrl: string;
  readonly dataDir: string;
  readonly secret: string;
  stop(): void;
}

function base64UrlEncode(buf: Buffer | string): string {
  const b = typeof buf === 'string' ? Buffer.from(buf, 'utf8') : buf;
  return b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Buffer {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

export function mintHubViewerToken(
  claims: Omit<HubViewerTokenClaims, 'iat' | 'exp'> & { ttlSeconds?: number; nowSeconds?: number },
  secret: string
): string {
  const now = claims.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = Math.max(30, Math.min(86400 * 7, claims.ttlSeconds ?? 3600));
  const payload: HubViewerTokenClaims = {
    simId: claims.simId,
    origin: claims.origin,
    role: claims.role,
    iat: now,
    exp: now + ttl,
  };
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'OPVT' }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest();
  return `${headerB64}.${payloadB64}.${base64UrlEncode(sig)}`;
}

export function verifyHubViewerToken(
  token: string,
  secret: string,
  expected: { simId?: string; origin?: string; nowSeconds?: number } = {}
): { valid: true; claims: HubViewerTokenClaims } | { valid: false; reason: string } {
  const parts = token.split('.');
  if (parts.length !== 3) return { valid: false, reason: 'Malformed viewer token' };
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest();
  const actualSig = base64UrlDecode(sigB64);
  if (
    actualSig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(actualSig, expectedSig)
  ) {
    return { valid: false, reason: 'Invalid token signature' };
  }
  let claims: HubViewerTokenClaims;
  try {
    claims = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as HubViewerTokenClaims;
  } catch {
    return { valid: false, reason: 'Corrupted token payload' };
  }
  const now = expected.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp < now) {
    return { valid: false, reason: 'Viewer token expired' };
  }
  if (expected.simId && claims.simId !== expected.simId) {
    return { valid: false, reason: `Token simId mismatch (${claims.simId} != ${expected.simId})` };
  }
  if (claims.origin !== '*' && (!expected.origin || claims.origin !== expected.origin)) {
    return {
      valid: false,
      reason: `Token origin mismatch (${claims.origin} != ${expected.origin ?? '<missing>'})`,
    };
  }
  return { valid: true, claims };
}

export const HUB_MCP_TOOLS = [
  {
    name: 'create_app',
    description: 'Scaffold a new sandboxed SwiftUI or React Native/Expo app inside the self-hosted hub.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        template: { type: 'string', enum: ['swiftui', 'react-native', 'expo'] },
      },
      required: ['name'],
    },
  },
  {
    name: 'write_files',
    description: 'Write one or more relative files inside a hub app workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        appId: { type: 'string' },
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
            },
            required: ['path', 'content'],
          },
        },
      },
      required: ['appId', 'files'],
    },
  },
  {
    name: 'grep',
    description: 'Search text across all files inside a hub app workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        appId: { type: 'string' },
        pattern: { type: 'string' },
      },
      required: ['appId', 'pattern'],
    },
  },
  {
    name: 'check_errors',
    description: 'Run syntax and project structure checks on a hub app workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        appId: { type: 'string' },
      },
      required: ['appId'],
    },
  },
  {
    name: 'export_app',
    description: 'Export all source files of a hub app workspace as a portable JSON archive manifest.',
    inputSchema: {
      type: 'object',
      properties: {
        appId: { type: 'string' },
      },
      required: ['appId'],
    },
  },
  {
    name: 'start_simulator',
    description: 'Start a simulator session linked to a hub app workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        appId: { type: 'string' },
        device: { type: 'string' },
      },
      required: ['appId'],
    },
  },
  {
    name: 'resume_simulator',
    description: 'Resume or inspect an existing simulator linked to a hub app workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        appId: { type: 'string' },
        simId: { type: 'string' },
      },
    },
  },
] as const;

function resolveSafeAppFile(appRoot: string, relPath: string): string {
  const cleaned = relPath.replace(/^\/+/, '').trim();
  if (!cleaned) {
    throw new Error('Relative file path must be non-empty');
  }
  const full = path.resolve(appRoot, cleaned);
  const rootPrefix = appRoot.endsWith(path.sep) ? appRoot : appRoot + path.sep;
  if (!full.startsWith(rootPrefix)) {
    throw new Error(`Path traversal rejected: "${relPath}"`);
  }
  return full;
}

function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function walkWorkspaceFiles(dir: string, rootDir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkWorkspaceFiles(full, rootDir, out);
    } else {
      out.push(path.relative(rootDir, full));
    }
  }
  return out;
}

interface HubStoreState {
  previews: HubPreviewRecord[];
  builds: HubBuildRecord[];
  testRuns: HubTestRunRecord[];
  apps: HubWorkspaceApp[];
}

export function startHubServer(options: StartHubServerOptions = {}): HubServerHandle {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;
  const dataDir = path.resolve(
    options.dataDir ?? path.join(os.homedir(), '.openpeach', 'hub')
  );
  const appsDir = path.join(dataDir, 'apps');
  const dbPath = path.join(dataDir, 'hub-state.json');
  fs.mkdirSync(appsDir, { recursive: true });

  const secret =
    options.secret ??
    process.env.OPENPEACH_HUB_SECRET ??
    crypto.randomBytes(32).toString('hex');

  const simManager =
    options.simManager ??
    new SimBridgeManager({
      stateDir: path.join(dataDir, 'sim-bridge'),
    });

  let state: HubStoreState = { previews: [], builds: [], testRuns: [], apps: [] };
  if (fs.existsSync(dbPath)) {
    try {
      state = JSON.parse(fs.readFileSync(dbPath, 'utf8')) as HubStoreState;
    } catch {
      // start fresh on corrupt store
    }
  }
  const persist = () => {
    fs.writeFileSync(dbPath, JSON.stringify(state, null, 2));
  };

  let seq = 0;
  const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++seq}`;

  const handleMcpToolCall = async (
    name: string,
    args: Record<string, any>
  ): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> => {
    try {
      if (name === 'create_app') {
        const appName = String(args.name || 'OpenPeachApp').trim();
        const template =
          args.template === 'react-native' || args.template === 'expo' ? args.template : 'swiftui';
        const id = nextId('app');
        const rootDir = path.join(appsDir, id);
        fs.mkdirSync(rootDir, { recursive: true });
        if (template === 'swiftui') {
          fs.writeFileSync(
            path.join(rootDir, 'App.swift'),
            `import SwiftUI\n\n@main\nstruct ${appName.replace(/[^A-Za-z0-9]/g, '') || 'Sample'}App: App {\n  var body: some Scene {\n    WindowGroup { Text("Hello ${appName}") }\n  }\n}\n`
          );
        } else {
          fs.writeFileSync(
            path.join(rootDir, 'package.json'),
            JSON.stringify({ name: appName.toLowerCase(), version: '0.1.0', main: 'App.tsx' }, null, 2)
          );
          fs.writeFileSync(
            path.join(rootDir, 'App.tsx'),
            `import React from 'react';\nimport { View, Text } from 'react-native';\nexport default function App() { return <View><Text>Hello ${appName}</Text></View>; }\n`
          );
        }
        const app: HubWorkspaceApp = {
          id,
          name: appName,
          template,
          rootDir,
          simId: null,
          createdAt: Date.now(),
        };
        state.apps.push(app);
        persist();
        return { content: [{ type: 'text', text: JSON.stringify(app, null, 2) }] };
      }

      if (name === 'write_files') {
        const app = state.apps.find((a) => a.id === args.appId);
        if (!app) throw new Error(`App "${String(args.appId)}" not found`);
        const files = Array.isArray(args.files) ? args.files : [];
        const written: string[] = [];
        for (const f of files) {
          const dest = resolveSafeAppFile(app.rootDir, String(f.path));
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, String(f.content ?? ''));
          written.push(path.relative(app.rootDir, dest));
        }
        return {
          content: [{ type: 'text', text: JSON.stringify({ appId: app.id, written }, null, 2) }],
        };
      }

      if (name === 'grep') {
        const app = state.apps.find((a) => a.id === args.appId);
        if (!app) throw new Error(`App "${String(args.appId)}" not found`);
        const pattern = String(args.pattern ?? '');
        const re = new RegExp(pattern, 'i');
        const matches: Array<{ file: string; line: number; text: string }> = [];
        for (const rel of walkWorkspaceFiles(app.rootDir, app.rootDir)) {
          const content = fs.readFileSync(path.join(app.rootDir, rel), 'utf8');
          const lines = content.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (re.test(lines[i]!)) {
              matches.push({ file: rel, line: i + 1, text: lines[i]! });
            }
          }
        }
        return {
          content: [{ type: 'text', text: JSON.stringify({ appId: app.id, matches }, null, 2) }],
        };
      }

      if (name === 'check_errors') {
        const app = state.apps.find((a) => a.id === args.appId);
        if (!app) throw new Error(`App "${String(args.appId)}" not found`);
        const errors: Array<{ file: string; message: string }> = [];
        const files = walkWorkspaceFiles(app.rootDir, app.rootDir);
        for (const rel of files) {
          const full = path.join(app.rootDir, rel);
          const content = fs.readFileSync(full, 'utf8');
          if (rel.endsWith('.json')) {
            try {
              JSON.parse(content);
            } catch (e) {
              errors.push({ file: rel, message: e instanceof Error ? e.message : String(e) });
            }
          }
          // Balanced brace sanity check for Swift / TS / TSX
          if (/\.(swift|ts|tsx|js|jsx)$/.test(rel)) {
            let depth = 0;
            for (const ch of content) {
              if (ch === '{') depth += 1;
              else if (ch === '}') depth -= 1;
            }
            if (depth !== 0) {
              errors.push({ file: rel, message: `Unbalanced braces (delta=${depth})` });
            }
          }
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ appId: app.id, ok: errors.length === 0, filesChecked: files.length, errors }, null, 2),
            },
          ],
        };
      }

      if (name === 'export_app') {
        const app = state.apps.find((a) => a.id === args.appId);
        if (!app) throw new Error(`App "${String(args.appId)}" not found`);
        const files = walkWorkspaceFiles(app.rootDir, app.rootDir).map((rel) => ({
          path: rel,
          content: fs.readFileSync(path.join(app.rootDir, rel), 'utf8'),
        }));
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                { appId: app.id, name: app.name, template: app.template, files },
                null,
                2
              ),
            },
          ],
        };
      }

      if (name === 'start_simulator') {
        const app = state.apps.find((a) => a.id === args.appId);
        if (!app) throw new Error(`App "${String(args.appId)}" not found`);
        const sim = await simManager.openSim({
          target: app.template === 'swiftui' ? 'demo' : 'rn',
          appName: app.name,
          device: typeof args.device === 'string' ? args.device : 'iphone-17-pro',
        });
        app.simId = sim.id;
        persist();
        return {
          content: [{ type: 'text', text: JSON.stringify({ appId: app.id, sim }, null, 2) }],
        };
      }

      if (name === 'resume_simulator') {
        const targetSimId =
          typeof args.simId === 'string'
            ? args.simId
            : state.apps.find((a) => a.id === args.appId)?.simId ?? undefined;
        const list = simManager.listSims();
        const found = targetSimId ? list.find((s) => s.id === targetSimId) : list[0];
        if (!found) {
          throw new Error('No simulator available to resume');
        }
        return {
          content: [{ type: 'text', text: JSON.stringify({ resumed: true, sim: found }, null, 2) }],
        };
      }

      return {
        isError: true,
        content: [{ type: 'text', text: `Unknown hub MCP tool "${name}"` }],
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      };
    }
  };

  let boundPort = port;
  const server = Bun.serve({
    hostname: host,
    port,
    async fetch(req): Promise<Response> {
      const url = new URL(req.url);

      if (req.method === 'GET' && url.pathname === '/health') {
        return Response.json({
          ok: true,
          service: 'openpeach-hub',
          previews: state.previews.length,
          builds: state.builds.length,
          testRuns: state.testRuns.length,
          apps: state.apps.length,
          sims: simManager.listSims().length,
        });
      }

      // ---- REST API v1 ----
      if (url.pathname === '/api/v1/previews') {
        if (req.method === 'GET') {
          return Response.json({ ok: true, previews: state.previews });
        }
        if (req.method === 'POST') {
          let body: Partial<HubPreviewRecord>;
          try {
            body = (await req.json()) as Partial<HubPreviewRecord>;
          } catch {
            return Response.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
          }
          const record: HubPreviewRecord = {
            id: body.id ?? nextId('prev'),
            title: body.title ?? 'Untitled Preview',
            project: body.project ?? 'default',
            author: body.author ?? 'ci',
            branch: body.branch,
            commitSha: body.commitSha,
            url: body.url ?? `http://${host}:${boundPort}/?preview=${Date.now()}`,
            device: body.device ?? 'iphone-17-pro',
            createdAt: Date.now(),
          };
          state.previews.push(record);
          persist();
          return Response.json({ ok: true, preview: record }, { status: 201 });
        }
      }

      if (url.pathname === '/api/v1/builds') {
        if (req.method === 'GET') {
          return Response.json({ ok: true, builds: state.builds });
        }
        if (req.method === 'POST') {
          let body: Partial<HubBuildRecord>;
          try {
            body = (await req.json()) as Partial<HubBuildRecord>;
          } catch {
            return Response.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
          }
          const now = Date.now();
          const record: HubBuildRecord = {
            id: body.id ?? nextId('bld'),
            project: body.project ?? 'default',
            platform: body.platform ?? 'ios',
            status: body.status ?? 'ready',
            artifactUrl: body.artifactUrl,
            commitSha: body.commitSha,
            createdAt: now,
            updatedAt: now,
          };
          state.builds.push(record);
          persist();
          return Response.json({ ok: true, build: record }, { status: 201 });
        }
      }

      if (url.pathname === '/api/v1/test-runs') {
        if (req.method === 'GET') {
          return Response.json({ ok: true, testRuns: state.testRuns });
        }
        if (req.method === 'POST') {
          let body: Partial<HubTestRunRecord>;
          try {
            body = (await req.json()) as Partial<HubTestRunRecord>;
          } catch {
            return Response.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
          }
          const record: HubTestRunRecord = {
            id: body.id ?? nextId('run'),
            project: body.project ?? 'default',
            suite: body.suite ?? 'default',
            status: body.status ?? 'passed',
            passedCount: Number(body.passedCount ?? 0),
            failedCount: Number(body.failedCount ?? 0),
            durationMs: Number(body.durationMs ?? 0),
            recordingUrl: body.recordingUrl,
            createdAt: Date.now(),
          };
          state.testRuns.push(record);
          persist();
          return Response.json({ ok: true, testRun: record }, { status: 201 });
        }
      }

      const tokenMintMatch = /^\/api\/v1\/sims\/([^/]+)\/tokens$/.exec(url.pathname);
      if (tokenMintMatch && req.method === 'POST') {
        const simId = decodeURIComponent(tokenMintMatch[1]!);
        const body = (await req.json().catch(() => ({}))) as {
          origin?: string;
          role?: 'viewer' | 'controller';
          ttlSeconds?: number;
        };
        const origin = typeof body.origin === 'string' && body.origin.trim() ? body.origin.trim() : '*';
        const role = body.role === 'controller' ? 'controller' : 'viewer';
        const token = mintHubViewerToken(
          { simId, origin, role, ttlSeconds: body.ttlSeconds },
          secret
        );
        return Response.json({
          ok: true,
          simId,
          origin,
          role,
          token,
        });
      }

      const tokenVerifyMatch = /^\/api\/v1\/sims\/([^/]+)\/verify$/.exec(url.pathname);
      if (tokenVerifyMatch && req.method === 'GET') {
        const simId = decodeURIComponent(tokenVerifyMatch[1]!);
        const token = url.searchParams.get('token') ?? '';
        const origin = req.headers.get('origin') ?? url.searchParams.get('origin') ?? undefined;
        const result = verifyHubViewerToken(token, secret, { simId, origin });
        if (!result.valid) {
          return Response.json({ ok: false, error: result.reason }, { status: 403 });
        }
        return Response.json({ ok: true, claims: result.claims });
      }

      // ---- HTTP Streamable MCP endpoint (/connect) ----
      if (url.pathname === '/connect' && req.method === 'POST') {
        let rpc: {
          jsonrpc?: string;
          id?: string | number | null;
          method?: string;
          params?: Record<string, any>;
        };
        try {
          rpc = (await req.json()) as typeof rpc;
        } catch {
          return Response.json(
            { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
            { status: 400 }
          );
        }
        const id = rpc.id ?? null;
        if (rpc.method === 'initialize') {
          return Response.json({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2024-11-05',
              serverInfo: { name: 'openpeach-hub', version: '1.0.1' },
              capabilities: { tools: {} },
            },
          });
        }
        if (rpc.method === 'tools/list') {
          return Response.json({
            jsonrpc: '2.0',
            id,
            result: { tools: HUB_MCP_TOOLS },
          });
        }
        if (rpc.method === 'tools/call') {
          const toolName = String(rpc.params?.name ?? '');
          const toolArgs = (rpc.params?.arguments ?? {}) as Record<string, any>;
          const callRes = await handleMcpToolCall(toolName, toolArgs);
          return Response.json({
            jsonrpc: '2.0',
            id,
            result: callRes,
          });
        }
        return Response.json(
          {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Unsupported MCP method "${String(rpc.method)}"` },
          },
          { status: 400 }
        );
      }

      // ---- Multi-Sim Canvas UI route ----
      if (req.method === 'GET' && url.pathname === '/canvas') {
        const safeHost = escapeHtmlAttr(host);
        return new Response(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>OpenPeach Multi-Sim Canvas</title></head><body style="margin:0;background:#0b0b0d;color:#f5f5f7;font-family:system-ui,sans-serif;"><div id="openpeach-canvas-root" data-hub-url="http://${safeHost}:${boundPort}"></div></body></html>`,
          { headers: { 'content-type': 'text/html; charset=utf-8' } }
        );
      }

      // ---- Embed Loader Script ----
      if (req.method === 'GET' && url.pathname === '/embed.js') {
        const script = `(() => {
  if (typeof customElements === 'undefined' || customElements.get('openpeach-simulator')) return;
  class OpenPeachSimulator extends HTMLElement {
    connectedCallback() {
      const mode = this.getAttribute('mode') || 'browser';
      const device = this.getAttribute('device') || 'iphone-17-pro';
      const simId = this.getAttribute('sim-id') || '';
      const buildId = this.getAttribute('build-id') || '';
      const token = this.getAttribute('token') || '';
      const hub = (this.getAttribute('hub-url') || '').trim().replace(/\\/+$/, '');
      if (hub && !(/^https?:\\/\\//i.test(hub) || (hub.startsWith('/') && !hub.startsWith('//')))) {
        this.dispatchEvent(new CustomEvent('error', { bubbles: true, composed: true, detail: { message: 'Invalid hub-url scheme' } }));
        return;
      }
      const q = new URLSearchParams({ embed: '1', mode, device });
      if (simId) q.set('sim', simId);
      if (buildId) q.set('build', buildId);
      if (token) q.set('token', token);
      const root = this.shadowRoot || this.attachShadow({ mode: 'open' });
      const iframe = document.createElement('iframe');
      iframe.style.cssText = 'width:100%;height:100%;border:0;display:block;';
      iframe.src = hub + '/?' + q.toString();
      iframe.addEventListener('load', () => this.dispatchEvent(new CustomEvent('ready', { bubbles: true, composed: true })));
      root.innerHTML = '';
      root.appendChild(iframe);
    }
  }
  customElements.define('openpeach-simulator', OpenPeachSimulator);
})();`;
        return new Response(script, {
          headers: { 'content-type': 'application/javascript; charset=utf-8' },
        });
      }

      return Response.json({ ok: false, error: `Not found: ${req.method} ${url.pathname}` }, { status: 404 });
    },
  });

  boundPort = server.port ?? port;
  const baseUrl = `http://${host}:${boundPort}`;

  return {
    port: boundPort,
    host,
    baseUrl,
    dataDir,
    secret,
    stop: () => server.stop(true),
  };
}

export async function runHubCommand(
  args: string[],
  io: { stdout?: (s: string) => void; stderr?: (s: string) => void } = {}
): Promise<number> {
  const out = io.stdout ?? ((s) => console.log(s));
  const err = io.stderr ?? ((s) => console.error(s));

  if (args.includes('--help') || args.includes('-h')) {
    out(`Usage:
  openpeach hub [start] [--port 4890] [--host 127.0.0.1] [--data-dir <dir>] [--secret <secret>]

Self-hosted OpenPeach Control Plane:
  - REST API: /api/v1/previews, /api/v1/builds, /api/v1/test-runs, /api/v1/sims/:id/tokens
  - HTTP Streamable MCP: POST /connect
  - Multi-Sim Canvas: GET /canvas
  - Embed Custom Element: GET /embed.js`);
    return 0;
  }

  let port = 4890;
  let host = '127.0.0.1';
  let dataDir: string | undefined;
  let secret: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--port' && args[i + 1]) {
      port = Number(args[++i]);
    } else if (a === '--host' && args[i + 1]) {
      host = args[++i]!;
    } else if (a === '--data-dir' && args[i + 1]) {
      dataDir = args[++i];
    } else if (a === '--secret' && args[i + 1]) {
      secret = args[++i];
    }
  }

  if (!Number.isFinite(port) || port < 0 || port > 65535) {
    err(`Invalid --port value: ${port}`);
    return 2;
  }

  const handle = startHubServer({ port, host, dataDir, secret });
  out(`OpenPeach Hub listening at ${handle.baseUrl}`);
  out(`  REST API: ${handle.baseUrl}/api/v1/{previews,builds,test-runs,sims/:id/tokens}`);
  out(`  HTTP MCP: ${handle.baseUrl}/connect`);
  out(`  Canvas:   ${handle.baseUrl}/canvas`);
  out(`  Embed:    ${handle.baseUrl}/embed.js`);

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      handle.stop();
      resolve();
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });
  return 0;
}
