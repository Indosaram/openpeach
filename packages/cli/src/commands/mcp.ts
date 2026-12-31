/**
 * @openpeach/cli — Zero-Dependency MCP (Model Context Protocol) Stdio Server
 *
 * Exposes OpenPeach's live SceneTree, accessibility inspector, Detox driver,
 * and Skia PNG renderer over JSON-RPC 2.0 stdio (supporting both newline-delimited
 * JSON-RPC and Content-Length LSP-style framing).
 *
 *   openpeach mcp [--studio <url>] [--target demo|rn|swift|kotlin] [--project <rn-dir>] [--device <preset>]
 *
 * The openpeach_studio_* tools change the app in a running Studio; the others drive a headless app
 * that lives in this process.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolvePackageRoot,
  VALID_DEVICE_PRESET_IDS,
} from '../../../core/src/index.ts';
import {
  AGENT_TARGET_CATALOG,
  VALID_AGENT_TARGETS,
  captureAgentScreenshot,
  createAgentSession,
  describeScene,
  executeAgentAction,
  formatActionResult,
  formatDescribeCompact,
  type AgentActionKind,
  type AgentSession,
  type AgentSessionOptions,
} from './agent.ts';
import { createSerialQueue } from '../serial-queue.ts';
import {
  findStudio,
  formatStudioCapture,
  formatStudioChange,
  formatStudioError,
  formatStudioStatus,
  type StudioClient,
  type StudioEditRequest,
} from '../studio-client.ts';
import { SimBridgeManager, connectRunningBridge } from '../sim-bridge.ts';
import { runSimCommand } from './sim-commands.ts';
import { scanProjectCompat, formatCompatReport, runDoctorCommand, runCompatCommand } from './doctor.ts';
import { runProjectReportCommand } from './project-report.ts';
import { runCleanupCommand } from './cleanup.ts';
import { runConfigCommand } from './config.ts';
import {
  MaestroRunner,
  createLocalMaestroDriver,
} from '../../../qa/src/maestro-runner.ts';
import type { QARunnerLike } from '../../../detox/src/index.ts';

/** Protocol versions this server speaks, newest first. */
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

/** How long a change waits for its build before answering: clients often give up after a minute. */
const STUDIO_CHANGE_WAIT_MS = 45_000;

export const MCP_USAGE = `Usage:
  openpeach mcp [--studio <url>] [--target demo|rn|swift|kotlin] [--project <rn-dir>] [--device <preset>] [--legacy-tools-only]
  openpeach mcp install [--client claude|codex|cursor|antigravity|all] [--config-dir <dir>] [--command <cmd>] [--mcpb-out <path>] [--dry-run] [--json]
  openpeach mcp --emit-mcpb [out-dir]

  --studio <url>        Studio the openpeach_studio_* tools talk to (default: the one that is running)
  --project <dir>       React Native / Expo project for the headless tools (target rn)
  --legacy-tools-only   Expose only the 14 openpeach_* tools (omit 1:1 CLI mirror tools)
  --emit-mcpb [dir]     Write a Claude Desktop .mcpb manifest.json pointing at the local openpeach CLI`;

export interface McpServerOptions extends AgentSessionOptions {
  studioUrl?: string;
  /** Expose 1:1 MCP tools matching every non-interactive CLI verb (default: true). */
  exposeCliTools?: boolean;
}

