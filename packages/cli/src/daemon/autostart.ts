/**
 * @openpeach/cli — Cross-OS User Autostart Service Generators & Installers
 *
 * Pure, side-effect-injectable generators and user-level installers (zero sudo/admin)
 * for persisting `openpeach daemon start --foreground` across logins:
 *   - macOS (`darwin`):  ~/Library/LaunchAgents/dev.openpeach.daemon.plist + launchctl
 *   - Linux (`linux`):   ~/.config/systemd/user/openpeach-daemon.service + systemctl --user
 *   - Windows (`win32`): %LOCALAPPDATA%\OpenPeach\openpeach-daemon.xml + schtasks
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_DAEMON_HOST, DEFAULT_DAEMON_PORT } from './protocol.ts';

// ---------------------------------------------------------------------------
// Constants & Types
// ---------------------------------------------------------------------------

export type AutostartPlatform = 'darwin' | 'linux' | 'win32';

export const SUPPORTED_AUTOSTART_PLATFORMS: readonly AutostartPlatform[] = [
  'darwin',
  'linux',
  'win32',
] as const;

export const MACOS_LAUNCHD_LABEL = 'dev.openpeach.daemon';
export const LINUX_SYSTEMD_UNIT_NAME = 'openpeach-daemon.service';
export const WINDOWS_TASK_NAME = 'OpenPeachDaemon';
export const MANUAL_START_FALLBACK_HINT = 'openpeach daemon start';

export type AutostartErrorCode =
  | 'UNSUPPORTED_PLATFORM'
  | 'MISSING_BUN_EXECUTABLE'
  | 'INVALID_PORT'
  | 'COMMAND_FAILED';

export class AutostartError extends Error {
  readonly code: AutostartErrorCode;

  constructor(code: AutostartErrorCode, message: string) {
    super(message);
    this.name = 'AutostartError';
    this.code = code;
  }
}

export interface AutostartCommandSpec {
  command: string;
  args: string[];
  /** When true, a non-zero exit code is tolerated (e.g. bootout/delete before install). */
  ignoreFailure?: boolean;
}

export interface AutostartCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type AutostartCommandRunner = (
  command: string,
  args: string[],
) => Promise<AutostartCommandResult> | AutostartCommandResult;

export interface AutostartRenderConfig {
  bunPath: string;
  cliEntry: string;
  port: number;
  host?: string;
  logPath?: string;
  workingDirectory?: string;
  extraArgs?: readonly string[];
  userId?: string;
}

export interface AutostartOptions {
  /** Target OS platform (defaults to `process.platform`). */
  platform?: string;
  /** User home directory (defaults to `os.homedir()`). */
  homeDir?: string;
  /** Override `%LOCALAPPDATA%` on Windows (defaults to `env.LOCALAPPDATA` or `<homeDir>\AppData\Local`). */
  localAppData?: string;
  /** Override `XDG_CONFIG_HOME` on Linux (defaults to `env.XDG_CONFIG_HOME` or `<homeDir>/.config`). */
  xdgConfigHome?: string;
  /** Numeric POSIX UID for macOS `launchctl gui/<uid>` (defaults to `process.getuid()`). */
  uid?: number;
  /** Windows UserId principal string for Task Scheduler XML (optional). */
  windowsUserId?: string;
  /** Path to the `bun` binary. If omitted, resolved via `resolveBun`. */
  bunPath?: string | null;
  /** Path to the OpenPeach CLI entry script (defaults to `packages/cli/src/cli.ts` relative to this file). */
  cliEntry?: string;
  /** Daemon HTTP port (defaults to `DEFAULT_DAEMON_PORT`). */
  port?: number;
  /** Optional working directory for the daemon process. */
  workingDirectory?: string;
  /** Optional extra CLI arguments appended after `daemon start --foreground --port <port>`. */
  extraArgs?: readonly string[];
  /** Injectable bun binary locator for testing. */
  resolveBun?: () => string | null;
  /** Injectable existence check for `bunPath` when validating on disk. */
  fileExists?: (filePath: string) => boolean;
  /** Environment variables (defaults to `process.env`). */
  env?: Record<string, string | undefined>;
}

