/**
 * Builds the libraries behind an app's C modules and says how to compile and link against them.
 *
 * Each library named in the linker flags is matched to a Cargo package by its library name. The
 * package is compiled for WASI and linked into the app when that works. Many can't be: WASI
 * preview 1 has no threads and no sockets. Those are compiled for this computer instead, next to a
 * generated host program (`c-module-host-source.ts`) that the app calls through the dev server. A
 * library that starts threads does compile for WASI, but starting one always fails there.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ScannedCModules } from './c-module-discovery.ts';
import { arrayLengthProbe, parseCHeaderInterface, type CHeaderInterface } from './c-module-header.ts';
import { generateCModuleHostSource } from './c-module-host-source.ts';
import type { CModuleInterface } from './c-module-interface.ts';
import { runStepsAsync, runStepsSync, type Command, type CommandOutput, type Steps } from './command-steps.ts';

/** `auto` links a library into the app when it compiles for WASI and hosts it otherwise. */
export type CLibraryMode = 'auto' | 'wasm' | 'host';
export const C_LIBRARY_MODE_ENV = 'OPENPEACH_C_LIBRARIES';

export interface CModuleHostProgram {
  executablePath: string;
  /** Home directory of the library's process, kept between launches like an app's data container. */
  containerDir: string;
}

export interface PreparedCModules {
  swiftcFlags: string[];
  /** Arguments for `wasm-ld` itself. */
  linkerArguments: string[];
  /** Changes whenever the app has to be compiled or linked again. */
  key: string;
  libraries: Array<{ name: string; route: 'wasm' | 'host' }>;
  /** Libraries nothing here builds. Most are the system's; for another one the app won't link. */
  notBuilt: string[];
  /** Functions the app calls through the host program, or `null` when everything is linked in. */
  hosted: { interface: CModuleInterface; program: CModuleHostProgram } | null;
}

export interface PrepareCModulesInput {
  cModules: ScannedCModules;
  projectDir: string;
  /** Where builds, the host program and its container go. Never inside the project. */
  workDir: string;
  swiftcExec: string;
  /** WASI sysroot of the Swift SDK, so C code in a library sees the libc the app links. */
  wasiSysroot: string;
  mode?: CLibraryMode;
  env?: Record<string, string | undefined>;
}

export class CModuleBuildError extends Error {}

const WASI_TARGET = 'wasm32-wasip1';

/** Linker arguments the browser needs to give a callback its arguments and to call it. */
const HOSTED_APP_LINKER_ARGUMENTS = ['--export-table', '--export=malloc', '--export=free'];

export function prepareCModulesSync(input: PrepareCModulesInput): PreparedCModules {
  return runStepsSync(prepareCModules(input));
}

export function prepareCModulesAsync(input: PrepareCModulesInput): Promise<PreparedCModules> {
  return runStepsAsync(prepareCModules(input));
}

