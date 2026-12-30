/**
 * OpenPeach "Develop iOS in iOS" Studio Backend
 *
 * Provides LAN discovery + terminal QR rendering, path-confined Swift file R/W,
 * atomic snapshot/undo stack, Quick-Mod recipes, new-game template scaffolding, the bridge
 * to the preview tab, and the `/api/studio/*` REST API handler that the page and external
 * coding agents use.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSerialQueue } from './serial-queue.ts';
import type { StudioAccess } from './studio-access.ts';
import {
  StudioBuildFailure,
  type StudioActivitySource,
  type StudioChange,
  type StudioEditStat,
  type StudioLive,
} from './studio-live.ts';

// ---------------------------------------------------------------------------
// LAN Discovery & Terminal QR Code
// ---------------------------------------------------------------------------

function isPrivateLanIpv4(ip: string): boolean {
  if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;
  if (ip.startsWith('172.')) {
    const second = Number(ip.split('.')[1]);
    return Number.isInteger(second) && second >= 16 && second <= 31;
  }
  return false;
}

/**
 * Detects the best non-internal IPv4 address for LAN access from an iPhone.
 * Prefers RFC1918 private LAN addresses (192.168.x.x, 10.x.x.x, 172.16-31.x.x),
 * then other non-link-local IPv4 addresses.
 */
export function detectLanIpv4(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()
): string | null {
  const candidates: string[] = [];
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      const family = info.family as string | number;
      if ((family === 'IPv4' || family === 4) && !info.internal && info.address) {
        candidates.push(info.address);
      }
    }
  }
  if (candidates.length === 0) return null;
  const rfc1918 = candidates.find(isPrivateLanIpv4);
  if (rfc1918) return rfc1918;
  const nonLinkLocal = candidates.find((ip) => !ip.startsWith('169.254.'));
  return nonLinkLocal ?? candidates[0] ?? null;
}

/**
 * Builds an iPhone-reachable LAN URL for a bound port and host.
 * Returns `null` when bound strictly to loopback (`127.0.0.1`, `localhost`, `::1`)
 * or when no non-internal IPv4 interface is available.
 */
export function buildLanUrl(
  port: number,
  host?: string,
  interfaces?: NodeJS.Dict<os.NetworkInterfaceInfo[]>
): string | null {
  const trimmed = (host ?? '').trim();
  if (trimmed === '127.0.0.1' || trimmed === 'localhost' || trimmed === '::1') {
    return null;
  }
  if (trimmed && trimmed !== '0.0.0.0' && trimmed !== '::' && trimmed !== '*') {
    const formattedHost = trimmed.includes(':') && !trimmed.startsWith('[') ? `[${trimmed}]` : trimmed;
    return `http://${formattedHost}:${port}`;
  }
  const lanIp = detectLanIpv4(interfaces);
  if (!lanIp) return null;
  return `http://${lanIp}:${port}`;
}

// Compact QR Code (Byte mode, ECC Level L, Versions 1-4, Mask 0) for terminal banners.
const QR_VERSION_PARAMS: Array<{
  version: number;
  size: number;
  dataCodewords: number;
  eccCodewords: number;
  alignCenter: number | null;
}> = [
  { version: 1, size: 21, dataCodewords: 19, eccCodewords: 7, alignCenter: null },
  { version: 2, size: 25, dataCodewords: 34, eccCodewords: 10, alignCenter: 18 },
  { version: 3, size: 29, dataCodewords: 55, eccCodewords: 15, alignCenter: 22 },
  { version: 4, size: 33, dataCodewords: 80, eccCodewords: 20, alignCenter: 26 },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly: number[] = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j]! ^= poly[j]!;
      next[j + 1]! ^= gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return Uint8Array.from(poly);
}

function rsComputeEcc(data: Uint8Array, eccCount: number): Uint8Array {
  const gen = rsGeneratorPoly(eccCount);
  const rem = new Uint8Array(eccCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[eccCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < eccCount; j++) {
        rem[j]! ^= gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

function encodeQrMatrix(text: string): { size: number; grid: Uint8Array[] } | null {
  const bytes = new TextEncoder().encode(text);
  const spec = QR_VERSION_PARAMS.find((p) => bytes.length + 2 <= p.dataCodewords);
  if (!spec) return null;

  // Build bit stream: Byte mode (0100), 8-bit length, payload, terminator, pad bytes.
  const bits: number[] = [];
  const pushBits = (val: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  const maxDataBits = spec.dataCodewords * 8;
  const termLen = Math.min(4, maxDataBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = new Uint8Array(spec.dataCodewords);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j]!;
    dataBytes[byteIdx++] = v;
  }
  const padCycle = [0xec, 0x11];
  let padIdx = 0;
  while (byteIdx < spec.dataCodewords) {
    dataBytes[byteIdx++] = padCycle[padIdx++ % 2]!;
  }

  const eccBytes = rsComputeEcc(dataBytes, spec.eccCodewords);
  const allCodewords = new Uint8Array(dataBytes.length + eccBytes.length);
  allCodewords.set(dataBytes, 0);
  allCodewords.set(eccBytes, dataBytes.length);

  const size = spec.size;
  const grid = Array.from({ length: size }, () => new Uint8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setModule = (r: number, c: number, dark: boolean, isFunc = true) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    grid[r]![c] = dark ? 1 : 0;
    if (isFunc) reserved[r]![c] = 1;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setModule(r, c, inOuter && (isBorder || isCenter), true);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  if (spec.alignCenter !== null) {
    const ac = spec.alignCenter;
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
        setModule(ac + dr, ac + dc, dark, true);
      }
    }
  }

  for (let i = 8; i < size - 8; i++) {
    setModule(6, i, i % 2 === 0, true);
    setModule(i, 6, i % 2 === 0, true);
  }
  setModule(size - 8, 8, true, true);

  // Reserve format info modules (ECC L = 01, Mask 0 = 000 -> format bits 111011111000100)
  const formatBits = 0b111011111000100;
  for (let i = 0; i <= 5; i++) setModule(8, i, Boolean((formatBits >>> (14 - i)) & 1), true);
  setModule(8, 7, Boolean((formatBits >>> 8) & 1), true);
  setModule(8, 8, Boolean((formatBits >>> 7) & 1), true);
  setModule(7, 8, Boolean((formatBits >>> 6) & 1), true);
  for (let i = 9; i < 15; i++) setModule(14 - i, 8, Boolean((formatBits >>> (14 - i)) & 1), true);

  for (let i = 0; i < 8; i++) setModule(8, size - 1 - i, Boolean((formatBits >>> i) & 1), true);
  for (let i = 8; i < 15; i++) setModule(size - 15 + i, 8, Boolean((formatBits >>> i) & 1), true);

  // Place data + ECC bits in standard upward/downward zigzag with Mask 0 ((r + c) % 2 === 0).
  let bitIndex = 0;
  const totalBits = allCodewords.length * 8;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (const c of [col, col - 1]) {
        if (reserved[row]![c]) continue;
        let bit = 0;
        if (bitIndex < totalBits) {
          bit = (allCodewords[bitIndex >>> 3]! >>> (7 - (bitIndex & 7))) & 1;
          bitIndex++;
        }
        const masked = (row + c) % 2 === 0 ? bit ^ 1 : bit;
        grid[row]![c] = masked;
      }
    }
    upward = !upward;
  }

  return { size, grid };
}

/**
 * Renders a compact UTF-8 half-block QR code for a short URL (up to 78 UTF-8 bytes)
 * suitable for printing in a terminal so an iPhone camera can scan it directly.
 */
