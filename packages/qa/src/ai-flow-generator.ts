/**
 * @openpeach/qa — AI Maestro Flow Generator (`openpeach test generate`)
 *
 * Uses BYO LLM providers (`openai`, `anthropic`, `gemini`, `ollama`, `custom`)
 * or a deterministic local planner (`local`) to turn a natural-language goal
 * plus the current screen's accessibility tree (`describe`) and screenshot into
 * a deterministic Maestro YAML flow, executes it immediately via `MaestroRunner`,
 * saves verified flows on success, and preserves partial flows + failure bundles
 * on failure.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  MaestroRunner,
  validateMaestroFlow,
  type MaestroFlowResult,
  type MaestroTargetDriver,
} from './maestro-runner.ts';

export type AiFlowProvider = 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'custom' | 'local';

export interface AiFlowScreenSnapshot {
  appId: string;
  device?: string;
  describeText: string;
  elements: Array<{
    id?: string;
    testID?: string;
    type?: string;
    text?: string;
    label?: string;
    interactive?: boolean;
  }>;
  screenshotBase64?: string | null;
}

export interface LlmFlowPlanResponse {
  yaml: string;
  rationale: string;
}

export interface AiFlowAttemptDiagnostics {
  attempt: number;
  yaml: string;
  validationErrors: string[];
  error?: string;
  failedStep?: {
    index: number;
    verb: string;
    args?: unknown;
    error?: string;
  };
  currentScreen?: AiFlowScreenSnapshot;
}

export type LlmFlowPlannerFn = (input: {
  provider: AiFlowProvider;
  model?: string;
  goal: string;
  screen: AiFlowScreenSnapshot;
  attempt?: number;
  previousAttempt?: AiFlowAttemptDiagnostics;
}) => Promise<LlmFlowPlanResponse>;

export interface GenerateAndVerifyFlowOptions {
  goal: string;
  provider?: AiFlowProvider;
  model?: string;
  apiKey?: string;
  endpoint?: string;
  outPath: string;
  failureDir?: string;
  recordingOutPath?: string;
  screen: AiFlowScreenSnapshot;
  driver: MaestroTargetDriver;
  planner?: LlmFlowPlannerFn;
  /** Maximum explore-verify-repair iterations (default 3). */
  maxAttempts?: number;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
}

export interface AiFlowAttemptRecord {
  attempt: number;
  passed: boolean;
  validationErrors: string[];
  error?: string;
  stepCount: number;
}

export interface GenerateAndVerifyFlowResult {
  passed: boolean;
  provider: AiFlowProvider;
  goal: string;
  rationale: string;
  yaml: string;
  outPath: string | null;
  partialFlowPath: string | null;
  failureBundleDir: string | null;
  recordingPath: string | null;
  validationErrors: string[];
  flowResult: MaestroFlowResult | null;
  stepCount: number;
  durationMs: number;
  attempts: number;
  attemptHistory: AiFlowAttemptRecord[];
}

export function slugifyGoal(goal: string): string {
  const slug = goal
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'generated-flow';
}

export function extractYamlFromLlmOutput(raw: string): { yaml: string; rationale: string } {
  const trimmed = raw.trim();
  const rationaleLines: string[] = [];
  const fenceMatch = /```(?:ya?ml)?\s*\r?\n([\s\S]*?)```/i.exec(trimmed);
  let yamlBody = trimmed;
  if (fenceMatch) {
    yamlBody = fenceMatch[1]!.trim();
    const before = trimmed.slice(0, fenceMatch.index).trim();
    if (before) rationaleLines.push(before);
  }
  const commentMatch = /^#\s*Rationale:\s*(.+)$/im.exec(yamlBody);
  if (commentMatch) {
    rationaleLines.push(commentMatch[1]!.trim());
  }
  return {
    yaml: yamlBody.endsWith('\n') ? yamlBody : `${yamlBody}\n`,
    rationale:
      rationaleLines.join(' ').trim() ||
      'Generated deterministic Maestro steps from current screen accessibility tree.',
  };
}

/**
 * Deterministic zero-LLM planner used when `--provider local` is selected or when
 * building reproducible flows from screen structure without an external API key.
 */
