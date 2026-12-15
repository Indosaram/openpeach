/**
 * OpenPeach Core — Shared iOS 27.2 Chrome & SF Symbols Vector Registry
 *
 * Pure TypeScript (zero Node/Bun-specific imports) so it runs identically in
 * Bun host rendering and browser CanvasKit/Skia rendering.
 */

import type { SceneNodeInput } from './scene.ts';

/**
 * Built-in SF Symbols vector SVG path registry for crisp Skia rasterization.
 */
export const SF_SYMBOLS: Record<string, string> = {
  'star.fill':
    'M12 1.2 L14.95 7.45 L21.8 8.35 L16.75 13.1 L18.05 19.9 L12 16.55 L5.95 19.9 L7.25 13.1 L2.2 8.35 L9.05 7.45 Z',
  star:
    'M12 2.4 L14.5 7.7 L20.4 8.5 L16.0 12.6 L17.1 18.5 L12 15.6 L6.9 18.5 L8.0 12.6 L3.6 8.5 L9.5 7.7 Z',
  'chevron.right':
    'M1.2 1.2 L2.5 0 L9.2 6.5 L2.5 13 L1.2 11.8 L6.6 6.5 Z',
  'chevron.left':
    'M8.8 1.2 L7.5 0 L0.8 6.5 L7.5 13 L8.8 11.8 L3.4 6.5 Z',
  photo:
    'M 3.0 3.0 L 15.0 3.0 C 16.1 3.0 17.0 3.9 17.0 5.0 L 17.0 13.0 C 17.0 14.1 16.1 15.0 15.0 15.0 L 3.0 15.0 C 1.9 15.0 1.0 14.1 1.0 13.0 L 1.0 5.0 C 1.0 3.9 1.9 3.0 3.0 3.0 Z ' +
    'M 3.0 4.3 C 2.61 4.3 2.3 4.61 2.3 5.0 L 2.3 11.4 L 4.9 9.1 C 5.25 8.8 5.75 8.8 6.1 9.1 L 7.4 10.3 L 10.7 7.1 C 11.1 6.72 11.72 6.72 12.1 7.12 L 15.7 10.8 L 15.7 5.0 C 15.7 4.61 15.39 4.3 15.0 4.3 Z ' +
    'M 5.6 5.5 C 6.43 5.5 7.1 6.17 7.1 7.0 C 7.1 7.83 6.43 8.5 5.6 8.5 C 4.77 8.5 4.1 7.83 4.1 7.0 C 4.1 6.17 4.77 5.5 5.6 5.5 Z',
  'heart.fill':
    'M12 21.35 L10.55 20.03 C5.4 15.36 2 12.28 2 8.5 C2 5.42 4.42 3 7.5 3 C9.24 3 10.91 3.81 12 5.09 C13.09 3.81 14.76 3 16.5 3 C19.58 3 22 5.42 22 8.5 C22 12.28 18.6 15.36 13.45 20.04 L12 21.35 Z',
  plus:
    'M11 2 H13 V11 H22 V13 H13 V22 H11 V13 H2 V11 H11 Z',
  minus:
    'M2 11 H22 V13 H2 Z',
  checkmark:
    'M9 16.17 L4.83 12 L3.41 13.41 L9 19 L21 7 L19.59 5.59 Z',
  'cellular.bars':
    'M0 8.5 H2.8 V12 H0 Z M4.6 6 H7.4 V12 H4.6 Z M9.2 3.2 H12 V12 H9.2 Z M13.8 0 H16.6 V12 H13.8 Z',
  wifi:
    'M8 10.2 C8.85 10.2 9.5 10.85 9.5 11.7 C9.5 12.55 8.85 13.2 8 13.2 C7.15 13.2 6.5 12.55 6.5 11.7 C6.5 10.85 7.15 10.2 8 10.2 Z ' +
    'M4.8 7.9 C6.6 6.3 9.4 6.3 11.2 7.9 L10.0 9.1 C8.9 8.1 7.1 8.1 6.0 9.1 Z ' +
    'M2.4 5.5 C5.5 2.7 10.5 2.7 13.6 5.5 L12.4 6.7 C9.9 4.5 6.1 4.5 3.6 6.7 Z ' +
    'M0.1 3.1 C4.5 -0.9 11.5 -0.9 15.9 3.1 L14.7 4.3 C11.0 0.9 5.0 0.9 1.3 4.3 Z',
  'wifi.light':
    'M 9.17 10.2 C 10.1 10.2 10.85 10.95 10.85 11.88 C 10.85 12.8 10.1 13.33 9.17 13.33 C 8.24 13.33 7.49 12.8 7.49 11.88 C 7.49 10.95 8.24 10.2 9.17 10.2 Z ' +
    'M 5.0 7.9 C 7.3 5.8 11.03 5.8 13.33 7.9 L 11.85 9.45 C 10.35 8.05 7.98 8.05 6.48 9.45 Z ' +
    'M 1.6 4.6 C 5.8 0.8 12.53 0.8 16.73 4.6 L 15.2 6.18 C 11.85 3.18 6.48 3.18 3.13 6.18 Z',
  'battery.bolt':
    'M6 0 L1 6.5 H5 L4 11 L9 4.5 H5 Z',
};

export function resolveSFSymbolPath(name: string | undefined): string | undefined {
  if (!name) return undefined;
  return SF_SYMBOLS[name];
}

export interface IOSStatusBarOptions {
  width?: number;
  style?: 'dark' | 'light';
  time?: string;
  boltCutoutColor?: string;
}

/**
 * Builds an iOS 27.2 iPhone 17 Pro status bar (`width x 54pt`) for either
 * dark-content (light background) or light-content (dark background) screens.
 */
