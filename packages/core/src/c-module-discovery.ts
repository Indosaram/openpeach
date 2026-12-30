/**
 * Finds the C modules an Xcode target imports: module maps on its header search paths and in the
 * XCFrameworks it links, their headers, and the libraries its linker flags and build phases name.
 */

import fs from 'node:fs';
import path from 'node:path';
import { extractSwiftImports } from './swiftwasm-shrink.ts';
import { expandBuildSetting, type XcodeBuildSettings } from './xcode-targets.ts';

export interface ScannedCModule {
  name: string;
  moduleMapPath: string;
  /** Headers the module map names, as absolute paths. */
  headers: string[];
}

export interface ScannedCModules {
  /** Modules that the app's sources import. Never empty. */
  modules: ScannedCModule[];
  /** Existing directories of SWIFT_INCLUDE_PATHS and HEADER_SEARCH_PATHS, in that order, then of XCFrameworks. */
  includeDirs: string[];
  /** Library names without `lib` and extension, from linker flags, linked files and `link` lines of module maps. */
  libraries: string[];
  /** Files that hold those of the libraries that an XCFramework has built for this computer. */
  builtLibraries: Record<string, string>;
}

/** Names clang looks for in a header search directory. */
const MODULE_MAP_NAMES = ['module.modulemap', 'module.map'];

export function discoverCModules(
  settings: XcodeBuildSettings,
  projectRootDir: string,
  swiftSources: readonly string[],
  env: Record<string, string | undefined> = process.env,
  linkedFiles: readonly string[] = []
): ScannedCModules | null {
  const linkedFrameworks = linkedFiles.filter((file) => file.endsWith('.xcframework')).map(readXcframework);
  const includeDirs = [
    ...searchDirs(settings, projectRootDir, env),
    ...linkedFrameworks.flatMap(({ headersDir }) => headersDir ?? []),
  ];
  if (includeDirs.length === 0) return null;
  const imported = new Set(
    swiftSources.flatMap((file) => extractSwiftImports(fs.readFileSync(file, 'utf8')))
  );

  const modules = new Map<string, ScannedCModule>();
  const linkerFlags = (settings.OTHER_LDFLAGS ?? []).flatMap((flag) => {
    const expanded = expandBuildSetting({ ...settings, OTHER_LDFLAGS: [flag] }, 'OTHER_LDFLAGS', projectRootDir, env);
    // Where a library is in a real build doesn't matter here, only its name.
    return expanded.length > 0 ? expanded : [flag];
  });
  const libraries = new Set([
    ...linkedLibraries([...linkerFlags, ...linkedFiles]),
    ...linkedFrameworks.flatMap(({ library }) => library ?? []),
  ]);
  for (const dir of includeDirs) {
    for (const moduleMapPath of moduleMapsIn(dir, imported)) {
      for (const parsed of parseModuleMap(fs.readFileSync(moduleMapPath, 'utf8'))) {
        if (!imported.has(parsed.name) || modules.has(parsed.name)) continue;
        modules.set(parsed.name, {
          name: parsed.name,
          moduleMapPath,
          headers: headersOf(parsed, path.dirname(moduleMapPath)),
        });
        for (const library of parsed.links) libraries.add(library);
      }
    }
  }
  if (modules.size === 0) return null;
  return {
    modules: [...modules.values()],
    includeDirs,
    libraries: [...libraries],
    builtLibraries: Object.fromEntries(
      linkedFrameworks.flatMap(({ library, builtLibrary }) => (library && builtLibrary ? [[library, builtLibrary]] : []))
    ),
  };
}

/**
 * An XCFramework of static libraries has a directory for each platform, which `xcodebuild
 * -create-xcframework` names like `ios-arm64_x86_64-simulator` and fills with the library and, in
 * `Headers`, its headers.
 */
function readXcframework(dir: string): { library?: string; headersDir?: string; builtLibrary?: string } {
  const slices = (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : [])
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const libraryIn = (slice: string | undefined): string | undefined => {
    const file = slice && fs.readdirSync(path.join(dir, slice)).find((name) => /^lib.+\.a$/.test(name));
    return file ? path.join(dir, slice, file) : undefined;
  };
  const iosSlice = slices.find((slice) => slice.startsWith('ios-'));
  const iosLibrary = libraryIn(iosSlice);
  const headersDir = iosSlice && path.join(dir, iosSlice, 'Headers');
  const isForThisComputer = (slice: string): boolean =>
    process.platform === 'darwin' && slice.startsWith('macos-') && slice.split(/[-_]/).includes(process.arch);
  return {
    library: iosLibrary && linkedLibraries([iosLibrary])[0],
    headersDir: headersDir && fs.existsSync(headersDir) ? headersDir : undefined,
    builtLibrary: libraryIn(slices.find(isForThisComputer)),
  };
}

