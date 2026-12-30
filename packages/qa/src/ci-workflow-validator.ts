/**
 * GitHub Actions 2-Tier CI Workflow Validator
 *
 * Parses `.github/workflows/ci.yml` with Bun's native YAML parser (`Bun.YAML.parse`)
 * and enforces OpenPeach 1.0 Ecosystem CI guardrails:
 *   - Bun-only execution (`oven-sh/setup-bun@v2`, zero `node`/`npm`/`npx` CLI commands)
 *   - Tier 1 (`ubuntu-latest`): never invokes `simctl` or `xcodebuild`, never requires
 *     paid Cloudflare secrets, runs native build + unit/integration + pack + static export + `pr-comment.ts`
 *   - Tier 1 Windows (`windows-latest`): never invokes `simctl` or `xcodebuild`, never requires
 *     paid Cloudflare secrets, runs native build + cross-platform tests + CLI static export smoke
 *   - Tier 2 Swift (`macos-15`): gated on `schedule`, `workflow_dispatch`, or `run-macos-parity`
 *     PR label; runs `bun run test:swift` (no parity suites on macos-15)
 *   - Tier 2 Parity (`xcode-27`, macOS 27): gated on `schedule`, `workflow_dispatch`, or
 *     `run-macos-parity` PR label; verifies macOS >= 27 (`sw_vers`), runs 16-app parity matrix,
 *     UIKit-8, and SwiftUI-14 conformance suites + artifact upload + `pr-comment.ts`
 *   - Zero `continue-on-error: true` on any job or step
 */

export interface CiWorkflowValidationResult {
  valid: boolean;
  errors: string[];
  ubuntuJobs: string[];
  windowsJobs: string[];
  macosJobs: string[];
  macosParityJobs: string[];
  parsed: Record<string, unknown> | null;
}

export class CiWorkflowValidationError extends Error {
  public readonly errors: string[];

  constructor(errors: string[]) {
    super(`CI workflow validation failed:\n- ${errors.join('\n- ')}`);
    this.name = 'CiWorkflowValidationError';
    this.errors = errors;
  }
}

interface WorkflowStep {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, unknown>;
  'continue-on-error'?: boolean | string;
}

interface WorkflowJob {
  name?: string;
  'runs-on'?: string | string[];
  if?: string;
  permissions?: Record<string, unknown> | string;
  steps?: WorkflowStep[];
  env?: Record<string, unknown>;
  'continue-on-error'?: boolean | string;
}

