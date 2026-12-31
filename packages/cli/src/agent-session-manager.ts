/**
 * @openpeach/cli — Managed Local CLI Agent Session Manager
 *
 * Manages lazy per-(projectDir × provider) local coding-agent CLI sessions
 * (`claude`, `codex`, `gemini`, or custom command/runner) for the In-Sim Agent Devtool:
 *   - Translates provider JSONL / stdout chunks into structured transcript events
 *     (`text`, `tool_use`, `file_read`, `code_diff`, `approval_request`, `error`).
 *   - Supports real Promise-gated inline approvals (`Waiting for approval` → Approve / Deny).
 *   - Streams events live to NDJSON HTTP responses or in-process listeners.
 */

import path from 'node:path';
import type {
  AgentProviderId,
  AgentTranscriptEvent,
  ApprovalDecision,
  CodeDiffLine,
  InspectedNodeContext,
} from '../../web/src/agent-devtool-panel.ts';

export interface ManagedAgentSession {
  readonly id: string;
  readonly projectDir: string;
  readonly provider: AgentProviderId;
  readonly simId: string | null;
  readonly createdAt: number;
  lastUsedAt: number;
  turnCount: number;
}

export interface ManagedTurnInput {
  sessionId: string;
  prompt: string;
  attachments?: InspectedNodeContext[];
}

