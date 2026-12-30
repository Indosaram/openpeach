import { describe, expect, test, afterEach } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SimBridgeManager } from '../src/sim-bridge.ts';
import {
  runAssertCommand,
  runDescribeSimCommand,
  runDoSimCommand,
  runFindCommand,
  runGetCommand,
  runSimCommand,
  runWaitCommand,
} from '../src/commands/sim-commands.ts';
import { BUNDLED_SKILL_NAMES, runSkillCommand } from '../src/commands/skill.ts';
import { runCleanupCommand } from '../src/commands/cleanup.ts';
import { runProjectReportCommand } from '../src/commands/project-report.ts';
import { runSetupCommand } from '../src/commands/setup.ts';
import {
  ToolchainManager,
  computeFileSha256,
  runCompilerCommand,
  runRuntimeCommand,
  runSdkCommand,
  runVersionCommand,
} from '../src/commands/toolchain.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeCapture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (line: string) => out.push(line),
    stderr: (line: string) => err.push(line),
    text: () => out.join('\n'),
    errText: () => err.join('\n'),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Sim Commands — describe, find, assert, wait, get, do --then, observability', () => {
  test('describe supports filters, --only glob, --subtree, --testid-like, --compact, --no-xy, --verbose, --json', async () => {
    const manager = new SimBridgeManager({ stateDir: makeTempDir('openpeach-cmd-desc-') });
    await manager.openSim({ target: 'demo' });

    const cap1 = makeCapture();
    expect(
      await runDescribeSimCommand(['--only', 'btn-*', '--no-xy', '--compact'], {
        manager,
        ...cap1,
      })
    ).toBe(0);
    expect(cap1.text()).toContain('#btn-inc');
    expect(cap1.text()).toContain('#btn-reset');
    expect(cap1.text()).not.toMatch(/\(\d+,\d+ \d+x\d+\)/);

    const cap2 = makeCapture();
    expect(
      await runDescribeSimCommand(['--subtree', 'counter-card', '--testid-like', 'counter-*', '--json'], {
        manager,
        ...cap2,
      })
    ).toBe(0);
    const parsed = JSON.parse(cap2.text());
    expect(parsed.count).toBeGreaterThanOrEqual(2);
    expect(parsed.nodes.every((n: any) => n.testID?.startsWith('counter-'))).toBe(true);

    const cap3 = makeCapture();
    expect(
      await runDescribeSimCommand(['Checklist', '--verbose'], {
        manager,
        ...cap3,
      })
    ).toBe(0);
    expect(cap3.text()).toContain('path=');
    expect(cap3.text()).toContain('Checklist');
  });

  test('find supports text/testid/role/type/pressable/visible and --interactive-targets runnable commands', async () => {
    const manager = new SimBridgeManager({ stateDir: makeTempDir('openpeach-cmd-find-') });
    await manager.openSim({ target: 'demo' });

    const cap = makeCapture();
    expect(await runFindCommand(['--interactive-targets'], { manager, ...cap })).toBe(0);
    expect(cap.text()).toContain('openpeach do tap btn-inc');
    expect(cap.text()).toContain('openpeach do type-into task-input "<text>"');
    expect(cap.text()).toContain('openpeach do scroll task-list 240');

    const capRole = makeCapture();
    expect(
      await runFindCommand(['--role', 'button', '--pressable', '--visible', '--json'], {
        manager,
        ...capRole,
      })
    ).toBe(0);
    const parsed = JSON.parse(capRole.text());
    expect(parsed.count).toBeGreaterThanOrEqual(3);
    expect(parsed.matches.every((m: any) => m.interactive && m.visible)).toBe(true);
  });

  test('do supports --then ordered inline chaining and multiple semantic verbs', async () => {
    const manager = new SimBridgeManager({ stateDir: makeTempDir('openpeach-cmd-do-') });
    await manager.openSim({ target: 'demo' });

    const cap = makeCapture();
    const exit = await runDoSimCommand(
      [
        'tap',
        'btn-inc',
        '--then',
        'tap-id',
        'btn-inc',
        '--then',
        'type-into',
        'task-input',
        'Verify chained batch',
        '--then',
        'tap-text',
        'Add',
        '--then',
        'scan',
        'QR-42',
        '--format',
        'qr',
        '--then',
        'sleep',
        '32ms',
        '--json',
      ],
      { manager, ...cap }
    );
    expect(exit).toBe(0);
    const batch = JSON.parse(cap.text());
    expect(batch.ok).toBe(true);
    expect(batch.count).toBe(6);

    // Verify scene updated with Count: 2 and new checklist item
    const getCap = makeCapture();
    expect(await runGetCommand(['node', 'counter-value'], { manager, ...getCap })).toBe(0);
    expect(JSON.parse(getCap.text()).label).toBe('Count: 2');

    const findCap = makeCapture();
    expect(await runFindCommand(['Verify chained batch', '--json'], { manager, ...findCap })).toBe(0);
    expect(JSON.parse(findCap.text()).count).toBe(1);
    expect(manager.cameraStatus().lastBarcode?.text).toBe('QR-42');
  });

  test('assert returns bisect-friendly exit codes 0 (pass), 1 (fail), 2 (misuse), and 125 (skip)', async () => {
    const manager = new SimBridgeManager({ stateDir: makeTempDir('openpeach-cmd-assert-') });
    await manager.openSim({ target: 'demo' });
    await runDoSimCommand(['tap', 'btn-inc'], { manager, ...makeCapture() });

    // 0: pass across predicates (--exists, --count-at-least, --contains, --matches, --has-path, --path-equals, --negate)
    expect(
      await runAssertCommand(['find', 'Count: 1', '--exists', '--quiet'], { manager, ...makeCapture() })
    ).toBe(0);
    expect(
      await runAssertCommand(['find', '--pressable', '--count-at-least', '2', '--quiet'], {
        manager,
        ...makeCapture(),
      })
    ).toBe(0);
    expect(
      await runAssertCommand(
        ['get', 'state', '--has-path', 'device.id', '--path-equals', 'device.id=iphone-17-pro', '--quiet'],
        { manager, ...makeCapture() }
      )
    ).toBe(0);
    expect(
      await runAssertCommand(['!', 'find', 'NonexistentWidget', '--exists', '--quiet'], {
        manager,
        ...makeCapture(),
      })
    ).toBe(0);
    expect(
      await runAssertCommand(['logs', '--empty', '--quiet'], { manager, ...makeCapture() })
    ).toBe(0);
    expect(
      await runAssertCommand(
        ['describe', '--contains', 'OpenPeach', '--matches', 'Count:\\s+1', '--not-contains', 'Crash', '--quiet'],
        { manager, ...makeCapture() }
      )
    ).toBe(0);

    // 1: fail
    expect(
      await runAssertCommand(['find', 'Count: 99', '--exists', '--quiet'], {
        manager,
        ...makeCapture(),
      })
    ).toBe(1);
    expect(
      await runAssertCommand(['find', 'Count: 1', '--exists', '--negate', '--quiet'], {
        manager,
        ...makeCapture(),
      })
    ).toBe(1);

    // 2: misuse (unknown verb, missing predicate, invalid regex)
    expect(await runAssertCommand(['bogus-verb', '--exists'], { manager, ...makeCapture() })).toBe(2);
    expect(await runAssertCommand(['find', 'OpenPeach'], { manager, ...makeCapture() })).toBe(2);
    expect(
      await runAssertCommand(['describe', '--matches', '[unclosed'], { manager, ...makeCapture() })
    ).toBe(2);

    // 125: skip (target sim missing / unavailable)
    expect(
      await runAssertCommand(['--sim', 'ff', 'find', 'OpenPeach', '--exists', '--quiet'], {
        manager,
        ...makeCapture(),
      })
    ).toBe(125);
  });

  test('wait supports ready, idle, selector (--gone), and event', async () => {
    const manager = new SimBridgeManager({ stateDir: makeTempDir('openpeach-cmd-wait-') });
    await manager.openSim({ target: 'demo' });

    expect(await runWaitCommand(['ready', '--max-ms', '500'], { manager, ...makeCapture() })).toBe(0);
    expect(await runWaitCommand(['idle', '--max-ms', '500'], { manager, ...makeCapture() })).toBe(0);
    expect(
      await runWaitCommand(['selector', 'btn-inc', '--max-ms', '500'], { manager, ...makeCapture() })
    ).toBe(0);
    expect(
      await runWaitCommand(['selector', 'not-on-screen', '--gone', '--max-ms', '500'], {
        manager,
        ...makeCapture(),
      })
    ).toBe(0);

    // Stale historical 'screen' event emitted during openSim must NOT satisfy `wait event`
    expect(
      await runWaitCommand(['event', 'screen', '--max-ms', '50'], { manager, ...makeCapture() })
    ).toBe(1);

    // Newly emitted event after baseline capture DOES satisfy `wait event`
    const origSettle = manager.settleSim.bind(manager);
    let emittedFresh = false;
    manager.settleSim = ((simId, opts) => {
      if (!emittedFresh) {
        emittedFresh = true;
        manager.emitEvent(simId, 'toast', 'Fresh post-baseline toast');
      }
      return origSettle(simId, opts);
    }) as typeof manager.settleSim;
    const eventCap = makeCapture();
    expect(
      await runWaitCommand(['event', 'toast', '--max-ms', '500', '--json'], { manager, ...eventCap })
    ).toBe(0);
    expect(JSON.parse(eventCap.text()).event.summary).toContain('Fresh post-baseline toast');

    // `wait ready` stays read-only even when another agent holds a write lease
    manager.claimSim(undefined, 'other-agent');
    expect(
      await runWaitCommand(['ready', '--max-ms', '200'], {
        manager,
        identity: 'reader-agent',
        ...makeCapture(),
      })
    ).toBe(0);
  });

  test('supports timeline --kinds, close --others, assert URL path-equals & defaults read, and validates missing args', async () => {
    const manager = new SimBridgeManager({ stateDir: makeTempDir('openpeach-cmd-hardening-') });
    const s1 = await manager.openSim({ target: 'demo' });
    await manager.openSim({ target: 'demo' });

    // `close --others` keeps s1 and closes s2
    const closeCap = makeCapture();
    expect(await runSimCommand('close', ['--others', s1.id, '--json'], { manager, ...closeCap })).toBe(0);
    expect(JSON.parse(closeCap.text()).closed).toEqual(['a2']);
    expect(manager.listSims().map((s) => s.id)).toEqual([s1.id]);

    // `timeline stop --kinds toast,alert` reads --kinds flag
    const tlStop = makeCapture();
    expect(
      await runSimCommand('timeline', ['stop', '--kinds', 'toast,alert'], { manager, ...tlStop })
    ).toBe(0);
    const tlState = JSON.parse(tlStop.text()) as { enabledKinds: string[] };
    expect(tlState.enabledKinds).not.toContain('toast');
    expect(tlState.enabledKinds).not.toContain('alert');

    // `assert defaults read <key>` strips optional 'read' token and supports '=' inside --path-equals when --has-path is set
    await runSimCommand('defaults', ['write', 'callbackUrl', 'https://example.com/?a=1&b=2'], {
      manager,
      ...makeCapture(),
    });
    expect(
      await runAssertCommand(
        ['defaults', 'read', 'callbackUrl', '--has-path', 'value', '--path-equals', 'https://example.com/?a=1&b=2', '--quiet'],
        { manager, ...makeCapture() }
      )
    ).toBe(0);

    // Empty object `{}` must NOT satisfy `--exists`
    await runSimCommand('defaults', ['clear'], { manager, ...makeCapture() });
    expect(await runAssertCommand(['defaults', '--empty', '--quiet'], { manager, ...makeCapture() })).toBe(0);
    expect(await runAssertCommand(['defaults', '--exists', '--quiet'], { manager, ...makeCapture() })).toBe(1);

    // Missing args & unknown storage sub-ops return exit code 2
    expect(await runSimCommand('defaults', ['delete'], { manager, ...makeCapture() })).toBe(2);
    expect(await runSimCommand('storage', ['kv', 'write', 'only-key'], { manager, ...makeCapture() })).toBe(2);
    expect(await runSimCommand('storage', ['kv', 'delete'], { manager, ...makeCapture() })).toBe(2);
    expect(await runSimCommand('storage', ['file', 'write', 'only-path'], { manager, ...makeCapture() })).toBe(2);
    expect(await runSimCommand('storage', ['bogus-sub'], { manager, ...makeCapture() })).toBe(2);
    expect(await runSimCommand('mode', ['motion', 'invalid-mode'], { manager, ...makeCapture() })).toBe(2);
    expect(await runDoSimCommand(['--budget=invalid', 'tap', 'btn-inc'], { manager, ...makeCapture() })).toBe(2);

    // `describe -v` does not treat `-v` as positional filter
    const descV = makeCapture();
    expect(await runDescribeSimCommand(['-v'], { manager, ...descV })).toBe(0);
    expect(descV.text()).toContain('path=');
    expect(descV.text()).toContain('#btn-inc');
  });

  test('runSimCommand dispatches lifecycle, observability, device, and agent verbs cleanly', async () => {
    const manager = new SimBridgeManager({ stateDir: makeTempDir('openpeach-cmd-all-') });
    await manager.openSim({ target: 'demo' });

    const cap = makeCapture();
    expect(await runSimCommand('list', ['--json'], { manager, ...cap })).toBe(0);
    expect(JSON.parse(cap.text())[0].id).toBe('a1');

    expect(
      await runSimCommand('permissions', ['set', 'camera', 'authorized', '--once'], {
        manager,
        ...makeCapture(),
      })
    ).toBe(0);
    expect(
      await runSimCommand('location', ['set', '37.77', '-122.41', '--accuracy', '3'], {
        manager,
        ...makeCapture(),
      })
    ).toBe(0);
    expect(
      await runSimCommand('push', ['send', '--title', 'Hi', '--body', 'Test'], {
        manager,
        ...makeCapture(),
      })
    ).toBe(0);
    expect(
      await runSimCommand('defaults', ['write', 'env', 'staging', '--type', 'string'], {
        manager,
        ...makeCapture(),
      })
    ).toBe(0);
    expect(
      await runSimCommand('device', ['posture', 'laptop'], { manager, ...makeCapture() })
    ).toBe(0);
    expect(
      await runSimCommand('settings', ['set', 'appearance=dark', 'reduceMotion=true'], {
        manager,
        ...makeCapture(),
      })
    ).toBe(0);
    expect(
      await runSimCommand('mode', ['three', 'on', '--tilt-x', '10', '--zoom', '1.1'], {
        manager,
        ...makeCapture(),
      })
    ).toBe(0);

    const whCap = makeCapture();
    expect(await runSimCommand('what-happened', ['--all', '--flow'], { manager, ...whCap })).toBe(0);
    expect(whCap.text()).toContain('permission');
    expect(whCap.text()).toContain('location');
    expect(whCap.text()).toContain('push');

    const perfCap = makeCapture();
    expect(await runSimCommand('perf', ['run', '--frames', '10', '--json'], { manager, ...perfCap })).toBe(0);
    expect(JSON.parse(perfCap.text()).frames).toBe(10);

    const diagCap = makeCapture();
    expect(await runGetCommand(['diagnosis', '--json'], { manager, ...diagCap })).toBe(0);
    expect(JSON.parse(diagCap.text()).healthy).toBe(true);
  });
});

