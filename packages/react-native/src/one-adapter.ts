/**
 * @openpeach/react-native — One (`one()`) Framework Adapter
 *
 * Automatically detects `one()` configuration inside `vite.config.{ts,mts,js,mjs,cjs}`,
 * connects to a running One dev server without requiring any custom Vite plugin,
 * and produces zero-server static bundle build plans.
 */

import fs from 'node:fs';
import path from 'node:path';

export interface OneProjectConfig {
  readonly detected: boolean;
  readonly projectDir: string;
  readonly configFile: string | null;
  readonly defaultRenderMode: 'spa' | 'ssg' | 'ssr';
  readonly appKey: string;
  readonly devPort: number;
  readonly appDir: string;
  readonly hasOneDependency: boolean;
}

export interface OneDevServerProbe {
  readonly reachable: boolean;
  readonly url: string;
  readonly bundleUrl: string;
  readonly status?: number;
  readonly error?: string;
}

export interface OneStaticBuildPlan {
  readonly projectDir: string;
  readonly command: string[];
  readonly outputDir: string;
  readonly entryHtml: string;
  readonly appKey: string;
}

const VITE_CONFIG_CANDIDATES = [
  'vite.config.ts',
  'vite.config.mts',
  'vite.config.js',
  'vite.config.mjs',
  'vite.config.cjs',
] as const;

export function detectOneConfig(projectDir: string): OneProjectConfig {
  const root = path.resolve(projectDir);
  let hasOneDependency = false;
  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      hasOneDependency = Boolean(pkg.dependencies?.one || pkg.devDependencies?.one);
    } catch {
      // ignore invalid package.json
    }
  }

  let configFile: string | null = null;
  let configSource = '';
  for (const candidate of VITE_CONFIG_CANDIDATES) {
    const full = path.join(root, candidate);
    if (fs.existsSync(full)) {
      const src = fs.readFileSync(full, 'utf8');
      if (/\bone\s*\(/.test(src) || /from\s+['"]one\/vite['"]/.test(src)) {
        configFile = candidate;
        configSource = src;
        break;
      }
    }
  }

  const detected = Boolean(configFile || hasOneDependency);
  const renderModeMatch = /defaultRenderMode\s*:\s*['"](spa|ssg|ssr)['"]/.exec(configSource);
  const appKeyMatch = /\bkey\s*:\s*['"]([^'"]+)['"]/.exec(configSource);
  const portMatch = /\bport\s*:\s*(\d{2,5})/.exec(configSource);

  const defaultRenderMode: 'spa' | 'ssg' | 'ssr' =
    renderModeMatch?.[1] === 'ssg' || renderModeMatch?.[1] === 'ssr'
      ? renderModeMatch[1]
      : 'spa';
  const appKey = appKeyMatch?.[1] ?? 'main';
  const devPort = portMatch ? Number(portMatch[1]) : 8081;
  const appDir = fs.existsSync(path.join(root, 'app')) ? 'app' : 'src';

  return {
    detected,
    projectDir: root,
    configFile,
    defaultRenderMode,
    appKey,
    devPort,
    appDir,
    hasOneDependency,
  };
}

export function resolveOneDevBundleUrl(
  baseUrl: string,
  opts: { platform?: 'ios' | 'android'; dev?: boolean } = {}
): string {
  const clean = baseUrl.replace(/\/+$/, '');
  const platform = opts.platform ?? 'ios';
  const dev = opts.dev !== false;
  return `${clean}/index.bundle?platform=${platform}&dev=${dev ? 'true' : 'false'}&minify=false`;
}

export async function probeOneDevServer(
  options: {
    host?: string;
    port?: number;
    platform?: 'ios' | 'android';
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  } = {}
): Promise<OneDevServerProbe> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 8081;
  const url = `http://${host}:${port}`;
  const bundleUrl = resolveOneDevBundleUrl(url, { platform: options.platform });
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 2500);
    try {
      const res = await fetchFn(`${url}/status`, { signal: controller.signal }).catch(() =>
        fetchFn(url, { signal: controller.signal })
      );
      return {
        reachable: res.ok || res.status < 500,
        url,
        bundleUrl,
        status: res.status,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      reachable: false,
      url,
      bundleUrl,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function buildOneStaticConfig(config: OneProjectConfig): OneStaticBuildPlan {
  const outputDir = path.join(config.projectDir, 'dist', 'client');
  return {
    projectDir: config.projectDir,
    command: ['bunx', 'one', 'build', '--platform', 'ios'],
    outputDir,
    entryHtml: path.join(outputDir, 'index.html'),
    appKey: config.appKey,
  };
}
