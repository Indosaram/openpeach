/**
 * @openpeach/cli — Guided 2-Stage Onboarding & Readiness (`openpeach setup`)
 *
 * Stage 1 (Local Readiness):
 *   - Toolchain & runtime checks (`doctor`)
 *   - Bundled agent skills check / optional install
 *   - Workspace project discovery (`project-report`)
 *   - Deterministic simulator smoke check (FrameLoop boot + scene hash)
 *
 * Stage 2 (Team & Agent Automation):
 *   - 2-tier CI workflow recommendation (`.github/workflows/openpeach.yml`)
 *   - `AGENTS.md` snippet recommendation for AI coding agents
 *
 * Idempotent and strictly read-only in `--dry-run` or `--ci` modes.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runDoctorChecks } from './doctor.ts';
import { scanProjectReport, type DiscoveredProject } from './project-report.ts';
import {
  BUNDLED_SKILL_NAMES,
  installSkills,
  resolveSkillTargetDirs,
} from './skill.ts';
import { SimBridgeManager } from '../sim-bridge.ts';

export type SetupStepStatus = 'ready' | 'applied' | 'action-recommended' | 'failed';

export interface SetupChecklistItem {
  stage: 1 | 2;
  id: string;
  label: string;
  status: SetupStepStatus;
  detail: string;
  command?: string;
}

export interface SetupReport {
  ok: boolean;
  appDir: string;
  mode: {
    yes: boolean;
    dryRun: boolean;
    ci: boolean;
  };
  stage1Ready: boolean;
  stage2Ready: boolean;
  detectedProjects: Array<{ name: string; kind: string; relativePath: string }>;
  steps: SetupChecklistItem[];
  agentsMdSnippet: string;
  ciWorkflowCommand: string;
}

export interface SetupOptions {
  appDir?: string;
  yes?: boolean;
  dryRun?: boolean;
  ci?: boolean;
  homeDir?: string;
  stateDir?: string;
  probeToolchains?: boolean;
}

export const AGENTS_MD_SNIPPET = `## OpenPeach Mobile Simulator

Use OpenPeach to inspect, interact with, and assert against mobile apps deterministically:

\`\`\`bash
openpeach list
openpeach describe --compact
openpeach find --interactive-targets
openpeach do tap <testID> --then wait idle
openpeach what-happened --flow --redact
openpeach assert find "Expected Text" --exists
\`\`\`

Install bundled skills for Claude Code / Codex:
\`\`\`bash
openpeach skill install all
\`\`\`
`;

function checkBundledSkillsInstalled(homeDir: string): {
  installedCount: number;
  totalExpected: number;
} {
  const dirs = resolveSkillTargetDirs({ agent: 'all', homeDir });
  let installedCount = 0;
  for (const dir of dirs) {
    for (const skill of BUNDLED_SKILL_NAMES) {
      if (fs.existsSync(path.join(dir, skill, 'SKILL.md'))) {
        installedCount += 1;
      }
    }
  }
  return {
    installedCount,
    totalExpected: dirs.length * BUNDLED_SKILL_NAMES.length,
  };
}

export async function runSetupWorkflow(options: SetupOptions = {}): Promise<SetupReport> {
  const appDir = path.resolve(options.appDir ?? process.cwd());
  const yes = Boolean(options.yes);
  const ci = Boolean(options.ci);
  const dryRun = Boolean(options.dryRun) || ci;
  const homeDir = options.homeDir ?? os.homedir();
  const canMutate = yes && !dryRun && !ci;

  const steps: SetupChecklistItem[] = [];

  // --------------------------------------------------------------------------
  // Stage 1: Toolchain, Skills, Project Detection, Simulator Smoke Check
  // --------------------------------------------------------------------------

  // 1a. Toolchain / Doctor
  const doctor = runDoctorChecks();
  steps.push({
    stage: 1,
    id: 'toolchain',
    label: 'Toolchain & Runtime Readiness',
    status: doctor.ok ? 'ready' : 'failed',
    detail: `${doctor.summary.pass} passed, ${doctor.summary.warn} warnings, ${doctor.summary.fail} failed (Bun v${doctor.bunVersion})`,
    ...(doctor.ok ? {} : { command: 'openpeach doctor' }),
  });

  // 1b. Bundled Agent Skills
  const skillState = checkBundledSkillsInstalled(homeDir);
  if (skillState.installedCount >= skillState.totalExpected) {
    steps.push({
      stage: 1,
      id: 'skills',
      label: 'Agent Skills (Claude & Codex)',
      status: 'ready',
      detail: `All ${BUNDLED_SKILL_NAMES.length} bundled skills installed`,
    });
  } else if (canMutate) {
    const installed = installSkills({ agent: 'all', homeDir, force: true });
    steps.push({
      stage: 1,
      id: 'skills',
      label: 'Agent Skills (Claude & Codex)',
      status: 'applied',
      detail: `Installed ${installed.installed.length} skill files across Claude & Codex`,
    });
  } else {
    steps.push({
      stage: 1,
      id: 'skills',
      label: 'Agent Skills (Claude & Codex)',
      status: 'action-recommended',
      detail: `${skillState.installedCount}/${skillState.totalExpected} skill files present${dryRun ? ' (dry-run — not writing)' : ''}`,
      command: 'openpeach skill install all',
    });
  }

  // 1c. Project Detection
  let projects: DiscoveredProject[] = [];
  try {
    const report = scanProjectReport(appDir, {
      probeToolchains: options.probeToolchains ?? false,
    });
    projects = report.projects;
    if (projects.length > 0) {
      const summary = projects.map((p) => `${p.name} (${p.kind})`).slice(0, 5).join(', ');
      steps.push({
        stage: 1,
        id: 'project-detection',
        label: 'Project Detection',
        status: 'ready',
        detail: `Discovered ${projects.length} project(s): ${summary}`,
      });
    } else {
      steps.push({
        stage: 1,
        id: 'project-detection',
        label: 'Project Detection',
        status: 'action-recommended',
        detail: `No mobile/cross-platform project detected in ${appDir} (demo simulator still ready)`,
        command: 'openpeach project-report',
      });
    }
  } catch (err) {
    steps.push({
      stage: 1,
      id: 'project-detection',
      label: 'Project Detection',
      status: 'failed',
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 1d. Simulator Readiness Check (ephemeral in-memory FrameLoop boot)
  try {
    const probeStateDir =
      options.stateDir ?? path.join(os.tmpdir(), `openpeach-setup-probe-${process.pid}`);
    const mgr = new SimBridgeManager({ stateDir: probeStateDir });
    const sim = await mgr.openSim({ target: 'demo', device: 'iphone-17-pro', ephemeral: true });
    mgr.closeSim(sim.id);
    if (!options.stateDir) {
      fs.rmSync(probeStateDir, { recursive: true, force: true });
    }
    steps.push({
      stage: 1,
      id: 'simulator-ready',
      label: 'Headless Simulator Engine',
      status: 'ready',
      detail: `Mounted demo scene on ${sim.deviceId} (frame #${sim.frameNumber}, hash=${sim.sceneHash})`,
    });
  } catch (err) {
    steps.push({
      stage: 1,
      id: 'simulator-ready',
      label: 'Headless Simulator Engine',
      status: 'failed',
      detail: `Simulator boot failed: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  // --------------------------------------------------------------------------
  // Stage 2: CI Workflow & AGENTS.md Recommendation
  // --------------------------------------------------------------------------

  const ciWorkflowPath = path.join(appDir, '.github', 'workflows', 'openpeach.yml');
  const ciWorkflowCommand = 'openpeach init-ci --publish-preview';
  if (fs.existsSync(ciWorkflowPath)) {
    steps.push({
      stage: 2,
      id: 'ci-workflow',
      label: 'GitHub Actions 2-Tier CI Workflow',
      status: 'ready',
      detail: `Found ${path.relative(appDir, ciWorkflowPath)}`,
    });
  } else {
    steps.push({
      stage: 2,
      id: 'ci-workflow',
      label: 'GitHub Actions 2-Tier CI Workflow',
      status: 'action-recommended',
      detail: 'No .github/workflows/openpeach.yml found',
      command: ciWorkflowCommand,
    });
  }

  const agentsMdPath = path.join(appDir, 'AGENTS.md');
  const hasAgentsMd =
    fs.existsSync(agentsMdPath) &&
    fs.readFileSync(agentsMdPath, 'utf8').toLowerCase().includes('openpeach');
  if (hasAgentsMd) {
    steps.push({
      stage: 2,
      id: 'agents-md',
      label: 'AGENTS.md Instructions',
      status: 'ready',
      detail: 'AGENTS.md already documents OpenPeach commands',
    });
  } else {
    steps.push({
      stage: 2,
      id: 'agents-md',
      label: 'AGENTS.md Instructions',
      status: 'action-recommended',
      detail: 'Add OpenPeach CLI/MCP guidance snippet to AGENTS.md',
    });
  }

  const stage1Steps = steps.filter((s) => s.stage === 1);
  const stage2Steps = steps.filter((s) => s.stage === 2);
  const stage1Ready = stage1Steps.every((s) => s.status !== 'failed');
  const stage2Ready = stage2Steps.every((s) => s.status === 'ready' || s.status === 'applied');

  return {
    ok: stage1Ready,
    appDir,
    mode: { yes, dryRun, ci },
    stage1Ready,
    stage2Ready,
    detectedProjects: projects.map((p) => ({
      name: p.name,
      kind: p.kind,
      relativePath: p.relativePath,
    })),
    steps,
    agentsMdSnippet: AGENTS_MD_SNIPPET,
    ciWorkflowCommand,
  };
}

export function formatSetupReport(report: SetupReport): string {
  const lines: string[] = [];
  const modeTags = [
    report.mode.dryRun ? 'dry-run' : null,
    report.mode.ci ? 'ci' : null,
    report.mode.yes ? 'yes' : null,
  ]
    .filter(Boolean)
    .join(', ');
  lines.push(`OpenPeach Setup (${report.appDir}${modeTags ? ` [${modeTags}]` : ''})`);
  lines.push('');

  for (const stage of [1, 2] as const) {
    lines.push(stage === 1 ? 'Stage 1 — Local Readiness:' : 'Stage 2 — CI & Agent Automation:');
    for (const s of report.steps.filter((x) => x.stage === stage)) {
      const badge =
        s.status === 'ready'
          ? '[READY]'
          : s.status === 'applied'
            ? '[DONE ]'
            : s.status === 'action-recommended'
              ? '[NEXT ]'
              : '[FAIL ]';
      lines.push(`  ${badge} ${s.label}: ${s.detail}`);
      if (s.command) {
        lines.push(`          -> ${s.command}`);
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

export interface SetupCommandDeps {
  cwd?: string;
  homeDir?: string;
  stateDir?: string;
  probeToolchains?: boolean;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

export const SETUP_USAGE = `Usage:
  openpeach setup [--app <dir>] [--yes] [--dry-run] [--ci] [--json]`;

function getFlag(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === flag && i + 1 < args.length) return args[i + 1];
    if (a.startsWith(`${flag}=`)) return a.slice(flag.length + 1);
  }
  return undefined;
}

export async function runSetupCommand(
  args: string[],
  deps: SetupCommandDeps = {}
): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  if (args.includes('--help') || args.includes('-h')) {
    stdout(SETUP_USAGE);
    return 0;
  }

  const appDir = getFlag(args, '--app') ?? deps.cwd ?? process.cwd();
  const report = await runSetupWorkflow({
    appDir,
    yes: args.includes('--yes') || args.includes('-y'),
    dryRun: args.includes('--dry-run'),
    ci: args.includes('--ci'),
    homeDir: deps.homeDir,
    stateDir: deps.stateDir,
    probeToolchains: deps.probeToolchains,
  });

  if (args.includes('--json')) {
    stdout(JSON.stringify(report, null, 2));
  } else {
    stdout(formatSetupReport(report));
  }
  return report.ok ? 0 : 1;
}