export interface AutostartInstallOptions extends AutostartOptions {
  /** When true, render and return paths/content without writing files or running OS commands. */
  dryRun?: boolean;
  /** Injectable command runner for `launchctl` / `systemctl` / `schtasks`. */
  commandRunner?: AutostartCommandRunner;
}

export interface AutostartDefinition {
  platform: AutostartPlatform;
  serviceName: string;
  targetPath: string;
  logPath?: string;
  content: string;
  installCommands: AutostartCommandSpec[];
  uninstallCommands: AutostartCommandSpec[];
}

export interface AutostartInstallResult {
  ok: true;
  dryRun: boolean;
  platform: AutostartPlatform;
  serviceName: string;
  targetPath: string;
  logPath?: string;
  content: string;
  commandsExecuted: AutostartCommandSpec[];
  plannedCommands: AutostartCommandSpec[];
}

export interface AutostartUninstallResult {
  ok: true;
  dryRun: boolean;
  platform: AutostartPlatform;
  serviceName: string;
  targetPath: string;
  removedFile: boolean;
  commandsExecuted: AutostartCommandSpec[];
  plannedCommands: AutostartCommandSpec[];
}

// ---------------------------------------------------------------------------
// Escaping & Quoting Helpers
// ---------------------------------------------------------------------------

/**
 * Escapes XML special characters so arbitrary filesystem paths (including spaces,
 * `&`, `<`, `>`, `"`, `'`) render cleanly in launchd plists and Windows Task XML.
 */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Quotes a single argument for a systemd `ExecStart=` directive.
 * Wraps in double quotes whenever whitespace or special characters are present
 * and escapes `\`, `"`, `%`, and `$`.
 */
export function quoteSystemdArg(arg: string): string {
  if (arg.length === 0) {
    return '""';
  }
  const needsQuoting = /[\s"'\\$%`;&|<>()]/.test(arg);
  const escaped = arg
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/%/g, '%%')
    .replace(/\$/g, () => '$$');
  return needsQuoting ? `"${escaped}"` : escaped;
}

/**
 * Quotes a single Windows command-line argument for Task Scheduler `<Arguments>`.
 * Follows CreateProcess / CommandLineToArgvW quoting rules for spaces and quotes.
 */
export function quoteWindowsArg(arg: string): string {
  if (arg.length === 0) {
    return '""';
  }
  if (!/[\s"]/.test(arg)) {
    return arg;
  }
  let out = '"';
  let backslashes = 0;
  for (let i = 0; i < arg.length; i++) {
    const ch = arg[i];
    if (ch === '\\') {
      backslashes++;
    } else if (ch === '"') {
      out += '\\'.repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
    } else {
      out += '\\'.repeat(backslashes) + ch;
      backslashes = 0;
    }
  }
  out += '\\'.repeat(backslashes * 2) + '"';
  return out;
}

// ---------------------------------------------------------------------------
// Path & Platform Resolution Helpers
// ---------------------------------------------------------------------------

export function assertSupportedAutostartPlatform(platform: string): AutostartPlatform {
  if (platform === 'darwin' || platform === 'linux' || platform === 'win32') {
    return platform;
  }
  throw new AutostartError(
    'UNSUPPORTED_PLATFORM',
    `Autostart service generation is not supported on platform "${platform}". ` +
      `Supported platforms: darwin (macOS), linux, win32 (Windows). ` +
      `You can still start the daemon manually with: ${MANUAL_START_FALLBACK_HINT}`,
  );
}

function isWindowsStylePath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.includes('\\');
}