describe('Skill, Cleanup, Project Report, Setup & Toolchain Commands', () => {
  test('skill show & install ship all 5 bundled skills safely', async () => {
    const targetDir = makeTempDir('openpeach-skills-');
    const homeDir = makeTempDir('openpeach-skills-home-');

    const listCap = makeCapture();
    expect(await runSkillCommand(['show', '--json'], { ...listCap })).toBe(0);
    const catalog = JSON.parse(listCap.text());
    expect(catalog.skills.map((s: any) => s.name)).toEqual([...BUNDLED_SKILL_NAMES]);

    const showCap = makeCapture();
    expect(await runSkillCommand(['show', 'openpeach-debug'], { ...showCap })).toBe(0);
    expect(showCap.text()).toContain('name: openpeach-debug');
    expect(showCap.text()).toContain('what-happened');

    const installCap = makeCapture();
    expect(
      await runSkillCommand(['install', '--target', targetDir, '--json'], { ...installCap })
    ).toBe(0);
    const installed = JSON.parse(installCap.text());
    expect(installed.installed.length).toBe(5);
    for (const name of BUNDLED_SKILL_NAMES) {
      const skillFile = path.join(targetDir, name, 'SKILL.md');
      expect(fs.existsSync(skillFile)).toBe(true);
      expect(fs.readFileSync(skillFile, 'utf8')).toContain(`name: ${name}`);
    }

    // Install single skill to claude dir
    const claudeCap = makeCapture();
    expect(
      await runSkillCommand(['install', 'claude', 'openpeach-test'], { homeDir, ...claudeCap })
    ).toBe(0);
    expect(
      fs.existsSync(path.join(homeDir, '.claude', 'skills', 'openpeach-test', 'SKILL.md'))
    ).toBe(true);
  });

  test('cleanup defaults to dry-run, reclaims caches on --apply, and never touches profiles or source files', async () => {
    const workspace = makeTempDir('openpeach-clean-ws-');
    const stateDir = makeTempDir('openpeach-clean-state-');
    const tmpDir = makeTempDir('openpeach-clean-tmp-');

    // Create reclaimable artifacts
    fs.mkdirSync(path.join(workspace, '.openpeach-cache'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.openpeach-cache', 'bundle.bin'), 'x'.repeat(2048));
    fs.mkdirSync(path.join(stateDir, 'cache'), { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'cache', 'a.cache'), 'y'.repeat(1024));
    fs.mkdirSync(path.join(stateDir, 'downloads'), { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'downloads', 'sdk.tar'), 'z'.repeat(512));
    fs.mkdirSync(path.join(stateDir, 'recordings'), { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'recordings', 'old.oprec'), 'rec'.repeat(200));

    // Create protected persistent profile + project source file
    fs.mkdirSync(path.join(stateDir, 'bridge', 'profiles', 'prod-user'), { recursive: true });
    const profileFile = path.join(stateDir, 'bridge', 'profiles', 'prod-user', 'storage.json');
    fs.writeFileSync(profileFile, '{"kv":{"keep":"yes"}}');
    const srcFile = path.join(workspace, 'App.tsx');
    fs.writeFileSync(srcFile, 'export const App = () => null;');

    // Stale temp dir (2 hours old)
    const staleTmp = path.join(tmpDir, 'openpeach-stale-123');
    fs.mkdirSync(staleTmp, { recursive: true });
    fs.writeFileSync(path.join(staleTmp, 'tmp.dat'), '1234567890');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(staleTmp, twoHoursAgo, twoHoursAgo);

    // 1. Dry-run does NOT delete anything
    const dryCap = makeCapture();
    expect(
      await runCleanupCommand(['--json', '--state-dir', stateDir], {
        cwd: workspace,
        tmpDir,
        ...dryCap,
      })
    ).toBe(0);
    const dryReport = JSON.parse(dryCap.text());
    expect(dryReport.mode).toBe('dry-run');
    expect(dryReport.totalReclaimableBytes).toBeGreaterThanOrEqual(2048 + 1024 + 512 + 10);
    expect(dryReport.totalReclaimedBytes).toBe(0);
    expect(fs.existsSync(path.join(workspace, '.openpeach-cache', 'bundle.bin'))).toBe(true);
    // Recordings excluded unless --aggressive
    expect(dryReport.entries.some((e: any) => e.category === 'recordings')).toBe(false);

    // 2. Apply with --aggressive deletes caches + recordings, preserves profiles & source files
    const applyCap = makeCapture();
    expect(
      await runCleanupCommand(['--apply', '--aggressive', '--json', '--state-dir', stateDir], {
        cwd: workspace,
        tmpDir,
        ...applyCap,
      })
    ).toBe(0);
    const applyReport = JSON.parse(applyCap.text());
    expect(applyReport.mode).toBe('applied');
    expect(applyReport.totalReclaimedBytes).toBeGreaterThan(3500);
    expect(fs.existsSync(path.join(workspace, '.openpeach-cache'))).toBe(false);
    expect(fs.existsSync(path.join(stateDir, 'cache'))).toBe(false);
    expect(fs.existsSync(path.join(stateDir, 'recordings'))).toBe(false);
    expect(fs.existsSync(staleTmp)).toBe(false);
    // Protected assets remain completely intact!
    expect(fs.existsSync(profileFile)).toBe(true);
    expect(fs.existsSync(srcFile)).toBe(true);
  });

  test('project-report discovers multi-framework projects, extracts lockfiles, skips node_modules, and redacts credential URLs', async () => {
    const ws = makeTempDir('openpeach-report-');

    // 1. Expo / RN app with bun.lock, installed node_modules, and credential URL
    const rnDir = path.join(ws, 'apps', 'mobile-expo');
    fs.mkdirSync(path.join(rnDir, 'node_modules', 'expo'), { recursive: true });
    fs.writeFileSync(
      path.join(rnDir, 'package.json'),
      JSON.stringify({
        name: 'mobile-expo',
        repository: 'https://bot:ghp_secretToken999@github.com/acme/mobile-expo.git',
        dependencies: { expo: '^52.0.0', react: '19.0.0' },
      })
    );
    fs.writeFileSync(
      path.join(rnDir, 'bun.lock'),
      `{ "packages": { "expo": ["expo@52.1.3", {}], "react": ["react@19.0.1", {}] } }`
    );
    fs.writeFileSync(
      path.join(rnDir, 'node_modules', 'expo', 'package.json'),
      JSON.stringify({ name: 'expo', version: '52.1.3' })
    );
    // Nested package inside node_modules MUST be skipped
    fs.mkdirSync(path.join(rnDir, 'node_modules', 'hidden-app'), { recursive: true });
    fs.writeFileSync(
      path.join(rnDir, 'node_modules', 'hidden-app', 'package.json'),
      JSON.stringify({ name: 'should-be-skipped', dependencies: { 'react-native': '0.76.0' } })
    );

    // 2. SwiftUI SPM project with Package.resolved containing credential URL + Podfile.lock
    const iosDir = path.join(ws, 'apps', 'ios-swift');
    fs.mkdirSync(iosDir, { recursive: true });
    fs.writeFileSync(path.join(iosDir, 'Package.swift'), '// swift-tools-version: 6.0\n');
    fs.writeFileSync(
      path.join(iosDir, 'Package.resolved'),
      JSON.stringify({
        version: 2,
        pins: [
          {
            identity: 'kingfisher',
            location: 'https://user:myPass123@github.com/onevcat/Kingfisher.git',
            state: { version: '8.1.0' },
          },
        ],
      })
    );
    fs.writeFileSync(
      path.join(iosDir, 'Podfile.lock'),
      `PODS:\n  - Alamofire (5.9.1)\n\nDEPENDENCIES:\n  - Alamofire\n`
    );

    // 3. Android project with gradle/libs.versions.toml
    const androidDir = path.join(ws, 'apps', 'android-compose');
    fs.mkdirSync(path.join(androidDir, 'gradle'), { recursive: true });
    fs.writeFileSync(path.join(androidDir, 'settings.gradle.kts'), 'rootProject.name = "Demo"\n');
    fs.writeFileSync(
      path.join(androidDir, 'gradle', 'libs.versions.toml'),
      `[versions]\ncompose = "1.7.5"\n[libraries]\ncompose-ui = { module = "androidx.compose.ui:ui", version.ref = "compose" }\n`
    );

    const cap = makeCapture();
    expect(
      await runProjectReportCommand(['--app', ws, '--json'], {
        probeToolchains: false,
        ...cap,
      })
    ).toBe(0);

    const report = JSON.parse(cap.text());
    expect(report.projects.length).toBe(3);
    expect(report.projects.some((p: any) => p.name === 'should-be-skipped')).toBe(false);

    const expoProj = report.projects.find((p: any) => p.kind === 'expo');
    expect(expoProj).toBeDefined();
    expect(expoProj.repositoryUrl).not.toContain('ghp_secretToken999');
    expect(expoProj.repositoryUrl).toContain('[REDACTED]');
    const expoDep = expoProj.dependencies.find((d: any) => d.name === 'expo');
    expect(expoDep).toMatchObject({ declared: '^52.0.0', locked: '52.1.3', installed: '52.1.3' });

    const swiftProj = report.projects.find((p: any) => p.kind === 'swiftui');
    const kf = swiftProj.dependencies.find((d: any) => d.name === 'kingfisher');
    expect(kf.locked).toBe('8.1.0');
    expect(kf.location).not.toContain('myPass123');
    expect(swiftProj.dependencies.some((d: any) => d.name === 'Alamofire' && d.locked === '5.9.1')).toBe(true);

    const androidProj = report.projects.find((p: any) => p.kind === 'android');
    expect(
      androidProj.dependencies.some(
        (d: any) => d.name === 'androidx.compose.ui:ui' && d.declared === '1.7.5'
      )
    ).toBe(true);
  });

  test('setup --dry-run and --ci run 2-stage readiness checklist without mutating files', async () => {
    const appDir = makeTempDir('openpeach-setup-app-');
    const homeDir = makeTempDir('openpeach-setup-home-');
    const stateDir = makeTempDir('openpeach-setup-state-');
    fs.writeFileSync(
      path.join(appDir, 'package.json'),
      JSON.stringify({ name: 'sample-rn', dependencies: { 'react-native': '0.76.0' } })
    );

    const cap = makeCapture();
    expect(
      await runSetupCommand(['--app', appDir, '--dry-run', '--json'], {
        homeDir,
        stateDir,
        probeToolchains: false,
        ...cap,
      })
    ).toBe(0);

    const report = JSON.parse(cap.text());
    expect(report.ok).toBe(true);
    expect(report.stage1Ready).toBe(true);
    expect(report.mode.dryRun).toBe(true);
    expect(report.detectedProjects[0].kind).toBe('react-native');
    expect(report.steps.some((s: any) => s.stage === 1 && s.id === 'simulator-ready' && s.status === 'ready')).toBe(true);
    expect(report.steps.some((s: any) => s.stage === 2 && s.id === 'ci-workflow')).toBe(true);
    expect(report.steps.some((s: any) => s.stage === 2 && s.id === 'agents-md')).toBe(true);
    // Dry-run must NOT have written skills
    expect(fs.existsSync(path.join(homeDir, '.claude', 'skills'))).toBe(false);

    // CI mode is also strictly non-mutating even when --yes is passed
    const ciCap = makeCapture();
    expect(
      await runSetupCommand(['--app', appDir, '--yes', '--ci', '--json'], {
        homeDir,
        stateDir,
        probeToolchains: false,
        ...ciCap,
      })
    ).toBe(0);
    expect(fs.existsSync(path.join(homeDir, '.claude', 'skills'))).toBe(false);
  });

  test('toolchain manages runtime/compiler/sdk with SHA-256 verification, project pins, and version output', async () => {
    const stateDir = makeTempDir('openpeach-tc-state-');
    const appDir = makeTempDir('openpeach-tc-app-');
    const artifactFile = path.join(makeTempDir('openpeach-tc-art-'), 'runtime-1.2.0.tar');
    fs.writeFileSync(artifactFile, 'openpeach-runtime-binary-fixture-v1.2.0');
    const goodSha = computeFileSha256(artifactFile);

    // Reject bad SHA-256 checksum
    const badCap = makeCapture();
    expect(
      await runRuntimeCommand(
        ['install', '1.2.0', '--from', artifactFile, '--sha256', '0'.repeat(64)],
        { stateDir, ...badCap }
      )
    ).toBe(1);
    expect(badCap.errText()).toContain('SHA-256 checksum mismatch');

    // Install with valid SHA-256 checksum
    const okCap = makeCapture();
    expect(
      await runRuntimeCommand(
        ['install', '1.2.0', '--from', artifactFile, '--sha256', goodSha, '--json'],
        { stateDir, ...okCap }
      )
    ).toBe(0);
    expect(JSON.parse(okCap.text()).sha256).toBe(goodSha);

    // Install second version & test use / project pin precedence / remove
    expect(await runRuntimeCommand(['install', '1.3.0'], { stateDir, ...makeCapture() })).toBe(0);
    expect(await runRuntimeCommand(['use', '1.3.0'], { stateDir, ...makeCapture() })).toBe(0);

    // Project pin overrides active managed version in `which`
    fs.writeFileSync(
      path.join(appDir, 'openpeach.json'),
      JSON.stringify({ toolchain: { runtime: '1.2.0', sdk: { swift: '6.0.2-wasm' } } })
    );
    const whichCap = makeCapture();
    expect(
      await runRuntimeCommand(['which', '--app', appDir, '--json'], { stateDir, ...whichCap })
    ).toBe(0);
    expect(JSON.parse(whichCap.text())).toMatchObject({
      version: '1.2.0',
      source: 'project-pin',
    });

    // Compiler & SDK swift/kotlin
    expect(
      await runCompilerCommand(['install', 'clang-19'], { stateDir, ...makeCapture() })
    ).toBe(0);
    expect(
      await runSdkCommand(['swift', 'install', '6.0.2-wasm'], { stateDir, ...makeCapture() })
    ).toBe(0);
    expect(
      await runSdkCommand(['kotlin', 'install', '2.1.0'], { stateDir, ...makeCapture() })
    ).toBe(0);

    const sdkListCap = makeCapture();
    expect(await runSdkCommand(['list', '--json'], { stateDir, ...sdkListCap })).toBe(0);
    const sdkList = JSON.parse(sdkListCap.text());
    expect(sdkList.swift.active).toBe('6.0.2-wasm');
    expect(sdkList.kotlin.active).toBe('2.1.0');

    // Detailed version output
    const verCap = makeCapture();
    expect(
      await runVersionCommand(['--app', appDir, '--json'], {
        stateDir,
        probeHost: false,
        ...verCap,
      })
    ).toBe(0);
    const ver = JSON.parse(verCap.text());
    expect(ver.cliVersion).toBeTruthy();
    expect(ver.managed.activeRuntime).toBe('1.3.0');
    expect(ver.managed.activeCompiler).toBe('clang-19');
    expect(ver.managed.activeSwiftSdk).toBe('6.0.2-wasm');
    expect(ver.managed.activeKotlinSdk).toBe('2.1.0');
    expect(ver.projectPins.runtime).toBe('1.2.0');

    // Remove runtime
    expect(await runRuntimeCommand(['remove', '1.3.0'], { stateDir, ...makeCapture() })).toBe(0);
    const listAfterCap = makeCapture();
    expect(await runRuntimeCommand(['list', '--json'], { stateDir, ...listAfterCap })).toBe(0);
    expect(JSON.parse(listAfterCap.text()).entries.map((e: any) => e.version)).toEqual(['1.2.0']);

    // Security: ToolchainManager.remove ignores tampered installPath & refuses escaping symlinks
    const outsideVictim = makeTempDir('openpeach-tc-victim-');
    fs.writeFileSync(path.join(outsideVictim, 'keep.txt'), 'do-not-delete');
    const tcMgr = new ToolchainManager(stateDir);
    const regFile = path.join(stateDir, 'toolchain-registry.json');
    const reg = JSON.parse(fs.readFileSync(regFile, 'utf8'));
    reg.entries.push({
      category: 'runtime',
      version: '9.9.9',
      installPath: outsideVictim,
      source: 'tampered',
      sha256: null,
      installedAt: new Date().toISOString(),
    });
    fs.writeFileSync(regFile, JSON.stringify(reg, null, 2));
    tcMgr.remove('runtime', '9.9.9');
    expect(fs.existsSync(path.join(outsideVictim, 'keep.txt'))).toBe(true);

    // Symlink at target path pointing outside baseDir is refused
    const symlinkTarget = path.join(stateDir, 'runtimes', '8.8.8');
    fs.symlinkSync(outsideVictim, symlinkTarget);
    const reg2 = JSON.parse(fs.readFileSync(regFile, 'utf8'));
    reg2.entries.push({
      category: 'runtime',
      version: '8.8.8',
      installPath: symlinkTarget,
      source: 'tampered',
      sha256: null,
      installedAt: new Date().toISOString(),
    });
    fs.writeFileSync(regFile, JSON.stringify(reg2, null, 2));
    expect(() => tcMgr.remove('runtime', '8.8.8')).toThrow(/escaping toolchain directory/);
    expect(fs.existsSync(path.join(outsideVictim, 'keep.txt'))).toBe(true);
    fs.unlinkSync(symlinkTarget);

    // Path traversal version string refused
    expect(() => tcMgr.remove('runtime', '../outside')).toThrow();

    // Overlapping --from directory rejected
    const installedDir = path.join(stateDir, 'runtimes', '1.2.0');
    expect(() => tcMgr.install('runtime', '1.2.0', { from: installedDir })).toThrow(/overlaps/);
    expect(() => tcMgr.install('runtime', '1.2.0', { from: stateDir })).toThrow(/overlaps/);
  });

  test('cleanup validates missing --state-dir/--cwd with exit 2 and records per-entry deletion failures resiliently', async () => {
    const missingStateCap = makeCapture();
    expect(await runCleanupCommand(['--state-dir'], { ...missingStateCap })).toBe(2);
    const missingCwdCap = makeCapture();
    expect(await runCleanupCommand(['--cwd', '--apply'], { ...missingCwdCap })).toBe(2);

    // Per-entry rmSync failure is recorded without aborting remaining entries
    const workspace = makeTempDir('openpeach-clean-err-ws-');
    const stateDir = makeTempDir('openpeach-clean-err-state-');
    const projCache = path.join(workspace, '.openpeach-cache');
    const globalCache = path.join(stateDir, 'cache');
    fs.mkdirSync(projCache, { recursive: true });
    fs.writeFileSync(path.join(projCache, 'a.bin'), '12345');
    fs.mkdirSync(globalCache, { recursive: true });
    fs.writeFileSync(path.join(globalCache, 'b.bin'), '67890');

    const origRmSync = fs.rmSync;
    (fs as any).rmSync = (target: fs.PathLike, opts?: fs.RmOptions) => {
      if (String(target) === projCache) {
        throw new Error('EACCES: simulated permission denied');
      }
      return origRmSync(target, opts);
    };
    try {
      const cap = makeCapture();
      expect(
        await runCleanupCommand(['--apply', '--json', '--state-dir', stateDir], {
          cwd: workspace,
          tmpDir: makeTempDir('openpeach-clean-err-tmp-'),
          ...cap,
        })
      ).toBe(0);
      const rep = JSON.parse(cap.text());
      expect(rep.failedCount).toBe(1);
      const failedEntry = rep.entries.find((e: any) => e.path === projCache);
      const okEntry = rep.entries.find((e: any) => e.path === globalCache);
      expect(failedEntry.deleted).toBe(false);
      expect(failedEntry.error).toContain('EACCES');
      expect(okEntry.deleted).toBe(true);
      expect(fs.existsSync(globalCache)).toBe(false);
    } finally {
      (fs as any).rmSync = origRmSync;
    }

    // Skill command returns exit 2 on missing --target or unknown extra positionals
    expect(await runSkillCommand(['install', '--target'], { ...makeCapture() })).toBe(2);
    expect(
      await runSkillCommand(['install', 'claude', 'openpeach-debug', 'extra-unknown'], {
        homeDir: makeTempDir('openpeach-skill-extra-'),
        ...makeCapture(),
      })
    ).toBe(2);
  });
});
