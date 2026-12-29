/**
 * Opt-in manual verification script for real macOS APIs in openpeach-hermes-jsi-host.
 * DO NOT RUN automatically in CI or unit tests: this script intentionally opens
 * macOS NSOpenPanel, default browser, ASWebAuthenticationSession, WKWebView,
 * AVFoundation camera check, CoreAudio/NSSound, and NSHapticFeedbackManager.
 *
 * Usage (interactive macOS desktop session only):
 *   OPENPEACH_MANUAL_MACOS=1 bun packages/qa/native/hermes-jsi-host/manual-macos-apis.ts
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { compileJsToHbc, findHermesToolchain, runHermesBytecode } from '../../src/hermes-vm.ts';

if (process.env.OPENPEACH_MANUAL_MACOS !== '1') {
  console.error('Refusing to run interactive macOS UI script without OPENPEACH_MANUAL_MACOS=1');
  process.exit(1);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-manual-macos-'));
const jsPath = path.join(workDir, 'manual.js');
const hbcPath = path.join(workDir, 'manual.hbc');
const hostBin = path.resolve('.omo/work/jsi-host-build-local/openpeach-hermes-jsi-host');

fs.writeFileSync(
  jsPath,
  `
  (async function () {
    const expo = globalThis.expo && globalThis.expo.modules ? globalThis.expo.modules : {};
    const turbo = globalThis.__turboModuleProxy;
    if (expo.ExpoHaptics) await expo.ExpoHaptics.impactAsync('medium');
    if (expo.ExpoWebBrowser) console.log('browser:', JSON.stringify(await expo.ExpoWebBrowser.openBrowserAsync('https://open.rocket.chat')));
    if (expo.ExpoDocumentPicker) console.log('docPicker:', JSON.stringify(await expo.ExpoDocumentPicker.getDocumentAsync({ type: '*/*' })));
    if (expo.ExpoNotificationPermissionsModule) console.log('notifPerm:', JSON.stringify(await expo.ExpoNotificationPermissionsModule.getPermissionsAsync()));
    if (turbo) {
      const wv = turbo('RNCWebViewModule');
      if (wv) console.log('webViewUpload:', await wv.isFileUploadSupported());
      const snd = turbo('SoundManager');
      if (snd) snd.play('Pop');
    }
  })();
  `,
);

const tc = findHermesToolchain();
if (!tc) throw new Error('Hermes toolchain not found');
await compileJsToHbc(jsPath, hbcPath, tc);
const res = await runHermesBytecode({
  hbcPath,
  useJsiHost: true,
  jsiHostBin: hostBin,
  device: 'galaxy-note20',
  timeoutMs: 60000,
});
console.log('Done:', { success: res.success, exitCode: res.exitCode, calls: (res.jsiReport as unknown as Record<string, unknown>)?.systemBoundaryCalls });
