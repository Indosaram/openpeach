/**
 * @openpeach/web — In-Sim Agent Devtool Panel (`Option+I`)
 *
 * Provides the integrated `[ Inspect | Network | Logs | Agent ]` developer panel,
 * Inspect-as-Context node attachment (type, testID, bounds, aria, props, ancestor path,
 * and cropped canvas screenshot), Dock/Popout synchronization, and live streaming
 * transcripts (`Used <tool>`, `Read file`, `Updated code <file>` diff, turn duration,
 * copy button, and inline `Waiting for approval` Approve/Deny cards) backed by either
 * `openpeach agent listen` workers or managed local CLI sessions (`AgentSessionManager`).
 *
 * Pure browser-safe TypeScript, zero external dependencies.
 */

import type { HitTestNodeResult } from './inspector-controller.ts';

export type DevtoolTab = 'inspect' | 'network' | 'logs' | 'agent';
export type DevtoolPlacement = 'docked' | 'popout';
export type AgentConnectionMode = 'managed-session' | 'listen-worker';
export type AgentProviderId = 'claude' | 'codex' | 'gemini' | 'custom';
export type ApprovalDecision = 'approved' | 'denied';

export interface InspectedNodeContext {
  id: string;
  nodeId: string;
  type: string;
  testID: string | null;
  text: string | null;
  label: string | null;
  bounds: { x: number; y: number; width: number; height: number };
  aria: Record<string, unknown>;
  props: Record<string, unknown>;
  ancestorPath: string[];
  croppedScreenshotDataUrl: string | null;
  attachedAt: number;
}

export interface DevtoolNetworkEntry {
  id: string;
  method: string;
  url: string;
  status: number;
  durationMs: number;
  sizeBytes?: number;
  timestamp: number;
  requestHeaders?: Record<string, string>;
  responsePreview?: string;
}

export interface DevtoolLogEntry {
  id: string;
  level: 'log' | 'info' | 'warn' | 'error';
  source: string;
  message: string;
  timestamp: number;
}

export interface CodeDiffLine {
  kind: 'context' | 'add' | 'del';
  text: string;
}

export type AgentTranscriptEvent =
  | {
      id: string;
      kind: 'text';
      text: string;
      timestamp: number;
    }
  | {
      id: string;
      kind: 'tool_use';
      toolName: string;
      summary: string;
      inputPreview?: string;
      timestamp: number;
    }
  | {
      id: string;
      kind: 'file_read';
      filePath: string;
      lineRange?: string;
      timestamp: number;
    }
  | {
      id: string;
      kind: 'code_diff';
      filePath: string;
      lines: CodeDiffLine[];
      timestamp: number;
    }
  | {
      id: string;
      kind: 'approval_request';
      approvalId: string;
      toolName: string;
      summary: string;
      command?: string;
      status: 'pending' | ApprovalDecision;
      decidedAt?: number;
      timestamp: number;
    }
  | {
      id: string;
      kind: 'error';
      message: string;
      timestamp: number;
    };

export interface AgentTranscriptTurn {
  id: string;
  prompt: string;
  mode: AgentConnectionMode;
  provider: AgentProviderId;
  attachments: InspectedNodeContext[];
  events: AgentTranscriptEvent[];
  status: 'streaming' | 'waiting_approval' | 'completed' | 'error';
  startedAt: number;
  completedAt: number | null;
  durationMs: number | null;
  workerMessageId?: string;
}

export interface AgentDevtoolState {
  open: boolean;
  activeTab: DevtoolTab;
  placement: DevtoolPlacement;
  mode: AgentConnectionMode;
  provider: AgentProviderId;
  sessionId: string | null;
  projectDir: string;
  simId: string | null;
  attachedContexts: InspectedNodeContext[];
  networkEntries: DevtoolNetworkEntry[];
  logEntries: DevtoolLogEntry[];
  turns: AgentTranscriptTurn[];
  busy: boolean;
  lastError: string | null;
}

export interface AgentDevtoolTransport {
  sendToListenWorker(input: {
    simId: string | null;
    prompt: string;
    attachments: InspectedNodeContext[];
  }): Promise<{ messageId: string; replyText?: string }>;
  ensureManagedSession(input: {
    projectDir: string;
    provider: AgentProviderId;
    simId: string | null;
  }): Promise<{ sessionId: string }>;
  streamManagedTurn(
    input: {
      sessionId: string;
      prompt: string;
      attachments: InspectedNodeContext[];
    },
    onEvent: (event: AgentTranscriptEvent) => void
  ): Promise<void>;
  resolveApproval(input: {
    sessionId: string;
    approvalId: string;
    decision: ApprovalDecision;
  }): Promise<void>;
}

export type AgentDevtoolListener = (state: AgentDevtoolState) => void;

let contextSeq = 0;
let turnSeq = 0;
let eventSeq = 0;

function cloneState<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value)) as T;
  }
}

