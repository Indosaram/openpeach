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
  excludeFiles: string[];
  frameworks: string[];
  libraries: string[];
  headerSearchPaths: string[];
  preprocessorDefinitions: string[];
  swiftVersion?: string;
  subspecs: Record<string, { sourceFiles: string[]; publicHeaderFiles: string[]; frameworks: string[] }>;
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

export function parsePodspec(text: string, filePath = 'Spec.podspec'): ParsedPodspec {
  if (filePath.endsWith('.json') || text.trim().startsWith('{')) {
    const obj = JSON.parse(text) as Record<string, any>;
    const xcconfig = (obj.pod_target_xcconfig ?? {}) as Record<string, string>;
    const subspecs: ParsedPodspec['subspecs'] = {};
    if (Array.isArray(obj.subspecs)) {
      for (const sub of obj.subspecs) {
        if (sub && typeof sub.name === 'string') {
          subspecs[sub.name] = {
            sourceFiles: asStringArray(sub.source_files),
            publicHeaderFiles: asStringArray(sub.public_header_files),
            frameworks: asStringArray(sub.frameworks),
          };
        }
      }
    }
    return {
      name: String(obj.name ?? path.basename(filePath, '.podspec.json')),
      version: typeof obj.version === 'string' ? obj.version : undefined,
      sourceFiles: asStringArray(obj.source_files),
      publicHeaderFiles: asStringArray(obj.public_header_files),
      excludeFiles: asStringArray(obj.exclude_files),
      frameworks: asStringArray(obj.frameworks),
      libraries: asStringArray(obj.libraries),
      headerSearchPaths: typeof xcconfig.HEADER_SEARCH_PATHS === 'string'
        ? xcconfig.HEADER_SEARCH_PATHS.split(/\s+/).filter(Boolean)
        : [],
      preprocessorDefinitions: typeof xcconfig.GCC_PREPROCESSOR_DEFINITIONS === 'string'
        ? xcconfig.GCC_PREPROCESSOR_DEFINITIONS.split(/\s+/).filter(Boolean)
        : [],
      swiftVersion: typeof obj.swift_version === 'string' ? obj.swift_version : undefined,
      subspecs,
    };
  }

  // Ruby `.podspec` parser
  let name = path.basename(filePath, '.podspec');
  let version: string | undefined;
  const sourceFiles: string[] = [];
  const publicHeaderFiles: string[] = [];
  const excludeFiles: string[] = [];
  const frameworks: string[] = [];
  const libraries: string[] = [];
  const headerSearchPaths: string[] = [];
  const preprocessorDefinitions: string[] = [];
  let swiftVersion: string | undefined;
  const subspecs: ParsedPodspec['subspecs'] = {};

  let activeSubspec: string | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripRubyComment(rawLine).trim();
    if (!line) continue;

    const subMatch = /\.subspec\s+['"]([^'"]+)['"]\s+do\b/.exec(line);
    if (subMatch) {
      activeSubspec = subMatch[1]!;
      subspecs[activeSubspec] = { sourceFiles: [], publicHeaderFiles: [], frameworks: [] };
      continue;
    }
    if (line === 'end' && activeSubspec) {
      activeSubspec = null;
      continue;
    }

    const nameMatch = /\.name\s*=\s*['"]([^'"]+)['"]/.exec(line);
    if (nameMatch && !activeSubspec) name = nameMatch[1]!;

    const verMatch = /\.version\s*=\s*['"]([^'"]+)['"]/.exec(line);
    if (verMatch && !activeSubspec) version = verMatch[1]!;

    const swiftMatch = /\.swift_version\s*=\s*['"]([^'"]+)['"]/.exec(line);
    if (swiftMatch) swiftVersion = swiftMatch[1]!;

    const srcMatch = /\.source_files\s*=\s*(.+)$/.exec(line);
    if (srcMatch) {
      const list = extractStringList(srcMatch[1]!);
      if (activeSubspec) subspecs[activeSubspec]!.sourceFiles.push(...list);
      else sourceFiles.push(...list);
    }

    const hdrMatch = /\.public_header_files\s*=\s*(.+)$/.exec(line);
    if (hdrMatch) {
      const list = extractStringList(hdrMatch[1]!);
      if (activeSubspec) subspecs[activeSubspec]!.publicHeaderFiles.push(...list);
      else publicHeaderFiles.push(...list);
    }

    const excMatch = /\.exclude_files\s*=\s*(.+)$/.exec(line);
    if (excMatch) excludeFiles.push(...extractStringList(excMatch[1]!));

    const fwMatch = /\.frameworks?\s*=\s*(.+)$/.exec(line);
    if (fwMatch) {
      const list = extractStringList(fwMatch[1]!);
      if (activeSubspec) subspecs[activeSubspec]!.frameworks.push(...list);
      else frameworks.push(...list);
    }

    const libMatch = /\.librar(?:y|ies)\s*=\s*(.+)$/.exec(line);
    if (libMatch) libraries.push(...extractStringList(libMatch[1]!));

    const hspMatch = /['"]HEADER_SEARCH_PATHS['"]\s*=>\s*['"]([^'"]+)['"]/.exec(line);
    if (hspMatch) headerSearchPaths.push(...hspMatch[1]!.split(/\s+/).filter(Boolean));

    const defMatch = /['"]GCC_PREPROCESSOR_DEFINITIONS['"]\s*=>\s*['"]([^'"]+)['"]/.exec(line);
    if (defMatch) preprocessorDefinitions.push(...defMatch[1]!.split(/\s+/).filter(Boolean));
  }

  return {
    name,
    version,
    sourceFiles,
    publicHeaderFiles,
    excludeFiles,
    frameworks,
    libraries,
    headerSearchPaths,
    preprocessorDefinitions,
    swiftVersion,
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

export function resolveCocoaPodsProject(projectDir: string): ResolvedCocoaPodsProject {
  const root = path.resolve(projectDir);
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

  const pods: ResolvedCocoaPod[] = [];
  const allSwift = new Set<string>();
  const allObjc = new Set<string>();
  const allCCpp = new Set<string>();
  const allHeaders = new Set<string>();
  const allFrameworks = new Set<string>();

  for (const [name, info] of podNames.entries()) {
    if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) {
      warnings.push(`Rejected unsafe CocoaPods pod name "${name}".`);
      continue;
    }
    const resolvedPodspec = info.podspec ? path.resolve(root, info.podspec) : null;
    const candidateDirs = [
      ...(info.localPath ? [path.resolve(root, info.localPath)] : []),
      ...(resolvedPodspec ? [path.dirname(resolvedPodspec)] : []),
      path.join(root, 'Pods', name),
    ];
    const podRoot = candidateDirs.find((d) => fs.existsSync(d) && fs.statSync(d).isDirectory());
    if (!podRoot) {
      warnings.push(`Pod "${name}" declared in Podfile/Podfile.lock not found locally under Pods/ or :path.`);
      continue;
    }

    const podspecCandidates = [
      ...(resolvedPodspec ? [resolvedPodspec] : []),
      path.join(podRoot, `${name}.podspec`),
      path.join(podRoot, `${name}.podspec.json`),
    ];
    const podspecPath = podspecCandidates.find((p) => fs.existsSync(p)) ?? null;
    const spec = podspecPath ? parsePodspec(fs.readFileSync(podspecPath, 'utf8'), podspecPath) : null;

    const sourcePatterns = [...(spec?.sourceFiles ?? ['**/*.{swift,m,mm,c,cc,cpp,h,hpp}'])];
    const headerDirs = new Set<string>([podRoot]);
    const frameworks = new Set<string>(spec?.frameworks ?? []);

    for (const subName of info.subspecs) {
      const sub = spec?.subspecs[subName];
      if (sub) {
        sourcePatterns.push(...sub.sourceFiles);
        for (const fw of sub.frameworks) frameworks.add(fw);
      }
    }

    const matchedFiles = expandPodGlob(podRoot, sourcePatterns, spec?.excludeFiles ?? []);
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

    for (const hsp of spec?.headerSearchPaths ?? []) {
      const resolved = path.resolve(podRoot, hsp.replace(/\$\(PODS_TARGET_SRCROOT\)/g, '.').replace(/^"|"$/g, ''));
      if (fs.existsSync(resolved)) headerDirs.add(resolved);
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
      libraries: spec?.libraries ?? [],
      defines: spec?.preprocessorDefinitions ?? [],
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
