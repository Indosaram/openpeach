import { describe, expect, test } from 'bun:test';
import { computeLayout, type SceneNodeInput } from '../../core/src/scene.ts';
import { ReactNativeVersion } from '../src/index.ts';
import { applyReactNativeFlexLayout } from '../src/rn-runner.ts';
import { roundLayoutTreeToPixelGrid } from '../src/rn-flex-layout.ts';

function layoutRN(scene: SceneNodeInput, width = 400, height = 800) {
  const viewport = { x: 0, y: 0, width, height };
  return applyReactNativeFlexLayout(computeLayout(scene, viewport, { borderBox: true }), viewport);
}

describe('applyReactNativeFlexLayout — wrapping rows, rowGap/columnGap, aspectRatio', () => {
  test('does not stretch leaf children in a wrapping row to the full container height', () => {
    const tree = layoutRN({
      type: 'View',
      style: { flexDirection: 'column', width: 400, height: 800 },
      children: [
        {
          type: 'View',
          style: {
            flexDirection: 'row',
            flex: 1,
            flexWrap: 'wrap',
            rowGap: 12,
            columnGap: 12,
          } as any,
          children: [
            {
              type: 'Text',
              text: 'Section Heading',
              style: { width: '100%', fontSize: 18, marginBottom: 20 },
            },
            {
              type: 'View',
              style: { width: '100%', height: 80 },
            },
            {
              type: 'View',
              style: { width: '100%', height: 80 },
            },
          ],
        },
      ],
    });

    const wrapContainer = tree.children[0]!;
    const heading = wrapContainer.children[0]!;
    const card1 = wrapContainer.children[1]!;
    const card2 = wrapContainer.children[2]!;

    // Heading should keep its natural text line height, NOT stretch to ~780px.
    expect(heading.modelRect.height).toBeLessThan(40);
    // card1 starts immediately after heading + marginBottom (20) + rowGap (12).
    expect(card1.modelRect.y).toBeCloseTo(heading.modelRect.y + heading.modelRect.height + 20 + 12, 1);
    // card2 starts after card1 + rowGap (12).
    expect(card2.modelRect.y).toBeCloseTo(card1.modelRect.y + 80 + 12, 1);
  });

  test('applies columnGap, rowGap, and justifyContent center per line in flexWrap: wrap', () => {
    const tree = layoutRN({
      type: 'View',
      style: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'center',
        width: 300,
        columnGap: 10,
        rowGap: 16,
      } as any,
      children: [
        { type: 'View', style: { width: 100, height: 50 } },
        { type: 'View', style: { width: 100, height: 50 } },
        { type: 'View', style: { width: 100, height: 60 } },
      ],
    });

    const [a, b, c] = tree.children;
    // Line 1: 100 + 10 + 100 = 210 centered inside 300 => starts at x = 45.
    expect(a!.modelRect.x).toBeCloseTo(45, 1);
    expect(b!.modelRect.x).toBeCloseTo(155, 1);
    expect(a!.modelRect.y).toBeCloseTo(0, 1);
    expect(b!.modelRect.y).toBeCloseTo(0, 1);
    // Line 2: single 100px item centered inside 300 => x = 100, y = 50 + 16 = 66.
    expect(c!.modelRect.x).toBeCloseTo(100, 1);
    expect(c!.modelRect.y).toBeCloseTo(66, 1);
    expect(tree.modelRect.height).toBeCloseTo(50 + 16 + 60, 1);
  });

  test('resolves aspectRatio for numeric and string ratios without stretching across axis', () => {
    const tree = layoutRN({
      type: 'View',
      style: { flexDirection: 'column', alignItems: 'center', width: 354 },
      children: [
        {
          type: 'Image',
          style: { height: 80, aspectRatio: 1 } as any,
        },
        {
          type: 'View',
          style: { width: 160, aspectRatio: '16/9' } as any,
        },
        {
          type: 'View',
          style: { height: 50, aspectRatio: 2, maxWidth: 80 } as any,
        },
      ],
    });

    const [logo, banner, clamped] = tree.children;
    expect(logo!.modelRect.width).toBeCloseTo(80, 1);
    expect(logo!.modelRect.height).toBeCloseTo(80, 1);
    expect(logo!.modelRect.x).toBeCloseTo((354 - 80) / 2, 1);

    expect(banner!.modelRect.width).toBeCloseTo(160, 1);
    expect(banner!.modelRect.height).toBeCloseTo(90, 1);

    expect(clamped!.modelRect.width).toBeCloseTo(80, 1);
    expect(clamped!.modelRect.height).toBeCloseTo(50, 1);
  });

  test('computes auto height for non-wrapping row containing nested flex: 1 column and TextInput without overlapping next sibling', () => {
    const tree = layoutRN({
      type: 'View',
      style: { flexDirection: 'column', width: 380, height: 800, padding: 16 },
      children: [
        {
          type: 'View',
          testID: 'input_row',
          style: { flexDirection: 'row', alignItems: 'center', marginBottom: 16 },
          children: [
            {
              type: 'View',
              style: { flex: 1 },
              children: [
                {
                  type: 'View',
                  style: { flex: 1 },
                  children: [
                    { type: 'Text', text: 'Server address', style: { fontSize: 14, marginBottom: 4 } },
                    {
                      type: 'TextInput',
                      testID: 'server_input',
                      placeholder: 'https://example.com',
                      style: { height: 48, borderWidth: 1 },
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'View',
          testID: 'submit_button',
          style: { height: 48 },
          children: [{ type: 'Text', text: 'Continue', style: { fontSize: 16 } }],
        },
      ],
    });

    const inputRow = tree.children[0]!;
    const submitBtn = tree.children[1]!;
    const textInput = inputRow.children[0]!.children[0]!.children[1]!;

    expect(inputRow.modelRect.height).toBeGreaterThanOrEqual(60);
    expect(textInput.modelRect.height).toBeCloseTo(48, 1);
    expect(submitBtn.modelRect.y).toBeGreaterThanOrEqual(
      inputRow.modelRect.y + inputRow.modelRect.height + 15.5,
    );
    expect(submitBtn.modelRect.y).toBeGreaterThanOrEqual(
      textInput.modelRect.y + textInput.modelRect.height,
    );
  });
});

describe('React Native runtime globals — HermesInternal', () => {
  test('exposes globalThis.HermesInternal.getRuntimeProperties() with RN version', () => {
    const hermes = (globalThis as Record<string, any>).HermesInternal;
    expect(hermes).toBeDefined();
    expect(typeof hermes.getRuntimeProperties).toBe('function');
    const props = hermes.getRuntimeProperties();
    expect(props['OSS Release Version']).toBe(`for RN ${ReactNativeVersion.getVersionString()}`);
    expect(hermes.hasPromise()).toBe(true);
  });

  test('roundLayoutTreeToPixelGrid snaps fractional boxes to integer physical pixels without edge drift', () => {
    const scale = 2.8125;
    const tree = layoutRN(
      {
        type: 'View',
        style: { width: 384, height: 853.3333333333334 },
        children: [
          {
            type: 'View',
            testID: 'box',
            style: { marginTop: 296.95, width: 352, height: 49.77777777777778 },
          },
        ],
      },
      384,
      853.3333333333334,
    );
    roundLayoutTreeToPixelGrid(tree, scale);
    const box = tree.children[0]!;
    expect(Math.abs(box.modelRect.x * scale - Math.round(box.modelRect.x * scale))).toBeLessThan(1e-6);
    expect(Math.abs(box.modelRect.y * scale - Math.round(box.modelRect.y * scale))).toBeLessThan(1e-6);
    expect(Math.abs((box.modelRect.y + box.modelRect.height) * scale - Math.round((box.modelRect.y + box.modelRect.height) * scale))).toBeLessThan(1e-6);
    expect(box.presentationRect).toEqual(box.modelRect);
  });
});
