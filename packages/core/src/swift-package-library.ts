/**
 * Finds out how each Swift package of an app can be in a wasm build.
 *
 * SwiftPM builds a package that only needs what the wasm toolchain has. One that also imports
 * frameworks OpenPeachSDK provides is compiled from its sources next to the app, because SwiftPM
 * doesn't let a package see modules it doesn't depend on. One that needs anything else can't be
 * compiled, and neither can one whose build just failed because the SDK has only part of what it
 * uses: the app gets its public interface (`swift-package-interface.ts`), taken from the package's
 * own sources by the compiler of the platform it was written for.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Steps } from './command-steps.ts';
import { generatePackageFromInterface } from './swift-package-interface.ts';

export interface SwiftPackageInput {
  identity: string;
  /** `.package(...)` of a manifest. */
  packageClause: string;
  products: string[];
  traits?: string[];
}

export interface PrepareSwiftPackagesInput {
  packages: SwiftPackageInput[];
  /** Where checkouts, builds and generated sources go. Never inside the project. */
  workDir: string;
  swiftExec: string;
  /** Folder with the `.swiftmodule`s of the wasm toolchain. */
  toolchainModulesDir: string;
  /** Modules that OpenPeachSDK provides. */
  sdkModules: ReadonlySet<string>;
  /** Changes with OpenPeachSDK, which may then have what a package was missing. */
  sdkHash: string;
  env: Record<string, string | undefined>;
}

export type PreparedSwiftPackage = {
  identity: string;
  /** Changes with the sources the app gets from it. */
  key: string;
} & (
  | /** `folder` is in the path of each of its files, wherever SwiftPM checks it out. */
  { route: 'swiftpm'; folder: string }
  | { route: 'sources'; targets: PackageSources[] }
  | { route: 'interface'; reason: string; targets: Array<{ name: string; file: string }> }
);

/** A target of a package, as far as another manifest can declare it again. */
export interface PackageSources {
  name: string;
  packageDir: string;
  sourceDir: string;
  exclude: string[];
  /** Files and folders to take from `sourceDir`, if not all. */
  sources?: string[];
  /** Targets of the same package or of one it depends on. */
  dependencies: string[];
  languageMode: 'v5' | 'v6';
  /** Of a target in C or C++: the folder with its module's headers. */
  publicHeadersPath?: string;
  /** Settings as a manifest spells them, by the argument they go to. */
  settings: Record<'swiftSettings' | 'cSettings' | 'cxxSettings', string[]>;
}

export class SwiftPackageError extends Error {}

/** When a dependency or setting applies. An empty list means always. */
interface Condition {
  platformNames?: string[];
  traits?: string[];
}

interface ManifestTarget {
  name: string;
  type: string;
  path?: string;
  exclude: string[];
  sources?: string[];
  publicHeadersPath?: string;
  dependencies: Array<Record<string, unknown[]>>;
  settings: Array<{ tool: string; kind: Record<string, { _0?: string | string[] }>; condition?: Condition }>;
}

interface Manifest {
  products: Array<{ name: string; targets: string[] }>;
  targets: ManifestTarget[];
  traits?: Array<{ name: string; enabledTraits: string[] }>;
  toolsVersion: { _version: string };
  swiftLanguageVersions: string[] | null;
  cLanguageStandard: string | null;
  cxxLanguageStandard: string | null;
}

interface DependencyNode {
  identity: string;
  path: string;
  dependencies: DependencyNode[];
}

interface PackageTarget extends ManifestTarget {
  packageDir: string;
  sourceDir: string;
  manifest: Manifest;
  /** Traits its package is used with. */
  traits: ReadonlySet<string>;
}

const BUILD_TOOL_ONLY_IDENTITIES = new Set([
  'swiftlint',
  'swiftformat',
  'periphery',
  'swift-docc-plugin',
]);

function isBuildToolOnlyPackage(pkg: SwiftPackageInput): boolean {
  if (BUILD_TOOL_ONLY_IDENTITIES.has(pkg.identity.toLowerCase())) {
    return true;
  }
  return pkg.products.length > 0 && pkg.products.every((p) => /(?:BuildTool|Command)Plugin$/i.test(p));
}