const DISALLOWED_JS_TOOL_RE = /(?:^|[\s;&|()`'"])(node|npm|npx)(?=[\s;&|()`'"]|$)/m;
const MACOS_ONLY_TOOL_RE = /\b(simctl|xcodebuild)\b/i;
const PAID_CLOUDFLARE_SECRET_RE =
  /secrets\.(CLOUDFLARE_[A-Z0-9_]+|R2_[A-Z0-9_]+|CF_[A-Z0-9_]+)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getRunsOnList(job: WorkflowJob): string[] {
  const runsOn = job['runs-on'];
  if (typeof runsOn === 'string') return [runsOn];
  if (Array.isArray(runsOn)) {
    return runsOn.filter((item): item is string => typeof item === 'string');
  }
  return [];
}

function hasPullRequestsWritePermission(
  workflow: Record<string, unknown>,
  job: WorkflowJob
): boolean {
  const check = (perms: unknown): boolean => {
    if (perms === 'write-all') return true;
    if (!isRecord(perms)) return false;
    return perms['pull-requests'] === 'write';
  };
  return check(job.permissions) || check(workflow.permissions);
}

function collectJobStrings(job: WorkflowJob): string[] {
  const out: string[] = [];
  if (job.env) {
    out.push(JSON.stringify(job.env));
  }
  for (const step of job.steps ?? []) {
    if (typeof step.run === 'string') out.push(step.run);
    if (typeof step.uses === 'string') out.push(step.uses);
    if (step.env) out.push(JSON.stringify(step.env));
  }
  return out;
}

/**
 * Validates a GitHub Actions workflow YAML string against OpenPeach's 2-tier CI guardrails.
 */
export function validateCiWorkflowYaml(yamlText: string): CiWorkflowValidationResult {
  const errors: string[] = [];
  const ubuntuJobs: string[] = [];
  const windowsJobs: string[] = [];
  const macosJobs: string[] = [];
  const macosParityJobs: string[] = [];

  let parsedRaw: unknown;
  try {
    parsedRaw = Bun.YAML.parse(yamlText);
  } catch (err) {
    return {
      valid: false,
      errors: [
        `YAML syntax error: ${err instanceof Error ? err.message : String(err)}`,
      ],
      ubuntuJobs,
      windowsJobs,
      macosJobs,
      macosParityJobs,
      parsed: null,
    };
  }

  if (!isRecord(parsedRaw)) {
    return {
      valid: false,
      errors: ['Workflow root must be a YAML mapping object.'],
      ubuntuJobs,
      windowsJobs,
      macosJobs,
      macosParityJobs,
      parsed: null,
    };
  }

  const workflow = parsedRaw;
  const triggers = workflow.on;
  if (!isRecord(triggers)) {
    errors.push('Workflow must define an `on` trigger mapping.');
  } else {
    for (const requiredTrigger of ['pull_request', 'push', 'schedule', 'workflow_dispatch']) {
      if (!(requiredTrigger in triggers)) {
        errors.push(`Workflow \`on\` triggers must include \`${requiredTrigger}\`.`);
      }
    }
  }

  const jobs = workflow.jobs;
  if (!isRecord(jobs) || Object.keys(jobs).length === 0) {
    errors.push('Workflow must define at least one job under `jobs`.');
    return {
      valid: false,
      errors,
      ubuntuJobs,
      windowsJobs,
      macosJobs,
      macosParityJobs,
      parsed: workflow,
    };
  }

  for (const [jobId, rawJob] of Object.entries(jobs)) {
    if (!isRecord(rawJob)) {
      errors.push(`Job \`${jobId}\` must be an object.`);
      continue;
    }
    const job = rawJob as WorkflowJob;
    const runsOnList = getRunsOnList(job);
    const steps = Array.isArray(job.steps) ? job.steps : [];

    const isUbuntu = runsOnList.some((r) => r.includes('ubuntu-latest'));
    const isWindows = runsOnList.some((r) => r.includes('windows-latest'));
    const isMacos15 = runsOnList.some((r) => r.includes('macos-15'));
    const isXcode27 = runsOnList.some((r) => r.includes('xcode-27'));
    if (isUbuntu) ubuntuJobs.push(jobId);
    if (isWindows) windowsJobs.push(jobId);
    if (isMacos15) macosJobs.push(jobId);
    if (isXcode27) macosParityJobs.push(jobId);

    // No continue-on-error on any job or step
    if (job['continue-on-error'] === true || job['continue-on-error'] === 'true') {
      errors.push(`Job \`${jobId}\` must NOT set \`continue-on-error: true\`.`);
    }
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      if (step['continue-on-error'] === true || step['continue-on-error'] === 'true') {
        errors.push(
          `Job \`${jobId}\` step "${step.name ?? `#${i + 1}`}" must NOT set \`continue-on-error: true\`.`
        );
      }
    }

    // Every job must set up Bun via oven-sh/setup-bun@v2
    const hasSetupBun = steps.some(
      (step) => typeof step.uses === 'string' && step.uses.trim() === 'oven-sh/setup-bun@v2'
    );
    if (!hasSetupBun) {
      errors.push(`Job \`${jobId}\` must include \`uses: oven-sh/setup-bun@v2\`.`);
    }

    // Bun-only guardrail across ALL jobs: zero node/npm/npx commands
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      const runText = typeof step.run === 'string' ? step.run : '';
      if (runText) {
        const match = runText.match(DISALLOWED_JS_TOOL_RE);
        if (match) {
          errors.push(
            `Job \`${jobId}\` step "${step.name ?? `#${i + 1}`}" violates Bun-only policy by invoking \`${match[1]}\`.`
          );
        }
      }
    }

    // Tier 1 (ubuntu-latest) specific guardrails
    if (isUbuntu) {
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i]!;
        const runText = typeof step.run === 'string' ? step.run : '';
        if (runText && MACOS_ONLY_TOOL_RE.test(runText)) {
          const toolMatch = runText.match(MACOS_ONLY_TOOL_RE);
          errors.push(
            `Tier 1 ubuntu-latest job \`${jobId}\` step "${step.name ?? `#${i + 1}`}" must NEVER invoke macOS-only tool \`${toolMatch?.[1]}\`.`
          );
        }
      }

      const combinedJobText = collectJobStrings(job).join('\n');
      if (PAID_CLOUDFLARE_SECRET_RE.test(combinedJobText)) {
        errors.push(
          `Tier 1 ubuntu-latest job \`${jobId}\` must NOT require paid Cloudflare/R2 secrets.`
        );
      }

      if (!hasPullRequestsWritePermission(workflow, job)) {
        errors.push(
          `Tier 1 ubuntu-latest job \`${jobId}\` must declare \`pull-requests: write\` permission for sticky PR comments.`
        );
      }

      const allRunText = steps
        .map((s) => (typeof s.run === 'string' ? s.run : ''))
        .join('\n');
      if (!allRunText.includes('packages/qa/src/pr-comment.ts')) {
        errors.push(
          `Tier 1 ubuntu-latest job \`${jobId}\` must invoke \`packages/qa/src/pr-comment.ts\`.`
        );
      }
      if (!allRunText.includes('bun install')) {
        errors.push(
          `Tier 1 ubuntu-latest job \`${jobId}\` must install dependencies via \`bun install\`.`
        );
      }
      if (!allRunText.includes('bun test')) {
        errors.push(
          `Tier 1 ubuntu-latest job \`${jobId}\` must execute tests via \`bun test\`.`
        );
      }
      if (
        !allRunText.includes('build:cli') &&
        !allRunText.includes('packaging-bunx-smoke.test.ts') &&
        !allRunText.includes('bun pm pack')
      ) {
        errors.push(
          `Tier 1 ubuntu-latest job \`${jobId}\` must run CLI bundle/pack smoke checks.`
        );
      }
    }

    // Tier 1 Windows (windows-latest) specific guardrails
    if (isWindows) {
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i]!;
        const runText = typeof step.run === 'string' ? step.run : '';
        if (runText && MACOS_ONLY_TOOL_RE.test(runText)) {
          const toolMatch = runText.match(MACOS_ONLY_TOOL_RE);
          errors.push(
            `Tier 1 windows-latest job \`${jobId}\` step "${step.name ?? `#${i + 1}`}" must NEVER invoke macOS-only tool \`${toolMatch?.[1]}\`.`
          );
        }
      }

      const combinedJobText = collectJobStrings(job).join('\n');
      if (PAID_CLOUDFLARE_SECRET_RE.test(combinedJobText)) {
        errors.push(
          `Tier 1 windows-latest job \`${jobId}\` must NOT require paid Cloudflare/R2 secrets.`
        );
      }

      const allRunText = steps
        .map((s) => (typeof s.run === 'string' ? s.run : ''))
        .join('\n');
      if (!allRunText.includes('bun install')) {
        errors.push(
          `Tier 1 windows-latest job \`${jobId}\` must install dependencies via \`bun install\`.`
        );
      }
      if (!allRunText.includes('bun test')) {
        errors.push(
          `Tier 1 windows-latest job \`${jobId}\` must execute tests via \`bun test\`.`
        );
      }
      if (!allRunText.includes('build:native')) {
        errors.push(
          `Tier 1 windows-latest job \`${jobId}\` must verify native builds via \`bun run build:native\`.`
        );
      }
      if (!allRunText.includes('build:cli')) {
        errors.push(
          `Tier 1 windows-latest job \`${jobId}\` must run CLI bundle smoke checks (\`build:cli\`).`
        );
      }
    }

    // Tier 2 Swift (macos-15) specific guardrails
    if (isMacos15) {
      const ifExpr = typeof job.if === 'string' ? job.if : '';
      for (const requiredCondition of ['schedule', 'workflow_dispatch', 'run-macos-parity']) {
        if (!ifExpr.includes(requiredCondition)) {
          errors.push(
            `Tier 2 macos-15 job \`${jobId}\` \`if\` condition must reference \`${requiredCondition}\`.`
          );
        }
      }

      const allRunText = steps
        .map((s) => (typeof s.run === 'string' ? s.run : ''))
        .join('\n');
      if (!allRunText.includes('test:swift')) {
        errors.push(
          `Tier 2 macos-15 job \`${jobId}\` must run Swift tests (\`bun run test:swift\`).`
        );
      }
      for (const paritySuite of [
        'c4-sixteen-app-benchmark.test.ts',
        'bench:uikit-conformance',
        'bench:swiftui-conformance',
      ]) {
        if (allRunText.includes(paritySuite)) {
          errors.push(
            `Tier 2 macos-15 job \`${jobId}\` must NOT run \`${paritySuite}\`; parity suites must run on \`xcode-27\` (macOS 27).`
          );
        }
      }
    }

    // Tier 2 Parity (xcode-27 / macOS 27) specific guardrails
    if (isXcode27) {
      const ifExpr = typeof job.if === 'string' ? job.if : '';
      for (const requiredCondition of ['schedule', 'workflow_dispatch', 'run-macos-parity']) {
        if (!ifExpr.includes(requiredCondition)) {
          errors.push(
            `Tier 2 xcode-27 job \`${jobId}\` \`if\` condition must reference \`${requiredCondition}\`.`
          );
        }
      }

      if (!hasPullRequestsWritePermission(workflow, job)) {
        errors.push(
          `Tier 2 xcode-27 job \`${jobId}\` must declare \`pull-requests: write\` permission for sticky PR comments.`
        );
      }

      const allRunText = steps
        .map((s) => (typeof s.run === 'string' ? s.run : ''))
        .join('\n');
      if (!allRunText.includes('sw_vers') || !allRunText.includes('27')) {
        errors.push(
          `Tier 2 xcode-27 job \`${jobId}\` must verify the runner is macOS 27+ via \`sw_vers\` so older runners fail with a clear message.`
        );
      }
      if (!allRunText.includes('c4-sixteen-app-benchmark.test.ts')) {
        errors.push(
          `Tier 2 xcode-27 job \`${jobId}\` must run the 16-app parity matrix (\`c4-sixteen-app-benchmark.test.ts\`).`
        );
      }
      if (!allRunText.includes('bench:uikit-conformance')) {
        errors.push(
          `Tier 2 xcode-27 job \`${jobId}\` must run the UIKit-8 conformance suite (\`bench:uikit-conformance\`).`
        );
      }
      if (!allRunText.includes('bench:swiftui-conformance')) {
        errors.push(
          `Tier 2 xcode-27 job \`${jobId}\` must run the SwiftUI-14 conformance suite (\`bench:swiftui-conformance\`).`
        );
      }
      if (!allRunText.includes('packages/qa/src/pr-comment.ts')) {
        errors.push(
          `Tier 2 xcode-27 job \`${jobId}\` must invoke \`packages/qa/src/pr-comment.ts\`.`
        );
      }
      const hasUploadArtifact = steps.some(
        (step) =>
          typeof step.uses === 'string' && step.uses.startsWith('actions/upload-artifact@v4')
      );
      if (!hasUploadArtifact) {
        errors.push(
          `Tier 2 xcode-27 job \`${jobId}\` must upload failure diff artifacts via \`actions/upload-artifact@v4\`.`
        );
      }
    }
  }

  if (ubuntuJobs.length === 0) {
    errors.push('Workflow must define a Tier 1 job running on `ubuntu-latest`.');
  }
  if (windowsJobs.length === 0) {
    errors.push('Workflow must define a Tier 1 job running on `windows-latest`.');
  }
  if (macosJobs.length === 0) {
    errors.push('Workflow must define a Tier 2 Swift test job running on `macos-15`.');
  }
  if (macosParityJobs.length === 0) {
    errors.push('Workflow must define a Tier 2 parity job running on `xcode-27` (macOS 27).');
  }

  return {
    valid: errors.length === 0,
    errors,
    ubuntuJobs,
    windowsJobs,
    macosJobs,
    macosParityJobs,
    parsed: workflow,
  };
}

export function assertValidCiWorkflowYaml(yamlText: string): CiWorkflowValidationResult {
  const result = validateCiWorkflowYaml(yamlText);
  if (!result.valid) {
    throw new CiWorkflowValidationError(result.errors);
  }
  return result;
}
