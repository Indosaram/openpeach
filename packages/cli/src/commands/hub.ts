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
import { isLoopbackHost, verifyHttpBearerToken } from '../daemon/security.ts';
import { refuseForeignRequest } from '../request-guard.ts';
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
  /** Require `Authorization: Bearer <secret>` on mutating/admin routes even on loopback (always enabled on non-loopback). */
  requireAuth?: boolean;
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
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function buildHubCanvasHtml(hubUrl: string): string {
  const safeHubUrl = escapeHtmlAttr(hubUrl);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenPeach Multi-Sim Canvas</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0b0b0f;
      --panel: #14151c;
      --panel-2: #1c1e28;
      --border: #2a2d3a;
      --text: #f4f5f8;
      --muted: #9aa0b4;
      --accent: #ff8a5b;
      --accent-2: #4fd1c5;
      --danger: #f56565;
      --ok: #48bb78;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; height: 100%; background: var(--bg); color: var(--text); font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; overflow: hidden; }
    #openpeach-canvas-root { display: flex; flex-direction: column; height: 100vh; width: 100vw; }
    .op-toolbar { display: flex; align-items: center; gap: 8px; padding: 10px 14px; background: var(--panel); border-bottom: 1px solid var(--border); flex-wrap: wrap; z-index: 10; }
    .op-brand { font-weight: 700; font-size: 14px; letter-spacing: 0.02em; color: var(--accent); margin-right: 8px; }
    .op-btn { background: var(--panel-2); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; font-size: 12px; cursor: pointer; font-weight: 500; }
    .op-btn:hover { border-color: var(--accent); }
    .op-btn.primary { background: var(--accent); color: #111; border-color: var(--accent); font-weight: 600; }
    .op-btn[aria-pressed="true"] { border-color: var(--accent-2); color: var(--accent-2); }
    .op-select, .op-input { background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 5px 8px; font-size: 12px; }
    .op-pill { font-size: 11px; padding: 3px 8px; border-radius: 999px; background: var(--panel-2); border: 1px solid var(--border); color: var(--muted); }
    .op-pill.ok { color: var(--ok); border-color: rgba(72,187,120,0.4); }
    .op-spacer { flex: 1; }
    .op-workspace { display: flex; flex: 1; min-height: 0; position: relative; }
    .op-viewport { flex: 1; position: relative; overflow: hidden; cursor: grab; background-image: radial-gradient(rgba(255,255,255,0.08) 1px, transparent 1px); background-size: 24px 24px; user-select: none; }
    .op-viewport.panning { cursor: grabbing; }
    .op-stage { position: absolute; top: 0; left: 0; transform-origin: 0 0; will-change: transform; }
    .op-card { position: absolute; width: 280px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; box-shadow: 0 12px 28px rgba(0,0,0,0.45); overflow: hidden; cursor: pointer; }
    .op-card.selected { border-color: var(--accent); box-shadow: 0 0 0 2px rgba(255,138,91,0.35); }
    .op-card-head { display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; background: var(--panel-2); border-bottom: 1px solid var(--border); font-size: 12px; font-weight: 600; gap: 6px; }
    .op-card-badge { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; padding: 2px 6px; border-radius: 4px; background: rgba(79,209,197,0.15); color: var(--accent-2); }
    .op-card-body { padding: 12px; font-size: 12px; color: var(--muted); display: flex; flex-direction: column; gap: 6px; }
    .op-sim-screen { height: 150px; border-radius: 8px; background: linear-gradient(160deg, #1b1f2e 0%, #10121a 100%); border: 1px solid var(--border); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 10px; text-align: center; }
    .op-sidebar { width: 340px; background: var(--panel); border-left: 1px solid var(--border); display: flex; flex-direction: column; overflow-y: auto; padding: 14px; gap: 14px; z-index: 5; }
    .op-section { background: var(--panel-2); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
    .op-section h3 { margin: 0; font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
    .op-field { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--muted); }
    .op-code { margin: 0; padding: 8px; background: var(--bg); border: 1px solid var(--border); border-radius: 6px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--accent-2); white-space: pre-wrap; word-break: break-all; max-height: 120px; overflow-y: auto; }
    .op-drawer { width: 250px; background: var(--panel); border-right: 1px solid var(--border); padding: 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; z-index: 5; }
    .op-drawer[hidden] { display: none; }
    .op-symbol-btn { text-align: left; background: var(--panel-2); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; cursor: pointer; display: flex; flex-direction: column; gap: 2px; }
    .op-symbol-btn:hover { border-color: var(--accent-2); }
    .op-symbol-meta { font-size: 11px; color: var(--muted); }
    .op-list { display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
    .op-list-item { padding: 6px 8px; background: var(--bg); border: 1px solid var(--border); border-radius: 6px; display: flex; justify-content: space-between; gap: 8px; }
    .op-status-msg { font-size: 11px; color: var(--accent-2); min-height: 15px; }
  </style>
</head>
<body>
  <div id="openpeach-canvas-root" data-hub-url="${safeHubUrl}"></div>
  <script src="/canvas-app.js" defer></script>
</body>
</html>`;
}

export function buildHubCanvasAppJs(): string {
  return `(() => {
  'use strict';

  function escapeHtml(raw) {
    return String(raw == null ? '' : raw)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function el(tag, attrs, text) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const val = attrs[key];
        if (val === undefined || val === null) continue;
        if (key === 'className') node.className = String(val);
        else node.setAttribute(key, String(val));
      }
    }
    if (text !== undefined && text !== null) {
      node.textContent = String(text);
    }
    return node;
  }

  const BUILTIN_SYMBOLS = [
    { id: 'sym-cupertino-nav', name: 'Cupertino NavigationBar', library: 'cupertino', category: 'navigation' },
    { id: 'sym-cupertino-sheet', name: 'Cupertino BottomSheet', library: 'cupertino', category: 'overlay' },
    { id: 'sym-material-fab', name: 'Material 3 Extended FAB', library: 'material', category: 'action' },
    { id: 'sym-material-card', name: 'Material 3 Filled Card', library: 'material', category: 'surface' },
    { id: 'sym-team-checkout', name: 'Team Checkout Summary', library: 'team', category: 'flow' },
    { id: 'sym-team-auth', name: 'Team Sign-In Gate', library: 'team', category: 'flow' },
  ];

  const root = document.getElementById('openpeach-canvas-root');
  if (!root) return;

  const hubUrl = (root.getAttribute('data-hub-url') || window.location.origin || '').replace(/\\/+$/, '');

  const state = {
    camera: { x: 40, y: 40, zoom: 1 },
    cards: [],
    selectedCardId: null,
    symbolDrawerOpen: false,
    health: null,
    previews: [],
    builds: [],
    testRuns: [],
    mintedTokens: {},
    adminToken: '',
    statusMessage: 'Ready',
    simCounter: 0,
  };

  function buildEmbedSnippet(card) {
    const simId = card ? card.simId || card.id : 'sim-1';
    const device = card ? card.device || 'iphone-17-pro' : 'iphone-17-pro';
    const token = card && state.mintedTokens[simId] ? state.mintedTokens[simId].token : '';
    const safeHub = escapeHtml(hubUrl);
    const safeSim = escapeHtml(simId);
    const safeDev = escapeHtml(device);
    const tokenAttr = token ? ' token="' + escapeHtml(token) + '"' : '';
    return (
      '<script src="' + safeHub + '/embed.js"></script>\\n' +
      '<openpeach-simulator hub-url="' + safeHub + '" sim-id="' + safeSim + '" device="' + safeDev + '"' + tokenAttr + '></openpeach-simulator>'
    );
  }

  function addSimulatorCard(device) {
    state.simCounter += 1;
    const id = 'sim-' + state.simCounter;
    const col = state.cards.length % 4;
    const row = Math.floor(state.cards.length / 4);
    const card = {
      id,
      simId: id,
      kind: 'simulator',
      title: 'Simulator ' + state.simCounter,
      device: device || 'iphone-17-pro',
      project: 'live-canvas',
      meta: 'Interactive simulator tile',
      x: col * 310,
      y: row * 280,
    };
    state.cards.push(card);
    state.selectedCardId = card.id;
    state.statusMessage = 'Added ' + card.title + ' (' + card.device + ')';
    render();
  }

  function dropSymbolCard(sym) {
    const id = sym.id + '-' + (state.cards.length + 1);
    const col = state.cards.length % 4;
    const row = Math.floor(state.cards.length / 4);
    const card = {
      id,
      simId: id,
      kind: 'symbol',
      title: sym.name,
      device: sym.library,
      project: sym.category,
      meta: 'Symbol (' + sym.library + ' / ' + sym.category + ')',
      x: col * 310,
      y: row * 280,
    };
    state.cards.push(card);
    state.selectedCardId = card.id;
    state.statusMessage = 'Dropped symbol: ' + sym.name;
    render();
  }

  async function hydrateFromHub() {
    try {
      const [healthRes, previewsRes, buildsRes, runsRes] = await Promise.all([
        fetch(hubUrl + '/health'),
        fetch(hubUrl + '/api/v1/previews'),
        fetch(hubUrl + '/api/v1/builds'),
        fetch(hubUrl + '/api/v1/test-runs'),
      ]);
      const health = healthRes.ok ? await healthRes.json() : null;
      const previewsData = previewsRes.ok ? await previewsRes.json() : { previews: [] };
      const buildsData = buildsRes.ok ? await buildsRes.json() : { builds: [] };
      const runsData = runsRes.ok ? await runsRes.json() : { testRuns: [] };

      state.health = health;
      state.previews = Array.isArray(previewsData.previews) ? previewsData.previews : [];
      state.builds = Array.isArray(buildsData.builds) ? buildsData.builds : [];
      state.testRuns = Array.isArray(runsData.testRuns) ? runsData.testRuns : [];

      const existingIds = new Set(state.cards.map((c) => c.id));
      for (const p of state.previews) {
        const cardId = 'preview-' + String(p.id || state.cards.length + 1);
        if (existingIds.has(cardId)) continue;
        const col = state.cards.length % 4;
        const row = Math.floor(state.cards.length / 4);
        state.cards.push({
          id: cardId,
          simId: String(p.id || cardId),
          kind: 'preview',
          title: String(p.title || 'Preview'),
          device: String(p.device || 'iphone-17-pro'),
          project: String(p.project || 'default'),
          meta: 'Author: ' + String(p.author || 'ci') + (p.branch ? ' · ' + String(p.branch) : ''),
          x: col * 310,
          y: row * 280,
        });
        existingIds.add(cardId);
      }

      if (state.cards.length === 0) {
        addSimulatorCard('iphone-17-pro');
        return;
      }
      if (!state.selectedCardId && state.cards.length > 0) {
        state.selectedCardId = state.cards[0].id;
      }
      state.statusMessage = 'Synced with hub';
      render();
    } catch (err) {
      state.statusMessage = 'Sync error: ' + (err && err.message ? err.message : String(err));
      render();
    }
  }

  async function mintTokenForSelected(origin, role) {
    const selected = state.cards.find((c) => c.id === state.selectedCardId) || state.cards[0];
    if (!selected) {
      state.statusMessage = 'Select or add a simulator card first';
      render();
      return;
    }
    const simId = selected.simId || selected.id;
    try {
      const headers = { 'content-type': 'application/json' };
      if (state.adminToken && state.adminToken.trim()) {
        headers['authorization'] = 'Bearer ' + state.adminToken.trim();
      }
      const res = await fetch(hubUrl + '/api/v1/sims/' + encodeURIComponent(simId) + '/tokens', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          origin: origin && origin.trim() ? origin.trim() : window.location.origin || '*',
          role: role === 'controller' ? 'controller' : 'viewer',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        state.statusMessage = 'Token mint failed: ' + String(data.error || res.status);
      } else {
        state.mintedTokens[simId] = data;
        state.statusMessage = 'Minted ' + String(data.role) + ' token for ' + simId + ' (' + String(data.origin) + ')';
      }
    } catch (err) {
      state.statusMessage = 'Token mint error: ' + (err && err.message ? err.message : String(err));
    }
    render();
  }

  async function copyEmbedSnippet(card) {
    const snippet = buildEmbedSnippet(card);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(snippet);
        state.statusMessage = 'Copied <openpeach-simulator> snippet to clipboard';
      } else {
        state.statusMessage = 'Snippet ready in Inspector (clipboard API unavailable)';
      }
    } catch {
      state.statusMessage = 'Snippet ready in Inspector (clipboard permission denied)';
    }
    render();
  }

  function setZoom(nextZoom) {
    state.camera.zoom = Math.max(0.25, Math.min(2.5, Math.round(nextZoom * 100) / 100));
    applyCameraTransform();
    const readout = root.querySelector('[data-zoom-readout]');
    if (readout) readout.textContent = Math.round(state.camera.zoom * 100) + '%';
  }

  function resetView() {
    state.camera.x = 40;
    state.camera.y = 40;
    state.camera.zoom = 1;
    applyCameraTransform();
    const readout = root.querySelector('[data-zoom-readout]');
    if (readout) readout.textContent = '100%';
  }

  function applyCameraTransform() {
    const stage = root.querySelector('[data-canvas-stage]');
    if (stage) {
      stage.style.transform =
        'translate(' + state.camera.x + 'px, ' + state.camera.y + 'px) scale(' + state.camera.zoom + ')';
    }
  }

  let panning = false;
  let panStartX = 0;
  let panStartY = 0;
  let camStartX = 0;
  let camStartY = 0;

  function render() {
    const prevOriginInput = root.querySelector('[data-token-origin]');
    const prevRoleSelect = root.querySelector('[data-token-role]');
    const prevDeviceSelect = root.querySelector('[data-new-device]');
    const savedOrigin = prevOriginInput ? prevOriginInput.value : (window.location.origin || '*');
    const savedRole = prevRoleSelect ? prevRoleSelect.value : 'viewer';
    const savedDevice = prevDeviceSelect ? prevDeviceSelect.value : 'iphone-17-pro';

    root.textContent = '';

    // Toolbar
    const toolbar = el('header', { className: 'op-toolbar', role: 'toolbar' });
    toolbar.appendChild(el('span', { className: 'op-brand' }, 'OpenPeach Hub Canvas'));

    const deviceSelect = el('select', { className: 'op-select', 'data-new-device': 'true', 'aria-label': 'Simulator device preset' });
    for (const preset of ['iphone-17-pro', 'pixel-9', 'ipad-pro-11', 'iphone-12-pro']) {
      const opt = el('option', { value: preset }, preset);
      if (preset === savedDevice) opt.selected = true;
      deviceSelect.appendChild(opt);
    }
    toolbar.appendChild(deviceSelect);

    const addBtn = el('button', { type: 'button', className: 'op-btn primary', 'data-action': 'add-sim' }, '+ Add Simulator Card');
    addBtn.addEventListener('click', () => addSimulatorCard(deviceSelect.value));
    toolbar.appendChild(addBtn);

    const symBtn = el('button', {
      type: 'button',
      className: 'op-btn',
      'data-action': 'toggle-symbols',
      'aria-pressed': String(state.symbolDrawerOpen),
    }, 'Symbols (S)');
    symBtn.addEventListener('click', () => {
      state.symbolDrawerOpen = !state.symbolDrawerOpen;
      render();
    });
    toolbar.appendChild(symBtn);

    const zoomOutBtn = el('button', { type: 'button', className: 'op-btn', 'data-action': 'zoom-out' }, '−');
    zoomOutBtn.addEventListener('click', () => setZoom(state.camera.zoom - 0.15));
    toolbar.appendChild(zoomOutBtn);

    toolbar.appendChild(el('span', { className: 'op-pill', 'data-zoom-readout': 'true' }, Math.round(state.camera.zoom * 100) + '%'));

    const zoomInBtn = el('button', { type: 'button', className: 'op-btn', 'data-action': 'zoom-in' }, '+');
    zoomInBtn.addEventListener('click', () => setZoom(state.camera.zoom + 0.15));
    toolbar.appendChild(zoomInBtn);

    const fitBtn = el('button', { type: 'button', className: 'op-btn', 'data-action': 'reset-view' }, 'Reset View');
    fitBtn.addEventListener('click', resetView);
    toolbar.appendChild(fitBtn);

    const refreshBtn = el('button', { type: 'button', className: 'op-btn', 'data-action': 'refresh' }, 'Refresh');
    refreshBtn.addEventListener('click', () => { void hydrateFromHub(); });
    toolbar.appendChild(refreshBtn);

    toolbar.appendChild(el('span', { className: 'op-spacer' }));

    const healthText = state.health && state.health.ok
      ? 'Hub Healthy · ' + state.previews.length + ' previews · ' + state.builds.length + ' builds · ' + state.testRuns.length + ' runs'
      : 'Connecting to Hub...';
    toolbar.appendChild(el('span', { className: 'op-pill' + (state.health && state.health.ok ? ' ok' : ''), 'data-health-badge': 'true' }, healthText));

    root.appendChild(toolbar);

    // Workspace
    const workspace = el('div', { className: 'op-workspace' });

    // Symbol Library Drawer
    const drawer = el('aside', { className: 'op-drawer', 'data-symbol-drawer': 'true' });
    drawer.hidden = !state.symbolDrawerOpen;
    drawer.appendChild(el('h3', { style: 'margin:0 0 4px;font-size:12px;text-transform:uppercase;color:var(--muted);' }, 'Symbol Library'));
    for (const sym of BUILTIN_SYMBOLS) {
      const btn = el('button', { type: 'button', className: 'op-symbol-btn', 'data-symbol-id': sym.id });
      btn.appendChild(el('strong', null, sym.name));
      btn.appendChild(el('span', { className: 'op-symbol-meta' }, sym.library + ' · ' + sym.category));
      btn.addEventListener('click', () => dropSymbolCard(sym));
      drawer.appendChild(btn);
    }
    workspace.appendChild(drawer);

    // Zoom/Pan Viewport
    const viewport = el('main', { className: 'op-viewport', 'data-canvas-viewport': 'true' });
    const stage = el('div', { className: 'op-stage', 'data-canvas-stage': 'true' });
    stage.style.transform =
      'translate(' + state.camera.x + 'px, ' + state.camera.y + 'px) scale(' + state.camera.zoom + ')';

    for (const card of state.cards) {
      const isSelected = card.id === state.selectedCardId;
      const cardEl = el('article', {
        className: 'op-card' + (isSelected ? ' selected' : ''),
        'data-card-id': card.id,
        'data-card-kind': card.kind,
      });
      cardEl.style.left = card.x + 'px';
      cardEl.style.top = card.y + 'px';

      const head = el('div', { className: 'op-card-head' });
      head.appendChild(el('span', null, card.title));
      head.appendChild(el('span', { className: 'op-card-badge' }, card.kind));
      cardEl.appendChild(head);

      const body = el('div', { className: 'op-card-body' });
      const screen = el('div', { className: 'op-sim-screen' });
      screen.appendChild(el('strong', { style: 'color:var(--text);font-size:13px;' }, card.device));
      screen.appendChild(el('span', null, card.project));
      screen.appendChild(el('span', { style: 'font-size:11px;' }, card.meta));
      body.appendChild(screen);
      cardEl.appendChild(body);

      cardEl.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.selectedCardId = card.id;
        render();
      });
      stage.appendChild(cardEl);
    }

    viewport.appendChild(stage);
    viewport.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const delta = ev.deltaY < 0 ? 0.1 : -0.1;
      setZoom(state.camera.zoom + delta);
    }, { passive: false });

    viewport.addEventListener('pointerdown', (ev) => {
      if (ev.target !== viewport && ev.target !== stage) return;
      panning = true;
      panStartX = ev.clientX;
      panStartY = ev.clientY;
      camStartX = state.camera.x;
      camStartY = state.camera.y;
      viewport.classList.add('panning');
    });

    workspace.appendChild(viewport);

    // Inspector Sidebar
    const sidebar = el('aside', { className: 'op-sidebar' });
    const selected = state.cards.find((c) => c.id === state.selectedCardId) || state.cards[0] || null;

    // Token Minting & Embed Section
    const tokenSection = el('section', { className: 'op-section' });
    tokenSection.appendChild(el('h3', null, 'Origin-Locked Viewer Token & Embed'));
    tokenSection.appendChild(el('div', { style: 'font-size:12px;' }, selected ? 'Selected: ' + selected.title + ' (' + (selected.simId || selected.id) + ')' : 'No card selected'));

    const originField = el('label', { className: 'op-field' }, 'Allowed Origin');
    const originInput = el('input', {
      type: 'text',
      className: 'op-input',
      'data-token-origin': 'true',
      value: savedOrigin,
      placeholder: 'https://docs.example.com or *',
    });
    originField.appendChild(originInput);
    tokenSection.appendChild(originField);

    const roleField = el('label', { className: 'op-field' }, 'Token Role');
    const roleSelect = el('select', { className: 'op-select', 'data-token-role': 'true' });
    for (const r of ['viewer', 'controller']) {
      const opt = el('option', { value: r }, r);
      if (r === savedRole) opt.selected = true;
      roleSelect.appendChild(opt);
    }
    roleField.appendChild(roleSelect);
    tokenSection.appendChild(roleField);

    const adminField = el('label', { className: 'op-field' }, 'Hub Admin Secret (required for remote hubs)');
    const adminInput = el('input', {
      type: 'password',
      className: 'op-input',
      'data-admin-token': 'true',
      value: state.adminToken,
      placeholder: 'Optional on localhost; Bearer secret on remote',
    });
    adminInput.addEventListener('input', () => { state.adminToken = adminInput.value; });
    adminField.appendChild(adminInput);
    tokenSection.appendChild(adminField);

    const tokenActions = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' });
    const mintBtn = el('button', { type: 'button', className: 'op-btn primary', 'data-action': 'mint-token' }, 'Mint Viewer Token');
    mintBtn.addEventListener('click', () => { void mintTokenForSelected(originInput.value, roleSelect.value); });
    tokenActions.appendChild(mintBtn);

    const copyBtn = el('button', { type: 'button', className: 'op-btn', 'data-action': 'copy-embed' }, 'Copy <openpeach-simulator>');
    copyBtn.addEventListener('click', () => { void copyEmbedSnippet(selected); });
    tokenActions.appendChild(copyBtn);
    tokenSection.appendChild(tokenActions);

    const simIdForToken = selected ? (selected.simId || selected.id) : '';
    if (simIdForToken && state.mintedTokens[simIdForToken]) {
      tokenSection.appendChild(el('pre', { className: 'op-code', 'data-minted-token': 'true' }, state.mintedTokens[simIdForToken].token));
    }

    tokenSection.appendChild(el('pre', { className: 'op-code', 'data-embed-snippet': 'true' }, buildEmbedSnippet(selected)));
    tokenSection.appendChild(el('div', { className: 'op-status-msg', 'data-status-msg': 'true' }, state.statusMessage));
    sidebar.appendChild(tokenSection);

    // Live Builds Section
    const buildsSection = el('section', { className: 'op-section' });
    buildsSection.appendChild(el('h3', null, 'Recent Builds (' + state.builds.length + ')'));
    const buildsList = el('div', { className: 'op-list' });
    if (state.builds.length === 0) {
      buildsList.appendChild(el('div', { className: 'op-list-item' }, 'No builds reported yet'));
    } else {
      for (const b of state.builds.slice(-6).reverse()) {
        const row = el('div', { className: 'op-list-item' });
        row.appendChild(el('span', null, String(b.project || 'default') + ' (' + String(b.platform || 'ios') + ')'));
        row.appendChild(el('strong', null, String(b.status || 'ready')));
        buildsList.appendChild(row);
      }
    }
    buildsSection.appendChild(buildsList);
    sidebar.appendChild(buildsSection);

    // Live Test Runs Section
    const runsSection = el('section', { className: 'op-section' });
    runsSection.appendChild(el('h3', null, 'Recent Test Runs (' + state.testRuns.length + ')'));
    const runsList = el('div', { className: 'op-list' });
    if (state.testRuns.length === 0) {
      runsList.appendChild(el('div', { className: 'op-list-item' }, 'No test runs reported yet'));
    } else {
      for (const r of state.testRuns.slice(-6).reverse()) {
        const row = el('div', { className: 'op-list-item' });
        row.appendChild(el('span', null, String(r.suite || 'default') + ' · ' + String(r.passedCount || 0) + 'p/' + String(r.failedCount || 0) + 'f'));
        row.appendChild(el('strong', null, String(r.status || 'passed')));
        runsList.appendChild(row);
      }
    }
    runsSection.appendChild(runsList);
    sidebar.appendChild(runsSection);

    workspace.appendChild(sidebar);
    root.appendChild(workspace);
  }

  window.addEventListener('pointermove', (ev) => {
    if (!panning) return;
    state.camera.x = camStartX + (ev.clientX - panStartX);
    state.camera.y = camStartY + (ev.clientY - panStartY);
    applyCameraTransform();
  });

  window.addEventListener('pointerup', () => {
    if (!panning) return;
    panning = false;
    const vp = root.querySelector('[data-canvas-viewport]');
    if (vp) vp.classList.remove('panning');
  });

  window.addEventListener('keydown', (ev) => {
    const tag = ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (ev.key === 's' || ev.key === 'S') {
      state.symbolDrawerOpen = !state.symbolDrawerOpen;
      render();
    } else if (ev.key === '+' || ev.key === '=') {
      setZoom(state.camera.zoom + 0.15);
    } else if (ev.key === '-') {
      setZoom(state.camera.zoom - 0.15);
    } else if (ev.key === '0') {
      resetView();
    }
  });

  render();
  void hydrateFromHub();
})();`;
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

  const rawSecret = options.secret ?? process.env.OPENPEACH_HUB_SECRET;
  const trimmedSecret = typeof rawSecret === 'string' ? rawSecret.trim() : '';
  const secret =
    trimmedSecret.length > 0 ? trimmedSecret : crypto.randomBytes(32).toString('hex');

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

  const formatUrlHost = (h: string): string => {
    const trimmed = h.trim();
    if (trimmed.includes(':') && !trimmed.startsWith('[')) {
      return `[${trimmed}]`;
    }
    return trimmed;
  };
  const urlHost = formatUrlHost(host);
  const enforceAuth = Boolean(options.requireAuth) || !isLoopbackHost(host);

  const safeDecodeParam = (raw: string): string | null => {
    try {
      return decodeURIComponent(raw);
    } catch {
      return null;
    }
  };

  const guardMutationRequest = (req: Request): Response | null => {
    const foreign = refuseForeignRequest(req, { port: boundPort, bindHost: host });
    if (foreign) return foreign;

    const ct = (req.headers.get('content-type') ?? '').trim().toLowerCase();
    if (!ct.startsWith('application/json')) {
      return Response.json(
        { ok: false, error: 'Unsupported Media Type: expected Content-Type: application/json' },
        { status: 415 }
      );
    }

    if (enforceAuth) {
      const auth = verifyHttpBearerToken(req, secret);
      if (!auth.ok) {
        return Response.json({ ok: false, error: auth.error }, { status: auth.status });
      }
    }
    return null;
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
          const denied = guardMutationRequest(req);
          if (denied) return denied;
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
            url: body.url ?? `http://${urlHost}:${boundPort}/?preview=${Date.now()}`,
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
          const denied = guardMutationRequest(req);
          if (denied) return denied;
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
          const denied = guardMutationRequest(req);
          if (denied) return denied;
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
        const denied = guardMutationRequest(req);
        if (denied) return denied;
        const simId = safeDecodeParam(tokenMintMatch[1]!);
        if (!simId) {
          return Response.json({ ok: false, error: 'Invalid percent-encoded simId' }, { status: 400 });
        }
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
        const simId = safeDecodeParam(tokenVerifyMatch[1]!);
        if (!simId) {
          return Response.json({ ok: false, error: 'Invalid percent-encoded simId' }, { status: 400 });
        }
        const token = url.searchParams.get('token') ?? '';
        // Only trust the HTTP Origin header (never spoofable query params)
        const origin = req.headers.get('origin') ?? undefined;
        const result = verifyHubViewerToken(token, secret, { simId, origin });
        if (!result.valid) {
          return Response.json({ ok: false, error: result.reason }, { status: 403 });
        }
        return Response.json({ ok: true, claims: result.claims });
      }

      // ---- HTTP Streamable MCP endpoint (/connect) ----
      if (url.pathname === '/connect' && req.method === 'POST') {
        const denied = guardMutationRequest(req);
        if (denied) return denied;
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
      // Always emit empty data-hub-url so /canvas-app.js uses same-origin window.location.origin
      // across localhost, 127.0.0.1, [::1], 0.0.0.0, and TLS reverse proxies.
      if (req.method === 'GET' && url.pathname === '/canvas') {
        return new Response(buildHubCanvasHtml(''), {
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'x-content-type-options': 'nosniff',
          },
        });
      }

      if (req.method === 'GET' && url.pathname === '/canvas-app.js') {
        return new Response(buildHubCanvasAppJs(), {
          headers: {
            'content-type': 'application/javascript; charset=utf-8',
            'x-content-type-options': 'nosniff',
          },
        });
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
      const validRelative = hub.startsWith('/') && !hub.startsWith('//') && !hub.startsWith('/\\\\') && !hub.includes('\\\\');
      if (hub && !(/^https?:\\/\\//i.test(hub) || validRelative)) {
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
  const baseUrl = `http://${urlHost}:${boundPort}`;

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

  let port = process.env.OPENPEACH_HUB_PORT ? Number(process.env.OPENPEACH_HUB_PORT) : 4890;
  let host = process.env.OPENPEACH_HUB_HOST?.trim() || '127.0.0.1';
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
