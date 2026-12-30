/**
 * OpenPeach Core — Full Device, Accessibility, Locale & Simulator Settings
 *
 * Pure TypeScript (zero Node/Bun-specific imports) so it runs identically in
 * Bun host rendering, CLI, React Native runtime, and browser CanvasKit/Skia.
 *
 * Layer priority (lowest -> highest):
 *   defaults < profile < runtime < CLI flags
 */

import {
  DEFAULT_DEVICE_PRESET_ID,
  VALID_DEVICE_PRESET_IDS,
  VALID_FOLDABLE_POSTURES,
  isDevicePresetId,
  type DevicePresetId,
  type FoldablePosture,
} from './device-presets.ts';
import {
  clampDynamicTypeScale,
  type ColorScheme,
  type ThemeEnvironment,
} from './theme-tokens.ts';

export type DeviceOrientation = 'portrait' | 'landscape';
export type LandscapeSide = 'left' | 'right';
export type ColorSchemePreference = 'light' | 'dark' | 'auto';
export type A11yMode = 'off' | 'delayed' | 'active';
export type A11yDepth = 'shallow' | 'deep';

export const FONT_SIZE_MIN = 0.8;
export const FONT_SIZE_STANDARD_MAX = 1.35;
export const FONT_SIZE_MAX = 3.12;
export const DEFAULT_FONT_SIZE = 1.0;

/** Named Apple Dynamic Type / Accessibility (AX1..AX5) font scale presets. */
export const DYNAMIC_TYPE_SCALE_PRESETS = Object.freeze({
  xSmall: 0.82,
  small: 0.88,
  medium: 0.94,
  large: 1.0,
  xLarge: 1.12,
  xxLarge: 1.24,
  xxxLarge: 1.35,
  accessibilityMedium: 1.64,
  accessibilityLarge: 1.94,
  accessibilityExtraLarge: 2.35,
  accessibilityExtraExtraLarge: 2.76,
  accessibilityExtraExtraExtraLarge: 3.12,
} as const);

export interface DeviceSettings {
  // Device
  deviceModel: DevicePresetId;
  posture: FoldablePosture;
  orientation: DeviceOrientation;
  landscapeSide: LandscapeSide;
  dynamicWidth: number;
  dynamicHeight: number;
  osVersionOverride: string | null;
  secureEnclave: boolean;
  predictiveText: boolean;
  hardwareKeyboard: boolean;

  // Appearance & Accessibility
  colorScheme: ColorSchemePreference;
  reduceMotion: boolean;
  boldText: boolean;
  fontSize: number;
  largerAccessibilitySizes: boolean;
  reduceTransparency: boolean;
  increaseContrast: boolean;
  showBorders: boolean;
  onOffLabels: boolean;
  differentiateWithoutColor: boolean;
  smartInvert: boolean;
  preferCrossFadeTransitions: boolean;
  glassTintAmount: number;

  // Language & Region
  language: string;
  preferredLanguages: string[];
  region: string;

  // Simulator Chrome / Display Modes
  showTouches: boolean;
  systemCursor: boolean;
  showFrame: boolean;
  showMenuBar: boolean;
  showStatusBar: boolean;
  showHomeIndicator: boolean;
  alwaysShowLiveWebViews: boolean;
  agentIndicator: boolean;
  screenshotMode: boolean;
  nativeMotion: boolean;
  threeDMode: boolean;
  a11yMode: A11yMode;
  a11yDepth: A11yDepth;
  inspectMode: boolean;
}

export const DEFAULT_DEVICE_SETTINGS: Readonly<DeviceSettings> = Object.freeze({
  // Device
  deviceModel: DEFAULT_DEVICE_PRESET_ID,
  posture: 'closed',
  orientation: 'portrait',
  landscapeSide: 'left',
  dynamicWidth: 375,
  dynamicHeight: 753,
  osVersionOverride: null,
  secureEnclave: true,
  predictiveText: true,
  hardwareKeyboard: false,

  // Appearance & Accessibility
  colorScheme: 'auto',
  reduceMotion: false,
  boldText: false,
  fontSize: DEFAULT_FONT_SIZE,
  largerAccessibilitySizes: false,
  reduceTransparency: false,
  increaseContrast: false,
  showBorders: false,
  onOffLabels: false,
  differentiateWithoutColor: false,
  smartInvert: false,
  preferCrossFadeTransitions: false,
  glassTintAmount: 0.5,

  // Language & Region
  language: 'en',
  preferredLanguages: Object.freeze(['en-US']) as unknown as string[],
  region: 'US',

  // Simulator Chrome / Display Modes
  showTouches: false,
  systemCursor: false,
  showFrame: true,
  showMenuBar: false,
  showStatusBar: true,
  showHomeIndicator: true,
  alwaysShowLiveWebViews: false,
  agentIndicator: true,
  screenshotMode: false,
  nativeMotion: true,
  threeDMode: false,
  a11yMode: 'off',
  a11yDepth: 'shallow',
  inspectMode: false,
});

