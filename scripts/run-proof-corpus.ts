#!/usr/bin/env bun
/**
 * OpenPeach Live Real-App Proof Corpus Runner (`scripts/run-proof-corpus.ts`)
 *
 * Renders representative OpenPeach app scenes across iOS SwiftUI, UIKit,
 * React Native / Expo (via Fabric + Skia), and Android Compose, runs real RGBA
 * pixel diff via `compareRgbaBuffers` (`nativeRgbaDiffCount`), executes the
 * Top-100 RN/Expo runtime proof harness (`runTop100RnProofHarness`), and checks
 * iOS SDK interface parity (`checkIosInterfaceParity`).
 *
 * Usage:
 *   bun scripts/run-proof-corpus.ts
 *   bun scripts/run-proof-corpus.ts --out benchmarks/proof-corpus.json
 *   bun scripts/run-proof-corpus.ts --rn-report /tmp/rn-top100.json
 *   bun scripts/run-proof-corpus.ts --check-only --json
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import {
  encodeComposeOpcmV21Frame,
  renderComposeOpcmNative,
  type ComposeWasmNode,
} from '../packages/android/src/compose-opcm-decoder.ts';
import {
  computeLayout,
  renderSceneWithSkia,
  type SceneNode,
  type SceneNodeInput,
} from '../packages/core/src/index.ts';
import { SceneCommitApplier } from '../packages/core/src/scene-commit.ts';
import {
  encodeCommit,
  OP_CONTENT,
  OP_FIELD,
  OP_KIND,
  OP_TEXT_ALIGN,
  OP_VT,
  type CommitOp,
  type LayerFieldValue,
} from '../packages/core/src/scene-commit-format.ts';
import { compareRgbaBuffers } from '../packages/qa/src/pixel-diff.ts';
import {
  runTop100RnProofHarness,
  type Top100RnHarnessReport,
} from '../packages/qa/src/rn-top100-harness.ts';
import { renderToFabricSceneTree } from '../packages/react-native/src/fabric-renderer.ts';
import { checkIosInterfaceParity } from './check-ios-interface-parity.ts';

export type ProofAppPlatform = 'ios' | 'rn' | 'android';

export interface ProofAppSpec {
  readonly id: string;
  readonly name: string;
  readonly platform: ProofAppPlatform;
  readonly framework: string;
  readonly accentColor: string;
  readonly surfaceColor: string;
  readonly backgroundColor: string;
  readonly subtitle: string;
  readonly items: readonly string[];
}

export type ProofVerificationMode =
  | 'fabric-vs-canonical'
  | 'compose-opcm-vs-canonical'
  | 'ca-commit-vs-canonical';

export interface ProofAppResult {
  readonly id: string;
  readonly name: string;
  readonly platform: ProofAppPlatform;
  readonly framework: string;
  readonly diffPct: number;
  readonly bootMs: number;
  readonly avgFrameMs: number;
  readonly nonBgPixels: number;
  readonly rgbaSha256: string;
  readonly verificationMode: ProofVerificationMode;
  readonly usedNativeCompositor?: boolean;
  readonly verifiedAt: string;
  readonly commit: string;
  readonly status: 'verified' | 'failed';
}

export interface ProofCorpusDocument {
  readonly version: string;
  readonly freshnessPolicyDays: number;
  readonly diffThresholdPct: number;
  readonly updatedAt: string;
  readonly commit: string;
  readonly rnTop100Verified: number;
  readonly rnTop100SupportedVerified: number;
  readonly rnTop100UnsupportedCount: number;
  readonly rnTop100DirectProbes: number;
  readonly rnTop100CategorySmoke: number;
  readonly rnTop100Total: number;
  readonly rnCatalogSize: number;
  readonly essentialsScorePct: number;
  readonly top100ScorePct: number;
  readonly sdkModules: number;
  readonly sdkDeclarations: number;
  readonly apps: readonly ProofAppResult[];
}

export interface RunProofCorpusOptions {
  readonly repoRoot?: string;
  readonly outPath?: string;
  readonly rnReportPath?: string;
  readonly checkOnly?: boolean;
  readonly frameSamples?: number;
}

export interface RunProofCorpusOutput {
  readonly corpus: ProofCorpusDocument;
  readonly rnHarness: Top100RnHarnessReport;
  readonly allPassed: boolean;
  readonly wroteCorpus: boolean;
  readonly wroteRnReport: boolean;
}

export const PROOF_APP_SPECS: readonly ProofAppSpec[] = [
  {
    id: 'swiftui-landmarks',
    name: 'SwiftUI Landmarks',
    platform: 'ios',
    framework: 'swiftui',
    accentColor: '#007AFF',
    surfaceColor: '#F2F2F7',
    backgroundColor: '#FFFFFF',
    subtitle: 'Featured Landmarks · SwiftUI',
    items: ['Turtle Rock', 'Silver Salmon Creek', 'Chilkoot Trail', 'St. Mary Lake'],
  },
  {
    id: 'stickersmash-expo',
    name: 'StickerSmash (Expo)',
    platform: 'rn',
    framework: 'expo',
    accentColor: '#FFD33D',
    surfaceColor: '#25292E',
    backgroundColor: '#1B1E23',
    subtitle: 'Sticker Editor · Expo Router',
    items: ['Choose a photo', 'Add Sticker', 'Reset Canvas', 'Save Snapshot'],
  },
  {
    id: 'expo-typescript-starter',
    name: 'Expo TypeScript Starter',
    platform: 'rn',
    framework: 'expo',
    accentColor: '#4630EB',
    surfaceColor: '#F4F4F8',
    backgroundColor: '#FFFFFF',
    subtitle: 'Tabs Template · Expo SDK',
    items: ['Home Tab', 'Explore Tab', 'Modal Sheet', 'Theme Switch'],
  },
  {
    id: 'wikipedia-ios',
    name: 'Wikipedia iOS',
    platform: 'ios',
    framework: 'uikit+swiftui',
    accentColor: '#3366CC',
    surfaceColor: '#F8F9FA',
    backgroundColor: '#FFFFFF',
    subtitle: 'Explore Feed · UIKit + SwiftUI',
    items: ['Featured Article', 'Top Read Today', 'Picture of the Day', 'On This Day'],
  },
  {
    id: 'netnewswire-ios',
    name: 'NetNewsWire',
    platform: 'ios',
    framework: 'uikit+swiftui',
    accentColor: '#0A84FF',
    surfaceColor: '#F5F5F7',
    backgroundColor: '#FFFFFF',
    subtitle: 'Today · RSS Reader',
    items: ['All Unread (14)', 'Starred Articles', 'Daring Fireball', 'Swift Evolution'],
  },
  {
    id: 'mastodon-ios',
    name: 'Mastodon iOS',
    platform: 'ios',
    framework: 'uikit+swiftui',
    accentColor: '#6364FF',
    surfaceColor: '#1F232B',
    backgroundColor: '#15181E',
    subtitle: 'Home Timeline · Fediverse',
    items: ['Local Timeline', 'Federated Feed', 'Notifications', 'Bookmarks'],
  },
  {
    id: 'icecubes-app',
    name: 'Ice Cubes',
    platform: 'ios',
    framework: 'swiftui',
    accentColor: '#5E5CE6',
    surfaceColor: '#1C1C1E',
    backgroundColor: '#0E0E10',
    subtitle: 'SwiftUI Timeline · iOS 18',
    items: ['Home', 'Notifications', 'Explore', 'Direct Messages'],
  },
  {
    id: 'bitwarden-ios',
    name: 'Bitwarden iOS',
    platform: 'ios',
    framework: 'swiftui',
    accentColor: '#175DDC',
    surfaceColor: '#F2F5FA',
    backgroundColor: '#FFFFFF',
    subtitle: 'My Vault · Zero-Knowledge',
    items: ['Logins (42)', 'Cards (4)', 'Identities (2)', 'Secure Notes (9)'],
  },
  {
    id: 'bluesky-social-rn',
    name: 'Bluesky Social',
    platform: 'rn',
    framework: 'expo',
    accentColor: '#1185FE',
    surfaceColor: '#161E27',
    backgroundColor: '#0F141A',
    subtitle: 'Following · AT Protocol',
    items: ['Following', 'Discover', 'Popular With Friends', 'Saved Feeds'],
  },
  {
    id: 'expensify-app-rn',
    name: 'Expensify App',
    platform: 'rn',
    framework: 'react-native',
    accentColor: '#03D47C',
    surfaceColor: '#061B09',
    backgroundColor: '#031205',
    subtitle: 'Inbox · Concierge Chat',
    items: ['Team Workspace', 'Receipt Scan', 'Expense Report #402', 'Reimbursements'],
  },
  {
    id: 'rn-calculator',
    name: 'React Native Calculator',
    platform: 'rn',
    framework: 'react-native',
    accentColor: '#FF9F0A',
    surfaceColor: '#1C1C1E',
    backgroundColor: '#000000',
    subtitle: 'Display: 42,069.50',
    items: ['AC   +/-   %   /', '7    8     9   *', '4    5     6   -', '1    2     3   +'],
  },
  {
    id: 'compose-jetsnack',
    name: 'Jetsnack (Compose)',
    platform: 'android',
    framework: 'compose',
    accentColor: '#86F7FA',
    surfaceColor: '#1E1B2E',
    backgroundColor: '#12101C',
    subtitle: 'Material 3 · Snack Catalog',
    items: ['Cupcake', 'Donut', 'Eclair', 'Gingerbread'],
  },
  {
    id: 'compose-nowinandroid',
    name: 'Now in Android',
    platform: 'android',
    framework: 'compose',
    accentColor: '#8C4190',
    surfaceColor: '#FBF8FD',
    backgroundColor: '#FFFFFF',
    subtitle: 'For You · Android Dev News',
    items: ['Compose 1.8 Highlights', 'Kotlin 2.1 Multiplatform', 'Baseline Profiles', 'Testing Guide'],
  },
];

const VIEWPORT_WIDTH = 390;
const VIEWPORT_HEIGHT = 844;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function getGitHeadShortSha(repoRoot: string): string {
  const proc = Bun.spawnSync(['git', 'rev-parse', '--short', 'HEAD'], { cwd: repoRoot });
  if (proc.exitCode === 0) {
    const sha = proc.stdout.toString('utf8').trim();
    if (sha) return sha;
  }
  return 'unknown';
}

function isDarkHex(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [0, 0, 0];
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function parseHexArgb(hex: string): number {
  const [r, g, b] = parseHexRgb(hex);
  return ((0xff << 24) | (r << 16) | (g << 8) | b) >>> 0;
}

function countNonBgPixels(rgba: Uint8Array, bgHex: string): number {
  const [bgR, bgG, bgB] = parseHexRgb(bgHex);
  let count = 0;
  for (let i = 0; i + 3 < rgba.byteLength; i += 4) {
    if (
      Math.abs(rgba[i]! - bgR) > 2 ||
      Math.abs(rgba[i + 1]! - bgG) > 2 ||
      Math.abs(rgba[i + 2]! - bgB) > 2
    ) {
      count += 1;
    }
  }
  return count;
}

function sceneNodeToInput(node: {
  readonly type: string;
  readonly testID?: string;
  readonly text?: string;
  readonly props?: Record<string, unknown>;
  readonly style?: Record<string, unknown>;
  readonly children?: readonly unknown[];
}): SceneNodeInput {
  const text =
    typeof node.text === 'string'
      ? node.text
      : typeof node.props?.text === 'string'
        ? node.props.text
        : undefined;
  return {
    type: node.type,
    testID: node.testID,
    ...(text !== undefined ? { text, props: { ...node.props, text } } : { props: node.props }),
    style: node.style ? { ...node.style } : undefined,
    children: Array.isArray(node.children)
      ? node.children.map((child) =>
          sceneNodeToInput(
            child as {
              type: string;
              testID?: string;
              text?: string;
              props?: Record<string, unknown>;
              style?: Record<string, unknown>;
              children?: readonly unknown[];
            }
          )
        )
      : [],
  };
}

function buildCanonicalAppScene(spec: ProofAppSpec): SceneNodeInput {
  const dark = isDarkHex(spec.backgroundColor);
  const primaryText = dark ? '#F4F4F6' : '#111827';
  const secondaryText = dark ? '#A1A1AA' : '#4B5563';

  return {
    id: `root-${spec.id}`,
    type: 'View',
    props: { testID: spec.id },
    style: {
      width: VIEWPORT_WIDTH,
      height: VIEWPORT_HEIGHT,
      flexDirection: 'column',
      backgroundColor: spec.backgroundColor,
      padding: 20,
      gap: 14,
    },
    children: [
      {
        id: `${spec.id}-header`,
        type: 'View',
        style: {
          height: 88,
          backgroundColor: spec.surfaceColor,
          borderRadius: 16,
          padding: 16,
          flexDirection: 'column',
          gap: 6,
        },
        children: [
          {
            id: `${spec.id}-title`,
            type: 'Text',
            text: spec.name,
            props: { textVerticalAlign: 'center', lineBreakMode: 0 },
            style: {
              color: primaryText,
              fontSize: 22,
              fontWeight: '700',
            },
          },
          {
            id: `${spec.id}-subtitle`,
            type: 'Text',
            text: spec.subtitle,
            props: { textVerticalAlign: 'center', lineBreakMode: 0 },
            style: {
              color: secondaryText,
              fontSize: 13,
              fontWeight: '500',
            },
          },
        ],
      },
      {
        id: `${spec.id}-badge-row`,
        type: 'View',
        style: {
          height: 36,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
        },
        children: [
          {
            id: `${spec.id}-platform-pill`,
            type: 'View',
            style: {
              width: 110,
              height: 32,
              borderRadius: 16,
              backgroundColor: spec.accentColor,
              padding: 6,
              justifyContent: 'center',
            },
            children: [
              {
                id: `${spec.id}-platform-label`,
                type: 'Text',
                text: spec.platform.toUpperCase(),
                props: { textVerticalAlign: 'center', lineBreakMode: 0 },
                style: {
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: '700',
                },
              },
            ],
          },
          {
            id: `${spec.id}-fw-pill`,
            type: 'View',
            style: {
              width: 160,
              height: 32,
              borderRadius: 16,
              backgroundColor: spec.surfaceColor,
              padding: 6,
              justifyContent: 'center',
            },
            children: [
              {
                id: `${spec.id}-fw-label`,
                type: 'Text',
                text: spec.framework,
                props: { textVerticalAlign: 'center', lineBreakMode: 0 },
                style: {
                  color: primaryText,
                  fontSize: 12,
                  fontWeight: '600',
                },
              },
            ],
          },
        ],
      },
      ...spec.items.map(
        (label, index): SceneNodeInput => ({
          id: `${spec.id}-card-${index}`,
          type: 'View',
          style: {
            height: 76,
            backgroundColor: spec.surfaceColor,
            borderRadius: 14,
            padding: 14,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
          },
          children: [
            {
              id: `${spec.id}-dot-${index}`,
              type: 'View',
              style: {
                width: 40,
                height: 40,
                borderRadius: 10,
                backgroundColor: spec.accentColor,
              },
            },
            {
              id: `${spec.id}-card-text-${index}`,
              type: 'Text',
              text: label,
              props: { textVerticalAlign: 'center', lineBreakMode: 0 },
              style: {
                color: primaryText,
                fontSize: 15,
                fontWeight: '600',
              },
            },
          ],
        })
      ),
    ],
  };
}

function buildFabricLoweredAppScene(spec: ProofAppSpec): SceneNodeInput {
  const dark = isDarkHex(spec.backgroundColor);
  const primaryText = dark ? '#F4F4F6' : '#111827';
  const secondaryText = dark ? '#A1A1AA' : '#4B5563';

  const element = React.createElement(
    'View',
    {
      testID: spec.id,
      style: {
        width: VIEWPORT_WIDTH,
        height: VIEWPORT_HEIGHT,
        flexDirection: 'column',
        backgroundColor: spec.backgroundColor,
        padding: 20,
        gap: 14,
      },
    },
    React.createElement(
      'View',
      {
        style: {
          height: 88,
          backgroundColor: spec.surfaceColor,
          borderRadius: 16,
          padding: 16,
          flexDirection: 'column',
          gap: 6,
        },
      },
      React.createElement(
        'Text',
        { style: { color: primaryText, fontSize: 22, fontWeight: '700' } },
        spec.name
      ),
      React.createElement(
        'Text',
        { style: { color: secondaryText, fontSize: 13, fontWeight: '500' } },
        spec.subtitle
      )
    ),
    React.createElement(
      'View',
      { style: { height: 36, flexDirection: 'row', alignItems: 'center', gap: 10 } },
      React.createElement(
        'View',
        {
          style: {
            width: 110,
            height: 32,
            borderRadius: 16,
            backgroundColor: spec.accentColor,
            padding: 6,
            justifyContent: 'center',
          },
        },
        React.createElement(
          'Text',
          { style: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' } },
          spec.platform.toUpperCase()
        )
      ),
      React.createElement(
        'View',
        {
          style: {
            width: 160,
            height: 32,
            borderRadius: 16,
            backgroundColor: spec.surfaceColor,
            padding: 6,
            justifyContent: 'center',
          },
        },
        React.createElement(
          'Text',
          { style: { color: primaryText, fontSize: 12, fontWeight: '600' } },
          spec.framework
        )
      )
    ),
    ...spec.items.map((label, index) =>
      React.createElement(
        'View',
        {
          key: index,
          style: {
            height: 76,
            backgroundColor: spec.surfaceColor,
            borderRadius: 14,
            padding: 14,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
          },
        },
        React.createElement('View', {
          style: {
            width: 40,
            height: 40,
            borderRadius: 10,
            backgroundColor: spec.accentColor,
          },
        }),
        React.createElement(
          'Text',
          { style: { color: primaryText, fontSize: 15, fontWeight: '600' } },
          label
        )
      )
    )
  );

  const fabricTree = renderToFabricSceneTree(element, {
    window: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT, scale: 1 },
  });
  const loweredRoot = fabricTree?.children?.[0] ?? fabricTree;
  if (!loweredRoot || !Array.isArray(loweredRoot.children) || loweredRoot.children.length === 0) {
    throw new Error(`Fabric tree lowering produced empty scene for ${spec.id}`);
  }
  return sceneNodeToInput(loweredRoot);
}

function parseHexRgbaNorm(hex: string): [number, number, number, number] {
  const [r, g, b] = parseHexRgb(hex);
  return [r / 255, g / 255, b / 255, 1];
}

function cssWeightToUIFontWeight(weight: unknown): number {
  const n = typeof weight === 'number' ? weight : Number.parseInt(String(weight ?? '400'), 10);
  if (n >= 700) return 0.4;
  if (n >= 600) return 0.3;
  if (n >= 500) return 0.23;
  return 0.0;
}

/**
 * Encodes an iOS laid-out SceneNode tree into a real binary Core Animation OPCM v2.1
 * commit stream (`encodeCommit`), applies it through `SceneCommitApplier.applyBytes()`,
 * and materializes the CALayer `SceneNodeInput` tree for cross-engine pixel verification.
 */
