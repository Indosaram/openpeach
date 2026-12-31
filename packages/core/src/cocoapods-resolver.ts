/**
 * @openpeach/core — Cross-Platform CocoaPods Resolver (`Podfile` + `Podfile.lock` + `.podspec`)
 *
 * Resolves CocoaPods dependencies on Linux, Windows, and macOS without requiring
 * Ruby, CocoaPods CLI, or Xcode:
 *   - `parsePodfile`: targets, platform, `use_frameworks!`, `pod` declarations (`:path`, `:subspecs`)
 *   - `parsePodfileLock`: pinned versions, transitive dependency graph, external sources, checksums
 *   - `parsePodspec`: Ruby `.podspec` and `.podspec.json` (`source_files`, `public_header_files`,
 *     `exclude_files`, `frameworks`, `libraries`, `pod_target_xcconfig`, subspecs)
 *   - `resolveCocoaPodsProject`: materializes Swift, ObjC, C/C++ source files, header search paths,
 *     preprocessor defines, and linked system frameworks.
 */

import fs from 'node:fs';
import path from 'node:path';

export interface PodfilePodDeclaration {
  name: string;
  requirement?: string;
  path?: string;
  podspec?: string;
  subspecs?: string[];
  configurations?: string[];
  target: string;
}

export interface ParsedPodfile {
  platform?: { name: string; version?: string };
  useFrameworks: boolean;
  useModularHeaders: boolean;
  targets: string[];
  pods: PodfilePodDeclaration[];
}

export interface PodfileLockPodEntry {
  name: string;
  version: string;
  dependencies: string[];
}

export interface ParsedPodfileLock {
  pods: PodfileLockPodEntry[];
  dependencies: string[];
  externalSources: Record<string, { path?: string; podspec?: string; git?: string }>;
  specChecksums: Record<string, string>;
  cocoapodsVersion?: string;
}

export interface ParsedPodspec {
  name: string;
  version?: string;
  sourceFiles: string[];
  publicHeaderFiles: string[];
  privateHeaderFiles?: string[];
  headerMappingsDir?: string;
  headerDir?: string;
  excludeFiles: string[];
  frameworks: string[];
  libraries: string[];
  headerSearchPaths: string[];
  preprocessorDefinitions: string[];
  swiftVersion?: string;
  defaultSubspecs?: string[];
  subspecs: Record<
    string,
    {
      sourceFiles: string[];
      publicHeaderFiles: string[];
      privateHeaderFiles?: string[];
      excludeFiles?: string[];
      frameworks: string[];
      libraries?: string[];
      headerSearchPaths?: string[];
      preprocessorDefinitions?: string[];
    }
  >;
}

export interface ResolveCocoaPodsOptions {
  /** Additional local directories to search for cached pod sources and `.podspec.json` files. */
  cacheDirs?: readonly string[];
  /** Environment variables (defaults to `process.env`) for `COCOAPODS_CACHE_DIR` / `HOME`. */
  env?: Record<string, string | undefined>;
}

export interface ResolvedCocoaPod {
  name: string;
  version?: string;
  rootDir: string;
  podspecPath: string | null;
  swiftSources: string[];
  objcSources: string[];
  cCppSources: string[];
  headerSearchPaths: string[];
  frameworks: string[];
  libraries: string[];
  defines: string[];
}

export interface ResolvedCocoaPodsProject {
  projectDir: string;
  hasPodfile: boolean;
  hasPodfileLock: boolean;
  podfile: ParsedPodfile | null;
  lockfile: ParsedPodfileLock | null;
  pods: ResolvedCocoaPod[];
  swiftSources: string[];
  objcSources: string[];
  cCppSources: string[];
  headerSearchPaths: string[];
  frameworks: string[];
  warnings: string[];
}

function stripRubyComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble) return line.slice(0, i);
  }
  return line;
}

function extractStringList(raw: string): string[] {
  const out: string[] = [];
  const re = /['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    out.push(m[1]!);
  }
  return out;
}