export function renderTerminalQr(text: string): string | null {
  const encoded = encodeQrMatrix(text);
  if (!encoded) return null;
  const { size, grid } = encoded;

  // Render with 2-module quiet zone using half-block characters (2 rows per terminal line).
  const quiet = 2;
  const total = size + quiet * 2;
  const isDark = (r: number, c: number) => {
    const gr = r - quiet;
    const gc = c - quiet;
    if (gr < 0 || gr >= size || gc < 0 || gc >= size) return false;
    return grid[gr]![gc] === 1;
  };

  const lines: string[] = [];
  for (let r = 0; r < total; r += 2) {
    let line = '';
    for (let c = 0; c < total; c++) {
      const top = isDark(r, c);
      const bottom = r + 1 < total ? isDark(r + 1, c) : false;
      if (top && bottom) line += '█';
      else if (top && !bottom) line += '▀';
      else if (!top && bottom) line += '▄';
      else line += ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

/**
 * Renders a scannable SVG QR code using the same QR matrix encoder as `renderTerminalQr`.
 * Returns an empty string if `text` exceeds the supported QR byte capacity.
 */
export function renderQrSvg(text: string): string {
  const encoded = encodeQrMatrix(text);
  if (!encoded) return '';
  const { size, grid } = encoded;
  const quiet = 4;
  const total = size + quiet * 2;
  const segments: string[] = [];
  for (let r = 0; r < size; r++) {
    const row = grid[r]!;
    for (let c = 0; c < size; c++) {
      if (row[c] === 1) {
        segments.push(`M${c + quiet} ${r + quiet}h1v1h-1z`);
      }
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="256" height="256" shape-rendering="crispEdges" role="img" aria-label="QR Code">`,
    `<rect width="${total}" height="${total}" fill="#ffffff"/>`,
    `<path d="${segments.join('')}" fill="#000000"/>`,
    `</svg>`,
  ].join('');
}

// ---------------------------------------------------------------------------
// Types & Constants
// ---------------------------------------------------------------------------

export class StudioPathError extends Error {
  readonly statusCode: number;
  readonly code: string;
  constructor(message: string, statusCode = 403, code = ERROR_CODES[statusCode] ?? 'failed') {
    super(message);
    this.name = 'StudioPathError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const ERROR_CODES: Record<number, string> = {
  400: 'invalid',
  403: 'forbidden',
  404: 'not_found',
  413: 'too_large',
};

export interface StudioQuickMod {
  id: string;
  label: string;
  description: string;
  badge: string;
}

export const STUDIO_QUICK_MODS: readonly StudioQuickMod[] = [
  {
    id: 'backflip-1000',
    label: 'Backflip 1000 pts',
    description: 'Boosts backflip trick points to 1000 and updates callout to "SUPER BACKFLIP!"',
    badge: '+1000',
  },
  {
    id: 'moon-gravity',
    label: 'Moon Gravity',
    description: 'Lowers gravity multiplier for huge floaty air jumps',
    badge: '0.38x G',
  },
  {
    id: 'aurora-night',
    label: 'Aurora Night',
    description: 'Switches sky palette to deep midnight aurora theme',
    badge: 'NIGHT',
  },
  {
    id: 'turbo-speed',
    label: 'Turbo Speed',
    description: 'Increases downhill carving speed for rapid arcade action',
    badge: '1.6x',
  },
  {
    id: 'spin-360',
    label: '360 Spin 750 pts',
    description: 'Boosts 360 Spin trick score to 750 points',
    badge: '+750',
  },
];

export interface StudioGameTemplate {
  id: string;
  name: string;
  tagline: string;
  files: Record<string, string>;
}

const POWDERLINE_TEMPLATE_FILES: Record<string, string> = {
  'PowderlineApp.swift': `import SwiftUI

@main
struct PowderlineApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}
`,
  'Tricks.swift': `import Foundation

enum SnowboardTrick: String, CaseIterable {
    case backflip
    case spin360
    case methodGrab

    var points: Int {
        switch self {
        case .backflip: return 500
        case .spin360: return 350
        case .methodGrab: return 250
        }
    }

    var callout: String {
        switch self {
        case .backflip: return "BACKFLIP!"
        case .spin360: return "360 SPIN!"
        case .methodGrab: return "METHOD GRAB!"
        }
    }
}
`,
  'ContentView.swift': `import SwiftUI

struct ContentView: View {
    @State private var score: Int = 0
    @State private var riderY: Double = 0
    @State private var velocityY: Double = 0
    @State private var lastCallout: String = "TAP TO JUMP"
    @State private var isNightMode: Bool = false

    let gravity: Double = 1.0
    let baseSpeed: Double = 240.0

    var body: some View {
        ZStack {
            LinearGradient(
                colors: isNightMode
                    ? [Color(red: 0.05, green: 0.07, blue: 0.18), Color(red: 0.08, green: 0.28, blue: 0.32)]
                    : [Color(red: 0.45, green: 0.72, blue: 0.98), Color(red: 0.85, green: 0.94, blue: 1.0)],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea()

            VStack(spacing: 16) {
                HStack {
                    Text("POWDERLINE")
                        .font(.headline)
                        .foregroundColor(isNightMode ? .white : .black)
                    Spacer()
                    Text("\\(score) pts")
                        .font(.title2.bold())
                        .foregroundColor(isNightMode ? .cyan : .blue)
                }
                .padding(.horizontal, 20)

                Text(lastCallout)
                    .font(.title3.bold())
                    .foregroundColor(isNightMode ? .mint : .indigo)

                Spacer()

                HStack(spacing: 12) {
                    Button("Backflip") {
                        score += SnowboardTrick.backflip.points
                        lastCallout = SnowboardTrick.backflip.callout
                        velocityY = -12.0 / max(0.25, gravity)
                    }
                    .buttonStyle(.borderedProminent)

                    Button("360 Spin") {
                        score += SnowboardTrick.spin360.points
                        lastCallout = SnowboardTrick.spin360.callout
                    }
                    .buttonStyle(.bordered)
                }
                .padding(.bottom, 32)
            }
            .padding(.top, 24)
        }
    }
}
`,
};

const NEON_DODGE_TEMPLATE_FILES: Record<string, string> = {
  'NeonDodgeApp.swift': `import SwiftUI

@main
struct NeonDodgeApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}
`,
  'ContentView.swift': `import SwiftUI

struct NeonObstacle: Identifiable {
    let id: Int
    var x: Double
    var y: Double
    var width: Double
}

struct ContentView: View {
    @State private var playerX: Double = 0.5
    @State private var score: Int = 0
    @State private var bestScore: Int = 0
    @State private var isGameOver: Bool = false
    @State private var tick: Int = 0
    @State private var obstacles: [NeonObstacle] = [
        NeonObstacle(id: 1, x: 0.25, y: 0.1, width: 64),
        NeonObstacle(id: 2, x: 0.72, y: 0.45, width: 72),
        NeonObstacle(id: 3, x: 0.48, y: 0.78, width: 58)
    ]

    let baseSpeed: Double = 220.0
    let gravity: Double = 1.0
    let isNightMode: Bool = true

    var body: some View {
        ZStack {
            Color(red: 0.04, green: 0.05, blue: 0.12)
                .ignoresSafeArea()

            TimelineView(.animation) { _ in
                Canvas { context, size in
                    let px = playerX * size.width
                    let py = size.height * 0.82
                    let playerRect = CGRect(x: px - 16, y: py - 16, width: 32, height: 32)
                    context.fill(Path(ellipseIn: playerRect), with: .color(.cyan))

                    for obs in obstacles {
                        let ox = obs.x * size.width - obs.width / 2
                        let oy = obs.y * size.height
                        let rect = CGRect(x: ox, y: oy, width: obs.width, height: 18)
                        context.fill(Path(roundedRect: rect, cornerRadius: 6), with: .color(.pink))
                    }
                }
            }
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        let clamped = min(max(value.location.x / 360.0, 0.08), 0.92)
                        playerX = clamped
                        if !isGameOver {
                            score += 1
                            bestScore = max(bestScore, score)
                        }
                    }
            )

            VStack {
                HStack {
                    Text("NEON DODGE")
                        .font(.headline)
                        .foregroundColor(.cyan)
                    Spacer()
                    Text("SCORE \\(score)")
                        .font(.headline.bold())
                        .foregroundColor(.white)
                }
                .padding(.horizontal, 20)
                .padding(.top, 16)

                Spacer()

                if isGameOver {
                    Button("PLAY AGAIN") {
                        score = 0
                        isGameOver = false
                        tick += 1
                    }
                    .buttonStyle(.borderedProminent)
                    .padding(.bottom, 32)
                }
            }
        }
    }
}
`,
};

const FLAPPY_PEACH_TEMPLATE_FILES: Record<string, string> = {
  'FlappyPeachApp.swift': `import SwiftUI

@main
struct FlappyPeachApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}
`,
  'ContentView.swift': `import SwiftUI

struct ContentView: View {
    @State private var peachY: Double = 0.45
    @State private var velocity: Double = 0.0
    @State private var score: Int = 0
    @State private var pipeX: Double = 0.85
    @State private var isNightMode: Bool = false

    let gravity: Double = 0.95
    let baseSpeed: Double = 180.0

    var body: some View {
        ZStack {
            LinearGradient(
                colors: isNightMode
                    ? [Color(red: 0.07, green: 0.08, blue: 0.2), Color(red: 0.16, green: 0.12, blue: 0.34)]
                    : [Color(red: 0.99, green: 0.83, blue: 0.72), Color(red: 0.96, green: 0.62, blue: 0.56)],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea()

            TimelineView(.animation) { _ in
                Canvas { context, size in
                    let cx = size.width * 0.28
                    let cy = peachY * size.height
                    let peachRect = CGRect(x: cx - 18, y: cy - 18, width: 36, height: 36)
                    context.fill(Path(ellipseIn: peachRect), with: .color(.orange))

                    let px = pipeX * size.width
                    let topPipe = CGRect(x: px, y: 0, width: 52, height: size.height * 0.34)
                    let bottomPipe = CGRect(x: px, y: size.height * 0.62, width: 52, height: size.height * 0.38)
                    context.fill(Path(roundedRect: topPipe, cornerRadius: 8), with: .color(.green))
                    context.fill(Path(roundedRect: bottomPipe, cornerRadius: 8), with: .color(.green))
                }
            }

            VStack {
                HStack {
                    Text("FLAPPY PEACH")
                        .font(.headline.bold())
                        .foregroundColor(.white)
                    Spacer()
                    Text("\\(score)")
                        .font(.title.bold())
                        .foregroundColor(.white)
                }
                .padding(.horizontal, 20)
                .padding(.top, 16)

                Spacer()

                Button("FLAP") {
                    velocity = -0.14 / max(0.3, gravity)
                    peachY = max(0.12, peachY + velocity)
                    score += 1
                    pipeX = pipeX > 0.15 ? pipeX - 0.12 : 0.92
                }
                .buttonStyle(.borderedProminent)
                .padding(.bottom, 36)
            }
        }
    }
}
`,
};

export const STUDIO_TEMPLATES: readonly StudioGameTemplate[] = [
  {
    id: 'powderline',
    name: 'Powderline Snowboarding',
    tagline: 'Downhill alpine snowboarding game with tricks, gravity & aurora sky',
    files: POWDERLINE_TEMPLATE_FILES,
  },
  {
    id: 'neon-dodge',
    name: 'Neon Dodge',
    tagline: '60fps SwiftUI Canvas neon obstacle dodger with DragGesture controls',
    files: NEON_DODGE_TEMPLATE_FILES,
  },
  {
    id: 'flappy-peach',
    name: 'Flappy Peach',
    tagline: 'Tap-to-fly arcade game with Canvas gates and peach physics',
    files: FLAPPY_PEACH_TEMPLATE_FILES,
  },
];

const IGNORED_SEGMENTS = new Set([
  '.git',
  '.build',
  '.swiftpm',
  'DerivedData',
  'node_modules',
  '.omo',
]);

const BLOCKED_SEGMENTS_LOWER = new Set([
  '.git',
  '.build',
  '.swiftpm',
  'deriveddata',
  'node_modules',
  '.omo',
]);

/** SwiftPM manifests run code on this machine, so Studio neither writes nor deletes them. */
const PACKAGE_MANIFEST_RE = /^package(?:(?:@swift-[^/]+)?\.swift|\.resolved)$/i;

const MAX_FILE_PUT_BYTES = 1024 * 1024; // 1 MB
const MAX_EDIT_POST_BYTES = 4 * 1024 * 1024; // 4 MB
const MAX_SMALL_POST_BYTES = 16 * 1024; // 16 KB
const MAX_PREVIEW_RESULT_BYTES = 4 * 1024 * 1024; // 4 MB

// ---------------------------------------------------------------------------
// Snapshot & Undo Types
// ---------------------------------------------------------------------------

export interface FileSnapshotEntry {
  relPath: string;
  existed: boolean;
  previousContent: string | null;
  /** Hash of what Studio left in the file, or null when it deleted it. */
  writtenHash: string | null;
}

export interface UndoSnapshot {
  /** The activity that made the change; set when the change is kept. */
  activityId?: string;
  label: string;
  timestampMs: number;
  files: FileSnapshotEntry[];
}

export interface StudioEdit {
  path: string;
  content: string;
}

/** A change already on disk, with what is needed to take it back. */
export interface AppliedChange {
  editedPaths: string[];
  snapshot: UndoSnapshot;
}

function hashContent(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

// ---------------------------------------------------------------------------
// Preview bridge
// ---------------------------------------------------------------------------

export type StudioControlOwner = 'user' | 'ai';

export interface StudioPreviewActionRequest {
  action: 'snapshot' | 'tap';
  x?: number;
  y?: number;
}

export type StudioPreviewErrorCode =
  | 'no_preview'
  | 'preview_timeout'
  | 'app_crashed'
  | 'reloading'
  | 'preview_failed';

export interface StudioPreviewFailure {
  ok: false;
  code: StudioPreviewErrorCode;
  error: string;
  version?: number;
}

export interface StudioPreviewCapture {
  ok: true;
  version?: number;
  texts: string[];
  pngBase64?: string;
  mimeType?: 'image/png' | 'image/jpeg';
  imageDimensions?: { width: number; height: number };
  viewport?: { width: number; height: number };
}

export type StudioPreviewActionResult = StudioPreviewCapture | StudioPreviewFailure;

/** Long enough for a tab to finish booting an app that was just rebuilt. */
const PREVIEW_TIMEOUT_MS = 15_000;

/**
 * Runs preview actions in one open Studio tab. An action takes control from the person only while it
 * runs, and the person can take it back at any moment.
 */
export class StudioPreviewBridge {
  private readonly timeoutMs: number;
  private readonly onControl: (owner: StudioControlOwner, action?: string) => void;
  /** In the order the tabs were last seen on screen, latest last. */
  private readonly tabs = new Map<string, { visible: boolean; send: (payload: Record<string, unknown>) => void }>();
  private owner: StudioControlOwner = 'user';
  private pending: { requestId: string; tabId: string; settle: (result: StudioPreviewActionResult) => void } | null = null;
  private readonly inTurn = createSerialQueue();

  constructor(
    options: { timeoutMs?: number; onControl?: (owner: StudioControlOwner, action?: string) => void } = {}
  ) {
    this.timeoutMs = options.timeoutMs ?? PREVIEW_TIMEOUT_MS;
    this.onControl = options.onControl ?? (() => {});
  }

  get controlOwner(): StudioControlOwner {
    return this.owner;
  }

  get tabCount(): number {
    return this.tabs.size;
  }

  updateTab(tabId: string, visible: boolean, send: (payload: Record<string, unknown>) => void): void {
    if (visible) this.tabs.delete(tabId);
    this.tabs.set(tabId, { visible, send });
  }

  removeTab(tabId: string): void {
    this.tabs.delete(tabId);
    if (this.pending?.tabId === tabId) {
      this.pending.settle({ ok: false, code: 'preview_failed', error: 'The Studio tab was closed during the action' });
    }
  }

  setControlOwner(owner: StudioControlOwner, action?: string): void {
    this.owner = owner;
    this.onControl(owner, action);
    if (owner === 'user') {
      this.pending?.settle({ ok: false, code: 'preview_failed', error: 'The person took over control of the app' });
    }
  }

  /** The tab on screen most recently, or the latest hidden one when none is on screen. */
  private pickTab(): string | undefined {
    const ids = [...this.tabs.keys()];
    return ids.findLast((id) => this.tabs.get(id)?.visible) ?? ids.at(-1);
  }

  run(request: StudioPreviewActionRequest): Promise<StudioPreviewActionResult> {
    return this.inTurn(() => this.perform(request));
  }

  private async perform(request: StudioPreviewActionRequest): Promise<StudioPreviewActionResult> {
    const tabId = this.pickTab();
    const tab = tabId === undefined ? undefined : this.tabs.get(tabId);
    if (tabId === undefined || !tab) {
      return { ok: false, code: 'no_preview', error: 'No Studio tab is open' };
    }
    const requestId = crypto.randomUUID();
    this.setControlOwner('ai', request.action);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<StudioPreviewActionResult>((settle) => {
        this.pending = { requestId, tabId, settle };
        timer = setTimeout(() => {
          settle({
            ok: false,
            code: 'preview_timeout',
            error: `The Studio tab did not answer the ${request.action} within ${this.timeoutMs} ms`,
          });
        }, this.timeoutMs);
        tab.send({ type: 'studio_preview_cmd', requestId, ...request });
      });
    } finally {
      clearTimeout(timer);
      this.pending = null;
      this.setControlOwner('user');
    }
  }

  /** Whether an action was still waiting for this answer. */
  resolveResult(requestId: string, result: StudioPreviewActionResult): boolean {
    if (this.pending?.requestId !== requestId) return false;
    this.pending.settle(result);
    return true;
  }
}

// ---------------------------------------------------------------------------
// External Tunnel / Public Share Manager
// ---------------------------------------------------------------------------

export type TunnelProviderKind = 'cloudflared' | 'ngrok' | 'tailscale' | 'custom';

export interface TunnelStatus {
  ok: boolean;
  active: boolean;
  provider: TunnelProviderKind | null;
  publicUrl: string | null;
  availableProviders: TunnelProviderKind[];
  error?: string;
  installHint?: string;
}

export interface TunnelSpawnedProcess {
  stdout?: ReadableStream<Uint8Array> | null;
  stderr?: ReadableStream<Uint8Array> | null;
  kill: () => void;
  exited?: Promise<number>;
}

export interface StudioTunnelManagerOptions {
  spawnFn?: (cmd: string[]) => TunnelSpawnedProcess;
  whichFn?: (bin: string) => string | null;
  env?: Record<string, string | undefined>;
  startupTimeoutMs?: number;
}

function defaultWhichFn(bin: string): string | null {
  if (typeof Bun !== 'undefined' && typeof Bun.which === 'function') {
    return Bun.which(bin);
  }
  return null;
}

function defaultTunnelSpawnFn(cmd: string[]): TunnelSpawnedProcess {
  const proc = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' });
  return {
    stdout: (proc.stdout as ReadableStream<Uint8Array> | null) ?? null,
    stderr: (proc.stderr as ReadableStream<Uint8Array> | null) ?? null,
    kill: () => {
      try {
        proc.kill();
      } catch {
        // ignore kill errors on already-exited process
      }
    },
    exited: proc.exited,
  };
}

function parseTunnelUrlFromOutput(provider: TunnelProviderKind, text: string): string | null {
  if (provider === 'cloudflared') {
    const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    return m ? m[0] : null;
  }
  if (provider === 'ngrok') {
    const m = text.match(/https:\/\/[a-z0-9.-]+\.ngrok(?:-free)?\.(?:app|io|dev)/i);
    return m ? m[0] : null;
  }
  if (provider === 'tailscale') {
    const m = text.match(/https:\/\/[a-z0-9.-]+\.ts\.net/i);
    return m ? m[0] : null;
  }
  return null;
}

export class StudioTunnelManager {
  private readonly spawnFn: (cmd: string[]) => TunnelSpawnedProcess;
  private readonly whichFn: (bin: string) => string | null;
  private readonly env: Record<string, string | undefined>;
  private readonly startupTimeoutMs: number;

  private active = false;
  private provider: TunnelProviderKind | null = null;
  private publicUrl: string | null = null;
  private lastError: string | undefined = undefined;
  /** The tunnel process, from the moment it is spawned. */
  private proc: TunnelSpawnedProcess | null = null;
  private starting: Promise<TunnelStatus> | null = null;
  /** Ends the wait for the public URL of a tunnel that is still starting. */
  private abandonStart: (() => void) | null = null;

  constructor(options: StudioTunnelManagerOptions = {}) {
    this.spawnFn = options.spawnFn ?? defaultTunnelSpawnFn;
    this.whichFn = options.whichFn ?? defaultWhichFn;
    this.env = options.env ?? process.env;
    this.startupTimeoutMs = options.startupTimeoutMs ?? 15_000;
  }

  detectAvailableProviders(): TunnelProviderKind[] {
    const available: TunnelProviderKind[] = [];
    if (this.env.OPENPEACH_PUBLIC_URL?.trim()) {
      available.push('custom');
    }
    if (this.whichFn('cloudflared')) {
      available.push('cloudflared');
    }
    if (this.whichFn('ngrok')) {
      available.push('ngrok');
    }
    if (this.whichFn('tailscale')) {
      available.push('tailscale');
    }
    return available;
  }

  getStatus(): TunnelStatus {
    return {
      ok: true,
      active: this.active,
      provider: this.provider,
      publicUrl: this.publicUrl,
      availableProviders: this.detectAvailableProviders(),
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  /** Callers that ask while a tunnel is starting share that start. */
  start(localPort: number, preferredProvider?: string): Promise<TunnelStatus> {
    this.starting ??= this.openTunnel(localPort, preferredProvider).finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async openTunnel(localPort: number, preferredProvider?: string): Promise<TunnelStatus> {
    if (this.active && this.publicUrl) {
      return this.getStatus();
    }

    const availableProviders = this.detectAvailableProviders();
    const customUrl = this.env.OPENPEACH_PUBLIC_URL?.trim();
    if (customUrl && (!preferredProvider || preferredProvider === 'custom')) {
      this.active = true;
      this.provider = 'custom';
      this.publicUrl = customUrl;
      this.lastError = undefined;
      return {
        ok: true,
        active: true,
        provider: 'custom',
        publicUrl: customUrl,
        availableProviders,
      };
    }

    let chosen: TunnelProviderKind | null = null;
    if (
      preferredProvider &&
      (preferredProvider === 'cloudflared' || preferredProvider === 'ngrok' || preferredProvider === 'tailscale') &&
      availableProviders.includes(preferredProvider)
    ) {
      chosen = preferredProvider;
    } else if (availableProviders.includes('cloudflared')) {
      chosen = 'cloudflared';
    } else if (availableProviders.includes('ngrok')) {
      chosen = 'ngrok';
    } else if (availableProviders.includes('tailscale')) {
      chosen = 'tailscale';
    }

    if (!chosen) {
      this.active = false;
      this.provider = null;
      this.publicUrl = null;
      this.lastError = 'No tunnel provider found';
      const installHint =
        process.platform === 'darwin'
          ? 'brew install cloudflared'
          : process.platform === 'win32'
            ? 'winget install Cloudflare.cloudflared'
            : 'Install cloudflared from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/';
      return {
        ok: false,
        active: false,
        provider: null,
        publicUrl: null,
        availableProviders: [],
        error: 'No tunnel provider found',
        installHint,
      };
    }

    const cmd =
      chosen === 'cloudflared'
        ? ['cloudflared', 'tunnel', '--url', `http://127.0.0.1:${localPort}`, '--no-autoupdate']
        : chosen === 'ngrok'
          ? ['ngrok', 'http', String(localPort)]
          : ['tailscale', 'funnel', String(localPort)];

    let spawned: TunnelSpawnedProcess;
    try {
      spawned = this.spawnFn(cmd);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = `Failed to spawn ${chosen}: ${msg}`;
      return {
        ok: false,
        active: false,
        provider: null,
        publicUrl: null,
        availableProviders,
        error: this.lastError,
      };
    }
    this.proc = spawned;

    const foundUrl = await new Promise<string | null>((resolve) => {
      let settled = false;
      let buffer = '';
      const decoder = new TextDecoder();

      const finish = (url: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.abandonStart = null;
        resolve(url);
      };
      this.abandonStart = () => finish(null);

      const timer = setTimeout(() => {
        finish(null);
      }, Math.max(10, this.startupTimeoutMs));

      const consumeStream = async (stream?: ReadableStream<Uint8Array> | null) => {
        if (!stream) return;
        const reader = stream.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              const text = decoder.decode(value, { stream: true });
              buffer += text;
              if (buffer.length > 32_768) {
                buffer = buffer.slice(-16_384);
              }
              const matched = parseTunnelUrlFromOutput(chosen!, buffer);
              if (matched) {
                finish(matched);
              }
            }
          }
        } catch {
          // ignore stream read errors
        } finally {
          try {
            reader.releaseLock();
          } catch {
            // ignore
          }
        }
      };

      const reads = [consumeStream(spawned.stdout), consumeStream(spawned.stderr)];
      if (spawned.exited) {
        void spawned.exited.then(() => {
          void Promise.allSettled(reads).then(() => {
            if (!settled) finish(null);
          });
        });
      } else {
        void Promise.allSettled(reads).then(() => {
          if (!settled) finish(null);
        });
      }
    });

    // stop() took the process away while the tunnel was starting.
    if (this.proc !== spawned) {
      return {
        ok: false,
        active: false,
        provider: null,
        publicUrl: null,
        availableProviders,
        error: 'The tunnel was stopped before it was ready',
      };
    }

    if (!foundUrl) {
      try {
        spawned.kill();
      } catch {
        // ignore
      }
      this.active = false;
      this.provider = null;
      this.publicUrl = null;
      this.proc = null;
      this.lastError = `Timed out waiting for ${chosen} public URL`;
      return {
        ok: false,
        active: false,
        provider: null,
        publicUrl: null,
        availableProviders,
        error: this.lastError,
      };
    }

    this.active = true;
    this.provider = chosen;
    this.publicUrl = foundUrl;
    this.lastError = undefined;

    if (spawned.exited) {
      void spawned.exited.then(() => {
        if (this.proc === spawned) {
          this.active = false;
          this.provider = null;
          this.publicUrl = null;
          this.proc = null;
        }
      });
    }

    return {
      ok: true,
      active: true,
      provider: chosen,
      publicUrl: foundUrl,
      availableProviders,
    };
  }

  stop(): TunnelStatus {
    const existing = this.proc;
    this.proc = null;
    if (existing) {
      try {
        existing.kill();
      } catch {
        // ignore
      }
    }
    this.abandonStart?.();
    this.active = false;
    this.provider = null;
    this.publicUrl = null;
    this.lastError = undefined;
    return this.getStatus();
  }
}