function joinPlatformPath(platform: AutostartPlatform, base: string, ...segments: string[]): string {
  if (platform === 'win32' && isWindowsStylePath(base)) {
    return path.win32.join(base, ...segments);
  }
  return path.join(base, ...segments);
}

function resolveDefaultCliEntry(): string {
  return path.resolve(import.meta.dir, '..', 'cli.ts');
}

function defaultResolveBun(): string | null {
  if (typeof Bun !== 'undefined' && typeof Bun.which === 'function') {
    const found = Bun.which('bun');
    if (found) {
      return found;
    }
  }
  if (process.execPath && path.basename(process.execPath).toLowerCase().startsWith('bun')) {
    return process.execPath;
  }
  return null;
}

export function resolveBunExecutable(options: AutostartOptions = {}): string {
  let candidate: string | null | undefined;
  if (options.bunPath !== undefined) {
    candidate = options.bunPath;
  } else if (options.resolveBun) {
    candidate = options.resolveBun();
  } else {
    candidate = defaultResolveBun();
  }

  const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
  if (!trimmed) {
    throw new AutostartError(
      'MISSING_BUN_EXECUTABLE',
      `Could not locate the \`bun\` executable required for daemon autostart. ` +
        `Ensure Bun is installed on your PATH (https://bun.sh) or pass an explicit bunPath, ` +
        `or start the daemon manually with: ${MANUAL_START_FALLBACK_HINT}`,
    );
  }

  if (options.fileExists && !options.fileExists(trimmed)) {
    throw new AutostartError(
      'MISSING_BUN_EXECUTABLE',
      `Configured \`bun\` executable was not found at "${trimmed}". ` +
        `Verify your Bun installation or start the daemon manually with: ${MANUAL_START_FALLBACK_HINT}`,
    );
  }

  return trimmed;
}

function resolvePort(port?: number): number {
  const resolved = port ?? DEFAULT_DAEMON_PORT;
  if (!Number.isInteger(resolved) || resolved < 1 || resolved > 65535) {
    throw new AutostartError(
      'INVALID_PORT',
      `Invalid daemon port "${String(resolved)}". Port must be an integer between 1 and 65535.`,
    );
  }
  return resolved;
}

function buildDaemonArgs(config: Pick<AutostartRenderConfig, 'cliEntry' | 'port' | 'extraArgs'>): string[] {
  return [
    config.cliEntry,
    'daemon',
    'start',
    '--foreground',
    '--port',
    String(config.port),
    ...(config.extraArgs ?? []),
  ];
}

export function resolveAutostartPaths(options: AutostartOptions = {}): {
  platform: AutostartPlatform;
  serviceName: string;
  targetPath: string;
  logPath?: string;
} {
  const platform = assertSupportedAutostartPlatform(options.platform ?? process.platform);
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();

  if (platform === 'darwin') {
    return {
      platform,
      serviceName: MACOS_LAUNCHD_LABEL,
      targetPath: joinPlatformPath(platform, homeDir, 'Library', 'LaunchAgents', `${MACOS_LAUNCHD_LABEL}.plist`),
      logPath: joinPlatformPath(platform, homeDir, '.cache', 'openpeach', 'daemon.log'),
    };
  }

  if (platform === 'linux') {
    const configHome = options.xdgConfigHome ?? env.XDG_CONFIG_HOME ?? joinPlatformPath(platform, homeDir, '.config');
    return {
      platform,
      serviceName: LINUX_SYSTEMD_UNIT_NAME,
      targetPath: joinPlatformPath(platform, configHome, 'systemd', 'user', LINUX_SYSTEMD_UNIT_NAME),
    };
  }

  const localAppData =
    options.localAppData ??
    env.LOCALAPPDATA ??
    joinPlatformPath(platform, homeDir, 'AppData', 'Local');
  return {
    platform,
    serviceName: WINDOWS_TASK_NAME,
    targetPath: joinPlatformPath(platform, localAppData, 'OpenPeach', 'openpeach-daemon.xml'),
  };
}

