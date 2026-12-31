/**
 * @openpeach/qa — AI PR Demo Recording Runner (`openpeach test pr-demo`)
 *
 * Analyzes a PR's `git diff` to infer changed screens/components, generates and
 * executes a verified deterministic Maestro demo flow, emits step thumbnails &
 * `.oprec` recording metadata, and feeds `formatAiPrDemoMarkdown` in `pr-comment.ts`.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  generateAndVerifyMaestroFlow,
  type AiFlowProvider,
  type AiFlowScreenSnapshot,
  type LlmFlowPlannerFn,
} from './ai-flow-generator.ts';
import type { MaestroTargetDriver } from './maestro-runner.ts';

export interface PrDiffAnalysis {
  changedFiles: string[];
  inferredScreens: string[];
  suggestedGoal: string;
}

export interface PrDemoThumbnail {
  stepIndex: number;
  label: string;
  imageUrl: string;
  href?: string;
}

export interface PrDemoReport {
  title: string;
  goal: string;
  passed: boolean;
  stepCount: number;
  durationMs: number;
  rationale: string;
  changedFiles: string[];
  inferredScreens: string[];
  flowPath: string | null;
  recordingPath: string | null;
  previewUrl?: string;
  thumbnails: PrDemoThumbnail[];
}

export function analyzePrDiffScreens(diffText: string): PrDiffAnalysis {
  const changedFiles: string[] = [];
  const fileRe = /^(?:\+\+\+\s+b\/|diff --git a\/\S+\s+b\/)(.+)$/gm;
  let match: RegExpExecArray | null;
  const seen = new Set<string>();
  while ((match = fileRe.exec(diffText)) !== null) {
    const file = match[1]!.trim();
    if (!file || file === '/dev/null' || seen.has(file)) continue;
    seen.add(file);
    changedFiles.push(file);
  }

  const screens = new Set<string>();
  for (const file of changedFiles) {
    const base = path.basename(file, path.extname(file));
    if (/(View|Screen|Page|Sheet|Modal|Card|Button|Tab|Home|Checkout|Profile|Settings)/i.test(base)) {
      screens.add(base);
    } else if (/^app\/|^src\/screens\/|^Views\//i.test(file)) {
      screens.add(base);
    }
  }

  const inferredScreens = Array.from(screens);
  const suggestedGoal =
    inferredScreens.length > 0
      ? `Demonstrate and verify updated UI behavior on ${inferredScreens.slice(0, 3).join(', ')}`
      : changedFiles.length > 0
        ? `Demonstrate and verify changes across ${changedFiles.slice(0, 2).join(', ')}`
        : 'Demonstrate primary app user flow and capture verified screenshots';

  return {
    changedFiles,
    inferredScreens,
    suggestedGoal,
  };
}

export async function runAiPrDemo(options: {
  diffText: string;
  title?: string;
  provider?: AiFlowProvider;
  model?: string;
  apiKey?: string;
  outDir: string;
  previewUrl?: string;
  thumbnailBaseUrl?: string;
  screen: AiFlowScreenSnapshot;
  driver: MaestroTargetDriver;
  planner?: LlmFlowPlannerFn;
  fetchImpl?: typeof fetch;
}): Promise<PrDemoReport> {
  const analysis = analyzePrDiffScreens(options.diffText);
  const outDir = path.resolve(options.outDir);
  fs.mkdirSync(outDir, { recursive: true });

  const flowOutPath = path.join(outDir, 'pr-demo.yaml');
  const recOutPath = path.join(outDir, 'pr-demo.oprec.json');

  const gen = await generateAndVerifyMaestroFlow({
    goal: analysis.suggestedGoal,
    provider: options.provider ?? 'local',
    model: options.model,
    apiKey: options.apiKey,
    outPath: flowOutPath,
    failureDir: path.join(outDir, 'failures'),
    recordingOutPath: recOutPath,
    screen: options.screen,
    driver: options.driver,
    planner: options.planner,
    fetchImpl: options.fetchImpl,
  });

  const baseThumb = (options.thumbnailBaseUrl ?? options.previewUrl ?? '.').replace(/\/+$/, '');
  const steps = gen.flowResult?.steps ?? [];
  const thumbnails: PrDemoThumbnail[] = steps.slice(0, 6).map((step, idx) => ({
    stepIndex: idx + 1,
    label: `${idx + 1}. ${step.verb}`,
    imageUrl: `${baseThumb}/step-${idx + 1}.png`,
    href: options.previewUrl ? `${options.previewUrl}#step=${idx + 1}` : undefined,
  }));

  const report: PrDemoReport = {
    title: options.title ?? 'OpenPeach AI PR Demo',
    goal: analysis.suggestedGoal,
    passed: gen.passed,
    stepCount: gen.stepCount,
    durationMs: gen.durationMs,
    rationale: gen.rationale,
    changedFiles: analysis.changedFiles,
    inferredScreens: analysis.inferredScreens,
    flowPath: gen.outPath,
    recordingPath: gen.recordingPath,
    previewUrl: options.previewUrl,
    thumbnails,
  };

  fs.writeFileSync(path.join(outDir, 'pr-demo-report.json'), JSON.stringify(report, null, 2));
  return report;
}