export function* prepareSwiftPackages(input: PrepareSwiftPackagesInput): Steps<PreparedSwiftPackage[]> {
  const { env, swiftExec } = input;
  const packages = input.packages.filter((pkg) => !isBuildToolOnlyPackage(pkg));
  if (packages.length === 0) return [];
  const key = digest(packages.map(({ packageClause }) => packageClause).join('\n'), swiftExec);
  const resolveDir = path.join(input.workDir, `resolve-${key}`);
  fs.mkdirSync(path.join(resolveDir, 'Sources/Resolve'), { recursive: true });
  fs.writeFileSync(path.join(resolveDir, 'Sources/Resolve/Resolve.swift'), '');
  fs.writeFileSync(
    path.join(resolveDir, 'Package.swift'),
    [
      // Traits of a dependency came with 6.1.
      '// swift-tools-version: 6.1',
      'import PackageDescription',
      'let package = Package(name: "Resolve", dependencies: [',
      ...packages.map(({ packageClause }) => `  ${packageClause},`),
      '], targets: [.target(name: "Resolve")])',
      '',
    ].join('\n')
  );
  function* swiftPackage(packageDir: string, ...args: string[]): Steps<string> {
    // SwiftPM makes a build directory for any command, and a local package belongs to the project.
    const scratchDir = path.join(packageDir === resolveDir ? resolveDir : input.workDir, '.build');
    const { exitCode, stdout, stderr } = yield {
      args: [swiftExec, 'package', '--package-path', packageDir, '--scratch-path', scratchDir, ...args],
      cwd: input.workDir,
      env,
    };
    if (exitCode !== 0) throw new SwiftPackageError(`swift package ${args[0]} failed:\n${stderr || stdout}`);
    return stdout;
  }
  const graphPath = path.join(resolveDir, 'graph.json');
  const readGraph = (): DependencyNode => JSON.parse(fs.readFileSync(graphPath, 'utf8')) as DependencyNode;
  // The manifest of a package that lies next to the app may have changed since.
  if (!fs.existsSync(graphPath) || hasNewerManifest(readGraph(), fs.statSync(graphPath).mtimeMs)) {
    yield* swiftPackage(resolveDir, 'show-dependencies', '--format', 'json', '--output-path', graphPath);
  }
  const root = readGraph();

  const manifests = new Map<string, Manifest>();
  function* manifestOf(packageDir: string): Steps<Manifest> {
    const known = manifests.get(packageDir);
    if (known) return known;
    const manifest = JSON.parse(yield* swiftPackage(packageDir, 'dump-package')) as Manifest;
    manifests.set(packageDir, manifest);
    return manifest;
  }

  const toolchainModules = new Set(
    fs.readdirSync(input.toolchainModulesDir).flatMap((name) => /^(\w+)\.swiftmodule$/.exec(name)?.[1] ?? [])
  );
  const prepared: PreparedSwiftPackage[] = [];
  for (const { identity, products, traits } of packages) {
    const node = root.dependencies.find((candidate) => candidate.identity.toLowerCase() === identity.toLowerCase());
    if (!node) throw new SwiftPackageError(`SwiftPM resolved no package "${identity}"`);
    const targets = yield* targetsOf(node, products, traits, manifestOf);
    const own = new Set(targets.map(({ name }) => name));
    const needed = new Set(targets.flatMap(unconditionalImports));
    const outside = [...needed].filter((module) => !own.has(module) && !toolchainModules.has(module)).sort();
    const missing = outside.filter((module) => !input.sdkModules.has(module));
    const key = sourcesKey(targets);
    const rejectionPath = rejectionFile(input, { identity, key });
    const reason = fs.existsSync(rejectionPath)
      ? fs.readFileSync(rejectionPath, 'utf8')
      : missing.length > 0
        ? `it needs ${missing.join(', ')}, which wasm doesn't have`
        : null;
    if (reason === null && outside.length === 0) {
      const checkout = /\/checkouts\/[^/]+$/.exec(node.path)?.[0];
      prepared.push({ identity, key, route: 'swiftpm', folder: `${checkout ?? node.path}/` });
    } else if (reason === null) {
      prepared.push({ identity, key, route: 'sources', targets: targets.map((target) => sourcesOf(target, own)) });
    } else {
      prepared.push({
        identity,
        key,
        route: 'interface',
        reason,
        targets: yield* generateInterfaces(input, node.path, targets, { identity, key, products, traits, reason }),
      });
    }
  }
  return prepared;
}

