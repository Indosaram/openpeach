import fs from 'node:fs';
import path from 'node:path';

/** Where Chrome and Chromium install themselves, best supported first. */
const PROGRAMS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
const MAC_APPS = ['Google Chrome', 'Chromium', 'Google Chrome for Testing'];

/** The Chromium that draws an app's WebViews: OPENPEACH_CHROME, or the one installed on this computer. */
export function findChromium(env: NodeJS.ProcessEnv = process.env): string | null {
  const chosen = env['OPENPEACH_CHROME'];
  if (chosen) return chosen;
  const apps = ['/Applications', path.join(env['HOME'] ?? '', 'Applications')].flatMap((dir) =>
    MAC_APPS.map((name) => path.join(dir, `${name}.app`, 'Contents', 'MacOS', name))
  );
  return apps.find((file) => fs.existsSync(file)) ?? PROGRAMS.map((name) => Bun.which(name)).find((file) => file !== null) ?? null;
}