export function* prepareCModules(input: PrepareCModulesInput): Steps<PreparedCModules> {
  const { cModules, workDir } = input;
  const env = input.env ?? process.env;
  const mode = input.mode ?? readMode(env[C_LIBRARY_MODE_ENV]);
  fs.mkdirSync(workDir, { recursive: true });

  const libraries: PreparedCModules['libraries'] = [];
  const notBuilt: string[] = [];
  const archives: string[] = [];
  const hostLibraries: string[] = [];
  const packages = cModules.libraries.length > 0 ? yield* findCargoPackages(input.projectDir, env) : [];
  for (const name of cModules.libraries) {
    const cargoPackage = packages.find((candidate) => candidate.libraryName === name);
    if (!cargoPackage) {
      const builtLibrary = cModules.builtLibraries[name];
      if (builtLibrary) {
        libraries.push({ name, route: 'host' });
        hostLibraries.push(builtLibrary);
      } else {
        // The toolchain links system libraries such as libc++ itself.
        notBuilt.push(name);
      }
      continue;
    }
    const archive = mode === 'host' ? null : yield* buildForWasm(cargoPackage, input, mode, env);
    libraries.push({ name, route: archive ? 'wasm' : 'host' });
    if (archive) archives.push(archive);
    else hostLibraries.push(yield* buildForHost(cargoPackage, input, env));
  }

  const swiftcFlags = cModules.includeDirs.flatMap((dir) => ['-I', dir]);
  if (hostLibraries.length === 0) {
    return {
      swiftcFlags,
      linkerArguments: archives,
      key: digest(swiftcFlags.join('\n'), ...archives.map((file) => fs.readFileSync(file))),
      libraries,
      notBuilt,
      hosted: null,
    };
  }

  const header = yield* readInterface(input, env, hostLibraries, process.platform);
  const imports = header.module.functions.map((fn) => fn.name);
  const importsPath = path.join(workDir, 'hosted-functions.txt');
  fs.writeFileSync(importsPath, `${imports.join('\n')}\n`);
  const linkerArguments = [
    ...archives,
    `--allow-undefined-file=${importsPath}`,
    ...HOSTED_APP_LINKER_ARGUMENTS,
  ];
  return {
    swiftcFlags,
    linkerArguments,
    key: digest(
      swiftcFlags.join('\n'),
      linkerArguments.join('\n'),
      JSON.stringify(header.module),
      ...archives.map((file) => fs.readFileSync(file))
    ),
    libraries,
    notBuilt,
    hosted: {
      interface: header.module,
      program: yield* buildHostProgram(header, input, env, hostLibraries),
    },
  };
}

function readMode(value: string | undefined): CLibraryMode {
  if (value === undefined || value === '') return 'auto';
  if (value === 'auto' || value === 'wasm' || value === 'host') return value;
  throw new CModuleBuildError(`${C_LIBRARY_MODE_ENV} must be auto, wasm or host, not "${value}"`);
}

interface CargoPackage {
  name: string;
  /** File name of the library without `lib` and extension. */
  libraryName: string;
  manifestPath: string;
  workspaceRoot: string;
  /** Its directory and those of the packages on this computer that it depends on. */
  sourceDirs: string[];
}

function* findCargoPackages(
  projectDir: string,
  env: Record<string, string | undefined>
): Steps<CargoPackage[]> {
  const found: CargoPackage[] = [];
  for (const manifestPath of cargoManifestsNear(projectDir)) {
    const { exitCode, stdout, stderr } = yield {
      args: ['cargo', 'metadata', '--no-deps', '--format-version', '1', '--manifest-path', manifestPath],
      cwd: path.dirname(manifestPath),
      env,
    };
    if (exitCode !== 0) throw new CModuleBuildError(`cargo can't read ${manifestPath}:\n${stderr}`);
    const metadata = JSON.parse(stdout) as {
      workspace_root: string;
      packages: Array<{
        name: string;
        manifest_path: string;
        targets: Array<{ name: string; kind: string[] }>;
        dependencies: Array<{ path?: string }>;
      }>;
    };
    const sourceDirsOf = (manifest: string): string[] => {
      const dirs = new Set([path.dirname(manifest)]);
      // The set grows while the loop runs, so this follows dependencies of dependencies.
      for (const dir of dirs) {
        const member = metadata.packages.find((candidate) => path.dirname(candidate.manifest_path) === dir);
        for (const dependency of member?.dependencies ?? []) if (dependency.path) dirs.add(dependency.path);
      }
      return [...dirs].sort();
    };
    for (const { name, manifest_path, targets } of metadata.packages) {
      const library = targets.find((target) => target.kind.some((kind) => /lib$/.test(kind)));
      if (!library) continue;
      found.push({
        name,
        libraryName: library.name.replace(/-/g, '_'),
        manifestPath: manifest_path,
        workspaceRoot: metadata.workspace_root,
        sourceDirs: sourceDirsOf(manifest_path),
      });
    }
  }
  return found;
}

