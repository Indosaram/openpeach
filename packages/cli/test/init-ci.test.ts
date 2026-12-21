import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_INIT_CI_OUT,
  INIT_CI_USAGE,
  InitCiCommandError,
  generateWorkflowYaml,
  parseInitCiArgs,
  runInitCiCommand,
  validateGeneratedWorkflowYaml,
  type InitCiProvider,
} from '../src/commands/init-ci.ts';

describe('openpeach init-ci — argument parsing', () => {
  test('uses sensible defaults when no flags are provided', () => {
    const cwd = '/tmp/my-app';
    const parsed = parseInitCiArgs([], cwd);
    expect(parsed.help).toBe(false);
    expect(parsed.provider).toBe('xenoci');
    expect(parsed.projectDir).toBe(path.resolve(cwd));
    expect(parsed.outPath).toBe(path.resolve(cwd, DEFAULT_INIT_CI_OUT));
    expect(parsed.releaseIpa).toBe(false);
    expect(parsed.force).toBe(false);
    expect(parsed.dryRun).toBe(false);
  });

  test('parses all flags in space-separated and equals-separated forms', () => {
    const cwd = '/tmp/workspace';
    const parsed = parseInitCiArgs(
      [
        '--provider=byo',
        '--out',
        'custom/ci.yml',
        '--project-dir=apps/mobile',
        '--release-ipa',
        '--force',
        '--dry-run',
      ],
      cwd,
    );
    expect(parsed.provider).toBe('byo');
    expect(parsed.outPath).toBe(path.resolve(cwd, 'custom/ci.yml'));
    expect(parsed.projectDir).toBe(path.resolve(cwd, 'apps/mobile'));
    expect(parsed.releaseIpa).toBe(true);
    expect(parsed.force).toBe(true);
    expect(parsed.dryRun).toBe(true);
  });

  test('rejects unknown provider with exit code 2', () => {
    let caught: unknown;
    try {
      parseInitCiArgs(['--provider', 'foo']);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(InitCiCommandError);
    expect((caught as InitCiCommandError).exitCode).toBe(2);
    expect((caught as InitCiCommandError).message).toContain('Invalid --provider "foo"');
    expect((caught as InitCiCommandError).message).toContain('Usage:');
  });

  test('rejects missing option value and unknown flags with exit code 2', () => {
    expect(() => parseInitCiArgs(['--provider'])).toThrow(InitCiCommandError);
    expect(() => parseInitCiArgs(['--out'])).toThrow(InitCiCommandError);
    expect(() => parseInitCiArgs(['--project-dir'])).toThrow(InitCiCommandError);
    expect(() => parseInitCiArgs(['--bogus'])).toThrow(InitCiCommandError);
  });
});

describe('openpeach init-ci — YAML generation & validation', () => {
  const providers: InitCiProvider[] = ['xenoci', 'byo', 'github-macos'];

  for (const provider of providers) {
    test(`generates valid 2-tier workflow for provider=${provider} (releaseIpa=false)`, () => {
      const yaml = generateWorkflowYaml({ provider, releaseIpa: false });
      const result = validateGeneratedWorkflowYaml(yaml, { provider, releaseIpa: false });

      expect(result.errors).toEqual([]);
      expect(result.valid).toBe(true);
      expect(result.jobs).toEqual(['zero-vm-checks', 'native-ios-verify']);
      expect(yaml).toContain('oven-sh/setup-bun@v2');
      expect(yaml).toContain('bunx @openpeach/cli test .');
      expect(yaml).toContain('bunx @openpeach/cli build .');
    });

    test(`generates valid 2-tier workflow for provider=${provider} (releaseIpa=true)`, () => {
      const yaml = generateWorkflowYaml({ provider, releaseIpa: true });
      const result = validateGeneratedWorkflowYaml(yaml, { provider, releaseIpa: true });

      expect(result.errors).toEqual([]);
      expect(result.valid).toBe(true);
      expect(result.jobs).toEqual(['zero-vm-checks', 'native-ios-verify', 'release-ipa']);
      expect(result.referencedSecrets).toContain('APPLE_CERT_P12_BASE64');
      expect(result.referencedSecrets).toContain('APPLE_PROVISIONING_PROFILE_BASE64');
      expect(yaml).toContain('xcodebuild archive');
      expect(yaml).toContain('xcodebuild -exportArchive');
    });
  }

  test('xenoci workflow includes runs-on: xenoci, box ci connect comment, and neutral sponsor note', () => {
    const yaml = generateWorkflowYaml({ provider: 'xenoci', releaseIpa: false });
    expect(yaml).toContain('runs-on: xenoci');
    expect(yaml).toContain('box ci connect');
    expect(yaml).toContain('Sponsor note:');
    expect(yaml).toContain('Zero lock-in');
  });

  test('byo workflow runs Tier 2 on ubuntu-latest with remote URL and worker token secrets', () => {
    const yaml = generateWorkflowYaml({ provider: 'byo', releaseIpa: false });
    const result = validateGeneratedWorkflowYaml(yaml, { provider: 'byo', releaseIpa: false });
    expect(result.valid).toBe(true);
    expect(result.referencedSecrets).toEqual(['OPENPEACH_REMOTE_URL', 'OPENPEACH_WORKER_TOKEN']);
    expect(yaml).toContain('--remote "${{ secrets.OPENPEACH_REMOTE_URL }}"');
    expect(yaml).toContain('--token "${{ secrets.OPENPEACH_WORKER_TOKEN }}"');
  });

  test('github-macos workflow uses runs-on: macos-15', () => {
    const yaml = generateWorkflowYaml({ provider: 'github-macos', releaseIpa: false });
    expect(yaml).toContain('runs-on: macos-15');
  });

  test('forwards custom projectDir into openpeach commands', () => {
    const yaml = generateWorkflowYaml({
      provider: 'xenoci',
      projectDir: 'apps/mobile',
      releaseIpa: false,
    });
    expect(yaml).toContain('bunx @openpeach/cli test apps/mobile');
    expect(yaml).toContain('bunx @openpeach/cli build apps/mobile');
    expect(yaml).toContain('bunx @openpeach/cli verify apps/mobile --native');
    const result = validateGeneratedWorkflowYaml(yaml, { provider: 'xenoci', releaseIpa: false });
    expect(result.valid).toBe(true);
  });

  test('validator rejects invalid YAML syntax', () => {
    const res = validateGeneratedWorkflowYaml('name: [unclosed', { provider: 'xenoci' });
    expect(res.valid).toBe(false);
    expect(res.errors[0]).toContain('YAML syntax error');
  });

  test('validator rejects node/npm/npx commands in Tier 1', () => {
    const yaml = generateWorkflowYaml({ provider: 'xenoci' }).replace(
      'bunx @openpeach/cli test .',
      'npx openpeach test .',
    );
    const res = validateGeneratedWorkflowYaml(yaml, { provider: 'xenoci' });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes('Bun-only hygiene'))).toBe(true);
  });

  test('validator rejects mismatched runs-on for provider', () => {
    const yaml = generateWorkflowYaml({ provider: 'github-macos' });
    const res = validateGeneratedWorkflowYaml(yaml, { provider: 'xenoci' });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes('runs-on: xenoci'))).toBe(true);
  });

  test('validator rejects hardcoded tokens and malformed secret references', () => {
    const withHardcodedToken = generateWorkflowYaml({ provider: 'byo' }).replace(
      '"${{ secrets.OPENPEACH_WORKER_TOKEN }}"',
      '"super-secret-plaintext-token-123"',
    );
    const resHardcoded = validateGeneratedWorkflowYaml(withHardcodedToken, { provider: 'byo' });
    expect(resHardcoded.valid).toBe(false);
    expect(resHardcoded.errors.some((e) => e.includes('hardcoded secret'))).toBe(true);

    const withBadSecretName = generateWorkflowYaml({ provider: 'byo' }).replace(
      'secrets.OPENPEACH_WORKER_TOKEN',
      'secrets.bad-secret-name',
    );
    const resBadSecret = validateGeneratedWorkflowYaml(withBadSecretName, { provider: 'byo' });
    expect(resBadSecret.valid).toBe(false);
    expect(resBadSecret.errors.some((e) => e.includes('Invalid GitHub Actions secret identifier'))).toBe(true);
  });

  test('validator enforces releaseIpa presence/absence accurately', () => {
    const withoutIpa = generateWorkflowYaml({ provider: 'xenoci', releaseIpa: false });
    const resMissingIpa = validateGeneratedWorkflowYaml(withoutIpa, {
      provider: 'xenoci',
      releaseIpa: true,
    });
    expect(resMissingIpa.valid).toBe(false);
    expect(resMissingIpa.errors.some((e) => e.includes('release-ipa'))).toBe(true);

    const withIpa = generateWorkflowYaml({ provider: 'xenoci', releaseIpa: true });
    const resUnexpectedIpa = validateGeneratedWorkflowYaml(withIpa, {
      provider: 'xenoci',
      releaseIpa: false,
    });
    expect(resUnexpectedIpa.valid).toBe(false);
    expect(resUnexpectedIpa.errors.some((e) => e.includes('release-ipa'))).toBe(true);
  });
});