export type DeviceSettingsKey = keyof DeviceSettings;

const BOOLEAN_KEYS: ReadonlySet<DeviceSettingsKey> = new Set([
  'secureEnclave',
  'predictiveText',
  'hardwareKeyboard',
  'reduceMotion',
  'boldText',
  'largerAccessibilitySizes',
  'reduceTransparency',
  'increaseContrast',
  'showBorders',
  'onOffLabels',
  'differentiateWithoutColor',
  'smartInvert',
  'preferCrossFadeTransitions',
  'showTouches',
  'systemCursor',
  'showFrame',
  'showMenuBar',
  'showStatusBar',
  'showHomeIndicator',
  'alwaysShowLiveWebViews',
  'agentIndicator',
  'screenshotMode',
  'nativeMotion',
  'threeDMode',
  'inspectMode',
]);

const VALID_ORIENTATIONS: readonly DeviceOrientation[] = ['portrait', 'landscape'];
const VALID_LANDSCAPE_SIDES: readonly LandscapeSide[] = ['left', 'right'];
const VALID_COLOR_SCHEMES: readonly ColorSchemePreference[] = ['light', 'dark', 'auto'];
const VALID_A11Y_MODES: readonly A11yMode[] = ['off', 'delayed', 'active'];
const VALID_A11Y_DEPTHS: readonly A11yDepth[] = ['shallow', 'deep'];

export const ALL_DEVICE_SETTINGS_KEYS: readonly DeviceSettingsKey[] = Object.freeze(
  Object.keys(DEFAULT_DEVICE_SETTINGS) as DeviceSettingsKey[]
);

const ALLOWED_KEY_SET: ReadonlySet<string> = new Set(ALL_DEVICE_SETTINGS_KEYS);

export interface DeviceSettingsValidationResult {
  valid: boolean;
  sanitized: Partial<DeviceSettings>;
  errors: string[];
}

export class DeviceSettingsValidationError extends Error {
  readonly errors: readonly string[];

  constructor(errors: readonly string[]) {
    super(`Invalid device settings patch:\n- ${errors.join('\n- ')}`);
    this.name = 'DeviceSettingsValidationError';
    this.errors = [...errors];
  }
}

