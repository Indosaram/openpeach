import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEVICE_PRESETS,
  installSkiaTextMeasurer,
} from '../../core/src/index.ts';
import { createAgentSession, describeScene } from '../../cli/src/commands/agent.ts';
import {
  MaestroRunner,
  createLocalMaestroDriver,
} from '../src/maestro-runner.ts';
import {
  extractYamlFromLlmOutput,
  generateAndVerifyMaestroFlow,
  requestByoLlmFlowPlan,
} from '../src/ai-flow-generator.ts';
import { analyzePrDiffScreens, runAiPrDemo } from '../src/pr-demo-runner.ts';
import {
  OPENPEACH_PR_DEMO_MARKER,
  formatAiPrDemoMarkdown,
} from '../src/pr-comment.ts';
import {
  generateWorkflowYaml,
  parseInitCiArgs,
  validateGeneratedWorkflowYaml,
} from '../../cli/src/commands/init-ci.ts';

function flattenTree(node: Record<string, any> | null | undefined, out: any[] = []) {
  if (!node || typeof node !== 'object') return out;
  const role = typeof node.role === 'string' ? node.role : undefined;
  const testID = typeof node.testID === 'string' ? node.testID : undefined;
  const text = typeof node.text === 'string' ? node.text : undefined;
  const label = typeof node.label === 'string' ? node.label : undefined;
  const interactive = Boolean(node.interactive || role === 'button' || role === 'textbox');
  if (testID || text || label || interactive) {
    out.push({ id: testID, testID, type: role === 'button' ? 'Button' : role, text, label, interactive });
  }
  if (Array.isArray(node.children)) {
    for (const c of node.children) flattenTree(c, out);
  }
  return out;
}

async function makeDriverForCounter() {
  const session = await createAgentSession({
    target: 'demo',
    device: DEVICE_PRESETS['iphone-17-pro'].id,
  });
  const desc = describeScene(session);
  const driver = createLocalMaestroDriver(
    {
      get loop() {
        return session.loop as any;
      },
      get trace() {
        return session.qa.trace;
      },
      tap: (t) => session.qa.tap(t),
      typeText: (id, v) => session.qa.typeText(id, v),
      scroll: (id, dy) => session.qa.scroll(id, dy),
      advanceFrames: (n) => session.qa.advanceFrames(n),
    },
    { platform: 'ios' }
  );
  return {
    driver,
    screen: {
      appId: 'com.openpeach.counter',
      device: 'iphone-17-pro',
      describeText: JSON.stringify(desc, null, 2),
      elements: flattenTree(desc.tree as Record<string, any>),
    },
  };
}