interface JsonRpcRequest {
  id?: string | number;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface JsonSchema {
  type: 'object' | 'array' | 'string' | 'number' | 'boolean';
  description?: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  minItems?: number;
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
}

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

interface McpToolResult {
  content: Array<Record<string, unknown>>;
  isError?: boolean;
}

function textResult(text: string): McpToolResult {
  return { content: [{ type: 'text', text }] };
}

function errorResult(text: string): McpToolResult {
  return { isError: true, content: [{ type: 'text', text }] };
}

/** The first way `value` breaks `schema`, or null when it fits. */
function findSchemaError(value: unknown, schema: JsonSchema, at: string): string | null {
  if (schema.type === 'object') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return `${at} must be an object`;
    const properties = schema.properties ?? {};
    const missing = (schema.required ?? []).find((name) => !Object.hasOwn(value, name));
    if (missing !== undefined) return `${at} is missing "${missing}"`;
    for (const [name, entry] of Object.entries(value)) {
      const property = Object.hasOwn(properties, name) ? properties[name] : undefined;
      if (!property) return `${at} has no "${name}"; it takes: ${Object.keys(properties).join(', ') || 'nothing'}`;
      const error = findSchemaError(entry, property, `${at}.${name}`);
      if (error) return error;
    }
    return null;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return `${at} must be an array`;
    if (value.length < (schema.minItems ?? 0)) return `${at} must not be empty`;
    for (const [index, entry] of value.entries()) {
      const error = schema.items ? findSchemaError(entry, schema.items, `${at}[${index}]`) : null;
      if (error) return error;
    }
    return null;
  }
  if (typeof value !== schema.type) return `${at} must be a ${schema.type}`;
  if (schema.enum && !schema.enum.some((allowed) => allowed === value)) {
    return `${at} must be one of: ${schema.enum.join(', ')}`;
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${at} must be at least ${schema.minimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${at} must be at most ${schema.maximum}`;
  }
  return null;
}

export const MCP_CORE_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'openpeach_list_targets',
    description:
      'List available OpenPeach simulation targets (demo, rn, swift, kotlin) and valid device presets.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'openpeach_describe',
    description:
      'Return the deterministic accessibility and layout tree (role, testID, label, value, bounds, interactive flags) for the active OpenPeach session.',
    inputSchema: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          enum: ['text', 'json'],
          description: 'Output format: compact text (default) or full structured JSON.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'openpeach_do',
    description:
      'Execute a semantic action (tap, type, scroll) against the live OpenPeach session by testID, visible label, or "x,y" coordinates. Mutates session state and returns the accessibility diff.',
    inputSchema: {
      type: 'object',
      required: ['action', 'target'],
      properties: {
        action: {
          type: 'string',
          enum: ['tap', 'type', 'scroll'],
          description: 'Action to execute.',
        },
        target: {
          type: 'string',
          description: 'Element testID, visible label/text, or screen coordinates "x,y".',
        },
        value: {
          type: 'string',
          description: 'Text to type for action="type", or optional numeric deltaY for action="scroll".',
        },
        deltaY: {
          type: 'number',
          description: 'Scroll deltaY in logical points for action="scroll" (default: 300).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'openpeach_screenshot',
    description:
      'Render the current OpenPeach session frame via Skia/CanvasKit to PNG. Returns the image inline as base64 and optionally writes it to disk.',
    inputSchema: {
      type: 'object',
      properties: {
        out: {
          type: 'string',
          description: 'Optional output PNG file path.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'openpeach_reset',
    description:
      'Reset the active OpenPeach session to its initial state, optionally switching target, project directory, or device preset.',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          enum: [...VALID_AGENT_TARGETS],
          description: 'Optional new target platform.',
        },
        project: {
          type: 'string',
          description: 'Optional React Native / Expo project directory.',
        },
        device: {
          type: 'string',
          description: 'Optional device preset ID (e.g. iphone-17-pro, iphone-12-pro, pixel-9, ipad-pro-11).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'openpeach_studio_status',
    description:
      'Show the running OpenPeach Studio: project, source files, build state with compiler errors, open preview tabs, and recent changes with their outcome. Start here to work on a SwiftUI app live.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'openpeach_studio_read',
    description: 'Read a source file of the project open in Studio.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'File path relative to the project, as listed by the status.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'openpeach_studio_edit',
    description:
      'Change source files of the project open in Studio, build, and reload the running app. The edits apply together. If they do not build, all of them are taken back and the compiler errors are returned.',
    inputSchema: {
      type: 'object',
      required: ['edits'],
      properties: {
        edits: {
          type: 'array',
          minItems: 1,
          description:
            'Each edit either replaces the one place where oldText occurs with newText, or writes the whole file as content.',
          items: {
            type: 'object',
            required: ['path'],
            properties: {
              path: { type: 'string', description: 'File path relative to the project.' },
              oldText: { type: 'string', description: 'Exact text to replace; must occur exactly once in the file.' },
              newText: { type: 'string', description: 'Text to put in its place.' },
              content: { type: 'string', description: 'Full new content; creates the file if needed.' },
            },
            additionalProperties: false,
          },
        },
        label: { type: 'string', description: 'Short description of the change, shown in Studio and used by undo.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'openpeach_studio_screenshot',
    description:
      'Take a picture of the app running in Studio, with the texts it shows. Needs a browser tab with Studio open.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'openpeach_studio_tap',
    description:
      'Tap the app running in Studio and return what it shows afterwards. Needs a browser tab with Studio open.',
    inputSchema: {
      type: 'object',
      required: ['x', 'y'],
      properties: {
        x: { type: 'number', minimum: 0, maximum: 1, description: 'Fraction of the screen width, from the left.' },
        y: { type: 'number', minimum: 0, maximum: 1, description: 'Fraction of the screen height, from the top.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'openpeach_studio_undo',
    description: 'Take back the latest change made through Studio, build, and reload the running app.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'openpeach_sim_command',
    description:
      'Run any OpenPeach persistent simulator bridge CLI command (find, assert, wait, get, do with --then, what-happened, timeline, logs, network, permissions, location, push, defaults, camera, storage, device, settings, shell, mode, perf, debug, list, use, claim, close, reset, state, agent).',
    inputSchema: {
      type: 'object',
      required: ['command'],
      properties: {
        command: {
          type: 'string',
          enum: [
            'open',
            'list',
            'use',
            'claim',
            'close',
            'describe',
            'find',
            'assert',
            'wait',
            'get',
            'do',
            'what-happened',
            'timeline',
            'logs',
            'network',
            'permissions',
            'location',
            'push',
            'defaults',
            'camera',
            'storage',
            'device',
            'settings',
            'shell',
            'mode',
            'reset',
            'state',
            'perf',
            'debug',
            'agent',
          ],
          description: 'Simulator bridge command name.',
        },
        args: {
          type: 'array',
          description: 'Command-line arguments passed to the command (e.g. ["--interactive-targets"]).',
          items: { type: 'string' },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'openpeach_test_maestro',
    description:
      'Run a Maestro YAML flow file or .maestro/ workspace directory against the active OpenPeach session and return per-flow/per-step pass/fail results.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: {
          type: 'string',
          description: 'Path to a Maestro YAML flow file or workspace directory.',
        },
        includeTags: {
          type: 'array',
          description: 'Optional tags to include.',
          items: { type: 'string' },
        },
        excludeTags: {
          type: 'array',
          description: 'Optional tags to exclude.',
          items: { type: 'string' },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'openpeach_compat',
    description:
      'Scan a mobile project directory for native module/API compatibility and generate openpeach.config.ts stub recommendations.',
    inputSchema: {
      type: 'object',
      required: ['projectDir'],
      properties: {
        projectDir: {
          type: 'string',
          description: 'Path to the mobile app project directory.',
        },
        format: {
          type: 'string',
          enum: ['text', 'json'],
          description: 'Output format (default: text).',
        },
      },
      additionalProperties: false,
    },
  },
];

const CLI_MIRROR_SIM_DESCRIPTIONS: ReadonlyArray<readonly [string, string]> = [
  ['open', 'Run/open a simulator target, Metro port, URL, bundle, or project (same as `openpeach open <args>`).'],
  ['describe', 'Curated human-readable UI summary for the active simulator (`openpeach describe <args>`).'],
  ['find', 'Locate UI nodes by text, testID, role, type, or predicate (`openpeach find <args>`).'],
  ['assert', 'Run a read verb and convert its output into an exit status (`openpeach assert <args>`).'],
  ['wait', 'Block deterministically until the runtime reaches a known state (`openpeach wait <args>`).'],
  ['get', 'Read runtime state: tree, a11y, layout, node, count, errors, requests, url (`openpeach get <args>`).'],
  ['do', 'Drive the app (tap, tap-text, type, scroll, swipe, drag, pinch, --then) (`openpeach do <args>`).'],
  ['screenshot', 'Capture a PNG screenshot of the active simulator and return the image inline (`openpeach screenshot <args>`).'],
  ['list', 'List connected simulator sessions (`openpeach list <args>`).'],
  ['use', 'Select the active connected simulator by id (`openpeach use <args>`).'],
  ['claim', 'Take an exclusive write lease on a simulator (`openpeach claim <args>`).'],
  ['close', 'Close a connected simulator session (`openpeach close <args>`).'],
  ['what-happened', 'Show recent semantic events: toasts, keyboards, screens, alerts, fetches, errors.'],
  ['timeline', 'Inspect or configure the semantic event timeline (`openpeach timeline <args>`).'],
  ['logs', 'Inspect live console output from the running app (`openpeach logs <args>`).'],
  ['network', 'Inspect live network traffic from the running app (`openpeach network <args>`).'],
  ['permissions', 'Inspect or change simulated OS permissions (`openpeach permissions <args>`).'],
  ['location', 'Control simulated GPS location (`openpeach location <args>`).'],
  ['push', 'Deliver a simulated APNs push notification payload (`openpeach push <args>`).'],
  ['defaults', 'Read or write UserDefaults values into the running app (`openpeach defaults <args>`).'],
  ['camera', 'Control the simulator camera source (`openpeach camera <args>`).'],
  ['storage', 'Manage guest app storage and launch profiles (`openpeach storage <args>`).'],
  ['device', 'Inspect or change the live device preset (`openpeach device <args>`).'],
  ['settings', 'Read or change simulated device settings (`openpeach settings <args>`).'],
  ['shell', 'Drive shell state and simulator chrome (`openpeach shell <args>`).'],
  ['mode', 'Toggle screenshot, show-touches, agent-indicator, motion, and 3D display modes (`openpeach mode <args>`).'],
  ['reset', 'Clear guest app state and relaunch (`openpeach reset <args>`).'],
  ['state', 'Capture current app state in one call (`openpeach state <args>`).'],
  ['perf', 'Inspect frame rates, hitches, and busy work (`openpeach perf <args>`).'],
  ['debug', 'Take snapshots, diffs, and traces (`openpeach debug <args>`).'],
  ['agent', 'Inspect agent messages, attached projects, and reply to simulator notes (`openpeach agent <args>`).'],
  ['compat', 'Check package & native API compatibility for a project (`openpeach compat <args>`).'],
  ['doctor', 'Check local OpenPeach environment readiness (`openpeach doctor <args>`).'],
  ['project-report', 'Print local project and toolchain metadata (`openpeach project-report <args>`).'],
  ['cleanup', 'Inspect or reclaim local OpenPeach cache disk usage (`openpeach cleanup <args>`).'],
  ['config', 'Read or update local OpenPeach CLI preferences (`openpeach config <args>`).'],
];

const CLI_MIRROR_SIM_VERBS = new Set(
  CLI_MIRROR_SIM_DESCRIPTIONS.map(([name]) => name).filter(
    (name) => !['screenshot', 'compat', 'doctor', 'project-report', 'cleanup', 'config'].includes(name)
  )
);

export const CLI_MIRROR_MCP_TOOLS: readonly McpToolDefinition[] = CLI_MIRROR_SIM_DESCRIPTIONS.map(
  ([name, description]) => ({
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: {
        args: {
          type: 'array',
          description: `Command-line arguments passed to \`openpeach ${name}\` (e.g. ["--json"]).`,
          items: { type: 'string' },
        },
      },
      additionalProperties: false,
    },
  })
);

