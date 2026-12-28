/**
 * @openpeach/cli — Zero-Dependency MCP (Model Context Protocol) Stdio Server
 *
 * Exposes OpenPeach's live SceneTree, accessibility inspector, Detox driver,
 * and Skia PNG renderer over JSON-RPC 2.0 stdio (supporting both newline-delimited
 * JSON-RPC and Content-Length LSP-style framing).
 *
 *   openpeach mcp [--target demo|rn|swift|kotlin] [--project <dir>] [--device <preset>]
 *
 * Tools:
 *   - openpeach_list_targets
 *   - openpeach_describe
 *   - openpeach_do
 *   - openpeach_screenshot
 *   - openpeach_reset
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

export const MCP_PROTOCOL_VERSION = '2024-11-05';

export const MCP_USAGE = `Usage:
  openpeach mcp [--target demo|rn|swift|kotlin] [--project <dir>] [--device <preset>]`;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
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

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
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
] as const;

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
  handleMessage(message: JsonRpcRequest): Promise<JsonRpcResponse | null>;
}

export function createMcpServerController(
  initialOptions: AgentSessionOptions = {}
): McpServerController {
  let sessionOptions: AgentSessionOptions = { ...initialOptions };
  let sessionPromise: Promise<AgentSession> | null = null;
  const serverVersion = readServerVersion();

  async function getSession(): Promise<AgentSession> {
    if (!sessionPromise) {
      sessionPromise = createAgentSession(sessionOptions);
    }
    return sessionPromise;
  }

  async function handleToolCall(
    name: string,
    rawArgs: Record<string, unknown> | undefined
  ): Promise<{ content: Array<Record<string, unknown>>; isError?: boolean }> {
    const args = rawArgs ?? {};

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
      const action = typeof args.action === 'string' ? args.action.toLowerCase() : '';
      const target = typeof args.target === 'string' ? args.target : '';
      if (
        (action !== 'tap' && action !== 'type' && action !== 'scroll') ||
        target.length === 0
      ) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'openpeach_do requires action ("tap" | "type" | "scroll") and non-empty string target.',
            },
          ],
        };
      }
      const session = await getSession();
      const result = await executeAgentAction(session, {
        action: action as AgentActionKind,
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

    if (name === 'openpeach_reset') {
      const hasOverrides =
        typeof args.target === 'string' ||
        typeof args.project === 'string' ||
        typeof args.device === 'string';
      if (hasOverrides) {
        sessionOptions = {
          target: typeof args.target === 'string' ? args.target : sessionOptions.target,
          projectDir: typeof args.project === 'string' ? args.project : sessionOptions.projectDir,
          device: typeof args.device === 'string' ? args.device : sessionOptions.device,
        };
        sessionPromise = createAgentSession(sessionOptions);
      } else if (sessionPromise) {
        const session = await sessionPromise;
        await session.reset();
      } else {
        sessionPromise = createAgentSession(sessionOptions);
      }
      const session = await getSession();
      const desc = describeScene(session);
      return {
        content: [
          {
            type: 'text',
            text: `Session reset.\n${formatDescribeCompact(desc)}`,
          },
        ],
      };
    }

    return {
      isError: true,
      content: [{ type: 'text', text: `Unknown tool: ${name}` }],
    };
  }

  return {
    async handleMessage(msg: JsonRpcRequest): Promise<JsonRpcResponse | null> {
      const isNotification = msg.id === undefined || msg.id === null;

      if (msg.method === 'notifications/initialized' || msg.method === 'initialized') {
        return null;
      }

      if (msg.method === 'initialize') {
        const requestedVersion =
          typeof msg.params?.protocolVersion === 'string'
            ? msg.params.protocolVersion
            : MCP_PROTOCOL_VERSION;
        return {
          jsonrpc: '2.0',
          id: msg.id ?? null,
          result: {
            protocolVersion: requestedVersion,
            capabilities: {
              tools: {},
            },
            serverInfo: {
              name: 'openpeach-mcp',
              version: serverVersion,
            },
          },
        };
      }

      if (msg.method === 'ping') {
        if (isNotification) return null;
        return {
          jsonrpc: '2.0',
          id: msg.id ?? null,
          result: {},
        };
      }

      if (msg.method === 'tools/list') {
        if (isNotification) return null;
        return {
          jsonrpc: '2.0',
          id: msg.id ?? null,
          result: {
            tools: MCP_TOOLS,
          },
        };
      }

      if (msg.method === 'tools/call') {
        if (isNotification) return null;
        const toolName = typeof msg.params?.name === 'string' ? msg.params.name : '';
        const toolArgs =
          msg.params?.arguments && typeof msg.params.arguments === 'object'
            ? (msg.params.arguments as Record<string, unknown>)
            : undefined;
        try {
          const result = await handleToolCall(toolName, toolArgs);
          return {
            jsonrpc: '2.0',
            id: msg.id ?? null,
            result,
          };
        } catch (err) {
          return {
            jsonrpc: '2.0',
            id: msg.id ?? null,
            result: {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: err instanceof Error ? err.message : String(err),
                },
              ],
            },
          };
        }
      }

      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id: msg.id ?? null,
        error: {
          code: -32601,
          message: `Method not found: ${msg.method}`,
        },
      };
    },
  };
}

type FramingMode = 'newline' | 'content-length';

function writeFramedMessage(response: JsonRpcResponse, framing: FramingMode): void {
  const json = JSON.stringify(response);
  if (framing === 'content-length') {
    const byteLength = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${byteLength}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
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
  });

  let buffer = Buffer.alloc(0);
  let framing: FramingMode = 'newline';
  let chain: Promise<void> = Promise.resolve();

  const enqueueDispatch = (rawJson: string, mode: FramingMode) => {
    chain = chain.then(async () => {
      let parsed: JsonRpcRequest;
      try {
        parsed = JSON.parse(rawJson) as JsonRpcRequest;
      } catch (err) {
        writeFramedMessage(
          {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32700,
              message: `Parse error: ${err instanceof Error ? err.message : String(err)}`,
            },
          },
          mode
        );
        return;
      }
      const response = await controller.handleMessage(parsed);
      if (response) {
        writeFramedMessage(response, mode);
      }
    });
  };

  const drainBuffer = () => {
    while (buffer.length > 0) {
      // Skip leading CR/LF whitespace between messages
      while (buffer.length > 0 && (buffer[0] === 0x0d || buffer[0] === 0x0a)) {
        buffer = buffer.subarray(1);
      }
      if (buffer.length === 0) break;

      const headerProbe = buffer.subarray(0, Math.min(buffer.length, 32)).toString('ascii');
      if (/^Content-Length:/i.test(headerProbe)) {
        framing = 'content-length';
        const sepIdx = buffer.indexOf('\r\n\r\n');
        const sepLen = sepIdx !== -1 ? 4 : 2;
        const headerEnd = sepIdx !== -1 ? sepIdx : buffer.indexOf('\n\n');
        if (headerEnd === -1) break;

        const headerText = buffer.subarray(0, headerEnd).toString('ascii');
        const match = /Content-Length:\s*(\d+)/i.exec(headerText);
        if (!match) {
          buffer = buffer.subarray(headerEnd + sepLen);
          continue;
        }
        const contentLength = Number(match[1]);
        const bodyStart = headerEnd + sepLen;
        if (buffer.length < bodyStart + contentLength) break;

        const body = buffer.subarray(bodyStart, bodyStart + contentLength).toString('utf8');
        buffer = buffer.subarray(bodyStart + contentLength);
        enqueueDispatch(body, 'content-length');
      } else {
        const nlIdx = buffer.indexOf(0x0a);
        if (nlIdx === -1) break;
        const line = buffer.subarray(0, nlIdx).toString('utf8').trim();
        buffer = buffer.subarray(nlIdx + 1);
        if (line.length > 0) {
          enqueueDispatch(line, framing);
        }
      }
    }
  };

  await new Promise<void>((resolve) => {
    process.stdin.on('data', (chunk: Buffer | string) => {
      const next = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      buffer = Buffer.concat([buffer, next]);
      drainBuffer();
    });
    process.stdin.on('end', () => {
      const remaining = buffer.toString('utf8').trim();
      if (remaining.length > 0 && !/^Content-Length:/i.test(remaining)) {
        enqueueDispatch(remaining, framing);
      }
      chain.then(() => resolve());
    });
    process.stdin.on('error', () => {
      chain.then(() => resolve());
    });
    process.stdin.resume();
  });

  return 0;
}
