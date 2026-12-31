/**
 * @openpeach/web — Zoomable Multi-Sim Canvas, Built-in Symbol Library,
 * Pinned Element Comments, Realtime Agent Cursor, and 3D Device Stage Mode.
 *
 * Pure browser-safe TypeScript + lightweight SVG/DOM renderer, zero dependencies.
 */

export type TileKind = 'simulator' | 'stream' | 'recording' | 'symbol';
export type RenderQuality = 'full' | 'medium' | 'low';
export type SymbolLook = 'normal' | 'outline';
export type SymbolLibraryKind = 'cupertino' | 'material' | 'team';

export interface CanvasCamera {
  panX: number;
  panY: number;
  zoom: number;
}

export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SymbolNodeEditPatch {
  text?: string;
  style?: Record<string, unknown>;
}

export interface EditableSymbolData {
  symbolId: string;
  sourceTileId: string | null;
  library: SymbolLibraryKind | 'cloned';
  look: SymbolLook;
  scene: Record<string, any>;
  overrides: Record<string, SymbolNodeEditPatch>;
}

export interface CanvasTile {
  id: string;
  kind: TileKind;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  project?: string;
  author?: string;
  labels: string[];
  groupId: string | null;
  locked: boolean;
  selected: boolean;
  renderQuality: RenderQuality;
  sceneSnapshot?: Record<string, any> | null;
  symbolData?: EditableSymbolData | null;
  metadata?: Record<string, unknown>;
}

export interface CanvasTileInput {
  id?: string;
  kind: TileKind;
  title: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  project?: string;
  author?: string;
  labels?: string[];
  groupId?: string | null;
  locked?: boolean;
  selected?: boolean;
  sceneSnapshot?: Record<string, any> | null;
  symbolData?: EditableSymbolData | null;
  metadata?: Record<string, unknown>;
}

export interface CanvasTileFilter {
  project?: string;
  author?: string;
  kind?: TileKind | TileKind[];
  label?: string;
  groupId?: string;
  query?: string;
}

export interface CanvasTileGroup {
  id: string;
  name: string;
  tileIds: string[];
  color?: string;
}

export interface SymbolDefinition {
  id: string;
  name: string;
  library: SymbolLibraryKind;
  category: string;
  description: string;
  width: number;
  height: number;
  tags: string[];
  scene: Record<string, any>;
}

export interface ElementCommentReply {
  id: string;
  author: string;
  body: string;
  createdAt: number;
}

export interface ElementComment {
  id: string;
  tileId: string;
  nodeTestId: string | null;
  nodePath: string[];
  rect: CanvasRect;
  cropRegion: CanvasRect;
  author: string;
  body: string;
  createdAt: number;
  resolved: boolean;
  resolvedAt: number | null;
  replies: ElementCommentReply[];
}

export interface AddCommentInput {
  tileId: string;
  nodeTestId?: string | null;
  nodePath?: string[];
  rect: CanvasRect;
  cropRegion?: CanvasRect;
  author: string;
  body: string;
}

export interface AgentCommentMessagePayload {
  kind: 'element_comment';
  endpoint: '/api/agent/messages';
  command: 'openpeach agent listen';
  commentId: string;
  tileId: string;
  tileTitle: string | null;
  target: {
    testID: string | null;
    path: string[];
    rect: CanvasRect;
    cropRegion: CanvasRect;
  };
  author: string;
  message: string;
  resolved: boolean;
  thread: Array<{ author: string; body: string; createdAt: number }>;
  timestamp: number;
}

export interface ReplaceWithSymbolPayload {
  kind: 'replace_with_symbol';
  endpoint: '/api/agent/messages';
  tileId: string;
  targetNodeTestId: string | null;
  symbol: {
    id: string;
    name: string;
    library: SymbolLibraryKind;
    width: number;
    height: number;
    scene: Record<string, any>;
  };
  note: string | null;
  timestamp: number;
}

export const CANVAS_MIN_ZOOM = 0.15;
export const CANVAS_MAX_ZOOM = 4.0;

const VALID_TILE_KINDS: ReadonlySet<TileKind> = new Set([
  'simulator',
  'stream',
  'recording',
  'symbol',
]);

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function safeFiniteNum(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round4(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}

function cloneJson<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value)) as T;
  }
}

function escapeXml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ============================================================================
// Built-in Cupertino (iOS) & Material Design 3 Symbol Libraries
// ============================================================================

export const CUPERTINO_SYMBOLS: readonly SymbolDefinition[] = [
  {
    id: 'cupertino/navigation-bar',
    name: 'NavigationBar',
    library: 'cupertino',
    category: 'Navigation',
    description: 'iOS translucent navigation bar with back button, centered title, and trailing action',
    width: 393,
    height: 44,
    tags: ['ios', 'navigation', 'header', 'glass'],
    scene: {
      type: 'View',
      testID: 'cupertino-navigation-bar',
      accessibilityRole: 'header',
      modelRect: { x: 0, y: 0, width: 393, height: 44 },
      style: {
        backgroundColor: 'rgba(249,249,249,0.86)',
        backdropBlurSigma: 18,
        borderBottomWidth: 0.5,
        borderColor: 'rgba(60,60,67,0.2)',
      },
      children: [
        {
          type: 'Button',
          testID: 'nav-back-btn',
          text: '‹ Back',
          accessibilityRole: 'button',
          accessibilityLabel: 'Back',
          modelRect: { x: 12, y: 8, width: 72, height: 28 },
          style: { color: '#007AFF', fontSize: 17, fontWeight: '400' },
        },
        {
          type: 'Text',
          testID: 'nav-title',
          text: 'Title',
          accessibilityRole: 'heading',
          modelRect: { x: 120, y: 10, width: 153, height: 24 },
          style: { color: '#000000', fontSize: 17, fontWeight: '600', textAlign: 'center' },
        },
        {
          type: 'Button',
          testID: 'nav-trailing-btn',
          text: 'Done',
          accessibilityRole: 'button',
          accessibilityLabel: 'Done',
          modelRect: { x: 325, y: 8, width: 56, height: 28 },
          style: { color: '#007AFF', fontSize: 17, fontWeight: '600' },
        },
      ],
    },
  },
  {
    id: 'cupertino/tab-bar',
    name: 'TabBar',
    library: 'cupertino',
    category: 'Navigation',
    description: 'iOS bottom floating Liquid Glass tab bar with 3 tabs',
    width: 393,
    height: 64,
    tags: ['ios', 'tabs', 'navigation', 'glass'],
    scene: {
      type: 'View',
      testID: 'cupertino-tab-bar',
      accessibilityRole: 'tablist',
      modelRect: { x: 0, y: 0, width: 393, height: 64 },
      style: {
        backgroundColor: 'rgba(255,255,255,0.82)',
        backdropBlurSigma: 20,
        borderRadius: 28,
        borderWidth: 0.5,
        borderColor: 'rgba(0,0,0,0.08)',
      },
      children: [
        {
          type: 'Button',
          testID: 'tab-home',
          text: 'Home',
          accessibilityRole: 'tab',
          accessibilityState: { selected: true },
          modelRect: { x: 16, y: 10, width: 112, height: 44 },
          style: { color: '#007AFF', fontSize: 12, fontWeight: '600' },
        },
        {
          type: 'Button',
          testID: 'tab-explore',
          text: 'Explore',
          accessibilityRole: 'tab',
          accessibilityState: { selected: false },
          modelRect: { x: 140, y: 10, width: 112, height: 44 },
          style: { color: '#8E8E93', fontSize: 12, fontWeight: '500' },
        },
        {
          type: 'Button',
          testID: 'tab-profile',
          text: 'Profile',
          accessibilityRole: 'tab',
          accessibilityState: { selected: false },
          modelRect: { x: 264, y: 10, width: 112, height: 44 },
          style: { color: '#8E8E93', fontSize: 12, fontWeight: '500' },
        },
      ],
    },
  },
  {
    id: 'cupertino/sheet',
    name: 'Sheet',
    library: 'cupertino',
    category: 'Overlays',
    description: 'iOS modal presentation sheet with grabber handle and header',
    width: 393,
    height: 360,
    tags: ['ios', 'sheet', 'modal', 'overlay'],
    scene: {
      type: 'View',
      testID: 'cupertino-sheet',
      overlayRole: 'sheet',
      modelRect: { x: 0, y: 0, width: 393, height: 360 },
      style: {
        backgroundColor: '#FFFFFF',
        borderRadius: 24,
        paddingTop: 12,
        paddingHorizontal: 20,
      },
      children: [
        {
          type: 'View',
          testID: 'sheet-grabber',
          modelRect: { x: 178, y: 8, width: 36, height: 5 },
          style: { backgroundColor: '#C7C7CC', borderRadius: 3 },
        },
        {
          type: 'Text',
          testID: 'sheet-title',
          text: 'Sheet Title',
          accessibilityRole: 'heading',
          modelRect: { x: 20, y: 28, width: 260, height: 28 },
          style: { color: '#1C1C1E', fontSize: 20, fontWeight: '700' },
        },
      ],
    },
  },
  {
    id: 'cupertino/button',
    name: 'Button',
    library: 'cupertino',
    category: 'Controls',
    description: 'iOS filled prominent pill button',
    width: 240,
    height: 50,
    tags: ['ios', 'button', 'cta'],
    scene: {
      type: 'Button',
      testID: 'cupertino-button',
      text: 'Continue',
      accessibilityRole: 'button',
      accessibilityLabel: 'Continue',
      modelRect: { x: 0, y: 0, width: 240, height: 50 },
      style: {
        backgroundColor: '#007AFF',
        color: '#FFFFFF',
        borderRadius: 14,
        fontSize: 17,
        fontWeight: '600',
      },
    },
  },
  {
    id: 'cupertino/switch',
    name: 'Switch',
    library: 'cupertino',
    category: 'Controls',
    description: 'iOS UISwitch toggle control',
    width: 51,
    height: 31,
    tags: ['ios', 'switch', 'toggle'],
    scene: {
      type: 'Switch',
      testID: 'cupertino-switch',
      accessibilityRole: 'switch',
      accessibilityLabel: 'Toggle',
      accessibilityState: { checked: true },
      modelRect: { x: 0, y: 0, width: 51, height: 31 },
      style: { backgroundColor: '#34C759', borderRadius: 16 },
    },
  },
  {
    id: 'cupertino/card',
    name: 'Card',
    library: 'cupertino',
    category: 'Containers',
    description: 'iOS grouped inset card container with title and subtitle',
    width: 361,
    height: 128,
    tags: ['ios', 'card', 'surface'],
    scene: {
      type: 'View',
      testID: 'cupertino-card',
      modelRect: { x: 0, y: 0, width: 361, height: 128 },
      style: {
        backgroundColor: '#FFFFFF',
        borderRadius: 16,
        padding: 16,
        borderWidth: 0.5,
        borderColor: 'rgba(60,60,67,0.12)',
      },
      children: [
        {
          type: 'Text',
          testID: 'card-title',
          text: 'Card Headline',
          accessibilityRole: 'heading',
          modelRect: { x: 16, y: 16, width: 329, height: 24 },
          style: { color: '#1C1C1E', fontSize: 17, fontWeight: '600' },
        },
        {
          type: 'Text',
          testID: 'card-subtitle',
          text: 'Supporting details styled with iOS grouped surface tokens.',
          modelRect: { x: 16, y: 46, width: 329, height: 42 },
          style: { color: '#6E6E73', fontSize: 14, fontWeight: '400' },
        },
      ],
    },
  },
  {
    id: 'cupertino/text-field',
    name: 'TextField',
    library: 'cupertino',
    category: 'Inputs',
    description: 'iOS rounded grouped text input field',
    width: 361,
    height: 44,
    tags: ['ios', 'input', 'textfield'],
    scene: {
      type: 'TextInput',
      testID: 'cupertino-text-field',
      placeholder: 'Enter text…',
      text: '',
      accessibilityRole: 'textbox',
      accessibilityLabel: 'Text Field',
      modelRect: { x: 0, y: 0, width: 361, height: 44 },
      style: {
        backgroundColor: '#F2F2F7',
        color: '#1C1C1E',
        borderRadius: 10,
        paddingHorizontal: 14,
        fontSize: 16,
      },
    },
  },
];

