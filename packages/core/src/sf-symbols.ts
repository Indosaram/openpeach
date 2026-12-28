/**
 * @openpeach/core — Expanded SF Symbols Vector Registry (175+ Clean-Room SVG Symbols)
 *
 * Pure TypeScript (zero Node/Bun-specific imports) providing 175+ high-frequency
 * iOS SF Symbols as clean-room SVG vector paths with multi-layer definitions for
 * monochrome, hierarchical, palette, and multicolor rendering across Skia,
 * browser CanvasKit, and the native C++ compositor without proprietary Apple fonts.
 */

export type SfSymbolLayerRole = 'primary' | 'secondary' | 'tertiary';

export type SfSymbolRenderingMode =
  | 'monochrome'
  | 'hierarchical'
  | 'palette'
  | 'multicolor';

export interface SfSymbolVectorLayer {
  path: string;
  fillRule?: 'nonzero' | 'evenodd';
  role: SfSymbolLayerRole;
  multicolorDefault?: string;
  opacity?: number;
}

export interface SfSymbolVectorSpec {
  name: string;
  path: string;
  viewBox: { width: number; height: number };
  fillRule?: 'nonzero' | 'evenodd';
  layers?: SfSymbolVectorLayer[];
}

export interface ResolvedSfSymbolLayer {
  path: string;
  fillRule: 'nonzero' | 'evenodd';
  color: string;
  opacity: number;
  role: SfSymbolLayerRole;
}

const VB24 = { width: 24, height: 24 } as const;

function sym(
  name: string,
  path: string,
  fillRule: 'nonzero' | 'evenodd' = 'nonzero',
  viewBox: { width: number; height: number } = VB24
): SfSymbolVectorSpec {
  return {
    name,
    path,
    viewBox: { width: viewBox.width, height: viewBox.height },
    fillRule,
  };
}

function multiSym(
  name: string,
  layers: SfSymbolVectorLayer[],
  fallbackFillRule: 'nonzero' | 'evenodd' = 'nonzero',
  viewBox: { width: number; height: number } = VB24,
  combinedPath?: string
): SfSymbolVectorSpec {
  return {
    name,
    path: combinedPath ?? layers.map((l) => l.path).join(' '),
    viewBox: { width: viewBox.width, height: viewBox.height },
    fillRule: fallbackFillRule,
    layers,
  };
}

// Reusable clean-room weather & badge geometric primitives (24x24 viewBox)
const P_CLOUD_FULL =
  'M6.8 18.8 H18.2 C20.4 18.8 22 17.1 22 15 C22 13 20.5 11.4 18.6 11.2 C18.2 7.8 15.3 5.2 11.8 5.2 C8.5 5.2 5.8 7.5 5.2 10.7 C3.3 11.2 2 12.9 2 15 C2 17.1 3.7 18.8 6.8 18.8 Z';
const P_CLOUD_UPPER =
  'M6.6 14.4 H17.8 C19.8 14.4 21.4 12.9 21.4 10.9 C21.4 9.1 20.1 7.6 18.3 7.4 C17.9 4.5 15.4 2.4 12.3 2.4 C9.4 2.4 7 4.4 6.4 7.1 C4.6 7.4 3.2 8.9 3.2 10.8 C3.2 12.8 4.7 14.4 6.6 14.4 Z';
const P_CLOUD_OUTLINE =
  'M6.8 18.8 H18.2 C20.4 18.8 22 17.1 22 15 C22 13 20.5 11.4 18.6 11.2 C18.2 7.8 15.3 5.2 11.8 5.2 C8.5 5.2 5.8 7.5 5.2 10.7 C3.3 11.2 2 12.9 2 15 C2 17.1 3.7 18.8 6.8 18.8 Z ' +
  'M6.8 16.8 C4.9 16.8 4 15.9 4 14.9 C4 13.7 4.8 12.7 6.1 12.5 L7.1 12.3 L7.2 11.2 C7.6 8.9 9.5 7.2 11.8 7.2 C14.4 7.2 16.4 9.2 16.6 11.8 L16.7 13.1 L18.1 13.2 C19.2 13.3 20 14 20 15 C20 16 19.2 16.8 18.2 16.8 Z';
const P_SUN_PEEK =
  'M15.8 5.4 C14.1 5.4 12.7 6.8 12.7 8.5 C12.7 10.2 14.1 11.6 15.8 11.6 C17.5 11.6 18.9 10.2 18.9 8.5 C18.9 6.8 17.5 5.4 15.8 5.4 Z ' +
  'M15.2 2.2 H16.4 V4.2 H15.2 Z M20.2 7.9 H22.2 V9.1 H20.2 Z ' +
  'M18.9 4.5 L20.3 3.1 L21.2 4.0 L19.8 5.4 Z M11.3 4.0 L12.2 3.1 L13.6 4.5 L12.7 5.4 Z M19.1 11.2 L20.5 12.6 L19.6 13.5 L18.2 12.1 Z';
const P_MOON_PEEK =
  'M17.4 2.5 C14.4 2.5 12.1 4.9 12.1 7.9 C12.1 10.9 14.5 13.2 17.5 13.2 C19.5 13.2 21.2 12.1 22.1 10.5 C21.2 10.8 20.3 10.9 19.3 10.7 C16.9 10.2 15.3 7.9 15.7 5.5 C15.9 4.3 16.5 3.3 17.4 2.5 Z';
const P_RAIN_3 =
  'M7.4 16.0 L6.0 20.2 C5.8 20.8 6.2 21.4 6.8 21.5 C7.4 21.6 7.9 21.2 8.1 20.6 L9.4 16.4 C9.6 15.8 9.2 15.3 8.6 15.2 C8.0 15.1 7.6 15.4 7.4 16.0 Z ' +
  'M11.6 16.4 L10.2 21.2 C10.0 21.8 10.4 22.4 11.0 22.5 C11.6 22.6 12.1 22.2 12.3 21.6 L13.6 16.8 C13.8 16.2 13.4 15.7 12.8 15.6 C12.2 15.5 11.8 15.8 11.6 16.4 Z ' +
  'M15.8 16.0 L14.4 20.2 C14.2 20.8 14.6 21.4 15.2 21.5 C15.8 21.6 16.3 21.2 16.5 20.6 L17.8 16.4 C18.0 15.8 17.6 15.3 17.0 15.2 C16.4 15.1 16.0 15.4 15.8 16.0 Z';
const P_RAIN_HEAVY =
  P_RAIN_3 +
  ' M5.2 17.2 L4.2 20.0 C4.0 20.5 4.3 21.0 4.8 21.1 C5.3 21.2 5.8 20.9 5.9 20.4 L6.8 17.6 C7.0 17.1 6.7 16.6 6.2 16.5 C5.7 16.4 5.4 16.7 5.2 17.2 Z ' +
  'M18.2 17.2 L17.2 20.0 C17.0 20.5 17.3 21.0 17.8 21.1 C18.3 21.2 18.8 20.9 18.9 20.4 L19.8 17.6 C20.0 17.1 19.7 16.6 19.2 16.5 C18.7 16.4 18.4 16.7 18.2 17.2 Z';
const P_DRIZZLE =
  'M7.8 16.2 C7.1 16.2 6.6 16.8 6.6 17.5 C6.6 18.2 7.1 18.7 7.8 18.7 C8.5 18.7 9.0 18.2 9.0 17.5 C9.0 16.8 8.5 16.2 7.8 16.2 Z ' +
  'M12.2 18.2 C11.5 18.2 11.0 18.8 11.0 19.5 C11.0 20.2 11.5 20.7 12.2 20.7 C12.9 20.7 13.4 20.2 13.4 19.5 C13.4 18.8 12.9 18.2 12.2 18.2 Z ' +
  'M16.2 16.2 C15.5 16.2 15.0 16.8 15.0 17.5 C15.0 18.2 15.5 18.7 16.2 18.7 C16.9 18.7 17.4 18.2 17.4 17.5 C17.4 16.8 16.9 16.2 16.2 16.2 Z';
const P_BOLT_SMALL =
  'M12.4 14.6 L8.6 19.6 H11.6 L10.6 23.2 L15.8 17.6 H12.7 L13.8 14.6 Z';
const P_SNOW_DOTS =
  'M7.6 16.4 C6.8 16.4 6.2 17.0 6.2 17.8 C6.2 18.6 6.8 19.2 7.6 19.2 C8.4 19.2 9.0 18.6 9.0 17.8 C9.0 17.0 8.4 16.4 7.6 16.4 Z ' +
  'M12.0 18.6 C11.2 18.6 10.6 19.2 10.6 20.0 C10.6 20.8 11.2 21.4 12.0 21.4 C12.8 21.4 13.4 20.8 13.4 20.0 C13.4 19.2 12.8 18.6 12.0 18.6 Z ' +
  'M16.4 16.4 C15.6 16.4 15.0 17.0 15.0 17.8 C15.0 18.6 15.6 19.2 16.4 19.2 C17.2 19.2 17.8 18.6 17.8 17.8 C17.8 17.0 17.2 16.4 16.4 16.4 Z ' +
  'M9.8 20.2 C9.2 20.2 8.7 20.7 8.7 21.3 C8.7 21.9 9.2 22.4 9.8 22.4 C10.4 22.4 10.9 21.9 10.9 21.3 C10.9 20.7 10.4 20.2 9.8 20.2 Z ' +
  'M14.4 20.2 C13.8 20.2 13.3 20.7 13.3 21.3 C13.3 21.9 13.8 22.4 14.4 22.4 C15.0 22.4 15.5 21.9 15.5 21.3 C15.5 20.7 15.0 20.2 14.4 20.2 Z';
const P_FOG_LINES =
  'M4 16.4 H20 C20.6 16.4 21 16.8 21 17.4 C21 18.0 20.6 18.4 20 18.4 H4 C3.4 18.4 3 18.0 3 17.4 C3 16.8 3.4 16.4 4 16.4 Z ' +
  'M6 19.8 H18 C18.6 19.8 19 20.2 19 20.8 C19 21.4 18.6 21.8 18 21.8 H6 C5.4 21.8 5 21.4 5 20.8 C5 20.2 5.4 19.8 6 19.8 Z';
const P_CIRCLE_20 =
  'M12 2 C6.48 2 2 6.48 2 12 C2 17.52 6.48 22 12 22 C17.52 22 22 17.52 22 12 C22 6.48 17.52 2 12 2 Z';
const P_CIRCLE_RING =
  'M12 2 C6.48 2 2 6.48 2 12 C2 17.52 6.48 22 12 22 C17.52 22 22 17.52 22 12 C22 6.48 17.52 2 12 2 Z ' +
  'M12 4 C16.42 4 20 7.58 20 12 C20 16.42 16.42 20 12 20 C7.58 20 4 16.42 4 12 C4 7.58 7.58 4 12 4 Z';

/**
 * Expanded registry of 175+ high-frequency iOS SF Symbols as crisp SVG paths.
 * Existing status-bar & chrome paths from `ios-chrome.ts` are preserved verbatim.
 */
