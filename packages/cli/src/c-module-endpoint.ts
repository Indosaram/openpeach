/**
 * The dev server's side of an app whose C modules call a native library: which program it runs, and
 * who may reach it (`packages/core/src/c-module-host.ts` does the running).
 */

import { C_MODULE_ENDPOINT } from '../../core/src/c-module-bridge.ts';
import {
  CModuleHost,
  cModuleSocketHandler,
  handleCModuleRequest,
  type CModuleServer,
  type CModuleSocketData,
} from '../../core/src/c-module-host.ts';
import type { CModuleHostProgram } from '../../core/src/c-module-library.ts';
import { constantTimeTokenEquals, generatePairingToken, isAllowedLoopbackHostHeader } from './daemon/security.ts';
import { checkSameOriginForMutation } from './studio-server.ts';

type Server = Pick<Bun.Server<unknown>, 'port' | 'requestIP'> &
  CModuleServer & { upgrade: NonNullable<CModuleServer['upgrade']> };

/**
 * What the tunnels Studio can start add to each request they pass on, and the standard proxy headers:
 * - cloudflared: https://developers.cloudflare.com/fundamentals/reference/http-headers/
 * - ngrok: https://ngrok.com/docs/http#upstream-headers
 * - tailscale: `addProxyForwardedHeaders` and `addTailscaleIdentityHeaders` in
 *   https://github.com/tailscale/tailscale/blob/main/ipn/ipnlocal/serve.go
 * - `Forwarded` (RFC 7239) and `Via` (RFC 9110, section 7.6.3)
 */
const TUNNEL_HEADER = /^(?:cf-.*|cdn-loop|true-client-ip|x-forwarded-.*|tailscale-.*|forwarded|via)$/i;

/** The `websocket` option of a server that has sockets of its own besides those of a `CModuleEndpoint`. */
export function withCModuleSockets<Data extends object>(
  own: Pick<Bun.WebSocketHandler<Data>, 'open' | 'message' | 'close'>
): Bun.WebSocketHandler<Data | CModuleSocketData> {
  type Socket = Bun.ServerWebSocket<Data | CModuleSocketData>;
  const isOfLibrary = (socket: Socket): socket is Bun.ServerWebSocket<CModuleSocketData> => 'cModuleLaunch' in socket.data;
  const isOwn = (socket: Socket): socket is Bun.ServerWebSocket<Data> => !isOfLibrary(socket);
  return {
    open(socket) {
      if (isOfLibrary(socket)) cModuleSocketHandler.open(socket);
      else if (isOwn(socket)) return own.open?.(socket);
    },
    message(socket, message) {
      if (isOfLibrary(socket)) cModuleSocketHandler.message(socket, message);
      else if (isOwn(socket)) return own.message?.(socket, message);
    },
    close(socket, code, reason) {
      if (isOfLibrary(socket)) cModuleSocketHandler.close(socket);
      else if (isOwn(socket)) return own.close?.(socket, code, reason);
    },
  };
}

/**
 * Runs native code with the developer's rights, so it answers only the page this server served to a
 * browser on the same computer, whatever address the server is bound to or published at.
 */
export class CModuleEndpoint {
  private program: CModuleHostProgram | null = null;
  private readonly host = new CModuleHost(() => this.program);
  private readonly token = generatePairingToken();

  /** Whether the app being served needs its library run here. */
  get isHosting(): boolean {
    return this.program !== null;
  }

  /** Takes over from the build before: what still runs belongs to an app that is no longer served. */
  serve(program: CModuleHostProgram | null): void {
    this.host.close();
    this.program = program;
  }

  /** The token to put into the page that `req` asks for, or `null` when the page leaves this computer. */
  pageToken(req: Request, server: Server): string | null {
    return isFromThisComputer(req, server) ? this.token : null;
  }

  /** Answers `<endpoint>/<token>/<action>`, or returns `null` for any other path. */
  async handle(req: Request, server: Server): Promise<Response | null> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith(`${C_MODULE_ENDPOINT}/`)) return null;
    const [token = '', ...action] = url.pathname.slice(C_MODULE_ENDPOINT.length + 1).split('/');
    const refusal = this.refuse(req, server, token);
    if (refusal) return refusal;

    url.pathname = `${C_MODULE_ENDPOINT}/${action.join('/')}`;
    return handleCModuleRequest(
      new Request(url, req),
      // Bun knows its own request only, not the one made here.
      { timeout: (_, seconds) => server.timeout(req, seconds), upgrade: (_, options) => server.upgrade(req, options) },
      this.host,
      () => null
    );
  }

  close(): void {
    this.host.close();
  }

  private refuse(req: Request, server: Server, token: string): Response | null {
    if (!isFromThisComputer(req, server)) {
      return new Response("The app's native library runs only on the computer that runs OpenPeach.", { status: 403 });
    }
    // Browsers send it with every POST and WebSocket, so its absence means that no page is asking.
    if (!req.headers.has('origin')) return new Response('Missing Origin header', { status: 403 });
    const crossOrigin = checkSameOriginForMutation(req, new URL(req.url));
    if (crossOrigin) return crossOrigin;
    return constantTimeTokenEquals(token, this.token)
      ? null
      : new Response('This page is from an earlier run of OpenPeach. Reload it.', { status: 403 });
  }
}

function isFromThisComputer(req: Request, server: Server): boolean {
  const address = server.requestIP(req)?.address.replace(/^::ffff:/i, '') ?? '';
  return (
    (address === '::1' || address.startsWith('127.')) &&
    server.port !== undefined &&
    isAllowedLoopbackHostHeader(req.headers.get('host'), server.port) &&
    ![...req.headers.keys()].some((name) => TUNNEL_HEADER.test(name))
  );
}
