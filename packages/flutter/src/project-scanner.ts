import fs from 'node:fs';
import path from 'node:path';

export interface FlutterProjectDetection {
  kind: 'flutter';
  projectDir: string;
  appDir: string;
  pubspecPath: string;
  appName: string;
  buildWebDirAbs: string;
  hasBuiltWebDir: boolean;
  isWorkspaceRoot: boolean;
  workspaceRootDir?: string;
  workspaceApps: string[];
}

function parsePubspecName(content: string, fallback: string): string {
  const match = /^\s*name\s*:\s*['"]?([A-Za-z0-9_.-]+)['"]?/m.exec(content);
  return match?.[1]?.trim() || fallback;
}

function isFlutterAppPubspec(content: string): boolean {
  return /^\s*sdk\s*:\s*flutter\b/m.test(content);
}

function parseWorkspaceMembers(content: string): string[] {
  const lines = content.split(/\r?\n/);
  const members: string[] = [];
  let inWorkspace = false;
  for (const line of lines) {
    if (/^\s*workspace\s*:\s*$/.test(line)) {
      inWorkspace = true;
      continue;
    }
    if (inWorkspace) {
      if (/^\S/.test(line) && !line.trim().startsWith('#')) {
        break;
      }
      const item = /^\s*-\s*['"]?([^'"#\s]+)['"]?/.exec(line);
      if (item?.[1]) {
        members.push(item[1].trim());
      }
    }
  }
  return members;
}

function findEnclosingPubWorkspaceRoot(appDir: string, appPubspecRaw: string): string | undefined {
  if (!/^\s*resolution\s*:\s*['"]?workspace['"]?/m.test(appPubspecRaw)) {
    return undefined;
  }
  const resolvedApp = path.resolve(appDir);
  let cur = path.dirname(resolvedApp);
  for (let depth = 0; depth < 6; depth++) {
    const candidatePubspec = path.join(cur, 'pubspec.yaml');
    if (fs.existsSync(candidatePubspec) && fs.statSync(candidatePubspec).isFile()) {
      const parentRaw = fs.readFileSync(candidatePubspec, 'utf8');
      const members = parseWorkspaceMembers(parentRaw);
      if (members.some((rel) => path.resolve(cur, rel) === resolvedApp)) {
        return cur;
      }
    }
    const next = path.dirname(cur);
    if (next === cur) break;
    cur = next;
  }
  return undefined;
}

export function detectFlutterProject(projectDir: string): FlutterProjectDetection | null {
  const resolvedDir = path.resolve(projectDir);
  if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
    return null;
  }

  const rootPubspec = path.join(resolvedDir, 'pubspec.yaml');
  if (!fs.existsSync(rootPubspec) || !fs.statSync(rootPubspec).isFile()) {
    return null;
  }

  const raw = fs.readFileSync(rootPubspec, 'utf8');
  if (isFlutterAppPubspec(raw)) {
    const appName = parsePubspecName(raw, path.basename(resolvedDir));
    const buildWebDirAbs = path.join(resolvedDir, 'build', 'web');
    const workspaceRootDir = findEnclosingPubWorkspaceRoot(resolvedDir, raw);
    return {
      kind: 'flutter',
      projectDir: resolvedDir,
      appDir: resolvedDir,
      pubspecPath: rootPubspec,
      appName,
      buildWebDirAbs,
      hasBuiltWebDir: fs.existsSync(path.join(buildWebDirAbs, 'index.html')),
      isWorkspaceRoot: false,
      workspaceRootDir,
      workspaceApps: [],
    };
  }

  // Check Dart/Flutter monorepo workspace (e.g. Melos / pub workspace with apps/*)
  const members = parseWorkspaceMembers(raw);
  const candidateApps: Array<{ rel: string; dir: string; pubspec: string; name: string }> = [];
  for (const rel of members) {
    const memberDir = path.resolve(resolvedDir, rel);
    const memberPubspec = path.join(memberDir, 'pubspec.yaml');
    if (!fs.existsSync(memberPubspec)) continue;
    const memberRaw = fs.readFileSync(memberPubspec, 'utf8');
    if (!isFlutterAppPubspec(memberRaw)) continue;
    // Prefer runnable apps (those with web/ or lib/main.dart)
    const hasMain =
      fs.existsSync(path.join(memberDir, 'lib', 'main.dart')) ||
      fs.existsSync(path.join(memberDir, 'web', 'index.html'));
    if (!hasMain) continue;
    candidateApps.push({
      rel,
      dir: memberDir,
      pubspec: memberPubspec,
      name: parsePubspecName(memberRaw, path.basename(memberDir)),
    });
  }

  if (candidateApps.length === 0) {
    return null;
  }

  // Prefer member whose name matches the root directory name, otherwise the first app
  const rootBase = path.basename(resolvedDir).toLowerCase();
  const chosen =
    candidateApps.find((c) => path.basename(c.dir).toLowerCase() === rootBase) ??
    candidateApps.find((c) => c.name.toLowerCase() === rootBase) ??
    candidateApps[0];

  const buildWebDirAbs = path.join(chosen.dir, 'build', 'web');
  return {
    kind: 'flutter',
    projectDir: resolvedDir,
    appDir: chosen.dir,
    pubspecPath: chosen.pubspec,
    appName: chosen.name,
    buildWebDirAbs,
    hasBuiltWebDir: fs.existsSync(path.join(buildWebDirAbs, 'index.html')),
    isWorkspaceRoot: true,
    workspaceRootDir: resolvedDir,
    workspaceApps: candidateApps.map((c) => c.rel),
  };
}
