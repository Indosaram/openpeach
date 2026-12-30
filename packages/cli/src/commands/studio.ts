/**
 * @openpeach/cli: `openpeach studio <command>`, which drives a Studio that is already running.
 */

import fs from 'node:fs';
import {
  StudioRequestError,
  findStudio,
  formatStudioCapture,
  formatStudioChange,
  formatStudioError,
  formatStudioStatus,
  type StudioClient,
  type StudioEditRequest,
} from '../studio-client.ts';

const STUDIO_COMMANDS = ['status', 'read', 'edit', 'screenshot', 'tap', 'undo'] as const;
type StudioCommand = (typeof STUDIO_COMMANDS)[number];

export const STUDIO_COMMAND_USAGE = `Drive a running Studio (each takes [--studio <url>] [--json]):
  openpeach studio status
  openpeach studio read <file>
  openpeach studio edit <file> --old <text> --new <text> [--label <text>]
  openpeach studio edit <file> --content-file <path|-> [--label <text>]
  openpeach studio screenshot [--out <file>]
  openpeach studio tap <x> <y>            x and y from 0 to 1, as fractions of the app screen
  openpeach studio undo
A project folder with one of these names is opened as ./status`;

/** How long one request waits for a build before asking for its progress instead. */
const EDIT_WAIT_MS = 30_000;

class UsageError extends Error {}

export function isStudioCommand(arg: string | undefined): arg is StudioCommand {
  return STUDIO_COMMANDS.some((command) => command === arg);
}

const VALUE_FLAGS: Record<StudioCommand, readonly string[]> = {
  status: [],
  read: [],
  edit: ['old', 'new', 'content-file', 'label'],
  screenshot: ['out'],
  tap: [],
  undo: [],
};

function parseCommandArgs(command: StudioCommand, args: string[]) {
  const allowed = [...VALUE_FLAGS[command], 'studio'];
  const flags = new Map<string, string>();
  const positional: string[] = [];
  let json = false;
  let help = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    const match = /^--([a-z-]+)(?:=([\s\S]*))?$/.exec(arg);
    if (!match) {
      positional.push(arg);
      continue;
    }
    const [, name = '', inline] = match;
    if (!allowed.includes(name)) throw new UsageError(`Unknown option "--${name}" for studio ${command}.`);
    const value = inline ?? args[++i];
    if (value === undefined) throw new UsageError(`Missing value for --${name}.`);
    flags.set(name, value);
  }
  return { flags, positional, json, help };
}

function expectPositional(command: StudioCommand, positional: string[], names: string[]): void {
  if (positional.length !== names.length) {
    const wanted = names.length > 0 ? `expects ${names.map((name) => `<${name}>`).join(' ')}` : 'takes no arguments';
    throw new UsageError(`studio ${command} ${wanted}.`);
  }
}

function parseFraction(value: string | undefined): number {
  const parsed = value === undefined || value.trim() === '' ? NaN : Number(value);
  if (!(parsed >= 0 && parsed <= 1)) {
    throw new UsageError(`Invalid coordinate "${value ?? ''}": x and y go from 0 to 1.`);
  }
  return parsed;
}

async function readEdit(file: string, flags: Map<string, string>): Promise<StudioEditRequest> {
  const contentFile = flags.get('content-file');
  const oldText = flags.get('old');
  const newText = flags.get('new');
  if (contentFile !== undefined && oldText === undefined && newText === undefined) {
    const content = contentFile === '-' ? await Bun.stdin.text() : fs.readFileSync(contentFile, 'utf8');
    return { path: file, content };
  }
  if (contentFile === undefined && oldText !== undefined && newText !== undefined) {
    return { path: file, oldText, newText };
  }
  throw new UsageError('studio edit needs either --old and --new, or --content-file.');
}

/** Returns what to print and the raw answer for `--json`. */
async function runCommand(
  command: StudioCommand,
  positional: string[],
  flags: Map<string, string>
): Promise<{ text: string; data: unknown }> {
  const connect = (): Promise<StudioClient> => findStudio({ studioUrl: flags.get('studio') });

  switch (command) {
    case 'status': {
      expectPositional(command, positional, []);
      const status = await (await connect()).status();
      return { text: formatStudioStatus(status), data: status };
    }
    case 'read': {
      expectPositional(command, positional, ['file']);
      const file = await (await connect()).read(positional[0] ?? '');
      return { text: file.content, data: file };
    }
    case 'edit': {
      expectPositional(command, positional, ['file']);
      const edit = await readEdit(positional[0] ?? '', flags);
      const studio = await connect();
      const label = flags.get('label');
      const change = await studio.finish(
        await studio.edit([edit], { source: 'cli', waitMs: EDIT_WAIT_MS, ...(label ? { label } : {}) })
      );
      return { text: formatStudioChange('Changed', change), data: change };
    }
    case 'undo': {
      expectPositional(command, positional, []);
      const studio = await connect();
      const change = await studio.finish(await studio.undo({ source: 'cli', waitMs: EDIT_WAIT_MS }));
      return { text: formatStudioChange('Undone', change), data: change };
    }
    case 'tap': {
      expectPositional(command, positional, ['x', 'y']);
      const [x, y] = [parseFraction(positional[0]), parseFraction(positional[1])];
      const capture = await (await connect()).preview({ action: 'tap', x, y });
      const { pngBase64: _image, ...data } = capture;
      return { text: formatStudioCapture(capture), data };
    }
    case 'screenshot': {
      expectPositional(command, positional, []);
      const { pngBase64, ...capture } = await (await connect()).preview({ action: 'snapshot' });
      if (!pngBase64) throw new Error('The Studio tab answered without a picture');
      const out = flags.get('out') ?? `studio-screenshot.${capture.mimeType === 'image/jpeg' ? 'jpg' : 'png'}`;
      fs.writeFileSync(out, Buffer.from(pngBase64, 'base64'));
      return { text: `Saved ${out}\n${formatStudioCapture(capture)}`, data: { ...capture, path: out } };
    }
  }
}

/** Exit code: 0 done, 1 Studio said no or was not found, 2 wrong usage. */
export async function runStudioCommand(command: StudioCommand, args: string[]): Promise<number> {
  let json = false;
  try {
    const parsed = parseCommandArgs(command, args);
    if (parsed.help) {
      console.log(STUDIO_COMMAND_USAGE);
      return 0;
    }
    json = parsed.json;
    const { flags, positional } = parsed;
    const { text, data } = await runCommand(command, positional, flags);
    // A file is printed as it is, so that it can be piped.
    if (command === 'read' && !json) await Bun.write(Bun.stdout, text);
    else console.log(json ? JSON.stringify(data, null, 2) : text);
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`Error: ${err.message}\n${STUDIO_COMMAND_USAGE}`);
      return 2;
    }
    if (json) {
      const details = err instanceof StudioRequestError ? { code: err.code, diagnostics: err.diagnostics } : {};
      const message = err instanceof Error ? err.message : String(err);
      console.log(JSON.stringify({ ok: false, error: message, ...details }, null, 2));
    } else {
      console.error(`Error: ${formatStudioError(err)}`);
    }
    return 1;
  }
}