export interface ManagedTurnExecution {
  readonly sessionId: string;
  readonly turnId: string;
  readonly events: AgentTranscriptEvent[];
  readonly startedAt: number;
  readonly completedAt: number;
  readonly durationMs: number;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type AgentTranscriptEventInput = DistributiveOmit<AgentTranscriptEvent, 'id' | 'timestamp'> & {
  id?: string;
  timestamp?: number;
};

export interface AgentProviderRunnerContext {
  session: ManagedAgentSession;
  prompt: string;
  formattedPrompt: string;
  attachments: InspectedNodeContext[];
  emit: (event: AgentTranscriptEventInput) => void;
  requestApproval: (input: {
    toolName: string;
    summary: string;
    command?: string;
  }) => Promise<ApprovalDecision>;
}

export type AgentProviderRunner = (ctx: AgentProviderRunnerContext) => Promise<void>;

export interface AgentSessionManagerOptions {
  runners?: Partial<Record<AgentProviderId, AgentProviderRunner>>;
  spawnProcess?: (
    cmd: string[],
    opts: { cwd: string }
  ) => {
    stdout?: ReadableStream<Uint8Array> | null;
    stderr?: ReadableStream<Uint8Array> | null;
    exited: Promise<number>;
  };
  nowFn?: () => number;
}

interface PendingApproval {
  approvalId: string;
  sessionId: string;
  resolve: (decision: ApprovalDecision) => void;
}

let sessionSeq = 0;
let turnSeq = 0;
let evtSeq = 0;
let approvalSeq = 0;

export function buildContextualAgentPrompt(
  prompt: string,
  attachments: readonly InspectedNodeContext[] = []
): string {
  if (attachments.length === 0) return prompt;
  const sections: string[] = [prompt, '', '--- Inspected Simulator Context ---'];
  for (let i = 0; i < attachments.length; i++) {
    const a = attachments[i]!;
    sections.push(
      `[Node ${i + 1}] type=${a.type}${a.testID ? ` testID=${a.testID}` : ''} bounds=(${Math.round(a.bounds.x)},${Math.round(a.bounds.y)} ${Math.round(a.bounds.width)}x${Math.round(a.bounds.height)})`
    );
    if (a.ancestorPath.length > 0) {
      sections.push(`  path: ${a.ancestorPath.join(' > ')}`);
    }
    if (a.text) {
      sections.push(`  text: ${JSON.stringify(a.text)}`);
    }
    if (Object.keys(a.aria).length > 0) {
      sections.push(`  aria: ${JSON.stringify(a.aria)}`);
    }
    if (Object.keys(a.props).length > 0) {
      sections.push(`  props: ${JSON.stringify(a.props)}`);
    }
    if (a.croppedScreenshotDataUrl) {
      sections.push(`  screenshot: attached (${a.croppedScreenshotDataUrl.length} chars data URL)`);
    }
  }
  return sections.join('\n');
}

export function parseUnifiedDiffLines(rawDiff: string): CodeDiffLine[] {
  const lines: CodeDiffLine[] = [];
  for (const line of rawDiff.split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue;
    if (line.startsWith('+')) {
      lines.push({ kind: 'add', text: line.slice(1) });
    } else if (line.startsWith('-')) {
      lines.push({ kind: 'del', text: line.slice(1) });
    } else if (line.startsWith(' ')) {
      lines.push({ kind: 'context', text: line.slice(1) });
    } else if (line.length > 0) {
      lines.push({ kind: 'context', text: line });
    }
  }
  return lines;
}

/**
 * Parses a single JSONL line emitted by `claude --output-format stream-json`,
 * `codex exec --json`, or `gemini --output-format stream-json` into structured
 * Devtool transcript events.
 */
export function parseProviderStreamLine(
  line: string,
  nowMs = Date.now()
): AgentTranscriptEvent[] {
  const trimmed = line.trim();
  if (!trimmed) return [];
  let obj: Record<string, any>;
  try {
    obj = JSON.parse(trimmed) as Record<string, any>;
  } catch {
    return [
      {
        id: `evt-${++evtSeq}`,
        kind: 'text',
        text: trimmed,
        timestamp: nowMs,
      },
    ];
  }

  const out: AgentTranscriptEvent[] = [];

  // Direct OpenPeach event format
  if (
    obj.kind === 'text' ||
    obj.kind === 'tool_use' ||
    obj.kind === 'file_read' ||
    obj.kind === 'code_diff' ||
    obj.kind === 'approval_request' ||
    obj.kind === 'error'
  ) {
    const sanitized =
      obj.kind === 'code_diff' && Array.isArray(obj.lines)
        ? {
            ...obj,
            lines: obj.lines.map((l: any) => ({
              kind: l?.kind === 'add' || l?.kind === 'del' ? l.kind : 'context',
              text: String(l?.text ?? ''),
            })),
          }
        : obj;
    out.push({
      ...(sanitized as AgentTranscriptEvent),
      id: typeof obj.id === 'string' ? obj.id : `evt-${++evtSeq}`,
      timestamp: typeof obj.timestamp === 'number' ? obj.timestamp : nowMs,
    });
    return out;
  }

  // Claude stream-json assistant content blocks
  const contentBlocks = Array.isArray(obj.message?.content)
    ? obj.message.content
    : Array.isArray(obj.content)
      ? obj.content
      : null;
  if (contentBlocks) {
    for (const block of contentBlocks) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        out.push({
          id: `evt-${++evtSeq}`,
          kind: 'text',
          text: block.text,
          timestamp: nowMs,
        });
      } else if (block.type === 'tool_use' && typeof block.name === 'string') {
        const name = block.name;
        const input = (block.input && typeof block.input === 'object' ? block.input : {}) as Record<string, any>;
        if ((name === 'Read' || name === 'read_file') && typeof input.file_path === 'string') {
          out.push({
            id: `evt-${++evtSeq}`,
            kind: 'file_read',
            filePath: input.file_path,
            lineRange:
              input.offset !== undefined && input.limit !== undefined
                ? `L${input.offset}-L${Number(input.offset) + Number(input.limit)}`
                : undefined,
            timestamp: nowMs,
          });
        } else if (
          (name === 'Edit' || name === 'Write' || name === 'edit_file') &&
          typeof (input.file_path ?? input.path) === 'string'
        ) {
          const filePath = String(input.file_path ?? input.path);
          const lines: CodeDiffLine[] = [];
          if (typeof input.old_string === 'string') {
            for (const l of input.old_string.split('\n')) lines.push({ kind: 'del', text: l });
          }
          if (typeof input.new_string === 'string') {
            for (const l of input.new_string.split('\n')) lines.push({ kind: 'add', text: l });
          }
          if (typeof input.diff === 'string' && lines.length === 0) {
            lines.push(...parseUnifiedDiffLines(input.diff));
          }
          out.push({
            id: `evt-${++evtSeq}`,
            kind: 'code_diff',
            filePath,
            lines: lines.length > 0 ? lines : [{ kind: 'add', text: '(updated)' }],
            timestamp: nowMs,
          });
        } else {
          out.push({
            id: `evt-${++evtSeq}`,
            kind: 'tool_use',
            toolName: name,
            summary:
              typeof input.command === 'string'
                ? input.command
                : typeof input.pattern === 'string'
                  ? input.pattern
                  : JSON.stringify(input).slice(0, 120),
            timestamp: nowMs,
          });
        }
      }
    }
    return out;
  }

  // Codex / Gemini simple JSON event formats
  if (obj.type === 'item.completed' && obj.item && typeof obj.item === 'object') {
    const item = obj.item as Record<string, any>;
    if (item.type === 'agent_message' && typeof item.text === 'string') {
      out.push({ id: `evt-${++evtSeq}`, kind: 'text', text: item.text, timestamp: nowMs });
    } else if (item.type === 'command_execution' && typeof item.command === 'string') {
      out.push({
        id: `evt-${++evtSeq}`,
        kind: 'tool_use',
        toolName: 'shell',
        summary: item.command,
        timestamp: nowMs,
      });
    } else if (item.type === 'file_change' && Array.isArray(item.changes)) {
      for (const ch of item.changes) {
        if (ch && typeof ch.path === 'string') {
          out.push({
            id: `evt-${++evtSeq}`,
            kind: 'code_diff',
            filePath: ch.path,
            lines: typeof ch.diff === 'string'
              ? parseUnifiedDiffLines(ch.diff)
              : [{ kind: 'add', text: String(ch.kind ?? 'modified') }],
            timestamp: nowMs,
          });
        }
      }
    }
    return out;
  }

  if (typeof obj.result === 'string' && obj.result.trim()) {
    out.push({ id: `evt-${++evtSeq}`, kind: 'text', text: obj.result, timestamp: nowMs });
    return out;
  }

  if (typeof obj.error === 'string') {
    out.push({ id: `evt-${++evtSeq}`, kind: 'error', message: obj.error, timestamp: nowMs });
    return out;
  }

  return out;
}