function hasNewerManifest(node: DependencyNode, thanMs: number): boolean {
  const manifestPath = path.join(node.path, 'Package.swift');
  return (
    !fs.existsSync(manifestPath) ||
    fs.statSync(manifestPath).mtimeMs > thanMs ||
    node.dependencies.some((dependency) => hasNewerManifest(dependency, thanMs))
  );
}

function sourcesKey(targets: PackageTarget[]): string {
  const hash = createHash('sha256');
  for (const { name, sourceDir } of targets) {
    hash.update(`target:${name}\0`);
    if (!fs.existsSync(sourceDir)) continue;
    for (const file of [...new Bun.Glob('**/*').scanSync(sourceDir)].sort()) {
      hash.update(`${file}\0`).update(fs.readFileSync(path.join(sourceDir, file))).update('\0');
    }
  }
  return hash.digest('hex').slice(0, 16);
}

function rejectionFile(
  { workDir, sdkHash }: PrepareSwiftPackagesInput,
  { identity, key }: Pick<PreparedSwiftPackage, 'identity' | 'key'>
): string {
  return path.join(workDir, `${identity}-${key}-${sdkHash}.not-for-wasm`);
}

/**
 * Remembers the packages whose sources a failed build reported errors in, so that preparing them
 * again gives their interface. Returns whether there were any, that is whether building again can help.
 */
export function rejectFailedSwiftPackages(
  input: PrepareSwiftPackagesInput,
  prepared: PreparedSwiftPackage[],
  errors: Array<{ file: string; line: number; message: string }>
): boolean {
  let isAnyNew = false;
  for (const swiftPackage of prepared) {
    if (swiftPackage.route === 'interface') continue;
    const folders =
      swiftPackage.route === 'sources'
        ? swiftPackage.targets.map(({ name }) => `/Sources/${name}/`)
        : [swiftPackage.folder];
    const error = errors.find(({ file }) =>
      folders.some((folder) => file.toLowerCase().includes(folder.toLowerCase()))
    );
    if (!error) continue;
    fs.writeFileSync(
      rejectionFile(input, swiftPackage),
      `its sources don't compile for wasm (${path.basename(error.file)}:${error.line}: ${error.message})`
    );
    isAnyNew = true;
  }
  return isAnyNew;
}

/** The targets behind the products, in this package and the ones it depends on. */
function* targetsOf(
  node: DependencyNode,
  products: string[],
  chosenTraits: string[] | undefined,
  manifestOf: (packageDir: string) => Steps<Manifest>
): Steps<PackageTarget[]> {
  const found = new Map<string, PackageTarget>();
  const visitProducts = function* (owner: DependencyNode, names: string[]): Steps<void> {
    const manifest = yield* manifestOf(owner.path);
    const traits = enabledTraits(manifest, owner === node ? chosenTraits : undefined);
    const visitTarget = function* (name: string): Steps<void> {
      const target = manifest.targets.find((candidate) => candidate.name === name);
      if (!target) {
        for (const dependency of owner.dependencies) yield* visitProducts(dependency, [name]);
        return;
      }
      // Plugins and macros run while building, on this computer.
      if (found.has(name) || target.type === 'plugin' || target.type === 'macro') return;
      const sourceDir = path.join(owner.path, target.path ?? path.join('Sources', name));
      found.set(name, { ...target, packageDir: owner.path, sourceDir, manifest, traits });
      for (const dependency of dependenciesOf(target, traits)) yield* visitTarget(dependency);
    };
    for (const product of manifest.products.filter(({ name }) => names.includes(name))) {
      for (const target of product.targets) yield* visitTarget(target);
    }
  };
  yield* visitProducts(node, products);
  return [...found.values()];
}