export function formatInspectedNodeContext(
  hit: HitTestNodeResult,
  extra: {
    testID?: string | null;
    aria?: Record<string, unknown>;
    props?: Record<string, unknown>;
    croppedScreenshotDataUrl?: string | null;
    nowMs?: number;
  } = {}
): InspectedNodeContext {
  const testID =
    extra.testID !== undefined
      ? extra.testID
      : hit.testID !== undefined
        ? hit.testID
        : hit.id && hit.id !== hit.type
          ? hit.id
          : null;
  const aria: Record<string, unknown> = {
    ...(hit.aria ?? {}),
    ...(extra.aria ?? {}),
  };
  if (hit.label && aria.label === undefined) {
    aria.label = hit.label;
  }
  const props: Record<string, unknown> = {
    ...(hit.props ?? {}),
    ...(extra.props ?? {}),
    style: { ...hit.style },
    padding: { ...hit.padding },
    margin: { ...hit.margin },
  };
  if (hit.text !== null && props.text === undefined) {
    props.text = hit.text;
  }
  return {
    id: `ctx-${++contextSeq}`,
    nodeId: hit.id,
    type: hit.type,
    testID,
    text: hit.text,
    label: hit.label,
    bounds: { ...hit.frame },
    aria,
    props,
    ancestorPath: [...hit.ancestorPath],
    croppedScreenshotDataUrl: extra.croppedScreenshotDataUrl ?? null,
    attachedAt: extra.nowMs ?? Date.now(),
  };
}

export function captureCroppedNodeScreenshot(
  canvas: HTMLCanvasElement | null,
  bounds: { x: number; y: number; width: number; height: number },
  logicalWidth: number,
  logicalHeight: number,
  paddingPx = 12
): string | null {
  if (!canvas || typeof document === 'undefined') return null;
  if (logicalWidth <= 0 || logicalHeight <= 0 || canvas.width <= 0 || canvas.height <= 0) {
    return null;
  }
  try {
    const scaleX = canvas.width / logicalWidth;
    const scaleY = canvas.height / logicalHeight;
    const sx = Math.max(0, Math.floor((bounds.x - paddingPx) * scaleX));
    const sy = Math.max(0, Math.floor((bounds.y - paddingPx) * scaleY));
    const sw = Math.min(
      canvas.width - sx,
      Math.max(16, Math.ceil((bounds.width + paddingPx * 2) * scaleX))
    );
    const sh = Math.min(
      canvas.height - sy,
      Math.max(16, Math.ceil((bounds.height + paddingPx * 2) * scaleY))
    );
    if (sw <= 0 || sh <= 0) return null;
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = sw;
    cropCanvas.height = sh;
    const ctx = cropCanvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
    return cropCanvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

export function createHttpAgentDevtoolTransport(
  options: { baseUrl?: string; fetchImpl?: typeof fetch } = {}
): AgentDevtoolTransport {
  const baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  return {
    async sendToListenWorker({ simId, prompt, attachments }) {
      const targetSim = simId || 'active';
      const primary = attachments[0];
      const res = await fetchFn(`${baseUrl}/sims/${encodeURIComponent(targetSim)}/agent/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          author: 'studio-devtool',
          text: prompt,
          ...(primary
            ? {
                pinned: {
                  x: Math.round(primary.bounds.x + primary.bounds.width / 2),
                  y: Math.round(primary.bounds.y + primary.bounds.height / 2),
                },
                element: {
                  testID: primary.testID ?? undefined,
                  type: primary.type,
                  text: primary.text ?? undefined,
                  rect: primary.bounds,
                },
              }
            : {}),
          evidence: {
            attachments: attachments.map((a) => ({
              nodeId: a.nodeId,
              type: a.type,
              testID: a.testID,
              bounds: a.bounds,
              aria: a.aria,
              props: a.props,
              ancestorPath: a.ancestorPath,
              hasCropScreenshot: Boolean(a.croppedScreenshotDataUrl),
              croppedScreenshotDataUrl: a.croppedScreenshotDataUrl,
            })),
          },
        }),
      });
      if (!res.ok) {
        throw new Error(`Agent worker inbox returned HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        ok?: boolean;
        result?: { id?: string; replies?: Array<{ text?: string }> };
        error?: string;
      };
      if (data.ok === false) {
        throw new Error(data.error || 'Failed to deliver message to agent worker');
      }
      return {
        messageId: data.result?.id ?? `msg-${Date.now()}`,
        replyText: data.result?.replies?.[0]?.text,
      };
    },

    async ensureManagedSession({ projectDir, provider, simId }) {
      const res = await fetchFn(`${baseUrl}/agent-sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectDir, provider, simId }),
      });
      if (!res.ok) {
        throw new Error(`Failed to initialize local agent session (HTTP ${res.status})`);
      }
      const data = (await res.json()) as {
        ok?: boolean;
        result?: { id: string };
        error?: string;
      };
      if (data.ok === false || !data.result?.id) {
        throw new Error(data.error || 'Invalid agent session response');
      }
      return { sessionId: data.result.id };
    },

    async streamManagedTurn({ sessionId, prompt, attachments }, onEvent) {
      const res = await fetchFn(
        `${baseUrl}/agent-sessions/${encodeURIComponent(sessionId)}/turns`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/x-ndjson, application/json',
          },
          body: JSON.stringify({ prompt, attachments }),
        }
      );
      if (!res.ok) {
        throw new Error(`Agent turn failed (HTTP ${res.status})`);
      }
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('application/x-ndjson') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const parsed = JSON.parse(trimmed) as AgentTranscriptEvent;
              if (parsed && typeof parsed.kind === 'string') {
                onEvent(parsed);
              }
            } catch {
              // ignore malformed stream line
            }
          }
        }
        const rem = buffer.trim();
        if (rem) {
          try {
            const parsed = JSON.parse(rem) as AgentTranscriptEvent;
            if (parsed && typeof parsed.kind === 'string') onEvent(parsed);
          } catch {
            // ignore trailing non-JSON line
          }
        }
        return;
      }

      const json = (await res.json()) as {
        ok?: boolean;
        result?: { events?: AgentTranscriptEvent[] };
        error?: string;
      };
      if (json.ok === false) {
        throw new Error(json.error || 'Agent turn failed');
      }
      for (const evt of json.result?.events ?? []) {
        onEvent(evt);
      }
    },

    async resolveApproval({ sessionId, approvalId, decision }) {
      const res = await fetchFn(
        `${baseUrl}/agent-sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalId)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ decision }),
        }
      );
      if (!res.ok) {
        throw new Error(`Approval resolution failed (HTTP ${res.status})`);
      }
    },
  };
}