// ---------------------------------------------------------------------------
// Pure OS Service Template Generators
// ---------------------------------------------------------------------------

/**
 * Generates a macOS user-level `launchd` property list (`~/Library/LaunchAgents/dev.openpeach.daemon.plist`).
 */
export function generateLaunchdPlist(config: AutostartRenderConfig): string {
  const programArgs = [config.bunPath, ...buildDaemonArgs(config)];
  const argsXml = programArgs
    .map((arg) => `    <string>${escapeXml(arg)}</string>`)
    .join('\n');

  const logPath = config.logPath ?? path.join(os.homedir(), '.cache', 'openpeach', 'daemon.log');
  const workingDirXml = config.workingDirectory
    ? `  <key>WorkingDirectory</key>\n  <string>${escapeXml(config.workingDirectory)}</string>\n`
    : '';

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n` +
    `<plist version="1.0">\n` +
    `<dict>\n` +
    `  <key>Label</key>\n` +
    `  <string>${escapeXml(MACOS_LAUNCHD_LABEL)}</string>\n` +
    `  <key>ProgramArguments</key>\n` +
    `  <array>\n` +
    `${argsXml}\n` +
    `  </array>\n` +
    workingDirXml +
    `  <key>RunAtLoad</key>\n` +
    `  <true/>\n` +
    `  <key>KeepAlive</key>\n` +
    `  <true/>\n` +
    `  <key>StandardOutPath</key>\n` +
    `  <string>${escapeXml(logPath)}</string>\n` +
    `  <key>StandardErrorPath</key>\n` +
    `  <string>${escapeXml(logPath)}</string>\n` +
    `  <key>EnvironmentVariables</key>\n` +
    `  <dict>\n` +
    `    <key>OPENPEACH_DAEMON_HOST</key>\n` +
    `    <string>${escapeXml(config.host ?? DEFAULT_DAEMON_HOST)}</string>\n` +
    `  </dict>\n` +
    `</dict>\n` +
    `</plist>\n`
  );
}

/**
 * Generates a Linux user-level `systemd` unit (`~/.config/systemd/user/openpeach-daemon.service`).
 */
export function generateSystemdUnit(config: AutostartRenderConfig): string {
  const execTokens = [config.bunPath, ...buildDaemonArgs(config)].map(quoteSystemdArg).join(' ');
  const workingDirLine = config.workingDirectory
    ? `WorkingDirectory=${quoteSystemdArg(config.workingDirectory)}\n`
    : '';

  return (
    `[Unit]\n` +
    `Description=OpenPeach Local Bridge Daemon\n` +
    `After=network.target\n` +
    `\n` +
    `[Service]\n` +
    `Type=simple\n` +
    `ExecStart=${execTokens}\n` +
    workingDirLine +
    `Environment="OPENPEACH_DAEMON_HOST=${config.host ?? DEFAULT_DAEMON_HOST}"\n` +
    `Restart=on-failure\n` +
    `RestartSec=3\n` +
    `\n` +
    `[Install]\n` +
    `WantedBy=default.target\n`
  );
}

/**
 * Generates a Windows Task Scheduler XML definition (`%LOCALAPPDATA%\OpenPeach\openpeach-daemon.xml`).
 */
export function generateWindowsTaskXml(config: AutostartRenderConfig): string {
  const commandXml = escapeXml(config.bunPath);
  const argsLine = buildDaemonArgs(config).map(quoteWindowsArg).join(' ');
  const argsXml = escapeXml(argsLine);
  const workingDirXml = config.workingDirectory
    ? `      <WorkingDirectory>${escapeXml(config.workingDirectory)}</WorkingDirectory>\n`
    : '';
  const userIdXml = config.userId
    ? `      <UserId>${escapeXml(config.userId)}</UserId>\n`
    : '';

  return (
    `<?xml version="1.0" encoding="UTF-16"?>\n` +
    `<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">\n` +
    `  <RegistrationInfo>\n` +
    `    <Description>OpenPeach Local Bridge Daemon</Description>\n` +
    `    <URI>\\${escapeXml(WINDOWS_TASK_NAME)}</URI>\n` +
    `  </RegistrationInfo>\n` +
    `  <Triggers>\n` +
    `    <LogonTrigger>\n` +
    `      <Enabled>true</Enabled>\n` +
    userIdXml +
    `    </LogonTrigger>\n` +
    `  </Triggers>\n` +
    `  <Principals>\n` +
    `    <Principal id="Author">\n` +
    userIdXml +
    `      <LogonType>InteractiveToken</LogonType>\n` +
    `      <RunLevel>LeastPrivilege</RunLevel>\n` +
    `    </Principal>\n` +
    `  </Principals>\n` +
    `  <Settings>\n` +
    `    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>\n` +
    `    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>\n` +
    `    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>\n` +
    `    <AllowHardTerminate>true</AllowHardTerminate>\n` +
    `    <StartWhenAvailable>true</StartWhenAvailable>\n` +
    `    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>\n` +
    `    <Enabled>true</Enabled>\n` +
    `    <Hidden>true</Hidden>\n` +
    `    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>\n` +
    `    <RestartOnFailure>\n` +
    `      <Interval>PT1M</Interval>\n` +
    `      <Count>3</Count>\n` +
    `    </RestartOnFailure>\n` +
    `  </Settings>\n` +
    `  <Actions Context="Author">\n` +
    `    <Exec>\n` +
    `      <Command>${commandXml}</Command>\n` +
    `      <Arguments>${argsXml}</Arguments>\n` +
    workingDirXml +
    `    </Exec>\n` +
    `  </Actions>\n` +
    `</Task>\n`
  );
}