function enabledTraits({ traits = [] }: Manifest, chosen: string[] = ['default']): Set<string> {
  const enabled = new Set<string>();
  const enable = (name: string): void => {
    if (enabled.has(name)) return;
    enabled.add(name);
    traits.find((trait) => trait.name === name)?.enabledTraits.forEach(enable);
  };
  chosen.forEach(enable);
  enabled.delete('default');
  return enabled;
}

function applies(condition: Condition | null | undefined, traits: ReadonlySet<string>): boolean {
  const { platformNames = [], traits: needed = [] } = condition ?? {};
  return (
    (platformNames.length === 0 || platformNames.includes('wasi')) &&
    (needed.length === 0 || needed.some((trait) => traits.has(trait)))
  );
}

/** Names of the targets and products it depends on in a wasm build. */
function dependenciesOf(target: ManifestTarget, traits: ReadonlySet<string>): string[] {
  return target.dependencies.flatMap((dependency) => {
    // `{ byName: [name, condition] }`, `{ target: [name, condition] }` or `{ product: [name, package, aliases, condition] }`.
    const [reference] = Object.values(dependency) as [unknown[]];
    const [name] = reference;
    const condition = reference.at(-1) as Condition | null;
    return typeof name === 'string' && applies(condition, traits) ? [name] : [];
  });
}

const SETTING_ARGUMENTS: Record<string, 'swiftSettings' | 'cSettings' | 'cxxSettings' | undefined> = {
  swift: 'swiftSettings',
  c: 'cSettings',
  cxx: 'cxxSettings',
};

function sourcesOf(target: PackageTarget, own: ReadonlySet<string>): PackageSources {
  const { name, packageDir, sourceDir, exclude, sources, manifest, traits } = target;
  const settings: PackageSources['settings'] = { swiftSettings: [], cSettings: [], cxxSettings: [] };
  // SwiftPM defines the traits a package is used with.
  for (const trait of traits) settings.swiftSettings.push(`.define(${JSON.stringify(trait)})`);
  const toolsMajor = Number.parseInt(manifest.toolsVersion._version, 10);
  let mode = manifest.swiftLanguageVersions?.at(-1) ?? String(toolsMajor);
  for (const { tool, kind, condition } of target.settings) {
    const argument = SETTING_ARGUMENTS[tool];
    if (!argument || !applies(condition, traits)) continue;
    for (const [setting, { _0: value }] of Object.entries(kind)) {
      if (setting === 'swiftLanguageMode') mode = String(value);
      else if (setting === 'interoperabilityMode') settings[argument].push(`.interoperabilityMode(.${value})`);
      else if (setting === 'defaultIsolation') settings[argument].push(`.defaultIsolation(${value ? `${value}.self` : 'nil'})`);
      else if (value !== undefined) settings[argument].push(`.${setting}(${JSON.stringify(value)})`);
    }
  }
  const { cLanguageStandard, cxxLanguageStandard } = manifest;
  if (cLanguageStandard) settings.cSettings.push(`.unsafeFlags(["-std=${cLanguageStandard}"])`);
  if (cxxLanguageStandard) settings.cxxSettings.push(`.unsafeFlags(["-std=${cxxLanguageStandard}"])`);
  const isSwift = !new Bun.Glob('**/*.swift').scanSync(sourceDir).next().done;
  return {
    name,
    packageDir,
    sourceDir,
    exclude,
    sources,
    dependencies: dependenciesOf(target, traits).filter((dependency) => own.has(dependency)),
    languageMode: Number.parseInt(mode, 10) < 6 ? 'v5' : 'v6',
    ...(isSwift ? {} : { publicHeadersPath: target.publicHeadersPath ?? 'include' }),
    settings,
  };
}

