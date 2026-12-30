/** How the page that `openpeach run` or `studio` serves reaches the app's native library. */

import { C_MODULE_ENDPOINT, openCModuleTransport, type CModuleTransport } from '../../core/src/c-module-bridge.ts';
import { C_MODULE_TOKEN_GLOBAL } from './served-page.ts';

/** The token goes in the path, because `openCModuleTransport` only appends to its endpoint. */
export function cModuleEndpoint(token: string): string {
  return `${C_MODULE_ENDPOINT}/${token}`;
}

/** Launches the library, or says why this page can't. */
export async function launchCModules(): Promise<{ transport: CModuleTransport } | { refusal: string }> {
  const token: unknown = Reflect.get(globalThis, C_MODULE_TOKEN_GLOBAL);
  if (typeof token !== 'string') {
    return {
      refusal:
        "This app's native library runs only on the computer that runs OpenPeach. Open this page in a browser on that computer.",
    };
  }
  try {
    return { transport: await openCModuleTransport(cModuleEndpoint(token)) };
  } catch (error) {
    // A newer boot of this page took over, and it is the one to show.
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { refusal: error instanceof Error ? error.message : String(error) };
  }
}
