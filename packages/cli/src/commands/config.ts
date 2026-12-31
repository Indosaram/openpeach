/**
 * @openpeach/cli — Global Local CLI Preferences (`openpeach config`)
 *
 * Manages persisted user-level CLI preferences at `$OPENPEACH_HOME/config.json`
 * (defaults to `~/.openpeach/config.json`), mirroring `peach config` ergonomics
 * (including `openpeach config always-stream on` shorthand).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDevicePresetId, VALID_DEVICE_PRESET_IDS, type DevicePresetId } from '../../../core/src/device-presets.ts';

export type CliLlmProvider = '' | 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'custom';

export interface OpenPeachCliConfig {
  'always-stream': boolean;
  'default-device': DevicePresetId;
  'default-host': string;
  'default-port': number;
  'mcp-cli-tools': boolean;
  'llm-provider': CliLlmProvider;
  'llm-model': string;
  telemetry: boolean;
}

export type CliConfigKey = keyof OpenPeachCliConfig;

export const DEFAULT_CLI_CONFIG: Readonly<OpenPeachCliConfig> = Object.freeze({
  'always-stream': false,
  'default-device': 'iphone-17-pro',
  'default-host': '127.0.0.1',
  'default-port': 4173,
  'mcp-cli-tools': true,
  'llm-provider': '',
  'llm-model': '',
  telemetry: false,
});

export const CLI_CONFIG_KEYS: readonly CliConfigKey[] = [
  'always-stream',
  'default-device',
  'default-host',
  'default-port',
  'mcp-cli-tools',
  'llm-provider',
  'llm-model',
  'telemetry',
] as const;

const VALID_LLM_PROVIDERS = new Set<string>(['', 'openai', 'anthropic', 'gemini', 'ollama', 'custom']);

export const CONFIG_USAGE = `Usage:
  openpeach config [list] [--json]
  openpeach config get <key> [--json]
  openpeach config set <key> <value> [--json]
  openpeach config <key> <value> [--json]
  openpeach config unset <key> [--json]
  openpeach config reset [--json]
  openpeach config path

Keys:
  always-stream   boolean  Stream every simulator opened locally (default: false)
  default-device  string   Default device preset ID (default: iphone-17-pro)
  default-host    string   Default bind host for serve/run/studio (default: 127.0.0.1)
  default-port    number   Default port (default: 4173)
  mcp-cli-tools   boolean  Expose 1:1 CLI mirror tools in openpeach mcp (default: true)
  llm-provider    string   Default BYO LLM provider (openai|anthropic|gemini|ollama|custom)
  llm-model       string   Default BYO LLM model override
  telemetry       boolean  Opt-in diagnostics telemetry (default: false)`;

export function isCliConfigKey(key: string): key is CliConfigKey {
  return (CLI_CONFIG_KEYS as readonly string[]).includes(key);
}

export function resolveCliConfigPath(options: {
  configPath?: string;
  env?: Record<string, string | undefined>;
} = {}): string {
  if (options.configPath) return path.resolve(options.configPath);
  const env = options.env ?? process.env;
  const homeDir = env.OPENPEACH_HOME?.trim() || path.join(os.homedir(), '.openpeach');
  return path.join(homeDir, 'config.json');
}

function parseBoolStrict(key: string, raw: string | boolean): boolean {
  if (typeof raw === 'boolean') return raw;
  const norm = raw.trim().toLowerCase();
  if (norm === 'true' || norm === 'on' || norm === '1' || norm === 'yes') return true;
  if (norm === 'false' || norm === 'off' || norm === '0' || norm === 'no') return false;
  throw new Error(`Invalid boolean value "${raw}" for "${key}". Expected on|off|true|false.`);
}

export function coerceCliConfigValue<K extends CliConfigKey>(
  key: K,
  raw: unknown
): OpenPeachCliConfig[K] {
  switch (key) {
    case 'always-stream':
    case 'mcp-cli-tools':
    case 'telemetry':
      return parseBoolStrict(key, raw as string | boolean) as OpenPeachCliConfig[K];
    case 'default-device': {
      const val = String(raw ?? '').trim();
      if (!isDevicePresetId(val)) {
        throw new Error(
          `Invalid device preset "${val}" for "default-device". Expected one of: ${VALID_DEVICE_PRESET_IDS.join(', ')}`
        );
      }
      return val as OpenPeachCliConfig[K];
    }
    case 'default-host': {
      const val = String(raw ?? '').trim();
      if (!val || /\s/.test(val)) {
        throw new Error(`Invalid host "${raw}" for "default-host".`);
      }
      return val as OpenPeachCliConfig[K];
    }
    case 'default-port': {
      const num = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
      if (!Number.isInteger(num) || num < 0 || num > 65535) {
        throw new Error(`Invalid port "${raw}" for "default-port". Expected an integer 0..65535.`);
      }
      return num as OpenPeachCliConfig[K];
    }
    case 'llm-provider': {
      const val = String(raw ?? '').trim().toLowerCase();
      if (!VALID_LLM_PROVIDERS.has(val)) {
        throw new Error(
          `Invalid provider "${raw}" for "llm-provider". Expected: openai, anthropic, gemini, ollama, custom, or empty.`
        );
      }
      return val as OpenPeachCliConfig[K];
    }
    case 'llm-model':
      return String(raw ?? '').trim() as OpenPeachCliConfig[K];
  }
}

export function loadCliConfig(options: {
  configPath?: string;
  env?: Record<string, string | undefined>;
} = {}): { config: OpenPeachCliConfig; overrides: Partial<OpenPeachCliConfig>; filePath: string } {
  const filePath = resolveCliConfigPath(options);
  const overrides: Partial<OpenPeachCliConfig> = {};
  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, val] of Object.entries(parsed)) {
          if (!isCliConfigKey(key)) continue;
          try {
            (overrides as Record<string, unknown>)[key] = coerceCliConfigValue(key, val);
          } catch {
            // Ignore corrupted single field; keep defaults
          }
        }
      }
    } catch {
      // Malformed config JSON falls back cleanly to defaults
    }
  }
  return {
    config: { ...DEFAULT_CLI_CONFIG, ...overrides },
    overrides,
    filePath,
  };
}

export function saveCliConfig(
  overrides: Partial<OpenPeachCliConfig>,
  options: { configPath?: string; env?: Record<string, string | undefined> } = {}
): string {
  const filePath = resolveCliConfigPath(options);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(overrides, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
  return filePath;
}

export interface ConfigCommandDeps {
  configPath?: string;
  env?: Record<string, string | undefined>;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

function getFlag(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === flag && i + 1 < args.length) return args[i + 1];
    if (a.startsWith(`${flag}=`)) return a.slice(flag.length + 1);
  }
  return undefined;
}

function getPositionals(args: string[], valueFlags: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (valueFlags.has(a)) {
      i += 1;
      continue;
    }
    if (a.startsWith('-')) continue;
    out.push(a);
  }
  return out;
}

export async function runConfigCommand(
  args: string[],
  deps: ConfigCommandDeps = {}
): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));

  if (args.includes('--help') || args.includes('-h')) {
    stdout(CONFIG_USAGE);
    return 0;
  }

  const asJson = args.includes('--json');
  const configPath = getFlag(args, '--config') ?? deps.configPath;
  const pos = getPositionals(args, new Set(['--config']));
  const first = pos[0];

  const ctx = { configPath, env: deps.env };

  try {
    if (!first || first === 'list') {
      const loaded = loadCliConfig(ctx);
      if (asJson) {
        stdout(
          JSON.stringify(
            { path: loaded.filePath, values: loaded.config, overrides: loaded.overrides },
            null,
            2
          )
        );
      } else {
        for (const key of CLI_CONFIG_KEYS) {
          const isOverridden = Object.hasOwn(loaded.overrides, key);
          const marker = isOverridden ? '*' : ' ';
          stdout(`${marker} ${key} = ${JSON.stringify(loaded.config[key])}`);
        }
      }
      return 0;
    }

    if (first === 'path') {
      const filePath = resolveCliConfigPath(ctx);
      stdout(asJson ? JSON.stringify({ path: filePath }) : filePath);
      return 0;
    }

    if (first === 'reset') {
      const filePath = saveCliConfig({}, ctx);
      stdout(
        asJson
          ? JSON.stringify({ ok: true, path: filePath, values: DEFAULT_CLI_CONFIG }, null, 2)
          : `RESET ${filePath}`
      );
      return 0;
    }

    if (first === 'get') {
      const key = pos[1];
      if (!key || !isCliConfigKey(key)) {
        stderr(`Unknown config key "${key ?? ''}". Valid keys: ${CLI_CONFIG_KEYS.join(', ')}`);
        return 2;
      }
      const loaded = loadCliConfig(ctx);
      const val = loaded.config[key];
      stdout(asJson ? JSON.stringify({ key, value: val }) : String(val));
      return 0;
    }

    if (first === 'unset') {
      const key = pos[1];
      if (!key || !isCliConfigKey(key)) {
        stderr(`Unknown config key "${key ?? ''}". Valid keys: ${CLI_CONFIG_KEYS.join(', ')}`);
        return 2;
      }
      const loaded = loadCliConfig(ctx);
      delete loaded.overrides[key];
      saveCliConfig(loaded.overrides, ctx);
      const next = DEFAULT_CLI_CONFIG[key];
      stdout(asJson ? JSON.stringify({ key, value: next, unset: true }) : `${key} = ${String(next)} (default)`);
      return 0;
    }

    // Support both `openpeach config set <key> <val>` and Peach shorthand `openpeach config <key> <val>`
    const isExplicitSet = first === 'set';
    const key = isExplicitSet ? pos[1] : first;
    const rawVal = isExplicitSet ? pos[2] : pos[1];

    if (!key || !isCliConfigKey(key)) {
      stderr(`Unknown config subcommand or key "${first}".\n\n${CONFIG_USAGE}`);
      return 2;
    }

    // Shorthand `openpeach config <key>` with no value reads the key
    if (!isExplicitSet && rawVal === undefined) {
      const loaded = loadCliConfig(ctx);
      const val = loaded.config[key];
      stdout(asJson ? JSON.stringify({ key, value: val }) : String(val));
      return 0;
    }

    if (rawVal === undefined) {
      stderr(`Missing value for "${key}". Usage: openpeach config set ${key} <value>`);
      return 2;
    }

    const coerced = coerceCliConfigValue(key, rawVal);
    const loaded = loadCliConfig(ctx);
    (loaded.overrides as Record<string, unknown>)[key] = coerced;
    const filePath = saveCliConfig(loaded.overrides, ctx);
    stdout(
      asJson
        ? JSON.stringify({ ok: true, key, value: coerced, path: filePath })
        : `${key} = ${String(coerced)}`
    );
    return 0;
  } catch (err) {
    stderr(err instanceof Error ? err.message : String(err));
    return 2;
  }
}
