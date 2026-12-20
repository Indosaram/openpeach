#!/usr/bin/env bun
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "..", "..");
const RUNNER = join(REPO_ROOT, "scripts", "run-tlc.mjs");
const DEFAULT_CACHE_DIR = join(REPO_ROOT, ".cache", "tla");

const COUNTER_TLA = `---- MODULE Counter ----
EXTENDS Naturals

VARIABLE count

Init == count = 0

Next ==
    \\/ (count < 3 /\\ count' = count + 1)
    \\/ (count = 3 /\\ UNCHANGED count)

Spec == Init /\\ [][Next]_count

ValidBound == count <= 3
MutantBound == count <= 2
====
`;

const VALID_CFG = `SPECIFICATION Spec
INVARIANT ValidBound
`;

const MUTANT_CFG = `SPECIFICATION Spec
INVARIANT MutantBound
`;

function runTlc(args, envOverrides = {}) {
  return spawnSync("bun", [RUNNER, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { ...process.env, ...envOverrides },
  });
}

function main() {
  const workDir = mkdtempSync(join(tmpdir(), "openpeach-tlc-check-"));
  const badCacheDir = mkdtempSync(join(tmpdir(), "openpeach-tlc-badcache-"));

  try {
    const specFile = join(workDir, "Counter.tla");
    const validCfg = join(workDir, "CounterValid.cfg");
    const mutantCfg = join(workDir, "CounterMutant.cfg");

    writeFileSync(specFile, COUNTER_TLA, "utf8");
    writeFileSync(validCfg, VALID_CFG, "utf8");
    writeFileSync(mutantCfg, MUTANT_CFG, "utf8");

    // (a) Valid invariant passes with exit 0
    console.log("[check 1/3] Valid invariant (count <= 3)...");
    const passRes = runTlc([specFile, "--config", validCfg, "--workers", "1"]);
    console.log(`  exit code: ${passRes.status}`);
    if (passRes.status !== 0) {
      console.error("STDOUT:", passRes.stdout);
      console.error("STDERR:", passRes.stderr);
    }
    assert.equal(passRes.status, 0, "Expected valid invariant check to exit 0");
    assert.match(
      passRes.stdout,
      /Model checking completed\. No error has been found\./,
      "Expected TLC success confirmation in stdout",
    );
    console.log("  PASS: TLC confirmed no invariant violation.");

    // (b) Violated invariant mutant fails with non-zero TLC exit code (12) and counterexample
    console.log("[check 2/3] Violated invariant mutant (count <= 2)...");
    const failRes = runTlc([specFile, "--config", mutantCfg, "--workers", "1"]);
    console.log(`  exit code: ${failRes.status}`);
    assert.notEqual(failRes.status, 0, "Expected mutant invariant check to fail");
    assert.equal(failRes.status, 12, `Expected TLC exit code 12, got ${failRes.status}`);
    const mutantOutput = `${failRes.stdout}\n${failRes.stderr}`;
    assert.match(
      mutantOutput,
      /Invariant MutantBound is violated\./,
      "Expected violated invariant name in TLC output",
    );
    assert.match(
      mutantOutput,
      /count = 3/,
      "Expected counterexample state showing count = 3",
    );
    console.log("  PASS: TLC exited 12 and reported MutantBound violation with count = 3.");

    // (c) Corrupted JAR SHA-256 checksum is rejected with non-zero exit code
    console.log("[check 3/3] Corrupted JAR SHA-256 checksum rejection...");
    const cachedTlaJar = join(DEFAULT_CACHE_DIR, "tla2tools.jar");
    const cachedModulesJar = join(DEFAULT_CACHE_DIR, "CommunityModules-deps.jar");
    assert.ok(existsSync(cachedTlaJar), "Expected tla2tools.jar in default cache dir");
    assert.ok(
      existsSync(cachedModulesJar),
      "Expected CommunityModules-deps.jar in default cache dir",
    );
    writeFileSync(join(badCacheDir, "tla2tools.jar"), "corrupted-jar-bytes", "utf8");
    copyFileSync(cachedModulesJar, join(badCacheDir, "CommunityModules-deps.jar"));

    const badRes = runTlc([specFile, "--config", validCfg], {
      OPENPEACH_TLA_CACHE_DIR: badCacheDir,
    });
    console.log(`  exit code: ${badRes.status}`);
    assert.notEqual(badRes.status, 0, "Expected corrupted JAR checksum to exit non-zero");
    assert.match(
      badRes.stderr,
      /SHA-256 checksum mismatch/,
      "Expected SHA-256 checksum mismatch message on stderr",
    );
    console.log("  PASS: Runner rejected corrupted JAR SHA-256 before executing java.");

    // Ensure no leftover states/ directory in repo root or temp spec dir
    assert.equal(
      existsSync(join(REPO_ROOT, "states")),
      false,
      "Expected no states/ directory polluting repo root",
    );
    assert.equal(
      existsSync(join(workDir, "states")),
      false,
      "Expected no states/ directory in temp spec dir",
    );

    console.log("All run-tlc self-proving checks PASSED.");
  } finally {
    rmSync(workDir, { recursive: true, force: true });
    rmSync(badCacheDir, { recursive: true, force: true });
  }
}

main();
