import fs from 'node:fs';
import path from 'node:path';

export interface CapacitorProjectDetection {
  kind: 'capacitor';
  projectDir: string;
  configDir: string;
  configPath: string;
  appId: string;
  appName: string;
  webDir: string;
  webDirAbs: string;
  hasBuiltWebDir: boolean;
  plugins: Record<string, Record<string, unknown>>;
}

const CONFIG_FILENAMES = [
  'capacitor.config.json',
  'capacitor.config.ts',
  'capacitor.config.js',
  'capacitor.config.mjs',
  'capacitor.config.cjs',
];

function findCapacitorConfig(projectDir: string): { configDir: string; configPath: string } | null {
  const searchDirs = [projectDir, path.join(projectDir, 'mobile')];
  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const filename of CONFIG_FILENAMES) {
      const candidate = path.join(dir, filename);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return { configDir: dir, configPath: candidate };
      }
    }
  }
  return null;
}

function extractTsStringField(source: string, field: string): string | null {
  const re = new RegExp(`\\b${field}\\s*:\\s*(?:'([^']*)'|"([^"]*)"|\`([^\`]*)\`)`);
  const match = re.exec(source);
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? null;
}

function parseCapacitorConfigFile(
  configPath: string,
  fallbackName: string
): {
  appId: string;
  appName: string;
  webDir: string;
  plugins: Record<string, Record<string, unknown>>;
} {
  const raw = fs.readFileSync(configPath, 'utf8');
  if (configPath.endsWith('.json')) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return {
        appId: typeof parsed.appId === 'string' && parsed.appId.trim() ? parsed.appId.trim() : `com.openpeach.${fallbackName}`,
        appName: typeof parsed.appName === 'string' && parsed.appName.trim() ? parsed.appName.trim() : fallbackName,
        webDir: typeof parsed.webDir === 'string' && parsed.webDir.trim() ? parsed.webDir.trim() : 'dist',
        plugins:
          parsed.plugins && typeof parsed.plugins === 'object' && !Array.isArray(parsed.plugins)
            ? (parsed.plugins as Record<string, Record<string, unknown>>)
            : {},
      };
    } catch {
      // Fall through to regex extraction
    }
  }

  const appId = extractTsStringField(raw, 'appId') || `com.openpeach.${fallbackName}`;
  const appName = extractTsStringField(raw, 'appName') || fallbackName;
  const webDir = extractTsStringField(raw, 'webDir') || 'dist';
  return { appId, appName, webDir, plugins: {} };
}

function hasCapacitorDependency(projectDir: string): boolean {
  const pkgPath = path.join(projectDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    return Boolean(deps['@capacitor/core'] || deps['@capacitor/cli']);
  } catch {
    return false;
  }
}

export function detectCapacitorProject(projectDir: string): CapacitorProjectDetection | null {
  const resolvedDir = path.resolve(projectDir);
  if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
    return null;
  }

  const found = findCapacitorConfig(resolvedDir);
  if (!found) {
    if (!hasCapacitorDependency(resolvedDir)) {
      return null;
    }
    const fallbackName = path.basename(resolvedDir);
    const webDirAbs = path.join(resolvedDir, 'dist');
    return {
      kind: 'capacitor',
      projectDir: resolvedDir,
      configDir: resolvedDir,
      configPath: path.join(resolvedDir, 'package.json'),
      appId: `com.openpeach.${fallbackName}`,
      appName: fallbackName,
      webDir: 'dist',
      webDirAbs,
      hasBuiltWebDir: fs.existsSync(path.join(webDirAbs, 'index.html')),
      plugins: {},
    };
  }

  const fallbackName = path.basename(resolvedDir);
  const parsed = parseCapacitorConfigFile(found.configPath, fallbackName);
  const webDirAbs = path.resolve(found.configDir, parsed.webDir);
  const hasBuiltWebDir = fs.existsSync(path.join(webDirAbs, 'index.html'));

  return {
    kind: 'capacitor',
    projectDir: resolvedDir,
    configDir: found.configDir,
    configPath: found.configPath,
    appId: parsed.appId,
    appName: parsed.appName,
    webDir: parsed.webDir,
    webDirAbs,
    hasBuiltWebDir,
    plugins: parsed.plugins,
  };
}