const MYERS_MAX_D = 2048;

/** Line-level diff size: everything outside the longest common subsequence. */
export function countLineChanges(before: string, after: string): { added: number; removed: number } {
  if (before === after) return { added: 0, removed: 0 };
  const lines = (text: string): string[] => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));
  const a = lines(before);
  const b = lines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if (n === 0) return { added: m, removed: 0 };
  if (m === 0) return { added: 0, removed: n };

  // Myers' O((N+M)D) shortest edit script length, bounded by MYERS_MAX_D.
  const maxD = Math.min(n + m, MYERS_MAX_D);
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  for (let d = 0; d <= maxD; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) {
        x = v[offset + k + 1]!;
      } else {
        x = v[offset + k - 1]! + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        return { added: (d + m - n) >> 1, removed: (d + n - m) >> 1 };
      }
    }
  }

  // Fallback for heavily rewritten files (edit distance > MYERS_MAX_D):
  // two reusable Int32Array DP rows avoid boxed-array allocations.
  let prev = new Int32Array(m + 1);
  let curr = new Int32Array(m + 1);
  for (let i = 0; i < n; i++) {
    const ai = a[start + i];
    curr[0] = 0;
    for (let j = 0; j < m; j++) {
      if (ai === b[start + j]) {
        curr[j + 1] = prev[j]! + 1;
      } else {
        const up = prev[j + 1]!;
        const left = curr[j]!;
        curr[j + 1] = up >= left ? up : left;
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  const common = prev[m]!;
  return { added: m - common, removed: n - common };
}

// ---------------------------------------------------------------------------
// StudioSession
// ---------------------------------------------------------------------------

export class StudioSession {
  private static readonly LIST_FILES_CACHE_TTL_MS = 500;
  readonly projectDir: string;
  private readonly canonicalRoot: string;
  private readonly undoStack: UndoSnapshot[] = [];
  private readonly maxUndoDepth = 50;
  /** Hash of what Studio last wrote to each file, or null when it deleted the file. */
  private readonly studioWrites = new Map<string, string | null>();
  private listFilesCache: { files: string[]; expiresAt: number } | null = null;
  private _isMutating = false;

  constructor(projectDir: string) {
    this.projectDir = path.resolve(projectDir);
    if (!fs.existsSync(this.projectDir) || !fs.statSync(this.projectDir).isDirectory()) {
      throw new StudioPathError(`Studio project directory does not exist: ${this.projectDir}`, 400);
    }
    this.canonicalRoot = fs.realpathSync(this.projectDir);
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get undoDepth(): number {
    return this.undoStack.length;
  }

  /** What the next undo takes back. */
  get undoLabel(): string | null {
    return this.undoStack.at(-1)?.label ?? null;
  }

  /** The activity the next undo takes back: labels repeat, ids do not. */
  get undoActivityId(): string | null {
    return this.undoStack.at(-1)?.activityId ?? null;
  }

  get isMutating(): boolean {
    return this._isMutating;
  }

  acquireMutationLock(): boolean {
    if (this._isMutating) return false;
    this._isMutating = true;
    return true;
  }

  releaseMutationLock(): void {
    this._isMutating = false;
  }

  /**
   * Strict path confinement: resolves relative path inside `canonicalRoot`,
   * rejecting `..`, absolute paths, null bytes, case-insensitive blocked dirs
   * (`.git`, `.omo`, `.build`, `.swiftpm`, `DerivedData`, `node_modules`),
   * hidden dotfiles/dirs, write extension/manifest restrictions, and symlinks
   * (including dangling or ancestor symlinks) that escape `projectDir`.
   */
  resolveConfinedPath(
    rawRelPath: string,
    options: { mustExist?: boolean; forWrite?: boolean } = {}
  ): { absPath: string; relPath: string } {
    if (typeof rawRelPath !== 'string' || rawRelPath.trim().length === 0) {
      throw new StudioPathError('File path must be a non-empty relative path', 400);
    }
    if (rawRelPath.includes('\0')) {
      throw new StudioPathError('Invalid null byte in path', 400);
    }

    const normalizedInput = rawRelPath.replace(/\\/g, '/').trim();
    if (
      normalizedInput.startsWith('/') ||
      path.isAbsolute(rawRelPath) ||
      /^[a-zA-Z]:/.test(normalizedInput)
    ) {
      throw new StudioPathError(`Absolute paths are not allowed: ${rawRelPath}`, 403);
    }

    const rawSegments = normalizedInput.split('/').filter((s) => s.length > 0);
    if (rawSegments.length === 0) {
      throw new StudioPathError('File path cannot be root directory', 400);
    }
    for (const seg of rawSegments) {
      if (seg === '..') {
        throw new StudioPathError(`Path traversal is not allowed: ${rawRelPath}`, 403);
      }
    }

    const cleanSegments = rawSegments.filter((s) => s !== '.');
    if (cleanSegments.length === 0) {
      throw new StudioPathError('File path cannot be root directory', 400);
    }

    for (const seg of cleanSegments) {
      const lower = seg.toLowerCase();
      if (BLOCKED_SEGMENTS_LOWER.has(lower)) {
        throw new StudioPathError(`Access to ${seg} is not allowed: ${rawRelPath}`, 403);
      }
      if (seg.startsWith('.')) {
        throw new StudioPathError(`Access to hidden path is not allowed: ${rawRelPath}`, 403);
      }
    }

    const cleanRel = cleanSegments.join('/');

    if (options.forWrite) {
      const baseLower = path.basename(cleanRel).toLowerCase();
      if (PACKAGE_MANIFEST_RE.test(baseLower)) {
        throw new StudioPathError(`Writing to ${path.basename(cleanRel)} is not allowed`, 403);
      }
      if (!/\.(swift|json)$/i.test(baseLower)) {
        throw new StudioPathError(`Only .swift and .json files may be written: ${cleanRel}`, 403);
      }
    }

    const resolved = path.resolve(this.canonicalRoot, cleanRel);
    const rootPrefix = this.canonicalRoot.endsWith(path.sep)
      ? this.canonicalRoot
      : `${this.canonicalRoot}${path.sep}`;

    if (resolved === this.canonicalRoot || !resolved.startsWith(rootPrefix)) {
      throw new StudioPathError(`Path escapes project directory: ${rawRelPath}`, 403);
    }

    // Walk downward component-by-component from canonicalRoot using fs.lstatSync
    // so dangling symlinks or escaping intermediate symlinks are caught and rejected.
    let current = this.canonicalRoot;
    let missingEncountered = false;
    for (let i = 0; i < cleanSegments.length; i++) {
      const seg = cleanSegments[i]!;
      const nextPath = path.join(current, seg);
      let st: fs.Stats | null = null;
      try {
        st = fs.lstatSync(nextPath);
      } catch {
        st = null;
      }

      if (!st) {
        missingEncountered = true;
        break;
      }

      if (st.isSymbolicLink()) {
        let realTarget: string;
        try {
          realTarget = fs.realpathSync(nextPath);
        } catch {
          throw new StudioPathError(`Symlink target cannot be resolved inside project: ${rawRelPath}`, 403);
        }
        if (realTarget === this.canonicalRoot || !realTarget.startsWith(rootPrefix)) {
          throw new StudioPathError(`Symlink escapes project directory: ${rawRelPath}`, 403);
        }
        current = realTarget;
      } else {
        const realTarget = fs.realpathSync(nextPath);
        if (realTarget === this.canonicalRoot || !realTarget.startsWith(rootPrefix)) {
          throw new StudioPathError(`Resolved path escapes project directory: ${rawRelPath}`, 403);
        }
        current = nextPath;
      }
    }

    if (missingEncountered && options.mustExist) {
      throw new StudioPathError(`File not found: ${cleanRel}`, 404);
    }

    return { absPath: resolved, relPath: cleanRel };
  }

  invalidateFileListCache(): void {
    this.listFilesCache = null;
  }

  /**
   * Lists relative `.swift` and `.json` file paths in `projectDir`,
   * skipping `.git`, `.build`, `.swiftpm`, `DerivedData`, `node_modules`, `.omo`,
   * hidden dotfiles/dirs, and any symlinks escaping `projectDir` or forming cycles.
   */
  listFiles(): string[] {
    const now = Date.now();
    if (this.listFilesCache && now < this.listFilesCache.expiresAt) {
      return [...this.listFilesCache.files];
    }

    const results: string[] = [];
    const visitedDirs = new Set<string>([this.canonicalRoot]);
    const rootPrefix = this.canonicalRoot.endsWith(path.sep)
      ? this.canonicalRoot
      : `${this.canonicalRoot}${path.sep}`;

    const walk = (dir: string, relPrefix: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const lower = entry.name.toLowerCase();
        if (IGNORED_SEGMENTS.has(entry.name) || BLOCKED_SEGMENTS_LOWER.has(lower) || entry.name.startsWith('.')) {
          continue;
        }
        const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

        const isSymlink = entry.isSymbolicLink();
        const isDir = !isSymlink && entry.isDirectory();
        const isFile = !isSymlink && !isDir && entry.isFile();

        if (isFile) {
          if (/\.(swift|json)$/i.test(entry.name)) {
            results.push(relPath);
          }
          continue;
        }

        const fullPath = path.join(dir, entry.name);
        if (isDir) {
          if (visitedDirs.has(fullPath)) continue;
          visitedDirs.add(fullPath);
          walk(fullPath, relPath);
          continue;
        }

        // Symlink or unknown-type dirent (e.g. FUSE): verify canonical confinement & type.
        let realPath: string;
        try {
          realPath = fs.realpathSync(fullPath);
        } catch {
          continue;
        }
        if (realPath !== this.canonicalRoot && !realPath.startsWith(rootPrefix)) {
          continue;
        }

        let stat: fs.Stats;
        try {
          stat = fs.statSync(realPath);
        } catch {
          continue;
        }
        if (stat.isDirectory()) {
          if (visitedDirs.has(realPath)) continue;
          visitedDirs.add(realPath);
          walk(realPath, relPath);
        } else if (stat.isFile() && /\.(swift|json)$/i.test(entry.name)) {
          results.push(relPath);
        }
      }
    };

    walk(this.canonicalRoot, '');
    results.sort();
    this.listFilesCache = { files: results, expiresAt: Date.now() + StudioSession.LIST_FILES_CACHE_TTL_MS };
    return [...results];
  }

  /** Swift sources that make up the app, without the SwiftPM manifests. */
  private listAppSources(): string[] {
    return this.listFiles().filter((f) => f.endsWith('.swift') && !PACKAGE_MANIFEST_RE.test(path.basename(f)));
  }

  readFile(relPath: string): string {
    const { absPath, relPath: cleanRel } = this.resolveConfinedPath(relPath, { mustExist: true });
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      throw new StudioPathError(`Path is not a file: ${cleanRel}`, 400);
    }
    return fs.readFileSync(absPath, 'utf8');
  }

  /** Hash of the file on disk, or null when there is none. */
  hashFile(relPath: string): string | null {
    const { absPath } = this.resolveConfinedPath(relPath);
    return fs.existsSync(absPath) ? hashContent(fs.readFileSync(absPath)) : null;
  }

  /** Whether the file on disk is still what Studio last left there. */
  isStudioWrite(relPath: string): boolean {
    return this.studioWrites.has(relPath) && this.studioWrites.get(relPath) === this.hashFile(relPath);
  }

  /**
   * Works out the final content of every edited file. Several edits to one file apply in order, and
   * nothing is written here.
   */
  resolveEdits(requests: unknown): StudioEdit[] {
    if (!Array.isArray(requests) || requests.length === 0) {
      throw new StudioPathError('"edits" must be a non-empty array', 400);
    }
    const contents = new Map<string, string>();
    requests.forEach((request: unknown, index) => {
      const at = `edits[${index}]`;
      if (typeof request !== 'object' || request === null) {
        throw new StudioPathError(`${at} must be an object`, 400);
      }
      const { path: rawPath, content, oldText, newText } = request as Record<string, unknown>;
      if (typeof rawPath !== 'string') {
        throw new StudioPathError(`${at}.path must be a string`, 400);
      }
      const replacesFile = typeof content === 'string' && oldText === undefined && newText === undefined;
      const replacesText = content === undefined && typeof oldText === 'string' && typeof newText === 'string';
      if (!replacesFile && !replacesText) {
        throw new StudioPathError(`${at} needs either "content", or both "oldText" and "newText", as strings`, 400);
      }
      const { relPath } = this.resolveConfinedPath(rawPath, { mustExist: replacesText, forWrite: true });
      if (typeof content === 'string') {
        contents.set(relPath, content);
        return;
      }
      if (typeof oldText !== 'string' || typeof newText !== 'string') return;
      if (oldText === '') {
        throw new StudioPathError(`${at}.oldText must not be empty`, 400);
      }
      const current = contents.get(relPath) ?? this.readFile(relPath);
      const first = current.indexOf(oldText);
      if (first === -1) {
        throw new StudioPathError(`${at}.oldText is not in ${relPath}`, 409, 'text_not_found');
      }
      if (current.indexOf(oldText, first + 1) !== -1) {
        throw new StudioPathError(
          `${at}.oldText is in ${relPath} more than once; include more of the lines around it`,
          409,
          'text_not_unique'
        );
      }
      contents.set(relPath, current.slice(0, first) + newText + current.slice(first + oldText.length));
    });
    return Array.from(contents, ([editPath, content]) => ({ path: editPath, content }));
  }

  pushSnapshot(snapshot: UndoSnapshot): void {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > this.maxUndoDepth) {
      this.undoStack.shift();
    }
  }

  /** Forgets the latest snapshot, once the project without that change is known to build. */
  popSnapshot(): void {
    this.undoStack.pop();
  }

  /**
   * Writes a set of edits (validating all paths before writing) and deletes `deletePaths`. Files that
   * already have the wanted content are left alone and are not part of the change.
   */
  applyAtomicEdits(edits: StudioEdit[], label: string, deletePaths: string[] = []): AppliedChange {
    const targets = new Map<string, { absPath: string; content: string | null }>();
    for (const deletePath of deletePaths) {
      const { absPath, relPath } = this.resolveConfinedPath(deletePath, { forWrite: true });
      targets.set(relPath, { absPath, content: null });
    }
    for (const edit of edits) {
      const { absPath, relPath } = this.resolveConfinedPath(edit.path, { forWrite: true });
      targets.set(relPath, { absPath, content: edit.content });
    }

    const files: FileSnapshotEntry[] = [];
    for (const [relPath, { absPath, content }] of targets) {
      const existed = fs.existsSync(absPath);
      if (existed && !fs.statSync(absPath).isFile()) {
        throw new StudioPathError(`Path is not a regular file: ${relPath}`, 400);
      }
      const previousContent = existed ? fs.readFileSync(absPath, 'utf8') : null;
      if (previousContent === content) continue;
      files.push({ relPath, existed, previousContent, writtenHash: content === null ? null : hashContent(content) });
    }

    const snapshot: UndoSnapshot = { label, timestampMs: Date.now(), files };
    try {
      for (const { relPath } of files) {
        this.putFile(relPath, targets.get(relPath)?.content ?? null);
      }
    } catch (err) {
      for (const entry of files) this.putFile(entry.relPath, entry.previousContent);
      throw err;
    }

    const editedPaths = files.filter((entry) => entry.writtenHash !== null).map((entry) => entry.relPath);
    this.invalidateFileListCache();
    return { editedPaths, snapshot };
  }

  private putFile(relPath: string, content: string | null): void {
    const { absPath } = this.resolveConfinedPath(relPath, { forWrite: true });
    this.studioWrites.set(relPath, content === null ? null : hashContent(content));
    this.invalidateFileListCache();
    if (content === null) {
      fs.rmSync(absPath, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, 'utf8');
  }

  /** Lines added and removed in each file since `snapshot` was taken. */
  editStats(snapshot: UndoSnapshot): StudioEditStat[] {
    return snapshot.files.map((entry) => {
      const { absPath } = this.resolveConfinedPath(entry.relPath, { mustExist: false });
      const current = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '';
      return { path: entry.relPath, ...countLineChanges(entry.previousContent ?? '', current) };
    });
  }

  /**
   * Puts back what a change replaced, and returns that as a change of its own. Writes nothing when
   * one of the files changed since, so work done outside Studio is never overwritten.
   */
  rollbackSnapshot(snapshot: UndoSnapshot): AppliedChange {
    const changed = snapshot.files
      .filter((entry) => this.hashFile(entry.relPath) !== entry.writtenHash)
      .map((entry) => entry.relPath);
    if (changed.length > 0) {
      throw new StudioPathError(
        `${changed.join(', ')} changed on disk after "${snapshot.label}", so nothing was put back`,
        409,
        'conflict'
      );
    }
    const restores = snapshot.files.flatMap((entry) =>
      entry.previousContent === null ? [] : [{ path: entry.relPath, content: entry.previousContent }]
    );
    const removals = snapshot.files.filter((entry) => entry.previousContent === null).map((entry) => entry.relPath);
    this.invalidateFileListCache();
    return this.applyAtomicEdits(restores, `Undo ${snapshot.label}`, removals);
  }

  /** Takes back the latest change on disk; `popSnapshot` makes that final. */
  revertLatest(): AppliedChange {
    const snapshot = this.undoStack.at(-1);
    if (!snapshot) {
      throw new StudioPathError('Nothing to undo', 409, 'nothing_to_undo');
    }
    return this.rollbackSnapshot(snapshot);
  }

  /**
   * Applies a built-in Quick-Mod recipe deterministically.
   */
  applyQuickMod(modId: string): AppliedChange {
    const mod = STUDIO_QUICK_MODS.find((m) => m.id === modId);
    if (!mod) {
      throw new StudioPathError(`Unknown quick-mod recipe: ${modId}`, 400);
    }

    const swiftFiles = this.listAppSources();
    const fileContents = swiftFiles.map((f) => ({ path: f, content: this.readFile(f) }));
    const edits: StudioEdit[] = [];

    const upsertMarkerConstant = (targetPath: string, marker: string, declaration: string) => {
      const existing = fileContents.find((f) => f.path === targetPath)?.content ?? 'import Foundation\n';
      const markerRegex = new RegExp(`^.*//\\s*\\[studio-mod:${marker}\\].*$`, 'gm');
      let updated: string;
      if (markerRegex.test(existing)) {
        updated = existing.replace(markerRegex, `${declaration} // [studio-mod:${marker}]`);
      } else {
        const sep = existing.endsWith('\n') ? '\n' : '\n\n';
        updated = `${existing}${sep}${declaration} // [studio-mod:${marker}]\n`;
      }
      edits.push({ path: targetPath, content: updated });
    };

    const pickDefaultSwiftFile = (preferredName?: string): string => {
      if (preferredName) {
        const exact = swiftFiles.find((f) => path.basename(f).toLowerCase() === preferredName.toLowerCase());
        if (exact) return exact;
      }
      return swiftFiles[0] ?? 'StudioMods.swift';
    };

    if (modId === 'backflip-1000') {
      const candidates = fileContents.filter(
        (f) => path.basename(f.path).toLowerCase() === 'tricks.swift' || /backflip/i.test(f.content)
      );
      for (const file of candidates) {
        let next = file.content;
        next = next.replace(/(case\s+\.backflip\s*:\s*return\s+)\d+/gi, '$11000');
        next = next.replace(/(backflipPoints\s*(?::\s*\w+\s*)?=\s*)\d+/gi, '$11000');
        next = next.replace(/(backflip[^\n]*points\s*:\s*)\d+/gi, '$11000');
        next = next.replace(/"BACKFLIP!?"/g, '"SUPER BACKFLIP!"');
        next = next.replace(/(case\s+\.backflip\s*:\s*return\s+)"[^"]*"/gi, '$1"SUPER BACKFLIP!"');
        if (next !== file.content) {
          edits.push({ path: file.path, content: next });
        }
      }
      if (edits.length === 0) {
        const target = pickDefaultSwiftFile('Tricks.swift');
        upsertMarkerConstant(
          target,
          'backflip-1000',
          'let studioBackflipPoints = 1000; let studioBackflipCallout = "SUPER BACKFLIP!"'
        );
      }
    } else if (modId === 'moon-gravity') {
      for (const file of fileContents) {
        let next = file.content;
        next = next.replace(
          /((?:let|var)\s+gravityMultiplier\s*(?::\s*[A-Za-z0-9_]+\s*)?=\s*)[0-9.]+/g,
          '$10.38'
        );
        next = next.replace(
          /((?:let|var)\s+gravity\s*(?::\s*[A-Za-z0-9_]+\s*)?=\s*)([0-9.]+)/g,
          (_m, prefix: string, numStr: string) => {
            const val = Number(numStr);
            const moonVal = Number.isFinite(val) && val > 0 ? Math.max(0.25, Number((val * 0.38).toFixed(2))) : 0.38;
            return `${prefix}${moonVal}`;
          }
        );
        if (next !== file.content) {
          edits.push({ path: file.path, content: next });
        }
      }
      if (edits.length === 0) {
        upsertMarkerConstant(pickDefaultSwiftFile(), 'moon-gravity', 'let studioGravityMultiplier: Double = 0.38');
      }
    } else if (modId === 'aurora-night') {
      for (const file of fileContents) {
        let next = file.content;
        next = next.replace(
          /((?:@State\s+(?:private\s+)?)?(?:var|let)\s+isNightMode\s*(?::\s*Bool\s*)?=\s*)false\b/g,
          '$1true'
        );
        next = next.replace(
          /((?:@State\s+(?:private\s+)?)?(?:var|let)\s+nightMode\s*(?::\s*Bool\s*)?=\s*)false\b/g,
          '$1true'
        );
        if (next !== file.content) {
          edits.push({ path: file.path, content: next });
        }
      }
      if (edits.length === 0) {
        upsertMarkerConstant(pickDefaultSwiftFile(), 'aurora-night', 'let studioAuroraNightMode: Bool = true');
      }
    } else if (modId === 'turbo-speed') {
      for (const file of fileContents) {
        let next = file.content;
        next = next.replace(
          /((?:let|var)\s+baseSpeed\s*(?::\s*[A-Za-z0-9_]+\s*)?=\s*)([0-9.]+)/g,
          (_m, prefix: string, numStr: string) => {
            const val = Number(numStr);
            const boosted = Number.isFinite(val) && val > 0 ? Number((val * 1.6).toFixed(1)) : 384.0;
            return `${prefix}${boosted}`;
          }
        );
        next = next.replace(
          /((?:let|var)\s+speedMultiplier\s*(?::\s*[A-Za-z0-9_]+\s*)?=\s*)[0-9.]+/g,
          '$11.6'
        );
        if (next !== file.content) {
          edits.push({ path: file.path, content: next });
        }
      }
      if (edits.length === 0) {
        upsertMarkerConstant(pickDefaultSwiftFile(), 'turbo-speed', 'let studioTurboSpeedMultiplier: Double = 1.6');
      }
    } else if (modId === 'spin-360') {
      const candidates = fileContents.filter(
        (f) => path.basename(f.path).toLowerCase() === 'tricks.swift' || /spin360|360/i.test(f.content)
      );
      for (const file of candidates) {
        let next = file.content;
        next = next.replace(/(case\s+\.spin360\s*:\s*return\s+)\d+/gi, '$1750');
        next = next.replace(/(spin360Points\s*(?::\s*\w+\s*)?=\s*)\d+/gi, '$1750');
        if (next === file.content && /spin360/i.test(file.content)) {
          next = next.replace(/"360 SPIN!"/g, '"SUPER 360 SPIN!"');
        }
        if (next !== file.content) {
          edits.push({ path: file.path, content: next });
        }
      }
      if (edits.length === 0) {
        const target = pickDefaultSwiftFile('Tricks.swift');
        upsertMarkerConstant(target, 'spin-360', 'let studioSpin360Points: Int = 750');
      }
    }

    return this.applyAtomicEdits(edits, mod.label);
  }

  /**
   * Scaffolds a new playable SwiftUI/OpenPeachSDK game template into `projectDir`,
   * snapshotting all previous Swift files so 1-tap Undo restores the prior project.
   */
  scaffoldGameTemplate(templateId: string): AppliedChange {
    const template = STUDIO_TEMPLATES.find((t) => t.id === templateId);
    if (!template) {
      throw new StudioPathError(
        `Unknown game template "${templateId}". Available: ${STUDIO_TEMPLATES.map((t) => t.id).join(', ')}`,
        400
      );
    }
    const edits = Object.entries(template.files).map(([relPath, content]) => ({ path: relPath, content }));
    return this.applyAtomicEdits(edits, `Load ${template.name}`, this.listAppSources());
  }
}

// ---------------------------------------------------------------------------
// REST API Handler (`/api/studio/*`)
// ---------------------------------------------------------------------------

export interface StudioApiHooks {
  /** What the caller may do; decided by the server from the connection, never by this handler. */
  access: StudioAccess;
  live: StudioLive;
  previewBridge: StudioPreviewBridge;
  tunnelManager: StudioTunnelManager;
  port: number;
  appName: string;
  device: string;
  /** Where a browser on this machine opens Studio. */
  url: string;
  /** The words that start this same OpenPeach from a shell. */
  cliCommand: string[];
  lanUrl: string | null;
  lanUrlWithKey: string | null;
}

const ACTIVITY_SOURCES: readonly StudioActivitySource[] = ['mcp', 'cli', 'studio'];

function failure(status: number, code: string, error: string, extra: Record<string, unknown> = {}): Response {
  return Response.json({ ok: false, code, error, ...extra }, { status });
}

function errorResponse(err: unknown): Response {
  if (err instanceof StudioPathError) {
    return failure(err.statusCode, err.code, err.message);
  }
  return failure(500, 'failed', err instanceof Error ? err.message : String(err));
}

/** The body as an object; an empty body counts as `{}` so actions without options need none. */
async function readBoundedJson(req: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const declaredLen = Number(req.headers.get('content-length'));
  const tooLarge = () => new StudioPathError(`Payload too large (limit ${maxBytes} bytes)`, 413);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) throw tooLarge();

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  const reader = req.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const rawText = Buffer.concat(chunks).toString('utf8');
  if (rawText.trim() === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new StudioPathError('Invalid JSON body', 400);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new StudioPathError('The JSON body must be an object', 400);
  }
  return parsed as Record<string, unknown>;
}