export function validateDeviceSettingsPatch(patch: unknown): DeviceSettingsValidationResult {
  const errors: string[] = [];
  const sanitized: Partial<DeviceSettings> = {};

  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    return {
      valid: false,
      sanitized: {},
      errors: ['Device settings patch must be a plain object.'],
    };
  }

  for (const [key, rawValue] of Object.entries(patch as Record<string, unknown>)) {
    if (rawValue === undefined) continue;

    if (!ALLOWED_KEY_SET.has(key)) {
      errors.push(`Unknown setting "${key}".`);
      continue;
    }

    const settingKey = key as DeviceSettingsKey;

    if (BOOLEAN_KEYS.has(settingKey)) {
      if (typeof rawValue !== 'boolean') {
        errors.push(`Setting "${key}" must be a boolean, received ${typeof rawValue}.`);
      } else {
        (sanitized as Record<string, unknown>)[settingKey] = rawValue;
      }
      continue;
    }

    switch (settingKey) {
      case 'deviceModel': {
        if (typeof rawValue !== 'string' || !isDevicePresetId(rawValue.trim())) {
          errors.push(
            `Setting "deviceModel" must be a valid preset ID (${VALID_DEVICE_PRESET_IDS.join(', ')}), received ${JSON.stringify(rawValue)}.`
          );
        } else {
          sanitized.deviceModel = rawValue.trim() as DevicePresetId;
        }
        break;
      }
      case 'posture': {
        if (
          typeof rawValue !== 'string' ||
          !(VALID_FOLDABLE_POSTURES as readonly string[]).includes(rawValue)
        ) {
          errors.push(
            `Setting "posture" must be one of ${VALID_FOLDABLE_POSTURES.join(', ')}, received ${JSON.stringify(rawValue)}.`
          );
        } else {
          sanitized.posture = rawValue as FoldablePosture;
        }
        break;
      }
      case 'orientation': {
        if (
          typeof rawValue !== 'string' ||
          !(VALID_ORIENTATIONS as readonly string[]).includes(rawValue)
        ) {
          errors.push(
            `Setting "orientation" must be one of ${VALID_ORIENTATIONS.join(', ')}, received ${JSON.stringify(rawValue)}.`
          );
        } else {
          sanitized.orientation = rawValue as DeviceOrientation;
        }
        break;
      }
      case 'landscapeSide': {
        if (
          typeof rawValue !== 'string' ||
          !(VALID_LANDSCAPE_SIDES as readonly string[]).includes(rawValue)
        ) {
          errors.push(
            `Setting "landscapeSide" must be one of ${VALID_LANDSCAPE_SIDES.join(', ')}, received ${JSON.stringify(rawValue)}.`
          );
        } else {
          sanitized.landscapeSide = rawValue as LandscapeSide;
        }
        break;
      }
      case 'dynamicWidth':
      case 'dynamicHeight': {
        if (
          typeof rawValue !== 'number' ||
          !Number.isFinite(rawValue) ||
          rawValue < 160 ||
          rawValue > 4096
        ) {
          errors.push(
            `Setting "${settingKey}" must be a finite number between 160 and 4096, received ${JSON.stringify(rawValue)}.`
          );
        } else {
          sanitized[settingKey] = Math.round(rawValue);
        }
        break;
      }
      case 'osVersionOverride': {
        if (rawValue === null || rawValue === '') {
          sanitized.osVersionOverride = null;
        } else if (typeof rawValue !== 'string') {
          errors.push(
            `Setting "osVersionOverride" must be a non-empty string or null, received ${typeof rawValue}.`
          );
        } else {
          sanitized.osVersionOverride = rawValue.trim() || null;
        }
        break;
      }
      case 'colorScheme': {
        if (
          typeof rawValue !== 'string' ||
          !(VALID_COLOR_SCHEMES as readonly string[]).includes(rawValue)
        ) {
          errors.push(
            `Setting "colorScheme" must be one of ${VALID_COLOR_SCHEMES.join(', ')}, received ${JSON.stringify(rawValue)}.`
          );
        } else {
          sanitized.colorScheme = rawValue as ColorSchemePreference;
        }
        break;
      }
      case 'fontSize': {
        if (
          typeof rawValue !== 'number' ||
          !Number.isFinite(rawValue) ||
          rawValue < FONT_SIZE_MIN ||
          rawValue > FONT_SIZE_MAX
        ) {
          errors.push(
            `Setting "fontSize" must be a finite number in [${FONT_SIZE_MIN}, ${FONT_SIZE_MAX}], received ${JSON.stringify(rawValue)}.`
          );
        } else {
          sanitized.fontSize = Math.round(rawValue * 10000) / 10000;
        }
        break;
      }
      case 'glassTintAmount': {
        if (
          typeof rawValue !== 'number' ||
          !Number.isFinite(rawValue) ||
          rawValue < 0 ||
          rawValue > 1
        ) {
          errors.push(
            `Setting "glassTintAmount" must be a finite number in [0, 1], received ${JSON.stringify(rawValue)}.`
          );
        } else {
          sanitized.glassTintAmount = Math.round(rawValue * 10000) / 10000;
        }
        break;
      }
      case 'language':
      case 'region': {
        if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
          errors.push(`Setting "${settingKey}" must be a non-empty string.`);
        } else {
          sanitized[settingKey] = rawValue.trim();
        }
        break;
      }
      case 'preferredLanguages': {
        if (
          !Array.isArray(rawValue) ||
          rawValue.length === 0 ||
          rawValue.some((entry) => typeof entry !== 'string' || entry.trim().length === 0)
        ) {
          errors.push(
            'Setting "preferredLanguages" must be a non-empty array of non-empty language tags.'
          );
        } else {
          sanitized.preferredLanguages = rawValue.map((entry) => entry.trim());
        }
        break;
      }
      case 'a11yMode': {
        if (
          typeof rawValue !== 'string' ||
          !(VALID_A11Y_MODES as readonly string[]).includes(rawValue)
        ) {
          errors.push(
            `Setting "a11yMode" must be one of ${VALID_A11Y_MODES.join(', ')}, received ${JSON.stringify(rawValue)}.`
          );
        } else {
          sanitized.a11yMode = rawValue as A11yMode;
        }
        break;
      }
      case 'a11yDepth': {
        if (
          typeof rawValue !== 'string' ||
          !(VALID_A11Y_DEPTHS as readonly string[]).includes(rawValue)
        ) {
          errors.push(
            `Setting "a11yDepth" must be one of ${VALID_A11Y_DEPTHS.join(', ')}, received ${JSON.stringify(rawValue)}.`
          );
        } else {
          sanitized.a11yDepth = rawValue as A11yDepth;
        }
        break;
      }
    }
  }

  return {
    valid: errors.length === 0,
    sanitized,
    errors,
  };
}

