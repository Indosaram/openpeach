/**
 * @openpeach/cli — 2-Tier GitHub Actions CI Generator (`openpeach init-ci`)
 *
 * Generates a 2-tier GitHub Actions workflow for user projects:
 *   - Tier 1 (`ubuntu-latest`): Bun-only Zero-VM checks (`bunx @openpeach/cli test` + `bunx @openpeach/cli build`)
 *   - Tier 2 (Native iOS Verification & optional `.ipa` release):
 *       - `xenoci` (default): `runs-on: xenoci` (Mac mini M4, optional managed sponsor)
 *       - `byo`: `runs-on: ubuntu-latest` delegating to a BYO `openpeach worker` via secrets
 *       - `github-macos`: `runs-on: macos-15`
 *
 * Exit codes:
 *   0 — workflow generated (or `--help` / `--dry-run`)
 *   2 — usage error, invalid provider, existing file without `--force`, or validation failure
 */

import fs from 'node:fs';
import path from 'node:path';

export type InitCiProvider = 'xenoci' | 'byo' | 'github-macos';

export const VALID_INIT_CI_PROVIDERS: readonly InitCiProvider[] = [
  'xenoci',
  'byo',
  'github-macos',
] as const;

export const DEFAULT_INIT_CI_OUT = '.github/workflows/openpeach.yml';

export const INIT_CI_USAGE = `Usage:
  openpeach init-ci [options]

Options:
  --provider <xenoci|byo|github-macos>  Tier-2 native iOS runner provider (default: xenoci)
  --out <path>                          Output workflow file path (default: ${DEFAULT_INIT_CI_OUT})
  --release-ipa                         Add a gated workflow_dispatch/tag .ipa archive & export job
  --publish-preview                     Publish static preview to S3/R2 and update previews.json in Tier 1
  --ai-pr-demo                          Generate AI PR demo recording & sticky PR comment on pull requests
  --project-dir <dir>                   Project directory for commands & default output (default: .)
  --force                               Overwrite an existing workflow file
  --dry-run                             Print generated YAML to stdout without writing to disk
  -h, --help                            Show this help message`;

export class InitCiCommandError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 2) {
    super(message);
    this.name = 'InitCiCommandError';
    this.exitCode = exitCode;
  }
}

export interface ParsedInitCiArgs {
  help: boolean;
  provider: InitCiProvider;
  outPath: string;
  projectDir: string;
  releaseIpa: boolean;
  publishPreview: boolean;
  aiPrDemo: boolean;
  force: boolean;
  dryRun: boolean;
}

export interface GenerateWorkflowOptions {
  provider: InitCiProvider;
  releaseIpa?: boolean;
  publishPreview?: boolean;
  aiPrDemo?: boolean;
  projectDir?: string;
}

export interface ValidateWorkflowOptions {
  provider: InitCiProvider;
  releaseIpa?: boolean;
  publishPreview?: boolean;
  aiPrDemo?: boolean;
}

export interface WorkflowValidationResult {
  valid: boolean;
  errors: string[];
  jobs: string[];
  referencedSecrets: string[];
  parsed: Record<string, unknown> | null;
}

export interface InitCiCommandDeps {
  cwd?: string;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

interface WorkflowStep {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
}

interface WorkflowJob {
  name?: string;
  'runs-on'?: string | string[];
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, unknown> | string;
  steps?: WorkflowStep[];
  env?: Record<string, unknown>;
}

const DISALLOWED_JS_TOOL_RE = /(?:^|[\s;&|()`'"])(node|npm|npx)(?=[\s;&|()`'"]|$)/m;
const MACOS_ONLY_TOOL_RE = /\b(simctl|xcodebuild)\b/i;
const SECRET_EXPRESSION_RE = /\$\{\{\s*secrets\.([^}\s]+)\s*\}\}/g;
const MALFORMED_SECRET_EXPR_RE = /\$\{\{[^}]*secrets\.[^}]*\}\}/g;
const VALID_SECRET_NAME_RE = /^[A-Z][A-Z0-9_]*$/;
const SECRETS_IN_IF_RE = /\bsecrets\./;
const UNTRUSTED_RUN_CONTEXT_RE =
  /\$\{\{[^}]*\b(?:github\.head_ref|github\.event\.pull_request\.(?:title|body|head\.ref)|github\.event\.issue\.(?:title|body)|github\.event\.comment\.body|github\.event\.head_commit\.message)\b[^}]*\}\}/;