// ---------------------------------------------------------------------------
// Definition Builder & Command Sequences
// ---------------------------------------------------------------------------

function resolveWindowsUserId(
  options: AutostartOptions,
  env: Record<string, string | undefined>,
): string | undefined {
  if (options.windowsUserId !== undefined) {
    return options.windowsUserId.trim() || undefined;
  }
  const username = env.USERNAME?.trim();
  const domain = env.USERDOMAIN?.trim();
  if (username) {
    return domain ? `${domain}\\${username}` : username;
  }
  if (process.platform === 'win32') {
    try {
      const info = os.userInfo();
      if (info.username) return info.username;
    } catch {
      // Ignore userInfo failure
    }
  }
  return undefined;
}

function resolveUid(options: AutostartOptions): number {
  if (typeof options.uid === 'number') {
    return options.uid;
  }
  if (typeof process.getuid === 'function') {
    return process.getuid();
  }
  return 501;
}

function buildCommandsForPlatform(
  platform: AutostartPlatform,
  targetPath: string,
  uid: number,
): {
  installCommands: AutostartCommandSpec[];
  uninstallCommands: AutostartCommandSpec[];
} {
  if (platform === 'darwin') {
    const domainTarget = `gui/${uid}`;
    const serviceTarget = `${domainTarget}/${MACOS_LAUNCHD_LABEL}`;
    return {
      installCommands: [
        { command: 'launchctl', args: ['bootout', serviceTarget], ignoreFailure: true },
        { command: 'launchctl', args: ['bootstrap', domainTarget, targetPath] },
      ],
      uninstallCommands: [
        { command: 'launchctl', args: ['bootout', serviceTarget], ignoreFailure: true },
      ],
    };
  }

  if (platform === 'linux') {
    return {
      installCommands: [
        { command: 'systemctl', args: ['--user', 'daemon-reload'] },
        { command: 'systemctl', args: ['--user', 'enable', LINUX_SYSTEMD_UNIT_NAME] },
        // `enable --now` is a no-op on an already-active unit, so a reinstall would keep the
        // old ExecStart running; restart starts a stopped unit or replaces a running one.
        { command: 'systemctl', args: ['--user', 'restart', LINUX_SYSTEMD_UNIT_NAME] },
      ],
      uninstallCommands: [
        { command: 'systemctl', args: ['--user', 'disable', '--now', LINUX_SYSTEMD_UNIT_NAME], ignoreFailure: true },
        { command: 'systemctl', args: ['--user', 'daemon-reload'], ignoreFailure: true },
      ],
    };
  }

  return {
    installCommands: [
      // `/Create /F` re-registers without stopping a running instance and `/Run` is ignored while
      // one runs (IgnoreNew), so end the old instance after re-registering; `/End` fails when none runs.
      { command: 'schtasks', args: ['/Create', '/TN', WINDOWS_TASK_NAME, '/XML', targetPath, '/F'] },
      { command: 'schtasks', args: ['/End', '/TN', WINDOWS_TASK_NAME], ignoreFailure: true },
      { command: 'schtasks', args: ['/Run', '/TN', WINDOWS_TASK_NAME] },
    ],
    uninstallCommands: [
      { command: 'schtasks', args: ['/Delete', '/TN', WINDOWS_TASK_NAME, '/F'], ignoreFailure: true },
    ],
  };
}