function cloneSettings(settings: DeviceSettings): DeviceSettings {
  return {
    ...settings,
    preferredLanguages: [...settings.preferredLanguages],
  };
}

function settingsValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }
  return false;
}

function diffSettingsKeys(prev: DeviceSettings, next: DeviceSettings): DeviceSettingsKey[] {
  const changed: DeviceSettingsKey[] = [];
  for (const key of ALL_DEVICE_SETTINGS_KEYS) {
    if (!settingsValuesEqual(prev[key], next[key])) {
      changed.push(key);
    }
  }
  return changed;
}

export type DeviceSettingsListener = (
  settings: DeviceSettings,
  changedKeys: readonly DeviceSettingsKey[]
) => void;

export interface DeviceSettingsLayers {
  defaults: DeviceSettings;
  profile: Partial<DeviceSettings>;
  runtime: Partial<DeviceSettings>;
  cli: Partial<DeviceSettings>;
  activeProfileName: string | null;
}

export interface ResetDeviceSettingsOptions {
  keepProfile?: boolean;
  keepCli?: boolean;
}

/**
 * Reactive store for simulator device settings enforcing strict layer precedence:
 *   defaults < profile < runtime < CLI flags
 */
export class DeviceSettingsStore {
  private profileLayer: Partial<DeviceSettings> = {};
  private runtimeLayer: Partial<DeviceSettings> = {};
  private cliLayer: Partial<DeviceSettings> = {};
  private activeProfileName: string | null = null;
  private effective: DeviceSettings;
  private listeners = new Set<DeviceSettingsListener>();

  constructor(initial?: {
    profile?: Partial<DeviceSettings>;
    profileName?: string;
    runtime?: Partial<DeviceSettings>;
    cli?: Partial<DeviceSettings> | readonly string[];
  }) {
    this.effective = this.computeEffective();
    if (initial?.profile) {
      this.applyProfile(initial.profile, initial.profileName);
    }
    if (initial?.runtime) {
      this.update(initial.runtime);
    }
    if (initial?.cli) {
      this.applyCliOverrides(initial.cli);
    }
  }

  private computeEffective(): DeviceSettings {
    const merged: DeviceSettings = {
      ...DEFAULT_DEVICE_SETTINGS,
      preferredLanguages: [...DEFAULT_DEVICE_SETTINGS.preferredLanguages],
      ...this.profileLayer,
      ...this.runtimeLayer,
      ...this.cliLayer,
    };
    return cloneSettings(merged);
  }

  private commitAndNotify(): DeviceSettings {
    const prev = this.effective;
    const next = this.computeEffective();
    const changedKeys = diffSettingsKeys(prev, next);
    this.effective = next;
    if (changedKeys.length > 0 && this.listeners.size > 0) {
      for (const listener of Array.from(this.listeners)) {
        listener(cloneSettings(next), changedKeys);
      }
    }
    return cloneSettings(next);
  }

  get(): DeviceSettings {
    return cloneSettings(this.effective);
  }

