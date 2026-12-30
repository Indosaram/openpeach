/**
 * @openpeach/react-native — Metro / Expo / One Dev Server & Bundle Connector
 *
 * Connects directly to a running Metro, Expo, or One dev server (by bare port,
 * server URL, full bundle URL, or local `.jsbundle` file with optional `.map`),
 * rejects Hermes binary bytecode headers with an actionable error, fetches and
 * wraps JS bundles with `openpeach.config.*` module/package/env/network preludes,
 * resolves asset URLs, and subscribes to Metro's `/hot` HMR WebSocket stream.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  loadOpenPeachConfig,
  mergeOpenPeachConfig,
  type OpenPeachConfig,
  type PackageStubEntry,
} from '../../core/src/openpeach-config.ts';

function fromFileUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'file:') {
    throw new Error(`Expected file: URL, got ${parsed.protocol}`);
  }
  let pathname = decodeURIComponent(parsed.pathname);
  if (/^\/[A-Za-z]:\//.test(pathname)) {
    pathname = pathname.slice(1);
  }
  return pathname;
}

// ============================================================================
// Constants & Errors
// ============================================================================

/** Standard 8-byte Hermes binary bytecode (.hbc) magic header: c61fbc03c103191f */
export const HERMES_BYTECODE_MAGIC = new Uint8Array([
  0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f,
]);

export const DEFAULT_DEV_SERVER_PORTS: readonly number[] = [
  8081, 8082, 19000, 19001, 3000, 3001, 5173,
];

export type MetroConnectorErrorCode =
  | 'ERR_HERMES_BYTECODE'
  | 'ERR_INVALID_TARGET'
  | 'ERR_BUNDLE_FILE_NOT_FOUND'
  | 'ERR_FETCH_FAILED'
  | 'ERR_HMR_PROTOCOL';

export class MetroConnectorError extends Error {
  readonly code: MetroConnectorErrorCode;

  constructor(code: MetroConnectorErrorCode, message: string) {
    super(message);
    this.name = 'MetroConnectorError';
    this.code = code;
  }
}

export function isHermesBytecode(bytes: Uint8Array): boolean {
  if (bytes.byteLength < HERMES_BYTECODE_MAGIC.byteLength) return false;
  for (let i = 0; i < HERMES_BYTECODE_MAGIC.byteLength; i++) {
    if (bytes[i] !== HERMES_BYTECODE_MAGIC[i]) return false;
  }
  return true;
}

export function assertNotHermesBytecode(bytes: Uint8Array, sourceLabel: string): void {
  if (isHermesBytecode(bytes)) {
    throw new MetroConnectorError(
      'ERR_HERMES_BYTECODE',
      `Cannot load "${sourceLabel}": file starts with Hermes binary bytecode magic header (c61fbc03c103191f). Pass a plain JavaScript bundle or a running Metro dev server URL instead.`
    );
  }
}

// ============================================================================
// 1. Dev Server Discovery
// ============================================================================

export type DevServerKind = 'metro' | 'expo' | 'one';

export interface DiscoveredDevServer {
  host: string;
  port: number;
  url: string;
  kind: DevServerKind;
  statusText: string;
  latencyMs: number;
  manifest?: Record<string, unknown>;
}

export interface DiscoverDevServersOptions {
  host?: string;
  timeoutMs?: number;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function probeSinglePort(
  host: string,
  port: number,
  timeoutMs: number
): Promise<DiscoveredDevServer | null> {
  const baseUrl = `http://${host}:${port}`;
  const start = performance.now();

  // 1. Probe Metro standard `/status` endpoint ("packager-status:running")
  const statusRes = await fetchWithTimeout(`${baseUrl}/status`, { method: 'GET' }, timeoutMs);
  if (statusRes) {
    const body = await statusRes.text().catch(() => '');
    const trimmed = body.trim();
    const isExpoHeader =
      statusRes.headers.has('expo-protocol-version') ||
      statusRes.headers.has('x-expo-manifest') ||
      statusRes.headers.get('x-powered-by')?.toLowerCase().includes('expo') === true;

    if (statusRes.ok && trimmed.includes('packager-status:running')) {
      return {
        host,
        port,
        url: baseUrl,
        kind: isExpoHeader ? 'expo' : 'metro',
        statusText: trimmed,
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
      };
    }

    // Check One status on `/status` if returned directly
    if (
      statusRes.ok &&
      (trimmed.toLowerCase().includes('one') ||
        statusRes.headers.get('x-one-dev-server') !== null ||
        statusRes.headers.get('x-powered-by')?.toLowerCase().includes('one') === true)
    ) {
      return {
        host,
        port,
        url: baseUrl,
        kind: 'one',
        statusText: trimmed || 'one:running',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
      };
    }
  } else {
    // Port refused or timed out completely — skip secondary probes on this dead port
    return null;
  }

  // 2. Probe One dev server endpoint (`/__one/status`) and Expo manifest (`/` with `expo-platform`)
  const [oneRes, expoRes] = await Promise.all([
    fetchWithTimeout(`${baseUrl}/__one/status`, { method: 'GET' }, timeoutMs),
    fetchWithTimeout(
      `${baseUrl}/`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/expo+json, application/json',
          'expo-platform': 'ios',
        },
      },
      timeoutMs
    ),
  ]);

  if (oneRes && oneRes.ok) {
    const body = (await oneRes.text().catch(() => '')).trim();
    return {
      host,
      port,
      url: baseUrl,
      kind: 'one',
      statusText: body || 'one:running',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
    };
  }

  if (expoRes && expoRes.ok) {
    const contentType = expoRes.headers.get('content-type') ?? '';
    const isOneHeader =
      expoRes.headers.has('x-one-dev-server') ||
      expoRes.headers.get('x-powered-by')?.toLowerCase().includes('one') === true;
    const isExpoHeader =
      expoRes.headers.has('expo-protocol-version') || expoRes.headers.has('expo-sfv-version');

    if (contentType.includes('json') || isExpoHeader || isOneHeader) {
      const text = await expoRes.text().catch(() => '');
      try {
        const json = JSON.parse(text) as Record<string, unknown>;
        if (
          isExpoHeader ||
          'launchAsset' in json ||
          'runtimeVersion' in json ||
          (typeof json.extra === 'object' &&
            json.extra !== null &&
            'expoClient' in (json.extra as Record<string, unknown>))
        ) {
          return {
            host,
            port,
            url: baseUrl,
            kind: 'expo',
            statusText: 'expo-manifest:ready',
            manifest: json,
            latencyMs: Math.round((performance.now() - start) * 100) / 100,
          };
        }
        if (isOneHeader || json.server === 'one' || json.framework === 'one') {
          return {
            host,
            port,
            url: baseUrl,
            kind: 'one',
            statusText: 'one:running',
            manifest: json,
            latencyMs: Math.round((performance.now() - start) * 100) / 100,
          };
        }
      } catch {
        // Non-JSON root page (e.g. unrelated web server)
      }
    }
  }

  return null;
}

