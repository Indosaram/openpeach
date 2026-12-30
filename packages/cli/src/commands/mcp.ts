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

import fs from 'node:fs';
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
import { scanProjectCompat, formatCompatReport } from './doctor.ts';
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
  openpeach mcp [--studio <url>] [--target demo|rn|swift|kotlin] [--project <rn-dir>] [--device <preset>]

  --studio <url>    Studio the openpeach_studio_* tools talk to (default: the one that is running)
  --project <dir>   React Native / Expo project for the headless tools (target rn)`;

export interface McpServerOptions extends AgentSessionOptions {
  studioUrl?: string;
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

export const MCP_TOOLS: readonly McpToolDefinition[] = [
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
  const { studioUrl, ...initialSession } = initialOptions;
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

  function callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    if (name.startsWith('openpeach_studio_')) return handleStudioTool(name, args);
    if (name === 'openpeach_sim_command') {
      const command = String(args.command);
      const cmdArgs = Array.isArray(args.args) ? args.args.map(String) : [];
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
        return reply({ tools: MCP_TOOLS });
      case 'tools/call': {
        const tool = MCP_TOOLS.find((known) => known.name === params?.name);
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

export async function runMcpCommand(args: string[]): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(MCP_USAGE);
    return 0;
  }

  const controller = createMcpServerController({
    target: getFlagValue(args, '--target'),
    projectDir: getFlagValue(args, '--project'),
    device: getFlagValue(args, '--device'),
    studioUrl: getFlagValue(args, '--studio'),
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