  getLayers(): DeviceSettingsLayers {
    return {
      defaults: cloneSettings(DEFAULT_DEVICE_SETTINGS as DeviceSettings),
      profile: {
        ...this.profileLayer,
        ...(this.profileLayer.preferredLanguages
          ? { preferredLanguages: [...this.profileLayer.preferredLanguages] }
          : {}),
      },
      runtime: {
        ...this.runtimeLayer,
        ...(this.runtimeLayer.preferredLanguages
          ? { preferredLanguages: [...this.runtimeLayer.preferredLanguages] }
          : {}),
      },
      cli: {
        ...this.cliLayer,
        ...(this.cliLayer.preferredLanguages
          ? { preferredLanguages: [...this.cliLayer.preferredLanguages] }
          : {}),
      },
      activeProfileName: this.activeProfileName,
    };
  }

  /** Merges validated overrides into the runtime layer (overrides defaults & profile, overridden by CLI). */
  update(patch: Partial<DeviceSettings>): DeviceSettings {
    const validated = validateDeviceSettingsPatch(patch);
    if (!validated.valid) {
      throw new DeviceSettingsValidationError(validated.errors);
    }
    this.runtimeLayer = {
      ...this.runtimeLayer,
      ...validated.sanitized,
    };
    return this.commitAndNotify();
  }

  /** Replaces the active profile layer (overrides defaults, overridden by runtime & CLI). */
  applyProfile(profile: Partial<DeviceSettings>, profileName?: string): DeviceSettings {
    const validated = validateDeviceSettingsPatch(profile);
    if (!validated.valid) {
      throw new DeviceSettingsValidationError(validated.errors);
    }
    this.profileLayer = { ...validated.sanitized };
    this.activeProfileName = profileName ?? null;
    return this.commitAndNotify();
  }

  /** Replaces the CLI overrides layer (highest priority: wins over defaults, profile, and runtime). */
  applyCliOverrides(overrides: Partial<DeviceSettings> | readonly string[]): DeviceSettings {
    let patch: Partial<DeviceSettings>;
    if (Array.isArray(overrides)) {
      const parsed = parseSettingsCliFlags(overrides);
      if (parsed.errors.length > 0) {
        throw new DeviceSettingsValidationError(parsed.errors);
      }
      patch = parsed.patch;
    } else {
      const validated = validateDeviceSettingsPatch(overrides);
      if (!validated.valid) {
        throw new DeviceSettingsValidationError(validated.errors);
      }
      patch = validated.sanitized;
    }
    this.cliLayer = { ...patch };
    return this.commitAndNotify();
  }

  /** Resets runtime (and optionally profile / CLI) overrides back to defaults. */
  reset(options: ResetDeviceSettingsOptions = {}): DeviceSettings {
    this.runtimeLayer = {};
    if (!options.keepProfile) {
      this.profileLayer = {};
      this.activeProfileName = null;
    }
    if (!options.keepCli) {
      this.cliLayer = {};
    }
    return this.commitAndNotify();
  }