/**
 * Concurrently probes local ports with a short bounded timeout for running
 * Metro (`packager-status:running`), Expo, or One dev servers.
 */
export async function discoverRunningDevServers(
  ports: readonly number[] = DEFAULT_DEV_SERVER_PORTS,
  options: DiscoverDevServersOptions = {}
): Promise<DiscoveredDevServer[]> {
  const host = options.host ?? '127.0.0.1';
  const timeoutMs = options.timeoutMs ?? 300;
  const uniquePorts = Array.from(
    new Set(ports.filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535))
  );

  const settled = await Promise.all(
    uniquePorts.map((port) => probeSinglePort(host, port, timeoutMs))
  );
  return settled.filter((entry): entry is DiscoveredDevServer => entry !== null);
}

// ============================================================================
// 2. Target Parsing
// ============================================================================

export type ParsedMetroTarget =
  | {
      kind: 'server';
      input: string;
      serverUrl: string;
      host: string;
      port: number;
      protocol: 'http:' | 'https:';
    }
  | {
      kind: 'bundle-url';
      input: string;
      bundleUrl: string;
      serverUrl: string;
      sourcemapUrl: string;
      platform?: 'ios' | 'android';
      dev?: boolean;
    }
  | {
      kind: 'local-file';
      input: string;
      filePath: string;
      sourcemapPath: string | null;
    };

export interface ParseMetroTargetOptions {
  cwd?: string;
}

function deriveSourcemapUrl(bundleUrl: URL): string {
  const mapUrl = new URL(bundleUrl.toString());
  if (mapUrl.pathname.endsWith('.bundle')) {
    mapUrl.pathname = `${mapUrl.pathname.slice(0, -'.bundle'.length)}.map`;
  } else if (mapUrl.pathname.endsWith('.jsbundle')) {
    mapUrl.pathname = `${mapUrl.pathname.slice(0, -'.jsbundle'.length)}.map`;
  } else if (!mapUrl.pathname.endsWith('.map')) {
    mapUrl.pathname = `${mapUrl.pathname}.map`;
  }
  return mapUrl.toString();
}

