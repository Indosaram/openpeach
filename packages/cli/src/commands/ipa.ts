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
  createIpaInteractiveSession,
  runIpaTest,
  type IpaTestReport,
  type RequestedIpaMode,
} from '../../../qa/src/ipa-runner.ts';
import {
  describeScene,
  executeAgentAction,
  formatActionResult,
  formatDescribeCompact,
  type AgentActionKind,
  type AgentSession,
} from './agent.ts';
import { injectCapacitorShimIntoHtml, rewriteSafeAreaEnv } from '../../../capacitor/src/bridge-shim.ts';
import {
  buildAccessibilityTree,
  resolveWebPublicDir,
  type DevicePreset,
} from '../../../core/src/index.ts';
import { encodeSceneDiff } from '../../../streaming/src/index.ts';
import { refuseForeignRequest } from '../request-guard.ts';

const VALID_MODES = new Set<RequestedIpaMode>([
  'auto',
  'skia',
  'hermes',
  'webview',
  'native-zero-vm',
  'simulator',
  'device',
  'audit',
]);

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
    if (a.toLowerCase().endsWith('.ipa') || a.toLowerCase().endsWith('.app')) {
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

export async function runIpaOpenCommand(
  ipaPath: string,
  args: string[],
  devicePreset: DevicePreset,
  port: number
): Promise<number> {
  const info = inspectIpa(ipaPath);
  const fw = info.payload.framework;
  const isBrowserRunnable =
    (fw === 'react-native' && info.payload.rnBundleFormat === 'plain-js') ||
    ((fw === 'capacitor' || fw === 'cordova') && Boolean(info.payload.webBundleDir));
  if (isBrowserRunnable) {
    await runIpaLiveServer(ipaPath, { port, devicePreset });
    return 0;
  }
  const report = await runIpaTest(ipaPath, {
    device: devicePreset,
    mode: 'auto',
    keepRunning: true,
    openGui: !args.includes('--headless'),
    screenshotOutPath: parseFlag(args, '--screenshot'),
  });
  if (args.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatIpaTestSummary(report));
  }
  return report.passed ? 0 : 1;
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
    console.error(`Error: Invalid --mode "${rawMode}". Expected one of: auto, skia, webview, simulator, device, audit.`);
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
          `  Assets:       icons=${info.payload.appIcons.length}, Assets.car=${info.payload.assetsCarInfo ? `yes (${info.payload.assetsCarInfo.assetCount} items)` : info.payload.hasAssetsCar}, LaunchScreen=${Boolean(info.payload.launchStoryboardPath)}, signed=${info.payload.hasCodeSignature}`,
          ...(info.payload.hermesInfo
            ? [
                `  Hermes HBC:   v${info.payload.hermesInfo.version} (${info.payload.hermesInfo.functionCount} functions, ${info.payload.hermesInfo.stringCount} strings)`,
              ]
            : []),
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

export async function runIpaDescribeCommand(
  ipaPath: string,
  args: string[],
  devicePreset: DevicePreset
): Promise<number> {
  const json = args.includes('--json');
  const session = await createIpaInteractiveSession(ipaPath, { device: devicePreset });
  try {
    const adapterSession: AgentSession = {
      target: 'rn',
      appName: session.appName,
      device: session.device,
      projectDir: session.ipaPath,
      loop: session.loop,
      qa: session.qa,
      detox: session.detox,
      async reset() {},
    };
    const result = describeScene(adapterSession);
    if (json) {
      console.log(
        JSON.stringify(
          {
            ...result,
            ipaPath: session.ipaPath,
            bundleId: session.bundleId,
            framework: session.inspection.payload.framework,
            executionMode: session.executionMode,
          },
          null,
          2
        )
      );
    } else {
      console.log(formatDescribeCompact(result));
    }
    return 0;
  } catch (err) {
    console.error(`OpenPeach IPA Describe Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  } finally {
    session.cleanup();
  }
}

export async function runIpaDoCommand(
  ipaPath: string,
  args: string[],
  devicePreset: DevicePreset
): Promise<number> {
  const json = args.includes('--json');
  const value = parseFlag(args, '--value');
  const rawDeltaY = parseFlag(args, '--delta-y');
  const deltaY = rawDeltaY !== undefined ? Number(rawDeltaY) : undefined;

  // Extract positional action and target (skipping --flags and their values)
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith('-')) {
      if (
        a === '--ipa' ||
        a === '--device' ||
        a === '--target' ||
        a === '--project' ||
        a === '--value' ||
        a === '--delta-y'
      ) {
        i += 1;
      }
      continue;
    }
    if (a.toLowerCase().endsWith('.ipa')) continue;
    positionals.push(a);
  }

  const action = positionals[0]?.toLowerCase() as AgentActionKind | undefined;
  const target = positionals[1];
  if (!action || !['tap', 'type', 'scroll'].includes(action) || !target) {
    console.error('Usage: openpeach do <tap|type|scroll> <target> [--value <text>] --ipa <file.ipa> [--device <preset>] [--json]');
    return 2;
  }

  const session = await createIpaInteractiveSession(ipaPath, { device: devicePreset });
  try {
    const adapterSession: AgentSession = {
      target: 'rn',
      appName: session.appName,
      device: session.device,
      projectDir: session.ipaPath,
      loop: session.loop,
      qa: session.qa,
      detox: session.detox,
      async reset() {},
    };
    const result = await executeAgentAction(adapterSession, {
      action,
      target,
      value,
      deltaY: deltaY !== undefined && Number.isFinite(deltaY) ? deltaY : undefined,
    });
    if (json) {
      console.log(
        JSON.stringify(
          {
            ...result,
            ipaPath: session.ipaPath,
            executionMode: session.executionMode,
          },
          null,
          2
        )
      );
    } else {
      console.log(formatActionResult(result));
    }
    return 0;
  } catch (err) {
    console.error(`OpenPeach IPA Do Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  } finally {
    session.cleanup();
  }
}

const IPA_RUN_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
};

/**
 * Launches a live OpenPeach Browser Studio server for an arbitrary `.ipa` archive.
 * Serves Capacitor/Cordova web bundles via `/__ipa_webview__/` or live RN/Audit SceneTree via `/ws`.
 */
export async function runIpaLiveServer(
  ipaPath: string,
  options: { port: number; devicePreset: DevicePreset }
): Promise<void> {
  const session = await createIpaInteractiveSession(ipaPath, { device: options.devicePreset });
  const webPublicDir = resolveWebPublicDir();
  let streamSeq = 1;

  const isWebView = session.executionMode === 'webview-bundle' && session.webBundleDir;
  const pluginsConfig: Record<string, Record<string, unknown>> = {};
  if (session.capacitorConfigPath) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(session.capacitorConfigPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && 'plugins' in parsed) {
        const rawPlugins = (parsed as { plugins?: unknown }).plugins;
        if (rawPlugins && typeof rawPlugins === 'object' && !Array.isArray(rawPlugins)) {
          for (const [key, value] of Object.entries(rawPlugins)) {
            if (value && typeof value === 'object' && !Array.isArray(value)) {
              pluginsConfig[key] = value as Record<string, unknown>;
            }
          }
        }
      }
    } catch {
      // ignore
    }
  }

  const server = Bun.serve({
    port: options.port,
    hostname: '127.0.0.1',
    fetch(req, srv) {
      const refusal = refuseForeignRequest(req, { port: srv.port ?? options.port, bindHost: '127.0.0.1' });
      if (refusal) return refusal;
      const url = new URL(req.url);
      if (url.pathname === '/ws') {
        if (srv.upgrade(req)) return undefined;
        return new Response('WebSocket upgrade failed', { status: 400 });
      }
      if (url.pathname === '/api/health') {
        return Response.json({
          ok: true,
          mode: 'ipa',
          appName: session.appName,
          bundleId: session.bundleId,
          framework: session.inspection.payload.framework,
          executionMode: session.executionMode,
          device: session.device.id,
        });
      }
      if (url.pathname === '/api/run-config') {
        return Response.json({
          projectType: isWebView ? 'capacitor' : 'rn',
          framework: session.inspection.payload.framework,
          renderMode: isWebView ? 'webview' : 'scene',
          appName: session.appName,
          appId: session.bundleId ?? '',
          webviewUrl: isWebView ? '/__ipa_webview__/index.html' : null,
          device: session.device.id,
          ipaPath: session.ipaPath,
          executionMode: session.executionMode,
        });
      }
      if (isWebView && session.webBundleDir && url.pathname.startsWith('/__ipa_webview__')) {
        const sub = url.pathname.slice('/__ipa_webview__'.length) || '/index.html';
        let decodedSub: string;
        try {
          decodedSub = decodeURIComponent(sub);
        } catch {
          return new Response('Bad Request', { status: 400 });
        }
        if (decodedSub.includes('\0') || decodedSub.includes('\\')) {
          return new Response('Forbidden', { status: 403 });
        }
        const rel = decodedSub === '/' ? 'index.html' : decodedSub.replace(/^\/+/, '');
        if (/^[A-Za-z]:/.test(rel)) {
          return new Response('Forbidden', { status: 403 });
        }
        const resolved = path.resolve(session.webBundleDir, rel);
        const relCheck = path.relative(session.webBundleDir, resolved);
        if (relCheck === '..' || relCheck.startsWith('..' + path.sep) || path.isAbsolute(relCheck)) {
          return new Response('Forbidden', { status: 403 });
        }
        let targetFile = resolved;
        if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
          targetFile = path.join(session.webBundleDir, 'index.html');
        }
        if (!fs.existsSync(targetFile)) return new Response('Not Found', { status: 404 });
        const ext = path.extname(targetFile).toLowerCase();
        const ct = IPA_RUN_MIME[ext] ?? 'application/octet-stream';
        if (ext === '.html') {
          const injected = injectCapacitorShimIntoHtml(
            fs.readFileSync(targetFile, 'utf8'),
            {
              appId: session.bundleId ?? 'com.openpeach.ipa',
              appName: session.appName,
              platform: session.device.os === 'android' ? 'android' : 'ios',
              safeArea: session.device.safeArea,
              pluginsConfig,
            },
            true
          );
          return new Response(injected, { headers: { 'Content-Type': ct, 'Cache-Control': 'no-store' } });
        }
        const body =
          ext === '.css' || ext === '.js' || ext === '.mjs'
            ? rewriteSafeAreaEnv(fs.readFileSync(targetFile, 'utf8'))
            : fs.readFileSync(targetFile);
        return new Response(body, { headers: { 'Content-Type': ct, 'Cache-Control': 'no-store' } });
      }

      // Serve OpenPeach Browser Studio shell from packages/web/public
      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(url.pathname);
      } catch {
        return new Response('Bad Request', { status: 400 });
      }
      if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
        return new Response('Forbidden', { status: 403 });
      }
      const rel = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
      if (/^[A-Za-z]:/.test(rel)) {
        return new Response('Forbidden', { status: 403 });
      }
      const filePath = path.resolve(webPublicDir, rel);
      const webRelCheck = path.relative(webPublicDir, filePath);
      if (
        webRelCheck !== '..' &&
        !webRelCheck.startsWith('..' + path.sep) &&
        !path.isAbsolute(webRelCheck) &&
        fs.existsSync(filePath) &&
        fs.statSync(filePath).isFile()
      ) {
        const ext = path.extname(filePath).toLowerCase();
        return new Response(fs.readFileSync(filePath), {
          headers: { 'Content-Type': IPA_RUN_MIME[ext] ?? 'application/octet-stream' },
        });
      }
      return new Response('Not Found', { status: 404 });
    },
    websocket: {
      open(ws) {
        ws.send(
          JSON.stringify({
            type: 'target_changed',
            target: 'rn',
            appName: session.appName,
          })
        );
        const packet = encodeSceneDiff(null, session.loop.scene, {
          pathScheme: 'positional',
          seq: streamSeq++,
          frameNumber: session.loop.frameNumber,
          displayTimestampMs: session.loop.displayTimestampMs,
          sceneHash: session.loop.computeSceneHash(),
          sentAtMs: Date.now(),
          forceKeyframe: true,
          accessibilityTree: buildAccessibilityTree(session.loop.scene),
          springStates: session.loop.springs,
        });
        ws.send(JSON.stringify(packet));
      },
      message(ws, raw) {
        try {
          const msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
          if (msg.type === 'input' && msg.event) {
            session.loop.enqueueInput(msg.event);
            session.loop.step();
            const packet = encodeSceneDiff(null, session.loop.scene, {
              pathScheme: 'positional',
              seq: streamSeq++,
              frameNumber: session.loop.frameNumber,
              displayTimestampMs: session.loop.displayTimestampMs,
              sceneHash: session.loop.computeSceneHash(),
              sentAtMs: Date.now(),
              forceKeyframe: true,
              accessibilityTree: buildAccessibilityTree(session.loop.scene),
              springStates: session.loop.springs,
            });
            ws.send(JSON.stringify(packet));
          }
        } catch {
          // ignore malformed client messages
        }
      },
    },
  });

  const shutdown = () => {
    server.stop(true);
    session.cleanup();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  console.log(
    `OpenPeach IPA Run listening on http://127.0.0.1:${server.port} (app=${session.appName}, framework=${session.inspection.payload.framework}, mode=${session.executionMode}, device=${session.device.id})`
  );
}