/**
 * Purely generates the target path, rendered service file content, and OS registration
 * commands without mutating the filesystem or invoking OS tools.
 */
export function generateAutostartDefinition(options: AutostartOptions = {}): AutostartDefinition {
  const { platform, serviceName, targetPath, logPath } = resolveAutostartPaths(options);
  const bunPath = resolveBunExecutable(options);
  const cliEntry = options.cliEntry ?? resolveDefaultCliEntry();
  const port = resolvePort(options.port);
  const uid = resolveUid(options);

  const renderConfig: AutostartRenderConfig = {
    bunPath,
    cliEntry,
    port,
    host: DEFAULT_DAEMON_HOST,
    logPath,
    workingDirectory: options.workingDirectory,
    extraArgs: options.extraArgs,
    userId:
      platform === 'win32'
        ? resolveWindowsUserId(options, options.env ?? process.env)
        : options.windowsUserId,
  };

  let content: string;
  if (platform === 'darwin') {
    content = generateLaunchdPlist(renderConfig);
  } else if (platform === 'linux') {
    content = generateSystemdUnit(renderConfig);
  } else {
    content = generateWindowsTaskXml(renderConfig);
  }

  const { installCommands, uninstallCommands } = buildCommandsForPlatform(platform, targetPath, uid);

  return {
    platform,
    serviceName,
    targetPath,
    logPath,
    content,
    installCommands,
    uninstallCommands,
  };
}

// ---------------------------------------------------------------------------
// Default Process Runner & Side-Effect Install / Uninstall Functions
// ---------------------------------------------------------------------------

export function defaultAutostartCommandRunner(
  command: string,
  args: string[],
): Promise<AutostartCommandResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      resolve({ exitCode: 127, stdout, stderr: err.message });
    });
    child.on('close', (code) => {
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
  });
}

async function runCommandSpec(
  runner: AutostartCommandRunner,
  spec: AutostartCommandSpec,
): Promise<void> {
  const result = await runner(spec.command, spec.args);
  if (result.exitCode !== 0 && !spec.ignoreFailure) {
    const detail = (result.stderr || result.stdout).trim();
    throw new AutostartError(
      'COMMAND_FAILED',
      `Autostart registration command failed (${spec.command} ${spec.args.join(' ')}, exit ${result.exitCode})` +
        (detail ? `: ${detail}. ` : '. ') +
        `You can start the daemon manually with: ${MANUAL_START_FALLBACK_HINT}`,
    );
  }
}

/**
 * Generates, writes, and registers the user-level OS autostart service for `openpeach daemon`.
 * When `dryRun: true`, returns the exact target path, rendered content, and planned commands
 * without writing any files or invoking OS commands.
 */
