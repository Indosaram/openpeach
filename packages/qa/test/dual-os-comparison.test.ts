import { describe, expect, test } from 'bun:test';
import type { RenderEnvironment } from '../../core/src/frameloop.ts';
import type { SceneNodeInput } from '../../core/src/scene.ts';
import {
  DEFAULT_DUAL_OS_ANDROID_DEVICE,
  DEFAULT_DUAL_OS_IOS_DEVICE,
  formatDualOsComparisonMarkdown,
  runDualOsComparison,
} from '../src/dual-os-runner.ts';

function createInteractiveAppRoot(opts: {
  omitBadgeOnAndroid?: boolean;
  androidGreeting?: string;
} = {}) {
  // Separate state per platform instance
  return (platformTag: 'ios' | 'android') => {
    let count = 0;
    let query = '';
    return (env: RenderEnvironment): SceneNodeInput => {
      const children: SceneNodeInput[] = [
        {
          type: 'Text',
          testID: 'greeting-title',
          text:
            platformTag === 'android' && opts.androidGreeting
              ? opts.androidGreeting
              : 'OpenPeach Dual-OS',
          style: { fontSize: 22, color: '#0F172A' },
        },
        {
          type: 'Text',
          testID: 'counter-label',
          text: `Clicks: ${count}`,
          style: { fontSize: 18, color: '#1E293B' },
        },
        {
          type: 'Button',
          testID: 'tap-me-btn',
          text: 'Add Click',
          accessibilityLabel: 'Add Click',
          onPress: () => {
            count += 1;
          },
          style: {
            width: 180,
            height: 44,
            backgroundColor: '#2563EB',
            borderRadius: 8,
            marginTop: 12,
          },
        },
        {
          type: 'TextInput',
          testID: 'search-input',
          placeholder: 'Search items',
          text: query,
          editable: true,
          onChangeText: (val: string) => {
            query = val;
          },
          style: {
            width: 240,
            height: 44,
            backgroundColor: '#F1F5F9',
            marginTop: 12,
          },
        },
        {
          type: 'Text',
          testID: 'search-echo',
          text: `Query: ${query}`,
          style: { fontSize: 14, color: '#475569', marginTop: 8 },
        },
      ];

      if (!(platformTag === 'android' && opts.omitBadgeOnAndroid)) {
        children.push({
          type: 'Text',
          testID: 'status-badge',
          text: 'Ready',
          style: { fontSize: 14, color: '#16A34A', marginTop: 8 },
        });
      }

      return {
        type: 'View',
        testID: 'root-screen',
        style: {
          width: env.width,
          height: env.height,
          backgroundColor: '#FFFFFF',
          padding: 20,
          flexDirection: 'column',
        },
        children,
      };
    };
  };
}

const SHARED_MAESTRO_FLOW = `appId: com.openpeach.dualos
name: Dual-OS Counter & Search Flow
---
- assertVisible:
    id: greeting-title
- assertVisible: "Clicks: 0"
- tapOn:
    id: tap-me-btn
- assertVisible: "Clicks: 1"
- tapOn:
    id: search-input
- inputText: "peaches"
- assertVisible: "Query: peaches"
- assertVisible:
    id: status-badge
`;

describe('Dual-OS iOS vs Android Maestro Comparison Runner', () => {
  test('executes identical Maestro flow simultaneously on iOS (iphone-17-pro) and Android (pixel-9) with full parity and pixel diff', async () => {
    const factory = createInteractiveAppRoot();
    const report = await runDualOsComparison({
      flowYaml: SHARED_MAESTRO_FLOW,
      iosRenderRoot: factory('ios'),
      androidRenderRoot: factory('android'),
      includePixelDiff: true,
      pixelDiffSize: { width: 160, height: 320 },
      pixelDiffOptions: { maxDiffPercent: 25 },
    });

    expect(report.passed).toBe(true);
    expect(report.ios.device).toBe(DEFAULT_DUAL_OS_IOS_DEVICE);
    expect(report.android.device).toBe(DEFAULT_DUAL_OS_ANDROID_DEVICE);
    expect(report.ios.passed).toBe(true);
    expect(report.android.passed).toBe(true);
    expect(report.stepParityPassed).toBe(true);
    expect(report.stepComparison.length).toBeGreaterThanOrEqual(8);
    expect(report.stepComparison.every((s) => s.parity)).toBe(true);

    // Layout & A11y parity
    expect(report.a11yLayoutParity.missingOnAndroid).toEqual([]);
    expect(report.a11yLayoutParity.missingOnIos).toEqual([]);
    expect(report.a11yLayoutParity.labelMismatches).toEqual([]);
    expect(report.a11yLayoutParity.matchingTestIds).toContain('counter-label');
    expect(report.a11yLayoutParity.matchingTestIds).toContain('tap-me-btn');
    expect(report.a11yLayoutParity.matchingTestIds).toContain('status-badge');
    expect(report.a11yLayoutParity.parityScore).toBe(100);
    expect(report.a11yLayoutParity.frameDeltaStats.comparedElements).toBeGreaterThanOrEqual(6);

    // Pixel diff
    expect(report.pixelDiff).not.toBeNull();
    expect(report.pixelDiff!.width).toBe(160);
    expect(report.pixelDiff!.height).toBe(320);
    expect(report.pixelDiff!.totalPixels).toBe(160 * 320);

    // Markdown report formatting
    const md = formatDualOsComparisonMarkdown(report);
    expect(md).toContain('# Dual-OS Comparison Report: Dual-OS Counter & Search Flow (PASS)');
    expect(md).toContain('`iphone-17-pro`');
    expect(md).toContain('`pixel-9`');
    expect(md).toContain('## Step Parity');
    expect(md).toContain('## Layout & Accessibility Parity');
    expect(md).toContain('## RGBA Pixel Diff');
  });

  test('detects Android-only step failures, missing testIDs, and label mismatches', async () => {
    const factory = createInteractiveAppRoot({
      omitBadgeOnAndroid: true,
      androidGreeting: 'OpenPeach Android Variant',
    });

    const report = await runDualOsComparison({
      flowYaml: SHARED_MAESTRO_FLOW,
      iosDevice: 'iphone-17-pro',
      androidDevice: 'pixel-9-pro-xl',
      iosRenderRoot: factory('ios'),
      androidRenderRoot: factory('android'),
      requireStrictA11yParity: true,
    });

    expect(report.passed).toBe(false);
    expect(report.ios.passed).toBe(true);
    expect(report.android.passed).toBe(false);
    expect(report.android.device).toBe('pixel-9-pro-xl');
    expect(report.stepParityPassed).toBe(false);

    // Missing element & label mismatch detection
    expect(report.a11yLayoutParity.missingOnAndroid).toContain('status-badge');
    expect(report.a11yLayoutParity.labelMismatches).toEqual([
      {
        testID: 'greeting-title',
        iosLabel: 'OpenPeach Dual-OS',
        androidLabel: 'OpenPeach Android Variant',
      },
    ]);
    expect(report.a11yLayoutParity.parityScore).toBeLessThan(100);

    const md = formatDualOsComparisonMarkdown(report);
    expect(md).toContain('(FAIL)');
    expect(md).toContain('Missing on Android');
    expect(md).toContain('status-badge');
    expect(md).toContain('Label mismatches');
  });
});