export function resolveProviderCliCommand(
  provider: AgentProviderId,
  formattedPrompt: string
): string[] {
  switch (provider) {
    case 'claude':
      return ['claude', '-p', formattedPrompt, '--output-format', 'stream-json', '--verbose'];
    case 'codex':
      return ['codex', 'exec', '--json', '--', formattedPrompt];
    case 'gemini':
      return ['gemini', '-p', formattedPrompt, '--output-format', 'stream-json'];
    case 'custom': {
      const customBin = process.env.OPENPEACH_AGENT_CLI?.trim();
      if (!customBin) {
        throw new Error('OPENPEACH_AGENT_CLI is not configured for custom provider');
      }
      return [customBin, formattedPrompt];
    }
  }
}

export class AgentSessionManager {
  private readonly sessions = new Map<string, ManagedAgentSession>();
  private readonly sessionByKey = new Map<string, string>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly runners: Partial<Record<AgentProviderId, AgentProviderRunner>>;
  private readonly spawnProcess: NonNullable<AgentSessionManagerOptions['spawnProcess']>;
  private readonly nowFn: () => number;

  constructor(options: AgentSessionManagerOptions = {}) {
    this.runners = { ...(options.runners ?? {}) };
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.spawnProcess =
      options.spawnProcess ??
      ((cmd, opts) => {
        const proc = Bun.spawn(cmd, {
          cwd: opts.cwd,
          stdout: 'pipe',
          stderr: 'pipe',
        });
        return {
          stdout: proc.stdout as ReadableStream<Uint8Array> | null,
          stderr: proc.stderr as ReadableStream<Uint8Array> | null,
          exited: proc.exited,
        };
      });
  }

  private makeKey(projectDir: string, provider: AgentProviderId): string {
    return `${path.resolve(projectDir)}::${provider}`;
  }

  getOrCreateSession(input: {
    projectDir: string;
    provider: AgentProviderId;
    simId?: string | null;
  }): ManagedAgentSession {
    const resolvedDir = path.resolve(input.projectDir || '.');
    const key = this.makeKey(resolvedDir, input.provider);
    const existingId = this.sessionByKey.get(key);
    if (existingId) {
      const existing = this.sessions.get(existingId);
      if (existing) {
        existing.lastUsedAt = this.nowFn();
        return { ...existing };
      }
    }

    const now = this.nowFn();
    const session: ManagedAgentSession = {
      id: `agsess-${++sessionSeq}`,
      projectDir: resolvedDir,
      provider: input.provider,
      simId: input.simId ?? null,
      createdAt: now,
      lastUsedAt: now,
      turnCount: 0,
    };
    this.sessions.set(session.id, session);
    this.sessionByKey.set(key, session.id);
    return { ...session };
  }

