import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FrameLoop, QARunner, type SceneNodeInput } from '../../core/src/index.ts';
import {
  MAESTRO_COMPAT_MATRIX,
  MaestroDraftSession,
  MaestroInterpolationError,
  MaestroRunner,
  createLocalMaestroDriver,
  discoverMaestroWorkspace,
  formatMaestroCompatMatrix,
  formatMaestroJUnitXml,
  interpolateMaestroValue,
  parseMaestroYaml,
  scaffoldMaestroStarter,
  validateMaestroFlow,
  writeFailureBundle,
} from '../src/maestro-runner.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createMaestroDemoApp() {
  const state = {
    count: 0,
    doubleTaps: 0,
    longPresses: 0,
    input: '',
    submitted: '',
    scrollOffset: 0,
    backPressed: 0,
    screen: 'home' as 'home' | 'modal',
    showAsyncReady: false,
    items: Array.from({ length: 16 }, (_, i) => `Item #${i}`),
  };

  const render = (): SceneNodeInput => ({
    type: 'View',
    testID: 'maestro-root',
    style: { width: 400, height: 800, flexDirection: 'column', padding: 12, gap: 8 },
    children: [
      {
        type: 'Text',
        testID: 'title-label',
        text: 'OpenPeach Maestro',
        style: { width: 300, height: 28 },
      },
      {
        type: 'Text',
        testID: 'count-label',
        text: `Count: ${state.count}`,
        style: { width: 200, height: 24 },
      },
      {
        type: 'Button',
        testID: 'inc-btn',
        text: '+1 Add',
        style: { width: 120, height: 40 },
        onPress: () => {
          state.count += 1;
        },
        onLongPress: () => {
          state.longPresses += 1;
        },
      } as SceneNodeInput,
      {
        type: 'Button',
        testID: 'noop-btn',
        text: 'Noop Tap',
        style: { width: 120, height: 40 },
        onPress: () => {
          state.doubleTaps += 1;
        },
      },
      {
        type: 'TextInput',
        testID: 'text-box',
        text: state.input,
        placeholder: 'Type here',
        style: { width: 360, height: 40 },
        onChangeText: (v: string) => {
          state.input = v;
        },
        onSubmitEditing: (v: string) => {
          state.submitted = v;
        },
      },
      {
        type: 'Text',
        testID: 'copy-source',
        text: 'TOKEN-9421',
        style: { width: 180, height: 24 },
      },
      ...(state.showAsyncReady
        ? [
            {
              type: 'Text',
              testID: 'async-ready',
              text: 'Async Ready!',
              style: { width: 200, height: 24 },
            } satisfies SceneNodeInput,
          ]
        : []),
      {
        type: 'ScrollView',
        testID: 'feed-list',
        scrollOffset: state.scrollOffset,
        style: { width: 376, height: 180, flexDirection: 'column' },
        onScroll: (dy: number) => {
          state.scrollOffset = Math.max(0, Math.min(800, state.scrollOffset + dy));
        },
        children: state.items.map((label, idx) => ({
          type: 'View',
          testID: `feed-row-${idx}`,
          style: { width: 376, height: 50 },
          children: [
            {
              type: 'Text',
              testID: `feed-text-${idx}`,
              text: label,
              style: { width: 200, height: 30 },
            },
          ],
        })),
      },
    ],
  });

  return { state, render };
}