export const MCP_TOOLS: readonly McpToolDefinition[] = [...MCP_CORE_TOOLS, ...CLI_MIRROR_MCP_TOOLS];

export function buildMcpbManifest(options: {
  command?: string;
  args?: readonly string[];
  version?: string;
} = {}): Record<string, unknown> {
  const version = options.version ?? readServerVersion();
  const command = options.command ?? (Bun.which('openpeach') ?? 'bunx');
  const args =
    options.args && options.args.length > 0
      ? [...options.args]
      : command === 'bunx'
        ? ['@openpeach/cli', 'mcp']
        : ['mcp'];
  return {
    dxt_version: '0.1',
    name: 'openpeach',
    display_name: 'OpenPeach Simulator',
    version,
    description:
      'Clean-room MIT mobile UI simulator for iOS (SwiftUI/UIKit), React Native/Expo, Android Compose, Flutter & Capacitor.',
    author: { name: 'OpenPeach' },
    server: {
      type: 'binary',
      entry_point: command,
      mcp_config: {
        command,
        args,
      },
    },
    tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
  };
}

function readServerVersion(): string {
  try {
    const pkgPath = path.join(resolvePackageRoot(), 'package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (parsed.version) return parsed.version;
    }
  } catch {
    // ignore
  }
  return '1.0.0';
}

export interface McpServerController {
  /** Answers one parsed JSON-RPC message or batch; null when there is nothing to answer. */
  handleMessage(message: unknown): Promise<JsonRpcResponse | JsonRpcResponse[] | null>;
}

function invalidRequest(message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id: null, error: { code: -32600, message: `Invalid Request: ${message}` } };
}

function parseRequest(message: unknown): JsonRpcRequest | null {
  if (typeof message !== 'object' || message === null || Array.isArray(message)) return null;
  const { jsonrpc, id, method, params } = message as Record<string, unknown>;
  if (jsonrpc !== '2.0' || typeof method !== 'string') return null;
  if (id !== undefined && typeof id !== 'string' && typeof id !== 'number') return null;
  if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) return null;
  return { id, method, params: params as Record<string, unknown> | undefined };
}

function createSessionQaProxy(session: AgentSession): QARunnerLike {
  return {
    get loop() {
      return session.loop as unknown as QARunnerLike['loop'];
    },
    get trace() {
      return session.qa.trace;
    },
    tap(testIDOrPoint) {
      return session.qa.tap(testIDOrPoint);
    },
    typeText(testID, value) {
      return session.qa.typeText(testID, value);
    },
    scroll(testID, deltaY) {
      return session.qa.scroll(testID, deltaY);
    },
    advanceFrames(count) {
      return session.qa.advanceFrames(count);
    },
  };
}

function firstPositionalArg(args: string[], valueFlags: ReadonlySet<string>): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (valueFlags.has(a)) {
      i += 1;
      continue;
    }
    if (a.startsWith('-')) continue;
    return a;
  }
  return undefined;
}