export function parsePodfile(text: string): ParsedPodfile {
  let platform: ParsedPodfile['platform'];
  let useFrameworks = false;
  let useModularHeaders = false;
  const targets: string[] = [];
  const pods: PodfilePodDeclaration[] = [];
  const targetStack: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripRubyComment(rawLine).trim();
    if (!line) continue;

    const platMatch = /^platform\s+:(\w+)(?:\s*,\s*['"]([^'"]+)['"])?/.exec(line);
    if (platMatch) {
      platform = { name: platMatch[1]!, version: platMatch[2] };
      continue;
    }
    if (/^use_frameworks!/.test(line)) {
      useFrameworks = true;
      continue;
    }
    if (/^use_modular_headers!/.test(line)) {
      useModularHeaders = true;
      continue;
    }
    const targetMatch = /^target\s+['"]([^'"]+)['"]\s+do\b/.exec(line);
    if (targetMatch) {
      targetStack.push(targetMatch[1]!);
      if (!targets.includes(targetMatch[1]!)) targets.push(targetMatch[1]!);
      continue;
    }
    if (line === 'end' && targetStack.length > 0) {
      targetStack.pop();
      continue;
    }

    const podMatch = /^pod\s+['"]([^'"]+)['"](.*)$/.exec(line);
    if (podMatch) {
      const name = podMatch[1]!;
      const rest = podMatch[2] ?? '';
      const reqMatch = /^\s*,\s*['"]([^'"]+)['"]/.exec(rest);
      const pathMatch = /:path\s*=>\s*['"]([^'"]+)['"]|path:\s*['"]([^'"]+)['"]/.exec(rest);
      const podspecMatch = /:podspec\s*=>\s*['"]([^'"]+)['"]|podspec:\s*['"]([^'"]+)['"]/.exec(rest);
      const subspecsMatch = /(?::subspecs\s*=>|subspecs:)\s*\[([^\]]*)\]/.exec(rest);
      const configsMatch = /(?::configurations\s*=>|configurations:)\s*\[([^\]]*)\]/.exec(rest);
      pods.push({
        name,
        requirement: reqMatch?.[1],
        path: pathMatch?.[1] ?? pathMatch?.[2],
        podspec: podspecMatch?.[1] ?? podspecMatch?.[2],
        subspecs: subspecsMatch ? extractStringList(subspecsMatch[1]!) : undefined,
        configurations: configsMatch ? extractStringList(configsMatch[1]!) : undefined,
        target: targetStack[targetStack.length - 1] ?? 'default',
      });
    }
  }

  return {
    platform,
    useFrameworks,
    useModularHeaders,
    targets,
    pods,
  };
}