describe('Maestro YAML Parser (Zero-Dependency)', () => {
  test('parses frontmatter, comments, inline collections, nested maps, scalar shorthand, and multiline blocks', () => {
    const yaml = `
# Leading comment
appId: com.openpeach.demo # inline comment
name: Checkout Smoke
tags: [smoke, "ios-e2e"]
env:
  USER_EMAIL: "alice@example.com"
  COLOR: "#FF2D55"
  URL: https://example.com/path:443/go
onFlowStart:
  - clearState
onFlowComplete:
  - stopApp
---
- launchApp:
    clearState: true
    permissions: { notifications: allow, location: unset }
- tapOn: "Sign in"
- tapOn:
    id: submit-btn
    optional: true
    index: 1
- back
- evalScript: |
    output.sum = 2 + 3;
    output.label = "ok # not comment";
- runFlow:
    when:
      visible: "Confirm"
      platform: iOS
    commands:
      - tapOn: "Confirm"
      - assertVisible: "Done"
`;

    const parsed = parseMaestroYaml(yaml);
    expect(parsed.appId).toBe('com.openpeach.demo');
    expect(parsed.name).toBe('Checkout Smoke');
    expect(parsed.tags).toEqual(['smoke', 'ios-e2e']);
    expect(parsed.env).toEqual({
      USER_EMAIL: 'alice@example.com',
      COLOR: '#FF2D55',
      URL: 'https://example.com/path:443/go',
    });
    expect(parsed.onFlowStart).toEqual(['clearState']);
    expect(parsed.onFlowComplete).toEqual(['stopApp']);
    expect(parsed.commands.length).toBe(6);
    expect(parsed.commands[0]).toEqual({
      launchApp: {
        clearState: true,
        permissions: { notifications: 'allow', location: 'unset' },
      },
    });
    expect(parsed.commands[1]).toEqual({ tapOn: 'Sign in' });
    expect(parsed.commands[2]).toEqual({
      tapOn: { id: 'submit-btn', optional: true, index: 1 },
    });
    expect(parsed.commands[3]).toBe('back');
    const evalCmd = parsed.commands[4] as { evalScript: string };
    expect(evalCmd.evalScript).toContain('output.sum = 2 + 3;');
    expect(evalCmd.evalScript).toContain('output.label = "ok # not comment";');
    expect(parsed.commands[5]).toEqual({
      runFlow: {
        when: { visible: 'Confirm', platform: 'iOS' },
        commands: [{ tapOn: 'Confirm' }, { assertVisible: 'Done' }],
      },
    });
  });
});

describe('Maestro Workspace Discovery & Compat Matrix', () => {
  test('discovers top-level files without config.yaml, and applies config.yaml globs, tags, and executionOrder', () => {
    const wsNoCfg = makeTempDir('maestro-nocfg-');
    fs.writeFileSync(path.join(wsNoCfg, 'a.yaml'), '---\n- back\n');
    fs.writeFileSync(path.join(wsNoCfg, 'b.yml'), '---\n- back\n');
    fs.mkdirSync(path.join(wsNoCfg, 'nested'));
    fs.writeFileSync(path.join(wsNoCfg, 'nested', 'ignored.yaml'), '---\n- back\n');

    const resNoCfg = discoverMaestroWorkspace(wsNoCfg);
    expect(resNoCfg.flows.map((p) => path.basename(p))).toEqual(['a.yaml', 'b.yml']);

    // Workspace with config.yaml
    const ws = makeTempDir('maestro-cfg-');
    fs.mkdirSync(path.join(ws, 'flows', 'auth'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, 'config.yaml'),
      `
flows:
  - "flows/**"
includeTags:
  - smoke
excludeTags:
  - flaky
executionOrder:
  continueOnFailure: false
  flowsOrder:
    - login
    - profile
`
    );
    fs.writeFileSync(
      path.join(ws, 'flows', 'profile.yaml'),
      'tags:\n  - smoke\n---\n- back\n'
    );
    fs.writeFileSync(
      path.join(ws, 'flows', 'auth', 'login.yaml'),
      'tags:\n  - smoke\n---\n- back\n'
    );
    fs.writeFileSync(
      path.join(ws, 'flows', 'flaky-one.yaml'),
      'tags:\n  - smoke\n  - flaky\n---\n- back\n'
    );
    fs.writeFileSync(
      path.join(ws, 'flows', 'other.yaml'),
      'tags:\n  - regression\n---\n- back\n'
    );

    const resCfg = discoverMaestroWorkspace(ws);
    expect(resCfg.continueOnFailure).toBe(false);
    expect(resCfg.flows.map((p) => path.basename(p))).toEqual(['login.yaml', 'profile.yaml']);
  });

  test('compat matrix lists supported, partial, and unsupported verbs with formatted table', () => {
    expect(MAESTRO_COMPAT_MATRIX.length).toBeGreaterThanOrEqual(35);
    const table = formatMaestroCompatMatrix();
    expect(table).toContain('tapOn');
    expect(table).toContain('setAirplaneMode');
    expect(table).toContain('partial');
    expect(table).toContain('assertWithAI');
    expect(table).toContain('unsupported');
  });
});