export function createMcpServerController(initialOptions: McpServerOptions = {}): McpServerController {
  const { studioUrl, exposeCliTools = true, ...initialSession } = initialOptions;
  const exposedTools: readonly McpToolDefinition[] = exposeCliTools ? MCP_TOOLS : MCP_CORE_TOOLS;
  let sessionOptions: AgentSessionOptions = initialSession;
  let activeSession: AgentSession | null = null;
  const serverVersion = readServerVersion();
  // Calls on the same app keep their order; pings, lists and Studio reads never wait for them.
  const sessionQueue = createSerialQueue();
  const studioQueue = createSerialQueue();
  const bridgeQueue = createSerialQueue();
  let bridgeManager: SimBridgeManager | null = null;

  function getBridgeManager(): SimBridgeManager {
    bridgeManager ??= new SimBridgeManager();
    return bridgeManager;
  }

  async function getSession(): Promise<AgentSession> {
    activeSession ??= await createAgentSession(sessionOptions);
    return activeSession;
  }

  async function handleStudioTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    const connect = (): Promise<StudioClient> => findStudio({ studioUrl });
    const change = { source: 'mcp', waitMs: STUDIO_CHANGE_WAIT_MS } as const;
    switch (name) {
      case 'openpeach_studio_status':
        return textResult(formatStudioStatus(await (await connect()).status()));
      case 'openpeach_studio_read':
        return textResult((await (await connect()).read(String(args.path))).content);
      case 'openpeach_studio_edit':
        return studioQueue(async () => {
          const label = typeof args.label === 'string' ? { label: args.label } : {};
          // The server checks that each edit is one of the two forms.
          const edits = args.edits as StudioEditRequest[];
          return textResult(formatStudioChange('Changed', await (await connect()).edit(edits, { ...change, ...label })));
        });
      case 'openpeach_studio_undo':
        return studioQueue(async () => textResult(formatStudioChange('Undone', await (await connect()).undo(change))));
      default:
        return studioQueue(async () => {
          const capture = await (await connect()).preview(
            name === 'openpeach_studio_tap'
              ? { action: 'tap', x: Number(args.x), y: Number(args.y) }
              : { action: 'snapshot' }
          );
          const image = capture.pngBase64
            ? [{ type: 'image', data: capture.pngBase64, mimeType: capture.mimeType ?? 'image/png' }]
            : [];
          return { content: [...image, { type: 'text', text: formatStudioCapture(capture) }] };
        });
    }
  }

  async function runBridgeCliMirror(command: string, cmdArgs: string[]): Promise<McpToolResult> {
    const run = async (): Promise<McpToolResult> => {
      const stdoutLines: string[] = [];
      const stderrLines: string[] = [];
      const remoteClient = await connectRunningBridge(undefined, {
        identity: 'mcp-agent',
        isAgent: true,
      });
      const exitCode = await runSimCommand(command, cmdArgs, {
        ...(remoteClient ? { client: remoteClient } : { manager: getBridgeManager() }),
        identity: 'mcp-agent',
        isAgent: true,
        stdout: (line) => stdoutLines.push(line),
        stderr: (line) => stderrLines.push(line),
      });
      const output = [...stdoutLines, ...stderrLines].join('\n').trim();
      if (exitCode !== 0) {
        return errorResult(output || `${command} exited with code ${exitCode}`);
      }
      return textResult(output || 'OK');
    };
    const isAgentListen =
      command === 'agent' &&
      firstPositionalArg(cmdArgs, new Set(['--sim', '--timeout', '--author']))?.toLowerCase() ===
        'listen';
    return isAgentListen ? run() : bridgeQueue(run);
  }

  function callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    if (name.startsWith('openpeach_studio_')) return handleStudioTool(name, args);
    if (name === 'openpeach_sim_command') {
      const command = String(args.command);
      const cmdArgs = Array.isArray(args.args) ? args.args.map(String) : [];
      return runBridgeCliMirror(command, cmdArgs);
    }
    if (CLI_MIRROR_SIM_VERBS.has(name)) {
      const cmdArgs = Array.isArray(args.args) ? args.args.map(String) : [];
      return runBridgeCliMirror(name, cmdArgs);
    }
    if (name === 'screenshot') {
      const cmdArgs = Array.isArray(args.args) ? args.args.map(String) : [];
      const outPath = getFlagValue(cmdArgs, '--out');
      return sessionQueue(() => handleSessionTool('openpeach_screenshot', outPath ? { out: outPath } : {}));
    }
    if (name === 'compat' || name === 'doctor' || name === 'project-report' || name === 'cleanup' || name === 'config') {
      const cmdArgs = Array.isArray(args.args) ? args.args.map(String) : [];
      return Promise.resolve().then(async () => {
        const stdoutLines: string[] = [];
        const stderrLines: string[] = [];
        const captureIo = {
          stdout: (line: string) => stdoutLines.push(line),
          stderr: (line: string) => stderrLines.push(line),
        };
        let exitCode = 0;
        if (name === 'config') {
          exitCode = await runConfigCommand(cmdArgs, captureIo);
        } else if (name === 'cleanup') {
          exitCode = await runCleanupCommand(cmdArgs, captureIo);
        } else if (name === 'project-report') {
          exitCode = await runProjectReportCommand(cmdArgs, captureIo);
        } else if (name === 'doctor') {
          const origLog = console.log;
          const origErr = console.error;
          console.log = (...parts: unknown[]) => stdoutLines.push(parts.map(String).join(' '));
          console.error = (...parts: unknown[]) => stderrLines.push(parts.map(String).join(' '));
          try {
            exitCode = await runDoctorCommand(cmdArgs);
          } finally {
            console.log = origLog;
            console.error = origErr;
          }
        } else {
          const origLog = console.log;
          const origErr = console.error;
          console.log = (...parts: unknown[]) => stdoutLines.push(parts.map(String).join(' '));
          console.error = (...parts: unknown[]) => stderrLines.push(parts.map(String).join(' '));
          try {
            exitCode = await runCompatCommand(cmdArgs);
          } finally {
            console.log = origLog;
            console.error = origErr;
          }
        }
        const output = [...stdoutLines, ...stderrLines].join('\n').trim();
        return exitCode === 0 ? textResult(output || 'OK') : errorResult(output || `${name} exited with code ${exitCode}`);
      });
    }
    if (name === 'openpeach_compat') {
      return Promise.resolve().then(() => {
        const report = scanProjectCompat(String(args.projectDir));
        const fmt = args.format === 'json' ? 'json' : 'text';
        return textResult(fmt === 'json' ? JSON.stringify(report, null, 2) : formatCompatReport(report));
      });
    }
    if (name === 'openpeach_test_maestro') {
      return sessionQueue(async () => {
        const session = await getSession();
        const driver = createLocalMaestroDriver(createSessionQaProxy(session), {
          platform: session.device.os === 'android' ? 'android' : 'ios',
          onLaunchApp: async () => {
            await session.reset();
          },
        });
        const runner = new MaestroRunner({ driver });
        const includeTags = Array.isArray(args.includeTags) ? args.includeTags.map(String) : undefined;
        const excludeTags = Array.isArray(args.excludeTags) ? args.excludeTags.map(String) : undefined;
        const suite = await runner.runWorkspace(path.resolve(String(args.path)), {
          includeTags,
          excludeTags,
        });
        const text = JSON.stringify(suite, null, 2);
        return suite.passed ? textResult(text) : errorResult(text);
      });
    }
    return sessionQueue(() => handleSessionTool(name, args));
  }

  async function handleSessionTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    if (name === 'openpeach_list_targets') {
      const payload = {
        targets: AGENT_TARGET_CATALOG,
        devices: VALID_DEVICE_PRESET_IDS,
        active: {
          target: sessionOptions.target ?? (sessionOptions.projectDir ? 'rn' : 'demo'),
          projectDir: sessionOptions.projectDir ?? null,
          device: sessionOptions.device ?? 'iphone-17-pro',
        },
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      };
    }

    if (name === 'openpeach_describe') {
      const session = await getSession();
      const result = describeScene(session);
      const format = args.format === 'json' ? 'json' : 'text';
      return {
        content: [
          {
            type: 'text',
            text: format === 'json' ? JSON.stringify(result, null, 2) : formatDescribeCompact(result),
          },
        ],
      };
    }

    if (name === 'openpeach_do') {
      const target = String(args.target);
      if (target.length === 0) return errorResult('openpeach_do needs a non-empty target.');
      const session = await getSession();
      const result = await executeAgentAction(session, {
        action: args.action as AgentActionKind,
        target,
        value: typeof args.value === 'string' ? args.value : undefined,
        deltaY: typeof args.deltaY === 'number' ? args.deltaY : undefined,
      });
      return {
        content: [{ type: 'text', text: formatActionResult(result) }],
      };
    }

    if (name === 'openpeach_screenshot') {
      const outPath = typeof args.out === 'string' && args.out.length > 0 ? args.out : undefined;
      const session = await getSession();
      const shot = await captureAgentScreenshot(session, { outPath });
      const summary = [
        `Captured ${shot.width}x${shot.height}@${shot.scale}x PNG (${shot.byteLength} bytes, backend=${shot.backend}, frame=#${shot.frameNumber}, hash=${shot.sceneHash})`,
        ...(shot.path ? [`Saved to: ${shot.path}`] : []),
      ].join('\n');
      return {
        content: [
          {
            type: 'image',
            data: Buffer.from(shot.png).toString('base64'),
            mimeType: 'image/png',
          },
          {
            type: 'text',
            text: summary,
          },
        ],
      };
    }

    // openpeach_reset. The current session stays in place until the new one is up.
    const nextOptions: AgentSessionOptions = {
      target: typeof args.target === 'string' ? args.target : sessionOptions.target,
      projectDir: typeof args.project === 'string' ? args.project : sessionOptions.projectDir,
      device: typeof args.device === 'string' ? args.device : sessionOptions.device,
    };
    const session = await createAgentSession(nextOptions);
    sessionOptions = nextOptions;
    activeSession = session;
    return textResult(`Session reset.\n${formatDescribeCompact(describeScene(session))}`);
  }

  async function handleRequest(message: unknown): Promise<JsonRpcResponse | null> {
    const request = parseRequest(message);
    if (!request) return invalidRequest('expected {"jsonrpc":"2.0","id":...,"method":"..."}');
    const { id, method, params } = request;
    // Notifications get no answer, and none of them needs an action here.
    if (id === undefined) return null;
    const reply = (result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id, result });
    const fail = (code: number, text: string): JsonRpcResponse => ({
      jsonrpc: '2.0',
      id,
      error: { code, message: text },
    });

    switch (method) {
      case 'initialize': {
        const requested = MCP_PROTOCOL_VERSIONS.find((version) => version === params?.protocolVersion);
        return reply({
          protocolVersion: requested ?? MCP_PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'openpeach-mcp', version: serverVersion },
        });
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: exposedTools });
      case 'tools/call': {
        const tool = exposedTools.find((known) => known.name === params?.name);
        if (!tool) return fail(-32602, `Unknown tool: ${String(params?.name)}`);
        const args = params?.arguments ?? {};
        const invalid = findSchemaError(args, tool.inputSchema, 'arguments');
        // As a tool result, so that the model sees it and can correct the call.
        if (invalid) return reply(errorResult(`${tool.name}: ${invalid}`));
        try {
          return reply(await callTool(tool.name, args as Record<string, unknown>));
        } catch (err) {
          return reply(errorResult(formatStudioError(err)));
        }
      }
      default:
        return fail(-32601, `Method not found: ${method}`);
    }
  }

  return {
    async handleMessage(message) {
      if (!Array.isArray(message)) return handleRequest(message);
      if (message.length === 0) return invalidRequest('empty batch');
      const responses = await Promise.all(message.map(handleRequest));
      const answered = responses.filter((response) => response !== null);
      return answered.length > 0 ? answered : null;
    },
  };
}