export const MATERIAL_SYMBOLS: readonly SymbolDefinition[] = [
  {
    id: 'material/top-app-bar',
    name: 'TopAppBar',
    library: 'material',
    category: 'Navigation',
    description: 'Material 3 Top App Bar with leading menu icon, title, and overflow action',
    width: 412,
    height: 64,
    tags: ['android', 'material', 'appbar', 'navigation'],
    scene: {
      type: 'View',
      testID: 'material-top-app-bar',
      accessibilityRole: 'header',
      modelRect: { x: 0, y: 0, width: 412, height: 64 },
      style: { backgroundColor: '#F3EDF7', paddingHorizontal: 16 },
      children: [
        {
          type: 'Button',
          testID: 'm3-nav-icon',
          text: '☰',
          accessibilityRole: 'button',
          accessibilityLabel: 'Navigation menu',
          modelRect: { x: 8, y: 12, width: 40, height: 40 },
          style: { color: '#1D1B20', fontSize: 20 },
        },
        {
          type: 'Text',
          testID: 'm3-top-title',
          text: 'Screen Title',
          accessibilityRole: 'heading',
          modelRect: { x: 64, y: 18, width: 260, height: 28 },
          style: { color: '#1D1B20', fontSize: 22, fontWeight: '500' },
        },
      ],
    },
  },
  {
    id: 'material/bottom-bar',
    name: 'BottomBar',
    library: 'material',
    category: 'Navigation',
    description: 'Material 3 Navigation Bar with active pill indicator',
    width: 412,
    height: 80,
    tags: ['android', 'material', 'bottombar', 'navigation'],
    scene: {
      type: 'View',
      testID: 'material-bottom-bar',
      accessibilityRole: 'tablist',
      modelRect: { x: 0, y: 0, width: 412, height: 80 },
      style: { backgroundColor: '#F3EDF7' },
      children: [
        {
          type: 'Button',
          testID: 'm3-tab-home',
          text: 'Home',
          accessibilityRole: 'tab',
          accessibilityState: { selected: true },
          modelRect: { x: 24, y: 16, width: 100, height: 48 },
          style: { backgroundColor: '#E8DEF8', color: '#1D192B', borderRadius: 16, fontSize: 12, fontWeight: '600' },
        },
        {
          type: 'Button',
          testID: 'm3-tab-library',
          text: 'Library',
          accessibilityRole: 'tab',
          accessibilityState: { selected: false },
          modelRect: { x: 156, y: 16, width: 100, height: 48 },
          style: { color: '#49454F', fontSize: 12, fontWeight: '500' },
        },
        {
          type: 'Button',
          testID: 'm3-tab-settings',
          text: 'Settings',
          accessibilityRole: 'tab',
          accessibilityState: { selected: false },
          modelRect: { x: 288, y: 16, width: 100, height: 48 },
          style: { color: '#49454F', fontSize: 12, fontWeight: '500' },
        },
      ],
    },
  },
  {
    id: 'material/fab',
    name: 'FAB',
    library: 'material',
    category: 'Controls',
    description: 'Material 3 Floating Action Button',
    width: 56,
    height: 56,
    tags: ['android', 'material', 'fab', 'button'],
    scene: {
      type: 'Button',
      testID: 'material-fab',
      text: '+',
      accessibilityRole: 'button',
      accessibilityLabel: 'Create',
      modelRect: { x: 0, y: 0, width: 56, height: 56 },
      style: {
        backgroundColor: '#EADDFF',
        color: '#21005D',
        borderRadius: 16,
        fontSize: 24,
        fontWeight: '600',
      },
    },
  },
  {
    id: 'material/button',
    name: 'Button',
    library: 'material',
    category: 'Controls',
    description: 'Material 3 Filled Pill Button',
    width: 200,
    height: 44,
    tags: ['android', 'material', 'button'],
    scene: {
      type: 'Button',
      testID: 'material-button',
      text: 'Confirm',
      accessibilityRole: 'button',
      accessibilityLabel: 'Confirm',
      modelRect: { x: 0, y: 0, width: 200, height: 44 },
      style: {
        backgroundColor: '#6750A4',
        color: '#FFFFFF',
        borderRadius: 22,
        fontSize: 14,
        fontWeight: '600',
      },
    },
  },
  {
    id: 'material/switch',
    name: 'Switch',
    library: 'material',
    category: 'Controls',
    description: 'Material 3 Switch with tonal track and thumb',
    width: 52,
    height: 32,
    tags: ['android', 'material', 'switch'],
    scene: {
      type: 'Switch',
      testID: 'material-switch',
      accessibilityRole: 'switch',
      accessibilityLabel: 'Enable feature',
      accessibilityState: { checked: true },
      modelRect: { x: 0, y: 0, width: 52, height: 32 },
      style: { backgroundColor: '#6750A4', borderRadius: 16 },
    },
  },
  {
    id: 'material/card',
    name: 'Card',
    library: 'material',
    category: 'Containers',
    description: 'Material 3 Elevated Card with tonal surface',
    width: 380,
    height: 136,
    tags: ['android', 'material', 'card'],
    scene: {
      type: 'View',
      testID: 'material-card',
      modelRect: { x: 0, y: 0, width: 380, height: 136 },
      style: {
        backgroundColor: '#F7F2FA',
        borderRadius: 12,
        padding: 16,
        borderWidth: 1,
        borderColor: '#CAC4D0',
      },
      children: [
        {
          type: 'Text',
          testID: 'm3-card-title',
          text: 'Material Card',
          accessibilityRole: 'heading',
          modelRect: { x: 16, y: 16, width: 348, height: 24 },
          style: { color: '#1D1B20', fontSize: 16, fontWeight: '600' },
        },
        {
          type: 'Text',
          testID: 'm3-card-body',
          text: 'Elevated container using Material Design 3 surface roles.',
          modelRect: { x: 16, y: 46, width: 348, height: 42 },
          style: { color: '#49454F', fontSize: 14 },
        },
      ],
    },
  },
  {
    id: 'material/text-field',
    name: 'TextField',
    library: 'material',
    category: 'Inputs',
    description: 'Material 3 Outlined TextField',
    width: 380,
    height: 56,
    tags: ['android', 'material', 'input', 'textfield'],
    scene: {
      type: 'TextInput',
      testID: 'material-text-field',
      placeholder: 'Label',
      text: '',
      accessibilityRole: 'textbox',
      accessibilityLabel: 'Outlined TextField',
      modelRect: { x: 0, y: 0, width: 380, height: 56 },
      style: {
        backgroundColor: 'transparent',
        color: '#1D1B20',
        borderRadius: 4,
        borderWidth: 1,
        borderColor: '#79747E',
        paddingHorizontal: 16,
        fontSize: 16,
      },
    },
  },
  {
    id: 'material/sheet',
    name: 'Sheet',
    library: 'material',
    category: 'Overlays',
    description: 'Material 3 Modal Bottom Sheet with drag handle',
    width: 412,
    height: 320,
    tags: ['android', 'material', 'sheet'],
    scene: {
      type: 'View',
      testID: 'material-sheet',
      overlayRole: 'sheet',
      modelRect: { x: 0, y: 0, width: 412, height: 320 },
      style: { backgroundColor: '#F7F2FA', borderRadius: 28, padding: 24 },
      children: [
        {
          type: 'View',
          testID: 'm3-sheet-handle',
          modelRect: { x: 190, y: 12, width: 32, height: 4 },
          style: { backgroundColor: '#79747E', borderRadius: 2 },
        },
        {
          type: 'Text',
          testID: 'm3-sheet-title',
          text: 'Bottom Sheet',
          accessibilityRole: 'heading',
          modelRect: { x: 24, y: 32, width: 300, height: 28 },
          style: { color: '#1D1B20', fontSize: 20, fontWeight: '500' },
        },
      ],
    },
  },
];

// ============================================================================
// Zoomable Multi-Sim Canvas Controller
// ============================================================================

export function computeRenderQuality(
  zoom: number,
  tileCount = 1,
  isFocused = false
): RenderQuality {
  if (isFocused) return 'full';
  if (zoom < 0.38) return 'low';
  if (zoom < 0.75) return 'medium';
  if (tileCount > 24 && zoom < 1.1) return 'medium';
  return 'full';
}