export function buildDeterministicLocalFlowPlan(
  goal: string,
  screen: AiFlowScreenSnapshot,
  previousAttempt?: AiFlowAttemptDiagnostics
): LlmFlowPlanResponse {
  const effectiveScreen = previousAttempt?.currentScreen ?? screen;
  const lowerGoal = goal.toLowerCase();
  const lines: string[] = [`appId: ${effectiveScreen.appId || 'com.openpeach.app'}`, '---'];
  const reasons: string[] = [];

  // If repairing a failed attempt, prefer elements confirmed present on the live screen
  const interactives = effectiveScreen.elements.filter(
    (e) =>
      e.interactive ||
      e.type === 'Button' ||
      e.type === 'Pressable' ||
      e.type === 'TouchableOpacity' ||
      e.type === 'TextInput'
  );

  const failedErrorText = (previousAttempt?.error ?? '').toLowerCase();
  const scored = interactives
    .map((el) => {
      const hay = `${el.testID ?? ''} ${el.id ?? ''} ${el.text ?? ''} ${el.label ?? ''}`.toLowerCase();
      let score = 0;
      for (const word of lowerGoal.split(/\W+/).filter((w) => w.length >= 2)) {
        if (hay.includes(word)) score += 3;
      }
      if (el.testID || el.id) score += 1;
      // Demote selector that failed on previous attempt
      if (previousAttempt && el.testID && failedErrorText.includes(el.testID.toLowerCase())) {
        score -= 5;
      }
      return { el, score };
    })
    .sort((a, b) => b.score - a.score);

  const visibleTarget = effectiveScreen.elements.find((e) => e.testID || e.text);
  if (visibleTarget?.testID) {
    lines.push('- assertVisible:');
    lines.push(`    id: ${JSON.stringify(visibleTarget.testID)}`);
    reasons.push(`verified initial visibility of #${visibleTarget.testID}`);
  } else if (visibleTarget?.text) {
    lines.push(`- assertVisible: ${JSON.stringify(visibleTarget.text)}`);
    reasons.push(`verified initial text "${visibleTarget.text}"`);
  }

  const chosen = scored[0]?.el;
  // On final repair fallback if previous tap failed, keep safe visibility + screenshot flow
  const skipRiskyAction = Boolean(previousAttempt && previousAttempt.attempt >= 2);
  if (chosen && !skipRiskyAction) {
    if (chosen.type === 'TextInput') {
      if (chosen.testID) {
        lines.push('- tapOn:');
        lines.push(`    id: ${JSON.stringify(chosen.testID)}`);
      }
      lines.push('- inputText: "OpenPeach Demo"');
      reasons.push(`entered text into ${chosen.testID ?? chosen.type}`);
    } else if (chosen.testID) {
      lines.push('- tapOn:');
      lines.push(`    id: ${JSON.stringify(chosen.testID)}`);
      reasons.push(`tapped #${chosen.testID} matching goal "${goal}"`);
    } else if (chosen.text) {
      lines.push(`- tapOn: ${JSON.stringify(chosen.text)}`);
      reasons.push(`tapped "${chosen.text}" matching goal "${goal}"`);
    }
  }

  lines.push('- waitForAnimationToEnd');
  lines.push('- takeScreenshot: "after-action"');

  return {
    yaml: `${lines.join('\n')}\n`,
    rationale:
      reasons.length > 0
        ? `Chose deterministic path: ${reasons.join('; ')}.`
        : `Captured verified baseline flow for goal "${goal}".`,
  };
}