export type FramingMode = 'newline' | 'content-length';

export interface McpStdinFramer {
  push(chunk: Buffer | string): void;
  end(): void;
}

/**
 * Incremental O(N) stdio framer for MCP JSON-RPC streams.
 * Supports both Content-Length (LSP-style) and newline-delimited framing without
 * quadratic Buffer.concat reallocations across chunked payloads.
 */
export function createMcpStdinFramer(
  onMessage: (rawJson: string, mode: FramingMode) => void
): McpStdinFramer {
  let pendingChunks: Buffer[] = [];
  let bufferedBytes = 0;
  let neededBytes: number | null = null;
  let pendingBodyStart = 0;
  let framing: FramingMode = 'newline';

  const coalesce = (): Buffer => {
    if (pendingChunks.length === 0) return Buffer.alloc(0);
    if (pendingChunks.length === 1) return pendingChunks[0]!;
    const merged = Buffer.concat(pendingChunks, bufferedBytes);
    pendingChunks = [merged];
    return merged;
  };

  const setRemaining = (rest: Buffer) => {
    if (rest.length === 0) {
      pendingChunks = [];
      bufferedBytes = 0;
    } else {
      pendingChunks = [rest];
      bufferedBytes = rest.length;
    }
  };

  const drainBuffer = () => {
    let buffer = coalesce();

    try {
      while (buffer.length > 0) {
        if (neededBytes !== null) {
          if (buffer.length < neededBytes) break;
          const body = buffer.subarray(pendingBodyStart, neededBytes).toString('utf8');
          buffer = buffer.subarray(neededBytes);
          neededBytes = null;
          pendingBodyStart = 0;
          onMessage(body, 'content-length');
          continue;
        }

        // Skip leading CR/LF whitespace between messages
        let offset = 0;
        while (offset < buffer.length && (buffer[offset] === 0x0d || buffer[offset] === 0x0a)) {
          offset++;
        }
        if (offset > 0) {
          buffer = buffer.subarray(offset);
        }
        if (buffer.length === 0) break;

        const headerProbe = buffer.subarray(0, Math.min(buffer.length, 32)).toString('ascii');
        if (/^Content-Length:/i.test(headerProbe)) {
          framing = 'content-length';
          const crlfIdx = buffer.indexOf('\r\n\r\n');
          const lfIdx = buffer.indexOf('\n\n');
          let headerEnd = -1;
          let sepLen = 0;
          if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx)) {
            headerEnd = crlfIdx;
            sepLen = 4;
          } else if (lfIdx !== -1) {
            headerEnd = lfIdx;
            sepLen = 2;
          }
          if (headerEnd === -1) break;

          const headerText = buffer.subarray(0, headerEnd).toString('ascii');
          const match = /Content-Length:\s*(\d+)/i.exec(headerText);
          if (!match) {
            buffer = buffer.subarray(headerEnd + sepLen);
            continue;
          }
          const contentLength = Number(match[1]);
          const bodyStart = headerEnd + sepLen;
          const totalNeeded = bodyStart + contentLength;
          if (buffer.length < totalNeeded) {
            neededBytes = totalNeeded;
            pendingBodyStart = bodyStart;
            break;
          }

          const body = buffer.subarray(bodyStart, totalNeeded).toString('utf8');
          buffer = buffer.subarray(totalNeeded);
          onMessage(body, 'content-length');
        } else {
          const nlIdx = buffer.indexOf(0x0a);
          if (nlIdx === -1) break;
          const line = buffer.subarray(0, nlIdx).toString('utf8').trim();
          buffer = buffer.subarray(nlIdx + 1);
          if (line.length > 0) {
            onMessage(line, framing);
          }
        }
      }
    } finally {
      setRemaining(buffer);
    }
  };

  return {
    push(chunk: Buffer | string) {
      const next = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      if (next.length === 0) return;
      pendingChunks.push(next);
      bufferedBytes += next.length;

      if (neededBytes !== null) {
        if (bufferedBytes < neededBytes) return;
      } else if (next.indexOf(0x0a) === -1) {
        return;
      }

      drainBuffer();
    },

    end() {
      if (neededBytes !== null) {
        pendingChunks = [];
        bufferedBytes = 0;
        neededBytes = null;
        pendingBodyStart = 0;
        return;
      }
      if (bufferedBytes === 0) return;
      const remaining = coalesce().toString('utf8').trim();
      pendingChunks = [];
      bufferedBytes = 0;
      if (remaining.length > 0 && !/^Content-Length:/i.test(remaining)) {
        onMessage(remaining, framing);
      }
    },
  };
}

