import { describe, expect, test } from 'bun:test';
import {
  PREVIEW_MANIFEST_FILENAME,
  PREVIEW_MANIFEST_VERSION,
  parsePreviewManifest,
  upsertPreviewManifestEntry,
  type PreviewManifestEntry,
  type PreviewManifestV1,
} from '../src/index.ts';

function makeEntry(overrides: Partial<PreviewManifestEntry> = {}): PreviewManifestEntry {
  return {
    previewId: 'prev-1',
    project: 'openpeach-demo',
    branch: 'main',
    commitSha: 'abc1234',
    prNumber: 42,
    url: 'https://previews.openpeach.dev/openpeach-demo/main/index.html',
    framework: 'swiftui',
    device: 'iphone-16-pro',
    pixelDiffPct: 0.12,
    updatedAt: '2026-04-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('PreviewManifestV1 schema & helpers', () => {
  test('exports version and filename constants', () => {
    expect(PREVIEW_MANIFEST_VERSION).toBe(1);
    expect(PREVIEW_MANIFEST_FILENAME).toBe('previews.json');
  });

  test('parsePreviewManifest accepts valid manifests with https, http, and relative /... URLs', () => {
    const raw = {
      version: 1,
      updatedAt: '2026-04-01T12:00:00.000Z',
      previews: [
        makeEntry({
          previewId: 'p-https',
          url: 'https://cdn.example.com/previews/pr-1/index.html',
        }),
        makeEntry({
          previewId: 'p-http',
          branch: 'feat/http',
          url: 'http://localhost:8080/previews/pr-2/',
          commitSha: undefined,
          prNumber: undefined,
          pixelDiffPct: undefined,
        }),
        makeEntry({
          previewId: 'p-rel',
          branch: 'feat/rel',
          url: '/previews/pr-1/',
        }),
      ],
    };

    const parsed = parsePreviewManifest(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.updatedAt).toBe('2026-04-01T12:00:00.000Z');
    expect(parsed.previews).toHaveLength(3);
    expect(parsed.previews[2]?.url).toBe('/previews/pr-1/');
    expect(parsed.previews[1]?.commitSha).toBeUndefined();
    expect(parsed.previews[1]?.prNumber).toBeUndefined();
    expect(parsed.previews[1]?.pixelDiffPct).toBeUndefined();
  });

  test('parsePreviewManifest rejects malformed version and missing required fields', () => {
    expect(() => parsePreviewManifest(null)).toThrow();
    expect(() => parsePreviewManifest([])).toThrow();
    expect(() =>
      parsePreviewManifest({ version: 2, updatedAt: '2026-04-01T12:00:00.000Z', previews: [] }),
    ).toThrow(/version/i);
    expect(() =>
      parsePreviewManifest({ version: '1', updatedAt: '2026-04-01T12:00:00.000Z', previews: [] }),
    ).toThrow(/version/i);
    expect(() => parsePreviewManifest({ version: 1, previews: [] })).toThrow(/updatedAt/i);
    expect(() =>
      parsePreviewManifest({ version: 1, updatedAt: '2026-04-01T12:00:00.000Z' }),
    ).toThrow(/previews/i);

    const requiredFields: Array<keyof PreviewManifestEntry> = [
      'previewId',
      'project',
      'branch',
      'url',
      'framework',
      'device',
      'updatedAt',
    ];
    for (const field of requiredFields) {
      const broken = { ...makeEntry() } as Record<string, unknown>;
      delete broken[field];
      expect(() =>
        parsePreviewManifest({
          version: 1,
          updatedAt: '2026-04-01T12:00:00.000Z',
          previews: [broken],
        }),
      ).toThrow();
    }
  });

  test('parsePreviewManifest rejects disallowed URL protocols and protocol-relative URLs', () => {
    const disallowedUrls = [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      '//evil.com',
      '//evil.com/previews/pr-1/',
      '/\\evil.com/previews/pr-1/',
      'not-a-valid-url',
    ];

    for (const badUrl of disallowedUrls) {
      expect(() =>
        parsePreviewManifest({
          version: 1,
          updatedAt: '2026-04-01T12:00:00.000Z',
          previews: [makeEntry({ url: badUrl })],
        }),
      ).toThrow();
    }
  });

  test('upsertPreviewManifestEntry creates a new manifest when input is null', () => {
    const entry = makeEntry({
      previewId: 'pr-101',
      url: '/previews/pr-101/',
      updatedAt: '2026-04-02T10:00:00.000Z',
    });

    const created = upsertPreviewManifestEntry(null, entry);
    expect(created).toEqual({
      version: 1,
      updatedAt: '2026-04-02T10:00:00.000Z',
      previews: [entry],
    });
  });

  test('upsertPreviewManifestEntry deduplicates by previewId and by (project, branch)', () => {
    const initial: PreviewManifestV1 = {
      version: 1,
      updatedAt: '2026-04-01T10:00:00.000Z',
      previews: [
        makeEntry({
          previewId: 'id-1',
          project: 'app-a',
          branch: 'feat/login',
          commitSha: '1111111',
          updatedAt: '2026-04-01T09:00:00.000Z',
        }),
        makeEntry({
          previewId: 'id-2',
          project: 'app-a',
          branch: 'feat/settings',
          commitSha: '2222222',
          updatedAt: '2026-04-01T10:00:00.000Z',
        }),
      ],
    };

    // Dedup by matching previewId (even if branch changed)
    const afterById = upsertPreviewManifestEntry(
      initial,
      makeEntry({
        previewId: 'id-1',
        project: 'app-a',
        branch: 'feat/login-v2',
        commitSha: '3333333',
        updatedAt: '2026-04-01T11:00:00.000Z',
      }),
    );
    expect(afterById.previews).toHaveLength(2);
    expect(afterById.previews.map((p) => p.previewId)).toEqual(['id-1', 'id-2']);
    expect(afterById.previews[0]?.branch).toBe('feat/login-v2');
    expect(afterById.updatedAt).toBe('2026-04-01T11:00:00.000Z');

    // Dedup by matching (project, branch) even with a brand new previewId
    const afterByProjectBranch = upsertPreviewManifestEntry(
      afterById,
      makeEntry({
        previewId: 'id-99',
        project: 'app-a',
        branch: 'feat/settings',
        commitSha: '4444444',
        updatedAt: '2026-04-01T12:00:00.000Z',
      }),
    );
    expect(afterByProjectBranch.previews).toHaveLength(2);
    expect(afterByProjectBranch.previews.map((p) => p.previewId)).toEqual(['id-99', 'id-1']);
    expect(afterByProjectBranch.previews[0]?.commitSha).toBe('4444444');
    expect(afterByProjectBranch.updatedAt).toBe('2026-04-01T12:00:00.000Z');
  });

  test('upsertPreviewManifestEntry sorts newest updatedAt first and enforces maxEntries cap', () => {
    let manifest: PreviewManifestV1 | null = null;
    const entries: PreviewManifestEntry[] = [
      makeEntry({
        previewId: 'p-old',
        branch: 'b1',
        updatedAt: '2026-04-01T08:00:00.000Z',
      }),
      makeEntry({
        previewId: 'p-newest',
        branch: 'b2',
        updatedAt: '2026-04-01T14:00:00.000Z',
      }),
      makeEntry({
        previewId: 'p-mid',
        branch: 'b3',
        updatedAt: '2026-04-01T11:00:00.000Z',
      }),
      makeEntry({
        previewId: 'p-oldest',
        branch: 'b4',
        updatedAt: '2026-04-01T06:00:00.000Z',
      }),
    ];

    for (const entry of entries) {
      manifest = upsertPreviewManifestEntry(manifest, entry, 3);
    }

    expect(manifest).not.toBeNull();
    expect(manifest!.previews).toHaveLength(3);
    expect(manifest!.previews.map((p) => p.previewId)).toEqual(['p-newest', 'p-mid', 'p-old']);
    expect(manifest!.updatedAt).toBe('2026-04-01T14:00:00.000Z');
  });

  test('upsertPreviewManifestEntry rejects invalid URL on incoming entry', () => {
    expect(() =>
      upsertPreviewManifestEntry(null, makeEntry({ url: 'javascript:alert(1)' })),
    ).toThrow();
  });
});