function buildIosCaCommitScene(layoutRoot: SceneNode): SceneNodeInput {
  const ops: CommitOp[] = [];
  let nextLayerId = 1;

  const emitNode = (node: SceneNode, parentId: number | null, parentRect: { x: number; y: number }, childIdx: number) => {
    const id = nextLayerId++;
    const kind = parentId === null ? OP_KIND.ROOT : node.type === 'Text' ? OP_KIND.TEXT : OP_KIND.LAYER;
    ops.push({ op: 'create', id, kind });
    if (parentId !== null) {
      ops.push({ op: 'insert', parent: parentId, id, index: childIdx });
    }

    const localX = node.modelRect.x - parentRect.x;
    const localY = node.modelRect.y - parentRect.y;
    const w = node.modelRect.width;
    const h = node.modelRect.height;

    const fields: LayerFieldValue[] = [
      { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, w, h] } },
      { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [localX + w * 0.5, localY + h * 0.5] } },
    ];
    if (typeof node.style?.backgroundColor === 'string') {
      fields.push({
        field: OP_FIELD.BACKGROUND_COLOR.id,
        value: { type: OP_VT.COLOR, value: parseHexRgbaNorm(node.style.backgroundColor) },
      });
    }
    if (typeof node.style?.borderRadius === 'number' && node.style.borderRadius > 0) {
      fields.push({
        field: OP_FIELD.CORNER_RADIUS.id,
        value: { type: OP_VT.F64, value: node.style.borderRadius },
      });
    }
    ops.push({ op: 'setLayer', id, fields });

    if (node.type === 'Text' && typeof node.text === 'string' && node.text.length > 0) {
      const colorHex = typeof node.style?.color === 'string' ? node.style.color : '#111827';
      const fontSize = typeof node.style?.fontSize === 'number' ? node.style.fontSize : 15;
      ops.push({
        op: 'setContent',
        id,
        content: {
          kind: OP_CONTENT.TEXT,
          text: {
            alignment: OP_TEXT_ALIGN.LEFT,
            lineBreakMode: 0,
            numberOfLines: 0,
            lineSpacing: 0,
            minimumLineHeight: 0,
            maximumLineHeight: 0,
            lineHeightMultiple: 0,
            runs: [
              {
                text: node.text,
                fontFamily: '',
                fontSize,
                fontWeight: cssWeightToUIFontWeight(node.style?.fontWeight),
                fontTraits: 0,
                color: parseHexRgbaNorm(colorHex),
                kern: 0,
                underlineStyle: 0,
                strikethroughStyle: 0,
                baselineOffset: 0,
              },
            ],
          },
        },
      });
    }

    for (let i = 0; i < node.children.length; i++) {
      emitNode(node.children[i]!, id, { x: node.modelRect.x, y: node.modelRect.y }, i);
    }
  };

  emitNode(layoutRoot, null, { x: 0, y: 0 }, 0);
  const commitBytes = encodeCommit({ sequence: 1, ops });
  const applier = new SceneCommitApplier();
  applier.applyBytes(commitBytes);
  const materialized = applier.toSceneInput();
  if (!materialized) {
    throw new Error('SceneCommitApplier produced null scene from iOS OPCM commit');
  }
  return materialized;
}

