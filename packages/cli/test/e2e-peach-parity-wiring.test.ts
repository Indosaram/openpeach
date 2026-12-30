import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMcpServerController, MCP_TOOLS } from '../src/commands/mcp.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_PATH = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-wiring-e2e-'));

afterAll(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

function runCli(args: string[], cwd = TMP_DIR, extraEnv: Record<string, string> = {}) {
  const proc = Bun.spawnSync(['bun', CLI_PATH, ...args], {
    cwd,
    env: {
      ...process.env,
      OPENPEACH_BRIDGE_STATE_DIR: path.join(TMP_DIR, 'bridge-state'),
      ...extraEnv,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString('utf8'),
    stderr: proc.stderr.toString('utf8'),
  };
}

describe('End-to-End CLI & MCP Peach Parity Wiring', () => {
  test('CLI help documents new Maestro/Detox/Bridge/Stream/Skill/Toolchain commands', () => {
    const res = runCli(['--help']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('openpeach find');
    expect(res.stdout).toContain('openpeach assert');
    expect(res.stdout).toContain('openpeach wait');
    expect(res.stdout).toContain('openpeach what-happened');
    expect(res.stdout).toContain('openpeach stream');
    expect(res.stdout).toContain('openpeach skill');
    expect(res.stdout).toContain('--report-card');
  });

  test('CLI Maestro --list-compat, init, validate, run flow, and --report-card work end-to-end', () => {
    const compat = runCli(['test', '--list-compat']);
    expect(compat.exitCode).toBe(0);
    expect(compat.stdout).toContain('tapOn');
    expect(compat.stdout).toContain('assertVisible');

    const flowDir = path.join(TMP_DIR, 'maestro-e2e');
    fs.mkdirSync(flowDir, { recursive: true });
    const flowPath = path.join(flowDir, 'counter.yaml');
    fs.writeFileSync(
      flowPath,
      [
        'appId: com.openpeach.demo',
        '---',
        '- launchApp: {}',
        '- tapOn:',
        '    id: btn-inc',
        '- takeScreenshot: after-tap',
      ].join('\n'),
      'utf8'
    );

    const validated = runCli(['test', 'validate', flowPath]);
    expect(validated.exitCode).toBe(0);
    expect(validated.stdout).toContain('VALID');

    const ran = runCli(['test', flowPath, '--target', 'demo', '--json']);
    expect(ran.exitCode).toBe(0);
    const suite = JSON.parse(ran.stdout) as { passed: boolean; passedFlows: number };
    expect(suite.passed).toBe(true);
    expect(suite.passedFlows).toBe(1);

    const cardOut = path.join(TMP_DIR, 'card-out');
    const card = runCli(['test', flowPath, '--target', 'demo', '--report-card', '--out', cardOut]);
    expect(card.exitCode).toBe(0);
    expect(fs.existsSync(path.join(cardOut, 'report.json'))).toBe(true);
    expect(fs.existsSync(path.join(cardOut, 'report.html'))).toBe(true);
  }, 30_000);

  test('CLI agent verbs (find, assert, device list, skill show, cleanup, version, project-report, setup) work end-to-end', () => {
    const devices = runCli(['device', 'list', '--json']);
    expect(devices.exitCode).toBe(0);
    expect(devices.stdout).toContain('iphone-duo');
    expect(devices.stdout).toContain('galaxy-s26-ultra');

    const found = runCli(['find', '--interactive-targets']);
    expect(found.exitCode).toBe(0);
    expect(found.stdout.length).toBeGreaterThan(0);

    const skill = runCli(['skill', 'show']);
    expect(skill.exitCode).toBe(0);
    expect(skill.stdout).toContain('openpeach-debug');
    expect(skill.stdout).toContain('openpeach-test');

    const cleanup = runCli(['cleanup', '--json']);
    expect(cleanup.exitCode).toBe(0);
    expect(() => JSON.parse(cleanup.stdout)).not.toThrow();

    const ver = runCli(['version', '--json']);
    expect(ver.exitCode).toBe(0);
    const parsedVer = JSON.parse(ver.stdout) as { cliVersion: string };
    expect(parsedVer.cliVersion.length).toBeGreaterThan(0);

    const setup = runCli(['setup', '--dry-run', '--json', '--app', REPO_ROOT]);
    expect(setup.exitCode).toBe(0);
    expect(() => JSON.parse(setup.stdout)).not.toThrow();
  }, 30_000);

  test('CLI screenshot layers and record --frames export real PNGs', () => {
    const layersDir = path.join(TMP_DIR, 'layers-out');
    const layers = runCli(['screenshot', 'layers', '--ids', 'btn-inc', '--target', 'demo', '--out-dir', layersDir, '--json']);
    expect(layers.exitCode).toBe(0);
    expect(fs.existsSync(path.join(layersDir, 'full.png'))).toBe(true);
    expect(fs.existsSync(path.join(layersDir, 'manifest.json'))).toBe(true);

    const framesDir = path.join(TMP_DIR, 'frames-out');
    const rec = runCli(['record', '--frames', '2', '--out', framesDir, '--target', 'demo', '--json']);
    expect(rec.exitCode).toBe(0);
    const recParsed = JSON.parse(rec.stdout) as { format: string; frameCount: number };
    expect(recParsed.format).toBe('frames');
    expect(recParsed.frameCount).toBe(2);
  }, 30_000);

  test('MCP server exposes new sim_command, test_maestro, and compat tools alongside existing tools', async () => {
    const toolNames = MCP_TOOLS.map((t) => t.name);
    expect(toolNames).toContain('openpeach_describe');
    expect(toolNames).toContain('openpeach_studio_edit');
    expect(toolNames).toContain('openpeach_sim_command');
    expect(toolNames).toContain('openpeach_test_maestro');
    expect(toolNames).toContain('openpeach_compat');

    const controller = createMcpServerController({ target: 'demo', device: 'iphone-17-pro' });

    const simRes = await controller.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'openpeach_sim_command',
        arguments: { command: 'device', args: ['list', '--json'] },
      },
    });
    expect(simRes && !Array.isArray(simRes) && !simRes.error).toBe(true);
    const simResult = (simRes as { result: { content: Array<{ text: string }>; isError?: boolean } }).result;
    expect(simResult.isError).toBeUndefined();
    expect(simResult.content[0]!.text).toContain('iphone-17-pro');

    const compatRes = await controller.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'openpeach_compat',
        arguments: { projectDir: path.join(REPO_ROOT, 'examples/rn-app'), format: 'json' },
      },
    });
    const compatResult = (compatRes as { result: { content: Array<{ text: string }>; isError?: boolean } }).result;
    expect(compatResult.isError).toBeUndefined();
    expect(JSON.parse(compatResult.content[0]!.text).framework).toBe('react-native');

    const flowFile = path.join(TMP_DIR, 'mcp-flow.yaml');
    fs.writeFileSync(
      flowFile,
      [
        '- tapOn:',
        '    id: btn-inc',
        '- assertVisible: "Count: 1"',
        '- launchApp: {}',
        '- assertVisible: "Count: 0"',
        '- tapOn:',
        '    id: btn-inc',
        '- assertVisible: "Count: 1"',
      ].join('\n'),
      'utf8'
    );
    const maestroRes = await controller.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'openpeach_test_maestro',
        arguments: { path: flowFile },
      },
    });
    const maestroResult = (maestroRes as { result: { content: Array<{ text: string }>; isError?: boolean } }).result;
    expect(maestroResult.isError).toBeUndefined();
    expect(JSON.parse(maestroResult.content[0]!.text).passed).toBe(true);
  });

  test('CLI Maestro launchApp reset propagates via QA proxy, CI report-card failures return exit 1, and set/ios/validate flags route properly', () => {
    // 1. launchApp reset propagation in CLI `openpeach test`
    const resetFlow = path.join(TMP_DIR, 'reset-propagation.yaml');
    fs.writeFileSync(
      resetFlow,
      [
        'appId: com.openpeach.demo',
        '---',
        '- tapOn:',
        '    id: btn-inc',
        '- assertVisible: "Count: 1"',
        '- launchApp: {}',
        '- assertVisible: "Count: 0"',
        '- tapOn:',
        '    id: btn-inc',
        '- assertVisible: "Count: 1"',
      ].join('\n'),
      'utf8'
    );
    const resetRun = runCli(['test', resetFlow, '--target', 'demo', '--json']);
    expect(resetRun.exitCode).toBe(0);
    expect(JSON.parse(resetRun.stdout).passed).toBe(true);

    // 2. Failing Maestro flow under CI=1 with --report-card MUST exit with code 1 (not 0)
    const failingFlow = path.join(TMP_DIR, 'failing-ci.yaml');
    fs.writeFileSync(
      failingFlow,
      ['appId: com.openpeach.demo', '---', '- assertVisible: "DOES_NOT_EXIST_EVER"'].join('\n'),
      'utf8'
    );
    const ciCardOut = path.join(TMP_DIR, 'ci-fail-card');
    const ciFailRun = runCli(
      ['test', failingFlow, '--target', 'demo', '--report-card', '--out', ciCardOut],
      TMP_DIR,
      { CI: '1' }
    );
    expect(ciFailRun.exitCode).toBe(1);

    // 3. `openpeach test validate --json <flow>` collects positional flow path cleanly
    const valJson = runCli(['test', 'validate', '--json', resetFlow]);
    expect(valJson.exitCode).toBe(0);
    expect(JSON.parse(valJson.stdout).valid).toBe(true);

    // 4. `openpeach set appearance=dark` prepends 'set' subcommand for settings
    const setRes = runCli(['set', 'appearance=dark']);
    expect(setRes.exitCode).toBe(0);
    expect(JSON.parse(setRes.stdout).appearance).toBe('dark');

    // 5. `openpeach ios rn --json` opens rn target via positional fallback
    const iosRn = runCli(['ios', 'rn', '--json']);
    expect(iosRn.exitCode).toBe(0);
    const iosRnParsed = JSON.parse(iosRn.stdout) as { target: string; deviceId: string };
    expect(iosRnParsed.target).toBe('rn');
    expect(iosRnParsed.deviceId).toBe('iphone-17-pro');
  }, 30_000);
});