export class AgentDevtoolController {
  private state: AgentDevtoolState;
  private readonly listeners = new Set<AgentDevtoolListener>();
  private transport: AgentDevtoolTransport;
  private readonly nowFn: () => number;

  constructor(
    options: {
      initial?: Partial<AgentDevtoolState>;
      transport?: AgentDevtoolTransport;
      nowFn?: () => number;
    } = {}
  ) {
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.transport = options.transport ?? createHttpAgentDevtoolTransport();
    this.state = {
      open: options.initial?.open ?? false,
      activeTab: options.initial?.activeTab ?? 'inspect',
      placement: options.initial?.placement ?? 'docked',
      mode: options.initial?.mode ?? 'managed-session',
      provider: options.initial?.provider ?? 'claude',
      sessionId: options.initial?.sessionId ?? null,
      projectDir: options.initial?.projectDir ?? '.',
      simId: options.initial?.simId ?? null,
      attachedContexts: options.initial?.attachedContexts ? cloneState(options.initial.attachedContexts) : [],
      networkEntries: options.initial?.networkEntries ? cloneState(options.initial.networkEntries) : [],
      logEntries: options.initial?.logEntries ? cloneState(options.initial.logEntries) : [],
      turns: options.initial?.turns ? cloneState(options.initial.turns) : [],
      busy: false,
      lastError: null,
    };
  }

  setTransport(transport: AgentDevtoolTransport): void {
    this.transport = transport;
  }

  getState(): AgentDevtoolState {
    return cloneState(this.state);
  }

