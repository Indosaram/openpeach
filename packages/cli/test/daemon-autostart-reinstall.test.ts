import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  installDaemonAutostart,
  LINUX_SYSTEMD_UNIT_NAME,
  type AutostartCommandRunner,
} from '../src/daemon/autostart.ts';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Minimal `systemctl --user` stand-in for one unit, following systemctl(1):
// daemon-reload re-reads the unit file; `start` (incl. `enable --now`) on an
// active unit is a no-op; `restart` stops and starts with the loaded definition.
function createFakeUserSystemd(unitPath: string) {
  let loadedExecStart: string | null = null;
  let runningExecStart: string | null = null;
  let enabled = false;

  const readExecStart = (): string | null => {
    if (!fs.existsSync(unitPath)) return null;
    const line = fs.readFileSync(unitPath, 'utf8').split('\n').find((l) => l.startsWith('ExecStart='));
    return line ?? null;
  };

  const start = () => {
    if (runningExecStart === null) runningExecStart = loadedExecStart;
  };

  const runner: AutostartCommandRunner = (command, args) => {
    if (command !== 'systemctl' || args[0] !== '--user') {
      return { exitCode: 1, stdout: '', stderr: `unexpected ${command} ${args.join(' ')}` };
    }
    const [verb, ...rest] = args.slice(1);
    const now = rest.includes('--now');
    const units = rest.filter((a) => !a.startsWith('--'));
    if (verb !== 'daemon-reload' && !units.includes(LINUX_SYSTEMD_UNIT_NAME)) {
      return { exitCode: 1, stdout: '', stderr: `unknown unit in ${args.join(' ')}` };
    }
    switch (verb) {
      case 'daemon-reload':
        loadedExecStart = readExecStart();
        break;
      case 'enable':
        enabled = true;
        if (now) start();
        break;
      case 'start':
        start();
        break;
      case 'restart':
        runningExecStart = loadedExecStart;
        break;
      default:
        return { exitCode: 1, stdout: '', stderr: `unsupported verb ${verb}` };
    }
    return { exitCode: 0, stdout: '', stderr: '' };
  };

  return { runner, running: () => runningExecStart, isEnabled: () => enabled };
}

describe('Linux daemon autostart reinstall', () => {
  test('re-running install with a new port leaves the user service running the new definition', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-autostart-reinstall-'));
    tempDirs.push(home);
    const unitPath = path.join(home, '.config', 'systemd', 'user', LINUX_SYSTEMD_UNIT_NAME);
    const systemd = createFakeUserSystemd(unitPath);
    const base = {
      platform: 'linux',
      homeDir: home,
      bunPath: '/usr/bin/bun',
      cliEntry: '/opt/openpeach/cli.ts',
      env: {},
      commandRunner: systemd.runner,
    };

    await installDaemonAutostart({ ...base, port: 4001 });
    expect(systemd.running()).toContain('--port 4001');

    const second = await installDaemonAutostart({ ...base, port: 4002 });
    expect(second.content).toContain('--port 4002');
    expect(systemd.isEnabled()).toBe(true);
    expect(systemd.running()).toContain('--port 4002');
  });
});
