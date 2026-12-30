import { expect, test } from 'bun:test';
import { buildProjectManifest } from '../src/project-manifest.ts';

test('fonts that cannot be read leave the rest of the manifest and say so', () => {
  const known = {
    imageScales: { logo: 2 },
    templateImages: ['logo'],
    launchArguments: ['--scene', 'a b'],
    hostsCModules: true,
  };
  const manifest = buildProjectManifest(known, () => {
    throw new RangeError('Out of bounds access');
  });
  expect(manifest).toEqual({ ...known, fonts: [], problem: expect.stringContaining('Out of bounds access') });
  expect(buildProjectManifest(known, () => []).problem).toBeNull();
});