export function checkSameOriginForMutation(req: Request, url: URL): Response | null {
  const secFetchSite = req.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return failure(403, 'forbidden', 'Cross-site mutating requests are not allowed');
  }
  const origin = req.headers.get('origin')?.trim();
  if (origin) {
    let originHost: string;
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      return failure(403, 'forbidden', 'Invalid Origin header');
    }
    const expectedHost = (req.headers.get('host')?.trim() || url.host).toLowerCase();
    if (originHost !== expectedHost) {
      return failure(403, 'forbidden', 'Origin mismatch: cross-origin mutating requests are not allowed');
    }
  }
  return null;
}

function parseActivitySource(value: unknown): StudioActivitySource {
  if (value === undefined) return 'studio';
  const source = ACTIVITY_SOURCES.find((known) => known === value);
  if (!source) {
    throw new StudioPathError(`"source" must be one of: ${ACTIVITY_SOURCES.join(', ')}`, 400);
  }
  return source;
}

function parseWaitMs(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new StudioPathError('"waitMs" must be a number of milliseconds, 0 or more', 400);
  }
  return Math.min(value, MAX_TIMER_MS);
}

/** The longest delay setTimeout takes; anything longer fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

function busy(): Response {
  return failure(409, 'busy', 'Another change is still being built; try again when it is done');
}

/** A source checkout can be newer than the published package, so agents must start the checkout. */
export function studioCliCommand(entryPath: string): string[] {
  return entryPath.split(path.sep).includes('node_modules') ? ['bunx', '@openpeach/cli'] : ['bun', entryPath];
}