describe('Epic 2.3: AI Maestro Flow Generator & AI PR Demo Recording', () => {
  test('extractYamlFromLlmOutput strips markdown fences and captures rationale comment', () => {
    const parsed = extractYamlFromLlmOutput(
      'Here is the deterministic flow:\n```yaml\n# Rationale: Tap increment button and confirm count updates\nappId: com.openpeach.counter\n---\n- tapOn:\n    id: "btn-increment"\n```\n'
    );
    expect(parsed.yaml).toContain('appId: com.openpeach.counter');
    expect(parsed.yaml).not.toContain('```');
    expect(parsed.rationale).toContain('Tap increment button');
  });

  test('generateAndVerifyMaestroFlow generates via mock BYO LLM, verifies with MaestroRunner, and saved YAML replays deterministically without LLM', async () => {
    await installSkiaTextMeasurer();
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-aiflow-'));
    try {
      const { driver, screen } = await makeDriverForCounter();
      const firstTarget = screen.elements.find((e: any) => e.testID && e.interactive) ?? screen.elements.find((e: any) => e.testID);
      const targetId = firstTarget?.testID ?? 'counter-value';
      const outPath = join(dir, '.maestro', 'counter-increment.yaml');
      const recPath = join(dir, 'artifacts', 'counter.oprec.json');

      const mockFetch = (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: [
                    '```yaml',
                    `# Rationale: Verified visibility and tapped #${targetId}`,
                    'appId: com.openpeach.counter',
                    '---',
                    '- assertVisible:',
                    `    id: "${targetId}"`,
                    '- tapOn:',
                    `    id: "${targetId}"`,
                    '- waitForAnimationToEnd',
                    '```',
                  ].join('\n'),
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )) as unknown as typeof fetch;

      // Verify requestByoLlmFlowPlan talks cleanly to OpenAI-compatible provider
      const plan = await requestByoLlmFlowPlan({
        provider: 'openai',
        apiKey: 'sk-test-fake',
        goal: 'Interact with primary control',
        screen,
        fetchImpl: mockFetch,
      });
      expect(plan.yaml).toContain(targetId);

      // Full generation + verification pipeline
      const res = await generateAndVerifyMaestroFlow({
        goal: 'Interact with primary control',
        provider: 'openai',
        apiKey: 'sk-test-fake',
        outPath,
        recordingOutPath: recPath,
        screen,
        driver,
        fetchImpl: mockFetch,
      });

      expect(res.passed).toBe(true);
      expect(res.outPath).toBe(outPath);
      expect(existsSync(outPath)).toBe(true);
      expect(existsSync(recPath)).toBe(true);
      expect(res.stepCount).toBe(3);

      // Re-run saved YAML with ZERO LLM calls on a brand-new session
      const fresh = await makeDriverForCounter();
      const replay = await new MaestroRunner({
        driver: fresh.driver,
        deterministicWait: true,
      }).runFlowFile(outPath);
      expect(replay.passed).toBe(true);
      expect(replay.steps).toHaveLength(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('generateAndVerifyMaestroFlow preserves partial flow and failure bundle on assertion failure', async () => {
    await installSkiaTextMeasurer();
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-aiflow-fail-'));
    try {
      const { driver, screen } = await makeDriverForCounter();
      const outPath = join(dir, '.maestro', 'broken.yaml');
      const res = await generateAndVerifyMaestroFlow({
        goal: 'Verify nonexistent badge',
        provider: 'local',
        outPath,
        screen,
        driver,
        planner: async () => ({
          yaml: 'appId: com.openpeach.counter\n---\n- assertVisible: "NEVER_EXISTS_TEXT_999"\n',
          rationale: 'Attempted to verify nonexistent badge',
        }),
      });
      expect(res.passed).toBe(false);
      expect(res.outPath).toBeNull();
      expect(existsSync(outPath)).toBe(false);
      expect(res.partialFlowPath && existsSync(res.partialFlowPath)).toBe(true);
      expect(res.failureBundleDir && existsSync(res.failureBundleDir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('analyzePrDiffScreens + runAiPrDemo + formatAiPrDemoMarkdown produce Peach-style sticky PR comment', async () => {
    await installSkiaTextMeasurer();
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-prdemo-'));
    try {
      const sampleDiff = [
        'diff --git a/src/screens/CheckoutScreen.tsx b/src/screens/CheckoutScreen.tsx',
        '+++ b/src/screens/CheckoutScreen.tsx',
        '+<Button testID="pay-now" />',
        'diff --git a/Views/CartSummaryCard.swift b/Views/CartSummaryCard.swift',
        '+++ b/Views/CartSummaryCard.swift',
      ].join('\n');

      const analysis = analyzePrDiffScreens(sampleDiff);
      expect(analysis.changedFiles).toEqual([
        'src/screens/CheckoutScreen.tsx',
        'Views/CartSummaryCard.swift',
      ]);
      expect(analysis.inferredScreens).toContain('CheckoutScreen');
      expect(analysis.inferredScreens).toContain('CartSummaryCard');

      const { driver, screen } = await makeDriverForCounter();
      const report = await runAiPrDemo({
        diffText: sampleDiff,
        provider: 'local',
        outDir: dir,
        previewUrl: 'https://previews.example.com/pr-99',
        screen,
        driver,
      });

      expect(report.passed).toBe(true);
      expect(report.stepCount).toBeGreaterThanOrEqual(2);
      expect(report.thumbnails.length).toBeGreaterThanOrEqual(2);

      const md = formatAiPrDemoMarkdown(report);
      expect(md).toContain(OPENPEACH_PR_DEMO_MARKER);
      expect(md).toContain('CheckoutScreen');
      expect(md).toContain('> Chose deterministic path:');
      expect(md).toContain('<table><tr><td>');
      expect(md).toContain('https://previews.example.com/pr-99');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('openpeach init-ci --ai-pr-demo parses flag and emits valid GitHub Actions workflow', () => {
    const parsed = parseInitCiArgs(['--provider', 'xenoci', '--ai-pr-demo', '--dry-run']);
    expect(parsed.aiPrDemo).toBe(true);

    const yaml = generateWorkflowYaml({
      provider: 'xenoci',
      aiPrDemo: true,
      projectDir: '.',
    });
    expect(yaml).toContain('Generate AI PR demo recording and comment markdown');
    expect(yaml).toContain('bunx @openpeach/cli test pr-demo');
    expect(yaml).toContain('OPENPEACH_LLM_API_KEY: ${{ secrets.OPENPEACH_LLM_API_KEY }}');

    const validation = validateGeneratedWorkflowYaml(yaml, {
      provider: 'xenoci',
      aiPrDemo: true,
    });
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.referencedSecrets).toContain('OPENPEACH_LLM_API_KEY');
  });
});