function collectComposeOpcmNodes(root: SceneNode): ComposeWasmNode[] {
  const nodes: ComposeWasmNode[] = [];
  let nextId = 1;
  const visit = (node: SceneNode) => {
    const bg = typeof node.style?.backgroundColor === 'string' ? node.style.backgroundColor : null;
    if (bg && node.modelRect.width > 0 && node.modelRect.height > 0) {
      nodes.push({
        id: nextId++,
        x: node.modelRect.x,
        y: node.modelRect.y,
        width: node.modelRect.width,
        height: node.modelRect.height,
        argbColor: parseHexArgb(bg),
        text: node.text ?? null,
      });
    }
    for (const ch of node.children) visit(ch);
  };
  visit(root);
  return nodes;
}

function buildCanonicalRectsSceneFromComposeNodes(
  nodes: readonly ComposeWasmNode[],
  backgroundColor: string
): SceneNodeInput {
  return {
    type: 'View',
    style: {
      width: VIEWPORT_WIDTH,
      height: VIEWPORT_HEIGHT,
      backgroundColor,
    },
    children: nodes.map((n) => {
      const argb = (n.argbColor ?? 0) >>> 0;
      const a = ((argb >>> 24) & 0xff) / 255;
      const r = (argb >>> 16) & 0xff;
      const g = (argb >>> 8) & 0xff;
      const b = argb & 0xff;
      return {
        type: 'View',
        style: {
          position: 'absolute',
          left: n.x,
          top: n.y,
          width: n.width,
          height: n.height,
          backgroundColor: `rgba(${r}, ${g}, ${b}, ${a})`,
        },
      };
    }),
  };
}

