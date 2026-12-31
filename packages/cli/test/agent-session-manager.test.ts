import { describe, expect, test } from 'bun:test';
import {
  AgentSessionManager,
  buildContextualAgentPrompt,
  parseProviderStreamLine,
} from '../src/agent-session-manager.ts';
import { startSimBridgeServer, SimBridgeManager } from '../src/sim-bridge.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('Epic 2.1: AgentSessionManager & SimBridge HTTP streaming + inline approval', () => {
  test('parseProviderStreamLine parses Claude Read/Edit/text and Codex JSONL events', () => {
    const claudeRead = parseProviderStreamLine(
      JSON.stringify({
        message: {
          content: [
            { type: 'tool_use', name: 'Read', input: { file_path: 'src/App.tsx', offset: 1, limit: 20 } },
            {
              type: 'tool_use',
              name: 'Edit',
              input: { file_path: 'src/App.tsx', old_string: 'color: red', new_string: 'color: blue' },
            },
            { type: 'text', text: 'Updated header color.' },
          ],
        },
      })
    );
    expect(claudeRead.map((e) => e.kind)).toEqual(['file_read', 'code_diff', 'text']);
    expect(claudeRead[0]!.kind === 'file_read' && claudeRead[0]!.filePath).toBe('src/App.tsx');
    expect(claudeRead[1]!.kind === 'code_diff' && claudeRead[1]!.lines).toEqual([
      { kind: 'del', text: 'color: red' },
      { kind: 'add', text: 'color: blue' },
    ]);

    const codexChange = parseProviderStreamLine(
      JSON.stringify({
        type: 'item.completed',
        item: {
          type: 'file_change',
          changes: [{ path: 'App.swift', diff: '-Text("Old")\n+Text("New")' }],
        },
      })
    );
    expect(codexChange).toHaveLength(1);
    expect(codexChange[0]!.kind).toBe('code_diff');
  });

  test('AgentSessionManager reuses lazy (projectDir x provider) session and gates execution on inline approval over HTTP NDJSON', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'openpeach-agent-sess-'));
    try {
      let approvalSeenId: string | null = null;
      const sessions = new AgentSessionManager({
        runners: {
          claude: async (ctx) => {
            ctx.emit({ kind: 'file_read', filePath: 'src/Home.tsx' });
            const decision = await ctx.requestApproval({
              toolName: 'Edit',
              summary: 'Update padding in src/Home.tsx',
              command: 'edit src/Home.tsx',
            });
            if (decision === 'approved') {
              ctx.emit({
                kind: 'code_diff',
                filePath: 'src/Home.tsx',
                lines: [
                  { kind: 'del', text: 'padding: 8,' },
                  { kind: 'add', text: 'padding: 16,' },
                ],
              });
              ctx.emit({ kind: 'text', text: 'Applied padding update.' });
            } else {
              ctx.emit({ kind: 'text', text: 'Skipped edit after denial.' });
            }
          },
        },
      });

      const simMgr = new SimBridgeManager({ stateDir: tempDir });
      const server = startSimBridgeServer({
        port: 0,
        manager: simMgr,
        agentSessionManager: sessions,
        writeRecord: false,
      });

      try {
        const base = `http://127.0.0.1:${server.port}`;

        // Create session twice -> returns same lazy session ID
        const s1 = (await (
          await fetch(`${base}/agent-sessions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ projectDir: tempDir, provider: 'claude' }),
          })
        ).json()) as { ok: boolean; result: { id: string } };
        const s2 = (await (
          await fetch(`${base}/agent-sessions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ projectDir: tempDir, provider: 'claude' }),
          })
        ).json()) as { ok: boolean; result: { id: string } };
        expect(s1.ok).toBe(true);
        expect(s1.result.id).toBe(s2.result.id);

        // Start NDJSON turn; approve inline as soon as approval_request streams in
        const res = await fetch(`${base}/agent-sessions/${s1.result.id}/turns`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/x-ndjson',
          },
          body: JSON.stringify({
            prompt: 'Increase card padding',
            attachments: [
              {
                id: 'ctx-1',
                nodeId: 'card',
                type: 'View',
                testID: 'hero-card',
                text: null,
                label: null,
                bounds: { x: 16, y: 120, width: 360, height: 140 },
                aria: {},
                props: {},
                ancestorPath: ['View#root', 'View#hero-card'],
                croppedScreenshotDataUrl: null,
                attachedAt: Date.now(),
              },
            ],
          }),
        });
        expect(res.headers.get('content-type')).toContain('application/x-ndjson');

        const received: Array<Record<string, any>> = [];
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.trim()) continue;
            const evt = JSON.parse(line) as Record<string, any>;
            received.push(evt);
            if (evt.kind === 'approval_request' && !approvalSeenId) {
              approvalSeenId = String(evt.approvalId);
              const apprRes = await fetch(
                `${base}/agent-sessions/${s1.result.id}/approvals/${approvalSeenId}`,
                {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ decision: 'approved' }),
                }
              );
              expect(apprRes.status).toBe(200);
            }
          }
        }

        expect(approvalSeenId).not.toBeNull();
        expect(received.map((e) => e.kind)).toEqual([
          'file_read',
          'approval_request',
          'code_diff',
          'text',
        ]);
      } finally {
        server.stop();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('buildContextualAgentPrompt serializes node bounds, path, aria, props, and screenshot indicator', () => {
    const out = buildContextualAgentPrompt('Fix alignment', [
      {
        id: 'ctx-1',
        nodeId: 'btn',
        type: 'Button',
        testID: 'save-btn',
        text: 'Save',
        label: 'Save changes',
        bounds: { x: 10, y: 20, width: 100, height: 44 },
        aria: { role: 'button' },
        props: { disabled: false },
        ancestorPath: ['Screen', 'Button#save-btn'],
        croppedScreenshotDataUrl: 'data:image/png;base64,AAAA',
        attachedAt: 0,
      },
    ]);
    expect(out).toContain('Fix alignment');
    expect(out).toContain('testID=save-btn');
    expect(out).toContain('Screen > Button#save-btn');
    expect(out).toContain('screenshot: attached');
  });
});