export function buildIOSStatusBar(options: IOSStatusBarOptions = {}): SceneNodeInput {
  const width = options.width ?? 402;
  const style = options.style ?? 'dark';
  const time = options.time ?? '9:41';

  if (style === 'light') {
    const fg = '#FFFFFF';
    const cutout = options.boltCutoutColor ?? '#25292e';
    const cellBaseX = width - 114;
    const cellBottomY = 38.67;
    const barHeights = [6.33, 8.33, 10.67, 13.0];
    const batX = width - 63;
    const batY = 26.33;
    const batteryGreen = '#34C759';

    const children: SceneNodeInput[] = [
      {
        type: 'Text',
        testID: 'ios-status-time',
        text: time,
        style: {
          position: 'absolute',
          left: 46.0,
          top: 22.5,
          width: 54,
          height: 22,
          fontFamily: 'SF Pro Text',
          fontSize: 16.5,
          fontWeight: '600',
          letterSpacing: -0.35,
          color: fg,
          textAlign: 'center',
        },
      },
      ...barHeights.map(
        (bh, idx): SceneNodeInput => ({
          type: 'View',
          testID: `ios-status-cell-${idx}`,
          style: {
            position: 'absolute',
            left: cellBaseX + idx * 5.33,
            top: cellBottomY - bh,
            width: 3.33,
            height: bh,
            backgroundColor: fg,
            borderRadius: 1.3,
          },
        })
      ),
      {
        type: 'View',
        testID: 'ios-status-wifi',
        svgPath: SF_SYMBOLS['wifi.light'],
        style: {
          position: 'absolute',
          left: width - 88.33,
          top: 25.67,
          width: 18.33,
          height: 13.33,
          color: fg,
        },
      },
      {
        type: 'View',
        testID: 'ios-status-battery-fill',
        style: {
          position: 'absolute',
          left: batX,
          top: batY,
          width: 25,
          height: 13.33,
          backgroundColor: batteryGreen,
          borderRadius: 4.0,
        },
      },
      {
        type: 'View',
        testID: 'ios-status-battery-cap',
        style: {
          position: 'absolute',
          left: batX + 25.67,
          top: batY + 4.0,
          width: 2.0,
          height: 5.0,
          backgroundColor: batteryGreen,
          borderRadius: 1.0,
        },
      },
      {
        type: 'View',
        testID: 'ios-status-battery-bolt-halo',
        svgPath: 'M 7.8 0.2 L 1.2 7.8 L 5.6 7.8 L 4.0 14.1 L 10.8 6.3 L 6.4 6.3 Z',
        style: {
          position: 'absolute',
          left: batX + 6.5,
          top: batY - 0.5,
          width: 12,
          height: 14.3,
          color: cutout,
        },
      },
      {
        type: 'View',
        testID: 'ios-status-battery-bolt',
        svgPath: 'M 6.8 0.4 L 1.5 6.8 L 5.2 6.8 L 3.9 11.9 L 9.1 5.5 L 5.4 5.5 Z',
        style: {
          position: 'absolute',
          left: batX + 7.2,
          top: batY + 0.5,
          width: 10.6,
          height: 12.3,
          color: '#929496',
        },
      },
    ];

    return {
      type: 'View',
      testID: 'ios-status-bar',
      style: {
        position: 'absolute',
        left: 0,
        top: 0,
        width,
        height: 54,
        backgroundColor: 'transparent',
      },
      children,
    };
  }

  // Default dark-content iOS 27.2 status bar
  return {
    type: 'View',
    testID: 'ios-status-bar',
    style: {
      flexDirection: 'row',
      width,
      height: 54,
      paddingLeft: 55.67,
      paddingRight: 35,
      paddingTop: 15,
    },
    children: [
      {
        type: 'Text',
        testID: 'status-bar-time',
        text: time,
        style: {
          width: 56,
          height: 20,
          fontFamily: 'SF Pro',
          fontSize: 17,
          fontWeight: '600',
          letterSpacing: -0.43,
          color: '#000000',
          translateY: 7.67,
        },
      },
      {
        type: 'View',
        style: { flex: 1, height: 20 },
      },
      {
        type: 'View',
        testID: 'status-bar-indicators',
        style: {
          flexDirection: 'row',
          width: 79,
          height: 20,
          paddingTop: 10.67,
          gap: 7.5,
        },
        children: [
          {
            type: 'View',
            testID: 'status-bar-cellular',
            svgPath: SF_SYMBOLS['cellular.bars'],
            style: {
              width: 18.67,
              height: 12.67,
              color: '#000000',
            },
          },
          {
            type: 'View',
            testID: 'status-bar-wifi',
            svgPath: SF_SYMBOLS['wifi'],
            style: {
              width: 17.33,
              height: 12.67,
              color: '#000000',
            },
          },
          {
            type: 'View',
            testID: 'status-bar-battery',
            style: {
              flexDirection: 'row',
              width: 28,
              height: 13.33,
              gap: 0.75,
            },
            children: [
              {
                type: 'View',
                style: {
                  width: 25,
                  height: 13.33,
                  borderRadius: 4,
                  backgroundColor: '#34C759',
                  paddingLeft: 8,
                  paddingTop: 1.5,
                },
                children: [
                  {
                    type: 'View',
                    svgPath: SF_SYMBOLS['battery.bolt'],
                    style: {
                      width: 8.5,
                      height: 10.5,
                      color: '#FFFFFF',
                    },
                  },
                ],
              },
              {
                type: 'View',
                style: {
                  width: 1.8,
                  height: 4.5,
                  borderRadius: 1,
                  backgroundColor: '#34C759',
                  translateY: 4.5,
                },
              },
            ],
          },
        ],
      },
    ],
  };
}