/** The closest `Cargo.toml` above the project, else the topmost ones below its repository's root. */
function cargoManifestsNear(projectDir: string): string[] {
  let repositoryRoot = projectDir;
  for (let dir = projectDir; ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, 'Cargo.toml');
    if (fs.existsSync(manifest)) return [manifest];
    if (fs.existsSync(path.join(dir, '.git'))) {
      repositoryRoot = dir;
      break;
    }
    if (dir === path.dirname(dir)) break;
  }
  const manifests: string[] = [];
  const visit = (dir: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    if (entries.some((entry) => entry.name === 'Cargo.toml')) {
      manifests.push(path.join(dir, 'Cargo.toml'));
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
        visit(path.join(dir, entry.name));
      }
    }
  };
  visit(repositoryRoot);
  return manifests.sort();
}

function cargoTargetDir(input: PrepareCModulesInput): string {
  return path.join(input.workDir, 'cargo');
}

function* buildForWasm(
  cargoPackage: CargoPackage,
  input: PrepareCModulesInput,
  mode: CLibraryMode,
  env: Record<string, string | undefined>
): Steps<string | null> {
  // Finding out again that a package has to be hosted can take as long as compiling most of it.
  const failurePath = path.join(input.workDir, `${cargoPackage.libraryName}.not-for-wasi`);
  const failureKey = mode === 'auto' ? yield* wasiBuildKey(cargoPackage, input, env) : '';
  if (mode === 'auto' && fs.existsSync(failurePath) && fs.readFileSync(failurePath, 'utf8') === failureKey) {
    return null;
  }

  const toolsDir = path.dirname(input.swiftcExec);
  const output = yield* cargoRustc(cargoPackage, input, 'staticlib', ['--target', WASI_TARGET], {
    ...env,
    CC_wasm32_wasip1: path.join(toolsDir, 'clang'),
    AR_wasm32_wasip1: path.join(toolsDir, 'llvm-ar'),
    CFLAGS_wasm32_wasip1: `--sysroot=${input.wasiSysroot}`,
    CXXFLAGS_wasm32_wasip1: `--sysroot=${input.wasiSysroot}`,
  });
  if (output.exitCode === 0) {
    const archive = artifact(output, cargoPackage, '.a');
    if (mode === 'wasm' || !(yield* startsThreads(archive, input, env))) return archive;
  } else if (mode === 'wasm') {
    throw new CModuleBuildError(`${cargoPackage.name} doesn't compile for ${WASI_TARGET}:\n${output.stderr}`);
  }
  fs.writeFileSync(failurePath, failureKey);
  return null;
}

/** Changes with everything that decides whether the package works on WASI: compilers, target and sources. */
function* wasiBuildKey(
  cargoPackage: CargoPackage,
  input: PrepareCModulesInput,
  env: Record<string, string | undefined>
): Steps<string> {
  const rustc = (...args: string[]): Command => ({ args: ['rustc', ...args], cwd: cargoPackage.workspaceRoot, env });
  const version = yield rustc('-vV');
  const targetDir = yield rustc('--print', 'target-libdir', '--target', WASI_TARGET);
  const lockPath = path.join(cargoPackage.workspaceRoot, 'Cargo.lock');
  return digest(
    WASI_TARGET,
    version.stdout,
    String(fs.existsSync(targetDir.stdout.trim())),
    input.swiftcExec,
    input.wasiSysroot,
    fs.existsSync(lockPath) ? fs.readFileSync(lockPath) : '',
    ...cargoPackage.sourceDirs.flatMap(fileStamps)
  );
}

/** Name, size and time of each file below a directory, except for hidden ones and what cargo or npm put there. */
function fileStamps(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.name.startsWith('.') || entry.name === 'target' || entry.name === 'node_modules') return [];
    if (entry.isDirectory()) return fileStamps(file);
    const stats = fs.statSync(file, { throwIfNoEntry: false });
    return stats ? [`${file} ${stats.size} ${stats.mtimeMs}`] : [];
  });
}

