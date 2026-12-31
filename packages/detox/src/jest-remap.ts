/**
 * OpenPeach Detox — Jest Remapping, Suite Discovery & Starter Scaffolding
 *
 * Enables drop-in execution of existing Detox Jest suites (`openpeach test e2e/ --app 8081`)
 * by generating a standalone OpenPeach Detox shim module and a remapped Jest config that
 * routes `^detox$` imports and the Jest test environment to OpenPeach without invoking native
 * Xcode / Detox servers.
 */

import { spawn as cpSpawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface DiscoveredDetoxSuite {
  cwd: string;
  found: boolean;
  targetDir: string | null;
  targetFile: string | null;
  configPath: string | null;
  configSource:
    | 'openpeach-detox'
    | 'peach-detox'
    | 'suite-jest'
    | 'project-jest'
    | 'none';
  testFiles: string[];
}

export interface DetoxShimOptions {
  /** Optional app URL / port forwarded to the shim via default fallback. */
  appUrl?: string;
  /** Optional explicit absolute path to packages/detox/src/index.ts. */
  detoxModulePath?: string;
}

export interface GeneratedDetoxShim {
  outDir: string;
  cjsPath: string;
  mjsPath: string;
  envPath: string;
  bunPreloadPath: string;
}

export interface RemappedJestConfigOptions {
  /** Project root directory for resolving relative config fields. */
  rootDir?: string;
  /** Generated Jest test environment path. Defaults to 'node'. */
  testEnvironmentPath?: string;
  /** Optional testPathPattern / target directory override. */
  roots?: string[];
  /** Extra moduleNameMapper entries to apply on top of user config. */
  extraModuleNameMapper?: Record<string, string>;
}

export interface RemappedJestConfigResult {
  outPath: string;
  shimPath: string;
  baseConfigPath: string | null;
  testEnvironment: string;
  configSource: string;
}

export interface ScaffoldDetoxOptions {
  force?: boolean;
  appUrl?: string;
}

export interface ScaffoldDetoxResult {
  projectDir: string;
  configPath: string;
  exampleTestPath: string;
  created: string[];
  skipped: string[];
}

export interface DetoxTestCaseResult {
  name: string;
  status: 'passed' | 'failed' | 'skipped';
  durationMs?: number;
  error?: string;
}

export interface DetoxSuiteResult {
  passed: boolean;
  exitCode: number;
  runner: 'jest' | 'bun';
  suiteDir: string | null;
  configPath: string | null;
  remappedConfigPath: string;
  shimPath: string;
  durationMs: number;
  totalTests: number;
  passedTests: number;
  failedTests: number;
  skippedTests: number;
  stdout: string;
  stderr: string;
  testResults: DetoxTestCaseResult[];
}

export interface DetoxSpawnResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type DetoxProcessSpawner = (
  command: string[],
  options: { cwd: string; env: Record<string, string | undefined> }
) => Promise<DetoxSpawnResult>;

export interface RunDetoxJestSuiteOptions {
  cwd: string;
  target?: string;
  app?: string | number;
  config?: string;
  testNamePattern?: string;
  watch?: boolean;
  runner?: 'auto' | 'jest' | 'bun';
  allowBunFallback?: boolean;
  outDir?: string;
  env?: Record<string, string>;
  spawn?: DetoxProcessSpawner;
}

const TEST_FILE_PATTERN = /\.(?:test|spec|e2e)\.(?:[cm]?[jt]sx?)$/i;

const OPENPEACH_CONFIG_CANDIDATES = [
  'openpeach-detox.config.cjs',
  'openpeach-detox.config.js',
  'openpeach-detox.config.mjs',
  'openpeach-detox.config.json',
];

const PEACH_CONFIG_CANDIDATES = [
  'peach-detox.config.cjs',
  'peach-detox.config.js',
  'peach-detox.config.mjs',
  'peach-detox.config.json',
];

const JEST_CONFIG_CANDIDATES = [
  'jest.config.cjs',
  'jest.config.js',
  'jest.config.mjs',
  'jest.config.ts',
  'jest.config.json',
];

function isExistingDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isExistingFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function collectTestFiles(dir: string, out: string[] = []): string[] {
  if (!isExistingDir(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTestFiles(full, out);
    } else if (entry.isFile() && TEST_FILE_PATTERN.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function firstExistingFile(dir: string, names: readonly string[]): string | null {
  for (const name of names) {
    const candidate = path.join(dir, name);
    if (isExistingFile(candidate)) return candidate;
  }
  return null;
}

/**
 * Discovers a Detox test suite directory/file and matching Jest / OpenPeach-Detox config.
 *
 * Search order for suite directory when `targetArg` is omitted:
 * 1. `OPENPEACH_TEST_DIR` / `PEACH_TEST_DIR` environment variables
 * 2. `e2e/`
 * 3. `test/e2e/`
 * 4. `detox/`
 *
 * Search order for config file:
 * 1. `openpeach-detox.config.*` (cwd, then suite dir)
 * 2. `peach-detox.config.*` (cwd, then suite dir)
 * 3. `<suiteDir>/jest.config.*` or `e2e/jest.config.*`
 * 4. `<cwd>/jest.config.*`
 */
export function discoverDetoxSuite(
  cwd: string,
  targetArg?: string,
  env: Record<string, string | undefined> = process.env
): DiscoveredDetoxSuite {
  const resolvedCwd = path.resolve(cwd);
  let targetDir: string | null = null;
  let targetFile: string | null = null;

  if (targetArg && targetArg.trim().length > 0) {
    const resolvedTarget = path.resolve(resolvedCwd, targetArg);
    if (isExistingFile(resolvedTarget)) {
      targetFile = resolvedTarget;
      targetDir = path.dirname(resolvedTarget);
    } else if (isExistingDir(resolvedTarget)) {
      targetDir = resolvedTarget;
    } else {
      targetDir = resolvedTarget;
    }
  } else {
    const envDir = env.OPENPEACH_TEST_DIR || env.PEACH_TEST_DIR;
    const candidates: string[] = [];
    if (envDir && envDir.trim().length > 0) {
      candidates.push(path.resolve(resolvedCwd, envDir.trim()));
    }
    candidates.push(
      path.join(resolvedCwd, 'e2e'),
      path.join(resolvedCwd, 'test', 'e2e'),
      path.join(resolvedCwd, 'detox')
    );
    for (const candidate of candidates) {
      if (isExistingDir(candidate)) {
        targetDir = candidate;
        break;
      }
      if (isExistingFile(candidate)) {
        targetFile = candidate;
        targetDir = path.dirname(candidate);
        break;
      }
    }
  }

  let configPath: string | null = null;
  let configSource: DiscoveredDetoxSuite['configSource'] = 'none';

  const openpeachInCwd = firstExistingFile(resolvedCwd, OPENPEACH_CONFIG_CANDIDATES);
  const openpeachInSuite =
    targetDir && targetDir !== resolvedCwd
      ? firstExistingFile(targetDir, OPENPEACH_CONFIG_CANDIDATES)
      : null;

  if (openpeachInCwd || openpeachInSuite) {
    configPath = openpeachInCwd ?? openpeachInSuite;
    configSource = 'openpeach-detox';
  } else {
    const peachInCwd = firstExistingFile(resolvedCwd, PEACH_CONFIG_CANDIDATES);
    const peachInSuite =
      targetDir && targetDir !== resolvedCwd
        ? firstExistingFile(targetDir, PEACH_CONFIG_CANDIDATES)
        : null;
    if (peachInCwd || peachInSuite) {
      configPath = peachInCwd ?? peachInSuite;
      configSource = 'peach-detox';
    } else {
      const suiteJest = targetDir ? firstExistingFile(targetDir, JEST_CONFIG_CANDIDATES) : null;
      const e2eJest = firstExistingFile(path.join(resolvedCwd, 'e2e'), JEST_CONFIG_CANDIDATES);
      if (suiteJest || e2eJest) {
        configPath = suiteJest ?? e2eJest;
        configSource = 'suite-jest';
      } else {
        const projectJest = firstExistingFile(resolvedCwd, JEST_CONFIG_CANDIDATES);
        if (projectJest) {
          configPath = projectJest;
          configSource = 'project-jest';
        }
      }
    }
  }

  const testFiles = targetFile
    ? [targetFile]
    : targetDir && isExistingDir(targetDir)
      ? collectTestFiles(targetDir)
      : [];

  const found = Boolean(
    targetFile || (targetDir && isExistingDir(targetDir)) || configPath !== null
  );

  return {
    cwd: resolvedCwd,
    found,
    targetDir,
    targetFile,
    configPath,
    configSource,
    testFiles,
  };
}

/**
 * Generates standalone CJS + ESM Detox shim modules, a Jest test environment,
 * and a Bun preload script in `outDir`.
 */
export function generateDetoxShimModule(
  outDir: string,
  options: DetoxShimOptions = {}
): GeneratedDetoxShim {
  const resolvedOutDir = path.resolve(outDir);
  fs.mkdirSync(resolvedOutDir, { recursive: true });

  const cjsPath = path.join(resolvedOutDir, 'detox-shim.cjs');
  const mjsPath = path.join(resolvedOutDir, 'detox-shim.mjs');
  const envPath = path.join(resolvedOutDir, 'detox-jest-environment.cjs');
  const bunPreloadPath = path.join(resolvedOutDir, 'detox-bun-preload.mjs');
  const defaultAppUrl = options.appUrl ?? '';

  const cjsSource = `'use strict';
// Auto-generated by @openpeach/detox (jest-remap.ts)
// Exports Detox-compatible { by, element, expect, waitFor, device } backed by OpenPeach.

const DEFAULT_APP_URL = ${JSON.stringify(defaultAppUrl)};

function serializeMatcherValue(val) {
  if (val instanceof RegExp) {
    return { __regex: true, source: val.source, flags: val.flags };
  }
  return val;
}

function makeFallbackMatcher(spec) {
  return {
    ...spec,
    and(other) {
      return makeFallbackMatcher({ kind: 'and', left: spec, right: other });
    },
    withAncestor(ancestor) {
      return makeFallbackMatcher({ kind: 'withAncestor', base: spec, ancestor });
    },
    withDescendant(descendant) {
      return makeFallbackMatcher({ kind: 'withDescendant', base: spec, descendant });
    },
  };
}

function createBridgeDriver() {
  const appUrl = process.env.OPENPEACH_APP_URL || DEFAULT_APP_URL;

  async function rpc(op, payload) {
    if (!appUrl) {
      throw new Error(
        'OpenPeach Detox shim: no active driver attached (set globalThis.__OPENPEACH_DETOX_DRIVER__ or pass --app <port|url>).'
      );
    }
    const base = appUrl.replace(/\\/+$/, '');
    const res = await fetch(base + '/__openpeach__/detox', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op, payload }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error('OpenPeach Detox bridge error (' + res.status + '): ' + text);
    }
    const body = await res.json().catch(() => ({}));
    if (body && body.error) {
      throw new Error(String(body.error));
    }
    return body ? body.result : undefined;
  }

  const by = {
    id: (v) => makeFallbackMatcher({ kind: 'id', value: serializeMatcherValue(v) }),
    text: (v) => makeFallbackMatcher({ kind: 'text', value: serializeMatcherValue(v) }),
    label: (v) => makeFallbackMatcher({ kind: 'label', value: serializeMatcherValue(v) }),
    role: (v) => makeFallbackMatcher({ kind: 'role', value: v }),
    type: (v) => makeFallbackMatcher({ kind: 'type', value: v }),
    traits: (v) => makeFallbackMatcher({ kind: 'traits', value: Array.isArray(v) ? [...v] : [v] }),
  };

  function makeElement(matcher, index) {
    const ref = { matcher, index };
    return {
      matcher,
      index,
      atIndex: (i) => makeElement(matcher, i),
      tap: (pt) => rpc('element.tap', { ...ref, point: pt }),
      tapAtPoint: (pt) => rpc('element.tapAtPoint', { ...ref, point: pt }),
      multiTap: (times) => rpc('element.multiTap', { ...ref, times }),
      longPress: (durationMs) => rpc('element.longPress', { ...ref, durationMs }),
      longPressAndDrag: (durationMs, startX, startY, targetEl, endX, endY) =>
        rpc('element.longPressAndDrag', {
          ...ref,
          durationMs,
          startX,
          startY,
          target: { matcher: targetEl.matcher, index: targetEl.index },
          endX,
          endY,
        }),
      typeText: (text) => rpc('element.typeText', { ...ref, text }),
      replaceText: (text) => rpc('element.replaceText', { ...ref, text }),
      clearText: () => rpc('element.clearText', ref),
      scroll: (pixels, direction) => rpc('element.scroll', { ...ref, pixels, direction }),
      scrollTo: (edge) => rpc('element.scrollTo', { ...ref, edge }),
      swipe: (direction, speed, percentage) =>
        rpc('element.swipe', { ...ref, direction, speed, percentage }),
      pinch: (scale, speed, angle) => rpc('element.pinch', { ...ref, scale, speed, angle }),
      rotate: (radians, speed) => rpc('element.rotate', { ...ref, radians, speed }),
      adjustSliderToPosition: (position) =>
        rpc('element.adjustSliderToPosition', { ...ref, position }),
      takeScreenshot: (name) => rpc('element.takeScreenshot', { ...ref, name }),
      getAttributes: () => rpc('element.getAttributes', ref),
    };
  }

  function makeExpect(target, negated) {
    const call = (assertion, args) =>
      rpc('expect', {
        matcher: target.matcher,
        index: target.index,
        assertion,
        args: args.map(serializeMatcherValue),
        negated,
      });
    const api = {
      toExist: () => call('toExist', []),
      toNotExist: () => call('toNotExist', []),
      toBeVisible: (percent) => call('toBeVisible', percent !== undefined ? [percent] : []),
      toBeNotVisible: () => call('toBeNotVisible', []),
      toHaveText: (t) => call('toHaveText', [t]),
      toNotHaveText: (t) => call('toNotHaveText', [t]),
      toHaveId: (id) => call('toHaveId', [id]),
      toNotHaveId: (id) => call('toNotHaveId', [id]),
      toHaveLabel: (l) => call('toHaveLabel', [l]),
      toNotHaveLabel: (l) => call('toNotHaveLabel', [l]),
      toHaveAccessibilityRole: (r) => call('toHaveAccessibilityRole', [r]),
      toBeEnabled: () => call('toBeEnabled', []),
      toHaveValue: (v) => call('toHaveValue', [v]),
      toNotHaveValue: (v) => call('toNotHaveValue', [v]),
      toBeFocused: () => call('toBeFocused', []),
      toBeNotFocused: () => call('toBeNotFocused', []),
      toHaveSliderPosition: (pos, tol) =>
        call('toHaveSliderPosition', tol !== undefined ? [pos, tol] : [pos]),
      toHaveToggleValue: (val) => call('toHaveToggleValue', [val]),
      get not() {
        return makeExpect(target, !negated);
      },
    };
    return api;
  }

  function makeWaitFor(target, negated) {
    const makeAction = (assertion, args) => ({
      withTimeout: (timeoutMs) =>
        rpc('waitFor.withTimeout', {
          matcher: target.matcher,
          index: target.index,
          assertion,
          args: args.map(serializeMatcherValue),
          negated,
          timeoutMs,
        }),
      whileElement: (scrollMatcher) => ({
        scroll: (pixels, direction) =>
          rpc('waitFor.whileElement.scroll', {
            matcher: target.matcher,
            index: target.index,
            assertion,
            args: args.map(serializeMatcherValue),
            negated,
            scrollMatcher,
            pixels,
            direction,
          }),
      }),
    });
    return {
      toExist: () => makeAction('toExist', []),
      toNotExist: () => makeAction('toNotExist', []),
      toBeVisible: (percent) => makeAction('toBeVisible', percent !== undefined ? [percent] : []),
      toBeNotVisible: () => makeAction('toBeNotVisible', []),
      toHaveText: (t) => makeAction('toHaveText', [t]),
      toNotHaveText: (t) => makeAction('toNotHaveText', [t]),
      toHaveValue: (v) => makeAction('toHaveValue', [v]),
      toNotHaveValue: (v) => makeAction('toNotHaveValue', [v]),
      toHaveLabel: (l) => makeAction('toHaveLabel', [l]),
      toNotHaveLabel: (l) => makeAction('toNotHaveLabel', [l]),
      toHaveId: (id) => makeAction('toHaveId', [id]),
      toNotHaveId: (id) => makeAction('toNotHaveId', [id]),
      toBeFocused: () => makeAction('toBeFocused', []),
      toBeNotFocused: () => makeAction('toBeNotFocused', []),
      get not() {
        return makeWaitFor(target, !negated);
      },
    };
  }

  const device = {
    launchApp: (opts) => rpc('device.launchApp', opts || {}),
    relaunchApp: (opts) => rpc('device.relaunchApp', opts || {}),
    reloadReactNative: () => rpc('device.reloadReactNative', {}),
    terminateApp: () => rpc('device.terminateApp', {}),
    openURL: (opts) => rpc('device.openURL', opts || {}),
    takeScreenshot: (name) => rpc('device.takeScreenshot', { name }),
    takeScreenshotFast: (name) => rpc('device.takeScreenshotFast', { name }),
    getPlatform: () => process.env.OPENPEACH_PLATFORM || 'ios',
    pressBack: () => rpc('device.pressBack', {}),
    setLocation: (lat, lon) => rpc('device.setLocation', { lat, lon }),
    sendToHome: () => rpc('device.sendToHome', {}),
    setOrientation: (orientation) => rpc('device.setOrientation', { orientation }),
    installApp: () => rpc('device.installApp', {}),
    uninstallApp: () => rpc('device.uninstallApp', {}),
    shake: () => rpc('device.shake', {}),
    setURLBlacklist: (urls) => rpc('device.setURLBlacklist', { urls: Array.isArray(urls) ? urls : [] }),
    setStatusBar: (flags) => rpc('device.setStatusBar', { flags: flags || {} }),
    resetStatusBar: () => rpc('device.resetStatusBar', {}),
    setBiometricEnrollment: (enrolled) => rpc('device.setBiometricEnrollment', { enrolled: Boolean(enrolled) }),
    matchFace: () => rpc('device.matchFace', {}),
    unmatchFace: () => rpc('device.unmatchFace', {}),
    matchFinger: () => rpc('device.matchFinger', {}),
    unmatchFinger: () => rpc('device.unmatchFinger', {}),
    sendUserNotification: (params) => rpc('device.sendUserNotification', params || {}),
    disableSynchronization: () => rpc('device.disableSynchronization', {}),
    enableSynchronization: () => rpc('device.enableSynchronization', {}),
  };

  return {
    by,
    element: (matcher) => makeElement(matcher, undefined),
    expect: (target) => makeExpect(target, false),
    waitFor: (target) => makeWaitFor(target, false),
    device,
  };
}

let activeDriver = null;
const bridgeDriver = createBridgeDriver();

function resolveDriver() {
  if (activeDriver) return activeDriver;
  if (globalThis.__OPENPEACH_DETOX_DRIVER__) return globalThis.__OPENPEACH_DETOX_DRIVER__;
  return bridgeDriver;
}

function __setDriver(driver) {
  activeDriver = driver || null;
  if (driver) {
    globalThis.__OPENPEACH_DETOX_DRIVER__ = driver;
  }
}

function __getDriver() {
  return resolveDriver();
}

const by = new Proxy(
  {},
  {
    get(_t, prop) {
      return (...args) => resolveDriver().by[prop](...args);
    },
  }
);

function element(matcher) {
  return resolveDriver().element(matcher);
}

function expect(target) {
  return resolveDriver().expect(target);
}

function waitFor(target) {
  return resolveDriver().waitFor(target);
}

const device = new Proxy(
  {},
  {
    get(_t, prop) {
      const target = resolveDriver().device;
      const val = target[prop];
      return typeof val === 'function' ? val.bind(target) : val;
    },
  }
);

async function init() {}
async function cleanup() {}

const exported = {
  by,
  element,
  expect,
  waitFor,
  device,
  init,
  cleanup,
  __setDriver,
  __getDriver,
};
exported.default = exported;

module.exports = exported;
`;

  const mjsSource = `// Auto-generated by @openpeach/detox (jest-remap.ts)
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const shim = require(${JSON.stringify(cjsPath)});

export const by = shim.by;
export const element = shim.element;
export const expect = shim.expect;
export const waitFor = shim.waitFor;
export const device = shim.device;
export const init = shim.init;
export const cleanup = shim.cleanup;
export const __setDriver = shim.__setDriver;
export const __getDriver = shim.__getDriver;
export default shim;
`;

  const envSource = `'use strict';
// Auto-generated OpenPeach Jest Environment replacing Detox native testEnvironment.
const shim = require(${JSON.stringify(cjsPath)});

let BaseEnv;
try {
  BaseEnv = require('jest-environment-node').TestEnvironment || require('jest-environment-node');
} catch {
  BaseEnv = class MinimalNodeEnvironment {
    constructor(config) {
      this.config = config;
      this.global = globalThis;
    }
    async setup() {}
    async teardown() {}
    getVmContext() { return null; }
  };
}

function isDetoxExpectTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (
    target.matcher &&
    typeof target.matcher === 'object' &&
    typeof target.matcher.kind === 'string'
  ) {
    return true;
  }
  return typeof target.kind === 'string' && typeof target.and === 'function';
}

class OpenPeachDetoxEnvironment extends BaseEnv {
  async setup() {
    if (super.setup) {
      await super.setup();
    }
    this.global.by = shim.by;
    this.global.element = shim.element;
    const origExpect = this.global.expect;
    if (typeof origExpect === 'function') {
      this.global.expect = new Proxy(origExpect, {
        apply(target, thisArg, argArray) {
          if (argArray.length > 0 && isDetoxExpectTarget(argArray[0])) {
            return shim.expect(argArray[0]);
          }
          return Reflect.apply(target, thisArg, argArray);
        },
      });
    } else {
      this.global.expect = shim.expect;
    }
    this.global.waitFor = shim.waitFor;
    this.global.device = shim.device;
    this.global.__OPENPEACH_DETOX_SHIM__ = shim;
  }

  async teardown() {
    if (super.teardown) {
      await super.teardown();
    }
  }
}

module.exports = OpenPeachDetoxEnvironment;
module.exports.default = OpenPeachDetoxEnvironment;
`;

  const bunPreloadSource = `// Auto-generated Bun preload for remapping 'detox' imports to OpenPeach
import { plugin } from 'bun';
import shim from ${JSON.stringify(pathToFileURL(mjsPath).href)};

globalThis.by = shim.by;
globalThis.element = shim.element;
globalThis.waitFor = shim.waitFor;
globalThis.device = shim.device;
globalThis.__OPENPEACH_DETOX_SHIM__ = shim;

plugin({
  name: 'openpeach-detox-remap',
  setup(build) {
    build.onResolve({ filter: /^detox$/ }, () => ({
      path: ${JSON.stringify(mjsPath)},
    }));
  },
});
`;

  fs.writeFileSync(cjsPath, cjsSource, 'utf8');
  fs.writeFileSync(mjsPath, mjsSource, 'utf8');
  fs.writeFileSync(envPath, envSource, 'utf8');
  fs.writeFileSync(bunPreloadPath, bunPreloadSource, 'utf8');

  return {
    outDir: resolvedOutDir,
    cjsPath,
    mjsPath,
    envPath,
    bunPreloadPath,
  };
}

/**
 * Generates a remapped Jest configuration file at `outPath` that:
 * - Loads and merges the user's base Jest config (`transform`, `setupFiles`, `testMatch`, etc.)
 * - Remaps `^detox$` (and `^detox/(.*)$` helper entries) to `shimPath`
 * - Replaces Detox's native Jest environment, globalSetup, globalTeardown, and native reporters
 */
export function buildRemappedJestConfig(
  baseConfigPath: string | null,
  shimPath: string,
  outPath: string,
  options: RemappedJestConfigOptions = {}
): RemappedJestConfigResult {
  const resolvedOutPath = path.resolve(outPath);
  const resolvedShimPath = path.resolve(shimPath);
  const resolvedBaseConfigPath = baseConfigPath ? path.resolve(baseConfigPath) : null;
  const resolvedRootDir = path.resolve(
    options.rootDir ??
      (resolvedBaseConfigPath ? path.dirname(resolvedBaseConfigPath) : process.cwd())
  );
  const testEnvironment = options.testEnvironmentPath
    ? path.resolve(options.testEnvironmentPath)
    : 'node';

  fs.mkdirSync(path.dirname(resolvedOutPath), { recursive: true });

  const configSource = `'use strict';
// Auto-generated by @openpeach/detox (buildRemappedJestConfig)
const fs = require('node:fs');
const path = require('node:path');

const BASE_CONFIG_PATH = ${JSON.stringify(resolvedBaseConfigPath)};
const SHIM_PATH = ${JSON.stringify(resolvedShimPath)};
const DEFAULT_ROOT_DIR = ${JSON.stringify(resolvedRootDir)};
const OPENPEACH_TEST_ENV = ${JSON.stringify(testEnvironment)};
const OVERRIDE_ROOTS = ${JSON.stringify(options.roots ?? null)};
const EXTRA_MAPPER = ${JSON.stringify(options.extraModuleNameMapper ?? {})};

async function loadBaseConfig(configPath) {
  if (!configPath || !fs.existsSync(configPath)) return {};
  if (configPath.endsWith('.json')) {
    return JSON.parse(fs.readFileSync(configPath, 'utf8'));
  }
  let loaded;
  try {
    loaded = require(configPath);
  } catch {
    try {
      const { pathToFileURL } = require('node:url');
      loaded = await import(pathToFileURL(configPath).href);
    } catch {
      return {};
    }
  }
  let resolved = loaded && loaded.default !== undefined ? loaded.default : loaded;
  if (typeof resolved === 'function') {
    resolved = await resolved();
  } else if (resolved && typeof resolved.then === 'function') {
    resolved = await resolved;
  }
  return resolved && typeof resolved === 'object' ? { ...resolved } : {};
}

function isDetoxNativeRef(val) {
  if (typeof val !== 'string') return false;
  return /(?:^|[\\\\/])detox(?:[\\\\/]|$)/i.test(val);
}

module.exports = async () => {
  const base = await loadBaseConfig(BASE_CONFIG_PATH);
  const merged = { ...base };

  // Preserve rootDir relative to the user's base config directory
  if (!merged.rootDir) {
    merged.rootDir = DEFAULT_ROOT_DIR;
  } else if (!path.isAbsolute(merged.rootDir)) {
    const baseDir = BASE_CONFIG_PATH ? path.dirname(BASE_CONFIG_PATH) : DEFAULT_ROOT_DIR;
    merged.rootDir = path.resolve(baseDir, merged.rootDir);
  }

  if (Array.isArray(OVERRIDE_ROOTS) && OVERRIDE_ROOTS.length > 0) {
    merged.roots = OVERRIDE_ROOTS;
  }

  // Place ^detox$ and ^detox/(.*)$ FIRST so broad user patterns cannot shadow Detox remapping
  const userMapper = merged.moduleNameMapper || {};
  const nextMapper = {
    '^detox$': SHIM_PATH,
    '^detox/(.*)$': SHIM_PATH,
    ...EXTRA_MAPPER,
  };
  for (const [pattern, target] of Object.entries(userMapper)) {
    if (pattern === '^detox$' || pattern === '^detox/(.*)$') continue;
    if (!Object.prototype.hasOwnProperty.call(nextMapper, pattern)) {
      nextMapper[pattern] = target;
    }
  }
  merged.moduleNameMapper = nextMapper;

  // Replace Detox native Jest environment with OpenPeach environment
  if (!merged.testEnvironment || isDetoxNativeRef(merged.testEnvironment)) {
    merged.testEnvironment = OPENPEACH_TEST_ENV;
  }

  // Strip Detox native globalSetup / globalTeardown so native Xcode/Detox server never boots
  if (isDetoxNativeRef(merged.globalSetup)) {
    delete merged.globalSetup;
  }
  if (isDetoxNativeRef(merged.globalTeardown)) {
    delete merged.globalTeardown;
  }

  // Strip Detox native reporters if present
  if (Array.isArray(merged.reporters)) {
    const filtered = merged.reporters.filter((rep) => {
      const name = Array.isArray(rep) ? rep[0] : rep;
      return !isDetoxNativeRef(name);
    });
    if (filtered.length > 0) {
      merged.reporters = filtered;
    } else {
      delete merged.reporters;
    }
  }

  // Strip non-Jest OpenPeach metadata key if loaded from openpeach-detox.config.*
  delete merged.openpeach;

  return merged;
};
`;

  fs.writeFileSync(resolvedOutPath, configSource, 'utf8');

  return {
    outPath: resolvedOutPath,
    shimPath: resolvedShimPath,
    baseConfigPath: resolvedBaseConfigPath,
    testEnvironment,
    configSource,
  };
}

/**
 * Scaffolds a starter Detox configuration and example E2E test (`openpeach init --detox`).
 */
export function scaffoldDetoxStarter(
  projectDir: string,
  options: ScaffoldDetoxOptions = {}
): ScaffoldDetoxResult {
  const resolvedProjectDir = path.resolve(projectDir);
  const configPath = path.join(resolvedProjectDir, 'openpeach-detox.config.cjs');
  const e2eDir = path.join(resolvedProjectDir, 'e2e');
  const exampleTestPath = path.join(e2eDir, 'example.test.ts');
  const appUrl = options.appUrl ?? 'http://127.0.0.1:8081';

  const created: string[] = [];
  const skipped: string[] = [];

  fs.mkdirSync(e2eDir, { recursive: true });

  const configContent = `/** @type {import('@jest/types').Config.InitialOptions} */
module.exports = {
  rootDir: '.',
  testMatch: ['<rootDir>/e2e/**/*.test.{ts,tsx,js,jsx}', '<rootDir>/e2e/**/*.e2e.{ts,tsx,js,jsx}'],
  testTimeout: 30000,
  maxWorkers: 1,
  openpeach: {
    app: ${JSON.stringify(appUrl)},
  },
};
`;

  const exampleTestContent = `import { by, device, element, expect, waitFor } from 'detox';

describe('OpenPeach Detox Starter Suite', () => {
  beforeAll(async () => {
    await device.launchApp({ newInstance: true });
  });

  it('launches and verifies primary UI elements', async () => {
    await waitFor(element(by.id('app-root')))
      .toBeVisible()
      .withTimeout(5000);

    await expect(element(by.id('app-root'))).toExist();
  });
});
`;

  if (options.force || !isExistingFile(configPath)) {
    fs.writeFileSync(configPath, configContent, 'utf8');
    created.push(configPath);
  } else {
    skipped.push(configPath);
  }

  if (options.force || !isExistingFile(exampleTestPath)) {
    fs.writeFileSync(exampleTestPath, exampleTestContent, 'utf8');
    created.push(exampleTestPath);
  } else {
    skipped.push(exampleTestPath);
  }

  return {
    projectDir: resolvedProjectDir,
    configPath,
    exampleTestPath,
    created,
    skipped,
  };
}

function normalizeAppOption(app: string | number | undefined): string | undefined {
  if (app === undefined || app === null) return undefined;
  const raw = String(app).trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) {
    return `http://127.0.0.1:${raw}`;
  }
  return raw;
}

function resolveLocalJestBinary(cwd: string): string | null {
  let current = path.resolve(cwd);
  const binNames = process.platform === 'win32' ? ['jest.cmd', 'jest.exe', 'jest'] : ['jest'];
  for (let i = 0; i < 6; i++) {
    for (const binName of binNames) {
      const candidate = path.join(current, 'node_modules', '.bin', binName);
      if (isExistingFile(candidate)) return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function quoteWinCmdArg(arg: string): string {
  if (/[\0\r\n]/.test(arg)) {
    throw new Error('Invalid control character in command argument');
  }
  if (arg.length === 0) return '""';
  if (!/[\s"&|<>()^;=%]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

async function defaultSpawnProcess(
  command: string[],
  options: { cwd: string; env: Record<string, string | undefined> }
): Promise<DetoxSpawnResult> {
  if (process.platform === 'win32' && command.length > 0) {
    const bin = command[0]!;
    const pathKey = Object.keys(options.env).find((k) => k.toLowerCase() === 'path');
    const customPath = pathKey ? options.env[pathKey] : undefined;
    const whichOpts = typeof customPath === 'string' ? { PATH: customPath } : undefined;
    const resolved =
      Bun.which(bin, whichOpts) ??
      (/\.(?:exe|bat|cmd)$/i.test(bin)
        ? null
        : Bun.which(`${bin}.cmd`, whichOpts) ?? Bun.which(`${bin}.bat`, whichOpts));
    const target = resolved ?? bin;
    if (/\.(?:cmd|bat)$/i.test(target)) {
      const cmdLine = `"${[quoteWinCmdArg(target), ...command.slice(1).map(quoteWinCmdArg)].join(' ')}"`;
      return new Promise<DetoxSpawnResult>((resolve) => {
        const child = cpSpawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
          cwd: options.cwd,
          env: options.env as NodeJS.ProcessEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsVerbatimArguments: true,
          windowsHide: true,
        });
        let stdout = '';
        let stderr = '';
        child.stdout?.on('data', (d: Buffer | string) => { stdout += d.toString(); });
        child.stderr?.on('data', (d: Buffer | string) => { stderr += d.toString(); });
        child.on('error', (err) => resolve({ exitCode: 127, stdout, stderr: err.message }));
        child.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, stderr }));
      });
    }
    const proc = Bun.spawn([target, ...command.slice(1)], {
      cwd: options.cwd,
      env: options.env as Record<string, string>,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr };
  }
  const proc = Bun.spawn(command, {
    cwd: options.cwd,
    env: options.env as Record<string, string>,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

function parseJestJsonOutput(jsonPath: string): {
  totalTests: number;
  passedTests: number;
  failedTests: number;
  skippedTests: number;
  testResults: DetoxTestCaseResult[];
} | null {
  if (!isExistingFile(jsonPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as {
      numTotalTests?: number;
      numPassedTests?: number;
      numFailedTests?: number;
      numPendingTests?: number;
      testResults?: Array<{
        assertionResults?: Array<{
          fullName?: string;
          title?: string;
          status?: string;
          duration?: number;
          failureMessages?: string[];
        }>;
      }>;
    };
    const cases: DetoxTestCaseResult[] = [];
    for (const suite of parsed.testResults ?? []) {
      for (const assertion of suite.assertionResults ?? []) {
        const status: DetoxTestCaseResult['status'] =
          assertion.status === 'passed'
            ? 'passed'
            : assertion.status === 'failed'
              ? 'failed'
              : 'skipped';
        cases.push({
          name: assertion.fullName ?? assertion.title ?? 'unnamed test',
          status,
          durationMs: typeof assertion.duration === 'number' ? assertion.duration : undefined,
          error:
            assertion.failureMessages && assertion.failureMessages.length > 0
              ? assertion.failureMessages.join('\n')
              : undefined,
        });
      }
    }
    return {
      totalTests: parsed.numTotalTests ?? cases.length,
      passedTests:
        parsed.numPassedTests ?? cases.filter((c) => c.status === 'passed').length,
      failedTests:
        parsed.numFailedTests ?? cases.filter((c) => c.status === 'failed').length,
      skippedTests:
        parsed.numPendingTests ?? cases.filter((c) => c.status === 'skipped').length,
      testResults: cases,
    };
  } catch {
    return null;
  }
}

function parseBunTestSummary(stdout: string, stderr: string): {
  totalTests: number;
  passedTests: number;
  failedTests: number;
  skippedTests: number;
  testResults: DetoxTestCaseResult[];
} {
  const combined = `${stdout}\n${stderr}`;
  const passMatch = /(\d+)\s+pass\b/.exec(combined);
  const failMatch = /(\d+)\s+fail\b/.exec(combined);
  const skipMatch = /(\d+)\s+skip\b/.exec(combined);
  const passedTests = passMatch ? Number.parseInt(passMatch[1]!, 10) : 0;
  const failedTests = failMatch ? Number.parseInt(failMatch[1]!, 10) : 0;
  const skippedTests = skipMatch ? Number.parseInt(skipMatch[1]!, 10) : 0;
  const testResults: DetoxTestCaseResult[] = [];

  for (const line of combined.split(/\r?\n/)) {
    const passLine = /^\s*\(pass\)\s+(.+?)(?:\s+\[([\d.]+)ms\])?\s*$/.exec(line);
    if (passLine) {
      testResults.push({
        name: passLine[1]!.trim(),
        status: 'passed',
        durationMs: passLine[2] ? Number.parseFloat(passLine[2]) : undefined,
      });
      continue;
    }
    const failLine = /^\s*\(fail\)\s+(.+?)(?:\s+\[([\d.]+)ms\])?\s*$/.exec(line);
    if (failLine) {
      testResults.push({
        name: failLine[1]!.trim(),
        status: 'failed',
        durationMs: failLine[2] ? Number.parseFloat(failLine[2]) : undefined,
      });
      continue;
    }
    const skipLine = /^\s*\(skip\)\s+(.+?)\s*$/.exec(line);
    if (skipLine) {
      testResults.push({
        name: skipLine[1]!.trim(),
        status: 'skipped',
      });
    }
  }

  return {
    totalTests: passedTests + failedTests + skippedTests || testResults.length,
    passedTests: passedTests || testResults.filter((t) => t.status === 'passed').length,
    failedTests: failedTests || testResults.filter((t) => t.status === 'failed').length,
    skippedTests: skippedTests || testResults.filter((t) => t.status === 'skipped').length,
    testResults,
  };
}

/**
 * Orchestrates Detox suite discovery, shim & Jest config remapping, and Jest (or Bun test
 * fallback) execution with `-t`, `--watch`, and `--config`.
 */
export async function runDetoxJestSuite(
  opts: RunDetoxJestSuiteOptions
): Promise<DetoxSuiteResult> {
  const startedAt = Date.now();
  const cwd = path.resolve(opts.cwd);
  const discovered = discoverDetoxSuite(cwd, opts.target, {
    ...process.env,
    ...(opts.env ?? {}),
  });

  const baseConfigPath = opts.config
    ? path.resolve(cwd, opts.config)
    : discovered.configPath;

  const appUrl = normalizeAppOption(opts.app);
  const workDir = opts.outDir
    ? path.resolve(opts.outDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-detox-'));

  const shim = generateDetoxShimModule(workDir, { appUrl });
  const remappedConfigPath = path.join(workDir, 'jest.openpeach.config.cjs');
  buildRemappedJestConfig(baseConfigPath, shim.cjsPath, remappedConfigPath, {
    rootDir: cwd,
    testEnvironmentPath: shim.envPath,
    roots: discovered.targetDir ? [discovered.targetDir] : undefined,
  });

  const spawn = opts.spawn ?? defaultSpawnProcess;
  const localJest = resolveLocalJestBinary(cwd);
  const requestedRunner = opts.runner ?? 'auto';
  const allowBunFallback = opts.allowBunFallback ?? true;

  let chosenRunner: 'jest' | 'bun';
  if (requestedRunner === 'bun') {
    chosenRunner = 'bun';
  } else if (requestedRunner === 'jest') {
    chosenRunner = 'jest';
  } else {
    chosenRunner = localJest || opts.spawn ? 'jest' : allowBunFallback ? 'bun' : 'jest';
  }

  const runEnv: Record<string, string | undefined> = {
    ...process.env,
    ...(opts.env ?? {}),
    ...(appUrl ? { OPENPEACH_APP_URL: appUrl } : {}),
    OPENPEACH_DETOX_SHIM: shim.cjsPath,
  };

  let command: string[];
  const jestJsonPath = path.join(workDir, 'jest-results.json');

  if (chosenRunner === 'jest') {
    const jestBin = localJest ?? 'jest';
    command = [jestBin, '--config', remappedConfigPath];
    if (opts.testNamePattern) {
      command.push('-t', opts.testNamePattern);
    }
    if (opts.watch) {
      command.push('--watch');
    } else {
      command.push('--json', `--outputFile=${jestJsonPath}`);
    }
    if (discovered.targetFile) {
      command.push(discovered.targetFile);
    }
  } else {
    const bunExe = typeof Bun !== 'undefined' && process.execPath ? process.execPath : 'bun';
    command = [bunExe, 'test', '--preload', shim.bunPreloadPath];
    if (opts.testNamePattern) {
      command.push('-t', opts.testNamePattern);
    }
    if (opts.watch) {
      command.push('--watch');
    }
    if (discovered.targetFile) {
      command.push(discovered.targetFile);
    } else if (discovered.targetDir) {
      command.push(discovered.targetDir);
    }
  }

  const execResult = await spawn(command, { cwd, env: runEnv });
  const durationMs = Date.now() - startedAt;

  const parsed =
    chosenRunner === 'jest'
      ? parseJestJsonOutput(jestJsonPath) ?? {
          totalTests: 0,
          passedTests: 0,
          failedTests: execResult.exitCode === 0 ? 0 : 1,
          skippedTests: 0,
          testResults: [],
        }
      : parseBunTestSummary(execResult.stdout, execResult.stderr);

  return {
    passed: execResult.exitCode === 0 && parsed.failedTests === 0,
    exitCode: execResult.exitCode,
    runner: chosenRunner,
    suiteDir: discovered.targetDir,
    configPath: baseConfigPath,
    remappedConfigPath,
    shimPath: shim.cjsPath,
    durationMs,
    totalTests: parsed.totalTests,
    passedTests: parsed.passedTests,
    failedTests: parsed.failedTests,
    skippedTests: parsed.skippedTests,
    stdout: execResult.stdout,
    stderr: execResult.stderr,
    testResults: parsed.testResults,
  };
}
