import fs from 'node:fs';
import path from 'node:path';
import { expandBuildSetting, type ParsedXcodeTarget, type XcodeBuildSettings } from './xcode-targets.ts';

/** Settings that Xcode gives every target, where the target doesn't set them itself. */
const TARGET_DEFAULTS = {
  PRODUCT_NAME: ['$(TARGET_NAME)'],
  EXECUTABLE_NAME: ['$(PRODUCT_NAME)'],
  PRODUCT_MODULE_NAME: ['$(PRODUCT_NAME)'],
  DEVELOPMENT_LANGUAGE: ['en'],
  PRODUCT_BUNDLE_PACKAGE_TYPE: ['APPL'],
};

/** Keys that GENERATE_INFOPLIST_FILE fills from a setting of another name (Xcode build settings reference). */
const GENERATED_KEYS: ReadonlyArray<readonly [key: string, setting: string]> = [
  ['CFBundleIdentifier', 'PRODUCT_BUNDLE_IDENTIFIER'],
  ['CFBundleName', 'PRODUCT_NAME'],
  ['CFBundleExecutable', 'EXECUTABLE_NAME'],
  ['CFBundlePackageType', 'PRODUCT_BUNDLE_PACKAGE_TYPE'],
  ['CFBundleShortVersionString', 'MARKETING_VERSION'],
  ['CFBundleVersion', 'CURRENT_PROJECT_VERSION'],
];

const escapeXml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function toXml(value: unknown): string {
  if (typeof value === 'boolean') return `<${value}/>`;
  if (typeof value === 'number') return Number.isInteger(value) ? `<integer>${value}</integer>` : `<real>${value}</real>`;
  if (Array.isArray(value)) return `<array>${value.map(toXml).join('')}</array>`;
  if (typeof value === 'object' && value !== null) return `<dict>${Object.entries(value).map(entryXml).join('')}</dict>`;
  return `<string>${escapeXml(String(value ?? ''))}</string>`;
}

const entryXml = ([key, value]: [string, unknown]): string => `<key>${escapeXml(key)}</key>${toXml(value)}`;

/**
 * The Info.plist that Xcode puts into the app: the target's own file with its settings filled in, and
 * below GENERATE_INFOPLIST_FILE the keys that come from settings. Null when the target has neither.
 */
export function makeInfoPlist(
  target: ParsedXcodeTarget,
  rootDir: string,
  env: Record<string, string | undefined> = process.env
): string | null {
  const settings: XcodeBuildSettings = { ...TARGET_DEFAULTS, ...target.buildSettings, TARGET_NAME: [target.name] };
  const read = (name: string): string | null => {
    const values = expandBuildSetting(settings, name, rootDir, env);
    return values.length > 0 ? values.join(' ') : null;
  };

  let entries = '';
  const file = read('INFOPLIST_FILE');
  if (target.infoProperties) {
    entries = Object.entries(target.infoProperties).map(entryXml).join('');
  } else if (file) {
    const full = path.resolve(rootDir, file);
    const written = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
    const dict = /<plist[^>]*>\s*<dict>([\s\S]*)<\/dict>\s*<\/plist>/.exec(written.replace(/<!--[\s\S]*?-->/g, ''));
    if (!dict) console.warn(`[openpeach] "${full}" is not an XML property list; the app sees only its generated keys`);
    entries = dict?.[1] ?? '';
  }
  // A setting that nobody defines is empty here, as in Xcode. The modifier only changes how an identifier is written.
  entries = entries.replace(/\$(?:\((\w+)(?::\w+)?\)|\{(\w+)(?::\w+)?\})/g, (_, round?: string, curly?: string) =>
    escapeXml(read(round ?? curly ?? '') ?? '')
  );

  if (/^(?:yes|true|1)$/i.test(read('GENERATE_INFOPLIST_FILE') ?? '')) {
    const generated = new Map<string, unknown>();
    for (const [key, setting] of GENERATED_KEYS) generated.set(key, read(setting));
    for (const name of Object.keys(settings)) {
      const key = /^INFOPLIST_KEY_(\w+)$/.exec(name)?.[1];
      // Generated scenes, launch screens and orientations are no plain values, and nothing here reads them.
      if (!key || /_(?:Generation|iPad|iPhone)$|^UISupportedInterfaceOrientations$/.test(key)) continue;
      const value = read(name);
      generated.set(key, value === 'YES' ? true : value === 'NO' ? false : value);
    }
    for (const [key, value] of generated) {
      if (value === null) continue;
      const known = new RegExp(`<key>${key}</key>\\s*(?:<string>[^<]*</string>|<string/>|<true/>|<false/>)`);
      const entry = entryXml([key, value]);
      entries = known.test(entries) ? entries.replace(known, () => entry) : entries + entry;
    }
  }
  if (entries.trim() === '') return null;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>${entries}</dict></plist>
`;
}
