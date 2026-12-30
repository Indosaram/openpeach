import path from 'node:path';
import type { discoverProjectFonts } from '../../core/src/index.ts';
import type { ServedProjectManifest } from '../../web/src/served-page.ts';

/**
 * Builds the answer to `/assets/project/manifest.json`. The project's fonts are read from files that may
 * be broken; the rest is known already, and the app needs it to start the way it was asked to.
 */
export function buildProjectManifest(
  known: Omit<ServedProjectManifest, 'fonts' | 'problem'>,
  findFonts: () => ReturnType<typeof discoverProjectFonts>
): ServedProjectManifest {
  try {
    const fonts = findFonts().map(({ filePath, ...face }) => ({
      ...face,
      url: `/assets/project/fonts/${encodeURIComponent(path.basename(filePath))}`,
    }));
    return { ...known, fonts, problem: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ...known, fonts: [], problem: `The app runs without its own fonts, because reading them failed: ${reason}` };
  }
}