function frameMessage(response: JsonRpcResponse | JsonRpcResponse[], framing: FramingMode): string {
  const json = JSON.stringify(response);
  if (framing === 'newline') return `${json}\n`;
  return `Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`;
}

/**
 * Keeps stdout for JSON-RPC: whatever a running app or a library prints goes to stderr. Returns the
 * real writer, which resolves once the text is out.
 */
function reserveStdout(): (text: string) => Promise<void> {
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = process.stderr.write.bind(process.stderr);
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;
  return (text) =>
    new Promise((resolve, reject) => {
      write(text, (err) => (err ? reject(err) : resolve()));
    });
}

function getFlagValue(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === flag && args[i + 1]) return args[i + 1];
    if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
  }
  return undefined;
}

export type McpInstallClient = 'claude' | 'codex' | 'cursor' | 'antigravity' | 'all';
export type ConcreteMcpClient = Exclude<McpInstallClient, 'all'>;

export interface InstallOpenPeachMcpOptions {
  client?: McpInstallClient;
  configDir?: string;
  command?: string;
  dryRun?: boolean;
  mcpbOutPath?: string;
}

export interface InstalledMcpClientEntry {
  client: ConcreteMcpClient;
  configPath: string;
  format: 'json' | 'toml';
  action: 'created' | 'updated' | 'dry-run';
  content: string;
}

export interface InstallOpenPeachMcpResult {
  ok: true;
  dryRun: boolean;
  command: string;
  args: string[];
  entries: InstalledMcpClientEntry[];
  mcpbManifestPath?: string;
}

const VALID_MCP_INSTALL_CLIENTS: readonly McpInstallClient[] = [
  'claude',
  'codex',
  'cursor',
  'antigravity',
  'all',
];

function resolveMcpServerCommand(customCommand?: string): { command: string; args: string[] } {
  const trimmed = customCommand?.trim();
  if (!trimmed) {
    return { command: 'bunx', args: ['-y', '@openpeach/cli', 'mcp'] };
  }
  // Preserve valid executable paths containing spaces without splitting them
  if (fs.existsSync(trimmed)) {
    const base = path.basename(trimmed).toLowerCase();
    if (base === 'bunx' || base === 'bunx.exe') {
      return { command: trimmed, args: ['-y', '@openpeach/cli', 'mcp'] };
    }
    return { command: trimmed, args: ['mcp'] };
  }
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length > 1) {
    return { command: parts[0]!, args: parts.slice(1) };
  }
  if (parts[0] === 'bunx') {
    return { command: 'bunx', args: ['-y', '@openpeach/cli', 'mcp'] };
  }
  return { command: parts[0]!, args: ['mcp'] };
}