/** Everything whose change can change the compiled module. */
export function cModuleFiles(cModules: ScannedCModules): string[] {
  const files = new Set<string>();
  for (const file of Object.values(cModules.builtLibraries)) files.add(file);
  for (const { moduleMapPath, headers } of cModules.modules) {
    files.add(moduleMapPath);
    for (const header of headers) files.add(header);
    for (const sibling of new Bun.Glob('**/*.h').scanSync(path.dirname(moduleMapPath))) {
      files.add(path.join(path.dirname(moduleMapPath), sibling));
    }
  }
  return [...files].sort();
}

function searchDirs(
  settings: XcodeBuildSettings,
  rootDir: string,
  env: Record<string, string | undefined>
): string[] {
  const dirs = new Set<string>();
  for (const name of ['SWIFT_INCLUDE_PATHS', 'HEADER_SEARCH_PATHS']) {
    for (const value of expandBuildSetting(settings, name, rootDir, env)) {
      // Xcode searches a path that ends in /** and everything below it.
      const isRecursive = value.endsWith('/**');
      const dir = path.resolve(rootDir, isRecursive ? value.slice(0, -'/**'.length) : value);
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
      dirs.add(dir);
      if (!isRecursive) continue;
      for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
        if (entry.isDirectory()) dirs.add(path.join(entry.parentPath, entry.name));
      }
    }
  }
  return [...dirs];
}

/** clang looks for a module's map in the search directory itself, then in a subdirectory of its name. */
function moduleMapsIn(dir: string, imported: ReadonlySet<string>): string[] {
  return [dir, ...Array.from(imported, (name) => path.join(dir, name))].flatMap((candidate) => {
    const found = MODULE_MAP_NAMES.map((name) => path.join(candidate, name)).find((file) => fs.existsSync(file));
    return found ? [found] : [];
  });
}

interface ParsedModuleMap {
  name: string;
  headers: string[];
  umbrellaDirs: string[];
  links: string[];
}

function parseModuleMap(source: string): ParsedModuleMap[] {
  const tokens =
    source
      .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ')
      .match(/"(?:[^"\\]|\\.)*"|[\w.]+|[{}[\]*!,]/g) ?? [];
  const modules: ParsedModuleMap[] = [];
  let current: ParsedModuleMap | null = null;
  let depth = 0;
  tokens.forEach((token, at) => {
    const next = tokens[at + 1] ?? '';
    const quoted = /^"(.*)"$/.exec(next)?.[1];
    if (token === '{') depth += 1;
    else if (token === '}') depth -= 1;
    else if (token === 'module' && depth === 0) {
      current = { name: next.replace(/"/g, ''), headers: [], umbrellaDirs: [], links: [] };
      modules.push(current);
    } else if (!current || quoted === undefined) return;
    else if (token === 'header' && !['textual', 'exclude'].includes(tokens[at - 1] ?? '')) current.headers.push(quoted);
    else if (token === 'umbrella') current.umbrellaDirs.push(quoted);
    else if (token === 'link') current.links.push(quoted);
  });
  return modules;
}

function headersOf(parsed: ParsedModuleMap, moduleDir: string): string[] {
  return [
    ...parsed.headers.map((header) => path.resolve(moduleDir, header)),
    ...parsed.umbrellaDirs.flatMap((dir) =>
      Array.from(new Bun.Glob('**/*.h').scanSync(path.resolve(moduleDir, dir)), (header) =>
        path.resolve(moduleDir, dir, header)
      ).sort()
    ),
  ];
}

function linkedLibraries(linkerFlags: readonly string[]): string[] {
  return linkerFlags.flatMap((flag, at) => {
    if (linkerFlags[at - 1] === '-framework') return [];
    if (flag === '-l') return linkerFlags[at + 1] ?? [];
    return /^-l(.+)$/.exec(flag)?.[1] ?? /(?:^|\/)lib([^/]+)\.(?:a|dylib|tbd)$/.exec(flag)?.[1] ?? [];
  });
}
