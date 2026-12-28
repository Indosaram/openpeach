/**
 * Web (WKWebView) device identity profiles derived from `DevicePreset` and
 * measured directly on the iOS 27.2 (24B8117) Simulator WKWebView.
 *
 * Provenance (measured 2026-12-28 via `.omo/work/wk-identity-probe/WKIdentityProbe.app`
 * on temporary `com.apple.CoreSimulator.SimRuntime.iOS-27-2` simulators):
 * - `iphone-17-pro` (`com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro`):
 *   - `navigator.userAgent`:
 *     "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
 *   - `navigator.platform`: "iPhone"
 *   - `navigator.maxTouchPoints`: 5
 *   - `navigator.vendor`: "Apple Computer, Inc."
 *   - Media features: `pointer: coarse`, `any-pointer: coarse`, `hover: none`, `any-hover: none`
 * - `iphone-12-pro` (real iPhone 12 Pro, `iPhone13,3`, iOS 26.6 build `23G71`,
 *   `.omo/evidence/device-iphone12pro/measured.txt`):
 *   - `navigator.userAgent`:
 *     "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
 *   - `navigator.platform`: "iPhone"
 *   - `navigator.maxTouchPoints`: 5
 *   - `navigator.vendor`: "Apple Computer, Inc."
 *   - `ontouchstart in window`: true
 *   - Media features: `pointer: coarse`, `any-pointer: coarse`, `hover: none`, `any-hover: none`
 * - `ipad-pro-11` (`com.apple.CoreSimulator.SimDeviceType.iPad-Pro-11-inch-M5-16GB`):
 *   - `navigator.userAgent`:
 *     "Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
 *   - `navigator.platform`: "iPad"
 *   - `navigator.maxTouchPoints`: 5
 *   - `navigator.vendor`: "Apple Computer, Inc."
 *   - Media features: `pointer: coarse`, `any-pointer: coarse`, `hover: none`, `any-hover: none`
 */

import type { DevicePreset } from '../../core/src/index.ts';

export type WebPointerCapability = 'coarse' | 'fine' | 'none';
export type WebHoverCapability = 'hover' | 'none';

export interface WebDeviceIdentity {
  userAgent: string;
  platform: string;
  vendor: string;
  maxTouchPoints: number;
  pointer: WebPointerCapability;
  hover: WebHoverCapability;
  hasTouch: boolean;
}

export const IOS_WKWEBVIEW_IDENTITY_PROVENANCE = {
  runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2',
  build: '24B8117',
  measuredOn: '2026-12-28',
  iphone: {
    deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    platform: 'iPhone',
    vendor: 'Apple Computer, Inc.',
    maxTouchPoints: 5,
    pointer: 'coarse' as const,
    hover: 'none' as const,
  },
  iphone12Pro: {
    source: 'real-device probe (.omo/evidence/device-iphone12pro/measured.txt)',
    modelIdentifier: 'iPhone13,3',
    osVersion: '26.6',
    build: '23G71',
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    platform: 'iPhone',
    vendor: 'Apple Computer, Inc.',
    maxTouchPoints: 5,
    pointer: 'coarse' as const,
    hover: 'none' as const,
  },
  ipad: {
    deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-11-inch-M5-16GB',
    userAgent:
      'Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    platform: 'iPad',
    vendor: 'Apple Computer, Inc.',
    maxTouchPoints: 5,
    pointer: 'coarse' as const,
    hover: 'none' as const,
  },
} as const;

export function resolveWebDeviceIdentity(preset: DevicePreset): WebDeviceIdentity {
  if (preset.id === 'iphone-12-pro') {
    const m = IOS_WKWEBVIEW_IDENTITY_PROVENANCE.iphone12Pro;
    return {
      userAgent: m.userAgent,
      platform: m.platform,
      vendor: m.vendor,
      maxTouchPoints: m.maxTouchPoints,
      pointer: m.pointer,
      hover: m.hover,
      hasTouch: true,
    };
  }
  if (preset.os === 'ios') {
    const m = IOS_WKWEBVIEW_IDENTITY_PROVENANCE.iphone;
    return {
      userAgent: m.userAgent,
      platform: m.platform,
      vendor: m.vendor,
      maxTouchPoints: m.maxTouchPoints,
      pointer: m.pointer,
      hover: m.hover,
      hasTouch: true,
    };
  }
  if (preset.os === 'ipados') {
    const m = IOS_WKWEBVIEW_IDENTITY_PROVENANCE.ipad;
    return {
      userAgent: m.userAgent,
      platform: m.platform,
      vendor: m.vendor,
      maxTouchPoints: m.maxTouchPoints,
      pointer: m.pointer,
      hover: m.hover,
      hasTouch: true,
    };
  }
  if (preset.os === 'android') {
    return {
      userAgent: `Mozilla/5.0 (Linux; Android ${preset.osVersion}; ${preset.modelName}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36`,
      platform: 'Linux armv8l',
      vendor: 'Google Inc.',
      maxTouchPoints: 5,
      pointer: 'coarse',
      hover: 'none',
      hasTouch: true,
    };
  }
  if (preset.os === 'windows') {
    return {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      platform: 'Win32',
      vendor: 'Google Inc.',
      maxTouchPoints: 0,
      pointer: 'fine',
      hover: 'hover',
      hasTouch: false,
    };
  }
  // macos-desktop
  return {
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    platform: 'MacIntel',
    vendor: 'Apple Computer, Inc.',
    maxTouchPoints: 0,
    pointer: 'fine',
    hover: 'hover',
    hasTouch: false,
  };
}