export async function installDaemonAutostart(
  options: AutostartInstallOptions = {},
): Promise<AutostartInstallResult> {
  const definition = generateAutostartDefinition(options);
  const dryRun = options.dryRun === true;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      platform: definition.platform,
      serviceName: definition.serviceName,
      targetPath: definition.targetPath,
      logPath: definition.logPath,
      content: definition.content,
      commandsExecuted: [],
      plannedCommands: definition.installCommands,
    };
  }

  fs.mkdirSync(path.dirname(definition.targetPath), { recursive: true });
  if (definition.logPath) {
    fs.mkdirSync(path.dirname(definition.logPath), { recursive: true });
  }
  if (definition.platform === 'win32') {
    // Windows Task Scheduler (`schtasks /Create /XML`) expects UTF-16LE with BOM
    // matching `<?xml version="1.0" encoding="UTF-16"?>` (handles non-ASCII usernames).
    const bom = Buffer.from([0xff, 0xfe]);
    const body = Buffer.from(definition.content, 'utf16le');
    fs.writeFileSync(definition.targetPath, Buffer.concat([bom, body]));
  } else {
    fs.writeFileSync(definition.targetPath, definition.content, 'utf8');
  }

  const runner = options.commandRunner ?? defaultAutostartCommandRunner;
  const commandsExecuted: AutostartCommandSpec[] = [];
  for (const spec of definition.installCommands) {
    await runCommandSpec(runner, spec);
    commandsExecuted.push(spec);
  }

  return {
    ok: true,
    dryRun: false,
    platform: definition.platform,
    serviceName: definition.serviceName,
    targetPath: definition.targetPath,
    logPath: definition.logPath,
    content: definition.content,
    commandsExecuted,
    plannedCommands: definition.installCommands,
  };
}

/**
 * Unregisters and removes the user-level OS autostart service for `openpeach daemon`.
 * Safe and idempotent when the service is not currently registered or the file was already removed.
 */
export async function uninstallDaemonAutostart(
  options: AutostartInstallOptions = {},
): Promise<AutostartUninstallResult> {
  const { platform, serviceName, targetPath } = resolveAutostartPaths(options);
  const uid = resolveUid(options);
  const { uninstallCommands } = buildCommandsForPlatform(platform, targetPath, uid);
  const dryRun = options.dryRun === true;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      platform,
      serviceName,
      targetPath,
      removedFile: false,
      commandsExecuted: [],
      plannedCommands: uninstallCommands,
    };
  }

  const runner = options.commandRunner ?? defaultAutostartCommandRunner;
  const commandsExecuted: AutostartCommandSpec[] = [];

  if (platform === 'linux') {
    // Disable service first, remove unit file, then daemon-reload
    const [disableSpec, reloadSpec] = uninstallCommands;
    if (disableSpec) {
      await runCommandSpec(runner, disableSpec);
      commandsExecuted.push(disableSpec);
    }
    const removedFile = removeFileIfExists(targetPath);
    if (reloadSpec) {
      await runCommandSpec(runner, reloadSpec);
      commandsExecuted.push(reloadSpec);
    }
    return {
      ok: true,
      dryRun: false,
      platform,
      serviceName,
      targetPath,
      removedFile,
      commandsExecuted,
      plannedCommands: uninstallCommands,
    };
  }

  for (const spec of uninstallCommands) {
    await runCommandSpec(runner, spec);
    commandsExecuted.push(spec);
  }
  const removedFile = removeFileIfExists(targetPath);

  return {
    ok: true,
    dryRun: false,
    platform,
    serviceName,
    targetPath,
    removedFile,
    commandsExecuted,
    plannedCommands: uninstallCommands,
  };
}

function removeFileIfExists(filePath: string): boolean {
  if (!fs.existsSync(filePath)) {
    return false;
  }
  fs.unlinkSync(filePath);
  return true;
}