export function parsePodfileLock(text: string): ParsedPodfileLock {
  const pods: PodfileLockPodEntry[] = [];
  const dependencies: string[] = [];
  const externalSources: ParsedPodfileLock['externalSources'] = {};
  const specChecksums: Record<string, string> = {};
  let cocoapodsVersion: string | undefined;

  let section = '';
  let currentPod: PodfileLockPodEntry | null = null;
  let currentExternalName: string | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (!rawLine.startsWith(' ')) {
      currentPod = null;
      currentExternalName = null;
      const topMatch = /^([A-Z _]+):\s*(.*)$/.exec(trimmed);
      if (topMatch) {
        section = topMatch[1]!.trim();
        if (section === 'COCOAPODS' && topMatch[2]) {
          cocoapodsVersion = topMatch[2].trim();
        }
      }
      continue;
    }

    const indent = rawLine.length - rawLine.trimStart().length;

    if (section === 'PODS') {
      if (indent === 2 && trimmed.startsWith('- ')) {
        const specText = trimmed.slice(2).replace(/:$/, '').trim();
        const m = /^([^\s(]+)\s*\(([^)]+)\)$/.exec(specText);
        currentPod = {
          name: m ? m[1]! : specText,
          version: m ? m[2]! : '0.0.0',
          dependencies: [],
        };
        pods.push(currentPod);
      } else if (indent >= 4 && trimmed.startsWith('- ') && currentPod) {
        const depSpec = trimmed.slice(2).trim();
        const depName = depSpec.split(/\s+/)[0]!;
        if (depName) currentPod.dependencies.push(depName);
      }
    } else if (section === 'DEPENDENCIES') {
      if (trimmed.startsWith('- ')) {
        const rawDep = trimmed.slice(2).trim().replace(/^["']|["']$/g, '');
        const depName = rawDep.split(/\s+/)[0]!;
        if (depName) dependencies.push(depName);
      }
    } else if (section === 'EXTERNAL SOURCES') {
      if (indent === 2 && trimmed.endsWith(':')) {
        currentExternalName = trimmed.slice(0, -1).replace(/^["']|["']$/g, '');
        externalSources[currentExternalName] = {};
      } else if (indent >= 4 && currentExternalName) {
        const kv = /^:?(path|podspec|git):\s*(.+)$/.exec(trimmed);
        if (kv) {
          const val = kv[2]!.trim().replace(/^["']|["']$/g, '');
          externalSources[currentExternalName]![kv[1] as 'path' | 'podspec' | 'git'] = val;
        }
      }
    } else if (section === 'SPEC CHECKSUMS') {
      const kv = /^([^:]+):\s*([a-fA-F0-9]+)$/.exec(trimmed);
      if (kv) {
        specChecksums[kv[1]!.trim().replace(/^["']|["']$/g, '')] = kv[2]!;
      }
    }
  }

  return {
    pods,
    dependencies,
    externalSources,
    specChecksums,
    cocoapodsVersion,
  };
}

function asStringArray(val: unknown): string[] {
  if (typeof val === 'string') return [val];
  if (Array.isArray(val)) return val.filter((v): v is string => typeof v === 'string');
  return [];
}

function splitXcconfigList(val: unknown): string[] {
  const items = asStringArray(val);
  const out: string[] = [];
  for (const item of items) {
    // Preserve quoted paths containing spaces (e.g. `"$(PODS_ROOT)/Headers/Public/My Pod"`).
    const tokenRe = /"([^"]+)"|'([^']+)'|(\S+)/g;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(item)) !== null) {
      const tok = m[1] ?? m[2] ?? m[3];
      if (tok && tok !== '$(inherited)') out.push(tok);
    }
  }
  return out;
}

function collectJsonPodspecSubspecs(
  rawSubspecs: unknown,
  prefix: string,
  out: ParsedPodspec['subspecs']
): void {
  if (!Array.isArray(rawSubspecs)) return;
  for (const sub of rawSubspecs) {
    if (!sub || typeof sub !== 'object' || typeof sub.name !== 'string') continue;
    const fullName = prefix ? `${prefix}/${sub.name}` : sub.name;
    const ios = (sub.ios && typeof sub.ios === 'object' ? sub.ios : {}) as Record<string, any>;
    const xcc = {
      ...((sub.pod_target_xcconfig ?? {}) as Record<string, unknown>),
      ...((sub.user_target_xcconfig ?? {}) as Record<string, unknown>),
      ...((ios.pod_target_xcconfig ?? {}) as Record<string, unknown>),
    };
    out[fullName] = {
      sourceFiles: [...asStringArray(sub.source_files), ...asStringArray(ios.source_files)],
      publicHeaderFiles: [
        ...asStringArray(sub.public_header_files),
        ...asStringArray(ios.public_header_files),
      ],
      privateHeaderFiles: [
        ...asStringArray(sub.private_header_files),
        ...asStringArray(ios.private_header_files),
      ],
      excludeFiles: [...asStringArray(sub.exclude_files), ...asStringArray(ios.exclude_files)],
      frameworks: [...asStringArray(sub.frameworks), ...asStringArray(ios.frameworks)],
      libraries: [...asStringArray(sub.libraries), ...asStringArray(ios.libraries)],
      headerSearchPaths: splitXcconfigList(xcc.HEADER_SEARCH_PATHS),
      preprocessorDefinitions: splitXcconfigList(xcc.GCC_PREPROCESSOR_DEFINITIONS),
    };
    if (Array.isArray(sub.subspecs)) {
      collectJsonPodspecSubspecs(sub.subspecs, fullName, out);
    }
  }
}

export function parsePodspec(text: string, filePath = 'Spec.podspec'): ParsedPodspec {
  if (filePath.endsWith('.json') || text.trim().startsWith('{')) {
    const obj = JSON.parse(text) as Record<string, any>;
    const ios = (obj.ios && typeof obj.ios === 'object' ? obj.ios : {}) as Record<string, any>;
    const xcconfig: Record<string, unknown> = {
      ...((obj.pod_target_xcconfig ?? {}) as Record<string, unknown>),
      ...((obj.user_target_xcconfig ?? {}) as Record<string, unknown>),
      ...((ios.pod_target_xcconfig ?? {}) as Record<string, unknown>),
      ...((ios.user_target_xcconfig ?? {}) as Record<string, unknown>),
    };
    const subspecs: ParsedPodspec['subspecs'] = {};
    collectJsonPodspecSubspecs(obj.subspecs, '', subspecs);
    const defaultSubspecs = asStringArray(obj.default_subspecs);
    const swiftVersions = asStringArray(obj.swift_versions);
    return {
      name: String(obj.name ?? path.basename(filePath, '.podspec.json')),
      version: typeof obj.version === 'string' ? obj.version : undefined,
      sourceFiles: [...asStringArray(obj.source_files), ...asStringArray(ios.source_files)],
      publicHeaderFiles: [
        ...asStringArray(obj.public_header_files),
        ...asStringArray(ios.public_header_files),
      ],
      privateHeaderFiles: [
        ...asStringArray(obj.private_header_files),
        ...asStringArray(ios.private_header_files),
      ],
      headerMappingsDir:
        typeof obj.header_mappings_dir === 'string'
          ? obj.header_mappings_dir
          : typeof ios.header_mappings_dir === 'string'
            ? ios.header_mappings_dir
            : undefined,
      headerDir:
        typeof obj.header_dir === 'string'
          ? obj.header_dir
          : typeof ios.header_dir === 'string'
            ? ios.header_dir
            : undefined,
      excludeFiles: [...asStringArray(obj.exclude_files), ...asStringArray(ios.exclude_files)],
      frameworks: [...asStringArray(obj.frameworks), ...asStringArray(ios.frameworks)],
      libraries: [...asStringArray(obj.libraries), ...asStringArray(ios.libraries)],
      headerSearchPaths: splitXcconfigList(xcconfig.HEADER_SEARCH_PATHS),
      preprocessorDefinitions: splitXcconfigList(xcconfig.GCC_PREPROCESSOR_DEFINITIONS),
      swiftVersion:
        typeof obj.swift_version === 'string'
          ? obj.swift_version
          : swiftVersions[swiftVersions.length - 1],
      ...(defaultSubspecs.length > 0 ? { defaultSubspecs } : {}),
      subspecs,
    };
  }

  // Ruby `.podspec` parser
  let name = path.basename(filePath, '.podspec');
  let version: string | undefined;
  const sourceFiles: string[] = [];
  const publicHeaderFiles: string[] = [];
  const privateHeaderFiles: string[] = [];
  let headerMappingsDir: string | undefined;
  let headerDir: string | undefined;
  const excludeFiles: string[] = [];
  const frameworks: string[] = [];
  const libraries: string[] = [];
  const headerSearchPaths: string[] = [];
  const preprocessorDefinitions: string[] = [];
  const defaultSubspecs: string[] = [];
  let swiftVersion: string | undefined;
  const subspecs: ParsedPodspec['subspecs'] = {};

  const subspecStack: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripRubyComment(rawLine).trim();
    if (!line) continue;

    const subMatch = /\.subspec\s+['"]([^'"]+)['"]\s+do\b/.exec(line);
    if (subMatch) {
      const fullName = subspecStack.length > 0 ? `${subspecStack[subspecStack.length - 1]}/${subMatch[1]!}` : subMatch[1]!;
      subspecStack.push(fullName);
      subspecs[fullName] = {
        sourceFiles: [],
        publicHeaderFiles: [],
        privateHeaderFiles: [],
        excludeFiles: [],
        frameworks: [],
        libraries: [],
        headerSearchPaths: [],
        preprocessorDefinitions: [],
      };
      continue;
    }
    if (line === 'end' && subspecStack.length > 0) {
      subspecStack.pop();
      continue;
    }

    const activeSubspec = subspecStack.length > 0 ? subspecStack[subspecStack.length - 1]! : null;

    const nameMatch = /\.name\s*=\s*['"]([^'"]+)['"]/.exec(line);
    if (nameMatch && !activeSubspec) name = nameMatch[1]!;

    const verMatch = /\.version\s*=\s*['"]([^'"]+)['"]/.exec(line);
    if (verMatch && !activeSubspec) version = verMatch[1]!;

    const swiftMatch = /\.swift_version\s*=\s*['"]([^'"]+)['"]/.exec(line);
    if (swiftMatch) swiftVersion = swiftMatch[1]!;

    const defSubMatch = /\.default_subspecs?\s*=\s*(.+)$/.exec(line);
    if (defSubMatch && !activeSubspec) defaultSubspecs.push(...extractStringList(defSubMatch[1]!));

    const srcMatch = /(?:\.ios)?\.source_files\s*=\s*(.+)$/.exec(line);
    if (srcMatch) {
      const list = extractStringList(srcMatch[1]!);
      if (activeSubspec) subspecs[activeSubspec]!.sourceFiles.push(...list);
      else sourceFiles.push(...list);
    }

    const hdrMatch = /(?:\.ios)?\.public_header_files\s*=\s*(.+)$/.exec(line);
    if (hdrMatch) {
      const list = extractStringList(hdrMatch[1]!);
      if (activeSubspec) subspecs[activeSubspec]!.publicHeaderFiles.push(...list);
      else publicHeaderFiles.push(...list);
    }

    const privHdrMatch = /(?:\.ios)?\.private_header_files\s*=\s*(.+)$/.exec(line);
    if (privHdrMatch) {
      const list = extractStringList(privHdrMatch[1]!);
      if (activeSubspec) subspecs[activeSubspec]!.privateHeaderFiles!.push(...list);
      else privateHeaderFiles.push(...list);
    }

    const hmdMatch = /(?:\.ios)?\.header_mappings_dir\s*=\s*['"]([^'"]+)['"]/.exec(line);
    if (hmdMatch && !activeSubspec) headerMappingsDir = hmdMatch[1]!;

    const hdMatch = /(?:\.ios)?\.header_dir\s*=\s*['"]([^'"]+)['"]/.exec(line);
    if (hdMatch && !activeSubspec) headerDir = hdMatch[1]!;

    const excMatch = /(?:\.ios)?\.exclude_files\s*=\s*(.+)$/.exec(line);
    if (excMatch) {
      const list = extractStringList(excMatch[1]!);
      if (activeSubspec) subspecs[activeSubspec]!.excludeFiles!.push(...list);
      else excludeFiles.push(...list);
    }

    const fwMatch = /(?:\.ios)?\.frameworks?\s*=\s*(.+)$/.exec(line);
    if (fwMatch) {
      const list = extractStringList(fwMatch[1]!);
      if (activeSubspec) subspecs[activeSubspec]!.frameworks.push(...list);
      else frameworks.push(...list);
    }

    const libMatch = /(?:\.ios)?\.librar(?:y|ies)\s*=\s*(.+)$/.exec(line);
    if (libMatch) {
      const list = extractStringList(libMatch[1]!);
      if (activeSubspec) subspecs[activeSubspec]!.libraries!.push(...list);
      else libraries.push(...list);
    }

    const hspMatch = /['"]HEADER_SEARCH_PATHS['"]\s*=>\s*['"]([^'"]+)['"]/.exec(line);
    if (hspMatch) {
      const list = splitXcconfigList(hspMatch[1]!);
      if (activeSubspec) subspecs[activeSubspec]!.headerSearchPaths!.push(...list);
      else headerSearchPaths.push(...list);
    }

    const defMatch = /['"]GCC_PREPROCESSOR_DEFINITIONS['"]\s*=>\s*['"]([^'"]+)['"]/.exec(line);
    if (defMatch) {
      const list = splitXcconfigList(defMatch[1]!);
      if (activeSubspec) subspecs[activeSubspec]!.preprocessorDefinitions!.push(...list);
      else preprocessorDefinitions.push(...list);
    }
  }

  return {
    name,
    version,
    sourceFiles,
    publicHeaderFiles,
    ...(privateHeaderFiles.length > 0 ? { privateHeaderFiles } : {}),
    ...(headerMappingsDir ? { headerMappingsDir } : {}),
    ...(headerDir ? { headerDir } : {}),
    excludeFiles,
    frameworks,
    libraries,
    headerSearchPaths,
    preprocessorDefinitions,
    swiftVersion,
    ...(defaultSubspecs.length > 0 ? { defaultSubspecs } : {}),
    subspecs,
  };
}

function expandPodGlob(rootDir: string, patterns: readonly string[], excludePatterns: readonly string[]): string[] {
  const matched = new Set<string>();
  const excluded = new Set<string>();
  for (const pat of excludePatterns) {
    try {
      for (const rel of new Bun.Glob(pat).scanSync({ cwd: rootDir })) {
        excluded.add(path.resolve(rootDir, rel));
      }
    } catch {
      // ignore invalid glob
    }
  }
  for (const pat of patterns) {
    try {
      for (const rel of new Bun.Glob(pat).scanSync({ cwd: rootDir })) {
        const abs = path.resolve(rootDir, rel);
        if (!excluded.has(abs)) matched.add(abs);
      }
    } catch {
      const direct = path.resolve(rootDir, pat);
      if (fs.existsSync(direct) && !excluded.has(direct)) matched.add(direct);
    }
  }
  return Array.from(matched).sort();
}

function discoverCachedPodDirs(
  name: string,
  version: string | undefined,
  cacheDirs: readonly string[]
): string[] {
  const out: string[] = [];
  for (const base of cacheDirs) {
    if (!base || !fs.existsSync(base)) continue;
    // Direct `<cache>/<PodName>` or `<cache>/<PodName>/<version>`
    const direct = path.join(base, name);
    if (fs.existsSync(direct) && fs.statSync(direct).isDirectory()) {
      if (version) {
        const versioned = path.join(direct, version);
        if (fs.existsSync(versioned) && fs.statSync(versioned).isDirectory()) {
          out.push(versioned);
        }
      }
      // CocoaPods macOS cache layout: `Pods/Release/<Name>/<version>-<hash>/`
      try {
        const children = fs.readdirSync(direct, { withFileTypes: true }).filter((e) => e.isDirectory());
        const exactPrefix = version
          ? children.find((e) => e.name === version || e.name.startsWith(`${version}-`))
          : undefined;
        if (exactPrefix) {
          out.push(path.join(direct, exactPrefix.name));
        } else if (
          children.length > 0 &&
          !fs.existsSync(path.join(direct, `${name}.podspec`)) &&
          !fs.existsSync(path.join(direct, `${name}.podspec.json`))
        ) {
          const sorted = [...children].sort((a, b) => b.name.localeCompare(a.name));
          for (const child of sorted) {
            const sub = path.join(direct, child.name);
            if (
              fs.existsSync(path.join(sub, `${name}.podspec`)) ||
              fs.existsSync(path.join(sub, `${name}.podspec.json`)) ||
              fs.existsSync(path.join(sub, 'Sources')) ||
              fs.existsSync(path.join(sub, 'Classes'))
            ) {
              out.push(sub);
              break;
            }
          }
        }
      } catch {
        // ignore unreadable cache subdir
      }
      out.push(direct);
    }
    for (const bucket of ['Release', 'External']) {
      const bucketPod = path.join(base, 'Pods', bucket, name);
      if (fs.existsSync(bucketPod) && fs.statSync(bucketPod).isDirectory()) {
        try {
          const entries = fs.readdirSync(bucketPod, { withFileTypes: true }).filter((e) => e.isDirectory());
          const matched = version
            ? entries.find((e) => e.name === version || e.name.startsWith(`${version}-`))
            : entries.sort((a, b) => b.name.localeCompare(a.name))[0];
          if (matched) out.push(path.join(bucketPod, matched.name));
        } catch {
          // ignore
        }
      }
    }
  }
  return out;
}

function defaultCocoaPodsCacheDirs(env: Record<string, string | undefined>): string[] {
  const dirs: string[] = [];
  if (env.COCOAPODS_CACHE_DIR) {
    dirs.push(path.resolve(env.COCOAPODS_CACHE_DIR));
  }
  const home = env.HOME ?? env.USERPROFILE;
  if (home) {
    const macCache = path.join(home, 'Library', 'Caches', 'CocoaPods');
    if (fs.existsSync(macCache)) dirs.push(macCache);
    const xdgCache = path.join(home, '.cache', 'cocoapods');
    if (fs.existsSync(xdgCache)) dirs.push(xdgCache);
  }
  return dirs;
}

export function resolveCocoaPodsProject(
  projectDir: string,
  options: ResolveCocoaPodsOptions = {}
): ResolvedCocoaPodsProject {
  const root = path.resolve(projectDir);
  const env = options.env ?? process.env;
  const podfilePath = path.join(root, 'Podfile');
  const lockPath = path.join(root, 'Podfile.lock');

  const hasPodfile = fs.existsSync(podfilePath);
  const hasPodfileLock = fs.existsSync(lockPath);
  const podfile = hasPodfile ? parsePodfile(fs.readFileSync(podfilePath, 'utf8')) : null;
  const lockfile = hasPodfileLock ? parsePodfileLock(fs.readFileSync(lockPath, 'utf8')) : null;

  const warnings: string[] = [];
  const podNames = new Map<
    string,
    { version?: string; localPath?: string; podspec?: string; subspecs: Set<string> }
  >();

  for (const p of podfile?.pods ?? []) {
    const parts = p.name.split('/');
    const baseName = parts[0]!;
    const slashSubspec = parts.slice(1).join('/');
    const existing = podNames.get(baseName);
    const mergedSubspecs = new Set<string>(existing?.subspecs ?? []);
    if (slashSubspec) mergedSubspecs.add(slashSubspec);
    for (const s of p.subspecs ?? []) mergedSubspecs.add(s);
    podNames.set(baseName, {
      version: p.requirement ?? existing?.version,
      localPath: p.path ?? existing?.localPath,
      podspec: p.podspec ?? existing?.podspec,
      subspecs: mergedSubspecs,
    });
  }
  for (const p of lockfile?.pods ?? []) {
    const parts = p.name.split('/');
    const baseName = parts[0]!;
    const slashSubspec = parts.slice(1).join('/');
    const ext = lockfile?.externalSources[baseName];
    const existing = podNames.get(baseName);
    const mergedSubspecs = new Set<string>(existing?.subspecs ?? []);
    if (slashSubspec) mergedSubspecs.add(slashSubspec);
    podNames.set(baseName, {
      version: p.version ?? existing?.version,
      localPath: existing?.localPath ?? ext?.path,
      podspec: existing?.podspec ?? ext?.podspec,
      subspecs: mergedSubspecs,
    });
  }

  const podsRootDir = path.join(root, 'Pods');
  const cacheDirs = [
    ...(options.cacheDirs ?? []).map((d) => path.resolve(d)),
    ...defaultCocoaPodsCacheDirs(env),
  ];

  const pods: ResolvedCocoaPod[] = [];
  const allSwift = new Set<string>();
  const allObjc = new Set<string>();
  const allCCpp = new Set<string>();
  const allHeaders = new Set<string>();
  const allFrameworks = new Set<string>();

  const publicHeadersRoot = path.join(podsRootDir, 'Headers', 'Public');
  if (fs.existsSync(publicHeadersRoot) && fs.statSync(publicHeadersRoot).isDirectory()) {
    allHeaders.add(publicHeadersRoot);
  }

  for (const [name, info] of podNames.entries()) {
    if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) {
      warnings.push(`Rejected unsafe CocoaPods pod name "${name}".`);
      continue;
    }
    const resolvedPodspec = info.podspec ? path.resolve(root, info.podspec) : null;
    const candidateDirs = [
      ...(info.localPath ? [path.resolve(root, info.localPath)] : []),
      ...(resolvedPodspec ? [path.dirname(resolvedPodspec)] : []),
      path.join(podsRootDir, name),
      ...discoverCachedPodDirs(name, info.version, cacheDirs),
    ];
    const podRoot = candidateDirs.find((d) => fs.existsSync(d) && fs.statSync(d).isDirectory());
    if (!podRoot) {
      warnings.push(`Pod "${name}" declared in Podfile/Podfile.lock not found locally under Pods/, :path, or cache directories.`);
      continue;
    }

    const podspecCandidates = [
      ...(resolvedPodspec ? [resolvedPodspec] : []),
      path.join(podRoot, `${name}.podspec.json`),
      path.join(podRoot, `${name}.podspec`),
      path.join(podsRootDir, 'Local Podspecs', `${name}.podspec.json`),
      path.join(podsRootDir, 'Local Podspecs', `${name}.podspec`),
    ];
    const podspecPath = podspecCandidates.find((p) => fs.existsSync(p)) ?? null;
    const spec = podspecPath ? parsePodspec(fs.readFileSync(podspecPath, 'utf8'), podspecPath) : null;

    const activeSubspecs = new Set<string>(info.subspecs);
    if (activeSubspecs.size === 0 && spec?.defaultSubspecs) {
      for (const defSub of spec.defaultSubspecs) activeSubspecs.add(defSub);
    }

    const sourcePatterns = [...(spec?.sourceFiles ?? [])];
    const publicHeaderPatterns = [...(spec?.publicHeaderFiles ?? [])];
    const excludePatterns = [...(spec?.excludeFiles ?? [])];
    const headerDirs = new Set<string>([podRoot]);
    const frameworks = new Set<string>(spec?.frameworks ?? []);
    const libraries = new Set<string>(spec?.libraries ?? []);
    const defines = new Set<string>(spec?.preprocessorDefinitions ?? []);
    const rawHeaderSearchPaths = [...(spec?.headerSearchPaths ?? [])];

    for (const subName of activeSubspecs) {
      const sub = spec?.subspecs[subName];
      if (sub) {
        sourcePatterns.push(...sub.sourceFiles);
        publicHeaderPatterns.push(...sub.publicHeaderFiles);
        excludePatterns.push(...(sub.excludeFiles ?? []));
        for (const fw of sub.frameworks) frameworks.add(fw);
        for (const lib of sub.libraries ?? []) libraries.add(lib);
        for (const def of sub.preprocessorDefinitions ?? []) defines.add(def);
        rawHeaderSearchPaths.push(...(sub.headerSearchPaths ?? []));
      }
    }

    if (sourcePatterns.length === 0) {
      sourcePatterns.push('**/*.{swift,m,mm,c,cc,cpp,h,hpp}');
    }

    const matchedFiles = expandPodGlob(podRoot, sourcePatterns, excludePatterns);
    const matchedPublicHeaders =
      publicHeaderPatterns.length > 0 ? expandPodGlob(podRoot, publicHeaderPatterns, excludePatterns) : [];
    const swiftSources: string[] = [];
    const objcSources: string[] = [];
    const cCppSources: string[] = [];

    for (const file of matchedFiles) {
      const ext = path.extname(file).toLowerCase();
      if (ext === '.swift') {
        swiftSources.push(file);
        allSwift.add(file);
      } else if (ext === '.m' || ext === '.mm') {
        objcSources.push(file);
        allObjc.add(file);
      } else if (ext === '.c' || ext === '.cc' || ext === '.cpp') {
        cCppSources.push(file);
        allCCpp.add(file);
      } else if (ext === '.h' || ext === '.hpp') {
        headerDirs.add(path.dirname(file));
      }
    }

    for (const hdr of matchedPublicHeaders) {
      headerDirs.add(path.dirname(hdr));
    }

    if (spec?.headerMappingsDir) {
      const mapped = path.resolve(podRoot, spec.headerMappingsDir);
      if (fs.existsSync(mapped) && fs.statSync(mapped).isDirectory()) headerDirs.add(mapped);
    }

    for (const podHdrBucket of [
      path.join(podsRootDir, 'Headers', 'Public', name),
      path.join(podsRootDir, 'Headers', 'Private', name),
    ]) {
      if (fs.existsSync(podHdrBucket) && fs.statSync(podHdrBucket).isDirectory()) {
        headerDirs.add(podHdrBucket);
      }
    }

    for (const hsp of rawHeaderSearchPaths) {
      const expanded = hsp
        .replace(/\$\(PODS_TARGET_SRCROOT\)/g, podRoot)
        .replace(/\$\(PODS_ROOT\)/g, podsRootDir)
        .replace(/\$\(SRCROOT\)/g, root)
        .replace(/^"|"$/g, '')
        .replace(/\/\*\*$/, '');
      const resolved = path.isAbsolute(expanded) ? expanded : path.resolve(podRoot, expanded);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        headerDirs.add(resolved);
      }
    }

    for (const hd of headerDirs) allHeaders.add(hd);
    for (const fw of frameworks) allFrameworks.add(fw);

    pods.push({
      name,
      version: spec?.version ?? info.version,
      rootDir: podRoot,
      podspecPath,
      swiftSources,
      objcSources,
      cCppSources,
      headerSearchPaths: Array.from(headerDirs),
      frameworks: Array.from(frameworks),
      libraries: Array.from(libraries),
      defines: Array.from(defines),
    });
  }

  return {
    projectDir: root,
    hasPodfile,
    hasPodfileLock,
    podfile,
    lockfile,
    pods,
    swiftSources: Array.from(allSwift),
    objcSources: Array.from(allObjc),
    cCppSources: Array.from(allCCpp),
    headerSearchPaths: Array.from(allHeaders),
    frameworks: Array.from(allFrameworks),
    warnings,
  };
}