/** Linking only what the header's functions reach leaves out threads that the library has but the app can't start. */
function* startsThreads(
  archive: string,
  input: PrepareCModulesInput,
  env: Record<string, string | undefined>
): Steps<boolean> {
  const { module } = yield* readInterface(input, env, [archive], 'wasi');
  const toolsDir = path.dirname(input.swiftcExec);
  const probePath = path.join(input.workDir, 'reachable.wasm');
  const linked = yield {
    args: [
      path.join(toolsDir, 'wasm-ld'),
      '--no-entry',
      '--gc-sections',
      '--allow-undefined',
      ...module.functions.map((fn) => `--export=${fn.name}`),
      archive,
      '-o',
      probePath,
    ],
    cwd: input.workDir,
    env,
  };
  if (linked.exitCode !== 0) throw new CModuleBuildError(`wasm-ld can't link ${archive}:\n${linked.stderr}`);
  const symbols = yield { args: [path.join(toolsDir, 'llvm-nm'), '--demangle', probePath], cwd: input.workDir, env };
  // Rust's std for WASI refuses a new thread without asking pthreads in some versions.
  return /\b(?:pthread_create|thrd_create|std::thread::[\w:]*spawn_unchecked)/.test(symbols.stdout);
}

function* buildForHost(
  cargoPackage: CargoPackage,
  input: PrepareCModulesInput,
  env: Record<string, string | undefined>
): Steps<string> {
  const output = yield* cargoRustc(cargoPackage, input, 'cdylib', [], env);
  if (output.exitCode !== 0) {
    throw new CModuleBuildError(`${cargoPackage.name} doesn't compile:\n${output.stderr}`);
  }
  return artifact(output, cargoPackage, process.platform === 'darwin' ? '.dylib' : '.so');
}

function* cargoRustc(
  cargoPackage: CargoPackage,
  input: PrepareCModulesInput,
  crateType: 'staticlib' | 'cdylib',
  extra: string[],
  env: Record<string, string | undefined>
): Steps<CommandOutput> {
  return yield {
    args: [
      'cargo',
      'rustc',
      // The project is read-only, so cargo mustn't write a new Cargo.lock into it.
      '--locked',
      '--release',
      '--manifest-path',
      cargoPackage.manifestPath,
      '--lib',
      '--crate-type',
      crateType,
      '--message-format=json-render-diagnostics',
      '--target-dir',
      cargoTargetDir(input),
      ...extra,
      // rustc's own stripping can leave a dylib's string table misaligned, and Apple's linker then
      // refuses it: "mis-aligned LINKEDIT string pool" (rustc 1.9x with ld from Xcode 27).
      '--',
      '-C',
      'strip=none',
    ],
    // rustup and cargo take the toolchain and configuration of the directory they run in.
    cwd: cargoPackage.workspaceRoot,
    env,
  };
}

function artifact(output: CommandOutput, cargoPackage: CargoPackage, extension: string): string {
  for (const line of output.stdout.split('\n').reverse()) {
    if (!line.startsWith('{')) continue;
    const message = JSON.parse(line) as { reason: string; manifest_path?: string; filenames?: string[] };
    if (message.reason !== 'compiler-artifact' || message.manifest_path !== cargoPackage.manifestPath) continue;
    const file = message.filenames?.find((name) => name.endsWith(extension));
    if (file) return file;
  }
  throw new CModuleBuildError(`cargo built ${cargoPackage.name} without a ${extension} file`);
}

