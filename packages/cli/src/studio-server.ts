/**
 * OpenPeach "Develop iOS in iOS" Studio Backend
 *
 * Provides LAN discovery + terminal QR rendering, path-confined Swift file R/W,
 * atomic snapshot/undo stack, zero-API-key Quick-Mod recipes, new-game template
 * scaffolding, multi-provider AI chat-to-code with compile-error auto-repair,
 * and the `/api/studio/*` REST API handler.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  constructor(message: string, statusCode = 403) {
    super(message);
    this.name = 'StudioPathError';
    this.statusCode = statusCode;
  }
}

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

const DENIED_WRITE_BASENAMES_LOWER = new Set([
  'package.swift',
  'package.resolved',
]);

const MAX_FILE_PUT_BYTES = 1024 * 1024; // 1 MB
const MAX_CHAT_POST_BYTES = 256 * 1024; // 256 KB
const MAX_SMALL_POST_BYTES = 16 * 1024; // 16 KB
const MAX_PREVIEW_RESULT_BYTES = 4 * 1024 * 1024; // 4 MB
const MAX_HISTORY_CONTENT_CHARS = 16 * 1024;

// ---------------------------------------------------------------------------
// Snapshot & Undo Types
// ---------------------------------------------------------------------------

export interface FileSnapshotEntry {
  relPath: string;
  existed: boolean;
  previousContent: string | null;
}

export interface UndoSnapshot {
  label: string;
  timestampMs: number;
  files: FileSnapshotEntry[];
}

export interface StudioEdit {
  path: string;
  content: string;
}

// ---------------------------------------------------------------------------
// LLM Provider Types & Helpers
// ---------------------------------------------------------------------------

export type LlmProviderKind = 'openai' | 'anthropic' | 'gemini';

export interface StudioChatProviderConfig {
  provider?: LlmProviderKind | 'auto';
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

export interface ResolvedLlmProvider {
  provider: LlmProviderKind;
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface StudioChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface StudioAgentStep {
  step: number;
  tool: string;
  summary: string;
  ok: boolean;
  durationMs: number;
}

export type StudioControlOwner = 'user' | 'ai';

export type StudioStreamEvent =
  | {
      type: 'control';
      owner: StudioControlOwner;
      label: string;
      action?: string;
    }
  | {
      type: 'step';
      step: number;
      tool: string;
      summary: string;
      ok: boolean;
      status: 'running' | 'done';
      durationMs?: number;
    }
  | {
      type: 'preview_action';
      requestId: string;
      action: 'snapshot' | 'tap';
      x?: number;
      y?: number;
      summary: string;
    }
  | {
      type: 'done';
      result: StudioChatResult & { canUndo?: boolean; undoDepth?: number };
    }
  | {
      type: 'error';
      error: string;
    };

export interface StudioPreviewActionRequest {
  action: 'snapshot' | 'tap';
  x?: number;
  y?: number;
  requestId?: string;
}

export interface StudioPreviewActionResult {
  ok: boolean;
  canceledByUser?: boolean;
  timedOut?: boolean;
  note?: string;
  pngBase64?: string;
  mimeType?: 'image/png' | 'image/jpeg';
  imageDimensions?: { width: number; height: number };
  viewport?: { width: number; height: number };
  frameNumber?: number;
  texts?: string[];
}

export class StudioPreviewBridge {
  private _controlOwner: StudioControlOwner = 'user';
  private nextIdSeq = 0;
  private readonly pending = new Map<
    string,
    {
      resolve: (result: StudioPreviewActionResult) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  get controlOwner(): StudioControlOwner {
    return this._controlOwner;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  createRequestId(): string {
    this.nextIdSeq += 1;
    return `preview_${this.nextIdSeq}_${Date.now()}`;
  }

  setControlOwner(owner: StudioControlOwner): void {
    this._controlOwner = owner;
    if (owner === 'user') {
      const entries = Array.from(this.pending.entries());
      this.pending.clear();
      for (const [, entry] of entries) {
        clearTimeout(entry.timer);
        entry.resolve({
          ok: false,
          canceledByUser: true,
          note: 'User took over control',
        });
      }
    }
  }

  requestPreviewAction(
    params: StudioPreviewActionRequest,
    broadcastFn: (payload: Record<string, unknown>) => void,
    timeoutMs = 5000
  ): Promise<StudioPreviewActionResult> {
    if (this._controlOwner === 'user') {
      return Promise.resolve({
        ok: false,
        canceledByUser: true,
        note: 'User took over control',
      });
    }

    const requestId = params.requestId?.trim() || this.createRequestId();

    return new Promise<StudioPreviewActionResult>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(requestId)) return;
        this.pending.delete(requestId);
        resolve({
          ok: false,
          timedOut: true,
          note: `Preview action "${params.action}" timed out after ${timeoutMs}ms`,
        });
      }, Math.max(1, timeoutMs));

      this.pending.set(requestId, { resolve, timer });

      const cmd: Record<string, unknown> = {
        type: 'studio_preview_cmd',
        requestId,
        action: params.action,
      };
      if (params.x !== undefined) cmd.x = params.x;
      if (params.y !== undefined) cmd.y = params.y;
      broadcastFn(cmd);
    });
  }

  resolveResult(requestId: string, payload: Partial<StudioPreviewActionResult>): boolean {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    this.pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.resolve({
      ok: payload.ok ?? true,
      ...(payload.pngBase64 !== undefined ? { pngBase64: payload.pngBase64 } : {}),
      ...(payload.mimeType !== undefined ? { mimeType: payload.mimeType } : {}),
      ...(payload.imageDimensions !== undefined ? { imageDimensions: payload.imageDimensions } : {}),
      ...(payload.viewport !== undefined ? { viewport: payload.viewport } : {}),
      ...(payload.frameNumber !== undefined ? { frameNumber: payload.frameNumber } : {}),
      ...(Array.isArray(payload.texts) ? { texts: payload.texts } : {}),
      ...(payload.note !== undefined ? { note: payload.note } : {}),
    });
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
  private proc: TunnelSpawnedProcess | null = null;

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

  async start(localPort: number, preferredProvider?: string): Promise<TunnelStatus> {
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
      return {
        ok: false,
        active: false,
        provider: null,
        publicUrl: null,
        availableProviders: [],
        error: 'No tunnel provider found',
        installHint: 'brew install cloudflared',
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

    const foundUrl = await new Promise<string | null>((resolve) => {
      let settled = false;
      let buffer = '';
      const decoder = new TextDecoder();

      const finish = (url: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(url);
      };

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
    this.proc = spawned;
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
    this.active = false;
    this.provider = null;
    this.publicUrl = null;
    this.lastError = undefined;
    return this.getStatus();
  }
}

export interface StudioChatOptions {
  message: string;
  history?: StudioChatMessage[];
  providerConfig?: StudioChatProviderConfig;
  rebuild?: () => Promise<void>;
  onReloadBroadcast?: (changedFile: string) => void;
  previewReloadSettleMs?: number;
  fetchFn?: typeof fetch;
  env?: Record<string, string | undefined>;
  maxRepairAttempts?: number;
  maxAgentSteps?: number;
  onEvent?: (ev: StudioStreamEvent) => void;
  previewBridge?: StudioPreviewBridge;
  broadcastFn?: (payload: Record<string, unknown>) => void;
}

export interface StudioEditStat {
  path: string;
  added: number;
  removed: number;
}

/** Line-level diff size: everything outside the longest common subsequence. */
export function countLineChanges(before: string, after: string): { added: number; removed: number } {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  let row = new Array<number>(endB - start + 1).fill(0);
  for (let i = start; i < endA; i++) {
    const next = [0];
    for (let j = start; j < endB; j++) {
      const k = j - start;
      next.push(a[i] === b[j] ? row[k]! + 1 : Math.max(row[k + 1]!, next[k]!));
    }
    row = next;
  }
  const common = row[row.length - 1]!;
  return { added: endB - start - common, removed: endA - start - common };
}

export interface StudioChatResult {
  ok: boolean;
  mode: 'chat' | 'no-api-key' | 'compile-error';
  reply: string;
  provider?: LlmProviderKind;
  edits: string[];
  editStats?: StudioEditStat[];
  repaired: boolean;
  repairAttempts: number;
  rolledBack?: boolean;
  error?: string;
  suggestedMods?: readonly StudioQuickMod[];
  agentSteps: StudioAgentStep[];
}

