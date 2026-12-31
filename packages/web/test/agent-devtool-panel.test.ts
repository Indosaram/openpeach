import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AgentDevtoolController,
  formatInspectedNodeContext,
  type AgentDevtoolTransport,
  type AgentTranscriptEvent,
} from '../src/agent-devtool-panel.ts';
import { hitTestSceneTree } from '../src/inspector-controller.ts';

describe('Epic 2.1: In-Sim Agent Devtool Panel (Option+I)', () => {
  test('hitTestSceneTree extracts testID, aria, props & formatInspectedNodeContext builds Inspect-as-Context', () => {
    const scene = {
      type: 'View',
      testID: 'root',
      modelRect: { x: 0, y: 0, width: 393, height: 852 },
      children: [
        {
          type: 'Button',
          testID: 'checkout-cta',
          text: 'Pay Now',
          accessibilityRole: 'button',
          accessibilityLabel: 'Complete checkout',
          accessibilityState: { disabled: false },
          disabled: false,
          modelRect: { x: 24, y: 600, width: 345, height: 52 },
          style: { backgroundColor: '#007AFF', color: '#FFFFFF', borderRadius: 14 },
        },
      ],
    };

    const hit = hitTestSceneTree(scene, 100, 620);
    expect(hit).not.toBeNull();
    expect(hit!.testID).toBe('checkout-cta');
    expect(hit!.aria?.role).toBe('button');
    expect(hit!.aria?.label).toBe('Complete checkout');
    expect(hit!.props?.disabled).toBe(false);

    const ctx = formatInspectedNodeContext(hit!, {
      croppedScreenshotDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      nowMs: 12345,
    });
    expect(ctx.type).toBe('Button');
    expect(ctx.testID).toBe('checkout-cta');
    expect(ctx.bounds).toEqual({ x: 24, y: 600, width: 345, height: 52 });
    expect(ctx.aria.role).toBe('button');
    expect(ctx.props.text).toBe('Pay Now');
    expect(ctx.ancestorPath).toEqual(['View#root', 'Button#checkout-cta']);
    expect(ctx.croppedScreenshotDataUrl).toStartWith('data:image/png;base64,');
  });

  test('AgentDevtoolController streams tool/file/diff events, resolves inline approvals, and copies Markdown', async () => {
    let now = 1000;
    const approvals: Array<{ sessionId: string; approvalId: string; decision: string }> = [];
    const transport: AgentDevtoolTransport = {
      async sendToListenWorker({ prompt }) {
        return { messageId: 'msg-worker-1', replyText: `Worker ack: ${prompt}` };
      },
      async ensureManagedSession({ provider }) {
        return { sessionId: `sess-${provider}-1` };
      },
      async streamManagedTurn({ prompt }, onEvent) {
        now += 120;
        onEvent({
          id: 'e1',
          kind: 'file_read',
          filePath: 'src/CheckoutButton.tsx',
          lineRange: 'L12-L42',
          timestamp: now,
        });
        now += 200;
        onEvent({
          id: 'e2',
          kind: 'tool_use',
          toolName: 'rg',
          summary: 'checkout-cta',
          timestamp: now,
        });
        now += 350;
        onEvent({
          id: 'e3',
          kind: 'code_diff',
          filePath: 'src/CheckoutButton.tsx',
          lines: [
            { kind: 'del', text: 'borderRadius: 14,' },
            { kind: 'add', text: 'borderRadius: 24,' },
          ],
          timestamp: now,
        });
        now += 150;
        onEvent({
          id: 'e4',
          kind: 'approval_request',
          approvalId: 'appr-1',
          toolName: 'Bash',
          summary: `Run tests for "${prompt}"`,
          command: 'bun test',
          status: 'pending',
          timestamp: now,
        });
      },
      async resolveApproval(input) {
        approvals.push(input);
      },
    };

    const ctrl = new AgentDevtoolController({
      transport,
      nowFn: () => now,
      initial: { projectDir: '/tmp/app', provider: 'claude' },
    });

    ctrl.recordNetwork({ method: 'GET', url: 'https://api.example.com/cart', status: 200, durationMs: 42 });
    ctrl.recordLog({ level: 'warn', source: 'app', message: 'Slow image decode' });

    ctrl.attachNodeContext({
      id: 'ctx-1',
      nodeId: 'checkout-cta',
      type: 'Button',
      testID: 'checkout-cta',
      text: 'Pay Now',
      label: 'Pay Now',
      bounds: { x: 24, y: 600, width: 345, height: 52 },
      aria: { role: 'button' },
      props: {},
      ancestorPath: ['View#root', 'Button#checkout-cta'],
      croppedScreenshotDataUrl: null,
      attachedAt: now,
    });

    const turn = await ctrl.submitPrompt('Make this button pill-shaped');
    expect(turn.status).toBe('waiting_approval');
    expect(turn.durationMs).toBe(820);
    expect(turn.attachments).toHaveLength(1);
    expect(turn.events.map((e: AgentTranscriptEvent) => e.kind)).toEqual([
      'file_read',
      'tool_use',
      'code_diff',
      'approval_request',
    ]);

    // Attached context queue cleared after submit
    expect(ctrl.getState().attachedContexts).toHaveLength(0);

    // Resolve inline approval
    await ctrl.resolveApproval(turn.id, 'appr-1', 'approved');
    expect(approvals).toEqual([
      { sessionId: 'sess-claude-1', approvalId: 'appr-1', decision: 'approved' },
    ]);
    const afterApproval = ctrl.getState().turns[0]!;
    expect(afterApproval.status).toBe('completed');

    const md = ctrl.copyTurnMarkdown(turn.id);
    expect(md).toContain('Updated code `src/CheckoutButton.tsx`');
    expect(md).toContain('+borderRadius: 24,');
    expect(md).toContain('Approval `Bash` (approved)');

    // Switch to listen-worker mode and verify worker delivery
    ctrl.setMode('listen-worker');
    const workerTurn = await ctrl.submitPrompt('Ping active worker');
    expect(workerTurn.workerMessageId).toBe('msg-worker-1');
    expect(workerTurn.events.some((e) => e.kind === 'text' && e.text.includes('Worker ack'))).toBe(true);
  });

  test('index.html mounts Agent Devtool root and attaches Inspect-as-Context on canvas click', () => {
    const html = readFileSync(join(import.meta.dir, '../public/index.html'), 'utf8');
    expect(html).toContain('id="agent-devtool-root"');
    expect(html).toContain('mountAgentDevtoolPanel');
    expect(html).toContain('formatInspectedNodeContext');
    expect(html).toContain('captureCroppedNodeScreenshot');
  });
});