function findAndPatchSceneNode(
  node: Record<string, any> | null,
  nodeId: string,
  patch: SymbolNodeEditPatch
): boolean {
  if (!node || typeof node !== 'object') return false;
  if (node.id === nodeId || node.testID === nodeId) {
    if (patch.text !== undefined) node.text = patch.text;
    if (patch.style) {
      node.style = {
        ...(node.style && typeof node.style === 'object' ? node.style : {}),
        ...patch.style,
      };
    }
    return true;
  }
  const children = Array.isArray(node.children) ? node.children : [];
  for (const child of children) {
    if (findAndPatchSceneNode(child as Record<string, any>, nodeId, patch)) return true;
  }
  return false;
}

export class CanvasBoardController {
  private camera: CanvasCamera = { panX: 0, panY: 0, zoom: 1 };
  private tiles = new Map<string, CanvasTile>();
  private groups = new Map<string, CanvasTileGroup>();
  private teamSymbols = new Map<string, SymbolDefinition>();
  private comments = new Map<string, ElementComment>();
  private focusedTileId: string | null = null;
  private preFocusCamera: CanvasCamera | null = null;
  private nextZ = 1;
  private idSeq = 0;
  private listeners = new Set<() => void>();
  private nowFn: () => number;

  constructor(opts: { initialCamera?: Partial<CanvasCamera>; now?: () => number } = {}) {
    this.nowFn = opts.now ?? (() => Date.now());
    if (opts.initialCamera) {
      this.setCamera(opts.initialCamera);
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  private nextId(prefix: string): string {
    this.idSeq += 1;
    return `${prefix}-${this.idSeq}`;
  }

  private refreshTileQualities(): void {
    const count = this.tiles.size;
    for (const tile of this.tiles.values()) {
      tile.renderQuality = computeRenderQuality(
        this.camera.zoom,
        count,
        this.focusedTileId === tile.id
      );
    }
  }

  getCamera(): CanvasCamera {
    return { ...this.camera };
  }

  setCamera(patch: Partial<CanvasCamera>): CanvasCamera {
    if (typeof patch.panX === 'number' && Number.isFinite(patch.panX)) {
      this.camera.panX = round2(patch.panX);
    }
    if (typeof patch.panY === 'number' && Number.isFinite(patch.panY)) {
      this.camera.panY = round2(patch.panY);
    }
    if (typeof patch.zoom === 'number' && Number.isFinite(patch.zoom)) {
      this.camera.zoom = round2(clamp(patch.zoom, CANVAS_MIN_ZOOM, CANVAS_MAX_ZOOM));
    }
    this.refreshTileQualities();
    this.emit();
    return this.getCamera();
  }

  panBy(dx: number, dy: number): CanvasCamera {
    return this.setCamera({
      panX: this.camera.panX + (Number.isFinite(dx) ? dx : 0),
      panY: this.camera.panY + (Number.isFinite(dy) ? dy : 0),
    });
  }

  zoomAt(nextZoom: number, pivotX: number, pivotY: number): CanvasCamera {
    const oldZoom = this.camera.zoom;
    const clampedZoom = clamp(Number.isFinite(nextZoom) ? nextZoom : oldZoom, CANVAS_MIN_ZOOM, CANVAS_MAX_ZOOM);
    const px = Number.isFinite(pivotX) ? pivotX : 0;
    const py = Number.isFinite(pivotY) ? pivotY : 0;
    const worldX = (px - this.camera.panX) / oldZoom;
    const worldY = (py - this.camera.panY) / oldZoom;
    return this.setCamera({
      zoom: clampedZoom,
      panX: px - worldX * clampedZoom,
      panY: py - worldY * clampedZoom,
    });
  }

  fitAll(viewportWidth: number, viewportHeight: number, padding = 48): CanvasCamera {
    const list = Array.from(this.tiles.values());
    if (list.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) {
      return this.setCamera({ panX: 0, panY: 0, zoom: 1 });
    }
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const t of list) {
      if (t.x < minX) minX = t.x;
      if (t.y < minY) minY = t.y;
      if (t.x + t.width > maxX) maxX = t.x + t.width;
      if (t.y + t.height > maxY) maxY = t.y + t.height;
    }
    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const availW = Math.max(1, viewportWidth - padding * 2);
    const availH = Math.max(1, viewportHeight - padding * 2);
    const zoom = clamp(Math.min(availW / contentW, availH / contentH), CANVAS_MIN_ZOOM, CANVAS_MAX_ZOOM);
    const panX = (viewportWidth - contentW * zoom) / 2 - minX * zoom;
    const panY = (viewportHeight - contentH * zoom) / 2 - minY * zoom;
    this.focusedTileId = null;
    this.preFocusCamera = null;
    return this.setCamera({ panX, panY, zoom });
  }

  focusTile(tileId: string, viewportWidth = 1280, viewportHeight = 800, padding = 48): CanvasTile | null {
    const tile = this.tiles.get(tileId);
    if (!tile) return null;
    if (this.focusedTileId === null) {
      this.preFocusCamera = this.getCamera();
    }
    this.focusedTileId = tileId;
    tile.zIndex = this.nextZ++;
    const availW = Math.max(1, viewportWidth - padding * 2);
    const availH = Math.max(1, viewportHeight - padding * 2);
    const zoom = clamp(
      Math.min(availW / Math.max(1, tile.width), availH / Math.max(1, tile.height)),
      CANVAS_MIN_ZOOM,
      CANVAS_MAX_ZOOM
    );
    const panX = (viewportWidth - tile.width * zoom) / 2 - tile.x * zoom;
    const panY = (viewportHeight - tile.height * zoom) / 2 - tile.y * zoom;
    this.setCamera({ panX, panY, zoom });
    return this.getTile(tileId);
  }

  exitFocus(): CanvasCamera {
    const restore = this.preFocusCamera;
    this.focusedTileId = null;
    this.preFocusCamera = null;
    if (restore) {
      return this.setCamera(restore);
    }
    this.refreshTileQualities();
    this.emit();
    return this.getCamera();
  }

  getFocusedTileId(): string | null {
    return this.focusedTileId;
  }

  addTile(input: CanvasTileInput): CanvasTile {
    if (typeof input.kind !== 'string' || !VALID_TILE_KINDS.has(input.kind as TileKind)) {
      throw new Error(`Invalid tile kind: "${String(input.kind)}"`);
    }
    const id = input.id ?? this.nextId(input.kind);
    const tile: CanvasTile = {
      id,
      kind: input.kind,
      title: input.title,
      x: round2(safeFiniteNum(input.x, 0)),
      y: round2(safeFiniteNum(input.y, 0)),
      width: Math.max(1, round2(safeFiniteNum(input.width, 393))),
      height: Math.max(1, round2(safeFiniteNum(input.height, 852))),
      zIndex: this.nextZ++,
      project: input.project,
      author: input.author,
      labels: Array.isArray(input.labels) ? [...input.labels] : [],
      groupId: input.groupId ?? null,
      locked: Boolean(input.locked),
      selected: Boolean(input.selected),
      renderQuality: 'full',
      sceneSnapshot: input.sceneSnapshot ? cloneJson(input.sceneSnapshot) : null,
      symbolData: input.symbolData ? cloneJson(input.symbolData) : null,
      metadata: input.metadata ? { ...input.metadata } : undefined,
    };
    this.tiles.set(id, tile);
    this.refreshTileQualities();
    this.emit();
    return this.getTile(id)!;
  }

  removeTile(tileId: string): boolean {
    const existed = this.tiles.delete(tileId);
    if (!existed) return false;
    if (this.focusedTileId === tileId) {
      this.focusedTileId = null;
      this.preFocusCamera = null;
    }
    for (const group of this.groups.values()) {
      group.tileIds = group.tileIds.filter((id) => id !== tileId);
    }
    for (const [commentId, comment] of this.comments.entries()) {
      if (comment.tileId === tileId) {
        this.comments.delete(commentId);
      }
    }
    this.refreshTileQualities();
    this.emit();
    return true;
  }

  getTile(tileId: string): CanvasTile | null {
    const t = this.tiles.get(tileId);
    return t ? cloneJson(t) : null;
  }

  listTiles(filter?: CanvasTileFilter): CanvasTile[] {
    const all = Array.from(this.tiles.values()).sort((a, b) => a.zIndex - b.zIndex);
    const filtered = filter ? all.filter((t) => this.matchesFilter(t, filter)) : all;
    return filtered.map((t) => cloneJson(t));
  }

  filterTiles(filter: CanvasTileFilter): CanvasTile[] {
    return this.listTiles(filter);
  }

  private matchesFilter(tile: CanvasTile, filter: CanvasTileFilter): boolean {
    if (filter.project !== undefined && tile.project !== filter.project) return false;
    if (filter.author !== undefined && tile.author !== filter.author) return false;
    if (filter.groupId !== undefined && tile.groupId !== filter.groupId) return false;
    if (filter.kind !== undefined) {
      const kinds = Array.isArray(filter.kind) ? filter.kind : [filter.kind];
      if (!kinds.includes(tile.kind)) return false;
    }
    if (filter.label !== undefined && !tile.labels.includes(filter.label)) return false;
    if (filter.query !== undefined && filter.query.trim()) {
      const q = filter.query.trim().toLowerCase();
      const hay = `${tile.title} ${tile.project ?? ''} ${tile.author ?? ''} ${tile.labels.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  moveTile(tileId: string, x: number, y: number): CanvasTile | null {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const tile = this.tiles.get(tileId);
    if (!tile || tile.locked) return null;
    tile.x = round2(x);
    tile.y = round2(y);
    this.emit();
    return this.getTile(tileId);
  }

  dragTileBy(tileId: string, dx: number, dy: number): CanvasTile | null {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
    const tile = this.tiles.get(tileId);
    if (!tile || tile.locked) return null;
    return this.moveTile(tileId, tile.x + dx, tile.y + dy);
  }

  bringToFront(tileId: string): CanvasTile | null {
    const tile = this.tiles.get(tileId);
    if (!tile) return null;
    tile.zIndex = this.nextZ++;
    this.emit();
    return this.getTile(tileId);
  }

  getTileRenderQuality(tileId: string): RenderQuality | null {
    return this.tiles.get(tileId)?.renderQuality ?? null;
  }

  createGroup(name: string, tileIds: string[], color = '#6366f1'): CanvasTileGroup {
    const id = this.nextId('group');
    const validIds: string[] = [];
    for (const tid of tileIds) {
      const tile = this.tiles.get(tid);
      if (tile) {
        tile.groupId = id;
        validIds.push(tid);
      }
    }
    const group: CanvasTileGroup = { id, name, tileIds: validIds, color };
    this.groups.set(id, group);
    this.emit();
    return cloneJson(group);
  }

  moveGroupBy(groupId: string, dx: number, dy: number): CanvasTile[] {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return [];
    const group = this.groups.get(groupId);
    if (!group) return [];
    const moved: CanvasTile[] = [];
    for (const tid of group.tileIds) {
      const tile = this.tiles.get(tid);
      if (tile && !tile.locked) {
        tile.x = round2(tile.x + dx);
        tile.y = round2(tile.y + dy);
        moved.push(cloneJson(tile));
      }
    }
    this.emit();
    return moved;
  }

  listGroups(): CanvasTileGroup[] {
    return Array.from(this.groups.values()).map((g) => cloneJson(g));
  }

  // ---- Clone Screen as Editable Symbol ----

  cloneTileAsSymbol(
    tileId: string,
    opts: {
      look?: SymbolLook;
      title?: string;
      offsetX?: number;
      offsetY?: number;
      sceneOverride?: Record<string, any>;
    } = {}
  ): CanvasTile | null {
    const source = this.tiles.get(tileId);
    if (!source) return null;
    const baseScene = opts.sceneOverride ?? source.sceneSnapshot ?? {
      type: 'View',
      id: `${source.id}-root`,
      modelRect: { x: 0, y: 0, width: source.width, height: source.height },
      style: { backgroundColor: '#ffffff' },
      children: [],
    };
    const clonedScene = cloneJson(baseScene);
    const symbolId = this.nextId('sym');
    return this.addTile({
      kind: 'symbol',
      title: opts.title ?? `${source.title} (Symbol)`,
      x: source.x + safeFiniteNum(opts.offsetX, source.width + 48),
      y: source.y + safeFiniteNum(opts.offsetY, 0),
      width: source.width,
      height: source.height,
      project: source.project,
      author: source.author,
      labels: [...source.labels, 'symbol'],
      sceneSnapshot: clonedScene,
      symbolData: {
        symbolId,
        sourceTileId: source.id,
        library: 'cloned',
        look: opts.look ?? 'normal',
        scene: clonedScene,
        overrides: {},
      },
    });
  }

  setSymbolLook(tileId: string, look: SymbolLook): CanvasTile | null {
    const tile = this.tiles.get(tileId);
    if (!tile || tile.kind !== 'symbol' || !tile.symbolData) return null;
    tile.symbolData.look = look;
    this.emit();
    return this.getTile(tileId);
  }

  editSymbolNode(tileId: string, nodeId: string, patch: SymbolNodeEditPatch): CanvasTile | null {
    const tile = this.tiles.get(tileId);
    if (!tile || tile.kind !== 'symbol' || !tile.symbolData) return null;
    const found = findAndPatchSceneNode(tile.symbolData.scene, nodeId, patch);
    if (!found) return null;
    tile.symbolData.overrides[nodeId] = {
      ...(tile.symbolData.overrides[nodeId] ?? {}),
      ...patch,
      ...(patch.style
        ? {
            style: {
              ...(tile.symbolData.overrides[nodeId]?.style ?? {}),
              ...patch.style,
            },
          }
        : {}),
    };
    tile.sceneSnapshot = cloneJson(tile.symbolData.scene);
    this.emit();
    return this.getTile(tileId);
  }

  // ---- Built-in & Team Symbol Library ----

  registerTeamSymbol(symbol: Omit<SymbolDefinition, 'library'>): SymbolDefinition {
    const def: SymbolDefinition = {
      ...cloneJson(symbol),
      library: 'team',
    };
    this.teamSymbols.set(def.id, def);
    this.emit();
    return cloneJson(def);
  }

  listSymbols(library?: SymbolLibraryKind): SymbolDefinition[] {
    const all: SymbolDefinition[] = [
      ...CUPERTINO_SYMBOLS,
      ...MATERIAL_SYMBOLS,
      ...this.teamSymbols.values(),
    ];
    const filtered = library ? all.filter((s) => s.library === library) : all;
    return filtered.map((s) => cloneJson(s));
  }

  getSymbol(symbolId: string): SymbolDefinition | null {
    const match =
      CUPERTINO_SYMBOLS.find((s) => s.id === symbolId) ??
      MATERIAL_SYMBOLS.find((s) => s.id === symbolId) ??
      this.teamSymbols.get(symbolId) ??
      null;
    return match ? cloneJson(match) : null;
  }

  dropSymbolOnCanvas(
    symbolId: string,
    x: number,
    y: number,
    opts: { look?: SymbolLook; project?: string; author?: string; title?: string } = {}
  ): CanvasTile | null {
    const symbol = this.getSymbol(symbolId);
    if (!symbol) return null;
    const scene = cloneJson(symbol.scene);
    return this.addTile({
      kind: 'symbol',
      title: opts.title ?? `${symbol.name} (${symbol.library})`,
      x,
      y,
      width: symbol.width,
      height: symbol.height,
      project: opts.project,
      author: opts.author,
      labels: ['symbol', symbol.library, ...symbol.tags],
      sceneSnapshot: scene,
      symbolData: {
        symbolId: symbol.id,
        sourceTileId: null,
        library: symbol.library,
        look: opts.look ?? 'normal',
        scene,
        overrides: {},
      },
    });
  }

  buildReplaceWithSymbolPayload(
    tileId: string,
    targetNodeTestId: string | null,
    symbolId: string,
    note: string | null = null
  ): ReplaceWithSymbolPayload | null {
    const tile = this.tiles.get(tileId);
    const symbol = this.getSymbol(symbolId);
    if (!tile || !symbol) return null;
    return {
      kind: 'replace_with_symbol',
      endpoint: '/api/agent/messages',
      tileId: tile.id,
      targetNodeTestId,
      symbol: {
        id: symbol.id,
        name: symbol.name,
        library: symbol.library,
        width: symbol.width,
        height: symbol.height,
        scene: cloneJson(symbol.scene),
      },
      note,
      timestamp: this.nowFn(),
    };
  }

  // ---- Pinned Element Comments ----

  addComment(input: AddCommentInput): ElementComment {
    if (!this.tiles.has(input.tileId)) {
      throw new Error(`Cannot attach comment to unknown tile "${input.tileId}"`);
    }
    if (!input.rect || typeof input.rect !== 'object') {
      throw new Error('Cannot attach comment without a valid rect');
    }
    const id = this.nextId('comment');
    const pad = 16;
    const rect: CanvasRect = {
      x: round2(safeFiniteNum(input.rect.x, 0)),
      y: round2(safeFiniteNum(input.rect.y, 0)),
      width: Math.max(0, round2(safeFiniteNum(input.rect.width, 0))),
      height: Math.max(0, round2(safeFiniteNum(input.rect.height, 0))),
    };
    const cropRegion: CanvasRect =
      input.cropRegion && typeof input.cropRegion === 'object'
        ? {
            x: round2(safeFiniteNum(input.cropRegion.x, Math.max(0, rect.x - pad))),
            y: round2(safeFiniteNum(input.cropRegion.y, Math.max(0, rect.y - pad))),
            width: Math.max(0, round2(safeFiniteNum(input.cropRegion.width, rect.width + pad * 2))),
            height: Math.max(0, round2(safeFiniteNum(input.cropRegion.height, rect.height + pad * 2))),
          }
        : {
            x: Math.max(0, round2(rect.x - pad)),
            y: Math.max(0, round2(rect.y - pad)),
            width: round2(rect.width + pad * 2),
            height: round2(rect.height + pad * 2),
          };

    const comment: ElementComment = {
      id,
      tileId: input.tileId,
      nodeTestId: input.nodeTestId ?? null,
      nodePath: Array.isArray(input.nodePath) ? [...input.nodePath] : [],
      rect,
      cropRegion,
      author: input.author,
      body: input.body,
      createdAt: this.nowFn(),
      resolved: false,
      resolvedAt: null,
      replies: [],
    };
    this.comments.set(id, comment);
    this.emit();
    return cloneJson(comment);
  }

  replyComment(commentId: string, reply: { author: string; body: string }): ElementComment | null {
    const comment = this.comments.get(commentId);
    if (!comment) return null;
    comment.replies.push({
      id: this.nextId('reply'),
      author: reply.author,
      body: reply.body,
      createdAt: this.nowFn(),
    });
    this.emit();
    return cloneJson(comment);
  }

  resolveComment(commentId: string, resolved = true): ElementComment | null {
    const comment = this.comments.get(commentId);
    if (!comment) return null;
    comment.resolved = resolved;
    comment.resolvedAt = resolved ? this.nowFn() : null;
    this.emit();
    return cloneJson(comment);
  }

  listComments(filter?: {
    tileId?: string;
    resolved?: boolean;
    nodeTestId?: string;
  }): ElementComment[] {
    return Array.from(this.comments.values())
      .filter((c) => {
        if (filter?.tileId !== undefined && c.tileId !== filter.tileId) return false;
        if (filter?.resolved !== undefined && c.resolved !== filter.resolved) return false;
        if (filter?.nodeTestId !== undefined && c.nodeTestId !== filter.nodeTestId) return false;
        return true;
      })
      .map((c) => cloneJson(c));
  }

  formatAgentCommentPayload(commentId: string): AgentCommentMessagePayload | null {
    const comment = this.comments.get(commentId);
    if (!comment) return null;
    const tile = this.tiles.get(comment.tileId);
    return {
      kind: 'element_comment',
      endpoint: '/api/agent/messages',
      command: 'openpeach agent listen',
      commentId: comment.id,
      tileId: comment.tileId,
      tileTitle: tile?.title ?? null,
      target: {
        testID: comment.nodeTestId,
        path: [...comment.nodePath],
        rect: { ...comment.rect },
        cropRegion: { ...comment.cropRegion },
      },
      author: comment.author,
      message: comment.body,
      resolved: comment.resolved,
      thread: [
        { author: comment.author, body: comment.body, createdAt: comment.createdAt },
        ...comment.replies.map((r) => ({
          author: r.author,
          body: r.body,
          createdAt: r.createdAt,
        })),
      ],
      timestamp: this.nowFn(),
    };
  }
}

// ============================================================================
// Realtime Agent Cursor Controller
// ============================================================================

export interface AgentCursorSample {
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  moving: boolean;
  pressed: boolean;
  rippleProgress: number;
  rippleRadius: number;
  rippleOpacity: number;
  agentId: string;
  badgeLabel: string;
  agentIndicator: boolean;
  visible: boolean;
  timestampMs: number;
}

function easeOutCubic(t: number): number {
  const clamped = clamp(t, 0, 1);
  return 1 - Math.pow(1 - clamped, 3);
}

export class AgentCursorController {
  private startX = 0;
  private startY = 0;
  private targetX = 0;
  private targetY = 0;
  private moveStartMs = 0;
  private moveDurationMs = 180;
  private pressed = false;
  private pressStartMs: number | null = null;
  private pressReleaseMs: number | null = null;
  private rippleDurationMs = 360;
  private agentId: string;
  private badgeLabel: string;
  private agentIndicator: boolean;
  private visible = false;

  constructor(
    opts: {
      agentId?: string;
      badgeLabel?: string;
      agentIndicator?: boolean;
      x?: number;
      y?: number;
    } = {}
  ) {
    this.agentId = opts.agentId ?? 'agent';
    this.badgeLabel = opts.badgeLabel ?? this.agentId;
    this.agentIndicator = opts.agentIndicator ?? true;
    this.startX = safeFiniteNum(opts.x, 0);
    this.startY = safeFiniteNum(opts.y, 0);
    this.targetX = this.startX;
    this.targetY = this.startY;
  }

  setAgent(agentId: string, badgeLabel?: string): void {
    this.agentId = agentId;
    this.badgeLabel = badgeLabel ?? agentId;
  }

  setAgentIndicator(enabled: boolean): void {
    this.agentIndicator = Boolean(enabled);
  }

  isAgentIndicatorEnabled(): boolean {
    return this.agentIndicator;
  }

  hide(): void {
    this.visible = false;
  }

  moveTo(
    x: number,
    y: number,
    opts: { durationMs?: number; nowMs?: number; agentId?: string; badgeLabel?: string } = {}
  ): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const now = safeFiniteNum(opts.nowMs, Date.now());
    const current = this.sampleAt(now);
    this.startX = this.visible ? current.x : x;
    this.startY = this.visible ? current.y : y;
    this.targetX = x;
    this.targetY = y;
    this.moveStartMs = now;
    this.moveDurationMs = Math.max(0, safeFiniteNum(opts.durationMs, 180));
    if (opts.agentId) this.agentId = opts.agentId;
    if (opts.badgeLabel) this.badgeLabel = opts.badgeLabel;
    this.visible = true;
  }

  pressDown(nowMs = Date.now()): void {
    this.visible = true;
    this.pressed = true;
    this.pressStartMs = nowMs;
    this.pressReleaseMs = null;
  }

  pressUp(nowMs = Date.now()): void {
    this.pressed = false;
    this.pressReleaseMs = nowMs;
  }

  tapAt(
    x: number,
    y: number,
    opts: { moveDurationMs?: number; holdMs?: number; nowMs?: number; agentId?: string } = {}
  ): { pressAtMs: number; releaseAtMs: number } {
    const now = safeFiniteNum(opts.nowMs, Date.now());
    const moveDuration = Math.max(0, safeFiniteNum(opts.moveDurationMs, 160));
    const hold = Math.max(0, safeFiniteNum(opts.holdMs, 60));
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return { pressAtMs: now + moveDuration, releaseAtMs: now + moveDuration + hold };
    }
    this.moveTo(x, y, { durationMs: moveDuration, nowMs: now, agentId: opts.agentId });
    this.pressed = true;
    this.pressStartMs = now + moveDuration;
    this.pressReleaseMs = now + moveDuration + hold;
    return { pressAtMs: this.pressStartMs, releaseAtMs: this.pressReleaseMs };
  }

  sampleAt(nowMs: number): AgentCursorSample {
    const t =
      this.moveDurationMs <= 0
        ? 1
        : clamp((nowMs - this.moveStartMs) / this.moveDurationMs, 0, 1);
    const eased = easeOutCubic(t);
    const x = round2(this.startX + (this.targetX - this.startX) * eased);
    const y = round2(this.startY + (this.targetY - this.startY) * eased);

    const activePressed =
      this.pressStartMs !== null &&
      nowMs >= this.pressStartMs &&
      (this.pressReleaseMs === null ? this.pressed : nowMs < this.pressReleaseMs);

    let rippleProgress = 0;
    let rippleRadius = 0;
    let rippleOpacity = 0;
    if (this.pressStartMs !== null && nowMs >= this.pressStartMs) {
      const elapsed = nowMs - this.pressStartMs;
      if (elapsed <= this.rippleDurationMs) {
        rippleProgress = round2(clamp(elapsed / this.rippleDurationMs, 0, 1));
        rippleRadius = round2(6 + rippleProgress * 22);
        rippleOpacity = round2(0.75 * (1 - rippleProgress));
      }
    }

    return {
      x,
      y,
      targetX: this.targetX,
      targetY: this.targetY,
      moving: t < 1,
      pressed: activePressed,
      rippleProgress,
      rippleRadius,
      rippleOpacity,
      agentId: this.agentId,
      badgeLabel: this.badgeLabel,
      agentIndicator: this.agentIndicator,
      visible: this.visible && this.agentIndicator,
      timestampMs: nowMs,
    };
  }
}

export function renderAgentCursorSvg(sample: AgentCursorSample): string {
  if (!sample.visible) return '';
  const x = safeFiniteNum(sample.x, 0);
  const y = safeFiniteNum(sample.y, 0);
  const rippleRadius = Math.max(0, safeFiniteNum(sample.rippleRadius, 0));
  const rippleOpacity = clamp(safeFiniteNum(sample.rippleOpacity, 0), 0, 1);
  const scale = sample.pressed ? 0.9 : 1;
  const ripple =
    rippleOpacity > 0
      ? `<circle cx="${x}" cy="${y}" r="${rippleRadius}" fill="none" stroke="#ff6b4a" stroke-width="2" opacity="${rippleOpacity}"/>`
      : '';
  const rawLabel = typeof sample.badgeLabel === 'string' ? sample.badgeLabel : '';
  const label = escapeXml(rawLabel);
  const pillW = Math.max(46, rawLabel.length * 7 + 16);
  return `<g data-agent-cursor="${escapeXml(String(sample.agentId ?? ''))}">${ripple}<g transform="translate(${x},${y}) scale(${scale})"><path d="M0,0 L0,18 L5,13.5 L9.5,21 L12.5,19.5 L8,12 L14.5,12 Z" fill="#ff6b4a" stroke="#ffffff" stroke-width="1.5"/><rect x="14" y="14" width="${pillW}" height="20" rx="10" fill="#111827" opacity="0.92"/><text x="${14 + pillW / 2}" y="28" text-anchor="middle" font-family="system-ui,sans-serif" font-size="11" font-weight="600" fill="#ffffff">${label}</text></g></g>`;
}

// ============================================================================
// 3D Device Stage Mode Controller
// ============================================================================

export type StageColorway =
  | 'titanium-black'
  | 'natural-titanium'
  | 'deep-blue'
  | 'silver'
  | 'peach';

export type StageBackground =
  | 'obsidian'
  | 'gradient-sunset'
  | 'gradient-ocean'
  | 'cyclorama'
  | 'white-backdrop'
  | 'room';

export type StageCameraScript =
  | 'hero-pan'
  | 'orbit-slow'
  | 'tilt-reveal'
  | 'straight'
  | 'tilted-left'
  | 'tilted-right';

export interface StageFocusConfig {
  enabled: boolean;
  amount: number;
  range: number;
}

export interface StageEnvironmentConfig {
  enabled: boolean;
  shape: 'orb' | 'ring' | 'grid' | 'studio-softbox' | string;
  spread: number;
  size: number;
  color: string;
  glow: number;
}

export interface StageKeyframe {
  timeMs: number;
  rotateX: number;
  rotateY: number;
  rotateZ: number;
  translateX?: number;
  translateY?: number;
  translateZ: number;
  perspective: number;
  scale: number;
  focusAmount?: number;
}

export interface ThreeDStageTimeline {
  durationMs: number;
  keyframes: StageKeyframe[];
  state?: Partial<ThreeDStageState>;
}

export interface ThreeDStageState {
  enabled: boolean;
  colorway: StageColorway;
  background: StageBackground;
  customGradient: string | null;
  gradientAngle: number;
  script: StageCameraScript;
  progress: number;
  playing: boolean;
  durationMs: number;
  focus: StageFocusConfig;
  environment: StageEnvironmentConfig;
}

export interface StageFramePalette {
  bezel: string;
  rim: string;
  highlight: string;
  shadow: string;
}

export interface ThreeDStageSample {
  enabled: boolean;
  timeMs: number;
  progress: number;
  rotateX: number;
  rotateY: number;
  rotateZ: number;
  translateX: number;
  translateY: number;
  translateZ: number;
  perspective: number;
  scale: number;
  cssTransform: string;
  matrix3d: number[];
  backdropFilter: string;
  backgroundCss: string;
  framePalette: StageFramePalette;
  focus: StageFocusConfig;
  environment: StageEnvironmentConfig;
}

const COLORWAY_PALETTES: Record<StageColorway, StageFramePalette> = {
  'titanium-black': {
    bezel: '#18181b',
    rim: '#27272a',
    highlight: '#52525b',
    shadow: 'rgba(0,0,0,0.65)',
  },
  'natural-titanium': {
    bezel: '#8e8a82',
    rim: '#a8a39a',
    highlight: '#d6d2c9',
    shadow: 'rgba(20,20,24,0.45)',
  },
  'deep-blue': {
    bezel: '#172554',
    rim: '#1e3a8a',
    highlight: '#60a5fa',
    shadow: 'rgba(15,23,42,0.6)',
  },
  silver: {
    bezel: '#d4d4d8',
    rim: '#e4e4e7',
    highlight: '#ffffff',
    shadow: 'rgba(15,23,42,0.35)',
  },
  peach: {
    bezel: '#ea7b5a',
    rim: '#f59e7d',
    highlight: '#ffd5c2',
    shadow: 'rgba(92,32,18,0.45)',
  },
};

const DEFAULT_STAGE_COLORWAY: StageColorway = 'titanium-black';

const SAFE_COLOR_FUNCTIONS = new Set([
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'oklch',
  'oklab',
  'lab',
  'lch',
  'hwb',
]);

const FORBIDDEN_GRADIENT_RE =
  /[;{}<>\\'"`\r\n]|\/\*|\*\/|url\s*\(|expression\s*\(|@import|javascript:/i;

function resolveStageColorway(colorway: unknown): StageColorway {
  if (
    typeof colorway === 'string' &&
    Object.prototype.hasOwnProperty.call(COLORWAY_PALETTES, colorway)
  ) {
    return colorway as StageColorway;
  }
  return DEFAULT_STAGE_COLORWAY;
}

function hasBalancedParens(input: string, requireSingleOuterGroup: boolean): boolean {
  let depth = 0;
  let sawOpen = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '(') {
      depth += 1;
      sawOpen = true;
    } else if (ch === ')') {
      depth -= 1;
      if (depth < 0) return false;
      if (requireSingleOuterGroup && depth === 0 && i < input.length - 1) {
        return false;
      }
    }
  }
  return depth === 0 && (!requireSingleOuterGroup || sawOpen);
}

function sanitizeCustomGradient(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cg = raw.trim();
  if (cg.length === 0 || cg.length > 512) return null;
  if (FORBIDDEN_GRADIENT_RE.test(cg)) return null;
  if (!/^[a-zA-Z0-9#%,.\s()+-]+$/.test(cg)) return null;

  const fnMatch = /^(linear-gradient|radial-gradient|conic-gradient)\(([\s\S]+)\)$/i.exec(cg);
  if (fnMatch) {
    if (!hasBalancedParens(cg, true)) return null;
    const inner = fnMatch[2]!;
    const nestedFnRe = /([a-zA-Z_-]+)\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = nestedFnRe.exec(inner)) !== null) {
      if (!SAFE_COLOR_FUNCTIONS.has(m[1]!.toLowerCase())) return null;
    }
    return cg;
  }

  // Reject any other function syntax such as arbitrary gradient/css functions
  if (cg.includes('gradient(')) return null;

  // Bare comma-separated color-stop list (e.g. "#0ea5e9, #6366f1") wrapped into linear-gradient()
  if (!cg.includes(',')) return null;
  if (!hasBalancedParens(cg, false)) return null;
  const nestedFnRe = /([a-zA-Z_-]+)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = nestedFnRe.exec(cg)) !== null) {
    if (!SAFE_COLOR_FUNCTIONS.has(m[1]!.toLowerCase())) return null;
  }
  const stops = cg.split(',').map((s) => s.trim());
  if (stops.length < 2 || stops.some((s) => s.length === 0)) return null;
  return cg;
}

function resolveStageBackgroundCss(state: ThreeDStageState): string {
  const angle = Number.isFinite(state.gradientAngle) ? state.gradientAngle : 135;
  const safeCustom = sanitizeCustomGradient(state.customGradient);
  if (safeCustom) {
    return /^(linear-gradient|radial-gradient|conic-gradient)\(/i.test(safeCustom)
      ? safeCustom
      : `linear-gradient(${angle}deg, ${safeCustom})`;
  }
  switch (state.background) {
    case 'obsidian':
      return 'radial-gradient(circle at 50% 30%, #1e293b 0%, #090d16 75%)';
    case 'gradient-sunset':
      return `linear-gradient(${angle}deg, #ff7e5f 0%, #feb47b 45%, #7b4397 100%)`;
    case 'gradient-ocean':
      return `linear-gradient(${angle}deg, #0f2027 0%, #203a43 50%, #2c5364 100%)`;
    case 'cyclorama':
      return 'radial-gradient(ellipse at 50% 80%, #e5e7eb 0%, #cbd5e1 60%, #94a3b8 100%)';
    case 'white-backdrop':
      return '#f8fafc';
    case 'room':
      return 'linear-gradient(180deg, #1f2430 0%, #141720 65%, #2b3040 100%)';
    default:
      return 'radial-gradient(circle at 50% 30%, #1e293b 0%, #090d16 75%)';
  }
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function mulMat4(a: number[], b: number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += a[k * 4 + row]! * b[col * 4 + k]!;
      }
      out[col * 4 + row] = Math.abs(sum) < 1e-10 ? 0 : Math.round(sum * 1e6) / 1e6;
    }
  }
  return out;
}

