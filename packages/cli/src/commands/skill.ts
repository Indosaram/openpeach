/**
 * @openpeach/cli — Bundled Agent Skills (`openpeach skill show|install`)
 *
 * Ships 5 high-signal markdown skills ready to install into Claude Code,
 * Codex, or any custom skill directory (`<target>/<skill>/SKILL.md`):
 *   - openpeach-debug
 *   - openpeach-setup
 *   - openpeach-test
 *   - openpeach-perf
 *   - openpeach-visual
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BUNDLED_SKILL_NAMES = [
  'openpeach-debug',
  'openpeach-setup',
  'openpeach-test',
  'openpeach-perf',
  'openpeach-visual',
] as const;

export type BundledSkillName = (typeof BUNDLED_SKILL_NAMES)[number];

export interface BundledSkillDefinition {
  name: BundledSkillName;
  summary: string;
  content: string;
}

export const BUNDLED_SKILLS: Readonly<Record<BundledSkillName, BundledSkillDefinition>> = {
  'openpeach-debug': {
    name: 'openpeach-debug',
    summary: 'Debug live OpenPeach simulators using timeline cursors, logs, network traces, and state diffs.',
    content: `---
name: openpeach-debug
description: Debug running OpenPeach mobile simulators using multi-sim leases, unified timeline cursors, logs, network traces, and debug snapshots.
---

# OpenPeach Debugging Skill

Use this workflow to isolate UI, state, and network regressions quickly on a persistent OpenPeach simulator.

## 1. Select & Claim a Simulator

\`\`\`bash
openpeach list
openpeach use a1
openpeach claim a1
\`\`\`

Exclusive write leases protect concurrent agents from stepping on each other. Read-only commands (\`describe\`, \`find\`, \`logs\`, \`network\`, \`what-happened\`) and \`close\` always bypass leases.

## 2. Capture Baseline & Reproduce

\`\`\`bash
openpeach debug snapshot baseline
openpeach do tap btn-inc --then type-into task-input "Repro item" --then tap btn-add-task
\`\`\`

## 3. Read Only What Changed

\`what-happened\` maintains a per-agent cursor so every call returns only new semantic events since your last read:

\`\`\`bash
openpeach what-happened --flow
openpeach what-happened --kinds error,fetch,screen --redact
openpeach debug diff baseline
\`\`\`

## 4. Inspect Logs, Network & State

\`\`\`bash
openpeach logs --level error --redact
openpeach network --failed --redact
openpeach network --slow --threshold 500
openpeach get diagnosis --redact --json
openpeach debug state
openpeach debug sample-color 200 120
\`\`\`

Always pass \`--redact\` before pasting logs, network headers, or timeline output into issues or PR comments.
`,
  },

  'openpeach-setup': {
    name: 'openpeach-setup',
    summary: 'Onboard a repository to OpenPeach with read-only project discovery, toolchain checks, and CI setup.',
    content: `---
name: openpeach-setup
description: Onboard any React Native, Expo, SwiftUI, Xcode, Android, Flutter, Capacitor, or Tauri workspace to OpenPeach safely.
---

# OpenPeach Setup & Onboarding Skill

## 1. Inspect the Workspace (Read-Only)

\`\`\`bash
openpeach project-report --json
openpeach doctor
openpeach version --json
\`\`\`

\`project-report\` scans up to depth 12 (max 10,000 dirs), skips \`node_modules\`, \`.git\`, \`DerivedData\`, \`Pods\`, and \`build\`, never executes project code, and automatically redacts credentials in URLs.

## 2. Run Guided 2-Stage Setup

\`\`\`bash
# Preview every recommendation without modifying files
openpeach setup --dry-run

# Apply safe local onboarding steps
openpeach setup --yes
\`\`\`

## 3. Install Agent Skills & Manage Toolchains

\`\`\`bash
openpeach skill install all
openpeach runtime list
openpeach compiler list
openpeach sdk list
\`\`\`

## 4. Wire 2-Tier CI

\`\`\`bash
openpeach init-ci --dry-run
openpeach init-ci --publish-preview
\`\`\`
`,
  },

  'openpeach-test': {
    name: 'openpeach-test',
    summary: 'Write deterministic, bisect-friendly QA assertions and chained action scripts.',
    content: `---
name: openpeach-test
description: Drive deterministic headless UI flows and write bisect-friendly assertions using OpenPeach find, do --then, wait, and assert.
---

# OpenPeach Deterministic Testing Skill

## 1. Discover Actionable Targets

\`\`\`bash
openpeach find --interactive-targets
openpeach describe --only "btn-*" --no-xy
\`\`\`

## 2. Run Chained Actions with Auto-Settle

Agents automatically settle frames until \`sceneHash\` stays stable for 2 consecutive frames (opt out with \`--no-wait\`):

\`\`\`bash
openpeach do tap btn-inc --then tap btn-inc --then type-into task-input "Ship QA" --then tap btn-add-task
\`\`\`

## 3. Synchronize & Assert (Git-Bisect Exit Codes)

\`openpeach assert\` returns \`0\` (pass), \`1\` (fail), \`2\` (CLI misuse), and \`125\` (skip when simulator unavailable):

\`\`\`bash
openpeach wait idle --max-ms 2000
openpeach assert find "Count: 2" --exists
openpeach assert find --pressable --count-at-least 3
openpeach assert get state --has-path device.id --path-equals iphone-17-pro
openpeach assert ! logs --level error --exists
\`\`\`

## 4. Isolate State with Storage Profiles

\`\`\`bash
openpeach storage profile create qa-logged-in
openpeach open --target demo --profile qa-logged-in
openpeach defaults write onboardingComplete true --type boolean
openpeach permissions set notifications authorized
\`\`\`
`,
  },

  'openpeach-perf': {
    name: 'openpeach-perf',
    summary: 'Profile frame budgets, p50/p95 frame times, hitch counts, damage rects, and memory.',
    content: `---
name: openpeach-perf
description: Profile OpenPeach rendering performance, frame delta percentiles, hitches, damage rects, and memory budgets across 60Hz and 120Hz presets.
---

# OpenPeach Performance Profiling Skill

## 1. Run a Frame-Budget Benchmark

\`\`\`bash
openpeach perf run --frames 120 --json
\`\`\`

Inspect \`fps\`, \`avgFrameMs\`, \`p50Ms\`, \`p95Ms\`, \`maxMs\`, \`hitchCount\`, and \`missedFrames\`.

## 2. Trace Per-Frame Damage & Memory

\`\`\`bash
openpeach debug trace 20 --json
openpeach debug memory --json
openpeach get animations --json
\`\`\`

## 3. Compare Across Device Refresh Rates

\`\`\`bash
openpeach device set iphone-17-pro   # 120Hz ProMotion (8.33ms budget)
openpeach perf run --frames 60
openpeach device set iphone-12-pro   # 60Hz (16.67ms budget)
openpeach perf run --frames 60
\`\`\`

## 4. Verify Reduced-Motion Mode

\`\`\`bash
openpeach mode motion reduced
openpeach settings set reduceMotion=true
\`\`\`
`,
  },

  'openpeach-visual': {
    name: 'openpeach-visual',
    summary: 'Verify visual polish across devices, fold postures, dark mode, dynamic type, and 3D stage views.',
    content: `---
name: openpeach-visual
description: Inspect visual layout, color sampling, device presets, fold postures, appearance modes, dynamic type, and 3D presentation stage in OpenPeach.
---

# OpenPeach Visual Verification Skill

## 1. Switch Devices, Postures & Appearance

\`\`\`bash
openpeach device set ipad-pro-11
openpeach device posture book
openpeach shell appearance dark
openpeach settings set dynamicTypeScale=1.35 boldText=true
\`\`\`

## 2. Sample Pixels & Compare Snapshots

\`\`\`bash
openpeach debug snapshot light-mode
openpeach shell appearance dark
openpeach debug diff light-mode
openpeach debug sample-color 120 80
\`\`\`

## 3. Configure Presentation & 3D Stage Modes

\`\`\`bash
openpeach mode show-touches on
openpeach mode three on --tilt-x 12 --tilt-y -18 --zoom 1.1 --env studio
openpeach screenshot --out /tmp/preview.png
\`\`\`

## 4. Test Device Environment Conditions

\`\`\`bash
openpeach location set 37.7749 -122.4194 --accuracy 5
openpeach permissions set camera authorized
openpeach camera play /tmp/fixture.mp4 --loop --rate 1
openpeach camera scan "https://openpeach.dev/qr" --format qr
\`\`\`
`,
  },
};

export function isBundledSkillName(name: string): name is BundledSkillName {
  return (BUNDLED_SKILL_NAMES as readonly string[]).includes(name);
}

export function getBundledSkill(name: string): BundledSkillDefinition | null {
  return isBundledSkillName(name) ? BUNDLED_SKILLS[name] : null;
}

export type SkillInstallAgentTarget = 'claude' | 'codex' | 'all';

export interface SkillInstallResult {
  installed: Array<{
    skill: BundledSkillName;
    targetRoot: string;
    filePath: string;
    bytes: number;
    overwritten: boolean;
  }>;
  skipped: Array<{
    skill: BundledSkillName;
    filePath: string;
    reason: string;
  }>;
}

export interface InstallSkillsOptions {
  agent?: SkillInstallAgentTarget;
  skillName?: string;
  targetDir?: string;
  homeDir?: string;
  force?: boolean;
}

export function resolveSkillTargetDirs(options: {
  agent?: SkillInstallAgentTarget;
  targetDir?: string;
  homeDir?: string;
}): string[] {
  if (options.targetDir) {
    return [path.resolve(options.targetDir)];
  }
  const home = options.homeDir ?? os.homedir();
  const agent = options.agent ?? 'all';
  if (agent === 'claude') return [path.join(home, '.claude', 'skills')];
  if (agent === 'codex') return [path.join(home, '.codex', 'skills')];
  return [path.join(home, '.claude', 'skills'), path.join(home, '.codex', 'skills')];
}

function assertNotSymlink(targetPath: string): void {
  try {
    if (fs.lstatSync(targetPath).isSymbolicLink()) {
      throw new Error(`Refusing to write through symlink: ${targetPath}`);
    }
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err;
  }
}

export function installSkills(options: InstallSkillsOptions = {}): SkillInstallResult {
  let skillsToInstall: BundledSkillName[];
  if (options.skillName) {
    if (!isBundledSkillName(options.skillName)) {
      throw new Error(
        `Unknown skill "${options.skillName}". Available skills: ${BUNDLED_SKILL_NAMES.join(', ')}`
      );
    }
    skillsToInstall = [options.skillName];
  } else {
    skillsToInstall = [...BUNDLED_SKILL_NAMES];
  }

  const targetRoots = resolveSkillTargetDirs({
    agent: options.agent,
    targetDir: options.targetDir,
    homeDir: options.homeDir,
  });

  const installed: SkillInstallResult['installed'] = [];
  const skipped: SkillInstallResult['skipped'] = [];

  const isInside = (child: string, parent: string): boolean => {
    const c = process.platform === 'win32' ? child.toLowerCase() : child;
    const p = process.platform === 'win32' ? parent.toLowerCase() : parent;
    const prefix = p.endsWith(path.sep) ? p : p + path.sep;
    return c !== p && c.startsWith(prefix);
  };

  for (const root of targetRoots) {
    const resolvedRoot = path.resolve(root);
    assertNotSymlink(resolvedRoot);
    fs.mkdirSync(resolvedRoot, { recursive: true });
    const realRoot = fs.realpathSync(resolvedRoot);

    for (const skillName of skillsToInstall) {
      const def = BUNDLED_SKILLS[skillName];
      const skillDir = path.resolve(resolvedRoot, skillName);
      // Guard against any path escape outside targetRoot
      if (!isInside(skillDir, resolvedRoot)) {
        throw new Error(`Unsafe skill installation path: ${skillDir}`);
      }
      assertNotSymlink(skillDir);
      const filePath = path.join(skillDir, 'SKILL.md');
      assertNotSymlink(filePath);
      const existed = fs.existsSync(filePath);
      if (existed && options.force === false) {
        skipped.push({ skill: skillName, filePath, reason: 'already exists (pass --force to overwrite)' });
        continue;
      }
      fs.mkdirSync(skillDir, { recursive: true });
      const realSkillDir = fs.realpathSync(skillDir);
      if (!isInside(realSkillDir, realRoot)) {
        throw new Error(`Unsafe skill installation path escaping root: ${skillDir}`);
      }
      assertNotSymlink(filePath);
      fs.writeFileSync(filePath, def.content, 'utf8');
      installed.push({
        skill: skillName,
        targetRoot: resolvedRoot,
        filePath,
        bytes: Buffer.byteLength(def.content, 'utf8'),
        overwritten: existed,
      });
    }
  }

  return { installed, skipped };
}

export interface SkillCommandDeps {
  homeDir?: string;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

export const SKILL_USAGE = `Usage:
  openpeach skill show [name] [--json]
  openpeach skill install [claude|codex|all] [skill-name] [--target <dir>] [--no-force] [--json]

Bundled skills:
  ${BUNDLED_SKILL_NAMES.join(', ')}`;

function parseValueFlag(args: string[], flag: string): { value?: string; missing: boolean } {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === flag) {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('-')) {
        return { missing: true };
      }
      return { value: next, missing: false };
    }
    if (a.startsWith(`${flag}=`)) {
      const val = a.slice(flag.length + 1);
      if (val.length === 0) return { missing: true };
      return { value: val, missing: false };
    }
  }
  return { missing: false };
}

function getPositionals(args: string[], valueFlags: Set<string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (valueFlags.has(a)) {
      i += 1;
      continue;
    }
    if (a.startsWith('--') || a === '-h') continue;
    out.push(a);
  }
  return out;
}

export async function runSkillCommand(
  args: string[],
  deps: SkillCommandDeps = {}
): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    stdout(SKILL_USAGE);
    return 0;
  }

  const targetFlag = parseValueFlag(args, '--target');
  if (targetFlag.missing) {
    stderr(`Missing value for --target.\n${SKILL_USAGE}`);
    return 2;
  }

  const asJson = args.includes('--json');
  const valueFlags = new Set(['--target']);
  const pos = getPositionals(args, valueFlags);
  const sub = pos[0]?.toLowerCase();

  if (sub === 'show' || sub === 'list') {
    if (pos.length > 2) {
      stderr(`Unexpected extra arguments: ${pos.slice(2).join(' ')}\n${SKILL_USAGE}`);
      return 2;
    }
    const skillName = pos[1];
    if (!skillName) {
      const catalog = BUNDLED_SKILL_NAMES.map((name) => ({
        name,
        summary: BUNDLED_SKILLS[name].summary,
      }));
      if (asJson) {
        stdout(JSON.stringify({ skills: catalog }, null, 2));
      } else {
        stdout('Bundled OpenPeach Skills:');
        for (const item of catalog) {
          stdout(`  - ${item.name}: ${item.summary}`);
        }
      }
      return 0;
    }
    const skill = getBundledSkill(skillName);
    if (!skill) {
      stderr(`Unknown skill "${skillName}". Available: ${BUNDLED_SKILL_NAMES.join(', ')}`);
      return 1;
    }
    stdout(asJson ? JSON.stringify(skill, null, 2) : skill.content);
    return 0;
  }

  if (sub === 'install') {
    const targetDir = targetFlag.value;
    const rest = pos.slice(1);
    let agent: SkillInstallAgentTarget | undefined;
    let skillName: string | undefined;

    for (const token of rest) {
      const lower = token.toLowerCase();
      if (!agent && (lower === 'claude' || lower === 'codex' || lower === 'all')) {
        agent = lower;
      } else if (!skillName) {
        skillName = token;
      } else {
        stderr(`Unexpected extra argument "${token}".\n${SKILL_USAGE}`);
        return 2;
      }
    }

    try {
      const result = installSkills({
        agent: targetDir ? undefined : agent ?? 'all',
        skillName,
        targetDir,
        homeDir: deps.homeDir,
        force: !args.includes('--no-force'),
      });
      if (asJson) {
        stdout(JSON.stringify(result, null, 2));
      } else {
        for (const item of result.installed) {
          stdout(`INSTALLED ${item.skill} -> ${item.filePath} (${item.bytes} bytes)`);
        }
        for (const item of result.skipped) {
          stdout(`SKIPPED ${item.skill} (${item.filePath}): ${item.reason}`);
        }
      }
      return 0;
    } catch (err) {
      stderr(err instanceof Error ? err.message : String(err));
      return 1;
    }
  }

  stderr(`Unknown skill subcommand "${sub ?? ''}".\n${SKILL_USAGE}`);
  return 2;
}