function findSiblingSourceMap(filePath: string): string | null {
  const candidates = [`${filePath}.map`];
  if (filePath.endsWith('.jsbundle')) {
    candidates.push(`${filePath.slice(0, -'.jsbundle'.length)}.map`);
  } else if (filePath.endsWith('.bundle')) {
    candidates.push(`${filePath.slice(0, -'.bundle'.length)}.map`);
  } else if (filePath.endsWith('.js')) {
    candidates.push(`${filePath.slice(0, -'.js'.length)}.map`);
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function readHeaderBytes(filePath: string, length: number): Uint8Array {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = new Uint8Array(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Resolves a Metro target string into a structured `server`, `bundle-url`, or `local-file`.
 * Supports bare port (`"8081"`), dev server URL (`"http://localhost:8081"`),
 * full bundle URL (`"https://.../index.bundle?platform=ios"`), or local `.jsbundle`/`.js` file.
 * Immediately rejects local files containing Hermes binary bytecode magic header `c61fbc03c103191f`.
 */
export function parseMetroTarget(
  input: string,
  options: ParseMetroTargetOptions = {}
): ParsedMetroTarget {
  const trimmed = typeof input === 'string' ? input.trim() : '';
  if (!trimmed) {
    throw new MetroConnectorError('ERR_INVALID_TARGET', 'Metro target must be a non-empty string.');
  }

  // 1. Bare numeric port: "8081" or ":8081"
  const portMatch = /^:?(\d{1,5})$/.exec(trimmed);
  if (portMatch) {
    const port = Number(portMatch[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new MetroConnectorError(
        'ERR_INVALID_TARGET',
        `Invalid port "${trimmed}": expected integer in 1..65535.`
      );
    }
    return {
      kind: 'server',
      input: trimmed,
      serverUrl: `http://127.0.0.1:${port}`,
      host: '127.0.0.1',
      port,
      protocol: 'http:',
    };
  }

  // 2. HTTP / HTTPS URL
  if (/^https?:\/\//i.test(trimmed)) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      throw new MetroConnectorError('ERR_INVALID_TARGET', `Malformed URL "${trimmed}".`);
    }

    const protocol = parsedUrl.protocol as 'http:' | 'https:';
    const pathnameLower = parsedUrl.pathname.toLowerCase();
    const isBundleUrl =
      pathnameLower.endsWith('.bundle') ||
      pathnameLower.endsWith('.jsbundle') ||
      pathnameLower.endsWith('.js') ||
      parsedUrl.searchParams.has('platform');

    if (isBundleUrl) {
      const rawPlatform = parsedUrl.searchParams.get('platform');
      const platform =
        rawPlatform === 'ios' || rawPlatform === 'android' ? rawPlatform : undefined;
      const rawDev = parsedUrl.searchParams.get('dev');
      const dev =
        rawDev === 'true' ? true : rawDev === 'false' ? false : undefined;

      return {
        kind: 'bundle-url',
        input: trimmed,
        bundleUrl: parsedUrl.toString(),
        serverUrl: parsedUrl.origin,
        sourcemapUrl: deriveSourcemapUrl(parsedUrl),
        platform,
        dev,
      };
    }

    const port = parsedUrl.port
      ? Number(parsedUrl.port)
      : protocol === 'https:'
        ? 443
        : 80;
    return {
      kind: 'server',
      input: trimmed,
      serverUrl: parsedUrl.origin,
      host: parsedUrl.hostname,
      port,
      protocol,
    };
  }

  // 3. Local file (`file://...` or filesystem path)
  let resolvedPath: string;
  if (trimmed.startsWith('file://')) {
    try {
      resolvedPath = fromFileUrl(trimmed);
    } catch {
      throw new MetroConnectorError('ERR_INVALID_TARGET', `Invalid file URL "${trimmed}".`);
    }
  } else {
    resolvedPath = path.resolve(options.cwd ?? process.cwd(), trimmed);
  }

  if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
    throw new MetroConnectorError(
      'ERR_BUNDLE_FILE_NOT_FOUND',
      `Local bundle file not found: "${resolvedPath}".`
    );
  }

  const header = readHeaderBytes(resolvedPath, HERMES_BYTECODE_MAGIC.byteLength);
  assertNotHermesBytecode(header, resolvedPath);

  return {
    kind: 'local-file',
    input: trimmed,
    filePath: resolvedPath,
    sourcemapPath: findSiblingSourceMap(resolvedPath),
  };
}

// ============================================================================
// 3. Bundle Fetching, Asset Resolution & Config Prelude Injection
// ============================================================================

export interface ResolvedMetroAsset {
  httpServerLocation: string;
  name: string;
  type: string;
  scales: number[];
  url: string;
  hash?: string;
}

export interface FetchMetroBundleOptions {
  platform?: 'ios' | 'android';
  dev?: boolean;
  minify?: boolean;
  entryPath?: string;
  projectRoot?: string;
  config?: OpenPeachConfig;
  fetchSourceMap?: boolean;
  timeoutMs?: number;
}

export interface FetchedMetroBundle {
  target: ParsedMetroTarget;
  platform: 'ios' | 'android';
  dev: boolean;
  bundleUrl: string | null;
  serverUrl: string | null;
  code: string;
  wrappedCode: string;
  prelude: string;
  sourceMap: string | null;
  sourceMapUrl: string | null;
  assets: ResolvedMetroAsset[];
  bytes: number;
  configApplied: {
    moduleOverrides: number;
    packageStubs: number;
    envKeys: number;
    networkRemaps: number;
  };
}

function isPathInsideRoot(candidate: string, rootDir: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidate);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

function resolveRealPathWithMissing(absPath: string, depth = 0): string {
  if (depth > 40) {
    throw new MetroConnectorError(
      'ERR_INVALID_TARGET',
      `Too many symlink levels while resolving "${absPath}".`
    );
  }
  const normalized = path.resolve(absPath);
  const trailing: string[] = [];
  let current = normalized;
  while (true) {
    if (fs.existsSync(current)) {
      const realAncestor = fs.realpathSync(current);
      return trailing.length > 0 ? path.join(realAncestor, ...trailing) : realAncestor;
    }
    try {
      const st = fs.lstatSync(current);
      if (st.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(current);
        const resolvedTarget = path.resolve(path.dirname(current), linkTarget);
        const next =
          trailing.length > 0 ? path.join(resolvedTarget, ...trailing) : resolvedTarget;
        return resolveRealPathWithMissing(next, depth + 1);
      }
    } catch {
      // Path segment does not exist yet
    }
    const parent = path.dirname(current);
    if (parent === current) return normalized;
    trailing.unshift(path.basename(current));
    current = parent;
  }
}

function isConfinedWithinAnyRoot(candidatePath: string, roots: readonly string[]): boolean {
  try {
    const realCandidate = resolveRealPathWithMissing(candidatePath);
    for (const root of roots) {
      const realRoot = resolveRealPathWithMissing(root);
      if (isPathInsideRoot(realCandidate, realRoot)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function extractInlineSourceMappingUrl(code: string): string | null {
  const match = /(?:^|\r?\n)[ \t]*\/\/[#@][ \t]*sourceMappingURL=([^\s'"]+)\s*$/.exec(code);
  return match?.[1] ?? null;
}

function hasUnsafeAssetSegment(segment: string): boolean {
  if (!segment || segment.includes('\0') || segment === '.' || segment === '..') return true;
  if (segment.includes('/') || segment.includes('\\') || segment.includes('..')) return true;
  if (path.isAbsolute(segment) || /^[A-Za-z]:/.test(segment)) return true;
  return false;
}

/**
 * Extracts Metro `registerAsset({...})` descriptors from JS bundle source and
 * resolves their full HTTP(S) URLs (or realpath-confined local file paths).
 */
export function resolveMetroBundleAssets(
  code: string,
  options: { serverUrl?: string | null; projectRoot?: string; platform?: 'ios' | 'android' }
): ResolvedMetroAsset[] {
  const assets: ResolvedMetroAsset[] = [];
  const seen = new Set<string>();
  const registerAssetRe = /registerAsset\s*\(\s*(\{[\s\S]*?\})\s*\)/g;
  let match: RegExpExecArray | null;

  while ((match = registerAssetRe.exec(code)) !== null) {
    const objBody = match[1]!;
    const locMatch = /["']?httpServerLocation["']?\s*:\s*["']([^"']+)["']/.exec(objBody);
    const nameMatch = /["']?name["']?\s*:\s*["']([^"']+)["']/.exec(objBody);
    const typeMatch = /["']?type["']?\s*:\s*["']([^"']+)["']/.exec(objBody);
    if (!locMatch || !nameMatch || !typeMatch) continue;

    const httpServerLocation = locMatch[1]!;
    const name = nameMatch[1]!;
    const type = typeMatch[1]!;

    // Reject path traversal / absolute escapes in name, type, or httpServerLocation
    if (hasUnsafeAssetSegment(name) || hasUnsafeAssetSegment(type)) {
      continue;
    }
    if (
      httpServerLocation.includes('\0') ||
      httpServerLocation.includes('\\') ||
      /^[A-Za-z]:/.test(httpServerLocation)
    ) {
      continue;
    }
    const locSegments = httpServerLocation.split('/').filter((seg) => seg.length > 0);
    if (locSegments.some((seg) => seg === '..' || seg === '.')) {
      continue;
    }

    const hashMatch = /["']?hash["']?\s*:\s*["']([^"']+)["']/.exec(objBody);
    const scalesMatch = /["']?scales["']?\s*:\s*\[([^\]]*)\]/.exec(objBody);
    const scales = scalesMatch
      ? scalesMatch[1]!
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n) && n > 0)
      : [1];

    const normalizedLoc = `/${locSegments.join('/')}`;
    const platform = options.platform ?? 'ios';
    let url: string;
    if (options.serverUrl) {
      const qs = new URLSearchParams({ platform });
      if (hashMatch?.[1]) qs.set('hash', hashMatch[1]);
      url = `${options.serverUrl.replace(/\/$/, '')}${normalizedLoc}/${name}.${type}?${qs.toString()}`;
    } else if (options.projectRoot) {
      const relSegments = locSegments[0] === 'assets' ? locSegments.slice(1) : locSegments;
      const candidatePath = path.resolve(options.projectRoot, ...relSegments, `${name}.${type}`);
      if (!isConfinedWithinAnyRoot(candidatePath, [options.projectRoot])) {
        continue;
      }
      url = candidatePath;
    } else {
      url = `${normalizedLoc}/${name}.${type}`;
    }

    const dedupeKey = `${normalizedLoc}/${name}.${type}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    assets.push({
      httpServerLocation,
      name,
      type,
      scales: scales.length > 0 ? scales : [1],
      url,
      ...(hashMatch?.[1] ? { hash: hashMatch[1] } : {}),
    });
  }

  return assets;
}

/**
 * Generates an executable JavaScript prelude that wires `openpeach.config.*`
 * `env`, `network.remap`, `modules` overrides, and `packages` stubs into the
 * bundle runtime before Metro modules execute.
 */
export function buildOpenPeachConfigPrelude(
  config: OpenPeachConfig | undefined | null,
  meta: { platform: 'ios' | 'android'; serverUrl?: string | null }
): string {
  const env = config?.env ?? {};
  const remap = config?.network?.remap ?? {};
  const rawModules = config?.modules ?? {};
  const packages = config?.packages ?? {};

  const modules: Record<string, unknown> = {};
  const inlineFunctionKeys: Record<string, string[]> = {};
  const warnings: string[] = [];

  for (const [modKey, entry] of Object.entries(rawModules)) {
    if (entry && typeof entry === 'object' && 'inline' in entry && entry.inline) {
      const cleanInline: Record<string, unknown> = {};
      const fnKeys: string[] = [];
      for (const [prop, val] of Object.entries(entry.inline)) {
        if (typeof val === 'function') {
          fnKeys.push(prop);
          warnings.push(
            `Module override "${modKey}".inline.${prop} is a function and cannot be JSON-serialized into the bundle prelude; substituted with a callable noop stub.`
          );
        } else if (val !== undefined) {
          cleanInline[prop] = val;
        }
      }
      modules[modKey] = { inline: cleanInline };
      if (fnKeys.length > 0) {
        inlineFunctionKeys[modKey] = fnKeys;
      }
    } else {
      modules[modKey] = entry;
    }
  }

  const serialized = JSON.stringify({
    platform: meta.platform,
    serverUrl: meta.serverUrl ?? null,
    env,
    remap,
    modules,
    inlineFunctionKeys,
    warnings,
    packages,
  });

  return `/* OpenPeach Config Prelude */
(function(g) {
  var cfg = ${serialized};
  g.__OPENPEACH_CONFIG__ = cfg;
  g.__OPENPEACH_CONFIG_WARNINGS__ = cfg.warnings || [];
  if (cfg.warnings && cfg.warnings.length > 0 && typeof console !== 'undefined' && typeof console.warn === 'function') {
    for (var wi = 0; wi < cfg.warnings.length; wi++) {
      console.warn('[OpenPeach]', cfg.warnings[wi]);
    }
  }

  // 1. Inject configured process.env variables
  if (cfg.env && Object.keys(cfg.env).length > 0) {
    if (!g.process || typeof g.process !== 'object') g.process = {};
    if (!g.process.env || typeof g.process.env !== 'object') g.process.env = {};
    for (var envKey in cfg.env) {
      if (Object.prototype.hasOwnProperty.call(cfg.env, envKey)) {
        g.process.env[envKey] = cfg.env[envKey];
      }
    }
  }

  // 2. Network host/port remap helper & idempotent fetch wrapper
  g.__OPENPEACH_NETWORK_REMAP__ = cfg.remap || {};
  g.__openpeachApplyNetworkRemap = function(rawUrl) {
    if (typeof rawUrl !== 'string' || !cfg.remap) return rawUrl;
    var entries = Object.entries(cfg.remap).sort(function(a, b) { return b[0].length - a[0].length; });
    if (entries.length === 0) return rawUrl;
    var parsed;
    try { parsed = new URL(rawUrl); } catch (_) { return rawUrl; }
    var defPort = (parsed.protocol === 'https:' || parsed.protocol === 'wss:') ? '443' : (parsed.protocol === 'http:' || parsed.protocol === 'ws:' ? '80' : '');
    var effPort = parsed.port || defPort;
    for (var i = 0; i < entries.length; i++) {
      var from = entries[i][0].trim().toLowerCase();
      var to = entries[i][1].trim();
      var fromMatch = /^(\\[[^\\]]+\\]|[^:]+)(?::(\\d+))?$/.exec(from);
      if (!fromMatch) continue;
      var fromHost = fromMatch[1];
      var fromPort = fromMatch[2];
      var hasPort = fromPort !== undefined;
      var hit = hasPort
        ? (parsed.hostname.toLowerCase() === fromHost && (parsed.port === fromPort || effPort === fromPort))
        : (parsed.hostname.toLowerCase() === fromHost);
      if (!hit) continue;
      if (/^[a-z][a-z0-9+.-]*:\\/\\//i.test(to)) {
        var t;
        try { t = new URL(to); } catch (_) { return rawUrl; }
        parsed.protocol = t.protocol;
        parsed.hostname = t.hostname;
        parsed.port = t.port;
        return parsed.toString();
      }
      var m = /^(\\[[^\\]]+\\]|[^/:]+)(?::(\\d+))?$/.exec(to);
      if (!m) return rawUrl;
      parsed.hostname = m[1];
      if (m[2] !== undefined) parsed.port = m[2];
      else if (hasPort) parsed.port = '';
      return parsed.toString();
    }
    return rawUrl;
  };
  if (typeof g.fetch === 'function' && Object.keys(cfg.remap || {}).length > 0 && !g.fetch.__openpeachRemapWrapped) {
    var origFetch = g.fetch;
    var wrappedFetch = function(input, init) {
      if (typeof input === 'string') {
        return origFetch.call(this, g.__openpeachApplyNetworkRemap(input), init);
      }
      if (typeof URL === 'function' && input instanceof URL) {
        var remappedHref = g.__openpeachApplyNetworkRemap(input.href);
        if (remappedHref !== input.href) {
          try {
            return origFetch.call(this, new URL(remappedHref), init);
          } catch (_) {
            return origFetch.call(this, remappedHref, init);
          }
        }
        return origFetch.call(this, input, init);
      }
      if (input && typeof input === 'object' && typeof input.url === 'string') {
        var remapped = g.__openpeachApplyNetworkRemap(input.url);
        if (remapped !== input.url && typeof Request === 'function') {
          return origFetch.call(this, new Request(remapped, input), init);
        }
      }
      return origFetch.call(this, input, init);
    };
    wrappedFetch.__openpeachRemapWrapped = true;
    g.fetch = wrappedFetch;
  }

  // 3. Module override table & noop proxy helper (longest-normalized-key-first fragment matching)
  function createNoopProxy() {
    var fn = function() { return undefined; };
    var proxy = new Proxy(fn, {
      get: function(_t, prop) {
        if (prop === '__esModule') return true;
        if (prop === 'default') return proxy;
        if (prop === 'then' || typeof prop === 'symbol') return undefined;
        return proxy;
      }
    });
    return proxy;
  }
  g.__OPENPEACH_MODULE_OVERRIDES__ = cfg.modules || {};
  g.__openpeachResolveModuleOverride = function(modulePath) {
    var norm = String(modulePath).replace(/\\\\/g, '/').replace(/^\\.\\//, '');
    var entries = Object.keys(cfg.modules || {}).map(function(rawKey) {
      return { rawKey: rawKey, normKey: rawKey.replace(/\\\\/g, '/').replace(/^\\.\\//, '') };
    }).sort(function(a, b) {
      if (b.normKey.length !== a.normKey.length) return b.normKey.length - a.normKey.length;
      return a.normKey.localeCompare(b.normKey);
    });
    for (var i = 0; i < entries.length; i++) {
      var k = entries[i].normKey;
      if (!k) continue;
      var matched = norm === k;
      if (!matched) {
        var searchStart = 0;
        while (searchStart <= norm.length - k.length) {
          var idx = norm.indexOf(k, searchStart);
          if (idx === -1) break;
          var beforeOk = idx === 0 || norm[idx - 1] === '/';
          var endIdx = idx + k.length;
          var afterCh = norm[endIdx];
          var afterOk = endIdx === norm.length || afterCh === '/' || afterCh === '.';
          if (beforeOk && afterOk) {
            matched = true;
            break;
          }
          searchStart = idx + 1;
        }
      }
      if (!matched) continue;
      var rawKey = entries[i].rawKey;
      var entry = cfg.modules[rawKey];
      if (entry === 'noop') return { matched: true, exports: createNoopProxy() };
      if (entry === false) return { matched: true, exports: {} };
      if (entry && typeof entry === 'object' && entry.inline) {
        var fnKeys = (cfg.inlineFunctionKeys && cfg.inlineFunctionKeys[rawKey]) || [];
        if (fnKeys.length === 0) return { matched: true, exports: entry.inline };
        var exportsObj = Object.assign({}, entry.inline);
        for (var fi = 0; fi < fnKeys.length; fi++) {
          var fnStub = function() { return undefined; };
          fnStub.__openpeachInlineFunctionStub = true;
          exportsObj[fnKeys[fi]] = fnStub;
        }
        return { matched: true, exports: exportsObj };
      }
      if (entry && typeof entry === 'object' && entry.file) return { matched: true, file: entry.file, exports: createNoopProxy() };
    }
    return { matched: false };
  };

  // 4. Native package stubs table (modules & views)
  g.__OPENPEACH_PACKAGE_STUBS__ = cfg.packages || {};
  g.__openpeachResolvePackageStub = function(packageName, kind, nativeName) {
    var entry = (cfg.packages || {})[packageName];
    if (!entry) return null;
    if (entry === 'noop') return { stubKind: 'noop', value: createNoopProxy() };
    var bucket = kind === 'module' ? entry.modules : entry.views;
    if (bucket && (bucket[nativeName] !== undefined || bucket['*'] !== undefined)) {
      var target = bucket[nativeName] !== undefined ? bucket[nativeName] : bucket['*'];
      if (target === 'noop') return { stubKind: 'noop', value: createNoopProxy() };
      return { stubKind: 'file', file: target };
    }
    if (entry.source) return { stubKind: 'source', source: entry.source };
    return null;
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
`;
}

/**
 * Fetches a JavaScript bundle (and optional sourcemap) from a Metro/Expo/One server,
 * bundle URL, or local `.jsbundle` file, validates against Hermes binary bytecode,
 * resolves asset URLs, and wraps it with `openpeach.config.*` preludes.
 */
export async function fetchMetroBundle(
  target: string | ParsedMetroTarget,
  opts: FetchMetroBundleOptions = {}
): Promise<FetchedMetroBundle> {
  const parsed =
    typeof target === 'string'
      ? parseMetroTarget(target, { cwd: opts.projectRoot })
      : target;

  const platform: 'ios' | 'android' =
    opts.platform ?? (parsed.kind === 'bundle-url' && parsed.platform ? parsed.platform : 'ios');
  const dev: boolean =
    opts.dev ?? (parsed.kind === 'bundle-url' && parsed.dev !== undefined ? parsed.dev : true);
  const minify = opts.minify ?? false;
  const fetchSourceMap = opts.fetchSourceMap ?? true;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  // Merge project config with explicit opts.config (precedence: libraryManifests < stubPackages < app config < opts.config)
  let effectiveConfig: OpenPeachConfig = {};
  if (opts.projectRoot) {
    const loaded = await loadOpenPeachConfig(opts.projectRoot);
    const libPackages: Record<string, PackageStubEntry> = {};
    for (const [pkgName, manifest] of Object.entries(loaded.libraryManifests)) {
      libPackages[pkgName] = manifest.entry;
    }
    if (Object.keys(libPackages).length > 0) {
      effectiveConfig = mergeOpenPeachConfig(effectiveConfig, { packages: libPackages });
    }
    for (const [pkgName, stubList] of Object.entries(loaded.stubPackages)) {
      for (let i = stubList.length - 1; i >= 0; i--) {
        effectiveConfig = mergeOpenPeachConfig(effectiveConfig, {
          packages: { [pkgName]: stubList[i]!.entry },
        });
      }
    }
    effectiveConfig = mergeOpenPeachConfig(effectiveConfig, loaded.config);
  }
  if (opts.config) {
    effectiveConfig = mergeOpenPeachConfig(effectiveConfig, opts.config);
  }

  let code: string;
  let bytesLength: number;
  let bundleUrl: string | null = null;
  let serverUrl: string | null = null;
  let sourceMap: string | null = null;
  let sourceMapUrl: string | null = null;

  if (parsed.kind === 'local-file') {
    const rawBytes = new Uint8Array(fs.readFileSync(parsed.filePath));
    assertNotHermesBytecode(rawBytes, parsed.filePath);
    bytesLength = rawBytes.byteLength;
    code = new TextDecoder('utf-8').decode(rawBytes);

    if (fetchSourceMap) {
      const bundleDir = path.dirname(parsed.filePath);
      const allowedRoots = opts.projectRoot ? [bundleDir, opts.projectRoot] : [bundleDir];

      if (
        parsed.sourcemapPath &&
        isConfinedWithinAnyRoot(parsed.sourcemapPath, allowedRoots) &&
        fs.existsSync(parsed.sourcemapPath) &&
        fs.statSync(parsed.sourcemapPath).isFile()
      ) {
        sourceMap = fs.readFileSync(parsed.sourcemapPath, 'utf8');
        sourceMapUrl = parsed.sourcemapPath;
      } else {
        const inlineMap = extractInlineSourceMappingUrl(code);
        if (inlineMap) {
          if (inlineMap.startsWith('data:application/json;base64,')) {
            sourceMap = Buffer.from(
              inlineMap.slice('data:application/json;base64,'.length),
              'base64'
            ).toString('utf8');
            sourceMapUrl = inlineMap;
          } else if (/^[a-z][a-z0-9+.-]*:/i.test(inlineMap)) {
            // Reject http:/https:/file:/etc. remote or scheme-based sourcemap URLs for local bundles
            sourceMap = null;
            sourceMapUrl = null;
          } else if (!path.isAbsolute(inlineMap)) {
            const candidate = path.resolve(bundleDir, inlineMap);
            if (
              isConfinedWithinAnyRoot(candidate, allowedRoots) &&
              fs.existsSync(candidate) &&
              fs.statSync(candidate).isFile()
            ) {
              sourceMap = fs.readFileSync(candidate, 'utf8');
              sourceMapUrl = candidate;
            }
          }
        }
      }
    }
  } else {
    serverUrl = parsed.serverUrl;
    if (parsed.kind === 'bundle-url') {
      bundleUrl = parsed.bundleUrl;
      sourceMapUrl = parsed.sourcemapUrl;
    } else {
      const entry = (opts.entryPath ?? 'index')
        .replace(/^\/+/, '')
        .replace(/\.(?:[jt]sx?|bundle)$/, '');
      const qs = new URLSearchParams({
        platform,
        dev: String(dev),
        minify: String(minify),
      });
      bundleUrl = `${parsed.serverUrl.replace(/\/$/, '')}/${entry}.bundle?${qs.toString()}`;
      sourceMapUrl = `${parsed.serverUrl.replace(/\/$/, '')}/${entry}.map?${qs.toString()}`;
    }

    const res = await fetchWithTimeout(bundleUrl, { method: 'GET' }, timeoutMs);
    if (!res) {
      throw new MetroConnectorError(
        'ERR_FETCH_FAILED',
        `Failed to connect to Metro server at "${bundleUrl}".`
      );
    }
    if (!res.ok) {
      const errBody = (await res.text().catch(() => '')).slice(0, 400);
      throw new MetroConnectorError(
        'ERR_FETCH_FAILED',
        `Metro bundle request failed (${res.status} ${res.statusText}) for "${bundleUrl}"${errBody ? `: ${errBody}` : ''}`
      );
    }

    const rawBytes = new Uint8Array(await res.arrayBuffer());
    assertNotHermesBytecode(rawBytes, bundleUrl);
    bytesLength = rawBytes.byteLength;
    code = new TextDecoder('utf-8').decode(rawBytes);

    if (fetchSourceMap) {
      const inlineMap = extractInlineSourceMappingUrl(code);
      if (inlineMap && inlineMap.startsWith('data:application/json;base64,')) {
        sourceMap = Buffer.from(
          inlineMap.slice('data:application/json;base64,'.length),
          'base64'
        ).toString('utf8');
        sourceMapUrl = inlineMap;
      } else {
        let resolvedMapUrl: string | null = null;
        const rawCandidate = inlineMap ?? sourceMapUrl;
        if (rawCandidate) {
          try {
            const parsedBundle = new URL(bundleUrl);
            const candidateUrl = new URL(rawCandidate, bundleUrl);
            if (
              (candidateUrl.protocol === 'http:' || candidateUrl.protocol === 'https:') &&
              candidateUrl.origin === parsedBundle.origin
            ) {
              resolvedMapUrl = candidateUrl.toString();
            }
          } catch {
            resolvedMapUrl = null;
          }
        }
        if (resolvedMapUrl) {
          const mapRes = await fetchWithTimeout(resolvedMapUrl, { method: 'GET' }, timeoutMs);
          if (mapRes && mapRes.ok) {
            sourceMap = await mapRes.text();
            sourceMapUrl = resolvedMapUrl;
          } else {
            sourceMapUrl = null;
          }
        } else {
          sourceMapUrl = null;
        }
      }
    } else {
      sourceMapUrl = null;
    }
  }

  const assets = resolveMetroBundleAssets(code, {
    serverUrl,
    projectRoot: opts.projectRoot,
    platform,
  });

  const prelude = buildOpenPeachConfigPrelude(effectiveConfig, {
    platform,
    serverUrl,
  });
  const wrappedCode = `${prelude}\n${code}`;

  return {
    target: parsed,
    platform,
    dev,
    bundleUrl,
    serverUrl,
    code,
    wrappedCode,
    prelude,
    sourceMap,
    sourceMapUrl,
    assets,
    bytes: bytesLength,
    configApplied: {
      moduleOverrides: Object.keys(effectiveConfig.modules ?? {}).length,
      packageStubs: Object.keys(effectiveConfig.packages ?? {}).length,
      envKeys: Object.keys(effectiveConfig.env ?? {}).length,
      networkRemaps: Object.keys(effectiveConfig.network?.remap ?? {}).length,
    },
  };
}

// ============================================================================
// 4. Metro HMR (`/hot`) WebSocket Client
// ============================================================================

export interface MetroHmrModuleDelta {
  module: [number, string];
  sourceURL?: string;
  sourceMappingURL?: string;
}

export interface MetroHmrUpdateEvent {
  type: 'update';
  revisionId: string;
  isInitialUpdate: boolean;
  added: MetroHmrModuleDelta[];
  modified: MetroHmrModuleDelta[];
  deleted: number[];
  raw: Record<string, unknown>;
}

export interface MetroHmrReloadEvent {
  reason: string;
  raw: Record<string, unknown>;
}

export interface MetroHmrHandlers {
  onUpdate?: (event: MetroHmrUpdateEvent) => void;
  onReload?: (event: MetroHmrReloadEvent) => void;
  onError?: (error: Error, rawMessage?: unknown) => void;
  onOpen?: () => void;
  onClose?: (event: { code: number; reason: string; wasClean: boolean }) => void;
}

export interface MetroHmrOptions {
  entryPoints?: readonly string[];
  WebSocketImpl?: typeof WebSocket;
}

export interface MetroHmrConnection {
  readonly wsUrl: string;
  readonly readyState: number;
  registerEntryPoints: (entryPoints: readonly string[]) => void;
  send: (payload: Record<string, unknown>) => void;
  close: (code?: number, reason?: string) => void;
  readonly closed: Promise<void>;
}

export function buildMetroHmrWebSocketUrl(serverUrl: string): string {
  const trimmed = serverUrl.trim();
  if (/^:?(\d{1,5})$/.test(trimmed)) {
    const port = trimmed.replace(/^:/, '');
    return `ws://127.0.0.1:${port}/hot`;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new MetroConnectorError(
      'ERR_INVALID_TARGET',
      `Invalid Metro HMR server URL "${serverUrl}".`
    );
  }
  if (parsed.protocol === 'http:') parsed.protocol = 'ws:';
  else if (parsed.protocol === 'https:') parsed.protocol = 'wss:';
  else if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new MetroConnectorError(
      'ERR_INVALID_TARGET',
      `Unsupported Metro HMR protocol "${parsed.protocol}".`
    );
  }

  if (!parsed.pathname || parsed.pathname === '/') {
    parsed.pathname = '/hot';
  }
  return parsed.toString();
}

/**
 * Connects to Metro's `/hot` WebSocket endpoint and emits Fast Refresh (`onUpdate`),
 * full reload (`onReload`), and protocol/transport errors (`onError`) with clean close/cleanup.
 */
export function connectMetroHmr(
  serverUrl: string,
  handlers: MetroHmrHandlers = {},
  options: MetroHmrOptions = {}
): MetroHmrConnection {
  const wsUrl = buildMetroHmrWebSocketUrl(serverUrl);
  const WS = options.WebSocketImpl ?? globalThis.WebSocket;
  const socket = new WS(wsUrl);

  let isDisposed = false;
  let lastIsInitialUpdate = false;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const safeSend = (payload: Record<string, unknown>): void => {
    if (isDisposed || socket.readyState !== WS.OPEN) return;
    socket.send(JSON.stringify(payload));
  };

  const handleOpen = (): void => {
    if (isDisposed) return;
    if (options.entryPoints && options.entryPoints.length > 0) {
      safeSend({
        type: 'register-entrypoints',
        entryPoints: [...options.entryPoints],
      });
    }
    handlers.onOpen?.();
  };

  const handleMessage = (event: MessageEvent): void => {
    if (isDisposed) return;
    const rawData =
      typeof event.data === 'string'
        ? event.data
        : event.data instanceof ArrayBuffer
          ? new TextDecoder().decode(new Uint8Array(event.data))
          : ArrayBuffer.isView(event.data)
            ? new TextDecoder().decode(
                new Uint8Array(
                  event.data.buffer,
                  event.data.byteOffset,
                  event.data.byteLength
                )
              )
            : String(event.data ?? '');

    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawData);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        handlers.onError?.(
          new MetroConnectorError('ERR_HMR_PROTOCOL', 'Metro HMR payload must be a JSON object.'),
          parsed
        );
        return;
      }
      msg = parsed as Record<string, unknown>;
    } catch (err) {
      handlers.onError?.(
        new MetroConnectorError(
          'ERR_HMR_PROTOCOL',
          `Malformed Metro HMR JSON message: ${err instanceof Error ? err.message : String(err)}`
        ),
        rawData
      );
      return;
    }

    const msgType = typeof msg.type === 'string' ? msg.type : '';
    const body =
      msg.body && typeof msg.body === 'object' && !Array.isArray(msg.body)
        ? (msg.body as Record<string, unknown>)
        : msg;

    switch (msgType) {
      case 'update-start': {
        lastIsInitialUpdate = Boolean(body.isInitialUpdate);
        break;
      }
      case 'update': {
        const added = Array.isArray(body.added) ? (body.added as MetroHmrModuleDelta[]) : [];
        const modified = Array.isArray(body.modified)
          ? (body.modified as MetroHmrModuleDelta[])
          : [];
        const deleted = Array.isArray(body.deleted) ? (body.deleted as number[]) : [];
        const isInitialUpdate =
          body.isInitialUpdate !== undefined
            ? Boolean(body.isInitialUpdate)
            : lastIsInitialUpdate;
        const revisionId =
          typeof body.revisionId === 'string' ? body.revisionId : `rev-${Date.now()}`;

        handlers.onUpdate?.({
          type: 'update',
          revisionId,
          isInitialUpdate,
          added,
          modified,
          deleted,
          raw: msg,
        });
        break;
      }
      case 'update-done':
      case 'bundle-registered':
        break;
      case 'reload':
      case 'full-reload': {
        handlers.onReload?.({
          reason: typeof body.reason === 'string' ? body.reason : msgType,
          raw: msg,
        });
        break;
      }
      case 'command': {
        if (body.command === 'reload') {
          handlers.onReload?.({
            reason: 'command:reload',
            raw: msg,
          });
        }
        break;
      }
      case 'error': {
        const errMessage =
          typeof body.message === 'string'
            ? body.message
            : typeof msg.message === 'string'
              ? msg.message
              : 'Unknown Metro HMR error';
        handlers.onError?.(new MetroConnectorError('ERR_HMR_PROTOCOL', errMessage), msg);
        break;
      }
      default:
        break;
    }
  };

  const handleError = (event: Event): void => {
    if (isDisposed) return;
    const message =
      'message' in event && typeof (event as { message?: unknown }).message === 'string'
        ? (event as { message: string }).message
        : `Metro HMR WebSocket error (${wsUrl})`;
    handlers.onError?.(new MetroConnectorError('ERR_HMR_PROTOCOL', message), event);
  };

  const cleanupListeners = (): void => {
    socket.removeEventListener('open', handleOpen);
    socket.removeEventListener('message', handleMessage);
    socket.removeEventListener('error', handleError);
    socket.removeEventListener('close', handleClose);
  };

  const handleClose = (event: CloseEvent): void => {
    cleanupListeners();
    if (!isDisposed) {
      isDisposed = true;
      handlers.onClose?.({
        code: event.code ?? 1000,
        reason: event.reason ?? '',
        wasClean: Boolean(event.wasClean),
      });
    }
    resolveClosed();
  };

  socket.addEventListener('open', handleOpen);
  socket.addEventListener('message', handleMessage);
  socket.addEventListener('error', handleError);
  socket.addEventListener('close', handleClose);

  return {
    wsUrl,
    get readyState(): number {
      return socket.readyState;
    },
    registerEntryPoints(entryPoints: readonly string[]): void {
      safeSend({
        type: 'register-entrypoints',
        entryPoints: [...entryPoints],
      });
    },
    send(payload: Record<string, unknown>): void {
      safeSend(payload);
    },
    close(code = 1000, reason = 'client closed'): void {
      if (isDisposed) return;
      isDisposed = true;
      cleanupListeners();
      if (socket.readyState === WS.OPEN || socket.readyState === WS.CONNECTING) {
        try {
          socket.close(code, reason);
        } catch {
          // Ignore close race on already-closing sockets
        }
      }
      resolveClosed();
    },
    closed,
  };
}
