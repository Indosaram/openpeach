import { describe, expect, test } from 'bun:test';
import {
  INIT_CI_USAGE,
  generateWorkflowYaml,
  parseInitCiArgs,
  runInitCiCommand,
  validateGeneratedWorkflowYaml,
  type InitCiProvider,
} from '../src/commands/init-ci.ts';

describe('openpeach init-ci — workflow_dispatch inputs & --publish-preview', () => {
  test('parses --publish-preview and documents it in INIT_CI_USAGE', () => {
    const defaultParsed = parseInitCiArgs([], '/tmp/repo');
    expect(defaultParsed.publishPreview).toBe(false);

    const enabledParsed = parseInitCiArgs(
      ['--provider', 'xenoci', '--publish-preview', '--project-dir', 'apps/mobile', '--dry-run'],
      '/tmp/repo',
    );
    expect(enabledParsed.publishPreview).toBe(true);
    expect(enabledParsed.provider).toBe('xenoci');
    expect(enabledParsed.dryRun).toBe(true);
    expect(INIT_CI_USAGE).toContain('--publish-preview');
  });

  test('init-ci --provider xenoci --publish-preview --project-dir apps/mobile --dry-run generates injection-safe YAML with wired inputs', async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];

    const exitCode = await runInitCiCommand(
      [
        '--provider',
        'xenoci',
        '--publish-preview',
        '--project-dir',
        'apps/mobile',
        '--dry-run',
      ],
      {
        cwd: '/tmp/workspace',
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      },
    );

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);

    const yaml = stdout.join('\n');
    const validation = validateGeneratedWorkflowYaml(yaml, {
      provider: 'xenoci',
      releaseIpa: false,
      publishPreview: true,
    });
    expect(validation.errors).toEqual([]);
    expect(validation.valid).toBe(true);

    // Typed workflow_dispatch inputs
    const parsed = validation.parsed as Record<string, any>;
    const inputs = parsed.on.workflow_dispatch.inputs;
    expect(inputs.device.type).toBe('choice');
    expect(inputs.device.default).toBe('iphone-17-pro');
    expect(inputs.device.options).toEqual(['iphone-17-pro', 'iphone-12-pro', 'ipad-pro-11', 'pixel-9']);

    expect(inputs.backend.type).toBe('choice');
    expect(inputs.backend.default).toBe('auto');
    expect(inputs.backend.options).toEqual(['auto', 'xenoci', 'remote', 'local']);

    expect(inputs.publish_preview.type).toBe('boolean');
    expect(inputs.publish_preview.default).toBe(true);

    // Tier-1 and Tier-2 wiring via step env
    const tier1Steps = parsed.jobs['zero-vm-checks'].steps as Array<Record<string, any>>;
    const testStep = tier1Steps.find((s) => typeof s.run === 'string' && s.run.includes('@openpeach/cli test'));
    const buildStep = tier1Steps.find((s) => typeof s.run === 'string' && s.run.includes('@openpeach/cli build'));
    const publishStep = tier1Steps.find((s) => typeof s.run === 'string' && s.run.includes('@openpeach/cli share'));

    expect(testStep?.env?.OP_DEVICE).toBe("${{ inputs.device || 'iphone-17-pro' }}");
    expect(testStep?.run).toContain('--device "$OP_DEVICE"');
    expect(buildStep?.env?.OP_DEVICE).toBe("${{ inputs.device || 'iphone-17-pro' }}");
    expect(buildStep?.run).toContain('--device "$OP_DEVICE"');

    // Publish preview step checks
    expect(publishStep).toBeDefined();
    expect(publishStep?.if).toBe(
      "${{ github.event_name != 'workflow_dispatch' || inputs.publish_preview != false }}",
    );
    expect(publishStep?.if).not.toContain('secrets.');
    expect(publishStep?.env?.OP_DIST_DIR).toBe('apps/mobile/dist-openpeach');
    expect(publishStep?.env?.OPENPEACH_PREVIEW_BUCKET).toBe('${{ secrets.OPENPEACH_PREVIEW_BUCKET }}');
    expect(publishStep?.env?.OPENPEACH_PREVIEW_ENDPOINT).toBe('${{ secrets.OPENPEACH_PREVIEW_ENDPOINT }}');
    expect(publishStep?.env?.OPENPEACH_PREVIEW_PUBLIC_URL).toBe('${{ secrets.OPENPEACH_PREVIEW_PUBLIC_URL }}');
    expect(publishStep?.env?.AWS_ACCESS_KEY_ID).toBe('${{ secrets.OPENPEACH_PREVIEW_ACCESS_KEY_ID }}');
    expect(publishStep?.env?.AWS_SECRET_ACCESS_KEY).toBe('${{ secrets.OPENPEACH_PREVIEW_SECRET_ACCESS_KEY }}');
    expect(publishStep?.env?.OP_REPO_NAME).toBe('${{ github.event.repository.name }}');
    expect(publishStep?.env?.OP_BRANCH_NAME).toBe('${{ github.head_ref || github.ref_name }}');
    expect(publishStep?.env?.OP_COMMIT_SHA).toBe('${{ github.sha }}');

    expect(publishStep?.run).toContain('if [ -z "$OPENPEACH_PREVIEW_BUCKET" ]; then exit 0; fi');
    expect(publishStep?.run).toContain(
      'bunx @openpeach/cli share "$OP_DIST_DIR" --upload r2 --bucket "$OPENPEACH_PREVIEW_BUCKET" --endpoint "$OPENPEACH_PREVIEW_ENDPOINT" --public-url "$OPENPEACH_PREVIEW_PUBLIC_URL" --update-manifest --project "$OP_REPO_NAME" --branch "$OP_BRANCH_NAME" --commit "$OP_COMMIT_SHA"',
    );
    expect(publishStep?.run).not.toContain('github.head_ref');

    // Tier-2 wiring
    const tier2Steps = parsed.jobs['native-ios-verify'].steps as Array<Record<string, any>>;
    const verifyStep = tier2Steps.find((s) => typeof s.run === 'string' && s.run.includes('@openpeach/cli verify'));
    expect(verifyStep?.env?.OP_DEVICE).toBe("${{ inputs.device || 'iphone-17-pro' }}");
    expect(verifyStep?.env?.OP_BACKEND).toBe("${{ inputs.backend || 'local' }}");
    expect(verifyStep?.run).toContain('--backend "$OP_BACKEND" --device "$OP_DEVICE"');
  });

  test('resolves OP_DIST_DIR to dist-openpeach when projectDir is root "." across all providers', () => {
    const providers: InitCiProvider[] = ['xenoci', 'byo', 'github-macos'];
    for (const provider of providers) {
      const yaml = generateWorkflowYaml({
        provider,
        publishPreview: true,
        projectDir: '.',
      });
      const validation = validateGeneratedWorkflowYaml(yaml, {
        provider,
        publishPreview: true,
      });
      expect(validation.errors).toEqual([]);
      expect(validation.valid).toBe(true);
      expect(yaml).toContain('OP_DIST_DIR: dist-openpeach');
    }
  });

  test('validator rejects secrets.* inside step or job if: expressions', () => {
    const baseYaml = generateWorkflowYaml({ provider: 'xenoci', publishPreview: true });

    const withSecretInStepIf = baseYaml.replace(
      "if: ${{ github.event_name != 'workflow_dispatch' || inputs.publish_preview != false }}",
      "if: ${{ secrets.OPENPEACH_PREVIEW_BUCKET != '' }}",
    );
    const stepRes = validateGeneratedWorkflowYaml(withSecretInStepIf, {
      provider: 'xenoci',
      publishPreview: true,
    });
    expect(stepRes.valid).toBe(false);
    expect(stepRes.errors.some((e) => e.includes('secrets.*') && e.includes('if:'))).toBe(true);

    const withSecretInJobIf = baseYaml.replace(
      "if: github.event_name == 'push' || github.event_name == 'workflow_dispatch' || contains(github.event.pull_request.labels.*.name, 'run-native-verify')",
      "if: secrets.OPENPEACH_WORKER_TOKEN != ''",
    );
    const jobRes = validateGeneratedWorkflowYaml(withSecretInJobIf, {
      provider: 'xenoci',
      publishPreview: true,
    });
    expect(jobRes.valid).toBe(false);
    expect(jobRes.errors.some((e) => e.includes('secrets.*') && e.includes('if:'))).toBe(true);
  });

  test('validator rejects raw ${{ github.head_ref }} interpolation inside run:', () => {
    const baseYaml = generateWorkflowYaml({ provider: 'xenoci', publishPreview: true });
    const injected = baseYaml.replace(
      '--branch "$OP_BRANCH_NAME"',
      '--branch "${{ github.head_ref }}"',
    );
    const res = validateGeneratedWorkflowYaml(injected, {
      provider: 'xenoci',
      publishPreview: true,
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes('github.head_ref') && e.includes('run:'))).toBe(true);
  });

  test('validator enforces publishPreview presence and absence', () => {
    const withoutPublish = generateWorkflowYaml({ provider: 'xenoci', publishPreview: false });
    const missingRes = validateGeneratedWorkflowYaml(withoutPublish, {
      provider: 'xenoci',
      publishPreview: true,
    });
    expect(missingRes.valid).toBe(false);
    expect(missingRes.errors.some((e) => e.includes('publishPreview: true'))).toBe(true);

    const withPublish = generateWorkflowYaml({ provider: 'xenoci', publishPreview: true });
    const unexpectedRes = validateGeneratedWorkflowYaml(withPublish, {
      provider: 'xenoci',
      publishPreview: false,
    });
    expect(unexpectedRes.valid).toBe(false);
    expect(unexpectedRes.errors.some((e) => e.includes('publishPreview: false'))).toBe(true);
  });
});