function resolveClientConfigPath(client: ConcreteMcpClient, configDir?: string): string {
  if (configDir) {
    const base = path.resolve(configDir);
    switch (client) {
      case 'claude':
        return path.join(base, 'claude_desktop_config.json');
      case 'cursor':
        return path.join(base, 'mcp.json');
      case 'antigravity':
        return path.join(base, 'mcp_config.json');
      case 'codex':
        return path.join(base, 'config.toml');
    }
  }
  const home = os.homedir();
  switch (client) {
    case 'claude':
      if (process.platform === 'darwin') {
        return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
      }
      if (process.platform === 'win32') {
        const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
        return path.join(appData, 'Claude', 'claude_desktop_config.json');
      }
      return path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
    case 'cursor':
      return path.join(home, '.cursor', 'mcp.json');
    case 'antigravity':
      return path.join(home, '.gemini', 'antigravity', 'mcp_config.json');
    case 'codex':
      return path.join(home, '.codex', 'config.toml');
  }
}

function mergeJsonMcpConfig(
  existingRaw: string | null,
  server: { command: string; args: string[] }
): string {
  let root: Record<string, unknown> = {};
  if (existingRaw !== null && existingRaw.trim().length > 0) {
    const parsed: unknown = JSON.parse(existingRaw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('Existing MCP JSON config root must be a JSON object');
    }
    root = { ...(parsed as Record<string, unknown>) };
  }

  const existingServers = root.mcpServers;
  if (
    existingServers !== undefined &&
    (typeof existingServers !== 'object' || existingServers === null || Array.isArray(existingServers))
  ) {
    throw new Error('Existing MCP JSON config "mcpServers" field must be an object');
  }

  const mergedServers: Record<string, unknown> = {
    ...((existingServers as Record<string, unknown> | undefined) ?? {}),
    openpeach: {
      command: server.command,
      args: [...server.args],
    },
  };

  return `${JSON.stringify({ ...root, mcpServers: mergedServers }, null, 2)}\n`;
}

function tomlEscapeString(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    const code = value.charCodeAt(i);
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function parseTomlHeaderKeyParts(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('[')) return null;
  // Strip inline comment outside quotes
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let closeIdx = -1;
  const isArrayTable = trimmed.startsWith('[[');
  const startIdx = isArrayTable ? 2 : 1;
  for (let i = startIdx; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (quote) {
      if (quote === '"' && ch === '\\' && !escaped) {
        escaped = true;
        continue;
      }
      if (ch === quote && !escaped) {
        quote = null;
      }
      escaped = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ']') {
      if (isArrayTable) {
        if (trimmed[i + 1] === ']') {
          closeIdx = i;
          break;
        }
      } else {
        closeIdx = i;
        break;
      }
    } else if (ch === '#') {
      return null;
    }
  }
  if (closeIdx === -1) return null;
  const afterClose = trimmed.slice(closeIdx + (isArrayTable ? 2 : 1)).trim();
  if (afterClose.length > 0 && !afterClose.startsWith('#')) return null;

  const inner = trimmed.slice(startIdx, closeIdx).trim();
  if (!inner) return null;
  const parts: string[] = [];
  let cur = '';
  quote = null;
  escaped = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (quote) {
      if (quote === '"' && ch === '\\' && !escaped) {
        escaped = true;
        continue;
      }
      if (ch === quote && !escaped) {
        quote = null;
        continue;
      }
      escaped = false;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '.') {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (quote !== null) return null;
  parts.push(cur.trim());
  return parts.every((p) => p.length > 0) ? parts : null;
}

function validateTomlContent(content: string): void {
  if (typeof Bun !== 'undefined' && Bun.TOML && typeof Bun.TOML.parse === 'function') {
    Bun.TOML.parse(content);
  }
}

function mergeCodexTomlMcpConfig(
  existingRaw: string | null,
  server: { command: string; args: string[] }
): string {
  const argsList = server.args.map((a) => `"${tomlEscapeString(a)}"`).join(', ');
  const sectionLines = [
    '[mcp_servers.openpeach]',
    `command = "${tomlEscapeString(server.command)}"`,
    `args = [${argsList}]`,
  ];

  if (existingRaw === null || existingRaw.trim().length === 0) {
    const fresh = `${sectionLines.join('\n')}\n`;
    validateTomlContent(fresh);
    return fresh;
  }

  validateTomlContent(existingRaw);

  const normalized = existingRaw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');

  // Identify real top-level table header lines while skipping multiline strings and multiline arrays
  const tableHeaders: Array<{ lineIdx: number; parts: string[] }> = [];
  let multilineDelim: '"""' | "'''" | null = null;
  let arrayBracketDepth = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!;
    if (multilineDelim === null && arrayBracketDepth === 0) {
      const parts = parseTomlHeaderKeyParts(line);
      if (parts) {
        tableHeaders.push({ lineIdx: idx, parts });
        continue;
      }
    }

    // Track multiline strings and bracket depth across value lines
    let i = 0;
    let inSingleQuote = false;
    let inDoubleQuote = false;
    let escaped = false;
    while (i < line.length) {
      if (multilineDelim !== null) {
        if (multilineDelim === '"""' && line[i] === '\\' && !escaped) {
          escaped = true;
          i += 1;
          continue;
        }
        if (!escaped && line.startsWith(multilineDelim, i)) {
          multilineDelim = null;
          i += 3;
          continue;
        }
        escaped = false;
        i += 1;
        continue;
      }
      if (inDoubleQuote) {
        if (line[i] === '\\' && !escaped) {
          escaped = true;
        } else if (line[i] === '"' && !escaped) {
          inDoubleQuote = false;
        } else {
          escaped = false;
        }
        i += 1;
        continue;
      }
      if (inSingleQuote) {
        if (line[i] === "'") inSingleQuote = false;
        i += 1;
        continue;
      }
      if (line[i] === '#') break;
      if (line.startsWith('"""', i)) {
        multilineDelim = '"""';
        i += 3;
        continue;
      }
      if (line.startsWith("'''", i)) {
        multilineDelim = "'''";
        i += 3;
        continue;
      }
      if (line[i] === '"') {
        inDoubleQuote = true;
      } else if (line[i] === "'") {
        inSingleQuote = true;
      } else if (line[i] === '[') {
        arrayBracketDepth += 1;
      } else if (line[i] === ']') {
        arrayBracketDepth = Math.max(0, arrayBracketDepth - 1);
      }
      i += 1;
    }
  }

  const targetHeaderIdx = tableHeaders.findIndex(
    (h) => h.parts.length === 2 && h.parts[0] === 'mcp_servers' && h.parts[1] === 'openpeach'
  );

  let merged: string;
  if (targetHeaderIdx !== -1) {
    const startIdx = tableHeaders[targetHeaderIdx]!.lineIdx;
    const nextHeader = tableHeaders[targetHeaderIdx + 1];
    const endIdx = nextHeader ? nextHeader.lineIdx : lines.length;
    const before = lines.slice(0, startIdx);
    const after = lines.slice(endIdx);
    const replacement = after.length > 0 ? [...sectionLines, ''] : sectionLines;
    merged = `${[...before, ...replacement, ...after].join('\n').replace(/\n+$/, '')}\n`;
  } else {
    const trimmedEnd = normalized.replace(/\n+$/, '');
    merged = `${trimmedEnd}\n\n${sectionLines.join('\n')}\n`;
  }

  validateTomlContent(merged);
  return merged;
}