export const SF_SYMBOL_VECTOR_PATHS: Record<string, SfSymbolVectorSpec> = {
  // ── Navigation & Controls ──────────────────────────────────────────────────
  'chevron.left': sym(
    'chevron.left',
    'M8.8 1.2 L7.5 0 L0.8 6.5 L7.5 13 L8.8 11.8 L3.4 6.5 Z',
    'nonzero',
    { width: 10, height: 13 }
  ),
  'chevron.right': sym(
    'chevron.right',
    'M1.2 1.2 L2.5 0 L9.2 6.5 L2.5 13 L1.2 11.8 L6.6 6.5 Z',
    'nonzero',
    { width: 10, height: 13 }
  ),
  'chevron.backward': sym(
    'chevron.backward',
    'M15.4 4.2 L14 2.8 L5.8 11 L4.8 12 L5.8 13 L14 21.2 L15.4 19.8 L7.6 12 Z'
  ),
  'chevron.forward': sym(
    'chevron.forward',
    'M8.6 4.2 L10 2.8 L18.2 11 L19.2 12 L18.2 13 L10 21.2 L8.6 19.8 L16.4 12 Z'
  ),
  'chevron.up': sym(
    'chevron.up',
    'M5.4 15.6 L4 14.2 L12 6.2 L20 14.2 L18.6 15.6 L12 9 Z'
  ),
  'chevron.down': sym(
    'chevron.down',
    'M5.4 8.4 L4 9.8 L12 17.8 L20 9.8 L18.6 8.4 L12 15 Z'
  ),
  'chevron.up.chevron.down': sym(
    'chevron.up.chevron.down',
    'M7.4 10.0 L6 8.6 L12 2.6 L18 8.6 L16.6 10.0 L12 5.4 Z ' +
      'M7.4 14.0 L6 15.4 L12 21.4 L18 15.4 L16.6 14.0 L12 18.6 Z'
  ),
  'chevron.right.circle': sym(
    'chevron.right.circle',
    P_CIRCLE_RING + ' M10.2 7.6 L14.6 12 L10.2 16.4 L8.8 15 L11.8 12 L8.8 9 Z',
    'evenodd'
  ),
  'chevron.right.circle.fill': multiSym(
    'chevron.right.circle.fill',
    [
      { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#0A84FF' },
      {
        path: 'M10.2 7.6 L14.6 12 L10.2 16.4 L8.8 15 L11.8 12 L8.8 9 Z',
        role: 'primary',
        multicolorDefault: '#FFFFFF',
      },
    ],
    'evenodd',
    VB24,
    P_CIRCLE_20 + ' M10.2 7.6 L14.6 12 L10.2 16.4 L8.8 15 L11.8 12 L8.8 9 Z'
  ),
  'arrow.left': sym(
    'arrow.left',
    'M11.7 4.3 L10.3 2.9 L2.6 10.6 L2 12 L2.6 13.4 L10.3 21.1 L11.7 19.7 L5.8 13.8 H21 V10.2 H5.8 Z'
  ),
  'arrow.right': sym(
    'arrow.right',
    'M12.3 4.3 L13.7 2.9 L21.4 10.6 L22 12 L21.4 13.4 L13.7 21.1 L12.3 19.7 L18.2 13.8 H3 V10.2 H18.2 Z'
  ),
  'arrow.up': sym(
    'arrow.up',
    'M4.3 11.7 L2.9 10.3 L10.6 2.6 L12 2 L13.4 2.6 L21.1 10.3 L19.7 11.7 L13.8 5.8 V21 H10.2 V5.8 Z'
  ),
  'arrow.down': sym(
    'arrow.down',
    'M4.3 12.3 L2.9 13.7 L10.6 21.4 L12 22 L13.4 21.4 L21.1 13.7 L19.7 12.3 L13.8 18.2 V3 H10.2 V18.2 Z'
  ),
  'arrow.up.right': sym(
    'arrow.up.right',
    'M7 5 H19 V17 H17 V8.4 L6.4 19 L5 17.6 L15.6 7 H7 Z'
  ),
  'arrow.clockwise': sym(
    'arrow.clockwise',
    'M17.6 6.4 C16.1 4.9 14.1 4 12 4 C7.58 4 4 7.58 4 12 C4 16.42 7.58 20 12 20 C15.7 20 18.8 17.5 19.7 14 H17.6 C16.8 16.3 14.6 18 12 18 C8.69 18 6 15.31 6 12 C6 8.69 8.69 6 12 6 C13.66 6 15.14 6.69 16.22 7.78 L13.5 10.5 H20 V4 Z'
  ),
  'arrow.counterclockwise': sym(
    'arrow.counterclockwise',
    'M6.4 6.4 C7.9 4.9 9.9 4 12 4 C16.42 4 20 7.58 20 12 C20 16.42 16.42 20 12 20 C8.3 20 5.2 17.5 4.3 14 H6.4 C7.2 16.3 9.4 18 12 18 C15.31 18 18 15.31 18 12 C18 8.69 15.31 6 12 6 C10.34 6 8.86 6.69 7.78 7.78 L10.5 10.5 H4 V4 Z'
  ),
  'arrow.uturn.backward': sym(
    'arrow.uturn.backward',
    'M9.4 4.6 L8 3.2 L3 8.2 L8 13.2 L9.4 11.8 L6.8 9.2 H14.5 C16.98 9.2 19 11.22 19 13.7 C19 16.18 16.98 18.2 14.5 18.2 H6 V20.2 H14.5 C18.09 20.2 21 17.29 21 13.7 C21 10.11 18.09 7.2 14.5 7.2 H6.8 Z'
  ),
  'arrow.uturn.forward': sym(
    'arrow.uturn.forward',
    'M14.6 4.6 L16 3.2 L21 8.2 L16 13.2 L14.6 11.8 L17.2 9.2 H9.5 C7.02 9.2 5 11.22 5 13.7 C5 16.18 7.02 18.2 9.5 18.2 H18 V20.2 H9.5 C5.91 20.2 3 17.29 3 13.7 C3 10.11 5.91 7.2 9.5 7.2 H17.2 Z'
  ),
  'arrow.down.circle': sym(
    'arrow.down.circle',
    P_CIRCLE_RING + ' M11 7 H13 V13.6 L15.6 11 L17 12.4 L12 17.4 L7 12.4 L8.4 11 L11 13.6 Z',
    'evenodd'
  ),
  'arrow.down.circle.fill': multiSym(
    'arrow.down.circle.fill',
    [
      { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#0A84FF' },
      {
        path: 'M11 7 H13 V13.6 L15.6 11 L17 12.4 L12 17.4 L7 12.4 L8.4 11 L11 13.6 Z',
        role: 'primary',
        multicolorDefault: '#FFFFFF',
      },
    ],
    'evenodd',
    VB24,
    P_CIRCLE_20 + ' M11 7 H13 V13.6 L15.6 11 L17 12.4 L12 17.4 L7 12.4 L8.4 11 L11 13.6 Z'
  ),
  'arrow.up.circle.fill': multiSym(
    'arrow.up.circle.fill',
    [
      { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#0A84FF' },
      {
        path: 'M11 17 H13 V10.4 L15.6 13 L17 11.6 L12 6.6 L7 11.6 L8.4 13 L11 10.4 Z',
        role: 'primary',
        multicolorDefault: '#FFFFFF',
      },
    ],
    'evenodd',
    VB24,
    P_CIRCLE_20 + ' M11 17 H13 V10.4 L15.6 13 L17 11.6 L12 6.6 L7 11.6 L8.4 13 L11 10.4 Z'
  ),
  'sidebar.left': sym(
    'sidebar.left',
    'M3 4.5 C3 3.7 3.7 3 4.5 3 H19.5 C20.3 3 21 3.7 21 4.5 V19.5 C21 20.3 20.3 21 19.5 21 H4.5 C3.7 21 3 20.3 3 19.5 Z ' +
      'M5 5 V19 H9 V5 Z M11 5 V19 H19 V5 Z',
    'evenodd'
  ),
  'sidebar.right': sym(
    'sidebar.right',
    'M3 4.5 C3 3.7 3.7 3 4.5 3 H19.5 C20.3 3 21 3.7 21 4.5 V19.5 C21 20.3 20.3 21 19.5 21 H4.5 C3.7 21 3 20.3 3 19.5 Z ' +
      'M5 5 V19 H13 V5 Z M15 5 V19 H19 V5 Z',
    'evenodd'
  ),
  'line.3.horizontal': sym(
    'line.3.horizontal',
    'M3 5.5 H21 V7.5 H3 Z M3 11 H21 V13 H3 Z M3 16.5 H21 V18.5 H3 Z'
  ),
  'line.3.horizontal.decrease.circle': sym(
    'line.3.horizontal.decrease.circle',
    P_CIRCLE_RING + ' M7 8.5 H17 V10.1 H7 Z M8.8 11.5 H15.2 V13.1 H8.8 Z M10.5 14.5 H13.5 V16.1 H10.5 Z',
    'evenodd'
  ),
  'slider.horizontal.3': sym(
    'slider.horizontal.3',
    'M3 6 H7 V8 H3 Z M11 6 H21 V8 H11 Z M9 4.5 C10.38 4.5 11.5 5.62 11.5 7 C11.5 8.38 10.38 9.5 9 9.5 C7.62 9.5 6.5 8.38 6.5 7 C6.5 5.62 7.62 4.5 9 4.5 Z ' +
      'M3 11 H13 V13 H3 Z M17 11 H21 V13 H17 Z M15 9.5 C16.38 9.5 17.5 10.62 17.5 12 C17.5 13.38 16.38 14.5 15 14.5 C13.62 14.5 12.5 13.38 12.5 12 C12.5 10.62 13.62 9.5 15 9.5 Z ' +
      'M3 16 H8 V18 H3 Z M12 16 H21 V18 H12 Z M10 14.5 C11.38 14.5 12.5 15.62 12.5 17 C12.5 18.38 11.38 19.5 10 19.5 C8.62 19.5 7.5 18.38 7.5 17 C7.5 15.62 8.62 14.5 10 14.5 Z'
  ),
  'list.bullet': sym(
    'list.bullet',
    'M4.2 5.5 C3.4 5.5 2.8 6.1 2.8 6.9 C2.8 7.7 3.4 8.3 4.2 8.3 C5.0 8.3 5.6 7.7 5.6 6.9 C5.6 6.1 5.0 5.5 4.2 5.5 Z M8 6 H21 V7.8 H8 Z ' +
      'M4.2 10.6 C3.4 10.6 2.8 11.2 2.8 12 C2.8 12.8 3.4 13.4 4.2 13.4 C5.0 13.4 5.6 12.8 5.6 12 C5.6 11.2 5.0 10.6 4.2 10.6 Z M8 11.1 H21 V12.9 H8 Z ' +
      'M4.2 15.7 C3.4 15.7 2.8 16.3 2.8 17.1 C2.8 17.9 3.4 18.5 4.2 18.5 C5.0 18.5 5.6 17.9 5.6 17.1 C5.6 16.3 5.0 15.7 4.2 15.7 Z M8 16.2 H21 V18 H8 Z'
  ),
  'list.dash': sym(
    'list.dash',
    'M3 6 H6 V7.8 H3 Z M8 6 H21 V7.8 H8 Z M3 11.1 H6 V12.9 H3 Z M8 11.1 H21 V12.9 H8 Z M3 16.2 H6 V18 H3 Z M8 16.2 H21 V18 H8 Z'
  ),
  checklist: sym(
    'checklist',
    'M4.5 7.4 L3.2 6.1 L2.1 7.2 L4.5 9.6 L8.5 5.6 L7.4 4.5 Z M10 6.2 H21 V8 H10 Z ' +
      'M4.5 12.8 L3.2 11.5 L2.1 12.6 L4.5 15 L8.5 11 L7.4 9.9 Z M10 11.6 H21 V13.4 H10 Z ' +
      'M10 17 H21 V18.8 H10 Z M3.2 17 H7.5 V18.8 H3.2 Z'
  ),
  'ellipsis.circle': sym(
    'ellipsis.circle',
    P_CIRCLE_RING +
      ' M7.6 10.7 C6.9 10.7 6.3 11.3 6.3 12 C6.3 12.7 6.9 13.3 7.6 13.3 C8.3 13.3 8.9 12.7 8.9 12 C8.9 11.3 8.3 10.7 7.6 10.7 Z ' +
      'M12 10.7 C11.3 10.7 10.7 11.3 10.7 12 C10.7 12.7 11.3 13.3 12 13.3 C12.7 13.3 13.3 12.7 13.3 12 C13.3 11.3 12.7 10.7 12 10.7 Z ' +
      'M16.4 10.7 C15.7 10.7 15.1 11.3 15.1 12 C15.1 12.7 15.7 13.3 16.4 13.3 C17.1 13.3 17.7 12.7 17.7 12 C17.7 11.3 17.1 10.7 16.4 10.7 Z',
    'evenodd'
  ),
  'ellipsis.circle.fill': multiSym(
    'ellipsis.circle.fill',
    [
      { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#0A84FF' },
      {
        path:
          'M7.6 10.7 C6.9 10.7 6.3 11.3 6.3 12 C6.3 12.7 6.9 13.3 7.6 13.3 C8.3 13.3 8.9 12.7 8.9 12 C8.9 11.3 8.3 10.7 7.6 10.7 Z ' +
          'M12 10.7 C11.3 10.7 10.7 11.3 10.7 12 C10.7 12.7 11.3 13.3 12 13.3 C12.7 13.3 13.3 12.7 13.3 12 C13.3 11.3 12.7 10.7 12 10.7 Z ' +
          'M16.4 10.7 C15.7 10.7 15.1 11.3 15.1 12 C15.1 12.7 15.7 13.3 16.4 13.3 C17.1 13.3 17.7 12.7 17.7 12 C17.7 11.3 17.1 10.7 16.4 10.7 Z',
        role: 'primary',
        multicolorDefault: '#FFFFFF',
      },
    ],
    'evenodd',
    VB24,
    P_CIRCLE_20 +
      ' M7.6 10.7 C6.9 10.7 6.3 11.3 6.3 12 C6.3 12.7 6.9 13.3 7.6 13.3 C8.3 13.3 8.9 12.7 8.9 12 C8.9 11.3 8.3 10.7 7.6 10.7 Z ' +
      'M12 10.7 C11.3 10.7 10.7 11.3 10.7 12 C10.7 12.7 11.3 13.3 12 13.3 C12.7 13.3 13.3 12.7 13.3 12 C13.3 11.3 12.7 10.7 12 10.7 Z ' +
      'M16.4 10.7 C15.7 10.7 15.1 11.3 15.1 12 C15.1 12.7 15.7 13.3 16.4 13.3 C17.1 13.3 17.7 12.7 17.7 12 C17.7 11.3 17.1 10.7 16.4 10.7 Z'
  ),
  xmark: sym(
    'xmark',
    'M5.2 4 L12 10.8 L18.8 4 L20 5.2 L13.2 12 L20 18.8 L18.8 20 L12 13.2 L5.2 20 L4 18.8 L10.8 12 L4 5.2 Z'
  ),
  'xmark.circle': sym(
    'xmark.circle',
    P_CIRCLE_RING +
      ' M8.7 7.3 L12 10.6 L15.3 7.3 L16.7 8.7 L13.4 12 L16.7 15.3 L15.3 16.7 L12 13.4 L8.7 16.7 L7.3 15.3 L10.6 12 L7.3 8.7 Z',
    'evenodd'
  ),
  'xmark.circle.fill': multiSym(
    'xmark.circle.fill',
    [
      { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#FF3B30' },
      {
        path: 'M8.7 7.3 L12 10.6 L15.3 7.3 L16.7 8.7 L13.4 12 L16.7 15.3 L15.3 16.7 L12 13.4 L8.7 16.7 L7.3 15.3 L10.6 12 L7.3 8.7 Z',
        role: 'primary',
        multicolorDefault: '#FFFFFF',
      },
    ],
    'evenodd',
    VB24,
    P_CIRCLE_20 +
      ' M8.7 7.3 L12 10.6 L15.3 7.3 L16.7 8.7 L13.4 12 L16.7 15.3 L15.3 16.7 L12 13.4 L8.7 16.7 L7.3 15.3 L10.6 12 L7.3 8.7 Z'
  ),
  plus: sym('plus', 'M11 2 H13 V11 H22 V13 H13 V22 H11 V13 H2 V11 H11 Z'),
  'plus.circle': sym(
    'plus.circle',
    P_CIRCLE_RING + ' M11 7 H13 V11 H17 V13 H13 V17 H11 V13 H7 V11 H11 Z',
    'evenodd'
  ),
  'plus.circle.fill': multiSym(
    'plus.circle.fill',
    [
      { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#34C759' },
      {
        path: 'M11 7 H13 V11 H17 V13 H13 V17 H11 V13 H7 V11 H11 Z',
        role: 'primary',
        multicolorDefault: '#FFFFFF',
      },
    ],
    'evenodd',
    VB24,
    P_CIRCLE_20 + ' M11 7 H13 V11 H17 V13 H13 V17 H11 V13 H7 V11 H11 Z'
  ),
  minus: sym('minus', 'M2 11 H22 V13 H2 Z'),
  'minus.circle': sym(
    'minus.circle',
    P_CIRCLE_RING + ' M7 11 H17 V13 H7 Z',
    'evenodd'
  ),
  'minus.circle.fill': multiSym(
    'minus.circle.fill',
    [
      { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#FF3B30' },
      { path: 'M7 11 H17 V13 H7 Z', role: 'primary', multicolorDefault: '#FFFFFF' },
    ],
    'evenodd',
    VB24,
    P_CIRCLE_20 + ' M7 11 H17 V13 H7 Z'
  ),
  checkmark: sym(
    'checkmark',
    'M9 16.17 L4.83 12 L3.41 13.41 L9 19 L21 7 L19.59 5.59 Z'
  ),
  'checkmark.circle': sym(
    'checkmark.circle',
    P_CIRCLE_RING + ' M10.2 16.2 L6.6 12.6 L8.0 11.2 L10.2 13.4 L16.0 7.6 L17.4 9.0 Z',
    'evenodd'
  ),
  'checkmark.circle.fill': multiSym(
    'checkmark.circle.fill',
    [
      { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#34C759' },
      {
        path: 'M10.2 16.2 L6.6 12.6 L8.0 11.2 L10.2 13.4 L16.0 7.6 L17.4 9.0 Z',
        role: 'primary',
        multicolorDefault: '#FFFFFF',
      },
    ],
    'evenodd',
    VB24,
    P_CIRCLE_20 + ' M10.2 16.2 L6.6 12.6 L8.0 11.2 L10.2 13.4 L16.0 7.6 L17.4 9.0 Z'
  ),
  'rectangle.topthird.inset.filled': sym(
    'rectangle.topthird.inset.filled',
    'M3 4.5 C3 3.7 3.7 3 4.5 3 H19.5 C20.3 3 21 3.7 21 4.5 V19.5 C21 20.3 20.3 21 19.5 21 H4.5 C3.7 21 3 20.3 3 19.5 Z ' +
      'M5 9.5 V19 H19 V9.5 Z',
    'evenodd'
  ),
  'number.circle': sym(
    'number.circle',
    P_CIRCLE_RING +
      ' M9.2 7.5 H10.6 L10.1 10 H13.2 L13.7 7.5 H15.1 L14.6 10 H16.5 V11.4 H14.3 L13.9 13.2 H16 V14.6 H13.6 L13.1 16.8 H11.7 L12.2 14.6 H9.1 L8.6 16.8 H7.2 L7.7 14.6 H6 V13.2 H8 L8.4 11.4 H6.4 V10 H8.7 Z ' +
      'M9.8 11.4 L9.4 13.2 H12.5 L12.9 11.4 Z',
    'evenodd'
  ),
  'number.circle.fill': multiSym(
    'number.circle.fill',
    [
      { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#34C759' },
      {
        path: 'M9.6 7.5 H11 V16.5 H9.6 Z M13 7.5 H14.4 V16.5 H13 Z M7.5 10 H16.5 V11.4 H7.5 Z M7.5 12.8 H16.5 V14.2 H7.5 Z',
        role: 'primary',
        multicolorDefault: '#FFFFFF',
      },
    ],
    'evenodd',
    VB24,
    P_CIRCLE_20 +
      ' M9.6 7.5 H11 V16.5 H9.6 Z M13 7.5 H14.4 V16.5 H13 Z M7.5 10 H16.5 V11.4 H7.5 Z M7.5 12.8 H16.5 V14.2 H7.5 Z'
  ),
  safari: sym(
    'safari',
    P_CIRCLE_RING + ' M16.6 7.4 L13.8 13.8 L7.4 16.6 L10.2 10.2 Z',
    'evenodd'
  ),
  'safari.fill': multiSym(
    'safari.fill',
    [
      { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#0A84FF' },
      {
        path: 'M16.6 7.4 L13.8 13.8 L7.4 16.6 L10.2 10.2 Z',
        role: 'primary',
        multicolorDefault: '#FFFFFF',
      },
    ],
    'evenodd',
    VB24,
    P_CIRCLE_20 + ' M16.6 7.4 L13.8 13.8 L7.4 16.6 L10.2 10.2 Z'
  ),
  personalhotspot: sym(
    'personalhotspot',
    'M8.5 7 C5.46 7 3 9.46 3 12.5 C3 15.54 5.46 18 8.5 18 C10.4 18 12.1 17 13.1 15.5 L11.4 14.3 C10.8 15.3 9.7 16 8.5 16 C6.57 16 5 14.43 5 12.5 C5 10.57 6.57 9 8.5 9 C9.8 9 11 9.7 11.6 10.8 L13.3 9.6 C12.3 8 10.5 7 8.5 7 Z ' +
      'M15.5 6 C13.6 6 11.9 7 10.9 8.5 L12.6 9.7 C13.2 8.7 14.3 8 15.5 8 C17.43 8 19 9.57 19 11.5 C19 13.43 17.43 15 15.5 15 C14.2 15 13 14.3 12.4 13.2 L10.7 14.4 C11.7 16 13.5 17 15.5 17 C18.54 17 21 14.54 21 11.5 C21 8.46 18.54 6 15.5 6 Z'
  ),
  'dot.radiowaves.left.and.right': sym(
    'dot.radiowaves.left.and.right',
    'M12 10 C10.9 10 10 10.9 10 12 C10 13.1 10.9 14 12 14 C13.1 14 14 13.1 14 12 C14 10.9 13.1 10 12 10 Z ' +
      'M8.2 8.2 C6.8 9.6 6.8 14.4 8.2 15.8 L9.4 14.6 C8.6 13.8 8.6 10.2 9.4 9.4 Z ' +
      'M15.8 8.2 L14.6 9.4 C15.4 10.2 15.4 13.8 14.6 14.6 L15.8 15.8 C17.2 14.4 17.2 9.6 15.8 8.2 Z ' +
      'M5.4 5.4 C2.6 8.2 2.6 15.8 5.4 18.6 L6.6 17.4 C4.6 15.4 4.6 8.6 6.6 6.6 Z ' +
      'M18.6 5.4 L17.4 6.6 C19.4 8.6 19.4 15.4 17.4 17.4 L18.6 18.6 C21.4 15.8 21.4 8.2 18.6 5.4 Z'
  ),

  // ── Weather (Multi-Layer Multicolor & Hierarchical) ────────────────────────
  cloud: sym('cloud', P_CLOUD_OUTLINE, 'evenodd'),
  'cloud.fill': multiSym('cloud.fill', [
    { path: P_CLOUD_FULL, role: 'primary', multicolorDefault: '#FFFFFF' },
  ]),
  'cloud.sun': multiSym('cloud.sun', [
    { path: P_SUN_PEEK, role: 'secondary', multicolorDefault: '#FFD60A' },
    { path: P_CLOUD_OUTLINE, fillRule: 'evenodd', role: 'primary', multicolorDefault: '#FFFFFF' },
  ]),
  'cloud.sun.fill': multiSym('cloud.sun.fill', [
    { path: P_SUN_PEEK, role: 'secondary', multicolorDefault: '#FFD60A' },
    { path: P_CLOUD_FULL, role: 'primary', multicolorDefault: '#FFFFFF' },
  ]),
  'cloud.moon': multiSym('cloud.moon', [
    { path: P_MOON_PEEK, role: 'secondary', multicolorDefault: '#FFD60A' },
    { path: P_CLOUD_OUTLINE, fillRule: 'evenodd', role: 'primary', multicolorDefault: '#FFFFFF' },
  ]),
  'cloud.moon.fill': multiSym('cloud.moon.fill', [
    { path: P_MOON_PEEK, role: 'secondary', multicolorDefault: '#FFD60A' },
    { path: P_CLOUD_FULL, role: 'primary', multicolorDefault: '#FFFFFF' },
  ]),
  'cloud.rain': multiSym('cloud.rain', [
    { path: P_CLOUD_OUTLINE, fillRule: 'evenodd', role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_RAIN_3, role: 'secondary', multicolorDefault: '#0A84FF' },
  ]),
  'cloud.rain.fill': multiSym('cloud.rain.fill', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_RAIN_3, role: 'secondary', multicolorDefault: '#0A84FF' },
  ]),
  'cloud.sun.rain': multiSym('cloud.sun.rain', [
    { path: P_SUN_PEEK, role: 'tertiary', multicolorDefault: '#FFD60A' },
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_RAIN_3, role: 'secondary', multicolorDefault: '#0A84FF' },
  ]),
  'cloud.sun.rain.fill': multiSym('cloud.sun.rain.fill', [
    { path: P_SUN_PEEK, role: 'tertiary', multicolorDefault: '#FFD60A' },
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_RAIN_3, role: 'secondary', multicolorDefault: '#0A84FF' },
  ]),
  'cloud.heavyrain': multiSym('cloud.heavyrain', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_RAIN_HEAVY, role: 'secondary', multicolorDefault: '#0A84FF' },
  ]),
  'cloud.heavyrain.fill': multiSym('cloud.heavyrain.fill', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_RAIN_HEAVY, role: 'secondary', multicolorDefault: '#0A84FF' },
  ]),
  'cloud.drizzle': multiSym('cloud.drizzle', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_DRIZZLE, role: 'secondary', multicolorDefault: '#5AC8FA' },
  ]),
  'cloud.drizzle.fill': multiSym('cloud.drizzle.fill', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_DRIZZLE, role: 'secondary', multicolorDefault: '#5AC8FA' },
  ]),
  'cloud.bolt': multiSym('cloud.bolt', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_BOLT_SMALL, role: 'secondary', multicolorDefault: '#FFD60A' },
  ]),
  'cloud.bolt.fill': multiSym('cloud.bolt.fill', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_BOLT_SMALL, role: 'secondary', multicolorDefault: '#FFD60A' },
  ]),
  'cloud.bolt.rain': multiSym('cloud.bolt.rain', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_BOLT_SMALL, role: 'secondary', multicolorDefault: '#FFD60A' },
    {
      path:
        'M6.8 16.0 L5.4 20.2 C5.2 20.8 5.6 21.4 6.2 21.5 C6.8 21.6 7.3 21.2 7.5 20.6 L8.8 16.4 C9.0 15.8 8.6 15.3 8.0 15.2 C7.4 15.1 7.0 15.4 6.8 16.0 Z ' +
        'M16.6 16.0 L15.2 20.2 C15.0 20.8 15.4 21.4 16.0 21.5 C16.6 21.6 17.1 21.2 17.3 20.6 L18.6 16.4 C18.8 15.8 18.4 15.3 17.8 15.2 C17.2 15.1 16.8 15.4 16.6 16.0 Z',
      role: 'tertiary',
      multicolorDefault: '#0A84FF',
    },
  ]),
  'cloud.bolt.rain.fill': multiSym('cloud.bolt.rain.fill', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_BOLT_SMALL, role: 'secondary', multicolorDefault: '#FFD60A' },
    {
      path:
        'M6.8 16.0 L5.4 20.2 C5.2 20.8 5.6 21.4 6.2 21.5 C6.8 21.6 7.3 21.2 7.5 20.6 L8.8 16.4 C9.0 15.8 8.6 15.3 8.0 15.2 C7.4 15.1 7.0 15.4 6.8 16.0 Z ' +
        'M16.6 16.0 L15.2 20.2 C15.0 21.4 15.4 21.4 16.0 21.5 C16.6 21.6 17.1 21.2 17.3 20.6 L18.6 16.4 C18.8 15.8 18.4 15.3 17.8 15.2 C17.2 15.1 16.8 15.4 16.6 16.0 Z',
      role: 'tertiary',
      multicolorDefault: '#0A84FF',
    },
  ]),
  'cloud.snow': multiSym('cloud.snow', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_SNOW_DOTS, role: 'secondary', multicolorDefault: '#64D2FF' },
  ]),
  'cloud.snow.fill': multiSym('cloud.snow.fill', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_SNOW_DOTS, role: 'secondary', multicolorDefault: '#64D2FF' },
  ]),
  'cloud.fog': multiSym('cloud.fog', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_FOG_LINES, role: 'secondary', multicolorDefault: '#AEAEB2' },
  ]),
  'cloud.fog.fill': multiSym('cloud.fog.fill', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_FOG_LINES, role: 'secondary', multicolorDefault: '#AEAEB2' },
  ]),
  'cloud.hail.fill': multiSym('cloud.hail.fill', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_DRIZZLE, role: 'secondary', multicolorDefault: '#64D2FF' },
  ]),
  'cloud.sleet.fill': multiSym('cloud.sleet.fill', [
    { path: P_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: P_RAIN_3, role: 'secondary', multicolorDefault: '#5AC8FA' },
  ]),
  'sun.max': sym(
    'sun.max',
    'M12 7 C9.24 7 7 9.24 7 12 C7 14.76 9.24 17 12 17 C14.76 17 17 14.76 17 12 C17 9.24 14.76 7 12 7 Z ' +
      'M12 8.8 C13.77 8.8 15.2 10.23 15.2 12 C15.2 13.77 13.77 15.2 12 15.2 C10.23 15.2 8.8 13.77 8.8 12 C8.8 10.23 10.23 8.8 12 8.8 Z ' +
      'M11 1.5 H13 V5 H11 Z M11 19 H13 V22.5 H11 Z M1.5 11 H5 V13 H1.5 Z M19 11 H22.5 V13 H19 Z ' +
      'M4.2 5.6 L5.6 4.2 L8.1 6.7 L6.7 8.1 Z M15.9 17.3 L17.3 15.9 L19.8 18.4 L18.4 19.8 Z ' +
      'M18.4 4.2 L19.8 5.6 L17.3 8.1 L15.9 6.7 Z M6.7 15.9 L8.1 17.3 L5.6 19.8 L4.2 18.4 Z',
    'evenodd'
  ),
  'sun.max.fill': multiSym('sun.max.fill', [
    {
      path: 'M12 7 C9.24 7 7 9.24 7 12 C7 14.76 9.24 17 12 17 C14.76 17 17 14.76 17 12 C17 9.24 14.76 7 12 7 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
    {
      path:
        'M11 1.5 H13 V5 H11 Z M11 19 H13 V22.5 H11 Z M1.5 11 H5 V13 H1.5 Z M19 11 H22.5 V13 H19 Z ' +
        'M4.2 5.6 L5.6 4.2 L8.1 6.7 L6.7 8.1 Z M15.9 17.3 L17.3 15.9 L19.8 18.4 L18.4 19.8 Z ' +
        'M18.4 4.2 L19.8 5.6 L17.3 8.1 L15.9 6.7 Z M6.7 15.9 L8.1 17.3 L5.6 19.8 L4.2 18.4 Z',
      role: 'secondary',
      multicolorDefault: '#FFD60A',
    },
  ]),
  'sun.min.fill': multiSym('sun.min.fill', [
    {
      path: 'M12 8 C9.79 8 8 9.79 8 12 C8 14.21 9.79 16 12 16 C14.21 16 16 14.21 16 12 C16 9.79 14.21 8 12 8 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
    {
      path: 'M11.2 3 H12.8 V5.8 H11.2 Z M11.2 18.2 H12.8 V21 H11.2 Z M3 11.2 H5.8 V12.8 H3 Z M18.2 11.2 H21 V12.8 H18.2 Z',
      role: 'secondary',
      multicolorDefault: '#FFD60A',
    },
  ]),
  'sun.haze.fill': multiSym('sun.haze.fill', [
    {
      path: 'M7 13 C7 10.24 9.24 8 12 8 C14.76 8 17 10.24 17 13 Z M11 3 H13 V6 H11 Z M4.6 6.4 L6 5 L8.2 7.2 L6.8 8.6 Z M18 5 L19.4 6.4 L17.2 8.6 L15.8 7.2 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
    { path: P_FOG_LINES, role: 'secondary', multicolorDefault: '#AEAEB2' },
  ]),
  'sun.dust.fill': multiSym('sun.dust.fill', [
    {
      path: 'M7 13 C7 10.24 9.24 8 12 8 C14.76 8 17 10.24 17 13 Z M11 3 H13 V6 H11 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
    { path: P_DRIZZLE, role: 'secondary', multicolorDefault: '#FF9F0A' },
  ]),
  'moon.fill': multiSym('moon.fill', [
    {
      path: 'M12.6 2.8 C7.4 2.5 3 6.7 3 12 C3 17.1 7.1 21.2 12.2 21.2 C16.3 21.2 19.8 18.5 20.9 14.8 C19.5 15.5 17.9 15.8 16.2 15.6 C12.0 15.1 8.8 11.4 9.2 7.1 C9.4 5.4 10.6 3.9 12.6 2.8 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
  ]),
  'moon.stars': multiSym('moon.stars', [
    {
      path: 'M11.6 3.2 C6.9 3.0 3 6.8 3 11.8 C3 16.6 6.8 20.5 11.6 20.5 C15.2 20.5 18.3 18.2 19.4 15.0 C18.1 15.6 16.7 15.8 15.2 15.6 C11.4 15.1 8.5 11.8 8.9 7.9 C9.1 6.2 10.0 4.5 11.6 3.2 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
    {
      path:
        'M17.5 3.5 L18.3 5.7 L20.5 6.5 L18.3 7.3 L17.5 9.5 L16.7 7.3 L14.5 6.5 L16.7 5.7 Z ' +
        'M20.5 9.8 L21.0 11.2 L22.4 11.7 L21.0 12.2 L20.5 13.6 L20.0 12.2 L18.6 11.7 L20.0 11.2 Z',
      role: 'secondary',
      multicolorDefault: '#FFD60A',
    },
  ]),
  'moon.stars.fill': multiSym('moon.stars.fill', [
    {
      path: 'M11.6 3.2 C6.9 3.0 3 6.8 3 11.8 C3 16.6 6.8 20.5 11.6 20.5 C15.2 20.5 18.3 18.2 19.4 15.0 C18.1 15.6 16.7 15.8 15.2 15.6 C11.4 15.1 8.5 11.8 8.9 7.9 C9.1 6.2 10.0 4.5 11.6 3.2 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
    {
      path:
        'M17.5 3.5 L18.3 5.7 L20.5 6.5 L18.3 7.3 L17.5 9.5 L16.7 7.3 L14.5 6.5 L16.7 5.7 Z ' +
        'M20.5 9.8 L21.0 11.2 L22.4 11.7 L21.0 12.2 L20.5 13.6 L20.0 12.2 L18.6 11.7 L20.0 11.2 Z',
      role: 'secondary',
      multicolorDefault: '#FFD60A',
    },
  ]),
  wind: multiSym('wind', [
    {
      path:
        'M3 9.2 H15.5 C17.4 9.2 19 7.6 19 5.7 C19 3.8 17.4 2.2 15.5 2.2 C13.8 2.2 12.4 3.4 12.1 5.0 H14.1 C14.3 4.4 14.9 4.0 15.5 4.0 C16.4 4.0 17.2 4.8 17.2 5.7 C17.2 6.6 16.4 7.4 15.5 7.4 H3 Z ' +
        'M3 13.2 H18.5 C20.4 13.2 22 14.8 22 16.7 C22 18.6 20.4 20.2 18.5 20.2 C16.8 20.2 15.4 19.0 15.1 17.4 H17.1 C17.3 18.0 17.9 18.4 18.5 18.4 C19.4 18.4 20.2 17.6 20.2 16.7 C20.2 15.8 19.4 15.0 18.5 15.0 H3 Z',
      role: 'primary',
      multicolorDefault: '#E5E5EA',
    },
    {
      path: 'M3 17.2 H11.5 C12.9 17.2 14 18.3 14 19.7 C14 21.1 12.9 22.2 11.5 22.2 C10.4 22.2 9.5 21.5 9.1 20.5 H11.0 C11.1 20.6 11.3 20.7 11.5 20.7 C12.0 20.7 12.4 20.3 12.4 19.7 C12.4 19.2 12.0 18.8 11.5 18.8 H3 Z',
      role: 'secondary',
      multicolorDefault: '#64D2FF',
    },
  ]),
  'wind.snow': multiSym('wind.snow', [
    {
      path: 'M3 8.8 H15 C16.7 8.8 18 7.5 18 5.8 C18 4.1 16.7 2.8 15 2.8 C13.6 2.8 12.5 3.7 12.1 5 H14 C14.2 4.6 14.6 4.4 15 4.4 C15.8 4.4 16.4 5 16.4 5.8 C16.4 6.6 15.8 7.2 15 7.2 H3 Z M3 12.8 H19 V14.6 H3 Z',
      role: 'primary',
      multicolorDefault: '#E5E5EA',
    },
    { path: P_SNOW_DOTS, role: 'secondary', multicolorDefault: '#64D2FF' },
  ]),
  tornado: sym(
    'tornado',
    'M3 4 H21 V6 H3 Z M5 8 H19 V10 H5 Z M7.5 12 H16.5 V14 H7.5 Z M9.5 16 H14.5 V18 H9.5 Z M11 20 H13.5 V22 H11 Z'
  ),
  hurricane: sym(
    'hurricane',
    'M12 7 C9.24 7 7 9.24 7 12 C7 14.76 9.24 17 12 17 C14.76 17 17 14.76 17 12 C17 9.24 14.76 7 12 7 Z ' +
      'M12 9.5 C13.38 9.5 14.5 10.62 14.5 12 C14.5 13.38 13.38 14.5 12 14.5 C10.62 14.5 9.5 13.38 9.5 12 C9.5 10.62 10.62 9.5 12 9.5 Z ' +
      'M10 3 C14 2.5 18 4.5 19.5 8.5 L17.6 9.2 C16.4 6.2 13.4 4.8 10.3 5.1 Z ' +
      'M14 21 C10 21.5 6 19.5 4.5 15.5 L6.4 14.8 C7.6 17.8 10.6 19.2 13.7 18.9 Z',
    'evenodd'
  ),
  snowflake: multiSym('snowflake', [
    {
      path:
        'M11 2 H13 V22 H11 Z M2 11 H22 V13 H2 Z ' +
        'M4.9 6.3 L6.3 4.9 L19.1 17.7 L17.7 19.1 Z M17.7 4.9 L19.1 6.3 L6.3 19.1 L4.9 17.7 Z',
      role: 'primary',
      multicolorDefault: '#64D2FF',
    },
  ]),
  'thermometer.medium': multiSym('thermometer.medium', [
    {
      path:
        'M12 2 C9.8 2 8 3.8 8 6 V13.1 C6.8 14.1 6 15.6 6 17.2 C6 20.4 8.7 22.8 12 22.8 C15.3 22.8 18 20.4 18 17.2 C18 15.6 17.2 14.1 16 13.1 V6 C16 3.8 14.2 2 12 2 Z ' +
        'M12 4 C13.1 4 14 4.9 14 6 V14.1 L14.7 14.7 C15.5 15.3 16 16.2 16 17.2 C16 19.3 14.2 20.8 12 20.8 C9.8 20.8 8 19.3 8 17.2 C8 16.2 8.5 15.3 9.3 14.7 L10 14.1 V6 C10 4.9 10.9 4 12 4 Z',
      fillRule: 'evenodd',
      role: 'secondary',
      multicolorDefault: '#E5E5EA',
    },
    {
      path: 'M11 9.5 H13 V14.8 C14.1 15.2 14.8 16.1 14.8 17.2 C14.8 18.7 13.5 19.8 12 19.8 C10.5 19.8 9.2 18.7 9.2 17.2 C9.2 16.1 9.9 15.2 11 14.8 Z',
      role: 'primary',
      multicolorDefault: '#FF3B30',
    },
  ]),
  'thermometer.low': multiSym('thermometer.low', [
    {
      path:
        'M12 2 C9.8 2 8 3.8 8 6 V13.1 C6.8 14.1 6 15.6 6 17.2 C6 20.4 8.7 22.8 12 22.8 C15.3 22.8 18 20.4 18 17.2 C18 15.6 17.2 14.1 16 13.1 V6 C16 3.8 14.2 2 12 2 Z ' +
        'M12 4 C13.1 4 14 4.9 14 6 V14.1 L14.7 14.7 C15.5 15.3 16 16.2 16 17.2 C16 19.3 14.2 20.8 12 20.8 C9.8 20.8 8 19.3 8 17.2 C8 16.2 8.5 15.3 9.3 14.7 L10 14.1 V6 C10 4.9 10.9 4 12 4 Z',
      fillRule: 'evenodd',
      role: 'secondary',
      multicolorDefault: '#E5E5EA',
    },
    {
      path: 'M11 13.2 H13 V14.8 C14.1 15.2 14.8 16.1 14.8 17.2 C14.8 18.7 13.5 19.8 12 19.8 C10.5 19.8 9.2 18.7 9.2 17.2 C9.2 16.1 9.9 15.2 11 14.8 Z',
      role: 'primary',
      multicolorDefault: '#0A84FF',
    },
  ]),
  'thermometer.high': multiSym('thermometer.high', [
    {
      path:
        'M12 2 C9.8 2 8 3.8 8 6 V13.1 C6.8 14.1 6 15.6 6 17.2 C6 20.4 8.7 22.8 12 22.8 C15.3 22.8 18 20.4 18 17.2 C18 15.6 17.2 14.1 16 13.1 V6 C16 3.8 14.2 2 12 2 Z ' +
        'M12 4 C13.1 4 14 4.9 14 6 V14.1 L14.7 14.7 C15.5 15.3 16 16.2 16 17.2 C16 19.3 14.2 20.8 12 20.8 C9.8 20.8 8 19.3 8 17.2 C8 16.2 8.5 15.3 9.3 14.7 L10 14.1 V6 C10 4.9 10.9 4 12 4 Z',
      fillRule: 'evenodd',
      role: 'secondary',
      multicolorDefault: '#E5E5EA',
    },
    {
      path: 'M11 6 H13 V14.8 C14.1 15.2 14.8 16.1 14.8 17.2 C14.8 18.7 13.5 19.8 12 19.8 C10.5 19.8 9.2 18.7 9.2 17.2 C9.2 16.1 9.9 15.2 11 14.8 Z',
      role: 'primary',
      multicolorDefault: '#FF3B30',
    },
  ]),
  'thermometer.sun.fill': multiSym('thermometer.sun.fill', [
    {
      path:
        'M16.5 6.4 C14.8 6.4 13.4 7.8 13.4 9.5 C13.4 11.2 14.8 12.6 16.5 12.6 C18.2 12.6 19.6 11.2 19.6 9.5 C19.6 7.8 18.2 6.4 16.5 6.4 Z ' +
        'M15.9 3.2 H17.1 V5.2 H15.9 Z M20.8 8.9 H22.6 V10.1 H20.8 Z M19.4 5.5 L20.8 4.1 L21.7 5.0 L20.3 6.4 Z M19.6 12.4 L21.0 13.8 L20.1 14.7 L18.7 13.3 Z',
      role: 'tertiary',
      multicolorDefault: '#FFD60A',
    },
    {
      path:
        'M8.5 2.5 C6.6 2.5 5 4.1 5 6 V13.2 C3.8 14.2 3 15.6 3 17.2 C3 20.2 5.5 22.5 8.5 22.5 C11.5 22.5 14 20.2 14 17.2 C14 15.6 13.2 14.2 12 13.2 V6 C12 4.1 10.4 2.5 8.5 2.5 Z ' +
        'M8.5 4.4 C9.4 4.4 10.1 5.1 10.1 6 V14.1 L10.8 14.6 C11.6 15.2 12.1 16.1 12.1 17.2 C12.1 19.1 10.5 20.6 8.5 20.6 C6.5 20.6 4.9 19.1 4.9 17.2 C4.9 16.1 5.4 15.2 6.2 14.6 L6.9 14.1 V6 C6.9 5.1 7.6 4.4 8.5 4.4 Z',
      fillRule: 'evenodd',
      role: 'secondary',
      multicolorDefault: '#E5E5EA',
    },
    {
      path: 'M7.5 8.2 H9.5 V14.8 C10.5 15.2 11.2 16.1 11.2 17.2 C11.2 18.7 10.0 19.8 8.5 19.8 C7.0 19.8 5.8 18.7 5.8 17.2 C5.8 16.1 6.5 15.2 7.5 14.8 Z',
      role: 'primary',
      multicolorDefault: '#FF3B30',
    },
  ]),
  'thermometer.snowflake': multiSym('thermometer.snowflake', [
    {
      path: 'M16.5 5 H18.1 V13 H16.5 Z M13.3 8.2 H21.3 V9.8 H13.3 Z',
      role: 'tertiary',
      multicolorDefault: '#64D2FF',
    },
    {
      path:
        'M8.5 2.5 C6.6 2.5 5 4.1 5 6 V13.2 C3.8 14.2 3 15.6 3 17.2 C3 20.2 5.5 22.5 8.5 22.5 C11.5 22.5 14 20.2 14 17.2 C14 15.6 13.2 14.2 12 13.2 V6 C12 4.1 10.4 2.5 8.5 2.5 Z ' +
        'M8.5 4.4 C9.4 4.4 10.1 5.1 10.1 6 V14.1 L10.8 14.6 C11.6 15.2 12.1 16.1 12.1 17.2 C12.1 19.1 10.5 20.6 8.5 20.6 C6.5 20.6 4.9 19.1 4.9 17.2 C4.9 16.1 5.4 15.2 6.2 14.6 L6.9 14.1 V6 C6.9 5.1 7.6 4.4 8.5 4.4 Z',
      fillRule: 'evenodd',
      role: 'secondary',
      multicolorDefault: '#E5E5EA',
    },
    {
      path: 'M7.5 12 H9.5 V14.8 C10.5 15.2 11.2 16.1 11.2 17.2 C11.2 18.7 10.0 19.8 8.5 19.8 C7.0 19.8 5.8 18.7 5.8 17.2 C5.8 16.1 6.5 15.2 7.5 14.8 Z',
      role: 'primary',
      multicolorDefault: '#0A84FF',
    },
  ]),
  drop: sym(
    'drop',
    'M12 2.4 C12 2.4 5 10.2 5 15.2 C5 19.1 8.1 22 12 22 C15.9 22 19 19.1 19 15.2 C19 10.2 12 2.4 12 2.4 Z ' +
      'M12 5.6 C14.6 8.8 17 12.8 17 15.2 C17 17.9 14.8 20 12 20 C9.2 20 7 17.9 7 15.2 C7 12.8 9.4 8.8 12 5.6 Z',
    'evenodd'
  ),
  'drop.fill': multiSym('drop.fill', [
    {
      path: 'M12 3.8 C12 3.8 6.4 10.2 6.4 14.5 C6.4 17.7 8.9 20.2 12 20.2 C15.1 20.2 17.6 17.7 17.6 14.5 C17.6 10.2 12 3.8 12 3.8 Z',
      role: 'primary',
      multicolorDefault: '#0A84FF',
    },
  ]),
  humidity: multiSym('humidity', [
    {
      path: 'M7.5 3.5 C7.5 3.5 3.2 8.4 3.2 11.6 C3.2 14.0 5.1 15.8 7.5 15.8 C9.9 15.8 11.8 14.0 11.8 11.6 C11.8 8.4 7.5 3.5 7.5 3.5 Z',
      role: 'secondary',
      multicolorDefault: '#5AC8FA',
    },
    {
      path: 'M15.8 8.2 C15.8 8.2 11.2 13.4 11.2 16.8 C11.2 19.4 13.3 21.4 15.8 21.4 C18.3 21.4 20.4 19.4 20.4 16.8 C20.4 13.4 15.8 8.2 15.8 8.2 Z',
      role: 'primary',
      multicolorDefault: '#0A84FF',
    },
  ]),
  'humidity.fill': multiSym('humidity.fill', [
    {
      path: 'M7.5 3.5 C7.5 3.5 3.2 8.4 3.2 11.6 C3.2 14.0 5.1 15.8 7.5 15.8 C9.9 15.8 11.8 14.0 11.8 11.6 C11.8 8.4 7.5 3.5 7.5 3.5 Z',
      role: 'secondary',
      multicolorDefault: '#5AC8FA',
    },
    {
      path: 'M15.8 8.2 C15.8 8.2 11.2 13.4 11.2 16.8 C11.2 19.4 13.3 21.4 15.8 21.4 C18.3 21.4 20.4 19.4 20.4 16.8 C20.4 13.4 15.8 8.2 15.8 8.2 Z',
      role: 'primary',
      multicolorDefault: '#0A84FF',
    },
  ]),
  sunrise: multiSym('sunrise', [
    {
      path: 'M7 16 C7 13.24 9.24 11 12 11 C14.76 11 17 13.24 17 16 Z M11 6 H13 V9 H11 Z M4.6 9.8 L6 8.4 L8.1 10.5 L6.7 11.9 Z M18 8.4 L19.4 9.8 L17.3 11.9 L15.9 10.5 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
    {
      path: 'M2 17.5 H22 V19.5 H2 Z M12 2.2 L15.2 5.4 L13.8 6.8 L12 5 L10.2 6.8 L8.8 5.4 Z',
      role: 'secondary',
      multicolorDefault: '#FF9500',
    },
  ]),
  'sunrise.fill': multiSym('sunrise.fill', [
    {
      path: 'M7 16 C7 13.24 9.24 11 12 11 C14.76 11 17 13.24 17 16 Z M4.6 9.8 L6 8.4 L8.1 10.5 L6.7 11.9 Z M18 8.4 L19.4 9.8 L17.3 11.9 L15.9 10.5 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
    {
      path: 'M2 17.5 H22 V19.5 H2 Z M11 5.6 L8.8 7.8 L7.4 6.4 L12 1.8 L16.6 6.4 L15.2 7.8 L13 5.6 V9.5 H11 Z',
      role: 'secondary',
      multicolorDefault: '#FF9500',
    },
  ]),
  sunset: multiSym('sunset', [
    {
      path: 'M7 16 C7 13.24 9.24 11 12 11 C14.76 11 17 13.24 17 16 Z M4.6 9.8 L6 8.4 L8.1 10.5 L6.7 11.9 Z M18 8.4 L19.4 9.8 L17.3 11.9 L15.9 10.5 Z',
      role: 'primary',
      multicolorDefault: '#FF9500',
    },
    {
      path: 'M2 17.5 H22 V19.5 H2 Z M11 2 H13 V6.2 L15.2 4 L16.6 5.4 L12 10 L7.4 5.4 L8.8 4 L11 6.2 Z',
      role: 'secondary',
      multicolorDefault: '#FF3B30',
    },
  ]),
  'sunset.fill': multiSym('sunset.fill', [
    {
      path: 'M7 16 C7 13.24 9.24 11 12 11 C14.76 11 17 13.24 17 16 Z M4.6 9.8 L6 8.4 L8.1 10.5 L6.7 11.9 Z M18 8.4 L19.4 9.8 L17.3 11.9 L15.9 10.5 Z',
      role: 'primary',
      multicolorDefault: '#FF9500',
    },
    {
      path: 'M2 17.5 H22 V19.5 H2 Z M11 2 H13 V6.2 L15.2 4 L16.6 5.4 L12 10 L7.4 5.4 L8.8 4 L11 6.2 Z',
      role: 'secondary',
      multicolorDefault: '#FF3B30',
    },
  ]),
  'aqi.low': multiSym('aqi.low', [
    {
      path: 'M12 8.5 C10.07 8.5 8.5 10.07 8.5 12 C8.5 13.93 10.07 15.5 12 15.5 C13.93 15.5 15.5 13.93 15.5 12 C15.5 10.07 13.93 8.5 12 8.5 Z',
      role: 'primary',
      multicolorDefault: '#34C759',
    },
    {
      path: 'M12 3 C11.1 3 10.4 3.7 10.4 4.6 C10.4 5.5 11.1 6.2 12 6.2 C12.9 6.2 13.6 5.5 13.6 4.6 C13.6 3.7 12.9 3 12 3 Z M12 17.8 C11.1 17.8 10.4 18.5 10.4 19.4 C10.4 20.3 11.1 21 12 21 C12.9 21 13.6 20.3 13.6 19.4 C13.6 18.5 12.9 17.8 12 17.8 Z',
      role: 'secondary',
      multicolorDefault: '#AEAEB2',
    },
  ]),
  'aqi.medium': multiSym('aqi.medium', [
    {
      path: 'M12 8.2 C9.9 8.2 8.2 9.9 8.2 12 C8.2 14.1 9.9 15.8 12 15.8 C14.1 15.8 15.8 14.1 15.8 12 C15.8 9.9 14.1 8.2 12 8.2 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
    {
      path:
        'M12 2.6 C11.0 2.6 10.2 3.4 10.2 4.4 C10.2 5.4 11.0 6.2 12 6.2 C13.0 6.2 13.8 5.4 13.8 4.4 C13.8 3.4 13.0 2.6 12 2.6 Z ' +
        'M12 17.8 C11.0 17.8 10.2 18.6 10.2 19.6 C10.2 20.6 11.0 21.4 12 21.4 C13.0 21.4 13.8 20.6 13.8 19.6 C13.8 18.6 13.0 17.8 12 17.8 Z ' +
        'M4.4 10.2 C3.4 10.2 2.6 11.0 2.6 12 C2.6 13.0 3.4 13.8 4.4 13.8 C5.4 13.8 6.2 13.0 6.2 12 C6.2 11.0 5.4 10.2 4.4 10.2 Z ' +
        'M19.6 10.2 C18.6 10.2 17.8 11.0 17.8 12 C17.8 13.0 18.6 13.8 19.6 13.8 C20.6 13.8 21.4 13.0 21.4 12 C21.4 11.0 20.6 10.2 19.6 10.2 Z',
      role: 'secondary',
      multicolorDefault: '#AEAEB2',
    },
  ]),
  'aqi.high': multiSym('aqi.high', [
    {
      path: 'M12 8 C9.8 8 8 9.8 8 12 C8 14.2 9.8 16 12 16 C14.2 16 16 14.2 16 12 C16 9.8 14.2 8 12 8 Z',
      role: 'primary',
      multicolorDefault: '#FF3B30',
    },
    {
      path:
        'M12 2.4 C10.9 2.4 10 3.3 10 4.4 C10 5.5 10.9 6.4 12 6.4 C13.1 6.4 14 5.5 14 4.4 C14 3.3 13.1 2.4 12 2.4 Z ' +
        'M12 17.6 C10.9 17.6 10 18.5 10 19.6 C10 20.7 10.9 21.6 12 21.6 C13.1 21.6 14 20.7 14 19.6 C14 18.5 13.1 17.6 12 17.6 Z ' +
        'M4.4 10 C3.3 10 2.4 10.9 2.4 12 C2.4 13.1 3.3 14 4.4 14 C5.5 14 6.4 13.1 6.4 12 C6.4 10.9 5.5 10 4.4 10 Z ' +
        'M19.6 10 C18.5 10 17.6 10.9 17.6 12 C17.6 13.1 18.5 14 19.6 14 C20.7 14 21.6 13.1 21.6 12 C21.6 10.9 20.7 10 19.6 10 Z',
      role: 'secondary',
      multicolorDefault: '#FF9500',
    },
  ]),
  eye: sym(
    'eye',
    'M12 5 C6.5 5 2.4 9.5 1.8 12 C2.4 14.5 6.5 19 12 19 C17.5 19 21.6 14.5 22.2 12 C21.6 9.5 17.5 5 12 5 Z ' +
      'M12 7 C16.2 7 19.4 10.4 20.1 12 C19.4 13.6 16.2 17 12 17 C7.8 17 4.6 13.6 3.9 12 C4.6 10.4 7.8 7 12 7 Z ' +
      'M12 9.2 C10.45 9.2 9.2 10.45 9.2 12 C9.2 13.55 10.45 14.8 12 14.8 C13.55 14.8 14.8 13.55 14.8 12 C14.8 10.45 13.55 9.2 12 9.2 Z',
    'evenodd'
  ),
  'eye.fill': multiSym(
    'eye.fill',
    [
      {
        path: 'M12 5 C6.5 5 2.4 9.5 1.8 12 C2.4 14.5 6.5 19 12 19 C17.5 19 21.6 14.5 22.2 12 C21.6 9.5 17.5 5 12 5 Z M12 8.2 C9.9 8.2 8.2 9.9 8.2 12 C8.2 14.1 9.9 15.8 12 15.8 C14.1 15.8 15.8 14.1 15.8 12 C15.8 9.9 14.1 8.2 12 8.2 Z',
        fillRule: 'evenodd',
        role: 'secondary',
        multicolorDefault: '#AEAEB2',
      },
      {
        path: 'M12 9.8 C10.8 9.8 9.8 10.8 9.8 12 C9.8 13.2 10.8 14.2 12 14.2 C13.2 14.2 14.2 13.2 14.2 12 C14.2 10.8 13.2 9.8 12 9.8 Z',
        role: 'primary',
        multicolorDefault: '#0A84FF',
      },
    ],
    'evenodd'
  ),
  'eye.slash': sym(
    'eye.slash',
    'M3.2 2 L22 20.8 L20.6 22.2 L16.9 18.5 C15.4 19.1 13.8 19.5 12 19.5 C6.5 19.5 2.4 15 1.8 12.5 C2.2 10.8 4.0 8.5 6.8 6.9 L1.8 3.4 Z ' +
      'M12 5.5 C17.5 5.5 21.6 10 22.2 12.5 C21.8 13.9 20.6 15.6 18.8 17.0 L17.3 15.5 C18.7 14.5 19.7 13.3 20.1 12.5 C19.4 10.9 16.2 7.5 12 7.5 C10.8 7.5 9.7 7.8 8.7 8.2 L7.2 6.7 C8.6 5.9 10.3 5.5 12 5.5 Z'
  ),
  'eye.slash.fill': sym(
    'eye.slash.fill',
    'M3.2 2 L22 20.8 L20.6 22.2 L16.9 18.5 C15.4 19.1 13.8 19.5 12 19.5 C6.5 19.5 2.4 15 1.8 12.5 C2.2 10.8 4.0 8.5 6.8 6.9 L1.8 3.4 Z ' +
      'M12 5.5 C17.5 5.5 21.6 10 22.2 12.5 C21.8 13.9 20.6 15.6 18.8 17.0 L12 10.2 L8.7 6.9 C9.8 6.0 10.9 5.5 12 5.5 Z'
  ),
  'gauge.with.needle': multiSym('gauge.with.needle', [
    {
      path:
        'M12 3 C6.48 3 2 7.48 2 13 C2 16.2 3.5 19.1 5.9 20.9 L7.3 19.3 C5.3 17.8 4 15.5 4 13 C4 8.58 7.58 5 12 5 C16.42 5 20 8.58 20 13 C20 15.5 18.7 17.8 16.7 19.3 L18.1 20.9 C20.5 19.1 22 16.2 22 13 C22 7.48 17.52 3 12 3 Z',
      role: 'secondary',
      multicolorDefault: '#AEAEB2',
    },
    {
      path: 'M12 11.2 C10.9 11.2 10 12.1 10 13.2 C10 14.3 10.9 15.2 12 15.2 C13.1 15.2 14 14.3 14 13.2 C14 12.9 13.9 12.6 13.8 12.3 L17.4 8.2 L16.2 7.1 L12.5 11.3 C12.3 11.2 12.2 11.2 12 11.2 Z',
      role: 'primary',
      multicolorDefault: '#FF3B30',
    },
  ]),
  'gauge.with.needle.fill': multiSym('gauge.with.needle.fill', [
    {
      path: 'M12 3 C6.48 3 2 7.48 2 13 C2 16.2 3.5 19.1 5.9 20.9 L18.1 20.9 C20.5 19.1 22 16.2 22 13 C22 7.48 17.52 3 12 3 Z',
      role: 'secondary',
      multicolorDefault: '#8E8E93',
    },
    {
      path: 'M12 11.2 C10.9 11.2 10 12.1 10 13.2 C10 14.3 10.9 15.2 12 15.2 C13.1 15.2 14 14.3 14 13.2 L17.4 8.2 L16.2 7.1 Z',
      role: 'primary',
      multicolorDefault: '#FF3B30',
    },
  ]),
  'gauge.medium': sym(
    'gauge.medium',
    'M12 3 C6.48 3 2 7.48 2 13 C2 16.2 3.5 19.1 5.9 20.9 L7.3 19.3 C5.3 17.8 4 15.5 4 13 C4 8.58 7.58 5 12 5 C16.42 5 20 8.58 20 13 C20 15.5 18.7 17.8 16.7 19.3 L18.1 20.9 C20.5 19.1 22 16.2 22 13 C22 7.48 17.52 3 12 3 Z ' +
      'M11 7.5 H13 V14.5 H11 Z'
  ),
  'umbrella.fill': multiSym('umbrella.fill', [
    {
      path: 'M12 2.5 C6.5 2.5 2 6.8 2 12.2 H22 C22 6.8 17.5 2.5 12 2.5 Z',
      role: 'primary',
      multicolorDefault: '#0A84FF',
    },
    {
      path: 'M11 12.2 H13 V18.8 C13 20.4 11.7 21.6 10.1 21.6 C8.5 21.6 7.3 20.4 7.3 18.8 H9.2 C9.2 19.3 9.6 19.7 10.1 19.7 C10.6 19.7 11 19.3 11 18.8 Z',
      role: 'secondary',
      multicolorDefault: '#AEAEB2',
    },
  ]),

  // ── Tab & App ──────────────────────────────────────────────────────────────
  house: sym(
    'house',
    'M12 2.2 L2.5 10.6 H5.2 V20.5 H18.8 V10.6 H21.5 Z ' +
      'M12 4.8 L16.8 9.1 V18.5 H14.2 V13.5 H9.8 V18.5 H7.2 V9.1 Z',
    'evenodd'
  ),
  'house.fill': sym(
    'house.fill',
    'M12 2.2 L2.5 10.6 H5.2 V20.5 H10.2 V14.5 H13.8 V20.5 H18.8 V10.6 H21.5 Z'
  ),
  magnifyingglass: sym(
    'magnifyingglass',
    'M10.5 3 C6.36 3 3 6.36 3 10.5 C3 14.64 6.36 18 10.5 18 C12.26 18 13.88 17.39 15.16 16.37 L20.09 21.3 L21.5 19.89 L16.57 14.96 C17.59 13.68 18.2 12.06 18.2 10.3 C18.2 6.27 14.74 3 10.5 3 Z ' +
      'M10.5 5.2 C13.43 5.2 15.8 7.57 15.8 10.5 C15.8 13.43 13.43 15.8 10.5 15.8 C7.57 15.8 5.2 13.43 5.2 10.5 C5.2 7.57 7.57 5.2 10.5 5.2 Z',
    'evenodd'
  ),
  gear: sym(
    'gear',
    'M12 7.5 C9.51 7.5 7.5 9.51 7.5 12 C7.5 14.49 9.51 16.5 12 16.5 C14.49 16.5 16.5 14.49 16.5 12 C16.5 9.51 14.49 7.5 12 7.5 Z ' +
      'M12 9.5 C13.38 9.5 14.5 10.62 14.5 12 C14.5 13.38 13.38 14.5 12 14.5 C10.62 14.5 9.5 13.38 9.5 12 C9.5 10.62 10.62 9.5 12 9.5 Z ' +
      'M11 2 H13 V5.5 H11 Z M11 18.5 H13 V22 H11 Z M2 11 H5.5 V13 H2 Z M18.5 11 H22 V13 H18.5 Z ' +
      'M4.9 6.3 L6.3 4.9 L8.8 7.4 L7.4 8.8 Z M15.2 16.6 L16.6 15.2 L19.1 17.7 L17.7 19.1 Z ' +
      'M17.7 4.9 L19.1 6.3 L16.6 8.8 L15.2 7.4 Z M7.4 15.2 L8.8 16.6 L6.3 19.1 L4.9 17.7 Z',
    'evenodd'
  ),
  gearshape: sym(
    'gearshape',
    'M19.6 12.9 L21.4 14.3 L19.6 17.4 L17.4 16.6 C16.8 17.1 16.1 17.5 15.3 17.8 L14.9 20.1 H11.3 L10.9 17.8 C10.1 17.5 9.4 17.1 8.8 16.6 L6.6 17.4 L4.8 14.3 L6.6 12.9 C6.5 12.3 6.5 11.7 6.6 11.1 L4.8 9.7 L6.6 6.6 L8.8 7.4 C9.4 6.9 10.1 6.5 10.9 6.2 L11.3 3.9 H14.9 L15.3 6.2 C16.1 6.5 16.8 6.9 17.4 7.4 L19.6 6.6 L21.4 9.7 L19.6 11.1 C19.7 11.7 19.7 12.3 19.6 12.9 Z ' +
      'M13.1 8.2 C11.0 8.2 9.3 9.9 9.3 12 C9.3 14.1 11.0 15.8 13.1 15.8 C15.2 15.8 16.9 14.1 16.9 12 C16.9 9.9 15.2 8.2 13.1 8.2 Z',
    'evenodd'
  ),
  'gearshape.fill': sym(
    'gearshape.fill',
    'M12 8.2 C9.9 8.2 8.2 9.9 8.2 12 C8.2 14.1 9.9 15.8 12 15.8 C14.1 15.8 15.8 14.1 15.8 12 C15.8 9.9 14.1 8.2 12 8.2 Z ' +
      'M19.6 12.9 L21.4 14.3 L19.6 17.4 L17.4 16.6 C16.8 17.1 16.1 17.5 15.3 17.8 L14.9 20.1 H11.3 L10.9 17.8 C10.1 17.5 9.4 17.1 8.8 16.6 L6.6 17.4 L4.8 14.3 L6.6 12.9 C6.5 12.3 6.5 11.7 6.6 11.1 L4.8 9.7 L6.6 6.6 L8.8 7.4 C9.4 6.9 10.1 6.5 10.9 6.2 L11.3 3.9 H14.9 L15.3 6.2 C16.1 6.5 16.8 6.9 17.4 7.4 L19.6 6.6 L21.4 9.7 L19.6 11.1 C19.7 11.7 19.7 12.3 19.6 12.9 Z',
    'evenodd'
  ),
  person: sym(
    'person',
    'M12 3.2 C9.68 3.2 7.8 5.08 7.8 7.4 C7.8 9.72 9.68 11.6 12 11.6 C14.32 11.6 16.2 9.72 16.2 7.4 C16.2 5.08 14.32 3.2 12 3.2 Z ' +
      'M12 5.1 C13.27 5.1 14.3 6.13 14.3 7.4 C14.3 8.67 13.27 9.7 12 9.7 C10.73 9.7 9.7 8.67 9.7 7.4 C9.7 6.13 10.73 5.1 12 5.1 Z ' +
      'M12 13.4 C8.2 13.4 4.2 15.3 4.2 18.6 V20.4 H19.8 V18.6 C19.8 15.3 15.8 13.4 12 13.4 Z ' +
      'M12 15.3 C14.9 15.3 17.7 16.7 17.9 18.5 H6.1 C6.3 16.7 9.1 15.3 12 15.3 Z',
    'evenodd'
  ),
  'person.fill': sym(
    'person.fill',
    'M12 3.2 C9.68 3.2 7.8 5.08 7.8 7.4 C7.8 9.72 9.68 11.6 12 11.6 C14.32 11.6 16.2 9.72 16.2 7.4 C16.2 5.08 14.32 3.2 12 3.2 Z ' +
      'M12 13.4 C8.2 13.4 4.2 15.3 4.2 18.6 V20.4 H19.8 V18.6 C19.8 15.3 15.8 13.4 12 13.4 Z'
  ),
  'person.circle.fill': sym(
    'person.circle.fill',
    'M12 2 C6.48 2 2 6.48 2 12 C2 17.52 6.48 22 12 22 C17.52 22 22 17.52 22 12 C22 6.48 17.52 2 12 2 Z ' +
      'M12 6.2 C13.77 6.2 15.2 7.63 15.2 9.4 C15.2 11.17 13.77 12.6 12 12.6 C10.23 12.6 8.8 11.17 8.8 9.4 C8.8 7.63 10.23 6.2 12 6.2 Z ' +
      'M12 14.2 C15.1 14.2 17.8 15.9 18.6 18.1 C16.9 19.6 14.6 20.5 12 20.5 C9.4 20.5 7.1 19.6 5.4 18.1 C6.2 15.9 8.9 14.2 12 14.2 Z',
    'evenodd'
  ),
  'person.crop.circle': sym(
    'person.crop.circle',
    P_CIRCLE_RING +
      ' M12 6.4 C10.3 6.4 9 7.7 9 9.4 C9 11.1 10.3 12.4 12 12.4 C13.7 12.4 15 11.1 15 9.4 C15 7.7 13.7 6.4 12 6.4 Z ' +
      'M12 14 C9.1 14 6.5 15.6 5.8 17.8 C7.4 19.2 9.6 20 12 20 C14.4 20 16.6 19.2 18.2 17.8 C17.5 15.6 14.9 14 12 14 Z',
    'evenodd'
  ),
  'person.crop.circle.fill': multiSym(
    'person.crop.circle.fill',
    [
      { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#0A84FF' },
      {
        path:
          'M12 6.2 C13.77 6.2 15.2 7.63 15.2 9.4 C15.2 11.17 13.77 12.6 12 12.6 C10.23 12.6 8.8 11.17 8.8 9.4 C8.8 7.63 10.23 6.2 12 6.2 Z ' +
          'M12 14.2 C15.1 14.2 17.8 15.9 18.6 18.1 C16.9 19.6 14.6 20.5 12 20.5 C9.4 20.5 7.1 19.6 5.4 18.1 C6.2 15.9 8.9 14.2 12 14.2 Z',
        role: 'primary',
        multicolorDefault: '#FFFFFF',
      },
    ],
    'evenodd'
  ),
  'person.2': sym(
    'person.2',
    'M9 4.5 C7.1 4.5 5.5 6.1 5.5 8 C5.5 9.9 7.1 11.5 9 11.5 C10.9 11.5 12.5 9.9 12.5 8 C12.5 6.1 10.9 4.5 9 4.5 Z ' +
      'M9 13.2 C5.7 13.2 2.5 14.9 2.5 18 V19.8 H15.5 V18 C15.5 14.9 12.3 13.2 9 13.2 Z ' +
      'M16.2 6 C14.9 6 13.8 7.1 13.8 8.4 C13.8 9.7 14.9 10.8 16.2 10.8 C17.5 10.8 18.6 9.7 18.6 8.4 C18.6 7.1 17.5 6 16.2 6 Z ' +
      'M16.2 12.6 C15.5 12.6 14.8 12.7 14.2 12.9 C15.9 14.0 17.1 15.7 17.2 17.8 V19.8 H21.5 V17.8 C21.5 14.9 19.1 12.6 16.2 12.6 Z'
  ),
  'person.2.fill': sym(
    'person.2.fill',
    'M9 4.5 C7.1 4.5 5.5 6.1 5.5 8 C5.5 9.9 7.1 11.5 9 11.5 C10.9 11.5 12.5 9.9 12.5 8 C12.5 6.1 10.9 4.5 9 4.5 Z ' +
      'M9 13.2 C5.7 13.2 2.5 14.9 2.5 18 V19.8 H15.5 V18 C15.5 14.9 12.3 13.2 9 13.2 Z ' +
      'M16.2 6 C14.9 6 13.8 7.1 13.8 8.4 C13.8 9.7 14.9 10.8 16.2 10.8 C17.5 10.8 18.6 9.7 18.6 8.4 C18.6 7.1 17.5 6 16.2 6 Z ' +
      'M16.2 12.6 C15.5 12.6 14.8 12.7 14.2 12.9 C15.9 14.0 17.1 15.7 17.2 17.8 V19.8 H21.5 V17.8 C21.5 14.9 19.1 12.6 16.2 12.6 Z'
  ),
  bell: sym(
    'bell',
    'M12 2.5 C11.2 2.5 10.6 3.1 10.6 3.9 V4.5 C7.6 5.1 5.6 7.7 5.6 10.8 V15.4 L3.8 17.4 V18.6 H20.2 V17.4 L18.4 15.4 V10.8 C18.4 7.7 16.4 5.1 13.4 4.5 V3.9 C13.4 3.1 12.8 2.5 12 2.5 Z ' +
      'M12 6.4 C14.5 6.4 16.4 8.3 16.4 10.8 V16.6 H7.6 V10.8 C7.6 8.3 9.5 6.4 12 6.4 Z ' +
      'M9.6 19.6 C9.9 20.9 10.9 21.8 12 21.8 C13.1 21.8 14.1 20.9 14.4 19.6 Z',
    'evenodd'
  ),
  'bell.fill': sym(
    'bell.fill',
    'M12 2.5 C11.2 2.5 10.6 3.1 10.6 3.9 V4.5 C7.6 5.1 5.6 7.7 5.6 10.8 V15.4 L3.8 17.4 V18.6 H20.2 V17.4 L18.4 15.4 V10.8 C18.4 7.7 16.4 5.1 13.4 4.5 V3.9 C13.4 3.1 12.8 2.5 12 2.5 Z ' +
      'M9.6 19.6 C9.9 20.9 10.9 21.8 12 21.8 C13.1 21.8 14.1 20.9 14.4 19.6 Z'
  ),
  'bell.badge': multiSym('bell.badge', [
    {
      path:
        'M12 2.5 C11.2 2.5 10.6 3.1 10.6 3.9 V4.5 C7.6 5.1 5.6 7.7 5.6 10.8 V15.4 L3.8 17.4 V18.6 H20.2 V17.4 L18.4 15.4 V11.4 H16.4 V16.6 H7.6 V10.8 C7.6 8.3 9.5 6.4 12 6.4 V4.5 Z ' +
        'M9.6 19.6 C9.9 20.9 10.9 21.8 12 21.8 C13.1 21.8 14.1 20.9 14.4 19.6 Z',
      role: 'secondary',
      multicolorDefault: '#FFFFFF',
    },
    {
      path: 'M17.5 3.2 C15.8 3.2 14.4 4.6 14.4 6.3 C14.4 8.0 15.8 9.4 17.5 9.4 C19.2 9.4 20.6 8.0 20.6 6.3 C20.6 4.6 19.2 3.2 17.5 3.2 Z',
      role: 'primary',
      multicolorDefault: '#FF3B30',
    },
  ]),
  'bell.badge.fill': multiSym('bell.badge.fill', [
    {
      path:
        'M12 2.5 C11.2 2.5 10.6 3.1 10.6 3.9 V4.5 C7.6 5.1 5.6 7.7 5.6 10.8 V15.4 L3.8 17.4 V18.6 H20.2 V17.4 L18.4 15.4 V10.8 C16.0 10.6 14.0 8.8 13.6 6.4 V4.5 C13.5 3.4 12.8 2.5 12 2.5 Z ' +
        'M9.6 19.6 C9.9 20.9 10.9 21.8 12 21.8 C13.1 21.8 14.1 20.9 14.4 19.6 Z',
      role: 'secondary',
      multicolorDefault: '#FFFFFF',
    },
    {
      path: 'M17.5 3.0 C15.7 3.0 14.3 4.4 14.3 6.2 C14.3 8.0 15.7 9.4 17.5 9.4 C19.3 9.4 20.7 8.0 20.7 6.2 C20.7 4.4 19.3 3.0 17.5 3.0 Z',
      role: 'primary',
      multicolorDefault: '#FF3B30',
    },
  ]),
  'bell.slash': sym(
    'bell.slash',
    'M3.2 2 L22 20.8 L20.6 22.2 L17.0 18.6 H3.8 V17.4 L5.6 15.4 V10.8 C5.6 9.5 6.0 8.2 6.7 7.1 L1.8 3.4 Z ' +
      'M12 2.5 C12.8 2.5 13.4 3.1 13.4 3.9 V4.5 C16.4 5.1 18.4 7.7 18.4 10.8 V14.6 L16.4 12.6 V10.8 C16.4 8.3 14.5 6.4 12 6.4 C11.1 6.4 10.3 6.6 9.6 7.0 L8.2 5.6 C9.0 5.0 9.8 4.7 10.6 4.5 V3.9 C10.6 3.1 11.2 2.5 12 2.5 Z ' +
      'M9.6 19.6 C9.9 20.9 10.9 21.8 12 21.8 C13.1 21.8 14.1 20.9 14.4 19.6 Z'
  ),
  'bell.slash.fill': sym(
    'bell.slash.fill',
    'M3.2 2 L22 20.8 L20.6 22.2 L17.0 18.6 H3.8 V17.4 L5.6 15.4 V10.8 C5.6 9.5 6.0 8.2 6.7 7.1 L1.8 3.4 Z ' +
      'M12 2.5 C12.8 2.5 13.4 3.1 13.4 3.9 V4.5 C16.4 5.1 18.4 7.7 18.4 10.8 V14.6 L8.2 5.6 C9.0 5.0 9.8 4.7 10.6 4.5 V3.9 C10.6 3.1 11.2 2.5 12 2.5 Z ' +
      'M9.6 19.6 C9.9 20.9 10.9 21.8 12 21.8 C13.1 21.8 14.1 20.9 14.4 19.6 Z'
  ),
  heart: sym(
    'heart',
    'M12 21.35 L10.55 20.03 C5.4 15.36 2 12.28 2 8.5 C2 5.42 4.42 3 7.5 3 C9.24 3 10.91 3.81 12 5.09 C13.09 3.81 14.76 3 16.5 3 C19.58 3 22 5.42 22 8.5 C22 12.28 18.6 15.36 13.45 20.04 L12 21.35 Z ' +
      'M12 18.55 C16.35 14.6 19.8 11.45 19.8 8.5 C19.8 6.62 18.38 5.2 16.5 5.2 C14.95 5.2 13.48 6.18 12.92 7.55 H11.08 C10.52 6.18 9.05 5.2 7.5 5.2 C5.62 5.2 4.2 6.62 4.2 8.5 C4.2 11.45 7.65 14.6 12 18.55 Z',
    'evenodd'
  ),
  'heart.fill': multiSym('heart.fill', [
    {
      path: 'M12 21.35 L10.55 20.03 C5.4 15.36 2 12.28 2 8.5 C2 5.42 4.42 3 7.5 3 C9.24 3 10.91 3.81 12 5.09 C13.09 3.81 14.76 3 16.5 3 C19.58 3 22 5.42 22 8.5 C22 12.28 18.6 15.36 13.45 20.04 L12 21.35 Z',
      role: 'primary',
      multicolorDefault: '#FF2D55',
    },
  ]),
  star: sym(
    'star',
    'M12 2.4 L14.5 7.7 L20.4 8.5 L16.0 12.6 L17.1 18.5 L12 15.6 L6.9 18.5 L8.0 12.6 L3.6 8.5 L9.5 7.7 Z'
  ),
  'star.fill': multiSym('star.fill', [
    {
      path: 'M12 1.2 L14.95 7.45 L21.8 8.35 L16.75 13.1 L18.05 19.9 L12 16.55 L5.95 19.9 L7.25 13.1 L2.2 8.35 L9.05 7.45 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
  ]),
  bookmark: sym(
    'bookmark',
    'M6 3 H18 C18.8 3 19.5 3.7 19.5 4.5 V21 L12 16.8 L4.5 21 V4.5 C4.5 3.7 5.2 3 6 3 Z ' +
      'M6.5 5 V17.6 L12 14.5 L17.5 17.6 V5 Z',
    'evenodd'
  ),
  'bookmark.fill': multiSym('bookmark.fill', [
    {
      path: 'M6 3 H18 C18.8 3 19.5 3.7 19.5 4.5 V21 L12 16.8 L4.5 21 V4.5 C4.5 3.7 5.2 3 6 3 Z',
      role: 'primary',
      multicolorDefault: '#FF9500',
    },
  ]),
  folder: sym(
    'folder',
    'M3 5.5 C3 4.4 3.9 3.5 5 3.5 H9.6 L11.6 5.8 H19 C20.1 5.8 21 6.7 21 7.8 V18.5 C21 19.6 20.1 20.5 19 20.5 H5 C3.9 20.5 3 19.6 3 18.5 Z ' +
      'M5 5.5 V18.5 H19 V7.8 H10.7 L8.7 5.5 Z',
    'evenodd'
  ),
  'folder.fill': multiSym('folder.fill', [
    {
      path: 'M3 5.5 C3 4.4 3.9 3.5 5 3.5 H9.6 L11.6 5.8 H19 C20.1 5.8 21 6.7 21 7.8 V18.5 C21 19.6 20.1 20.5 19 20.5 H5 C3.9 20.5 3 19.6 3 18.5 Z',
      role: 'primary',
      multicolorDefault: '#0A84FF',
    },
  ]),
  doc: sym(
    'doc',
    'M5.5 2.5 H14.2 L18.5 6.8 V21.5 H5.5 Z M7.5 4.5 V19.5 H16.5 V8 H13 V4.5 Z',
    'evenodd'
  ),
  'doc.text': sym(
    'doc.text',
    'M5.5 2.5 H14.2 L18.5 6.8 V21.5 H5.5 Z M7.5 4.5 V19.5 H16.5 V8 H13 V4.5 Z ' +
      'M9 11 H15 V12.6 H9 Z M9 14.5 H15 V16.1 H9 Z',
    'evenodd'
  ),
  'doc.text.fill': sym('doc.text.fill', 'M5.5 2.5 H14.2 L18.5 6.8 V21.5 H5.5 Z'),
  'doc.on.doc': sym(
    'doc.on.doc',
    'M8 2.5 H16.5 L20 6 V17 H8 Z M10 4.5 V15 H18 V7 H15.5 V4.5 Z M4 7 H6.5 V19.5 H15.5 V21.5 H4 Z',
    'evenodd'
  ),
  'square.grid.2x2.fill': sym(
    'square.grid.2x2.fill',
    'M3.5 3.5 H10.5 V10.5 H3.5 Z M13.5 3.5 H20.5 V10.5 H13.5 Z M3.5 13.5 H10.5 V20.5 H3.5 Z M13.5 13.5 H20.5 V20.5 H13.5 Z'
  ),

  // ── Media, Device & Connectivity ───────────────────────────────────────────
  'play.fill': sym('play.fill', 'M6 4.2 L20 12 L6 19.8 Z'),
  'pause.fill': sym('pause.fill', 'M6 4 H10.2 V20 H6 Z M13.8 4 H18 V20 H13.8 Z'),
  'stop.fill': sym(
    'stop.fill',
    'M5 5 H19 C19.55 5 20 5.45 20 6 V18 C20 18.55 19.55 19 19 19 H5 C4.45 19 4 18.55 4 18 V6 C4 5.45 4.45 5 5 5 Z'
  ),
  'play.circle.fill': multiSym('play.circle.fill', [
    { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#0A84FF' },
    { path: 'M9.6 7.8 L16.8 12 L9.6 16.2 Z', role: 'primary', multicolorDefault: '#FFFFFF' },
  ]),
  'pause.circle.fill': multiSym('pause.circle.fill', [
    { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#0A84FF' },
    {
      path: 'M8.8 7.8 H11.2 V16.2 H8.8 Z M12.8 7.8 H15.2 V16.2 H12.8 Z',
      role: 'primary',
      multicolorDefault: '#FFFFFF',
    },
  ]),
  'backward.fill': sym(
    'backward.fill',
    'M12 5.5 L3 12 L12 18.5 Z M21 5.5 L12 12 L21 18.5 Z'
  ),
  'forward.fill': sym(
    'forward.fill',
    'M3 5.5 L12 12 L3 18.5 Z M12 5.5 L21 12 L12 18.5 Z'
  ),
  'music.note': sym(
    'music.note',
    'M11 3 H19 V6.2 H13 V16.8 C13 18.7 11.4 20.2 9.5 20.2 C7.6 20.2 6 18.7 6 16.8 C6 14.9 7.6 13.4 9.5 13.4 C10.1 13.4 10.6 13.5 11 13.8 Z'
  ),
  headphones: sym(
    'headphones',
    'M12 3 C6.9 3 3 7.1 3 12.2 V18.5 C3 19.6 3.9 20.5 5 20.5 H7.8 V13.5 H5.2 V12.2 C5.2 8.3 8.2 5.2 12 5.2 C15.8 5.2 18.8 8.3 18.8 12.2 V13.5 H16.2 V20.5 H19 C20.1 20.5 21 19.6 21 18.5 V12.2 C21 7.1 17.1 3 12 3 Z'
  ),
  camera: sym(
    'camera',
    'M8.5 4.5 H15.5 L17 6.8 H20 C21.1 6.8 22 7.7 22 8.8 V18.5 C22 19.6 21.1 20.5 20 20.5 H4 C2.9 20.5 2 19.6 2 18.5 V8.8 C2 7.7 2.9 6.8 4 6.8 H7 Z ' +
      'M4 8.8 V18.5 H20 V8.8 H15.9 L14.4 6.5 H9.6 L8.1 8.8 Z ' +
      'M12 10.2 C13.99 10.2 15.6 11.81 15.6 13.8 C15.6 15.79 13.99 17.4 12 17.4 C10.01 17.4 8.4 15.79 8.4 13.8 C8.4 11.81 10.01 10.2 12 10.2 Z ' +
      'M12 12 C11.01 12 10.2 12.81 10.2 13.8 C10.2 14.79 11.01 15.6 12 15.6 C12.99 15.6 13.8 14.79 13.8 13.8 C13.8 12.81 12.99 12 12 12 Z',
    'evenodd'
  ),
  'camera.fill': sym(
    'camera.fill',
    'M8.5 4.5 H15.5 L17 6.8 H20 C21.1 6.8 22 7.7 22 8.8 V18.5 C22 19.6 21.1 20.5 20 20.5 H4 C2.9 20.5 2 19.6 2 18.5 V8.8 C2 7.7 2.9 6.8 4 6.8 H7 Z ' +
      'M12 10.2 C10.01 10.2 8.4 11.81 8.4 13.8 C8.4 15.79 10.01 17.4 12 17.4 C13.99 17.4 15.6 15.79 15.6 13.8 C15.6 11.81 13.99 10.2 12 10.2 Z',
    'evenodd'
  ),
  photo: sym(
    'photo',
    'M 3.0 3.0 L 15.0 3.0 C 16.1 3.0 17.0 3.9 17.0 5.0 L 17.0 13.0 C 17.0 14.1 16.1 15.0 15.0 15.0 L 3.0 15.0 C 1.9 15.0 1.0 14.1 1.0 13.0 L 1.0 5.0 C 1.0 3.9 1.9 3.0 3.0 3.0 Z ' +
      'M 3.0 4.3 C 2.61 4.3 2.3 4.61 2.3 5.0 L 2.3 11.4 L 4.9 9.1 C 5.25 8.8 5.75 8.8 6.1 9.1 L 7.4 10.3 L 10.7 7.1 C 11.1 6.72 11.72 6.72 12.1 7.12 L 15.7 10.8 L 15.7 5.0 C 15.7 4.61 15.39 4.3 15.0 4.3 Z ' +
      'M 5.6 5.5 C 6.43 5.5 7.1 6.17 7.1 7.0 C 7.1 7.83 6.43 8.5 5.6 8.5 C 4.77 8.5 4.1 7.83 4.1 7.0 C 4.1 6.17 4.77 5.5 5.6 5.5 Z',
    'evenodd',
    { width: 18, height: 18 }
  ),
  'mic.fill': sym(
    'mic.fill',
    'M12 2.5 C10.07 2.5 8.5 4.07 8.5 6 V12 C8.5 13.93 10.07 15.5 12 15.5 C13.93 15.5 15.5 13.93 15.5 12 V6 C15.5 4.07 13.93 2.5 12 2.5 Z ' +
      'M6 11.5 H7.8 C7.8 13.82 9.68 15.7 12 15.7 C14.32 15.7 16.2 13.82 16.2 11.5 H18 C18 14.52 15.78 17.02 12.9 17.44 V20 H16 V21.8 H8 V20 H11.1 V17.44 C8.22 17.02 6 14.52 6 11.5 Z'
  ),
  'speaker.wave.2.fill': sym(
    'speaker.wave.2.fill',
    'M3 9.2 H7.2 L12.5 4.5 V19.5 L7.2 14.8 H3 Z ' +
      'M15.2 8.6 C16.6 9.5 17.5 10.7 17.5 12 C17.5 13.3 16.6 14.5 15.2 15.4 L14.1 13.9 C15.0 13.3 15.6 12.7 15.6 12 C15.6 11.3 15.0 10.7 14.1 10.1 Z ' +
      'M17.5 6.2 C19.8 7.6 21.2 9.7 21.2 12 C21.2 14.3 19.8 16.4 17.5 17.8 L16.4 16.2 C18.2 15.1 19.3 13.6 19.3 12 C19.3 10.4 18.2 8.9 16.4 7.8 Z'
  ),
  'speaker.slash.fill': sym(
    'speaker.slash.fill',
    'M3.2 2 L22 20.8 L20.6 22.2 L13.5 15.1 V19.5 L8.2 14.8 H4 V9.2 H7.6 L1.8 3.4 Z M13.5 4.5 V10.5 L10.2 7.2 Z'
  ),
  'cellular.bars': sym(
    'cellular.bars',
    'M0 8.5 H2.8 V12 H0 Z M4.6 6 H7.4 V12 H4.6 Z M9.2 3.2 H12 V12 H9.2 Z M13.8 0 H16.6 V12 H13.8 Z',
    'nonzero',
    { width: 17, height: 12 }
  ),
  wifi: sym(
    'wifi',
    'M8 10.2 C8.85 10.2 9.5 10.85 9.5 11.7 C9.5 12.55 8.85 13.2 8 13.2 C7.15 13.2 6.5 12.55 6.5 11.7 C6.5 10.85 7.15 10.2 8 10.2 Z ' +
      'M4.8 7.9 C6.6 6.3 9.4 6.3 11.2 7.9 L10.0 9.1 C8.9 8.1 7.1 8.1 6.0 9.1 Z ' +
      'M2.4 5.5 C5.5 2.7 10.5 2.7 13.6 5.5 L12.4 6.7 C9.9 4.5 6.1 4.5 3.6 6.7 Z ' +
      'M0.1 3.1 C4.5 -0.9 11.5 -0.9 15.9 3.1 L14.7 4.3 C11.0 0.9 5.0 0.9 1.3 4.3 Z',
    'nonzero',
    { width: 16, height: 14 }
  ),
  'wifi.light': sym(
    'wifi.light',
    'M 9.17 10.2 C 10.1 10.2 10.85 10.95 10.85 11.88 C 10.85 12.8 10.1 13.33 9.17 13.33 C 8.24 13.33 7.49 12.8 7.49 11.88 C 7.49 10.95 8.24 10.2 9.17 10.2 Z ' +
      'M 5.0 7.9 C 7.3 5.8 11.03 5.8 13.33 7.9 L 11.85 9.45 C 10.35 8.05 7.98 8.05 6.48 9.45 Z ' +
      'M 1.6 4.6 C 5.8 0.8 12.53 0.8 16.73 4.6 L 15.2 6.18 C 11.85 3.18 6.48 3.18 3.13 6.18 Z',
    'nonzero',
    { width: 19, height: 14 }
  ),
  'wifi.slash': sym(
    'wifi.slash',
    'M3.2 2 L22 20.8 L20.6 22.2 L1.8 3.4 Z ' +
      'M12 16.5 C13.1 16.5 14 17.4 14 18.5 C14 19.6 13.1 20.5 12 20.5 C10.9 20.5 10 19.6 10 18.5 C10 17.4 10.9 16.5 12 16.5 Z ' +
      'M7.4 13.2 C9.0 11.9 11.0 11.5 12.8 12.0 L11.1 13.7 C10.2 13.6 9.3 13.9 8.6 14.5 Z ' +
      'M3.5 9.4 C6.8 6.8 11.3 6.0 15.2 7.2 L13.5 8.9 C10.6 8.2 7.4 8.9 4.9 10.8 Z ' +
      'M18.2 8.7 C19.1 9.2 19.9 9.8 20.7 10.5 L19.3 11.9 C18.4 11.1 17.4 10.4 16.4 9.9 Z'
  ),
  'antenna.radiowaves.left.and.right': sym(
    'antenna.radiowaves.left.and.right',
    'M11 11 H13 V21 H11 Z M12 7.5 C10.6 7.5 9.5 8.6 9.5 10 C9.5 11.4 10.6 12.5 12 12.5 C13.4 12.5 14.5 11.4 14.5 10 C14.5 8.6 13.4 7.5 12 7.5 Z ' +
      'M6.6 5.6 C4.4 7.8 4.4 12.2 6.6 14.4 L8 13 C6.5 11.5 6.5 8.5 8 7 Z ' +
      'M17.4 5.6 L16 7 C17.5 8.5 17.5 11.5 16 13 L17.4 14.4 C19.6 12.2 19.6 7.8 17.4 5.6 Z'
  ),
  airplane: sym(
    'airplane',
    'M21 15.5 V13.5 L13.5 9 V3.8 C13.5 2.8 12.8 2 12 2 C11.2 2 10.5 2.8 10.5 3.8 V9 L3 13.5 V15.5 L10.5 13.2 V18.5 L8.2 20.2 V21.8 L12 20.6 L15.8 21.8 V20.2 L13.5 18.5 V13.2 Z'
  ),
  'car.fill': sym(
    'car.fill',
    'M5.5 6.2 L3.5 11.5 V19.5 H6 V17.5 H18 V19.5 H20.5 V11.5 L18.5 6.2 C18.2 5.4 17.5 5 16.6 5 H7.4 C6.5 5 5.8 5.4 5.5 6.2 Z ' +
      'M7.4 7 H16.6 L17.9 10.5 H6.1 Z M6.5 12.5 C7.3 12.5 8 13.2 8 14 C8 14.8 7.3 15.5 6.5 15.5 C5.7 15.5 5 14.8 5 14 C5 13.2 5.7 12.5 6.5 12.5 Z ' +
      'M17.5 12.5 C18.3 12.5 19 13.2 19 14 C19 14.8 18.3 15.5 17.5 15.5 C16.7 15.5 16 14.8 16 14 C16 13.2 16.7 12.5 17.5 12.5 Z',
    'evenodd'
  ),
  'tram.fill': sym(
    'tram.fill',
    'M6 3.5 C4.9 3.5 4 4.4 4 5.5 V16 C4 17.5 5.2 18.5 6.8 18.5 L5.2 21 H7.6 L9 18.5 H15 L16.4 21 H18.8 L17.2 18.5 C18.8 18.5 20 17.5 20 16 V5.5 C20 4.4 19.1 3.5 18 3.5 Z ' +
      'M6.2 6 H17.8 V11.5 H6.2 Z M7.5 13.8 C8.3 13.8 9 14.5 9 15.3 C9 16.1 8.3 16.8 7.5 16.8 C6.7 16.8 6 16.1 6 15.3 C6 14.5 6.7 13.8 7.5 13.8 Z ' +
      'M16.5 13.8 C17.3 13.8 18 14.5 18 15.3 C18 16.1 17.3 16.8 16.5 16.8 C15.7 16.8 15 16.1 15 15.3 C15 14.5 15.7 13.8 16.5 13.8 Z',
    'evenodd'
  ),
  bicycle: sym(
    'bicycle',
    'M6 12 C3.8 12 2 13.8 2 16 C2 18.2 3.8 20 6 20 C8.2 20 10 18.2 10 16 C10 13.8 8.2 12 6 12 Z M6 13.8 C7.2 13.8 8.2 14.8 8.2 16 C8.2 17.2 7.2 18.2 6 18.2 C4.8 18.2 3.8 17.2 3.8 16 C3.8 14.8 4.8 13.8 6 13.8 Z ' +
      'M18 12 C15.8 12 14 13.8 14 16 C14 18.2 15.8 20 18 20 C20.2 20 22 18.2 22 16 C22 13.8 20.2 12 18 12 Z M18 13.8 C19.2 13.8 20.2 14.8 20.2 16 C20.2 17.2 19.2 18.2 18 18.2 C16.8 18.2 15.8 17.2 15.8 16 C15.8 14.8 16.8 13.8 18 13.8 Z ' +
      'M9 7 H13.2 L16.2 15.5 L14.5 16.1 L12.3 9.8 L8.5 15.6 L7.0 14.6 L10.8 8.8 H9 Z M14 6 H17.5 V7.8 H15.5 L18.5 15.5 L16.8 16.1 L13.8 8.2 Z',
    'evenodd'
  ),
  'battery.bolt': sym(
    'battery.bolt',
    'M6 0 L1 6.5 H5 L4 11 L9 4.5 H5 Z',
    'nonzero',
    { width: 10, height: 11 }
  ),
  'battery.0': sym(
    'battery.0',
    'M2 7 C2 5.9 2.9 5 4 5 H18 C19.1 5 20 5.9 20 7 V17 C20 18.1 19.1 19 18 19 H4 C2.9 19 2 18.1 2 17 Z ' +
      'M4 7 V17 H18 V7 Z M21 9.5 H22.5 V14.5 H21 Z',
    'evenodd'
  ),
  'battery.25': multiSym(
    'battery.25',
    [
      {
        path: 'M2 7 C2 5.9 2.9 5 4 5 H18 C19.1 5 20 5.9 20 7 V17 C20 18.1 19.1 19 18 19 H4 C2.9 19 2 18.1 2 17 Z M4 7 V17 H18 V7 Z M21 9.5 H22.5 V14.5 H21 Z',
        fillRule: 'evenodd',
        role: 'secondary',
        multicolorDefault: '#AEAEB2',
      },
      { path: 'M5.5 8.5 H8.5 V15.5 H5.5 Z', role: 'primary', multicolorDefault: '#FF3B30' },
    ],
    'evenodd'
  ),
  'battery.50': multiSym(
    'battery.50',
    [
      {
        path: 'M2 7 C2 5.9 2.9 5 4 5 H18 C19.1 5 20 5.9 20 7 V17 C20 18.1 19.1 19 18 19 H4 C2.9 19 2 18.1 2 17 Z M4 7 V17 H18 V7 Z M21 9.5 H22.5 V14.5 H21 Z',
        fillRule: 'evenodd',
        role: 'secondary',
        multicolorDefault: '#AEAEB2',
      },
      { path: 'M5.5 8.5 H11.2 V15.5 H5.5 Z', role: 'primary', multicolorDefault: '#FFCC00' },
    ],
    'evenodd'
  ),
  'battery.75': multiSym(
    'battery.75',
    [
      {
        path: 'M2 7 C2 5.9 2.9 5 4 5 H18 C19.1 5 20 5.9 20 7 V17 C20 18.1 19.1 19 18 19 H4 C2.9 19 2 18.1 2 17 Z M4 7 V17 H18 V7 Z M21 9.5 H22.5 V14.5 H21 Z',
        fillRule: 'evenodd',
        role: 'secondary',
        multicolorDefault: '#AEAEB2',
      },
      { path: 'M5.5 8.5 H14.0 V15.5 H5.5 Z', role: 'primary', multicolorDefault: '#34C759' },
    ],
    'evenodd'
  ),
  'battery.100': multiSym(
    'battery.100',
    [
      {
        path: 'M2 7 C2 5.9 2.9 5 4 5 H18 C19.1 5 20 5.9 20 7 V17 C20 18.1 19.1 19 18 19 H4 C2.9 19 2 18.1 2 17 Z M4 7 V17 H18 V7 Z M21 9.5 H22.5 V14.5 H21 Z',
        fillRule: 'evenodd',
        role: 'secondary',
        multicolorDefault: '#AEAEB2',
      },
      { path: 'M5.5 8.5 H16.5 V15.5 H5.5 Z', role: 'primary', multicolorDefault: '#34C759' },
    ],
    'evenodd',
    VB24,
    'M2 7 C2 5.9 2.9 5 4 5 H18 C19.1 5 20 5.9 20 7 V17 C20 18.1 19.1 19 18 19 H4 C2.9 19 2 18.1 2 17 Z ' +
      'M4 7 V17 H18 V7 Z M5.5 8.5 H16.5 V15.5 H5.5 Z M21 9.5 H22.5 V14.5 H21 Z'
  ),
  'battery.100.bolt': multiSym('battery.100.bolt', [
    {
      path: 'M2 7 C2 5.9 2.9 5 4 5 H18 C19.1 5 20 5.9 20 7 V17 C20 18.1 19.1 19 18 19 H4 C2.9 19 2 18.1 2 17 Z M21 9.5 H22.5 V14.5 H21 Z',
      role: 'secondary',
      multicolorDefault: '#34C759',
    },
    {
      path: 'M12.2 6.8 L8.4 12.6 H11.4 L10.4 17.2 L14.6 11.4 H11.6 Z',
      role: 'primary',
      multicolorDefault: '#FFFFFF',
    },
  ]),

  // ── Location, Time & Communication ─────────────────────────────────────────
  location: sym(
    'location',
    'M20.6 3.4 L3.4 10.4 L10.8 13.2 L13.6 20.6 Z M17.5 6.5 L13.4 16.5 L12.0 12.0 L7.5 10.6 Z',
    'evenodd'
  ),
  'location.fill': multiSym('location.fill', [
    {
      path: 'M20.6 3.4 L3.4 10.4 L10.8 13.2 L13.6 20.6 Z',
      role: 'primary',
      multicolorDefault: '#0A84FF',
    },
  ]),
  'location.north.fill': multiSym('location.north.fill', [
    {
      path: 'M12 2.2 L4.4 20.6 L12 16.8 L19.6 20.6 Z',
      role: 'primary',
      multicolorDefault: '#0A84FF',
    },
  ]),
  'location.circle.fill': multiSym('location.circle.fill', [
    { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#0A84FF' },
    {
      path: 'M16.8 7.2 L7.2 11.1 L11.4 12.6 L12.9 16.8 Z',
      role: 'primary',
      multicolorDefault: '#FFFFFF',
    },
  ]),
  mappin: multiSym('mappin', [
    {
      path: 'M12 2.5 C9.5 2.5 7.5 4.5 7.5 7 C7.5 9.5 9.5 11.5 12 11.5 C14.5 11.5 16.5 9.5 16.5 7 C16.5 4.5 14.5 2.5 12 2.5 Z',
      role: 'primary',
      multicolorDefault: '#FF3B30',
    },
    { path: 'M11 11.5 H13 V21.5 H11 Z', role: 'secondary', multicolorDefault: '#AEAEB2' },
  ]),
  'mappin.and.ellipse': multiSym('mappin.and.ellipse', [
    {
      path: 'M12 2.4 C9.5 2.4 7.5 4.4 7.5 6.9 C7.5 9.4 9.5 11.4 12 11.4 C14.5 11.4 16.5 9.4 16.5 6.9 C16.5 4.4 14.5 2.4 12 2.4 Z M11 11.2 H13 V17.5 H11 Z',
      role: 'primary',
      multicolorDefault: '#FF3B30',
    },
    {
      path: 'M12 16.4 C7.4 16.4 4 17.7 4 19.3 C4 20.9 7.4 22.2 12 22.2 C16.6 22.2 20 20.9 20 19.3 C20 17.7 16.6 16.4 12 16.4 Z M12 18.0 C15.3 18.0 17.8 18.7 17.8 19.3 C17.8 19.9 15.3 20.6 12 20.6 C8.7 20.6 6.2 19.9 6.2 19.3 C6.2 18.7 8.7 18.0 12 18.0 Z',
      fillRule: 'evenodd',
      role: 'secondary',
      multicolorDefault: '#AEAEB2',
    },
  ]),
  map: sym(
    'map',
    'M3 5.4 L8.6 3.2 L14.4 5.2 L21 3.2 V18.6 L15.4 20.8 L9.6 18.8 L3 20.8 Z ' +
      'M5 6.7 V18.2 L8.6 16.9 V5.4 Z M10.6 5.8 V17.1 L13.8 18.2 V6.9 Z M15.8 6.8 V18.5 L19 17.3 V5.8 Z',
    'evenodd'
  ),
  'map.fill': sym(
    'map.fill',
    'M3 5.4 L8.6 3.2 V18.6 L3 20.8 Z M10 3.2 L14.4 5.2 V20.8 L10 18.8 Z M15.8 5.2 L21 3.2 V18.6 L15.8 20.8 Z'
  ),
  clock: sym(
    'clock',
    P_CIRCLE_RING + ' M11 6.5 H13 V12.2 L16.6 14.4 L15.6 16.1 L11 13.3 Z',
    'evenodd'
  ),
  'clock.fill': multiSym(
    'clock.fill',
    [
      { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#0A84FF' },
      {
        path: 'M11 6.5 H13 V12.2 L16.6 14.4 L15.6 16.1 L11 13.3 Z',
        role: 'primary',
        multicolorDefault: '#FFFFFF',
      },
    ],
    'evenodd'
  ),
  alarm: sym(
    'alarm',
    'M12 4.5 C7.58 4.5 4 8.08 4 12.5 C4 16.92 7.58 20.5 12 20.5 C16.42 20.5 20 16.92 20 12.5 C20 8.08 16.42 4.5 12 4.5 Z ' +
      'M12 6.5 C15.31 6.5 18 9.19 18 12.5 C18 15.81 15.31 18.5 12 18.5 C8.69 18.5 6 15.81 6 12.5 C6 9.19 8.69 6.5 12 6.5 Z ' +
      'M11 8.5 H13 V12.8 L15.8 14.5 L14.8 16.1 L11 13.8 Z M4.2 3.2 L7.6 5.4 L6.4 7.0 L3.0 4.8 Z M19.8 3.2 L21.0 4.8 L17.6 7.0 L16.4 5.4 Z',
    'evenodd'
  ),
  timer: sym(
    'timer',
    'M9 2 H15 V4 H9 Z M12 5 C7.58 5 4 8.58 4 13 C4 17.42 7.58 21 12 21 C16.42 21 20 17.42 20 13 C20 8.58 16.42 5 12 5 Z ' +
      'M12 7 C15.31 7 18 9.69 18 13 C18 16.31 15.31 19 12 19 C8.69 19 6 16.31 6 13 C6 9.69 8.69 7 12 7 Z M11 8.5 H13 V14 H11 Z',
    'evenodd'
  ),
  calendar: multiSym(
    'calendar',
    [
      {
        path: 'M3 6.5 C3 5.4 3.9 4.5 5 4.5 H19 C20.1 4.5 21 5.4 21 6.5 V9 H3 Z M7 2.5 H9 V5.5 H7 Z M15 2.5 H17 V5.5 H15 Z',
        role: 'primary',
        multicolorDefault: '#FF3B30',
      },
      {
        path: 'M3 9 H21 V19.5 C21 20.6 20.1 21.5 19 21.5 H5 C3.9 21.5 3 20.6 3 19.5 Z M5 11 V19.5 H19 V11 Z',
        fillRule: 'evenodd',
        role: 'secondary',
        multicolorDefault: '#FFFFFF',
      },
    ],
    'evenodd'
  ),
  'calendar.badge.plus': multiSym('calendar.badge.plus', [
    {
      path: 'M3 6.5 C3 5.4 3.9 4.5 5 4.5 H18 C19.1 4.5 20 5.4 20 6.5 V13 H18 V9.5 H5 V18.5 H13 V20.5 H5 C3.9 20.5 3 19.6 3 18.5 Z M7 2.5 H9 V5.5 H7 Z M14 2.5 H16 V5.5 H14 Z',
      role: 'secondary',
      multicolorDefault: '#FFFFFF',
    },
    {
      path: 'M17.5 14 H19.5 V17 H22.5 V19 H19.5 V22 H17.5 V19 H14.5 V17 H17.5 Z',
      role: 'primary',
      multicolorDefault: '#34C759',
    },
  ]),
  envelope: sym(
    'envelope',
    'M3 5.5 C2.4 5.5 2 6 2 6.6 V17.4 C2 18 2.4 18.5 3 18.5 H21 C21.6 18.5 22 18 22 17.4 V6.6 C22 6 21.6 5.5 21 5.5 Z ' +
      'M4.2 7.5 H19.8 L12 12.7 Z M4 9.5 L12 14.8 L20 9.5 V16.5 H4 Z',
    'evenodd'
  ),
  'envelope.fill': multiSym('envelope.fill', [
    {
      path: 'M3 5.5 C2.4 5.5 2 6 2 6.6 V17.4 C2 18 2.4 18.5 3 18.5 H21 C21.6 18.5 22 18 22 17.4 V6.6 C22 6 21.6 5.5 21 5.5 Z M4.2 7.5 L12 12.7 L19.8 7.5 L20.8 8.9 L12 14.8 L3.2 8.9 Z',
      fillRule: 'evenodd',
      role: 'primary',
      multicolorDefault: '#0A84FF',
    },
  ]),
  'envelope.open.fill': sym(
    'envelope.open.fill',
    'M12 2.4 L2 8.8 V19.5 C2 20.3 2.7 21 3.5 21 H20.5 C21.3 21 22 20.3 22 19.5 V8.8 Z M4.2 9.6 L12 4.7 L19.8 9.6 L12 14.5 Z',
    'evenodd'
  ),
  phone: sym(
    'phone',
    'M6.6 3.2 L9.5 3.8 L10.7 8.4 L8.4 10.2 C9.6 12.6 11.4 14.4 13.8 15.6 L15.6 13.3 L20.2 14.5 L20.8 17.4 C20.8 19.3 19.2 20.8 17.3 20.8 C9.8 20.8 3.2 14.2 3.2 6.7 C3.2 4.8 4.7 3.2 6.6 3.2 Z ' +
      'M6.6 5.2 C5.8 5.2 5.2 5.8 5.2 6.7 C5.2 13.1 10.9 18.8 17.3 18.8 C18.2 18.8 18.8 18.2 18.8 17.4 L18.4 16.0 L16.2 15.4 L14.4 17.7 L13.4 17.2 C10.4 15.7 8.3 13.6 6.8 10.6 L6.3 9.6 L8.6 7.8 L8.0 5.6 Z',
    'evenodd'
  ),
  'phone.fill': multiSym('phone.fill', [
    {
      path: 'M6.6 3.2 L9.5 3.8 L10.7 8.4 L8.4 10.2 C9.6 12.6 11.4 14.4 13.8 15.6 L15.6 13.3 L20.2 14.5 L20.8 17.4 C20.8 19.3 19.2 20.8 17.3 20.8 C9.8 20.8 3.2 14.2 3.2 6.7 C3.2 4.8 4.7 3.2 6.6 3.2 Z',
      role: 'primary',
      multicolorDefault: '#34C759',
    },
  ]),
  video: sym(
    'video',
    'M3 6.5 C2.4 6.5 2 7 2 7.6 V16.4 C2 17 2.4 17.5 3 17.5 H14.5 C15.1 17.5 15.5 17 15.5 16.4 V7.6 C15.5 7 15.1 6.5 14.5 6.5 Z ' +
      'M4 8.5 H13.5 V15.5 H4 Z M16.5 10.2 L22 6.8 V17.2 L16.5 13.8 Z',
    'evenodd'
  ),
  'video.fill': multiSym('video.fill', [
    {
      path: 'M3 6.5 C2.4 6.5 2 7 2 7.6 V16.4 C2 17 2.4 17.5 3 17.5 H14.5 C15.1 17.5 15.5 17 15.5 16.4 V7.6 C15.5 7 15.1 6.5 14.5 6.5 Z M16.5 10.2 L22 6.8 V17.2 L16.5 13.8 Z',
      role: 'primary',
      multicolorDefault: '#34C759',
    },
  ]),
  message: sym(
    'message',
    'M12 3 C6.5 3 2 6.8 2 11.5 C2 14.1 3.4 16.4 5.6 18 L4.4 21.5 L8.6 19.6 C9.7 19.9 10.8 20 12 20 C17.5 20 22 16.2 22 11.5 C22 6.8 17.5 3 12 3 Z ' +
      'M12 5 C16.4 5 20 7.9 20 11.5 C20 15.1 16.4 18 12 18 C10.9 18 9.8 17.8 8.8 17.5 L7.2 18.2 L7.6 16.8 C5.4 15.5 4 13.6 4 11.5 C4 7.9 7.6 5 12 5 Z',
    'evenodd'
  ),
  'message.fill': multiSym('message.fill', [
    {
      path: 'M12 3 C6.5 3 2 6.8 2 11.5 C2 14.1 3.4 16.4 5.6 18 L4.4 21.5 L8.6 19.6 C9.7 19.9 10.8 20 12 20 C17.5 20 22 16.2 22 11.5 C22 6.8 17.5 3 12 3 Z',
      role: 'primary',
      multicolorDefault: '#34C759',
    },
  ]),
  'bubble.left': sym(
    'bubble.left',
    'M4 4 H20 C21.1 4 22 4.9 22 6 V16 C22 17.1 21.1 18 20 18 H9 L4 21.5 V18 C2.9 18 2 17.1 2 16 V6 C2 4.9 2.9 4 4 4 Z ' +
      'M4 6 V16 H6 V18 L8.5 16 H20 V6 Z',
    'evenodd'
  ),
  'bubble.left.fill': sym(
    'bubble.left.fill',
    'M4 4 H20 C21.1 4 22 4.9 22 6 V16 C22 17.1 21.1 18 20 18 H9 L4 21.5 V18 C2.9 18 2 17.1 2 16 V6 C2 4.9 2.9 4 4 4 Z'
  ),
  paperplane: sym(
    'paperplane',
    'M21.4 2.6 L2.6 10.2 L10.2 13.8 L13.8 21.4 Z M18.0 6.0 L13.5 16.8 L11.8 12.2 L7.2 10.5 Z',
    'evenodd'
  ),
  'paperplane.fill': multiSym('paperplane.fill', [
    {
      path: 'M21.4 2.6 L2.6 10.2 L10.2 13.8 L13.8 21.4 Z',
      role: 'primary',
      multicolorDefault: '#0A84FF',
    },
  ]),

  // ── Commerce, Charts, Security & Actions ───────────────────────────────────
  cart: sym(
    'cart',
    'M2 4 H5.4 L7.6 14.8 H18.4 L20.6 7.4 H7.2 L7.6 9.2 H18.2 L17.0 13.0 H9.1 L7.0 2.5 H2 Z ' +
      'M9.2 17.2 C8.1 17.2 7.2 18.1 7.2 19.2 C7.2 20.3 8.1 21.2 9.2 21.2 C10.3 21.2 11.2 20.3 11.2 19.2 C11.2 18.1 10.3 17.2 9.2 17.2 Z ' +
      'M16.8 17.2 C15.7 17.2 14.8 18.1 14.8 19.2 C14.8 20.3 15.7 21.2 16.8 21.2 C17.9 21.2 18.8 20.3 18.8 19.2 C18.8 18.1 17.9 17.2 16.8 17.2 Z'
  ),
  'cart.fill': sym(
    'cart.fill',
    'M2 3.5 H5.6 L8.0 14.8 H18.6 L21.2 6.8 H6.8 L6.2 4.0 H2 Z ' +
      'M9.2 17.2 C8.1 17.2 7.2 18.1 7.2 19.2 C7.2 20.3 8.1 21.2 9.2 21.2 C10.3 21.2 11.2 20.3 11.2 19.2 C11.2 18.1 10.3 17.2 9.2 17.2 Z ' +
      'M16.8 17.2 C15.7 17.2 14.8 18.1 14.8 19.2 C14.8 20.3 15.7 21.2 16.8 21.2 C17.9 21.2 18.8 20.3 18.8 19.2 C18.8 18.1 17.9 17.2 16.8 17.2 Z'
  ),
  bag: sym(
    'bag',
    'M7.5 7 V6 C7.5 3.5 9.5 1.5 12 1.5 C14.5 1.5 16.5 3.5 16.5 6 V7 H20 V20.5 C20 21.3 19.3 22 18.5 22 H5.5 C4.7 22 4 21.3 4 20.5 V7 Z ' +
      'M9.5 7 H14.5 V6 C14.5 4.6 13.4 3.5 12 3.5 C10.6 3.5 9.5 4.6 9.5 6 Z M6 9 V20 H18 V9 Z',
    'evenodd'
  ),
  'bag.fill': sym(
    'bag.fill',
    'M7.5 7 V6 C7.5 3.5 9.5 1.5 12 1.5 C14.5 1.5 16.5 3.5 16.5 6 V7 H20 V20.5 C20 21.3 19.3 22 18.5 22 H5.5 C4.7 22 4 21.3 4 20.5 V7 Z ' +
      'M9.5 7 H14.5 V6 C14.5 4.6 13.4 3.5 12 3.5 C10.6 3.5 9.5 4.6 9.5 6 Z',
    'evenodd'
  ),
  creditcard: sym(
    'creditcard',
    'M2 6.5 C2 5.1 3.1 4 4.5 4 H19.5 C20.9 4 22 5.1 22 6.5 V17.5 C22 18.9 20.9 20 19.5 20 H4.5 C3.1 20 2 18.9 2 17.5 Z ' +
      'M4 6 V8.5 H20 V6 Z M4 11 V18 H20 V11 Z',
    'evenodd'
  ),
  'dollarsign.circle.fill': multiSym('dollarsign.circle.fill', [
    { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#34C759' },
    {
      path: 'M11.2 6 H12.8 V7.5 C14.2 7.7 15.2 8.5 15.4 9.8 H13.6 C13.5 9.2 12.9 8.9 12 8.9 C11.0 8.9 10.5 9.3 10.5 9.9 C10.5 10.5 11.1 10.8 12.4 11.1 C14.4 11.5 15.6 12.3 15.6 13.9 C15.6 15.3 14.5 16.2 12.8 16.5 V18 H11.2 V16.5 C9.6 16.2 8.6 15.3 8.4 13.9 H10.2 C10.4 14.6 11.0 15.0 12.0 15.0 C13.1 15.0 13.7 14.6 13.7 14.0 C13.7 13.3 13.1 13.0 11.8 12.7 C9.8 12.3 8.6 11.5 8.6 10.0 C8.6 8.7 9.6 7.8 11.2 7.5 Z',
      role: 'primary',
      multicolorDefault: '#FFFFFF',
    },
  ]),
  'chart.bar.fill': sym(
    'chart.bar.fill',
    'M3 13 H7 V21 H3 Z M10 8 H14 V21 H10 Z M17 3 H21 V21 H17 Z'
  ),
  'chart.line.uptrend.xyaxis': sym(
    'chart.line.uptrend.xyaxis',
    'M3 3 H5 V19 H21 V21 H3 Z ' +
      'M7.2 15.8 L11.5 11.5 L14.5 14.5 L19.8 8.2 L21.2 9.5 L14.6 17.2 L11.5 14.1 L8.6 17.1 Z'
  ),
  'square.and.arrow.up': sym(
    'square.and.arrow.up',
    'M11 5.8 L8.4 8.4 L7 7 L12 2 L17 7 L15.6 8.4 L13 5.8 V15 H11 Z ' +
      'M5 10 H8.5 V12 H7 V19.5 H17 V12 H15.5 V10 H19 C20.1 10 21 10.9 21 12 V19.5 C21 20.6 20.1 21.5 19 21.5 H5 C3.9 21.5 3 20.6 3 19.5 V12 C3 10.9 3.9 10 5 10 Z'
  ),
  'square.and.arrow.down': sym(
    'square.and.arrow.down',
    'M11 2 H13 V11.2 L15.6 8.6 L17 10 L12 15 L7 10 L8.4 8.6 L11 11.2 Z ' +
      'M5 10 H8.5 V12 H7 V19.5 H17 V12 H15.5 V10 H19 C20.1 10 21 10.9 21 12 V19.5 C21 20.6 20.1 21.5 19 21.5 H5 C3.9 21.5 3 20.6 3 19.5 V12 C3 10.9 3.9 10 5 10 Z'
  ),
  'square.and.pencil': sym(
    'square.and.pencil',
    'M4 5 H12 V7 H6 V19 H18 V13 H20 V19.5 C20 20.3 19.3 21 18.5 21 H5.5 C4.7 21 4 20.3 4 19.5 Z ' +
      'M10 14.8 V17.5 H12.7 L20.4 9.8 L17.7 7.1 Z M21.7 8.5 C22.1 8.1 22.1 7.5 21.7 7.1 L19.9 5.3 C19.5 4.9 18.9 4.9 18.5 5.3 L17.1 6.7 L19.8 9.4 Z'
  ),
  trash: sym(
    'trash',
    'M9 3 H15 V5 H20 V7 H4 V5 H9 Z ' +
      'M5.8 8.5 H18.2 L17.2 20.5 C17.1 21.3 16.4 22 15.5 22 H8.5 C7.6 22 6.9 21.3 6.8 20.5 Z ' +
      'M7.8 10.5 L8.6 20 H15.4 L16.2 10.5 Z',
    'evenodd'
  ),
  'trash.fill': multiSym('trash.fill', [
    {
      path:
        'M9 3 H15 V5 H20 V7 H4 V5 H9 Z ' +
        'M5.8 8.5 H18.2 L17.2 20.5 C17.1 21.3 16.4 22 15.5 22 H8.5 C7.6 22 6.9 21.3 6.8 20.5 Z',
      role: 'primary',
      multicolorDefault: '#FF3B30',
    },
  ]),
  pencil: sym(
    'pencil',
    'M3 17.25 V21 H6.75 L17.81 9.94 L14.06 6.19 Z M20.71 7.04 C21.1 6.65 21.1 6.02 20.71 5.63 L18.37 3.29 C17.98 2.9 17.35 2.9 16.96 3.29 L15.13 5.12 L18.88 8.87 Z'
  ),
  ellipsis: sym(
    'ellipsis',
    'M5 10 C3.9 10 3 10.9 3 12 C3 13.1 3.9 14 5 14 C6.1 14 7 13.1 7 12 C7 10.9 6.1 10 5 10 Z ' +
      'M12 10 C10.9 10 10 10.9 10 12 C10 13.1 10.9 14 12 14 C13.1 14 14 13.1 14 12 C14 10.9 13.1 10 12 10 Z ' +
      'M19 10 C17.9 10 17 10.9 17 12 C17 13.1 17.9 14 19 14 C20.1 14 21 13.1 21 12 C21 10.9 20.1 10 19 10 Z'
  ),
  'info.circle': sym(
    'info.circle',
    P_CIRCLE_RING + ' M11 10.5 H13 V17 H11 Z M11 7 H13 V9 H11 Z',
    'evenodd'
  ),
  'info.circle.fill': multiSym(
    'info.circle.fill',
    [
      { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#0A84FF' },
      {
        path: 'M11 10.5 H13 V17 H11 Z M11 7 H13 V9 H11 Z',
        role: 'primary',
        multicolorDefault: '#FFFFFF',
      },
    ],
    'evenodd',
    VB24,
    P_CIRCLE_20 + ' M11 10.5 H13 V17 H11 Z M11 7 H13 V9 H11 Z'
  ),
  'questionmark.circle': sym(
    'questionmark.circle',
    P_CIRCLE_RING +
      ' M11 15.8 H13 V17.8 H11 Z M12 6.4 C10.0 6.4 8.6 7.6 8.5 9.4 H10.4 C10.5 8.5 11.1 8.0 12 8.0 C12.9 8.0 13.5 8.5 13.5 9.2 C13.5 9.9 13.0 10.3 12.1 10.9 C11.1 11.5 10.8 12.2 10.8 13.8 H12.7 C12.7 12.8 13.0 12.4 13.8 11.8 C14.9 11.1 15.5 10.3 15.5 9.1 C15.5 7.5 14.0 6.4 12 6.4 Z',
    'evenodd'
  ),
  'questionmark.circle.fill': multiSym('questionmark.circle.fill', [
    { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#0A84FF' },
    {
      path:
        'M11 15.8 H13 V17.8 H11 Z M12 6.4 C10.0 6.4 8.6 7.6 8.5 9.4 H10.4 C10.5 8.5 11.1 8.0 12 8.0 C12.9 8.0 13.5 8.5 13.5 9.2 C13.5 9.9 13.0 10.3 12.1 10.9 C11.1 11.5 10.8 12.2 10.8 13.8 H12.7 C12.7 12.8 13.0 12.4 13.8 11.8 C14.9 11.1 15.5 10.3 15.5 9.1 C15.5 7.5 14.0 6.4 12 6.4 Z',
      role: 'primary',
      multicolorDefault: '#FFFFFF',
    },
  ]),
  'exclamationmark.circle': sym(
    'exclamationmark.circle',
    P_CIRCLE_RING + ' M11 6.5 H13 V13.5 H11 Z M11 15.5 H13 V17.5 H11 Z',
    'evenodd'
  ),
  'exclamationmark.circle.fill': multiSym('exclamationmark.circle.fill', [
    { path: P_CIRCLE_20, role: 'secondary', multicolorDefault: '#FF3B30' },
    {
      path: 'M11 6.5 H13 V13.5 H11 Z M11 15.5 H13 V17.5 H11 Z',
      role: 'primary',
      multicolorDefault: '#FFFFFF',
    },
  ]),
  'exclamationmark.triangle': sym(
    'exclamationmark.triangle',
    'M12 2.5 L22 20.5 H2 Z M12 6.6 L5.4 18.5 H18.6 Z M11 10 H13 V14.5 H11 Z M11 15.8 H13 V17.5 H11 Z',
    'evenodd'
  ),
  'exclamationmark.triangle.fill': multiSym(
    'exclamationmark.triangle.fill',
    [
      { path: 'M12 2.5 L22 20.5 H2 Z', role: 'secondary', multicolorDefault: '#FFCC00' },
      {
        path: 'M11 9 H13 V14.5 H11 Z M11 16.2 H13 V18.2 H11 Z',
        role: 'primary',
        multicolorDefault: '#1C1C1E',
      },
    ],
    'evenodd',
    VB24,
    'M12 2.5 L22 20.5 H2 Z M11 9 H13 V14.5 H11 Z M11 16.2 H13 V18.2 H11 Z'
  ),
  lock: sym(
    'lock',
    'M7 10 V7.5 C7 4.74 9.24 2.5 12 2.5 C14.76 2.5 17 4.74 17 7.5 V10 H18.5 C19.6 10 20.5 10.9 20.5 12 V19.5 C20.5 20.6 19.6 21.5 18.5 21.5 H5.5 C4.4 21.5 3.5 20.6 3.5 19.5 V12 C3.5 10.9 4.4 10 5.5 10 Z ' +
      'M9 10 H15 V7.5 C15 5.84 13.66 4.5 12 4.5 C10.34 4.5 9 5.84 9 7.5 Z M5.5 12 V19.5 H18.5 V12 Z',
    'evenodd'
  ),
  'lock.fill': sym(
    'lock.fill',
    'M7 10 V7.5 C7 4.74 9.24 2.5 12 2.5 C14.76 2.5 17 4.74 17 7.5 V10 H18.5 C19.6 10 20.5 10.9 20.5 12 V19.5 C20.5 20.6 19.6 21.5 18.5 21.5 H5.5 C4.4 21.5 3.5 20.6 3.5 19.5 V12 C3.5 10.9 4.4 10 5.5 10 Z ' +
      'M9 10 H15 V7.5 C15 5.84 13.66 4.5 12 4.5 C10.34 4.5 9 5.84 9 7.5 Z',
    'evenodd'
  ),
  'lock.open': sym(
    'lock.open',
    'M15 10 V7.5 C15 5.84 13.66 4.5 12 4.5 C10.6 4.5 9.4 5.5 9.1 6.8 H7.1 C7.5 4.4 9.5 2.5 12 2.5 C14.76 2.5 17 4.74 17 7.5 V10 H18.5 C19.6 10 20.5 10.9 20.5 12 V19.5 C20.5 20.6 19.6 21.5 18.5 21.5 H5.5 C4.4 21.5 3.5 20.6 3.5 19.5 V12 C3.5 10.9 4.4 10 5.5 10 Z ' +
      'M5.5 12 V19.5 H18.5 V12 Z',
    'evenodd'
  ),
  'lock.open.fill': sym(
    'lock.open.fill',
    'M15 10 V7.5 C15 5.84 13.66 4.5 12 4.5 C10.6 4.5 9.4 5.5 9.1 6.8 H7.1 C7.5 4.4 9.5 2.5 12 2.5 C14.76 2.5 17 4.74 17 7.5 V10 H18.5 C19.6 10 20.5 10.9 20.5 12 V19.5 C20.5 20.6 19.6 21.5 18.5 21.5 H5.5 C4.4 21.5 3.5 20.6 3.5 19.5 V12 C3.5 10.9 4.4 10 5.5 10 Z'
  ),
  'key.fill': sym(
    'key.fill',
    'M7.5 7 C4.46 7 2 9.46 2 12.5 C2 15.54 4.46 18 7.5 18 C10.1 18 12.2 16.2 12.8 13.8 H16 V16.5 H18 V13.8 H19.5 V16.5 H21.5 V11.2 H12.8 C12.2 8.8 10.1 7 7.5 7 Z ' +
      'M7.5 10.2 C8.77 10.2 9.8 11.23 9.8 12.5 C9.8 13.77 8.77 14.8 7.5 14.8 C6.23 14.8 5.2 13.77 5.2 12.5 C5.2 11.23 6.23 10.2 7.5 10.2 Z',
    'evenodd'
  ),
  shield: sym(
    'shield',
    'M12 2.2 L4 5.5 V11.5 C4 16.7 7.4 20.9 12 22.2 C16.6 20.9 20 16.7 20 11.5 V5.5 Z ' +
      'M12 4.4 L18 6.9 V11.5 C18 15.6 15.4 18.9 12 20.1 C8.6 18.9 6 15.6 6 11.5 V6.9 Z',
    'evenodd'
  ),
  'shield.fill': multiSym('shield.fill', [
    {
      path: 'M12 2.2 L4 5.5 V11.5 C4 16.7 7.4 20.9 12 22.2 C16.6 20.9 20 16.7 20 11.5 V5.5 Z',
      role: 'primary',
      multicolorDefault: '#0A84FF',
    },
  ]),
  'flame.fill': multiSym('flame.fill', [
    {
      path: 'M12.5 2.2 C12.5 2.2 18.5 6.8 18.5 12.8 C18.5 16.8 15.6 20.8 12 21.5 C8.4 20.8 5.5 16.8 5.5 12.8 C5.5 9.8 7.1 7.2 8.7 5.6 C8.7 8.1 10.2 9.4 10.2 9.4 C10.2 6.2 12.5 2.2 12.5 2.2 Z',
      role: 'primary',
      multicolorDefault: '#FF9500',
    },
  ]),
  'figure.walk': sym(
    'figure.walk',
    'M13.5 3 C14.6 3 15.5 3.9 15.5 5 C15.5 6.1 14.6 7 13.5 7 C12.4 7 11.5 6.1 11.5 5 C11.5 3.9 12.4 3 13.5 3 Z ' +
      'M10.2 8.4 L14.2 8.4 L17.5 11.8 L16.1 13.2 L13.8 10.9 L12.9 14.2 L16.2 17.4 L15.4 21.5 H13.4 L14.0 18.2 L11.0 15.3 L9.4 21.5 H7.4 L9.6 12.4 L8.0 13.8 L6.6 12.4 Z'
  ),
  'book.fill': sym(
    'book.fill',
    'M3 4.5 C5.8 3.6 9.2 3.8 11.3 5.2 V19.8 C9.2 18.5 5.8 18.3 3 19.2 Z ' +
      'M21 4.5 C18.2 3.6 14.8 3.8 12.7 5.2 V19.8 C14.8 18.5 18.2 18.3 21 19.2 Z'
  ),
  sparkles: multiSym('sparkles', [
    {
      path: 'M12.8 7.8 Q13.4 14.8 20.6 15.6 Q13.4 16.4 12.8 23.4 Q12.2 16.4 5.0 15.6 Q12.2 14.8 12.8 7.8 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
    {
      path: 'M5.2 4.6 Q5.7 7.7 8.8 8.2 Q5.7 8.7 5.2 11.8 Q4.7 8.7 1.6 8.2 Q4.7 7.7 5.2 4.6 Z ' +
        'M10.7 0.2 Q11.1 2.4 13.3 2.8 Q11.1 3.2 10.7 5.4 Q10.3 3.2 8.1 2.8 Q10.3 2.4 10.7 0.2 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
  ]),
  globe: sym(
    'globe',
    'M12 2 C6.48 2 2 6.48 2 12 C2 17.52 6.48 22 12 22 C17.52 22 22 17.52 22 12 C22 6.48 17.52 2 12 2 Z ' +
      'M12 4 C13.7 4 15.2 7.3 15.4 11 H8.6 C8.8 7.3 10.3 4 12 4 Z ' +
      'M12 20 C10.3 20 8.8 16.7 8.6 13 H15.4 C15.2 16.7 13.7 20 12 20 Z ' +
      'M4.3 11 C4.7 8.1 6.7 5.7 9.3 4.6 C7.9 6.4 7.0 8.6 6.8 11 Z ' +
      'M19.7 11 H17.2 C17.0 8.6 16.1 6.4 14.7 4.6 C17.3 5.7 19.3 8.1 19.7 11 Z ' +
      'M4.3 13 H6.8 C7.0 15.4 7.9 17.6 9.3 19.4 C6.7 18.3 4.7 15.9 4.3 13 Z ' +
      'M19.7 13 C19.3 15.9 17.3 18.3 14.7 19.4 C16.1 17.6 17.0 15.4 17.2 13 Z',
    'evenodd'
  ),
  link: sym(
    'link',
    'M3.9 12 C3.9 10.3 5.3 8.9 7 8.9 H11 V7 H7 C4.2 7 2 9.2 2 12 C2 14.8 4.2 17 7 17 H11 V15.1 H7 C5.3 15.1 3.9 13.7 3.9 12 Z ' +
      'M8 11 H16 V13 H8 Z ' +
      'M17 7 H13 V8.9 H17 C18.7 8.9 20.1 10.3 20.1 12 C20.1 13.7 18.7 15.1 17 15.1 H13 V17 H17 C19.8 17 22 14.8 22 12 C22 9.2 19.8 7 17 7 Z'
  ),
  paperclip: sym(
    'paperclip',
    'M16.5 6.5 V17.5 C16.5 20.0 14.5 22 12 22 C9.5 22 7.5 20.0 7.5 17.5 V5.5 C7.5 3.6 9.1 2 11 2 C12.9 2 14.5 3.6 14.5 5.5 V16 C14.5 17.1 13.6 18 12.5 18 C11.4 18 10.5 17.1 10.5 16 V7 H12.3 V16 C12.3 16.1 12.4 16.2 12.5 16.2 C12.6 16.2 12.7 16.1 12.7 16 V5.5 C12.7 4.6 11.9 3.8 11 3.8 C10.1 3.8 9.3 4.6 9.3 5.5 V17.5 C9.3 19.0 10.5 20.2 12 20.2 C13.5 20.2 14.7 19.0 14.7 17.5 V6.5 Z'
  ),
  tag: sym(
    'tag',
    'M3 3 H11.2 L21.4 13.2 L13.2 21.4 L3 11.2 Z M5 5 V10.4 L13.2 18.6 L18.6 13.2 L10.4 5 Z ' +
      'M8 6.8 C7.3 6.8 6.8 7.3 6.8 8 C6.8 8.7 7.3 9.2 8 9.2 C8.7 9.2 9.2 8.7 9.2 8 C9.2 7.3 8.7 6.8 8 6.8 Z',
    'evenodd'
  ),
  'tag.fill': sym(
    'tag.fill',
    'M3 3 H11.2 L21.4 13.2 L13.2 21.4 L3 11.2 Z ' +
      'M8 6.8 C7.3 6.8 6.8 7.3 6.8 8 C6.8 8.7 7.3 9.2 8 9.2 C8.7 9.2 9.2 8.7 9.2 8 C9.2 7.3 8.7 6.8 8 6.8 Z',
    'evenodd'
  ),
  flag: sym(
    'flag',
    'M5 3 H7 V21 H5 Z M7 4 H19.5 L17 9.5 L19.5 15 H7 Z M9 6 V13 H16.4 L14.8 9.5 L16.4 6 Z',
    'evenodd'
  ),
  'flag.fill': multiSym('flag.fill', [
    { path: 'M5 3 H7 V21 H5 Z M7 4 H19.5 L17 9.5 L19.5 15 H7 Z', role: 'primary', multicolorDefault: '#FF9500' },
  ]),
  pin: sym(
    'pin',
    'M8 3 H16 V5 H14.5 V10.5 L17 13 V15 H13 V21 H11 V15 H7 V13 L9.5 10.5 V5 H8 Z M11.3 5 V11.3 L9.6 13 H14.4 L12.7 11.3 V5 Z',
    'evenodd'
  ),
  'pin.fill': multiSym('pin.fill', [
    {
      path: 'M8 3 H16 V5 H14.5 V10.5 L17 13 V15 H13 V21 H11 V15 H7 V13 L9.5 10.5 V5 H8 Z',
      role: 'primary',
      multicolorDefault: '#FF9500',
    },
  ]),
  bolt: sym(
    'bolt',
    'M13.5 2 L4.5 13.5 H11.2 L10.2 22 L19.5 10.5 H12.8 Z M11.7 6.7 L11.1 12.2 H15.8 L12.3 16.9 L12.9 11.8 H8.2 Z',
    'evenodd'
  ),
  'bolt.fill': multiSym('bolt.fill', [
    {
      path: 'M13.5 2 L4.5 13.5 H11.2 L10.2 22 L19.5 10.5 H12.8 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
  ]),
  'bolt.slash.fill': sym(
    'bolt.slash.fill',
    'M3.2 2 L22 20.8 L20.6 22.2 L1.8 3.4 Z M13.5 2 L9.5 7.2 L12.8 10.5 H19.5 L16.2 14.6 L12.8 11.2 Z M7.5 9.8 L4.5 13.5 H11.2 L10.2 22 L14.2 16.8 Z'
  ),
  lightbulb: sym(
    'lightbulb',
    'M12 2 C8.1 2 5 5.1 5 9 C5 11.4 6.2 13.5 8 14.8 V17.5 C8 18.3 8.7 19 9.5 19 H14.5 C15.3 19 16 18.3 16 17.5 V14.8 C17.8 13.5 19 11.4 19 9 C19 5.1 15.9 2 12 2 Z ' +
      'M12 4 C14.8 4 17 6.2 17 9 C17 10.8 16.1 12.4 14.6 13.3 L14 13.7 V17 H10 V13.7 L9.4 13.3 C7.9 12.4 7 10.8 7 9 C7 6.2 9.2 4 12 4 Z M9.5 20 H14.5 V22 H9.5 Z',
    'evenodd'
  ),
  'lightbulb.fill': multiSym('lightbulb.fill', [
    {
      path: 'M12 2 C8.1 2 5 5.1 5 9 C5 11.4 6.2 13.5 8 14.8 V17.5 C8 18.3 8.7 19 9.5 19 H14.5 C15.3 19 16 18.3 16 17.5 V14.8 C17.8 13.5 19 11.4 19 9 C19 5.1 15.9 2 12 2 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
    { path: 'M9.5 20 H14.5 V22 H9.5 Z', role: 'secondary', multicolorDefault: '#AEAEB2' },
  ]),
  leaf: sym(
    'leaf',
    'M19.5 4.5 C12.5 4.5 6.2 8.2 4.5 15.2 L3 19.5 L4.8 20.5 L6.8 17.4 C8.2 18.1 9.8 18.5 11.5 18.5 C16.8 18.5 20.5 13.8 20.5 5.5 Z ' +
      'M18.4 6.8 C18.1 12.7 15.2 16.5 11.5 16.5 C10.0 16.5 8.7 16.1 7.6 15.5 C9.4 12.2 13.2 8.6 18.4 6.8 Z',
    'evenodd'
  ),
  'leaf.fill': multiSym('leaf.fill', [
    {
      path: 'M19.5 4.5 C12.5 4.5 6.2 8.2 4.5 15.2 L3 19.5 L4.8 20.5 L6.8 17.4 C8.2 18.1 9.8 18.5 11.5 18.5 C16.8 18.5 20.5 13.8 20.5 5.5 Z',
      role: 'primary',
      multicolorDefault: '#34C759',
    },
  ]),
  'cup.and.saucer.fill': sym(
    'cup.and.saucer.fill',
    'M3 6 H17.5 C19.7 6 21.5 7.8 21.5 10 C21.5 12.2 19.7 14 17.5 14 H16.5 C15.8 16.1 13.9 17.5 11.6 17.5 H8.4 C5.4 17.5 3 15.1 3 12.1 Z ' +
      'M17.5 8 H16.8 V12 H17.5 C18.6 12 19.5 11.1 19.5 10 C19.5 8.9 18.6 8 17.5 8 Z M2 19 H18.5 V21 H2 Z',
    'evenodd'
  ),
  tray: sym(
    'tray',
    'M4 5 H20 L22 14 V19 C22 20.1 21.1 21 20 21 H4 C2.9 21 2 20.1 2 19 V14 Z M5.6 7 L4.2 13.5 H8.5 L9.8 16 H14.2 L15.5 13.5 H19.8 L18.4 7 Z',
    'evenodd'
  ),
  'tray.fill': sym(
    'tray.fill',
    'M4 5 H20 L22 14 V19 C22 20.1 21.1 21 20 21 H4 C2.9 21 2 20.1 2 19 V14 Z M5.6 7 L4.2 13.5 H8.5 L9.8 16 H14.2 L15.5 13.5 H19.8 L18.4 7 Z',
    'evenodd'
  ),
  archivebox: sym(
    'archivebox',
    'M2.5 4 H21.5 V9 H20 V20 H4 V9 H2.5 Z M4.5 6 V7.5 H19.5 V6 Z M6 9 V18 H18 V9 Z M9.5 11.5 H14.5 V13.3 H9.5 Z',
    'evenodd'
  ),
  'archivebox.fill': sym(
    'archivebox.fill',
    'M2.5 4 H21.5 V8.5 H2.5 Z M4 10 H20 V20 H4 Z M9.5 12.5 H14.5 V14.3 H9.5 Z',
    'evenodd'
  ),
  'hammer.fill': sym(
    'hammer.fill',
    'M13.5 3 C11.2 3 9.2 4.2 8 6 L10.5 8.5 L3.2 15.8 L6.2 18.8 L13.5 11.5 L16 14 L19.5 10.5 L15.5 6.5 L17.5 4.5 C16.3 3.5 15 3 13.5 3 Z'
  ),
  'wrench.and.screwdriver.fill': sym(
    'wrench.and.screwdriver.fill',
    'M20.5 17.5 L13.5 10.5 C14.2 8.8 13.8 6.8 12.4 5.4 C10.8 3.8 8.4 3.5 6.6 4.6 L9.4 7.4 L7.4 9.4 L4.6 6.6 C3.5 8.4 3.8 10.8 5.4 12.4 C6.8 13.8 8.8 14.2 10.5 13.5 L17.5 20.5 Z'
  ),
  'paintbrush.fill': sym(
    'paintbrush.fill',
    'M19.8 3.2 C19.0 2.4 17.7 2.4 16.9 3.2 L9.5 10.6 L13.4 14.5 L20.8 7.1 C21.6 6.3 21.6 5.0 20.8 4.2 Z ' +
      'M8.2 12.0 C6.2 12.0 4.8 13.6 4.8 15.6 C4.8 17.0 3.7 18.2 2.5 18.4 C3.8 20.2 6.0 21.2 8.2 21.2 C10.8 21.2 12.8 19.2 12.8 16.6 C12.8 15.9 12.6 15.2 12.3 14.6 Z'
  ),
  'wand.and.stars': sym(
    'wand.and.stars',
    'M3 18.6 L15.6 6 L18 8.4 L5.4 21 Z M17.5 2.5 L18.3 4.7 L20.5 5.5 L18.3 6.3 L17.5 8.5 L16.7 6.3 L14.5 5.5 L16.7 4.7 Z M9.5 3 L10.1 4.6 L11.7 5.2 L10.1 5.8 L9.5 7.4 L8.9 5.8 L7.3 5.2 L8.9 4.6 Z'
  ),
  qrcode: sym(
    'qrcode',
    'M3 3 H10 V10 H3 Z M5 5 V8 H8 V5 Z M14 3 H21 V10 H14 Z M16 5 V8 H19 V5 Z M3 14 H10 V21 H3 Z M5 16 V19 H8 V16 Z M14 14 H17 V17 H14 Z M18 14 H21 V17 H18 Z M14 18 H17 V21 H14 Z M18 18 H21 V21 H18 Z',
    'evenodd'
  ),
  faceid: sym(
    'faceid',
    'M3 7 V4 C3 3.4 3.4 3 4 3 H7 V5 H5 V7 Z M17 3 H20 C20.6 3 21 3.4 21 4 V7 H19 V5 H17 Z M3 17 H5 V19 H7 V21 H4 C3.4 21 3 20.6 3 20 Z M19 17 H21 V20 C21 20.6 20.6 21 20 21 H17 V19 H19 Z ' +
      'M8 8.5 H9.8 V11 H8 Z M14.2 8.5 H16 V11 H14.2 Z M11.2 8.5 H12.8 V13.5 H10.5 V12 H11.2 Z M8.2 15.2 C9.2 16.6 10.6 17.2 12 17.2 C13.4 17.2 14.8 16.6 15.8 15.2 L14.4 14.1 C13.7 15.0 12.9 15.4 12 15.4 C11.1 15.4 10.3 15.0 9.6 14.1 Z'
  ),
  'hand.thumbsup.fill': sym(
    'hand.thumbsup.fill',
    'M3 10 H6.5 V20 H3 Z M8.2 10 L12.4 3.5 C13.2 2.5 14.8 3.0 14.8 4.4 V8.5 H19.2 C20.6 8.5 21.6 9.8 21.2 11.2 L19.6 18.2 C19.3 19.3 18.3 20 17.2 20 H8.2 Z'
  ),
  'hand.thumbsdown.fill': sym(
    'hand.thumbsdown.fill',
    'M3 4 H6.5 V14 H3 Z M8.2 4 H17.2 C18.3 4 19.3 4.7 19.6 5.8 L21.2 12.8 C21.6 14.2 20.6 15.5 19.2 15.5 H14.8 V19.6 C14.8 21.0 13.2 21.5 12.4 20.5 L8.2 14 Z'
  ),
  'hand.raised.fill': sym(
    'hand.raised.fill',
    'M7 11 V5.5 C7 4.7 7.7 4 8.5 4 C9.3 4 10 4.7 10 5.5 V10 H10.8 V3.5 C10.8 2.7 11.5 2 12.3 2 C13.1 2 13.8 2.7 13.8 3.5 V10 H14.6 V4.5 C14.6 3.7 15.3 3 16.1 3 C16.9 3 17.6 3.7 17.6 4.5 V11.2 H18.4 V7.5 C18.4 6.7 19.1 6 19.9 6 C20.7 6 21.4 6.7 21.4 7.5 V15 C21.4 18.9 18.3 22 14.4 22 H11.5 C8.5 22 6.0 20.0 5.2 17.2 L3.4 12.5 C3.1 11.7 3.6 10.8 4.4 10.5 C5.2 10.2 6.1 10.7 6.4 11.5 L7 13 Z'
  ),
  'gift.fill': multiSym('gift.fill', [
    {
      path: 'M3 8.5 H21 V12.5 H3 Z M4.5 13.5 H19.5 V21 H4.5 Z',
      role: 'secondary',
      multicolorDefault: '#FF3B30',
    },
    {
      path: 'M11 8.5 H13 V21 H11 Z M12 8.5 C12 5.2 9.8 3 7.5 3 C5.8 3 4.8 4.2 4.8 5.6 C4.8 7.2 6.2 8.5 8.5 8.5 Z M12 8.5 C12 5.2 14.2 3 16.5 3 C18.2 3 19.2 4.2 19.2 5.6 C19.2 7.2 17.8 8.5 15.5 8.5 Z',
      role: 'primary',
      multicolorDefault: '#FFD60A',
    },
  ]),
};

/**
 * Resolves an SF Symbol name to its vector path specification.
 *
 * Resolution order:
 * 1. Exact match in `SF_SYMBOL_VECTOR_PATHS`.
 * 2. `.fill` fallback to base outline (e.g. `foo.fill` -> `foo`).
 * 3. `null` for unknown symbols (never throws).
 */
export function resolveSfSymbolPath(name: string): SfSymbolVectorSpec | null {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed) return null;

  const exact = SF_SYMBOL_VECTOR_PATHS[trimmed];
  if (exact) return exact;

  if (trimmed.endsWith('.fill')) {
    const baseName = trimmed.slice(0, -'.fill'.length);
    const baseSpec = SF_SYMBOL_VECTOR_PATHS[baseName];
    if (baseSpec) {
      return {
        ...baseSpec,
        viewBox: { ...baseSpec.viewBox },
        ...(baseSpec.layers ? { layers: baseSpec.layers.map((l) => ({ ...l })) } : {}),
      };
    }
  }

  return null;
}

const HIERARCHICAL_ROLE_ALPHA: Record<SfSymbolLayerRole, number> = {
  primary: 1.0,
  secondary: 0.5,
  tertiary: 0.25,
};

/**
 * Resolves a symbol's renderable layers according to its SwiftUI `SymbolRenderingMode`:
 * - `monochrome`: single combined path in `primaryColor`
 * - `hierarchical`: primary 100%, secondary 50%, tertiary 25% of `primaryColor`
 * - `palette`: maps primary/secondary/tertiary to `palette[0..2]` (falling back to `primaryColor`)
 * - `multicolor`: uses each layer's `multicolorDefault` (falling back to `primaryColor`)
 */
export function resolveSfSymbolLayers(
  spec: SfSymbolVectorSpec,
  mode: SfSymbolRenderingMode = 'monochrome',
  primaryColor = '#1C1C1E',
  palette?: readonly string[]
): ResolvedSfSymbolLayer[] {
  if (mode === 'monochrome' || !spec.layers || spec.layers.length === 0) {
    return [
      {
        path: spec.path,
        fillRule: spec.fillRule ?? 'nonzero',
        color: primaryColor,
        opacity: 1,
        role: 'primary',
      },
    ];
  }

  return spec.layers.map((layer) => {
    const fillRule = layer.fillRule ?? 'nonzero';
    const baseOpacity = layer.opacity ?? 1;

    if (mode === 'hierarchical') {
      return {
        path: layer.path,
        fillRule,
        color: primaryColor,
        opacity: Math.max(0, Math.min(1, baseOpacity * HIERARCHICAL_ROLE_ALPHA[layer.role])),
        role: layer.role,
      };
    }

    if (mode === 'palette') {
      const p0 = palette?.[0] ?? primaryColor;
      const p1 = palette?.[1] ?? p0;
      const p2 = palette?.[2] ?? p1;
      const color =
        layer.role === 'primary' ? p0 : layer.role === 'secondary' ? p1 : p2;
      const fallbackAlpha =
        !palette || palette.length <= 1 ? HIERARCHICAL_ROLE_ALPHA[layer.role] : 1;
      return {
        path: layer.path,
        fillRule,
        color,
        opacity: Math.max(0, Math.min(1, baseOpacity * fallbackAlpha)),
        role: layer.role,
      };
    }

    // multicolor
    return {
      path: layer.path,
      fillRule,
      color: layer.multicolorDefault ?? primaryColor,
      opacity: Math.max(0, Math.min(1, baseOpacity)),
      role: layer.role,
    };
  });
}