  subscribe(listener: DeviceSettingsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

// ============================================================================
// CLI Flag Parsing
// ============================================================================

const BOOLEAN_CLI_FLAG_MAP: Readonly<Record<string, DeviceSettingsKey>> = Object.freeze({
  'secure-enclave': 'secureEnclave',
  'predictive-text': 'predictiveText',
  'hardware-keyboard': 'hardwareKeyboard',
  'reduce-motion': 'reduceMotion',
  'bold-text': 'boldText',
  'larger-accessibility-sizes': 'largerAccessibilitySizes',
  'reduce-transparency': 'reduceTransparency',
  'increase-contrast': 'increaseContrast',
  'show-borders': 'showBorders',
  'on-off-labels': 'onOffLabels',
  'differentiate-without-color': 'differentiateWithoutColor',
  'smart-invert': 'smartInvert',
  'prefer-cross-fade-transitions': 'preferCrossFadeTransitions',
  'show-touches': 'showTouches',
  'system-cursor': 'systemCursor',
  'show-frame': 'showFrame',
  'show-menu-bar': 'showMenuBar',
  'show-status-bar': 'showStatusBar',
  'show-home-indicator': 'showHomeIndicator',
  'always-show-live-web-views': 'alwaysShowLiveWebViews',
  'agent-indicator': 'agentIndicator',
  'screenshot-mode': 'screenshotMode',
  'native-motion': 'nativeMotion',
  'three-d-mode': 'threeDMode',
  '3d-mode': 'threeDMode',
  'inspect-mode': 'inspectMode',
});

const VALUE_CLI_FLAG_MAP: Readonly<Record<string, DeviceSettingsKey>> = Object.freeze({
  device: 'deviceModel',
  'device-model': 'deviceModel',
  posture: 'posture',
  orientation: 'orientation',
  'landscape-side': 'landscapeSide',
  'dynamic-width': 'dynamicWidth',
  'dynamic-height': 'dynamicHeight',
  'os-version': 'osVersionOverride',
  'os-version-override': 'osVersionOverride',
  'color-scheme': 'colorScheme',
  'font-size': 'fontSize',
  'font-scale': 'fontSize',
  'glass-tint': 'glassTintAmount',
  'glass-tint-amount': 'glassTintAmount',
  language: 'language',
  'preferred-languages': 'preferredLanguages',
  region: 'region',
  'a11y-mode': 'a11yMode',
  'a11y-depth': 'a11yDepth',
});

export interface ParsedSettingsCliFlags {
  patch: Partial<DeviceSettings>;
  rest: string[];
  errors: string[];
}

function parseBooleanLiteral(raw: string): boolean | null {
  const lowered = raw.trim().toLowerCase();
  if (lowered === 'true' || lowered === '1' || lowered === 'yes' || lowered === 'on') return true;
  if (lowered === 'false' || lowered === '0' || lowered === 'no' || lowered === 'off') return false;
  return null;
}

/**
 * Parses CLI flags into a validated `Partial<DeviceSettings>`, preserving unrecognized
 * arguments in `rest` and reporting invalid values in `errors`.
 */
export function parseSettingsCliFlags(args: readonly string[]): ParsedSettingsCliFlags {
  const rawPatch: Record<string, unknown> = {};
  const rest: string[] = [];
  const errors: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (!token.startsWith('--') || token === '--') {
      rest.push(token);
      continue;
    }

    const eqIdx = token.indexOf('=');
    const flagName = (eqIdx >= 0 ? token.slice(2, eqIdx) : token.slice(2)).trim();
    const inlineValue = eqIdx >= 0 ? token.slice(eqIdx + 1) : undefined;

    // Convenience appearance shorthands
    if (flagName === 'dark' && inlineValue === undefined) {
      rawPatch.colorScheme = 'dark';
      continue;
    }
    if (flagName === 'light' && inlineValue === undefined) {
      rawPatch.colorScheme = 'light';
      continue;
    }

    // Negated boolean flags: --no-show-frame, --no-reduce-motion, etc.
    if (flagName.startsWith('no-')) {
      const positiveName = flagName.slice(3);
      const boolKey = BOOLEAN_CLI_FLAG_MAP[positiveName];
      if (boolKey) {
        if (inlineValue !== undefined) {
          errors.push(`Negated flag "--${flagName}" does not accept a value.`);
        } else {
          rawPatch[boolKey] = false;
        }
        continue;
      }
    }

    // Positive boolean flags: --bold-text or --bold-text=false
    const boolKey = BOOLEAN_CLI_FLAG_MAP[flagName];
    if (boolKey) {
      if (inlineValue !== undefined) {
        const parsed = parseBooleanLiteral(inlineValue);
        if (parsed === null) {
          errors.push(`Flag "--${flagName}" expects a boolean value, received "${inlineValue}".`);
        } else {
          rawPatch[boolKey] = parsed;
        }
      } else {
        rawPatch[boolKey] = true;
      }
      continue;
    }

    // Value flags
    const valueKey = VALUE_CLI_FLAG_MAP[flagName];
    if (valueKey) {
      let value = inlineValue;
      if (value === undefined) {
        if (i + 1 >= args.length) {
          errors.push(`Flag "--${flagName}" requires a value.`);
          continue;
        }
        value = args[++i]!;
      }

      if (
        valueKey === 'dynamicWidth' ||
        valueKey === 'dynamicHeight' ||
        valueKey === 'fontSize' ||
        valueKey === 'glassTintAmount'
      ) {
        const num = Number(value);
        if (!Number.isFinite(num)) {
          errors.push(`Flag "--${flagName}" expects a number, received "${value}".`);
        } else {
          rawPatch[valueKey] = num;
        }
      } else if (valueKey === 'preferredLanguages') {
        const langs = value
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
        rawPatch[valueKey] = langs;
      } else if (valueKey === 'osVersionOverride') {
        rawPatch[valueKey] = value.trim() === 'none' || value.trim() === '' ? null : value.trim();
      } else {
        rawPatch[valueKey] = value;
      }
      continue;
    }

    rest.push(token);
  }

  const validation = validateDeviceSettingsPatch(rawPatch);
  return {
    patch: validation.sanitized,
    rest,
    errors: [...errors, ...validation.errors],
  };
}

// ============================================================================
// Effective Theme Environment Projection
// ============================================================================

export interface EffectiveThemeEnvironment extends ThemeEnvironment {
  /** Resolved concrete color scheme (`'light'` or `'dark'`). */
  colorScheme: ColorScheme;
  /** Standard clamped Dynamic Type scale in `[0.85, 1.5]` for `ThemeEnvironment` compatibility. */
  dynamicTypeScale: number;
  /** Full accessibility-aware font scale supporting Apple AX sizes up to `3.12`. */
  fontScale: number;
  /** True when larger accessibility sizes are enabled or `fontSize > 1.35`. */
  isAccessibilitySize: boolean;
  reduceMotion: boolean;
  boldText: boolean;
  reduceTransparency: boolean;
  increaseContrast: boolean;
  differentiateWithoutColor: boolean;
  smartInvert: boolean;
  preferCrossFadeTransitions: boolean;
  glassTintAmount: number;
}

/**
 * Projects `DeviceSettings` into a concrete `ThemeEnvironment` (resolving `'auto'`
 * against `hostDark` and preserving both standard `dynamicTypeScale` and full AX
 * `fontScale` up to `3.12` plus accessibility traits).
 */
export function toEffectiveThemeEnvironment(
  settings: Pick<
    DeviceSettings,
    | 'colorScheme'
    | 'fontSize'
    | 'largerAccessibilitySizes'
    | 'reduceMotion'
    | 'boldText'
    | 'reduceTransparency'
    | 'increaseContrast'
    | 'differentiateWithoutColor'
    | 'smartInvert'
    | 'preferCrossFadeTransitions'
    | 'glassTintAmount'
  >,
  hostDark = false
): EffectiveThemeEnvironment {
  const resolvedScheme: ColorScheme =
    settings.colorScheme === 'auto'
      ? hostDark
        ? 'dark'
        : 'light'
      : settings.colorScheme === 'dark'
        ? 'dark'
        : 'light';

  const rawFont =
    typeof settings.fontSize === 'number' && Number.isFinite(settings.fontSize)
      ? settings.fontSize
      : DEFAULT_FONT_SIZE;
  const maxFont = settings.largerAccessibilitySizes || rawFont > FONT_SIZE_STANDARD_MAX
    ? FONT_SIZE_MAX
    : FONT_SIZE_STANDARD_MAX;
  const fontScale = Math.round(Math.min(maxFont, Math.max(FONT_SIZE_MIN, rawFont)) * 10000) / 10000;

  const glassTintAmount =
    typeof settings.glassTintAmount === 'number' && Number.isFinite(settings.glassTintAmount)
      ? Math.min(1, Math.max(0, settings.glassTintAmount))
      : 0.5;

  return {
    colorScheme: resolvedScheme,
    dynamicTypeScale: clampDynamicTypeScale(fontScale),
    fontScale,
    isAccessibilitySize:
      Boolean(settings.largerAccessibilitySizes) || fontScale > FONT_SIZE_STANDARD_MAX,
    reduceMotion: Boolean(settings.reduceMotion),
    boldText: Boolean(settings.boldText),
    reduceTransparency: Boolean(settings.reduceTransparency),
    increaseContrast: Boolean(settings.increaseContrast),
    differentiateWithoutColor: Boolean(settings.differentiateWithoutColor),
    smartInvert: Boolean(settings.smartInvert),
    preferCrossFadeTransitions: Boolean(settings.preferCrossFadeTransitions),
    glassTintAmount,
  };
}