function computeStageMatrix3d(pose: {
  rotateX: number;
  rotateY: number;
  rotateZ: number;
  translateX: number;
  translateY: number;
  translateZ: number;
  perspective: number;
  scale: number;
}): number[] {
  const p = pose.perspective > 0 ? -1 / pose.perspective : 0;
  const persp = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, p, 0, 0, 0, 1];
  const trans = [
    1,
    0,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    0,
    1,
    0,
    pose.translateX,
    pose.translateY,
    pose.translateZ,
    1,
  ];
  const rx = degToRad(pose.rotateX);
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const matX = [1, 0, 0, 0, 0, cx, sx, 0, 0, -sx, cx, 0, 0, 0, 0, 1];

  const ry = degToRad(pose.rotateY);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const matY = [cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1];

  const rz = degToRad(pose.rotateZ);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  const matZ = [cz, sz, 0, 0, -sz, cz, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

  const s = pose.scale;
  const matS = [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];

  return mulMat4(mulMat4(mulMat4(mulMat4(mulMat4(persp, trans), matX), matY), matZ), matS);
}

function evaluateCameraScript(
  script: StageCameraScript,
  progress: number
): Omit<StageKeyframe, 'timeMs'> {
  const p = clamp(progress, 0, 1);
  const smooth = p * p * (3 - 2 * p);
  switch (script) {
    case 'hero-pan':
      return {
        rotateX: round2(10 - smooth * 8),
        rotateY: round2(-22 + smooth * 44),
        rotateZ: round2(-2 + smooth * 4),
        translateX: round2(-18 + smooth * 36),
        translateY: 0,
        translateZ: round2(-30 + Math.sin(p * Math.PI) * 55),
        perspective: 1200,
        scale: round2(0.94 + Math.sin(p * Math.PI) * 0.08),
      };
    case 'orbit-slow': {
      const angle = p * Math.PI * 2;
      return {
        rotateX: round2(8 + Math.sin(angle) * 6),
        rotateY: round2(Math.sin(angle) * 28),
        rotateZ: round2(Math.cos(angle) * 2),
        translateX: 0,
        translateY: 0,
        translateZ: round2(Math.cos(angle) * 25),
        perspective: 1150,
        scale: 0.96,
      };
    }
    case 'tilt-reveal':
      return {
        rotateX: round2(34 * (1 - smooth)),
        rotateY: round2(-18 * (1 - smooth)),
        rotateZ: round2(6 * (1 - smooth)),
        translateX: 0,
        translateY: round2(28 * (1 - smooth)),
        translateZ: round2(-90 * (1 - smooth)),
        perspective: 1100,
        scale: round2(0.86 + smooth * 0.14),
      };
    case 'tilted-left':
      return {
        rotateX: 8,
        rotateY: -20,
        rotateZ: -2,
        translateX: 0,
        translateY: 0,
        translateZ: 0,
        perspective: 1200,
        scale: 0.95,
      };
    case 'tilted-right':
      return {
        rotateX: 8,
        rotateY: 20,
        rotateZ: 2,
        translateX: 0,
        translateY: 0,
        translateZ: 0,
        perspective: 1200,
        scale: 0.95,
      };
    case 'straight':
    default:
      return {
        rotateX: 0,
        rotateY: 0,
        rotateZ: 0,
        translateX: 0,
        translateY: 0,
        translateZ: 0,
        perspective: 1200,
        scale: 1,
      };
  }
}