export function resolveLlmProvider(
  providerConfig?: StudioChatProviderConfig,
  env: Record<string, string | undefined> = process.env
): ResolvedLlmProvider | null {
  const cfgKey = providerConfig?.apiKey?.trim();
  if (cfgKey) {
    let provider: LlmProviderKind;
    if (
      providerConfig?.provider === 'openai' ||
      providerConfig?.provider === 'anthropic' ||
      providerConfig?.provider === 'gemini'
    ) {
      provider = providerConfig.provider;
    } else if (cfgKey.startsWith('sk-ant-')) {
      provider = 'anthropic';
    } else if (cfgKey.startsWith('AIza')) {
      provider = 'gemini';
    } else {
      provider = 'openai';
    }

    if (provider === 'anthropic') {
      return {
        provider,
        apiKey: cfgKey,
        baseUrl: (providerConfig?.baseUrl?.trim() || 'https://api.anthropic.com').replace(/\/+$/, ''),
        model: providerConfig?.model?.trim() || env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest',
      };
    }
    if (provider === 'gemini') {
      return {
        provider,
        apiKey: cfgKey,
        baseUrl: (providerConfig?.baseUrl?.trim() || 'https://generativelanguage.googleapis.com').replace(/\/+$/, ''),
        model: providerConfig?.model?.trim() || env.GEMINI_MODEL || 'gemini-2.5-flash',
      };
    }
    return {
      provider: 'openai',
      apiKey: cfgKey,
      baseUrl: (providerConfig?.baseUrl?.trim() || env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
      model: providerConfig?.model?.trim() || env.OPENAI_MODEL || 'gpt-4o-mini',
    };
  }

  if (env.OPENAI_API_KEY?.trim()) {
    return {
      provider: 'openai',
      apiKey: env.OPENAI_API_KEY.trim(),
      baseUrl: (env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, ''),
      model: env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
    };
  }
  if (env.ANTHROPIC_API_KEY?.trim()) {
    return {
      provider: 'anthropic',
      apiKey: env.ANTHROPIC_API_KEY.trim(),
      baseUrl: (env.ANTHROPIC_BASE_URL?.trim() || 'https://api.anthropic.com').replace(/\/+$/, ''),
      model: env.ANTHROPIC_MODEL?.trim() || 'claude-3-5-sonnet-latest',
    };
  }
  if (env.GEMINI_API_KEY?.trim()) {
    return {
      provider: 'gemini',
      apiKey: env.GEMINI_API_KEY.trim(),
      baseUrl: (env.GEMINI_BASE_URL?.trim() || 'https://generativelanguage.googleapis.com').replace(/\/+$/, ''),
      model: env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash',
    };
  }
  return null;
}

interface ParsedLlmResponse {
  reply: string;
  edits: StudioEdit[];
}

type StudioAgentToolName =
  | 'list_files'
  | 'read_file'
  | 'search_code'
  | 'write_file'
  | 'delete_file'
  | 'build_and_check'
  | 'preview_inspect'
  | 'preview_tap';

const STUDIO_AGENT_TOOL_NAMES = new Set<string>([
  'list_files',
  'read_file',
  'search_code',
  'write_file',
  'delete_file',
  'build_and_check',
  'preview_inspect',
  'preview_tap',
]);

const MAX_AGENT_READ_BYTES = 24 * 1024;
const MAX_AGENT_SEARCH_MATCHES = 30;

interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

type AgentConversationMessage =
  | { role: 'user'; content: string; imageBase64?: string; imageMimeType?: 'image/png' | 'image/jpeg' }
  | { role: 'assistant'; content: string | null; tool_calls?: OpenAiToolCall[] }
  | { role: 'tool'; tool_call_id: string; name: string; content: string };

interface ParsedAgentToolCall {
  id: string;
  tool: StudioAgentToolName;
  args: Record<string, unknown>;
  thought?: string;
  native: boolean;
}

interface LlmCallResult {
  rawText: string;
  nativeToolCalls: OpenAiToolCall[];
}

const STUDIO_OPENAI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List all confined .swift and .json files in the current Swift project.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a confined file inside the project (capped at 24KB).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path inside the project' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_code',
      description: 'Case-insensitive substring search across project .swift files (capped at 30 matches).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Substring to search for' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Write or create a confined .swift or .json file inside the project.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative .swift or .json path' },
          content: { type: 'string', description: 'Complete file contents' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_file',
      description: 'Delete a confined .swift or .json file inside the project.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative .swift or .json path to delete' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'build_and_check',
      description: 'Compile the SwiftWasm project and return compiler diagnostics if any.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'preview_inspect',
      description: 'Inspect the live connected browser preview: captures a live snapshot, visible UI texts, viewport, and frame number.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'preview_tap',
      description: 'Tap the live connected browser preview at normalized coordinates (x, y in 0..1) and return the updated snapshot and visible UI texts.',
      parameters: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'Normalized horizontal coordinate in 0..1' },
          y: { type: 'number', description: 'Normalized vertical coordinate in 0..1' },
        },
        required: ['x', 'y'],
        additionalProperties: false,
      },
    },
  },
] as const;

function tryParseJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;

  const parseAttempt = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      const start = s.indexOf('{');
      const end = s.lastIndexOf('}');
      if (start !== -1 && end > start) {
        try {
          return JSON.parse(s.slice(start, end + 1));
        } catch {
          return null;
        }
      }
      return null;
    }
  };

  const parsed = parseAttempt(candidate);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

function parseAgentJsonToolCall(rawText: string, stepIndex: number): ParsedAgentToolCall | null {
  const obj = tryParseJsonObject(rawText);
  if (!obj) return null;
  if (typeof obj.tool !== 'string' || !STUDIO_AGENT_TOOL_NAMES.has(obj.tool)) {
    return null;
  }
  const rawArgs = obj.args;
  const args: Record<string, unknown> =
    rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};
  return {
    id: `json_tool_${stepIndex}`,
    tool: obj.tool as StudioAgentToolName,
    args,
    thought: typeof obj.thought === 'string' ? obj.thought : undefined,
    native: false,
  };
}

function parseLlmJsonResponse(rawText: string): ParsedLlmResponse {
  const trimmed = rawText.trim();
  const obj = tryParseJsonObject(trimmed);
  if (!obj) {
    return { reply: trimmed || 'No changes suggested.', edits: [] };
  }

  const reply = typeof obj.reply === 'string' && obj.reply.trim() ? obj.reply.trim() : 'Updated your Swift project.';
  const edits: StudioEdit[] = [];
  if (Array.isArray(obj.edits)) {
    for (const item of obj.edits) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as { path?: unknown }).path === 'string' &&
        typeof (item as { content?: unknown }).content === 'string'
      ) {
        edits.push({
          path: (item as { path: string }).path,
          content: (item as { content: string }).content,
        });
      }
    }
  }
  return { reply, edits };
}

function redactSecret(text: string, secret?: string): string {
  let out = text.replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]');
  if (secret && secret.length > 0) {
    out = out.split(secret).join('[REDACTED]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      out = out.split(encoded).join('[REDACTED]');
    }
  }
  return out;
}

function validateLlmBaseUrl(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new StudioPathError('Invalid LLM baseUrl', 400);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new StudioPathError(`Unsupported LLM baseUrl protocol: ${parsed.protocol}`, 400);
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    hostname === '169.254.169.254' ||
    hostname.startsWith('169.254.') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new StudioPathError('Blocked LLM baseUrl host', 400);
  }
  const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  if (parsed.protocol !== 'https:' && !isLoopback) {
    throw new StudioPathError('LLM baseUrl must use https: (http: is only permitted for localhost/127.0.0.1)', 400);
  }
}

function stripDataUrlPrefix(base64: string): string {
  const idx = base64.indexOf('base64,');
  return idx !== -1 ? base64.slice(idx + 'base64,'.length).trim() : base64.trim();
}

const MAX_RETAINED_VISION_IMAGES = 2;

function compactConversationImages(
  messages: AgentConversationMessage[],
  maxImages: number = MAX_RETAINED_VISION_IMAGES
): AgentConversationMessage[] {
  const imageIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === 'user' && m.imageBase64) {
      imageIndices.push(i);
    }
  }
  if (imageIndices.length <= maxImages) {
    return messages;
  }
  const keepSet = new Set(imageIndices.slice(-maxImages));
  return messages.map((m, idx) => {
    if (m.role === 'user' && m.imageBase64 && !keepSet.has(idx)) {
      return {
        role: 'user',
        content: `${m.content}\n[earlier screenshot omitted to preserve context window]`,
      };
    }
    return m;
  });
}