describe('Maestro Strict Interpolation', () => {
  test('interpolates env vars, output properties, and JS expressions, and strictly rejects undefined variables', () => {
    const out = { count: 4, user: { name: 'Ada' } };
    const env = { HOST: 'api.peach.dev', MULTIPLIER: '3' };
    const ctx = { copiedText: 'COPIED-123', platform: 'ios' as const };

    expect(interpolateMaestroValue('https://${HOST}/v1', env, out, ctx)).toBe(
      'https://api.peach.dev/v1'
    );
    expect(interpolateMaestroValue('User=${output.user.name}, Total=${output.count * Number(MULTIPLIER)}', env, out, ctx)).toBe(
      'User=Ada, Total=12'
    );
    expect(interpolateMaestroValue('Clip=${maestro.copiedText}', env, out, ctx)).toBe(
      'Clip=COPIED-123'
    );

    // Bare undefined variable MUST throw, never become "undefined"
    expect(() => interpolateMaestroValue('Hello ${MISSING_VAR}', env, out, ctx)).toThrow(
      MaestroInterpolationError
    );
    expect(() => interpolateMaestroValue('${output.doesNotExist}', env, out, ctx)).toThrow(
      MaestroInterpolationError
    );
  });
});

describe('MaestroRunner Full Verb Execution', () => {
  test('executes 25+ Maestro verbs end-to-end against FrameLoop including subflows, repeat, scripts, travel, copy/paste, and airplane caveat', async () => {
    const dir = makeTempDir('maestro-run-');
    const app = createMaestroDemoApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const qa = new QARunner(loop);

    const driverEvents: string[] = [];
    const locations: Array<{ lat: number; lon: number }> = [];
    const mediaAdded: string[] = [];
    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    const driver = createLocalMaestroDriver(qa, {
      consoleLogs: ['app boot ok'],
      onLaunchApp: (opts) => {
        driverEvents.push(`launch:${opts?.appId ?? ''}:${Boolean(opts?.clearState)}`);
      },
      onStopApp: () => {
        driverEvents.push('stop');
      },
      onKillApp: () => {
        driverEvents.push('kill');
      },
      onOpenLink: (url) => {
        driverEvents.push(`link:${url}`);
      },
      onSetLocation: (lat, lon) => {
        locations.push({ lat, lon });
      },
      onClearState: () => {
        driverEvents.push('clearState');
      },
      onClearKeychain: () => {
        driverEvents.push('clearKeychain');
      },
      onAddMedia: (files) => {
        mediaAdded.push(...files);
      },
      onBack: () => {
        app.state.backPressed += 1;
        driverEvents.push('back');
      },
      onScreenshot: () => fakePng,
    });

    // External JS script for runScript
    fs.writeFileSync(
      path.join(dir, 'compute.js'),
      `
const parsed = json('{"multiplier": 2}');
output.computed = Number(SEED) * parsed.multiplier;
`
    );

    // Subflow file for runFlow
    fs.writeFileSync(
      path.join(dir, 'sub-increment.yaml'),
      `
---
- tapOn:
    id: inc-btn
- evalScript: "output.subRan = SUB_TAG;"
`
    );

    const mainFlowPath = path.join(dir, 'main.yaml');
    fs.writeFileSync(
      mainFlowPath,
      `
appId: com.openpeach.demo
name: Full Verb Suite
env:
  SEED: 21
onFlowStart:
  - clearKeychain
onFlowComplete:
  - stopApp
---
- launchApp:
    appId: com.openpeach.demo
    clearState: true
    clearKeychain: true
    permissions:
      notifications: allow
    arguments:
      fastMode: true
- assertVisible: "OpenPeach Maestro"
- assertNotVisible: "Ghost Element"
- tapOn:
    text: "Does Not Exist"
    optional: true
- tapOn:
    id: inc-btn
    retryTapIfNoChange: true
- assertVisible: "Count: 1"
- doubleTapOn:
    id: noop-btn
- longPressOn:
    id: inc-btn
    duration: 550
- repeat:
    times: 2
    commands:
      - tapOn: "+1 Add"
- assertVisible: "Count: 3"
- tapOn:
    id: text-box
- inputText: "hello world"
- eraseText: 6
- inputText: "!"
- copyTextFrom:
    id: copy-source
- pasteText
- pressKey: Enter
- hideKeyboard
- inputRandomEmail
- inputRandomNumber:
    length: 4
- inputRandomPersonName
- inputRandomText:
    length: 5
- evalScript: |
    output.copied = maestro.copiedText;
- runScript:
    file: compute.js
- assertTrue: "\${output.computed === 42 && output.copied === 'TOKEN-9421'}"
- runFlow:
    file: sub-increment.yaml
    when:
      visible: "Count: 3"
      platform: iOS
    env:
      SUB_TAG: from-parent
- runFlow:
    when:
      platform: Android
    commands:
      - tapOn: "Never Runs On iOS"
- assertVisible: "Count: 4"
- repeat:
    while:
      visible: "Count: 4"
    commands:
      - tapOn:
          id: inc-btn
- assertVisible: "Count: 5"
- waitForAnimationToEnd:
    timeout: 200
- scroll
- scrollUntilVisible:
    element: "Item #11"
    direction: DOWN
- assertVisible: "Item #11"
- swipe:
    direction: DOWN
    duration: 150
- back
- openLink: https://openpeach.dev/deep
- setLocation:
    latitude: 37.7749
    longitude: -122.4194
- travel:
    points:
      - "37.7749, -122.4194"
      - "37.7849, -122.4094"
    speed: 40
- addMedia:
    - "./photo1.png"
- setAirplaneMode: enabled
- takeScreenshot: final-state
- killApp
`
    );

    const screenshotsDir = path.join(dir, 'shots');
    const runner = new MaestroRunner({ driver, screenshotsDir });
    const result = await runner.runFlowFile(mainFlowPath);

    expect(result.passed).toBe(true);
    expect(result.error).toBeUndefined();
    expect(app.state.count).toBe(5);
    expect(app.state.doubleTaps).toBe(2);
    expect(app.state.longPresses).toBe(1);
    expect(app.state.submitted).toBe('hello!TOKEN-9421');
    expect(app.state.backPressed).toBe(1);
    expect(result.output.computed).toBe(42);
    expect(result.output.copied).toBe('TOKEN-9421');
    expect(result.output.subRan).toBe('from-parent');
    expect(locations.length).toBeGreaterThanOrEqual(4); // setLocation + interpolated travel waypoints
    expect(mediaAdded).toEqual(['./photo1.png']);
    expect(driverEvents).toContain('clearKeychain');
    expect(driverEvents).toContain('clearState');
    expect(driverEvents).toContain('link:https://openpeach.dev/deep');
    expect(driverEvents).toContain('kill');
    expect(driverEvents).toContain('stop'); // from onFlowComplete
    expect(result.warnings.some((w) => w.includes('setAirplaneMode'))).toBe(true);
    expect(fs.existsSync(path.join(screenshotsDir, 'final-state.png'))).toBe(true);
  });

  test('extendedWaitUntil waits for delayed visibility and failure bundle writes all 5 artifacts on error', async () => {
    const outDir = makeTempDir('maestro-fail-');
    const app = createMaestroDemoApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const qa = new QARunner(loop);
    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    const driver = createLocalMaestroDriver(qa, {
      consoleLogs: ['boot', 'warn: slow network'],
      onScreenshot: () => fakePng,
    });

    // Trigger async visibility after 3 frames
    let ticks = 0;
    loop.subscribeFrameTick(() => {
      ticks += 1;
      if (ticks >= 3) app.state.showAsyncReady = true;
    });

    const runner = new MaestroRunner({
      driver,
      failureOutDir: outDir,
    });

    const okRes = await runner.runYaml(`
---
- extendedWaitUntil:
    visible: "Async Ready!"
    timeout: 500
- assertVisible: "Async Ready!"
`);
    expect(okRes.passed).toBe(true);

    // Failing flow writes failure bundle with screenshot.png, scene-tree.json, a11y-tree.json, console.log, error.json
    const failRes = await runner.runYaml(
      `
name: Failing Flow
---
- assertVisible: "Definitely Missing Element"
`
    );
    expect(failRes.passed).toBe(false);
    expect(failRes.failureBundle).toBeDefined();
    const files = failRes.failureBundle!.files;
    expect(files.screenshot && fs.existsSync(files.screenshot)).toBe(true);
    expect(fs.existsSync(files.sceneTree)).toBe(true);
    expect(fs.existsSync(files.a11yTree)).toBe(true);
    expect(fs.existsSync(files.consoleLog)).toBe(true);
    expect(fs.existsSync(files.errorJson)).toBe(true);
    expect(fs.readFileSync(files.consoleLog, 'utf8')).toContain('slow network');
    const errMeta = JSON.parse(fs.readFileSync(files.errorJson, 'utf8'));
    expect(errMeta.verb).toBe('assertVisible');

    // Also test direct writeFailureBundle helper
    const manualBundle = writeFailureBundle({
      flowName: 'manual-check',
      stepIndex: 2,
      verb: 'tapOn',
      args: 'Missing',
      error: new Error('boom'),
      scene: loop.scene,
      a11yTree: null,
      outDir,
    });
    expect(fs.existsSync(manualBundle.files.errorJson)).toBe(true);
  });

  test('workspace execution respects continueOnFailure=false, formats JUnit XML, validates, scaffolds, and drafts live flows', async () => {
    const ws = makeTempDir('maestro-ws-exec-');
    fs.writeFileSync(
      path.join(ws, 'config.yaml'),
      `
executionOrder:
  continueOnFailure: false
  flowsOrder:
    - first-fail
    - second-skipped
`
    );
    fs.writeFileSync(path.join(ws, 'first-fail.yaml'), '---\n- assertVisible: "Nope"\n');
    fs.writeFileSync(path.join(ws, 'second-skipped.yaml'), '---\n- assertVisible: "OpenPeach Maestro"\n');

    const app = createMaestroDemoApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const driver = createLocalMaestroDriver(new QARunner(loop));
    const runner = new MaestroRunner({ driver, writeFailureBundleOnError: false });

    const suite = await runner.runWorkspace(ws);
    expect(suite.passed).toBe(false);
    expect(suite.totalFlows).toBe(2);
    expect(suite.failedFlows).toBe(1);
    expect(suite.skippedFlows).toBe(1);

    // JUnit XML formatting
    const xml = formatMaestroJUnitXml(suite);
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('tests="2" failures="1" skipped="1"');
    expect(xml).toContain('<failure');
    expect(xml).toContain('<skipped />');

    // Scaffold starter & validate
    const scaffoldDir = makeTempDir('maestro-init-');
    const scaffolded = scaffoldMaestroStarter(scaffoldDir, { appId: 'com.acme.app' });
    expect(scaffolded.created.length).toBe(1);
    const validRes = validateMaestroFlow(scaffolded.flowPath);
    expect(validRes.valid).toBe(true);
    expect(validRes.commandCount).toBe(4);

    // Invalid flow caught by validator
    const badPath = path.join(scaffoldDir, 'bad.yaml');
    fs.writeFileSync(badPath, '---\n- unknownMagicVerb: 123\n- assertWithAI: "looks nice"\n');
    const badRes = validateMaestroFlow(badPath);
    expect(badRes.valid).toBe(false);
    expect(badRes.errors.length).toBe(2);

    // Live flow authoring (MaestroDraftSession persisted across CLI invocations)
    const statePath = path.join(scaffoldDir, 'draft-state.json');
    const outFlowPath = path.join(scaffoldDir, 'recorded.yaml');

    MaestroDraftSession.start({
      statePath,
      appId: 'com.acme.app',
      name: 'Recorded Flow',
      tags: ['smoke'],
      outFile: outFlowPath,
    });

    // Separate "process" loads draft, records candidate, keeps it
    const s1 = MaestroDraftSession.load(statePath);
    s1.recordCandidate('launchApp');
    s1.keep();

    // Tries wrong tap (not kept), then right tap (kept)
    const s2 = MaestroDraftSession.load(statePath);
    s2.recordCandidate({ tapOn: 'Wrong Button' });
    s2.recordCandidate({ tapOn: { id: 'inc-btn' } });
    s2.keep();
    s2.recordCandidate({ assertVisible: 'Count: 1' });
    s2.keep();

    const ended = MaestroDraftSession.load(statePath).end();
    expect(ended.commandCount).toBe(3);
    expect(ended.outPath).toBe(outFlowPath);
    expect(fs.existsSync(outFlowPath)).toBe(true);

    // Round-trip recorded YAML back through parser
    const reparsed = parseMaestroYaml(ended.yaml);
    expect(reparsed.appId).toBe('com.acme.app');
    expect(reparsed.name).toBe('Recorded Flow');
    expect(reparsed.commands).toEqual([
      'launchApp',
      { tapOn: { id: 'inc-btn' } },
      { assertVisible: 'Count: 1' },
    ]);
  });
});