export class ThreeDStageController {
  private state: ThreeDStageState;
  private customKeyframes: StageKeyframe[] | null = null;
  private currentTimeMs = 0;

  constructor(initial: Partial<ThreeDStageState> = {}) {
    this.state = {
      enabled: initial.enabled ?? false,
      colorway: resolveStageColorway(initial.colorway),
      background: initial.background ?? 'obsidian',
      customGradient: sanitizeCustomGradient(initial.customGradient),
      gradientAngle: safeFiniteNum(initial.gradientAngle, 135),
      script: initial.script ?? 'hero-pan',
      progress: clamp(safeFiniteNum(initial.progress, 0), 0, 1),
      playing: initial.playing ?? false,
      durationMs: Math.max(100, safeFiniteNum(initial.durationMs, 6000)),
      focus: {
        enabled: initial.focus?.enabled ?? false,
        amount: safeFiniteNum(initial.focus?.amount, 4),
        range: safeFiniteNum(initial.focus?.range, 0.5),
      },
      environment: {
        enabled: initial.environment?.enabled ?? true,
        shape: initial.environment?.shape ?? 'orb',
        spread: safeFiniteNum(initial.environment?.spread, 0.6),
        size: safeFiniteNum(initial.environment?.size, 320),
        color: initial.environment?.color ?? '#ff8a65',
        glow: safeFiniteNum(initial.environment?.glow, 0.45),
      },
    };
    this.currentTimeMs = this.state.progress * this.state.durationMs;
  }