async function callLlmProvider(
  resolved: ResolvedLlmProvider,
  systemPrompt: string,
  rawMessages: AgentConversationMessage[],
  fetchFn: typeof fetch,
  options: { enableTools?: boolean } = {}
): Promise<LlmCallResult> {
  validateLlmBaseUrl(resolved.baseUrl);
  const messages = compactConversationImages(rawMessages);
  const timeoutSignal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(60_000)
      : undefined;

  if (resolved.provider === 'openai') {
    const url = `${resolved.baseUrl}/chat/completions`;
    const serializedMessages = messages.map((m) => {
      if (m.role === 'tool') {
        return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content };
      }
      if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
        return { role: 'assistant', content: m.content, tool_calls: m.tool_calls };
      }
      if (m.role === 'user' && m.imageBase64) {
        const cleanB64 = stripDataUrlPrefix(m.imageBase64);
        const mime = m.imageMimeType ?? 'image/png';
        return {
          role: 'user',
          content: [
            { type: 'text', text: m.content },
            { type: 'image_url', image_url: { url: `data:${mime};base64,${cleanB64}`, detail: 'high' } },
          ],
        };
      }
      return { role: m.role, content: m.content ?? '' };
    });

    const payload: Record<string, unknown> = {
      model: resolved.model,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: systemPrompt }, ...serializedMessages],
    };
    if (options.enableTools) {
      payload.tools = STUDIO_OPENAI_TOOLS;
      payload.tool_choice = 'auto';
    }

    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resolved.apiKey}`,
      },
      body: JSON.stringify(payload),
      ...(timeoutSignal ? { signal: timeoutSignal } : {}),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(redactSecret(`OpenAI API error (${res.status}): ${body.slice(0, 300)}`, resolved.apiKey));
    }
    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: OpenAiToolCall[];
        };
      }>;
    };
    const msg = data.choices?.[0]?.message;
    const nativeToolCalls = Array.isArray(msg?.tool_calls)
      ? msg.tool_calls.filter(
          (tc) =>
            tc &&
            typeof tc.id === 'string' &&
            tc.function &&
            typeof tc.function.name === 'string'
        )
      : [];
    return {
      rawText: typeof msg?.content === 'string' ? msg.content : '',
      nativeToolCalls,
    };
  }

  if (resolved.provider === 'anthropic') {
    const url = `${resolved.baseUrl}/v1/messages`;
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': resolved.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: resolved.model,
        max_tokens: 4096,
        system: systemPrompt,
        messages: messages.map((m) => {
          if (m.role === 'user' && m.imageBase64) {
            return {
              role: 'user',
              content: [
                { type: 'text', text: m.content },
                {
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: m.imageMimeType ?? 'image/png',
                    data: stripDataUrlPrefix(m.imageBase64),
                  },
                },
              ],
            };
          }
          return {
            role: m.role === 'assistant' ? 'assistant' : 'user',
            content: m.content ?? '',
          };
        }),
      }),
      ...(timeoutSignal ? { signal: timeoutSignal } : {}),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(redactSecret(`Anthropic API error (${res.status}): ${body.slice(0, 300)}`, resolved.apiKey));
    }
    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const textBlock = data.content?.find((b) => b.type === 'text' && typeof b.text === 'string');
    return { rawText: textBlock?.text ?? '', nativeToolCalls: [] };
  }

  // Google Gemini generateContent (API key sent via x-goog-api-key header, never URL query param)
  const url = `${resolved.baseUrl}/v1beta/models/${encodeURIComponent(resolved.model)}:generateContent`;
  const res = await fetchFn(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': resolved.apiKey,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: messages.map((m) => {
        if (m.role === 'user' && m.imageBase64) {
          return {
            role: 'user',
            parts: [
              { text: m.content },
              {
                inlineData: {
                  mimeType: m.imageMimeType ?? 'image/png',
                  data: stripDataUrlPrefix(m.imageBase64),
                },
              },
            ],
          };
        }
        return {
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content ?? '' }],
        };
      }),
      generationConfig: { responseMimeType: 'application/json' },
    }),
    ...(timeoutSignal ? { signal: timeoutSignal } : {}),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(redactSecret(`Gemini API error (${res.status}): ${body.slice(0, 300)}`, resolved.apiKey));
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  return {
    rawText: data.candidates?.[0]?.content?.parts?.[0]?.text ?? '',
    nativeToolCalls: [],
  };
}

function buildStudioSystemPrompt(projectFiles: Array<{ path: string; content: string }>): string {
  const fileListing = projectFiles
    .map((f) => `--- FILE: ${f.path} ---\n${f.content}`)
    .join('\n\n');

  return [
    'You are OpenPeach Studio AI, an autonomous multi-step iOS / SwiftUI coding agent editing a live SwiftWasm project.',
    'Supported OpenPeachSDK APIs: SwiftUI (VStack, HStack, ZStack, Text, Button, Canvas, TimelineView(.animation), DragGesture, LinearGradient, Color, @State, @Binding, Shapes), SpriteKit, Foundation, CoreGraphics.',
    'You may either:',
    'A) Call a workspace tool by returning JSON: { "thought": "<brief reason>", "tool": "<list_files|read_file|search_code|write_file|delete_file|build_and_check|preview_inspect|preview_tap>", "args": { ... } } (or using native function tool_calls when available).',
    '   - list_files: {}',
    '   - read_file: { "path": "<relative/File.swift>" }',
    '   - search_code: { "query": "<substring>" }',
    '   - write_file: { "path": "<relative/File.swift>", "content": "<full file content>" }',
    '   - delete_file: { "path": "<relative/File.swift>" }',
    '   - build_and_check: {} (compiles the Swift project, reloads the live preview on success, and returns compiler diagnostics)',
    '   - preview_inspect: {} (captures a live visual screenshot image + visible UI texts, viewport, and frameNumber from the connected preview)',
    '   - preview_tap: { "x": 0.5, "y": 0.5 } (taps normalized 0..1 coordinates on the live preview and returns the updated screenshot image + texts)',
    'B) Return your final response JSON: { "reply": "<short explanation>", "edits": [{ "path": "<relative/File.swift>", "content": "<full updated Swift file content>" }] }.',
    'Rules:',
    '1. Always return valid JSON.',
    '2. Only edit relative .swift/.json paths inside the project. Never modify Package.swift or Package.resolved.',
    '3. Ensure code compiles cleanly with Swift 6 / SwiftWasm and OpenPeachSDK.',
    '4. Visual self-verification: after build_and_check succeeds on visual, layout, theme, or gameplay edits, call preview_inspect (and preview_tap to verify interactive controls when relevant) to inspect the rendered screenshot. Check for overlapping HUD/text, clipping, floating sprites, broken contrast, or blank canvas. If you spot a visual defect, fix it with write_file, rebuild with build_and_check, and re-verify before replying.',
    '',
    'Current project Swift files:',
    fileListing || '(empty project)',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// StudioSession
// ---------------------------------------------------------------------------

export class StudioSession {
  readonly projectDir: string;
  private readonly canonicalRoot: string;
  private readonly undoStack: UndoSnapshot[] = [];
  private readonly maxUndoDepth = 50;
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
      if (DENIED_WRITE_BASENAMES_LOWER.has(baseLower)) {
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

  /**
   * Lists relative `.swift` and `.json` file paths in `projectDir`,
   * skipping `.git`, `.build`, `.swiftpm`, `DerivedData`, `node_modules`, `.omo`,
   * hidden dotfiles/dirs, and any symlinks escaping `projectDir` or forming cycles.
   */
  listFiles(): string[] {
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
        const fullPath = path.join(dir, entry.name);
        const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

        let realPath: string;
        try {
          realPath = fs.realpathSync(fullPath);
        } catch {
          continue;
        }
        if (realPath !== this.canonicalRoot && !realPath.startsWith(rootPrefix)) {
          continue;
        }

        const stat = fs.statSync(realPath);
        if (stat.isDirectory()) {
          if (visitedDirs.has(realPath)) continue;
          visitedDirs.add(realPath);
          walk(fullPath, relPath);
        } else if (stat.isFile() && /\.(swift|json)$/i.test(entry.name)) {
          results.push(relPath);
        }
      }
    };

    walk(this.canonicalRoot, '');
    return results.sort();
  }

  readFile(relPath: string): string {
    const { absPath, relPath: cleanRel } = this.resolveConfinedPath(relPath, { mustExist: true });
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      throw new StudioPathError(`Path is not a file: ${cleanRel}`, 400);
    }
    return fs.readFileSync(absPath, 'utf8');
  }

  writeFile(
    relPath: string,
    content: string,
    options: { recordUndo?: boolean; label?: string } = {}
  ): { path: string; bytes: number } {
    const { absPath, relPath: cleanRel } = this.resolveConfinedPath(relPath, { mustExist: false, forWrite: true });
    const existed = fs.existsSync(absPath);
    if (existed) {
      const stat = fs.statSync(absPath);
      if (!stat.isFile()) {
        throw new StudioPathError(`Path is not a regular file: ${cleanRel}`, 400);
      }
    }
    const previousContent = existed ? fs.readFileSync(absPath, 'utf8') : null;

    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, 'utf8');

    if (options.recordUndo !== false) {
      this.pushSnapshot({
        label: options.label ?? `write:${cleanRel}`,
        timestampMs: Date.now(),
        files: [{ relPath: cleanRel, existed, previousContent }],
      });
    }

    return { path: cleanRel, bytes: Buffer.byteLength(content, 'utf8') };
  }

  deleteFile(
    relPath: string,
    options: { recordUndo?: boolean; label?: string } = {}
  ): { path: string; deleted: boolean } {
    const { absPath, relPath: cleanRel } = this.resolveConfinedPath(relPath, { mustExist: false, forWrite: true });
    const existed = fs.existsSync(absPath);
    if (!existed) {
      return { path: cleanRel, deleted: false };
    }
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      throw new StudioPathError(`Path is not a regular file: ${cleanRel}`, 400);
    }
    const previousContent = fs.readFileSync(absPath, 'utf8');
    fs.rmSync(absPath, { force: true });

    if (options.recordUndo !== false) {
      this.pushSnapshot({
        label: options.label ?? `delete:${cleanRel}`,
        timestampMs: Date.now(),
        files: [{ relPath: cleanRel, existed: true, previousContent }],
      });
    }

    return { path: cleanRel, deleted: true };
  }

  searchCode(query: string, maxMatches = MAX_AGENT_SEARCH_MATCHES): string[] {
    const needle = (query ?? '').trim().toLowerCase();
    if (!needle) return [];
    const limit = Math.max(1, Math.min(maxMatches, MAX_AGENT_SEARCH_MATCHES));
    const matches: string[] = [];
    const swiftFiles = this.listFiles().filter((f) => f.endsWith('.swift'));
    for (const relPath of swiftFiles) {
      const content = this.readFile(relPath);
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (line.toLowerCase().includes(needle)) {
          matches.push(`${relPath}:${i + 1}: ${line.trim()}`);
          if (matches.length >= limit) {
            return matches;
          }
        }
      }
    }
    return matches;
  }

  pushSnapshot(snapshot: UndoSnapshot): void {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > this.maxUndoDepth) {
      this.undoStack.shift();
    }
  }

  /**
   * Applies a set of edits atomically (validating all paths before writing),
   * optionally deleting specified relative paths, and pushes a single undo snapshot.
   */
  applyAtomicEdits(
    edits: StudioEdit[],
    label: string,
    options: { deletePaths?: string[]; recordUndo?: boolean } = {}
  ): { editedPaths: string[]; snapshot: UndoSnapshot } {
    const resolvedEdits = edits.map((e) => ({
      ...this.resolveConfinedPath(e.path, { mustExist: false, forWrite: true }),
      content: e.content,
    }));
    const resolvedDeletes = (options.deletePaths ?? []).map((p) =>
      this.resolveConfinedPath(p, { mustExist: false, forWrite: true })
    );

    const snapshotMap = new Map<string, FileSnapshotEntry>();
    const capture = (absPath: string, relPath: string) => {
      if (snapshotMap.has(relPath)) return;
      const existed = fs.existsSync(absPath);
      if (existed) {
        const stat = fs.statSync(absPath);
        if (!stat.isFile()) {
          throw new StudioPathError(`Path is not a regular file: ${relPath}`, 400);
        }
      }
      snapshotMap.set(relPath, {
        relPath,
        existed,
        previousContent: existed ? fs.readFileSync(absPath, 'utf8') : null,
      });
    };

    for (const del of resolvedDeletes) capture(del.absPath, del.relPath);
    for (const ed of resolvedEdits) capture(ed.absPath, ed.relPath);

    const snapshot: UndoSnapshot = {
      label,
      timestampMs: Date.now(),
      files: Array.from(snapshotMap.values()),
    };

    const editedPaths: string[] = [];
    const editSet = new Set(resolvedEdits.map((e) => e.relPath));
    try {
      for (const del of resolvedDeletes) {
        if (!editSet.has(del.relPath) && fs.existsSync(del.absPath)) {
          fs.rmSync(del.absPath, { force: true });
        }
      }

      for (const ed of resolvedEdits) {
        fs.mkdirSync(path.dirname(ed.absPath), { recursive: true });
        fs.writeFileSync(ed.absPath, ed.content, 'utf8');
        if (!editedPaths.includes(ed.relPath)) editedPaths.push(ed.relPath);
      }
    } catch (err) {
      try {
        this.rollbackSnapshot(snapshot);
      } catch {
        // Best-effort rollback on partial write/delete failure
      }
      throw err;
    }

    if (options.recordUndo !== false) {
      this.pushSnapshot(snapshot);
    }

    return { editedPaths, snapshot };
  }

  /** Lines added and removed in each file since `snapshot` was taken. */
  editStats(snapshot: UndoSnapshot): StudioEditStat[] {
    return snapshot.files.map((entry) => {
      const { absPath } = this.resolveConfinedPath(entry.relPath, { mustExist: false });
      const current = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '';
      return { path: entry.relPath, ...countLineChanges(entry.previousContent ?? '', current) };
    });
  }

  rollbackSnapshot(snapshot: UndoSnapshot): string[] {
    const restoredPaths: string[] = [];
    for (const entry of snapshot.files) {
      const { absPath, relPath } = this.resolveConfinedPath(entry.relPath, { mustExist: false, forWrite: true });
      if (entry.existed && entry.previousContent !== null) {
        fs.mkdirSync(path.dirname(absPath), { recursive: true });
        fs.writeFileSync(absPath, entry.previousContent, 'utf8');
      } else {
        fs.rmSync(absPath, { force: true });
      }
      restoredPaths.push(relPath);
    }
    return restoredPaths;
  }

  undo(): { ok: boolean; label?: string; restoredPaths: string[]; undoDepth: number } {
    const snapshot = this.undoStack.pop();
    if (!snapshot) {
      return { ok: false, restoredPaths: [], undoDepth: 0 };
    }
    const restoredPaths = this.rollbackSnapshot(snapshot);
    return {
      ok: true,
      label: snapshot.label,
      restoredPaths,
      undoDepth: this.undoStack.length,
    };
  }

  /**
   * Applies a built-in zero-API-key Quick-Mod recipe deterministically.
   */
  applyQuickMod(
    modId: string,
    options: { recordUndo?: boolean } = {}
  ): {
    modId: string;
    label: string;
    editedPaths: string[];
    snapshot: UndoSnapshot;
  } {
    const mod = STUDIO_QUICK_MODS.find((m) => m.id === modId);
    if (!mod) {
      throw new StudioPathError(`Unknown quick-mod recipe: ${modId}`, 400);
    }

    const swiftFiles = this.listFiles().filter((f) => f.endsWith('.swift'));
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

    const { editedPaths, snapshot } = this.applyAtomicEdits(edits, `quick-mod:${modId}`, {
      recordUndo: options.recordUndo,
    });
    return { modId, label: mod.label, editedPaths, snapshot };
  }

  /**
   * Scaffolds a new playable SwiftUI/OpenPeachSDK game template into `projectDir`,
   * snapshotting all previous Swift files so 1-tap Undo restores the prior project.
   */
  scaffoldGameTemplate(
    templateId: string,
    options: { recordUndo?: boolean } = {}
  ): {
    templateId: string;
    name: string;
    files: string[];
    snapshot: UndoSnapshot;
  } {
    const template = STUDIO_TEMPLATES.find((t) => t.id === templateId);
    if (!template) {
      throw new StudioPathError(
        `Unknown game template "${templateId}". Available: ${STUDIO_TEMPLATES.map((t) => t.id).join(', ')}`,
        400
      );
    }

    const existingSwiftFiles = this.listFiles().filter((f) => f.endsWith('.swift'));
    const edits: StudioEdit[] = Object.entries(template.files).map(([relPath, content]) => ({
      path: relPath,
      content,
    }));

    const { editedPaths, snapshot } = this.applyAtomicEdits(edits, `template:${templateId}`, {
      deletePaths: existingSwiftFiles,
      recordUndo: options.recordUndo,
    });

    return {
      templateId: template.id,
      name: template.name,
      files: editedPaths,
      snapshot,
    };
  }

  /**
   * Autonomous multi-step AI Coding Agent with multi-provider support (OpenAI native
   * `tools`/`tool_calls` + cross-provider structured JSON tool protocol), atomic edits,
   * compile-error auto-repair loop (up to `maxRepairAttempts`, default 2),
   * and automatic rollback if all repair retries fail or an unhandled error occurs.
   */
  async chat(options: StudioChatOptions): Promise<StudioChatResult> {
    const message = (options.message ?? '').trim();
    if (!message) {
      throw new StudioPathError('Chat message cannot be empty', 400);
    }

    const resolved = resolveLlmProvider(options.providerConfig, options.env);
    if (!resolved) {
      const noKeyResult: StudioChatResult = {
        ok: true,
        mode: 'no-api-key',
        reply:
          'No AI API key is configured yet. Set OPENAI_API_KEY, ANTHROPIC_API_KEY, or GEMINI_API_KEY (or enter a key in Studio Settings), or try one of the built-in Quick-Mods right now!',
        edits: [],
        repaired: false,
        repairAttempts: 0,
        suggestedMods: STUDIO_QUICK_MODS,
        agentSteps: [],
      };
      options.onEvent?.({
        type: 'control',
        owner: 'ai',
        label: 'AI has control',
        action: 'Analyzing project...',
      });
      options.onEvent?.({
        type: 'control',
        owner: 'user',
        label: 'You have control',
      });
      options.onEvent?.({
        type: 'done',
        result: noKeyResult,
      });
      return noKeyResult;
    }

    const fetchFn = options.fetchFn ?? globalThis.fetch;
    const maxRepairAttempts = options.maxRepairAttempts ?? 2;
    const maxAgentSteps = Math.max(1, options.maxAgentSteps ?? 6);
    const agentSteps: StudioAgentStep[] = [];

    // Gather bounded Swift project context (up to 12 files / 48 KB).
    const readProjectContext = (): Array<{ path: string; content: string }> => {
      const files = this.listFiles().filter((f) => f.endsWith('.swift')).slice(0, 12);
      const out: Array<{ path: string; content: string }> = [];
      let totalBytes = 0;
      for (const f of files) {
        const content = this.readFile(f);
        if (totalBytes + content.length > 48_000) break;
        totalBytes += content.length;
        out.push({ path: f, content });
      }
      return out;
    };

    const sanitizedHistory: StudioChatMessage[] = [];
    if (Array.isArray(options.history)) {
      for (const item of options.history) {
        if (
          item &&
          typeof item === 'object' &&
          (item.role === 'user' || item.role === 'assistant') &&
          typeof item.content === 'string'
        ) {
          sanitizedHistory.push({
            role: item.role,
            content: item.content.slice(0, MAX_HISTORY_CONTENT_CHARS),
          });
        }
      }
    }

    const conversation: AgentConversationMessage[] = [
      ...sanitizedHistory.slice(-10),
      { role: 'user', content: message },
    ];

    // Track pre-edit state across the entire multi-step turn + any repair attempts as ONE unified undo snapshot.
    const unifiedSnapshotMap = new Map<string, FileSnapshotEntry>();
    const allEditedPaths = new Set<string>();
    let dirtySinceLastBuild = false;
    let sawBuildFailureInLoop = false;
    let repairedInLoop = false;

    const captureOriginalForTurn = (rawRelPath: string): { absPath: string; relPath: string } => {
      const resolvedPath = this.resolveConfinedPath(rawRelPath, { mustExist: false, forWrite: true });
      if (!unifiedSnapshotMap.has(resolvedPath.relPath)) {
        const existed = fs.existsSync(resolvedPath.absPath);
        if (existed) {
          const stat = fs.statSync(resolvedPath.absPath);
          if (!stat.isFile()) {
            throw new StudioPathError(`Path is not a regular file: ${resolvedPath.relPath}`, 400);
          }
        }
        unifiedSnapshotMap.set(resolvedPath.relPath, {
          relPath: resolvedPath.relPath,
          existed,
          previousContent: existed ? fs.readFileSync(resolvedPath.absPath, 'utf8') : null,
        });
      }
      return resolvedPath;
    };

    const applyBatchIntoTurn = (batch: StudioEdit[]) => {
      const { editedPaths, snapshot } = this.applyAtomicEdits(batch, `chat:${message.slice(0, 40)}`, {
        recordUndo: false,
      });
      for (const entry of snapshot.files) {
        if (!unifiedSnapshotMap.has(entry.relPath)) {
          unifiedSnapshotMap.set(entry.relPath, entry);
        }
      }
      for (const p of editedPaths) allEditedPaths.add(p);
      if (editedPaths.length > 0) {
        dirtySinceLastBuild = true;
      }
    };

    const makeTurnSnapshot = (): UndoSnapshot => ({
      label: `chat:${message.slice(0, 40)}`,
      timestampMs: Date.now(),
      files: Array.from(unifiedSnapshotMap.values()),
    });

    const formatRunningToolSummary = (call: ParsedAgentToolCall): string => {
      if (call.tool === 'list_files') return 'Listing project files...';
      if (call.tool === 'read_file') {
        const p = typeof call.args.path === 'string' ? call.args.path : '';
        return p ? `Reading ${p}...` : 'Reading file...';
      }
      if (call.tool === 'search_code') {
        const q = typeof call.args.query === 'string' ? call.args.query.slice(0, 40) : '';
        return q ? `Searching for "${q}"...` : 'Searching code...';
      }
      if (call.tool === 'write_file') {
        const p = typeof call.args.path === 'string' ? call.args.path : '';
        return p ? `Writing ${p}...` : 'Writing file...';
      }
      if (call.tool === 'delete_file') {
        const p = typeof call.args.path === 'string' ? call.args.path : '';
        return p ? `Deleting ${p}...` : 'Deleting file...';
      }
      if (call.tool === 'build_and_check') return 'Building SwiftWasm project...';
      if (call.tool === 'preview_inspect') return 'Inspecting live preview...';
      if (call.tool === 'preview_tap') {
        const x = typeof call.args.x === 'number' ? call.args.x.toFixed(2) : '?';
        const y = typeof call.args.y === 'number' ? call.args.y.toFixed(2) : '?';
        return `Tapping live preview at (${x}, ${y})...`;
      }
      return `Running ${call.tool}...`;
    };

    const executeAgentTool = async (
      call: ParsedAgentToolCall
    ): Promise<{
      result: Record<string, unknown>;
      ok: boolean;
      summary: string;
      imageBase64?: string;
      imageMimeType?: 'image/png' | 'image/jpeg';
    }> => {
      const startedAt = Date.now();
      const stepNumber = agentSteps.length + 1;
      let ok = true;
      let summary = '';
      let result: Record<string, unknown>;
      let imageBase64: string | undefined;
      let imageMimeType: 'image/png' | 'image/jpeg' | undefined;

      options.onEvent?.({
        type: 'step',
        step: stepNumber,
        tool: call.tool,
        summary: formatRunningToolSummary(call),
        ok: true,
        status: 'running',
      });

      try {
        if (call.tool === 'list_files') {
          const files = this.listFiles();
          summary = `Listed ${files.length} files`;
          result = { ok: true, files };
        } else if (call.tool === 'read_file') {
          const reqPath = typeof call.args.path === 'string' ? call.args.path : '';
          const { relPath } = this.resolveConfinedPath(reqPath, { mustExist: true });
          const fullContent = this.readFile(relPath);
          const buf = Buffer.from(fullContent, 'utf8');
          const truncated = buf.byteLength > MAX_AGENT_READ_BYTES;
          const content = truncated ? buf.subarray(0, MAX_AGENT_READ_BYTES).toString('utf8') : fullContent;
          summary = `Read ${relPath}${truncated ? ' (truncated to 24KB)' : ''}`;
          result = { ok: true, path: relPath, content, truncated };
        } else if (call.tool === 'search_code') {
          const query = typeof call.args.query === 'string' ? call.args.query : '';
          const matches = this.searchCode(query, MAX_AGENT_SEARCH_MATCHES);
          summary = `Found ${matches.length} matches for "${query.slice(0, 40)}"`;
          result = { ok: true, query, matches, count: matches.length };
        } else if (call.tool === 'write_file') {
          const reqPath = typeof call.args.path === 'string' ? call.args.path : '';
          if (typeof call.args.content !== 'string') {
            throw new StudioPathError('write_file requires string "content"', 400);
          }
          captureOriginalForTurn(reqPath);
          const written = this.writeFile(reqPath, call.args.content, { recordUndo: false });
          allEditedPaths.add(written.path);
          dirtySinceLastBuild = true;
          summary = `Wrote ${written.path} (${written.bytes} bytes)`;
          result = { ok: true, path: written.path, bytes: written.bytes };
        } else if (call.tool === 'delete_file') {
          const reqPath = typeof call.args.path === 'string' ? call.args.path : '';
          captureOriginalForTurn(reqPath);
          const deleted = this.deleteFile(reqPath, { recordUndo: false });
          if (deleted.deleted) {
            allEditedPaths.add(deleted.path);
            dirtySinceLastBuild = true;
          }
          summary = deleted.deleted ? `Deleted ${deleted.path}` : `File not found: ${deleted.path}`;
          result = { ok: true, path: deleted.path, deleted: deleted.deleted };
        } else if (call.tool === 'build_and_check') {
          if (!options.rebuild) {
            dirtySinceLastBuild = false;
            summary = 'Build check skipped (no rebuild hook)';
            result = { ok: true, skipped: true };
          } else {
            try {
              await options.rebuild();
              dirtySinceLastBuild = false;
              if (sawBuildFailureInLoop) {
                repairedInLoop = true;
              }
              let previewReloaded = false;
              if (allEditedPaths.size > 0 && options.onReloadBroadcast) {
                const editedList = Array.from(allEditedPaths);
                options.onReloadBroadcast(editedList[editedList.length - 1] ?? 'App.swift');
                previewReloaded = true;
                const settleMs =
                  typeof options.previewReloadSettleMs === 'number'
                    ? Math.max(0, options.previewReloadSettleMs)
                    : options.previewBridge
                      ? 350
                      : 0;
                if (settleMs > 0) {
                  await new Promise((r) => setTimeout(r, settleMs));
                }
              }
              summary = previewReloaded ? 'Build succeeded (preview reloaded)' : 'Build succeeded';
              result = { ok: true, previewReloaded };
            } catch (buildErr) {
              const errMsg = buildErr instanceof Error ? buildErr.message : String(buildErr);
              ok = false;
              dirtySinceLastBuild = true;
              sawBuildFailureInLoop = true;
              summary = `Build failed: ${errMsg.slice(0, 120)}`;
              result = { ok: false, error: errMsg };
            }
          }
        } else if (call.tool === 'preview_inspect') {
          if (!options.previewBridge || !options.broadcastFn) {
            ok = false;
            summary = 'Preview inspect unavailable (no live preview bridge connected)';
            result = { ok: false, error: summary };
          } else {
            const requestId = options.previewBridge.createRequestId();
            options.onEvent?.({
              type: 'preview_action',
              requestId,
              action: 'snapshot',
              summary: 'Capturing live preview snapshot',
            });
            const snap = await options.previewBridge.requestPreviewAction(
              { action: 'snapshot', requestId },
              options.broadcastFn
            );
            if (!snap.ok) {
              ok = false;
              summary = snap.canceledByUser
                ? 'Preview inspect canceled: user took over control'
                : (snap.note ?? 'Preview inspect failed');
              result = {
                ok: false,
                canceledByUser: Boolean(snap.canceledByUser),
                timedOut: Boolean(snap.timedOut),
                note: snap.note ?? summary,
              };
            } else {
              const texts = Array.isArray(snap.texts) ? snap.texts : [];
              const hasScreenshot = typeof snap.pngBase64 === 'string' && snap.pngBase64.length > 0;
              if (hasScreenshot) {
                imageBase64 = snap.pngBase64;
                imageMimeType = snap.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
              }
              const dimLabel = snap.imageDimensions
                ? `${snap.imageDimensions.width}x${snap.imageDimensions.height}`
                : snap.viewport
                  ? `${snap.viewport.width}x${snap.viewport.height}`
                  : '';
              summary = `Inspected preview (frame ${snap.frameNumber ?? '?'}, ${texts.length} texts${hasScreenshot ? `, ${dimLabel || 'vision'} screenshot` : ''})`;
              result = {
                ok: true,
                action: 'snapshot',
                frameNumber: snap.frameNumber ?? null,
                viewport: snap.viewport ?? null,
                imageDimensions: snap.imageDimensions ?? null,
                mimeType: hasScreenshot ? imageMimeType : null,
                texts,
                hasScreenshot,
                observation: `Frame ${snap.frameNumber ?? '?'} visible texts: ${texts.slice(0, 20).join(' | ') || '(none)'}`,
              };
            }
          }
        } else if (call.tool === 'preview_tap') {
          if (!options.previewBridge || !options.broadcastFn) {
            ok = false;
            summary = 'Preview tap unavailable (no live preview bridge connected)';
            result = { ok: false, error: summary };
          } else {
            const rawX = call.args.x;
            const rawY = call.args.y;
            if (typeof rawX !== 'number' || typeof rawY !== 'number' || !Number.isFinite(rawX) || !Number.isFinite(rawY)) {
              throw new StudioPathError('preview_tap requires finite numeric "x" and "y" in 0..1', 400);
            }
            const x = Math.min(1, Math.max(0, rawX));
            const y = Math.min(1, Math.max(0, rawY));
            const requestId = options.previewBridge.createRequestId();
            options.onEvent?.({
              type: 'preview_action',
              requestId,
              action: 'tap',
              x,
              y,
              summary: `Tapping live preview at (${x.toFixed(2)}, ${y.toFixed(2)})`,
            });
            const snap = await options.previewBridge.requestPreviewAction(
              { action: 'tap', x, y, requestId },
              options.broadcastFn
            );
            if (!snap.ok) {
              ok = false;
              summary = snap.canceledByUser
                ? 'Preview tap canceled: user took over control'
                : (snap.note ?? 'Preview tap failed');
              result = {
                ok: false,
                canceledByUser: Boolean(snap.canceledByUser),
                timedOut: Boolean(snap.timedOut),
                note: snap.note ?? summary,
              };
            } else {
              const texts = Array.isArray(snap.texts) ? snap.texts : [];
              const hasScreenshot = typeof snap.pngBase64 === 'string' && snap.pngBase64.length > 0;
              if (hasScreenshot) {
                imageBase64 = snap.pngBase64;
                imageMimeType = snap.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
              }
              summary = `Tapped (${x.toFixed(2)}, ${y.toFixed(2)}) -> frame ${snap.frameNumber ?? '?'}, ${texts.length} texts${hasScreenshot ? ', vision screenshot' : ''}`;
              result = {
                ok: true,
                action: 'tap',
                x,
                y,
                frameNumber: snap.frameNumber ?? null,
                viewport: snap.viewport ?? null,
                imageDimensions: snap.imageDimensions ?? null,
                mimeType: hasScreenshot ? imageMimeType : null,
                texts,
                hasScreenshot,
                observation: `After tap (${x.toFixed(2)}, ${y.toFixed(2)}), frame ${snap.frameNumber ?? '?'} visible texts: ${texts.slice(0, 20).join(' | ') || '(none)'}`,
              };
            }
          }
        } else {
          ok = false;
          summary = `Unknown tool: ${String(call.tool)}`;
          result = { ok: false, error: summary };
        }
      } catch (err) {
        ok = false;
        const errMsg = err instanceof Error ? err.message : String(err);
        summary = `${call.tool} error: ${errMsg.slice(0, 120)}`;
        result = { ok: false, error: errMsg };
      }

      const durationMs = Math.max(0, Date.now() - startedAt);
      agentSteps.push({
        step: stepNumber,
        tool: call.tool,
        summary,
        ok,
        durationMs,
      });

      options.onEvent?.({
        type: 'step',
        step: stepNumber,
        tool: call.tool,
        summary,
        ok,
        status: 'done',
        durationMs,
      });

      return { result, ok, summary, imageBase64, imageMimeType };
    };

    let finalResult: StudioChatResult | null = null;
    let caughtError: unknown = null;
    let hasError = false;

    options.previewBridge?.setControlOwner('ai');
    options.broadcastFn?.({ type: 'studio_control', owner: 'ai' });
    options.onEvent?.({
      type: 'control',
      owner: 'ai',
      label: 'AI has control',
      action: 'Analyzing project...',
    });

    try {
      let parsed: ParsedLlmResponse = { reply: 'Updated your Swift project.', edits: [] };
      let lastRaw = '';
      let toolStepsUsed = 0;

      // Multi-step autonomous agent loop (up to `maxAgentSteps` tool calls, plus final synthesis turn).
      for (let turn = 0; turn <= maxAgentSteps; turn++) {
        const allowTools = toolStepsUsed < maxAgentSteps;
        const systemPrompt = buildStudioSystemPrompt(readProjectContext());
        const llmRes = await callLlmProvider(resolved, systemPrompt, conversation, fetchFn, {
          enableTools: allowTools,
        });
        lastRaw = llmRes.rawText;

        const pendingToolCalls: ParsedAgentToolCall[] = [];
        if (allowTools && llmRes.nativeToolCalls.length > 0) {
          for (const tc of llmRes.nativeToolCalls) {
            if (!STUDIO_AGENT_TOOL_NAMES.has(tc.function.name)) continue;
            let parsedArgs: Record<string, unknown> = {};
            try {
              const rawParsed = JSON.parse(tc.function.arguments || '{}');
              if (rawParsed && typeof rawParsed === 'object' && !Array.isArray(rawParsed)) {
                parsedArgs = rawParsed as Record<string, unknown>;
              }
            } catch {
              parsedArgs = {};
            }
            pendingToolCalls.push({
              id: tc.id,
              tool: tc.function.name as StudioAgentToolName,
              args: parsedArgs,
              native: true,
            });
          }
        } else if (allowTools) {
          const jsonTool = parseAgentJsonToolCall(llmRes.rawText, toolStepsUsed + 1);
          if (jsonTool) {
            pendingToolCalls.push(jsonTool);
          }
        }

        if (pendingToolCalls.length > 0) {
          if (pendingToolCalls[0]!.native) {
            conversation.push({
              role: 'assistant',
              content: llmRes.rawText || null,
              tool_calls: llmRes.nativeToolCalls,
            });
          } else {
            conversation.push({
              role: 'assistant',
              content: llmRes.rawText,
            });
          }

          let lastNativeImage: {
            tool: string;
            imageBase64: string;
            imageMimeType?: 'image/png' | 'image/jpeg';
          } | null = null;
          for (const tc of pendingToolCalls) {
            toolStepsUsed += 1;
            const { result, imageBase64, imageMimeType } = await executeAgentTool(tc);
            if (tc.native) {
              conversation.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: tc.tool,
                content: JSON.stringify(result),
              });
              if (imageBase64) {
                lastNativeImage = { tool: tc.tool, imageBase64, imageMimeType };
              }
            } else {
              conversation.push({
                role: 'user',
                content: `Tool result (${tc.tool}):\n${JSON.stringify(result)}`,
                ...(imageBase64 ? { imageBase64, imageMimeType } : {}),
              });
            }
            if (toolStepsUsed >= maxAgentSteps) {
              break;
            }
          }

          if (lastNativeImage) {
            conversation.push({
              role: 'user',
              content: `Live preview screenshot captured by ${lastNativeImage.tool}. Inspect it visually for layout, contrast, clipping, sprite alignment, or gameplay bugs before deciding whether to edit or finish.`,
              imageBase64: lastNativeImage.imageBase64,
              imageMimeType: lastNativeImage.imageMimeType,
            });
          }

          if (toolStepsUsed >= maxAgentSteps && !pendingToolCalls[0]!.native) {
            conversation.push({
              role: 'user',
              content:
                'You have reached the tool step limit. Return your final JSON response now: { "reply": "<short explanation>", "edits": [] }.',
            });
          }
          continue;
        }

        parsed = parseLlmJsonResponse(llmRes.rawText);
        break;
      }

      if (parsed.edits.length > 0) {
        applyBatchIntoTurn(parsed.edits);
      }

      if (allEditedPaths.size === 0) {
        finalResult = {
          ok: true,
          mode: 'chat',
          provider: resolved.provider,
          reply: parsed.reply,
          edits: [],
          repaired: false,
          repairAttempts: 0,
          agentSteps,
        };
      } else if (!options.rebuild || !dirtySinceLastBuild) {
        this.pushSnapshot(makeTurnSnapshot());
        finalResult = {
          ok: true,
          mode: 'chat',
          provider: resolved.provider,
          reply: parsed.reply,
          edits: Array.from(allEditedPaths),
          editStats: this.editStats(makeTurnSnapshot()),
          repaired: repairedInLoop,
          repairAttempts: 0,
          agentSteps,
        };
      } else {
        let attempt = 0;
        let lastError = '';

        while (true) {
          try {
            await options.rebuild();
            this.pushSnapshot(makeTurnSnapshot());
            finalResult = {
              ok: true,
              mode: 'chat',
              provider: resolved.provider,
              reply: parsed.reply,
              edits: Array.from(allEditedPaths),
              editStats: this.editStats(makeTurnSnapshot()),
              repaired: attempt > 0 || repairedInLoop,
              repairAttempts: attempt,
              agentSteps,
            };
            break;
          } catch (err) {
            lastError = err instanceof Error ? err.message : String(err);
            if (attempt >= maxRepairAttempts) {
              this.rollbackSnapshot(makeTurnSnapshot());
              finalResult = {
                ok: false,
                mode: 'compile-error',
                provider: resolved.provider,
                reply: `Compile failed after ${attempt} auto-repair ${attempt === 1 ? 'attempt' : 'attempts'}. Rolled back to your last working version.`,
                edits: [],
                repaired: false,
                repairAttempts: attempt,
                rolledBack: true,
                error: lastError,
                agentSteps,
              };
              break;
            }

            attempt += 1;
            conversation.push({ role: 'assistant', content: lastRaw });
            conversation.push({
              role: 'user',
              content: [
                `The SwiftWasm compiler reported an error after your edit (repair attempt ${attempt}/${maxRepairAttempts}):`,
                lastError,
                '',
                'Please fix the Swift compile error and return the corrected JSON { "reply": "...", "edits": [...] }.',
              ].join('\n'),
            });

            const repairSystemPrompt = buildStudioSystemPrompt(readProjectContext());
            const repairRes = await callLlmProvider(resolved, repairSystemPrompt, conversation, fetchFn, {
              enableTools: false,
            });
            lastRaw = repairRes.rawText;
            parsed = parseLlmJsonResponse(lastRaw);
            if (parsed.edits.length > 0) {
              applyBatchIntoTurn(parsed.edits);
            }
          }
        }
      }
    } catch (err) {
      hasError = true;
      caughtError = err;
      if (unifiedSnapshotMap.size > 0) {
        this.rollbackSnapshot(makeTurnSnapshot());
      }
    } finally {
      options.previewBridge?.setControlOwner('user');
      options.broadcastFn?.({ type: 'studio_control', owner: 'user' });
      options.onEvent?.({
        type: 'control',
        owner: 'user',
        label: 'You have control',
      });
    }

    if (hasError) {
      options.onEvent?.({
        type: 'error',
        error: caughtError instanceof Error ? caughtError.message : String(caughtError),
      });
      throw caughtError;
    }

    options.onEvent?.({
      type: 'done',
      result: finalResult!,
    });
    return finalResult!;
  }
}

// ---------------------------------------------------------------------------
// REST API Handler (`/api/studio/*`)
// ---------------------------------------------------------------------------

export interface StudioApiHooks {
  lanUrl?: string | null;
  getLanUrl?: () => string | null;
  port?: number;
  getPort?: () => number;
  appName?: string;
  device?: string;
  rebuild?: (changedFile?: string) => Promise<void>;
  onReloadBroadcast?: (changedFile?: string) => void;
  previewBridge?: StudioPreviewBridge;
  broadcastStudioEvent?: (payload: Record<string, unknown>) => void;
  tunnelManager?: StudioTunnelManager;
  fetchFn?: typeof fetch;
  env?: Record<string, string | undefined>;
}

function errorResponse(err: unknown, fallbackStatus = 500): Response {
  if (err instanceof StudioPathError) {
    return Response.json({ ok: false, error: err.message }, { status: err.statusCode });
  }
  return Response.json(
    { ok: false, error: err instanceof Error ? err.message : String(err) },
    { status: fallbackStatus }
  );
}

async function readBoundedJson<T>(req: Request, maxBytes: number): Promise<T> {
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLen = Number(contentLengthHeader);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      throw new StudioPathError(`Payload too large (limit ${maxBytes} bytes)`, 413);
    }
  }

  let rawText: string;
  if (req.body && typeof req.body.getReader === 'function') {
    const reader = req.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            try {
              await reader.cancel();
            } catch {
              // Ignore cancel errors
            }
            throw new StudioPathError(`Payload too large (limit ${maxBytes} bytes)`, 413);
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    rawText = new TextDecoder().decode(merged);
  } else {
    const buf = new Uint8Array(await req.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new StudioPathError(`Payload too large (limit ${maxBytes} bytes)`, 413);
    }
    rawText = new TextDecoder().decode(buf);
  }

  try {
    return JSON.parse(rawText) as T;
  } catch {
    throw new StudioPathError('Invalid JSON body', 400);
  }
}

export function checkSameOriginForMutation(req: Request, url: URL): Response | null {
  const secFetchSite = req.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return Response.json(
      { ok: false, error: 'Cross-site mutating requests are not allowed' },
      { status: 403 }
    );
  }
  const origin = req.headers.get('origin')?.trim();
  if (origin) {
    let originHost: string;
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      return Response.json({ ok: false, error: 'Invalid Origin header' }, { status: 403 });
    }
    const expectedHost = (req.headers.get('host')?.trim() || url.host).toLowerCase();
    if (originHost !== expectedHost) {
      return Response.json(
        { ok: false, error: 'Origin mismatch: cross-origin mutating requests are not allowed' },
        { status: 403 }
      );
    }
  }
  return null;
}

export async function handleStudioApiRequest(
  req: Request,
  pathname: string,
  session: StudioSession,
  hooks: StudioApiHooks = {}
): Promise<Response | null> {
  if (!pathname.startsWith('/api/studio/')) {
    return null;
  }

  const url = new URL(req.url, 'http://localhost');

  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    const csrfError = checkSameOriginForMutation(req, url);
    if (csrfError) return csrfError;
  }

  if (pathname === '/api/studio/status' && req.method === 'GET') {
    const resolvedLanUrl = hooks.getLanUrl ? hooks.getLanUrl() : (hooks.lanUrl ?? null);
    const tunnelStatus: TunnelStatus = hooks.tunnelManager
      ? hooks.tunnelManager.getStatus()
      : {
          ok: true,
          active: false,
          provider: null,
          publicUrl: null,
          availableProviders: [],
        };
    return Response.json({
      ok: true,
      studioMode: true,
      projectDir: session.projectDir,
      appName: hooks.appName ?? path.basename(session.projectDir),
      device: hooks.device ?? 'iphone-17-pro',
      lanUrl: resolvedLanUrl,
      tunnel: tunnelStatus,
      controlOwner: hooks.previewBridge?.controlOwner ?? 'user',
      files: session.listFiles(),
      canUndo: session.canUndo,
      undoDepth: session.undoDepth,
      quickMods: STUDIO_QUICK_MODS,
      templates: STUDIO_TEMPLATES.map(({ id, name, tagline }) => ({ id, name, tagline })),
      llmConfigured: resolveLlmProvider(undefined, hooks.env) !== null,
    });
  }

  if (pathname === '/api/studio/qr.svg' && req.method === 'GET') {
    const resolvedLanUrl = hooks.getLanUrl ? hooks.getLanUrl() : (hooks.lanUrl ?? null);
    const tunnelStatus = hooks.tunnelManager?.getStatus();
    const activeTunnelUrl = tunnelStatus?.active && tunnelStatus.publicUrl ? tunnelStatus.publicUrl : null;
    const targetParam = url.searchParams.get('target')?.trim().toLowerCase();

    let defaultTarget: string | null;
    if (targetParam === 'tunnel') {
      if (!activeTunnelUrl) {
        return Response.json({ ok: false, error: 'Tunnel is not active' }, { status: 400 });
      }
      defaultTarget = activeTunnelUrl;
    } else if (targetParam === 'lan') {
      defaultTarget = resolvedLanUrl ?? url.origin;
    } else {
      defaultTarget = activeTunnelUrl ?? resolvedLanUrl ?? url.origin;
    }

    const requestedText = url.searchParams.get('text');
    let targetText = defaultTarget;
    if (requestedText !== null) {
      const allowed = new Set<string>([url.origin]);
      if (resolvedLanUrl) allowed.add(resolvedLanUrl);
      if (activeTunnelUrl) allowed.add(activeTunnelUrl);
      if (!allowed.has(requestedText)) {
        return Response.json(
          { ok: false, error: 'QR text parameter must match the active tunnel URL, LAN URL, or server origin' },
          { status: 400 }
        );
      }
      targetText = requestedText;
    }
    if (!targetText) {
      return Response.json({ ok: false, error: 'No URL available for QR code' }, { status: 400 });
    }
    const svg = renderQrSvg(targetText);
    if (!svg) {
      return Response.json({ ok: false, error: 'URL exceeds QR code capacity' }, { status: 400 });
    }
    return new Response(svg, {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  if (pathname === '/api/studio/tunnel/status' && req.method === 'GET') {
    const status: TunnelStatus = hooks.tunnelManager
      ? hooks.tunnelManager.getStatus()
      : {
          ok: true,
          active: false,
          provider: null,
          publicUrl: null,
          availableProviders: [],
        };
    return Response.json(status);
  }

  if (pathname === '/api/studio/tunnel/start' && req.method === 'POST') {
    if (!hooks.tunnelManager) {
      return Response.json(
        {
          ok: false,
          active: false,
          provider: null,
          publicUrl: null,
          availableProviders: [],
          error: 'Tunnel manager is not configured',
        },
        { status: 503 }
      );
    }
    let body: { provider?: string } = {};
    const contentLen = req.headers.get('content-length');
    if (contentLen !== '0') {
      try {
        const raw = await req.text();
        if (raw.trim().length > 0) {
          if (Buffer.byteLength(raw, 'utf8') > MAX_SMALL_POST_BYTES) {
            return Response.json({ ok: false, error: `Payload too large (limit ${MAX_SMALL_POST_BYTES} bytes)` }, { status: 413 });
          }
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            body = parsed as { provider?: string };
          }
        }
      } catch {
        return Response.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
      }
    }
    const resolvedPort = hooks.getPort ? hooks.getPort() : (hooks.port ?? (Number(url.port) || 4173));
    const status = await hooks.tunnelManager.start(resolvedPort, body.provider);
    return Response.json(status);
  }

  if (pathname === '/api/studio/tunnel/stop' && req.method === 'POST') {
    if (!hooks.tunnelManager) {
      return Response.json({
        ok: true,
        active: false,
        provider: null,
        publicUrl: null,
        availableProviders: [],
      });
    }
    return Response.json(hooks.tunnelManager.stop());
  }

  if (pathname === '/api/studio/preview/result' && req.method === 'POST') {
    if (!hooks.previewBridge) {
      return Response.json({ ok: false, error: 'Preview bridge is not configured' }, { status: 503 });
    }
    let body: {
      requestId?: string;
      ok?: boolean;
      pngBase64?: string;
      mimeType?: string;
      imageDimensions?: { width: number; height: number };
      viewport?: { width: number; height: number };
      frameNumber?: number;
      texts?: string[];
      note?: string;
    };
    try {
      body = await readBoundedJson(req, MAX_PREVIEW_RESULT_BYTES);
    } catch (err) {
      return errorResponse(err, 400);
    }
    if (typeof body.requestId !== 'string' || body.requestId.trim().length === 0) {
      return Response.json({ ok: false, error: 'Missing required "requestId" string' }, { status: 400 });
    }
    const resolved = hooks.previewBridge.resolveResult(body.requestId.trim(), {
      ok: body.ok ?? true,
      pngBase64: typeof body.pngBase64 === 'string' ? body.pngBase64 : undefined,
      mimeType: body.mimeType === 'image/jpeg' ? 'image/jpeg' : body.mimeType === 'image/png' ? 'image/png' : undefined,
      imageDimensions:
        body.imageDimensions &&
        typeof body.imageDimensions.width === 'number' &&
        typeof body.imageDimensions.height === 'number'
          ? { width: body.imageDimensions.width, height: body.imageDimensions.height }
          : undefined,
      viewport:
        body.viewport &&
        typeof body.viewport.width === 'number' &&
        typeof body.viewport.height === 'number'
          ? { width: body.viewport.width, height: body.viewport.height }
          : undefined,
      frameNumber: typeof body.frameNumber === 'number' ? body.frameNumber : undefined,
      texts: Array.isArray(body.texts) ? body.texts.filter((t): t is string => typeof t === 'string') : undefined,
      note: typeof body.note === 'string' ? body.note : undefined,
    });
    return Response.json({ ok: true, resolved });
  }

  if (pathname === '/api/studio/control' && req.method === 'POST') {
    let body: { owner?: string; action?: string };
    try {
      body = await readBoundedJson<{ owner?: string; action?: string }>(req, MAX_SMALL_POST_BYTES);
    } catch (err) {
      return errorResponse(err, 400);
    }
    if (body.owner !== 'user' && body.owner !== 'ai') {
      return Response.json({ ok: false, error: 'Field "owner" must be "user" or "ai"' }, { status: 400 });
    }
    const owner: StudioControlOwner = body.owner;
    const action = typeof body.action === 'string' && body.action.trim() ? body.action.trim() : undefined;
    hooks.previewBridge?.setControlOwner(owner);
    hooks.broadcastStudioEvent?.({ type: 'studio_control', owner, ...(action ? { action } : {}) });
    return Response.json({ ok: true, owner, ...(action ? { action } : {}) });
  }

  if (pathname === '/api/studio/files' && req.method === 'GET') {
    return Response.json({
      ok: true,
      files: session.listFiles(),
      canUndo: session.canUndo,
      undoDepth: session.undoDepth,
    });
  }

  if (pathname === '/api/studio/templates' && req.method === 'GET') {
    return Response.json({
      ok: true,
      templates: STUDIO_TEMPLATES.map(({ id, name, tagline, files }) => ({
        id,
        name,
        tagline,
        files: Object.keys(files),
      })),
    });
  }

  if (pathname === '/api/studio/file' && req.method === 'GET') {
    const filePath = url.searchParams.get('path') ?? '';
    try {
      const content = session.readFile(filePath);
      const { relPath } = session.resolveConfinedPath(filePath, { mustExist: true });
      return Response.json({ ok: true, path: relPath, content });
    } catch (err) {
      return errorResponse(err);
    }
  }

  if (pathname === '/api/studio/file' && req.method === 'PUT') {
    let body: { path?: string; content?: string };
    try {
      body = await readBoundedJson<{ path?: string; content?: string }>(req, MAX_FILE_PUT_BYTES);
    } catch (err) {
      return errorResponse(err, 400);
    }
    if (typeof body.path !== 'string' || typeof body.content !== 'string') {
      return Response.json({ ok: false, error: 'Missing required "path" and "content" strings' }, { status: 400 });
    }
    if (!session.acquireMutationLock()) {
      return Response.json({ ok: false, error: 'Another Studio mutation is already in progress' }, { status: 409 });
    }
    try {
      const written = session.writeFile(body.path, body.content);
      if (hooks.rebuild) {
        try {
          await hooks.rebuild(written.path);
        } catch (buildErr) {
          return Response.json(
            {
              ok: false,
              path: written.path,
              error: buildErr instanceof Error ? buildErr.message : String(buildErr),
              canUndo: session.canUndo,
              undoDepth: session.undoDepth,
            },
            { status: 422 }
          );
        }
      }
      hooks.onReloadBroadcast?.(written.path);
      return Response.json({
        ok: true,
        path: written.path,
        bytes: written.bytes,
        canUndo: session.canUndo,
        undoDepth: session.undoDepth,
      });
    } catch (err) {
      return errorResponse(err);
    } finally {
      session.releaseMutationLock();
    }
  }

  if (pathname === '/api/studio/chat' && req.method === 'POST') {
    let body: {
      message?: string;
      history?: StudioChatMessage[];
      providerConfig?: StudioChatProviderConfig;
    };
    try {
      body = await readBoundedJson<{
        message?: string;
        history?: StudioChatMessage[];
        providerConfig?: StudioChatProviderConfig;
      }>(req, MAX_CHAT_POST_BYTES);
    } catch (err) {
      return errorResponse(err, 400);
    }
    if (!session.acquireMutationLock()) {
      return Response.json({ ok: false, error: 'Another Studio mutation is already in progress' }, { status: 409 });
    }
    try {
      const result = await session.chat({
        message: body.message ?? '',
        history: body.history,
        providerConfig: body.providerConfig,
        rebuild: hooks.rebuild ? () => hooks.rebuild!('ai-chat') : undefined,
        onReloadBroadcast: hooks.onReloadBroadcast,
        fetchFn: hooks.fetchFn,
        env: hooks.env,
        previewBridge: hooks.previewBridge,
        broadcastFn: hooks.broadcastStudioEvent,
      });
      if (result.ok && result.edits.length > 0) {
        hooks.onReloadBroadcast?.(result.edits[0]);
      }
      return Response.json(
        {
          ...result,
          canUndo: session.canUndo,
          undoDepth: session.undoDepth,
        },
        { status: result.ok ? 200 : 422 }
      );
    } catch (err) {
      return errorResponse(err);
    } finally {
      session.releaseMutationLock();
    }
  }

  if (pathname === '/api/studio/chat/stream' && req.method === 'POST') {
    let body: {
      message?: string;
      history?: StudioChatMessage[];
      providerConfig?: StudioChatProviderConfig;
    };
    try {
      body = await readBoundedJson<{
        message?: string;
        history?: StudioChatMessage[];
        providerConfig?: StudioChatProviderConfig;
      }>(req, MAX_CHAT_POST_BYTES);
    } catch (err) {
      return errorResponse(err, 400);
    }
    if (!session.acquireMutationLock()) {
      return Response.json({ ok: false, error: 'Another Studio mutation is already in progress' }, { status: 409 });
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        let terminalEmitted = false;
        const sendEvent = (ev: StudioStreamEvent) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`));
          } catch {
            closed = true;
          }
        };

        void (async () => {
          try {
            await session.chat({
              message: body.message ?? '',
              history: body.history,
              providerConfig: body.providerConfig,
              rebuild: hooks.rebuild ? () => hooks.rebuild!('ai-chat') : undefined,
              onReloadBroadcast: hooks.onReloadBroadcast,
              fetchFn: hooks.fetchFn,
              env: hooks.env,
              previewBridge: hooks.previewBridge,
              broadcastFn: hooks.broadcastStudioEvent,
              onEvent: (ev) => {
                if (ev.type === 'done') {
                  terminalEmitted = true;
                  if (ev.result.ok && ev.result.edits.length > 0) {
                    hooks.onReloadBroadcast?.(ev.result.edits[0]);
                  }
                  sendEvent({
                    type: 'done',
                    result: {
                      ...ev.result,
                      canUndo: session.canUndo,
                      undoDepth: session.undoDepth,
                    },
                  });
                  return;
                }
                if (ev.type === 'error') {
                  terminalEmitted = true;
                }
                sendEvent(ev);
              },
            });
          } catch (err) {
            if (!terminalEmitted) {
              sendEvent({
                type: 'error',
                error: err instanceof Error ? err.message : String(err),
              });
            }
          } finally {
            session.releaseMutationLock();
            if (!closed) {
              closed = true;
              try {
                controller.close();
              } catch {
                // ignore already-closed stream
              }
            }
          }
        })();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    });
  }

  if (pathname === '/api/studio/quick-mod' && req.method === 'POST') {
    let body: { modId?: string };
    try {
      body = await readBoundedJson<{ modId?: string }>(req, MAX_SMALL_POST_BYTES);
    } catch (err) {
      return errorResponse(err, 400);
    }
    if (!session.acquireMutationLock()) {
      return Response.json({ ok: false, error: 'Another Studio mutation is already in progress' }, { status: 409 });
    }
    try {
      const applied = session.applyQuickMod(body.modId ?? '', { recordUndo: false });
      if (hooks.rebuild) {
        try {
          await hooks.rebuild(applied.editedPaths[0]);
        } catch (buildErr) {
          session.rollbackSnapshot(applied.snapshot);
          return Response.json(
            {
              ok: false,
              modId: applied.modId,
              rolledBack: true,
              error: buildErr instanceof Error ? buildErr.message : String(buildErr),
              canUndo: session.canUndo,
              undoDepth: session.undoDepth,
            },
            { status: 422 }
          );
        }
      }
      session.pushSnapshot(applied.snapshot);
      hooks.onReloadBroadcast?.(applied.editedPaths[0]);
      return Response.json({
        ok: true,
        modId: applied.modId,
        label: applied.label,
        editedPaths: applied.editedPaths,
        editStats: session.editStats(applied.snapshot),
        canUndo: session.canUndo,
        undoDepth: session.undoDepth,
      });
    } catch (err) {
      return errorResponse(err);
    } finally {
      session.releaseMutationLock();
    }
  }

  if (pathname === '/api/studio/undo' && req.method === 'POST') {
    if (!session.acquireMutationLock()) {
      return Response.json({ ok: false, error: 'Another Studio mutation is already in progress' }, { status: 409 });
    }
    try {
      const undone = session.undo();
      if (!undone.ok) {
        return Response.json({ ok: false, error: 'Nothing to undo', restoredPaths: [], canUndo: false, undoDepth: 0 });
      }
      if (hooks.rebuild) {
        try {
          await hooks.rebuild(undone.restoredPaths[0]);
        } catch (buildErr) {
          return Response.json(
            {
              ok: false,
              restoredPaths: undone.restoredPaths,
              error: buildErr instanceof Error ? buildErr.message : String(buildErr),
              canUndo: session.canUndo,
              undoDepth: session.undoDepth,
            },
            { status: 422 }
          );
        }
      }
      hooks.onReloadBroadcast?.(undone.restoredPaths[0]);
      return Response.json({
        ok: true,
        label: undone.label,
        restoredPaths: undone.restoredPaths,
        canUndo: session.canUndo,
        undoDepth: session.undoDepth,
      });
    } catch (err) {
      return errorResponse(err);
    } finally {
      session.releaseMutationLock();
    }
  }

  if (pathname === '/api/studio/new-game' && req.method === 'POST') {
    let body: { templateId?: string };
    try {
      body = await readBoundedJson<{ templateId?: string }>(req, MAX_SMALL_POST_BYTES);
    } catch (err) {
      return errorResponse(err, 400);
    }
    if (!session.acquireMutationLock()) {
      return Response.json({ ok: false, error: 'Another Studio mutation is already in progress' }, { status: 409 });
    }
    try {
      const scaffolded = session.scaffoldGameTemplate(body.templateId ?? '', { recordUndo: false });
      if (hooks.rebuild) {
        try {
          await hooks.rebuild(scaffolded.files[0]);
        } catch (buildErr) {
          session.rollbackSnapshot(scaffolded.snapshot);
          return Response.json(
            {
              ok: false,
              templateId: scaffolded.templateId,
              rolledBack: true,
              error: buildErr instanceof Error ? buildErr.message : String(buildErr),
              canUndo: session.canUndo,
              undoDepth: session.undoDepth,
            },
            { status: 422 }
          );
        }
      }
      session.pushSnapshot(scaffolded.snapshot);
      hooks.onReloadBroadcast?.(scaffolded.files[0]);
      return Response.json({
        ok: true,
        templateId: scaffolded.templateId,
        name: scaffolded.name,
        files: scaffolded.files,
        canUndo: session.canUndo,
        undoDepth: session.undoDepth,
      });
    } catch (err) {
      return errorResponse(err);
    } finally {
      session.releaseMutationLock();
    }
  }

  return Response.json({ ok: false, error: `Unknown studio endpoint: ${req.method} ${pathname}` }, { status: 404 });
}
