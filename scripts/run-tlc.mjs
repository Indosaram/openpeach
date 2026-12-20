#!/usr/bin/env bun
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "..");

const DEFAULT_CACHE_DIR = join(REPO_ROOT, ".cache", "tla");

const ARTIFACTS = [
  {
    name: "tla2tools.jar",
    url: "https://github.com/tlaplus/tlaplus/releases/download/v1.8.0/tla2tools.jar",
    sha256: "b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7",
  },
  {
    name: "CommunityModules-deps.jar",
    url: "https://github.com/tlaplus/CommunityModules/releases/download/202612160103/CommunityModules-deps.jar",
    sha256: "60d010f11a2711cd9848d52add7cee0493e235e6b67f00b078c594626cf48eb8",
  },
];

const MIN_JAVA_MAJOR = 17;

function usage() {
  return (
    "Usage: bun scripts/run-tlc.mjs <spec.tla> " +
    "[--config <spec.cfg>] [--trace <trace.ndjson>] [--workers <n>]"
  );
}

function parseArgs(argv) {
  let specPath = null;
  let configPath = null;
  let tracePath = null;
  let workers = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    } else if (arg === "--config") {
      const next = argv[++i];
      if (!next || next.startsWith("--")) {
        throw new Error(`Missing value for --config.\n${usage()}`);
      }
      configPath = next;
    } else if (arg.startsWith("--config=")) {
      configPath = arg.slice("--config=".length);
      if (!configPath) {
        throw new Error(`Empty value for --config.\n${usage()}`);
      }
    } else if (arg === "--trace") {
      const next = argv[++i];
      if (!next || next.startsWith("--")) {
        throw new Error(`Missing value for --trace.\n${usage()}`);
      }
      tracePath = next;
    } else if (arg.startsWith("--trace=")) {
      tracePath = arg.slice("--trace=".length);
      if (!tracePath) {
        throw new Error(`Empty value for --trace.\n${usage()}`);
      }
    } else if (arg === "--workers") {
      const next = argv[++i];
      if (!next || next.startsWith("--")) {
        throw new Error(`Missing value for --workers.\n${usage()}`);
      }
      workers = next;
    } else if (arg.startsWith("--workers=")) {
      workers = arg.slice("--workers=".length);
      if (!workers) {
        throw new Error(`Empty value for --workers.\n${usage()}`);
      }
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}\n${usage()}`);
    } else if (specPath === null) {
      specPath = arg;
    } else {
      throw new Error(`Unexpected extra argument: ${arg}\n${usage()}`);
    }
  }

  if (!specPath) {
    throw new Error(`Missing required <spec.tla> argument.\n${usage()}`);
  }

  if (workers !== null) {
    if (workers !== "auto" && (!/^\d+$/.test(workers) || Number(workers) < 1)) {
      throw new Error(
        `Invalid --workers value "${workers}". Expected a positive integer or "auto".`,
      );
    }
  }

  return { specPath, configPath, tracePath, workers };
}

function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

function verifyJava() {
  const res = spawnSync("java", ["-version"], { encoding: "utf8" });
  if (res.error || res.status !== 0) {
    const detail = res.error ? res.error.message : (res.stderr || res.stdout).trim();
    throw new Error(
      `Java ${MIN_JAVA_MAJOR}+ is required to run TLC, but "java -version" failed${detail ? `: ${detail}` : "."}`,
    );
  }
  const output = `${res.stderr || ""}\n${res.stdout || ""}`;
  const match = output.match(/version\s+"(\d+)(?:\.(\d+))?/i);
  if (!match) {
    throw new Error(
      `Unable to parse Java version from "java -version" output: ${output.trim()}`,
    );
  }
  const first = Number(match[1]);
  const major = first === 1 ? Number(match[2] ?? 0) : first;
  if (!Number.isFinite(major) || major < MIN_JAVA_MAJOR) {
    throw new Error(
      `Java ${MIN_JAVA_MAJOR}+ is required to run TLC, found Java ${major} (${output.trim().split("\n")[0]}).`,
    );
  }
}

function verifyChecksum(filePath, expectedSha256, label) {
  const actual = sha256File(filePath);
  if (actual !== expectedSha256) {
    throw new Error(
      `SHA-256 checksum mismatch for ${label} (${filePath}):\n` +
        `  expected: ${expectedSha256}\n` +
        `  actual:   ${actual}`,
    );
  }
}

async function ensureArtifact(artifact, cacheDir) {
  const destPath = join(cacheDir, artifact.name);
  if (existsSync(destPath)) {
    // Always verify cached file strictly before use; never silently overwrite corruption.
    verifyChecksum(destPath, artifact.sha256, artifact.name);
    return destPath;
  }

  mkdirSync(cacheDir, { recursive: true });
  const tmpPath = join(cacheDir, `.${artifact.name}.${process.pid}.${Date.now()}.tmp`);
  try {
    const response = await fetch(artifact.url, { redirect: "follow" });
    if (!response.ok) {
      throw new Error(
        `Failed to download ${artifact.name} from ${artifact.url}: HTTP ${response.status} ${response.statusText}`,
      );
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    writeFileSync(tmpPath, bytes);
    verifyChecksum(tmpPath, artifact.sha256, artifact.name);
    renameSync(tmpPath, destPath);
    return destPath;
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

async function main() {
  const { specPath, configPath, tracePath, workers } = parseArgs(process.argv.slice(2));

  const absSpecPath = resolve(specPath);
  if (!existsSync(absSpecPath)) {
    throw new Error(`Spec file not found: ${absSpecPath}`);
  }
  if (extname(absSpecPath) !== ".tla") {
    throw new Error(`Spec file must have .tla extension: ${absSpecPath}`);
  }

  let absConfigPath = null;
  if (configPath !== null) {
    absConfigPath = resolve(configPath);
    if (!existsSync(absConfigPath)) {
      throw new Error(`Config file not found: ${absConfigPath}`);
    }
  } else {
    const siblingCfg = join(
      dirname(absSpecPath),
      `${basename(absSpecPath, ".tla")}.cfg`,
    );
    if (existsSync(siblingCfg)) {
      absConfigPath = siblingCfg;
    }
  }

  let absTracePath = null;
  if (tracePath !== null) {
    absTracePath = resolve(tracePath);
    if (!existsSync(absTracePath)) {
      throw new Error(`Trace file not found: ${absTracePath}`);
    }
  }

  verifyJava();

  const cacheDir = resolve(process.env.OPENPEACH_TLA_CACHE_DIR || DEFAULT_CACHE_DIR);
  const jarPaths = [];
  for (const artifact of ARTIFACTS) {
    jarPaths.push(await ensureArtifact(artifact, cacheDir));
  }

  const metadir = mkdtempSync(join(tmpdir(), "openpeach-tlc-meta-"));
  try {
    const cp = jarPaths.join(delimiter);
    const javaArgs = [];
    if (absTracePath !== null) {
      javaArgs.push(`-DJSON=${absTracePath}`);
    }
    javaArgs.push("-cp", cp, "tlc2.TLC", "-metadir", metadir);
    if (workers !== null) {
      javaArgs.push("-workers", workers);
    }
    if (absConfigPath !== null) {
      javaArgs.push("-config", absConfigPath);
    }
    javaArgs.push(absSpecPath);

    const env = { ...process.env };
    if (absTracePath !== null) {
      env.TLA_TRACE_FILE = absTracePath;
    }

    const result = spawnSync("java", javaArgs, {
      stdio: "inherit",
      env,
      cwd: dirname(absSpecPath),
    });

    if (result.error) {
      throw new Error(`Failed to invoke java TLC process: ${result.error.message}`);
    }

    process.exitCode = result.status ?? 1;
  } finally {
    rmSync(metadir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`[run-tlc] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
