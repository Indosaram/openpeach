import { describe, expect, test } from 'bun:test';
import React, { Suspense } from 'react';
import { DEVICE_PRESETS } from '../../core/src/device-presets.ts';
import { computeLayout, findByTestId, hitTest, type LayoutNode } from '../../core/src/scene.ts';
import { SafeAreaView, ScrollView, View, type SceneNode } from '../src/index.ts';
import { createFabricRoot as createOpenPeachRoot, renderToFabricSceneTree as renderToSceneTree } from '../src/fabric-renderer.ts';

const h = React.createElement;
const VIEWPORT = { x: 0, y: 0, width: 402, height: 874 };

function findScene(node: SceneNode | null, testID: string): SceneNode | null {
  if (!node) return null;
  if (node.testID === testID) return node;
  for (const child of node.children) {
    const hit = findScene(child, testID);
    if (hit) return hit;
  }
  return null;
}

function layoutOf(tree: SceneNode | null, testID: string): LayoutNode {
  const laid = computeLayout(tree as any, VIEWPORT);
  const node = findByTestId(laid, testID);
  if (!node) throw new Error(`missing ${testID}`);
  return node;
}

describe('@openpeach/react-native reconciler fidelity regressions', () => {
  test('Text keeps an explicit lineHeight (fontSize 14 + lineHeight 40 lays out 40pt tall like RN iOS)', () => {
    const tree = renderToSceneTree(
      h('View', { style: { width: 300 } }, h('Text', { testID: 't', style: { fontSize: 14, lineHeight: 40 } }, 'Hello'))
    );
    expect(findScene(tree, 't')?.style.lineHeight).toBe(40);
    expect(layoutOf(tree, 't').modelRect.height).toBe(40);
  });

  test('transform arrays compose in order like RN matrix multiplication', () => {
    const styleOf = (transform: unknown[]) =>
      findScene(renderToSceneTree(h('View', { testID: 'v', style: { transform } })), 'v')!.style;

    const scaleThenTranslate = styleOf([{ scale: 2 }, { translateX: 10 }]);
    expect(scaleThenTranslate.translateX).toBeCloseTo(20, 9);
    expect(scaleThenTranslate.scale ?? scaleThenTranslate.scaleX).toBeCloseTo(2, 9);

    const translateThenScale = styleOf([{ translateX: 10 }, { scale: 2 }]);
    expect(translateThenScale.translateX).toBeCloseTo(10, 9);
    expect(translateThenScale.scale ?? translateThenScale.scaleX).toBeCloseTo(2, 9);

    const rotateThenTranslate = styleOf([{ rotate: '90deg' }, { translateX: 10 }]);
    expect(rotateThenTranslate.translateX).toBeCloseTo(0, 9);
    expect(rotateThenTranslate.translateY).toBeCloseTo(10, 9);
    expect(rotateThenTranslate.rotate).toBeCloseTo(Math.PI / 2, 9);

    const flipped = styleOf([{ scaleX: -1 }]);
    // Affine decomposition of horizontal reflection is equivalent to either (scaleX=-1, rotate=0)
    // or (scaleX=1, scaleY=-1, rotate=PI); verify the reconstructed 2x2 linear matrix matches diag(-1, 1).
    const r = flipped.rotate ?? 0;
    const sx = flipped.scaleX ?? 1;
    const sy = flipped.scaleY ?? 1;
    expect(Math.cos(r) * sx).toBeCloseTo(-1, 9);
    expect(Math.sin(r) * sx).toBeCloseTo(0, 9);
    expect(-Math.sin(r) * sy).toBeCloseTo(0, 9);
    expect(Math.cos(r) * sy).toBeCloseTo(1, 9);
  });

  test('Suspense-hidden content takes no layout space and is not hit-testable', () => {
    let resolveData: () => void = () => {};
    const pending = new Promise<void>((r) => {
      resolveData = r;
    });
    let suspend = false;
    function Content() {
      if (suspend) throw pending;
      return h('Button', { testID: 'content', onPress: () => {}, style: { height: 100 } });
    }
    const app = (n: number) =>
      h(
        'View',
        { testID: 'root', style: { width: 402 } },
        h(Suspense, { fallback: h('View', { testID: 'fallback', style: { height: 30 } }) }, h(Content, { n })),
        h('View', { testID: 'after', style: { height: 20 } })
      );

    const root = createOpenPeachRoot();
    root.render(app(0));
    expect(layoutOf(root.getSceneTree(), 'after').modelRect.y).toBe(100);

    suspend = true;
    root.render(app(1));
    const tree = root.getSceneTree();
    expect(findScene(tree, 'content')).not.toBeNull();
    expect(findScene(tree, 'fallback')).not.toBeNull();
    // Only the 30pt fallback precedes `after`; the hidden 100pt content takes no space
    expect(layoutOf(tree, 'after').modelRect.y).toBe(30);
    const laid = computeLayout(tree as any, VIEWPORT);
    expect(hitTest(laid, 10, 10)?.testID).not.toBe('content');

    suspend = false;
    resolveData();
    root.render(app(2));
    expect(layoutOf(root.getSceneTree(), 'after').modelRect.y).toBe(100);
    expect(layoutOf(root.getSceneTree(), 'content').modelRect.height).toBe(100);
    expect(findScene(root.getSceneTree(), 'content')?.style.opacity).not.toBe(0);
    root.unmount();
  });

  test('SafeAreaView pads with the active device safe area (default iphone-17-pro preset)', () => {
    const preset = DEVICE_PRESETS['iphone-17-pro'].safeArea;
    const byDefault = renderToSceneTree(
      h('SafeAreaView', { testID: 's' }, h('View', { testID: 'inner', style: { height: 10 } }))
    );
    const defaultLayout = computeLayout(byDefault as any, VIEWPORT);
    const defaultSafe = layoutOf(byDefault, 's');
    const defaultInner = layoutOf(byDefault, 'inner');
    expect(defaultLayout).toBeDefined();
    expect(defaultInner.modelRect.y - defaultSafe.modelRect.y).toBeCloseTo(preset.top, 1);

    const pixel = DEVICE_PRESETS['pixel-9'].safeArea;
    const onPixel = renderToSceneTree(
      h('SafeAreaView', { testID: 's' }, h('View', { testID: 'inner', style: { height: 10 } })),
      { safeArea: pixel }
    );
    const pixelSafe = layoutOf(onPixel, 's');
    const pixelInner = layoutOf(onPixel, 'inner');
    expect(pixelInner.modelRect.y - pixelSafe.modelRect.y).toBeCloseTo(pixel.top, 1);

    expect(SafeAreaView({ testID: 's' }).style.paddingTop).toBe(preset.top);
    // RN's iOS SafeAreaView has no default style (Libraries/Components/SafeAreaView), in both paths.
    expect(SafeAreaView({ testID: 's' }).style.flex).toBeUndefined();
    expect(findScene(byDefault, 's')?.style.flex).toBeUndefined();
  });

  test('ScrollView contentContainerStyle styles an inner content container, not the scroll frame', () => {
    const root = createOpenPeachRoot();
    const app = (withContentStyle: boolean) =>
      h(
        'ScrollView',
        {
          testID: 'scroll',
          style: { height: 200 },
          ...(withContentStyle ? { contentContainerStyle: { padding: 20 } } : {}),
        },
        h('View', { testID: 'item', style: { height: 50 } })
      );

    root.render(app(true));
    let tree = root.getSceneTree();
    const scroll = findScene(tree, 'scroll')!;
    expect(scroll.style.padding).toBeUndefined();
    expect(scroll.children).toHaveLength(1);
    const scrollRect = layoutOf(tree, 'scroll').modelRect;
    const itemRect = layoutOf(tree, 'item').modelRect;
    expect(scrollRect.height).toBe(200);
    expect(itemRect.x - scrollRect.x).toBe(20);
    expect(itemRect.y - scrollRect.y).toBe(20);

    root.render(app(false));
    tree = root.getSceneTree();
    expect(findScene(tree, 'scroll')?.children[0]?.testID).toBe('item');
    root.unmount();

    const direct = ScrollView({ contentContainerStyle: { padding: 20 } }, View({ testID: 'item' }));
    expect(direct.style.padding).toBeUndefined();
    expect(direct.children[0]?.style.padding).toBe(20);
  });

  test('mounting N children does linear (not quadratic) child-list scanning', () => {
    const N = 2000;
    let scanned = 0;
    const isSceneNode = (v: unknown) =>
      !!v && typeof v === 'object' && 'children' in (v as object) && 'style' in (v as object);
    const origIndexOf = Array.prototype.indexOf;
    const origLastIndexOf = Array.prototype.lastIndexOf;
    Array.prototype.indexOf = function (this: unknown[], ...args: [unknown, number?]) {
      if (isSceneNode(args[0])) scanned += this.length;
      return origIndexOf.apply(this, args as [unknown, number?]);
    };
    Array.prototype.lastIndexOf = function (this: unknown[], ...args: [unknown, number?]) {
      if (isSceneNode(args[0])) scanned += this.length;
      return origLastIndexOf.apply(this, args as [unknown]);
    };
    let tree: SceneNode | null;
    try {
      const root = createOpenPeachRoot();
      root.render(h('View', { testID: 'list' }));
      root.render(
        h(
          'View',
          { testID: 'list' },
          Array.from({ length: N }, (_, i) => h('View', { key: i, testID: `row-${i}` }))
        )
      );
      tree = root.getSceneTree();
    } finally {
      Array.prototype.indexOf = origIndexOf;
      Array.prototype.lastIndexOf = origLastIndexOf;
    }
    const list = findScene(tree, 'list')!;
    expect(list.children).toHaveLength(N);
    expect(list.children[N - 1]?.testID).toBe(`row-${N - 1}`);
    expect(scanned).toBeLessThan(4 * N);
  });

  test('TextInput with secureTextEntry keeps value and placeholder intact', () => {
    const tree = renderToSceneTree(
      h(
        'View',
        { style: { flex: 1 } },
        h('TextInput', {
          testID: 'secure-filled',
          value: 's3cr3t!',
          placeholder: 'Password',
          placeholderTextColor: '#888888',
          secureTextEntry: true,
          style: { color: '#191015', fontSize: 16 },
        }),
        h('TextInput', {
          testID: 'secure-empty',
          value: '',
          placeholder: 'Password',
          placeholderTextColor: '#888888',
          secureTextEntry: true,
          style: { color: '#191015', fontSize: 16 },
        }),
        h('TextInput', {
          testID: 'plain-filled',
          value: 'hello@example.com',
          placeholder: 'Email',
          placeholderTextColor: '#888888',
          secureTextEntry: false,
          style: { color: '#191015', fontSize: 16 },
        })
      )
    );

    const secureFilled = findScene(tree, 'secure-filled');
    expect(secureFilled?.text).toBe('s3cr3t!');

    const secureEmpty = findScene(tree, 'secure-empty');
    expect(secureEmpty?.placeholder).toBe('Password');

    const plainFilled = findScene(tree, 'plain-filled');
    expect(plainFilled?.text).toBe('hello@example.com');
  });
});