  getState(): ThreeDStageState {
    return cloneJson(this.state);
  }

  setState(patch: Partial<ThreeDStageState>): ThreeDStageState {
    if (patch.enabled !== undefined) this.state.enabled = Boolean(patch.enabled);
    if (patch.colorway !== undefined) this.state.colorway = resolveStageColorway(patch.colorway);
    if (patch.background !== undefined) this.state.background = patch.background;
    if (patch.customGradient !== undefined) {
      this.state.customGradient = sanitizeCustomGradient(patch.customGradient);
    }
    if (patch.gradientAngle !== undefined && Number.isFinite(patch.gradientAngle)) {
      this.state.gradientAngle = patch.gradientAngle;
    }
    if (patch.script !== undefined) {
      this.state.script = patch.script;
      this.customKeyframes = null;
    }
    if (patch.durationMs !== undefined && Number.isFinite(patch.durationMs) && patch.durationMs > 0) {
      this.state.durationMs = patch.durationMs;
    }
    if (patch.progress !== undefined && Number.isFinite(patch.progress)) {
      this.state.progress = clamp(patch.progress, 0, 1);
      this.currentTimeMs = this.state.progress * this.state.durationMs;
    }
    if (patch.playing !== undefined) this.state.playing = Boolean(patch.playing);
    if (patch.focus) {
      this.state.focus = { ...this.state.focus, ...patch.focus };
    }
    if (patch.environment) {
      this.state.environment = { ...this.state.environment, ...patch.environment };
    }
    return this.getState();
  }