export function undoState(session: StudioSession) {
  return {
    canUndo: session.canUndo,
    undoDepth: session.undoDepth,
    undoLabel: session.undoLabel,
    undoActivityId: session.undoActivityId,
  };
}

/**
 * Changes the project: writes the change once earlier builds are finished, builds it, and either
 * keeps it or puts the source back. Answers early with 202 when `waitMs` passes first.
 */
async function changeProject(
  session: StudioSession,
  live: StudioLive,
  options: {
    source: StudioActivitySource;
    waitMs?: number;
    label: string;
    apply: () => AppliedChange;
    commit?: (snapshot: UndoSnapshot) => void;
    /** Fields that name this change in the answer, whether it worked or not. */
    describe?: (change: AppliedChange) => Record<string, unknown>;
  }
): Promise<Response> {
  if (!session.acquireMutationLock()) return busy();
  const activity: StudioChange = {
    id: crypto.randomUUID(),
    source: options.source,
    label: options.label,
    files: [],
  };
  let answered = false;

  const work = live
    .exclusive(async () => {
      let change: AppliedChange;
      try {
        change = options.apply();
      } catch (err) {
        if (answered) live.recordWithoutBuild(activity, err instanceof Error ? err.message : String(err));
        return errorResponse(err);
      }
      const { snapshot, editedPaths } = change;
      const editStats = session.editStats(snapshot);
      const summary = () => ({
        ...options.describe?.(change),
        activityId: activity.id,
        editedPaths,
        editStats,
        build: live.build,
        ...undoState(session),
      });
      const isChange = snapshot.files.length > 0;
      const commit = () => {
        if (options.commit) options.commit(snapshot);
        else if (isChange) session.pushSnapshot({ ...snapshot, activityId: activity.id });
      };
      if (!isChange && live.isCurrent()) {
        commit();
        if (answered) live.recordWithoutBuild(activity);
        return Response.json({ ok: true, ...summary() });
      }
      try {
        await live.buildChange(
          { ...activity, files: snapshot.files.map((entry) => entry.relPath), editStats },
          { commit, rollback: () => session.rollbackSnapshot(snapshot) }
        );
      } catch (err) {
        if (!(err instanceof StudioBuildFailure)) throw err;
        const { rollbackError, diagnostics, message } = err;
        if (rollbackError !== undefined) {
          const reason = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
          return failure(409, 'conflict', `${message}\n${reason}`, { ...summary(), diagnostics, rolledBack: false });
        }
        return failure(422, 'build_failed', message, { ...summary(), diagnostics, rolledBack: true });
      }
      return Response.json({ ok: true, ...summary() });
    })
    .finally(() => session.releaseMutationLock());

  if (options.waitMs === undefined) return work;
  const { waitMs } = options;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const early = new Promise<Response>((resolve) => {
    timer = setTimeout(() => {
      answered = true;
      live.announce(activity);
      resolve(Response.json({ ok: true, activityId: activity.id, building: true }, { status: 202 }));
    }, waitMs);
  });
  return Promise.race([work, early]).finally(() => clearTimeout(timer));
}

