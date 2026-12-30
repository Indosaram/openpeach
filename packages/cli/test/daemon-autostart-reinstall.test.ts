import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  installDaemonAutostart,
  LINUX_SYSTEMD_UNIT_NAME,
  WINDOWS_TASK_NAME,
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

// Minimal Task Scheduler stand-in for one task, following schtasks(1) and the task XML
// schema: /Create /F replaces the registered definition without touching a running
// instance; /End terminates it; /Run starts one unless an instance is already running
// (MultipleInstancesPolicy IgnoreNew).
function createFakeTaskScheduler() {
  let registeredArgs: string | null = null;
  let runningArgs: string | null = null;

  const readArguments = (xmlPath: string): string | null => {
    const raw = fs.readFileSync(xmlPath);
    const text =
      raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe
        ? raw.subarray(2).toString('utf16le')
        : raw.toString('utf8');
    const match = /<Arguments>([^<]*)<\/Arguments>/.exec(text);
    return match ? match[1] ?? null : null;
  };

  const runner: AutostartCommandRunner = (command, args) => {
    const tn = args.indexOf('/TN');
    if (command !== 'schtasks' || tn < 0 || args[tn + 1] !== WINDOWS_TASK_NAME) {
      return { exitCode: 1, stdout: '', stderr: `unexpected ${command} ${args.join(' ')}` };
    }
    const notFound = { exitCode: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.' };
    switch (args[0]) {
      case '/Create': {
        const xml = args.indexOf('/XML');
        const xmlPath = xml >= 0 ? args[xml + 1] : undefined;
        if (!xmlPath) return { exitCode: 1, stdout: '', stderr: 'missing /XML' };
        if (registeredArgs !== null && !args.includes('/F')) {
          return { exitCode: 1, stdout: '', stderr: 'ERROR: Cannot create a file when that file already exists.' };
        }
        registeredArgs = readArguments(xmlPath);
        break;
      }
      case '/End':
        if (registeredArgs === null) return notFound;
        runningArgs = null;
        break;
      case '/Run':
        if (registeredArgs === null) return notFound;
        if (runningArgs === null) runningArgs = registeredArgs;
        break;
      case '/Delete':
        if (registeredArgs === null) return notFound;
        registeredArgs = null;
        break;
      default:
        return { exitCode: 1, stdout: '', stderr: `unsupported ${args[0]}` };
    }
    return { exitCode: 0, stdout: 'SUCCESS', stderr: '' };
  };

  return { runner, running: () => runningArgs };
}

describe('Windows daemon autostart reinstall', () => {
  test('install starts the task and a reinstall with a new port leaves the new definition running', async () => {
    const localAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-autostart-win-reinstall-'));
    tempDirs.push(localAppData);
    const scheduler = createFakeTaskScheduler();
    const base = {
      platform: 'win32',
      localAppData,
      bunPath: 'C:\\Program Files\\Bun\\bun.exe',
      cliEntry: 'C:\\openpeach\\cli.ts',
      env: {},
      commandRunner: scheduler.runner,
    };

    await installDaemonAutostart({ ...base, port: 4001 });
    expect(scheduler.running()).toContain('--port 4001');

    await installDaemonAutostart({ ...base, port: 4002 });
    expect(scheduler.running()).toContain('--port 4002');
  });
});