  subscribe(listener: AgentDevtoolListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getState();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  openPanel(tab?: DevtoolTab): void {
    this.state.open = true;
    if (tab) this.state.activeTab = tab;
    this.emit();
  }

  closePanel(): void {
    this.state.open = false;
    this.emit();
  }

  togglePanel(tab?: DevtoolTab): boolean {
    if (this.state.open && (!tab || this.state.activeTab === tab)) {
      this.state.open = false;
    } else {
      this.state.open = true;
      if (tab) this.state.activeTab = tab;
    }
    this.emit();
    return this.state.open;
  }

  setTab(tab: DevtoolTab): void {
    this.state.activeTab = tab;
    this.state.open = true;
    this.emit();
  }

  setPlacement(placement: DevtoolPlacement): void {
    this.state.placement = placement;
    this.emit();
  }

  setMode(mode: AgentConnectionMode): void {
    this.state.mode = mode;
    this.emit();
  }

  setProvider(provider: AgentProviderId): void {
    if (this.state.provider !== provider) {
      this.state.provider = provider;
      this.state.sessionId = null;
      this.emit();
    }
  }

  setSimContext(ctx: { simId?: string | null; projectDir?: string }): void {
    if (ctx.simId !== undefined) this.state.simId = ctx.simId;
    if (ctx.projectDir !== undefined && ctx.projectDir !== this.state.projectDir) {
      this.state.projectDir = ctx.projectDir;
      this.state.sessionId = null;
    }
    this.emit();
  }

  attachNodeContext(ctx: InspectedNodeContext): InspectedNodeContext {
    // Deduplicate identical nodeId + bounds by refreshing in place
    const idx = this.state.attachedContexts.findIndex(
      (c) =>
        c.nodeId === ctx.nodeId &&
        c.bounds.x === ctx.bounds.x &&
        c.bounds.y === ctx.bounds.y &&
        c.bounds.width === ctx.bounds.width &&
        c.bounds.height === ctx.bounds.height
    );
    const copy = cloneState(ctx);
    if (idx >= 0) {
      this.state.attachedContexts[idx] = copy;
    } else {
      this.state.attachedContexts.push(copy);
    }
    this.emit();
    return cloneState(copy);
  }

  removeNodeContext(contextId: string): void {
    this.state.attachedContexts = this.state.attachedContexts.filter((c) => c.id !== contextId);
    this.emit();
  }

  clearContexts(): void {
    this.state.attachedContexts = [];
    this.emit();
  }

  recordNetwork(entry: Omit<DevtoolNetworkEntry, 'id' | 'timestamp'> & { id?: string; timestamp?: number }): void {
    this.state.networkEntries.push({
      id: entry.id ?? `net-${++eventSeq}`,
      timestamp: entry.timestamp ?? this.nowFn(),
      method: entry.method,
      url: entry.url,
      status: entry.status,
      durationMs: entry.durationMs,
      sizeBytes: entry.sizeBytes,
      requestHeaders: entry.requestHeaders ? { ...entry.requestHeaders } : undefined,
      responsePreview: entry.responsePreview,
    });
    if (this.state.networkEntries.length > 200) {
      this.state.networkEntries.splice(0, this.state.networkEntries.length - 200);
    }
    this.emit();
  }

  clearNetwork(): void {
    this.state.networkEntries = [];
    this.emit();
  }

  recordLog(entry: Omit<DevtoolLogEntry, 'id' | 'timestamp'> & { id?: string; timestamp?: number }): void {
    this.state.logEntries.push({
      id: entry.id ?? `log-${++eventSeq}`,
      timestamp: entry.timestamp ?? this.nowFn(),
      level: entry.level,
      source: entry.source,
      message: entry.message,
    });
    if (this.state.logEntries.length > 400) {
      this.state.logEntries.splice(0, this.state.logEntries.length - 400);
    }
    this.emit();
  }

  clearLogs(): void {
    this.state.logEntries = [];
    this.emit();
  }

  async submitPrompt(rawPrompt: string): Promise<AgentTranscriptTurn> {
    const prompt = rawPrompt.trim();
    if (!prompt) {
      throw new Error('Prompt cannot be empty');
    }

    const startedAt = this.nowFn();
    const attachments = cloneState(this.state.attachedContexts);
    const turn: AgentTranscriptTurn = {
      id: `turn-${++turnSeq}`,
      prompt,
      mode: this.state.mode,
      provider: this.state.provider,
      attachments,
      events: [],
      status: 'streaming',
      startedAt,
      completedAt: null,
      durationMs: null,
    };
    this.state.turns.push(turn);
    this.state.attachedContexts = [];
    this.state.busy = true;
    this.state.lastError = null;
    this.state.activeTab = 'agent';
    this.state.open = true;
    this.emit();

    try {
      if (this.state.mode === 'listen-worker') {
        const res = await this.transport.sendToListenWorker({
          simId: this.state.simId,
          prompt,
          attachments,
        });
        turn.workerMessageId = res.messageId;
        turn.events.push({
          id: `evt-${++eventSeq}`,
          kind: 'tool_use',
          toolName: 'openpeach agent listen',
          summary: `Delivered message ${res.messageId} with ${attachments.length} node attachment(s)`,
          timestamp: this.nowFn(),
        });
        if (res.replyText) {
          turn.events.push({
            id: `evt-${++eventSeq}`,
            kind: 'text',
            text: res.replyText,
            timestamp: this.nowFn(),
          });
        }
      } else {
        if (!this.state.sessionId) {
          const session = await this.transport.ensureManagedSession({
            projectDir: this.state.projectDir,
            provider: this.state.provider,
            simId: this.state.simId,
          });
          this.state.sessionId = session.sessionId;
        }
        await this.transport.streamManagedTurn(
          {
            sessionId: this.state.sessionId,
            prompt,
            attachments,
          },
          (event) => {
            const normalized: AgentTranscriptEvent = {
              ...event,
              id: event.id || `evt-${++eventSeq}`,
              timestamp: event.timestamp || this.nowFn(),
            };
            turn.events.push(normalized);
            if (normalized.kind === 'approval_request' && normalized.status === 'pending') {
              turn.status = 'waiting_approval';
            }
            this.emit();
          }
        );
      }

      const completedAt = this.nowFn();
      turn.completedAt = completedAt;
      turn.durationMs = Math.max(0, completedAt - startedAt);
      if (turn.status !== 'error') {
        const hasPendingApproval = turn.events.some(
          (e) => e.kind === 'approval_request' && e.status === 'pending'
        );
        turn.status = hasPendingApproval ? 'waiting_approval' : 'completed';
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const completedAt = this.nowFn();
      turn.completedAt = completedAt;
      turn.durationMs = Math.max(0, completedAt - startedAt);
      turn.status = 'error';
      turn.events.push({
        id: `evt-${++eventSeq}`,
        kind: 'error',
        message: msg,
        timestamp: completedAt,
      });
      this.state.lastError = msg;
    } finally {
      this.state.busy = false;
      this.emit();
    }

    return cloneState(turn);
  }

  async resolveApproval(
    turnId: string,
    approvalId: string,
    decision: ApprovalDecision
  ): Promise<void> {
    const turn = this.state.turns.find((t) => t.id === turnId);
    if (!turn) throw new Error(`Turn "${turnId}" not found`);
    const evt = turn.events.find(
      (e) => e.kind === 'approval_request' && e.approvalId === approvalId
    );
    if (!evt || evt.kind !== 'approval_request') {
      throw new Error(`Approval "${approvalId}" not found in turn "${turnId}"`);
    }
    if (this.state.sessionId) {
      await this.transport.resolveApproval({
        sessionId: this.state.sessionId,
        approvalId,
        decision,
      });
    }
    evt.status = decision;
    evt.decidedAt = this.nowFn();
    const stillPending = turn.events.some(
      (e) => e.kind === 'approval_request' && e.status === 'pending'
    );
    if (!stillPending && turn.status === 'waiting_approval') {
      turn.status = this.state.busy ? 'streaming' : 'completed';
    }
    this.emit();
  }

  copyTurnMarkdown(turnId: string): string {
    const turn = this.state.turns.find((t) => t.id === turnId);
    if (!turn) return '';
    const lines: string[] = [];
    lines.push(`### Prompt (${turn.provider})`);
    lines.push(turn.prompt);
    if (turn.attachments.length > 0) {
      lines.push('');
      lines.push('**Attached Nodes:**');
      for (const a of turn.attachments) {
        lines.push(
          `- ${a.type}${a.testID ? `#${a.testID}` : ''} (${Math.round(a.bounds.x)},${Math.round(a.bounds.y)} ${Math.round(a.bounds.width)}x${Math.round(a.bounds.height)})`
        );
      }
    }
    lines.push('');
    for (const evt of turn.events) {
      if (evt.kind === 'text') {
        lines.push(evt.text);
      } else if (evt.kind === 'tool_use') {
        lines.push(`- Used \`${evt.toolName}\`: ${evt.summary}`);
      } else if (evt.kind === 'file_read') {
        lines.push(`- Read file \`${evt.filePath}\`${evt.lineRange ? ` (${evt.lineRange})` : ''}`);
      } else if (evt.kind === 'code_diff') {
        lines.push(`- Updated code \`${evt.filePath}\`:`);
        lines.push('```diff');
        for (const l of evt.lines) {
          const prefix = l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' ';
          lines.push(`${prefix}${l.text}`);
        }
        lines.push('```');
      } else if (evt.kind === 'approval_request') {
        lines.push(`- Approval \`${evt.toolName}\` (${evt.status}): ${evt.summary}`);
      } else if (evt.kind === 'error') {
        lines.push(`- Error: ${evt.message}`);
      }
    }
    if (turn.durationMs !== null) {
      lines.push('');
      lines.push(`_Completed in ${(turn.durationMs / 1000).toFixed(2)}s_`);
    }
    return lines.join('\n');
  }
}

function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface MountedAgentDevtoolPanel {
  controller: AgentDevtoolController;
  openPopout(): Window | null;
  dispose(): void;
}

export function mountAgentDevtoolPanel(options: {
  controller: AgentDevtoolController;
  root: HTMLElement;
  doc?: Document;
  onVisibilityChange?: (open: boolean) => void;
  onCopyText?: (text: string) => void;
  openWindow?: (url: string, target: string, features: string) => Window | null;
}): MountedAgentDevtoolPanel {
  const doc = options.doc ?? document;
  const { controller, root } = options;
  let popoutWin: Window | null = null;
  const cleanups: Array<() => void> = [];

  const copyText = (text: string) => {
    if (options.onCopyText) {
      options.onCopyText(text);
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
  };

  const renderTranscriptHtml = (state: AgentDevtoolState): string => {
    if (state.turns.length === 0) {
      return '<div class="devtool-empty">Click any node on the canvas to attach Inspect-as-Context, then ask your local agent to inspect or edit it.</div>';
    }
    return state.turns
      .map((turn) => {
        const ctxBadges = turn.attachments
          .map(
            (a) =>
              `<span class="devtool-ctx-pill" data-ctx-node="${escapeHtml(a.nodeId)}">${escapeHtml(a.type)}${a.testID ? `#${escapeHtml(a.testID)}` : ''}</span>`
          )
          .join('');
        const eventsHtml = turn.events
          .map((evt) => {
            if (evt.kind === 'text') {
              return `<div class="devtool-evt devtool-evt-text">${escapeHtml(evt.text)}</div>`;
            }
            if (evt.kind === 'tool_use') {
              return `<div class="devtool-evt devtool-evt-tool"><strong>Used ${escapeHtml(evt.toolName)}</strong><span>${escapeHtml(evt.summary)}</span></div>`;
            }
            if (evt.kind === 'file_read') {
              return `<div class="devtool-evt devtool-evt-file"><strong>Read file</strong><code>${escapeHtml(evt.filePath)}${evt.lineRange ? `:${escapeHtml(evt.lineRange)}` : ''}</code></div>`;
            }
            if (evt.kind === 'code_diff') {
              const diffLines = evt.lines
                .map((l) => {
                  const safeKind = l.kind === 'add' || l.kind === 'del' ? l.kind : 'context';
                  const sign = safeKind === 'add' ? '+' : safeKind === 'del' ? '-' : ' ';
                  return `<div class="devtool-diff-line devtool-diff-${safeKind}"><span>${sign}</span><code>${escapeHtml(l.text)}</code></div>`;
                })
                .join('');
              return `<div class="devtool-evt devtool-evt-diff"><div class="devtool-diff-hdr"><strong>Updated code</strong><code>${escapeHtml(evt.filePath)}</code></div><div class="devtool-diff-body">${diffLines}</div></div>`;
            }
            if (evt.kind === 'approval_request') {
              const actions =
                evt.status === 'pending'
                  ? `<div class="devtool-approval-actions"><button type="button" class="devtool-btn-approve" data-approve-turn="${escapeHtml(turn.id)}" data-approval-id="${escapeHtml(evt.approvalId)}">Approve</button><button type="button" class="devtool-btn-deny" data-deny-turn="${escapeHtml(turn.id)}" data-approval-id="${escapeHtml(evt.approvalId)}">Deny</button></div>`
                  : `<span class="devtool-approval-status" data-status="${escapeHtml(evt.status)}">${escapeHtml(evt.status)}</span>`;
              return `<div class="devtool-evt devtool-evt-approval" data-approval-status="${escapeHtml(evt.status)}"><div class="devtool-approval-hdr"><strong>Waiting for approval</strong><code>${escapeHtml(evt.toolName)}</code></div><div class="devtool-approval-summary">${escapeHtml(evt.summary)}</div>${evt.command ? `<pre class="devtool-approval-cmd">${escapeHtml(evt.command)}</pre>` : ''}${actions}</div>`;
            }
            return `<div class="devtool-evt devtool-evt-error">${escapeHtml(evt.message)}</div>`;
          })
          .join('');
        const durText =
          turn.durationMs !== null ? `${(turn.durationMs / 1000).toFixed(2)}s` : 'streaming…';
        return `<article class="devtool-turn" data-turn-id="${escapeHtml(turn.id)}" data-status="${escapeHtml(turn.status)}"><div class="devtool-turn-prompt">${ctxBadges ? `<div class="devtool-turn-ctx">${ctxBadges}</div>` : ''}<div>${escapeHtml(turn.prompt)}</div></div><div class="devtool-turn-events">${eventsHtml}</div><div class="devtool-turn-footer"><span>${escapeHtml(turn.provider)} · ${escapeHtml(durText)}</span><button type="button" class="devtool-btn-copy" data-copy-turn="${escapeHtml(turn.id)}">Copy</button></div></article>`;
      })
      .join('');
  };

  const renderPanelContent = (container: HTMLElement, state: AgentDevtoolState) => {
    const netHtml =
      state.networkEntries.length === 0
        ? '<div class="devtool-empty">No network requests captured yet.</div>'
        : state.networkEntries
            .slice()
            .reverse()
            .map(
              (n) =>
                `<div class="devtool-row"><span class="devtool-badge">${escapeHtml(n.method)}</span><span class="devtool-url">${escapeHtml(n.url)}</span><span class="devtool-meta">${n.status} · ${Math.round(n.durationMs)}ms</span></div>`
            )
            .join('');

    const logsHtml =
      state.logEntries.length === 0
        ? '<div class="devtool-empty">No console logs captured yet.</div>'
        : state.logEntries
            .slice()
            .reverse()
            .map(
              (l) =>
                `<div class="devtool-row devtool-log-${escapeHtml(l.level)}"><span class="devtool-badge">${escapeHtml(l.level)}</span><span class="devtool-url">${escapeHtml(l.message)}</span></div>`
            )
            .join('');

    const isSafeCropUrl = (url: string | null | undefined): url is string =>
      typeof url === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/i.test(url);

    const attachedHtml = state.attachedContexts
      .map(
        (ctx) =>
          `<span class="devtool-ctx-chip" data-ctx-id="${escapeHtml(ctx.id)}">${isSafeCropUrl(ctx.croppedScreenshotDataUrl) ? `<img class="devtool-ctx-thumb" src="${escapeHtml(ctx.croppedScreenshotDataUrl)}" alt="Crop"/>` : ''}<span>${escapeHtml(ctx.type)}${ctx.testID ? `#${escapeHtml(ctx.testID)}` : ''}</span><button type="button" class="devtool-ctx-remove" data-remove-ctx="${escapeHtml(ctx.id)}" aria-label="Remove context">&times;</button></span>`
      )
      .join('');

    container.innerHTML = `
      <div class="devtool-tabs" role="tablist" aria-label="Devtools Panels">
        <button type="button" role="tab" class="devtool-tab ${state.activeTab === 'inspect' ? 'active' : ''}" data-devtool-tab="inspect" aria-selected="${state.activeTab === 'inspect'}">Inspect</button>
        <button type="button" role="tab" class="devtool-tab ${state.activeTab === 'network' ? 'active' : ''}" data-devtool-tab="network" aria-selected="${state.activeTab === 'network'}">Network${state.networkEntries.length ? ` (${state.networkEntries.length})` : ''}</button>
        <button type="button" role="tab" class="devtool-tab ${state.activeTab === 'logs' ? 'active' : ''}" data-devtool-tab="logs" aria-selected="${state.activeTab === 'logs'}">Logs${state.logEntries.length ? ` (${state.logEntries.length})` : ''}</button>
        <button type="button" role="tab" class="devtool-tab ${state.activeTab === 'agent' ? 'active' : ''}" data-devtool-tab="agent" aria-selected="${state.activeTab === 'agent'}">Agent</button>
        <button type="button" class="devtool-popout-btn" data-devtool-popout="true" title="Pop out Devtools window">${state.placement === 'popout' ? 'Dock' : 'Popout'}</button>
      </div>
      <div class="devtool-pane" data-pane="network" ${state.activeTab === 'network' ? '' : 'hidden'}>${netHtml}</div>
      <div class="devtool-pane" data-pane="logs" ${state.activeTab === 'logs' ? '' : 'hidden'}>${logsHtml}</div>
      <div class="devtool-pane devtool-pane-agent" data-pane="agent" ${state.activeTab === 'agent' ? '' : 'hidden'}>
        <div class="devtool-agent-bar">
          <select class="devtool-select" data-agent-mode="true" aria-label="Agent Connection Mode">
            <option value="managed-session" ${state.mode === 'managed-session' ? 'selected' : ''}>Local CLI Session</option>
            <option value="listen-worker" ${state.mode === 'listen-worker' ? 'selected' : ''}>agent listen Worker</option>
          </select>
          <select class="devtool-select" data-agent-provider="true" aria-label="Agent Provider" ${state.mode === 'listen-worker' ? 'disabled' : ''}>
            <option value="claude" ${state.provider === 'claude' ? 'selected' : ''}>Claude</option>
            <option value="codex" ${state.provider === 'codex' ? 'selected' : ''}>Codex</option>
            <option value="gemini" ${state.provider === 'gemini' ? 'selected' : ''}>Gemini</option>
            <option value="custom" ${state.provider === 'custom' ? 'selected' : ''}>Custom</option>
          </select>
        </div>
        <div class="devtool-transcript">${renderTranscriptHtml(state)}</div>
        ${attachedHtml ? `<div class="devtool-attached-row">${attachedHtml}</div>` : ''}
        <form class="devtool-composer" data-agent-form="true">
          <input type="text" class="devtool-prompt-input" data-agent-prompt="true" placeholder="Ask agent about selected node or screen…" ${state.busy ? 'disabled' : ''} />
          <button type="submit" class="devtool-send-btn" ${state.busy ? 'disabled' : ''}>${state.busy ? '…' : 'Send'}</button>
        </form>
      </div>
    `;
  };

  const handleContainerClick = (ev: Event) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    const tabBtn = target.closest?.('[data-devtool-tab]') as HTMLElement | null;
    if (tabBtn) {
      const tab = tabBtn.getAttribute('data-devtool-tab') as DevtoolTab | null;
      if (tab) controller.setTab(tab);
      return;
    }

    if (target.closest?.('[data-devtool-popout]')) {
      if (controller.getState().placement === 'popout') {
        if (popoutWin && !popoutWin.closed) popoutWin.close();
        popoutWin = null;
        controller.setPlacement('docked');
      } else {
        openPopout();
      }
      return;
    }

    const removeCtx = target.closest?.('[data-remove-ctx]') as HTMLElement | null;
    if (removeCtx) {
      const id = removeCtx.getAttribute('data-remove-ctx');
      if (id) controller.removeNodeContext(id);
      return;
    }

    const copyBtn = target.closest?.('[data-copy-turn]') as HTMLElement | null;
    if (copyBtn) {
      const turnId = copyBtn.getAttribute('data-copy-turn');
      if (turnId) copyText(controller.copyTurnMarkdown(turnId));
      return;
    }

    const approveBtn = target.closest?.('[data-approve-turn]') as HTMLElement | null;
    if (approveBtn) {
      const turnId = approveBtn.getAttribute('data-approve-turn');
      const approvalId = approveBtn.getAttribute('data-approval-id');
      if (turnId && approvalId) void controller.resolveApproval(turnId, approvalId, 'approved');
      return;
    }

    const denyBtn = target.closest?.('[data-deny-turn]') as HTMLElement | null;
    if (denyBtn) {
      const turnId = denyBtn.getAttribute('data-deny-turn');
      const approvalId = denyBtn.getAttribute('data-approval-id');
      if (turnId && approvalId) void controller.resolveApproval(turnId, approvalId, 'denied');
    }
  };

  const handleContainerChange = (ev: Event) => {
    const target = ev.target as HTMLSelectElement | null;
    if (!target) return;
    if (target.hasAttribute('data-agent-mode')) {
      controller.setMode(target.value as AgentConnectionMode);
    } else if (target.hasAttribute('data-agent-provider')) {
      controller.setProvider(target.value as AgentProviderId);
    }
  };

  const handleContainerSubmit = (ev: Event) => {
    const form = ev.target as HTMLFormElement | null;
    if (!form || !form.hasAttribute('data-agent-form')) return;
    ev.preventDefault();
    const input = form.querySelector('[data-agent-prompt]') as HTMLInputElement | null;
    const text = input?.value?.trim() ?? '';
    if (!text) return;
    if (input) input.value = '';
    void controller.submitPrompt(text);
  };

  const bindHost = (container: HTMLElement) => {
    container.addEventListener('click', handleContainerClick);
    container.addEventListener('change', handleContainerChange);
    container.addEventListener('submit', handleContainerSubmit);
    return () => {
      container.removeEventListener('click', handleContainerClick);
      container.removeEventListener('change', handleContainerChange);
      container.removeEventListener('submit', handleContainerSubmit);
    };
  };

  let popoutUnbind: (() => void) | null = null;
  cleanups.push(() => {
    popoutUnbind?.();
    popoutUnbind = null;
  });
  cleanups.push(bindHost(root));

  const openPopout = (): Window | null => {
    const opener =
      options.openWindow ??
      (typeof window !== 'undefined' && typeof window.open === 'function'
        ? window.open.bind(window)
        : null);
    if (!opener) {
      controller.setPlacement('popout');
      return null;
    }
    const win = opener('', 'openpeach-agent-devtool', 'width=440,height=720');
    if (!win) {
      return null;
    }
    popoutWin = win;
    try {
      win.document.title = 'OpenPeach Agent Devtools';
      let mount = win.document.getElementById('openpeach-popout-root');
      if (!mount) {
        win.document.body.innerHTML = '<div id="openpeach-popout-root"></div>';
        mount = win.document.getElementById('openpeach-popout-root');
      }
      if (mount) {
        popoutUnbind?.();
        popoutUnbind = bindHost(mount);
        renderPanelContent(mount, controller.getState());
      }
      win.addEventListener('beforeunload', () => {
        popoutUnbind?.();
        popoutUnbind = null;
        popoutWin = null;
        controller.setPlacement('docked');
      });
    } catch {
      // ignore cross-origin or minimal mock window
    }
    controller.setPlacement('popout');
    return win;
  };

  const onKeyDown = (ev: Event) => {
    const ke = ev as KeyboardEvent;
    if (ke.altKey && !ke.ctrlKey && !ke.metaKey && (ke.code === 'KeyI' || ke.key?.toLowerCase() === 'i')) {
      ke.preventDefault();
      controller.togglePanel('agent');
    }
  };
  doc.addEventListener('keydown', onKeyDown);
  cleanups.push(() => doc.removeEventListener('keydown', onKeyDown));

  const syncDom = (state: AgentDevtoolState) => {
    renderPanelContent(root, state);
    if (popoutWin && !popoutWin.closed) {
      try {
        const popRoot = popoutWin.document.getElementById('openpeach-popout-root');
        if (popRoot) renderPanelContent(popRoot, state);
      } catch {
        // ignore closed window
      }
    }
    options.onVisibilityChange?.(state.open);
  };

  const unsub = controller.subscribe(syncDom);
  cleanups.push(unsub);
  syncDom(controller.getState());

  return {
    controller,
    openPopout,
    dispose: () => {
      for (const fn of cleanups) fn();
      if (popoutWin && !popoutWin.closed) {
        try {
          popoutWin.close();
        } catch {
          // ignore
        }
      }
      popoutWin = null;
    },
  };
}