export async function requestByoLlmFlowPlan(options: {
  provider: AiFlowProvider;
  model?: string;
  apiKey?: string;
  endpoint?: string;
  goal: string;
  screen: AiFlowScreenSnapshot;
  previousAttempt?: AiFlowAttemptDiagnostics;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
}): Promise<LlmFlowPlanResponse> {
  if (options.provider === 'local') {
    return buildDeterministicLocalFlowPlan(options.goal, options.screen, options.previousAttempt);
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const env = options.env ?? process.env;
  const systemPrompt = [
    'You generate strictly deterministic Maestro YAML mobile UI test flows.',
    'Use only standard Maestro verbs (launchApp, tapOn, inputText, assertVisible, assertNotVisible, scroll, swipe, waitForAnimationToEnd, takeScreenshot).',
    'Prefer element `id:` (testID) over raw coordinates.',
    'Include a single comment line `# Rationale: <why this path verifies the goal>` followed by valid Maestro YAML inside a ```yaml block.',
  ].join(' ');

  const effectiveScreen = options.previousAttempt?.currentScreen ?? options.screen;
  const repairLines = options.previousAttempt
    ? [
        '',
        `Previous attempt #${options.previousAttempt.attempt} failed and needs repair:`,
        ...(options.previousAttempt.validationErrors.length > 0
          ? [`Validation errors: ${options.previousAttempt.validationErrors.join('; ')}`]
          : []),
        ...(options.previousAttempt.error ? [`Runtime error: ${options.previousAttempt.error}`] : []),
        ...(options.previousAttempt.failedStep
          ? [
              `Failed step #${options.previousAttempt.failedStep.index} (${options.previousAttempt.failedStep.verb}): ${options.previousAttempt.failedStep.error ?? ''}`,
            ]
          : []),
        'Previous YAML:',
        options.previousAttempt.yaml,
        'Fix the failing step(s) using only elements present on the live screen below.',
      ]
    : [];

  const userPrompt = [
    `Goal: ${options.goal}`,
    `App ID: ${effectiveScreen.appId}`,
    `Device: ${effectiveScreen.device ?? 'iphone-17-pro'}`,
    ...repairLines,
    '',
    'Current screen accessibility tree:',
    effectiveScreen.describeText,
  ].join('\n');

  if (options.provider === 'openai' || options.provider === 'custom') {
    const apiKey = options.apiKey ?? env.OPENAI_API_KEY ?? env.OPENPEACH_LLM_API_KEY;
    if (!apiKey && options.provider === 'openai') {
      throw new Error('OPENAI_API_KEY (or OPENPEACH_LLM_API_KEY) is required for --provider openai');
    }
    const url =
      options.endpoint ??
      env.OPENPEACH_LLM_ENDPOINT ??
      'https://api.openai.com/v1/chat/completions';
    const userContent: unknown = options.screen.screenshotBase64
      ? [
          { type: 'text', text: userPrompt },
          {
            type: 'image_url',
            image_url: { url: `data:image/png;base64,${options.screen.screenshotBase64}` },
          },
        ]
      : userPrompt;
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: options.model ?? env.OPENPEACH_LLM_MODEL ?? 'gpt-4.1-mini',
        temperature: 0,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent },
        ],
      }),
    });
    if (!res.ok) throw new Error(`LLM provider (${options.provider}) returned HTTP ${res.status}`);
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content ?? '';
    return extractYamlFromLlmOutput(content);
  }

  if (options.provider === 'anthropic') {
    const apiKey = options.apiKey ?? env.ANTHROPIC_API_KEY ?? env.OPENPEACH_LLM_API_KEY;
    if (!apiKey) {
      throw new Error('ANTHROPIC_API_KEY (or OPENPEACH_LLM_API_KEY) is required for --provider anthropic');
    }
    const url = options.endpoint ?? 'https://api.anthropic.com/v1/messages';
    const contentBlocks: unknown[] = [{ type: 'text', text: userPrompt }];
    if (options.screen.screenshotBase64) {
      contentBlocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/png',
          data: options.screen.screenshotBase64,
        },
      });
    }
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: options.model ?? env.OPENPEACH_LLM_MODEL ?? 'claude-sonnet-4-20250514',
        max_tokens: 1536,
        temperature: 0,
        system: systemPrompt,
        messages: [{ role: 'user', content: contentBlocks }],
      }),
    });
    if (!res.ok) throw new Error(`Anthropic API returned HTTP ${res.status}`);
    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = (data.content ?? [])
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text!)
      .join('\n');
    return extractYamlFromLlmOutput(text);
  }

  if (options.provider === 'gemini') {
    const apiKey = options.apiKey ?? env.GEMINI_API_KEY ?? env.OPENPEACH_LLM_API_KEY;
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY (or OPENPEACH_LLM_API_KEY) is required for --provider gemini');
    }
    const model = options.model ?? env.OPENPEACH_LLM_MODEL ?? 'gemini-2.5-flash';
    const url =
      options.endpoint ??
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const parts: unknown[] = [{ text: `${systemPrompt}\n\n${userPrompt}` }];
    if (options.screen.screenshotBase64) {
      parts.push({
        inline_data: { mime_type: 'image/png', data: options.screen.screenshotBase64 },
      });
    }
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0 },
      }),
    });
    if (!res.ok) throw new Error(`Gemini API returned HTTP ${res.status}`);
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = (data.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text ?? '')
      .join('\n');
    return extractYamlFromLlmOutput(text);
  }

  // Ollama local server
  let url = options.endpoint;
  if (!url) {
    const rawOllama = env.OLLAMA_HOST?.trim();
    if (rawOllama) {
      const withScheme = /^https?:\/\//i.test(rawOllama) ? rawOllama : `http://${rawOllama}`;
      const parsed = new URL(withScheme);
      if (parsed.pathname === '' || parsed.pathname === '/') {
        parsed.pathname = '/api/generate';
      }
      url = parsed.toString();
    } else {
      url = 'http://127.0.0.1:11434/api/generate';
    }
  }
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: options.model ?? env.OPENPEACH_LLM_MODEL ?? 'qwen2.5-coder:7b',
      prompt: `${systemPrompt}\n\n${userPrompt}`,
      stream: false,
      ...(options.screen.screenshotBase64 ? { images: [options.screen.screenshotBase64] } : {}),
    }),
  });
  if (!res.ok) throw new Error(`Ollama API returned HTTP ${res.status}`);
  const data = (await res.json()) as { response?: string };
  return extractYamlFromLlmOutput(data.response ?? '');
}