/** The functions that the module's headers declare and the libraries, built for `platform`, define. */
function* readInterface(
  input: PrepareCModulesInput,
  env: Record<string, string | undefined>,
  libraries: string[],
  platform: NodeJS.Platform | 'wasi'
): Steps<CHeaderInterface> {
  const toolsDir = path.dirname(input.swiftcExec);
  const { includeDirs, modules } = input.cModules;
  // A module map may name headers that are in none of the search directories.
  const headerDirs = [
    ...new Set([...includeDirs, ...modules.flatMap(({ headers }) => headers.map((header) => path.dirname(header)))]),
  ];
  const includes = modules
    .flatMap((module) => module.headers)
    .map((header) => `#include ${JSON.stringify(header)}\n`)
    .join('');
  const probePath = path.join(input.workDir, 'headers.c');
  const syntaxTree: Command = {
    args: [
      path.join(toolsDir, 'clang'),
      '--target=wasm32-unknown-wasip1',
      `--sysroot=${input.wasiSysroot}`,
      ...includeDirs.flatMap((dir) => ['-I', dir]),
      '-fsyntax-only',
      '-Xclang',
      '-ast-dump=json',
      probePath,
    ],
    cwd: input.workDir,
    env,
  };
  fs.writeFileSync(probePath, includes);
  let { exitCode, stdout: tree, stderr } = yield syntaxTree;
  if (exitCode !== 0) throw new CModuleBuildError(`The C headers don't compile:\n${stderr}`);
  const fileContents = new Map<string, Buffer>();
  const lengths = arrayLengthProbe(tree, headerDirs, fileContents);
  if (lengths) {
    fs.writeFileSync(probePath, includes + lengths);
    // A length that doesn't compile here is missing from the tree, and its function then unsupported.
    ({ stdout: tree } = yield syntaxTree);
  }

  const symbols = yield {
    args: [
      path.join(toolsDir, 'llvm-nm'),
      '--extern-only',
      '--defined-only',
      '--format=just-symbols',
      ...(platform === 'linux' ? ['--dynamic'] : []),
      ...libraries,
    ],
    cwd: input.workDir,
    env,
  };
  if (symbols.exitCode !== 0) throw new CModuleBuildError(`llvm-nm can't read the libraries:\n${symbols.stderr}`);
  // Mach-O puts an underscore in front of every C name.
  const prefix = platform === 'darwin' ? '_' : '';
  const defined = new Set(symbols.stdout.split('\n').map((symbol) => symbol.trim()));
  return parseCHeaderInterface(tree, headerDirs, (name) => defined.has(prefix + name), fileContents);
}

function* buildHostProgram(
  header: CHeaderInterface,
  input: PrepareCModulesInput,
  env: Record<string, string | undefined>,
  hostLibraries: string[]
): Steps<CModuleHostProgram> {
  const headers = input.cModules.modules.flatMap((module) => module.headers);
  const source = generateCModuleHostSource(header, headers);
  const name = `host-${digest(source, hostLibraries.join('\n')).slice(0, 16)}`;
  const sourcePath = path.join(input.workDir, `${name}.c`);
  const executablePath = path.join(input.workDir, name);
  const containerDir = path.join(input.workDir, 'container');
  fs.mkdirSync(containerDir, { recursive: true });
  if (fs.existsSync(executablePath)) return { executablePath, containerDir };

  fs.writeFileSync(sourcePath, source);
  const unfinished = `${executablePath}.${process.pid}`;
  const compiled = yield {
    args: [
      'cc',
      '-w',
      '-O1',
      '-pthread',
      ...input.cModules.includeDirs.flatMap((dir) => ['-I', dir]),
      sourcePath,
      ...hostLibraries.flatMap((library) => [library, `-Wl,-rpath,${path.dirname(library)}`]),
      '-o',
      unfinished,
    ],
    cwd: input.workDir,
    env,
  };
  if (compiled.exitCode !== 0) {
    throw new CModuleBuildError(`The host program for the C modules doesn't compile:\n${compiled.stderr}`);
  }
  fs.renameSync(unfinished, executablePath);
  return { executablePath, containerDir };
}

function digest(...parts: Array<string | Uint8Array>): string {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part).update('\0');
  return hash.digest('hex');
}
