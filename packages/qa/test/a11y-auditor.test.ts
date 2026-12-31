import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  auditSceneAccessibility,
  contrastRatio,
  relativeLuminance,
  type A11yAuditNodeLike,
} from '../src/a11y-auditor.ts';
import { generateReportCard } from '../src/report-card.ts';

function createRgbaCanvas(
  width: number,
  height: number,
  bg: [number, number, number]
): Uint8Array {
  const buf = new Uint8Array(width * height * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = bg[0];
    buf[i + 1] = bg[1];
    buf[i + 2] = bg[2];
    buf[i + 3] = 255;
  }
  return buf;
}

function paintRect(
  rgba: Uint8Array,
  canvasWidth: number,
  x: number,
  y: number,
  w: number,
  h: number,
  color: [number, number, number]
): void {
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) {
      const o = (py * canvasWidth + px) * 4;
      rgba[o] = color[0];
      rgba[o + 1] = color[1];
      rgba[o + 2] = color[2];
      rgba[o + 3] = 255;
    }
  }
}

describe('Automated WCAG 2.1 Accessibility Auditor (a11y-auditor.ts)', () => {
  test('computes exact WCAG 2.1 relative luminance and contrast ratio', () => {
    expect(relativeLuminance(0, 0, 0)).toBeCloseTo(0, 6);
    expect(relativeLuminance(255, 255, 255)).toBeCloseTo(1, 6);
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21.0, 2);
    expect(contrastRatio([128, 128, 128], [128, 128, 128])).toBeCloseTo(1.0, 6);
  });

  test('passes a clean accessible scene with high-contrast text, >=44pt buttons, labels, and unique testIDs', () => {
    const width = 400;
    const height = 400;
    const rgba = createRgbaCanvas(width, height, [255, 255, 255]);
    // Paint dark text glyph strokes inside title (10,10,200,30) and button (10,60,120,48)
    paintRect(rgba, width, 20, 18, 80, 12, [20, 20, 20]);
    paintRect(rgba, width, 10, 60, 120, 48, [15, 70, 160]);
    paintRect(rgba, width, 30, 76, 60, 14, [255, 255, 255]);

    const tree: A11yAuditNodeLike = {
      type: 'View',
      testID: 'screen-root',
      modelRect: { x: 0, y: 0, width: 400, height: 400 },
      children: [
        {
          type: 'Text',
          testID: 'heading',
          text: 'Dashboard',
          style: { fontSize: 16 },
          modelRect: { x: 10, y: 10, width: 200, height: 30 },
        },
        {
          type: 'Button',
          testID: 'cta-primary',
          text: 'Continue',
          accessibilityLabel: 'Continue to checkout',
          style: { fontSize: 16 },
          modelRect: { x: 10, y: 60, width: 120, height: 48 },
        },
      ],
    };

    const report = auditSceneAccessibility(tree, rgba, width, height, 1, { platform: 'ios' });
    expect(report.passed).toBe(true);
    expect(report.violationCount).toBe(0);
    expect(report.textNodesChecked).toBe(2);
    expect(report.interactiveNodesChecked).toBe(1);
  });

  test('detects low contrast normal text, passes large >=18pt / bold >=14pt at >=3.0:1, and flags invisible text', () => {
    const width = 400;
    const height = 300;
    const rgba = createRgbaCanvas(width, height, [255, 255, 255]);

    // Medium gray (135,135,135) on white -> contrast ~3.54:1:
    // Fails normal 14pt (< 4.5:1), passes large 20pt (>= 3.0:1), passes bold 14pt (>= 3.0:1)
    paintRect(rgba, width, 20, 16, 60, 10, [135, 135, 135]);
    paintRect(rgba, width, 20, 76, 60, 14, [135, 135, 135]);
    paintRect(rgba, width, 20, 136, 60, 12, [135, 135, 135]);
    // Invisible text at (10,190,150,24): uniform white -> contrast 1.0:1

    const tree: A11yAuditNodeLike = {
      type: 'View',
      modelRect: { x: 0, y: 0, width, height },
      children: [
        {
          type: 'Text',
          testID: 'normal-low-contrast',
          text: 'Subtle body',
          style: { fontSize: 14, fontWeight: '400' },
          modelRect: { x: 10, y: 10, width: 160, height: 24 },
        },
        {
          type: 'Text',
          testID: 'large-ok-contrast',
          text: 'Large Heading',
          style: { fontSize: 20, fontWeight: '400' },
          modelRect: { x: 10, y: 70, width: 180, height: 32 },
        },
        {
          type: 'Text',
          testID: 'bold-14-ok-contrast',
          text: 'Bold Label',
          style: { fontSize: 14, fontWeight: 'bold' },
          modelRect: { x: 10, y: 130, width: 160, height: 24 },
        },
        {
          type: 'Text',
          testID: 'invisible-text',
          text: 'White on white',
          style: { fontSize: 18 },
          modelRect: { x: 10, y: 190, width: 150, height: 24 },
        },
      ],
    };

    const report = auditSceneAccessibility(tree, rgba, width, height, 1);
    expect(report.passed).toBe(false);
    expect(report.countsByKind.contrast).toBe(2);
    const failedIds = report.violations.map((v) => v.testID).sort();
    expect(failedIds).toEqual(['invisible-text', 'normal-low-contrast']);
  });

  test('detects undersized touch targets (iOS 44pt vs Android 48dp), missing accessibilityLabel, and duplicate testIDs', () => {
    const width = 400;
    const height = 400;
    const rgba = createRgbaCanvas(width, height, [255, 255, 255]);

    const tree: A11yAuditNodeLike = {
      type: 'View',
      modelRect: { x: 0, y: 0, width, height },
      children: [
        // 45x45 button: passes iOS (>=44), fails Android (<48)
        {
          type: 'Button',
          testID: 'borderline-btn',
          accessibilityLabel: 'Menu',
          modelRect: { x: 10, y: 10, width: 45, height: 45 },
        },
        // 30x30 icon button with NO accessibilityLabel and NO text
        {
          type: 'Pressable',
          testID: 'dup-id',
          onPress: () => {},
          modelRect: { x: 10, y: 80, width: 30, height: 30 },
          children: [{ type: 'Image', modelRect: { x: 15, y: 85, width: 20, height: 20 } }],
        },
        // Duplicate testID
        {
          type: 'View',
          testID: 'dup-id',
          modelRect: { x: 10, y: 130, width: 100, height: 40 },
        },
      ],
    };

    const iosReport = auditSceneAccessibility(tree, rgba, width, height, 1, { platform: 'ios' });
    expect(iosReport.passed).toBe(false);
    expect(iosReport.countsByKind['touch-target']).toBe(1); // only 30x30 fails iOS
    expect(iosReport.countsByKind['missing-label']).toBe(1);
    expect(iosReport.countsByKind['duplicate-testid']).toBe(1);

    const androidReport = auditSceneAccessibility(tree, rgba, width, height, 1, { platform: 'android' });
    expect(androidReport.countsByKind['touch-target']).toBe(2); // both 45x45 and 30x30 fail Android 48dp
  });

  test('embeds wcagAudit summary into generateReportCard JSON and HTML', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-a11y-rc-'));
    try {
      const rgba = createRgbaCanvas(100, 100, [255, 255, 255]);
      const audit = auditSceneAccessibility(
        {
          type: 'Button',
          testID: 'tiny-btn',
          modelRect: { x: 0, y: 0, width: 20, height: 20 },
        },
        rgba,
        100,
        100,
        1
      );
      const card = await generateReportCard({
        outDir,
        mode: 'self-check-only',
        openpeach: { tests: [{ name: 'smoke', passed: true }] },
        wcagAudit: audit,
      });

      expect(card.report.mode).toBe('self-check-only');
      expect(card.report.grade).toBeNull();
      expect(card.report.score).toBeNull();
      expect(card.report.warning).toBeTruthy();
      expect(card.report.wcagAudit?.violationCount).toBe(2);
      const html = fs.readFileSync(card.reportHtmlPath, 'utf8');
      expect(html).toContain('WCAG 2.1 Accessibility Audit');
      expect(html).toContain('tiny-btn');
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });
});