const PREVIEW_FAILURE_STATUS: Record<StudioPreviewErrorCode, number> = {
  no_preview: 503,
  preview_timeout: 504,
  app_crashed: 409,
  reloading: 409,
  preview_failed: 502,
};

function parseSize(value: unknown): { width: number; height: number } | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { width, height } = value as Record<string, unknown>;
  return typeof width === 'number' && typeof height === 'number' ? { width, height } : undefined;
}

/** What a Studio tab reported about the action it was asked to run. */
function parsePreviewResult(body: Record<string, unknown>): StudioPreviewActionResult {
  const version = typeof body.version === 'number' ? { version: body.version } : {};
  if (body.ok === false) {
    const code = body.code === 'app_crashed' || body.code === 'reloading' ? body.code : 'preview_failed';
    const error = typeof body.error === 'string' && body.error ? body.error : 'The Studio tab could not run the action';
    return { ok: false, code, error, ...version };
  }
  const imageDimensions = parseSize(body.imageDimensions);
  const viewport = parseSize(body.viewport);
  return {
    ok: true,
    ...version,
    texts: Array.isArray(body.texts) ? body.texts.filter((text): text is string => typeof text === 'string') : [],
    ...(typeof body.pngBase64 === 'string' ? { pngBase64: body.pngBase64 } : {}),
    ...(body.mimeType === 'image/png' || body.mimeType === 'image/jpeg' ? { mimeType: body.mimeType } : {}),
    ...(imageDimensions ? { imageDimensions } : {}),
    ...(viewport ? { viewport } : {}),
  };
}

