/**
 * @openpeach/cli — Arbitrary `.ipa` Inspection & Testing Commands
 *
 *   openpeach test <file.ipa> [--device <preset>] [--out <dir>] [--screenshot <file.png>] [--mode auto|skia|webview|simulator|audit] [--json]
 *   openpeach inspect <file.ipa> [--json]
 *   openpeach describe --ipa <file.ipa> [--device <preset>] [--json]
 *   openpeach screenshot --ipa <file.ipa> [--out <file.png>] [--device <preset>] [--base64]
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  IpaSecurityError,
  IpaValidationError,
  inspectIpa,
} from '../../../qa/src/ipa-loader.ts';
import {
  runIpaTest,
  type IpaTestReport,
  type RequestedIpaMode,
} from '../../../qa/src/ipa-runner.ts';
import type { DevicePreset } from '../../../core/src/index.ts';

const VALID_MODES = new Set<RequestedIpaMode>(['auto', 'skia', 'webview', 'simulator', 'audit']);

function parseFlag(args: string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === name && args[i + 1]) return args[i + 1];
    if (a.startsWith(`${name}=`)) return a.slice(name.length + 1);
  }
  return undefined;
}

/**
 * Extracts an `.ipa` path from CLI args (either `--ipa <path>` or a positional `*.ipa` argument).
 */
export function findIpaArg(args: string[]): string | null {
  const flagged = parseFlag(args, '--ipa');
  if (flagged) return flagged;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith('-')) {
      // Skip value of flags that take an argument
      if (
        a === '--device' ||
        a === '--target' ||
        a === '--out' ||
        a === '--screenshot' ||
        a === '--mode' ||
        a === '--scale' ||
        a === '--project'
      ) {
        i += 1;
      }
      continue;
    }
    if (a.toLowerCase().endsWith('.ipa')) {
      return a;
    }
  }
  return null;
}

function formatIpaTestSummary(report: IpaTestReport): string {
  const lines: string[] = [
    `OpenPeach IPA Test: ${report.passed ? 'PASS' : 'FAIL'}`,
    `  App:        ${report.appName}${report.bundleId ? ` (${report.bundleId})` : ''}${report.version ? ` v${report.version}` : ''}`,
    `  Framework:  ${report.framework}`,
    `  Mode:       ${report.executionMode}`,
    `  Device:     ${report.device} (${report.viewport.width}x${report.viewport.height}@${report.viewport.scale}x)`,
    `  Duration:   ${report.durationMs}ms`,
  ];
  if (report.domTitle) lines.push(`  DOM Title:  ${report.domTitle}`);
  if (report.nodeCount > 0) {
    lines.push(`  A11y Tree:  ${report.nodeCount} nodes (${report.interactiveCount} interactive)`);
  }
  if (report.screenshotPath) {
    lines.push(`  Screenshot: ${report.screenshotPath} (${report.screenshotBytes} bytes)`);
  }
  lines.push(`  Reason:     ${report.executionReason}`);
  lines.push('  Checks:');
  for (const c of report.checks) {
    const icon = c.status === 'pass' ? '[PASS]' : c.status === 'warn' ? '[WARN]' : '[FAIL]';
    lines.push(`    ${icon} ${c.name}: ${c.detail}`);
  }
  return lines.join('\n');
}

export async function runIpaTestCommand(
  ipaPath: string,
  args: string[],
  devicePreset: DevicePreset
): Promise<number> {
  const json = args.includes('--json');
  const outDir = parseFlag(args, '--out');
  const screenshotOutPath = parseFlag(args, '--screenshot');
  const rawMode = (parseFlag(args, '--mode') ?? 'auto').toLowerCase() as RequestedIpaMode;
  const rawScale = parseFlag(args, '--scale');
  const scale = rawScale ? Number(rawScale) : undefined;

  if (!VALID_MODES.has(rawMode)) {
    console.error(`Error: Invalid --mode "${rawMode}". Expected one of: auto, skia, webview, simulator, audit.`);
    return 2;
  }
  if (scale !== undefined && (!Number.isFinite(scale) || scale <= 0 || scale > 4)) {
    console.error(`Error: Invalid --scale "${rawScale}". Expected a number between 1 and 4.`);
    return 2;
  }

  try {
    const report = await runIpaTest(ipaPath, {
      device: devicePreset,
      mode: rawMode,
      outDir,
      screenshotOutPath,
      scale,
    });
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatIpaTestSummary(report));
    }
    return report.passed ? 0 : 1;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code =
      err instanceof IpaSecurityError || err instanceof IpaValidationError ? err.code : 'IPA_TEST_ERROR';
    if (json) {
      console.log(JSON.stringify({ passed: false, error: msg, code }, null, 2));
    } else {
      console.error(`OpenPeach IPA Test Error [${code}]: ${msg}`);
    }
    return 1;
  }
}

