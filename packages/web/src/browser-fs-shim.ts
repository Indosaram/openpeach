/**
 * Browser-safe no-op shim for `node:fs` when bundling `@openpeach/react-native`
 * bridge modules (`expo-core.ts`) into `openpeach-browser-runtime.js`.
 */
export function existsSync(): boolean {
  return false;
}

export function readFileSync(): Uint8Array {
  return new Uint8Array(0);
}

export default {
  existsSync,
  readFileSync,
};
