/**
 * @openpeach/core — Static Preview Manifest (`previews.json`) Schema & Helpers
 *
 * Pure schema validation, URL protocol allowlisting, and deterministic upsert
 * helpers for the shared S3/R2 `previews.json` index consumed by the Static
 * Remote Console and `openpeach share`.
 */

export const PREVIEW_MANIFEST_VERSION = 1 as const;
export const PREVIEW_MANIFEST_FILENAME = 'previews.json';

export interface PreviewManifestEntry {
  previewId: string;
  project: string;
  branch: string;
  commitSha?: string;
  prNumber?: number;
  url: string;
  framework: string;
  device: string;
  pixelDiffPct?: number;
  updatedAt: string;
}

export interface PreviewManifestV1 {
  version: typeof PREVIEW_MANIFEST_VERSION;
  updatedAt: string;
  previews: PreviewManifestEntry[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertNonEmptyString(value: unknown, fieldPath: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Invalid preview manifest: "${fieldPath}" must be a non-empty string.`);
  }
  return value;
}

function assertAllowedPreviewUrl(rawUrl: unknown, fieldPath: string): string {
  const url = assertNonEmptyString(rawUrl, fieldPath);
  const trimmed = url.trim();

  // Reject control characters or embedded whitespace that could confuse parsers.
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error(`Invalid preview manifest: "${fieldPath}" contains control characters.`);
  }

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
      throw new Error(
        `Invalid preview manifest: "${fieldPath}" must not be a protocol-relative URL ("${trimmed}").`,
      );
    }
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid preview manifest: "${fieldPath}" is not a valid URL ("${trimmed}").`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Invalid preview manifest: "${fieldPath}" uses disallowed URL protocol "${parsed.protocol}".`,
    );
  }

  return trimmed;
}

function validatePreviewManifestEntry(raw: unknown, label: string): PreviewManifestEntry {
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid preview manifest: ${label} must be an object.`);
  }

  const previewId = assertNonEmptyString(raw.previewId, `${label}.previewId`);
  const project = assertNonEmptyString(raw.project, `${label}.project`);
  const branch = assertNonEmptyString(raw.branch, `${label}.branch`);
  const url = assertAllowedPreviewUrl(raw.url, `${label}.url`);
  const framework = assertNonEmptyString(raw.framework, `${label}.framework`);
  const device = assertNonEmptyString(raw.device, `${label}.device`);
  const updatedAt = assertNonEmptyString(raw.updatedAt, `${label}.updatedAt`);

  const entry: PreviewManifestEntry = {
    previewId,
    project,
    branch,
    url,
    framework,
    device,
    updatedAt,
  };

  if (raw.commitSha !== undefined) {
    if (typeof raw.commitSha !== 'string' || raw.commitSha.trim().length === 0) {
      throw new Error(`Invalid preview manifest: "${label}.commitSha" must be a non-empty string.`);
    }
    entry.commitSha = raw.commitSha;
  }

  if (raw.prNumber !== undefined) {
    if (typeof raw.prNumber !== 'number' || !Number.isInteger(raw.prNumber) || raw.prNumber < 0) {
      throw new Error(
        `Invalid preview manifest: "${label}.prNumber" must be a non-negative integer.`,
      );
    }
    entry.prNumber = raw.prNumber;
  }

  if (raw.pixelDiffPct !== undefined) {
    if (typeof raw.pixelDiffPct !== 'number' || !Number.isFinite(raw.pixelDiffPct)) {
      throw new Error(
        `Invalid preview manifest: "${label}.pixelDiffPct" must be a finite number.`,
      );
    }
    entry.pixelDiffPct = raw.pixelDiffPct;
  }

  return entry;
}

function compareUpdatedAtDesc(a: string, b: string): number {
  const timeA = Date.parse(a);
  const timeB = Date.parse(b);
  if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && timeA !== timeB) {
    return timeB - timeA;
  }
  if (a === b) return 0;
  return b < a ? -1 : 1;
}

/**
 * Strictly parses and validates an untrusted `previews.json` payload against
 * `PreviewManifestV1`, enforcing the URL protocol allowlist (`http:`, `https:`,
 * or single-leading-slash relative `/...`).
 */
export function parsePreviewManifest(raw: unknown): PreviewManifestV1 {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid preview manifest: root value must be an object.');
  }

  if (raw.version !== PREVIEW_MANIFEST_VERSION) {
    throw new Error(
      `Invalid preview manifest: expected version ${PREVIEW_MANIFEST_VERSION}, received ${String(raw.version)}.`,
    );
  }

  const updatedAt = assertNonEmptyString(raw.updatedAt, 'updatedAt');

  if (!Array.isArray(raw.previews)) {
    throw new Error('Invalid preview manifest: "previews" must be an array.');
  }

  const previews = raw.previews.map((item, idx) =>
    validatePreviewManifestEntry(item, `previews[${idx}]`),
  );

  return {
    version: PREVIEW_MANIFEST_VERSION,
    updatedAt,
    previews,
  };
}

/**
 * Deterministically inserts or replaces a `PreviewManifestEntry` inside a
 * `PreviewManifestV1` (or initializes a new manifest when `manifest` is `null`).
 *
 * - Validates the incoming entry (including URL protocol allowlist).
 * - Deduplicates by `previewId` OR matching `(project, branch)`.
 * - Sorts entries newest `updatedAt` first (descending).
 * - Caps the resulting list at `maxEntries` (default 100).
 * - Updates top-level `updatedAt`.
 */
export function upsertPreviewManifestEntry(
  manifest: PreviewManifestV1 | null,
  entry: PreviewManifestEntry,
  maxEntries = 100,
): PreviewManifestV1 {
  const validatedEntry = validatePreviewManifestEntry(entry, 'entry');
  const existingManifest = manifest === null ? null : parsePreviewManifest(manifest);

  const filtered = (existingManifest?.previews ?? []).filter(
    (item) =>
      item.previewId !== validatedEntry.previewId &&
      !(item.project === validatedEntry.project && item.branch === validatedEntry.branch),
  );

  const combined = [...filtered, validatedEntry].sort((a, b) =>
    compareUpdatedAtDesc(a.updatedAt, b.updatedAt),
  );

  const cap = Number.isInteger(maxEntries) && maxEntries >= 0 ? maxEntries : 100;
  const capped = combined.slice(0, cap);

  const nextUpdatedAt =
    existingManifest && compareUpdatedAtDesc(existingManifest.updatedAt, validatedEntry.updatedAt) < 0
      ? existingManifest.updatedAt
      : validatedEntry.updatedAt;

  return {
    version: PREVIEW_MANIFEST_VERSION,
    updatedAt: nextUpdatedAt,
    previews: capped,
  };
}
