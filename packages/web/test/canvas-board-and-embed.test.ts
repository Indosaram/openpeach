import { describe, expect, test } from 'bun:test';
import React from 'react';
import {
  computeDynamicTileFps,
  mountCanvasBoard,
} from '../src/canvas-board.ts';
import {
  SymbolLibraryRegistry,
  generateSymbolReplacementSnippet,
} from '../src/symbol-library.ts';
import {
  OPENPEACH_SIMULATOR_TAG,
  buildEmbedIframeSrc,
  defineOpenPeachSimulatorElement,
  validateEmbedConfig,
} from '../src/embed-element.ts';
import { OpenPeachSimulator, buildOpenPeachSimulatorElementProps } from '../../sdk/react.ts';

describe('Epic 2.2: Multi-Sim Canvas Board, Symbol Library & Embed SDK', () => {
  test('mountCanvasBoard syncs sims/previews/recordings, scales LOD/FPS with zoom, clones Symbols & toggles Outline', async () => {
    const deliveredComments: unknown[] = [];
    const copiedSnippets: string[] = [];

    const board = mountCanvasBoard({
      dispatcher: {
        sendComment: (payload) => {
          deliveredComments.push(payload);
        },
        // Return false to test clipboard fallback when no agent is attached
        sendReplaceWithSymbol: () => false,
        copyToClipboard: (text) => {
          copiedSnippets.push(text);
        },
      },
    });

    const added = board.syncTilesFromSources({
      sims: [{ id: 'a1', appName: 'Landmarks', device: 'iphone-17-pro', project: 'ios-app', author: 'alice' }],
      previews: [{ id: 'p1', title: 'PR #42 Preview', project: 'ios-app', author: 'bob', url: 'https://example.test/p1' }],
      recordings: [{ id: 'r1', title: 'Checkout Flow', project: 'rn-app', author: 'alice', path: '/tmp/flow.oprec' }],
    });
    expect(added).toHaveLength(3);

    // Zoom out -> LOD drops to low -> 10 FPS; focus tile -> full LOD -> 60 FPS
    board.controller.setCamera({ zoom: 0.25 });
    const zoomedOutTile = board.controller.getTile('sim-a1')!;
    expect(zoomedOutTile.renderQuality).toBe('low');
    expect(computeDynamicTileFps(zoomedOutTile.renderQuality)).toBe(10);

    board.controller.focusTile('sim-a1');
    expect(board.controller.getTile('sim-a1')!.renderQuality).toBe('full');
    expect(computeDynamicTileFps('full')).toBe(60);
    board.controller.exitFocus();

    // Clone live simulator tile as editable Symbol & toggle Outline mode
    board.selectTile('sim-a1');
    const symTile = board.cloneSelectedAsSymbol('normal');
    expect(symTile).not.toBeNull();
    expect(symTile!.kind).toBe('symbol');
    expect(symTile!.symbolData?.look).toBe('normal');

    const outlineTile = board.toggleSelectedSymbolOutline();
    expect(outlineTile!.symbolData?.look).toBe('outline');

    // Drop a Cupertino control symbol onto board
    const dropped = board.dropLibrarySymbol('cupertino/button', 500, 120);
    expect(dropped).not.toBeNull();
    expect(dropped!.symbolData?.library).toBe('cupertino');

    // Replace-With (`D`) generates SwiftUI code snippet and falls back to clipboard when agent absent
    const replaced = await board.replaceElementWithSymbol('sim-a1', 'submit-cta', 'cupertino/button', {
      note: 'Upgrade CTA to prominent button',
      codeTarget: 'swiftui',
    });
    expect(replaced).not.toBeNull();
    expect(replaced!.deliveredToAgent).toBe(false);
    expect(replaced!.codeSnippet).toContain('Button("Continue")');
    expect(replaced!.codeSnippet).toContain('// replaces #submit-cta');
    expect(copiedSnippets).toHaveLength(1);

    // Pin element comment (`C`) -> dispatches to agent + exports `.oprec` comments
    const pinned = await board.pinCommentRegion({
      tileId: 'sim-a1',
      rect: { x: 20, y: 140, width: 180, height: 48 },
      body: 'Increase contrast on subtitle',
      author: 'alice',
      nodeTestId: 'hero-subtitle',
      nodePath: ['Root', 'HeroCard', 'Text#hero-subtitle'],
    });
    expect(pinned.comment.nodeTestId).toBe('hero-subtitle');
    expect(deliveredComments).toHaveLength(1);
    const exported = board.exportOprecComments('sim-a1');
    expect(exported.format).toBe('openpeach-oprec-comments/v1');
    expect(exported.comments).toHaveLength(1);

    board.dispose();
  });

  test('SymbolLibraryRegistry searches Cupertino, Material, and Team libraries and generates RN/SwiftUI snippets', () => {
    const reg = new SymbolLibraryRegistry();
    reg.registerTeamSymbol({
      id: 'team/promo-banner',
      name: 'PromoBanner',
      category: 'Marketing',
      description: 'Reusable team promo strip',
      width: 360,
      height: 64,
      tags: ['banner', 'promo'],
      scene: { type: 'View', testID: 'promo-banner', style: { backgroundColor: '#111111', borderRadius: 12 } },
    });

    expect(reg.list({ library: 'cupertino' }).length).toBeGreaterThanOrEqual(5);
    expect(reg.list({ library: 'material' }).length).toBeGreaterThanOrEqual(5);
    expect(reg.list({ library: 'team', query: 'promo' })).toHaveLength(1);

    const matBtn = reg.get('material/button') ?? reg.list({ library: 'material' })[0]!;
    const rnSnippet = generateSymbolReplacementSnippet(matBtn, {
      target: 'react-native',
      targetNodeTestId: 'action-cta',
    });
    expect(rnSnippet).toContain('testID="action-cta"');
  });

  test('Embed SDK validates browser/remote configs, builds iframe URLs, and renders <OpenPeachSimulator> React element', () => {
    expect(
      validateEmbedConfig({
        mode: 'browser',
        simId: null,
        token: null,
        buildId: null,
        device: 'iphone-17-pro',
        hubUrl: '',
        bundleUrl: null,
      })
    ).toBeNull();

    expect(
      validateEmbedConfig({
        mode: 'remote',
        simId: null,
        token: null,
        buildId: null,
        device: 'iphone-17-pro',
        hubUrl: 'https://hub.example.com',
        bundleUrl: null,
      })
    ).toContain('requires either "sim-id" or "build-id"');

    const src = buildEmbedIframeSrc({
      mode: 'remote',
      simId: 'a1',
      token: 'tok-123',
      buildId: 'bld-9',
      device: 'iphone-17-pro',
      hubUrl: 'https://hub.example.com/',
      bundleUrl: null,
    });
    expect(src).toBe('https://hub.example.com/?embed=1&mode=remote&device=iphone-17-pro&sim=a1&build=bld-9&token=tok-123');

    const el = React.createElement(OpenPeachSimulator, {
      mode: 'remote',
      simId: 'a1',
      token: 'tok-123',
      device: 'iphone-17-pro',
      hubUrl: 'https://hub.example.com',
    });
    expect(React.isValidElement(el)).toBe(true);
    expect(el.type).toBe(OpenPeachSimulator);

    const domProps = buildOpenPeachSimulatorElementProps({
      mode: 'remote',
      simId: 'a1',
      token: 'tok-123',
      device: 'iphone-17-pro',
      hubUrl: 'https://hub.example.com',
    });
    expect(domProps.mode).toBe('remote');
    expect(domProps['sim-id']).toBe('a1');
    expect(domProps.token).toBe('tok-123');
    expect(domProps['hub-url']).toBe('https://hub.example.com');

    // Custom element registry registration works cleanly
    const registered = new Map<string, unknown>();
    const defined = defineOpenPeachSimulatorElement({
      get: (name) => registered.get(name) as CustomElementConstructor | undefined,
      define: (name, ctor) => registered.set(name, ctor),
    });
    expect(defined).toBe(true);
    expect(registered.has(OPENPEACH_SIMULATOR_TAG)).toBe(true);
  });
});
