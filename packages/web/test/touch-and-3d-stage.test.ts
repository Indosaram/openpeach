import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ThreeDStageController,
  TouchIndicatorController,
  applyThreeDStageModePatch,
  applyThreeDStageToElement,
  renderTouchIndicatorsSvg,
} from '../src/canvas-controller.ts';

function makeMockElement(): HTMLElement {
  const dataset: Record<string, string | undefined> = {};
  const style: Record<string, string> = {};
  return { dataset, style } as unknown as HTMLElement;
}

describe('Epic 1.4: mode show-touches & mode three 3D Stage UI', () => {
  test('TouchIndicatorController tracks multi-touch rings, drag trails, and release fade pruning', () => {
    const ctrl = new TouchIndicatorController({ enabled: false, fadeDurationMs: 250, maxTrailPoints: 5 });

    // Disabled controller ignores pointer events
    ctrl.pointerDown(1, 100, 200, 1000);
    expect(ctrl.sample(1000).active).toHaveLength(0);

    // Enable and track 2 simultaneous pointers
    ctrl.setEnabled(true);
    ctrl.pointerDown(1, 100, 200, 1000);
    ctrl.pointerDown(2, 240, 320, 1010);
    for (let i = 1; i <= 8; i++) {
      ctrl.pointerMove(1, 100 + i * 10, 200 + i * 5, 1000 + i * 16);
    }

    const activeSample = ctrl.sample(1140);
    expect(activeSample.enabled).toBe(true);
    expect(activeSample.active).toHaveLength(2);
    expect(activeSample.fading).toHaveLength(0);
    const p1 = activeSample.active.find((t) => t.pointerId === 1)!;
    expect(p1.trail.length).toBe(5); // capped at maxTrailPoints
    expect(p1.x).toBe(180);
    expect(p1.y).toBe(240);

    // Render active touch SVG with ring + drag trail polyline
    const svg = renderTouchIndicatorsSvg(activeSample, { width: 402, height: 874, fadeDurationMs: 250 });
    expect(svg).toContain('data-show-touches="true"');
    expect(svg).toContain('data-touch-id="1"');
    expect(svg).toContain('data-touch-id="2"');
    expect(svg).toContain('<polyline points=');

    // Release pointer 1 -> moves to fading with partial opacity, then prunes after fadeDurationMs
    ctrl.pointerUp(1, 185, 242, 1200);
    const midFade = ctrl.sample(1325);
    expect(midFade.active).toHaveLength(1);
    expect(midFade.fading).toHaveLength(1);
    const fadeSvg = renderTouchIndicatorsSvg(midFade, { fadeDurationMs: 250, innerOnly: true });
    expect(fadeSvg).toContain('data-touch-id="1" data-pressed="false" opacity="0.5"');

    const afterFade = ctrl.sample(1460);
    expect(afterFade.fading).toHaveLength(0);
    expect(afterFade.active).toHaveLength(1);

    // Disabling clears all remaining touches
    ctrl.setEnabled(false);
    expect(ctrl.hasVisibleTouches(1460)).toBe(false);
  });

  test('applyThreeDStageModePatch maps CLI tilt-x/tilt-y/zoom/env flags and resets cleanly', () => {
    const stage = new ThreeDStageController({ enabled: false });
    const sample = applyThreeDStageModePatch(stage, {
      enabled: true,
      tiltX: 14,
      tiltY: -22,
      zoom: 0.9,
      environment: 'sunset',
    });

    expect(sample.enabled).toBe(true);
    expect(sample.rotateX).toBe(14);
    expect(sample.rotateY).toBe(-22);
    expect(sample.scale).toBe(0.9);
    expect(sample.cssTransform).toContain('rotateX(14deg)');
    expect(sample.cssTransform).toContain('rotateY(-22deg)');
    expect(sample.cssTransform).toContain('scale3d(0.9, 0.9, 0.9)');
    expect(sample.backgroundCss).toContain('#ff7e5f');

    const disabled = applyThreeDStageModePatch(stage, { enabled: false });
    expect(disabled.enabled).toBe(false);
    expect(disabled.rotateX).toBe(0);
    expect(disabled.rotateY).toBe(0);
    expect(disabled.scale).toBe(1);
  });

  test('applyThreeDStageToElement applies and clears 3D bezel transforms, shadows, and stage perspective', () => {
    const stage = new ThreeDStageController({ enabled: false });
    const bezelEl = makeMockElement();
    const stageEl = makeMockElement();

    const activeSample = applyThreeDStageModePatch(stage, {
      enabled: true,
      tiltX: 12,
      tiltY: -20,
      zoom: 0.95,
      environment: 'obsidian',
    });
    applyThreeDStageToElement(bezelEl, stageEl, activeSample, { shadows: true });

    expect(bezelEl.dataset.threeD).toBe('true');
    expect(bezelEl.style.transform).toBe(activeSample.cssTransform);
    expect(bezelEl.style.transformStyle).toBe('preserve-3d');
    expect(bezelEl.style.boxShadow).toContain('64px -8px');
    expect(stageEl.dataset.threeD).toBe('true');
    expect(stageEl.style.perspective).toBe('1200px');
    expect(stageEl.style.background).toContain('radial-gradient');

    // Shadows disabled keeps specular highlight without drop shadow
    applyThreeDStageToElement(bezelEl, stageEl, activeSample, { shadows: false });
    expect(bezelEl.style.boxShadow).not.toContain('64px -8px');
    expect(bezelEl.style.boxShadow).toContain('inset 0 1px 0 0');

    // Disabling clears all inline 3D state
    const offSample = applyThreeDStageModePatch(stage, { enabled: false });
    applyThreeDStageToElement(bezelEl, stageEl, offSample);
    expect(bezelEl.dataset.threeD).toBeUndefined();
    expect(bezelEl.style.transform).toBe('');
    expect(bezelEl.style.boxShadow).toBe('');
    expect(stageEl.dataset.threeD).toBeUndefined();
    expect(stageEl.style.background).toBe('');
  });

  test('index.html wires touch indicator overlay, 3D stage toolbar buttons, and WS mode_update sync', () => {
    const html = readFileSync(join(import.meta.dir, '../public/index.html'), 'utf8');
    expect(html).toContain('id="touch-indicator-overlay"');
    expect(html).toContain('id="btn-toggle-show-touches"');
    expect(html).toContain('id="btn-toggle-3d-stage"');
    expect(html).toContain("msg.type === 'mode_update'");
    expect(html).toContain('window.__OPENPEACH_APPLY_MODE__ = applyVisualModes');
    expect(html).toContain('new rtVisualApi.TouchIndicatorController');
    expect(html).toContain('new rtVisualApi.ThreeDStageController');
  });
});