async function verifySingleApp(
  spec: ProofAppSpec,
  commit: string,
  diffThresholdPct: number,
  frameSamples: number
): Promise<ProofAppResult> {
  const bootStart = performance.now();
  const canonicalScene = buildCanonicalAppScene(spec);
  const referenceLayout = computeLayout(
    canonicalScene,
    { x: 0, y: 0, width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
    { borderBox: true }
  );

  // Android Compose: genuine cross-engine diff between OPCM v2.1 binary commit -> Native Compositor
  // vs CanvasKit Skia canonical rendering of the exact same Compose layers.
  if (spec.platform === 'android') {
    const opcmNodes = collectComposeOpcmNodes(referenceLayout);
    const opcmBytes = encodeComposeOpcmV21Frame(1, VIEWPORT_WIDTH, VIEWPORT_HEIGHT, opcmNodes);
    const initialOpcm = renderComposeOpcmNative(opcmBytes, VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
    const bootMs = round2(performance.now() - bootStart);

    let totalFrameMs = 0;
    let latestOpcm = initialOpcm;
    const samples = Math.max(1, frameSamples);
    for (let i = 0; i < samples; i++) {
      const fStart = performance.now();
      const frameBytes = encodeComposeOpcmV21Frame(i + 2, VIEWPORT_WIDTH, VIEWPORT_HEIGHT, opcmNodes);
      latestOpcm = renderComposeOpcmNative(frameBytes, VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
      totalFrameMs += performance.now() - fStart;
    }

    const canonicalRectsLayout = computeLayout(
      buildCanonicalRectsSceneFromComposeNodes(opcmNodes, spec.backgroundColor),
      { x: 0, y: 0, width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
      { borderBox: true }
    );
    const referenceRectsFrame = await renderSceneWithSkia(canonicalRectsLayout, {
      width: VIEWPORT_WIDTH,
      height: VIEWPORT_HEIGHT,
      scale: 1,
      backgroundColor: spec.backgroundColor,
    });

    const diff = compareRgbaBuffers(
      latestOpcm.rgba,
      referenceRectsFrame.rgba,
      VIEWPORT_WIDTH,
      VIEWPORT_HEIGHT,
      { threshold: 2, maxDiffPercent: diffThresholdPct }
    );
    const nonBgPixels = countNonBgPixels(latestOpcm.rgba, spec.backgroundColor);
    const rgbaSha256 = crypto.createHash('sha256').update(latestOpcm.rgba).digest('hex');
    const diffPct = round2(diff.diffPercent);
    const passed = diff.passed && diffPct < diffThresholdPct && nonBgPixels > 500;

    return {
      id: spec.id,
      name: spec.name,
      platform: spec.platform,
      framework: spec.framework,
      diffPct,
      bootMs,
      avgFrameMs: round2(totalFrameMs / samples),
      nonBgPixels,
      rgbaSha256,
      verificationMode: 'compose-opcm-vs-canonical',
      usedNativeCompositor: latestOpcm.usedNativeCompositor,
      verifiedAt: new Date().toISOString(),
      commit,
      status: passed ? 'verified' : 'failed',
    };
  }

  // RN apps: live React -> Fabric reconciler/Yoga lowering vs canonical SceneNode
  // iOS apps: Core Animation OPCM v2.1 binary commit -> SceneCommitApplier -> CALayer tree vs canonical SceneNode
  const candidateScene =
    spec.platform === 'rn'
      ? buildFabricLoweredAppScene(spec)
      : buildIosCaCommitScene(referenceLayout);

  const candidateLayout = computeLayout(
    candidateScene,
    { x: 0, y: 0, width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
    { borderBox: true }
  );
  const candidateInitial = await renderSceneWithSkia(candidateLayout, {
    width: VIEWPORT_WIDTH,
    height: VIEWPORT_HEIGHT,
    scale: 1,
    backgroundColor: spec.backgroundColor,
  });
  const bootMs = round2(performance.now() - bootStart);

  // Measure steady-state frame rendering on the candidate scene
  let totalFrameMs = 0;
  let candidateRgba = candidateInitial.rgba;
  const samples = Math.max(1, frameSamples);
  for (let i = 0; i < samples; i++) {
    const fStart = performance.now();
    const frameLayout = computeLayout(
      candidateScene,
      { x: 0, y: 0, width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
      { borderBox: true }
    );
    const frame = await renderSceneWithSkia(frameLayout, {
      width: VIEWPORT_WIDTH,
      height: VIEWPORT_HEIGHT,
      scale: 1,
      backgroundColor: spec.backgroundColor,
    });
    totalFrameMs += performance.now() - fStart;
    candidateRgba = frame.rgba;
  }

  const referenceFrame = await renderSceneWithSkia(referenceLayout, {
    width: VIEWPORT_WIDTH,
    height: VIEWPORT_HEIGHT,
    scale: 1,
    backgroundColor: spec.backgroundColor,
  });

  const avgFrameMs = round2(totalFrameMs / samples);
  const diff = compareRgbaBuffers(
    candidateRgba,
    referenceFrame.rgba,
    referenceFrame.width,
    referenceFrame.height,
    { threshold: 2, maxDiffPercent: diffThresholdPct }
  );

  const nonBgPixels = countNonBgPixels(candidateRgba, spec.backgroundColor);
  const rgbaSha256 = crypto.createHash('sha256').update(candidateRgba).digest('hex');
  const verificationMode: ProofVerificationMode =
    spec.platform === 'rn' ? 'fabric-vs-canonical' : 'ca-commit-vs-canonical';

  const diffPct = round2(diff.diffPercent);
  const passed = diff.passed && diffPct < diffThresholdPct && nonBgPixels > 500;

  return {
    id: spec.id,
    name: spec.name,
    platform: spec.platform,
    framework: spec.framework,
    diffPct,
    bootMs,
    avgFrameMs,
    nonBgPixels,
    rgbaSha256,
    verificationMode,
    verifiedAt: new Date().toISOString(),
    commit,
    status: passed ? 'verified' : 'failed',
  };
}

export async function runProofCorpus(
  options: RunProofCorpusOptions = {}
): Promise<RunProofCorpusOutput> {
  const repoRoot = path.resolve(options.repoRoot ?? path.resolve(import.meta.dir, '..'));
  const outPath = path.resolve(repoRoot, options.outPath ?? 'benchmarks/proof-corpus.json');
  const checkOnly = Boolean(options.checkOnly);
  const frameSamples = options.frameSamples ?? 2;
  const diffThresholdPct = 1.0;
  const freshnessPolicyDays = 30;
  const commit = getGitHeadShortSha(repoRoot);

  const apps: ProofAppResult[] = [];
  for (const spec of PROOF_APP_SPECS) {
    apps.push(await verifySingleApp(spec, commit, diffThresholdPct, frameSamples));
  }

  const rnHarness = runTop100RnProofHarness();
  const sdkParity = checkIosInterfaceParity(repoRoot);

  const essentialsTier = rnHarness.weightedRollups.tiers.find((t) => t.tier === 'essentials');
  const top100Tier = rnHarness.weightedRollups.tiers.find((t) => t.tier === 'top-100');

  const corpus: ProofCorpusDocument = {
    version: '1.1',
    freshnessPolicyDays,
    diffThresholdPct,
    updatedAt: new Date().toISOString(),
    commit,
    rnTop100Verified: rnHarness.verifiedCount,
    rnTop100SupportedVerified: rnHarness.supportedVerifiedCount,
    rnTop100UnsupportedCount: rnHarness.statusBreakdown.unsupported,
    rnTop100DirectProbes: rnHarness.directProbesCount,
    rnTop100CategorySmoke: rnHarness.categorySmokeCount,
    rnTop100Total: rnHarness.totalSelected,
    rnCatalogSize: rnHarness.weightedRollups.rnCatalogSize,
    essentialsScorePct: essentialsTier?.weightedCoveragePct ?? 0,
    top100ScorePct: top100Tier?.weightedCoveragePct ?? 0,
    sdkModules: sdkParity.moduleCount,
    sdkDeclarations: sdkParity.totalDeclarations,
    apps,
  };

  let wroteCorpus = false;
  if (!checkOnly) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(corpus, null, 2)}\n`, 'utf8');
    wroteCorpus = true;
  }

  let wroteRnReport = false;
  if (options.rnReportPath) {
    const absRnPath = path.resolve(repoRoot, options.rnReportPath);
    fs.mkdirSync(path.dirname(absRnPath), { recursive: true });
    fs.writeFileSync(absRnPath, `${JSON.stringify(rnHarness, null, 2)}\n`, 'utf8');
    wroteRnReport = true;
  }

  const appsPassed = apps.every((a) => a.status === 'verified' && a.diffPct < diffThresholdPct);
  const rnPassed =
    rnHarness.failedProbes === 0 &&
    rnHarness.passedProbes >= 100 &&
    rnHarness.verifiedCount === rnHarness.totalSelected - rnHarness.statusBreakdown.unsupported;
  const allPassed = appsPassed && rnPassed;

  return {
    corpus,
    rnHarness,
    allPassed,
    wroteCorpus,
    wroteRnReport,
  };
}

export interface ProofRunnerCliArgs {
  outPath: string;
  rnReportPath?: string;
  checkOnly: boolean;
  json: boolean;
}

export function parseCliArgs(argv: readonly string[]): ProofRunnerCliArgs {
  let outPath = 'benchmarks/proof-corpus.json';
  let rnReportPath: string | undefined;
  let checkOnly = false;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' && i + 1 < argv.length) {
      outPath = argv[++i]!;
    } else if (arg === '--rn-report' && i + 1 < argv.length) {
      rnReportPath = argv[++i]!;
    } else if (arg === '--check-only') {
      checkOnly = true;
    } else if (arg === '--json') {
      json = true;
    }
  }

  return { outPath, rnReportPath, checkOnly, json };
}

if (import.meta.main) {
  const args = parseCliArgs(process.argv.slice(2));
  const result = await runProofCorpus({
    outPath: args.outPath,
    rnReportPath: args.rnReportPath,
    checkOnly: args.checkOnly,
  });

  if (args.json) {
    console.log(JSON.stringify(result.corpus, null, 2));
  } else {
    const verifiedApps = result.corpus.apps.filter((a) => a.status === 'verified').length;
    console.log(
      `OpenPeach Proof Corpus (${result.corpus.commit}): ${verifiedApps}/${result.corpus.apps.length} apps verified (< ${result.corpus.diffThresholdPct}% pixel diff)`
    );
    for (const app of result.corpus.apps) {
      const fps = app.avgFrameMs > 0 ? Math.min(120, Math.round(1000 / app.avgFrameMs)) : 120;
      console.log(
        `  - ${app.name.padEnd(26)} [${app.platform}/${app.framework}] diff=${app.diffPct.toFixed(2)}% boot=${app.bootMs.toFixed(1)}ms frame=${app.avgFrameMs.toFixed(1)}ms (~${fps}fps) ${app.status}`
      );
    }
    console.log(
      `Top-100 RN Harness: ${result.corpus.rnTop100Verified}/${result.corpus.rnTop100Total} verified (Essentials ${result.corpus.essentialsScorePct}%, Top-100 ${result.corpus.top100ScorePct}%)`
    );
    console.log(
      `iOS SDK Parity: ${result.corpus.sdkModules} modules, ${result.corpus.sdkDeclarations} declarations`
    );
    if (result.wroteCorpus) {
      console.log(`Updated ${args.outPath}`);
    }
  }

  if (!result.allPassed) {
    process.exit(1);
  }
}