function writeFileAtomic0600(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function installOpenPeachMcpConfig(
  options: InstallOpenPeachMcpOptions = {}
): InstallOpenPeachMcpResult {
  const requestedClient = options.client ?? 'all';
  if (!VALID_MCP_INSTALL_CLIENTS.includes(requestedClient)) {
    throw new Error(
      `Unsupported MCP client "${String(requestedClient)}". Expected one of: ${VALID_MCP_INSTALL_CLIENTS.join(', ')}`
    );
  }
  const dryRun = Boolean(options.dryRun);
  const server = resolveMcpServerCommand(options.command);
  const targets: ConcreteMcpClient[] =
    requestedClient === 'all'
      ? ['claude', 'codex', 'cursor', 'antigravity']
      : [requestedClient];

  const entries: InstalledMcpClientEntry[] = [];

  for (const client of targets) {
    const configPath = resolveClientConfigPath(client, options.configDir);
    const format: 'json' | 'toml' = client === 'codex' ? 'toml' : 'json';
    const existed = fs.existsSync(configPath);
    const existingRaw = existed ? fs.readFileSync(configPath, 'utf8') : null;
    const content =
      format === 'toml'
        ? mergeCodexTomlMcpConfig(existingRaw, server)
        : mergeJsonMcpConfig(existingRaw, server);

    if (!dryRun) {
      writeFileAtomic0600(configPath, content);
    }

    entries.push({
      client,
      configPath,
      format,
      action: dryRun ? 'dry-run' : existed ? 'updated' : 'created',
      content,
    });
  }

  let mcpbManifestPath: string | undefined;
  if (options.mcpbOutPath) {
    const resolvedOut = path.resolve(options.mcpbOutPath);
    mcpbManifestPath = /\.(json|mcpb)$/i.test(resolvedOut)
      ? resolvedOut
      : path.join(resolvedOut, 'manifest.json');
    const manifest = buildMcpbManifest({ command: server.command, args: server.args });
    const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
    if (!dryRun) {
      writeFileAtomic0600(mcpbManifestPath, manifestJson);
    }
  }

  return {
    ok: true,
    dryRun,
    command: server.command,
    args: server.args,
    entries,
    ...(mcpbManifestPath ? { mcpbManifestPath } : {}),
  };
}

export async function runMcpCommand(args: string[]): Promise<number> {
  if (args[0] === 'install') {
    const subArgs = args.slice(1);
    if (subArgs.includes('--help') || subArgs.includes('-h')) {
      console.log(MCP_USAGE);
      return 0;
    }
    const rawClient = (getFlagValue(subArgs, '--client') ?? 'all') as McpInstallClient;
    const configDir = getFlagValue(subArgs, '--config-dir');
    const command = getFlagValue(subArgs, '--command');
    const mcpbOutPath = getFlagValue(subArgs, '--mcpb-out');
    const dryRun = subArgs.includes('--dry-run');
    const asJson = subArgs.includes('--json');

    try {
      const result = installOpenPeachMcpConfig({
        client: rawClient,
        configDir,
        command,
        dryRun,
        mcpbOutPath,
      });
      if (asJson) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        const modeLabel = result.dryRun ? '[dry-run] ' : '';
        for (const entry of result.entries) {
          console.log(`${modeLabel}${entry.action.toUpperCase()} ${entry.client}: ${entry.configPath}`);
        }
        if (result.mcpbManifestPath) {
          console.log(`${modeLabel}MCPB: ${result.mcpbManifestPath}`);
        }
      }
      return 0;
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      return 2;
    }
  }

  if (args.includes('--help') || args.includes('-h')) {
    console.log(MCP_USAGE);
    return 0;
  }

  if (args.includes('--emit-mcpb') || args.some((a) => a.startsWith('--emit-mcpb='))) {
    const rawOut = getFlagValue(args, '--emit-mcpb') ?? process.cwd();
    const outDir = path.resolve(rawOut);
    fs.mkdirSync(outDir, { recursive: true });
    const manifestPath = path.join(outDir, 'manifest.json');
    const manifest = buildMcpbManifest();
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`EMITTED ${manifestPath}`);
    return 0;
  }

  const controller = createMcpServerController({
    target: getFlagValue(args, '--target'),
    projectDir: getFlagValue(args, '--project'),
    device: getFlagValue(args, '--device'),
    studioUrl: getFlagValue(args, '--studio'),
    exposeCliTools: !args.includes('--legacy-tools-only'),
  });
  const writeOut = reserveStdout();

  const pending = new Set<Promise<void>>();

  const answer = async (rawJson: string, mode: FramingMode) => {
    let message: unknown;
    try {
      message = JSON.parse(rawJson);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await writeOut(
        frameMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: `Parse error: ${reason}` } }, mode)
      );
      return;
    }
    const response = await controller.handleMessage(message);
    if (response) await writeOut(frameMessage(response, mode));
  };

  const enqueueDispatch = (rawJson: string, mode: FramingMode) => {
    const job = answer(rawJson, mode)
      .catch((err: unknown) => {
        // The client closed its end; there is nobody left to answer.
        console.error(`[openpeach mcp] ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => pending.delete(job));
    pending.add(job);
  };

  const framer = createMcpStdinFramer(enqueueDispatch);

  await new Promise<void>((resolve) => {
    process.stdin.on('data', (chunk: Buffer | string) => {
      framer.push(chunk);
    });
    process.stdin.on('end', () => {
      framer.end();
      void Promise.all(pending).then(() => resolve());
    });
    process.stdin.on('error', () => {
      void Promise.all(pending).then(() => resolve());
    });
    process.stdin.resume();
  });

  return 0;
}
