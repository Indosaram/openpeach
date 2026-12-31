import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_CLI_CONFIG,
  loadCliConfig,
  runConfigCommand,
} from '../src/commands/config.ts';
import { runUpgradeCommand } from '../src/commands/toolchain.ts';
import {
  buildMcpbManifest,
  CLI_MIRROR_MCP_TOOLS,
  createMcpServerController,
  MCP_CORE_TOOLS,
  MCP_TOOLS,
} from '../src/commands/mcp.ts';
import { installOpenPeachTestBridge } from '../../web/src/test-bridge.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Epic 1.2: openpeach config, upgrade, 1:1 local MCP & __sootsimTest alias', () => {
  test('openpeach config supports list, set, shorthand (<key> <val>), get, unset, reset, and validation', async () => {
    const dir = makeTempDir('openpeach-e12-cfg-');
    const configPath = path.join(dir, 'config.json');
    try {
      const run = async (args: string[]) => {
        const out: string[] = [];
        const err: string[] = [];
        const code = await runConfigCommand(args, {
          configPath,
          stdout: (l) => out.push(l),
          stderr: (l) => err.push(l),
        });
        return { code, stdout: out.join('\n'), stderr: err.join('\n') };
      };

      // Default list
      const initial = await run(['list', '--json']);
      expect(initial.code).toBe(0);
      expect(JSON.parse(initial.stdout).values).toEqual(DEFAULT_CLI_CONFIG);

      // Peach-style shorthand: `openpeach config always-stream on`
      const shorthand = await run(['always-stream', 'on', '--json']);
      expect(shorthand.code).toBe(0);
      expect(JSON.parse(shorthand.stdout).value).toBe(true);

      // Explicit set + get
      const setDev = await run(['set', 'default-device', 'pixel-10', '--json']);
      expect(setDev.code).toBe(0);
      expect(loadCliConfig({ configPath }).config['default-device']).toBe('pixel-10');

      const getDev = await run(['get', 'default-device']);
      expect(getDev.code).toBe(0);
      expect(getDev.stdout.trim()).toBe('pixel-10');

      // Invalid values rejected with exit 2
      const badDev = await run(['set', 'default-device', 'nokia-3310']);
      expect(badDev.code).toBe(2);
      const badPort = await run(['set', 'default-port', '99999']);
      expect(badPort.code).toBe(2);

      // Unset reverts single key
      const unsetRes = await run(['unset', 'always-stream', '--json']);
      expect(unsetRes.code).toBe(0);
      expect(loadCliConfig({ configPath }).config['always-stream']).toBe(false);
      expect(loadCliConfig({ configPath }).config['default-device']).toBe('pixel-10');

      // Reset clears all overrides
      const resetRes = await run(['reset', '--json']);
      expect(resetRes.code).toBe(0);
      expect(loadCliConfig({ configPath }).overrides).toEqual({});
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('openpeach upgrade checks latest version and runs bun add -g on --apply', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const spawned: string[][] = [];

    const checkCode = await runUpgradeCommand(['--check', '--json'], {
      probeHost: false,
      stdout: (l) => out.push(l),
      stderr: (l) => err.push(l),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ version: '9.9.9' }),
      }),
    });
    expect(checkCode).toBe(0);
    const checkJson = JSON.parse(out.join('\n'));
    expect(checkJson.latestVersion).toBe('9.9.9');
    expect(checkJson.updateAvailable).toBe(true);
    expect(checkJson.applied).toBe(false);

    out.length = 0;
    const applyCode = await runUpgradeCommand(['--apply', '--json'], {
      probeHost: false,
      stdout: (l) => out.push(l),
      stderr: (l) => err.push(l),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ version: '9.9.9' }),
      }),
      spawnFn: (cmd) => {
        spawned.push(cmd);
        return { exitCode: 0, stdout: 'installed @openpeach/cli@9.9.9', stderr: '' };
      },
    });
    expect(applyCode).toBe(0);
    expect(spawned).toEqual([['bun', 'add', '-g', '@openpeach/cli@latest']]);
    expect(JSON.parse(out.join('\n')).applied).toBe(true);
  });

  test('MCP exposes 1:1 CLI mirror tools, inline PNG for screenshot, legacy toggle, and .mcpb manifest', async () => {
    expect(MCP_TOOLS.length).toBe(MCP_CORE_TOOLS.length + CLI_MIRROR_MCP_TOOLS.length);

    const controller = createMcpServerController({ target: 'demo', device: 'iphone-17-pro' });
    const listRes = (await controller.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    })) as { result: { tools: Array<{ name: string }> } };
    const names = listRes.result.tools.map((t) => t.name);
    expect(names).toContain('openpeach_describe');
    expect(names).toContain('describe');
    expect(names).toContain('do');
    expect(names).toContain('screenshot');
    expect(names).toContain('config');
    expect(names).toContain('doctor');

    // Call 1:1 `config` mirror tool
    const cfgDir = makeTempDir('openpeach-e12-mcpcfg-');
    try {
      const cfgPath = path.join(cfgDir, 'config.json');
      const cfgCall = (await controller.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'config', arguments: { args: ['list', '--json', '--config', cfgPath] } },
      })) as { result: { isError?: boolean; content: Array<{ text: string }> } };
      expect(cfgCall.result.isError).toBeUndefined();
      expect(JSON.parse(cfgCall.result.content[0]!.text).values['default-device']).toBe('iphone-17-pro');
    } finally {
      fs.rmSync(cfgDir, { recursive: true, force: true });
    }

    // Call 1:1 `screenshot` mirror tool returns inline base64 PNG image
    const shotCall = (await controller.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'screenshot', arguments: {} },
    })) as { result: { content: Array<{ type: string; mimeType?: string; data?: string }> } };
    const img = shotCall.result.content.find((c) => c.type === 'image');
    expect(img?.mimeType).toBe('image/png');
    expect((img?.data?.length ?? 0) > 100).toBe(true);

    // Legacy-only toggle omits mirror tools
    const legacy = createMcpServerController({ exposeCliTools: false });
    const legacyList = (await legacy.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/list',
    })) as { result: { tools: Array<{ name: string }> } };
    expect(legacyList.result.tools.length).toBe(MCP_CORE_TOOLS.length);

    // .mcpb manifest builder
    const manifest = buildMcpbManifest({ command: '/usr/local/bin/openpeach', version: '1.0.1' });
    expect(manifest.name).toBe('openpeach');
    expect(manifest.version).toBe('1.0.1');
    expect((manifest.tools as unknown[]).length).toBe(MCP_TOOLS.length);
  });

  test('installOpenPeachTestBridge installs both __openpeachTest and __sootsimTest alias and cleans up on uninstall', () => {
    const fakeWindow: Record<string, unknown> = {};
    const instance = installOpenPeachTestBridge(
      {
        getScene: () => ({ id: 'root', type: 'View', frame: { x: 0, y: 0, width: 393, height: 852 }, children: [] }),
        getViewport: () => ({ width: 402, height: 874 }),
      },
      fakeWindow
    );
    expect(fakeWindow.__openpeachTest).toBe(instance.api);
    expect(fakeWindow.__sootsimTest).toBe(instance.api);

    instance.uninstall(fakeWindow);
    expect(fakeWindow.__openpeachTest).toBeUndefined();
    expect(fakeWindow.__sootsimTest).toBeUndefined();
  });
});