  loadTimeline(jsonOrTimeline: string | ThreeDStageTimeline): ThreeDStageTimeline {
    const parsed: ThreeDStageTimeline =
      typeof jsonOrTimeline === 'string'
        ? (JSON.parse(jsonOrTimeline) as ThreeDStageTimeline)
        : cloneJson(jsonOrTimeline);

    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.keyframes)) {
      throw new Error('Invalid 3D stage timeline: expected { durationMs, keyframes[] }');
    }
    if (parsed.state) {
      this.setState(parsed.state);
    }
    if (typeof parsed.durationMs === 'number' && parsed.durationMs > 0) {
      this.state.durationMs = parsed.durationMs;
    }
    this.customKeyframes = [...parsed.keyframes].sort((a, b) => a.timeMs - b.timeMs);
    this.seek(0);
    return {
      durationMs: this.state.durationMs,
      keyframes: cloneJson(this.customKeyframes),
    };
  }

  seek(timeMs: number): ThreeDStageSample {
    const clamped = clamp(Number.isFinite(timeMs) ? timeMs : 0, 0, this.state.durationMs);
    this.currentTimeMs = clamped;
    this.state.progress = round4(clamped / Math.max(1, this.state.durationMs));
    return this.sampleAt(clamped);
  }

  play(): void {
    this.state.playing = true;
  }

  pause(): void {
    this.state.playing = false;
  }

  resetPose(): ThreeDStageSample {
    this.customKeyframes = null;
    this.state.script = 'straight';
    this.state.playing = false;
    this.state.progress = 0;
    this.currentTimeMs = 0;
    return this.sampleAt(0);
  }

  private sampleCustomKeyframes(timeMs: number): Omit<StageKeyframe, 'timeMs'> | null {
    const kfs = this.customKeyframes;
    if (!kfs || kfs.length === 0) return null;
    if (timeMs <= kfs[0]!.timeMs) return kfs[0]!;
    const last = kfs[kfs.length - 1]!;
    if (timeMs >= last.timeMs) return last;

    for (let i = 0; i < kfs.length - 1; i++) {
      const a = kfs[i]!;
      const b = kfs[i + 1]!;
      if (timeMs >= a.timeMs && timeMs <= b.timeMs) {
        const span = Math.max(1e-6, b.timeMs - a.timeMs);
        const u = clamp((timeMs - a.timeMs) / span, 0, 1);
        const lerp = (x: number, y: number) => round2(x + (y - x) * u);
        return {
          rotateX: lerp(a.rotateX, b.rotateX),
          rotateY: lerp(a.rotateY, b.rotateY),
          rotateZ: lerp(a.rotateZ, b.rotateZ),
          translateX: lerp(a.translateX ?? 0, b.translateX ?? 0),
          translateY: lerp(a.translateY ?? 0, b.translateY ?? 0),
          translateZ: lerp(a.translateZ, b.translateZ),
          perspective: lerp(a.perspective, b.perspective),
          scale: lerp(a.scale, b.scale),
          focusAmount:
            a.focusAmount !== undefined || b.focusAmount !== undefined
              ? lerp(a.focusAmount ?? this.state.focus.amount, b.focusAmount ?? this.state.focus.amount)
              : undefined,
        };
      }
    }
    return last;
  }

  sampleAt(timeMs = this.currentTimeMs): ThreeDStageSample {
    const safeTime = clamp(Number.isFinite(timeMs) ? timeMs : 0, 0, this.state.durationMs);
    const progress = round4(safeTime / Math.max(1, this.state.durationMs));

    const pose = this.state.enabled
      ? (this.sampleCustomKeyframes(safeTime) ?? evaluateCameraScript(this.state.script, progress))
      : {
          rotateX: 0,
          rotateY: 0,
          rotateZ: 0,
          translateX: 0,
          translateY: 0,
          translateZ: 0,
          perspective: 1200,
          scale: 1,
        };

    const tx = pose.translateX ?? 0;
    const ty = pose.translateY ?? 0;
    const tz = pose.translateZ;
    const cssTransform = `perspective(${pose.perspective}px) translate3d(${tx}px, ${ty}px, ${tz}px) rotateX(${pose.rotateX}deg) rotateY(${pose.rotateY}deg) rotateZ(${pose.rotateZ}deg) scale3d(${pose.scale}, ${pose.scale}, ${pose.scale})`;
    const matrix3d = computeStageMatrix3d({
      rotateX: pose.rotateX,
      rotateY: pose.rotateY,
      rotateZ: pose.rotateZ,
      translateX: tx,
      translateY: ty,
      translateZ: tz,
      perspective: pose.perspective,
      scale: pose.scale,
    });

    const effectiveFocusAmount = pose.focusAmount ?? this.state.focus.amount;
    const blurPx =
      this.state.enabled && this.state.focus.enabled
        ? round2(Math.max(0, effectiveFocusAmount * (1 - clamp(this.state.focus.range, 0, 1) * 0.5)))
        : 0;
    const backdropFilter = blurPx > 0 ? `blur(${blurPx}px)` : 'none';
    const safeColorway = resolveStageColorway(this.state.colorway);

    return {
      enabled: this.state.enabled,
      timeMs: safeTime,
      progress,
      rotateX: pose.rotateX,
      rotateY: pose.rotateY,
      rotateZ: pose.rotateZ,
      translateX: tx,
      translateY: ty,
      translateZ: tz,
      perspective: pose.perspective,
      scale: pose.scale,
      cssTransform,
      matrix3d,
      backdropFilter,
      backgroundCss: resolveStageBackgroundCss(this.state),
      framePalette: { ...COLORWAY_PALETTES[safeColorway] },
      focus: { ...this.state.focus },
      environment: { ...this.state.environment },
    };
  }
}

// ============================================================================
// Lightweight SVG Renderer for Canvas Board
// ============================================================================