function parsePreviewRequest(body: Record<string, unknown>): StudioPreviewActionRequest {
  if (body.action === 'snapshot') return { action: 'snapshot' };
  if (body.action !== 'tap') {
    throw new StudioPathError('"action" must be "snapshot" or "tap"', 400);
  }
  const { x, y } = body;
  const isFraction = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
  if (!isFraction(x) || !isFraction(y)) {
    throw new StudioPathError('A tap needs "x" and "y" from 0 to 1, as fractions of the app screen', 400);
  }
  return { action: 'tap', x, y };
}

export async function handleStudioApiRequest(
  req: Request,
  pathname: string,
  session: StudioSession,
  hooks: StudioApiHooks
): Promise<Response | null> {
  if (!pathname.startsWith('/api/studio/')) {
    return null;
  }
  try {
    return await routeStudioRequest(req, pathname, session, hooks);
  } catch (err) {
    return errorResponse(err);
  }
}

async function routeStudioRequest(
  req: Request,
  pathname: string,
  session: StudioSession,
  hooks: StudioApiHooks
): Promise<Response> {
  const { live, previewBridge, tunnelManager, lanUrl, lanUrlWithKey } = hooks;
  const url = new URL(req.url, 'http://localhost');
  const route = `${req.method} ${pathname.slice('/api/studio/'.length)}`;

  if (hooks.access !== 'full') {
    if (route === 'GET status') {
      const { appName, device } = hooks;
      return Response.json({ ok: true, studioMode: true, access: 'play', appName, device });
    }
    return failure(
      403,
      'forbidden',
      'This address can only play the app. Open the Studio URL with its ?key=... to read or change the project.'
    );
  }

  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    const csrfError = checkSameOriginForMutation(req, url);
    if (csrfError) return csrfError;
  }

  switch (route) {
    case 'GET status':
      return Response.json({
        ok: true,
        studioMode: true,
        access: 'full',
        projectDir: session.projectDir,
        appName: hooks.appName,
        device: hooks.device,
        url: hooks.url,
        cliCommand: hooks.cliCommand,
        lanUrl,
        lanUrlWithKey,
        tunnel: tunnelManager.getStatus(),
        files: session.listFiles(),
        ...undoState(session),
        quickMods: STUDIO_QUICK_MODS,
        templates: STUDIO_TEMPLATES.map(({ id, name, tagline }) => ({ id, name, tagline })),
        previewTabs: previewBridge.tabCount,
        build: live.build,
        activities: live.activities,
      });

    case 'GET qr.svg': {
      const tunnel = tunnelManager.getStatus();
      const tunnelUrl = tunnel.active ? tunnel.publicUrl : null;
      const lanTarget = lanUrlWithKey ?? lanUrl ?? url.origin;
      const target = url.searchParams.get('target')?.trim().toLowerCase();
      if (target === 'tunnel' && !tunnelUrl) {
        return failure(400, 'invalid', 'Tunnel is not active');
      }
      const requestedText = url.searchParams.get('text');
      const allowed = [url.origin, lanUrl, lanUrlWithKey, tunnelUrl];
      if (requestedText !== null && !allowed.includes(requestedText)) {
        return failure(400, 'invalid', 'QR text parameter must match the active tunnel URL, LAN URL, or server origin');
      }
      const svg = renderQrSvg(requestedText ?? (target === 'lan' ? lanTarget : (tunnelUrl ?? lanTarget)));
      if (!svg) {
        return failure(400, 'invalid', 'URL exceeds QR code capacity');
      }
      return new Response(svg, {
        headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }

    case 'GET tunnel/status':
      return Response.json(tunnelManager.getStatus());

    case 'POST tunnel/start': {
      const { provider } = await readBoundedJson(req, MAX_SMALL_POST_BYTES);
      const status = await tunnelManager.start(hooks.port, typeof provider === 'string' ? provider : undefined);
      return Response.json(status.ok ? status : { ...status, code: 'tunnel_failed' });
    }

    case 'POST tunnel/stop':
      return Response.json(tunnelManager.stop());

    case 'POST preview': {
      const request = parsePreviewRequest(await readBoundedJson(req, MAX_SMALL_POST_BYTES));
      const result = await previewBridge.run(request);
      if (result.ok) return Response.json(result);
      const { code, error, version } = result;
      const extra = version === undefined ? {} : { version };
      if (code === 'no_preview') {
        return failure(503, code, `${error}. Open ${hooks.url} in a browser to see the app.`, { url: hooks.url });
      }
      return failure(PREVIEW_FAILURE_STATUS[code], code, error, extra);
    }

    case 'POST preview/result': {
      const body = await readBoundedJson(req, MAX_PREVIEW_RESULT_BYTES);
      if (typeof body.requestId !== 'string' || body.requestId.trim().length === 0) {
        return failure(400, 'invalid', 'Missing required "requestId" string');
      }
      const resolved = previewBridge.resolveResult(body.requestId.trim(), parsePreviewResult(body));
      return Response.json({ ok: true, resolved });
    }

    case 'POST control': {
      const { owner, action } = await readBoundedJson(req, MAX_SMALL_POST_BYTES);
      if (owner !== 'user' && owner !== 'ai') {
        return failure(400, 'invalid', 'Field "owner" must be "user" or "ai"');
      }
      const label = typeof action === 'string' && action.trim() ? action.trim() : undefined;
      previewBridge.setControlOwner(owner, label);
      return Response.json({ ok: true, owner, ...(label ? { action: label } : {}) });
    }

    case 'GET files':
      return Response.json({ ok: true, files: session.listFiles(), ...undoState(session) });

    case 'GET templates':
      return Response.json({
        ok: true,
        templates: STUDIO_TEMPLATES.map(({ id, name, tagline, files }) => ({
          id,
          name,
          tagline,
          files: Object.keys(files),
        })),
      });

    case 'GET file': {
      const filePath = url.searchParams.get('path') ?? '';
      const content = session.readFile(filePath);
      const { relPath } = session.resolveConfinedPath(filePath, { mustExist: true });
      return Response.json({ ok: true, path: relPath, content, hash: session.hashFile(relPath) });
    }

    case 'PUT file': {
      const { path: rawPath, content, baseHash } = await readBoundedJson(req, MAX_FILE_PUT_BYTES);
      if (typeof rawPath !== 'string' || typeof content !== 'string') {
        return failure(400, 'invalid', 'Missing required "path" and "content" strings');
      }
      if (baseHash !== undefined && typeof baseHash !== 'string') {
        return failure(400, 'invalid', '"baseHash" must be a string');
      }
      const { relPath } = session.resolveConfinedPath(rawPath, { forWrite: true });
      return changeProject(session, live, {
        source: 'studio',
        label: `Edit ${relPath}`,
        apply: () => {
          if (baseHash !== undefined && session.hashFile(relPath) !== baseHash) {
            throw new StudioPathError(`${relPath} changed on disk since it was opened`, 409, 'stale');
          }
          return session.applyAtomicEdits([{ path: relPath, content }], `Edit ${relPath}`);
        },
        describe: () => ({ path: relPath, bytes: Buffer.byteLength(content), hash: session.hashFile(relPath) }),
      });
    }

    case 'POST edit': {
      const body = await readBoundedJson(req, MAX_EDIT_POST_BYTES);
      const source = parseActivitySource(body.source);
      const waitMs = parseWaitMs(body.waitMs);
      // A change that is still building may be rolled back, so its text is nothing to match against.
      if (session.isMutating) return busy();
      const planned = session.resolveEdits(body.edits).map((edit) => edit.path);
      const label =
        typeof body.label === 'string' && body.label.trim()
          ? body.label.trim()
          : `Edit ${planned.length === 1 ? planned[0] : `${planned.length} files`}`;
      return changeProject(session, live, {
        source,
        waitMs,
        label,
        // The files may have changed while an earlier build was running.
        apply: () => session.applyAtomicEdits(session.resolveEdits(body.edits), label),
      });
    }

    case 'POST quick-mod': {
      const { modId } = await readBoundedJson(req, MAX_SMALL_POST_BYTES);
      const mod = STUDIO_QUICK_MODS.find((known) => known.id === modId);
      if (!mod) {
        return failure(400, 'invalid', `Unknown quick-mod recipe: ${String(modId)}`);
      }
      return changeProject(session, live, {
        source: 'studio',
        label: mod.label,
        apply: () => session.applyQuickMod(mod.id),
        describe: () => ({ modId: mod.id, label: mod.label }),
      });
    }

    case 'POST new-game': {
      const { templateId } = await readBoundedJson(req, MAX_SMALL_POST_BYTES);
      const template = STUDIO_TEMPLATES.find((known) => known.id === templateId);
      if (!template) {
        const available = STUDIO_TEMPLATES.map((known) => known.id).join(', ');
        return failure(400, 'invalid', `Unknown game template "${String(templateId)}". Available: ${available}`);
      }
      return changeProject(session, live, {
        source: 'studio',
        label: `Load ${template.name}`,
        apply: () => session.scaffoldGameTemplate(template.id),
        describe: () => ({ templateId: template.id, name: template.name, files: Object.keys(template.files) }),
      });
    }

    case 'POST undo': {
      const body = await readBoundedJson(req, MAX_SMALL_POST_BYTES);
      const label = session.undoLabel;
      return changeProject(session, live, {
        source: parseActivitySource(body.source),
        waitMs: parseWaitMs(body.waitMs),
        label: `Undo ${label ?? ''}`.trim(),
        apply: () => session.revertLatest(),
        commit: () => session.popSnapshot(),
        describe: ({ snapshot }) => ({ label, restoredPaths: snapshot.files.map((entry) => entry.relPath) }),
      });
    }

    default:
      return failure(404, 'not_found', `Unknown studio endpoint: ${req.method} ${pathname}`);
  }
}