/** Modules that the target's Swift files import whatever the platform is. */
function unconditionalImports({ sourceDir }: PackageTarget): string[] {
  if (!fs.existsSync(sourceDir)) return [];
  const modules: string[] = [];
  for (const file of new Bun.Glob('**/*.swift').scanSync(sourceDir)) {
    let conditions = 0;
    for (const line of fs.readFileSync(path.join(sourceDir, file), 'utf8').split('\n')) {
      if (/^\s*#if\b/.test(line)) conditions += 1;
      else if (/^\s*#endif\b/.test(line)) conditions -= 1;
      const imported =
        /^\s*(?:@\w+(?:\([^)]*\))?\s+|(?:public|package|internal|fileprivate|private)\s+)*import\s+(?:(?:struct|class|enum|protocol|func|var|let|typealias)\s+)?(\w+)/.exec(line);
      if (imported && conditions === 0) modules.push(imported[1]!);
    }
  }
  return modules;
}

function* generateInterfaces(
  input: PrepareSwiftPackagesInput,
  packageDir: string,
  targets: PackageTarget[],
  options: { identity: string; key: string; products: string[]; traits?: string[]; reason: string }
): Steps<Array<{ name: string; file: string }>> {
  const { identity, products, traits, reason } = options;
  if (process.platform !== 'darwin') {
    throw new SwiftPackageError(`The package "${identity}" can't compile for wasm: ${reason}. Its interface can only be read on a Mac.`);
  }
  const { env } = input;
  const cwd = input.workDir;
  const [version, sdkPath] = [
    yield { args: ['xcrun', '--sdk', 'iphoneos', '--show-sdk-version'], cwd, env },
    yield { args: ['xcrun', '--sdk', 'iphoneos', '--show-sdk-path'], cwd, env },
  ].map(({ exitCode, stdout, stderr }) => {
    if (exitCode === 0) return stdout.trim();
    throw new SwiftPackageError(`The package "${identity}" can't compile for wasm: ${reason}. Reading its interface needs Xcode:\n${stderr}`);
  }) as [string, string];
  const key = digest(packageDir, options.key, version, products.join('\n'), JSON.stringify(traits ?? null));
  const scratchDir = path.join(input.workDir, `interface-${identity}-${key}`);
  const swiftTargets = targets.filter((target) => unconditionalImports(target).length > 0 || target.type === 'regular');
  const interfaces = (): Map<string, string> => {
    const files = new Map<string, string>();
    if (!fs.existsSync(scratchDir)) return files;
    for (const file of new Bun.Glob('**/*.swiftinterface').scanSync(scratchDir)) {
      files.set(path.basename(file, '.swiftinterface'), path.join(scratchDir, file));
    }
    return files;
  };
  const donePath = path.join(scratchDir, 'done');
  if (!fs.existsSync(donePath)) {
    const built = yield {
      args: [
        'xcrun', 'swift', 'build', '--package-path', packageDir, '--scratch-path', scratchDir,
        '--triple', `arm64-apple-ios${version}`, '--sdk', sdkPath,
        ...(traits ? ['--disable-default-traits', ...(traits.length > 0 ? ['--traits', traits.join(',')] : [])] : []),
        // SwiftPM takes one product; several are built with everything else in the package.
        ...(products.length === 1 ? ['--product', products[0]!] : []),
        '-Xswiftc', '-enable-library-evolution', '-Xswiftc', '-emit-module-interface',
      ],
      cwd,
      env,
    };
    if (built.exitCode !== 0) {
      throw new SwiftPackageError(`The package "${identity}" can't compile for wasm: ${reason}. Its interface couldn't be read:\n${built.stderr || built.stdout}`);
    }
    fs.writeFileSync(donePath, '');
  }
  const files = interfaces();
  const available = new Set(swiftTargets.map(({ name }) => name).filter((name) => files.has(name)));
  return [...available].map((name) => {
    const { source } = generatePackageFromInterface(fs.readFileSync(files.get(name)!, 'utf8'), name, {
      reason,
      canImport: (module) => available.has(module) || input.sdkModules.has(module),
    });
    const file = path.join(input.workDir, `generated-${identity}-${key}`, name, `${name}.swift`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
    return { name, file };
  });
}

function digest(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16);
}