export function renderCanvasBoardSvg(
  board: CanvasBoardController,
  opts: { width?: number; height?: number; cursorSample?: AgentCursorSample | null } = {}
): string {
  const width = Math.max(1, safeFiniteNum(opts.width, 1280));
  const height = Math.max(1, safeFiniteNum(opts.height, 800));
  const cam = board.getCamera();
  const camPanX = safeFiniteNum(cam.panX, 0);
  const camPanY = safeFiniteNum(cam.panY, 0);
  const camZoom = clamp(safeFiniteNum(cam.zoom, 1), CANVAS_MIN_ZOOM, CANVAS_MAX_ZOOM);
  const tiles = board.listTiles();
  const comments = board.listComments({ resolved: false });

  const tileSvg = tiles
    .map((tile) => {
      const tx = safeFiniteNum(tile.x, 0);
      const ty = safeFiniteNum(tile.y, 0);
      const tw = Math.max(1, safeFiniteNum(tile.width, 1));
      const th = Math.max(1, safeFiniteNum(tile.height, 1));
      const isOutline = tile.kind === 'symbol' && tile.symbolData?.look === 'outline';
      const fill = isOutline
        ? 'rgba(99,102,241,0.06)'
        : tile.renderQuality === 'low'
          ? '#1e293b'
          : '#0f172a';
      const stroke = isOutline ? '#818cf8' : tile.selected ? '#ff6b4a' : '#334155';
      const dash = isOutline ? ' stroke-dasharray="6 4"' : '';
      const header =
        tile.renderQuality !== 'low'
          ? `<text x="${tx + 10}" y="${ty - 10}" font-family="system-ui,sans-serif" font-size="13" font-weight="600" fill="#e2e8f0">${escapeXml(tile.title)}</text>`
          : '';
      return `<g data-tile-id="${escapeXml(tile.id)}" data-tile-kind="${escapeXml(tile.kind)}" data-lod="${escapeXml(tile.renderQuality)}">${header}<rect x="${tx}" y="${ty}" width="${tw}" height="${th}" rx="18" fill="${fill}" stroke="${stroke}" stroke-width="2"${dash}/></g>`;
    })
    .join('');

  const pinSvg = comments
    .map((c) => {
      const tile = board.getTile(c.tileId);
      if (!tile) return '';
      const cx = round2(
        safeFiniteNum(tile.x, 0) + safeFiniteNum(c.rect?.x, 0) + Math.max(0, safeFiniteNum(c.rect?.width, 0))
      );
      const cy = round2(safeFiniteNum(tile.y, 0) + safeFiniteNum(c.rect?.y, 0));
      return `<g data-comment-id="${escapeXml(c.id)}"><circle cx="${cx}" cy="${cy}" r="9" fill="#ff6b4a" stroke="#ffffff" stroke-width="2"/></g>`;
    })
    .join('');

  const cursorSvg = opts.cursorSample ? renderAgentCursorSvg(opts.cursorSample) : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="background:#0b1020"><g transform="translate(${camPanX},${camPanY}) scale(${camZoom})">${tileSvg}${pinSvg}</g>${cursorSvg}</svg>`;
}

// ============================================================================
// OS Touch Indicator Overlay (mode show-touches)
// ============================================================================

export interface TouchTrailPoint {
  x: number;
  y: number;
  timestamp: number;
}

export interface ActiveTouchIndicator {
  pointerId: number;
  x: number;
  y: number;
  downAt: number;
  updatedAt: number;
  releasedAt: number | null;
  pressed: boolean;
  trail: TouchTrailPoint[];
}

export interface TouchIndicatorSample {
  enabled: boolean;
  nowMs: number;
  active: ActiveTouchIndicator[];
  fading: ActiveTouchIndicator[];
}

export interface TouchIndicatorOptions {
  enabled?: boolean;
  fadeDurationMs?: number;
  maxTrailPoints?: number;
}

export class TouchIndicatorController {
  private enabled: boolean;
  private readonly fadeDurationMs: number;
  private readonly maxTrailPoints: number;
  private readonly touches = new Map<number, ActiveTouchIndicator>();

  constructor(options: TouchIndicatorOptions = {}) {
    this.enabled = Boolean(options.enabled);
    this.fadeDurationMs = Math.max(40, safeFiniteNum(options.fadeDurationMs, 280));
    this.maxTrailPoints = Math.max(2, Math.floor(safeFiniteNum(options.maxTrailPoints, 18)));
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): boolean {
    this.enabled = Boolean(enabled);
    if (!this.enabled) {
      this.touches.clear();
    }
    return this.enabled;
  }

  getFadeDurationMs(): number {
    return this.fadeDurationMs;
  }

  pointerDown(pointerId: number, x: number, y: number, nowMs = Date.now()): void {
    if (!this.enabled) return;
    const sx = round2(safeFiniteNum(x, 0));
    const sy = round2(safeFiniteNum(y, 0));
    const ts = safeFiniteNum(nowMs, Date.now());
    this.touches.set(pointerId, {
      pointerId,
      x: sx,
      y: sy,
      downAt: ts,
      updatedAt: ts,
      releasedAt: null,
      pressed: true,
      trail: [{ x: sx, y: sy, timestamp: ts }],
    });
  }

  pointerMove(pointerId: number, x: number, y: number, nowMs = Date.now()): void {
    if (!this.enabled) return;
    const existing = this.touches.get(pointerId);
    if (!existing || !existing.pressed) return;
    const sx = round2(safeFiniteNum(x, existing.x));
    const sy = round2(safeFiniteNum(y, existing.y));
    const ts = safeFiniteNum(nowMs, Date.now());
    existing.x = sx;
    existing.y = sy;
    existing.updatedAt = ts;
    const last = existing.trail[existing.trail.length - 1];
    if (!last || Math.hypot(sx - last.x, sy - last.y) >= 1.5) {
      existing.trail.push({ x: sx, y: sy, timestamp: ts });
      if (existing.trail.length > this.maxTrailPoints) {
        existing.trail.splice(0, existing.trail.length - this.maxTrailPoints);
      }
    }
  }

  pointerUp(pointerId: number, x?: number, y?: number, nowMs = Date.now()): void {
    const existing = this.touches.get(pointerId);
    if (!existing) return;
    const ts = safeFiniteNum(nowMs, Date.now());
    if (x !== undefined && Number.isFinite(x)) existing.x = round2(x);
    if (y !== undefined && Number.isFinite(y)) existing.y = round2(y);
    existing.pressed = false;
    existing.updatedAt = ts;
    existing.releasedAt = ts;
  }

  pointerCancel(pointerId: number, nowMs = Date.now()): void {
    this.pointerUp(pointerId, undefined, undefined, nowMs);
  }

  clear(): void {
    this.touches.clear();
  }

  prune(nowMs = Date.now()): void {
    const ts = safeFiniteNum(nowMs, Date.now());
    for (const [id, touch] of this.touches.entries()) {
      if (touch.releasedAt !== null && ts - touch.releasedAt >= this.fadeDurationMs) {
        this.touches.delete(id);
      }
    }
  }

  hasVisibleTouches(nowMs = Date.now()): boolean {
    this.prune(nowMs);
    return this.enabled && this.touches.size > 0;
  }

  sample(nowMs = Date.now()): TouchIndicatorSample {
    const ts = safeFiniteNum(nowMs, Date.now());
    this.prune(ts);
    const active: ActiveTouchIndicator[] = [];
    const fading: ActiveTouchIndicator[] = [];
    if (this.enabled) {
      for (const touch of this.touches.values()) {
        const copy: ActiveTouchIndicator = {
          ...touch,
          trail: touch.trail.map((pt) => ({ ...pt })),
        };
        if (touch.pressed) {
          active.push(copy);
        } else {
          fading.push(copy);
        }
      }
    }
    return {
      enabled: this.enabled,
      nowMs: ts,
      active,
      fading,
    };
  }
}

export function renderTouchIndicatorsSvg(
  sample: TouchIndicatorSample,
  opts: { width?: number; height?: number; fadeDurationMs?: number; innerOnly?: boolean } = {}
): string {
  const width = Math.max(1, safeFiniteNum(opts.width, 402));
  const height = Math.max(1, safeFiniteNum(opts.height, 874));
  const fadeDurationMs = Math.max(40, safeFiniteNum(opts.fadeDurationMs, 280));
  const allTouches = [...sample.fading, ...sample.active];

  const markup = allTouches
    .map((touch) => {
      const fadeProgress =
        touch.releasedAt === null
          ? 0
          : clamp((sample.nowMs - touch.releasedAt) / fadeDurationMs, 0, 1);
      const opacity = round4(1 - fadeProgress);
      if (opacity <= 0.01) return '';
      const scale = touch.pressed ? 0.88 : round4(1 + fadeProgress * 0.28);
      const outerR = round2(22 * scale);
      const innerR = round2(9.5 * (touch.pressed ? 0.92 : 1));
      const trailMarkup =
        touch.trail.length > 1
          ? `<polyline points="${touch.trail.map((pt) => `${pt.x},${pt.y}`).join(' ')}" fill="none" stroke="rgba(255,255,255,${round4(opacity * 0.52)})" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`
          : '';
      return `<g data-touch-id="${touch.pointerId}" data-pressed="${touch.pressed ? 'true' : 'false'}" opacity="${opacity}">${trailMarkup}<circle cx="${touch.x}" cy="${touch.y}" r="${outerR}" fill="rgba(255,255,255,0.22)" stroke="rgba(15,23,42,0.55)" stroke-width="2"/><circle cx="${touch.x}" cy="${touch.y}" r="${round2(outerR - 1.5)}" fill="none" stroke="rgba(255,255,255,0.92)" stroke-width="2"/><circle cx="${touch.x}" cy="${touch.y}" r="${innerR}" fill="rgba(255,255,255,0.88)" stroke="rgba(15,23,42,0.38)" stroke-width="1"/></g>`;
    })
    .join('');

  if (opts.innerOnly) {
    return markup;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" data-show-touches="${sample.enabled ? 'true' : 'false'}">${markup}</svg>`;
}

// ============================================================================
// 3D Stage Mode Patch & Live DOM Application (mode three)
// ============================================================================

export interface ThreeDStageModePatch {
  enabled?: boolean;
  tiltX?: number;
  tiltY?: number;
  zoom?: number;
  environment?: string;
  shadows?: boolean;
  script?: StageCameraScript;
  background?: StageBackground;
  colorway?: StageColorway;
}

function mapEnvToStageBackground(env?: string): StageBackground | undefined {
  if (!env) return undefined;
  const normalized = env.trim().toLowerCase();
  if (normalized === 'obsidian' || normalized === 'dark' || normalized === 'studio') return 'obsidian';
  if (normalized === 'sunset' || normalized === 'gradient-sunset') return 'gradient-sunset';
  if (normalized === 'ocean' || normalized === 'gradient-ocean') return 'gradient-ocean';
  if (normalized === 'cyclorama' || normalized === 'light') return 'cyclorama';
  if (normalized === 'white' || normalized === 'white-backdrop') return 'white-backdrop';
  if (normalized === 'room') return 'room';
  return undefined;
}

export function applyThreeDStageModePatch(
  controller: ThreeDStageController,
  patch: ThreeDStageModePatch
): ThreeDStageSample {
  const statePatch: Partial<ThreeDStageState> = {};
  if (patch.enabled !== undefined) statePatch.enabled = Boolean(patch.enabled);
  if (patch.colorway !== undefined) statePatch.colorway = patch.colorway;
  if (patch.script !== undefined) statePatch.script = patch.script;
  const mappedBg = patch.background ?? mapEnvToStageBackground(patch.environment);
  if (mappedBg !== undefined) statePatch.background = mappedBg;
  if (patch.environment !== undefined) {
    statePatch.environment = {
      ...controller.getState().environment,
      enabled: patch.environment !== 'none' && patch.environment !== 'off',
      shape: patch.environment,
    };
  }
  controller.setState(statePatch);

  const hasExplicitPose =
    patch.tiltX !== undefined || patch.tiltY !== undefined || patch.zoom !== undefined;
  if (hasExplicitPose && controller.getState().enabled) {
    const current = controller.sampleAt();
    const rotateX = patch.tiltX !== undefined && Number.isFinite(patch.tiltX)
      ? clamp(patch.tiltX, -60, 60)
      : current.rotateX || 10;
    const rotateY = patch.tiltY !== undefined && Number.isFinite(patch.tiltY)
      ? clamp(patch.tiltY, -60, 60)
      : current.rotateY || -18;
    const scale = patch.zoom !== undefined && Number.isFinite(patch.zoom)
      ? clamp(patch.zoom, 0.4, 2.0)
      : current.scale || 0.94;
    controller.loadTimeline({
      durationMs: controller.getState().durationMs,
      keyframes: [
        {
          timeMs: 0,
          rotateX: round2(rotateX),
          rotateY: round2(rotateY),
          rotateZ: round2(clamp(rotateY * 0.08, -8, 8)),
          translateX: 0,
          translateY: 0,
          translateZ: 0,
          perspective: 1200,
          scale: round2(scale),
        },
      ],
    });
  } else if (patch.enabled === false) {
    controller.resetPose();
  }

  return controller.sampleAt();
}

export function applyThreeDStageToElement(
  bezelEl: HTMLElement | null,
  stageEl: HTMLElement | null,
  sample: ThreeDStageSample,
  opts: { shadows?: boolean } = {}
): void {
  const shadowsEnabled = opts.shadows !== false;
  if (sample.enabled) {
    if (bezelEl) {
      bezelEl.dataset.threeD = 'true';
      bezelEl.style.transform = sample.cssTransform;
      bezelEl.style.transformStyle = 'preserve-3d';
      bezelEl.style.borderColor = sample.framePalette.rim;
      if (shadowsEnabled) {
        const shadowX = round2(-sample.rotateY * 1.4);
        const shadowY = round2(26 + Math.abs(sample.rotateX) * 1.2);
        const edgeX = round2(sample.rotateY >= 0 ? -4 : 4);
        bezelEl.style.boxShadow =
          `${edgeX}px 3px 0 0 ${sample.framePalette.rim}, ` +
          `inset 0 1px 0 0 ${sample.framePalette.highlight}, ` +
          `${shadowX}px ${shadowY}px 64px -8px ${sample.framePalette.shadow}`;
      } else {
        bezelEl.style.boxShadow = `inset 0 1px 0 0 ${sample.framePalette.highlight}`;
      }
    }
    if (stageEl) {
      stageEl.dataset.threeD = 'true';
      stageEl.style.perspective = `${sample.perspective}px`;
      stageEl.style.background = sample.backgroundCss;
    }
  } else {
    if (bezelEl) {
      delete bezelEl.dataset.threeD;
      bezelEl.style.transform = '';
      bezelEl.style.transformStyle = '';
      bezelEl.style.borderColor = '';
      bezelEl.style.boxShadow = '';
    }
    if (stageEl) {
      delete stageEl.dataset.threeD;
      stageEl.style.perspective = '';
      stageEl.style.background = '';
    }
  }
}
