import { describe, expect, test } from 'bun:test';
import React from 'react';
import { FlatList, Text, View, type SceneNode } from '../src/index.ts';
import { renderFabricRoot } from '../src/fabric-renderer.ts';

function collectTestIds(node: SceneNode | null | undefined, out: string[] = []): string[] {
  if (!node) return out;
  if (node.testID) out.push(node.testID);
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectTestIds(child, out);
    }
  }
  return out;
}

function findNode(
  node: SceneNode | null | undefined,
  predicate: (n: SceneNode) => boolean,
): SceneNode | null {
  if (!node) return null;
  if (predicate(node)) return node;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const hit = findNode(child, predicate);
      if (hit) return hit;
    }
  }
  return null;
}

const h = React.createElement;
const DEFAULT_OPTS = {
  window: { width: 393, height: 852, scale: 3 },
  safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
};

describe('FlatList viewport virtualization inside React/Fabric render', () => {
  test('small lists render all items with header, footer, separators, and zero virtual spacers', () => {
    const items = Array.from({ length: 5 }, (_, i) => ({ id: `item-${i}`, label: `Row ${i}` }));
    const root = renderFabricRoot(
      h(FlatList as any, {
        testID: 'small-list',
        data: items,
        keyExtractor: (item: { id: string }) => item.id,
        ListHeaderComponent: () => h(Text as any, { testID: 'list-header', style: { height: 40 } }, 'Header'),
        ListFooterComponent: () => h(Text as any, { testID: 'list-footer', style: { height: 32 } }, 'Footer'),
        ItemSeparatorComponent: () => h(View as any, { testID: 'list-sep', style: { height: 1 } }),
        renderItem: ({ item }: { item: { id: string; label: string } }) =>
          h(
            View as any,
            { testID: `row-${item.id}`, style: { height: 50 } },
            h(Text as any, { testID: `label-${item.id}` }, item.label),
          ),
      }),
      DEFAULT_OPTS,
    );

    try {
      const tree = root.getSceneTree();
      const list = findNode(tree, (n) => n.testID === 'small-list');
      expect(list).not.toBeNull();
      // header + 5 items + 4 separators + footer = 11 children (no spacers)
      expect(list!.children.length).toBe(11);
      const ids = collectTestIds(list);
      expect(ids).toContain('list-header');
      expect(ids).toContain('list-footer');
      for (let i = 0; i < 5; i++) {
        expect(ids).toContain(`row-item-${i}`);
      }
      expect(ids.filter((id) => id === 'list-sep').length).toBe(4);
    } finally {
      root.unmount();
    }
  });

  test('ListEmptyComponent renders when data is empty alongside header and footer', () => {
    const root = renderFabricRoot(
      h(FlatList as any, {
        testID: 'empty-list',
        data: [],
        ListHeaderComponent: () => h(Text as any, { testID: 'hdr' }, 'Top'),
        ListEmptyComponent: () => h(Text as any, { testID: 'empty-state' }, 'No items'),
        ListFooterComponent: () => h(Text as any, { testID: 'ftr' }, 'Bottom'),
        renderItem: () => h(Text as any, null, 'unused'),
      }),
      DEFAULT_OPTS,
    );

    try {
      const tree = root.getSceneTree();
      const ids = collectTestIds(tree);
      expect(ids).toContain('hdr');
      expect(ids).toContain('empty-state');
      expect(ids).toContain('ftr');
      expect(findNode(tree, (n) => n.testID === 'empty-state')?.text).toBe('No items');
    } finally {
      root.unmount();
    }
  });

  test('getItemLayout and estimatedItemSize control virtual window sizing', () => {
    const items = Array.from({ length: 500 }, (_, i) => i);

    const rootEstimated = renderFabricRoot(
      h(FlatList as any, {
        testID: 'est-list',
        data: items,
        estimatedItemSize: 100,
        viewportHeight: 400,
        overscan: 100,
        keyExtractor: (i: number) => `e-${i}`,
        renderItem: ({ item }: { item: number }) =>
          h(View as any, { testID: `est-row-${item}`, style: { height: 100 } }),
      }),
      DEFAULT_OPTS,
    );

    const rootLayout = renderFabricRoot(
      h(FlatList as any, {
        testID: 'layout-list',
        data: items,
        getItemLayout: (_d: unknown, index: number) => ({ length: 80, offset: index * 80, index }),
        viewportHeight: 400,
        overscan: 80,
        keyExtractor: (i: number) => `l-${i}`,
        renderItem: ({ item }: { item: number }) =>
          h(View as any, { testID: `layout-row-${item}`, style: { height: 80 } }),
      }),
      DEFAULT_OPTS,
    );

    try {
      const estIds = collectTestIds(rootEstimated.getSceneTree()).filter((id) => id.startsWith('est-row-'));
      // viewport 400 + overscan 100 = 500px -> indices 0..5 = 6 items
      expect(estIds.length).toBe(6);
      expect(estIds[0]).toBe('est-row-0');
      expect(estIds[estIds.length - 1]).toBe('est-row-5');

      const layoutIds = collectTestIds(rootLayout.getSceneTree()).filter((id) => id.startsWith('layout-row-'));
      // viewport 400 + overscan 80 = 480px -> indices 0..6 = 7 items
      expect(layoutIds.length).toBe(7);
      expect(layoutIds[0]).toBe('layout-row-0');
      expect(layoutIds[layoutIds.length - 1]).toBe('layout-row-6');
    } finally {
      rootEstimated.unmount();
      rootLayout.unmount();
    }
  });

  test('5,000-item FlatList mounts <100 layers, chains onScroll, quantizes overscan scrolls, and materializes scrolled rows', () => {
    const items = Array.from({ length: 5000 }, (_, i) => ({ id: `r${i}`, title: `Item #${i}` }));
    let renderItemCalls = 0;
    const scrollEvents: Array<{ x: number; y: number }> = [];

    const root = renderFabricRoot(
      h(FlatList as any, {
        testID: 'big-list',
        data: items,
        estimatedItemSize: 56,
        overscan: 128,
        style: { width: 393, height: 852 },
        keyExtractor: (item: { id: string }) => item.id,
        onScroll: (e: { nativeEvent?: { contentOffset?: { x: number; y: number } } }) => {
          if (e?.nativeEvent?.contentOffset) {
            scrollEvents.push(e.nativeEvent.contentOffset);
          }
        },
        renderItem: ({ item }: { item: { id: string; title: string } }) => {
          renderItemCalls += 1;
          return h(
            View as any,
            { testID: `row-${item.id}`, style: { height: 56 } },
            h(Text as any, { testID: `txt-${item.id}` }, item.title),
          );
        },
      }),
      DEFAULT_OPTS,
    );

    try {
      // Mount: only visible + overscan rows (<100 layers vs 10,005 without virtualization)
      const initialLayerCount = root.bridge.applier.layerCount;
      expect(initialLayerCount).toBeLessThan(100);

      const initialIds = collectTestIds(root.getSceneTree());
      expect(initialIds).toContain('row-r0');
      expect(initialIds).not.toContain('row-r2500');
      const callsAfterMount = renderItemCalls;
      expect(callsAfterMount).toBeLessThan(30);

      // Scroll slightly within the same quantized window (y=10px: windowEndPx 980->990, still floor(990/56)=17)
      const smallScroll = root.bridge.dispatchScrollAt(100, 100, { x: 0, y: 10 });
      expect(smallScroll).not.toBeNull();
      expect(smallScroll!.dispatched).toBe(true);
      expect(scrollEvents).toEqual([{ x: 0, y: 10 }]);
      // Quantized window update: ZERO React re-renders!
      expect(renderItemCalls).toBe(callsAfterMount);

      // Scroll deep into the list: y = 140000 (140000 / 56 = index 2500)
      const deepScroll = root.bridge.dispatchScrollAt(100, 100, { x: 0, y: 140000 });
      expect(deepScroll).not.toBeNull();
      expect(deepScroll!.dispatched).toBe(true);
      expect(scrollEvents).toEqual([
        { x: 0, y: 10 },
        { x: 0, y: 140000 },
      ]);

      const scrolledTree = root.getSceneTree();
      const scrolledIds = collectTestIds(scrolledTree);
      expect(scrolledIds).not.toContain('row-r0');
      expect(scrolledIds).toContain('row-r2500');
      expect(scrolledIds).toContain('row-r2510');
      expect(findNode(scrolledTree, (n) => n.testID === 'txt-r2500')?.text).toBe('Item #2500');
      expect(root.bridge.applier.layerCount).toBeLessThan(100);
    } finally {
      root.unmount();
    }
  });

  test('horizontal FlatList virtualizes along X axis and shifts window on horizontal scroll', () => {
    const items = Array.from({ length: 200 }, (_, i) => ({ id: `h${i}`, label: `Col ${i}` }));
    const root = renderFabricRoot(
      h(FlatList as any, {
        testID: 'horiz-list',
        horizontal: true,
        data: items,
        estimatedItemSize: 100,
        viewportWidth: 393,
        overscan: 100,
        style: { width: 393, height: 120 },
        keyExtractor: (item: { id: string }) => item.id,
        renderItem: ({ item }: { item: { id: string; label: string } }) =>
          h(
            View as any,
            { testID: `col-${item.id}`, style: { width: 100, height: 120 } },
            h(Text as any, null, item.label),
          ),
      }),
      DEFAULT_OPTS,
    );

    try {
      const initialIds = collectTestIds(root.getSceneTree());
      expect(initialIds).toContain('col-h0');
      expect(initialIds).not.toContain('col-h100');
      expect(root.bridge.applier.layerCount).toBeLessThan(40);

      // Scroll horizontally to x = 10000 (index 100)
      const res = root.bridge.dispatchScrollAt(100, 60, { x: 10000, y: 0 });
      expect(res).not.toBeNull();
      expect(res!.dispatched).toBe(true);

      const afterIds = collectTestIds(root.getSceneTree());
      expect(afterIds).not.toContain('col-h0');
      expect(afterIds).toContain('col-h100');
    } finally {
      root.unmount();
    }
  });

  test('virtualized={false} mounts all rows without virtualization spacers', () => {
    const items = Array.from({ length: 120 }, (_, i) => ({ id: `u${i}`, label: `Unvirt ${i}` }));
    const root = renderFabricRoot(
      h(FlatList as any, {
        testID: 'unvirt-list',
        data: items,
        virtualized: false,
        estimatedItemSize: 56,
        style: { width: 393, height: 852 },
        keyExtractor: (item: { id: string }) => item.id,
        renderItem: ({ item }: { item: { id: string; label: string } }) =>
          h(
            View as any,
            { testID: `u-row-${item.id}`, style: { height: 56 } },
            h(Text as any, null, item.label),
          ),
      }),
      DEFAULT_OPTS,
    );

    try {
      const tree = root.getSceneTree();
      const list = findNode(tree, (n) => n.testID === 'unvirt-list');
      expect(list).not.toBeNull();
      expect(list!.children.length).toBe(120);
      const ids = collectTestIds(list);
      expect(ids).toContain('u-row-u0');
      expect(ids).toContain('u-row-u119');
    } finally {
      root.unmount();
    }
  });
});
