import { isAllowedLoopbackHostHeader, isLoopbackHost } from './daemon/security.ts';
import { checkSameOriginForMutation } from './studio-server.ts';

interface RequestGuardOptions {
  port: number;
  /** The address the server listens on. */
  bindHost: string;
  /** Address a tunnel publishes this server at. */
  publicUrl?: string | null;
  /** Origin of the app's own web view, when that is served on another port. */
  webViewOrigin?: string | null;
}

/**
 * Answers 403 to a request another website had the browser send, and `null` to any other. Without this
 * such a site could read the app's screen and send it input. Opening the page from a link is allowed.
 *
 * On a loopback address the Host header must name it too, which keeps out sites whose DNS name points
 * here. `--host` lets in names this server can't know, so there only the origin tells sites apart.
 */
export function refuseForeignRequest(req: Request, options: RequestGuardOptions): Response | null {
  const host = req.headers.get('host')?.trim().toLowerCase() ?? '';
  if (
    isLoopbackHost(options.bindHost) &&
    !isAllowedLoopbackHostHeader(host, options.port) &&
    host !== `[::1]:${options.port}` &&
    !(options.publicUrl && host === new URL(options.publicUrl).host)
  ) {
    return Response.json(
      { error: `This server answers at http://localhost:${options.port} only. To open it under another name, start it with --host.` },
      { status: 403 }
    );
  }
  const opensPage = (req.method === 'GET' || req.method === 'HEAD') && req.headers.get('sec-fetch-mode') === 'navigate';
  if (opensPage || (options.webViewOrigin && req.headers.get('origin') === options.webViewOrigin)) return null;
  return checkSameOriginForMutation(req, new URL(req.url));
}