function snapshotElementsFromA11y(
  node: Record<string, any> | null | undefined,
  out: AiFlowScreenSnapshot['elements'] = []
): AiFlowScreenSnapshot['elements'] {
  if (!node || typeof node !== 'object') return out;
  const role = typeof node.role === 'string' ? node.role : typeof node.type === 'string' ? node.type : undefined;
  const testID = typeof node.testID === 'string' ? node.testID : undefined;
  const text = typeof node.text === 'string' ? node.text : undefined;
  const label = typeof node.label === 'string' ? node.label : undefined;
  const interactive = Boolean(node.interactive || role === 'button' || role === 'textbox' || role === 'switch');
  if (testID || text || label || interactive) {
    out.push({
      id: testID,
      testID,
      type: role === 'button' ? 'Button' : role === 'textbox' ? 'TextInput' : role,
      text,
      label,
      interactive,
    });
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) snapshotElementsFromA11y(child, out);
  }
  return out;
}

export async function generateAndVerifyMaestroFlow(
  options: GenerateAndVerifyFlowOptions
): Promise<GenerateAndVerifyFlowResult> {
  const provider: AiFlowProvider = options.provider ?? 'local';
  const maxAttempts = Math.max(
    1,
    Math.min(5, Math.floor(options.maxAttempts ?? 3))
  );
  const startedAt = Date.now();
  const failureDir = path.resolve(
    options.failureDir ?? path.join(path.dirname(options.outPath), '.openpeach-gen-failures')
  );
  fs.mkdirSync(failureDir, { recursive: true });
  const candidatePath = path.join(failureDir, `${slugifyGoal(options.goal)}.candidate.yaml`);

  const attemptHistory: AiFlowAttemptRecord[] = [];
  let previousAttempt: AiFlowAttemptDiagnostics | undefined;
  let lastPlan: LlmFlowPlanResponse = { yaml: '', rationale: '' };
  let lastValidationErrors: string[] = [];
  let lastFlowResult: MaestroFlowResult | null = null;
  let lastStepCount = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1) {
      await options.driver.launchApp({ appId: options.screen.appId, clearState: true }).catch(() => {});
    }

    const plan = options.planner
      ? await options.planner({
          provider,
          model: options.model,
          goal: options.goal,
          screen: previousAttempt?.currentScreen ?? options.screen,
          attempt,
          previousAttempt,
        })
      : await requestByoLlmFlowPlan({
          provider,
          model: options.model,
          apiKey: options.apiKey,
          endpoint: options.endpoint,
          goal: options.goal,
          screen: previousAttempt?.currentScreen ?? options.screen,
          previousAttempt,
          fetchImpl: options.fetchImpl,
          env: options.env,
        });

    lastPlan = plan;
    fs.writeFileSync(candidatePath, plan.yaml);

    const validation = validateMaestroFlow(candidatePath);
    if (!validation.valid) {
      lastValidationErrors = validation.errors;
      lastFlowResult = null;
      lastStepCount = validation.commandCount;
      attemptHistory.push({
        attempt,
        passed: false,
        validationErrors: validation.errors,
        stepCount: validation.commandCount,
      });

      if (attempt < maxAttempts) {
        previousAttempt = {
          attempt,
          yaml: plan.yaml,
          validationErrors: validation.errors,
          currentScreen: options.screen,
        };
        continue;
      }

      const partialPath = path.join(failureDir, `${slugifyGoal(options.goal)}.partial.yaml`);
      fs.writeFileSync(partialPath, plan.yaml);
      fs.writeFileSync(
        path.join(failureDir, 'validation-errors.json'),
        JSON.stringify({ goal: options.goal, attempts: attemptHistory, errors: validation.errors }, null, 2)
      );
      return {
        passed: false,
        provider,
        goal: options.goal,
        rationale: plan.rationale,
        yaml: plan.yaml,
        outPath: null,
        partialFlowPath: partialPath,
        failureBundleDir: failureDir,
        recordingPath: null,
        validationErrors: validation.errors,
        flowResult: null,
        stepCount: validation.commandCount,
        durationMs: Date.now() - startedAt,
        attempts: attempt,
        attemptHistory,
      };
    }

    // Run verified candidate flow through real MaestroRunner
    const runner = new MaestroRunner({
      driver: options.driver,
      failureOutDir: failureDir,
      deterministicWait: true,
      writeFailureBundleOnError: attempt === maxAttempts,
    });
    const flowResult = await runner.runFlowFile(candidatePath);
    lastValidationErrors = [];
    lastFlowResult = flowResult;
    lastStepCount = flowResult.steps.length;

    attemptHistory.push({
      attempt,
      passed: flowResult.passed,
      validationErrors: [],
      ...(flowResult.error ? { error: flowResult.error } : {}),
      stepCount: flowResult.steps.length,
    });

    if (flowResult.passed) {
      const durationMs = Date.now() - startedAt;
      const resolvedOut = path.resolve(options.outPath);
      fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
      fs.writeFileSync(resolvedOut, plan.yaml);

      let recordingPath: string | null = null;
      if (options.recordingOutPath) {
        recordingPath = path.resolve(options.recordingOutPath);
        fs.mkdirSync(path.dirname(recordingPath), { recursive: true });
        fs.writeFileSync(
          recordingPath,
          JSON.stringify(
            {
              format: 'openpeach-oprec/v1',
              goal: options.goal,
              rationale: plan.rationale,
              flowPath: resolvedOut,
              stepCount: flowResult.steps.length,
              attempts: attempt,
              durationMs,
              steps: flowResult.steps.map((s) => ({
                verb: s.verb,
                passed: s.status === 'passed',
                durationMs: s.durationMs,
              })),
            },
            null,
            2
          )
        );
      }

      try {
        fs.unlinkSync(candidatePath);
      } catch {
        // ignore cleanup errors
      }

      return {
        passed: true,
        provider,
        goal: options.goal,
        rationale: plan.rationale,
        yaml: plan.yaml,
        outPath: resolvedOut,
        partialFlowPath: null,
        failureBundleDir: null,
        recordingPath,
        validationErrors: [],
        flowResult,
        stepCount: flowResult.steps.length,
        durationMs,
        attempts: attempt,
        attemptHistory,
      };
    }

    // Build live screen diagnostics for next repair iteration
    if (attempt < maxAttempts) {
      const liveA11y = await options.driver.getAccessibilityTree().catch(() => null);
      const liveElements = liveA11y ? snapshotElementsFromA11y(liveA11y as Record<string, any>) : [];
      const currentScreen: AiFlowScreenSnapshot =
        liveElements.length > 0
          ? {
              appId: options.screen.appId,
              device: options.screen.device,
              describeText: JSON.stringify(liveA11y, null, 2),
              elements: liveElements,
            }
          : options.screen;
      const failedStep = flowResult.steps.find((s) => s.status === 'failed');
      previousAttempt = {
        attempt,
        yaml: plan.yaml,
        validationErrors: [],
        error: flowResult.error,
        ...(failedStep
          ? {
              failedStep: {
                index: failedStep.index,
                verb: failedStep.verb,
                args: failedStep.args,
                error: failedStep.error,
              },
            }
          : {}),
        currentScreen,
      };
    }
  }

  const durationMs = Date.now() - startedAt;
  const partialPath = path.join(failureDir, `${slugifyGoal(options.goal)}.partial.yaml`);
  fs.writeFileSync(partialPath, lastPlan.yaml);
  return {
    passed: false,
    provider,
    goal: options.goal,
    rationale: lastPlan.rationale,
    yaml: lastPlan.yaml,
    outPath: null,
    partialFlowPath: partialPath,
    failureBundleDir: lastFlowResult?.failureBundle?.dir ?? failureDir,
    recordingPath: null,
    validationErrors: lastValidationErrors,
    flowResult: lastFlowResult,
    stepCount: lastStepCount,
    durationMs,
    attempts: attemptHistory.length,
    attemptHistory,
  };
}