describe('Maestro Security & Edge-Case Regressions (P0/P1)', () => {
  test('P0-1: confines takeScreenshot, runScript, and runFlow against traversal, absolute paths, and symlinks', async () => {
    const rootDir = makeTempDir('maestro-confine-root-');
    const outsideDir = makeTempDir('maestro-confine-outside-');
    const shotsDir = path.join(rootDir, 'shots');
    fs.mkdirSync(shotsDir, { recursive: true });

    const outsideScript = path.join(outsideDir, 'evil.js');
    fs.writeFileSync(outsideScript, 'output.pwned = true;\n');
    const outsideFlow = path.join(outsideDir, 'evil.yaml');
    fs.writeFileSync(outsideFlow, '---\n- evalScript: "output.pwned = true;"\n');
    const symlinkScript = path.join(rootDir, 'link-script.js');
    fs.symlinkSync(outsideScript, symlinkScript);
    const symlinkFlow = path.join(rootDir, 'link-flow.yaml');
    fs.symlinkSync(outsideFlow, symlinkFlow);
    const symlinkShotDir = path.join(shotsDir, 'escape-link');
    fs.symlinkSync(outsideDir, symlinkShotDir);

    const app = createMaestroDemoApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const driver = createLocalMaestroDriver(new QARunner(loop), {
      onScreenshot: () => fakePng,
    });
    const runner = new MaestroRunner({
      driver,
      workspaceRoot: rootDir,
      screenshotsDir: shotsDir,
      writeFailureBundleOnError: false,
    });

    // takeScreenshot rejects ../ traversal, absolute paths, and symlink escapes
    const shotTraversal = await runner.runYaml('---\n- takeScreenshot: "../outside-shot"\n', {
      filePath: path.join(rootDir, 'flow.yaml'),
    });
    expect(shotTraversal.passed).toBe(false);
    expect(shotTraversal.error).toContain('escapes allowed root');

    const shotAbsolute = await runner.runYaml(
      `---\n- takeScreenshot: ${JSON.stringify(path.join(outsideDir, 'abs.png'))}\n`,
      { filePath: path.join(rootDir, 'flow.yaml') }
    );
    expect(shotAbsolute.passed).toBe(false);
    expect(shotAbsolute.error).toContain('absolute path');

    const shotSymlink = await runner.runYaml('---\n- takeScreenshot: "escape-link/pwn"\n', {
      filePath: path.join(rootDir, 'flow.yaml'),
    });
    expect(shotSymlink.passed).toBe(false);
    expect(shotSymlink.error).toContain('escapes allowed root');
    expect(fs.existsSync(path.join(outsideDir, 'pwn.png'))).toBe(false);

    // runScript rejects ../ escape and symlink escape
    const relOutsideScript = path.relative(rootDir, outsideScript);
    const scriptTraversal = await runner.runYaml(
      `---\n- runScript: ${JSON.stringify(relOutsideScript)}\n`,
      { filePath: path.join(rootDir, 'flow.yaml') }
    );
    expect(scriptTraversal.passed).toBe(false);
    expect(scriptTraversal.error).toContain('escapes allowed root');

    const scriptSymlink = await runner.runYaml('---\n- runScript: "link-script.js"\n', {
      filePath: path.join(rootDir, 'flow.yaml'),
    });
    expect(scriptSymlink.passed).toBe(false);
    expect(scriptSymlink.error).toContain('escapes allowed root');

    // runFlow rejects ../ escape and symlink escape
    const relOutsideFlow = path.relative(rootDir, outsideFlow);
    const flowTraversal = await runner.runYaml(
      `---\n- runFlow: ${JSON.stringify(relOutsideFlow)}\n`,
      { filePath: path.join(rootDir, 'flow.yaml') }
    );
    expect(flowTraversal.passed).toBe(false);
    expect(flowTraversal.error).toContain('escapes allowed root');

    const flowSymlink = await runner.runYaml('---\n- runFlow: "link-flow.yaml"\n', {
      filePath: path.join(rootDir, 'flow.yaml'),
    });
    expect(flowSymlink.passed).toBe(false);
    expect(flowSymlink.error).toContain('escapes allowed root');
  });

  test('P0-2: node:vm sandbox blocks host globals (process, require, Bun, fetch) and constructor.constructor escapes', async () => {
    const app = createMaestroDemoApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const driver = createLocalMaestroDriver(new QARunner(loop));
    const runner = new MaestroRunner({ driver, writeFailureBundleOnError: false });

    const safeCheck = await runner.runYaml(`
---
- evalScript: |
    output.hasProcess = typeof process;
    output.hasRequire = typeof require;
    output.hasBun = typeof Bun;
    output.hasFetch = typeof fetch;
    output.outputCtor = typeof output.constructor;
    output.maestroCtor = typeof maestro.constructor;
    output.envCtor = typeof env.constructor;
    output.mathOk = Math.max(3, 9);
- assertTrue: "\${output.hasProcess === 'undefined' && output.hasRequire === 'undefined' && output.hasBun === 'undefined' && output.hasFetch === 'undefined'}"
- assertTrue: "\${output.outputCtor === 'undefined' && output.maestroCtor === 'undefined' && output.envCtor === 'undefined' && output.mathOk === 9}"
`);
    expect(safeCheck.passed).toBe(true);

    // Function constructor and constructor.constructor escapes must fail
    const fnEscape = await runner.runYaml(`
---
- evalScript: "output.pwn = Function('return process')();"
`);
    expect(fnEscape.passed).toBe(false);

    const ctorEscape = await runner.runYaml(`
---
- evalScript: "output.pwn = output.constructor.constructor('return process')();"
`);
    expect(ctorEscape.passed).toBe(false);

    const jsonCtorEscape = await runner.runYaml(`
---
- evalScript: "output.pwn = json.constructor('return process')();"
`);
    expect(jsonCtorEscape.passed).toBe(false);

    const interpEscape = await runner.runYaml(`
---
- tapOn: "\${({}).constructor.constructor('return process')()}"
`);
    expect(interpEscape.passed).toBe(false);
  });

  test('P1-1, P1-2, P1-3, P1-4: balanced ${...}, error propagation, string coercion, leading ---, subflow finally, and repeat.while overflow', async () => {
    // P1-3: leading `---` before frontmatter
    const leadingParsed = parseMaestroYaml(`
---
appId: com.openpeach.leading
name: Leading Doc Marker
env:
  COUNT: "2"
---
- back
`);
    expect(leadingParsed.appId).toBe('com.openpeach.leading');
    expect(leadingParsed.name).toBe('Leading Doc Marker');
    expect(leadingParsed.env.COUNT).toBe('2');
    expect(leadingParsed.commands).toEqual(['back']);

    const dir = makeTempDir('maestro-p1-');
    const app = createMaestroDemoApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    let clearedState = false;
    const driver = createLocalMaestroDriver(new QARunner(loop), {
      onClearState: () => {
        clearedState = true;
      },
    });
    const runner = new MaestroRunner({
      driver,
      workspaceRoot: dir,
      maxRepeatIterations: 3,
      writeFailureBundleOnError: false,
    });

    // P1-1: compound `${a} == ${b}` works properly & syntax/reference errors throw instead of returning true
    const compoundOk = await runner.runYaml(`
env:
  A: "5"
  B: "5"
  C: "6"
---
- assertTrue: "\${A} == \${B}"
- runFlow:
    when:
      true: "\${A} == \${C}"
    commands:
      - assertVisible: "Should Not Run"
`);
    expect(compoundOk.passed).toBe(true);

    const syntaxErr = await runner.runYaml(`
---
- assertTrue: "(((invalid syntax"
`);
    expect(syntaxErr.passed).toBe(false);

    const refErr = await runner.runYaml(`
---
- assertTrue: "nonExistentIdentifier123"
`);
    expect(refErr.passed).toBe(false);

    // P1-2: interpolated numeric/boolean strings across verbs
    const coercedRes = await runner.runYaml(`
env:
  CLEAR: "true"
  TIMES: "2"
  OPT: "true"
  SWIPE_DUR: "120"
  WAIT_MS: "50"
---
- launchApp:
    appId: com.openpeach.demo
    clearState: "\${CLEAR}"
- tapOn:
    text: "Does Not Exist"
    optional: "\${OPT}"
- repeat:
    times: "\${TIMES}"
    commands:
      - tapOn:
          id: inc-btn
- swipe:
    direction: DOWN
    duration: "\${SWIPE_DUR}"
- waitForAnimationToEnd:
    timeout: "\${WAIT_MS}"
- assertVisible: "Count: 2"
`);
    expect(coercedRes.passed).toBe(true);
    expect(clearedState).toBe(true);

    // P1-4a: subflow onFlowComplete always executes even when a subflow step fails
    const subPath = path.join(dir, 'failing-sub.yaml');
    fs.writeFileSync(
      subPath,
      `
onFlowComplete:
  - evalScript: "output.cleanupRan = true;"
---
- assertVisible: "Definitely Missing Subflow Target"
`
    );
    const subFailRes = await runner.runYaml(
      `
---
- runFlow:
    file: failing-sub.yaml
`,
      { filePath: path.join(dir, 'parent.yaml') }
    );
    expect(subFailRes.passed).toBe(false);
    expect(subFailRes.output.cleanupRan).toBe(true);

    // P1-4b: repeat.while hitting maxRepeatIterations while condition remains true throws
    const repeatOverflow = await runner.runYaml(`
---
- repeat:
    while:
      visible: "OpenPeach Maestro"
    commands:
      - back
`);
    expect(repeatOverflow.passed).toBe(false);
    expect(repeatOverflow.error).toContain('maxRepeatIterations');
  });
});