  listSessions(): ManagedAgentSession[] {
    return Array.from(this.sessions.values()).map((s) => ({ ...s }));
  }

  getSession(sessionId: string): ManagedAgentSession | null {
    const found = this.sessions.get(sessionId);
    return found ? { ...found } : null;
  }

  resolveApproval(sessionId: string, approvalId: string, decision: ApprovalDecision): boolean {
    const key = `${sessionId}:${approvalId}`;
    const pending = this.pendingApprovals.get(key);
    if (!pending) return false;
    this.pendingApprovals.delete(key);
    pending.resolve(decision);
    return true;
  }

  async runTurn(
    input: ManagedTurnInput,
    onEvent?: (event: AgentTranscriptEvent) => void
  ): Promise<ManagedTurnExecution> {
    const session = this.sessions.get(input.sessionId);
    if (!session) {
      throw new Error(`Agent session "${input.sessionId}" not found`);
    }
    const attachments = input.attachments ?? [];
    const formattedPrompt = buildContextualAgentPrompt(input.prompt, attachments);
    const startedAt = this.nowFn();
    const turnId = `agturn-${++turnSeq}`;
    const events: AgentTranscriptEvent[] = [];

    session.lastUsedAt = startedAt;
    session.turnCount += 1;

    const emit: AgentProviderRunnerContext['emit'] = (raw) => {
      const normalized = {
        ...raw,
        id: raw.id ?? `evt-${++evtSeq}`,
        timestamp: raw.timestamp ?? this.nowFn(),
      } as AgentTranscriptEvent;
      events.push(normalized);
      onEvent?.(normalized);
    };

    const requestApproval: AgentProviderRunnerContext['requestApproval'] = async (req) => {
      const approvalId = `appr-${++approvalSeq}`;
      emit({
        kind: 'approval_request',
        approvalId,
        toolName: req.toolName,
        summary: req.summary,
        command: req.command,
        status: 'pending',
      });
      return new Promise<ApprovalDecision>((resolve) => {
        this.pendingApprovals.set(`${session.id}:${approvalId}`, {
          approvalId,
          sessionId: session.id,
          resolve,
        });
      });
    };

    const customRunner = this.runners[session.provider];
    if (customRunner) {
      await customRunner({
        session: { ...session },
        prompt: input.prompt,
        formattedPrompt,
        attachments,
        emit,
        requestApproval,
      });
    } else {
      await this.runCliSubprocess(session, formattedPrompt, emit);
    }

    const completedAt = this.nowFn();
    session.lastUsedAt = completedAt;
    return {
      sessionId: session.id,
      turnId,
      events,
      startedAt,
      completedAt,
      durationMs: Math.max(0, completedAt - startedAt),
    };
  }

  private async runCliSubprocess(
    session: ManagedAgentSession,
    formattedPrompt: string,
    emit: AgentProviderRunnerContext['emit']
  ): Promise<void> {
    const cmd = resolveProviderCliCommand(session.provider, formattedPrompt);
    const proc = this.spawnProcess(cmd, { cwd: session.projectDir });

    const consumeStream = async (
      stream: ReadableStream<Uint8Array> | null | undefined,
      isErr: boolean
    ) => {
      if (!stream) return;
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          if (isErr) {
            emit({ kind: 'error', message: line.trim() });
          } else {
            for (const parsed of parseProviderStreamLine(line, this.nowFn())) {
              emit(parsed);
            }
          }
        }
      }
      const rem = buf.trim();
      if (rem) {
        if (isErr) {
          emit({ kind: 'error', message: rem });
        } else {
          for (const parsed of parseProviderStreamLine(rem, this.nowFn())) {
            emit(parsed);
          }
        }
      }
    };

    const [, , exitCode] = await Promise.all([
      consumeStream(proc.stdout, false),
      consumeStream(proc.stderr, true),
      proc.exited,
    ]);
    if (exitCode !== 0) {
      emit({
        kind: 'error',
        message: `${session.provider} CLI exited with status ${exitCode}`,
      });
    }
  }
}