const HARDCODED_SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'GitHub personal access token', regex: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/ },
  { label: 'GitHub fine-grained PAT', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: 'AWS access key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'Slack token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { label: 'PEM private key block', regex: /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/ },
  {
    label: 'Hardcoded --token CLI value',
    regex: /--token(?:=|\s+)(?!"?\$\{\{\s*secrets\.[A-Z][A-Z0-9_]*\s*\}\}"?)["']?[A-Za-z0-9._:/+=@-]{6,}["']?/,
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidProvider(value: string): value is InitCiProvider {
  return (VALID_INIT_CI_PROVIDERS as readonly string[]).includes(value);
}

function getRunsOnList(job: WorkflowJob): string[] {
  const runsOn = job['runs-on'];
  if (typeof runsOn === 'string') return [runsOn];
  if (Array.isArray(runsOn)) {
    return runsOn.filter((item): item is string => typeof item === 'string');
  }
  return [];
}

function normalizeProjectArg(projectDir?: string): string {
  const trimmed = (projectDir ?? '.').trim();
  if (!trimmed || trimmed === '.' || trimmed === './') {
    return '.';
  }
  return trimmed.replace(/\\/g, '/');
}

function readOptionValue(
  cliArgs: string[],
  index: number,
  flag: string,
): { value: string; nextIndex: number } {
  const raw = cliArgs[index]!;
  const eqIdx = raw.indexOf('=');
  if (eqIdx !== -1) {
    const val = raw.slice(eqIdx + 1);
    if (!val) {
      throw new InitCiCommandError(`Option ${flag} requires a value.\n\n${INIT_CI_USAGE}`, 2);
    }
    return { value: val, nextIndex: index };
  }
  const next = cliArgs[index + 1];
  if (!next || next.startsWith('-')) {
    throw new InitCiCommandError(`Option ${flag} requires a value.\n\n${INIT_CI_USAGE}`, 2);
  }
  return { value: next, nextIndex: index + 1 };
}

/**
 * Parses `openpeach init-ci` CLI arguments.
 * Throws `InitCiCommandError` (exitCode = 2) on invalid flags or provider values.
 */
export function parseInitCiArgs(
  cliArgs: string[],
  cwd: string = process.cwd(),
): ParsedInitCiArgs {
  let help = false;
  let provider: InitCiProvider = 'xenoci';
  let outArg: string | undefined;
  let projectDirArg = '.';
  let releaseIpa = false;
  let publishPreview = false;
  let aiPrDemo = false;
  let force = false;
  let dryRun = false;

  for (let i = 0; i < cliArgs.length; i++) {
    const arg = cliArgs[i]!;

    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }

    if (arg === '--release-ipa') {
      releaseIpa = true;
      continue;
    }

    if (arg === '--publish-preview') {
      publishPreview = true;
      continue;
    }

    if (arg === '--ai-pr-demo') {
      aiPrDemo = true;
      continue;
    }

    if (arg === '--force') {
      force = true;
      continue;
    }

    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }

    if (arg === '--provider' || arg.startsWith('--provider=')) {
      const { value, nextIndex } = readOptionValue(cliArgs, i, '--provider');
      i = nextIndex;
      if (!isValidProvider(value)) {
        throw new InitCiCommandError(
          `Invalid --provider "${value}". Expected one of: ${VALID_INIT_CI_PROVIDERS.join(', ')}.\n\n${INIT_CI_USAGE}`,
          2,
        );
      }
      provider = value;
      continue;
    }

    if (arg === '--out' || arg.startsWith('--out=')) {
      const { value, nextIndex } = readOptionValue(cliArgs, i, '--out');
      i = nextIndex;
      outArg = value;
      continue;
    }

    if (arg === '--project-dir' || arg.startsWith('--project-dir=')) {
      const { value, nextIndex } = readOptionValue(cliArgs, i, '--project-dir');
      i = nextIndex;
      projectDirArg = value;
      continue;
    }

    throw new InitCiCommandError(
      `Unknown argument "${arg}".\n\n${INIT_CI_USAGE}`,
      2,
    );
  }

  const resolvedProjectDir = path.resolve(cwd, projectDirArg);
  const resolvedOutPath = outArg
    ? path.resolve(cwd, outArg)
    : path.resolve(resolvedProjectDir, DEFAULT_INIT_CI_OUT);

  return {
    help,
    provider,
    outPath: resolvedOutPath,
    projectDir: resolvedProjectDir,
    releaseIpa,
    publishPreview,
    aiPrDemo,
    force,
    dryRun,
  };
}

function buildHeaderComments(provider: InitCiProvider): string[] {
  if (provider === 'xenoci') {
    return [
      '# Generated by `openpeach init-ci --provider xenoci`',
      '# 2-Tier OpenPeach CI: Tier 1 runs Zero-VM Bun checks on ubuntu-latest;',
      '# Tier 2 runs native iOS verification on XenoCI Mac mini M4 runners (`runs-on: xenoci`).',
      '#',
      '# Setup (XenoCI): connect your repository once with:',
      '#   box ci connect --personal   # or: box ci connect --org <org>',
      '# Docs: https://docs.xenoci.com/setup',
      '#',
      '# Sponsor note: XenoCI is an optional managed Mac sponsor for OpenPeach.',
      '# Zero lock-in — you can switch anytime with `--provider byo` or `--provider github-macos`.',
    ];
  }

  if (provider === 'byo') {
    return [
      '# Generated by `openpeach init-ci --provider byo`',
      '# 2-Tier OpenPeach CI: Tier 1 runs Zero-VM Bun checks on ubuntu-latest;',
      '# Tier 2 delegates native iOS verification to your own BYO Mac running `openpeach worker`.',
      '#',
      '# Required GitHub repository secrets:',
      '#   OPENPEACH_REMOTE_URL    — HTTPS URL of your `openpeach worker` host',
      '#   OPENPEACH_WORKER_TOKEN  — Bearer token configured on your worker',
    ];
  }

  return [
    '# Generated by `openpeach init-ci --provider github-macos`',
    '# 2-Tier OpenPeach CI: Tier 1 runs Zero-VM Bun checks on ubuntu-latest;',
    '# Tier 2 runs native iOS verification on GitHub-hosted `macos-15` runners.',
  ];
}

function resolvePreviewDistDir(targetDir: string): string {
  const normalized = normalizeProjectArg(targetDir).replace(/\/+$/, '');
  if (normalized === '.') {
    return 'dist-openpeach';
  }
  return `${normalized}/dist-openpeach`;
}

function buildAiPrDemoStepLines(targetDir: string): string[] {
  return [
    '',
    '      - name: Generate AI PR demo recording and comment markdown',
    "        if: ${{ github.event_name == 'pull_request' }}",
    '        env:',
    '          OPENPEACH_LLM_API_KEY: ${{ secrets.OPENPEACH_LLM_API_KEY }}',
    '          OP_PR_PREVIEW_URL: ${{ env.OPENPEACH_PREVIEW_URL }}',
    '          OP_BASE_REF: ${{ github.base_ref }}',
    '        run: |',
    '          mkdir -p .openpeach-artifacts/pr-demo',
    '          git diff "origin/$OP_BASE_REF...HEAD" > .openpeach-artifacts/pr-demo/pr.diff || true',
    `          bunx @openpeach/cli test pr-demo --diff-file .openpeach-artifacts/pr-demo/pr.diff --out-dir .openpeach-artifacts/pr-demo --comment-out .openpeach-artifacts/pr-demo/comment.md ${targetDir === '.' ? '' : `--project ${targetDir}`}`.trimEnd(),
    '          cat .openpeach-artifacts/pr-demo/comment.md >> "$GITHUB_STEP_SUMMARY"',
  ];
}

function buildPublishPreviewStepLines(targetDir: string): string[] {
  const resolvedDistDir = resolvePreviewDistDir(targetDir);
  return [
    '',
    '      - name: Publish static preview and update previews.json',
    "        if: ${{ github.event_name != 'workflow_dispatch' || inputs.publish_preview != false }}",
    '        env:',
    '          OPENPEACH_PREVIEW_BUCKET: ${{ secrets.OPENPEACH_PREVIEW_BUCKET }}',
    '          OPENPEACH_PREVIEW_ENDPOINT: ${{ secrets.OPENPEACH_PREVIEW_ENDPOINT }}',
    '          OPENPEACH_PREVIEW_PUBLIC_URL: ${{ secrets.OPENPEACH_PREVIEW_PUBLIC_URL }}',
    '          AWS_ACCESS_KEY_ID: ${{ secrets.OPENPEACH_PREVIEW_ACCESS_KEY_ID }}',
    '          AWS_SECRET_ACCESS_KEY: ${{ secrets.OPENPEACH_PREVIEW_SECRET_ACCESS_KEY }}',
    '          OP_REPO_NAME: ${{ github.event.repository.name }}',
    '          OP_BRANCH_NAME: ${{ github.head_ref || github.ref_name }}',
    '          OP_COMMIT_SHA: ${{ github.sha }}',
    `          OP_DIST_DIR: ${resolvedDistDir}`,
    '        run: |',
    '          if [ -z "$OPENPEACH_PREVIEW_BUCKET" ]; then exit 0; fi',
    '          bunx @openpeach/cli share "$OP_DIST_DIR" --upload r2 --bucket "$OPENPEACH_PREVIEW_BUCKET" --endpoint "$OPENPEACH_PREVIEW_ENDPOINT" --public-url "$OPENPEACH_PREVIEW_PUBLIC_URL" --update-manifest --project "$OP_REPO_NAME" --branch "$OP_BRANCH_NAME" --commit "$OP_COMMIT_SHA"',
  ];
}

function buildTier2JobLines(provider: InitCiProvider, targetDir: string): string[] {
  const gateCondition =
    "github.event_name == 'push' || github.event_name == 'workflow_dispatch' || contains(github.event.pull_request.labels.*.name, 'run-native-verify')";

  if (provider === 'xenoci') {
    return [
      '  native-ios-verify:',
      '    name: Tier 2 — Native iOS Verify (XenoCI Mac mini M4)',
      '    needs: zero-vm-checks',
      '    runs-on: xenoci',
      `    if: ${gateCondition}`,
      '    steps:',
      '      - name: Checkout repository',
      '        uses: actions/checkout@v4',
      '',
      '      - name: Setup Bun',
      '        uses: oven-sh/setup-bun@v2',
      '',
      '      - name: Run native iOS verification',
      '        env:',
      "          OP_DEVICE: ${{ inputs.device || 'iphone-17-pro' }}",
      "          OP_BACKEND: ${{ inputs.backend || 'local' }}",
      `        run: bunx @openpeach/cli verify ${targetDir} --native --backend "$OP_BACKEND" --device "$OP_DEVICE" --pr-comment .openpeach-verify/pr.md`,
      '',
      '      - name: Upload verification artifacts',
      '        if: always()',
      '        uses: actions/upload-artifact@v4',
      '        with:',
      '          name: openpeach-native-verify',
      '          path: .openpeach-verify',
      '          if-no-files-found: ignore',
    ];
  }

  if (provider === 'byo') {
    return [
      '  native-ios-verify:',
      '    name: Tier 2 — Native iOS Verify (BYO Remote Mac Worker)',
      '    needs: zero-vm-checks',
      '    runs-on: ubuntu-latest',
      `    if: ${gateCondition}`,
      '    steps:',
      '      - name: Checkout repository',
      '        uses: actions/checkout@v4',
      '',
      '      - name: Setup Bun',
      '        uses: oven-sh/setup-bun@v2',
      '',
      '      - name: Run native iOS verification via BYO Mac worker',
      '        env:',
      "          OP_DEVICE: ${{ inputs.device || 'iphone-17-pro' }}",
      "          OP_BACKEND: ${{ inputs.backend || 'remote' }}",
      `        run: bunx @openpeach/cli verify ${targetDir} --native --backend "$OP_BACKEND" --device "$OP_DEVICE" --remote "${'${{ secrets.OPENPEACH_REMOTE_URL }}'}" --token "${'${{ secrets.OPENPEACH_WORKER_TOKEN }}'}" --pr-comment .openpeach-verify/pr.md`,
      '',
      '      - name: Upload verification artifacts',
      '        if: always()',
      '        uses: actions/upload-artifact@v4',
      '        with:',
      '          name: openpeach-native-verify',
      '          path: .openpeach-verify',
      '          if-no-files-found: ignore',
    ];
  }

  return [
    '  native-ios-verify:',
    '    name: Tier 2 — Native iOS Verify (GitHub macOS)',
    '    needs: zero-vm-checks',
    '    runs-on: macos-15',
    `    if: ${gateCondition}`,
    '    steps:',
    '      - name: Checkout repository',
    '        uses: actions/checkout@v4',
    '',
    '      - name: Setup Bun',
    '        uses: oven-sh/setup-bun@v2',
    '',
    '      - name: Run native iOS verification',
    '        env:',
    "          OP_DEVICE: ${{ inputs.device || 'iphone-17-pro' }}",
    "          OP_BACKEND: ${{ inputs.backend || 'local' }}",
    `        run: bunx @openpeach/cli verify ${targetDir} --native --backend "$OP_BACKEND" --device "$OP_DEVICE" --pr-comment .openpeach-verify/pr.md`,
    '',
    '      - name: Upload verification artifacts',
    '        if: always()',
    '        uses: actions/upload-artifact@v4',
    '        with:',
    '          name: openpeach-native-verify',
    '          path: .openpeach-verify',
    '          if-no-files-found: ignore',
  ];
}

function buildReleaseIpaJobLines(provider: InitCiProvider): string[] {
  const runnerLine =
    provider === 'xenoci'
      ? '    runs-on: xenoci'
      : provider === 'github-macos'
        ? '    runs-on: macos-15'
        : '    runs-on: [self-hosted, macOS]';

  return [
    '',
    '  release-ipa:',
    '    name: Tier 2 — Signed Release IPA Archive',
    '    needs: native-ios-verify',
    runnerLine,
    "    if: github.event_name == 'workflow_dispatch' || startsWith(github.ref, 'refs/tags/v')",
    '    steps:',
    '      - name: Checkout repository',
    '        uses: actions/checkout@v4',
    '',
    '      - name: Setup Bun',
    '        uses: oven-sh/setup-bun@v2',
    '',
    '      - name: Install Apple signing certificate and provisioning profile',
    '        env:',
    '          APPLE_CERT_P12_BASE64: ${{ secrets.APPLE_CERT_P12_BASE64 }}',
    '          APPLE_CERT_PASSWORD: ${{ secrets.APPLE_CERT_PASSWORD }}',
    '          APPLE_PROVISIONING_PROFILE_BASE64: ${{ secrets.APPLE_PROVISIONING_PROFILE_BASE64 }}',
    '        run: |',
    '          set -euo pipefail',
    '          KEYCHAIN_PATH="$RUNNER_TEMP/openpeach-signing.keychain-db"',
    '          CERT_PATH="$RUNNER_TEMP/signing-cert.p12"',
    '          PROFILE_PATH="$RUNNER_TEMP/release.mobileprovision"',
    '          echo "$APPLE_CERT_P12_BASE64" | base64 --decode > "$CERT_PATH"',
    '          echo "$APPLE_PROVISIONING_PROFILE_BASE64" | base64 --decode > "$PROFILE_PATH"',
    '          security create-keychain -p "$APPLE_CERT_PASSWORD" "$KEYCHAIN_PATH"',
    '          security set-keychain-settings -lut 21600 "$KEYCHAIN_PATH"',
    '          security unlock-keychain -p "$APPLE_CERT_PASSWORD" "$KEYCHAIN_PATH"',
    '          security import "$CERT_PATH" -P "$APPLE_CERT_PASSWORD" -A -t cert -f pkcs12 -k "$KEYCHAIN_PATH"',
    '          security list-keychain -d user -s "$KEYCHAIN_PATH"',
    '          mkdir -p "$HOME/Library/MobileDevice/Provisioning Profiles"',
    '          cp "$PROFILE_PATH" "$HOME/Library/MobileDevice/Provisioning Profiles/openpeach-release.mobileprovision"',
    '',
    '      - name: Build and export signed IPA',
    '        env:',
    '          IOS_SCHEME: ${{ vars.OPENPEACH_IOS_SCHEME }}',
    '          EXPORT_OPTIONS_PLIST: ${{ vars.OPENPEACH_EXPORT_OPTIONS_PLIST }}',
    '        run: |',
    '          set -euo pipefail',
    '          SCHEME="${IOS_SCHEME:-App}"',
    '          EXPORT_PLIST="${EXPORT_OPTIONS_PLIST:-ios/ExportOptions.plist}"',
    '          xcodebuild archive \\',
    '            -scheme "$SCHEME" \\',
    '            -configuration Release \\',
    '            -destination "generic/platform=iOS" \\',
    '            -archivePath "$RUNNER_TEMP/App.xcarchive"',
    '          xcodebuild -exportArchive \\',
    '            -archivePath "$RUNNER_TEMP/App.xcarchive" \\',
    '            -exportPath "$RUNNER_TEMP/ipa-export" \\',
    '            -exportOptionsPlist "$EXPORT_PLIST"',
    '',
    '      - name: Clean up temporary signing keychain',
    '        if: always()',
    '        run: |',
    '          security delete-keychain "$RUNNER_TEMP/openpeach-signing.keychain-db" || true',
    '          rm -f "$RUNNER_TEMP/signing-cert.p12" "$RUNNER_TEMP/release.mobileprovision"',
    '',
    '      - name: Upload release IPA artifact',
    '        uses: actions/upload-artifact@v4',
    '        with:',
    '          name: openpeach-release-ipa',
    '          path: ${{ runner.temp }}/ipa-export/*.ipa',
    '          if-no-files-found: error',
  ];
}

/**
 * Generates a 2-tier GitHub Actions YAML workflow for an OpenPeach user project.
 */
export function generateWorkflowYaml(options: GenerateWorkflowOptions): string {
  const { provider, releaseIpa = false, publishPreview = false, aiPrDemo = false } = options;
  if (!isValidProvider(provider)) {
    throw new InitCiCommandError(
      `Invalid provider "${String(provider)}". Expected one of: ${VALID_INIT_CI_PROVIDERS.join(', ')}.`,
      2,
    );
  }

  const targetDir = normalizeProjectArg(options.projectDir);
  const headerLines = buildHeaderComments(provider);

  const pushTriggerLines = releaseIpa
    ? [
        '  push:',
        '    branches:',
        '      - main',
        '    tags:',
        "      - 'v*'",
      ]
    : [
        '  push:',
        '    branches:',
        '      - main',
      ];

  const lines: string[] = [
    ...headerLines,
    '',
    'name: OpenPeach CI',
    '',
    'on:',
    '  pull_request:',
    ...pushTriggerLines,
    '  workflow_dispatch:',
    '    inputs:',
    '      device:',
    '        description: Target device preset',
    '        type: choice',
    '        default: iphone-17-pro',
    '        options:',
    '          - iphone-17-pro',
    '          - iphone-12-pro',
    '          - ipad-pro-11',
    '          - pixel-9',
    '      backend:',
    '        description: Native verification backend',
    '        type: choice',
    '        default: auto',
    '        options:',
    '          - auto',
    '          - xenoci',
    '          - remote',
    '          - local',
    '      publish_preview:',
    '        description: Publish static preview to S3/R2 and update previews.json',
    '        type: boolean',
    '        default: true',
    '',
    'permissions:',
    '  contents: read',
    '  pull-requests: write',
    '',
    'jobs:',
    '  zero-vm-checks:',
    '    name: Tier 1 — Zero-VM Checks (Bun)',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - name: Checkout repository',
    '        uses: actions/checkout@v4',
    '',
    '      - name: Setup Bun',
    '        uses: oven-sh/setup-bun@v2',
    '',
    '      - name: Run OpenPeach Zero-VM tests',
    '        env:',
    "          OP_DEVICE: ${{ inputs.device || 'iphone-17-pro' }}",
    `        run: bunx @openpeach/cli test ${targetDir} --device "$OP_DEVICE"`,
    '',
    '      - name: Build static preview export',
    '        env:',
    "          OP_DEVICE: ${{ inputs.device || 'iphone-17-pro' }}",
    `        run: bunx @openpeach/cli build ${targetDir} --device "$OP_DEVICE"`,
    ...(publishPreview ? buildPublishPreviewStepLines(targetDir) : []),
    ...(aiPrDemo ? buildAiPrDemoStepLines(targetDir) : []),
    '',
    ...buildTier2JobLines(provider, targetDir),
    ...(releaseIpa ? buildReleaseIpaJobLines(provider) : []),
    '',
  ];

  return lines.join('\n');
}

function collectWorkflowText(job: WorkflowJob): string {
  const parts: string[] = [];
  if (job.env) parts.push(JSON.stringify(job.env));
  for (const step of job.steps ?? []) {
    if (typeof step.run === 'string') parts.push(step.run);
    if (typeof step.uses === 'string') parts.push(step.uses);
    if (step.env) parts.push(JSON.stringify(step.env));
    if (step.with) parts.push(JSON.stringify(step.with));
  }
  return parts.join('\n');
}

/**
 * Validates a generated user-project GitHub Actions workflow YAML string using `Bun.YAML.parse`.
 * Enforces YAML syntax, `on`/`jobs` structure, Bun-only Tier-1 hygiene, expected `runs-on`,
 * zero hardcoded secrets, and valid `${{ secrets.* }}` references.
 */
export function validateGeneratedWorkflowYaml(
  yamlText: string,
  options: ValidateWorkflowOptions,
): WorkflowValidationResult {
  const errors: string[] = [];
  const jobsList: string[] = [];
  const referencedSecretsSet = new Set<string>();

  let parsedRaw: unknown;
  try {
    parsedRaw = Bun.YAML.parse(yamlText);
  } catch (err) {
    return {
      valid: false,
      errors: [`YAML syntax error: ${err instanceof Error ? err.message : String(err)}`],
      jobs: jobsList,
      referencedSecrets: [],
      parsed: null,
    };
  }

  if (!isRecord(parsedRaw)) {
    return {
      valid: false,
      errors: ['Workflow root must be a YAML mapping object.'],
      jobs: jobsList,
      referencedSecrets: [],
      parsed: null,
    };
  }

  // Validate `on` triggers
  const triggers = parsedRaw.on;
  if (!isRecord(triggers)) {
    errors.push('Workflow must define an `on` trigger mapping.');
  } else {
    for (const requiredTrigger of ['pull_request', 'push', 'workflow_dispatch']) {
      if (!(requiredTrigger in triggers)) {
        errors.push(`Workflow \`on\` triggers must include \`${requiredTrigger}\`.`);
      }
    }
  }

  // Validate `jobs`
  const jobs = parsedRaw.jobs;
  if (!isRecord(jobs) || Object.keys(jobs).length === 0) {
    errors.push('Workflow must define at least one job under `jobs`.');
    return {
      valid: false,
      errors,
      jobs: jobsList,
      referencedSecrets: [],
      parsed: parsedRaw,
    };
  }

  // Validate secret references syntax across YAML text
  const rawSecretExprs = yamlText.match(MALFORMED_SECRET_EXPR_RE) ?? [];
  for (const expr of rawSecretExprs) {
    const matches = [...expr.matchAll(SECRET_EXPRESSION_RE)];
    if (matches.length === 0) {
      errors.push(`Malformed GitHub Actions secret expression: ${expr}`);
      continue;
    }
    for (const m of matches) {
      const secretName = m[1]!;
      if (!VALID_SECRET_NAME_RE.test(secretName)) {
        errors.push(`Invalid GitHub Actions secret identifier: \`secrets.${secretName}\`.`);
      } else {
        referencedSecretsSet.add(secretName);
      }
    }
  }

  // Scan non-comment lines for hardcoded secrets
  const nonCommentYaml = yamlText
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
  for (const pattern of HARDCODED_SECRET_PATTERNS) {
    if (pattern.regex.test(nonCommentYaml)) {
      errors.push(`Detected potential hardcoded secret (${pattern.label}). Use \${{ secrets.* }} instead.`);
    }
  }

  let hasTier1Ubuntu = false;
  let hasTier2ExpectedRunner = false;
  let hasReleaseIpaJob = false;
  let hasPublishPreviewStep = false;

  for (const [jobId, rawJob] of Object.entries(jobs)) {
    jobsList.push(jobId);
    if (!isRecord(rawJob)) {
      errors.push(`Job \`${jobId}\` must be a mapping object.`);
      continue;
    }
    const job = rawJob as WorkflowJob;
    const runsOn = getRunsOnList(job);
    const steps = Array.isArray(job.steps) ? job.steps : [];

    if (typeof job.if === 'string' && SECRETS_IN_IF_RE.test(job.if)) {
      errors.push(
        `Job \`${jobId}\` references \`secrets.*\` inside \`if:\`, which is unsupported in GitHub Actions expressions. Pass secrets via \`env:\` instead.`,
      );
    }

    if (runsOn.length === 0) {
      errors.push(`Job \`${jobId}\` must specify \`runs-on\`.`);
    }

    // Every job must set up Bun via oven-sh/setup-bun@v2 and avoid node/npm/npx
    const hasSetupBun = steps.some(
      (step) => typeof step.uses === 'string' && step.uses.trim() === 'oven-sh/setup-bun@v2',
    );
    if (!hasSetupBun) {
      errors.push(`Job \`${jobId}\` must include \`uses: oven-sh/setup-bun@v2\`.`);
    }

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      const stepLabel = step.name ?? `#${i + 1}`;
      if (typeof step.if === 'string' && SECRETS_IN_IF_RE.test(step.if)) {
        errors.push(
          `Job \`${jobId}\` step "${stepLabel}" references \`secrets.*\` inside \`if:\`, which is unsupported in GitHub Actions expressions. Pass secrets via \`env:\` instead.`,
        );
      }

      const runText = typeof step.run === 'string' ? step.run : '';
      if (runText) {
        const jsToolMatch = runText.match(DISALLOWED_JS_TOOL_RE);
        if (jsToolMatch) {
          errors.push(
            `Job \`${jobId}\` step "${stepLabel}" violates Bun-only hygiene by invoking \`${jsToolMatch[1]}\`.`,
          );
        }
        const untrustedMatch = runText.match(UNTRUSTED_RUN_CONTEXT_RE);
        if (untrustedMatch) {
          errors.push(
            `Job \`${jobId}\` step "${stepLabel}" interpolates untrusted GitHub context \`${untrustedMatch[0]}\` directly in \`run:\` (shell injection risk). Pass it via step \`env:\` instead.`,
          );
        }
      }
    }

    const combinedText = collectWorkflowText(job);

    // Tier 1 check
    if (jobId === 'zero-vm-checks' || (runsOn.includes('ubuntu-latest') && /openpeach test/.test(combinedText))) {
      hasTier1Ubuntu = true;
      if (!runsOn.includes('ubuntu-latest')) {
        errors.push(`Tier 1 job \`${jobId}\` must run on \`ubuntu-latest\`.`);
      }
      if (!/bunx\s+@openpeach\/cli\s+test/.test(combinedText)) {
        errors.push(`Tier 1 job \`${jobId}\` must run \`bunx @openpeach/cli test\`.`);
      }
      if (!/bunx\s+@openpeach\/cli\s+build/.test(combinedText)) {
        errors.push(`Tier 1 job \`${jobId}\` must run \`bunx @openpeach/cli build\`.`);
      }
      if (MACOS_ONLY_TOOL_RE.test(combinedText)) {
        errors.push(`Tier 1 job \`${jobId}\` must never invoke macOS-only tools (\`xcodebuild\`/\`simctl\`).`);
      }
      if (/bunx\s+@openpeach\/cli\s+share\b/.test(combinedText) && combinedText.includes('--update-manifest')) {
        hasPublishPreviewStep = true;
      }
    }

    // Tier 2 native verification job check
    if (jobId === 'native-ios-verify' || /openpeach\s+verify\b/.test(combinedText)) {
      if (options.provider === 'xenoci') {
        if (runsOn.includes('xenoci')) {
          hasTier2ExpectedRunner = true;
        } else {
          errors.push(`Tier 2 job \`${jobId}\` for provider \`xenoci\` must use \`runs-on: xenoci\`.`);
        }
      } else if (options.provider === 'byo') {
        if (runsOn.includes('ubuntu-latest')) {
          hasTier2ExpectedRunner = true;
        } else {
          errors.push(`Tier 2 job \`${jobId}\` for provider \`byo\` must use \`runs-on: ubuntu-latest\`.`);
        }
        if (!combinedText.includes('secrets.OPENPEACH_REMOTE_URL')) {
          errors.push(`Tier 2 job \`${jobId}\` for provider \`byo\` must reference \`secrets.OPENPEACH_REMOTE_URL\`.`);
        }
        if (!combinedText.includes('secrets.OPENPEACH_WORKER_TOKEN')) {
          errors.push(`Tier 2 job \`${jobId}\` for provider \`byo\` must reference \`secrets.OPENPEACH_WORKER_TOKEN\`.`);
        }
      } else if (options.provider === 'github-macos') {
        if (runsOn.includes('macos-15')) {
          hasTier2ExpectedRunner = true;
        } else {
          errors.push(`Tier 2 job \`${jobId}\` for provider \`github-macos\` must use \`runs-on: macos-15\`.`);
        }
      }
    }

    // Release IPA job check
    if (jobId === 'release-ipa' || /xcodebuild\s+archive/.test(combinedText)) {
      hasReleaseIpaJob = true;
      if (!job.if || !job.if.includes('workflow_dispatch')) {
        errors.push(`Release IPA job \`${jobId}\` must be gated with an \`if\` condition (e.g. \`workflow_dispatch\` / tags).`);
      }
      if (!/xcodebuild\s+archive/.test(combinedText) || !/-exportArchive/.test(combinedText)) {
        errors.push(`Release IPA job \`${jobId}\` must run both \`xcodebuild archive\` and \`xcodebuild -exportArchive\`.`);
      }
      if (!combinedText.includes('secrets.APPLE_CERT_P12_BASE64')) {
        errors.push(`Release IPA job \`${jobId}\` must reference \`secrets.APPLE_CERT_P12_BASE64\`.`);
      }
      if (!combinedText.includes('secrets.APPLE_PROVISIONING_PROFILE_BASE64')) {
        errors.push(`Release IPA job \`${jobId}\` must reference \`secrets.APPLE_PROVISIONING_PROFILE_BASE64\`.`);
      }
      if (options.provider === 'xenoci' && !runsOn.includes('xenoci')) {
        errors.push(`Release IPA job \`${jobId}\` for provider \`xenoci\` must use \`runs-on: xenoci\`.`);
      } else if (options.provider === 'github-macos' && !runsOn.includes('macos-15')) {
        errors.push(`Release IPA job \`${jobId}\` for provider \`github-macos\` must use \`runs-on: macos-15\`.`);
      }
    }
  }

  if (!hasTier1Ubuntu) {
    errors.push('Workflow must include a Tier 1 `ubuntu-latest` Zero-VM checks job.');
  }

  if (!hasTier2ExpectedRunner) {
    errors.push(
      `Workflow must include a Tier 2 \`native-ios-verify\` job configured for provider \`${options.provider}\`.`,
    );
  }

  if (options.releaseIpa && !hasReleaseIpaJob) {
    errors.push('Workflow with `releaseIpa: true` must include a gated `release-ipa` job.');
  } else if (!options.releaseIpa && hasReleaseIpaJob) {
    errors.push('Workflow with `releaseIpa: false` must not include a `release-ipa` job.');
  }

  if (options.publishPreview === true && !hasPublishPreviewStep) {
    errors.push(
      'Workflow with `publishPreview: true` must include a Tier-1 `bunx @openpeach/cli share ... --update-manifest` step.',
    );
  } else if (options.publishPreview === false && hasPublishPreviewStep) {
    errors.push(
      'Workflow with `publishPreview: false` must not include a Tier-1 preview publish step.',
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    jobs: jobsList,
    referencedSecrets: [...referencedSecretsSet].sort(),
    parsed: parsedRaw,
  };
}

/**
 * Executes `openpeach init-ci` and returns a process exit code:
 *   0 — workflow generated/printed (or `--help`)
 *   2 — invalid arguments, overwrite refused without `--force`, or validation failure
 */
export async function runInitCiCommand(
  cliArgs: string[],
  deps: InitCiCommandDeps = {},
): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));

  let parsed: ParsedInitCiArgs;
  try {
    parsed = parseInitCiArgs(cliArgs, cwd);
  } catch (err) {
    if (err instanceof InitCiCommandError) {
      stderr(`Error: ${err.message}`);
      return err.exitCode;
    }
    stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }

  if (parsed.help) {
    stdout(INIT_CI_USAGE);
    return 0;
  }

  const relativeProjectDir = path.relative(cwd, parsed.projectDir) || '.';
  const yamlText = generateWorkflowYaml({
    provider: parsed.provider,
    releaseIpa: parsed.releaseIpa,
    publishPreview: parsed.publishPreview,
    aiPrDemo: parsed.aiPrDemo,
    projectDir: relativeProjectDir === '' ? '.' : relativeProjectDir,
  });

  const validation = validateGeneratedWorkflowYaml(yamlText, {
    provider: parsed.provider,
    releaseIpa: parsed.releaseIpa,
    publishPreview: parsed.publishPreview,
    aiPrDemo: parsed.aiPrDemo,
  });
  if (!validation.valid) {
    stderr(`Error: Generated workflow failed validation:\n- ${validation.errors.join('\n- ')}`);
    return 2;
  }

  if (parsed.dryRun) {
    stdout(yamlText);
    return 0;
  }

  if (fs.existsSync(parsed.outPath) && !parsed.force) {
    stderr(
      `Error: Workflow already exists at ${parsed.outPath}. Pass --force to overwrite.`,
    );
    return 2;
  }

  fs.mkdirSync(path.dirname(parsed.outPath), { recursive: true });
  fs.writeFileSync(parsed.outPath, yamlText, 'utf8');

  const displayPath = path.relative(cwd, parsed.outPath) || parsed.outPath;
  stdout(`Wrote 2-tier GitHub Actions workflow (${parsed.provider}) to ${displayPath}`);
  if (parsed.provider === 'xenoci') {
    stdout('Next step (XenoCI): connect your repo with `box ci connect --personal` (or `--org`).');
  } else if (parsed.provider === 'byo') {
    stdout('Next step (BYO Mac): set repository secrets OPENPEACH_REMOTE_URL and OPENPEACH_WORKER_TOKEN.');
  }
  return 0;
}