export function runIpaInspectCommand(ipaPath: string, args: string[]): number {
  const json = args.includes('--json');
  try {
    const info = inspectIpa(ipaPath);
    const { rawInfoPlist: _raw, ...cleanMeta } = info.metadata;
    const output = { ...info, metadata: cleanMeta };
    if (json) {
      console.log(JSON.stringify(output, null, 2));
    } else {
      const arch = info.machO
        ? `${info.machO.architectures.join(', ')} (${info.machO.platforms.join(', ')})`
        : 'none';
      console.log(
        [
          `OpenPeach IPA Inspect: ${info.appBundleName}`,
          `  Path:         ${info.ipaPath}`,
          `  Bundle ID:    ${cleanMeta.bundleId ?? 'unknown'}`,
          `  Name:         ${cleanMeta.displayName ?? cleanMeta.bundleName ?? 'unknown'}`,
          `  Version:      ${cleanMeta.version ?? 'n/a'} (build ${cleanMeta.buildVersion ?? 'n/a'})`,
          `  Min iOS:      ${cleanMeta.minimumOSVersion ?? 'n/a'}`,
          `  Framework:    ${info.payload.framework} (confidence=${info.payload.frameworkConfidence})`,
          `  Signals:      ${info.payload.frameworkSignals.join(', ') || 'none'}`,
          `  Mach-O:       ${arch} | encrypted=${info.machO?.isEncrypted ?? false} | simCompat=${info.machO?.isSimulatorCompatible ?? false}`,
          `  Archive:      ${(info.archiveSizeBytes / (1024 * 1024)).toFixed(2)} MB (${info.entryCount} entries, ${(info.uncompressedBytes / (1024 * 1024)).toFixed(2)} MB unpacked)`,
          `  Assets:       icons=${info.payload.appIcons.length}, Assets.car=${info.payload.hasAssetsCar}, LaunchScreen=${Boolean(info.payload.launchStoryboardPath)}, signed=${info.payload.hasCodeSignature}`,
        ].join('\n')
      );
    }
    return 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code =
      err instanceof IpaSecurityError || err instanceof IpaValidationError ? err.code : 'IPA_INSPECT_ERROR';
    if (json) {
      console.log(JSON.stringify({ ok: false, error: msg, code }, null, 2));
    } else {
      console.error(`OpenPeach IPA Inspect Error [${code}]: ${msg}`);
    }
    return 1;
  }
}

export async function runIpaScreenshotCommand(
  ipaPath: string,
  args: string[],
  devicePreset: DevicePreset
): Promise<number> {
  const outPath = parseFlag(args, '--out') ?? path.resolve('openpeach-ipa-screenshot.png');
  const base64 = args.includes('--base64');
  const report = await runIpaTest(ipaPath, {
    device: devicePreset,
    screenshotOutPath: outPath,
  });
  if (!report.passed || !report.screenshotPath || !fs.existsSync(report.screenshotPath)) {
    console.error(`Failed to capture IPA screenshot for ${ipaPath}`);
    return 1;
  }
  if (base64) {
    console.log(fs.readFileSync(report.screenshotPath).toString('base64'));
  } else {
    console.log(
      `Captured IPA screenshot (${report.executionMode}) -> ${report.screenshotPath} (${report.screenshotBytes} bytes)`
    );
  }
  return 0;
}