describe('openpeach init-ci — runInitCiCommand CLI execution', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-init-ci-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('--help prints usage and returns exit code 0', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInitCiCommand(['--help'], {
      cwd: tmpDir,
      stdout: (l) => out.push(l),
      stderr: (l) => err.push(l),
    });
    expect(code).toBe(0);
    expect(out.join('\n')).toBe(INIT_CI_USAGE);
    expect(err).toEqual([]);
  });

  test('--dry-run prints generated YAML to stdout without creating files', async () => {
    const out: string[] = [];
    const outPath = path.join(tmpDir, '.github/workflows/openpeach.yml');
    const code = await runInitCiCommand(['--provider', 'xenoci', '--release-ipa', '--dry-run'], {
      cwd: tmpDir,
      stdout: (l) => out.push(l),
      stderr: () => {},
    });
    expect(code).toBe(0);
    expect(fs.existsSync(outPath)).toBe(false);

    const yaml = out.join('\n');
    const validation = validateGeneratedWorkflowYaml(yaml, {
      provider: 'xenoci',
      releaseIpa: true,
    });
    expect(validation.valid).toBe(true);
  });

  test('writes workflow file on happy path and refuses overwrite without --force (exit code 2)', async () => {
    const outPath = path.join(tmpDir, 'openpeach.yml');
    const stdout1: string[] = [];
    const code1 = await runInitCiCommand(
      ['--provider', 'xenoci', '--release-ipa', '--out', outPath],
      {
        cwd: tmpDir,
        stdout: (l) => stdout1.push(l),
        stderr: () => {},
      },
    );
    expect(code1).toBe(0);
    expect(fs.existsSync(outPath)).toBe(true);

    const written = fs.readFileSync(outPath, 'utf8');
    const validation = validateGeneratedWorkflowYaml(written, {
      provider: 'xenoci',
      releaseIpa: true,
    });
    expect(validation.valid).toBe(true);

    // Sentinel modification to verify no clobber on second run without --force
    const sentinel = '# user customized workflow\n';
    fs.writeFileSync(outPath, sentinel, 'utf8');

    const stderr2: string[] = [];
    const code2 = await runInitCiCommand(['--provider', 'byo', '--out', outPath], {
      cwd: tmpDir,
      stdout: () => {},
      stderr: (l) => stderr2.push(l),
    });
    expect(code2).toBe(2);
    expect(stderr2.join('\n')).toContain('--force');
    expect(fs.readFileSync(outPath, 'utf8')).toBe(sentinel);

    // Overwrite succeeds with --force
    const code3 = await runInitCiCommand(['--provider', 'byo', '--out', outPath, '--force'], {
      cwd: tmpDir,
      stdout: () => {},
      stderr: () => {},
    });
    expect(code3).toBe(0);
    const overwritten = fs.readFileSync(outPath, 'utf8');
    expect(validateGeneratedWorkflowYaml(overwritten, { provider: 'byo', releaseIpa: false }).valid).toBe(true);
  });

  test('invalid --provider returns exit code 2 with usage help', async () => {
    const stderr: string[] = [];
    const code = await runInitCiCommand(['--provider', 'foo'], {
      cwd: tmpDir,
      stdout: () => {},
      stderr: (l) => stderr.push(l),
    });
    expect(code).toBe(2);
    expect(stderr.join('\n')).toContain('Invalid --provider "foo"');
    expect(stderr.join('\n')).toContain('Usage:');
  });
});
