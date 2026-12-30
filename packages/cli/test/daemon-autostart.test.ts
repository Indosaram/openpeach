import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AutostartError,
  LINUX_SYSTEMD_UNIT_NAME,
  MACOS_LAUNCHD_LABEL,
  MANUAL_START_FALLBACK_HINT,
  WINDOWS_TASK_NAME,
  escapeXml,
  generateAutostartDefinition,
  installDaemonAutostart,
  quoteSystemdArg,
  quoteWindowsArg,
  uninstallDaemonAutostart,
  type AutostartCommandRunner,
} from '../src/daemon/autostart.ts';
import { DEFAULT_DAEMON_PORT } from '../src/daemon/protocol.ts';

const tempDirs: string[] = [];

function makeTempDir(label = 'openpeach autostart'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${label}-`));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('autostart escaping & quoting helpers', () => {
  test('escapeXml escapes all 5 XML special characters', () => {
    expect(escapeXml(`a & b <c> "d" 'e'`)).toBe('a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;');
  });

  test('quoteSystemdArg quotes paths with spaces and escapes special chars', () => {
    expect(quoteSystemdArg('/usr/local/bin/bun')).toBe('/usr/local/bin/bun');
    expect(quoteSystemdArg('/home/Jane Doe/bin/bun')).toBe('"/home/Jane Doe/bin/bun"');
    expect(quoteSystemdArg('/home/a "b"/100%$HOME')).toBe('"/home/a \\"b\\"/100%%$$HOME"');
  });

  test('quoteWindowsArg quotes paths with spaces and handles quotes/backslashes', () => {
    expect(quoteWindowsArg('daemon')).toBe('daemon');
    expect(quoteWindowsArg('C:\\Program Files\\Open Peach\\cli.ts')).toBe(
      '"C:\\Program Files\\Open Peach\\cli.ts"',
    );
    expect(quoteWindowsArg('say "hi"')).toBe('"say \\"hi\\""');
  });
});

describe('macOS (darwin) launchd generator & installer', () => {
  test('renders valid plist XML with escaped paths containing spaces & XML chars', () => {
    const tmpHome = makeTempDir('mac home with spaces');
    const def = generateAutostartDefinition({
      platform: 'darwin',
      homeDir: tmpHome,
      uid: 502,
      bunPath: '/Users/Jane & Doe/My Tools/bun',
      cliEntry: '/Users/Jane & Doe/My Projects/openpeach/cli.ts',
      port: 4888,
    });

    expect(def.platform).toBe('darwin');
    expect(def.serviceName).toBe(MACOS_LAUNCHD_LABEL);
    expect(def.targetPath).toBe(
      path.join(tmpHome, 'Library', 'LaunchAgents', 'dev.openpeach.daemon.plist'),
    );
    expect(def.logPath).toBe(path.join(tmpHome, '.cache', 'openpeach', 'daemon.log'));

    expect(def.content).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(def.content).toContain('<key>Label</key>\n  <string>dev.openpeach.daemon</string>');
    expect(def.content).toContain('<string>/Users/Jane &amp; Doe/My Tools/bun</string>');
    expect(def.content).toContain('<string>/Users/Jane &amp; Doe/My Projects/openpeach/cli.ts</string>');
    expect(def.content).toContain('<string>daemon</string>');
    expect(def.content).toContain('<string>start</string>');
    expect(def.content).toContain('<string>--foreground</string>');
    expect(def.content).toContain('<string>--port</string>');
    expect(def.content).toContain('<string>4888</string>');
    expect(def.content).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(def.content).toContain('<key>KeepAlive</key>\n  <true/>');
    expect(def.content).toContain(`<key>StandardOutPath</key>\n  <string>${escapeXml(def.logPath!)}</string>`);
    expect(def.content).toContain(`<key>StandardErrorPath</key>\n  <string>${escapeXml(def.logPath!)}</string>`);
  });

  test('install and uninstall write/remove plist and run launchctl idempotently', async () => {
    const tmpHome = makeTempDir('mac install');
    const calls: Array<{ command: string; args: string[] }> = [];
    const runner: AutostartCommandRunner = (command, args) => {
      calls.push({ command, args });
      // Simulate bootout returning non-zero when service is not yet loaded
      if (args[0] === 'bootout') {
        return { exitCode: 3, stdout: '', stderr: 'No such process' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const installed = await installDaemonAutostart({
      platform: 'darwin',
      homeDir: tmpHome,
      uid: 501,
      bunPath: '/Users/Jane Doe/.bun/bin/bun',
      cliEntry: '/Users/Jane Doe/openpeach/cli.ts',
      commandRunner: runner,
    });

    expect(installed.ok).toBe(true);
    expect(installed.dryRun).toBe(false);
    expect(fs.existsSync(installed.targetPath)).toBe(true);
    expect(fs.existsSync(path.dirname(installed.logPath!))).toBe(true);
    expect(fs.readFileSync(installed.targetPath, 'utf8')).toBe(installed.content);
    expect(calls).toEqual([
      { command: 'launchctl', args: ['bootout', 'gui/501/dev.openpeach.daemon'] },
      { command: 'launchctl', args: ['bootstrap', 'gui/501', installed.targetPath] },
    ]);

    calls.length = 0;
    const uninstalled = await uninstallDaemonAutostart({
      platform: 'darwin',
      homeDir: tmpHome,
      uid: 501,
      commandRunner: runner,
    });
    expect(uninstalled.ok).toBe(true);
    expect(uninstalled.removedFile).toBe(true);
    expect(fs.existsSync(installed.targetPath)).toBe(false);
    expect(calls).toEqual([
      { command: 'launchctl', args: ['bootout', 'gui/501/dev.openpeach.daemon'] },
    ]);

    // Second uninstall is idempotent
    const secondUninstall = await uninstallDaemonAutostart({
      platform: 'darwin',
      homeDir: tmpHome,
      uid: 501,
      commandRunner: runner,
    });
    expect(secondUninstall.ok).toBe(true);
    expect(secondUninstall.removedFile).toBe(false);
  });
});

describe('Linux (linux) systemd --user generator & installer', () => {
  test('renders valid systemd unit INI with quoted paths containing spaces', () => {
    const tmpHome = makeTempDir('linux home with spaces');
    const def = generateAutostartDefinition({
      platform: 'linux',
      homeDir: tmpHome,
      bunPath: '/home/jane doe/.bun/bin/bun',
      cliEntry: '/home/jane doe/my apps/openpeach/cli.ts',
      workingDirectory: '/home/jane doe/my apps',
      env: {},
    });

    expect(def.platform).toBe('linux');
    expect(def.serviceName).toBe(LINUX_SYSTEMD_UNIT_NAME);
    expect(def.targetPath).toBe(
      path.join(tmpHome, '.config', 'systemd', 'user', 'openpeach-daemon.service'),
    );

    expect(def.content).toContain('[Unit]');
    expect(def.content).toContain('[Service]');
    expect(def.content).toContain('[Install]');
    expect(def.content).toContain(
      `ExecStart="/home/jane doe/.bun/bin/bun" "/home/jane doe/my apps/openpeach/cli.ts" daemon start --foreground --port ${DEFAULT_DAEMON_PORT}`,
    );
    expect(def.content).toContain('WorkingDirectory="/home/jane doe/my apps"');
    expect(def.content).toContain('Restart=on-failure');
    expect(def.content).toContain('WantedBy=default.target');
  });

  test('install and uninstall write/remove unit and run systemctl --user commands', async () => {
    const tmpHome = makeTempDir('linux install');
    const calls: Array<{ command: string; args: string[] }> = [];
    const runner: AutostartCommandRunner = (command, args) => {
      calls.push({ command, args });
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const installed = await installDaemonAutostart({
      platform: 'linux',
      homeDir: tmpHome,
      bunPath: '/usr/bin/bun',
      cliEntry: '/opt/openpeach/cli.ts',
      env: {},
      commandRunner: runner,
    });

    expect(installed.ok).toBe(true);
    expect(fs.existsSync(installed.targetPath)).toBe(true);
    expect(calls).toEqual([
      { command: 'systemctl', args: ['--user', 'daemon-reload'] },
      { command: 'systemctl', args: ['--user', 'enable', 'openpeach-daemon.service'] },
      { command: 'systemctl', args: ['--user', 'restart', 'openpeach-daemon.service'] },
    ]);

    calls.length = 0;
    const uninstalled = await uninstallDaemonAutostart({
      platform: 'linux',
      homeDir: tmpHome,
      env: {},
      commandRunner: runner,
    });
    expect(uninstalled.ok).toBe(true);
    expect(uninstalled.removedFile).toBe(true);
    expect(fs.existsSync(installed.targetPath)).toBe(false);
    expect(calls).toEqual([
      { command: 'systemctl', args: ['--user', 'disable', '--now', 'openpeach-daemon.service'] },
      { command: 'systemctl', args: ['--user', 'daemon-reload'] },
    ]);
  });
});

describe('Windows (win32) Task Scheduler generator & installer', () => {
  test('renders valid Task Scheduler XML with quoted & XML-escaped Windows paths', () => {
    const def = generateAutostartDefinition({
      platform: 'win32',
      localAppData: 'C:\\Users\\Jane & Doe\\AppData\\Local',
      bunPath: 'C:\\Program Files\\Bun & Tools\\bun.exe',
      cliEntry: 'C:\\Users\\Jane & Doe\\My Projects\\openpeach\\cli.ts',
      port: 4791,
    });

    expect(def.platform).toBe('win32');
    expect(def.serviceName).toBe(WINDOWS_TASK_NAME);
    expect(def.targetPath).toBe('C:\\Users\\Jane & Doe\\AppData\\Local\\OpenPeach\\openpeach-daemon.xml');

    expect(def.content).toContain('<?xml version="1.0" encoding="UTF-16"?>');
    expect(def.content).toContain('<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">');
    expect(def.content).toContain('<LogonTrigger>');
    expect(def.content).toContain('<RunLevel>LeastPrivilege</RunLevel>');
    expect(def.content).toContain('<Command>C:\\Program Files\\Bun &amp; Tools\\bun.exe</Command>');
    expect(def.content).toContain(
      '<Arguments>&quot;C:\\Users\\Jane &amp; Doe\\My Projects\\openpeach\\cli.ts&quot; daemon start --foreground --port 4791</Arguments>',
    );
  });

  test('install and uninstall write/remove XML in temp dir and run schtasks', async () => {
    const tmpLocalAppData = makeTempDir('win local appdata');
    const calls: Array<{ command: string; args: string[] }> = [];
    const runner: AutostartCommandRunner = (command, args) => {
      calls.push({ command, args });
      return { exitCode: 0, stdout: 'SUCCESS', stderr: '' };
    };

    const installed = await installDaemonAutostart({
      platform: 'win32',
      localAppData: tmpLocalAppData,
      bunPath: 'C:\\Program Files\\Bun\\bun.exe',
      cliEntry: 'C:\\Users\\Dev User\\openpeach\\cli.ts',
      commandRunner: runner,
    });

    expect(installed.ok).toBe(true);
    expect(fs.existsSync(installed.targetPath)).toBe(true);
    expect(installed.targetPath).toBe(path.join(tmpLocalAppData, 'OpenPeach', 'openpeach-daemon.xml'));
    expect(calls).toEqual([
      {
        command: 'schtasks',
        args: ['/Create', '/TN', 'OpenPeachDaemon', '/XML', installed.targetPath, '/F'],
      },
      { command: 'schtasks', args: ['/End', '/TN', 'OpenPeachDaemon'] },
      { command: 'schtasks', args: ['/Run', '/TN', 'OpenPeachDaemon'] },
    ]);

    calls.length = 0;
    const uninstalled = await uninstallDaemonAutostart({
      platform: 'win32',
      localAppData: tmpLocalAppData,
      commandRunner: runner,
    });
    expect(uninstalled.ok).toBe(true);
    expect(uninstalled.removedFile).toBe(true);
    expect(fs.existsSync(installed.targetPath)).toBe(false);
    expect(calls).toEqual([
      { command: 'schtasks', args: ['/Delete', '/TN', 'OpenPeachDaemon', '/F'] },
    ]);
  });
});

describe('dryRun mode', () => {
  test('install with dryRun: true does not write files or invoke commandRunner', async () => {
    const tmpHome = makeTempDir('dryrun install');
    let invoked = false;
    const runner: AutostartCommandRunner = () => {
      invoked = true;
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const result = await installDaemonAutostart({
      platform: 'darwin',
      homeDir: tmpHome,
      uid: 501,
      bunPath: '/usr/local/bin/bun',
      cliEntry: '/usr/local/lib/openpeach/cli.ts',
      dryRun: true,
      commandRunner: runner,
    });

    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(true);
    expect(result.commandsExecuted).toEqual([]);
    expect(result.plannedCommands.length).toBe(2);
    expect(result.content).toContain('<key>Label</key>');
    expect(invoked).toBe(false);
    expect(fs.existsSync(result.targetPath)).toBe(false);
  });

  test('uninstall with dryRun: true preserves existing service file and skips commands', async () => {
    const tmpHome = makeTempDir('dryrun uninstall');
    const def = generateAutostartDefinition({
      platform: 'linux',
      homeDir: tmpHome,
      bunPath: '/usr/bin/bun',
      cliEntry: '/opt/openpeach/cli.ts',
      env: {},
    });
    fs.mkdirSync(path.dirname(def.targetPath), { recursive: true });
    fs.writeFileSync(def.targetPath, def.content, 'utf8');

    let invoked = false;
    const result = await uninstallDaemonAutostart({
      platform: 'linux',
      homeDir: tmpHome,
      env: {},
      dryRun: true,
      commandRunner: () => {
        invoked = true;
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });

    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(true);
    expect(result.removedFile).toBe(false);
    expect(result.commandsExecuted).toEqual([]);
    expect(invoked).toBe(false);
    expect(fs.existsSync(def.targetPath)).toBe(true);
  });
});

describe('error handling', () => {
  test('throws actionable AutostartError on unsupported platform', async () => {
    expect(() =>
      generateAutostartDefinition({
        platform: 'freebsd',
        bunPath: '/usr/local/bin/bun',
      }),
    ).toThrow(AutostartError);

    try {
      await installDaemonAutostart({ platform: 'sunos', bunPath: '/usr/local/bin/bun' });
      throw new Error('Expected AutostartError');
    } catch (err) {
      expect(err).toBeInstanceOf(AutostartError);
      const ae = err as AutostartError;
      expect(ae.code).toBe('UNSUPPORTED_PLATFORM');
      expect(ae.message).toContain('sunos');
      expect(ae.message).toContain(MANUAL_START_FALLBACK_HINT);
    }

    try {
      await uninstallDaemonAutostart({ platform: 'aix' });
      throw new Error('Expected AutostartError');
    } catch (err) {
      expect(err).toBeInstanceOf(AutostartError);
      expect((err as AutostartError).code).toBe('UNSUPPORTED_PLATFORM');
    }
  });

  test('throws actionable AutostartError when bun executable is missing', async () => {
    // Case 1: resolveBun returns null
    try {
      generateAutostartDefinition({
        platform: 'linux',
        resolveBun: () => null,
      });
      throw new Error('Expected AutostartError');
    } catch (err) {
      expect(err).toBeInstanceOf(AutostartError);
      const ae = err as AutostartError;
      expect(ae.code).toBe('MISSING_BUN_EXECUTABLE');
      expect(ae.message).toContain(MANUAL_START_FALLBACK_HINT);
    }

    // Case 2: empty bunPath
    try {
      await installDaemonAutostart({
        platform: 'darwin',
        bunPath: '   ',
        dryRun: true,
      });
      throw new Error('Expected AutostartError');
    } catch (err) {
      expect(err).toBeInstanceOf(AutostartError);
      expect((err as AutostartError).code).toBe('MISSING_BUN_EXECUTABLE');
    }

    // Case 3: fileExists returns false
    try {
      generateAutostartDefinition({
        platform: 'win32',
        bunPath: 'C:\\missing\\bun.exe',
        fileExists: () => false,
      });
      throw new Error('Expected AutostartError');
    } catch (err) {
      expect(err).toBeInstanceOf(AutostartError);
      expect((err as AutostartError).code).toBe('MISSING_BUN_EXECUTABLE');
      expect((err as AutostartError).message).toContain('C:\\missing\\bun.exe');
    }
  });

  test('throws AutostartError when port is invalid', () => {
    expect(() =>
      generateAutostartDefinition({
        platform: 'linux',
        bunPath: '/usr/bin/bun',
        port: 70000,
      }),
    ).toThrow(AutostartError);
  });

  test('throws AutostartError with fallback hint when required OS registration command fails', async () => {
    const tmpHome = makeTempDir('cmd failure');
    try {
      await installDaemonAutostart({
        platform: 'linux',
        homeDir: tmpHome,
        bunPath: '/usr/bin/bun',
        cliEntry: '/opt/openpeach/cli.ts',
        env: {},
        commandRunner: (_cmd, args) => {
          if (args.includes('enable')) {
            return { exitCode: 1, stdout: '', stderr: 'Failed to connect to bus' };
          }
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      });
      throw new Error('Expected AutostartError');
    } catch (err) {
      expect(err).toBeInstanceOf(AutostartError);
      const ae = err as AutostartError;
      expect(ae.code).toBe('COMMAND_FAILED');
      expect(ae.message).toContain('Failed to connect to bus');
      expect(ae.message).toContain(MANUAL_START_FALLBACK_HINT);
    }
  });
});
